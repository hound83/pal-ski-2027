import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate, projectionValid, seasonEnd } from '../public/snow-model.js';
import { enrichWeather, saveProjections } from '../src/weather.js';

const today = '2026-12-23';
const DAY = 86400000;
const plus = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const now = new Date('2026-12-22T23:15:00Z'); // Already 23 December in Paris.
function place(date = today, cm = 100) {
  const measurements = ['Val Thorens', 'Cime Caron'].map((station, slot) => ({
    date, station, source: 'Les 3 Vallées', comparable: true, retained: false,
    elevation: slot ? 3200 : 2300, cm: slot ? 170 : cm,
  }));
  const wx = measurements.map(() => Array.from({ length: 8 }, (_, i) => ({
    date: plus(date, i), min: -4, max: -1, rain: 0, snow: 0, gust: 10, line: null,
  })));
  return { slug: 'val-thorens', measurements, wx };
}

test('Val Thorens on 23 December reproduces the approved example and never adds today twice', () => {
  const a = place();
  // Recorded daily minimum, maximum and fresh snow for 23–30 December.
  const week = [
    [[-8.8,-6.3,0],[-6.3,-1.3,0],[-2.9,1.2,0],[-0.6,5.2,0],[-8.6,-0.5,7.14],[-4.4,-0.8,0],[-4.2,0.9,0],[-9,-3.9,1.4]],
    [[-13.3,-8.7,0],[-9.1,-6.4,0],[-7.4,-1.9,0],[-5.1,-0.2,0],[-14.3,-5.1,6.83],[-10.2,-6.7,0],[-10.8,-4.9,0],[-16.5,-9.7,1.12]],
  ];
  week.forEach((rows, slot) => rows.forEach(([min,max,snow], i) => Object.assign(a.wx[slot][i], { min, max, snow })));
  const v = estimate(a, 0, 98, today), t = estimate(a, 1, 98, today);
  assert.deepEqual([v.current, v.history, v.reference, v.anchor, v.estimate, v.neutral], [100, 71, 136, 104, 150, 145]);
  assert.deepEqual([t.current, t.history, t.reference, t.anchor, t.estimate, t.neutral], [170, 120, 201, 176, 230, 215]);
  assert.equal(estimate(a, 0, 7, today).estimate, v.anchor);
  assert.equal(estimate(a, 0, 1, today).estimate, 100);
  a.wx[0][0].snow = 99;
  assert.deepEqual(estimate(a, 0, 98, today), v);
  assert.ok(Math.abs(v.added - 0.75 * (7.14 + 1.4)) < 1e-8);
});

test('warmth, rain, compaction, lower bound and both half-lives', () => {
  const a = place();
  a.base = [Array(6).fill(60), Array(6).fill(210)];
  assert.equal(estimate(a, 0, 97, today).estimate, 80);
  assert.equal(estimate(a, 0, 97, today).neutral, 70);
  assert.equal(estimate(a, 1, 52, today).estimate, 190);
  assert.equal(estimate(a, 1, 52, today).neutral, 190);
  Object.assign(a.wx[0][1], { min: 2, max: 6, snow: 4, rain: 10 });
  const wet = estimate(a, 0, 1, today);
  assert.equal(wet.added, 3);
  assert.ok(Math.abs(wet.loss - 4.02) < 1e-8);
  a.measurements[0].cm = 0;
  assert.equal(estimate(a, 0, 1, today).estimate, 0);
  assert.equal(estimate(a, 0, 1, today).loss, 3);
});

