const BACKUP_BASE = 'https://www.sneeuwhoogte.nl/overzicht/frankrijk/savoie/les-trois-vall%C3%A9es/';

export const RESORTS = [
  { slug: 'val-thorens', name: 'Val Thorens', lat: 45.28, lon: 6.58, heights: [2300, 3200], mountain: 'Cime Caron' },
  { slug: 'les-menuires', name: 'Les Menuires', lat: 45.31, lon: 6.51, heights: [1850, 2800], mountain: 'Pointe de la Masse' },
  { slug: 'meribel', name: 'Méribel Centre', lat: 45.32, lon: 6.63, heights: [1450, 2952], mountain: 'Mont Vallon' },
  { slug: 'courchevel', name: 'Courchevel', lat: 45.39, lon: 6.63, heights: [1850, 2700], mountain: 'La Saulire' },
].map(resort => Object.freeze({
  ...resort,
  primaryUrl: `https://www.les3vallees.com/en/live/weather/${resort.slug}`,
  backupUrl: BACKUP_BASE + (resort.slug === 'meribel' ? 'm%C3%A9ribel' : resort.slug),
}));

const MAX_DEPTH_CM = 1500;
const FETCH_TIMEOUT_MS = 10000;
const parisDayFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});
const parisTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function parisDate(now = new Date()) {
  return parisDayFormatter.format(now);
}

function emptyResult(resort) {
  return { slug: resort.slug, measurements: [null, null], fresh: [null, null], forecast: null, pistes: null, lifts: null, descent: null, snow24h: null, lastSnowfall: null };
}

function cleanHtml(html) {
  return String(html ?? '')
    .replace(/<(?:script|style|svg)\b[^>]*>[\s\S]*?<\/(?:script|style|svg)>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|#160|#xa0);/gi, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, value) => {
      const code = value[0].toLowerCase() === 'x' ? parseInt(value.slice(1), 16) : Number(value);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&(amp|eacute|egrave|ecirc|agrave|acirc|ocirc|ucirc|ccedil);/gi, (_, entity) => ({
      amp: '&', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ocirc: 'ô', ucirc: 'û', ccedil: 'ç',
    })[entity.toLowerCase()])
    .replace(/\s+/g, ' ').trim();
}

function normalized(value) {
  return cleanHtml(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function sourceHtml(html) {
  return typeof html === 'string' && html.length <= 2000000
    ? html.replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '') : '';
}

function validDate(value, latest) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 2000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== value) return null;
  return latest && value > latest ? null : value;
}

function dmyDate(text, latest) {
  const match = /\b(\d{2})[-/](\d{2})[-/](\d{4})\b/.exec(text);
  return match ? validDate(`${match[3]}-${match[2]}-${match[1]}`, latest) : null;
}

function depthValue(text) {
  const match = /^(\d+(?:[.,]\d+)?)\s*cm$/i.exec(cleanHtml(text));
  if (!match) return null;
  const cm = Number(match[1].replace(',', '.'));
  return Number.isFinite(cm) && cm >= 0 && cm <= MAX_DEPTH_CM ? cm : null;
}

