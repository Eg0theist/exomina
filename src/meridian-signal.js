import {projectRect} from './scene-video.js';

export const GORNERGRAT_LON=7.7833;
export const GORNERGRAT_AZ=205;
const ORBIT_ANGLES=[-128,-56,-158,-22,-92];

/** Physical basalt-desk Command Deck bounds in standard 16:9 film fractions.
 *  Rests cleanly in front of Console_Plinth (x=0.247..0.753, y1=0.918; inlay y=0.882..0.887),
 *  centered between the optical prism (x1=0.191) and brass rotary dial (x0=0.839). */
export const MERIDIAN_KEYDECK_RECT={x:0.214,y:0.912,width:0.572,height:0.084};

/** Sculpted low-profile mechanical observatory keycap row (14 tactile caps). */
export const MERIDIAN_DECK_KEYS=[
  {id:'fn',label:'CMD',w:1.25,kind:'mod'},
  {id:'k1',label:'',w:1,kind:'alpha'},
  {id:'k2',label:'',w:1,kind:'alpha'},
  {id:'k3',label:'',w:1,kind:'alpha'},
  {id:'k4',label:'',w:1,kind:'alpha',home:true},
  {id:'k5',label:'',w:1,kind:'alpha'},
  {id:'spc',label:'',w:3.6,kind:'space'},
  {id:'k6',label:'',w:1,kind:'alpha'},
  {id:'k7',label:'',w:1,kind:'alpha',home:true},
  {id:'k8',label:'',w:1,kind:'alpha'},
  {id:'k9',label:'',w:1,kind:'alpha'},
  {id:'k0',label:'',w:1,kind:'alpha'},
  {id:'bs',label:'⌫',w:1.2,kind:'back'},
  {id:'tx',label:'TX ↵',w:1.65,kind:'transmit'}
];

const KEY_CODE_MAP={
  ShiftLeft:'fn',ShiftRight:'fn',ControlLeft:'fn',ControlRight:'fn',AltLeft:'fn',AltRight:'fn',MetaLeft:'fn',MetaRight:'fn',Tab:'fn',CapsLock:'fn',Escape:'fn',
  Space:'spc',
  Backspace:'bs',Delete:'bs',
  Enter:'tx',NumpadEnter:'tx',
  KeyQ:'k1',KeyA:'k1',KeyZ:'k1',Digit1:'k1',Backquote:'k1',
  KeyW:'k2',KeyS:'k2',KeyX:'k2',Digit2:'k2',
  KeyE:'k3',KeyD:'k3',KeyC:'k3',Digit3:'k3',
  KeyR:'k4',KeyF:'k4',KeyV:'k4',Digit4:'k4',
  KeyT:'k5',KeyG:'k5',KeyB:'k5',Digit5:'k5',
  KeyY:'k6',KeyH:'k6',KeyN:'k6',Digit6:'k6',
  KeyU:'k7',KeyJ:'k7',KeyM:'k7',Digit7:'k7',
  KeyI:'k8',KeyK:'k8',Comma:'k8',Digit8:'k8',
  KeyO:'k9',KeyL:'k9',Period:'k9',Digit9:'k9',
  KeyP:'k0',Semicolon:'k0',Slash:'k0',Digit0:'k0',Minus:'k0',Equal:'k0',BracketLeft:'k0',BracketRight:'k0',Quote:'k0',Backslash:'k0'
};
const ALPHA_IDS=['k1','k2','k3','k4','k5','k6','k7','k8','k9','k0'];

/** Map a keyboard event to one of the 14 sculpted keycaps on the Meridian Command Deck. */
export function mapKeyToDeckCap(event){
  if(!event)return null;
  const code=String(event.code||'');
  if(KEY_CODE_MAP[code])return KEY_CODE_MAP[code];
  const key=String(event.key||'');
  if(key===' ')return 'spc';
  if(key==='Enter')return 'tx';
  if(key==='Backspace'||key==='Delete')return 'bs';
  if(key==='Shift'||key==='Control'||key==='Alt'||key==='Meta'||key==='Tab')return 'fn';
  if(key.length===1){
    const idx=key.toUpperCase().charCodeAt(0)%ALPHA_IDS.length;
    return ALPHA_IDS[idx];
  }
  return null;
}

