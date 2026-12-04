export const CONNECTIONS_SOURCE = 'https://www.les3vallees.com/en/live/lifts-and-trails-opening';

const RESORT_NAMES = new Map([
  ['Val Thorens', 'Val Thorens'],
  ['Les Menuires', 'Les Menuires'],
  ['Méribel Centre', 'Méribel Centre'],
  ['Méribel Mottaret', 'Méribel Mottaret'],
  ['Méribel Mottaret & Méribel Centre', 'Méribel'],
  ['Courchevel', 'Courchevel'],
  ['Orelle', 'Orelle'],
]);
const STATUSES = new Map([
  ['Opened', 'open'],
  ['Closed', 'closed'],
  ['Forecast', 'planned'],
  ['Closed (off season)', 'off-season'],
]);
const TIME = /\b(?:[01]\d|2[0-3]):[0-5]\d\b/g;
const MAX_BYTES = 3 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 7000;

function text(value = '') {
  const entities = { amp: '&', apos: "'", quot: '"', nbsp: ' ', '#39': "'", '#160': ' ' };
  return value.replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|apos|quot|nbsp|#39|#160);/g, (_, key) => entities[key])
    .replace(/\s+/g, ' ').trim();
}

export function parseConnections(html) {
  // This section contains directed connections. Other tables on the page list
  // general pistes and lifts, and their headline counts include forecast openings.
  const section = html.match(/<span class="prl__state-action-name">\s*3 Vallées links\s*<\/span>([\s\S]*?)(?=<span class="prl__state-action-name">|$)/)?.[1];
  if (!section) return [];
  const routes = new Map();
  for (const fragment of section.split('<div class="prl__state-table-item">').slice(1)) {
    const header = fragment.match(/<button\b[^>]*class="prl__state-table-action\b[^"]*"[^>]*>([\s\S]*?)<\/button>/)?.[1];
    if (!header) continue;
    const names = header.match(/<span class="prl__state-table-action-name">\s*<span>([^<]+)<\/span>[\s\S]*?<\/svg>\s*<span>([^<]+)<\/span>/);
    const from = RESORT_NAMES.get(text(names?.[1]));
    const to = RESORT_NAMES.get(text(names?.[2]));
    if (!from || !to || from === to) continue;

    const links = fragment.split('<div class="prl__state-table-sub-item">').slice(1).map(item => {
      const label = item.match(/<span class="prl__state-table-sub-label-name">([\s\S]*?)<\/p>/)?.[1];
      const name = text(label?.split(/<strong\b/i, 1)[0]).replace(/^Via\s+/i, '').replace(/\s*-\s*$/, '');
      const status = STATUSES.get(text(item.match(/<span class="tag tag--[^"]+"[^>]*>([^<]+)<\/span>/)?.[1])) || 'unknown';
      const schedule = text(item.match(/<span class="prl__state-table-sub-label-schedule">([^<]+)<\/span>/)?.[1]).match(TIME);
      const [opensAt, closesAt] = schedule?.length === 2 && schedule[0] < schedule[1] ? schedule : [null, null];
      if (!name || name.length > 110) return null;
      const kind = /\bpiste\b/i.test(name) ? 'piste'
        : /\b(?:funitel|gondola|chairtlift|chairlift|cable car|ski tow|lift|funicular|rope tow)\b/i.test(name) ? 'lift' : 'unknown';
      return { name, kind, status, opensAt, closesAt };
    }).filter(Boolean);
    if (!links.length) continue;

    // Drop contradictory duplicate entries instead of reporting them as open.
    const key = `${from} → ${to}`;
    const route = routes.get(key) || { from, to, links: new Map() };
    for (const link of links) {
      const previous = route.links.get(link.name);
      if (!previous) route.links.set(link.name, link);
      else if (previous.status !== link.status || previous.opensAt !== link.opensAt || previous.closesAt !== link.closesAt) {
        route.links.set(link.name, { ...link, status: 'unknown', opensAt: null, closesAt: null });
      }
    }
    routes.set(key, route);
  }
  return Array.from(routes.values(), route => ({ ...route, links: Array.from(route.links.values()) }));
}

function connectionKey(route, link) {
  return JSON.stringify([route.from, route.to, link.name]);
}

export function mergeConnectionDay(previous, current, date) {
  const saved = previous?.date === date ? previous : null;
  if (!current) return saved;
  const opened = new Set(saved?.opened ?? []);
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(current.checkedAt));
  for (const route of current.routes) {
    for (const link of route.links) {
      if (link.status === 'open' && (!link.opensAt || (localTime >= link.opensAt && localTime < link.closesAt))) {
        opened.add(connectionKey(route, link));
      }
    }
  }
  const [latest, earlier] = !saved || current.checkedAt >= saved.snapshot.checkedAt
    ? [current, saved?.snapshot] : [saved.snapshot, current];
  const routes = latest.routes.map(route => ({ ...route, links: [...route.links] }));
  for (const route of earlier?.routes ?? []) {
    const active = routes.find(candidate => candidate.from === route.from && candidate.to === route.to);
    const missing = route.links.filter(link => opened.has(connectionKey(route, link)) &&
      !active?.links.some(candidate => candidate.name === link.name));
    if (!missing.length) continue;
    const retained = missing.map(link => ({ ...link, status: 'unknown' }));
    if (active) active.links.push(...retained);
    else routes.push({ ...route, links: retained });
  }
  return { date, snapshot: { checkedAt: latest.checkedAt, routes }, opened: [...opened] };
}

function folded(value) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function viaName(value) {
  return folded(value)
    .replace(/^(?:telecabine|telesiege|telepherique|teleski|funitel|piste|tc|tsd|tsf|tph|tk) /, '')
    .replace(/ (?:cable car|chairtlift|chairlift|gondola|funitel|ski tow|piste|lift|funicular|rope tow)$/, '')
    .replace(/^(?:de la|de l|du|des|de) /, '');
}

export function connectionReport(day, plans, live) {
  if (!day) return null;
  const tomorrow = new Date(Date.parse(day.date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const knownOpen = new Set(day.opened);
  const routes = day.snapshot.routes.map(route => {
    const from = folded(route.from);
    const to = folded(route.to);
    return { ...route, links: route.links.map(link => {
      const via = viaName(link.name);
      const matching = plans.filter(plan => {
        const destination = folded(plan.to);
        return plan.date === tomorrow && folded(plan.from) === from && viaName(plan.via) === via
          && (destination === to || (to === 'meribel' && ['meribel centre', 'meribel mottaret'].includes(destination)));
      });
      const confirmed = matching.length && matching.every(plan => plan.planned);
      return { ...link, status: live ? link.status : 'unknown',
        openedToday: knownOpen.has(connectionKey(route, link)),
        ...(confirmed ? { plannedFor: tomorrow, planSource: matching[0].sourceUrl } : {}),
      };
    }) };
  });
  return { date: day.date, checkedAt: day.snapshot.checkedAt, live, routes };
}

export async function collectConnections({ fetchFn = fetch, now = new Date() } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchFn(CONNECTIONS_SOURCE, {
      signal: controller.signal,
      redirect: 'manual',
      headers: { Accept: 'text/html', 'Accept-Language': 'en' },
    });
    if (!response.ok || !response.body?.getReader) {
      console.warn('Connections source did not return a readable page:', response.status);
      return null;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let html = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          controller.abort();
          return null;
        }
        html += decoder.decode(value, { stream: true });
      }
    } finally {
      reader.releaseLock();
    }
    const routes = parseConnections(html + decoder.decode());
    if (routes.length) return { checkedAt: now.toISOString(), routes };
    console.warn('Connections source format not recognized.');
    return null;
  } catch (error) {
    console.warn('Connections source unavailable:', error.message);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
