import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RESORTS, parisDate, parseOfficial, parseBackup, parseLumiplan, parseSkipassDescent, collectResort } from '../src/sources.js';
import { applyStoredReport, mergeStoredReport } from '../src/observations.js';

const NOW = new Date('2026-12-04T15:00:00Z');
const fixtures = Object.fromEntries(await Promise.all(RESORTS.flatMap(resort => ['official', 'backup', 'operations'].map(async source => {
  const key = `${source}-${resort.slug}`;
  return [key, await readFile(new URL(`./fixtures/${key}.html`, import.meta.url), 'utf8')];
}))));
const official = (slug = 'val-thorens') => fixtures[`official-${slug}`];
const backup = (slug = 'val-thorens') => fixtures[`backup-${slug}`];
const operations = (slug = 'val-thorens') => fixtures[`operations-${slug}`];
const values = report => report.measurements.map(value => value?.cm ?? null);
const forecast = () => ({ daily_units: { snowfall_sum: 'cm' }, daily: {
  time: Array.from({ length: 7 }, (_, index) => `2026-12-${String(4 + index).padStart(2, '0')}`),
  snowfall_sum: [0, 0, 1, 0, 0, 3, 1],
} });

function fetcher(resort, primaryHtml, operationsHtml = operations(resort.slug), weather = forecast()) {
  return async url => {
    if (url === resort.primaryUrl) return new Response(primaryHtml, { status: primaryHtml === null ? 503 : 200 });
    assert.notEqual(url, resort.backupUrl, 'production must not retry the provider that returned HTTP 403');
    if (url === resort.operationsUrl) return new Response(operationsHtml, { status: operationsHtml === null ? 503 : 200 });
    if (url === resort.descentUrl) return new Response('', { status: 503 });
    assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    return Response.json(weather);
  };
}

const descentBulletin = (resort, icon, text) => `<h1>Enneigement <a href="/stations/${resort.slug}.html">Station</a></h1>
  <div class="dateline">Dernière mise à jour le 22 décembre 2026 à 14:53</div>
  <h4>Retour skis aux pieds</h4><img src="/c/i/meteo/return-${icon}.png" /> ${text}<br>`;
const descentNow = new Date('2026-12-23T01:00:00Z');

test('Skipass distinguishes full, partial and unconfirmed ski returns by station and publication date', () => {
  for (const [icon, text, status] of [
    [2, "L'ensemble des secteurs de la station est assuré", 'open'],
    [1, 'Partiel: seul 1 ou plusieurs secteurs de la station sont assurés', 'partial'],
    [0, "le retour n'est pas assuré ou n'existe pas", 'unconfirmed'],
  ]) {
    const resort = RESORTS[0];
    const html = descentBulletin(resort, icon, text);
    const result = parseSkipassDescent(html, resort, descentNow);
    assert.equal(result.status, status);
    assert.equal(result.reportedAt, '2026-12-22T13:53:00.000Z');
    assert.equal(result.date, '2026-12-22');
    assert.equal(result.sourceUrl, resort.descentUrl);
    assert.equal(parseSkipassDescent(html, RESORTS[1], descentNow), null);
    assert.equal(parseSkipassDescent(html, resort, NOW), null);
    assert.equal(parseSkipassDescent(html + html, resort, descentNow), null);
    assert.equal(parseSkipassDescent(html.replace('dateline', 'unknown'), resort, descentNow), null);
    assert.equal(parseSkipassDescent(descentBulletin(resort, (icon + 1) % 3, text), resort, descentNow), null);
  }
});

test('Skipass replaces an older fallback and survives an outage without crossing resorts', async () => {
  const resort = RESORTS[0];
  const today = parisDate(descentNow);
  const html = descentBulletin(resort, 2, "L'ensemble des secteurs de la station est assuré");
  const live = await collectResort(resort, { now: descentNow, fetchFn: async url =>
    url === resort.descentUrl ? new Response(html) : new Response('', { status: 503 }) });
  assert.equal(live.sourceStatus.descent.status, 'parsed');
  const old = mergeStoredReport(null, [parseBackup(backup(), resort, NOW)], today);
  assert.equal(old.resorts[0].descent.date, '2026-12-04');
  const saved = mergeStoredReport(old, [live], today);
  assert.equal(saved.resorts[0].descent.source, 'Skipass');
  const offline = await collectResort(resort, { now: descentNow, fetchFn: async () => new Response('', { status: 503 }) });
  assert.equal(offline.sourceStatus.descent.status, 'unavailable');
  assert.deepEqual(applyStoredReport([offline], saved, today)[0].descent, { ...live.descent, retained: true });
  assert.equal(mergeStoredReport(null, [{ ...live, slug: RESORTS[1].slug }], today).resorts[1].descent, null);
});

