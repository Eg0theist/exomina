import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {validateLiveTheme,liveThemeEntry,sceneWorkerSource,LIVE_THEME_PENDING} from '../desktop/live-themes.mjs';
import {THEMES,THEME_PROFILE,normalizeAppearance,validateAppearance,resolveTheme,registerLiveThemes,paletteContrastReport} from '../desktop/themes.mjs';
import {FeaturePackages,validateFeatureManifest} from '../desktop/feature-packages.mjs';
import {ExternalMcpTools} from '../desktop/external-mcp.mjs';

const colors={ground:'#0b0610',ink:'#f4ecf7',accent:'#e58cff',leaf:'#9fe0c0',danger:'#ff9d9d',warn:'#f2c98f',info:'#9fd0ff',lilac:'#c9b7f2',warm:'#e6b99a',shadow:'#000000'};
const scene="defineScene({draw(ctx,env){ctx.fillRect(0,0,env.width,env.height);}});";
const manifest=(extra={})=>({id:'ember',name:'Ember',description:'A synthetic live theme.',version:'1.0.0',apiVersion:1,theme:{scene:'scene.js',colors,feed:'left',words:{signature:'EMBER',heading:'What burned'}},...extra});
const files=(value=manifest(),text=scene)=>[{name:'exomina-feature.json',text:JSON.stringify(value)},{name:'scene.js',text}];

test('a theme section is strictly checked: files, colours, contrast, side and words',()=>{
  const theme=validateLiveTheme(manifest().theme);
  assert.deepEqual(theme,{scene:'scene.js',colors,feed:'left',chrome:'panels',words:{signature:'EMBER',heading:'What burned'}});
  assert.deepEqual(validateLiveTheme(theme),theme,'a stored theme validates to itself');
  assert.equal(validateLiveTheme({scene:'a.js',colors}).feed,'right');
  for(const bad of [{scene:'scene.mjs',colors},{scene:'../x.js'.repeat(40),colors},{scene:'a.js',colors:{...colors,ink:'#FFF'}},{scene:'a.js',colors:{...colors,extra:'#000000'}},{scene:'a.js',colors:(({shadow,...rest})=>rest)(colors)},{scene:'a.js',colors,feed:'top'},{scene:'a.js',colors,words:{signature:'x\ny'}},{scene:'a.js',colors,words:{motto:'x'}},{scene:'a.js',colors,words:{strap:'x'.repeat(91)}},{scene:'a.js',colors,script:'x'}])assert.throws(()=>validateLiveTheme(bad));
  assert.throws(()=>validateLiveTheme({scene:'a.js',colors:{...colors,ink:'#241a28'}}),/hard to read/);
  assert.ok(paletteContrastReport({scheme:'dark',colors:LIVE_THEME_PENDING.colors}).passed,'the stand-in palette is readable');
});

test('a chosen live theme survives before it is read, after it arrives and after it leaves',()=>{
  const builtIn=THEMES.length;
  try{
    assert.equal(normalizeAppearance({theme:'live-ember',darkTheme:'live-ember'}).theme,'live-ember');
    assert.equal(normalizeAppearance({darkTheme:'live-ember'}).darkTheme,'live-ember');
    assert.equal(normalizeAppearance({theme:'live-Ember'}).theme,'verdigris');assert.equal(normalizeAppearance({theme:'live-'}).theme,'verdigris');
    assert.equal(validateAppearance({theme:'live-ember'},{}).theme,'live-ember');
    const pending=resolveTheme({theme:'live-ember'});assert.equal(pending.pending,true);assert.equal(pending.id,'live-ember');assert.equal(pending.effect,'scene');
    registerLiveThemes([liveThemeEntry({id:'ember',name:'Ember',description:'x',generation:'g1',theme:validateLiveTheme(manifest().theme),sceneSource:scene}),{id:'verdigris',name:'Impostor'},{id:'nope'}]);
    assert.equal(THEMES.length,builtIn+1,'only well-formed live ids join, and never over a built-in');
    const live=resolveTheme({theme:'live-ember'});assert.equal(live.name,'Ember');assert.equal(live.colors.ground,'#0b0610');assert.equal(live.feed,'left');assert.equal(live.sceneSource,scene);assert.equal(live.pending,undefined);
    assert.equal(resolveTheme({theme:'verdigris'}).name,'Verdigris');
    registerLiveThemes([]);assert.equal(THEMES.length,builtIn);assert.equal(resolveTheme({theme:'live-ember'}).pending,true);
  }finally{registerLiveThemes([]);}
});

