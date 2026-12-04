import assert from 'node:assert/strict';
import test from 'node:test';
import { collectConnections, parseConnections, mergeConnectionDay, connectionReport } from '../src/connections.js';
import { parseConnectionPlans, RESORTS } from '../src/sources.js';

const link = (name, status, hours = '') => `<div class="prl__state-table-sub-item">
  <p><span class="prl__state-table-sub-label-name"><span>Via ${name} - <strong>Sector</strong></span></span>
  <span class="prl__state-table-sub-label-schedule">${hours}</span></p>
  <p><span class="tag tag--sample">${status}</span></p>
</div>`;
const route = (from, to, ...links) => `<div class="prl__state-table-item">
  <button type="button" class="prl__state-table-action js__accordion-action">
    <span class="prl__state-table-action-name"><span>${from}</span><svg></svg><span>${to}</span></span>
  </button>${links.join('')}
</div>`;
const page = `<span class="prl__state-action-name">3 Vallées links</span>
  ${route('Méribel Mottaret', 'Val Thorens', link('Example chairlift', 'Opened', '09:00 16:20'), link('Example piste', 'Opened', '09:00 16:45'), link('Planned lift', 'Forecast', '09:00 17:00'))}
  ${route('Val Thorens', 'Méribel Mottaret &amp; Méribel Centre', link('Reverse gondola', 'Closed (off season)', '09:30 16:15'))}
  <span class="prl__state-action-name">3 Vallées area</span>
  ${route('Méribel Centre', 'Val Thorens', link('Unrelated gondola', 'Opened', '09:00 18:00'))}`;

test('public connections preserve direction, confirmed versus planned openings, and published closing times', () => {
  const [inbound, outbound, extra] = parseConnections(page);
  assert.equal(extra, undefined);
  assert.deepEqual(inbound, { from: 'Méribel Mottaret', to: 'Val Thorens', links: [
    { name: 'Example chairlift', kind: 'lift', status: 'open', opensAt: '09:00', closesAt: '16:20' },
    { name: 'Example piste', kind: 'piste', status: 'open', opensAt: '09:00', closesAt: '16:45' },
    { name: 'Planned lift', kind: 'lift', status: 'planned', opensAt: '09:00', closesAt: '17:00' },
  ] });
  assert.equal(outbound.to, 'Méribel');
  assert.equal(outbound.links[0].status, 'off-season');
});

test('contradictory status and missing or invalid schedules cannot create an opening time', () => {
  const html = '<span class="prl__state-action-name">3 Vallées links</span>' +
    route('Les Menuires', 'Val Thorens', link('Duplicate lift', 'Opened', '09:00 16:20'),
      link('Duplicate lift', 'Closed', '09:00 16:20'), link('Untimed lift', 'Opened', '09:00 26:00'));
  const [{ links }] = parseConnections(html);
  assert.deepEqual(links.map(({ status, opensAt, closesAt }) => [status, opensAt, closesAt]), [['unknown', null, null], ['open', null, null]]);
});

test('unavailable or unrecognized public data produces no live connections', async () => {
  assert.equal(await collectConnections({ fetchFn: async () => new Response('', { status: 503 }) }), null);
  assert.equal(await collectConnections({ fetchFn: async () => new Response('<h1>Unrecognized page</h1>') }), null);
});

test('a confirmed daytime opening survives closing, source failure and out-of-order responses until midnight in France', () => {
  const date = '2026-12-04';
  const sample = (time, status) => ({
    checkedAt: `${date}T${time}Z`,
    routes: parseConnections('<span class="prl__state-action-name">3 Vallées links</span>' +
      route('Méribel Mottaret', 'Val Thorens', link('Côte Brune chairlift', status, '09:00 16:20'))),
  });
  let state = mergeConnectionDay(null, sample('06:00:00', 'Opened'), date);
  assert.equal(connectionReport(state, [], true).routes[0].links[0].openedToday, false);
  state = mergeConnectionDay(state, sample('12:00:00', 'Opened'), date);
  state = mergeConnectionDay(state, sample('18:00:00', 'Closed'), date);
  state = mergeConnectionDay(state, sample('13:00:00', 'Opened'), date);
  const [evening] = connectionReport(state, [], true).routes[0].links;
  assert.equal(evening.openedToday, true);
  assert.equal(evening.status, 'closed');
  const [unavailable] = connectionReport(mergeConnectionDay(state, null, date), [], false).routes[0].links;
  assert.equal(unavailable.openedToday, true);
  assert.equal(unavailable.status, 'unknown');
  assert.equal(mergeConnectionDay(state, null, '2026-12-05'), null);
});

test('Lumiplan evening plans match the date, direction and named link', () => {
  const now = new Date('2026-12-04T20:00:00Z');
  const row = (name, state, message = '') => `<div class="POI_info">
    <div class="poi_type_picto"><img src="image/type/LINK.svg"></div>
    <span class="nom">${name}</span><span class="message">${message}</span>
    <img src="image/etats/lp_runway_trail_${state}.svg">
  </div>`;
  const bulletin = `<title>Bulletin Neige Meribel</title>
    <div class="maj_soir"><span class="intro_maj">Mis à jour le 04/12/2026 à 18:20</span></div>
    <div class="bloc_pistes_remontees"><div class="meteo_card">
    <div class="bloc_title">Meribel-Mottaret - Cote Brune</div>
    ${row('Val Thorens via Télécabine Cote Brune', 'opened', 'Ouverture le 05 décembre 2026')}
    ${row('Les Menuires via Télécabine Cote Brune', 'opened', 'Ouverture le 06 décembre 2026')}
    </div></div>`;
  const plans = parseConnectionPlans(bulletin, RESORTS[2], now);
  assert.equal(plans.length, 2);
  assert.deepEqual(plans.map(plan => plan.planned), [true, false]);
  assert.deepEqual(parseConnectionPlans(bulletin.replace('maj_soir', 'maj'), RESORTS[2], now), []);
  const current = {
    checkedAt: now.toISOString(),
    routes: parseConnections('<span class="prl__state-action-name">3 Vallées links</span>' +
      route('Méribel Mottaret', 'Val Thorens', link('Côte Brune chairlift', 'Forecast')) +
      route('Val Thorens', 'Méribel Mottaret', link('Côte Brune chairlift', 'Closed')) +
      route('Méribel Mottaret', 'Les Menuires', link('Côte Brune chairlift', 'Closed'))),
  };
  const state = mergeConnectionDay(null, current, '2026-12-04');
  assert.deepEqual(connectionReport(state, plans, true).routes.map(item => item.links[0].plannedFor),
    ['2026-12-05', undefined, undefined]);
});
