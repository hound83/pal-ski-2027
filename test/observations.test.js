import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mergeStoredReport, seedStoredReport, applyStoredReport, selectMeasurement, validDate } from '../src/observations.js';

const initialObservations = JSON.parse(await readFile(new URL('../data/initial-observations.json', import.meta.url), 'utf8'));

const today = '2026-12-04';
const measurement = (overrides = {}) => ({
  cm: 20, date: today, reportedAt: '2026-12-04T09:02:00.000Z',
  fetchedAt: '2026-12-04T12:00:00.000Z',
  source: 'Sneeuwhoogte.nl', sourceUrl: 'https://www.sneeuwhoogte.nl/overzicht/frankrijk/savoie/les-trois-vall%C3%A9es/m%C3%A9ribel',
  station: null, elevation: null, comparable: false, priority: 1, retained: false, ...overrides
});
const official = (overrides = {}) => measurement({
  source: 'Les 3 Vallées', sourceUrl: 'https://www.les3vallees.com/en/live/weather/meribel',
  station: 'Méribel Centre', elevation: 1450, comparable: true, priority: 0, reportedAt: null, ...overrides
});
const report = (measurements = [measurement(), measurement({cm:145})], overrides = {}) => [{
  slug: 'meribel', measurements, fresh: [null, null], forecast: [{date:today,cm:3}],
  pistes: {open:0,total:72,date:today,reportedAt:'2026-12-04T09:02:00.000Z',
    source:'Sneeuwhoogte.nl',sourceUrl:measurement().sourceUrl,unit:'pistes',retained:false},
  lastSnowfall:{date:'2026-11-26',reportDate:today,source:'Sneeuwhoogte.nl',sourceUrl:measurement().sourceUrl,priority:1,retained:false},
  ...overrides
}];
const meribel = state => state.resorts.find(r=>r.slug==='meribel');

test('empty source response retains each measurement with the original date and provenance', () => {
  const saved = mergeStoredReport(null, report(), today);
  const failed = report([null,null], {pistes:null,lastSnowfall:null,forecast:null});
  const [,,result] = applyStoredReport(failed, saved, '2026-12-05');
  assert.deepEqual(result.depth,[20,145]);
  assert.equal(result.measurements[0].date,today);
  assert.equal(result.measurements[0].source,'Sneeuwhoogte.nl');
  assert.equal(result.measurements[0].retained,true);
  assert.equal(result.pistes.open,0);
  assert.equal(result.pistes.retained,true);
  assert.equal(result.lastSnowfall.date,'2026-11-26');
  assert.equal(result.lastSnowfall.retained,true);
  assert.equal(result.forecast,null);
  assert.deepEqual(result.fresh,[null,null]);
});

test('partial recovery updates only the new observation and leaves the other measurement dated', () => {
  const saved = mergeStoredReport(null, report(), today);
  const live = report([measurement({cm:30,date:'2026-12-05',reportedAt:null}),null],{pistes:null,lastSnowfall:null});
  const [,,result] = applyStoredReport(live,saved,'2026-12-05');
  assert.deepEqual(result.depth,[30,145]);
  assert.deepEqual(result.measurements.map(m=>m.date),['2026-12-05',today]);
  assert.deepEqual(result.measurements.map(m=>m.retained),[false,true]);
  assert.equal(result.date,null);
});

test('newer backup can replace yesterday official; same-day official takes priority', () => {
  const initial = mergeStoredReport(null,report([official({date:'2026-12-03'}),null]),today);
  const newer = mergeStoredReport(initial,report([measurement(),null]),today);
  assert.equal(meribel(newer).measurements[0].source,'Sneeuwhoogte.nl');
  const recovered = mergeStoredReport(newer,report([official({cm:25}),null]),today);
  assert.equal(meribel(recovered).measurements[0].cm,25);
  const fallback = mergeStoredReport(recovered,report([measurement({cm:21}),null]),today);
  assert.equal(meribel(fallback).measurements[0].source,'Les 3 Vallées');
});