test('a feature package can be only a theme, and its scene must be inside it',()=>{
  const value=validateFeatureManifest(manifest());assert.equal(value.theme.scene,'scene.js');assert.equal(value.panel,undefined);assert.equal(value.worker,undefined);
  assert.throws(()=>validateFeatureManifest({...manifest(),theme:undefined}),/worker, panel or theme/);
  assert.throws(()=>validateFeatureManifest(manifest({theme:{scene:'scene.js',colors:{...colors,ground:'#ffffff'}}})),/hard to read/);
});

test('enabling a theme package offers it at once; turning it off withdraws it; nothing runs in the app process',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'exomina-live-theme-'));let servers=[],manager;const events=[],approvals=[];
  const external=new ExternalMcpTools({approve:async()=>true,getSettings:()=>({externalMcpServers:servers}),launchApproved:config=>manager.verify(config),prepareCall:config=>manager.verify(config)});
  try{
    manager=await new FeaturePackages({root,approve:async request=>{approvals.push(request);return true;},getServers:()=>servers,saveServers:async value=>{servers=value;},external,changed:event=>events.push(event)}).init();
    assert.throws(()=>manager.prepare([files()[0]],'chat'),/inside the package/);
    assert.throws(()=>manager.prepare(files(manifest(),'x'.repeat(256*1024+1)),'chat'),/256 KiB/);
    const preview=manager.prepare(files(),'chat');assert.match(preview.warning,/background worker with a canvas/);assert.deepEqual(await manager.themes(),[],'a preview is not a theme yet');
    await manager.activate(preview.previewId,'chat');
    assert.match(approvals.at(-1).detail,/never what it said/);assert.deepEqual(servers,[],'a theme starts no worker process');
    const [theme]=await manager.themes();assert.equal(theme.id,'live-ember');assert.equal(theme.sceneSource,scene);assert.equal(theme.effect,'scene');assert.equal(theme.words.signature,'EMBER');
    assert.equal((await manager.view({content:false}))[0].theme,'live-ember');
    const revised=manager.prepare(files(manifest({version:'1.1.0'}),scene+'// revised'),'chat');await manager.activate(revised.previewId,'chat');
    const [next]=await manager.themes();assert.ok(next.sceneSource.endsWith('// revised'));assert.notEqual(next.generation,theme.generation);
    await manager.change('ember','rollback','chat');assert.equal((await manager.themes())[0].sceneSource,scene,'rollback restores the earlier scene');
    await manager.change('ember','disable','chat');assert.deepEqual(await manager.themes(),[]);
    await manager.change('ember','enable','chat');assert.equal((await manager.themes()).length,1);
    const reopened=await new FeaturePackages({root,approve:async()=>true,getServers:()=>[],saveServers:async()=>{},external}).init();assert.equal((await reopened.themes())[0].id,'live-ember','the theme is there after a restart');
    await manager.change('ember','remove','chat');assert.deepEqual(await manager.themes(),[]);
  }finally{await external.close();await rm(root,{recursive:true,force:true});}
});

test('a scene requests a native signal without supplying any of its content',()=>{
  for(const [choice,expected] of [['timetable',{type:'ready',signalLayout:'timetable'}],['exchange',{type:'ready',signalLayout:'exchange'}],['anything else',{type:'ready'}]]){
    const run=worker(`defineScene({signalLayout:${JSON.stringify(choice)},draw(){}});`);
    run.init();
    assert.deepEqual(run.posted,[expected]);
  }
});

// A stand-in for the worker global: just enough to run the wrapper around a scene.
function worker(code){
  const posted=[],canvas={width:0,height:0},calls=[];
  const ctx={canvas,setTransform:(...args)=>calls.push(['transform',...args])};
  canvas.getContext=()=>ctx;
  const self={postMessage:message=>posted.push(JSON.parse(JSON.stringify(message))),fetch(){},WebSocket(){},importScripts(){},XMLHttpRequest(){},navigator:{}};
  const sandbox={self,performance,setTimeout:()=>1,clearTimeout(){},Date,Math,Object,String,Error,Map,console,defineSceneCalls:calls};
  self.self=self;vm.createContext(sandbox);
  vm.runInContext(sceneWorkerSource(code).replace("'use strict';","'use strict';const {postMessage}=self;var fetch=self.fetch;"),sandbox);
  const send=data=>self.onmessage?.({data});
  return {posted,self,send,canvas,calls,init:(extra={})=>send({type:'init',canvas,size:{width:800,height:600,ratio:1.5},state:{mode:'idle',full:true,visible:true,reduced:false,colors},pulses:[],...extra})};
}

