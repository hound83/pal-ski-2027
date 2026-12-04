import { RESORTS, collectResort, parisDate } from './sources.js';
import { mergeStoredReport, seedStoredReport, applyStoredReport, validDate } from './observations.js';
import initialObservations from '../data/initial-observations.json';

const STORAGE_KEY = 'last-valid-v1';
const INITIAL_OBSERVATIONS_KEY = 'initial-observations-2026-12-04';
const CACHE_VERSION = 'sources-and-persistence-v4';

// This binding is private to the Worker. No public route accepts observations.
// SQLite-backed Durable Objects support this transactional key/value interface.
export class SnowObservations {
  constructor(ctx) { this.ctx = ctx; }

  async fetch(request) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/merge') {
      return new Response('Not found', { status: 404 });
    }
    const { resorts, date } = await request.json();
    const today = parisDate();
    // A source request can start just before midnight and finish afterwards.
    if (!Array.isArray(resorts) || !validDate(date, today)) return new Response('Invalid report', { status: 400 });
    const state = await this.ctx.storage.transaction(async txn => {
      const previous = await txn.get(STORAGE_KEY);
      const initialized = await txn.get(INITIAL_OBSERVATIONS_KEY);
      // These are actual captured source reports with their original report and
      // retrieval timestamps. Merge them once, then let live reports take over.
      const baseline = initialized ? previous : seedStoredReport(previous, initialObservations, today);
      const next = mergeStoredReport(baseline, resorts, today);
      if (JSON.stringify(previous) !== JSON.stringify(next)) await txn.put(STORAGE_KEY, next);
      if (!initialized) await txn.put(INITIAL_OBSERVATIONS_KEY, true);
      return await txn.get(STORAGE_KEY);
    });
    return Response.json({ state });
  }
}

export async function buildReport(env, { now = new Date(), fetchFn = fetch } = {}) {
  const date = parisDate(now);
  const resorts = await Promise.all(RESORTS.map(resort => collectResort(resort, { now, fetchFn })));
  // The same captured fallback is available while central storage is unreachable.
  // It is still marked retained; only a successful live source makes data fresh.
  let state = seedStoredReport(null, initialObservations, date);
  let persistence = 'unavailable';
  try {
    if (env.SNOW_OBSERVATIONS) {
      const id = env.SNOW_OBSERVATIONS.idFromName('pal-ski-2027');
      const stub = env.SNOW_OBSERVATIONS.get(id);
      const response = await stub.fetch('https://observations.internal/merge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resorts, date })
      });
      if (!response.ok) throw new Error('Observation storage rejected the report');
      const payload = await response.json();
      if (payload.state?.schemaVersion !== 1 || !Array.isArray(payload.state.resorts)) throw new Error('Invalid stored report');
      state = payload.state;
      persistence = 'durable';
    }
  } catch (error) {
    console.warn('Snow observation persistence unavailable:', error.message);
  }
  return { date, updatedAt: now.toISOString(), persistence, resorts: applyStoredReport(resorts, state, date) };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/report') return env.ASSETS.fetch(request);
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    const key = new Request(url.origin + '/api/report?schema=' + CACHE_VERSION + '&date=' + parisDate());
    let response = await caches.default.match(key);
    if (!response) {
      response = Response.json(await buildReport(env), { headers: { 'Cache-Control': 'public, max-age=900' } });
      ctx.waitUntil(caches.default.put(key, response.clone()).catch(() => {}));
    }
    return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
  },

  async scheduled(_controller, env, ctx) {
    // Capture observations even when nobody has the app open.
    ctx.waitUntil(buildReport(env));
  }
};

