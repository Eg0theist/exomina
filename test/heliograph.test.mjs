import test from 'node:test';
import assert from 'node:assert/strict';
import {helioAngle,helioClock,helioDay,helioGeometry,helioLine,helioRays,helioSlotAt,helioWork,startHeliograph} from '../src/heliograph.js';
import {workSnapshot,workStreamRows} from '../desktop/work-stream.mjs';
import {THEMES,THEME_PROFILE,normalizeAppearance,resolveTheme} from '../desktop/themes.mjs';

const at=(h,m,s=0)=>new Date(2026,10,10,h,m,s).getTime(),iso=ms=>new Date(ms).toISOString();

test('Heliograph resolves as a selectable artwork-free theme and the replaced theme falls back',()=>{
  if (THEME_PROFILE === 'beta') {
    assert.equal(THEMES.some(theme => theme.id === 'heliograph'), false);
    assert.equal(normalizeAppearance({theme:'heliograph'}).theme, 'verdigris');
    assert.equal(resolveTheme({theme:'heliograph'}).id, 'verdigris');
  } else {
    assert.equal(THEME_PROFILE, 'personal');
    assert.equal(normalizeAppearance({theme:'heliograph'}).theme,'heliograph');
    const theme=THEMES.find(t=>t.id==='heliograph');assert.equal(theme.effect,'heliograph');assert.equal(theme.artwork,undefined);
  }
  assert.equal(THEMES.some(t=>t.id==='strange-attractor'), false);
  assert.equal(normalizeAppearance({theme:'strange-attractor'}).theme, 'verdigris');
  assert.equal(resolveTheme({theme:'strange-attractor'}).id, 'verdigris');
});
test('the dial fits every window and the hand keeps clock time',()=>{
  for(const [w,h] of [[1920,1080],[1280,720],[720,820],[400,700],[3840,2160],[5120,1440]]){
    const g=helioGeometry(w,h);assert.ok(g.cx-g.outer-16>=0&&g.cx+g.outer+16<=w,`${w}x${h} width`);assert.ok(g.cy-g.outer-40>=0&&g.cy+g.outer+16<=h,`${w}x${h} height`);
    assert.ok(g.ray>20&&g.font>=5&&g.font<=11);assert.ok(2*Math.PI*g.R/g.slots>=g.font,'rays never overlap');
  }
  assert.equal(helioAngle(at(3,0)),-Math.PI/2);assert.ok(Math.abs(helioAngle(at(3,15))-0)<1e-9);assert.ok(Math.abs(helioAngle(at(3,30))-Math.PI/2)<1e-9);
  assert.equal(helioClock(at(1,5)),'01:05');assert.equal(helioClock(NaN),'');
});
test('rays come only from real rows of the last hour, one per slot, with failures and prose leading',()=>{
  const now=at(14,30,10),rows=[
    {id:'old',at:iso(at(13,20)),kind:'note',text:'Too old',source:'This chat'},
    {id:'a',at:iso(at(14,10,1)),kind:'tool',label:'Read a file',target:'a.mjs',status:'done',source:'R&D'},
    {id:'b',at:iso(at(14,10,5)),kind:'note',text:'First line.\n\n**Second** paragraph with `code`.',status:'done',source:'R&D'},
    {id:'c',at:iso(at(14,10,9)),kind:'tool',label:'Ran a command',target:'npm test',status:'error',source:'R&D'},
    {id:'d',at:iso(at(14,30,5)),kind:'tool',label:'Running a command',status:'running',live:true,source:'This chat'},
    {id:'future',at:iso(at(14,45)),kind:'note',text:'Not yet',source:'This chat'},{id:'none',kind:'note',text:'No time'},{id:'blank',at:iso(now),kind:'tool'}];
  const rays=helioRays(rows,now,180);assert.deepEqual(rays.map(r=>r.id),['c','d']);
  assert.deepEqual({count:rays[0].count,tone:rays[0].tone,text:rays[0].text,slot:rays[0].slot},{count:3,tone:'fail',text:'Ran a command  npm test',slot:30});
  assert.equal(rays[1].tone,'chat');assert.equal(rays[1].live,true);assert.equal(rays[1].slot,90);
  const pair=helioRays(rows.slice(1,3),now,180)[0];assert.equal(pair.text,'Second paragraph with code.');assert.equal(pair.tone,'rnd');assert.equal(pair.count,2);
  assert.deepEqual(helioRays([],now,180),[]);assert.deepEqual(helioRays(null,now,60),[]);
});
test('the dial reuses row preparation while time and row edits still affect rays', () => {
  const now = at(13, 30);
  const first = {
    id: 'first', at: iso(now - 3420000 + 1000), kind: 'note',
    status: 'error', text: '**First marker**.',
  };
  const second = {
    id: 'second', at: iso(now - 3420000 + 2000), kind: 'note', text: 'Second marker.',
  };
  const upcoming = {id: 'upcoming', at: iso(now + 3500), kind: 'tool', label: 'Next marker'};
  const rows = [first, second, upcoming];
  const parse = Date.parse;
  const replace = String.prototype.replace;
  let dates = 0, replacements = 0;
  Date.parse = value => {
    dates++;
    return parse(value);
  };
  String.prototype.replace = function (...args) {
    replacements++;
    return replace.apply(this, args);
  };
  let coarse, fine, edited, revised, admitted, initial, steady, afterEdit, afterRevision, final;
  try {
    [fine] = helioRays(rows, now, 180);
    initial = {dates, replacements};
    [coarse] = helioRays(rows, now + 500, 90);
    steady = {dates, replacements};
    second.at = iso(now - 3420000 + 2500);
    second.text = 'Edited `second` marker.';
    edited = helioRays(rows, now + 1500, 90);
    afterEdit = {dates, replacements};
    second.text = 'Revised **second** marker.';
    revised = helioRays(rows, now + 1500, 90);
    afterRevision = {dates, replacements};
    admitted = helioRays(rows, now + 2600, 90);
    final = {dates, replacements};
  } finally {
    Date.parse = parse;
    String.prototype.replace = replace;
  }

  assert.equal(fine.id, 'first');
  assert.equal(fine.text, 'First marker.');
  assert.equal(fine.tone, 'fail');
  assert.equal(fine.count, 2);
  assert.equal(coarse.slot, Math.floor(fine.slot / 2));
  assert.ok(coarse.age > fine.age);
  assert.deepEqual(edited.map(ray => [ray.id, ray.text, ray.count]), [
    ['second', 'Edited second marker.', 1],
  ]);
  assert.equal(revised[0].text, 'Revised second marker.');
  assert.deepEqual(admitted.map(ray => [ray.id, ray.age]), [['upcoming', 0]]);
  assert.equal(initial.dates, 3);
  assert.ok(initial.replacements > 0);
  assert.deepEqual(steady, initial, 'steady paints reuse timestamps and cleaned notes');
  assert.equal(afterEdit.dates, steady.dates + 1);
  assert.ok(afterEdit.replacements > steady.replacements);
  assert.equal(afterRevision.dates, afterEdit.dates);
  assert.ok(afterRevision.replacements > afterEdit.replacements);
  assert.deepEqual(final, afterRevision, 'a clock advance keeps prepared data current');
});