test('invalid, undated, future and older data never erase or relabel a stored observation', () => {
  const saved = mergeStoredReport(null,report(),today);
  for (const bad of [
    measurement({cm:null}), measurement({cm:NaN}), measurement({cm:-1}), measurement({cm:2001}),
    measurement({date:'2026-02-31'}), measurement({date:'2026-12-05'}),
    measurement({date:null}), measurement({date:'2026-12-03'}),
    measurement({sourceUrl:'javascript:alert(1)'})
  ]) {
    const next = mergeStoredReport(saved,report([bad,null]),today);
    assert.deepEqual(meribel(next).measurements,meribel(saved).measurements);
  }
  assert.equal(validDate('2026-02-29',today),false);
  assert.equal(validDate('2024-02-29',today),true);
});

test('genuine zero measurements replace older snow while missing values do not', () => {
  const saved = mergeStoredReport(null,report(),today);
  const next = mergeStoredReport(saved,report([measurement({cm:0,reportedAt:'2026-12-04T11:00:00.000Z'}),null]),today);
  assert.equal(meribel(next).measurements[0].cm,0);
  assert.equal(meribel(next).measurements[1].cm,145);
});

test('an older same-day source timestamp cannot roll back a correction', () => {
  const saved = mergeStoredReport(null,report([measurement({cm:30,reportedAt:'2026-12-04T11:00:00.000Z'}),null]),today);
  const next = mergeStoredReport(saved,report([measurement({cm:20,fetchedAt:'2026-12-04T13:00:00.000Z'}),null]),today);
  assert.equal(meribel(next).measurements[0].cm,30);
});

test('unchanged observations are not rewritten solely because they were fetched again', () => {
  const saved = mergeStoredReport(null,report(),today);
  const again = mergeStoredReport(saved,report([measurement({fetchedAt:'2026-12-04T14:00:00.000Z'}),measurement({cm:145,fetchedAt:'2026-12-04T14:00:00.000Z'})]),today);
  assert.deepEqual(again,saved);
});

test('invalid piste ratios and impossible snowfall dates cannot overwrite good reports', () => {
  const saved = mergeStoredReport(null,report(),today);
  const live=report([null,null],{
    pistes:{...report()[0].pistes,open:90,total:72},
    lastSnowfall:{...report()[0].lastSnowfall,date:'2026-12-05'}
  });
  const result=meribel(mergeStoredReport(saved,live,today));
  assert.deepEqual(result.pistes,meribel(saved).pistes);
  assert.deepEqual(result.lastSnowfall,meribel(saved).lastSnowfall);
});

test('retained depths never reuse fresh snow or persist forecast predictions', () => {
  const saved=mergeStoredReport(null,report([official({cm:40}),null],{fresh:[5,0]}),today);
  assert.equal('forecast' in meribel(saved),false);
  assert.equal('fresh' in meribel(saved),false);
  const [,,result]=applyStoredReport(report([null,null],{fresh:[5,0],forecast:null}),saved,today);
  assert.equal(result.measurements[0].retained,true);
  assert.deepEqual(result.fresh,[null,null]);
});

test('yesterday measurements are shared through server history, with independent station dates', () => {
  const first = report([measurement({cm:15,date:'2026-12-03',reportedAt:null}),measurement({cm:130,date:'2026-12-03',reportedAt:null})]);
  const saved = mergeStoredReport(null,first,today);
  const current = report([measurement({cm:20}),measurement({cm:145})]);
  const merged = mergeStoredReport(saved,current,today);
  const [,,result] = applyStoredReport(current,merged,today);
  assert.deepEqual(result.previousMeasurements.map(m=>m.cm),[15,130]);
  assert.deepEqual(result.previousMeasurements.map(m=>m.date),['2026-12-03','2026-12-03']);
  assert.deepEqual(result.depth,[20,145]);
});

test('daily history keeps fourteen days while an older last-valid observation stays available', () => {
  let state;
  for (let d=1;d<=18;d++) {
    const date='2026-12-'+String(d).padStart(2,'0');
    state=mergeStoredReport(state,report([measurement({cm:d,date,reportedAt:null}),null]),date);
  }
  assert.equal(Object.keys(meribel(state).dailyMeasurements).length,14);
  assert.equal(meribel(state).dailyMeasurements['2026-12-04'],undefined);
  const [,,publicHistory] = applyStoredReport([], state, '2026-12-18');
  assert.equal(publicHistory.history.length, 14);
  assert.equal(publicHistory.history[0].date, '2026-12-05');
  assert.equal(publicHistory.history.at(-1).measurements[0].cm, 18);
  const later=mergeStoredReport(state,[],'2027-01-03');
  assert.deepEqual(meribel(later).dailyMeasurements,{});
  assert.equal(meribel(later).measurements[0].cm,18);
  assert.equal(meribel(later).measurements[0].date,'2026-12-18');
});

