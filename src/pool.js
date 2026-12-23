import { parisDate } from './sources.js';
import { estimate, projectionValid } from '../public/snow-model.js';

const DAY = '2027-03-31';
const KEY = 'snow-pool-' + DAY;
const COOKIE = '__Host-pal-pool';
const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
const MAX_BYTES = 1024;
const MAX_ENTRIES = 100;
const MAX_WRITES_PER_MINUTE = 12;

function reply(payload, status = 200, headers = {}) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

// Bound streamed input too. A missing Content-Length must not bypass the limit.
async function readInput(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > MAX_BYTES) return null;
  const reader = request.body.getReader();
  const buf = new Uint8Array(MAX_BYTES);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > buf.length - length) {
      await reader.cancel();
      return null;
    }
    buf.set(value, length);
    length += value.length;
  }
  try { return JSON.parse(new TextDecoder().decode(buf.subarray(0, length))); }
  catch { return null; }
}

function validate(input, method) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { id, low, high } = input;
  if (method !== 'POST' && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) return null;
  if (method === 'DELETE') return Object.keys(input).length === 1 ? { id } : null;
  if (Object.keys(input).length !== (method === 'POST' ? 3 : 4)) return null;
  const who = typeof input.who === 'string' ? input.who.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
  if (who.length > 20 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’_-]*$/u.test(who) ||
      /^pal(?:[ ._-]*projectie)?$/i.test(who)) return null;
  if (![low, high].every(x => Number.isInteger(x) && x >= 0 && x <= 999)) return null;
  return { id, who, low, high };
}

