import test from 'node:test';
import assert from 'node:assert/strict';
import {
  avenueDepth, avenueGeometry, avenueLayout, avenuePoint, cipherTail, decoding,
  reflectionGeometry, reflectionLayout, signalAngle, signalCode, signalDecay, signalGeometry,
  signalHit, signalLayout, startSignal, taskCode, visorGeometry, visorLayout, visorPoint,
} from '../src/scene-signal.js';

const now=Date.parse('2026-11-12T01:00:00Z'),ago=m=>new Date(now-m*60000).toISOString();

function liveSignal(t) {
  t.mock.timers.enable({apis: ['setTimeout']});
  let paints = 0;
  const canvas = clearRect => ({
    getContext: () => new Proxy({clearRect}, {
      get: (context, key) => context[key] ?? (() => {}),
    }),
  });
  const scene = {
    mode: 'running', feed: 'right', rows: [], rowsById: new Map(),
    tasks: [], lanes: new Map(),
  };
  const signal = startSignal(canvas(() => {}), canvas(() => { paints++; }), {
    scene: () => scene,
    clock: () => now,
  });
  t.after(() => signal.stop());
  signal.size(1280, 800, 1);
  return {signal, paints: () => paints};
}

test('resizing an active Signal paints immediately and leaves one live timer', t => {
  const {signal, paints} = liveSignal(t);
  for (let i = 0; i < 12; i++) {
    signal.size(1281 + i, 800, 1);
  }
  assert.equal(paints(), 13, 'each resize paints the newly sized overlay');
  t.mock.timers.tick(33);
  assert.equal(paints(), 14, 'one live draw follows the resize burst');
  t.mock.timers.tick(33);
  assert.equal(paints(), 15, 'the single live loop keeps running');
});

test('Signal pauses during hide and resumes one live loop on repeated show', t => {
  const {signal, paints} = liveSignal(t);
  signal.size(1281, 800, 1);
  signal.visibility(false);
  const hidden = paints();
  t.mock.timers.tick(66);
  assert.equal(paints(), hidden, 'no live timer draws while hidden');

  signal.visibility(true);
  signal.visibility(true);
  const restored = paints();
  t.mock.timers.tick(33);
  assert.equal(paints(), restored + 1, 'duplicate show signals share one timer');
  signal.stop();
  t.mock.timers.tick(1000);
  assert.equal(paints(), restored + 1, 'stopped overlays stay stopped');
});

test('street reflections preserve real history, filtering and pointer inspection without a road grid',()=>{
  const lanes=new Map([['a',0],['b',1],['c',2]]),tasks=[{id:'a'},{id:'b'}];
  const rows=Array.from({length:24},(_,i)=>({id:'s'+i,lane:['a','b','c'][i%3],kind:i===23?'done':'tool',label:'Read a file',status:i===9?'error':'done',at:ago(24-i)}));
  rows.push({id:'old',lane:'a',at:ago(61)},{id:'future',lane:'a',at:ago(-5)},{id:'invalid',lane:'a',at:'not a date'});
  const g=reflectionGeometry(1920,1080),avoid=[{x:1450,y:216,w:400,h:96}];
  assert.equal(g.style,'reflections');assert.equal(g.vx,1920*.63);assert.equal(g.vy,540);
  assert.ok(g.core.x+g.core.width<g.vx,'the current text leaves the centre clear');
  const l=reflectionLayout(rows,tasks,lanes,now,g,{avoid});
  assert.equal(l.rings.length,3);assert.equal(l.blips.length,24);
  assert.equal(l.blips.find(b=>b.id==='s9').fail,true);
  assert.equal(l.rings.find(r=>r.lane==='c').done.status,'done');
  assert.equal(l.callouts.length,6);assert.equal(l.callouts[0].id,'s23');
  for(let i=0;i<l.callouts.length;i++){
    const c=l.callouts[i];assert.ok(c.ly>=312);assert.ok(c.lx+c.maxWidth<=1920*.96);
    if(i)assert.ok(c.ly>=l.callouts[i-1].ly+42);
    c.box={x:c.lx,y:c.ly,w:c.maxWidth,h:30};
    assert.equal(signalHit(l,c.lx+10,c.ly+10),c.id);
  }
  const focused=reflectionLayout(rows,tasks,lanes,now,g,{focus:'b'});
  assert.ok(focused.callouts.every(c=>c.lane==='b'));assert.ok(focused.blips.some(b=>b.dim));
  assert.equal(reflectionLayout(rows,tasks,lanes,now,g,{avoid:[{x:0,y:0,w:1920,h:1080}]}).callouts.length,0);
  for(const [w,h] of [[1280,800],[820,1000],[520,800]]){
    const q=reflectionGeometry(w,h),n=reflectionLayout(rows,tasks,lanes,now,q);
    assert.ok(n.blips.every(b=>b.x>=0&&b.x<=w&&b.y>q.vy&&b.y<=h));
    if(q.narrow)assert.equal(n.callouts.length,0,'narrow view keeps the readable core, not cramped captions');
  }
  assert.equal(reflectionLayout([],[],new Map(),now,g).blips.length,0,'no fabricated history in an empty scene');
});

