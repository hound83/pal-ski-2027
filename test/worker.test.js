import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as miniflare from 'miniflare';
import { RESORTS, parisDate } from '../src/sources.js';
import { CONNECTIONS_SOURCE } from '../src/connections.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const initialObservations = JSON.parse(await readFile(new URL('../data/initial-observations.json', import.meta.url), 'utf8'));

// Every upstream response is local: this test must never depend on live weather.
async function fixtureResponses() {
  const entries = await Promise.all(RESORTS.flatMap(resort => ['official', 'operations'].map(async kind => {
    let text = await readFile(new URL(`./fixtures/${kind}-${resort.slug}.html`, import.meta.url), 'utf8');
    // Synthetic explicit 24h observation exercises that volatile field; the
    // real fixture's "Last snowfall" event must not be interpreted as 24h.
    if (kind === 'official' && resort.slug === 'val-thorens') {
      text = text.replace('</table>', '<tr><th>Fresh snow 24h</th><td>2 cm</td><td>4 cm</td></tr></table>');
    }
    return [kind === 'official' ? resort.primaryUrl : resort.operationsUrl, text];
  })));
  return new Map(entries);
}

function currentDatedHtml(text) {
  const [year, month, day] = parisDate().split('-');
  return text.replaceAll('04/12/2026', `${day}/${month}/${year}`)
    .replaceAll('04-12-2026', `${day}-${month}-${year}`)
    .replace(/\|\s*\d{2}:\d{2}/g, '| 00:00')
    .replace(/(Mis à jour le \d{2}\/\d{2}\/\d{4} à) \d{2}:\d{2}/g, '$1 00:00');
}

