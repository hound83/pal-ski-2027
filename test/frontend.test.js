import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { toAreas, chooseDate, offset, paris, operation, linkInfo, descentText, source } from '../public/report.js';
import { estimate } from '../public/snow-model.js';
const today='2026-12-23', yesterday=offset(today,-1), tomorrow=offset(today,1);
const valley={ cm:100,date:today,source:'Les 3 Vallées',sourceUrl:'https://www.les3vallees.com/',
  station:'Val Thorens',elevation:2300,comparable:true };
const snapshot=(data={})=>({date:today,resorts:[{slug:'val-thorens',measurements:[valley,null],
  previousMeasurements:[{...valley,date:yesterday,cm:92},null],...data}]});

test('Paris calendar, date controls and rollover after trip',()=>{
  assert.equal(paris(new Date('2027-03-30T22:15Z')),'2027-03-31');
  assert.equal(chooseDate('2027-02-29',today,'2027-04-15'),'2027-03-31');
  assert.equal(chooseDate('2026-12-25',today,'2027-04-15'),'2026-12-25');
  assert.equal(chooseDate('2027-03-31','2027-04-02','2027-04-15'),'2027-04-05');
  assert.equal(chooseDate(null,'2027-04-16','2027-04-15'),'2027-04-16');
});
test('pistes use operating day, separate planned, open, ended and stale reports',()=>{
  const counts={open:3,total:4,date:today,period:'plan',operatingDate:tomorrow};
  assert.equal(operation(counts,today).status,'Morgen gepland');
  assert.equal(operation(counts,tomorrow).status,'Vandaag gepland');
  counts.period='day';counts.operatingDate=today;
  assert.equal(operation(counts,today).status,'Vandaag open');
  assert.equal(operation(counts,today,true).status,'Eerder vandaag');
  assert.equal(operation(counts,tomorrow).status,'Laatst bekend');
  assert.equal(operation({...counts,open:5},today).counts,null);
  assert.equal(operation({...counts,open:0},today).tone,'unknown');
  assert.equal(operation({...counts,retained:true},today).tone,'unknown');
  const colours={green:{open:1,total:1},blue:{open:1,total:1},red:{open:1,total:1},black:{open:0,total:1}};
  assert.equal(operation({...counts,byColour:colours},today).dots.length,4);
  assert.equal(operation({...counts,open:2,byColour:colours},today).dots.length,0);
});
test('14 day history tracks station and actual dates, does not turn gaps into zero or use wrong point',()=>{
  const [a]=toAreas(snapshot(),today);
  assert.equal(a.meas.length,14);
  assert.deepEqual(a.meas[0],[null,null]);
  assert.deepEqual(a.meas[13],[100,null]);
  assert.deepEqual(a.delta,[8,null]);
  const [other]=toAreas(snapshot({previousMeasurements:[{...valley,station:'Other',date:yesterday}]}),today);
  assert.equal(other.delta[0],null);
  const old=toAreas(snapshot(),tomorrow,true)[0];
  assert.equal(old.measurements[0].retained,true);
  assert.equal(old.meas[12][0],100);
  assert.equal(old.meas[13][0],null);
  assert.equal(estimate(old,0,1,tomorrow).estimate,null);
  const point={...valley,station:'Méribel-Mottaret Centre',elevation:1800,source:'Lumiplan'};
  const r={date:today,resorts:[{slug:'meribel',measurements:[valley],history:[{date:today,measurements:[point]}]}]};
  assert.equal(toAreas(r,today)[2].measurements[0].elevation,1800);
  assert.equal(toAreas(r,today)[2].measurements[0].retained,true);
});
test('fresh snow, last snowfall, forecast, source links and descent do not invent current data',()=>{
  const [a]=toAreas(snapshot({snow24h:{date:today,cm:0},lastSnowfall:{date:yesterday,reportDate:today},
    forecast:[{date:today,cm:12}],wx:[null,null]}),today);
  assert.equal(a.fresh,0);
  assert.deepEqual(toAreas(snapshot({fresh:[4,7]}),today)[0].recent,[4,null]);
  assert.deepEqual(toAreas(snapshot({fresh:[4,7]}),today,true)[0].recent,[null,null]);
  assert.equal(a.last,yesterday);
  assert.equal(a.forecasts[0],12);
  assert.equal(estimate(a,0,1,today).estimate,null);
  const [b]=toAreas(snapshot({snow24h:{date:yesterday,cm:12},lastSnowfall:{date:tomorrow,reportDate:today}}),today);
  assert.equal(b.fresh,null);
  assert.equal(b.last,null);
  assert.match(descentText({date:'2026-12-04',status:'open'},today),/^Actueel onbekend/);
  assert.match(descentText({date:yesterday,status:'unconfirmed'},today),/^Niet gegarandeerd/);
  assert.equal(source({sourceUrl:'javascript:void(0)',source:'<img>'}),'&lt;img&gt;');
});
test('return connections only mark tomorrow with a dated plan and honour posted hours',()=>{
  const lift={status:'open',opensAt:'09:00',closesAt:'16:30'};
  assert.equal(linkInfo(lift,'12:00',today,true).open,true);
  assert.equal(linkInfo(lift,'12:00',today,false).open,false);
  assert.match(linkInfo(lift,'16:30',today,true).detail,/Buiten openingstijden/);
  assert.match(linkInfo({...lift,openedToday:true},'17:00',today,true).detail,/Vandaag open geweest/);
  assert.match(linkInfo({...lift,plannedFor:tomorrow},'17:00',today,true).detail,/Morgen gepland/);
  assert.doesNotMatch(linkInfo({...lift,status:'planned'},'17:00',today,true).detail,/Morgen/);
});
test('real production page includes all tools, live modules, no preview-only data or duplicate ids',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const id of ['snow','food','day','date','pool','form','flakes','theme','share','reload','routes','venues','calc'])assert.ok(ids.includes('p27-'+id));
  for (const word of ['plan-3-vallees-pdf.pdf','itinemap','Pépellin','beacon.min.js','app.js']) assert.ok(html.includes(word));
  assert.doesNotMatch(html,/Lokale proefstand|data:image|Voorbeeld ·|widgetState/);
  assert.match(html,/id="p27-resorts"[\s\S]*id="p27-date"/);
  assert.doesNotMatch(html,/checked id="p27-o"/);
});

test('Skidag has four direct choices in the same order as the resort cards', async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const panel=html.match(/<section id="p27-day"[\s\S]*?<\/section>/)[0];
  const choices=[...panel.matchAll(/<button[^>]+data-place="(\d)"[^>]+aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)];
  assert.deepEqual(choices.map(m=>[Number(m[1]),m[2],m[3]]),
    toAreas(snapshot(),today).map((a,i)=>[i,String(i===0),a.name]));
  assert.doesNotMatch(panel,/<select/);
});

test('a missing colour leaves the full piste total available without a partial breakdown',()=>{
  const item={date:today,open:79,total:84,byColour:{
    green:{open:12,total:12},blue:{open:35,total:35},red:{open:25,total:29},black:{open:7,total:8}
  }};
  const view=()=>toAreas(snapshot({pistes:item}),today)[0];
  assert.deepEqual(view().dots,[[12,12],[35,35],[25,29],[7,8]]);
  delete item.byColour.black;
  assert.deepEqual(view().dots,[]);
  assert.deepEqual(view().ops.counts,[79,84]);
});