test('a line decays from its tail and keeps its length and spaces', ()=>{
  const text='Running a command node --test';
  assert.deepEqual(cipherTail(text,0),{clear:text,noise:''});
  const part=cipherTail(text,.5,7,0);
  assert.equal([...(part.clear+part.noise)].length,[...text].length);
  assert.ok(text.startsWith(part.clear)&&part.clear.length>0&&part.noise.length>0);
  assert.equal(part.noise.split('').filter(ch=>ch===' ').length,text.slice(part.clear.length).split('').filter(ch=>ch===' ').length);
  assert.deepEqual(cipherTail(text,.5,7,3).clear,part.clear,'the shimmer changes only the noise');
  assert.equal(decoding(text,1,1,1),text);
});

test('decay waits four minutes and never wipes a line completely', ()=>{
  assert.equal(signalDecay(3*60000),0);
  assert.ok(signalDecay(20*60000)>0);
  assert.ok(signalDecay(10*3600000)<=.85);
});

test('the rings sit around the form on the side away from the feed, the hand points into the open side', ()=>{
  const left=signalGeometry(1920,1080,'left'),right=signalGeometry(1920,1080,'right');
  assert.ok(left.cx>960&&right.cx<960);
  assert.equal(left.core.align,'right');assert.ok(left.core.x<left.cx-left.outer);
  assert.equal(right.core.align,'left');assert.ok(right.core.x>right.cx+right.outer);
  assert.equal(signalAngle(left,now,now),Math.PI);assert.equal(signalAngle(right,now,now),0);
  // A quarter hour ago is a quarter turn away, rotating upward from the hand on both sides.
  assert.ok(Math.sin(signalAngle(left,now-900000,now))<-.99&&Math.sin(signalAngle(right,now-900000,now))<-.99);
});