test('current comparable stations only, with the explicit 1,800 m Mottaret exception', () => {
  const a = place();
  const valley = a.measurements[0];
  for (const bad of [{ date: '2026-12-22' }, { retained: true }, { comparable: false }, { station: null },
    { source: 'Météo-France' }, { cm: null }, { elevation: 2283 }]) {
    a.measurements[0] = { ...valley, ...bad };
    const result = estimate(a, 0, 98, today);
    assert.equal(result.estimate, null);
    assert.equal(result.reason, 'measurement');
    assert.equal(result.reference, 136);
  }
  const mottaret = { ...valley, station: 'Méribel-Mottaret Centre', elevation: 1800, source: 'Lumiplan', comparable: false };
  assert.equal(projectionValid(mottaret, 'meribel', 0, today), true);
  assert.equal(projectionValid({ ...mottaret, elevation: 1750 }, 'meribel', 0, today), false);
  assert.equal(projectionValid({ ...mottaret, elevation: 1450, station: 'Méribel Centre' }, 'meribel', 0, today), false);
  assert.equal(projectionValid({ ...mottaret, elevation: 2700, station: 'Saulire (Mottaret)' }, 'meribel', 1, today), false);
  assert.equal(projectionValid({ ...mottaret, elevation: 2952, station: 'Mont Vallon', comparable: true }, 'meribel', 1, today), true);
});

test('a stale, shifted or incomplete weather run cannot feed a projection', () => {
  const a = place();
  a.wx[0][3].rain = null;
  assert.equal(estimate(a, 0, 2, today).estimate, 100);
  assert.equal(estimate(a, 0, 3, today).reason, 'weather');
  assert.equal(estimate(a, 0, 98, today).estimate, null);
  a.wx[0][0].date = '2026-12-22';
  assert.equal(estimate(a, 0, 1, today).reason, 'weather');
  a.wx = null;
  assert.equal(estimate(a, 0, 0, today).estimate, 100);
  for (const n of [-1, 0.5, 114, Infinity]) assert.equal(estimate(a, 0, n, today).reason, 'date');
  const spring = place('2027-03-26');
  assert.equal(estimate(spring, 0, 7, '2027-03-26').estimate, 100);
});

function payload(url) {
  const query = new URL(url).searchParams;
  assert.equal(query.get('forecast_days'), '8');
  assert.equal(query.get('timezone'), 'Europe/Paris');
  assert.equal(query.get('elevation'), '2300,3200,1850,2800,1800,2952,1850,2700');
  return query.get('elevation').split(',').map((height, i) => ({
    location_id: i || undefined, latitude: Number(query.get('latitude').split(',')[i]),
    longitude: Number(query.get('longitude').split(',')[i]), elevation: Number(height), timezone: 'Europe/Paris',
    daily_units: { temperature_2m_min: '°C', temperature_2m_max: '°C', snowfall_sum: 'cm', rain_sum: 'mm', wind_gusts_10m_max: 'km/h' },
    daily: {
      time: Array.from({ length: 8 }, (_, n) => plus(today, n)),
      temperature_2m_min: Array(8).fill(-6), temperature_2m_max: Array(8).fill(0),
      snowfall_sum: Array(8).fill(i + 1), rain_sum: Array(8).fill(0), wind_gusts_10m_max: Array(8).fill(20.8),
    },
    hourly_units: { snowfall: 'cm', snowfall_height: 'm' },
    hourly: {
      time: ['01','02','03','04'].map(h => today + 'T' + h + ':00'),
      snowfall: [0, 0.25, 0.1, 0.1], snowfall_height: [500, 1510, 1930, null],
    },
  }));
}

test('one multi-point forecast, optional snow lines, common summit data and a bounded Paris-day cache', async () => {
  let calls = 0;
  const fetchFn = async url => { calls++; return Response.json(payload(url)); };
  const map = new Map();
  const sourceCache = {
    match: async k => map.get(k.url)?.clone(),
    put: async (k, response) => map.set(k.url, response),
  };
  const original = place();
  const run = t => enrichWeather([original, { slug: 'meribel' }], { now: t, fetchFn, sourceCache });
  const [v, m] = await run(now);
  assert.equal(v.measurements, original.measurements);
  assert.equal(v.wx[0].length, 8);
  assert.deepEqual(v.wx[0][0], { date: today, min: -6, max: 0, snow: 1, rain: 0, gust: 21, line: [1500,1950] });
  assert.equal(v.wx[0][1].line, null);
  assert.equal(m.wx[0][0].snow, 5);
  assert.equal(m.wx[1][0].snow, 6);
  assert.equal(v.forecast.length, 7);
  assert.deepEqual(v.forecast[0], { date: today, cm: 2, gustKmh: 21 });
  assert.deepEqual((await run(new Date(+now + 10 * 60000)))[0], v);
  assert.equal(calls, 1);
  await run(new Date(+now + 30 * 60000));
  assert.equal(calls, 2);
  assert.deepEqual((await run(new Date(+now + DAY)))[0].wx, [null, null]);
  assert.equal(calls, 3);
});