test('real official fixtures preserve station identity and do not convert last-event snow to 24h totals', () => {
  const expected = [[70, 140], [27, 50], [null, null], [45, 92]];
  for (const [index, resort] of RESORTS.entries()) {
    const report = parseOfficial(official(resort.slug), resort, NOW);
    assert.deepEqual(values(report), expected[index]);
    assert.deepEqual(report.fresh, index === 2 ? [null, null] : [0, 0]);
    assert.equal(report.pistes, null);
    if (index === 2) {
      assert.equal(report.lastSnowfall, null, 'dormant Méribel report cannot supply stale March snowfall');
      assert.equal(report.snow24h, null);
    } else {
      assert.equal(report.measurements[0].date, '2026-12-04');
      assert.equal(report.measurements[0].source, 'Les 3 Vallées');
      assert.equal(report.measurements[0].sourceUrl, resort.primaryUrl);
      assert.equal(report.measurements[1].elevation, resort.heights[1]);
      assert.equal(report.measurements[1].comparable, true);
      assert.equal(report.lastSnowfall.date, index === 0 ? '2026-11-30' : '2026-11-26');
      assert.equal(report.snow24h.cm, 0);
      assert.equal(report.snow24h.kind, 'no-recent-snowfall');
    }
  }
});

test('real backup fixtures extract resort snow, closed/open piste counts, dates and provenance', () => {
  const expected = [
    { depth: [80, 150], open: 51, total: 75, lifts: [19, 23], time: '09:12' },
    { depth: [25, 150], open: 0, total: 81, lifts: [0, 30], time: '08:44' },
    { depth: [20, 145], open: 0, total: 72, lifts: [0, 43], time: '09:02' },
    { depth: [45, 115], open: 19, total: 107, lifts: [4, 57], time: '08:35' },
  ];
  for (const [index, resort] of RESORTS.entries()) {
    const report = parseBackup(backup(resort.slug), resort, NOW);
    assert.deepEqual(values(report), expected[index].depth);
    assert.equal(report.measurements[0].reportedAt, `2026-12-04T${expected[index].time}:00.000Z`);
    assert.equal(report.measurements[0].station, null);
    assert.equal(report.measurements[0].elevation, null);
    assert.equal(report.measurements[0].comparable, false);
    assert.equal(report.measurements[0].sourceUrl, resort.backupUrl);
    assert.equal(report.pistes.open, expected[index].open);
    assert.equal(report.pistes.total, expected[index].total);
    assert.equal(report.pistes.unit, 'pistes');
    assert.deepEqual([report.lifts.open, report.lifts.total], expected[index].lifts);
    assert.equal(report.lifts.unit, 'liften');
    assert.equal(report.descent.status, index === 0 || index === 3 ? 'open' : 'closed');
    assert.equal(report.lastSnowfall.date, '2026-11-26');
    assert.equal(report.lastSnowfall.reportDate, '2026-12-04');
    assert.deepEqual(report.fresh, [null, null]);
    assert.equal(report.snow24h.cm, 0);
    assert.equal(report.snow24h.kind, 'no-recent-snowfall');
  }
});

test('official station guard rejects a different resort and mismatched or swapped heights', () => {
  const meribel = RESORTS[2];
  assert.deepEqual(values(parseOfficial(official(), meribel, NOW)), [null, null]);
  assert.deepEqual(values(parseOfficial(official().replace('2300m', '1800m'), RESORTS[0], NOW)), [null, null]);
  assert.deepEqual(values(parseOfficial(official().replace('Cime Caron', 'Mont Vallon'), RESORTS[0], NOW)), [null, null]);
  assert.deepEqual(values(parseBackup(backup('meribel'), RESORTS[0], NOW)), [null, null]);
});

