import assert from 'node:assert/strict';
import test from 'node:test';
import { venues } from '../public/food-data.js';
import { initFood } from '../public/food.js';

const byId = new Map(venues.map(place => [place.id, place]));
const cards = html => [...html.matchAll(/data-place="([^"]+)"/g)].map(m => byId.get(m[1]));

// Exercise the real event handlers at the panel boundary, with no external DOM dependency.
function panel(t, saved = [], hash = '') {
  const nodes = new Map();
  function get(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', dataset: {}, attributes: {}, handlers: {},
      querySelector: get, querySelectorAll: () => [], focus() {},
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(type, cb) { this.handlers[type] = cb; },
    });
    return nodes.get(selector);
  }
  const root = get('#p27-food');
  const storage = {
    getItem: () => JSON.stringify(saved),
    setItem: (key, value) => { saved = JSON.parse(value); },
  };
  for (const [name, value] of Object.entries({
    document: { getElementById: id => get('#' + id) }, location: { hash }, localStorage: storage,
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
  }
  let changes = 0;
  const controller = initFood({ changed() { changes++; } });
  return {
    read: query => controller.readParams(new URLSearchParams(query)),
    write(query) {
      const params = new URLSearchParams(query);
      controller.writeParams(params);
      return params;
    },
    click(data) {
      const button = data === 'favourite' ? get('#p27-favourite') : { dataset: data };
      root.handlers.click({ target: { closest() { return button; } } });
    },
    change: target => root.handlers.change({ target }),
    search(value) {
      get('#p27-q').value = value;
      get('#p27-q').handlers.input();
    },
    toggle: (group, open) => root.handlers.toggle({ target: { isConnected: true, dataset: { group }, open } }),
    get html() { return get('#p27-venues').innerHTML; },
    get options() { return get('#p27-options').innerHTML; },
    get saved() { return saved; },
    get changes() { return changes; },
    storage,
  };
}

test('all listings retain their real links, access information, prices and available ratings', t => {
  assert.equal(venues.length, byId.size);
  const ui = panel(t);
  for (const [kind, size] of Object.entries({ village: 24, mountain: 33, grocery: 7, night: 6 })) {
    ui.click({ kind });
    assert.equal(cards(ui.html).length, size);
    for (const item of venues.filter(e => e.kind === kind)) {
      assert.equal(new URL(item.url).protocol, 'https:');
      assert.ok(ui.html.includes(`href="${item.url}"`));
      if (kind === 'village' || kind === 'grocery') assert.ok(item.distance > 0);
      if (kind === 'village' || kind === 'mountain') assert.ok(item.location && item.price);
      if (kind === 'mountain') assert.ok(item.google && item.trip);
    }
    if (kind === 'village') {
      assert.match(ui.html, /Google 4,4\/5 \(914\)/);
      assert.match(ui.html, /Tripadvisor 4,5\/5 \(1\.082\)/);
    }
    if (kind === 'mountain') {
      assert.match(ui.html, /Open t\/m 1 april 2027/);
      assert.match(ui.html, /Caron 3200 vanuit Orelle/);
      assert.doesNotMatch(ui.options, /Dichtbij eerst/);
    }
  }
  assert.match(ui.html, /Evenementenagenda/);
});

test('groups stay collapsed until requested, have independent sorting and round-trip in a link', t => {
  const ui = panel(t);
  assert.equal((ui.html.match(/<details /g) ?? []).length, 4);
  assert.doesNotMatch(ui.html, /class="vgroup" open/);
  ui.toggle('v1', true);
  ui.change({ dataset: { sortGroup: 'v1' }, value: 'near' });
  assert.equal(ui.changes, 2);
  assert.equal(cards(ui.html)[0].name, 'Le Vieux Chalet');
  assert.equal(cards(ui.html)[6].name, 'Club 72 Steak House');
  const link = ui.write('datum=2027-04-04');
  assert.equal(link.get('datum'), '2027-04-04');
  assert.equal(link.get('groepen'), 'v1');
  assert.equal(link.get('volgorde'), 'v1:near');
  const displayed = ui.html;
  ui.click({ reorder: 'v1' });
  assert.notEqual(ui.html, displayed);
  assert.equal(ui.write().has('volgorde'), false);
  ui.read(link);
  assert.equal(ui.html, displayed);
  ui.change({ id: 'p27-scope', checked: true });
  assert.doesNotMatch(ui.html, /<details /);
  for (const order of ['low', 'high']) {
    ui.change({ id: 'p27-sort', value: order });
    const prices = cards(ui.html).map(entry => entry.price.length);
    assert.deepEqual(prices, [...prices].sort((a, b) => order === 'low' ? a - b : b - a));
  }
  ui.click({ resetFood: '' });
  assert.equal(ui.write().has('samen'), false);
  assert.equal(ui.write().has('sort'), false);
  assert.match(ui.html, /data-group="v1" class="vgroup" open/);
});

test('supermarkets stay separate and late means open strictly after 20.30 on Sunday', t => {
  const ui = panel(t, [], '#food-section-groceries');
  ui.read('');
  assert.equal(ui.write().get('food'), 'grocery');
  assert.match(ui.html, /tel:\+33479000142/);
  assert.match(ui.html, /tel:\+33479002028/);
  assert.match(ui.html, /Uren onbekend/);
  assert.doesNotMatch(ui.options, /Prijs/);
  ui.change({ id: 'p27-sunday', checked: true });
  ui.change({ id: 'p27-sort', value: 'near' });
  assert.deepEqual(cards(ui.html).map(x => x.id), ['g7', 'g6', 'g2']);
  assert.match(ui.html, /22\.00 \(indicatief\)/);
  ui.read('food=village&samen=1&zondag=1');
  assert.ok(cards(ui.html).every(e => e.kind === 'village'));
  assert.equal(ui.write().has('zondag'), false);
});

test('search finds lifts, dishes and accented names across closed groups, grouping duplicates only once', t => {
  const ui = panel(t);
  ui.search('meribel aigle');
  assert.deepEqual(cards(ui.html).map(e => e.name), ['Tipi Méribel']);
  ui.search('oeil boeuf');
  assert.deepEqual(cards(ui.html).map(e => e.name), ['L’Œil de Bœuf']);
  ui.search('raclette');
  assert.ok(cards(ui.html).length >= 2);
  ui.search('Caron 3200');
  assert.deepEqual(cards(ui.html).map(e => e.id), ['m6']);
  ui.read('food=mountain&samen=1');
  assert.equal(cards(ui.html).length, 32);
  ui.read('food=__proto__&zoek=%3Cimg%20src%3D%22x%22%3E&sort=bad&groepen=constructor&volgorde=v1:abc');
  assert.doesNotMatch(ui.html, /<img/);
  assert.equal(ui.write().get('food'), 'village');
  assert.equal(ui.write().has('groepen'), false);
  assert.equal(ui.write().has('volgorde'), false);
});

test('favourites persist locally, share only when selected, and never replace recipient favourites', t => {
  const ui = panel(t, ['m9', 'm6', 'v2', 'unknown']);
  assert.equal(ui.write().has('favorieten'), false);
  ui.click('favourite');
  assert.equal(ui.write().get('favorieten'), 'm6,v2');
  assert.equal(cards(ui.html).length, 2);
  ui.read('food=mountain&favorieten=v1,m1');
  assert.match(ui.options, /Gedeelde favorieten/);
  ui.click({ heart: 'v1' });
  assert.deepEqual(ui.saved, ['m6', 'v2', 'v1']);
  assert.equal(ui.write().get('favorieten'), 'v1,m1');
  ui.click('favourite');
  assert.equal(ui.write().get('favorieten'), 'm6,v2,v1');
  ui.storage.setItem = () => { throw Error('storage disabled'); };
  ui.click({ heart: 'm6' });
  assert.equal(cards(ui.html).length, 2);
  ui.click({ kind: 'night' });
  assert.equal(ui.write('favorieten=old').has('favorieten'), false);
  assert.equal(cards(ui.html).length, 6);
});