export function meridianBayGeometry(geometry,meter,win={width:typeof innerWidth==='number'?innerWidth:1920,height:typeof innerHeight==='number'?innerHeight:1080}){
  if(!geometry||!meter?.glass)return null;
  const {frame,viewport}=geometry,bay=projectRect(frame,meter.glass);
  const detached=bay.width<480||bay.height<130||bay.left<Math.max(0,viewport.left)||bay.top<Math.max(0,viewport.top)||
    bay.left+bay.width>Math.min(win.width,viewport.right)||bay.top+bay.height>Math.min(win.height,viewport.bottom);
  return {bay,viewport,detached};
}

/** Command Deck rendered into the Meridian 2.1 film, as fractions of its front face. The scene build
 *  exports these; the face is parallel to the camera sensor, so every part projects to an exact
 *  rectangle. A theme declares the face as meter.keys. Films without it keep the drawn deck. */
export const MERIDIAN_RENDERED_DECK={
  window:{x:0.05562,y:0.13096,width:0.88875,height:0.46146},
  led:{x:0.11062,y:0.7747,width:0.00873,height:0.08284},
  keyY:0.71674,keyHeight:0.20108,
  keys:[
    {id:'fn',x:0.14056,width:0.047},{id:'k1',x:0.19167,width:0.0376},{id:'k2',x:0.23337,width:0.0376},
    {id:'k3',x:0.27508,width:0.0376},{id:'k4',x:0.31678,width:0.0376},{id:'k5',x:0.35849,width:0.0376},
    {id:'spc',x:0.40019,width:0.13535},{id:'k6',x:0.53965,width:0.0376},{id:'k7',x:0.58136,width:0.0376},
    {id:'k8',x:0.62306,width:0.0376},{id:'k9',x:0.66477,width:0.0376},{id:'k0',x:0.70647,width:0.0376},
    {id:'bs',x:0.74818,width:0.04512},{id:'tx',x:0.7974,width:0.06204}
  ]
};
const tenth=value=>Math.round(value*10)/10;

/** Largest input type (px) the rendered deck window holds. A one-line window (2.1-2.3 films) keeps
 *  13-17px. A window tall enough for several lines (2.4 film) fits two full lines, up to 20px.
 *  The user's text size applies below this limit (meridian-signal.css). */
export function meridianDeckType(height){
  if(height<56)return tenth(Math.min(17,Math.max(13,height*0.3)));
  return tenth(Math.min(20,Math.max(13,(height-10)/(2*1.32))));
}

/** Overlay geometry for the rendered deck: the live composer inside its sapphire window, and key
 *  and lens lamps over their rendered parts. Null when the face is cropped or too small to type in. */
function renderedKeydeck(geometry,faceRect,base,win){
  const face=projectRect(geometry.frame,faceRect),{viewport}=base;
  const inside=face.left>=Math.max(0,viewport.left)-1&&face.top>=Math.max(0,viewport.top)-1&&
    face.left+face.width<=Math.min(win.width,viewport.right)+1&&face.top+face.height<=Math.min(win.height,viewport.bottom)+1;
  const part=r=>({left:r.x*face.width,top:r.y*face.height,width:r.width*face.width,height:r.height*face.height});
  const glass=part(MERIDIAN_RENDERED_DECK.window);
  if(!inside||glass.width<360||glass.height<26)return null;
  // A 2px inset keeps the live text clear of the brass rail around the window.
  const input={left:Math.round(face.left+glass.left+2),top:Math.round(face.top+glass.top+2),
    width:Math.round(glass.width-4),height:Math.round(glass.height-4)};
  input.bottom=Math.max(0,Math.round(win.height-(input.top+input.height)));
  const local=r=>({left:tenth(r.left),top:tenth(r.top),width:tenth(r.width),height:tenth(r.height)});
  const {keyY,keyHeight}=MERIDIAN_RENDERED_DECK;
  return {
    rendered:true,
    left:tenth(face.left),top:tenth(face.top),width:tenth(face.width),height:tenth(face.height),
    input,
    type:meridianDeckType(input.height),
    keys:MERIDIAN_RENDERED_DECK.keys.map(key=>({id:key.id,...local(part({x:key.x,y:keyY,width:key.width,height:keyHeight}))})),
    led:local(part(MERIDIAN_RENDERED_DECK.led))
  };
}