test('valid zeros and partial reports survive while malformed, missing and out-of-range values fail closed', () => {
  const zero = official().replace('70&nbsp;', '0&nbsp;').replace('140&nbsp;', '0&nbsp;');
  assert.deepEqual(values(parseOfficial(zero, RESORTS[0], NOW)), [0, 0], 'defined snow quality supports actual zeros');
  const oneZero = official().replace('70&nbsp;', '0&nbsp;');
  assert.deepEqual(values(parseOfficial(oneZero, RESORTS[0], NOW)), [0, 140]);
  const partial = official().replace('70&nbsp;<sub>cm</sub>', '-');
  assert.deepEqual(values(parseOfficial(partial, RESORTS[0], NOW)), [null, 140]);
  assert.deepEqual(values(parseOfficial(official().replace('70&nbsp;', '9000&nbsp;'), RESORTS[0], NOW)), [null, 140]);
  const missingBackup = backup().replace('<span>80 cm</span>', '<span>- cm</span>');
  assert.deepEqual(values(parseBackup(missingBackup, RESORTS[0], NOW)), [null, 150]);
  assert.deepEqual(values(parseBackup(backup().replace('<span>80 cm</span>', '<span>0 cm</span>'), RESORTS[0], NOW)), [0, 150]);
});

test('undated, impossible and future reports cannot become current observations', () => {
  for (const date of ['31/02/2026', '05/12/2026', '04/12/2099', 'not supplied']) {
    assert.deepEqual(values(parseOfficial(official().replace('04/12/2026', date), RESORTS[0], NOW)), [null, null]);
  }
  for (const date of ['31-02-2026', '05-12-2026', 'not supplied']) {
    assert.deepEqual(values(parseBackup(backup().replace('04-12-2026', date), RESORTS[0], NOW)), [null, null]);
  }
  assert.deepEqual(values(parseBackup(backup().replace('10:12', '23:59'), RESORTS[0], NOW)), [null, null]);
  assert.deepEqual(values(parseBackup(backup().replace('10:12', '25:30'), RESORTS[0], NOW)), [null, null]);
});

test('source timestamps handle Paris summer time and reject the nonexistent spring-transition hour', () => {
  assert.equal(parisDate(new Date('2026-12-03T23:30:00Z')), '2026-12-04');
  const july = backup().replaceAll('04-12-2026', '04-07-2026').replaceAll('26-11-2026', '01-07-2026');
  const parsed = parseBackup(july, RESORTS[0], new Date('2026-07-04T13:00:00Z'));
  assert.equal(parsed.measurements[0].reportedAt, '2026-07-04T08:12:00.000Z');
  const spring = backup().replaceAll('04-12-2026', '29-03-2026').replace('10:12', '02:30');
  assert.deepEqual(values(parseBackup(spring, RESORTS[0], NOW)), [null, null]);
});

test('piste counts are validated as numbers of pistes, retaining zero as a valid closed status', () => {
  for (const invalid of ['76 van 75', '51 van 0', '-1 van 75', '51.5 van 75', '51 km van 75 km']) {
    const report = parseBackup(backup().replace('51 van 75', invalid), RESORTS[0], NOW);
    assert.equal(report.pistes, null, invalid);
    assert.deepEqual(values(report), [80, 150], 'bad piste fields do not discard valid snow');
  }
});

test('last snowfall never points beyond its report date and an event amount is not a 24h total', () => {
  const primary = parseOfficial(official().replace('30/11/2026', '05/12/2026'), RESORTS[0], NOW);
  assert.equal(primary.lastSnowfall, null);
  assert.deepEqual(primary.fresh, [null, null]);
  const secondary = parseBackup(backup().replace('26-11-2026', '05-12-2026'), RESORTS[0], NOW);
  assert.equal(secondary.lastSnowfall, null);
});

test('explicit 24h amounts override inferred zeros and stale reports cannot supply current fresh snow', () => {
  const explicit = official().replace('</table>', '<tr><th>Fresh snow (24 h)</th><td>2 cm</td><td>4 cm</td></tr></table>');
  assert.deepEqual(parseOfficial(explicit, RESORTS[0], NOW).fresh, [2, 4]);
  assert.deepEqual(parseOfficial(explicit.replace('04/12/2026', '03/12/2026'), RESORTS[0], NOW).fresh, [null, null]);
  assert.equal(parseOfficial(explicit, RESORTS[0], NOW).snow24h, null, 'different station totals stay distinct');
});

test('live collector uses same-area Méribel snow reserves and obtains real open operations', async () => {
  const resort = RESORTS[2];
  const result = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official(resort.slug)) });
  assert.deepEqual(values(result), [49, 145]);
  assert.equal(result.pistes.open, 0);
  assert.deepEqual([result.lifts.open, result.lifts.total], [0, 42]);
  assert.equal(result.pistes.total, 78);
  assert.equal(result.pistes.scope, 'Méribel (Alpina + Mottaret)');
  assert.equal(result.snow24h, null);
  assert.deepEqual(result.fresh, [null, null]);
  assert.equal(result.lastSnowfall.date, '2026-11-26');
  assert.equal(result.lastSnowfall.source, 'Lumiplan');
  assert.equal(result.sourceStatus.backup.status, 'disabled');
  assert.equal(result.forecast.length, 7);
});

