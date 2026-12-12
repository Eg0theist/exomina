// Live themes: a palette, a few words and one drawing script, delivered as a
// feature package and switched on without restarting. The script runs in a
// background worker that owns a canvas and nothing else. It is given counts,
// times and colours, never the text of any work.
import {paletteContrastReport} from './palette-contrast.mjs';

export const LIVE_THEME_PATTERN=/^live-[a-z][a-z0-9_-]{0,29}$/;
export const LIVE_THEME_ANCHORS=['ground','ink','accent','leaf','danger','warn','info','lilac','warm','shadow'];
export const SCENE_LIMIT=256*1024;
export const THEME_VIDEO_LIMIT=96*1024*1024;
const mediaFile=(value,extensions)=>typeof value==='string'&&value.length<=180&&value.split('/').every(part=>/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part)&&!/[. ]$/.test(part)&&!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))&&extensions.test(value);
const WORDS={signature:48,strap:90,heading:90,working:40,idle:40,waiting:40};
// How the Signal view draws the hour of work. Rings wrap a form at the centre of the scene. Avenue suits a
// scene that looks down a street: the scene keeps its vanishing point 63% across and half way down (centred
// and 36% down in a window taller than wide), and work recedes toward it along lanes on the ground.
export const LIVE_THEME_SIGNALS=['rings','avenue','visor','meter','meridian'];
export const KEYBOARD_LOCKS=['NumLock','CapsLock','ScrollLock'];
export const KEYBOARD_KEY_LIMIT=160;
const label=value=>typeof value==='string'&&!/[\p{Cc}\p{Cf}]/u.test(value);
// Shown while a chosen live theme has not been read yet, or after it was removed.
export const LIVE_THEME_PENDING={name:'Live theme',scheme:'dark',effect:'scene',live:true,pending:true,description:'This live theme is not available right now.',
  colors:{ground:'#070a12',ink:'#e9eef7',accent:'#9fc3ff',leaf:'#9fd8cf',danger:'#ff9d9d',warn:'#f2c98f',info:'#9fd0ff',lilac:'#bdb7f2',warm:'#e6b99a',shadow:'#000000'}};

