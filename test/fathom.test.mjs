import test from 'node:test';
import assert from 'node:assert/strict';
import {fathomAt,fathomGeometry,fathomLights,fathomSway,startFathom} from '../src/fathom.js';
import {THEMES,THEME_PROFILE,normalizeAppearance,resolveTheme} from '../desktop/themes.mjs';

const at=(h,m,s=0)=>new Date(2026,10,10,h,m,s).getTime(),iso=ms=>new Date(ms).toISOString();

test('Fathom resolves as a selectable artwork-free theme with its own palette',()=>{
  if (THEME_PROFILE === 'beta') {
    assert.equal(THEMES.some(theme => theme.id === 'fathom'), false);
    assert.equal(normalizeAppearance({theme:'fathom'}).theme, 'verdigris');
    assert.equal(resolveTheme({theme:'fathom'}).id, 'verdigris');
  } else {
    assert.equal(THEME_PROFILE, 'personal');
    assert.equal(normalizeAppearance({theme:'fathom'}).theme,'fathom');
    const theme=THEMES.find(t=>t.id==='fathom'),helio=THEMES.find(t=>t.id==='heliograph');
    assert.equal(theme.effect,'fathom');assert.equal(theme.artwork,undefined);assert.equal(theme.scheme,'dark');
    assert.notEqual(theme.colors.accent,helio.colors.accent);assert.notEqual(theme.colors.ground,helio.colors.ground);
  }
});
test('light, water, bed and rock fit every window, and an hour always fits above the bed',()=>{
  for(const [w,h] of [[1920,1080],[1280,720],[720,820],[400,700],[3840,2160],[5120,1440]]){
    const g=fathomGeometry(w,h),name=`${w}x${h}`;
    assert.ok(g.top>=h*.25&&g.top<g.floor-g.bed,name+' headline above the lights');assert.ok(g.floor<=h-60,name+' rock below the floor');
    assert.ok(g.left>=30&&g.right===w-g.left,name+' gutters');assert.ok(g.font>=9&&g.font<=15,name+' font');
    assert.ok(g.H>=g.font*6,name+' room to sink');assert.ok(g.top+g.lead+g.H+g.font<=g.floor-g.bed+1,name+' the oldest light stays above the bed');
  }
  assert.doesNotThrow(()=>fathomGeometry(0,NaN));
});
test('lights come only from real rows of the last hour; depth is age and the newest is first',()=>{
  const g=fathomGeometry(1920,1080),now=at(14,30,10),rows=[
    {id:'old',at:iso(at(13,20)),kind:'note',text:'Too old',source:'This chat'},
    {id:'a',at:iso(at(14,10,1)),kind:'tool',label:'Read a file',target:'a.mjs',status:'done',source:'R&D'},
    {id:'b',at:iso(at(14,10,3)),kind:'note',text:'First line.\n\n**Second** paragraph with `code`.',status:'done',source:'R&D'},
    {id:'c',at:iso(at(14,10,5)),kind:'tool',label:'Ran a command',target:'npm test',status:'error',source:'R&D'},
    {id:'d',at:iso(at(14,30,5)),kind:'tool',label:'Running a command',status:'running',live:true,source:'This chat'},
    {id:'future',at:iso(at(14,45)),kind:'note',text:'Not yet',source:'This chat'},{id:'none',kind:'note',text:'No time'},{id:'blank',at:iso(now),kind:'tool'}];
  const lights=fathomLights(rows,now,g),[d,c,b,a]=lights;
  assert.deepEqual(lights.map(light=>light.id),['d','c','b','a']);
  assert.ok(d.y>=g.top+g.lead&&d.y<g.top+g.lead+2,'new work enters just under the headline');assert.ok(Math.abs((a.y-d.y)/g.H-20/60)<.01,'twenty minutes are a third of the way down');
  assert.deepEqual([a.tone,b.tone,c.tone,d.tone],['rnd','rnd','fail','chat']);assert.deepEqual([a.prose,b.prose,d.live],[false,true,true]);
  assert.equal(b.text,'Second paragraph with code.');assert.equal(c.text,'Ran a command  npm test');assert.ok(b.r>c.r&&c.r>a.r,'a report is larger than a failure, a failure larger than a step');
  for(const light of lights)assert.ok(light.x>g.left&&light.x<g.right,'inside the water');
  assert.deepEqual(fathomLights(rows,now,g).map(light=>light.x),lights.map(light=>light.x),'a light keeps its place');
  assert.deepEqual(fathomLights([],now,g),[]);assert.deepEqual(fathomLights(null,now,g),[]);
});
test('lights spread across the water, and a crowded hour keeps the most telling ones',()=>{
  const g=fathomGeometry(1920,1080),now=at(9,50),rows=[];
  for(let i=0;i<500;i++)rows.push({id:'t'+i,at:iso(at(9,0,0)+i*5000),kind:'tool',label:'Read a file',target:`src/file-${i}.mjs`,status:'done',source:'This chat'});
  rows.push({id:'fail',at:iso(at(9,0,2)),kind:'tool',label:'Ran a command',status:'error',source:'This chat'},{id:'prose',at:iso(at(9,0,3)),kind:'note',text:'x'.repeat(400),source:'This chat'});
  const lights=fathomLights(rows,now,g),ids=new Set(lights.map(light=>light.id));
  assert.equal(lights.length,360);assert.ok(ids.has('fail')&&ids.has('prose'),'a failure and a report are never the ones left out');assert.ok(ids.has('t499')&&!ids.has('t0'),'of plain steps the newest stay');
  const thirds=[0,0,0];for(const light of lights)thirds[Math.min(2,Math.floor((light.x-g.left)/(g.right-g.left)*3))]++;
  for(const n of thirds)assert.ok(n>80,'no third of the width is left empty ('+thirds+')');
  const prose=lights.find(light=>light.id==='prose');assert.ok(prose.text.length<=96&&prose.text.endsWith('…'));assert.equal(prose.full.length,240,'more of the report is there to read');
});
test('pointing finds the nearest light, follows its drift, and finds nothing over open water',()=>{
  const g=fathomGeometry(1920,1080),now=at(14,30,10);
  const lights=fathomLights([{id:'a',at:iso(at(14,12)),kind:'tool',label:'Read a file',source:'This chat'},{id:'b',at:iso(at(14,2)),kind:'note',text:'Second.',source:'R&D'}],now,g),a=lights.find(l=>l.id==='a'),b=lights.find(l=>l.id==='b');
  assert.equal(fathomAt(a.x+6,a.y-5,lights).id,'a');assert.equal(fathomAt(b.x-10,b.y+8,lights).id,'b');
  assert.equal(fathomAt(a.x,a.y+60,lights),null);assert.equal(fathomAt(5,5,null),null);
  const t=now+1234,sway=fathomSway(b,t);assert.ok(Math.abs(sway)<=11.1);assert.equal(fathomSway(b,0),0);
  assert.equal(fathomAt(b.x+sway,b.y,lights,t).id,'b');assert.equal(fathomAt(b.x+sway+b.r+21,b.y,lights,t),null);
});
test('reduced motion draws still frames on a slow timer, hidden windows stop, cleanup removes everything',()=>{
  const keys=['window','document','ResizeObserver','requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout'],original=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
  try{
    let frames=0,clears=0,texts=[],arcs=0,disconnected=0,unsubscribed=0,timers=0,geometry;const handlers={},media={matches:false,addEventListener(){},removeEventListener(){}};
    const gradient=()=>({addColorStop(){}});
    const context=new Proxy({},{get:(target,key)=>key==='clearRect'?()=>clears++:key==='arc'?()=>arcs++:key==='fillText'?value=>texts.push(value):key==='measureText'?()=>({width:6}):['createRadialGradient','createLinearGradient'].includes(key)?gradient:key in target?target[key]:()=>{},set:(target,key,value)=>{target[key]=value;return true;}});
    globalThis.window={matchMedia:()=>media,devicePixelRatio:3};globalThis.document={hidden:false,addEventListener:(key,fn)=>handlers[key]=fn,removeEventListener:key=>delete handlers[key]};
    globalThis.ResizeObserver=class{observe(){}disconnect(){disconnected++;}};globalThis.requestAnimationFrame=()=>++frames;globalThis.cancelAnimationFrame=()=>{};globalThis.setTimeout=()=>++timers;globalThis.clearTimeout=()=>{};
    const canvas={getContext:()=>context,getBoundingClientRect:()=>({width:1920,height:1080})},now=at(14,30,10);
    const rows=[{id:'n',at:iso(at(14,30,9)),kind:'note',text:'A report written a second ago.',source:'R&D'},{id:'m',at:iso(at(14,12)),kind:'note',text:'An older report.',source:'This chat'},{id:'o',at:iso(at(14,2)),kind:'tool',label:'Read a file',source:'This chat'}];
    let scene={mode:'working',rows,day:{counts:Array(24).fill(1)},deep:true};
    const words=()=>texts.filter(text=>!/^(\d\d|\d\d:\d\d|\d0′|now)$/.test(text));
    const still=startFathom(canvas,{motion:'reduced',scene:()=>scene,clock:()=>now,onGeometry:g=>geometry=g});
    assert.equal(frames,0);assert.equal(clears,1);assert.equal(timers,1);assert.equal(still.moving(),false);assert.ok(canvas.width*canvas.height<=6001000);assert.equal(geometry.char,6,'the measured character width lays out the words');
    assert.deepEqual(words(),['A report written a second ago.','An older report.'],'unasked, only recent reports speak; a step stays a light');
    assert.ok(texts.includes('now')&&texts.includes('14:30')&&texts.includes('14:00')&&texts.includes('30′'),'depth is labelled in minutes and clock time');
    const lone=fathomLights(rows,now,geometry).find(light=>light.id==='o');
    texts=[];scene={...scene,lamp:{x:lone.x+30,y:lone.y}};still.refresh();assert.ok(words().includes('Read a file'),'the lamp makes a step speak');
    texts=[];scene={...scene,lamp:null,focus:'o'};still.refresh();assert.equal(words()[0],'Read a file','the light pointed at speaks first');
    texts=[];scene={...scene,focus:null,quiet:true};still.refresh();assert.deepEqual(texts,[],'behind the app the water carries no words');still.stop();
    let visible;scene={...scene,quiet:false};texts=[];const drawnArcs=arcs;const moving=startFathom(canvas,{scene:()=>scene,clock:()=>now,subscribeVisibility:fn=>{visible=fn;return()=>unsubscribed++;}});
    assert.equal(frames,1);assert.equal(moving.moving(),true);assert.ok(arcs>drawnArcs,'new work arrives with a ring');
    const before=frames;visible(false);assert.equal(frames,before);visible(true);assert.equal(frames,before+1);
    globalThis.document.hidden=true;const waiting=timers;moving.refresh();assert.equal(timers,waiting,'a hidden window schedules nothing');moving.stop();moving.refresh();
    assert.equal(disconnected,2);assert.equal(unsubscribed,1);assert.deepEqual(handlers,{});
    assert.doesNotThrow(()=>startFathom({getContext:()=>null}).refresh());
  }finally{for(const [key,value] of Object.entries(original))if(value===undefined)delete globalThis[key];else globalThis[key]=value;}
});