test('collector preserves original official observation dates for durable merge', async () => {
  const resort = RESORTS[0];
  const current = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official()) });
  assert.deepEqual(values(current), [70, 140]);
  assert.equal(current.lastSnowfall.date, '2026-11-30');
  const older = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official().replace('04/12/2026', '03/12/2026')) });
  assert.equal(older.measurements[0].date, '2026-12-03');
  assert.equal(older.lastSnowfall.source, 'Les 3 Vallées');
  assert.deepEqual(older.fresh, [null, null]);
});

test('unavailable sources and malformed forecasts fail independently without inventing zero', async () => {
  const resort = RESORTS[0];
  const sourceDown = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, null) });
  assert.deepEqual(values(sourceDown), [null, null]);
  assert.equal(sourceDown.pistes.open, 59, 'operations remain independent of missing snow depths');
  const noSources = await collectResort(resort, { now: NOW, fetchFn: async () => { throw new Error('network error'); } });
  assert.deepEqual(noSources.measurements, [null, null]);
  assert.equal(noSources.forecast, null);
  assert.equal(noSources.pistes, null);
  const malformed = forecast();
  malformed.daily.snowfall_sum[3] = null;
  const invalidForecast = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official(), operations(), malformed) });
  assert.deepEqual(values(invalidForecast), [70, 140]);
  assert.equal(invalidForecast.forecast, null);
  const wrongUnits = forecast();
  wrongUnits.daily_units.snowfall_sum = 'mm';
  assert.equal((await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official(), operations(), wrongUnits) })).forecast, null);
});

test('all four data requests launch in parallel and have abort signals', async () => {
  const resort = RESORTS[0];
  const started = [];
  const releases = [];
  const fetching = collectResort(resort, { now: NOW, fetchFn: (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    started.push(url);
    return new Promise(resolve => releases.push(() => resolve(new Response('', { status: 503 }))));
  } });
  assert.equal(started.length, 4);
  assert.ok(started.includes(resort.descentUrl));
  releases.forEach(release => release());
  assert.deepEqual((await fetching).measurements, [null, null]);
});

test('lift counts accept closed lifts and reject counts exceeding the total without dropping pistes', () => {
  const invalid = parseBackup(backup().replace('19 van 23', '24 van 23'), RESORTS[0], NOW);
  assert.equal(invalid.lifts, null);
  assert.equal(invalid.pistes.open, 51);
  const closed = parseBackup(backup().replace('19 van 23', '0 van 23'), RESORTS[0], NOW);
  assert.deepEqual([closed.lifts.open, closed.lifts.total], [0, 23]);
});

test('zero inference requires a current valid measurement and a last event strictly before yesterday', () => {
  for (const date of ['03/12/2026', '04/12/2026']) {
    const current = parseOfficial(official().replace('30/11/2026', date), RESORTS[0], NOW);
    assert.deepEqual(current.fresh, [null, null]);
    assert.equal(current.snow24h, null);
  }
  const twoDaysAgo = parseOfficial(official().replace('30/11/2026', '02/12/2026'), RESORTS[0], NOW);
  assert.deepEqual(twoDaysAgo.fresh, [0, 0]);
  assert.equal(twoDaysAgo.snow24h.kind, 'no-recent-snowfall');
  const stale = parseOfficial(official().replace('04/12/2026', '03/12/2026'), RESORTS[0], NOW);
  assert.equal(stale.snow24h, null);
  assert.deepEqual(stale.fresh, [null, null]);

  for (const date of ['03-12-2026', '04-12-2026']) {
    assert.equal(parseBackup(backup().replace('26-11-2026', date), RESORTS[0], NOW).snow24h, null);
  }
  const missingDepth = backup().replace('<span>80 cm</span>', '<span>- cm</span>').replace('<span>150 cm</span>', '<span>- cm</span>');
  assert.equal(parseBackup(missingDepth, RESORTS[0], NOW).snow24h, null);
  assert.equal(parseBackup(backup().replace('04-12-2026', '03-12-2026'), RESORTS[0], NOW).snow24h, null);
  assert.equal(parseOfficial(official('meribel'), RESORTS[2], NOW).snow24h, null);
});