/** Writing instrument (Meridian 2.2 film): a full keyboard rendered into the desk with a sapphire readout
 *  bar behind it. The theme declares the readout window, the status and lock lenses, and for every key
 *  where its press sprite (cut from the film's own pressed-key renders) sits in the standard frame, in
 *  film pixels. Everything scales with the film. Null when the instrument is cropped or too small. */
function keyboardKeydeck(geometry,kb,base,win){
  const {frame}=geometry,{viewport}=base;
  const sx=frame.width/kb.frameSize[0],sy=frame.height/kb.frameSize[1];
  const glass=projectRect(frame,kb.input);
  const keys=kb.keys.map(([code,ax,ay,w,h,fx,fy])=>({code,left:frame.left+fx*sx,top:frame.top+fy*sy,width:w*sx,height:h*sy,sx:ax*sx,sy:ay*sy}));
  const lens=kb.lens?projectRect(frame,kb.lens):null;
  const locks=Object.entries(kb.locks||{}).map(([name,r])=>({name,...projectRect(frame,r)}));
  const parts=[glass,...keys,...(lens?[lens]:[]),...locks];
  const left=Math.min(...parts.map(p=>p.left)),top=Math.min(...parts.map(p=>p.top));
  const right=Math.max(...parts.map(p=>p.left+p.width)),bottom=Math.max(...parts.map(p=>p.top+p.height));
  const inside=left>=Math.max(0,viewport.left)-1&&top>=Math.max(0,viewport.top)-1&&
    right<=Math.min(win.width,viewport.right)+1&&bottom<=Math.min(win.height,viewport.bottom)+1;
  if(!inside||glass.width<360||glass.height<26)return null;
  // A 2px inset keeps the live text clear of the brass rail around the readout window.
  const input={left:Math.round(glass.left+2),top:Math.round(glass.top+2),width:Math.round(glass.width-4),height:Math.round(glass.height-4)};
  input.bottom=Math.max(0,Math.round(win.height-(input.top+input.height)));
  const local=r=>({left:tenth(r.left-left),top:tenth(r.top-top),width:tenth(r.width),height:tenth(r.height)});
  return {
    rendered:true,keyboard:true,
    left:tenth(left),top:tenth(top),width:tenth(right-left),height:tenth(bottom-top),
    input,
    type:meridianDeckType(input.height),
    sprite:{url:kb.sprite,width:tenth(kb.spriteSize[0]*sx),height:tenth(kb.spriteSize[1]*sy)},
    keys:keys.map(key=>({code:key.code,...local(key),sx:tenth(key.sx),sy:tenth(key.sy)})),
    lens:lens?local(lens):null,
    locks:locks.map(lock=>({name:lock.name,...local(lock)}))
  };
}

