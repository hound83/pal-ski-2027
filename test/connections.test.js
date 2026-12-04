import assert from 'node:assert/strict';
import test from 'node:test';
import { collectConnections, parseConnections } from '../src/connections.js';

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
