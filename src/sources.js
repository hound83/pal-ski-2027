import { selectMeasurement } from './observations.js';

const BACKUP_BASE = 'https://www.sneeuwhoogte.nl/overzicht/frankrijk/savoie/les-trois-vall%C3%A9es/';

export const RESORTS = [
  { slug: 'val-thorens', name: 'Val Thorens', lat: 45.28, lon: 6.58, heights: [2300, 3200], mountain: 'Cime Caron' },
  { slug: 'les-menuires', name: 'Les Menuires', lat: 45.31, lon: 6.51, heights: [1850, 2800], mountain: 'Pointe de la Masse' },
  { slug: 'meribel', name: 'Méribel Centre', lat: 45.32, lon: 6.63, heights: [1450, 2952], mountain: 'Mont Vallon' },
  { slug: 'courchevel', name: 'Courchevel', lat: 45.39, lon: 6.63, heights: [1850, 2700], mountain: 'La Saulire' },
].map(resort => Object.freeze({
  ...resort,
  primaryUrl: `https://www.les3vallees.com/en/live/weather/${resort.slug}`,
  descentUrl: `https://www.skipass.com/neige/${resort.slug}.html`,
  backupUrl: BACKUP_BASE + (resort.slug === 'meribel' ? 'm%C3%A9ribel' : resort.slug),
  operationsUrl: `https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=${resort.slug}`,
  operationsScope: {
    'val-thorens': 'Val Thorens + Orelle',
    'les-menuires': 'Les Menuires + Saint-Martin',
    meribel: 'Méribel (Alpina + Mottaret)',
    courchevel: 'Courchevel + La Tania',
  }[resort.slug],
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

// Read the dated inventory so totals and piste colours share the same scope,
// even when the headline counters cover only one sector.
const LIFT_TYPES = new Set([
  'TRAM', 'GONDOLA', 'CABRIOLET_GONDOLA', 'FUNITEL', 'CHAIRLIFT',
  'DETACHABLE_CHAIRLIFT', 'DETACHABLE_BUBBLE_CHAIRLIFT', 'BUBBLE_CHAIRLIFT',
  'SURFACE_LIFT', 'MAGIC_CARPET', 'ROPE_TOW', 'FUNICULAR', 'TELEMIX',
]);
const OPERATION_STATES = new Set(['opened', 'closed', 'scheduled', 'out_period', 'on_hold', 'delayed']);
const PISTE_COLOURS = ['green', 'blue', 'red', 'black'];

function htmlAttribute(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i').exec(tag);
  return match ? match[2] : null;
}

function divSections(html, className) {
  const sections = [];
  const openings = /<div\b[^>]*>/gi;
  for (let opening; (opening = openings.exec(html));) {
    const classes = htmlAttribute(opening[0], 'class')?.split(/\s+/) ?? [];
    if (!classes.includes(className)) continue;
    const tags = /<\/?div\b[^>]*>/gi;
    tags.lastIndex = openings.lastIndex;
    let depth = 1, ending;
    for (let tag; (tag = tags.exec(html));) {
      depth += /^<\//.test(tag[0]) ? -1 : 1;
      if (depth === 0) { ending = tags.lastIndex; break; }
    }
    if (!ending) return [];
    sections.push(html.slice(opening.index, ending));
    openings.lastIndex = ending;
  }
  return sections;
}

function spanTexts(html, className) {
  return [...html.matchAll(/(<span\b[^>]*>)([\s\S]*?)<\/span>/gi)]
    .filter(match => (htmlAttribute(match[1], 'class')?.split(/\s+/) ?? []).includes(className))
    .map(match => cleanHtml(match[2]));
}

const MERIBEL_SNOW_STATIONS = [
  { heading: 'meribel-mottaret - mottaret centre - 1800 m', slot: 0, station: 'Méribel-Mottaret Centre', elevation: 1800, comparable: false },
  { heading: 'meribel-alpina - station - 1450 m', slot: 0, station: 'Méribel Centre', elevation: 1450, comparable: true },
  { heading: 'meribel-alpina - altitude - 2952 m', slot: 1, station: 'Mont Vallon', elevation: 2952, comparable: true },
  { heading: 'meribel-mottaret - saulire - 2700 m', slot: 1, station: 'Saulire (Mottaret)', elevation: 2700, comparable: false },
];

function readMeribelSnow(document, resort, date, now, result) {
  const weather = divSections(document, 'bloc_meteo');
  if (weather.length !== 1) return;
  const candidates = new Map();
  for (const card of divSections(weather[0], 'meteo_card')) {
    const titles = divSections(card, 'bloc_title');
    const heading = titles.length === 1 ? normalized(titles[0]) : '';
    const station = MERIBEL_SNOW_STATIONS.find(candidate => candidate.heading === heading);
    if (!station) continue;
    // Repeated or conflicting station cards must not silently overwrite a reading.
    if (candidates.has(heading)) { candidates.set(heading, null); continue; }
    const fields = divSections(card, 'meteo_matin');
    const depthFields = fields.filter(field => /<img\b[^>]*\bsrc=["']image\/meteo\/image_neige\.svg["']/i.test(field));
    const depthTexts = depthFields.length === 1 ? spanTexts(depthFields[0], 'text') : [];
    const cm = depthTexts.length === 1 ? depthValue(depthTexts[0]) : null;
    if (cm === null) { candidates.set(heading, null); continue; }
    const quality = spanTexts(depthFields[0], 'subtext').join(' ');
    const eventFields = fields.filter(field => /<img\b[^>]*\bsrc=["']image\/meteo\/calendrier_neige\.svg["']/i.test(field));
    const eventTexts = eventFields.length === 1 ? spanTexts(eventFields[0], 'text_italic') : [];
    const lastDate = eventTexts.length === 1 ? dmyDate(eventTexts[0], date) : null;
    candidates.set(heading, { ...station, cm, quality, lastDate });
  }
  for (const comparable of [true, false]) {
    const group = MERIBEL_SNOW_STATIONS.filter(station => station.comparable === comparable)
      .map(station => candidates.get(station.heading));
    const hasSnow = group.some(station => station?.cm > 0);
    for (const station of group) {
      const unknownQuality = !station?.quality || /^(?:undefined|unknown|not defined|non d[eé]finie?|-)$/i.test(station.quality);
      if (station?.cm === 0 && unknownQuality && !hasSnow) candidates.set(station.heading, null);
    }
  }
  const selected = [0, 1].map(slot => MERIBEL_SNOW_STATIONS
    .filter(station => station.slot === slot)
    .map(station => candidates.get(station.heading))
    .find(Boolean) ?? null);
  result.measurements = selected.map(station => station ? {
    cm: station.cm, date, reportedAt: null, fetchedAt: now.toISOString(),
    source: 'Lumiplan', sourceUrl: resort.operationsUrl,
    station: station.station, elevation: station.elevation, comparable: station.comparable,
    priority: 0.5, dateKind: 'bulletin', retained: false,
  } : null);
  const lastDate = selected.map(station => station?.lastDate).filter(Boolean).sort().at(-1);
  if (lastDate) result.lastSnowfall = {
    date: lastDate, reportDate: date, source: 'Lumiplan', sourceUrl: resort.operationsUrl,
    priority: 0.5, dateKind: 'bulletin', retained: false,
  };
  // intro_maj dates this bulletin, not its individual snow measurements. The
  // calendar icon is a last-event amount/date, so it never supplies 24h snowfall.
}

function lumiplanBulletin(html, resort, now) {
  const document = sourceHtml(html);
  const title = normalized(document.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const expectedNames = resort.slug === 'les-menuires' ? ['les menuires', 'des menuires'] : [resort.slug.replaceAll('-', ' ')];
  if (!expectedNames.some(name => title.includes(name)) || (resort.slug === 'meribel' && title.includes('mottaret'))) return null;
  const update = document.match(/<span\b[^>]*class=["'][^"']*\bintro_maj\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
  const updated = cleanHtml(update?.[1] ?? '');
  const stamp = /^Mis à jour le (\d{2}\/\d{2}\/\d{4}) à (\d{2}:\d{2})$/.exec(updated);
  const date = stamp && dmyDate(stamp[1], parisDate(now));
  const reportedAt = date && parisTimestamp(date, stamp[2]);
  if (!date || !reportedAt || Date.parse(reportedAt) > now.getTime()) return null;
  const updateWrapper = document.slice(Math.max(0, update.index - 256), update.index).match(/<div\b[^>]*>\s*$/i)?.[0] ?? '';
  const eveningMarker = (htmlAttribute(updateWrapper, 'class') ?? '').split(/\s+/).includes('maj_soir');
  return { document, date, time: stamp[2], reportedAt, eveningMarker };
}

function nextDate(date) {
  return new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
}

function lumiplanRows(inventory) {
  return divSections(inventory, 'POI_info').map(row => {
    const typeBlock = divSections(row, 'poi_type_picto')[0] ?? '';
    const type = /image\/type\/([A-Z_]+)\.svg/.exec(typeBlock)?.[1];
    const states = [...row.matchAll(/image\/etats\/lp_runway_trail_([a-z_]+)\.svg/gi)];
    const state = states.length === 1 && OPERATION_STATES.has(states[0][1]) ? states[0][1] : null;
    return { row, type, state };
  });
}

function operationHours(row) {
  const hours = cleanHtml(divSections(row, 'heure')[0] ?? '');
  const times = /^((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(hours);
  return times && times[1] < times[2] ? [times[1], times[2]] : null;
}

function pisteWindow(rows) {
  // Village transport can run late, and the live feed can leave an "open"
  // icon on pistes after their published closing time.
  const pistes = rows.filter(({ type, state }) => type?.startsWith('DOWNHILL_SKIING_') && state && state !== 'out_period');
  const timed = pistes.map(({ row, state }) => ({ state, hours: operationHours(row) }));
  if (timed.some(({ state, hours }) => state === 'opened' && !hours)) return null;
  const schedules = timed.flatMap(({ hours }) => hours ? [hours] : []);
  if (!schedules.length) return null;
  return {
    start: schedules.map(([start]) => start).sort()[0],
    end: schedules.map(([, end]) => end).sort().at(-1),
  };
}

function operationPeriod({ time, eveningMarker }, rows) {
  const alpine = rows.filter(({ type }) => LIFT_TYPES.has(type) || type?.startsWith('DOWNHILL_SKIING_'));
  const operations = alpine.length ? alpine : rows.filter(({ type }) => type === 'LINK');
  // The provider emits maj_soir during the ski day as well. A live opening
  // takes precedence, and only the published evening schedule is a next-day plan.
  if (alpine.some(({ state }) => state === 'opened')) return 'day';
  const schedules = operations.flatMap(({ row, state }) => {
    if (!state || state === 'out_period') return [];
    const hours = operationHours(row);
    return hours ? [hours] : [];
  });
  const beforeOpening = schedules.length ? schedules.every(([start]) => time < start) : eveningMarker && time < '08:00';
  const afterClosing = schedules.length ? schedules.every(([, end]) => time >= end) : time >= '17:00';
  const planned = operations.some(({ state }) => state === 'scheduled' || (!alpine.length && state === 'opened'));
  if (afterClosing && eveningMarker && planned) return 'plan';
  return beforeOpening || afterClosing ? null : 'day';
}

export function parseLumiplan(html, resort, now = new Date(), { evening = false } = {}) {
  const result = emptyResult(resort);
  const bulletin = lumiplanBulletin(html, resort, now);
  if (!bulletin) return result;
  const { document, date, time, reportedAt, eveningMarker } = bulletin;
  if (!evening && resort.slug === 'meribel') readMeribelSnow(document, resort, date, now, result);
  const inventory = divSections(document, 'bloc_pistes_remontees');
  if (inventory.length !== 1) return result;
  const rows = lumiplanRows(inventory[0]);
  const skiHours = pisteWindow(rows);
  const skiDayEnded = skiHours && now.getTime() >= Date.parse(parisTimestamp(date, skiHours.end));
  // Lumiplan refreshes the 10h forecast after midnight with today's stamp.
  // Require both the stamp and local clock to precede the first piste.
  const beforeOpening = skiHours && date === parisDate(now) && time < skiHours.start &&
    now.getTime() < Date.parse(parisTimestamp(date, skiHours.start));
  if (beforeOpening) result.pisteDayPending = true;
  if (skiDayEnded && date === parisDate(now)) result.pisteDayEnded = true;
  if (evening) {
    const forecast = spanTexts(document, 'intro_maj_nuit').some(text => /\bprevisions? d['’]ouvertures?\b/.test(normalized(text)));
    if (!eveningMarker || !forecast) return result;
    if (beforeOpening) {
      if (!spanTexts(document, 'intro_maj_nuit').some(text =>
        /\bprevisions? d['’]ouvertures? pour 10\s*h\b/.test(normalized(text)))) return result;
    } else if (!skiDayEnded || time < skiHours.end) return result;
  } else if (skiHours ? time < skiHours.start || time >= skiHours.end : operationPeriod(bulletin, rows) !== 'day') {
    return result;
  }
  const period = evening ? 'plan' : 'day';
  const operatingDate = period === 'plan' && !beforeOpening ? nextDate(date) : date;
  const records = { pistes: new Map(), lifts: new Map() };
  const malformed = new Set();
  for (const { row, type, state } of rows) {
    const colour = /^(?:DOWNHILL_SKIING_)(GREEN|BLUE|RED|BLACK)$/.exec(type ?? '')?.[1]?.toLowerCase();
    const category = colour ? 'pistes' : LIFT_TYPES.has(type) ? 'lifts' : null;
    if (!category) continue;
    const name = cleanHtml(row.match(/<span\b[^>]*class=["'][^"']*\bnom\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '');
    if (!name || !state) { malformed.add(category); continue; }
    const openingTag = row.match(/^<div\b[^>]*>/i)?.[0] ?? '';
    const sourceId = htmlAttribute(openingTag, 'data-poi-id') || htmlAttribute(openingTag, 'data-id') || htmlAttribute(openingTag, 'id');
    const key = sourceId ? `id:${sourceId}` : `${type}:${normalized(name)}`;
    const previous = records[category].get(key);
    if (previous && (previous.type !== type || previous.state !== state)) malformed.add(category);
    records[category].set(key, { type, colour, state });
  }
  for (const [field, unit] of [['pistes', 'pistes'], ['lifts', 'liften']]) {
    const total = records[field].size;
    if (malformed.has(field) || total < 1 || total > 1000) continue;
    const items = [...records[field].values()];
    const available = item => item.state === 'opened' || (period === 'plan' && item.state === 'scheduled');
    const open = items.filter(available).length;
    const byColour = field === 'pistes' ? Object.fromEntries(PISTE_COLOURS.map(colour => {
      const group = items.filter(item => item.colour === colour);
      return [colour, { open: group.filter(available).length, total: group.length }];
    })) : null;
    result[field] = {
      open, total, date, operatingDate, period,
      ...(byColour ? { byColour } : {}),
      reportedAt, source: 'Lumiplan', sourceUrl: period === 'plan' ? resort.operationsUrl.replace('isSoir=false', 'isSoir=true') : resort.operationsUrl,
      unit, scope: resort.operationsScope, priority: 0, retained: false,
    };
  }
  return result;
}

const PLAN_MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout',
  'septembre', 'octobre', 'novembre', 'decembre'];

export function parseConnectionPlans(html, resort, now = new Date()) {
  const bulletin = lumiplanBulletin(html, resort, now);
  if (!bulletin?.eveningMarker || bulletin.date !== parisDate(now)) return [];
  const [inventory, extra] = divSections(bulletin.document, 'bloc_pistes_remontees');
  if (!inventory || extra || operationPeriod(bulletin, lumiplanRows(inventory)) !== 'plan') return [];
  const operatingDate = nextDate(bulletin.date);
  const sourceUrl = resort.operationsUrl.replace('isSoir=false', 'isSoir=true');
  return divSections(inventory, 'meteo_card').flatMap(sector => {
    const heading = normalized(divSections(sector, 'bloc_title')[0]);
    const origin = resort.slug === 'meribel'
      ? heading.startsWith('meribel-mottaret') ? 'Méribel Mottaret'
        : heading.startsWith('meribel-alpina') ? 'Méribel Centre' : null
      : heading.startsWith('orelle') ? 'Orelle' : resort.name;
    if (!origin) return [];
    return divSections(sector, 'POI_info').flatMap(row => {
      if (!/image\/type\/LINK\.svg/i.test(divSections(row, 'poi_type_picto')[0] ?? '')) return [];
      const [name] = spanTexts(row, 'nom');
      const parts = name?.split(/\s+via\s+/i);
      if (parts?.length !== 2) return [];
      const places = parts[0].split(/\s*=>\s*/);
      const states = [...row.matchAll(/image\/etats\/lp_runway_trail_([a-z_]+)\.svg/gi)];
      const state = states.length === 1 ? states[0][1] : '';
      const message = normalized(spanTexts(row, 'message').join(' '));
      const opening = /^ouverture le (\d{1,2}) ([a-z]+) (\d{4})\b/.exec(message);
      const month = opening ? PLAN_MONTHS.indexOf(opening[2]) + 1 : 0;
      const explicitlyDated = /^ouverture le\b/.test(message);
      const openingDate = month && `${opening[3]}-${String(month).padStart(2, '0')}-${opening[1].padStart(2, '0')}`;
      const planned = (state === 'opened' || state === 'scheduled') &&
        (!explicitlyDated || openingDate === operatingDate);
      return [{ from: places.length === 2 ? places[0] : origin, to: places.at(-1), via: parts[1],
        planned, date: operatingDate, sourceUrl }];
    });
  });
}

export async function collectConnectionPlans({ fetchFn = fetch, now = new Date() } = {}) {
  const results = await Promise.allSettled(RESORTS.map(async resort => {
    const url = resort.operationsUrl.replace('isSoir=false', 'isSoir=true');
    return parseConnectionPlans(await fetchPayload(fetchFn, url, 'html'), resort, now);
  }));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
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

const frenchMonths = 'janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre'.split(' ');

// Station bulletin on Skipass. A return to the resort can be possible in only
// some sectors. "Not guaranteed" is not a confirmed closure.
export function parseSkipassDescent(html, resort, now = new Date()) {
  const page = sourceHtml(html);
  const heading = page.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (!heading?.includes(`href="/stations/${resort.slug}.html"`)) return null;
  const stamp = normalized(page.match(/<div class="dateline">([^<]+)<\/div>/i)?.[1]);
  const parts = /^derniere mise a jour le (\d{1,2}) ([a-z]+) (\d{4}) a (\d{2}:\d{2})$/.exec(stamp);
  if (!parts) return null;
  const [, d, month, year, time] = parts;
  const m = frenchMonths.indexOf(month) + 1;
  const date = validDate(`${year}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`, parisDate(now));
  const reportedAt = date && parisTimestamp(date, time);
  if (!reportedAt || Date.parse(reportedAt) > now.getTime()) return null;
  const blocks = page.split(/<h4>\s*Retour skis aux pieds\s*<\/h4>/i);
  if (blocks.length !== 2) return null;
  const row = /^\s*<img\b[^>]*\bsrc="\/c\/i\/meteo\/return-([012])\.png"[^>]*>\s*([^<]+)/i.exec(blocks[1]);
  if (!row) return null;
  const text = normalized(row[2]);
  let status;
  if (row[1] === '2' && text === "l'ensemble des secteurs de la station est assure") status = 'open';
  if (row[1] === '1' && text.startsWith('partiel:')) status = 'partial';
  if (row[1] === '0' && text === "le retour n'est pas assure ou n'existe pas") status = 'unconfirmed';
  if (!status) return null;
  return { status, date, reportedAt, source: 'Skipass', sourceUrl: resort.descentUrl,
    fetchedAt: now.toISOString(), retained: false };
}

function forecastFrom(payload, now) {
  const daily = payload?.daily;
  if (payload?.daily_units?.snowfall_sum !== 'cm' || !Array.isArray(daily?.time) || !Array.isArray(daily?.snowfall_sum)
      || daily.time.length !== 7 || daily.snowfall_sum.length !== 7) return null;
  const firstMs = Date.parse(`${parisDate(now)}T00:00:00Z`);
  const gusts = payload.daily_units.wind_gusts_10m_max === 'km/h' &&
    Array.isArray(daily.wind_gusts_10m_max) && daily.wind_gusts_10m_max.length === daily.time.length
    ? daily.wind_gusts_10m_max : [];
  const forecast = daily.time.map((date, index) => {
    const expected = new Date(firstMs + index * 86400000).toISOString().slice(0, 10);
    const cm = daily.snowfall_sum[index];
    const gustKmh = gusts[index];
    if (date !== expected || !Number.isFinite(cm) || cm < 0 || cm > 500) return null;
    return { date, cm, gustKmh: Number.isFinite(gustKmh) && gustKmh >= 0 && gustKmh <= 400 ? gustKmh : null };
  });
  return forecast.every(Boolean) ? forecast : null;
}

export async function collectResort(resort, { fetchFn = fetch, now = new Date() } = {}) {
  const forecastQuery = new URLSearchParams({
    latitude: resort.lat, longitude: resort.lon, elevation: resort.heights[1],
    daily: 'snowfall_sum,wind_gusts_10m_max', wind_speed_unit: 'kmh', timezone: 'Europe/Paris', forecast_days: '7',
  });
  const responses = await Promise.allSettled([
    fetchPayload(fetchFn, resort.primaryUrl, 'html'),
    fetchPayload(fetchFn, resort.operationsUrl, 'html'),
    fetchPayload(fetchFn, `https://api.open-meteo.com/v1/forecast?${forecastQuery}`, 'json'),
    fetchPayload(fetchFn, resort.descentUrl, 'html'),
  ]);
  const official = responses[0].status === 'fulfilled' ? parseOfficial(responses[0].value, resort, now) : emptyResult(resort);
  const operations = responses[1].status === 'fulfilled' ? parseLumiplan(responses[1].value, resort, now) : emptyResult(resort);
  const result = emptyResult(resort);
  const today = parisDate(now);
  result.measurements = official.measurements.map((measurement, slot) =>
    selectMeasurement(measurement, operations.measurements[slot], today, resort.slug));
  result.descent = responses[3].status === 'fulfilled' ? parseSkipassDescent(responses[3].value, resort, now) : null;
  // Compact diagnostics distinguish an unavailable source from changed markup.
  // These are API metadata only; the normal dashboard stays uncluttered.
  result.sourceStatus = Object.fromEntries(['official', 'operations', 'forecast', 'descent'].map((name, i) => {
    const response = responses[i];
    if (response.status === 'rejected') return [name, { status: 'unavailable', reason: String(response.reason?.message || 'Fetch failed').slice(0, 120) }];
    if (name === 'descent') return [name, { status: result.descent ? 'parsed' : 'unrecognized' }];
    if (i !== 1) return [name, { status: 'received' }];
    return [name, { status: operations.pistes || operations.lifts || operations.measurements.some(Boolean) ? 'parsed' : 'unrecognized',
      characters: response.value.length,
      heading: cleanHtml(response.value.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '').slice(0, 100),
      report: cleanHtml(response.value.match(/<span\b[^>]*class=["'][^"']*\bintro_maj\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '').slice(0, 80)
    }];
  }));
  // The provider refused production Worker requests. Keep its offline parser for
  // attributed last-known records, but do not continue requesting the blocked host.
  result.sourceStatus.backup = { status: 'disabled', reason: 'Provider rejects Worker requests (HTTP 403)' };
  result.fresh = official.fresh.map((value, slot) =>
    result.measurements[slot] === official.measurements[slot] ? value : null);
  result.pistes = operations.pistes;
  result.lifts = operations.lifts;
  if (operations.pisteDayEnded || operations.pisteDayPending) {
    if (operations.pisteDayEnded) result.pisteDayEnded = true;
    const eveningUrl = resort.operationsUrl.replace('isSoir=false', 'isSoir=true');
    const evening = await fetchPayload(fetchFn, eveningUrl, 'html').catch(() => null);
    if (evening !== null) {
      const plan = parseLumiplan(evening, resort, now, { evening: true });
      const expectedDay = operations.pisteDayPending ? today : nextDate(today);
      if (plan.pistes?.operatingDate === expectedDay) result.pistes = plan.pistes;
      if (plan.lifts?.operatingDate === expectedDay) result.lifts = plan.lifts;
      if (result.pistes || result.lifts) result.sourceStatus.operations.status = 'parsed';
    }
  }
  result.snow24h = official.snow24h;
  result.lastSnowfall = official.lastSnowfall ?? operations.lastSnowfall;
  result.forecast = responses[2].status === 'fulfilled' ? forecastFrom(responses[2].value, now) : null;
  return result;
}
