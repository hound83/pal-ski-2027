// Only source observations are retained. Forecasts and demo data never enter this store.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HISTORY_DAYS = 14;
const SLUGS = ['val-thorens', 'les-menuires', 'meribel', 'courchevel'];
const METEO_FRANCE_STATIONS = {
  'val-thorens': '07918', 'les-menuires': '07889', meribel: '07892', courchevel: '07893',
};
const observationDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function validDate(value, today) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const parsed = new Date(value + 'T12:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value <= today;
}

export function firstHistoryDay(today) {
  return new Date(Date.parse(today + 'T12:00:00Z') - (HISTORY_DAYS - 1) * 86400000).toISOString().slice(0, 10);
}

function provenance(value, resortSlug = null) {
  if (!value || typeof value.source !== 'string' || typeof value.sourceUrl !== 'string') return false;
  try {
    const url = new URL(value.sourceUrl);
    if (url.protocol !== 'https:') return false;
    if (['www.les3vallees.com', 'www.sneeuwhoogte.nl'].includes(url.hostname)) return true;
    return value.source === 'Lumiplan' && SLUGS.includes(resortSlug)
      && url.hostname === 'bulletinv3.lumiplan.pro' && url.pathname === '/bulletin.php'
      && url.searchParams.get('station') === resortSlug;
  } catch { return false; }
}

function clean(value) {
  if (!value) return null;
  const { retained, ...observation } = value;
  return observation;
}

function meteoFranceMeasurement(value, slug) {
  try {
    const url = new URL(value.sourceUrl);
    if (url.origin !== 'https://www.data.gouv.fr' || url.pathname !== '/datasets/archive-reseau-nivo-meteorologique'
        || url.search || url.hash || url.username || url.password
        || typeof value.stationId !== 'string' || value.stationId !== METEO_FRANCE_STATIONS[slug]) return false;
    const observed = Date.parse(value.observedAt);
    const fetched = Date.parse(value.fetchedAt);
    return typeof value.observedAt === 'string' && Number.isFinite(observed) && Number.isFinite(fetched)
      && new Date(observed).toISOString() === value.observedAt && value.reportedAt === value.observedAt
      && observed <= fetched && observationDay.format(new Date(observed)) === value.date;
  } catch { return false; }
}

function validMeasurement(value, today, slug) {
  const validSource = value?.source === 'Météo-France' ? meteoFranceMeasurement(value, slug) : provenance(value, slug);
  return validSource && validDate(value.date, today) &&
    Number.isFinite(value.cm) && value.cm >= 0 && value.cm <= 2000;
}

// Reuse the same dated, validated choice for simultaneously fetched sources.
// Unlike the storage path, retain the input metadata and live retained flag.
export function selectMeasurement(previous, incoming, today, slug) {
  return select(validMeasurement(previous, today, slug) ? previous : null,
    validMeasurement(incoming, today, slug) ? incoming : null);
}

