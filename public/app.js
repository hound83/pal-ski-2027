import { initFood } from './food.js'
import { initPool } from './pool.js'
import { estimate as model, seasonEnd } from './snow-model.js'
import { start,end,paris,offset,days,valid,chooseDate,esc,source,toAreas,linkInfo,descentText } from './report.js'

const base=document.getElementById('pal27-next')
const get=id=>base.querySelector('#p27-'+id)
const all=(sel,node=base)=>Array.from(node.querySelectorAll(sel))
const num=(n,s=0)=>!Number.isFinite(n)?'—':n.toLocaleString('nl-NL',{maximumFractionDigits:s})
const length=n=>num(n)+' m'

let today=paris()
const iso=n=>offset(today,n)
const day=n=>new Date(iso(n)+'T12:00:00Z')
const estimate=(a,j,n)=>model(a,j,n,today)
const time=value=>new Date(value).toLocaleTimeString('nl-NL',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'})
const when=value=>valid(value)?dt(new Date(value),'short'):'onbekend'
const cm=x=>x==null?'—':num(x,1)+' cm'
function read(key) { try{return JSON.parse(localStorage.getItem(key))}catch{return null} }
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value))}catch{/* Storage is optional. */}}
function suitable(r){return valid(r?.date)&&r.date<=today&&Number.isFinite(Date.parse(r.updatedAt))&&Array.isArray(r.resorts)&&r.resorts.length===4}
let report=read('snow-current')
if(!suitable(report))report=null
let areas=toAreas(report,today,true), connected=false
const state={page:'snow',n:0,h:true,o:false,r:true,open:[],pick:[13,13,13,13],
  place:0,wxday:0,mode:'back',appearance:'auto',calc:0}