test('the heart names the kind of work in progress and tallies the hour from real rows only',()=>{
  const tool=(category,extra={})=>({kind:'tool',category,status:'done',...extra});
  assert.deepEqual(helioWork([],{working:false}),{doing:'',tally:''});
  assert.equal(helioWork([],{working:true}).doing,'Writing');
  assert.equal(helioWork([tool('read'),tool('execute',{live:true,status:'running'})],{working:true}).doing,'Running a command');
  assert.equal(helioWork([tool('execute',{live:true}),tool('search',{live:true})],{working:true}).doing,'Searching','the newest live row leads');
  assert.equal(helioWork([tool('browser',{live:true})],{working:true}).doing,'Browsing');
  assert.equal(helioWork([tool('unknown-kind',{live:true})],{working:true}).doing,'Using a tool');
  assert.equal(helioWork([{kind:'thinking',live:true}],{working:true}).doing,'Thinking');
  assert.equal(helioWork([{kind:'plan',live:true}],{working:true}).doing,'Following the plan');
  assert.equal(helioWork([tool('read',{live:true})],{working:false}).doing,'','nothing is claimed once the work has stopped');
  assert.equal(helioWork([tool('read'),tool('read'),tool('write'),tool('execute',{status:'error'}),tool('web'),tool('browser'),tool('image'),{kind:'note',text:'prose'}]).tally,'2 reads · 1 edit · 1 command · 2 pages · 1 other step · 1 failed');
  // The category travels with the row; request and result text never do.
  const snapshot=workSnapshot({id:'c',messages:[{id:'m',role:'assistant',startedAt:'2026-11-10T10:00:00.000Z',activity:[{id:'s',kind:'tool',category:'execute',title:'Running a command',target:'npm test',status:'running',startedAt:'2026-11-10T10:00:01.000Z',input:'SECRET-INPUT',output:'SECRET-OUTPUT'}]}]},{running:true});
  const rows=workStreamRows([{id:'c',label:'This chat',snapshot}]);
  assert.equal(rows[0].category,'execute');assert.equal(rows[0].live,true);assert.doesNotMatch(JSON.stringify(rows),/SECRET/);
  assert.equal(helioWork(rows,{working:true}).doing,'Running a command');
});

