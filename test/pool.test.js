import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePool, poolStorage, settlePool } from '../src/pool.js';

const origin = 'https://ski.example';
const trip = '2027-03-31';
const before = '2027-03-30';
const guess = { who: 'Zoë', low: 103, high: 209 };

function setup() {
  const saved = new Map([['last-valid-v1', { original: true }]]);
  const storage = {
    get: async key => structuredClone(saved.get(key)),
    put: async (key, value) => saved.set(key, structuredClone(value)),
    transaction: fn => fn(storage),
  };
  let now = new Date('2027-03-30T21:59:59Z');
  const env = {
    SNOW_OBSERVATIONS: {
      idFromName: id => id,
      get(id) {
        assert.equal(id, 'pal-ski-2027');
        return { fetch(url, options) {
          assert.equal(new URL(url).pathname, '/pool');
          return poolStorage(new Request(url, options), storage, now);
        } };
      },
    },
  };
  async function send(method = 'GET', body, cookie = '', headers = {}) {
    const request = new Request(origin + '/api/pool', { method,
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: body && JSON.stringify(body),
    });
    const result = await handlePool(request, env);
    assert.match(result.headers.get('Cache-Control'), /no-store/);
    const set = result.headers.get('Set-Cookie');
    return { status: result.status, data: await result.json(), set, cookie: set?.split(';')[0] };
  }
  return {
    send, saved, at: time => { now = new Date(time); },
    publish: report => settlePool(storage, [report], report.date, now),
  };
}

function report(date, low, high) {
  return {
    slug: 'val-thorens', date,
    measurements: [low, high].map((cm, i) => ({
      source: 'Les 3 Vallées', comparable: true, date, cm, retained: false,
      station: i ? 'Cime Caron' : 'Val Thorens', elevation: i ? 3200 : 2300,
    })),
    wx: [0, 1].map(() => Array.from({ length: 8 }, (_, i) => ({
      date: new Date(Date.parse(date) + i * 86400000).toISOString().slice(0, 10),
      min: -10, max: -2, snow: 0, rain: 0,
    }))),
  };
}

test('public snow pool isolates browser ownership and keeps proof of ownership private', async () => {
  const { send, saved } = setup();
  assert.deepEqual((await send()).data.entries, []);
  const a = await send('POST', guess);
  const b = await send('POST', { who: 'Sam', low: 130, high: 200 });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.match(a.set, /HttpOnly; Secure; SameSite=Strict/);
  assert.notEqual(a.cookie, b.cookie);
  assert.deepEqual(b.data.entries.map(x => x.mine), [false, true]);
  const [first, second] = b.data.entries;
  const { id } = first;
  const list = await send();
  assert.equal(list.set, null);
  assert.deepEqual(list.data.entries.map(x => x.mine), [false, false]);
  assert.equal(JSON.stringify(list.data).includes(a.cookie.split('=')[1]), false);
  assert.deepEqual(Object.keys(first).sort(), ['high', 'id', 'low', 'mine', 'score', 'who']);
  const owner = saved.get('snow-pool-' + trip).entries[0].owner;
  assert.equal(JSON.stringify(list.data).includes(owner), false);
  assert.equal((await send('PATCH', { id, ...guess }, b.cookie, { 'X-Pool-Owner': owner })).status, 403);
  assert.equal((await send('DELETE', { id }, b.cookie)).status, 403);
  assert.equal((await send('DELETE', { id })).status, 403);
  assert.equal((await send('POST', { ...guess, who: ' zOë  ' }, b.cookie)).status, 409);
  const updated = await send('PATCH', { ...guess, id, low: 0, high: 999 }, a.cookie);
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data.entries[0], { ...first, low: 0, high: 999, mine: true });
  assert.deepEqual(updated.data.entries[1], { ...second, mine: false });
  assert.equal((await send('DELETE', { id }, a.cookie)).status, 200);
  assert.deepEqual((await send('GET', undefined, b.cookie)).data.entries, [second]);
  assert.deepEqual(saved.get('last-valid-v1'), { original: true });
});

test('pool rejects invalid names, forged fields, oversized requests and other origins', async () => {
  const { send } = setup();
  for (const patch of [
    { who: '  ' }, { who: 'PAL' }, { who: '<b>Ja</b>' }, { who: 'a'.repeat(1500) },
    { low: null }, { low: -1 }, { high: 1000 }, { low: '30' }, { high: 123.5 },
    { forecast: 100 }, { actual: { low: 0, high: 0 } }, { owner: 'forged' },
  ]) assert.equal((await send('POST', { ...guess, ...patch })).status, 400);
  assert.equal((await send('POST', guess, '', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await send('POST', guess, '', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await send('PUT', guess)).status, 405);
  assert.deepEqual((await send()).data.entries, []);
});

test('short bursts are limited even without accepting cookies', async () => {
  const { send } = setup();
  for (let i = 0; i < 12; i++) assert.equal((await send('POST', { ...guess, who: 'Naam' + i })).status, 201);
  assert.equal((await send('POST', guess)).status, 429);
  assert.equal((await send('POST', guess, '', { 'CF-Connecting-IP': '192.0.2.1' })).status, 201);
});

test('Paris midnight closes all writes before settlement, freezes PAL and scores both stations including ties', async () => {
  const { send, publish, at } = setup();
  await publish(report(before, 90, 205));
  const a = await send('POST', guess);
  const { id } = a.data.entries[0];
  await send('POST', { who: 'Jo', low: 108, high: 198 });
  await send('POST', { who: 'Evi', low: 95, high: 205 });
  assert.equal(a.data.closed, false);
  assert.deepEqual(a.data.forecast, { date: before, low: 90, high: 205, score: null });
  at('2027-03-30T22:00:00Z');
  assert.equal((await send('POST', { ...guess, who: 'Laat' })).status, 409);
  assert.equal((await send('PATCH', { id, ...guess }, a.cookie)).status, 409);
  assert.equal((await send('DELETE', { id }, a.cookie)).status, 409);
  await publish(report(before, 20, 50));
  for (const change of [{ retained: true }, { date: before }, { cm: null }, { station: 'Andere top' }]) {
    const invalid = report(trip, 120, 230);
    Object.assign(invalid.measurements[1], change);
    await publish(invalid);
  }
  const pending = (await send()).data;
  assert.equal(pending.closed, true);
  assert.equal(pending.actual, null);
  assert.deepEqual(pending.forecast, a.data.forecast);
  await publish(report(trip, 100, 200));
  await publish(report(trip, 60, 170));
  const final = (await send()).data;
  assert.deepEqual(final.actual, { date: trip, low: 100, high: 200 });
  assert.deepEqual(final.forecast, { ...a.data.forecast, score: 15 });
  assert.deepEqual(final.entries.map(x => [x.who, x.score]), [['Jo', 10], ['Evi', 10], ['Zoë', 12]]);
});