const dt=(date,m='long')=>date.toLocaleDateString('nl-NL',{day:'numeric',month:m,timeZone:'UTC'})
const fmt=n=>dt(day(n))
const weekDay=n=>day(n).toLocaleDateString('nl-NL',{weekday:'short',timeZone:'UTC'}).slice(0,2)
const plus=n=>n>0?'+'+n:String(n)
const tones=['#75c6ee','#428ed7','#539cbd','#6c8fe0']
const marks=['y','o','r']
const townOptions=sel=>areas.map((a,i)=>`<option value="${i}" ${i===sel?'selected':''}>${a.name}</option>`).join('')
const include=()=>[state.h,state.o,state.r]
const values=p=>[p.history,p.reference,p.estimate]
const setPress=(el,on)=>el.setAttribute('aria-pressed',String(on))
// The choice of piste view is local to each card and independent of its details.
const pisteColours=new Set()
const colourNames=['Groen','Blauw','Rood','Zwart']
function pisteButton(a,i){
  const {status,tone,counts}=a.ops
  const total=counts?counts.join('/'):'—'
  const badgeLabel=status==='Laatst bekend'?when(a.ops.date):status
  const color=['light-dark(#35995c,#8bd18a)','light-dark(#3672d2,#85afff)','light-dark(#db4c5a,#fc868a)','light-dark(#142232,#0b1720)']
  const dots=a.dots.map((pair,j)=>{
    const digits=String(Math.max(...areas.map(x=>x.dots[j]?.[1]??0))).length
    return `<span><i class="dot" style="--d:${color[j]}"></i><span style="min-width:${2*digits+.6}ch">${pair.join('/')}</span></span>`
  }).join('')
  const ready=a.dots.length===4
  if(!ready)pisteColours.delete(i)
  const summary=status==='Vandaag open'
    ? `<strong>${total}</strong> pistes open`
    : `<span>${badgeLabel}</span><strong>${total} pistes</strong>`
  return `<button type="button" id="p27-pistes-${i}" class="pisteSwitch ${tone}" data-pistes="${i}"
      aria-pressed="${pisteColours.has(i)}" aria-label="${pisteLabel(a,i)}" ${ready?'':'disabled'}>
    <span class="pisteTotal"><i class="dot"></i><span class="${status==='Vandaag open'?'':'twoLines'}">${summary}</span></span>
    ${ready?`<span class="pColors">${dots}</span>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5h12l-3-3M14 11H2l3 3"/></svg>`:''}
  </button>`
}
function pisteLabel(a,i){
  const {status,counts,date}=a.ops
  if(!counts)return a.name+', aantal pistes onbekend'
  const whenOpen=status==='Laatst bekend'?status+' '+when(date):status
  const label=`${a.name}, ${whenOpen}, ${counts.join(' van ')} pistes`
  if(a.dots.length!==4)return label
  if(!pisteColours.has(i))return label+', toon verdeling per kleur'
  return label+', '+a.dots.map((p,j)=>colourNames[j]+' '+p.join(' van ')).join(', ')+', toon totaal'
}
function togglePistes(button){
  const i=Number(button.dataset.pistes)
  if(button.disabled)return
  if(pisteColours.has(i))pisteColours.delete(i)
  else pisteColours.add(i)
  setPress(button,pisteColours.has(i))
  button.setAttribute('aria-label',pisteLabel(areas[i],i))
}
function areaView(a,i,pair,max){
  const opened=state.open.includes(i)
  const labels=['Historisch rond vandaag','Historisch rond '+fmt(state.n),'Projectie sneeuwhoogte '+fmt(state.n)]
  const checks=include()
  const measures=pair.map((p,j)=>{
    const measurement=a.measurements[j]
    const height=i===2&&j===0?1750:measurement?.elevation??a.height[j]
    const summit=measurement?.elevation!==a.height[j]&&measurement?.station?esc(measurement.station):a.summit
    const change=a.delta[j]
    const percent=x=>Math.min(98.4,Math.max(1.6,x/max[j]*100))
    const lines=values(p).map((v,k)=>({k,pos:percent(v)})).filter(e=>checks[e.k]&&values(p)[e.k]!=null)
    const markers=lines.map((e,idx)=>{
      const close=lines.filter(f=>Math.abs(f.pos-e.pos)<4.4)
      const part=close.length>1?`top:${close.indexOf(e)*100/close.length}%;bottom:${(close.length-close.indexOf(e)-1)*100/close.length}%;`:''
      return `<i class="${marks[e.k]}" style="left:${e.pos}%;${part}"></i>`
    }).join('')
    return `<div class="side"><div class="alt"><b>${j?'Top · '+summit:'Dal'}</b>${length(height)}</div>
      <div class="big"><strong>${num(p.current)}</strong> cm ${change?`<span class="delta" aria-label="${plus(change)} cm sinds gisteren">${plus(change)}</span>`:''}</div>
      <div class="rail" aria-hidden="true" style="--tone:var(--${j?'top':'dal'})"><span style="width:${100*p.current/max[j]}%"></span>${markers}</div></div>`
  }).join('')
  return `<article class="panel area ${opened?'expanded':''}" style="--town:${tones[i]}" data-area="${i}">
    <div class="areaHeader">
      <button type="button" class="areaBtn" aria-expanded="${opened}" data-expand="${i}"><span class="labelTown">${a.name}</span></button>
      ${pisteButton(a,i)}
    </div>
    <div class="depths">${measures}</div>
    ${labels.map((label,j)=>checks[j]?`<div class="compare"><b class="${marks[j]}" aria-label="Dal ${num(values(pair[0])[j])} cm">${num(values(pair[0])[j])}</b><span>${label}</span><b class="${marks[j]}" aria-label="Top ${num(values(pair[1])[j])} cm">${num(values(pair[1])[j])}</b></div>`:'').join('')}
    ${a.measurements.some(m=>m&&(m.retained||m.date!==today))?`<div class="note">Laatst bekend · ${a.measurements.map((m,j)=>m&&(m.retained||m.date!==today)?(j?'top ':'dal ')+when(m.date):null).filter(Boolean).join(' · ')}</div>`:''}
  </article>`
}


function countLine(op,item){
  if(!op.counts)return 'Onbekend'
  const stamp=Number.isFinite(Date.parse(item.reportedAt))?' · '+time(item.reportedAt):''
  return `${op.counts.join(' van ')} · ${op.status} <span class="tiny">${source(item)} · opgave ${when(item.date)}${stamp}</span>`
}
function station(m){
  if(!m)return 'Geen meting'
  return `${esc(m.station)} · ${length(m.elevation)} <span class="tiny">${when(m.date)} · ${source(m)}</span>`
}
function pastSnow(a){
  if(a.recent.some(Number.isFinite)){
    if(a.recent[0]===a.recent[1])return cm(a.recent[0])
    return 'Dal '+cm(a.recent[0])+' · Top '+cm(a.recent[1])
  }
  return a.fresh===null?'Onbekend':cm(a.fresh)
}
function areaMore(a,i){
  const pick=state.pick[i],maximum=Math.max(...a.meas.flat())+6,x=a.raw
  const history=a.meas.map(([lo,hi],k)=>`<button type="button" class="${lo==null&&hi==null?'missing':''}" data-day="${i}-${k}" aria-pressed="${k===pick}" aria-label="${readDay(a,k)}"><i style="height:${100*lo/maximum}%"></i><i style="height:${100*hi/maximum}%"></i></button>`).join('')
  return `<section class="panel more" style="--town:${tones[i]}" id="p27-detail${i}" aria-label="Details ${a.name}">
    <div class="flex between"><h3>${esc(a.scope)}</h3><a href="https://www.les3vallees.com/en/live/webcams/${a.slug}" target="_blank" rel="noopener">Webcams ↗</a></div>
    <div class="twins">
      <dl class="stats">
        <dt>Pistes</dt><dd>${countLine(a.ops,x.pistes)}</dd><dt>Liften</dt><dd>${countLine(a.lift,x.lifts)}</dd>
        <dt>Dalafdaling</dt><dd>${descentText(x.descent,today)} <span class="tiny">${source(x.descent)}</span></dd>
        <dt>Laatste sneeuwval</dt><dd>${a.last?when(a.last)+' · '+source(x.lastSnowfall):'Onbekend'}</dd>
        <dt>Laatste 24 uur</dt><dd>${pastSnow(a)} ${a.fresh===null?'':source(x.snow24h)}</dd>
        <dt>Meetpunt dal</dt><dd>${station(a.measurements[0])}</dd>
        <dt>Meetpunt top</dt><dd>${station(a.measurements[1])}</dd>
      </dl>
      <div><h3>Sneeuwhoogte · 14 dagen</h3>
        <div class="history">${history}</div>
        <input aria-label="Historische dag ${a.name}" class="scrollDay" data-scroll="${i}" type="range" min="0" max="13" value="${pick}">
        <div class="flex between tiny"><span>${when(iso(-13))}</span><span>${when(today)}</span></div>
        <output class="readout" aria-live="polite">${readDay(a,pick)}</output>
        <button type="button" data-skiday="${i}" style="width:100%;margin-top:12px">Weer en verbindingen →</button>
      </div>
    </div>
  </section>`
}
function readDay(a,k){
  return `${when(iso(k-13))} · Dal ${cm(a.meas[k][0])} · Top ${cm(a.meas[k][1])}${a.records[k].some(x=>x?.source==='Météo-France')?' · Météo-France':''}`
}
function pickDay(i,k){
  state.pick[i]=k
  const detail=get('detail'+i)
  const slider=detail.querySelector('input')
  if(slider.valueAsNumber!==k)slider.value=String(k)
  detail.querySelector('output').textContent=readDay(areas[i],k)
  all('[data-day]',detail).forEach((el,j)=>setPress(el,j===k))
}
const row=(label,x,y,css='')=>`<span class="${css}">${label}</span><b class="${css}">${x}</b><b class="${css}">${y}</b>`
function calculations(){
  const n=state.n,a=areas[state.calc]
  const pair=[0,1].map(s=>estimate(a,s,n))
  const line=(txt,key,style='',unit=' cm')=>row(txt,...pair.map(x=>x[key]==null?'—':num(x[key],1)+unit),style)
  get('calc').innerHTML=`<div class="flex between"><select aria-label="Berekening voor dorp" id="p27-for">${townOptions(state.calc)}</select><span class="quiet">${n===0?'Meting':n<=7?'Weermodel':'Seizoensprojectie'} · ${fmt(n)}</span></div>
    <div class="twins"><div class="data">
    ${row('Sneeuwhoogte','Dal','Top','subhead')}
    ${line('Laatste meting','current')}
    ${n?line('Verse sneeuw na inklinken','added'):''}
    ${n?line('Geschatte afname door dooi','loss'):''}
    ${n>7?line('Na de eerste week','anchor')+line('Historisch rond '+fmt(n),'reference','o')+line('Correctie voor deze winter','remain'):''}
    ${line(n?'Projectie '+fmt(n):'Vandaag','estimate','r')}
    </div><div><h3>${n===0?'De gemeten stand':n<=7?'De komende dagen':'Een beetje optimisme'}</h3>
    <p>${n===0?'De sneeuwhoogte van vandaag is het startpunt voor alle datums.':'Voor de eerste '+(n>7?'7 dagen':n===1?'dag':n+' dagen')+' telt 75% van de verwachte verse sneeuw mee. Warmte en regen kunnen de hoogte weer verlagen.'}</p>
    ${n>7?`<p>Na die week volgen we het historische verloop. Een voorsprong op normaal halveert in 90 dagen, een achterstand in 45 dagen.</p><div class="tiny">Bij 45 dagen voor beide zou ${a.name} uitkomen op ${cm(pair[0].neutral)} in het dal en ${cm(pair[1].neutral)} op de top.</div>`:''}
    ${pair.some(p=>p.reason)?'<p>Een streepje bij de projectie betekent dat een recente, vergelijkbare meting of de weersverwachting ontbreekt.</p>':''}
    <p class="tiny">Vanaf dag 8 ronden we af op 5 cm. Elke dag bewaren we de projecties om ze later met de metingen te vergelijken.</p>
    </div></div>`
}
function refreshSnow(){
  const focused=base.contains(document.activeElement)?document.activeElement:null
  const data=areas.map(a=>[0,1].map(s=>estimate(a,s,state.n)))
  const scale=[0,1].map(s=>5+Math.max(...data.flatMap(pair=>[pair[s].current,...values(pair[s])])))
  const parts=areas.map((a,i)=>areaView(a,i,data[i],scale))
  let html=''
  const cols=wide()?2:1
  for(let i=0;i<4;i+=cols){
    html+=parts.slice(i,i+cols).join('')
    for(let j=i;j<i+cols;j++)if(state.open.includes(j))html+=areaMore(areas[j],j)
  }
  get('resorts').innerHTML=html
  get('date').value=iso(state.n)
  get('orange').textContent='Historisch rond '+fmt(state.n)
  for(const key of ['h','o','r'])get(key).checked=state[key]
  all('[data-n]').forEach(b=>setPress(b,state.n===+b.dataset.n))
  get('hint').textContent=state.n===0?'Vandaag · meting':state.n<=7?'Weer per hoogte · '+fmt(state.n):'Seizoensprojectie · nog '+state.n+' dagen'
  get('focus').hidden=!state.r||iso(state.n)===start
  get('focus').innerHTML='<strong>Val Thorens · '+fmt(state.n)+'</strong><span>Dal <b>'+cm(data[0][0].estimate)+'</b> &nbsp; Top <b>'+cm(data[0][1].estimate)+'</b></span>'
  calculations()
  if (focused && !focused.isConnected) {
    const d=focused.dataset
    const selector=d.day?'[data-day="'+d.day+'"]':d.scroll?'[data-scroll="'+d.scroll+'"]':d.expand?'[data-expand="'+d.expand+'"]':null
    if(selector)base.querySelector(selector)?.focus({preventScroll:true})
    else if(focused.id)document.getElementById(focused.id)?.focus({preventScroll:true})
  }
}


function fresh(){
  const total=list=>list?.slice(0,7).filter(Number.isFinite).length===7?cm(list.slice(0,7).reduce((a,b)=>a+b,0)):'—'
  const summary=a=>{
    const dates=a.forecasts.flatMap((v,n)=>v>0?[when(iso(n))]:[])
    const days=dates.length?dates.join(', '):a.forecasts.every(Number.isFinite)?'Geen sneeuw verwacht':'Onbekend'
    return `<div class="fresh-row"><strong>${a.name}</strong><span>${pastSnow(a)}</span><span>${days}</span></div>`
  }
  get('fresh').innerHTML=`<div class="panel"><div class="data">${row(when(today)+' – '+when(iso(6)),'Dal','Top','subhead')}
   ${areas.map(a=>row(a.name,total(a.wx[0]?.map(w=>w?.snow)),total(a.forecasts))).join('')}</div>
   <div class="fresh-more"><div class="fresh-row quiet"><span>Skigebied</span><span>Laatste 24 uur</span><span>Sneeuwdagen op de top</span></div>${areas.map(summary).join('')}</div>
   <div class="flex between" style="margin-top:12px"><span class="quiet">Open-Meteo · vandaag en 6 dagen vooruit</span><button data-skiday="0">Per dag →</button></div></div>`
}
function wide(){return base.clientWidth>=860}
function weather(){
  const a=areas[state.place],n=state.wxday
  all('[data-place]',get('place')).forEach(b=>setPress(b,+b.dataset.place===state.place))
  get('week-range').textContent=when(today)+' – '+when(iso(6))
  const buttons=a.forecasts.map((snow,j)=>`<button type="button" aria-label="${fmt(j)}, ${cm(snow)} op de top" data-wday="${j}" aria-pressed="${j===n}"><span>${weekDay(j)} ${day(j).getUTCDate()}</span><b class="${snow>0?'snow':''}">${num(snow,1)}<small> cm</small></b></button>`).join('')
  const detail=a.wx.map((series,j)=>{
    const w=series?.[n]
    return `<div class="panel"><div class="flex between"><h3>${j?a.summit:'Dal · '+(state.place===2?'Mottaret':a.name)}</h3><span class="quiet">${length(a.height[j])}</span></div>
      ${w?`<div class="thermo">${num(w.min)}° tot ${num(w.max)}°</div>
      <dl class="stats">
        <dt>Verse sneeuw</dt><dd>${cm(w.snow)}</dd>
        <dt>Windstoten</dt><dd>${w.gust==null?'—':num(w.gust)+' km/u'}</dd>
        <dt>Regen</dt><dd>${num(w.rain,1)} mm</dd>
        <dt>Sneeuwgrens</dt><dd>${w.snow>0?w.line?w.line.map(x=>num(x)).join('–')+' m':'Onbekend':'Geen sneeuwval'}</dd>
      </dl>`:'<p class="quiet">Weer op deze hoogte nog niet beschikbaar.</p>'}</div>`
  }).join('')
  get('weather').innerHTML=`<strong>Verse sneeuw op de top (cm)</strong>
    <div class="week">${buttons}</div><div class="weather-grid">${detail}</div>
    <div class="routeLine"><span class="tiny">${fmt(n)} · Open-Meteo · sneeuwgrens tijdens sneeuwval</span>${iso(n)<=seasonEnd?`<button type="button" data-ondate="${n}">Sneeuwhoogte ${fmt(n)} →</button>`:''}</div>`
}
let routes=null, routeBusy=false, checked=0
function ways(){
  const mode=state.mode
  const filter=mode==='back'?x=>x.to==='Val Thorens':mode==='out'?x=>x.from==='Val Thorens':()=>true
  const current=routes?.date===today
  const live=current&&routes.live&&Date.now()-Date.parse(routes.checkedAt)<5*60000
  const clock=time(Date.now())
  const display=(current?routes.routes:[]).filter(filter).map(({from,to,links})=>{
    const statuses=links.map(l=>linkInfo(l,clock,today,live))
    const planned=links.filter(l=>l.plannedFor===iso(1)||l.status==='planned').length
    const count=statuses.filter(s=>s.open).length
    const line=links.map((l,i)=>`<div class="routeLine"><div><strong>${esc(l.name)}</strong> · ${l.kind==='piste'?'piste':'lift'}</div><span class="${statuses[i].open?'isOpen':'quiet'}">${esc(statuses[i].detail)}${l.plannedFor===iso(1)&&l.planSource?' · '+source({source:'Lumiplan',sourceUrl:l.planSource}):''}</span></div>`).join('')
    const label=count?count+' van '+links.length+' open':planned&&live?planned+' van '+links.length+' gepland':live?'Nu geen open verbinding gemeld':'Geen actuele bevestiging'
    return `<div class="panel"><h3>${esc(from)} → ${esc(to)}</h3><div class="tiny" style="margin:5px 0">${label}</div>${line}</div>`
  }).join('')
  const content=`<div class="switch" style="margin:0 0 12px">${[['back','Terug naar Val Thorens'],['out','Vanuit Val Thorens'],['all','Alle routes']].map(([key,title])=>`<button data-way="${key}" aria-pressed="${key===mode}">${title}</button>`).join('')}</div>
    <div style="display:grid;gap:10px">${display||(routeBusy?'Verbindingen ophalen…':'Geen gegevens voor deze route.')}</div>
    <div class="tiny" style="margin-top:10px">Les 3 Vallées · ${fmt(0)}${current?' · '+time(routes.checkedAt)+' uur':''}. Tijden per lift of piste. ${mode==='back'?'Rechtstreekse terugverbindingen naar Val Thorens.':''}</div>`
  get('lines').innerHTML=get('routes').innerHTML=content
}
async function loadRoutes(force=false){
  if(routeBusy)return
  if(!force&&routes?.date===today&&Date.now()-checked<110000){ways();return}
  routeBusy=true
  if(!routes)ways()
  try{
    const response=await fetch('/api/connections',{cache:'no-store',signal:AbortSignal.timeout(22000)})
    if(!response.ok)throw Error()
    const result=await response.json()
    if(result.date!==today||!Number.isFinite(Date.parse(result.checkedAt))||!Array.isArray(result.routes)||
      !result.routes.every(r=>Array.isArray(r?.links)&&r.links.every(Boolean)))throw Error()
    routes=result
    checked=Date.now()
  }catch{if(routes)routes.live=false}
  finally{routeBusy=false;ways()}
}


const food=initFood({changed:()=>syncUrl()})
const settings='pal27-settings'
const modes=['back','out','all']
const panels=['back','flakes','pool','explain']
const available=(key,list,otherwise)=>list.includes(key)?key:otherwise
function theme(){
  const scheme=state.appearance==='auto'?'light dark':state.appearance
  base.style.colorScheme=document.documentElement.style.colorScheme=scheme
  const dark=scheme==='dark'||(scheme==='light dark'&&matchMedia('(prefers-color-scheme: dark)').matches)
  get('theme').querySelector('span').textContent=dark?'Lichte weergave':'Donkere weergave'
}
function visit(page){
  state.page=page
  all('[data-page]').forEach(b=>{get(b.dataset.page).hidden=b.dataset.page!==page;setPress(b,b.dataset.page===page)})
  if(page==='day'){weather();loadRoutes()}
}
function header(){
  const t=days(today,start)
  get('countdown').textContent=t>0?'Nog '+t+(t===1?' dag':' dagen'):today<=end?'Op skireis':'Reis afgelopen'
  base.querySelector('.stamp').textContent=day(0).toLocaleDateString('nl-NL',{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'})
  get('date').min=today
  get('date').max=today>seasonEnd?today:seasonEnd
  const choices=new Map([[1,'Morgen'],[7,'+7 dagen'],[t,'31 maart'],[days(today,end),'5 april']])
  get('quick').innerHTML=Array.from(choices).filter(([n])=>n>=0&&iso(n)<=seasonEnd).map(([n,label])=>
    `<button type="button" data-n="${n}">${label}</button>`).join('')
}
function restore(){
  const params=new URLSearchParams(location.search)
  const prefs=read(settings)??{}
  const tab=location.hash.startsWith('#food-section-')?'food':available(params.get('tab'),['day','food'],'snow')
  state.n=days(today,chooseDate(params.get('datum')??prefs.date,today,seasonEnd))
  state.appearance=available(params.get('thema')??prefs.theme,['light','dark'],'auto')
  const marks=params.get('lagen')??prefs.marks
  if(typeof marks==='string' && /^[hor]*$/.test(marks))for(const k of ['h','o','r'])state[k]=marks.includes(k)
  state.open=[0,1,2,3].filter(i=>params.get('open')?.includes(String(i)))
  state.place=available(Number(params.get('gebied')??prefs.place),[0,1,2,3],0)
  state.mode=available(params.get('routes')??prefs.mode,modes,'back')
  state.wxday=available(days(today,params.get('weer')),[0,1,2,3,4,5,6],0)
  state.calc=available(Number(params.get('uitleg')),[0,1,2,3],0)
  for(const key of panels)get(key).open=(params.get('toon')??'').split(',').includes(key)
  if(tab==='food'||params.has('food'))food.readParams(params)
  header();theme();refreshSnow();fresh();visit(tab)
}
function shareParams(){
  const q=new URLSearchParams({tab:state.page,datum:iso(state.n),lagen:['h','o','r'].filter(k=>state[k]).join(''),thema:state.appearance})
  if(state.page==='day'){
    q.set('gebied',state.place);q.set('weer',iso(state.wxday))
  }
  if(state.page==='snow'){
    if(state.open.length)q.set('open',state.open.join(''))
    const opened=panels.filter(k=>get(k).open)
    if(opened.length)q.set('toon',opened.join(','))
    if(get('explain').open)q.set('uitleg',state.calc)
  }
  if(state.page==='day'||get('back').open)q.set('routes',state.mode)
  if(state.page==='food')food.writeParams(q)
  return q
}
function syncUrl(push=false){
  const q=shareParams()
  save(settings,{date:iso(state.n),theme:state.appearance,marks:q.get('lagen'),place:state.place,mode:state.mode})
  history[push?'pushState':'replaceState'](null,'','?'+q)
}
async function share(){
  const text=get('shared')
  text.textContent=''
  const url=location.origin+location.pathname+'?'+shareParams()
  try{
    if(navigator.share){await navigator.share({title:document.title,url});return}
    await navigator.clipboard.writeText(url)
    text.textContent='Link naar deze weergave gekopieerd.'
  }catch(e){if(e.name!=='AbortError')text.textContent=url}
}
let loading=false,lastRequest=0
function rollover(){
  if(paris()===today)return false
  const target=iso(state.n),weatherTarget=iso(state.wxday)
  today=paris()
  state.n=days(today,chooseDate(target,today,seasonEnd))
  state.wxday=Math.max(0,days(today,weatherTarget))
  state.pick.fill(13)
  header();syncUrl()
  areas=toAreas(report,today,true)
  refreshSnow();fresh();ways()
  if(state.page==='day')weather()
  return true
}
async function loadReport(){
  if(loading)return
  loading=true
  get('reload').disabled=true
  rollover()
  try{
    const response=await fetch('/api/report',{cache:'no-store',signal:AbortSignal.timeout(32000)})
    if(!response.ok)throw Error()
    const result=await response.json()
    rollover()
    if(!suitable(result)||result.date!==today||!result.resorts.every(x=>typeof x?.slug==='string'))throw Error()
    report=result
    save('snow-current',report)
    connected=true
  }catch{connected=false}
  finally{
    loading=false
    lastRequest=Date.now()
    get('reload').disabled=false
  }
  areas=toAreas(report,today,!connected)
  get('warning').hidden=connected
  get('warning').textContent=connected?'':report?'Geen verbinding met de bronnen. Je ziet de laatst bewaarde stand.':'Geen meetgegevens ontvangen. Probeer onderaan opnieuw.'
  get('updated').textContent=report?(connected?'Bijgewerkt':'Laatst ontvangen')+' · '+when(report.date)+' · '+time(report.updatedAt):'Geen actuele gegevens'
  refreshSnow();fresh()
  if(state.page==='day')weather()
}
function tick(){
  if(document.hidden)return
  if(rollover()||Date.now()-lastRequest>=300000)loadReport()
  if(state.page==='day'||get('back').open)loadRoutes()
}
base.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return
  const b=e.target.closest('[data-pistes][aria-pressed="true"]')
  if(b)togglePistes(b)
})
base.addEventListener('click',e=>{
  const b=e.target.closest('button')??e.target.closest('[data-area]')?.querySelector('[data-expand]')
  if(!b||b.closest('#p27-food,#p27-pool'))return
  const a=b.dataset
  let navigate=false
  if(a.pistes!=null){togglePistes(b);return}
  if(a.page){navigate=a.page!==state.page;visit(a.page)}
  else if(a.place!=null){state.place=+a.place;weather()}
  else if(a.expand!=null){
    const i=+a.expand
    state.open=state.open.includes(i)?state.open.filter(x=>x!==i):[...state.open,i]
    refreshSnow()
  }
  else if(a.n!=null){state.n=+a.n;refreshSnow()}
  else if(a.day!=null){pickDay(...a.day.split('-').map(Number));return}
  else if(a.skiday!=null){state.place=+a.skiday;visit('day');navigate=true}
  else if(a.wday!=null){state.wxday=+a.wday;weather()}
  else if(a.ondate!=null){state.n=+a.ondate;state.r=true;visit('snow');refreshSnow();navigate=true}
  else if(a.way){state.mode=a.way;ways()}
  else if(b===get('theme')){
    const dark=state.appearance==='auto'?matchMedia('(prefers-color-scheme: dark)').matches:state.appearance==='dark'
    state.appearance=dark?'light':'dark'
    theme()
  }
  else if(b===get('reload')){loadReport();if(state.page==='day'||get('back').open)loadRoutes(true);return}
  else if(b===get('share')){share();return}
  else return
  syncUrl(navigate)
  if(navigate&&!a.page){
    const target=a.ondate!=null?base.querySelector('[data-area="'+state.place+'"]'):base.querySelector('.tabs')
    target.scrollIntoView({block:'start'})
  }
  if(e.detail===0&&(a.wday!=null||a.way)){
    const selector=a.way?'[data-way="'+a.way+'"]':'[data-wday="'+a.wday+'"]'
    get(state.page).querySelector(selector)?.focus({preventScroll:true})
  }
})
base.addEventListener('input',e=>{
  const el=e.target
  if(el.dataset.scroll!=null)pickDay(+el.dataset.scroll,el.valueAsNumber)
})
base.addEventListener('change',e=>{
  const el=e.target
  if(el===get('date')){
    if(!el.value||!el.validity.valid){el.value=iso(state.n);return}
    state.n=days(today,el.value)
    refreshSnow()
  }
  else if(['p27-h','p27-o','p27-r'].includes(el.id)){state[el.id.slice(-1)]=el.checked;refreshSnow()}
  else if(el===get('for')){state.calc=+el.value;calculations();get('for').focus({preventScroll:true})}
  else return
  syncUrl()
})
for(const key of panels)get(key).addEventListener('toggle',()=>{
  if(key==='back'&&get(key).open)loadRoutes()
  syncUrl()
})
window.addEventListener('popstate',restore)
document.addEventListener('visibilitychange',tick)
window.addEventListener('pageshow',tick)
window.addEventListener('online',loadReport)
let prevWide=wide()
new ResizeObserver(()=>{if(wide()!==prevWide){prevWide=wide();refreshSnow()}}).observe(base)
initPool()
restore()
loadReport()
setInterval(tick,30000)
