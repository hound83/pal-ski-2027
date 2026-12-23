import { elevations, projectionAt, projectionValid, seasonEnd, seasonStart, usableWeather } from '../public/snow-model.js';
import { parisDate } from './sources.js';
import { validDate } from './observations.js';

// Separate weather grid points for the valley and the actual measured summit.
// The elevations are explicit, including the Mottaret measurement at 1,800 m.
const locations = {
  'val-thorens': [[45.29479, 6.57957], [45.26836, 6.59563]],
  'les-menuires': [[45.34109, 6.52558], [45.29882, 6.50014]],
  meribel: [[45.37207, 6.57104], [45.31061, 6.62112]],
  courchevel: [[45.41225, 6.63637], [45.36144, 6.62874]],
};
const points = Object.entries(locations).flatMap(([slug, pair]) =>
  pair.map(([lat, lon], slot) => ({ slug, slot, lat, lon, elevation: elevations[slug][slot] })));
const weatherQuery = new URLSearchParams({
  latitude: points.map(p => p.lat).join(','),
  longitude: points.map(p => p.lon).join(','),
  elevation: points.map(p => p.elevation).join(','),
  daily: 'temperature_2m_max,temperature_2m_min,snowfall_sum,rain_sum,wind_gusts_10m_max',
  hourly: 'snowfall,snowfall_height',
  wind_speed_unit: 'kmh', timezone: 'Europe/Paris', forecast_days: '8',
});
const DAY = 86400000;
const offset = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const CACHE_SECONDS = 1800;

function snowLines({ hourly, hourly_units: units }) {
  const lines = new Map();
  if (units?.snowfall_height !== 'm' || units.snowfall !== 'cm' || !Array.isArray(hourly?.time) ||
      !Array.isArray(hourly.snowfall) || !Array.isArray(hourly.snowfall_height)) return lines;
  // Use local calendar labels, not fixed 24-hour slices across daylight saving.
  hourly.time.forEach((time, i) => {
    const height = hourly.snowfall_height[i];
    if (typeof time !== 'string' || !Number.isFinite(hourly.snowfall[i]) || hourly.snowfall[i] <= 0 ||
        !Number.isFinite(height) || height < 0 || height > 9000) return;
    const key = time.slice(0, 10);
    const value = Math.round(height / 50) * 50;
    const [low, high] = lines.get(key) ?? [value, value];
    lines.set(key, [Math.min(low, value), Math.max(high, value)]);
  });
  return lines;
}

function readPoint(payload, point, date) {
  const daily = payload?.daily, units = payload?.daily_units;
  if (!daily || payload.timezone !== 'Europe/Paris' || payload.elevation !== point.elevation ||
      !Number.isFinite(payload.latitude) || Math.abs(payload.latitude - point.lat) > 0.06 ||
      !Number.isFinite(payload.longitude) || Math.abs(payload.longitude - point.lon) > 0.06 ||
      units?.temperature_2m_min !== '°C' || units.temperature_2m_max !== '°C' ||
      units.snowfall_sum !== 'cm' || units.rain_sum !== 'mm') return null;
  const required = ['time', 'temperature_2m_min', 'temperature_2m_max', 'snowfall_sum', 'rain_sum'];
  if (!required.every(key => Array.isArray(daily[key]) && daily[key].length === 8)) return null;
  const lines = snowLines(payload);
  const series = daily.time.map((day, i) => {
    const snow = daily.snowfall_sum[i];
    const gust = units.wind_gusts_10m_max === 'km/h' ? daily.wind_gusts_10m_max?.[i] : null;
    return {
      date: day, min: daily.temperature_2m_min[i], max: daily.temperature_2m_max[i],
      snow, rain: daily.rain_sum[i], line: snow > 0 ? lines.get(day) ?? null : null,
      gust: Number.isFinite(gust) && gust >= 0 && gust <= 400 ? Math.round(gust) : null,
    };
  });
  return validWeek(series, date) ? series : null;
}

const validWeek = (rows, date) => Array.isArray(rows) && rows.length === 8 &&
  rows.every((w, i) => usableWeather(w) && w.date === offset(date, i));

