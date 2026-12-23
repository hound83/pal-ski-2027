function element(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function action(label, callback) {
  const button = element('button', label);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}

const format = value => value.toLocaleString('nl-NL', { maximumFractionDigits: 2 });
const stamp = date => new Date(date + 'T12:00:00Z').toLocaleDateString('nl-NL', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
});

export function initPool() {
  const panel = document.getElementById('p27-pool');
  const form = document.getElementById('p27-form');
  const submit = document.getElementById('p27-add');
  const list = document.getElementById('p27-bets');
  const fields = form.elements;
  const info = element('p', '', 'quiet');
  const status = element('p');
  status.setAttribute('role', 'status');
  list.before(info, status);
  form.hidden = true;
  fields.low.inputMode = fields.high.inputMode = 'numeric';
  let editing = null, saving = false, previous = '', poll, reading;
  const cancel = action('Annuleren', () => { edit(null); fields.who.focus(); });
  cancel.hidden = true;
  form.append(cancel);

  function notice(message, error = false) {
    status.hidden = !message;
    status.textContent = message;
    status.className = error ? 'pool-error' : '';
  }

  function edit(entry) {
    editing = entry?.id ?? null;
    fields.who.value = entry?.who ?? '';
    fields.low.value = entry?.low ?? '';
    fields.high.value = entry?.high ?? '';
    cancel.hidden = !entry;
    submit.textContent = entry ? 'Opslaan' : 'Voeg toe';
    notice('');
    if (entry) fields.who.focus();
  }

  function render(pool) {
    const snapshot = JSON.stringify(pool);
    if (snapshot === previous) return; // Keep focus and avoid repeated live announcements.
    previous = snapshot;
    const { closed, actual, forecast, entries } = pool;
    if (editing && (closed || !entries.some(x => x.id === editing && x.mine))) edit(null);
    form.hidden = closed;
    info.textContent = !closed
      ? 'Meedoen kan t/m 30 maart, Franse tijd. Wijzigen en wissen kan in deze browser zolang je de cookies bewaart.'
      : actual ? 'Uitslag op basis van de eerste volledige meting van Les 3 Vallées op 31 maart.'
        : 'Inschrijving gesloten. We wachten op de metingen van 31 maart voor dal en top.';
    const board = element('div', '', 'pool-board');
    board.classList.toggle('scored', Boolean(actual));
    const header = element('div', '', 'pool-row quiet');
    header.append(element('span', 'In cm'), element('span', 'Dal'), element('span', 'Top'));
    if (actual) header.append(element('span', 'Verschil'));
    board.append(header);

    function row(name, values, category) {
      const line = element('div', '', 'pool-row ' + category);
      line.append(element('strong', name), element('span', format(values.low)), element('span', format(values.high)));
      if (actual) line.append(element('span', values.score == null ? '—' : format(values.score)));
      board.append(line);
      return line;
    }

    if (actual) row('Gemeten', actual, 'pool-actual');
    if (forecast) row('PAL-projectie · ' + stamp(forecast.date), forecast, 'pool-forecast');
    else board.append(element('p', closed ? 'Geen PAL-projectie vastgelegd.' : 'PAL wacht op een volledige meting en verwachting.', 'quiet'));
    for (const entry of entries) {
      const winner = actual && entry.score === entries[0].score;
      const line = row(entry.who, entry, winner ? 'pool-winner' : '');
      if (winner) line.firstChild.append(element('small', 'Winnaar'));
      if (!entry.mine || closed) continue;
      const buttons = element('div', '', 'pool-actions');
      const change = action('Wijzig', () => edit(entry));
      const remove = action('Wis', () => {
        if (window.confirm('De voorspelling van ' + entry.who + ' wissen?')) save('DELETE', { id: entry.id });
      });
      change.setAttribute('aria-label', 'Wijzig de voorspelling van ' + entry.who);
      remove.setAttribute('aria-label', 'Wis de voorspelling van ' + entry.who);
      buttons.append(change, remove);
      line.append(buttons);
    }
    if (!entries.length) board.append(element('p', closed ? 'Geen inzendingen.' : 'Doe als eerste een voorspelling.', 'quiet'));
    list.replaceChildren(board);
  }

  async function request(method, values, signal) {
    const response = await fetch('/api/pool', {
      method, signal, cache: 'no-store', credentials: 'same-origin',
      headers: values ? { 'Content-Type': 'application/json' } : {},
      body: values ? JSON.stringify(values) : undefined,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(data?.entries)) throw new Error(data?.error || '');
    return data;
  }

  async function load() {
    if (saving || reading || !panel.open || document.hidden || !panel.getClientRects().length) return;
    const controller = new AbortController();
    reading = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    if (!previous) notice('Sneeuwpool ophalen…');
    try {
      const pool = await request('GET', undefined, controller.signal);
      if (controller !== reading) return;
      if (!previous || status.dataset.retry) notice('');
      delete status.dataset.retry;
      render(pool);
    } catch {
      if (controller !== reading) return;
      status.dataset.retry = 'true';
      notice('De sneeuwpool kon niet worden bijgewerkt. We proberen het zo opnieuw.', true);
    } finally {
      clearTimeout(timeout);
      if (controller === reading) reading = null;
    }
  }

  async function save(method, values) {
    if (saving) return;
    saving = true;
    reading?.abort();
    reading = null;
    delete status.dataset.retry;
    for (const field of [...fields, ...list.querySelectorAll('button')]) field.disabled = true;
    notice(method === 'DELETE' ? 'Wissen…' : 'Opslaan…');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const pool = await request(method, values, controller.signal);
      if (method !== 'DELETE' || editing === values.id) edit(null);
      render(pool);
      notice(method === 'DELETE' ? 'Voorspelling gewist.' : 'Voorspelling van ' + values.who + ' opgeslagen.');
    } catch (error) {
      notice(error.name === 'Error' && error.message || 'Geen bevestiging ontvangen. Controleer de lijst voordat je het opnieuw probeert.', true);
    } finally {
      clearTimeout(timeout);
      saving = false;
      for (const field of [...fields, ...list.querySelectorAll('button')]) field.disabled = false;
    }
  }

  function send() {
    if (saving || form.hidden || !form.reportValidity()) return;
    save(editing ? 'PATCH' : 'POST', {
      id: editing || undefined,
      who: fields.who.value.trim(),
      low: fields.low.valueAsNumber, high: fields.high.valueAsNumber,
    });
  }
  submit.addEventListener('click', send);
  form.addEventListener('submit', event => { event.preventDefault(); send(); });
  form.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.target.tagName === 'INPUT') {
      event.preventDefault();
      send();
    }
  });
  function sync() {
    clearInterval(poll);
    if (panel.open && !document.hidden) {
      load();
      poll = setInterval(load, 30000);
    }
  }
  panel.addEventListener('toggle', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
}