function parisTimestamp(date, time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const localMs = Date.parse(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(parisTimeFormatter.formatToParts(new Date(localMs)).map(part => [part.type, part.value]));
  const representedMs = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const instant = new Date(localMs - (representedMs - localMs));
  const check = Object.fromEntries(parisTimeFormatter.formatToParts(instant).map(part => [part.type, part.value]));
  if (`${check.year}-${check.month}-${check.day}` !== date || `${check.hour}:${check.minute}` !== time) return null;
  return instant.toISOString();
}

function observation(cm, date, reportedAt, resort, slot, priority, now, station = null) {
  return cm === null ? null : {
    cm, date, reportedAt, fetchedAt: now.toISOString(),
    source: priority === 0 ? 'Les 3 Vallées' : 'Sneeuwhoogte.nl',
    sourceUrl: priority === 0 ? resort.primaryUrl : resort.backupUrl,
    station: priority === 0 ? station : null,
    elevation: priority === 0 ? resort.heights[slot] : null,
    comparable: priority === 0, priority, retained: false,
  };
}

function snowfallRecord(date, reportDate, resort, priority) {
  return date ? {
    date, reportDate, source: priority === 0 ? 'Les 3 Vallées' : 'Sneeuwhoogte.nl',
    sourceUrl: priority === 0 ? resort.primaryUrl : resort.backupUrl,
    priority, retained: false,
  } : null;
}

function snow24hRecord(cm, date, resort, priority, kind) {
  return {
    cm, date, source: priority === 0 ? 'Les 3 Vallées' : 'Sneeuwhoogte.nl',
    sourceUrl: priority === 0 ? resort.primaryUrl : resort.backupUrl,
    kind, retained: false,
  };
}

function noRecentSnowfall(result, now) {
  const today = parisDate(now);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  return result.lastSnowfall?.reportDate === today && result.lastSnowfall.date < yesterday
    && result.measurements.some(measurement => measurement?.date === today);
}

function cellsOf(row) {
  return [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(match => cleanHtml(match[1]));
}

function stationHeaderMatches(cells, resort) {
  if (cells.length !== 3) return false;
  const valley = normalized(cells[1]);
  const summit = normalized(cells[2]);
  const valleyName = normalized(resort.name);
  const mountain = normalized(resort.mountain).replace(/^la /, '');
  return valley.startsWith(valleyName) && summit.replace(/^la /, '').startsWith(mountain)
    && new RegExp(`\\b${resort.heights[0]}\\s*m\\b`).test(valley)
    && new RegExp(`\\b${resort.heights[1]}\\s*m\\b`).test(summit);
}

export function parseOfficial(html, resort, now = new Date()) {
  const result = emptyResult(resort);
  const document = sourceHtml(html);
  const today = parisDate(now);
  for (const table of document.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row => cellsOf(row[1]));
    const header = rows.find(row => stationHeaderMatches(row, resort));
    const snow = rows.find(row => row.length === 3 && /^Snowfall$/i.test(row[0]));
    if (!header || !snow) continue;

    // The date belongs to this table, not a forecast table elsewhere in the page.
    const preceding = cleanHtml(document.slice(0, table.index));
    const updates = [...preceding.matchAll(/Last update\s+(\d{2}\/\d{2}\/\d{4})/gi)];
    const date = dmyDate(updates.at(-1)?.[1] ?? '', today);
    if (!date) return result;

    let depths = snow.slice(1).map(depthValue);
    const quality = rows.find(row => row.length === 3 && /^Snow quality$/i.test(row[0]));
    const unknownQuality = value => !value || /^(?:undefined|unknown|not defined|non d[eé]finie?|-)$/i.test(value);
    // Their dormant station feed publishes 0/0 with undefined quality. A reported
    // zero at a staffed station (quality supplied, or snow at the other height) is valid.
    if (depths.every(cm => cm === 0) && (!quality || quality.slice(1).every(unknownQuality))) depths = [null, null];

    result.measurements = depths.map((cm, slot) => observation(
      cm, date, null, resort, slot, 0, now, header[slot + 1].replace(/\s*\d+\s*m\s*$/i, '').trim(),
    ));
    if (result.measurements.some(Boolean)) {
      const last = rows.find(row => /^Last snowfall\s+/i.test(row[0]));
      result.lastSnowfall = snowfallRecord(dmyDate(last?.[0] ?? '', date), date, resort, 0);
    }

    // Never use the last-event amount as a rolling 24-hour total. An event dated
    // strictly before yesterday does support zero when today's station report is valid.
    const fresh = rows.find(row => row.length === 3 && /^(?:Fresh snow|New snow|Snowfall)\s*\(?\s*(?:last\s*)?24\s*(?:h|hours)\s*\)?$/i.test(row[0]));
    if (date === today && fresh) result.fresh = fresh.slice(1).map((value, slot) => result.measurements[slot] ? depthValue(value) : null);
    if (result.fresh[0] !== null && result.fresh[0] === result.fresh[1]) {
      result.snow24h = snow24hRecord(result.fresh[0], date, resort, 0, 'reported');
    }
    if (noRecentSnowfall(result, now)) {
      result.fresh = result.fresh.map((cm, slot) => cm ?? (result.measurements[slot] ? 0 : null));
      if (!result.snow24h && !result.fresh.some(cm => cm !== null && cm > 0)) {
        result.snow24h = snow24hRecord(0, date, resort, 0, 'no-recent-snowfall');
      }
    }
    return result;
  }
  return result;
}

export function parseBackup(html, resort, now = new Date()) {
  const result = emptyResult(resort);
  const document = sourceHtml(html);
  const heading = document.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const sourceName = resort.slug === 'meribel' ? 'meribel' : normalized(resort.name);
  if (!heading || normalized(heading[1]) !== `sneeuwhoogte ${sourceName}`) return result;

  const rows = new Map();
  for (const row of document.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = cellsOf(row[1]);
    if (cells.length === 2 && !rows.has(cells[0])) rows.set(cells[0], cells[1]);
  }
  const updated = rows.get('Laatste update') ?? '';
  const stamp = /^(\d{2}-\d{2}-\d{4})(?:\s*\|\s*([0-9:]+))?$/.exec(updated);
  const date = stamp && dmyDate(stamp[1], parisDate(now));
  if (!date) return result;
  const reportedAt = stamp[2] ? parisTimestamp(date, stamp[2]) : null;
  if (stamp[2] && (!reportedAt || Date.parse(reportedAt) > now.getTime())) return result;

  const depths = new Map();
  for (const field of document.matchAll(/<span\b[^>]*class=["'][^"']*\bsummary-card__label\b[^"']*["'][^>]*>([\s\S]*?)<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/gi)) {
    const label = cleanHtml(field[1]);
    if ((label === 'Dal' || label === 'Berg') && !depths.has(label)) depths.set(label, depthValue(field[2]));
  }
  result.measurements = ['Dal', 'Berg'].map((label, slot) => observation(depths.get(label) ?? null, date, reportedAt, resort, slot, 1, now));

  for (const [field, label, unit] of [['pistes', 'Pistes open', 'pistes'], ['lifts', 'Liften open', 'liften']]) {
    const count = /^(\d+)\s+van\s+(\d+)$/.exec(rows.get(label) ?? '');
    if (count) {
      const open = Number(count[1]), total = Number(count[2]);
      if (total > 0 && total <= 1000 && open <= total) {
        result[field] = { open, total, date, reportedAt, source: 'Sneeuwhoogte.nl', sourceUrl: resort.backupUrl, unit, retained: false };
      }
    }
  }
  const descent = rows.get('Dalafdaling');
  if (descent === 'open' || descent === 'gesloten') {
    result.descent = {
      status: descent === 'open' ? 'open' : 'closed', date, reportedAt,
      source: 'Sneeuwhoogte.nl', sourceUrl: resort.backupUrl, retained: false,
    };
  }
  result.lastSnowfall = snowfallRecord(dmyDate(rows.get('Laatste sneeuwval') ?? '', date), date, resort, 1);
  const snow24h = depthValue(rows.get('Laatste 24 uur') ?? '');
  if (snow24h !== null) result.snow24h = snow24hRecord(snow24h, date, resort, 1, 'reported');
  else if (noRecentSnowfall(result, now)) result.snow24h = snow24hRecord(0, date, resort, 1, 'no-recent-snowfall');
  return result;
}

async function fetchPayload(fetchFn, url, kind) {
  const controller = new AbortController();
  let timeout;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchFn(url, { signal: controller.signal, headers: { Accept: kind === 'json' ? 'application/json' : 'text/html' } });
        if (!response.ok) throw new Error(`Source HTTP ${response.status}`);
        return kind === 'json' ? response.json() : response.text();
      })(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => { controller.abort(); reject(new Error('Source request timed out')); }, FETCH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function forecastFrom(payload, now) {
  const daily = payload?.daily;
  if (payload?.daily_units?.snowfall_sum !== 'cm' || !Array.isArray(daily?.time) || !Array.isArray(daily?.snowfall_sum)
      || daily.time.length !== 7 || daily.snowfall_sum.length !== 7) return null;
  const firstMs = Date.parse(`${parisDate(now)}T00:00:00Z`);
  const forecast = daily.time.map((date, index) => {
    const expected = new Date(firstMs + index * 86400000).toISOString().slice(0, 10);
    const cm = daily.snowfall_sum[index];
    return date === expected && typeof cm === 'number' && Number.isFinite(cm) && cm >= 0 && cm <= 500 ? { date, cm } : null;
  });
  return forecast.every(Boolean) ? forecast : null;
}

function bestDated(a, b, dateKey = 'date') {
  if (!a) return b;
  if (!b) return a;
  if (a[dateKey] !== b[dateKey]) return a[dateKey] > b[dateKey] ? a : b;
  return a.priority <= b.priority ? a : b;
}

export async function collectResort(resort, { fetchFn = fetch, now = new Date() } = {}) {
  const forecastQuery = new URLSearchParams({
    latitude: resort.lat, longitude: resort.lon, elevation: resort.heights[1],
    daily: 'snowfall_sum', timezone: 'Europe/Paris', forecast_days: '7',
  });
  const responses = await Promise.allSettled([
    fetchPayload(fetchFn, resort.primaryUrl, 'html'),
    fetchPayload(fetchFn, resort.backupUrl, 'html'),
    fetchPayload(fetchFn, `https://api.open-meteo.com/v1/forecast?${forecastQuery}`, 'json'),
  ]);
  const official = responses[0].status === 'fulfilled' ? parseOfficial(responses[0].value, resort, now) : emptyResult(resort);
  const backup = responses[1].status === 'fulfilled' ? parseBackup(responses[1].value, resort, now) : emptyResult(resort);
  const result = emptyResult(resort);
  result.measurements = [0, 1].map(slot => bestDated(official.measurements[slot], backup.measurements[slot]));
  // Compact diagnostics distinguish an unavailable source from changed markup.
  // These are API metadata only; the normal dashboard stays uncluttered.
  result.sourceStatus = Object.fromEntries(['official', 'backup', 'forecast'].map((name, i) => {
    const response = responses[i];
    if (response.status === 'rejected') return [name, { status: 'unavailable', reason: String(response.reason?.message || 'Fetch failed').slice(0, 120) }];
    if (i !== 1) return [name, { status: 'received' }];
    return [name, { status: backup.measurements.some(Boolean) || backup.pistes ? 'parsed' : 'unrecognized',
      characters: response.value.length,
      heading: cleanHtml(response.value.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '').slice(0, 100),
      report: cleanHtml(response.value.match(/<th\b[^>]*>\s*Laatste update\s*<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>/i)?.[1] || '').slice(0, 80)
    }];
  }));
  result.fresh = [0, 1].map(slot => result.measurements[slot]?.priority === 0 && result.measurements[slot].date === parisDate(now) ? official.fresh[slot] : null);
  result.pistes = backup.pistes;
  result.lifts = backup.lifts;
  result.descent = backup.descent;
  const snowReports = [official.snow24h, backup.snow24h].filter(record => record
    && result.measurements.some(measurement => measurement?.source === record.source && measurement.date === record.date));
  snowReports.sort((a, b) => b.date.localeCompare(a.date)
    || Number(b.kind === 'reported') - Number(a.kind === 'reported')
    || Number(a.source === 'Sneeuwhoogte.nl') - Number(b.source === 'Sneeuwhoogte.nl'));
  result.snow24h = snowReports[0] ?? null;
  result.lastSnowfall = bestDated(official.lastSnowfall, backup.lastSnowfall, 'reportDate');
  result.forecast = responses[2].status === 'fulfilled' ? forecastFrom(responses[2].value, now) : null;
  return result;
}