test('explicit backup 24h snow is a single reported resort value and wins over an older-event inference', () => {
  const explicit = backup('meribel').replace('Laatste 24 uur </th><td> -', 'Laatste 24 uur </th><td> 2 cm');
  const report = parseBackup(explicit, RESORTS[2], NOW);
  assert.deepEqual(report.fresh, [null, null]);
  assert.deepEqual(report.snow24h, {
    cm: 2, date: '2026-12-04', source: 'Sneeuwhoogte.nl', sourceUrl: RESORTS[2].backupUrl,
    kind: 'reported', retained: false,
  });
});

test('collector keeps current 24h values aligned with the actual official observations', async () => {
  const resort = RESORTS[0];
  const primary = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official()) });
  assert.equal(primary.snow24h.source, 'Les 3 Vallées');
  assert.equal(primary.snow24h.cm, 0);
  const stale = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, official().replace('04/12/2026', '03/12/2026')) });
  assert.equal(stale.snow24h, null);
  assert.deepEqual(stale.fresh, [null, null]);
});

test('descent status is source-reported open/closed and never inferred from pistes', async () => {
  const resort = RESORTS[0];
  for (const unknown of ['-', 'geen melding', 'onbekend', 'open onder voorbehoud']) {
    const changed = backup().replace('Dalafdaling </th><td> open', `Dalafdaling </th><td> ${unknown}`);
    assert.equal(parseBackup(changed, resort, NOW).descent, null, unknown);
  }
  const closed = parseBackup(backup('meribel'), RESORTS[2], NOW);
  assert.equal(closed.descent.status, 'closed');
  assert.equal(closed.descent.date, '2026-12-04');
  const zeroPistes = backup().replace('51 van 75', '0 van 75');
  const result = parseBackup(zeroPistes, resort, NOW);
  assert.equal(result.pistes.open, 0);
  assert.equal(result.descent.status, 'open');
  assert.equal(result.descent.sourceUrl, resort.backupUrl);
});

test('real Lumiplan inventories count only opened alpine pistes and lifts, with explicit domain scope', () => {
  const expected = [
    { pistes: [59, 84], lifts: [23, 29] },
    { pistes: [0, 86], lifts: [0, 31] },
    { pistes: [0, 78], lifts: [0, 42] },
    { pistes: [19, 107], lifts: [4, 57] },
  ];
  for (const [index, resort] of RESORTS.entries()) {
    const report = parseLumiplan(operations(resort.slug), resort, NOW);
    for (const field of ['pistes', 'lifts']) {
      assert.deepEqual([report[field].open, report[field].total], expected[index][field]);
      assert.equal(report[field].date, '2026-12-04');
      assert.equal(report[field].source, 'Lumiplan');
      assert.equal(report[field].sourceUrl, resort.operationsUrl);
      assert.equal(report[field].scope, resort.operationsScope);
      assert.equal(report[field].priority, 0);
    }
    assert.equal(report.pistes.unit, 'pistes');
    assert.equal(report.lifts.unit, 'liften');
    assert.deepEqual(values(report), index === 2 ? [49, 145] : [null, null], 'snow reserve is limited to the requested Méribel ski area');
    assert.equal(report.descent, null, 'open pistes do not imply an open valley descent');
  }
});

test('scheduled summary totals and non-alpine activities do not become open pistes or lifts', () => {
  const report = parseLumiplan(operations('meribel'), RESORTS[2], NOW);
  assert.match(operations('meribel'), /<span class="strong">15<\/span>\s*\/48/);
  assert.equal(report.pistes.open, 0);
  assert.equal(report.lifts.open, 0);
  assert.equal(report.pistes.total, 78, 'includes closed/out-of-season inventory but excludes Nordic routes, snowparks and links');
});