function runtimeOptions(persistPath, outboundService, withStorage = true) {
  const options = {
    name: 'pal-ski-persistence-test',
    modules: [...['worker.js', 'sources.js', 'observations.js', 'meteo-france.js', 'connections.js',
      'weather.js', 'pool.js', '../public/snow-model.js'].map(file => ({
      type: 'ESModule', path: join(root, 'src', file),
    })), {
      // Wrangler bundles JSON imports. Model the same default export in the
      // unbundled Workerd harness without introducing a live asset request.
      type: 'CommonJS', path: join(root, 'data', 'initial-observations.json'),
      contents: `module.exports = ${JSON.stringify(initialObservations)};`,
    }],
    modulesRoot: root,
    compatibilityDate: '2026-12-04',
    durableObjects: withStorage ? { SNOW_OBSERVATIONS: { className: 'SnowObservations', useSQLite: true } } : {},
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
    if (url.href === CONNECTIONS_SOURCE) {
      return new Response(`<span class="prl__state-action-name">3 Vallées links</span>
        <div class="prl__state-table-item">
          <button class="prl__state-table-action"><span class="prl__state-table-action-name"><span>Les Menuires</span><svg></svg><span>Val Thorens</span></span></button>
          <div class="prl__state-table-sub-item">
            <p><span class="prl__state-table-sub-label-name"><span>Via Example gondola - <strong>Sector</strong></span></span>
              <span class="prl__state-table-sub-label-schedule">09:00 16:20</span></p>
            <p><span class="tag tag--success">Opened</span></p>
          </div>
        </div>`, { headers: { 'Content-Type': 'text/html' } });
    }
    if (url.hostname === 'api.open-meteo.com') {
      const start = Date.parse(`${parisDate()}T00:00:00Z`);
      return Response.json({ daily_units: { snowfall_sum: 'cm', wind_gusts_10m_max: 'km/h' }, daily: {
        time: Array.from({ length: 7 }, (_, index) => new Date(start + index * 86400000).toISOString().slice(0, 10)),
        snowfall_sum: [1, 2, 0, 0, 3, 0, 0],
        wind_gusts_10m_max: [42, 0, null, 56, 22, 32, 63],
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
    const original = first.resorts.find(resort => resort.slug === 'val-thorens');
    assert.deepEqual(original.depth, [70, 140]);
    assert.equal(original.measurements[0].retained, false);
    assert.equal(original.measurements[0].source, 'Les 3 Vallées');
    const meribelOriginal = first.resorts.find(resort => resort.slug === 'meribel');
    assert.deepEqual(meribelOriginal.depth, [49, 145]);
    assert.ok(meribelOriginal.measurements.every(value => value.source === 'Lumiplan' && !value.retained));
    assert.deepEqual(meribelOriginal.measurements.map(value => value.elevation), [1800, 2700]);
    assert.equal(original.forecast.length, 7);
    assert.deepEqual(original.forecast.slice(0, 3).map(day => day.gustKmh), [42, 0, null]);
    assert.deepEqual(original.history.at(-1).measurements.map(value => value.cm), [70, 140]);
    const connections = await runtime.dispatchFetch('https://ski.example/api/connections');
    assert.equal(connections.status, 200);
    const connectionDay = await connections.json();
    const { openedToday, ...currentConnection } = connectionDay.routes[0].links[0];
    assert.equal(typeof openedToday, 'boolean');
    assert.deepEqual(currentConnection,
      { name: 'Example gondola', kind: 'lift', status: 'open', opensAt: '09:00', closesAt: '16:20' });
    assert.ok(first.resorts.some(resort => resort.fresh.some(Number.isFinite)));
    assert.deepEqual(first.resorts.map(resort => [resort.pistes.open,resort.pistes.total,resort.lifts.open,resort.lifts.total]),
      [[59,84,23,29],[0,86,0,31],[0,78,0,42],[19,107,4,57]]);
    for (const resort of first.resorts) {
      assert.equal(resort.pistes.source,'Lumiplan');
      assert.equal(resort.pistes.priority,0);
      assert.equal(resort.pistes.retained,false);
      assert.equal(resort.lifts.source,'Lumiplan');
      assert.equal(resort.lifts.retained,false);
    }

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
    const daytime = await stub.fetch('https://observations.internal/connections', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: connectionDay.date, current: {
        checkedAt: connectionDay.date + 'T11:00:00.000Z',
        routes: connectionDay.routes,
      } }),
    });
    assert.equal(daytime.status, 200);
    assert.equal((await daytime.json()).opened.length, 1);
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
    const retainedConnections = await runtime.dispatchFetch('https://ski.example/api/connections');
    assert.equal(retainedConnections.status, 200);
    const unavailableConnections = await retainedConnections.json();
    assert.equal(unavailableConnections.live, false);
    assert.equal(unavailableConnections.routes[0].links[0].status, 'unknown');
    assert.equal(unavailableConnections.routes[0].links[0].openedToday, true);
    assert.equal(failed.persistence, 'durable');
    const retained = failed.resorts.find(resort => resort.slug === 'val-thorens');
    const meribelRetained = failed.resorts.find(resort => resort.slug === 'meribel');
    assert.deepEqual(meribelRetained.depth, meribelOriginal.depth);
    assert.ok(meribelRetained.measurements.every(value => value.source === 'Lumiplan' && value.retained && value.dateKind === 'bulletin'));
    assert.deepEqual(meribelRetained.measurements.map(value => value.date), meribelOriginal.measurements.map(value => value.date));
    assert.deepEqual(retained.depth, [70, 140]);
    assert.deepEqual(retained.measurements.map(value => value.date), original.measurements.map(value => value.date));
    assert.deepEqual(retained.measurements.map(value => value.sourceUrl), original.measurements.map(value => value.sourceUrl));
    assert.ok(retained.measurements.every(value => value.retained));
    assert.equal(retained.lastSnowfall.date, original.lastSnowfall.date);
    assert.equal(retained.pistes.source,original.pistes.source);
    assert.equal(retained.pistes.total,original.pistes.total);
    assert.equal(retained.pistes.scope,original.pistes.scope);
    assert.equal(retained.pistes.date,original.pistes.date);
    assert.equal(retained.pistes.retained,true);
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

test('real captured baseline remains explicitly retained through runtime restart and cannot replace a later official observation', { timeout: 60000 }, async () => {
  const persistPath = await mkdtemp(join(tmpdir(), 'pal-ski-baseline-'));
  const blockedUpstream = () => new Response('Source unavailable', { status: 403 });
  let runtime;
  try {
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, blockedUpstream));
    const first = await (await runtime.dispatchFetch('https://ski.example/api/report')).json();
    assert.equal(first.persistence, 'durable');
    for (const result of first.resorts) {
      const captured = initialObservations.resorts.find(resort => resort.slug === result.slug);
      assert.deepEqual(result.depth, captured.measurements.map(value => value.cm));
      assert.ok(result.measurements.every(value => value.retained));
      assert.deepEqual(result.measurements.map(value => value.date), captured.measurements.map(value => value.date));
      assert.deepEqual(result.measurements.map(value => value.reportedAt), captured.measurements.map(value => value.reportedAt));
      assert.deepEqual(result.measurements.map(value => value.fetchedAt), captured.measurements.map(value => value.fetchedAt));
      assert.equal(result.pistes.retained, true);
      assert.equal(result.lifts.retained, true);
      assert.equal(result.descent.retained, true);
      assert.equal(result.lastSnowfall.retained, true);
      assert.deepEqual(result.fresh, [null,null]);
      assert.equal(result.snow24h, null);
      assert.equal(result.forecast, null);
    }

    // A real subsequent official report outranks the captured generic report.
    // The test uses the private binding just as the Worker collector does.
    const namespace = await runtime.getDurableObjectNamespace('SNOW_OBSERVATIONS');
    const stub = namespace.get(namespace.idFromName('pal-ski-2027'));
    const corrected = {...initialObservations.resorts.find(resort => resort.slug === 'meribel').measurements[0],
      cm:35,date:parisDate(),reportedAt:null,fetchedAt:new Date().toISOString(),priority:0,
      source:'Les 3 Vallées',sourceUrl:'https://www.les3vallees.com/en/live/weather/meribel',
      station:'Méribel Centre',elevation:1450,comparable:true};
    const stored = await stub.fetch('https://observations.internal/merge', {
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({date:parisDate(),resorts:[{slug:'meribel',measurements:[corrected,null]}]}),
    });
    assert.equal(stored.status,200);
    await runtime.dispose();
    runtime = null;

    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, blockedUpstream));
    const restarted = await (await runtime.dispatchFetch('https://ski.example/api/report')).json();
    assert.equal(restarted.persistence,'durable');
    const meribel = restarted.resorts.find(resort => resort.slug === 'meribel');
    assert.deepEqual(meribel.depth,[35,145]);
    assert.equal(meribel.measurements[0].source,'Les 3 Vallées');
    assert.equal(meribel.measurements[0].retained,true);
    assert.equal(meribel.measurements[1].source,'Sneeuwhoogte.nl');
    assert.equal(meribel.measurements[1].date,'2026-12-04');
    assert.equal(meribel.measurements[1].retained,true);
    for (const result of restarted.resorts) {
      assert.deepEqual(result.fresh,[null,null]);
      assert.equal(result.snow24h,null);
      assert.equal(result.forecast,null);
    }
  } finally {
    if (runtime) await runtime.dispose();
    await rm(persistPath,{recursive:true,force:true});
  }
});