/** The `theme` section of a feature manifest, strictly checked. */
export function validateLiveTheme(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['scene','colors','feed','signal','chrome','words','video','meter'].includes(key)))throw Error('A theme has scene, colors and optionally feed, signal, chrome, words, video and meter.');
  if(typeof value.scene!=='string'||!/\.js$/.test(value.scene)||value.scene.length>180)throw Error('A theme scene must be a local .js file.');
  const colors=value.colors;
  if(!colors||typeof colors!=='object'||Array.isArray(colors)||Object.keys(colors).length!==LIVE_THEME_ANCHORS.length||LIVE_THEME_ANCHORS.some(name=>typeof colors[name]!=='string'||!/^#[0-9a-f]{6}$/.test(colors[name])))throw Error('A theme needs these colours as lowercase #rrggbb: '+LIVE_THEME_ANCHORS.join(', ')+'.');
  const palette=Object.fromEntries(LIVE_THEME_ANCHORS.map(name=>[name,colors[name]]));
  if(!paletteContrastReport({scheme:'dark',colors:palette}).passed)throw Error('These theme colours leave some text or buttons hard to read. Live themes are dark: use a dark ground and a light ink with clearer accents.');
  if(value.feed!==undefined&&!['left','right'].includes(value.feed))throw Error('A theme places the work feed left or right.');
  if(value.signal!==undefined&&!LIVE_THEME_SIGNALS.includes(value.signal))throw Error('A theme draws its Signal view as one of: '+LIVE_THEME_SIGNALS.join(', ')+'.');
  if(value.chrome!==undefined&&!['panels','visor','meridian'].includes(value.chrome))throw Error('A theme chrome must be panels, visor or meridian.');
  const words={};
  if(value.words!==undefined){
    if(!value.words||typeof value.words!=='object'||Array.isArray(value.words))throw Error('Theme words must be short single-line labels.');
    for(const [key,text] of Object.entries(value.words)){if(!(key in WORDS)||!label(text)||!text.trim()||text.length>WORDS[key])throw Error('Theme words must be short single-line labels: '+Object.keys(WORDS).join(', ')+'.');words[key]=text.trim();}
  }
  const hasFields=(object,names)=>object&&typeof object==='object'&&!Array.isArray(object)&&Object.keys(object).every(key=>names.includes(key));
  const fraction=n=>Number.isFinite(n)&&n>=0&&n<=1;
  const position=p=>fraction(p.x)&&fraction(p.y);
  const rect=(r,keys=false)=>{
    const fields=['x','y','width','height',...(keys?['count']:[])];
    if(!hasFields(r,fields)||!position(r)||!fraction(r.width)||!fraction(r.height)||!r.width||!r.height||r.x+r.width>1||r.y+r.height>1)
      throw Error('A meter rectangle must have positive dimensions and fit inside the video frame.');
    if(keys&&r.count!==undefined&&(!Number.isInteger(r.count)||r.count<1||r.count>8))throw Error('Meter keys count must be an integer from 1 to 8.');
    return {...r,...(keys?{count:r.count??6}:{})};
  };
  // Meridian's writing instrument: the readout window that carries the live composer, the status and lock
  // lenses, and for each key where its press sprite (cut from the film's own pressed-key renders) sits.
  const keyboard=k=>{
    const fail=()=>{throw Error('A Meridian keyboard needs a readout window, a local key sprite and bounded key positions.');};
    if(!hasFields(k,['input','lens','locks','sprite','spriteSize','frameSize','keys'])||!k.input||!mediaFile(k.sprite,/\.(?:png|webp)$/))fail();
    const locks={};
    if(k.locks!==undefined){
      if(!hasFields(k.locks,KEYBOARD_LOCKS))fail();
      for(const name of KEYBOARD_LOCKS)if(k.locks[name]!==undefined)locks[name]=rect(k.locks[name]);
    }
    const pair=(p,max)=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isInteger(n)&&n>=1&&n<=max);
    if(!pair(k.spriteSize,4096)||!pair(k.frameSize,8192)||!Array.isArray(k.keys)||!k.keys.length||k.keys.length>KEYBOARD_KEY_LIMIT)fail();
    const [sw,sh]=k.spriteSize,[fw,fh]=k.frameSize,seen=new Set();
    const keys=k.keys.map(entry=>{
      if(!Array.isArray(entry)||entry.length!==7)fail();
      const [code,sx,sy,w,h,fx,fy]=entry;
      if(typeof code!=='string'||!/^[A-Z][A-Za-z0-9]{1,23}$/.test(code)||seen.has(code))fail();
      if(![sx,sy,fx,fy].every(n=>Number.isInteger(n)&&n>=0)||![w,h].every(n=>Number.isInteger(n)&&n>=1&&n<=1024))fail();
      if(sx+w>sw||sy+h>sh||fx+w>fw||fy+h>fh)fail();
      seen.add(code);
      return [code,sx,sy,w,h,fx,fy];
    });
    return {input:rect(k.input),...(k.lens!==undefined?{lens:rect(k.lens)}:{}),locks,sprite:k.sprite,spriteSize:[sw,sh],frameSize:[fw,fh],keys};
  };
  let meter;
  if(value.signal==='meter'||value.signal==='meridian'){
    if(!value.video)throw Error('The meter Signal requires video.');
    if(!hasFields(value.meter,value.signal==='meridian'?['glass','keys','keyboard']:['glass','keys']))throw Error('The meter Signal requires a meter with glass and optional keys.');
    meter={glass:rect(value.meter.glass),...(value.meter.keys!==undefined?{keys:rect(value.meter.keys,true)}:{}),
      ...(value.meter.keyboard!==undefined?{keyboard:keyboard(value.meter.keyboard)}:{})};
  }else if(value.meter!==undefined)throw Error('Only the meter Signal accepts meter geometry.');
  let video;
  if(value.video!==undefined){
    const v=value.video;
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(key=>!['file','poster','position','wide'].includes(key))||!mediaFile(v.file,/\.(?:mp4|webm)$/)||!mediaFile(v.poster,/\.(?:png|jpg|jpeg|webp)$/))throw Error('Theme video needs a local .mp4 or .webm file and a local poster image for reduced motion.');
    if(v.position!==undefined&&(!hasFields(v.position,['x','y'])||!position(v.position)))throw Error('Video position needs x and y between 0 and 1.');
    // The same shot continued to the left and right at the same height, for windows much wider than the film.
    if(v.wide!==undefined){
      if(!v.position&&!meter)throw Error('A wide film needs a video position, so both films stay registered.');
      if(!hasFields(v.wide,['file','poster'])||!mediaFile(v.wide.file,/.(?:mp4|webm)$/)||!mediaFile(v.wide.poster,/.(?:png|jpg|jpeg|webp)$/)||v.wide.file===v.file||v.wide.poster===v.poster)throw Error('A wide film needs its own local .mp4 or .webm file and poster image.');
    }
    video={file:v.file,poster:v.poster,...(v.position||meter?{position:v.position?{...v.position}:{x:.5,y:.5}}:{}),...(v.wide?{wide:{file:v.wide.file,poster:v.wide.poster}}:{})};
  }
  if(meter?.keyboard&&[...themeFilms(video),...themePosters(video)].includes(meter.keyboard.sprite))throw Error('A Meridian keyboard needs its own key sprite file.');
  return {scene:value.scene,colors:palette,feed:value.feed||'right',chrome:value.chrome||'panels',...(value.signal?{signal:value.signal}:{}),words,...(meter?{meter}:{}),...(video?{video}:{})};
}