test('the scene wrapper draws, reports ready once, sizes the canvas and announces only new work',()=>{
  const run=worker("const seen=[];defineScene({setup(env){self.setupMode=env.mode;},pulse(p){seen.push(p.id);},draw(ctx,env){self.last={w:env.width,pulses:env.pulses.length,seen:[...seen],mode:env.mode,full:env.full};}});");
  run.init({pulses:[{id:'old',at:1000,kind:'tool',source:'chat',status:'done'}]});
  assert.deepEqual(run.posted,[{type:'ready'}]);assert.equal(run.canvas.width,1200);assert.equal(run.canvas.height,900);assert.equal(run.self.setupMode,'idle');
  assert.deepEqual(JSON.parse(JSON.stringify(run.self.last)),{w:800,pulses:1,seen:[],mode:'idle',full:true},'work already there when the scene starts is history, not news');
  run.send({type:'pulses',pulses:[{id:'old',at:1000,kind:'tool',source:'chat',status:'done'},{id:'new',at:2000,kind:'note',source:'research',status:'done'}]});
  assert.deepEqual([...run.self.last.seen],['new']);
  run.send({type:'pulses',pulses:[{id:'old',at:1000},{id:'new',at:2000}]});assert.deepEqual([...run.self.last.seen],['new'],'the same row is announced once');
  run.send({type:'state',state:{mode:'working'}});assert.equal(run.self.last.mode,'working');assert.equal(run.posted.length,1);
  for(const name of ['fetch','WebSocket','importScripts','XMLHttpRequest','navigator'])assert.equal(run.self[name],undefined,name+' is removed before the scene runs');
});

test('a scene that fails stops and says why; a script without a scene is refused',()=>{
  const broken=worker("defineScene({draw(){throw Error('no light');}});");broken.init();
  assert.deepEqual(broken.posted,[{type:'error',message:'no light'}]);broken.send({type:'state',state:{mode:'working'}});assert.equal(broken.posted.length,1,'a stopped scene stays stopped');
  const empty=worker('const nothing=1;');assert.equal(empty.posted[0].type,'error');assert.match(empty.posted[0].message,/defineScene/);
  assert.throws(()=>sceneWorkerSource(''),/256 KiB/);assert.throws(()=>sceneWorkerSource('x'.repeat(256*1024+1)),/256 KiB/);
});

test('Penumbra is dark without work, lit by it, and draws in every window and mode',async()=>{
  let scene;const source=await readFile(new URL('../src/scenes/penumbra.scene.js',import.meta.url),'utf8');
  vm.runInNewContext(source,{defineScene:value=>{scene=value;},Math,Float32Array,Uint8Array,Uint32Array,JSON,parseInt});
  const penumbra = THEMES.find(theme => theme.id === 'penumbra');
  if (THEME_PROFILE === 'beta') {
    assert.equal(penumbra, undefined);
    assert.equal(normalizeAppearance({theme:'penumbra'}).theme, 'verdigris');
    assert.equal(resolveTheme({theme:'penumbra'}).id, 'verdigris');
  } else {
    assert.equal(THEME_PROFILE, 'personal');
    assert.equal(penumbra.effect, 'scene');
    assert.equal(penumbra.scene, 'penumbra');
  }
  const sceneColors = penumbra ? penumbra.colors : colors;
  let rects=0;const gradient={addColorStop(){}},ctx=new Proxy({createRadialGradient:()=>gradient,createLinearGradient:()=>gradient,rect(){rects++;}},{get:(target,key)=>key in target?target[key]:()=>{},set:()=>true});
  const now=1_800_000_000_000,env=(extra={})=>({width:1920,height:1080,ratio:1,colors:sceneColors,mode:'idle',full:true,reduced:true,time:10,now,pointer:null,pulses:[],...extra});
  scene.draw(ctx,env());assert.ok(scene.points()>40000);assert.equal(scene.level(),0,'no work, no light');const dark=rects;assert.ok(dark>1000,'the body is still faintly there');
  const work=Array.from({length:12},(_,i)=>({id:'p'+i,at:now-i*20000,seen:now-i*20000,kind:i%3?'tool':'note',source:i%2?'research':'chat',status:i===5?'error':'done'}));
  scene.draw(ctx,env({mode:'working',pulses:work}));assert.ok(scene.level()>.9);
  scene.draw(ctx,env({pulses:work.map(pulse=>({...pulse,at:pulse.at-3600000,seen:pulse.seen-3600000}))}));assert.ok(scene.level()<.01,'an hour-old burst has faded');
  for(const extra of [{width:720,height:820},{full:false},{mode:'waiting'},{pointer:{x:500,y:400}},{reduced:false,time:11,pulses:[{id:'fresh',at:now-800,seen:now-800,kind:'note',source:'chat',status:'done'}]}])assert.doesNotThrow(()=>scene.draw(ctx,env(extra)));
});