test('one bad point or a missing value cannot contaminate other heights or turn unknown snowfall into zero', async () => {
  const fetchFn = async url => {
    const data = payload(url);
    data[0].daily.snowfall_sum[2] = null;
    delete data[1].hourly;
    data[1].daily.wind_gusts_10m_max[0] = null;
    data[4].daily_units.rain_sum = 'inch';
    data[6].elevation = 1600;
    data.splice(2, 1);
    return Response.json(data);
  };
  const [v, l, m, c] = await enrichWeather([place(), { slug: 'les-menuires' }, { slug: 'meribel' }, { slug: 'courchevel' }], { now, fetchFn });
  assert.equal(v.wx[0], null);
  assert.equal(v.wx[1][0].line, null);
  assert.equal(v.wx[1][0].gust, null);
  assert.equal(l.wx[0], null);
  assert.equal(l.wx[1][0].snow, 4);
  assert.equal(m.wx[0], null);
  assert.equal(m.wx[1][0].snow, 6);
  assert.equal(c.wx[0], null);
});

test('outages preserve the independent dated seven-day forecast only', async () => {
  const a = place();
  a.forecast = a.wx[1].slice(0, 7).map(w => ({ date: w.date, cm: 0, gustKmh: null }));
  const fetchFn = async () => { throw Error('unavailable'); };
  const [r] = await enrichWeather([a], { now, fetchFn });
  assert.deepEqual(r.wx, [null, null]);
  assert.deepEqual(r.forecast, a.forecast);
  assert.equal(estimate(r, 1, 7, today).estimate, null);
  assert.equal((await enrichWeather([a], { now: new Date(+now + DAY), fetchFn }))[0].forecast, null);
});

test('archive freezes forecasts, fills missing points, evaluates against later comparable observations and stops in April', async () => {
  const log = new Map();
  let writes = 0;
  const storage = {
    transaction: fn => fn({
      get: async k => Array.isArray(k) ? new Map(k.map(key => [key, structuredClone(log.get(key))])) : structuredClone(log.get(k)),
      put: async (k, v) => { log.set(k, structuredClone(v)); writes++; },
    }),
  };
  const save = a => saveProjections(storage, [a], a.measurements[0].date);
  const entry = date => log.get('snow-projections-v1:' + date).stations;
  const a = place();
  a.wx[1] = null;
  await save(a);
  assert.equal(entry(today)['val-thorens/1'].outlook, null);
  await save(place());
  assert.equal(entry(today)['val-thorens/1'].outlook.length, 113);
  await save(place(today, 200));
  assert.equal(writes, 2);
  const first = entry(today)['val-thorens/0'];
  assert.equal(first.outlook[0].estimate, 100);
  assert.equal(first.outlook[97].estimate, estimate(a, 0, 98, today).estimate);
  const tomorrow = plus(today, 1);
  const next = place(tomorrow, 104);
  next.measurements[1].retained = true;
  await save(next);
  assert.equal(entry(tomorrow)['val-thorens/1'], undefined);
  assert.equal(entry(tomorrow)['val-thorens/0'].errors[1].estimate, 4);
  assert.equal(entry(tomorrow)['val-thorens/0'].errors[1].neutral, 4);
  await save(place(plus(today, 90), 111));
  assert.equal(entry(plus(today, 90))['val-thorens/0'].errors[90].estimate, Math.abs(111 - first.outlook[89].estimate));
  await save(place(seasonEnd));
  assert.deepEqual(entry(seasonEnd)['val-thorens/0'].outlook, []);
  await save(place(plus(seasonEnd, 1)));
  assert.equal(log.size, 4);
});