// Only this boundary handles the private cookie. Never forward the browser's
// cookies, arbitrary headers, URL parameters or a caller-provided identity.
export async function handlePool(request, env) {
  const { method, headers } = request;
  if (!METHODS.includes(method)) return reply({ error: 'Ongeldige actie.' }, 405, { Allow: METHODS.join(', ') });
  let input;
  if (method !== 'GET') {
    if (headers.get('Origin') !== new URL(request.url).origin ||
        (headers.has('Sec-Fetch-Site') && headers.get('Sec-Fetch-Site') !== 'same-origin')) {
      return reply({ error: 'Gebruik het formulier op de website.' }, 403);
    }
    if (headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply({ error: 'Ongeldig verzoek.' }, 415);
    }
    input = validate(await readInput(request), method);
    if (!input) return reply({ error: 'Kies een bijnaam van maximaal 20 tekens en vul hele centimeters in van 0 t/m 999.' }, 400);
  }
  const key = headers.get('Cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const prior = /^[a-f0-9-]{36}$/.test(key ?? '') ? key : null;
  const token = prior || (method === 'POST' ? crypto.randomUUID() : null);
  if (!token && method !== 'GET') return reply({ error: 'Wijzigen kan alleen in de oorspronkelijke browser.' }, 403);
  const internal = new Headers();
  if (token) internal.set('X-Pool-Owner', await digest(token));
  if (input) {
    // A rotating counter shared by users of one address, independent of the cookie.
    const minute = Math.floor(Date.now() / 60000);
    internal.set('X-Pool-Rate', await digest(minute + ':' + (headers.get('CF-Connecting-IP') || 'local')));
  }
  try {
    const namespace = env.SNOW_OBSERVATIONS;
    const stub = namespace.get(namespace.idFromName('pal-ski-2027'));
    const response = await stub.fetch('https://observations.internal/pool', {
      method, headers: internal, body: input ? JSON.stringify(input) : undefined,
    });
    if (prior || !token || !response.ok) return response;
    const output = new Response(response.body, response);
    output.headers.set('Set-Cookie', COOKIE + '=' + token + '; Path=/; Max-Age=15552000; HttpOnly; Secure; SameSite=Strict');
    return output;
  } catch {
    return reply({ error: 'De sneeuwpool is tijdelijk niet bereikbaar. Probeer het opnieuw.' }, 503);
  }
}

const empty = () => ({ entries: [], actual: null, forecast: null });
function standings(state, owner, closed) {
  const { actual, forecast } = state;
  const score = ({ low, high }) => actual
    ? Math.round((Math.abs(actual.low - low) + Math.abs(actual.high - high)) * 100) / 100 : null;
  // Whitelist the public fields. In particular do not expose the owner digest.
  const entries = state.entries.map(({ id, who, low, high, owner: author }) => ({
    id, who, low, high, mine: author === owner, score: score({ low, high }),
  }));
  if (actual) entries.sort((a, b) => a.score - b.score);
  return {
    date: DAY, closed, actual, entries,
    forecast: forecast && { ...forecast, score: score(forecast) },
  };
}

export async function poolStorage(request, storage, now = new Date()) {
  const method = request.method;
  const owner = request.headers.get('X-Pool-Owner');
  const closed = parisDate(now) >= DAY;
  if (method === 'GET') return reply(standings(await storage.get(KEY) ?? empty(), owner, closed));
  if (closed) return reply({ error: 'De inschrijving is gesloten.' }, 409);
  if (!owner || !METHODS.includes(method)) return reply({ error: 'Ongeldige actie.' }, 403);
  const input = validate(await request.json(), method);
  if (!input) return reply({ error: 'Ongeldige inzending.' }, 400);
  const rateKey = request.headers.get('X-Pool-Rate');
  const minute = Math.floor(now.getTime() / 60000);
  return storage.transaction(async txn => {
    const state = await txn.get(KEY) ?? empty();
    if (state.actual) return reply({ error: 'De inschrijving is gesloten.' }, 409);
    if (state.minute !== minute) { state.minute = minute; state.writes = {}; }
    const count = state.writes[rateKey] ?? 0;
    if (count >= MAX_WRITES_PER_MINUTE) return reply({ error: 'Veel wijzigingen. Probeer het over een minuut nog eens.' }, 429);
    const entries = state.entries;
    const index = entries.findIndex(entry => entry.id === input.id);
    if (method !== 'POST' && entries[index]?.owner !== owner) {
      return reply({ error: 'Deze inzending is verwijderd of hoort bij een andere browser.' }, 403);
    }
    if (method === 'DELETE') {
      entries.splice(index, 1);
    } else {
      if (entries.some((entry, i) => i !== index && entry.who.toLowerCase() === input.who.toLowerCase())) {
        return reply({ error: 'Die bijnaam is al gekozen. Probeer een andere.' }, 409);
      }
      if (method === 'POST' && entries.length >= MAX_ENTRIES) return reply({ error: 'De sneeuwpool is vol.' }, 409);
      entries[method === 'POST' ? entries.length : index] = {
        ...input, id: input.id || crypto.randomUUID(), owner,
      };
    }
    state.writes[rateKey] = count + 1;
    await txn.put(KEY, state);
    return reply(standings(state, owner, false), method === 'POST' ? 201 : 200);
  });
}

// Private report pipeline only. Freeze the last valid pre-trip benchmark,
// then the first complete, same-day reading at the two official stations.
export async function settlePool(storage, resorts, date, now = new Date()) {
  if (date > DAY || date !== parisDate(now)) return;
  const resort = resorts.find(x => x.slug === 'val-thorens');
  if (!resort || ![0, 1].every(i => projectionValid(resort.measurements?.[i], resort.slug, i, date))) return;
  const days = (Date.parse(DAY) - Date.parse(date)) / 86400000;
  const [low, high] = [0, 1].map(i => days === 0 ? resort.measurements[i].cm : estimate(resort, i, days, date)?.estimate);
  if (![low, high].every(x => Number.isFinite(x) && x >= 0)) return;
  await storage.transaction(async txn => {
    const state = await txn.get(KEY) ?? empty();
    if (state.actual) return;
    if (date === DAY) {
      state.actual = { date, low, high };
    } else {
      const last = state.forecast;
      if (last && (last.date > date || (last.date === date && last.low === low && last.high === high))) return;
      state.forecast = { date, low, high };
    }
    await txn.put(KEY, state);
  });
}