test('a theme may choose how its Signal view is drawn', ()=>{
  const colors={ground:'#0b0610',ink:'#f4e9f0',accent:'#ff9d5c',leaf:'#9fd8a0',danger:'#ff8f8f',warn:'#f2c98f',info:'#9fc8ff',lilac:'#c8b4f5',warm:'#f0b592',shadow:'#000000'};
  assert.equal(validateLiveTheme({scene:'a.js',colors,signal:'avenue'}).signal,'avenue');
  assert.equal('signal' in validateLiveTheme({scene:'a.js',colors}),false,'an older package keeps its exact shape');
  for(const bad of ['street','',null,7,['avenue']])assert.throws(()=>validateLiveTheme({scene:'a.js',colors,signal:bad}));
  const base={id:'ember',name:'Ember',description:'x',generation:'g',sceneSource:'defineScene({draw(){}})'};
  assert.equal(liveThemeEntry({...base,theme:validateLiveTheme({scene:'a.js',colors,signal:'avenue'})}).signal,'avenue');
  assert.equal(liveThemeEntry({...base,theme:validateLiveTheme({scene:'a.js',colors})}).signal,'rings');
});

test('visor signal and optional chrome are validated and catalogued',async()=>{
 const theme={scene:'a.js',colors};
 const clean=validateLiveTheme({...theme,signal:'visor',chrome:'visor'});
 assert.equal(clean.signal,'visor');assert.equal(clean.chrome,'visor');
 assert.equal(validateLiveTheme(theme).chrome,'panels');
 assert.equal(validateLiveTheme({...theme,chrome:'panels'}).chrome,'panels');
 for(const chrome of ['',null,'glass',7,[]])assert.throws(()=>validateLiveTheme({...theme,chrome}));
 assert.equal(liveThemeEntry({id:'test',theme:clean}).chrome,'visor');
 const source=await readFile(new URL('../src/SceneTheme.jsx',import.meta.url),'utf8');
 assert.ok(source.includes("theme.signal==='visor'?'visor'"));
});

test('meter requires a video and strictly bounded instrument geometry',()=>{
  const rect={x:.1,y:.2,width:.5,height:.1}, video={file:'film.webm',poster:'still.png'};
  const base={...manifest().theme,signal:'meter',video,meter:{glass:rect,keys:rect}};
  const theme=validateLiveTheme(base);
  assert.deepEqual(theme.meter.keys,{...rect,count:6});
  assert.deepEqual(theme.video.position,{x:.5,y:.5});
  const entry=liveThemeEntry({theme});
  assert.deepEqual(entry.meter,theme.meter);
  assert.deepEqual(entry.video.position,theme.video.position);
  assert.deepEqual(validateLiveTheme({...base,meter:{glass:rect}}).meter,{glass:rect});
  for(const change of [{signal:'visor'},{meter:undefined},{video:undefined},{meter:{glass:rect,extra:1}},
    ...[{width:0},{height:-1},{x:-.1},{width:.99},{x:'0'},{height:NaN},{z:1}].map(bad=>({meter:{glass:{...rect,...bad}}})),
    ...[0,9,1.5,'6'].map(count=>({meter:{glass:rect,keys:{...rect,count}}})),
    ...[{x:1.1,y:0},{x:0,y:-1},{x:'1',y:0},{x:0},{x:0,y:0,z:0}].map(position=>({video:{...video,position}}))])
    assert.throws(()=>validateLiveTheme({...base,...change}),/meter|position/i);
  assert.deepEqual(validateLiveTheme({...base,video:{...video,position:{x:0,y:1}}}).video.position,{x:0,y:1});
});