/** The catalog entry for an enabled theme package. */
export function liveThemeEntry({id,name,description,generation,theme,sceneSource}){
  const url=file=>`exomina-feature://t${id}/${generation}/${file.split('/').map(encodeURIComponent).join('/')}`;
  const meter=theme.meter?.keyboard?{...theme.meter,keyboard:{...theme.meter.keyboard,sprite:url(theme.meter.keyboard.sprite)}}:theme.meter;
  return {id:'live-'+id,name,description,scheme:'dark',effect:'scene',live:true,generation,colors:{...theme.colors},feed:theme.feed,signal:theme.signal||'rings',chrome:theme.chrome||'panels',words:{...theme.words},sceneSource,...(meter?{meter}:{}),...(theme.video?{video:{src:url(theme.video.file),poster:url(theme.video.poster),...(theme.video.position?{position:theme.video.position}:{}),...(theme.video.wide?{wide:{src:url(theme.video.wide.file),poster:url(theme.video.wide.poster)}}:{})}}:{})};
}

// The worker around a scene. A scene calls defineScene({setup?(env),draw(ctx,env),pulse?(pulse,env)}).
// env: width, height, ratio, colors, mode ('idle'|'working'|'waiting'), tasks (how many run at once), full (the bare full-window view), reduced,
// time (animation seconds), now (ms), pointer ({x,y}|null) and pulses, the last
// hour of visible work as [{id,at,seen,kind,source,status,live}] without any text. A finished task arrives as kind 'done'.
const HARNESS_HEAD=`'use strict';
(()=>{const names=['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','indexedDB','caches','BroadcastChannel','WebTransport','Worker','SharedWorker','WebSocketStream','navigator'];
for(const name of names){for(let target=self;target;target=Object.getPrototypeOf(target)){try{if(Object.prototype.hasOwnProperty.call(target,name))Object.defineProperty(target,name,{value:undefined,writable:false,configurable:false});}catch{}}}})();
let __scene=null;const defineScene=value=>{__scene=value;};
`;
const HARNESS_TAIL=`
;(()=>{
const post=self.postMessage.bind(self),scene=__scene;let ctx=null,timer=0,last=0,dead=false,ready=false,known=null;
const env={width:1,height:1,ratio:1,colors:{},mode:'idle',tasks:0,full:false,reduced:false,visible:true,time:0,now:Date.now(),pointer:null,pulses:[]};
const fail=error=>{dead=true;clearTimeout(timer);post({type:'error',message:String(error&&error.message||error).slice(0,300)});};
if(!scene||typeof scene.draw!=='function'){fail('The scene did not call defineScene({draw}).');return;}
function draw(){if(dead||!ctx)return;env.now=Date.now();try{ctx.setTransform(env.ratio,0,0,env.ratio,0,0);scene.draw(ctx,env);if(!ready){ready=true;const layout=scene.signalLayout;post(['timetable','exchange'].includes(layout)?{type:'ready',signalLayout:layout}:{type:'ready'});}}catch(error){fail(error);}}
function tick(){timer=0;if(dead||!env.visible)return;const now=performance.now();if(!env.reduced)env.time+=Math.min((now-last)/1000,.2);last=now;draw();timer=setTimeout(tick,env.reduced?20000:env.mode==='working'?33:50);}
function wake(){if(dead)return;clearTimeout(timer);timer=0;last=performance.now();if(env.visible)tick();}
self.onmessage=event=>{const data=event.data||{};if(dead)return;try{
  if(data.type==='init'){ctx=data.canvas.getContext('2d',{alpha:true});if(!ctx)throw Error('No drawing surface.');}
  if(data.size&&ctx){env.width=data.size.width;env.height=data.size.height;env.ratio=data.size.ratio;const w=Math.round(env.width*env.ratio),h=Math.round(env.height*env.ratio);if(ctx.canvas.width!==w||ctx.canvas.height!==h){ctx.canvas.width=w;ctx.canvas.height=h;}}
  if(data.state)Object.assign(env,data.state);
  if('pointer' in data)env.pointer=data.pointer;
  if(data.pulses){const first=known===null,seen=known||new Map(),next=new Map(),now=Date.now();
    env.pulses=data.pulses.map(item=>{const pulse={...item,seen:seen.get(item.id)||(first?item.at:now)};next.set(item.id,pulse.seen);if(!first&&!seen.has(item.id)&&scene.pulse)scene.pulse(pulse,env);return pulse;});known=next;}
  if(data.type==='init'&&scene.setup)scene.setup(env);
  if(data.type!=='pointer'||env.reduced)wake();
}catch(error){fail(error);}};
})();
`;
export function sceneWorkerSource(code){
  if(typeof code!=='string'||!code.trim()||code.length>SCENE_LIMIT)throw Error('A theme scene must be text within 256 KiB.');
  return HARNESS_HEAD+code+HARNESS_TAIL;
}

/** Every file a theme video declares: [films], [posters]. */
export const themeFilms=video=>video?[video.file,video.wide?.file].filter(Boolean):[];
export const themePosters=video=>video?[video.poster,video.wide?.poster].filter(Boolean):[];
/** Still images a theme declares besides its posters: Meridian's key sprite. */
export const themeImages=theme=>theme?.meter?.keyboard?[theme.meter.keyboard.sprite]:[];

/** Size-only admission shared by directory and parsed package checks. */
export function validateThemePackageSizes(files,video){
  const films=themeFilms(video),declared=films.some(name=>files.some(f=>f.name===name));
  let total=0;
  for(const f of files){const size=f.size??f.data.length;total+=size;if(size>(films.includes(f.name)?THEME_VIDEO_LIMIT:8*1024*1024))throw Error('Only declared theme video may exceed 8 MiB (up to 96 MiB).');}
  if(total>(declared?112:32)*1024*1024)throw Error('Feature package exceeds its total size limit.');
}