test('the published evening phase counts scheduled piste colours and lifts for the next ski day', () => {
  const night = operations().replace(
    '<span class="intro_maj">Mis à jour le 04/12/2026 à 14:42</span>',
    '<div class="maj_soir"><span class="intro_maj">Mis à jour le 04/12/2026 à 18:27</span><span class="intro_maj_nuit">Prévisions d\'ouvertures pour 10h</span></div>',
  ).replaceAll(/(<span class="nom">[^<]*<\/span>)/g, '$1<div class="heure"><span>09:00</span> - <span>16:45</span></div>');
  const report = parseLumiplan(night, RESORTS[0], new Date('2026-12-04T18:30:00Z'), { evening: true });
  assert.deepEqual([report.pistes.open, report.pistes.total, report.lifts.open, report.lifts.total], [59, 84, 23, 29]);
  assert.equal(report.pistes.date, '2026-12-04');
  assert.equal(report.pistes.operatingDate, '2026-12-05');
  assert.equal(report.lifts.period, 'plan');
  assert.equal(new URL(report.pistes.sourceUrl).searchParams.get('isSoir'), 'true');
  assert.deepEqual(report.pistes.byColour, {
    green: { open: 11, total: 12 }, blue: { open: 28, total: 35 },
    red: { open: 19, total: 29 }, black: { open: 1, total: 8 },
  });
});

test('Lumiplan evening markup does not turn live openings or a morning schedule into a next-day plan', () => {
  const bulletin = operations().replace(
    '<span class="intro_maj">Mis à jour le 04/12/2026 à 14:42</span>',
    '<div class="maj_soir"><span class="intro_maj">Mis à jour le 04/12/2026 à 10:12</span></div>',
  );
  const day = parseLumiplan(bulletin, RESORTS[0], new Date('2026-12-04T10:00:00Z'));
  assert.deepEqual([day.pistes.open, day.lifts.open], [59, 23]);
  assert.equal(day.pistes.operatingDate, '2026-12-04');
  assert.equal(day.pistes.period, 'day');
  assert.equal(day.lifts.sourceUrl, RESORTS[0].operationsUrl);

  const before = bulletin.replace('10:12', '07:45')
    .replaceAll('lp_runway_trail_opened.svg', 'lp_runway_trail_scheduled.svg');
  const morning = parseLumiplan(before, RESORTS[0], new Date('2026-12-04T07:00:00Z'));
  assert.equal(morning.pistes, null);
  assert.equal(morning.lifts, null);
});

test('before opening a confirmed overnight 10h bulletin plans today on a cold start, never tomorrow', async () => {
  const resort = RESORTS[0];
  const now = new Date('2026-12-04T02:00:00Z');
  const night = operations().replace(
    '<span class="intro_maj">Mis à jour le 04/12/2026 à 14:42</span>',
    '<div class="maj_soir"><span class="intro_maj">Mis à jour le 04/12/2026 à 02:50</span></div>',
  ).replaceAll(/(<span class="nom">[^<]*<\/span>)/g, '$1<div class="heure">09:00 - 16:45</div>');
  const forecast = night.replace('02:50</span>', "02:50</span><span class=\"intro_maj_nuit\">Prévisions d'ouvertures pour 10h</span>");
  const eveningUrl = resort.operationsUrl.replace('isSoir=false', 'isSoir=true');
  const load = html => collectResort(resort, { now, fetchFn: url =>
    url === eveningUrl ? new Response(html) : fetcher(resort, official(), night)(url),
  });
  const report = await load(forecast);
  assert.equal(report.sourceStatus.operations.status, 'parsed');
  assert.equal(report.pisteDayEnded, undefined);
  const [stored] = applyStoredReport([report], null, '2026-12-04');
  assert.equal(stored.pistes.period, 'plan');
  assert.equal(stored.pistes.operatingDate, '2026-12-04');
  assert.equal(stored.lifts.operatingDate, '2026-12-04');
  assert.deepEqual([stored.pistes.open, stored.lifts.open], [59, 23]);
  assert.equal((await load(night)).pistes, null);
  assert.equal((await load(forecast.replace('pour 10h', 'pour demain'))).pistes, null);
  assert.equal(parseLumiplan(forecast, resort, new Date('2026-12-04T08:01:00Z'), { evening: true }).pistes, null);
});

