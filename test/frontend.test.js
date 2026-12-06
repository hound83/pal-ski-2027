import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

test('frontend keeps the overview simple and preserves valid observations through partial outages', async () => {
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const source=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const nodes=new Map();
  const checkedInputs = new Set([...html.matchAll(/<input id="([^"]+)" type="checkbox" checked\b/g)].map(match => match[1]));
  function node(id){if(!nodes.has(id))nodes.set(id,{id,innerHTML:'',textContent:'',value:'',checked:checkedInputs.has(id),hidden:false,addEventListener(){},setAttribute(name,value){this[name]=value}});return nodes.get(id)}
  class FixedDate extends Date {constructor(...args){super(...(args.length?args:['2026-12-04T13:00:00Z']))}static now(){return new Date('2026-12-04T13:00:00Z').getTime()}}
  let rejectFetch=true;
  const ctx=vm.createContext({document:{getElementById:node,title:'PAL Ski 2027'},location:{protocol:'https:',href:'https://pal-ski-2027.hound83.workers.dev/'},localStorage:{getItem(){return null},setItem(){throw Error('Storage disabled')}},navigator:{},setInterval(){},URL,Intl,Date:FixedDate,console,fetch:async()=>{if(rejectFetch)throw Error('offline');return {ok:true,json:async()=>fixture}}});
  vm.runInContext(source,ctx);await new Promise(r=>setImmediate(r));
  assert.doesNotMatch(node('resorts').innerHTML,/<strong>70/,'Production cannot fall back to dated demo');
  assert.match(node('status').textContent,/nog geen metingen opgeslagen/);
  const primary=(cm,date='2026-12-04')=>({cm,date,source:'Les 3 Vallées',sourceUrl:'https://www.les3vallees.com/en/live/weather/val-thorens',station:'Cime Caron',elevation:3200,comparable:true,retained:false});
  const backup=(cm,date='2026-12-04')=>({cm,date,source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',station:null,elevation:null,comparable:false,retained:false});
  const mottaret=(cm,date='2026-12-04')=>({...backup(cm,date),source:'Lumiplan',
    sourceUrl:'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=meribel',
    station:'Méribel-Mottaret Centre',elevation:1800});
  const fixture={date:'2026-12-04',persistence:'durable',resorts:Array.from({length:4},()=>({measurements:[null,null],fresh:[null,null]}))};
  fixture.resorts[0]={measurements:[primary(70),primary(140)],fresh:[0,0],pistes:{open:51,total:75,date:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/val-thorens',retained:false}};
  fixture.resorts[0].forecast = Array.from({length:7}, (_, i) => ({
    date: `2026-12-${String(4 + i).padStart(2, '0')}`,
    cm: i === 1 ? 8 : 0,
    gustKmh: 40,
  }));
  fixture.resorts[0].archiveHistory=[
    {cm:60,date:'2026-12-03',source:'Météo-France',station:'Val Thorens',elevation:2283},
    {cm:62,date:'2026-12-04',source:'Météo-France',station:'Val Thorens',elevation:2283},
  ];
  fixture.resorts[2]={measurements:[mottaret(20),backup(145)],fresh:[null,null],pistes:{open:0,total:72,date:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',retained:false},lastSnowfall:{date:'2026-11-26',reportDate:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',retained:false}};
  ctx.fixture=fixture;
  rejectFetch=false;await vm.runInContext('refresh()',ctx);
  assert.match(node('status').textContent,/^Bijgewerkt/,'Quota failure cannot mask live API success');
  assert.match(node('resorts').innerHTML,/aria-label="51 van 75 pistes open"/);
  const recent=vm.runInContext('historyDetails(data.resorts[0],0)',ctx);
  assert.match(recent,/Dal · 60 cm · Météo-France/);
  assert.match(recent,/Dal · 70 cm · Les 3 Vallées/);
  assert.doesNotMatch(recent,/Dal · 62 cm/,'Archive history only fills missing measurements');
  assert.match(recent,/history-bar [^"]*reference[^"]*"[^>]+title="[^"]*Historisch gemiddelde/);
  assert.equal((recent.match(/class="history-day[ "]/g)||[]).length,14);
  assert.doesNotMatch(recent,/<details/,'The graph no longer repeats the daily data in a visible list');
  assert.match(recent,/<div class="snow-visually-hidden">\s*<table aria-label="Sneeuwhoogtes per dag"/);
  assert.doesNotMatch(recent,/visibility:hidden/,'Initial gaps are filled across the 14-day view');
  const nextDay=vm.runInContext("report='2026-12-05'; const nextHistory=historyDetails(data.resorts[0],0); report='2026-12-04'; nextHistory",ctx);
  assert.match(nextDay,/5 december<\/td><td>—<\/td><td>—<\/td>/,'Starting data must not fill future gaps');
  assert.match(node('resorts').innerHTML,/aria-label="0 van 72 pistes gesloten"/);
  assert.match(node('resorts').innerHTML,/Pistes: onbekend/);
  let meribel=node('resorts').innerHTML.match(/<section class="resort" data-resort="meribel">[\s\S]*?<\/section>/)[0];
  assert.match(meribel,/<strong>20<\/strong>/);
  assert.match(meribel,/<strong>145<\/strong>/);
  assert.doesNotMatch(meribel,/resortopgave|Reservebron/);
  assert.doesNotMatch(meribel,/Mont Vallon|2\.952/,'Backup must not claim exact official station');
  assert.match(meribel,/DAL<\/b> · 1\.750 m/,'The valley label follows the ski map');
  assert.match(meribel,/TOP<\/b> · ca\. 2\.950 m/);
  assert.match(meribel,/26 november/);
  assert.doesNotMatch(node('resorts').innerHTML,/>\?<\/b>/,'Unknown trend has no question mark');
  assert.match(html,/<th scope="col" role="columnheader">Laatste 24 uur<\/th>/);
  assert.match(html,/<th scope="col" role="columnheader">Komende week<\/th>/);
  assert.match(html,/<details class="snow-section">\s*<summary id="forecastTitle"><span class="forecast-flake" aria-hidden="true">❄<\/span> Verse sneeuw<\/summary>/);
  assert.match(html,/<details id="connections" class="snow-section">\s*<summary>Dalverbindingen<\/summary>/);
  assert.doesNotMatch(html,/Sneeuwbulletin/);
  assert.match(html,/id="resorts"[\s\S]*?<footer class="snow-footer">[\s\S]*?class="map-links"[\s\S]*?id="status"[\s\S]*?id="refresh"[\s\S]*?id="share"[\s\S]*?<\/footer>/);
  assert.equal((node('forecast').innerHTML.match(/<tr role="row" class="forecast-summary">/g)||[]).length,4);
  assert.match(node('forecast').innerHTML,/Val Thorens<\/th>[\s\S]*?<strong>8 cm<\/strong>[\s\S]*?class="forecast-days-cell"><time datetime="2026-12-05">5 december<\/time><\/td>/);
  assert.match(node('forecast').innerHTML,/aria-controls="forecast-detail-val-thorens"[^>]*>Per dag<\/button><\/td>\s*<\/tr>\s*<tr role="row" class="forecast-detail" id="forecast-detail-val-thorens" hidden>/);
  assert.match(node('forecast').innerHTML,/<tr><td>5 december<\/td><td>8<\/td><td>40<\/td><\/tr>/);
  node('forecast-toggle-val-thorens').onclick();
  assert.equal(node('forecast-detail-val-thorens').hidden,false);
  assert.equal(node('forecast-toggle-val-thorens')['aria-expanded'],'true');
  node('forecast-toggle-meribel').onclick();
  assert.equal(node('forecast-detail-val-thorens').hidden,true);
  assert.equal(node('forecast-detail-meribel').hidden,false);
  node('forecast-toggle-meribel').onclick();
  assert.equal(node('forecast-detail-meribel').hidden,true);
  assert.match(meribel,/<div class="resort-title">\s*<h2>[\s\S]*?<\/h2>\s*<div class="piste-badge"[\s\S]*?<div class="pair">/);
  assert.match(meribel,/<dl class="historical-values"[^>]*>[\s\S]*?<dt>Historisch rond vandaag<\/dt>[\s\S]*?<dt>Projectie sneeuwhoogte 31 maart<\/dt>/);
  for (const section of ['village', 'piste', 'groceries', 'apres-ski']) {
    assert.ok(html.includes('href="#food-section-' + section + '"') && html.includes('id="food-section-' + section + '"'));
  }
  assert.doesNotMatch(node('resorts').innerHTML,/class="mark orange"|<dt>Gem\. 31 mrt\.?<\/dt>/,'The March average starts hidden');
  assert.match(html,/<div id="resorts"><\/div>\s*<div class="projection-settings">[\s\S]*?id="target"/);
  assert.doesNotMatch(html,/Geen lawineadvies|onvergelijkbare|Geen bevestigde historische/);
  assert.equal((node('resorts').innerHTML.match(/id="details-[^"]+" hidden/g)||[]).length,4,'All villages initially collapsed');
  fixture.resorts[2].previousMeasurements=[mottaret(15,'2026-12-03'),backup(150,'2026-12-03')];
  fixture.resorts[2].snow24h={cm:0,date:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',retained:false};
  fixture.resorts[2].lifts={open:0,total:43,date:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',retained:false};
  fixture.resorts[2].descent={status:'closed',date:'2026-12-04',source:'Sneeuwhoogte.nl',sourceUrl:'https://www.sneeuwhoogte.nl/meribel',retained:false};
  await vm.runInContext('refresh()',ctx);
  assert.match(node('resorts').innerHTML,/title="5 cm meer dan gisteren"/);
  assert.match(node('resorts').innerHTML,/title="5 cm minder dan gisteren"/);
  assert.match(node('resorts').innerHTML,/<dt>Pistes<\/dt><dd>0 van 72 open/);
  assert.match(node('resorts').innerHTML,/<dt>Liften<\/dt><dd>0 van 43 open/);
  assert.match(node('resorts').innerHTML,/<dt>Dalafdaling<\/dt><dd>Gesloten/);
  for (const slug of ['val-thorens','les-menuires','meribel','courchevel']) {
    assert.match(node('resorts').innerHTML,new RegExp('https://www\\.les3vallees\\.com/en/live/webcams/'+slug));
  }
  assert.doesNotMatch(html,/<iframe/,'Webcams are lightweight links, not embeds');
  assert.equal(vm.runInContext('pastSnow(data.resorts[2],2).value',ctx),'0 cm');
  assert.equal(vm.runInContext('pastSnow({...data.resorts[2],snow24h:{...data.resorts[2].snow24h,retained:true}},2).value',ctx),'—');
  assert.equal(vm.runInContext('pastSnow({...data.resorts[2],snow24h:{...data.resorts[2].snow24h,date:"2026-12-03"}},2).value',ctx),'—');
  assert.equal(vm.runInContext('pastSnow({...data.resorts[2],fresh:[1,3]},2).value',ctx),'1 / 3 cm','Actual fresh pair takes priority');
  
  assert.match(meribel,/id="details-meribel" hidden/);
  node('toggle-meribel').onclick();assert.equal(node('details-meribel').hidden,false);assert.equal(node('toggle-meribel')['aria-expanded'],'true');
  vm.runInContext('show()',ctx);assert.match(node('resorts').innerHTML,/id="details-meribel">/,'Expanded panel remains open after rendering');
  assert.equal(vm.runInContext('projectionValid(data.resorts[2].measurements[0],R[2],0)',ctx),true);
  assert.equal(vm.runInContext('projectionValid(data.resorts[0].measurements[0],R[0],0)',ctx),true);
  ctx.missing={date:'2026-12-04',resorts:Array.from({length:4},()=>({measurements:[null,null],fresh:[null,null]}))};
  vm.runInContext('data=mergeLocal(normalizeReport(missing),data);show()',ctx);
  assert.equal(vm.runInContext('data.resorts[2].measurements[0].cm',ctx),20,'A partial report must retain last valid reading');
  assert.equal(vm.runInContext('data.resorts[2].measurements[0].date',ctx),'2026-12-04');
  assert.equal(vm.runInContext('data.resorts[2].measurements[0].retained',ctx),true);
  assert.equal(vm.runInContext('projectionValid(data.resorts[0].measurements[0],R[0],0)',ctx),false);
  assert.match(node('resorts').innerHTML,/\* Laatst gemeten 4 december/);
  assert.equal(vm.runInContext('data.resorts[2].lifts.open',ctx),0);
  assert.equal(vm.runInContext('data.resorts[2].lifts.retained',ctx),true);
  assert.equal(vm.runInContext('data.resorts[2].descent.status',ctx),'closed');
  assert.equal(vm.runInContext('data.resorts[2].descent.retained',ctx),true);
  assert.equal(vm.runInContext('pastSnow(data.resorts[2],2).value',ctx),'—','Never resurrect stored 24-hour snow');
  
  ctx.bad={...backup(10),source:'<img src=x onerror=alert(1)>',sourceUrl:'javascript:alert(1)'};
  assert.equal(vm.runInContext('sourceLink(bad)',ctx),'&lt;img src=x onerror=alert(1)&gt;');
  ctx.before=primary(20,'2026-12-03');ctx.after=backup(20);
  assert.equal(vm.runInContext('sameStation(before,after)',ctx),false);
  ctx.invalid={...backup(15),date:'2026-02-31'};
  assert.equal(vm.runInContext('goodMeasurement(invalid)',ctx),false);
  assert.equal(vm.runInContext('normalizeReport({...fixture,resorts:fixture.resorts.map(x=>({...x,forecast:[{date:report,cm:7}]}))},true).resorts[0].forecast',ctx),null,'Restored browser forecasts are not labelled as current');
  assert.equal(vm.runInContext('goodMeasurement({...invalid,date:"2026-12-05"})',ctx),false);
  fixture.resorts[2].measurements=[{cm:49,station:'Méribel-Mottaret Centre',elevation:1800},{cm:145,station:'Saulire (Mottaret)',elevation:2700}].map(m=>({...m,date:'2026-12-04',dateKind:'bulletin',reportedAt:null,source:'Lumiplan',sourceUrl:'https://bulletinv3.lumiplan.pro/bulletin.php?isSoir=false&lang=fr&station=meribel',comparable:false,priority:0.5,retained:false}));
  fixture.resorts[2].previousMeasurements=[backup(15,'2026-12-03'),backup(150,'2026-12-03')];
  fixture.resorts[2].fresh=[null,null];fixture.resorts[2].snow24h=null;
  await vm.runInContext('refresh()',ctx);
  meribel=node('resorts').innerHTML.match(/<section class="resort" data-resort="meribel">[\s\S]*?<\/section>/)[0];
  assert.match(meribel,/<strong>49<\/strong>/);
  assert.match(meribel,/>Méribel<\/button>/);
  assert.doesNotMatch(meribel,/>Méribel Centre<\/button>/);
  assert.match(node('sources').innerHTML,/Météo-France/);
  assert.match(meribel,/DAL<\/b> · 1\.750 m/);
  assert.match(meribel,/TOP<\/b> · 2\.700 m = Saulire/);
  assert.match(meribel,/Méribel-Mottaret Centre \(1\.800 m\)/);
  assert.match(meribel,/bulletin 4 december/);
  const meribelDepth = vm.runInContext('snowBarValues(R[2],data.resorts[2].measurements[0],0,trip,true)',ctx);
  assert.deepEqual(Array.from(meribelDepth),[49,21,64,70],'Mottaret uses the 1800 m reference for both markers and projection');
  ctx.otherMeribel={measurements:[backup(30)],history:[{date:'2026-12-03',measurements:[mottaret(42,'2026-12-03')]}]};
  assert.equal(vm.runInContext('observation({measurements:otherMeribel.measurements},0,2)',ctx),null);
  const pastMottaret = vm.runInContext('observation(otherMeribel,0,2)',ctx);
  assert.equal(pastMottaret.cm,42);
  assert.equal(pastMottaret.retained,true);
  assert.equal(vm.runInContext('snowBarValues(R[2],observation(otherMeribel,0,2),0,trip,true)[3]',ctx),null);
  const summitDepth = vm.runInContext('snowBarValues(R[2],data.resorts[2].measurements[1],1,trip,true)',ctx);
  assert.deepEqual(Array.from(summitDepth),[145,63,156,200]);
  assert.doesNotMatch(meribel,/cm meer dan gisteren|cm minder dan gisteren/,'A station change must not create a false snow trend');
  assert.equal(vm.runInContext('pastSnow(data.resorts[2],2).value',ctx),'—','Depth does not invent a rolling24h total');
  ctx.eveningPistes={open:63,total:84,date:'2026-12-04',operatingDate:'2026-12-05',period:'plan',source:'Lumiplan',
    byColour:{green:{open:11,total:12},blue:{open:29,total:35},red:{open:20,total:29},black:{open:3,total:8}}};
  const badge=vm.runInContext('pisteBadge(eveningPistes,operationDigits(data.resorts))',ctx);
  assert.match(badge,/class="piste-badge" data-available/);
  assert.match(badge,/Morgen gepland[\s\S]*aria-label="63 van 84 pistes gepland"/);
  assert.match(badge,/Groen: 11 van 12/);
  assert.match(badge,/Zwart: 3 van 8/);
  assert.equal(vm.runInContext("report='2026-12-05'; operationDayLabel(eveningPistes)",ctx),'Morgen gepland');
  assert.equal(vm.runInContext("operationDayLabel({...eveningPistes, date:report, period:'day'})",ctx),'Vandaag');
  vm.runInContext("report='2026-12-04'",ctx);
  ctx.catalogue = [12, 9, 24, 103].map(green => ({
    pistes: { date: fixture.date, open: 1, total: green + 45, byColour: {
      green: { open: 1, total: green }, blue: { open: 0, total: 25 },
      red: { open: 0, total: 12 }, black: { open: 0, total: 8 },
    } },
  }));
  const digits=vm.runInContext('operationDigits(catalogue)',ctx);
  assert.deepEqual({...digits},{pistes:3,green:3,blue:2,red:2,black:1});
  assert.equal(vm.runInContext('operationDigits([...catalogue.slice(0,3), {}]).green',ctx),2);
  assert.equal(node('scale-dal').textContent,'DAL · 0–150 cm');
  assert.equal(node('scale-top').textContent,'TOP · 0–230 cm');
  const barWidths=()=>Array.from(node('resorts').innerHTML.matchAll(/class="fill" style="width:([\d.]+)%/g),match=>Number(match[1]));
  assert.ok(Math.abs(barWidths()[0] - 70 / 150 * 100) < 0.001);
  assert.ok(Math.abs(barWidths()[1] - 140 / 230 * 100) < 0.001);
  assert.ok(Math.abs(barWidths()[4] - 49 / 150 * 100) < 0.001);
  const widths=barWidths();
  node('orange').checked=true;
  vm.runInContext('show()',ctx);
  assert.match(node('resorts').innerHTML,/class="mark orange"/);
  assert.match(node('resorts').innerHTML,/<dt>Gem\. 31 mrt\.?<\/dt>/);
  assert.deepEqual(barWidths(),widths,'Showing the March average keeps the shared scale');
  node('red').checked=false;
  vm.runInContext('show()',ctx);
  assert.equal(node('scale-dal').textContent,'DAL · 0–150 cm');
  assert.equal(node('scale-top').textContent,'TOP · 0–230 cm');
  assert.deepEqual(barWidths(),widths,'Toggling a marker keeps the scale and fills fixed');
  assert.doesNotMatch(node('resorts').innerHTML,/class="mark red"/);
  assert.match(node('resorts').innerHTML,/class="snow-comparison snow-comparison-muted" data-marker="red"><dt>Projectie sneeuwhoogte 31 maart<\/dt><dd>145<span/,'Toggling a marker keeps the corresponding labelled number visible');
  node('target').value='2026-12-20';
  vm.runInContext('show()',ctx);
  assert.match(node('resorts').innerHTML,/<dt>Gem\. 20 dec\.?<\/dt>/);
  assert.match(node('resorts').innerHTML,/<dt>Projectie sneeuwhoogte 20 december<\/dt>/);
  assert.notEqual(node('scale-dal').textContent,'DAL · 0–150 cm');
  assert.notEqual(node('scale-top').textContent,'TOP · 0–230 cm');
  const closedLink = {status:'closed',opensAt:'09:10',closesAt:'16:35'};
  ctx.closedLink=closedLink;
  assert.deepEqual({...vm.runInContext('routeAvailability(closedLink,"18:30")',ctx)},{
    state:'outside-hours',detail:' · dagstatus onbekend · 09:10–16:35',
  });
  assert.equal(vm.runInContext('routeAvailability(closedLink,"12:00").state',ctx),'closed');
  assert.equal(vm.runInContext('routeAvailability({...closedLink,status:"planned"},"18:30").state',ctx),'planned');
  assert.equal(vm.runInContext('routeAvailability({...closedLink,status:"off-season"},"18:30").state',ctx),'off-season');
  assert.equal(vm.runInContext('routeAvailability({...closedLink,opensAt:null},"18:30").state',ctx),'closed','Missing hours cannot explain the closure');
  assert.equal(vm.runInContext('routeAvailability({...closedLink,status:"open"},"16:35").state',ctx),'outside-hours');
  assert.doesNotMatch(vm.runInContext('routeAvailability({...closedLink,openedToday:true},"18:30").detail',ctx),/onbekend/);
  node('tab-food').onclick();
  assert.equal(node('panel-food').hidden,false);
  assert.equal(node('panel-snow').hidden,true);
  node('tab-snow').onclick();
  assert.equal(node('panel-food').hidden,true);
  assert.equal(node('panel-snow').hidden,false);
  const beacon=html.match(/data-cf-beacon='([^']+)'/g);assert.equal(beacon.length,1);assert.match(beacon[0],/dad22e4923274ec2b9f8192950dab283/);
});