test('the saved next-day piste plan survives late day updates and is replaced by the new ski day report', () => {
  const counts = {
    date: '2026-12-04', operatingDate: '2026-12-05', period: 'plan',
    open: 15, total: 78, priority: 0, unit: 'pistes', source: 'Lumiplan',
    sourceUrl: 'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=true&lang=fr&station=meribel',
    reportedAt: '2026-12-04T17:27:00Z',
  };
  const makeReport = pistes => report([null, null], { pistes });
  const planned = mergeStoredReport(null, makeReport(counts), '2026-12-04');
  const late = mergeStoredReport(planned, makeReport({
    ...counts, open: 0, operatingDate: '2026-12-04', period: 'day', reportedAt: '2026-12-04T18:15:00Z',
  }), '2026-12-04');
  assert.equal(meribel(late).pistes.open, 15);
  const newDay = mergeStoredReport(late, makeReport({
    ...counts, open: 17, date: '2026-12-05', period: 'day', reportedAt: '2026-12-05T08:30:00Z',
  }), '2026-12-05');
  assert.equal(meribel(newDay).pistes.open, 17);
  assert.equal(meribel(newDay).pistes.period, 'day');

  const mislabeled = mergeStoredReport(null, makeReport({
    ...counts, date: '2026-12-05', operatingDate: '2026-12-06', reportedAt: '2026-12-05T08:30:00Z',
  }), '2026-12-05');
  const corrected = mergeStoredReport(mislabeled, makeReport({
    ...counts, open: 17, date: '2026-12-05', period: 'day', reportedAt: '2026-12-05T08:30:00Z',
  }), '2026-12-05');
  assert.equal(meribel(corrected).pistes.period, 'day');
  assert.equal(meribel(corrected).pistes.open, 17);
});

test('lift and descent state remains dated on failure while 24h snowfall is never reused', () => {
  const live=report();
  live[0].lifts={...live[0].pistes,open:0,total:43,unit:'liften'};
  live[0].descent={date:today,status:'closed',source:'Sneeuwhoogte.nl',sourceUrl:measurement().sourceUrl};
  live[0].snow24h={date:today,cm:0,source:'Sneeuwhoogte.nl',sourceUrl:measurement().sourceUrl,kind:'no-recent-snowfall'};
  const saved=mergeStoredReport(null,live,today);
  assert.equal('snow24h' in meribel(saved),false);
  const [,,fresh]=applyStoredReport(live,saved,today);
  assert.equal(fresh.snow24h.cm,0);
  const [,,failed]=applyStoredReport([],saved,'2026-12-05');
  assert.equal(failed.lifts.open,0);
  assert.equal(failed.lifts.date,today);
  assert.equal(failed.lifts.retained,true);
  assert.equal(failed.descent.status,'closed');
  assert.equal(failed.descent.retained,true);
  assert.equal(failed.snow24h,null);
});

test('captured real-source baseline is retained with original timestamps and no fresh snowfall or forecast', () => {
  const saved = seedStoredReport(null, initialObservations, today);
  const results = applyStoredReport([], saved, today);
  assert.deepEqual(results.map(r => r.depth), [[80,150],[25,150],[20,145],[45,115]]);
  for (const result of results) {
    const captured = initialObservations.resorts.find(r => r.slug === result.slug);
    for (const field of ['measurements', 'pistes', 'lifts', 'descent', 'lastSnowfall']) {
      const actual = Array.isArray(result[field]) ? result[field] : [result[field]];
      const original = Array.isArray(captured[field]) ? captured[field] : [captured[field]];
      actual.forEach((value, i) => {
        assert.equal(value.retained, true, `${result.slug}.${field}`);
        assert.equal(value.date, original[i].date);
        assert.equal(value.reportedAt, original[i].reportedAt);
        assert.equal(value.fetchedAt, original[i].fetchedAt);
        assert.equal(value.sourceUrl, original[i].sourceUrl);
      });
    }
    assert.deepEqual(result.fresh, [null,null]);
    assert.equal(result.snow24h, null);
    assert.equal(result.forecast, null);
    assert.equal('fresh' in captured, false);
    assert.equal('snow24h' in captured, false);
    assert.equal('forecast' in captured, false);
  }
  assert.deepEqual(seedStoredReport(saved, initialObservations, today), saved);
});