test('long reports become one plain line cut at a sentence; pointing maps to slots only over the rays',()=>{
  assert.equal(helioLine('# Title\n\n- [a link](https://example.org) and *more*'),'a link and more');
  assert.equal(helioLine('Kept desktop/session_recovery.mjs intact.'),'Kept desktop/session_recovery.mjs intact.');
  const long='One sentence here. '+'Another quite ordinary sentence follows. '.repeat(8)+'The last one stays.';
  const cut=helioLine(long,90);assert.ok(cut.length<=90);assert.ok(cut.endsWith('The last one stays.'));assert.ok(cut.startsWith('Another'));
  assert.ok(helioLine('x'.repeat(400),50).endsWith('…'));assert.equal(helioLine(null),'');assert.equal(helioLine('```js\nsecret()\n```\n\nDone.'),'Done.');
  const g=helioGeometry(1920,1080);assert.equal(helioSlotAt(g.cx,g.cy,g),null);assert.equal(helioSlotAt(g.cx,g.cy-g.outer-40,g),null);
  assert.equal(helioSlotAt(g.cx+1,g.cy-g.R-30,g),0);assert.equal(helioSlotAt(g.cx+g.R+30,g.cy+1,g),g.slots/4);assert.equal(helioSlotAt(g.cx-1,g.cy-g.R-30,g),g.slots-1);
});
test('the day ring counts each row once, keeps counts only and starts again at midnight',()=>{
  const seen=new Set(),now=at(14,30),rows=[{id:'a',at:iso(at(14,1)),text:'private words'},{id:'b',at:iso(at(9,5))},{id:'y',at:iso(at(14,1)-86400000)},{id:'f',at:iso(at(15,0))}];
  const first=helioDay(null,rows,now,seen);assert.equal(first.counts[14],1);assert.equal(first.counts[9],1);assert.equal(first.counts.reduce((a,b)=>a+b),2);assert.equal(first.last,at(14,1));
  assert.equal(JSON.stringify(first).includes('private'),false);assert.equal(helioDay(first,rows,now,seen),first,'nothing new, same record');
  const restarted=helioDay(first,[...rows,{id:'n',at:iso(at(14,20))}],now,new Set(),first.last);assert.equal(restarted.counts[14],2,'a restart does not recount');assert.equal(restarted.counts[9],1);
  const tomorrow=helioDay(restarted,[],now+86400000,new Set());assert.equal(tomorrow.counts.reduce((a,b)=>a+b),0);assert.equal(helioDay({day:'x',counts:[1]},[],now,new Set()).counts.length,24);
});
test('reduced motion draws still frames on a slow timer, hidden windows stop, cleanup removes everything',()=>{
  const keys=['window','document','ResizeObserver','requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout'],original=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
  try{
    let frames=0,clears=0,texts=[],disconnected=0,unsubscribed=0,timers=0,geometry;const handlers={},media={matches:false,addEventListener(){},removeEventListener(){}};
    const context=new Proxy({},{get:(target,key)=>key==='clearRect'?()=>clears++:key==='fillText'?value=>texts.push(value):key==='measureText'?()=>({width:6}):key==='createRadialGradient'?()=>({addColorStop(){}}):key in target?target[key]:()=>{},set:(target,key,value)=>{target[key]=value;return true;}});
    globalThis.window={matchMedia:()=>media,devicePixelRatio:3};globalThis.document={hidden:false,addEventListener:(key,fn)=>handlers[key]=fn,removeEventListener:key=>delete handlers[key]};
    globalThis.ResizeObserver=class{observe(){}disconnect(){disconnected++;}};globalThis.requestAnimationFrame=()=>++frames;globalThis.cancelAnimationFrame=()=>{};globalThis.setTimeout=()=>++timers;globalThis.clearTimeout=()=>{};
    const canvas={getContext:()=>context,getBoundingClientRect:()=>({width:1920,height:1080})},now=at(14,30,10);
    let scene={mode:'working',rows:[{id:'n',at:iso(at(14,30,9)),kind:'note',text:'A report written a second ago.',source:'R&D'},{id:'o',at:iso(at(14,2)),kind:'tool',label:'Read a file',source:'This chat'}],day:{counts:Array(24).fill(1)}};
    const still=startHeliograph(canvas,{motion:'reduced',scene:()=>scene,clock:()=>now,onGeometry:g=>geometry=g});
    assert.equal(frames,0);assert.equal(clears,1);assert.equal(timers,1);assert.ok(canvas.width*canvas.height<=6001000);assert.equal(geometry.slots,180);
    assert.deepEqual(texts,['Read a file','A report written a second ago.','14:30'],'a still frame shows whole lines and the time');
    texts=[];scene={...scene,quiet:true};still.refresh();assert.deepEqual(texts,[],'behind the app the dial carries no text');still.stop();
    let visible;scene={...scene,quiet:false};texts=[];const moving=startHeliograph(canvas,{scene:()=>scene,clock:()=>now,subscribeVisibility:fn=>{visible=fn;return()=>unsubscribed++;}});
    assert.equal(frames,1);assert.equal(texts[1],'','a new line starts empty and is written out');
    const before=frames;visible(false);assert.equal(frames,before);visible(true);assert.equal(frames,before+1);
    globalThis.document.hidden=true;const waiting=timers;moving.refresh();assert.equal(timers,waiting,'a hidden window schedules nothing');moving.stop();moving.refresh();
    assert.equal(disconnected,2);assert.equal(unsubscribed,1);assert.deepEqual(handlers,{});
    assert.doesNotThrow(()=>startHeliograph({getContext:()=>null}).refresh());
  }finally{for(const [key,value] of Object.entries(original))if(value===undefined)delete globalThis[key];else globalThis[key]=value;}
});

