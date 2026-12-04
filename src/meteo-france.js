// Public partner-station observations, published by Météo-France under Open Licence 2.0.
// validity_time is the actual observation; reference_time is only file production.
import { firstHistoryDay } from './observations.js';

export const MF_DATASET_URL = 'https://www.data.gouv.fr/datasets/archive-reseau-nivo-meteorologique';
export const MF_STATIONS = Object.freeze({
  'val-thorens': Object.freeze({ id: '07918', station: 'Val Thorens', elevation: 2283 }),
  'les-menuires': Object.freeze({ id: '07889', station: 'Les Menuires', elevation: 1800 }),
  meribel: Object.freeze({ id: '07892', station: 'Méribel-Mottaret', elevation: 1700 }),
  courchevel: Object.freeze({ id: '07893', station: 'Courchevel', elevation: 1780 }),
});

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_CSV_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const parisDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});
const stationById = new Map(Object.entries(MF_STATIONS).map(([slug, station]) => [station.id, { slug, ...station }]));
const emptyResorts = () => Object.keys(MF_STATIONS).map(slug => ({ slug, measurements: [null, null], history: [] }));

function isNewerObservation(previous, incoming) {
  if (!previous || previous.observedAt !== incoming.observedAt) {
    return !previous || incoming.observedAt > previous.observedAt;
  }
  return !previous.insertedAt || !incoming.insertedAt || incoming.insertedAt >= previous.insertedAt;
}

function toMeasurement(row, now) {
  const { insertedAt, ...observation } = row;
  return {
    ...observation, date: parisDay.format(new Date(row.observedAt)),
    reportedAt: row.observedAt, fetchedAt: now.toISOString(),
    source: 'Météo-France', sourceUrl: MF_DATASET_URL,
    comparable: false, priority: 0.75, retained: false, dateKind: 'measurement',
  };
}

export function meteoFranceYearUrl(year) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new RangeError('Invalid archive year');
  return `https://meteofrance.s3.sbg.io.cloud.ovh.net/data/OBS/NIVOSE/nivo_${year}.csv.gz`;
}

// This archive uses semicolons. Handle quoted fields, escaped quotes and newlines
// without treating a separator inside a station name as a new column.
function* csvRows(text) {
  let row = [], field = '', quoted = false, closedQuote = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closedQuote = true; }
      } else field += char;
      continue;
    }
    if (char === '"' && field === '' && !closedQuote) { quoted = true; continue; }
    if (char === ';' || char === '\n' || char === '\r') {
      row.push(field); field = ''; closedQuote = false;
      if (char !== ';') {
        if (char === '\r' && text[i + 1] === '\n') i++;
        if (row.some(value => value.trim() !== '')) yield row;
        row = [];
      }
    } else {
      if (char === '"' || (closedQuote && !/\s/.test(char))) throw new Error('Malformed CSV quoting');
      if (!closedQuote) field += char;
    }
  }
  if (quoted) throw new Error('Unclosed CSV field');
  if (field !== '' || row.length) { row.push(field); yield row; }
}

// Most annual rows belong to other resorts. Find record boundaries with native
// string searches first, so their dozens of fields never need to be allocated.
function* csvRecords(text) {
  let start = 0, position = 0, quoted = false;
  while (position < text.length) {
    let end = text.indexOf('\n', position);
    if (end < 0) end = text.length;
    const line = text.slice(position, end);
    for (let quote = line.indexOf('"'); quote >= 0; quote = line.indexOf('"', quote + 1)) quoted = !quoted;
    if (!quoted) {
      const record = text.slice(start, end).replace(/\r$/, '');
      if (record.trim()) yield record;
      start = end + 1;
    }
    position = end + 1;
  }
  if (quoted) throw new Error('Unclosed CSV field');
}

function unquotedField(record, column) {
  let start = 0;
  for (let index = 0; index < column; index++) {
    start = record.indexOf(';', start) + 1;
    if (!start) return '';
  }
  const end = record.indexOf(';', start);
  return record.slice(start, end < 0 ? record.length : end);
}

function stationIdOf(value) {
  const text = value?.trim() ?? '';
  return /^\d{1,5}$/.test(text) ? text.padStart(5, '0') : '';
}

function utcTimestamp(value, now) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(value ?? '');
  if (!match || +match[1].slice(0, 4) < 2000) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getTime() > now.getTime()) return null;
  const iso = date.toISOString();
  return iso === `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z` ? iso : null;
}

function numberField(value) {
  const text = value?.trim();
  return /^\d+(?:[.,]\d+)?$/.test(text ?? '') ? Number(text.replace(',', '.')) : null;
}