test('after the final piste hours, use the separate evening forecast despite old open flags and a lift running late', async () => {
  const resort = RESORTS[2];
  const day = operations(resort.slug).replace(
    /<span class="intro_maj">[^<]*<\/span>/,
    '<div class="maj_soir"><span class="intro_maj">Mis à jour le 04/12/2026 à 17:20</span></div>',
  ).replaceAll(/(<span class="nom">[^<]*<\/span>)/g, '$1<div class="heure">09:00 - 17:00</div>')
    .replace('09:00 - 17:00', '07:30 - 23:30')
    .replace(/(DOWNHILL_SKIING_[^\n]*?lp_runway_trail_)scheduled\.svg/, '$1opened.svg');
  const evening = day.replace('à 17:20</span>', "à 17:20</span><span class=\"intro_maj_nuit\">Prévisions d'ouvertures pour 10h</span>")
    .replaceAll('lp_runway_trail_scheduled.svg', 'lp_runway_trail_opened.svg');
  const now = new Date('2026-12-04T16:30:00Z');
  const eveningUrl = resort.operationsUrl.replace('isSoir=false', 'isSoir=true');
  const load = eveningHtml => collectResort(resort, { now, fetchFn: url =>
    url === eveningUrl ? new Response(eveningHtml) : fetcher(resort, official(resort.slug), day)(url),
  });
  const planned = await load(evening);
  assert.equal(planned.pisteDayEnded, true);
  assert.equal(planned.pistes.period, 'plan');
  assert.equal(planned.pistes.operatingDate, '2026-12-05');
  assert.equal(planned.pistes.sourceUrl, eveningUrl);
  assert.ok(planned.pistes.open > 0);
  assert.equal(planned.lifts.period, 'plan');
  const unconfirmed = await load(day);
  assert.equal(unconfirmed.pisteDayEnded, true);
  assert.equal(unconfirmed.pistes, null);
});

test('an all-closed live inventory after its final operating time does not erase the day count', () => {
  const closed = operations().replace('14:42', '18:15')
    .replaceAll('lp_runway_trail_opened.svg', 'lp_runway_trail_closed.svg')
    .replaceAll(/(<span class="nom">[^<]*<\/span>)/g, '$1<div class="heure"><span>09:00</span> - <span>16:45</span></div>');
  const report = parseLumiplan(closed, RESORTS[0], new Date('2026-12-04T18:30:00Z'));
  assert.equal(report.pistes, null);
  assert.equal(report.lifts, null);
});

test('duplicate inventory rows are counted once and contradictory copies fail closed', () => {
  const source = operations();
  const row = source.split('\n').find(line => line.startsWith('<div class="POI_info">'));
  assert.ok(row.includes('TRAM.svg'));
  const repeated = source.replace(row, row + '\n' + row);
  assert.equal(parseLumiplan(repeated, RESORTS[0], NOW).lifts.total, 29);
  const conflicting = source.replace(row, row + '\n' + row.replace('lp_runway_trail_opened.svg', 'lp_runway_trail_closed.svg'));
  const result = parseLumiplan(conflicting, RESORTS[0], NOW);
  assert.equal(result.lifts, null);
  assert.equal(result.pistes.total, 84);
});

test('Lumiplan rejects wrong resorts, missing dates, future timestamps and unknown state markup', () => {
  assert.equal(parseLumiplan(operations(), RESORTS[2], NOW).pistes, null);
  assert.equal(parseLumiplan(operations().replace('04/12/2026', '05/12/2026'), RESORTS[0], NOW).pistes, null);
  assert.equal(parseLumiplan(operations().replace('Mis à jour le', 'Update missing'), RESORTS[0], NOW).pistes, null);
  assert.equal(parseLumiplan(operations().replace('14:42', '23:59'), RESORTS[0], NOW).pistes, null);
  const unknownState = operations().replace('lp_runway_trail_opened.svg', 'lp_runway_trail_unrecognized.svg');
  assert.equal(parseLumiplan(unknownState, RESORTS[0], NOW).lifts, null);
});

test('real Méribel snow reserve preserves actual stations and bulletin-date provenance without invented 24h snow', () => {
  const resort = RESORTS[2];
  const report = parseLumiplan(operations('meribel'), resort, NOW);
  assert.deepEqual(report.measurements, [
    { cm: 49, station: 'Méribel-Mottaret Centre', elevation: 1800 },
    { cm: 145, station: 'Saulire (Mottaret)', elevation: 2700 },
  ].map(station => ({
    ...station, date: '2026-12-04', reportedAt: null, fetchedAt: NOW.toISOString(),
    source: 'Lumiplan', sourceUrl: resort.operationsUrl, comparable: false,
    priority: 0.5, dateKind: 'bulletin', retained: false,
  })));
  assert.deepEqual(report.lastSnowfall, {
    date: '2026-11-26', reportDate: '2026-12-04', source: 'Lumiplan',
    sourceUrl: resort.operationsUrl, priority: 0.5, dateKind: 'bulletin', retained: false,
  });
  assert.deepEqual(report.fresh, [null, null]);
  assert.equal(report.snow24h, null, 'the bulletin date and old last-event date cannot establish a rolling 24h total');
});