test('a missing storage binding still serves dated captured observations without claiming live data', { timeout: 30000 }, async () => {
  const persistPath = await mkdtemp(join(tmpdir(), 'pal-ski-without-storage-'));
  let runtime;
  try {
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, () => new Response('Unavailable', {status:503}), false));
    const response = await runtime.dispatchFetch('https://ski.example/api/report');
    assert.equal(response.status,200);
    const result = await response.json();
    assert.equal(result.persistence,'unavailable');
    assert.deepEqual(result.resorts.find(resort => resort.slug === 'meribel').depth,[20,145]);
    for (const resort of result.resorts) {
      assert.ok(resort.measurements.every(value => value.retained && value.date === '2026-12-04'));
      assert.deepEqual(resort.fresh,[null,null]);
      assert.equal(resort.snow24h,null);
      assert.equal(resort.forecast,null);
    }
  } finally {
    if (runtime) await runtime.dispose();
    await rm(persistPath,{recursive:true,force:true});
  }
});

test('one Météo-France archive supplies four fallback valleys and survives a runtime restart', { timeout: 60000 }, async () => {
  const persistPath = await mkdtemp(join(tmpdir(), 'pal-ski-mf-'));
  const observedAt = new Date(Date.now() - 1000).toISOString();
  const pastAt = new Date(Date.parse(observedAt) - 10 * 86400000).toISOString();
  const archive = 'geo_id_wmo;Altitude;validity_time;ht_neige\n' + [
    ['7918', 2283, 0.60], ['7889', 1800, 0.23], ['7892', 1700, 0.26], ['7893', 1780, 0.46],
  ].map(([id, elevation, metres]) => `${id};${elevation};${observedAt};${metres}\n${id};${elevation};${pastAt};${metres + 0.1}`).join('\n') + '\n';
  let archiveRequests = 0, failed = false, runtime;
  const upstream = async request => {
    const url = new URL(request.url);
    if (url.hostname === 'meteofrance.s3.sbg.io.cloud.ovh.net') {
      archiveRequests++;
      if (!failed) return new Response(archive, { headers: { 'Content-Type': 'text/csv' } });
    }
    return new Response('Source unavailable', { status: 503 });
  };
  try {
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, upstream));
    const live = await (await runtime.dispatchFetch('https://ski.example/api/report')).json();
    assert.equal(archiveRequests, 1, 'four resort cards share one national archive request');
    assert.equal(live.persistence, 'durable');
    assert.deepEqual(live.resorts.map(resort => resort.measurements[0].cm), [60, 23, 26, 46]);
    for (const resort of live.resorts) {
      assert.equal(resort.measurements[0].source, 'Météo-France');
      assert.equal(resort.measurements[0].observedAt, observedAt);
      assert.equal(resort.measurements[0].reportedAt, observedAt);
      assert.equal(resort.measurements[0].retained, false);
      assert.equal(resort.measurements[1].source, 'Sneeuwhoogte.nl', 'MF valley data must not replace the independently saved top');
      assert.deepEqual(resort.fresh, [null, null]);
      assert.equal(resort.snow24h, null);
      assert.equal(resort.sourceStatus.meteoFrance.status, 'parsed');
    }
    await runtime.dispose(); runtime = null;
    failed = true;
    runtime = new miniflare.Miniflare(runtimeOptions(persistPath, upstream));
    const saved = await (await runtime.dispatchFetch('https://ski.example/api/report')).json();
    assert.ok(archiveRequests > 1, 'restart attempts a live source again');
    assert.deepEqual(saved.resorts.map(resort => resort.measurements[0].cm), [60, 23, 26, 46]);
    for (const resort of saved.resorts) {
      assert.equal(resort.measurements[0].source, 'Météo-France');
      assert.equal(resort.measurements[0].observedAt, observedAt);
      assert.equal(resort.measurements[0].retained, true);
      assert.equal(resort.sourceStatus.meteoFrance.status, 'unavailable');
      assert.equal(resort.snow24h, null);
      assert.deepEqual(resort.archiveHistory, []);
      const historicalValley = resort.history.find(entry => entry.measurements[0]?.observedAt === pastAt)?.measurements[0];
      assert.ok(historicalValley, 'the ten-day-old archive reading survived the source outage and restart');
      assert.equal(historicalValley.cm, resort.measurements[0].cm + 10);
    }
  } finally {
    if (runtime) await runtime.dispose();
    await rm(persistPath, { recursive: true, force: true });
  }
});
