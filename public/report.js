import { elevations, usableWeather } from './snow-model.js';

export const start = '2027-03-31', end = '2027-04-05';
export const paris = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);
export const offset = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
export const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
export const valid = date => typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
  Number.isFinite(Date.parse(date)) && offset(date, 0) === date;
export const chooseDate = (input, today, limit) => valid(input) && input >= today && input <= limit
  ? input : today <= start ? start : today <= end ? end : today;
export const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
export function source(x) {
  const name = esc(x?.source);
  if (!name || !/^https:\/\/[a-z0-9.-]+\//i.test(x.sourceUrl)) return name;
  return `<a href="${esc(x.sourceUrl)}" target="_blank" rel="noopener noreferrer">${name}</a>`;
}
const towns = [
  ['val-thorens', 'Val Thorens', 'Cime Caron'],
  ['les-menuires', 'Les Menuires', 'Pointe de la Masse'],
  ['meribel', 'Méribel', 'Mont Vallon'],
  ['courchevel', 'Courchevel', 'La Saulire'],
];
export const names = towns.map(t => t[1]);
const count = item => item && Number.isInteger(item.total) && item.total > 0 && item.total <= 2000 &&
  Number.isInteger(item.open) && item.open >= 0 && item.open <= item.total;
export function operation(item, today, ended, offline = false) {
  const missing = { status: 'Onbekend', tone: 'unknown', counts: null, dots: [] };
  if (!count(item) || !valid(item.date) || item.date > today) return missing;
  const date = item.operatingDate ?? item.date;
  if (!valid(date) || date > offset(today, 1) || date < item.date) return missing;
  const plan = item.period === 'plan';
  let status = 'Laatst bekend', tone = 'unknown';
  if (date === offset(today, 1) && plan) { status = 'Morgen gepland'; tone = 'plan'; }
  if (date === today) {
    status = plan ? 'Vandaag gepland' : ended || item.retained || offline ? 'Eerder vandaag' : 'Vandaag open';
    tone = plan ? 'plan' : ended || item.retained || offline || item.open === 0 ? 'unknown' : 'live';
  }
  const colours = ['green','blue','red','black'].map(c => item.byColour?.[c]);
  const complete = colours.every(count) && ['open','total'].every(k => colours.reduce((s, c) => s+c[k], 0) === item[k]);
  return { status, tone, date, counts: [item.open, item.total],
    dots: complete ? colours.map(c => [c.open, c.total]) : [] };
}
export function descentText(d, today) {
  const label = {open:'Open', closed:'Gesloten', partial:'Gedeeltelijk', unconfirmed:'Niet gegarandeerd'}[d?.status];
  if (!label || !valid(d.date) || d.date > today) return 'Onbekend';
  if (d.date === today && !d.retained) return label;
  const stamp = new Date(d.date).toLocaleDateString('nl-NL',{day:'numeric', month:'short',timeZone:'UTC'});
  return (days(d.date,today)>1 ? 'Actueel onbekend · ' : '') + label + ' gemeld op ' + stamp;
}
export function toAreas(report, today, offline = false) {
  const current = report?.date === today && !offline;
  const freshWeather = report?.date === today && (!offline || Date.now()-Date.parse(report.updatedAt)<3600000);
  return towns.map(([slug,name,top],i) => {
    const x = report?.resorts?.find(r => r?.slug === slug) ?? {};
    const validM = (m,j) => m && Number.isFinite(m.cm) && m.cm >= 0 && m.cm <= 1500 &&
      valid(m.date) && m.date <= today && (i !== 2 || j !== 0 ||
        (m.source === 'Lumiplan' && m.elevation === 1800 && m.station === 'Méribel-Mottaret Centre'));
    const history = Array.isArray(x.history) ? x.history : [];
    const archive = Array.isArray(x.archiveHistory) ? x.archiveHistory : [];
    const measurements = [0,1].map(j => {
      const m = x.measurements?.[j];
      if (validM(m,j)) return current ? m : {...m,retained:true};
      const last = history.map(r=>r?.measurements?.[j]).filter(v=>validM(v,j)).sort((a,b)=>b.date.localeCompare(a.date))[0];
      return last ? {...last,retained:true} : null;
    });
    const records = Array.from({length:14}, (_,k) => {
      const date = offset(today,k-13);
      const entry = history.find(e => e?.date === date);
      return [0,1].map(j => [measurements[j], entry?.measurements?.[j], x.previousMeasurements?.[j],
        j === 0 && archive.find(v=>v?.date===date && v.source==='Météo-France')].find(m => validM(m,j) && m.date === date) ?? null);
    });
    const delta = measurements.map((m,j) => {
      const prev = records[12][j];
      return m && prev && m.date===today && !m.retained && m.sourceUrl &&
        ['station','source','sourceUrl','elevation','comparable'].every(field=>m[field]===prev[field]) ? m.cm-prev.cm : null;
    });
    const wx = [0,1].map(j=>{
      const list = x.wx?.[j];
      if (!freshWeather || !Array.isArray(list)) return null;
      return list.slice(0,8).map((w,k) => usableWeather(w) && w.date===offset(today,k) ? {
        ...w, line: Array.isArray(w.line) && w.line.length===2 && w.line.every(Number.isFinite) ? w.line : null,
        gust: Number.isFinite(w.gust) ? w.gust : null,
      } : null);
    });
    const snow = x.snow24h;
    const fresh = current && snow?.date===today && !snow.retained && Number.isFinite(snow.cm) && snow.cm>=0 && snow.cm<=1000 ? snow.cm : null;
    const last = x.lastSnowfall;
    const recent = measurements.map((m,j) => {
      const value = x.fresh?.[j];
      return current && m?.date===today && !m.retained && Number.isFinite(value) && value>=0 && value<=1000 ? value : null;
    });
    const ops = operation(x.pistes,today,x.pisteDayEnded,!current);
    return {slug,name,measurements,records,delta,wx,fresh,recent,ops,raw:x,
      forecasts: Array.from({length:7},(_,k)=>{
        const w=x.forecast?.[k];
        return wx[1]?.[k]?.snow ?? (freshWeather && w?.date===offset(today,k) && Number.isFinite(w.cm) && w.cm>=0 ? w.cm : null);
      }),
      last: valid(last?.date) && valid(last.reportDate) && last.date<=last.reportDate && last.reportDate<=today ? last.date : null,
      height: elevations[slug], summit:top, lift:operation(x.lifts,today,x.pisteDayEnded,!current),
      scope:x.pistes?.scope || x.lifts?.scope || name, dots:ops.dots,
      meas:records.map(row=>row.map(m=>m?.cm??null))};
  });
}
export function linkInfo(link, clock, today, live) {
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const hours = time.test(link.opensAt) && time.test(link.closesAt) && link.opensAt<link.closesAt;
  const outside = hours && (clock<link.opensAt || clock>=link.closesAt);
  const state = !live ? 'unknown' : outside && ['closed','open'].includes(link.status) ? 'outside-hours' : link.status;
  const labels = { open:'Open', closed:'Gesloten', planned:'Opening gepland', 'outside-hours':'Buiten openingstijden',
    'off-season':'Gesloten buiten seizoen',unknown:'Status onbekend' };
  const items = [];
  if (link.openedToday && state!=='open') items.push('Vandaag open geweest');
  if (link.plannedFor === offset(today,1) && state!=='open') items.push('Morgen gepland');
  if (!items.length || state==='closed') items.unshift(labels[state]??labels.unknown);
  if (hours && state!=='off-season') items.push(link.opensAt+'–'+link.closesAt);
  return { open: state==='open', detail:items.join(' · ') };
}
