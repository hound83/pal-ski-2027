// Only source observations are retained. Forecasts and demo data never enter this store.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLUGS = ['val-thorens', 'les-menuires', 'meribel', 'courchevel'];

export function validDate(value, today) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const parsed = new Date(value + 'T12:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value <= today;
}

function provenance(value) {
  if (!value || typeof value.source !== 'string' || typeof value.sourceUrl !== 'string') return false;
  try {
    const url = new URL(value.sourceUrl);
    return url.protocol === 'https:' && ['www.les3vallees.com', 'www.sneeuwhoogte.nl'].includes(url.hostname);
  } catch { return false; }
}

function clean(value) {
  if (!value) return null;
  const { retained, ...observation } = value;
  return observation;
}

function validMeasurement(value, today) {
  return provenance(value) && validDate(value.date, today) &&
    Number.isFinite(value.cm) && value.cm >= 0 && value.cm <= 2000;
}

function validCounts(value, today, unit) {
  return provenance(value) && validDate(value.date, today) && value.unit === unit &&
    Number.isInteger(value.open) && Number.isInteger(value.total) &&
    value.total > 0 && value.total <= 2000 && value.open >= 0 && value.open <= value.total;
}

function validSnowfall(value, today) {
  return provenance(value) && validDate(value.reportDate, today) &&
    validDate(value.date, value.reportDate);
}

const validPistes = (value, today) => validCounts(value, today, 'pistes');
const validLifts = (value, today) => validCounts(value, today, 'liften');
const validDescent = (value, today) => provenance(value) && validDate(value.date, today) && ['open', 'closed'].includes(value.status);

function dailyHistory(previous, current, today) {
  const firstDay = new Date(Date.parse(today + 'T12:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
  const days = {};
  const add = (value, slot) => {
    if (!validMeasurement(value, today) || value.date < firstDay) return;
    const pair = days[value.date] ??= [null, null];
    pair[slot] = select(pair[slot], clean(value));
  };
  for (const [date, pair] of Object.entries(previous?.dailyMeasurements || {})) {
    if (!validDate(date, today) || date < firstDay || !Array.isArray(pair)) continue;
    pair.forEach((value, slot) => { if (slot < 2 && value?.date === date) add(value, slot); });
  }
  previous?.measurements?.forEach(add);
  current?.measurements?.forEach(add);
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
}

// Fetch time never makes an old observation newer. On the same day the official
// station remains preferred, even if a generic resort report was fetched later.
function select(previous, incoming, dateKey = 'date') {
  if (!incoming) return previous;
  if (!previous) return incoming;
  if (incoming[dateKey] !== previous[dateKey]) return incoming[dateKey] > previous[dateKey] ? incoming : previous;
  const previousPriority = previous.priority ?? 1;
  const incomingPriority = incoming.priority ?? 1;
  if (previousPriority !== incomingPriority) return incomingPriority < previousPriority ? incoming : previous;
  if (previous.reportedAt && incoming.reportedAt && previous.reportedAt !== incoming.reportedAt) {
    return incoming.reportedAt > previous.reportedAt ? incoming : previous;
  }
  // Accept same-day corrections, including a real zero, without rolling back an
  // out-of-order response. Retrieval time is never shown as the measurement date.
  if (previous.fetchedAt && incoming.fetchedAt && incoming.fetchedAt < previous.fetchedAt) return previous;
  return equivalent(previous, incoming) ? previous : incoming;
}

function equivalent(a, b) {
  if (!a || !b) return a === b;
  const stable = value => {
    const { fetchedAt, retained, ...rest } = value;
    return JSON.stringify(Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))));
  };
  return stable(a) === stable(b);
}

export function mergeStoredReport(previous, live, today) {
  return {
    schemaVersion: 1,
    resorts: SLUGS.map(slug => {
      const old = previous?.schemaVersion === 1 ? previous.resorts?.find(r => r.slug === slug) : null;
      const current = live.find(r => r.slug === slug);
      const pick = (a, b, validator, key) => select(
        validator(a, today) ? clean(a) : null,
        validator(b, today) ? clean(b) : null,
        key
      );
      return {
        slug,
        measurements: [0, 1].map(i => pick(old?.measurements?.[i], current?.measurements?.[i], validMeasurement)),
        dailyMeasurements: dailyHistory(old, current, today),
        pistes: pick(old?.pistes, current?.pistes, validPistes),
        lifts: pick(old?.lifts, current?.lifts, validLifts),
        descent: pick(old?.descent, current?.descent, validDescent),
        lastSnowfall: pick(old?.lastSnowfall, current?.lastSnowfall, validSnowfall, 'reportDate')
      };
    })
  };
}

export function applyStoredReport(live, saved, today) {
  const merged = mergeStoredReport(saved, live, today);
  return merged.resorts.map(record => {
    const current = live.find(r => r.slug === record.slug) || {};
    const mark = (value, received) => value ? { ...value, retained: !equivalent(value, received) } : null;
    const measurements = record.measurements.map((value, i) => mark(value, current.measurements?.[i]));
    const fresh = [0, 1].map(i => measurements[i]?.date === today && !measurements[i]?.retained &&
      equivalent(measurements[i], current.measurements?.[i]) && Number.isFinite(current.fresh?.[i]) ? current.fresh[i] : null);
    const dates = measurements.filter(Boolean).map(m => m.date);
    const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
    return {
      ...current,
      slug: record.slug,
      measurements,
      previousMeasurements: record.dailyMeasurements[yesterday] || [null, null],
      depth: measurements.map(m => m?.cm ?? null),
      date: dates.length && dates.every(date => date === dates[0]) ? dates[0] : null,
      fresh,
      forecast: current.forecast ?? null,
      snow24h: provenance(current.snow24h) && current.snow24h.date === today &&
        !current.snow24h.retained && Number.isFinite(current.snow24h.cm) &&
        current.snow24h.cm >= 0 && current.snow24h.cm <= 500 ? current.snow24h : null,
      pistes: mark(record.pistes, current.pistes),
      lifts: mark(record.lifts, current.lifts),
      descent: mark(record.descent, current.descent),
      lastSnowfall: mark(record.lastSnowfall, current.lastSnowfall)
    };
  });
}