test('baseline fills missing slots without replacing current official reports, corrections, or daily history', () => {
  const yesterday = mergeStoredReport(null, report([official({cm:15,date:'2026-12-03'}),null]), today);
  const corrected = report([official({cm:35}),null], {
    pistes: {open:0,total:78,date:today,reportedAt:'2026-12-04T08:00:00.000Z',
      source:'Lumiplan',sourceUrl:'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=meribel',
      unit:'pistes',priority:0,scope:'Méribel : Alpina + Mottaret'},
    lastSnowfall: {...report()[0].lastSnowfall,date:'2026-12-03'}
  });
  const existing = mergeStoredReport(yesterday, corrected, today);
  const saved = seedStoredReport(existing, initialObservations, today);
  assert.equal(meribel(saved).measurements[0].cm,35);
  assert.equal(meribel(saved).measurements[0].source,'Les 3 Vallées');
  assert.equal(meribel(saved).measurements[1].cm,145);
  assert.deepEqual(meribel(saved).pistes,meribel(existing).pistes);
  assert.equal(meribel(saved).lastSnowfall.date,'2026-12-03');
  assert.equal(meribel(saved).dailyMeasurements['2026-12-03'][0].cm,15);
  const newer = mergeStoredReport(saved,report([measurement({cm:40,date:'2026-12-05'}),null]),'2026-12-05');
  assert.deepEqual(seedStoredReport(newer,initialObservations,'2026-12-05'),newer);
});

test('Lumiplan operations require the exact bulletin host and matching resort and retain scope', () => {
  const sourceUrl = 'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=meribel';
  const live = report([null,null],{
    pistes: {...report()[0].pistes,total:78,reportedAt:'2026-12-04T08:00:00.000Z',
      source:'Lumiplan',sourceUrl,priority:0,scope:'Méribel : Alpina + Mottaret'}
  });
  live[0].lifts = {...live[0].pistes,total:42,unit:'liften'};
  const saved = mergeStoredReport(seedStoredReport(null,initialObservations,today),live,today);
  assert.equal(meribel(saved).pistes.source,'Lumiplan','current official operations replace same-day generic totals');
  assert.equal(meribel(saved).pistes.total,78);
  assert.equal(meribel(saved).pistes.scope,'Méribel : Alpina + Mottaret');
  assert.equal(meribel(saved).lifts.total,42);
  for (const badUrl of [sourceUrl.replace('station=meribel','station=courchevel'),
    sourceUrl.replace('https:','http:'),sourceUrl.replace('.pro/','.pro.example/'),
    sourceUrl.replace('/bulletin.php','/other.php')]) {
    const invalid = report([null,null],{pistes:{...live[0].pistes,sourceUrl:badUrl}});
    assert.equal(meribel(mergeStoredReport(null,invalid,today)).pistes,null);
  }
  const invalidSnow = report([measurement({source:'Lumiplan',sourceUrl:sourceUrl.replace('station=meribel','station=courchevel')}),null]);
  assert.equal(meribel(mergeStoredReport(null,invalidSnow,today)).measurements[0],null);
});

const nearbyMeasurement = (overrides = {}) => measurement({
  cm:49,source:'Lumiplan',
  sourceUrl:'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=meribel',
  station:'Méribel-Mottaret Centre',elevation:1800,comparable:false,priority:0.5,
  dateKind:'bulletin',reportedAt:null,fetchedAt:'2026-12-04T14:00:00.000Z',...overrides
});
const nearbyReport = (overrides = {}) => report([
  nearbyMeasurement(),nearbyMeasurement({cm:145,station:'Saulire (Mottaret)',elevation:2700})
],{
  pistes:null,forecast:null,
  lastSnowfall:{date:'2026-11-26',reportDate:today,source:'Lumiplan',sourceUrl:nearbyMeasurement().sourceUrl,
    priority:0.5,dateKind:'bulletin',retained:false},
  ...overrides
});