function validCounts(value, today, unit, slug) {
  if (!provenance(value, slug) || !validDate(value.date, today) || value.unit !== unit ||
    !Number.isInteger(value.open) || !Number.isInteger(value.total) ||
    value.total < 1 || value.total > 2000 || value.open < 0 || value.open > value.total) return false;
  if (value.operatingDate === undefined && value.period === undefined) return true;
  if (value.period === 'day') return value.operatingDate === value.date;
  if (value.period !== 'plan' || value.source !== 'Lumiplan') return false;
  const followingDay = new Date(Date.parse(value.date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  return value.operatingDate === followingDay ||
    (value.operatingDate === value.date && new URL(value.sourceUrl).searchParams.get('isSoir') === 'true');
}

function validSnowfall(value, today, slug) {
  return provenance(value, slug) && validDate(value.reportDate, today) &&
    validDate(value.date, value.reportDate);
}

const validPistes = (value, today, slug) => validCounts(value, today, 'pistes', slug);
const validLifts = (value, today, slug) => validCounts(value, today, 'liften', slug);
function validDescent(value, today, slug) {
  if (!validDate(value?.date, today)) return false;
  if (value.source !== 'Skipass') return provenance(value) && ['open', 'closed'].includes(value.status);
  const published = Date.parse(value.reportedAt);
  return value.sourceUrl === `https://www.skipass.com/neige/${slug}.html`
    && ['open', 'partial', 'unconfirmed'].includes(value.status)
    && Number.isFinite(published) && published <= Date.parse(value.fetchedAt)
    && observationDay.format(new Date(published)) === value.date;
}

function dailyHistory(previous, current, today, slug, preserveExisting) {
  const firstDay = firstHistoryDay(today);
  const days = {};
  const add = (value, slot) => {
    if (!validMeasurement(value, today, slug) || value.date < firstDay) return;
    const pair = days[value.date] ??= [null, null];
    pair[slot] = select(pair[slot], clean(value), 'date', preserveExisting);
  };
  for (const [date, pair] of Object.entries(previous?.dailyMeasurements || {})) {
    if (!validDate(date, today) || date < firstDay || !Array.isArray(pair)) continue;
    pair.forEach((value, slot) => { if (slot < 2 && value?.date === date) add(value, slot); });
  }
  previous?.measurements?.forEach(add);
  // Archive rows are dated valley readings. Retain them in the history without
  // promoting them to the latest observation or assigning them to the summit.
  if (Array.isArray(current?.archiveHistory)) {
    for (const value of current.archiveHistory) {
      if (value?.source === 'Météo-France') add(value, 0);
    }
  }
  current?.measurements?.forEach(add);
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
}

function sourcePriority(value) {
  // The chosen Méribel valley point is Mottaret. Recognize archived readings
  // with their original priority as well as newly fetched observations.
  if (value.source === 'Lumiplan' && value.elevation === 1800 && value.station === 'Méribel-Mottaret Centre') return -2;
  if (value.source === 'Météo-France' && value.elevation === 1700 && value.stationId === '07892') return -1;
  return value.priority ?? 1;
}

// Fetch time never makes an old observation newer. Source preference only
// breaks ties between readings for the same day.
function select(previous, incoming, dateKey = 'date', preserveExisting = false) {
  if (!incoming) return previous;
  if (!previous) return incoming;
  if (incoming[dateKey] !== previous[dateKey]) return incoming[dateKey] > previous[dateKey] ? incoming : previous;
  const previousPriority = sourcePriority(previous);
  const incomingPriority = sourcePriority(incoming);
  if (previousPriority !== incomingPriority) return incomingPriority < previousPriority ? incoming : previous;
  if (previous.reportedAt && incoming.reportedAt && previous.reportedAt !== incoming.reportedAt) {
    return incoming.reportedAt > previous.reportedAt ? incoming : previous;
  }
  // A bundled capture fills gaps or advances a dated report, but cannot undo
  // an existing same-report correction whose exact publication time is absent.
  if (preserveExisting) return previous;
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

function selectCounts(previous, incoming, today, slug, validate, preserveExisting, dayIsOpen) {
  const old = validate(previous, today, slug) ? clean(previous) : null;
  const current = validate(incoming, today, slug) ? clean(incoming) : null;
  if (!old || !current) return current || old;
  // A fresh live bulletin supersedes a mistaken plan recorded earlier today.
  if (dayIsOpen && old.period === 'plan' && current.period === 'day' && current.source === 'Lumiplan' &&
      current.date === today && current.reportedAt && current.reportedAt >= (old.reportedAt ?? '')) return current;
  const oldDay = old.operatingDate ?? old.date;
  const currentDay = current.operatingDate ?? current.date;
  if (oldDay !== currentDay) return currentDay > oldDay ? current : old;
  return select(old, current, 'date', preserveExisting);
}

export function mergeStoredReport(previous, live, today, preserveExisting = false) {
  return {
    schemaVersion: 1,
    resorts: SLUGS.map(slug => {
      const old = previous?.schemaVersion === 1 ? previous.resorts?.find(r => r.slug === slug) : null;
      const current = live.find(r => r.slug === slug);
      const dayIsOpen = [current?.pistes, current?.lifts].some(counts =>
        counts?.period === 'day' && counts.date === today && counts.open > 0);
      const pick = (a, b, validator, key) => select(
        validator(a, today, slug) ? clean(a) : null,
        validator(b, today, slug) ? clean(b) : null,
        key, preserveExisting
      );
      return {
        slug,
        measurements: [0, 1].map(i => pick(old?.measurements?.[i], current?.measurements?.[i], validMeasurement)),
        dailyMeasurements: dailyHistory(old, current, today, slug, preserveExisting),
        pistes: selectCounts(old?.pistes, current?.pistes, today, slug, validPistes, preserveExisting, dayIsOpen),
        lifts: selectCounts(old?.lifts, current?.lifts, today, slug, validLifts, preserveExisting, dayIsOpen),
        descent: pick(old?.descent, current?.descent, validDescent),
        lastSnowfall: pick(old?.lastSnowfall, current?.lastSnowfall, validSnowfall, 'reportDate')
      };
    })
  };
}

export function seedStoredReport(previous, initial, today) {
  const resorts = initial?.schemaVersion === 1 && Array.isArray(initial.resorts) ? initial.resorts : [];
  return mergeStoredReport(previous, resorts, today, true);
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
      history: Object.entries(record.dailyMeasurements).map(([date, measurements]) => ({ date, measurements })),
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