function readArchive(csv, now) {
  const empty = { resorts: emptyResorts(), recognized: false };
  if (typeof csv !== 'string' || csv.length > MAX_CSV_BYTES || !Number.isFinite(now.getTime())) return empty;
  try {
    const records = csvRecords(csv.replace(/^\uFEFF/, ''));
    const first = records.next().value;
    const header = first && csvRows(first).next().value?.map(value => value.trim());
    const required = ['geo_id_wmo', 'Altitude', 'validity_time', 'ht_neige'];
    if (!header || required.some(name => header.filter(value => value === name).length !== 1)) return empty;
    const columns = Object.fromEntries(header.map((name, index) => [name, index]));
    const latest = new Map();
    const recent = new Map();
    const firstDay = firstHistoryDay(parisDay.format(now));
    // Paris can already be on the next day when the archive timestamp is still UTC.
    const firstUtcDay = new Date(Date.parse(firstDay + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
    for (const record of records) {
      const quoted = record.includes('"');
      if (!quoted && !stationById.has(stationIdOf(unquotedField(record, columns.geo_id_wmo)))) continue;
      const row = quoted ? csvRows(record).next().value : record.split(';');
      if (!row) continue;
      if (row.length !== header.length) continue;
      const stationId = stationIdOf(row[columns.geo_id_wmo]);
      const station = stationById.get(stationId);
      if (!station) continue;
      const observedAt = utcTimestamp(row[columns.validity_time].trim(), now);
      const metres = numberField(row[columns.ht_neige]);
      const elevation = numberField(row[columns.Altitude]);
      if (!observedAt || metres === null || metres > 15 || elevation === null || elevation <= 0 || elevation > 5000) continue;
      const insertedAt = utcTimestamp(row[columns.insert_time]?.trim(), now);
      const observation = {
        cm: Math.round(metres * 10000) / 100, elevation, observedAt, insertedAt,
        station: station.station, stationId,
      };
      if (isNewerObservation(latest.get(station.slug), observation)) latest.set(station.slug, observation);
      if (observedAt.slice(0, 10) < firstUtcDay) continue;
      const date = parisDay.format(new Date(observedAt));
      if (date < firstDay) continue;
      if (!recent.has(station.slug)) recent.set(station.slug, new Map());
      const observations = recent.get(station.slug);
      if (isNewerObservation(observations.get(date), observation)) observations.set(date, observation);
    }
    return {
      recognized: true,
      resorts: emptyResorts().map(resort => {
        const row = latest.get(resort.slug);
        if (!row) return resort;
        const history = Array.from(recent.get(resort.slug)?.values() ?? [])
          .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
          .map(observation => toMeasurement(observation, now));
        return { ...resort, measurements: [toMeasurement(row, now), null], history };
      }),
    };
  } catch { return empty; }
}

export function parseMeteoFrance(csv, now = new Date()) {
  return readArchive(csv, now).resorts;
}

async function boundedBytes(stream, maximum) {
  if (!stream) throw new Error('Empty archive response');
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) { await reader.cancel(); throw new Error('Archive exceeds size limit'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
  return bytes;
}

async function fetchArchive(year, fetchFn, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchFn(meteoFranceYearUrl(year), {
          signal: controller.signal,
          headers: { Accept: 'application/gzip, text/csv, application/octet-stream' },
        });
        if (!response.ok) {
          const error = new Error(`Météo-France HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        const length = Number(response.headers.get('Content-Length'));
        if (length > MAX_INPUT_BYTES) { await response.body?.cancel(); throw new Error('Archive exceeds size limit'); }
        let bytes = await boundedBytes(response.body, MAX_INPUT_BYTES);
        // A runtime/proxy can already have decoded Content-Encoding:gzip. The
        // magic bytes, not a lingering header, determine whether to decompress.
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
          const stream = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
          bytes = await boundedBytes(stream.pipeThrough(new DecompressionStream('gzip')), MAX_CSV_BYTES);
        }
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('Météo-France request timed out')); }, timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

export async function fetchMeteoFrance({ now = new Date(), fetchFn = fetch } = {}) {
  let resorts = emptyResorts();
  const years = [], errors = [];
  let recognized = false;
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  const year = now.getUTCFullYear();
  const retrieve = async selectedYear => {
    years.push(selectedYear);
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Météo-France request timed out');
      const archive = readArchive(await fetchArchive(selectedYear, fetchFn, remaining), now);
      recognized ||= archive.recognized;
      if (!archive.recognized) throw new Error('Unrecognized Météo-France CSV');
      resorts = resorts.map((resort, index) => {
        const discovered = archive.resorts[index];
        const old = resort.measurements[0], incoming = discovered.measurements[0];
        const history = new Map(resort.history.map(value => [value.date, value]));
        for (const value of discovered.history) {
          if (!history.has(value.date) || history.get(value.date).observedAt < value.observedAt) history.set(value.date, value);
        }
        return {
          ...resort,
          measurements: incoming && (!old || incoming.observedAt > old.observedAt) ? [incoming, null] : resort.measurements,
          history: [...history.values()].sort((a, b) => a.date.localeCompare(b.date)),
        };
      });
      return true;
    } catch (error) {
      errors.push(String(error.message || 'Météo-France unavailable').slice(0, 120));
      return error.status === 404;
    }
  };
  const mayReadPrevious = await retrieve(year);
  // Read at most one previous file when January observations are missing or
  // the history window spans both files. Do not retry an access denial.
  const crossesNewYear = firstHistoryDay(parisDay.format(now)).slice(0, 4) < String(year);
  if (now.getUTCMonth() === 0 && mayReadPrevious &&
    (crossesNewYear || resorts.some(resort => !resort.measurements[0])) && Date.now() < deadline) {
    await retrieve(year - 1);
  }
  const observations = resorts.map(resort => resort.measurements[0]).filter(Boolean);
  return {
    resorts,
    sourceStatus: {
      status: observations.length ? 'parsed' : recognized ? 'empty' : 'unavailable',
      observations: observations.length, years,
      latestObservedAt: observations.map(value => value.observedAt).sort().at(-1) ?? null,
      ...(errors.length ? { reason: errors.join('; ').slice(0, 240) } : {}),
    },
  };
}