test('Méribel bulletin prefers Mottaret for the valley and Mont Vallon for the summit', () => {
  const resort = RESORTS[2];
  const replaceAlpina = depths => {
    let index = 0;
    return operations('meribel').replace(/<span class="text">0 cm<\/span>/g,
      () => `<span class="text">${depths[index++]}</span>`);
  };
  const exact = parseLumiplan(replaceAlpina(['32 cm', '90 cm']), resort, NOW);
  assert.deepEqual(values(exact), [49, 90]);
  assert.deepEqual(exact.measurements.map(record => [record.station, record.elevation, record.comparable]), [
    ['Méribel-Mottaret Centre', 1800, false], ['Mont Vallon', 2952, true],
  ]);
  const partial = parseLumiplan(replaceAlpina(['32 cm', '-']).replace('49 cm', '-'), resort, NOW);
  assert.deepEqual(values(partial), [32, 145]);
  assert.equal(partial.measurements[1].station, 'Saulire (Mottaret)');
  assert.equal(partial.measurements[1].comparable, false);
});

test('collector prefers Mottaret over Méribel Centre on the same day and keeps a valid summit', async () => {
  const resort = RESORTS[2];
  const primary = depths => {
    let index = 0;
    return official('meribel').replace('31/03/2026', '30/11/2026').replace(/\b0&nbsp;<sub>cm<\/sub>/g,
      () => depths[index] === null ? (index++, '-') : `${depths[index++]}&nbsp;<sub>cm</sub>`);
  };
  const exact = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, primary([32, 90])) });
  assert.deepEqual(values(exact), [49, 90]);
  assert.equal(exact.measurements[0].source, 'Lumiplan');
  assert.equal(exact.measurements[1].source, 'Les 3 Vallées');
  assert.equal(exact.lastSnowfall.source, 'Les 3 Vallées');
  const older = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, primary([32, 90]).replace('04/12/2026', '03/12/2026')) });
  assert.deepEqual(values(older), [49, 145], 'A fresh area bulletin takes precedence over an older primary depth');
  assert.ok(older.measurements.every(record => record.source === 'Lumiplan'));
  for (const [depths, expected] of [[[null, 90], [49, 90]], [[32, null], [49, 145]]]) {
    const report = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, primary(depths)) });
    assert.deepEqual(values(report), expected);
    assert.equal(report.measurements[0].source, 'Lumiplan');
    assert.equal(report.measurements[1].source, depths[1] === null ? 'Lumiplan' : 'Les 3 Vallées');
  }
  const unavailable = await collectResort(resort, { now: NOW, fetchFn: fetcher(resort, null) });
  assert.deepEqual(values(unavailable), [49, 145]);
  assert.equal(unavailable.snow24h, null);
});

test('Méribel reserve rejects placeholder zeros, invalid depths and mismatched station elevations', () => {
  const source = operations('meribel');
  const resort = RESORTS[2];
  const placeholders = source.replace('49 cm', '0 cm').replace('145 cm', '0 cm').replaceAll('Fraîche', '');
  assert.deepEqual(values(parseLumiplan(placeholders, resort, NOW)), [null, null]);
  assert.equal(parseLumiplan(placeholders, resort, NOW).lastSnowfall, null);
  const invalid = source.replace('49 cm', '- cm').replace('145 cm', '9000 cm');
  assert.deepEqual(values(parseLumiplan(invalid, resort, NOW)), [null, null]);
  const otherStation = source.replace('- 1800 m', '- 1850 m').replace('- 2700 m', '- 2800 m');
  assert.deepEqual(values(parseLumiplan(otherStation, resort, NOW)), [null, null]);
  assert.equal(parseLumiplan(invalid, resort, NOW).pistes.total, 78, 'invalid snow does not discard independent operations');
});

test('Méribel reserve rejects future events while retaining valid depths and their original bulletin date', () => {
  const resort = RESORTS[2];
  const futureEvent = operations('meribel').replaceAll('26/11/2026', '05/12/2026');
  const report = parseLumiplan(futureEvent, resort, NOW);
  assert.deepEqual(values(report), [49, 145]);
  assert.equal(report.lastSnowfall, null);
  const older = parseLumiplan(operations('meribel').replace('04/12/2026 à', '03/12/2026 à'), resort, NOW);
  assert.ok(older.measurements.every(record => record.date === '2026-12-03' && record.reportedAt === null));
  const futureBulletin = parseLumiplan(operations('meribel').replace('04/12/2026 à', '05/12/2026 à'), resort, NOW);
  assert.deepEqual(values(futureBulletin), [null, null]);
});