async function loadWeather(date, now, fetchFn, sourceCache, origin, waitUntil) {
  const key = sourceCache ? new Request(origin + '/api/source-cache/altitude-weather?schema=1&date=' + date) : null;
  if (key) {
    try {
      const cached = await sourceCache.match(key);
      if (cached) {
        const { fetchedAt, weeks } = await cached.json();
        const age = now.getTime() - Date.parse(fetchedAt);
        if (age >= 0 && age < CACHE_SECONDS * 1000 && Array.isArray(weeks) &&
            weeks.length === points.length && weeks.every(w => validWeek(w, date))) return weeks;
      }
    } catch { /* Continue with a live forecast when the cache is unavailable. */ }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6500);
  let weeks;
  try {
    const response = await fetchFn('https://api.open-meteo.com/v1/forecast?' + weatherQuery, {
      signal: controller.signal, headers: { Accept: 'application/json' },
    });
    if (!response.ok) return [];
    const payload = await response.json();
    if (!Array.isArray(payload)) return [];
    // Open-Meteo omits location_id for the first point. Do not shift later
    // stations when an individual point is missing or malformed.
    weeks = points.map((point, index) => {
      const record = payload.find((p, i) => (p?.location_id ?? i) === index);
      return readPoint(record, point, date);
    });
  } finally { clearTimeout(timeout); }
  if (key && weeks.every(Boolean)) {
    try {
      const saving = sourceCache.put(key, Response.json({ fetchedAt: now.toISOString(), weeks }, {
        headers: { 'Cache-Control': 'public, max-age=' + CACHE_SECONDS },
      })).catch(() => {});
      if (waitUntil) waitUntil(saving); else await saving;
    } catch { /* Failure to cache does not invalidate this response. */ }
  }
  return weeks;
}

export async function enrichWeather(resorts, {
  now = new Date(), fetchFn = fetch, sourceCache = null,
  sourceCacheOrigin = 'https://pal-ski-2027.hound83.workers.dev', waitUntil = null,
} = {}) {
  const date = parisDate(now);
  const weeks = await loadWeather(date, now, fetchFn, sourceCache, sourceCacheOrigin, waitUntil).catch(() => []);
  return resorts.map(resort => {
    const wx = [0, 1].map(slot => weeks[points.findIndex(p => p.slug === resort.slug && slot === p.slot)] ?? null);
    // Keep the 7-day API intact. Prefer the same summit grid as the new cards,
    // retaining the original independent forecast only as a dated fallback.
    const fallback = Array.isArray(resort.forecast) && resort.forecast.length === 7 &&
      resort.forecast.every((w, i) => w?.date === offset(date, i) && Number.isFinite(w.cm) && w.cm >= 0);
    const forecast = wx[1] ? wx[1].slice(0, 7).map(w => ({ date: w.date, cm: w.snow, gustKmh: w.gust }))
      : fallback ? resort.forecast : null;
    return {
      ...resort, wx, forecast,
      sourceStatus: { ...resort.sourceStatus, weather: { valley: !!wx[0], summit: !!wx[1] } },
    };
  });
}

// A separate, season-bounded namespace keeps forecasts out of measured depths.
// Each date has at most eight stations. Entry i in a station's outlook refers
// to issue date + i + 1 days. Scores are absolute errors in centimetres.
const archiveKey = date => 'snow-projections-v1:' + date;
const leads = [1, 3, 7, 14, 30, 60, 90];
export async function saveProjections(storage, resorts, date) {
  if (!validDate(date, seasonEnd) || date < seasonStart || !Array.isArray(resorts)) return;
  const futureDays = (Date.parse(seasonEnd) - Date.parse(date)) / DAY;
  const key = archiveKey(date);
  return storage.transaction(async txn => {
    const record = await txn.get(key) ?? { date, stations: {} };
    const updates = [];
    for (const point of points) {
      const { slug, slot } = point;
      const resort = resorts.find(r => r.slug === slug);
      const measurement = resort?.measurements?.[slot];
      if (!projectionValid(measurement, slug, slot, date)) continue;
      const id = slug + '/' + slot;
      const previous = record.stations[id];
      // Capture the first complete projection once, even when the dashboard
      // refreshes every five minutes. A weather outage can be filled later.
      if (previous?.outlook) continue;
      const at = projectionAt(resort, slot, date);
      const ready = at(Math.min(futureDays, 7)).estimate !== null;
      if (previous && !ready) continue;
      const outlook = ready ? Array.from({ length: futureDays }, (_, i) => {
        const { estimate, neutral, reference } = at(i + 1);
        return { estimate, neutral, reference };
      }) : null;
      record.stations[id] = {
        station: measurement.station, elevation: measurement.elevation, observed: measurement.cm,
        outlook, errors: {},
      };
      updates.push(id);
    }
    if (!updates.length) return;
    const horizons = leads.filter(n => offset(date, -n) >= seasonStart);
    const previousDays = horizons.length ? await txn.get(horizons.map(n => archiveKey(offset(date, -n)))) : new Map();
    for (const n of horizons) {
      const previous = previousDays.get(archiveKey(offset(date, -n)));
      for (const id of updates) {
        const current = record.stations[id], past = previous?.stations?.[id];
        const prediction = past?.outlook?.[n - 1];
        if (!prediction || past.elevation !== current.elevation || past.station !== current.station) continue;
        current.errors[n] = Object.fromEntries(Object.entries(prediction)
          .map(([model, cm]) => [model, Math.abs(cm - current.observed)]));
      }
    }
    await txn.put(key, record);
  });
}