test('same-day nearby Lumiplan snow replaces the generic baseline and keeps its station and bulletin metadata', () => {
  const initial = seedStoredReport(null,initialObservations,today);
  const live = nearbyReport();
  const saved = mergeStoredReport(initial,live,today);
  const [,,result] = applyStoredReport(live,saved,today);
  assert.deepEqual(result.depth,[49,145]);
  assert.deepEqual(result.measurements.map(value => value.station),['Méribel-Mottaret Centre','Saulire (Mottaret)']);
  assert.deepEqual(result.measurements.map(value => value.elevation),[1800,2700]);
  for (const value of result.measurements) {
    assert.equal(value.source,'Lumiplan');
    assert.equal(value.comparable,false);
    assert.equal(value.priority,0.5);
    assert.equal(value.dateKind,'bulletin');
    assert.equal(value.date,today);
    assert.equal(value.reportedAt,null);
    assert.equal(value.retained,false);
  }
  assert.equal(result.lastSnowfall.source,'Lumiplan');
  assert.equal(result.lastSnowfall.dateKind,'bulletin');
  assert.equal(result.lastSnowfall.reportDate,today);
  assert.equal(result.lastSnowfall.retained,false);
  assert.deepEqual(meribel(saved).dailyMeasurements[today],meribel(saved).measurements);
  assert.deepEqual(result.fresh,[null,null]);
  assert.equal(result.snow24h,null);
});

test('nearby bulletin snow and its last-snowfall date survive outages without fresh or 24h snow', () => {
  const saved = mergeStoredReport(null,nearbyReport(),today);
  const [,,result] = applyStoredReport([],saved,'2026-12-05');
  assert.deepEqual(result.depth,[49,145]);
  result.measurements.forEach((value,i) => {
    assert.equal(value.retained,true);
    const {retained,...original} = value;
    assert.deepEqual(original,meribel(saved).measurements[i]);
  });
  assert.deepEqual(result.previousMeasurements,meribel(saved).measurements);
  assert.equal(result.lastSnowfall.date,'2026-11-26');
  assert.equal(result.lastSnowfall.reportDate,today);
  assert.equal(result.lastSnowfall.dateKind,'bulletin');
  assert.equal(result.lastSnowfall.source,'Lumiplan');
  assert.equal(result.lastSnowfall.retained,true);
  assert.deepEqual(result.fresh,[null,null]);
  assert.equal(result.snow24h,null);
  assert.equal(result.forecast,null);
  assert.equal('fresh' in meribel(saved),false);
  assert.equal('snow24h' in meribel(saved),false);
});

test('stored snow keeps Mottaret valley and the best summit reading on the same date', () => {
  const nearby = mergeStoredReport(null,nearbyReport(),today);
  const exact = report([official({cm:32}),official({cm:140,station:'Mont Vallon',elevation:2952})],{
    lastSnowfall:{date:'2026-11-30',reportDate:today,source:'Les 3 Vallées',sourceUrl:official().sourceUrl,priority:0}
  });
  const recovered = mergeStoredReport(nearby,exact,today);
  const combined = mergeStoredReport(recovered,nearbyReport(),today);
  assert.deepEqual(meribel(combined).measurements.map(value => value.cm),[49,140]);
  assert.deepEqual(meribel(combined).measurements.map(value => value.source),['Lumiplan','Les 3 Vallées']);
  assert.equal(meribel(combined).dailyMeasurements[today][0].elevation,1800);
  assert.equal(meribel(combined).lastSnowfall.date,'2026-11-30');
  assert.equal(meribel(combined).lastSnowfall.source,'Les 3 Vallées');
  const newer = mergeStoredReport(nearby,report([
    measurement({cm:50,date:'2026-12-05'}),measurement({cm:160,date:'2026-12-05'})
  ],{lastSnowfall:{...report()[0].lastSnowfall,date:'2026-12-05',reportDate:'2026-12-05'}}),'2026-12-05');
  const noRollback = mergeStoredReport(newer,nearbyReport(),'2026-12-05');
  assert.deepEqual(meribel(noRollback).measurements,meribel(newer).measurements);
  assert.deepEqual(meribel(noRollback).lastSnowfall,meribel(newer).lastSnowfall);
});