/** Project the physical basalt-desk Command Deck below the plinth, aligned across all aspect ratios. */
export function meridianKeydeckGeometry(geometry,meter,win={width:typeof innerWidth==='number'?innerWidth:1920,height:typeof innerHeight==='number'?innerHeight:1080}){
  const base=meridianBayGeometry(geometry,meter,win);
  if(!base||base.detached)return null;
  if(meter.keyboard)return keyboardKeydeck(geometry,meter.keyboard,base,win);
  if(meter.keys)return renderedKeydeck(geometry,meter.keys,base,win);
  const raw=projectRect(geometry.frame,MERIDIAN_KEYDECK_RECT);
  const minTop=base.bay.top+base.bay.height+16;
  const maxBottom=Math.min(win.height,base.viewport.bottom)-3;
  const height=Math.max(60,Math.min(88,raw.height));
  let top=Math.max(minTop,raw.top);
  if(top+height>maxBottom)top=Math.max(minTop,maxBottom-height);
  const availH=Math.max(0,maxBottom-top);
  if(availH<56||raw.width<420)return null;
  const finalH=Math.min(height,availH);
  const left=Math.max(base.viewport.left+12,raw.left);
  const right=Math.min(Math.min(win.width,base.viewport.right)-12,raw.left+raw.width);
  const width=right-left;
  if(width<420)return null;

  // Perspective-matched inset for the recessed sapphire input trough and keycap row
  const insetX=Math.round(Math.max(26,Math.min(46,width*0.038)));
  const topPad=Math.round(Math.max(5,Math.min(7,finalH*0.08)));
  const keyBandH=Math.round(Math.max(19,Math.min(27,finalH*0.305)));
  const gapY=Math.round(Math.max(4,Math.min(6,finalH*0.068)));
  const botPad=Math.round(Math.max(4,Math.min(6,finalH*0.068)));
  const inputHeight=Math.max(30,Math.round(finalH-topPad-keyBandH-gapY-botPad));
  const inputLeft=Math.round(left+insetX);
  const inputWidth=Math.round(width-insetX*2);
  const inputTop=Math.round(top+topPad);
  const inputBottom=Math.max(20,Math.round(win.height-(inputTop+inputHeight)));

  return {
    left:Math.round(left*10)/10,
    top:Math.round(top*10)/10,
    width:Math.round(width*10)/10,
    height:Math.round(finalH*10)/10,
    insetX,
    topPad,
    keyBandH,
    gapY,
    botPad,
    input:{left:inputLeft,top:inputTop,width:inputWidth,height:inputHeight,bottom:inputBottom}
  };
}

/** Largest display type (px) the glass holds while still showing about 14 lines: 4.2% of the glass
 *  height, 12.5-22px. The user's text size applies below this limit (meridian-signal.css), so a large
 *  glass reads at the same size as the rest of the app instead of a fixed small size. */
export function meridianBayType(height){
  return Math.round(Math.min(22,Math.max(12.5,height*0.042))*10)/10;
}

/** Local Sidereal Time at Gornergrat Observatory (45°59'N, 7°47'E) from a Unix timestamp (ms). */
export function gornergratSidereal(nowMs){
  const ms=Number.isFinite(nowMs)?nowMs:Date.now();
  const jd=ms/86400000+2440587.5;
  const d=jd-2451545.0;
  let gmst=(18.697374558+24.06570982441908*d)%24;
  if(gmst<0)gmst+=24;
  let lst=(gmst+GORNERGRAT_LON/15)%24;
  if(lst<0)lst+=24;
  const h=Math.floor(lst),m=Math.floor((lst-h)*60),s=Math.floor(((lst-h)*60-m)*60);
  const pad=n=>String(n).padStart(2,'0');
  return {hours:lst,deg:lst*15,text:`${pad(h)}:${pad(m)}:${pad(s)}`};
}

/** Deterministic polar placement for channels on the Celestial Transit Scope. */
export function meridianOrbitLayout(channels,lanes){
  return (channels||[]).map((ch,idx)=>{
    const slot=lanes?.get?.(ch.line.id)??idx;
    const angleDeg=ORBIT_ANGLES[slot%ORBIT_ANGLES.length];
    const isRnd=ch.line.kind==='research';
    const radius=ch.status==='Needs input'?31:ch.status==='Active'?(isRnd?39:45):ch.status==='Failed'?56:65;
    const rad=angleDeg*Math.PI/180;
    const cx=110,cy=102;
    const x=Math.round((cx+Math.cos(rad)*radius)*10)/10;
    const y=Math.round((cy+Math.sin(rad)*radius)*10)/10;
    // Place index cleanly beyond the ±9px lock bracket (diagonal 12.7px); outer-ring nodes label inward to clear r=82.
    const labelR=radius>=60?radius-17:radius+18.5;
    const lx=Math.round((cx+Math.cos(rad)*labelR)*10)/10;
    const ly=Math.round((cy+Math.sin(rad)*labelR)*10)/10;
    const bearing=((Math.round(GORNERGRAT_AZ+angleDeg+90)%360)+360)%360;
    return {ch,idx,x,y,lx,ly,radius,angleDeg,bearing,isRnd};
  });
}