test('meridian accepts meridian signal, meridian chrome and bounded console glass geometry',async()=>{
  const rect={x:.27,y:.55,width:.46,height:.21}, video={file:'meridian.webm',poster:'meridian.webp'};
  const base={...manifest().theme,signal:'meridian',chrome:'meridian',video,meter:{glass:rect}};
  const clean=validateLiveTheme(base);
  assert.equal(clean.signal,'meridian');
  assert.equal(clean.chrome,'meridian');
  assert.deepEqual(clean.meter,{glass:rect});
  assert.equal(liveThemeEntry({id:'meridian',theme:clean}).chrome,'meridian');
  assert.throws(()=>validateLiveTheme({...base,video:undefined}),/meter/i);
  assert.throws(()=>validateLiveTheme({...base,meter:undefined}),/meter/i);
  const sceneSrc=await readFile(new URL('../src/SceneTheme.jsx',import.meta.url),'utf8');
  assert.ok(sceneSrc.includes("theme.signal==='meridian'"));
  assert.ok(sceneSrc.includes("theme.chrome==='meridian'"));
  const appSrc=await readFile(new URL('../src/appearance.js',import.meta.url),'utf8');
  assert.ok(appSrc.includes("theme.chrome==='meridian'"));
});
test('meridian accepts a bounded writing-instrument keyboard with its own local key sprite',()=>{
  const rect={x:.27,y:.55,width:.46,height:.21}, video={file:'meridian.webm',poster:'meridian.webp'};
  const keyboard={input:{x:.27,y:.81,width:.45,height:.046},lens:{x:.27,y:.92,width:.007,height:.008},
    locks:{CapsLock:{x:.3,y:.92,width:.004,height:.006}},sprite:'keys.webp',spriteSize:[512,396],frameSize:[2560,1440],
    keys:[['KeyQ',2,2,39,32,926,1272],['Space',43,2,200,36,1100,1380]]};
  const base={...manifest().theme,signal:'meridian',chrome:'meridian',video,meter:{glass:rect,keyboard}};
  const clean=validateLiveTheme(base);
  assert.deepEqual(clean.meter.keyboard.keys,keyboard.keys);
  assert.deepEqual(Object.keys(clean.meter.keyboard.locks),['CapsLock']);
  assert.equal(clean.meter.keyboard.sprite,'keys.webp','the validated manifest keeps the package path');
  const entry=liveThemeEntry({id:'meridian',generation:'01234567-89ab-cdef-0123-456789abcdef',theme:clean});
  assert.equal(entry.meter.keyboard.sprite,'exomina-feature://tmeridian/01234567-89ab-cdef-0123-456789abcdef/keys.webp');
  const bad=[
    {sprite:'../keys.webp'},{sprite:'https://x/keys.webp'},{sprite:'keys.svg'},{sprite:'meridian.webp'},
    {spriteSize:[512]},{spriteSize:[0,396]},{frameSize:[2560,1440.5]},
    {keys:[]},{keys:Array.from({length:161},(_,i)=>['Key'+i,0,0,1,1,0,0])},
    {keys:[['KeyQ',2,2,39,32,926,1272],['KeyQ',50,2,39,32,960,1272]]},
    {keys:[['keyq',2,2,39,32,926,1272]]},{keys:[['KeyQ',500,2,39,32,926,1272]]},{keys:[['KeyQ',2,2,39,32,2550,1272]]},
    {keys:[['KeyQ',2,2,0,32,926,1272]]},{keys:[['KeyQ',-1,2,39,32,926,1272]]},{keys:[['KeyQ',2,2,39,32,926]]},
    {locks:{Hyper:rect}},{input:undefined},{extra:1},{lens:{...rect,width:0}}];
  for(const change of bad)
    assert.throws(()=>validateLiveTheme({...base,meter:{glass:rect,keyboard:{...keyboard,...change}}}),/keyboard|meter rectangle/i,JSON.stringify(change).slice(0,80));
  assert.throws(()=>validateLiveTheme({...base,signal:'meter',chrome:undefined}),/meter/i,'only Meridian draws a keyboard');
});