test('nearby snow provenance is bound to the exact resort bulletin, including saved daily history', () => {
  const sourceUrl = nearbyMeasurement().sourceUrl;
  for (const badUrl of [sourceUrl.replace('station=meribel','station=courchevel'),
    sourceUrl.replace('https:','http:'),sourceUrl.replace('.pro/','.pro.example/'),
    sourceUrl.replace('/bulletin.php','/other.php')]) {
    const invalid = report([nearbyMeasurement({sourceUrl:badUrl}),null],{
      lastSnowfall:{...nearbyReport()[0].lastSnowfall,sourceUrl:badUrl}
    });
    const rejected = meribel(mergeStoredReport(null,invalid,today));
    assert.deepEqual(rejected.measurements,[null,null]);
    assert.equal(rejected.lastSnowfall,null);
    assert.deepEqual(rejected.dailyMeasurements,{});
    const saved = {schemaVersion:1,resorts:[{slug:'meribel',
      dailyMeasurements:{'2026-12-03':[nearbyMeasurement({date:'2026-12-03',sourceUrl:badUrl}),null]}}]};
    const [,,result] = applyStoredReport([],saved,today);
    assert.deepEqual(result.previousMeasurements,[null,null]);
  }
});

const meteoFrance = (overrides = {}) => ({
  cm:26,date:today,reportedAt:'2026-12-04T08:17:00.000Z',observedAt:'2026-12-04T08:17:00.000Z',
  fetchedAt:'2026-12-04T12:00:00.000Z',source:'Météo-France',
  sourceUrl:'https://www.data.gouv.fr/datasets/archive-reseau-nivo-meteorologique',
  stationId:'07892',station:'Méribel Mottaret',elevation:1700,comparable:false,
  priority:0.75,dateKind:'measurement',retained:false,...overrides,
});

test('Météo-France depth is accepted only for its mapped resort and exact dataset URL', () => {
  for (const [slug,stationId] of Object.entries({
    'val-thorens':'07918','les-menuires':'07889',meribel:'07892',courchevel:'07893',
  })) {
    const reading = meteoFrance({stationId});
    assert.equal(selectMeasurement(null,reading,today,slug),reading);
    assert.equal(selectMeasurement(null,reading,today,'unmapped-resort'),null);
  }
  const sourceUrl = meteoFrance().sourceUrl;
  for (const override of [
    {stationId:'07918'},{stationId:7892},{stationId:null},
    {sourceUrl:sourceUrl.replace('https:','http:')},
    {sourceUrl:sourceUrl.replace('www.data.gouv.fr','www.data.gouv.fr.example')},
    {sourceUrl:sourceUrl.replace('/datasets/','/other/')},
    {sourceUrl:sourceUrl+'?station=07892'},
    {sourceUrl:sourceUrl+'#other'},
    {sourceUrl:sourceUrl.replace('https://','https://other@')},
    {sourceUrl:official().sourceUrl},
  ]) {
    const bad = meteoFrance(override);
    assert.equal(selectMeasurement(null,bad,today,'meribel'),null);
    const rejected = meribel(mergeStoredReport(null,report([bad,null]),today));
    assert.deepEqual(rejected.measurements,[null,null]);
    assert.deepEqual(rejected.dailyMeasurements,{});
  }
});

test('Météo-France uses the actual Paris observation day and rejects missing, future or invalid observation metadata', () => {
  const overnight = meteoFrance({date:today,observedAt:'2026-12-03T23:30:00.000Z',reportedAt:'2026-12-03T23:30:00.000Z'});
  assert.equal(selectMeasurement(null,overnight,today,'meribel'),overnight,'Paris day may differ from the UTC day');
  for (const override of [
    {cm:-99},{cm:null},{cm:NaN},{cm:2001},
    {date:'2026-12-05'},{date:'2026-02-31'},
    {observedAt:null},{observedAt:'invalid'},
    {observedAt:'2026-12-03T08:17:00.000Z',reportedAt:'2026-12-03T08:17:00.000Z'},
    {observedAt:'2026-12-04T13:00:00.000Z',reportedAt:'2026-12-04T13:00:00.000Z'},
    {reportedAt:'2026-12-04T11:00:00.000Z'},{fetchedAt:null},
  ]) assert.equal(selectMeasurement(null,meteoFrance(override),today,'meribel'),null,JSON.stringify(override));
  assert.equal(selectMeasurement(null,meteoFrance({cm:0}),today,'meribel').cm,0);
});

