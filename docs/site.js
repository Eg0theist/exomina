(()=>{
'use strict'
const $=q=>document.querySelector(q), all=q=>[...document.querySelectorAll(q)]
const de=document.documentElement.lang==='de', t=(a,b)=>de?b:a
const menu=$('#menu')
function navigation(open){
 $('#nav').classList.toggle('open',open)
 menu.setAttribute('aria-expanded',String(open))
}
menu.onclick=()=>navigation(!$('#nav').classList.contains('open'))
document.addEventListener('click',e=>{if(!menu.contains(e.target))navigation(false)})
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#nav').classList.contains('open')){navigation(false);menu.focus()}})

const tabs=all('.steps button'), panels=all('.example')
function select(buttons,i){
 buttons.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)))
}
function step(n){
 select(tabs,n)
 panels.forEach((p,i)=>p.hidden=i!==n)
}
tabs.forEach((b,i)=>b.onclick=()=>step(i))
all('.forward').forEach((b,i)=>b.onclick=()=>{step(i+1);tabs[i+1].focus()})
function fragment(){
 const i=['#memory','#research','#make'].indexOf(location.hash)
 if(i>=0){step(i);$('#lab').scrollIntoView()}
}
const requests=[
 ['02',t('Can we record after the last ferry?','Können wir nach der letzten Fähre aufnehmen?'),t('No. The night freight crew starts unloading then. We agreed to meet at the north gate at dawn, before the first ferry engine starts.','Nein. Dann beginnt die Nachtschicht mit dem Entladen. Wir treffen uns bei Tagesanbruch am Nordtor, vor dem ersten Motorstart der Fähre.')],
 ['08',t('Where can we shelter from wind?','Wo sind wir vor Wind geschützt?'),t('Set up on the lee side of the boathouse. Pack a spare windshield for the walk to the pier.','Auf der windabgewandten Seite des Bootshauses. Für den Weg zum Pier nehmen wir einen zweiten Windschutz mit.')],
 ['16',t('Which sounds belong in the loop?','Welche Klänge gehören in den Loop?'),t('Start with water against the steps. Layer in the rigging, then leave a gap before the bell.','Zuerst Wasser an den Stufen, darüber die Takelage. Vor der Glocke lassen wir eine Pause.')],
 ['23',t('What format should we save?','In welchem Format speichern wir?'),t('Keep the originals as 24-bit WAV files. Name each file by stop and take number.','Wir behalten die Originale als 24-Bit-WAV und benennen jede Datei nach Station und Take.')]
]
const matches=$('#matches'),source=$('#source')
function search(){
 matches.replaceChildren();source.replaceChildren()
 const q=$('#query').value.toLowerCase().trim()
 for(const [date,ask,answer] of requests){
  if(!ask.toLowerCase().includes(q))continue
  const b=document.createElement('button'),stamp=document.createElement('span')
  stamp.textContent=date+t(' MAY','. MAI')
  b.append(stamp,ask);matches.append(b)
  b.setAttribute('aria-pressed','false')
  b.onclick=()=>{
   select([...matches.children],[...matches.children].indexOf(b))
   const label=document.createElement('small'),reply=document.createElement('p')
   label.textContent=t('Original reply · May ','Originalantwort · ')+date+t('','. Mai')
   reply.textContent=answer;source.replaceChildren(label,reply)
  }
 }
 if(matches.firstChild)matches.firstChild.click()
 else source.textContent=t('No requests found. Try “ferry”.','Keine Treffer. Versuche „Fähre“.')
}
$('#query').oninput=search
search()

