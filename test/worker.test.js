import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as miniflare from 'miniflare';
import { RESORTS, parisDate } from '../src/sources.js';

const root = fileURLToPath(new URL('../', import.meta.url));

// Every upstream response is local: this test must never depend on live weather.
async function fixtureResponses() {
  const entries = await Promise.all(RESORTS.flatMap(resort => ['official', 'backup'].map(async kind => {
    let text = await readFile(new URL(`./fixtures/${kind}-${resort.slug}.html`, import.meta.url), 'utf8');
    // Synthetic explicit 24h observation exercises that volatile field; the
    // real fixture's "Last snowfall" event must not be interpreted as 24h.
    if (kind === 'official' && resort.slug === 'val-thorens') {
      text = text.replace('</table>', '<tr><th>Fresh snow 24h</th><td>2 cm</td><td>4 cm</td></tr></table>');
    }
    return [kind === 'official' ? resort.primaryUrl : resort.backupUrl, text];
  })));
  return new Map(entries);
}

function currentDatedHtml(text) {
  const [year, month, day] = parisDate().split('-');
  return text.replaceAll('04/12/2026', `${day}/${month}/${year}`)
    .replaceAll('04-12-2026', `${day}-${month}-${year}`)
    .replace(/\|\s*\d{2}:\d{2}/g, '| 00:00');
}

function runtimeOptions(persistPath, outboundService) {
  const options = {
    name: 'pal-ski-persistence-test',
    modules: ['worker.js', 'sources.js', 'observations.js'].map(file => ({
      type: 'ESModule', path: join(root, 'src', file),
    })),
    modulesRoot: root,
    compatibilityDate: '2026-12-04',
    durableObjects: { SNOW_OBSERVATIONS: { className: 'SnowObservations', useSQLite: true } },
    // Disable the response cache: a cached response must not make a broken
    // persistence implementation appear to survive the runtime restart.
    cacheAPI: false,
    cf: false,
    serviceBindings: { ASSETS: () => new Response('Not found', { status: 404 }) },
    outboundService,
  };
  // Wrangler currently brings Miniflare 5, whose documented converter accepts
  // the v4 Worker options but persists resources under a single root path.
  if (miniflare.convertV4MiniflareOptions) {
    return miniflare.convertV4MiniflareOptions({ ...options, resourcePersistencePath: persistPath });
  }
  return { ...options, durableObjectsPersist: persistPath };
}

test('SQLite storage survives a full runtime restart and source failure; public requests cannot seed it', { timeout: 60000 }, async () => {
  const persistPath = await mkdtemp(join(tmpdir(), 'pal-ski-observations-'));
  const fixtures = await fixtureResponses();
  let upstreamFailed = false;
  let upstreamRequests = 0;
  let runtime;
  const upstream = async request => {
    upstreamRequests++;
    if (upstreamFailed) return new Response('Upstream temporarily unavailable', { status: 503 });
    const url = new URL(request.url);
    if (url.hostname === 'api.open-meteo.com') {
      const start = Date.parse(`${parisDate()}T00:00:00Z`);
      return Response.json({ daily_units: { snowfall_sum: 'cm' }, daily: {
        time: Array.from({ length: 7 }, (_, index) => new Date(start + index * 86400000).toISOString().slice(0, 10)),
        snowfall_sum: [1, 2, 0, 0, 3, 0, 0],
      } });
    }
    const fixture = fixtures.get(url.href);
    return fixture ? new Response(currentDatedHtml(fixture), { headers: { 'Content-Type': 'text/html' } })
      : new Response('No fixture for this source', { status: 503 });
  };

  try {
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, upstream));
    const firstResponse = await runtime.dispatchFetch('https://ski.example/api/report');
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    assert.equal(first.persistence, 'durable');
    const original = first.resorts.find(resort => resort.slug === 'meribel');
    assert.deepEqual(original.depth, [20, 145]);
    assert.equal(original.measurements[0].retained, false);
    assert.equal(original.measurements[0].source, 'Sneeuwhoogte.nl');
    assert.equal(original.forecast.length, 7);
    assert.ok(first.resorts.some(resort => resort.fresh.some(Number.isFinite)));

    // A user-supplied body cannot reach the private merge method, including
    // via similarly named API paths. Reject before fetching any upstream.
    const poison = JSON.stringify({ date: parisDate(), resorts: first.resorts.map(resort => ({
      ...resort, measurements: resort.measurements.map(value => value && ({ ...value, cm: 999 })),
    })) });
    const requestsBeforeWrites = upstreamRequests;
    const denied = await runtime.dispatchFetch('https://ski.example/api/report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: poison,
    });
    assert.equal(denied.status, 405);
    assert.equal(denied.headers.get('Allow'), 'GET, HEAD');
    for (const path of ['/api/merge', '/api/observations/merge', '/merge']) {
      const response = await runtime.dispatchFetch(`https://ski.example${path}`, { method: 'POST', body: poison });
      assert.equal(response.status, 404, path);
    }
    assert.equal(upstreamRequests, requestsBeforeWrites);

    // Inspect the persisted schema through the private binding, not a public
    // endpoint. Neither forecast nor 24h snowfall belongs in this archive.
    const namespace = await runtime.getDurableObjectNamespace('SNOW_OBSERVATIONS');
    const stub = namespace.get(namespace.idFromName('pal-ski-2027'));
    const storedResponse = await stub.fetch('https://observations.internal/merge', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: parisDate(), resorts: [] }),
    });
    assert.equal(storedResponse.status, 200);
    const { state } = await storedResponse.json();
    for (const resort of state.resorts) {
      assert.equal('forecast' in resort, false);
      assert.equal('fresh' in resort, false);
      assert.equal('snow24h' in resort, false);
    }

    await runtime.dispose();
    runtime = null;
    upstreamFailed = true;
    const requestsBeforeFailure = upstreamRequests;
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, upstream));
    const failedResponse = await runtime.dispatchFetch('https://ski.example/api/report');
    assert.equal(failedResponse.status, 200);
    const failed = await failedResponse.json();
    assert.ok(upstreamRequests > requestsBeforeFailure, 'the second report attempted source requests instead of reading an old response cache');
    assert.equal(failed.persistence, 'durable');
    const retained = failed.resorts.find(resort => resort.slug === 'meribel');
    assert.deepEqual(retained.depth, [20, 145]);
    assert.deepEqual(retained.measurements.map(value => value.date), original.measurements.map(value => value.date));
    assert.deepEqual(retained.measurements.map(value => value.sourceUrl), original.measurements.map(value => value.sourceUrl));
    assert.ok(retained.measurements.every(value => value.retained));
    assert.equal(retained.lastSnowfall.date, original.lastSnowfall.date);
    assert.equal(retained.lifts.open, original.lifts.open);
    assert.equal(retained.lifts.retained, true);
    assert.equal(retained.descent.status, original.descent.status);
    assert.equal(retained.descent.retained, true);
    for (const resort of failed.resorts) {
      assert.equal(resort.forecast, null);
      assert.deepEqual(resort.fresh, [null, null]);
      assert.equal(resort.snow24h, null);
    }
  } finally {
    if (runtime) await runtime.dispose();
    await rm(persistPath, { recursive: true, force: true });
  }
});