test('live measurement selection ranks same-day sources and never freshens an old observation by fetching it again', () => {
  const candidates = [nearbyMeasurement(),meteoFrance(),official(),measurement()];
  for (const [index,preferred] of candidates.entries()) {
    for (const other of candidates.slice(index+1)) {
      assert.equal(selectMeasurement(preferred,other,today,'meribel'),preferred);
      assert.equal(selectMeasurement(other,preferred,today,'meribel'),preferred);
    }
  }
  const latest = meteoFrance();
  const oldPrimary = official({date:'2026-12-03'});
  assert.equal(selectMeasurement(oldPrimary,latest,today,'meribel'),latest);
  const oldMeteo = meteoFrance({date:'2026-12-03',observedAt:'2026-12-03T08:17:00.000Z',
    reportedAt:'2026-12-03T08:17:00.000Z',fetchedAt:'2026-12-05T12:00:00.000Z'});
  assert.equal(selectMeasurement(latest,oldMeteo,'2026-12-05','meribel'),latest);
  const later = meteoFrance({cm:28,observedAt:'2026-12-04T10:00:00.000Z',reportedAt:'2026-12-04T10:00:00.000Z'});
  assert.equal(selectMeasurement(latest,later,today,'meribel'),later);
  assert.equal(selectMeasurement(later,latest,today,'meribel'),later);
  assert.equal(selectMeasurement(latest,null,today,'meribel'),latest);
  assert.equal(selectMeasurement(latest,meteoFrance({cm:-99}),today,'meribel'),latest);
});

test('Météo-France depth, timestamps and station metadata survive storage and outages with dated history', () => {
  const older = meteoFrance({cm:24,date:'2026-12-03',observedAt:'2026-12-03T08:17:00.000Z',reportedAt:'2026-12-03T08:17:00.000Z'});
  const first = mergeStoredReport(null,report([older,null],{pistes:null,lastSnowfall:null}),today);
  const current = report([meteoFrance(),null],{pistes:null,lastSnowfall:null});
  const saved = mergeStoredReport(first,current,today);
  const [,,live] = applyStoredReport(current,saved,today);
  assert.equal(live.measurements[0].retained,false);
  assert.equal(live.previousMeasurements[0].observedAt,older.observedAt);
  const [,,failed] = applyStoredReport([],saved,'2026-12-05');
  const {retained,...rest} = failed.measurements[0];
  const {retained:ignored,...expected} = meteoFrance();
  assert.equal(retained,true);
  assert.deepEqual(rest,expected);
  assert.deepEqual(failed.previousMeasurements[0],expected);
  assert.deepEqual(failed.fresh,[null,null]);
  assert.equal(failed.snow24h,null);
  assert.equal(failed.forecast,null);
  const wrongHistory = {schemaVersion:1,resorts:[{slug:'meribel',dailyMeasurements:{
    '2026-12-03':[{...older,stationId:'07918'},null],
  }}]};
  assert.deepEqual(applyStoredReport([],wrongHistory,today)[2].previousMeasurements,[null,null]);
});

test('Météo-France snow-depth support does not authorize operations, last-snowfall or 24h fields', () => {
  const source = meteoFrance();
  const current = report([source,null],{
    pistes:{...source,open:12,total:50,unit:'pistes'},
    lifts:{...source,open:10,total:20,unit:'liften'},
    descent:{...source,status:'open'},
    lastSnowfall:{...source,date:'2026-12-03',reportDate:today},
    snow24h:{...source,cm:5},
  });
  const saved = mergeStoredReport(null,current,today);
  const [,,result] = applyStoredReport(current,saved,today);
  assert.equal(result.measurements[0].cm,26);
  for (const field of ['pistes','lifts','descent','lastSnowfall','snow24h']) assert.equal(result[field],null,field);
  assert.equal('snow24h' in meribel(saved),false);
});