test('callouts never overlap each other or an avoided box, and follow a focused task', ()=>{
  const g=signalGeometry(1920,1080,'left'),rows=[],lanes=new Map([['a',0],['b',1],['c',2]]);
  for(let i=0;i<30;i++)rows.push({id:'r'+i,lane:['a','b','c'][i%3],kind:'tool',label:'Ran a command',target:'node --test '+i,status:'done',at:ago(12-i*.35)});
  const avoid=[{x:g.core.x-g.core.width,y:g.cy-90,w:g.core.width,h:180}];
  const tasks=[{id:'a',title:'A'},{id:'b',title:'B'}];
  const layout=signalLayout(rows,tasks,lanes,now,g,{avoid,max:10});
  assert.equal(layout.rings.length,3);assert.equal(layout.blips.length,30);
  assert.ok(layout.callouts.length>=4&&layout.callouts.length<=10);
  const boxes=layout.callouts.map(c=>({x:c.side==='right'?c.lx:c.lx-c.maxWidth,y:c.ly,w:c.maxWidth,h:34}));
  const hit=(p,q)=>p.x<q.x+q.w&&p.x+p.w>q.x&&p.y<q.y+q.h&&p.y+p.h>q.y;
  for(let i=0;i<boxes.length;i++){assert.ok(!hit(boxes[i],avoid[0]),'clear of the core');for(let j=i+1;j<boxes.length;j++)assert.ok(!hit(boxes[i],boxes[j]),'no overlap');}
  const focused=signalLayout(rows,tasks,lanes,now,g,{avoid,focus:'b'});
  assert.ok(focused.callouts.every(c=>c.lane==='b'));
  assert.ok(focused.rings.find(r=>r.lane==='a').dim&&!focused.rings.find(r=>r.lane==='b').dim);
});

test('codes name the kind of step and tasks get a stable code', ()=>{
  assert.equal(signalCode({kind:'tool',category:'execute'}),'EXEC');
  assert.equal(signalCode({kind:'note',text:'hello'}),'MSG');
  assert.equal(signalCode({kind:'done',status:'error'}),'LOST');
  assert.match(taskCode('c2'),/^0x[0-9A-F]{2}$/);assert.equal(taskCode('c2'),taskCode('c2'));
});

test('on the avenue the past recedes toward the vanishing point in perspective', ()=>{
  const g=avenueGeometry(1920,1080);
  assert.equal(g.style,'avenue');assert.equal(g.vx,1920*.63);assert.equal(g.vy,540);
  assert.equal(avenueDepth(0),1);assert.equal(avenueDepth(-5000),1);
  assert.ok(Math.abs(avenueDepth(360000)-.5)<1e-9,'six minutes ago is half way down the road');
  let last=2;for(const minutes of [0,1,5,15,30,60]){const s=avenueDepth(minutes*60000);assert.ok(s<last&&s>0);last=s;}
  // Every point of a lane lies on one straight line through the vanishing point.
  const a=avenuePoint(g,-.3,1),b=avenuePoint(g,-.3,.4);
  assert.ok(Math.abs((a.x-g.vx)*(b.y-g.vy)-(b.x-g.vx)*(a.y-g.vy))<1e-6);
  assert.equal(a.y,g.nowY);assert.ok(b.y>g.vy&&b.y<g.nowY);
  assert.equal(g.core.align,'right');assert.ok(g.core.x<g.vx&&g.core.x-g.core.width>=1920*.05);
  const narrow=avenueGeometry(820,1000);assert.equal(narrow.core.align,'center');assert.equal(narrow.vx,410);assert.ok(narrow.core.y>narrow.nowY);
  for(const size of [[1920,1080],[1280,800],[820,1000]]){const q=avenueGeometry(...size);for(const offset of [q.left,q.right]){const p=avenuePoint(q,offset,1);assert.ok(p.x>0&&p.x<size[0],'the road stays inside a '+size.join('x')+' window');}}
});