// This function and its scoped styles travel with the exported HTML. Store values as
// JSON with literal < escaped, so a stop name can never terminate the script.
const skin=`
#log{font:16px/1.5 system-ui,sans-serif;color:#f5f4ff}
#log header{position:static;font-weight:650;font-size:19px}
#log p{color:#c6bbff;font-size:15px;margin:6px 0 20px}
#log section{display:flex;align-items:center;gap:7px;padding:13px 0;border-top:1px solid #ffffff30}
#log input[type=text]{min-width:0;width:100%;font:inherit;background:#0e1028;color:white;border:1px solid #ffffff44;padding:9px;border-radius:8px}
#log input[type=checkbox]{width:22px;height:22px;accent-color:#baa3ff;flex:none;cursor:pointer}
#log button{font:inherit;background:#34365d;color:white;border-radius:8px;min-width:36px;min-height:40px;cursor:pointer;border:0}
#log button:hover{background:#565585}
#log button:disabled{opacity:.5;cursor:default}
#log b{font-size:15px;min-width:22px;text-align:center}
#log aside{display:flex;gap:10px;justify-content:space-between;align-items:center;margin-top:8px;flex-wrap:wrap}
#log aside button{padding:7px 12px}
#log :focus-visible{outline:2px solid #ffc598;outline-offset:2px}
@media(max-width:500px){#log section{gap:4px}#log button{min-width:32px}#log input[type=text]{padding:7px 4px}}
`
function fieldLog(state,de,skin,standalone){
 const t=(a,b)=>de?b:a,root=document.querySelector('#log')
 const style=document.createElement('style');style.textContent=skin;document.head.append(style)
 function add(parent,tag,text){
  const el=document.createElement(tag);el.textContent=text;parent.append(el);return el
 }
 const title=t('Field log','Aufnahmeprotokoll')
 root.replaceChildren()
 const head=add(root,'header',state.plan)
 const summary=add(root,'p','');summary.setAttribute('aria-live','polite')
 const rows=add(root,'div','')
 function update(){
  summary.textContent=state.stops.filter(s=>s.done).length+' / '+state.stops.length+t(' complete',' fertig')+' · '+state.stops.reduce((n,s)=>n+s.count,0)+' Takes'
 }
 function row(s,i){
  const r=add(rows,'section',''),num=' · '+t('Stop ','Station ')+(i+1)
  const check=add(r,'input','');check.type='checkbox';check.checked=s.done
  check.setAttribute('aria-label',t('Complete','Fertig')+num)
  check.onchange=()=>{s.done=check.checked;update()}
  const name=add(r,'input','');name.type='text';name.value=s.name;name.maxLength=80
  name.setAttribute('aria-label',t('Name','Name')+num)
  name.oninput=()=>s.name=name.value
  const minus=add(r,'button','−'),count=add(r,'b',s.count),plus=add(r,'button','+')
  minus.setAttribute('aria-label',t('Remove take','Take abziehen')+num)
  plus.setAttribute('aria-label',t('Add take','Take hinzufügen')+num)
  function change(n){s.count+=n;count.textContent=s.count;minus.disabled=!s.count;update()}
  minus.onclick=()=>change(-1);plus.onclick=()=>change(1);change(0)
  return name
 }
 state.stops.forEach(row)
 const actions=add(root,'aside','')
 add(actions,'button',t('+ Add stop','+ Station')).onclick=()=>{
  const s={done:false,name:'',count:0};state.stops.push(s);row(s,state.stops.length-1).focus()
 }
 function save(){
  const data=JSON.stringify(state).replace(/</g,'\\u003c')
  const html='<!doctype html><html lang="'+t('en','de')+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+'</title><style>*{box-sizing:border-box}body{margin:8vh auto;background:#101228;padding:16px;max-width:620px}</style><main id="log"></main><script>('+fieldLog.toString()+')('+data+','+de+','+JSON.stringify(skin)+',true)</scr'+'ipt></html>'
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}))
  a.download=t('field-log','aufnahmeprotokoll')+'.html';a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
 }
 if(standalone)add(actions,'button',t('Save a copy','Kopie speichern')).onclick=save
 else document.querySelector('#save').onclick=save
 return plan=>{head.textContent=state.plan=plan}
}
const setPlan=fieldLog({plan:'',stops:[t('Pier','Pier'),t('Boathouse','Bootshaus'),t('Steps','Stufen')].map((name,i)=>({name,count:i?0:2,done:!i}))},de,skin,false)
const days=all('.days button')
days.forEach((b,i)=>b.onclick=()=>{
 select(days,i)
 const engine=i?380:355, end=engine-10, start=310+5
 const clock=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')
 $('#engine').textContent=clock(engine)
 $('.timeline div').style.marginLeft=500/(engine-310)+'%'
 $('.timeline div').style.width=(end-start)*100/(engine-310)+'%'
 const plan=b.textContent+' · '+clock(start)+'–'+clock(end)
 $('#window').textContent=plan+' · '+(end-start)+t(' min to record after setup (A) and a 10 min buffer (B).',' Min. Aufnahme nach Aufbau (A) und Abzug von 10 Min. Puffer (B).')
 setPlan(plan)
})
days[0].click()
$('#lab').hidden=false
window.addEventListener('hashchange',fragment)
fragment()
})()