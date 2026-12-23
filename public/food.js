import { venues } from './food-data.js';

const kinds = {
  village: 'In het dorp', mountain: 'Op de piste',
  grocery: 'Supermarkten', night: 'Après-ski',
};
const captions = {
  village: 'Lopen vanaf Hotel Bel Horizon',
  mountain: 'Per skigebied en lift',
  grocery: 'Winterroosters · 31 maart – 5 april 2027',
  night: 'Val Thorens',
};
const legacyLinks = {
  '#food-section-village': 'village', '#food-section-piste': 'mountain',
  '#food-section-groceries': 'grocery', '#food-section-apres-ski': 'night',
};
const sortLabels = {
  name: 'Alfabetisch (A–Z)', near: 'Dichtbij eerst',
  low: 'Prijs laag naar hoog', high: 'Prijs hoog naar laag',
};
const favouritesKey = 'pal-ski-2027-favourites';
const groups = new Map();
const byId = new Map(venues.map(entry => [entry.id, entry]));
const favouriteId = entry => entry.alsoAt ?? entry.id;
const collator = new Intl.Collator('nl-NL', { sensitivity: 'base', numeric: true });

// Keep category identifiers stable when the display order changes.
for (const venue of venues) {
  if (!groups.has(venue.group)) groups.set(venue.group, venue.id);
}

function choices(kind) {
  return Object.keys(sortLabels).filter(key => {
    if (kind === 'grocery') return key === 'name' || key === 'near';
    return kind !== 'mountain' || key !== 'near';
  });
}

function folded(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replaceAll('œ', 'oe').replace(/[^a-z0-9]+/g, ' ').trim();
}

const searchIndex = new Map(venues.map(e => [
  e.id, folded([e.name, e.location, e.group, e.description, kinds[e.kind]].join(' ')),
]));

function price(entry) {
  if (!entry.price) return null;
  const levels = entry.price.split('–').map(s => s.length);
  return (levels[0] + levels.at(-1)) / 2;
}

function compare(order) {
  return (a, b) => {
    if (order !== 'name') {
      const field = order === 'near' ? e => e.distance : price;
      const x = field(a), y = field(b);
      if (x != null && y != null && x !== y) return order === 'high' ? y - x : x - y;
      if ((x == null) !== (y == null)) return x == null ? 1 : -1;
    }
    return collator.compare(a.name, b.name);
  };
}

function lateOnSunday(venue) {
  const times = venue.sunday?.matchAll(/–(\d{2})\.(\d{2})/g) ?? [];
  return [...times].some(([, h, m]) => Number(h) * 60 + Number(m) > 20 * 60 + 30);
}

// Only known, canonical place IDs can enter a local or shared favourites list.
function knownIds(ids) {
  const result = new Set();
  for (const id of ids) {
    const entry = byId.get(id);
    if (entry) result.add(favouriteId(entry));
  }
  return result;
}

function storedIds() {
  try {
    const list = JSON.parse(localStorage.getItem(favouritesKey));
    if (Array.isArray(list)) return knownIds(list);
  } catch { /* Without browser storage, selections still work in this tab. */ }
  return new Set();
}

function initial(kind) {
  return {
    kind, q: '', order: 'name', per: new Map(), expanded: new Set(),
    scope: false, late: false, only: false, shared: null,
  };
}

const grouped = kind => kind === 'village' || kind === 'mountain';

function readView(params, own, hash) {
  const kind = params.get('food');
  const state = initial(Object.hasOwn(kinds, kind) ? kind : legacyLinks[hash] ?? 'village');
  state.q = (params.get('zoek') ?? '').slice(0, 100);
  state.scope = grouped(state.kind) && params.get('samen') === '1';
  state.late = state.kind === 'grocery' && params.get('zondag') === '1';
  const options = choices(state.kind);
  if (options.includes(params.get('sort'))) state.order = params.get('sort');
  if (grouped(state.kind)) {
    const keys = new Set([...groups.values()].filter(id => byId.get(id).kind === state.kind));
    for (const id of (params.get('groepen') ?? '').split(',')) {
      if (keys.has(id)) state.expanded.add(id);
    }
    for (const part of (params.get('volgorde') ?? '').split(',')) {
      const [id, order] = part.split(':');
      if (keys.has(id) && options.includes(order)) state.per.set(id, order);
    }
  }
  if (params.has('favorieten')) {
    state.only = true;
    const list = knownIds(params.get('favorieten').split(','));
    if (list.size !== own.size || [...list].some(id => !own.has(id))) state.shared = list;
  }
  return state;
}