test('avenue lanes hold every step, and labels stack clear of each other and of avoided boxes', ()=>{
  const g=avenueGeometry(1920,1080),rows=[],lanes=new Map([['a',0],['b',1],['c',2]]);
  for(let i=0;i<30;i++)rows.push({id:'r'+i,lane:['a','b','c'][i%3],kind:'tool',label:'Ran a command',target:'node --test '+i,status:i===7?'error':'done',at:ago(12-i*.35)});
  const composer={x:84,y:950,w:624,h:90},tasks=[{id:'a',title:'A'},{id:'b',title:'B'}];
  const layout=avenueLayout(rows,tasks,lanes,now,g,{avoid:[composer],max:8});
  assert.equal(layout.rings.length,3);assert.equal(layout.blips.length,30);
  assert.deepEqual(layout.rings.map(ring=>ring.running),[true,true,false]);
  assert.ok(layout.rings[0].x<layout.rings[1].x&&layout.rings[1].x<layout.rings[2].x,'each task has its own lane');
  for(const blip of layout.blips){assert.ok(blip.y>g.vy&&blip.y<=g.nowY+1e-9);const ring=layout.rings.find(item=>item.lane===blip.lane),p=avenuePoint(g,ring.offset,blip.s);assert.ok(Math.abs(p.x-blip.x)<1e-9);}
  assert.equal(layout.blips.find(blip=>blip.id==='r7').fail,true);
  assert.equal(layout.callouts.length,8);
  const newest=[...rows].sort((x,y)=>Date.parse(y.at)-Date.parse(x.at)).slice(0,8).map(row=>row.id);
  assert.deepEqual(layout.callouts.map(call=>call.id),newest,'labels belong to the newest steps, newest first');
  for(let i=0;i<layout.callouts.length;i++){
    const call=layout.callouts[i];
    assert.ok(call.maxWidth>=170&&call.lx-call.maxWidth>=24);
    assert.ok(!(composer.x<call.lx&&composer.x+composer.w>call.lx-call.maxWidth&&call.ly+34>composer.y&&call.ly<composer.y+composer.h),'clear of the composer');
    if(i)assert.ok(call.ly+34<=layout.callouts[i-1].ly,'older labels sit higher, without overlap');
    // A label ends left of the road's edge at its own height.
    assert.ok(call.lx<avenuePoint(g,g.left,(call.ly+11-g.vy)/g.run).x);
  }
  const focused=avenueLayout(rows,tasks,lanes,now,g,{focus:'b',max:8});
  assert.ok(focused.callouts.length>0&&focused.callouts.every(call=>call.lane==='b'));
  assert.equal(avenueLayout(rows,tasks,lanes,now,avenueGeometry(820,1000),{max:8}).callouts.length,0,'a narrow window shows no labels');
  assert.equal(avenueLayout(rows,tasks,lanes,now,g,{avoid:[{x:0,y:0,w:1920,h:1080}],max:8}).callouts.length,0,'nowhere free means no labels, not overlapping ones');
});

test('visor rail maps age, mirrors the feed, keeps lanes stable and avoids captions',()=>{
 const lanes=new Map([['a',0],['b',5]]),tasks=[{id:'a'},{id:'b'}];
 const rows=Array.from({length:20},(_,i)=>({id:'v'+i,lane:i%2?'a':'b',at:ago(20-i),kind:'tool'}));
 for(const feed of ['left','right']){
 const g=visorGeometry(1920,1080,feed),p=visorPoint(g,0,0);
 assert.equal(p.y,1080*.19);assert.equal(p.x,feed==='left'?1920-86.39999999999999:86.39999999999999);
 assert.equal(visorPoint(g,0,360000).y,g.top+.5*(g.bottom-g.top));
 const x=g.rail+g.inward*73,avoid=[{x:g.right?x-380:x,y:g.top,w:380,h:80}];
 const l=visorLayout(rows,tasks,lanes,now,g,{avoid});
 assert.equal(l.callouts.length,6);
 for(let i=0;i<l.callouts.length;i++){assert.ok(l.callouts[i].ly>=g.top+80);if(i)assert.ok(l.callouts[i].ly>=l.callouts[i-1].ly+42);}
 const f=visorLayout(rows,tasks,lanes,now,g,{focus:'b'});
 assert.ok(f.callouts.every(c=>c.lane==='b'));
 assert.deepEqual(l.rings.map(r=>r.x),f.rings.map(r=>r.x));assert.ok(Math.abs(Math.abs(l.rings[0].x-l.rings[1].x)-45)<1e-9);
 }
 const narrow=visorGeometry(1080,1350);assert.equal(narrow.rail,28);assert.equal(visorLayout(rows,tasks,lanes,now,narrow).callouts.length,0);
});