test('a task colour on the dial matches the stream: accent turned, with lightness and chroma floors',async()=>{
  const {helioLaneColor}=await import('../src/heliograph.js');
  const parse=value=>value.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/).slice(1).map(Number);
  const [l,c,h]=parse(helioLaneColor('#d7ff3a',0)),[,,h2]=parse(helioLaneColor('#d7ff3a',62));
  assert.ok(l>=.72&&c>=.13,`${l} ${c}`);assert.ok(Math.abs(((h2-h+540)%360)-180-62)<.2,`${h}→${h2}`);
  const [pl,pc]=parse(helioLaneColor('#a4d4df',124));assert.ok(pl>=.72&&pc>=.13,'pale accents are lifted to the floor');
  assert.match(helioLaneColor('nope',30),/^oklch\(0\.8 0\.13 30\)$/);
});

test('orbits follow each task through the hour: active span, steps, a running head or a finish',async()=>{
  const {helioOrbits}=await import('../src/heliograph.js');
  const now=Date.parse('2026-11-11T23:40:00Z'),at=m=>new Date(now-m*60000).toISOString();
  const rows=[{id:'a1',lane:'a',kind:'tool',status:'done',at:at(20)},{id:'a2',lane:'a',kind:'note',text:'x',status:'recorded',at:at(10)},{id:'ad',lane:'a',kind:'done',status:'done',took:600000,at:at(9)},
    {id:'b1',lane:'b',kind:'tool',status:'error',at:at(5)},{id:'old',lane:'c',kind:'tool',status:'done',at:at(70)}];
  const lanes=new Map([['b',1],['a',0],['c',2]]);
  const orbits=helioOrbits(rows,[{id:'b',title:'B task',startedAt:at(8)}],lanes,now);
  assert.deepEqual(orbits.map(o=>o.lane),['a','b'],'lane order; tasks with nothing this hour leave no orbit');
  const [a,b]=orbits;
  assert.equal(a.running,false);assert.equal(a.start,now-20*60000);assert.equal(a.end,now-9*60000);assert.deepEqual(a.done,{at:now-9*60000,status:'done',took:600000});
  assert.deepEqual(a.steps.map(s=>s.prose),[false,true]);
  assert.equal(b.running,true);assert.equal(b.title,'B task');assert.equal(b.start,now-8*60000,'a running task starts when it started');assert.equal(b.end,now);assert.equal(b.done,null);assert.equal(b.steps[0].fail,true);
  assert.equal(helioOrbits([], [], lanes, now).length,0);
});
