import { RESORTS, collectResort, parisDate } from './sources.js';
import { mergeStoredReport, seedStoredReport, applyStoredReport, selectMeasurement, validDate } from './observations.js';
import { fetchMeteoFrance } from './meteo-france.js';
import { collectConnections } from './connections.js';
import initialObservations from '../data/initial-observations.json';

const STORAGE_KEY = 'last-valid-v1';
const INITIAL_OBSERVATIONS_KEY = 'initial-observations-2026-12-04';
const CACHE_VERSION = 'recent-station-history-v8';
const METEO_CACHE_SECONDS = 3600;
const PRODUCTION_ORIGIN = 'https://pal-ski-2027.hound83.workers.dev';
const CONNECTIONS_CACHE_SECONDS = 120;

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

// Cache the small parsed snapshot, so a busy page does not repeatedly download
// and decompress the national annual archive. Observation times stay unchanged.
async function meteoFranceReport({ now, fetchFn, sourceCache, sourceCacheOrigin, waitUntil }) {
  const key = new Request(`${sourceCacheOrigin}/api/source-cache/meteo-france?year=${parisDate(now).slice(0, 4)}&schema=2`);
  if (sourceCache) {
    try {
      const response = await sourceCache.match(key);
      if (response) {
        const saved = await response.json();
        const age = now.getTime() - Date.parse(saved.downloadedAt);
        if (saved.schemaVersion === 2 && age >= 0 && age < METEO_CACHE_SECONDS * 1000 && Array.isArray(saved.report?.resorts)) {
          return { ...saved.report, sourceStatus: { ...saved.report.sourceStatus, cache: 'hit' } };
        }
      }
    } catch { /* A cache failure must not stop live sources. */ }
  }
  const report = await fetchMeteoFrance({ now, fetchFn });
  if (sourceCache && report.resorts.some(resort => resort.measurements.some(Boolean))) {
    const response = Response.json({ schemaVersion: 2, downloadedAt: now.toISOString(), report }, {
      headers: { 'Cache-Control': `public, max-age=${METEO_CACHE_SECONDS}` },
    });
    const saving = sourceCache.put(key, response).catch(() => {});
    if (waitUntil) waitUntil(saving); else await saving;
  }
  return report;
}

export async function buildReport(env, {
  now = new Date(), fetchFn = fetch, sourceCache = null,
  sourceCacheOrigin = PRODUCTION_ORIGIN, waitUntil = null,
} = {}) {
  const date = parisDate(now);
  const [collected, meteoFrance] = await Promise.all([
    Promise.all(RESORTS.map(resort => collectResort(resort, { now, fetchFn }))),
    meteoFranceReport({ now, fetchFn, sourceCache, sourceCacheOrigin, waitUntil }),
  ]);
  const resorts = collected.map(resort => {
    const alternative = meteoFrance.resorts.find(record => record.slug === resort.slug);
    const measurements = [0, 1].map(slot => selectMeasurement(
      resort.measurements[slot], alternative?.measurements[slot], date, resort.slug,
    ));
    return {
      ...resort,
      measurements,
      archiveHistory: alternative?.history ?? [],
      fresh: resort.fresh.map((value, slot) => measurements[slot] === resort.measurements[slot] ? value : null),
      sourceStatus: { ...resort.sourceStatus, meteoFrance: {
        ...meteoFrance.sourceStatus,
        observationAt: alternative?.measurements[0]?.observedAt ?? null,
        station: alternative?.measurements[0]?.station ?? null,
      } },
    };
  });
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
    if (!['/api/report', '/api/connections'].includes(url.pathname)) return env.ASSETS.fetch(request);
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    if (url.pathname === '/api/connections') {
      const key = new Request(url.origin + '/api/connections?schema=1');
      let response = await caches.default.match(key);
      if (!response) {
        const current = await collectConnections();
        if (!current) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
        response = Response.json(current, { headers: { 'Cache-Control': `public, max-age=${CONNECTIONS_CACHE_SECONDS}` } });
        ctx.waitUntil(caches.default.put(key, response.clone()).catch(() => {}));
      }
      return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
    }
    const key = new Request(url.origin + '/api/report?schema=' + CACHE_VERSION + '&date=' + parisDate());
    let response = await caches.default.match(key);
    if (!response) {
      response = Response.json(await buildReport(env, { sourceCache: caches.default, sourceCacheOrigin: url.origin, waitUntil: promise => ctx.waitUntil(promise) }), { headers: { 'Cache-Control': 'public, max-age=900' } });
      ctx.waitUntil(caches.default.put(key, response.clone()).catch(() => {}));
    }
    return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
  },

  async scheduled(_controller, env, ctx) {
    // Capture observations even when nobody has the app open.
    ctx.waitUntil(buildReport(env, { sourceCache: caches.default, waitUntil: promise => ctx.waitUntil(promise) }));
  }
};

