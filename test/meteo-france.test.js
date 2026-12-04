import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { MF_DATASET_URL, MF_STATIONS, meteoFranceYearUrl, parseMeteoFrance, fetchMeteoFrance } from '../src/meteo-france.js';

const NOW = new Date('2026-12-04T15:00:00Z');
// Original header and nine unmodified rows from the public 2026 archive,
// downloaded4December2026. Includes two observations per selected station.
const realCsv = await readFile(new URL('./fixtures/meteo-france.csv', import.meta.url), 'utf8');
const depths = resorts => resorts.map(resort => resort.measurements.map(value => value?.cm ?? null));
const header = ['geo_id_wmo', 'Altitude', 'validity_time', 'ht_neige', 'name', 'reference_time', 'insert_time', 'ht_neige_alti', 'ssfrai', 'perssfrai'];
const row = (changes = {}) => ({
  geo_id_wmo: '7918', Altitude: '2283', validity_time: '2026-12-03T08:42:00Z', ht_neige: '0.60',
  name: 'VAL THORENS', reference_time: '2026-12-04T06:30:00Z', insert_time: '2026-12-03T15:09:11Z',
  ht_neige_alti: '1.4', ssfrai: '0.07', perssfrai: '-99', ...changes,
});
const csv = rows => [header, ...rows.map(value => header.map(key => value[key] ?? ''))]
  .map(values => values.map(value => /[;"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(';')).join('\n') + '\n';

test('real archive rows retain the actual station, observation time and centimetre units', () => {
  const resorts = parseMeteoFrance(realCsv, NOW);
  assert.deepEqual(depths(resorts), [[60, null], [23, null], [26, null], [46, null]]);
  assert.deepEqual(resorts.map(resort => resort.measurements[0].observedAt), [
    '2026-12-03T08:42:00.000Z', '2026-12-03T07:23:00.000Z',
    '2026-12-03T08:17:00.000Z', '2026-12-02T08:00:00.000Z',
  ]);
  for (const resort of resorts) {
    const m = resort.measurements[0], station = MF_STATIONS[resort.slug];
    assert.equal(m.stationId, station.id);
    assert.equal(m.station, station.station);
    assert.equal(m.elevation, station.elevation);
    assert.equal(m.source, 'Météo-France');
    assert.equal(m.sourceUrl, MF_DATASET_URL);
    assert.equal(m.reportedAt, m.observedAt);
    assert.equal(m.fetchedAt, NOW.toISOString());
    assert.equal(m.dateKind, 'measurement');
    assert.equal(m.priority, 0.75);
    assert.equal(m.retained, false);
    assert.equal(m.comparable, false);
    assert.equal('snow24h' in resort, false);
    assert.equal('lastSnowfall' in resort, false);
  }
  assert.equal(resorts[3].measurements[1], null, 'an altitude depth without an identified summit is not assigned to Saulire');
});

test('recent archive history keeps distinct Paris dates and the latest valid observation on each day', () => {
  const [resort] = parseMeteoFrance(csv([
    row({ validity_time: '2026-11-20T08:00:00Z', ht_neige: '1' }),
    row({ validity_time: '2026-11-20T23:15:00Z', ht_neige: '0.18' }),
    row({ validity_time: '2026-11-27T23:15:00Z', ht_neige: '0.21' }),
    row({ validity_time: '2026-11-28T07:00:00Z', ht_neige: '0.22' }),
    row({ validity_time: '2026-11-28T05:00:00Z', ht_neige: '0.19' }),
    row(),
  ]), NOW);
  assert.deepEqual(resort.history.map(value => [value.date, value.cm]), [
    ['2026-11-21', 18], ['2026-11-28', 22], ['2026-12-03', 60],
  ]);
  assert.equal(resort.measurements[0].cm, 60);
});

test('measurement freshness follows validity_time, not ingestion or file production time', () => {
  const resort = parseMeteoFrance(csv([
    row(),
    row({ validity_time: '2026-12-02T08:00:00Z', ht_neige: '9', insert_time: '2026-12-04T08:00:00Z' }),
    row({ validity_time: '2026-12-04T08:00:00Z', ht_neige: '', insert_time: '2026-12-04T09:00:00Z' }),
  ]), NOW)[0];
  assert.equal(resort.measurements[0].cm, 60);
  assert.equal(resort.measurements[0].date, '2026-12-03');
  const corrected = parseMeteoFrance(csv([
    row({ ht_neige: '0.65', insert_time: '2026-12-04T08:00:00Z' }), row(),
  ]), NOW)[0];
  assert.equal(corrected.measurements[0].cm, 65, 'same-observation corrections may use ingestion order');
});

test('zero is valid; missing, sentinel, impossible and future readings cannot erase the last valid value', () => {
  for (const bad of [
    { ht_neige: '' }, { ht_neige: '-99' }, { ht_neige: 'null' }, { ht_neige: 'NaN' }, { ht_neige: '900' },
    { validity_time: '2026-02-31T08:00:00Z' }, { validity_time: '2026-12-04T16:00:00Z' },
    { validity_time: '2026-12-04' }, { Altitude: '-99' }, { geo_id_wmo: '99999' },
  ]) {
    const report = parseMeteoFrance(csv([row(), row({ validity_time: '2026-12-04T08:00:00Z', ...bad })]), NOW);
    assert.equal(report[0].measurements[0].cm, 60, JSON.stringify(bad));
  }
  const zero = parseMeteoFrance(csv([row(), row({ validity_time: '2026-12-04T08:00:00Z', ht_neige: '0' })]), NOW);
  assert.equal(zero[0].measurements[0].cm, 0);
});

test('Paris calendar dates, padded station identifiers and real CSV quoting remain intact', () => {
  const source = '\uFEFF' + csv([row({
    geo_id_wmo: '07918', validity_time: '2026-12-03T23:30:00+00:00',
    name: 'Val; Thorens "Station"\nObservation', ht_neige: '0,615',
  })]).replaceAll('\n', '\r\n');
  const m = parseMeteoFrance(source, NOW)[0].measurements[0];
  assert.equal(m.date, '2026-12-04');
  assert.equal(m.observedAt, '2026-12-03T23:30:00.000Z');
  assert.equal(m.stationId, '07918');
  assert.equal(m.cm, 61.5);
  const summer = parseMeteoFrance(csv([row({ validity_time: '2026-07-03T22:30:00Z' })]), new Date('2026-07-04T09:00:00Z'))[0].measurements[0];
  assert.equal(summer.date, '2026-07-04');
});

test('invalid headers, corrupt quoting and unrelated payloads return no invented observations', () => {
  for (const source of [
    '', '<html>Unavailable</html>', csv([row()]).replace('ht_neige;', 'snow;'),
    csv([row()]).replace('name;', 'ht_neige;'), csv([row({ name: 'broken;' })]).slice(0, -5) + '"',
  ]) assert.deepEqual(depths(parseMeteoFrance(source, NOW)), [[null, null], [null, null], [null, null], [null, null]]);
});

test('one compressed request supplies all four resorts; pre-decoded CSV is not decompressed twice', async () => {
  for (const compressed of [true, false]) {
    const requests = [];
    const result = await fetchMeteoFrance({ now: NOW, fetchFn: async (url, options) => {
      requests.push(url);
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(compressed ? gzipSync(realCsv) : realCsv, { headers: { 'Content-Encoding': 'gzip' } });
    } });
    assert.deepEqual(requests, [meteoFranceYearUrl(2026)]);
    assert.deepEqual(depths(result.resorts), [[60, null], [23, null], [26, null], [46, null]]);
    assert.equal(result.sourceStatus.status, 'parsed');
    assert.equal(result.sourceStatus.observations, 4);
    assert.equal(result.sourceStatus.latestObservedAt, '2026-12-03T08:42:00.000Z');
  }
});

test('January fills absent station data from at most one previous annual archive', async () => {
  for (const currentMissing of [true, false]) {
    const requests = [];
    const result = await fetchMeteoFrance({ now: new Date('2027-01-02T15:00:00Z'), fetchFn: async url => {
      requests.push(url);
      if (url === meteoFranceYearUrl(2027)) return currentMissing
        ? new Response('Not found', { status: 404 })
        : new Response(csv([row({ validity_time: '2027-01-02T08:00:00Z', ht_neige: '1' })]));
      return new Response(gzipSync(realCsv));
    } });
    assert.deepEqual(requests, [meteoFranceYearUrl(2027), meteoFranceYearUrl(2026)]);
    assert.deepEqual(depths(result.resorts), [[currentMissing ? 60 : 100, null], [23, null], [26, null], [46, null]]);
  }
});

test('access denials, malformed gzip and oversized responses fail independently without retries', async () => {
  for (const response of [
    new Response('Denied', { status: 403 }),
    new Response(new Uint8Array([0x1f, 0x8b, 0x00])),
    new Response('small body', { headers: { 'Content-Length': String(8 * 1024 * 1024 + 1) } }),
    new Response(gzipSync('x'.repeat(16 * 1024 * 1024 + 1))),
  ]) {
    let requests = 0;
    const result = await fetchMeteoFrance({ now: new Date('2027-01-02T15:00:00Z'), fetchFn: async () => { requests++; return response; } });
    assert.equal(requests, 1);
    assert.equal(result.sourceStatus.status, 'unavailable');
    assert.deepEqual(depths(result.resorts), [[null, null], [null, null], [null, null], [null, null]]);
  }
  const result = await fetchMeteoFrance({ now: NOW, fetchFn: async () => { throw new Error('network unavailable'); } });
  assert.equal(result.sourceStatus.status, 'unavailable');
  assert.match(result.sourceStatus.reason, /network unavailable/);
});