function writeView(params, state, own) {
  const entries = {
    food: state.kind, zoek: state.q.trim(), sort: state.order === 'name' ? '' : state.order,
    samen: state.scope && '1', zondag: state.late && '1',
    groepen: [...state.expanded].join(','),
    volgorde: [...state.per].map(pair => pair.join(':')).join(','),
    // Sharing a regular search never includes private favourites.
    favorieten: state.only && ([...(state.shared ?? own)].join(',') || '0'),
  };
  for (const [key, value] of Object.entries(entries)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
}

function results(state, own) {
  const query = folded(state.q);
  const words = query ? query.split(' ') : [];
  const across = state.only || words.length > 0;
  const flat = across || state.scope || !grouped(state.kind);
  const selected = state.shared ?? own;
  const seen = new Set(), sections = new Map();
  for (const entry of venues) {
    const key = favouriteId(entry);
    if (state.only && !selected.has(key)) continue;
    if (!across && state.kind !== entry.kind) continue;
    if (!across && state.late && !lateOnSunday(entry)) continue;
    if (!words.every(word => searchIndex.get(entry.id).includes(word))) continue;
    // The Orelle referral remains visible within its area. Combined lists count it once.
    if (flat && seen.has(key)) continue;
    seen.add(key);
    const title = flat ? kinds[entry.kind] : entry.group;
    if (!sections.has(title)) sections.set(title, []);
    sections.get(title).push(entry);
  }
  return { sections, flat, across, count: seen.size };
}

const escape = text => String(text ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);

function linkedName(entry) {
  const name = escape(entry.name);
  if (!entry.url.startsWith('https://')) return name;
  return `<a href="${escape(entry.url)}" target="_blank" rel="noopener noreferrer">${name}</a>`;
}

function venueCard(entry, own, showGroup) {
  const key = favouriteId(entry);
  const rating = (label, score) => score
    ? `<span>${label} ${escape(score.replace(/^(\d,\d)/, '$1/5'))}</span>` : '';
  const priceTag = entry.price
    ? `<span class="price" role="img" aria-label="${escape(entry.priceLabel)}">${escape(entry.price)}</span>` : '';
  const distance = entry.distance != null
    ? `ca. ${entry.distance.toLocaleString('nl-NL')} m lopen` : '';
  const phone = entry.phone?.replaceAll(' ', '');
  const other = entry.other === entry.sunday && entry.sunday ? 'dezelfde uren' : entry.other ?? 'onbekend';
  const heart = `<button type="button" class="heart" data-heart="${key}" aria-label="Favoriet ${escape(entry.name)}" aria-pressed="${own.has(key)}">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 21 3.5 12.6C-2 6.8 5.6-.7 12 5.6 18.4-.7 26 6.8 20.5 12.6Z"/></svg>
  </button>`;
  return `<article class="panel venue" data-place="${entry.id}">
    <div class="vtop"><div>
      <h3>${linkedName(entry)}</h3>
      ${showGroup && grouped(entry.kind) ? `<div class="tiny">${escape(entry.group)}</div>` : ''}
      ${entry.location ? `<div class="quiet">${escape(entry.location)}</div>` : ''}
    </div>${heart}</div>
    ${entry.description ? `<div>${escape(entry.description)}</div>` : ''}
    ${priceTag || distance ? `<div class="meta">${priceTag}${distance}</div>` : ''}
    ${entry.kind === 'grocery'
      ? `<strong>Zondag 4 april</strong><div>${escape(entry.sunday ?? 'Uren onbekend')}</div>
         <div class="tiny">Overige reisdagen · ${escape(other)}</div>
         ${phone && /^\+\d+$/.test(phone) ? `<a href="tel:${phone}">${escape(entry.phone)}</a>` : ''}`
      : `<div class="review">${rating('Google', entry.google)}${rating('Tripadvisor', entry.trip)}</div>`}
  </article>`;
}

function menu(order, kind) {
  return choices(kind).map(key =>
    `<option value="${key}"${key === order ? ' selected' : ''}>${sortLabels[key]}</option>`).join('');
}

function controls(state, { across, count }) {
  if (across) {
    const label = state.shared ? 'Gedeelde favorieten' : state.only ? 'Favorieten' : 'Gevonden';
    return `<div class="flex between"><b>${label} · ${count}</b>
      <button type="button" data-reset-food>Terug naar overzicht</button></div>`;
  }
  const { kind, order, scope, late, per } = state;
  const custom = !scope && per.size > 0;
  const extra = kind === 'grocery'
    ? `<label><input id="p27-sunday" type="checkbox"${late ? ' checked' : ''}>Zondag na 20.30 uur</label>`
    : grouped(kind)
      ? `<label><input type="checkbox" id="p27-scope"${scope ? ' checked' : ''}>Alle ${kind === 'village' ? 'restaurants' : 'bergrestaurants'} samen</label>` : '';
  return `<div class="groupctrl"><label for="p27-sort">Sorteer</label>
    <select id="p27-sort">${custom ? '<option value="" selected disabled>Per categorie</option>' : ''}${menu(custom ? '' : order, kind)}</select>
    <button type="button" data-reset-food>Reset</button></div>
    <div class="flex between">${extra}<span class="quiet">${captions[kind]}</span></div>`;
}

function sectionHTML([title, list], flat, state, own) {
  const id = groups.get(title);
  const order = flat ? state.order : state.per.get(id) ?? state.order;
  const grid = `<div class="venues">${list.sort(compare(order)).map(e => venueCard(e, own, flat)).join('')}</div>`;
  if (flat) {
    return `<div class="flex between venue-heading"><h3>${escape(title)}</h3><span class="quiet">${list.length}</span></div>${grid}`;
  }
  return `<details data-group="${id}" class="vgroup"${state.expanded.has(id) ? ' open' : ''}>
    <summary>${escape(title)} <span>${list.length}</span></summary>
    <div class="groupctrl"><select data-sort-group="${id}" aria-label="Sorteer ${escape(title)}">${menu(order, state.kind)}</select>
      <button type="button" data-reorder="${id}" aria-label="Reset ${escape(title)}">Reset</button>
    </div>${grid}</details>`;
}

export function initFood({ changed }) {
  const root = document.getElementById('p27-food');
  const find = selector => root.querySelector(selector);
  const query = find('#p27-q');
  const favourite = find('#p27-favourite');
  const content = find('#p27-venues');
  const own = storedIds();
  query.maxLength = 100;
  let state = initial('village');

  function updateHearts() {
    find('#p27-count').textContent = String(own.size);
    favourite.setAttribute('aria-label', 'Mijn favorieten · ' + own.size);
    favourite.setAttribute('aria-pressed', String(state.only && !state.shared));
    for (const heart of root.querySelectorAll('[data-heart]')) {
      heart.setAttribute('aria-pressed', String(own.has(heart.dataset.heart)));
    }
  }

  function render(focus) {
    const view = results(state, own);
    if (query.value !== state.q) query.value = state.q;
    for (const button of root.querySelectorAll('[data-kind]')) {
      button.setAttribute('aria-pressed', String(!view.across && button.dataset.kind === state.kind));
    }
    find('#p27-options').innerHTML = controls(state, view);
    const empty = folded(state.q) ? 'Geen resultaten. Probeer een piste, lift of gerecht.'
      : 'Nog geen favorieten. Tik op een hartje bij een locatie.';
    const list = [...view.sections].map(section => sectionHTML(section, view.flat, state, own)).join('');
    content.innerHTML = (list || `<div class="nada">${empty}</div>`) +
      '<p><a href="https://www.les3vallees.com/fr/news" target="_blank" rel="noopener noreferrer">Evenementenagenda van Les 3 Vallées ↗</a></p>';
    updateHearts();
    if (focus) find(focus)?.focus({ preventScroll: true });
  }

  function commit(focus) {
    render(focus);
    changed();
  }

  function setGroupOrder(id, order) {
    if (order === state.order) state.per.delete(id);
    else state.per.set(id, order);
    commit(`[data-sort-group="${id}"]`);
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if (data.kind) {
      state = initial(data.kind);
      commit();
    } else if (data.heart) {
      if (own.has(data.heart)) own.delete(data.heart);
      else own.add(data.heart);
      try { localStorage.setItem(favouritesKey, JSON.stringify([...own])); } catch { /* Session only. */ }
      if (state.only && !state.shared) {
        const cards = [...root.querySelectorAll('[data-heart]')];
        const index = cards.indexOf(button);
        const next = cards[index + 1] ?? cards[index - 1];
        commit(next ? `[data-heart="${next.dataset.heart}"]` : '#p27-favourite');
      } else {
        updateHearts();
      }
    } else if (button === favourite) {
      state.only = !state.only || !!state.shared;
      state.shared = null;
      state.q = '';
      commit();
    } else if (data.resetFood != null) {
      const { kind, expanded } = state;
      state = { ...initial(kind), expanded };
      commit('#p27-sort');
    } else if (data.reorder) {
      setGroupOrder(data.reorder, 'name');
    }
  });

  query.addEventListener('input', () => {
    state.q = query.value;
    commit();
  });
  root.addEventListener('change', ({ target }) => {
    if (target.id === 'p27-sort') {
      state.order = target.value;
      state.per.clear();
    } else if (target.id === 'p27-scope') {
      state.scope = target.checked;
    } else if (target.id === 'p27-sunday') {
      state.late = target.checked;
    } else if (target.dataset.sortGroup) {
      return setGroupOrder(target.dataset.sortGroup, target.value);
    } else return;
    commit('#' + target.id);
  });
  root.addEventListener('toggle', ({ target }) => {
    const key = target.dataset.group;
    if (!key || !target.isConnected || state.expanded.has(key) === target.open) return;
    if (target.open) state.expanded.add(key);
    else state.expanded.delete(key);
    changed();
  }, true);

  render();
  return {
    readParams(params) {
      state = readView(params, own, location.hash);
      render();
    },
    writeParams(params) {
      writeView(params, state, own);
    },
  };
}
