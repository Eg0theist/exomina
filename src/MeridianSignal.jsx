import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowUpRight,Bot,Brain,FilePen,FileText,Flag,Globe2,Image,MessageSquareText,Monitor,Orbit,Search,Sparkles,Terminal,Wrench} from 'lucide-react';
import {GORNERGRAT_AZ,MERIDIAN_DECK_KEYS,gornergratSidereal,mapKeyToDeckCap,meridianBayGeometry,meridianBayType,meridianKeydeckGeometry,meridianOrbitLayout} from './meridian-signal.js';
export {gornergratSidereal,meridianBayGeometry,meridianBayType,meridianOrbitLayout};
import {meterElapsed,meterView} from './meter-signal.js';
import {createKeyPresses,showsKeystrokes} from './meridian-keys.js';
import {laneDigest,laneIndex,rowCategory,taskStrip} from './scene-feed.js';
import './meridian-signal.css';

const HOUR=3600000, BINS=30, MAX_CHANNELS=5;
const ICONS={
  read:FileText,write:FilePen,shell:Terminal,execute:Terminal,search:Search,
  web:Globe2,browser:Globe2,desktop:Monitor,image:Image,memory:Brain,
  research:Sparkles,agent:Bot,app:Sparkles,done:Flag,chat:MessageSquareText,
  note:MessageSquareText,status:MessageSquareText,plan:Flag,thinking:Orbit,
  tool:Wrench,other:Wrench
};
const CAT_LABELS={
  read:'Reading',write:'Writing',shell:'Command',execute:'Command',search:'Search',
  web:'Network',browser:'Browser',desktop:'Desktop',image:'Imaging',memory:'Memory',
  research:'R&D',agent:'Agent',app:'System',done:'Complete',chat:'Signal',
  note:'Note',status:'Status',plan:'Plan',thinking:'Analysis',tool:'Tool',other:'Signal'
};
// Representative bright winter stars plotted on the planisphere dome (angle deg, normalized radius, size, opacity).
const CONSTELLATION=[
  [18,0.42,1.25,0.44],[44,0.64,1.0,0.32],[76,0.34,1.35,0.48],[108,0.72,0.95,0.28],
  [136,0.52,1.15,0.38],[164,0.68,0.9,0.3],[198,0.44,1.2,0.42],[226,0.74,1.0,0.3],
  [254,0.38,1.3,0.46],[284,0.6,1.05,0.36],[312,0.48,1.15,0.4],[342,0.7,0.9,0.28],
  [84,0.58,0.85,0.26],[262,0.56,0.9,0.28]
];

const time24=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

function MeridianReflection({reduced}){
  const canvasRef=useRef(null);
  useEffect(()=>{
    if(reduced)return;
    const canvas=canvasRef.current,ctx=canvas?.getContext('2d');
    if(!ctx)return;
    const frame=canvas.closest('.app-frame');
    if(!frame)return;
    let last=-Infinity;
    const sample=event=>{
      if(document.hidden)return;
      const source=event?.target||frame.querySelector('.scene-video video, .scene-video[data-still] img');
      if(!source?.matches?.('.scene-video video, .scene-video img')||!frame.contains(source))return;
      if(source.tagName==='VIDEO'&&source.readyState<2||source.tagName==='IMG'&&!source.naturalWidth)return;
      const t=performance.now();
      if(event?.type==='timeupdate'&&t-last<500)return;
      last=t;
      ctx.drawImage(source,0,0,source.videoWidth||source.naturalWidth||1920,(source.videoHeight||source.naturalHeight||1080)*0.55,0,0,canvas.width,canvas.height);
    };
    sample();
    for(const ev of ['loadeddata','timeupdate','load'])frame.addEventListener(ev,sample,true);
    return()=>{for(const ev of ['loadeddata','timeupdate','load'])frame.removeEventListener(ev,sample,true);};
  },[reduced]);
  return <canvas className="meridian-reflection" width={96} height={32} ref={canvasRef} aria-hidden="true"/>;
}

function CadenceStrip({rows,lineId,now}){
  const counts=Array(BINS).fill(0);
  for(const row of rows){
    if(lineId&&row.lane&&row.lane!==lineId)continue;
    const at=Date.parse(row.at);
    if(!Number.isFinite(at))continue;
    const age=now-at;
    if(age<0||age>HOUR)continue;
    const idx=Math.min(BINS-1,Math.max(0,BINS-1-Math.floor(age/(HOUR/BINS))));
    counts[idx]++;
  }
  const peak=Math.max(1,...counts);
  const total=counts.reduce((a,b)=>a+b,0);
  return <div className="meridian-cadence" aria-label={total?`${total} steps in the last hour`:'Quiet hour'}>
    {counts.map((n,i)=><span key={i} className={n?'is-lit':undefined} style={{'--h':n?`${Math.max(22,Math.round(n/peak*100))}%`:'10%'}}/>)}
  </div>;
}

function CadenceHorizon({rows,lineId,now}){
  const all=Array(BINS).fill(0),focus=Array(BINS).fill(0);
  for(const row of rows){
    const at=Date.parse(row.at);
    if(!Number.isFinite(at))continue;
    const age=now-at;
    if(age<0||age>HOUR)continue;
    const idx=Math.min(BINS-1,Math.max(0,BINS-1-Math.floor(age/(HOUR/BINS))));
    all[idx]++;
    if(!lineId||!row.lane||row.lane===lineId)focus[idx]++;
  }
  const peak=Math.max(1,...all);
  const totalAll=all.reduce((a,b)=>a+b,0);
  const totalFocus=focus.reduce((a,b)=>a+b,0);
  const W=360,H=54,baseY=50,maxH=42,step=W/BINS;
  const areaPts=all.map((n,i)=>{
    const x=(i+0.5)*step,y=n?baseY-Math.max(3,Math.round(n/peak*maxH)):baseY;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPath=`M 0,${baseY} L ${areaPts.join(' L ')} L ${W},${baseY} Z`;
  const ridgePath=`M ${areaPts.join(' L ')}`;

  return <div className="meridian-horizon">
    <svg className="meridian-cadence-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
      role="img" aria-label={totalAll?`${totalAll} observatory steps in the last hour`:'Quiet hour'}>
      <line className="mh-grid" x1="0" y1="14" x2={W} y2="14"/>
      <line className="mh-grid" x1="0" y1="32" x2={W} y2="32"/>
      <line className="mh-base" x1="0" y1={baseY} x2={W} y2={baseY}/>
      {totalAll>0&&<>
        <path className="mh-all-area" d={areaPath}/>
        <path className="mh-all-line" d={ridgePath}/>
      </>}
      {focus.map((n,i)=>{
        const x=i*step+2.2,bw=Math.max(3,step-4.4);
        if(!n){
          return i%5===0?<line key={i} className="mh-tick" x1={x+bw/2} y1={baseY-2.5} x2={x+bw/2} y2={baseY+2.5}/>:null;
        }
        const h=Math.max(4,Math.round(n/peak*maxH));
        const y=baseY-h;
        return <g key={i}>
          <rect className="mh-bar" x={x} y={y} width={bw} height={h} rx="1"/>
          <line className="mh-cap" x1={x} y1={y} x2={x+bw} y2={y}/>
        </g>;
      })}
    </svg>
    <div className="meridian-horizon-axis">
      <span>-60M</span>
      <span>60M ACTIVITY · {lineId&&totalFocus!==totalAll?`${totalFocus}/${totalAll} STEPS`:`${totalAll} STEPS`}</span>
      <span>NOW</span>
    </div>
  </div>;
}

const DIAL_TICKS=Array.from({length:72},(_,i)=>{
  const deg=i*5,rad=(deg-90)*Math.PI/180;
  const major=deg%30===0,mid=deg%10===0;
  const rOut=82,rIn=rOut-(major?7:mid?4.5:2.5);
  return {
    deg,major,
    x1:(110+Math.cos(rad)*rIn).toFixed(1),y1:(102+Math.sin(rad)*rIn).toFixed(1),
    x2:(110+Math.cos(rad)*rOut).toFixed(1),y2:(102+Math.sin(rad)*rOut).toFixed(1)
  };
});
const CARDINALS=[{label:'S',az:180},{label:'W',az:270},{label:'N',az:0},{label:'E',az:90}].map(c=>{
  const rad=(c.az-GORNERGRAT_AZ-90)*Math.PI/180;
  return {label:c.label,x:(110+Math.cos(rad)*93).toFixed(1),y:(102+Math.sin(rad)*93+3).toFixed(1)};
});

function TransitScope({channels,lanes,tunedId,onTune,sidereal,activeCount,waiting,reduced,hidden}){
  const nodes=useMemo(()=>meridianOrbitLayout(channels,lanes),[channels,lanes]);
  const locked=nodes.find(n=>n.ch.line.id===tunedId)||nodes[0]||null;
  const sidRad=(sidereal.deg-90)*Math.PI/180;
  const sidX=(110+Math.cos(sidRad)*76).toFixed(1),sidY=(102+Math.sin(sidRad)*76).toFixed(1);
  const sweepActive=activeCount>0&&!reduced&&!hidden;

  return <div className="meridian-transit" role="region" aria-label="Celestial transit scope">
    <svg className="meridian-scope-svg" viewBox="0 0 220 204" aria-label="Observatory azimuth and channel orbit display">
      <defs>
        <radialGradient id="meridian-dome-glow" cx="50%" cy="48%" r="52%">
          <stop offset="0%" stopColor="var(--t-leaf)" stopOpacity="0.11"/>
          <stop offset="68%" stopColor="var(--t-info)" stopOpacity="0.04"/>
          <stop offset="100%" stopColor="var(--t-shadow)" stopOpacity="0"/>
        </radialGradient>
        <linearGradient id="meridian-sweep-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="var(--t-accent)" stopOpacity="0.24"/>
          <stop offset="100%" stopColor="var(--t-leaf)" stopOpacity="0"/>
        </linearGradient>
        <clipPath id="meridian-dome-clip">
          <circle cx="110" cy="102" r="80"/>
        </clipPath>
      </defs>

      <circle cx="110" cy="102" r="82" fill="url(#meridian-dome-glow)"/>

      {/* Starfield dome rotated by real Local Sidereal Time */}
      <g clipPath="url(#meridian-dome-clip)">
        <g transform={`rotate(${(sidereal.deg*0.5).toFixed(2)} 110 102)`}>
          {CONSTELLATION.map(([ang,rn,sz,op],i)=>{
            const rad=ang*Math.PI/180,x=110+Math.cos(rad)*rn*76,y=102+Math.sin(rad)*rn*76;
            return <circle key={i} className="ms-star" cx={x.toFixed(1)} cy={y.toFixed(1)} r={sz} opacity={op}/>;
          })}
        </g>

        {/* Subtle Gornergrat skyline profile (Breithorn, Pollux, Castor, Lyskamm) */}
        <path className="ms-ridge-fill" d="M 28 152 L 46 142 L 62 132 L 77 139 L 94 127 L 109 124 L 124 134 L 140 125 L 157 133 L 175 143 L 192 152 L 192 186 L 28 186 Z"/>
        <path className="ms-ridge" d="M 28 152 L 46 142 L 62 132 L 77 139 L 94 127 L 109 124 L 124 134 L 140 125 L 157 133 L 175 143 L 192 152"/>

        {/* Live sweeping optical meridian scan when observatory is active */}
        {sweepActive&&<g className="ms-sweep">
          <path d="M 110 102 L 110 22 A 80 80 0 0 1 148 32 Z" fill="url(#meridian-sweep-grad)"/>
          <line className="ms-sweep-edge" x1="110" y1="102" x2="110" y2="22"/>
        </g>}
      </g>

      {/* Concentric altitude & meridian calibration rings */}
      <circle className="ms-ring-outer" cx="110" cy="102" r="82"/>
      <circle className="ms-ring" cx="110" cy="102" r="60"/>
      <circle className="ms-ring ms-ring-dash" cx="110" cy="102" r="36"/>
      <circle className="ms-ring-inner" cx="110" cy="102" r="13"/>
      <line className="ms-axis" x1="28" y1="102" x2="192" y2="102"/>
      <line className="ms-axis" x1="110" y1="20" x2="110" y2="184"/>

      {/* Degree graduation ticks */}
      {DIAL_TICKS.map(t=><line key={t.deg} className={t.major?'ms-tick-major':'ms-tick'} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2}/>)}

      {/* Sightline 205° fiducial & true-orientation cardinal labels */}
      <polygon className="ms-sight-mark" points="110,19 107,14 113,14"/>
      <text className="ms-sight-txt" x="110" y="10.5" textAnchor="middle">205°</text>
      {CARDINALS.map(c=><text key={c.label} className="ms-cardinal" x={c.x} y={c.y} textAnchor="middle">{c.label}</text>)}

      {/* Real sidereal vernier hairline */}
      <line className="ms-sidereal" x1="110" y1="102" x2={sidX} y2={sidY}/>

      {/* Sightline vector & acquisition reticle for the locked channel */}
      {locked&&<>
        <line className="ms-lock-line" x1="110" y1="102" x2={locked.x} y2={locked.y}/>
        <g className="ms-lock-bracket" data-state={locked.ch.status} data-rnd={locked.isRnd||undefined} transform={`translate(${locked.x} ${locked.y})`}>
          <path d="M -9 -4 L -9 -9 L -4 -9 M 4 -9 L 9 -9 L 9 -4 M 9 4 L 9 9 L 4 9 M -4 9 L -9 9 L -9 4"/>
        </g>
      </>}

      {/* Center zenith point */}
      <circle className="ms-zenith" cx="110" cy="102" r={nodes.length?2.2:3} data-waiting={waiting||undefined}/>

      {/* Interactive channel target nodes */}
      {nodes.map(n=>{
        const selected=locked&&n.ch.line.id===locked.ch.line.id;
        return <g key={n.ch.line.id} className="meridian-orb-node" role="button" tabIndex={0}
          aria-label={`Tune channel ${String(n.idx+1).padStart(2,'0')}: ${n.ch.title}`}
          aria-pressed={selected} data-state={n.ch.status} data-rnd={n.isRnd||undefined} data-selected={selected||undefined}
          onClick={()=>onTune(n.ch.line.id)}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onTune(n.ch.line.id);}}}>
          <circle className="ms-hit" cx={n.x} cy={n.y} r="14"/>
          {(n.ch.status==='Active'||n.ch.status==='Needs input')&&<circle className="ms-node-halo" cx={n.x} cy={n.y} r="7.5"/>}
          {n.isRnd
            ?<polygon className="ms-node-dot" points={`${n.x},${n.y-4.5} ${n.x+4.5},${n.y} ${n.x},${n.y+4.5} ${n.x-4.5},${n.y}`}/>
            :<circle className="ms-node-dot" cx={n.x} cy={n.y} r={selected?4.2:3.3}/>}
          <text className="ms-node-idx" x={n.lx} y={n.ly+3} textAnchor="middle">{String(n.idx+1).padStart(2,'0')}</text>
        </g>;
      })}

      {!nodes.length&&<text className="ms-standby-txt" x="110" y="170" textAnchor="middle">STANDBY</text>}
    </svg>
    <footer className="meridian-transit-meta">
      <span>{locked?`TGT ${locked.bearing}°`:'HDG 205°'}</span>
      <span>LST {sidereal.text}</span>
      <b>{locked?`CH ${String(locked.idx+1).padStart(2,'0')}`:'QUIET'}</b>
    </footer>
  </div>;
}


/** Writing instrument (Meridian 2.2 film): the keyboard is part of the film. Each physical key you press
 *  shows its rendered twin pressed down and lit, using a sprite cut from the film's own pressed-key
 *  renders, so the press matches the room's light exactly. Keys are matched by KeyboardEvent.code.
 *  Only keystrokes for the message box, or with no text field focused, are shown; other fields can hold
 *  passwords or keys. Direct DOM attribute changes, so typing triggers no React render. */
function MeridianKeyboard({keydeck,mode,waiting,reduced}){
  const rootRef=useRef(null),keyRefs=useRef(new Map()),lockRefs=useRef(new Map());
  useEffect(()=>{
    const root=rootRef.current,timers=new Set();
    const isComposer=el=>el&&el.tagName==='TEXTAREA'&&el.getAttribute('aria-label')==='Message';
    const presses=createKeyPresses({
      onChange:(code,on)=>{const el=keyRefs.current.get(code);if(!el)return;if(on)el.setAttribute('data-down','');else el.removeAttribute('data-down');},
      setTimer:(fn,ms)=>{const t=setTimeout(()=>{timers.delete(t);fn();},ms);timers.add(t);}
    });
    const locks=e=>{
      if(typeof e.getModifierState!=='function')return;
      for(const [name,el] of lockRefs.current){if(e.getModifierState(name))el.setAttribute('data-on','');else el.removeAttribute('data-on');}
    };
    const onDown=e=>{locks(e);presses.keydown(e,showsKeystrokes(document.activeElement));};
    const onUp=e=>{locks(e);presses.keyup(e,showsKeystrokes(document.activeElement));};
    const onBlur=()=>presses.releaseAll();
    const onVisibility=()=>{if(document.hidden)presses.releaseAll();};
    const onFocusIn=e=>{if(isComposer(e.target))root?.setAttribute('data-focused','true');};
    const onFocusOut=e=>{if(isComposer(e.target))root?.removeAttribute('data-focused');};
    if(isComposer(document.activeElement))root?.setAttribute('data-focused','true');
    window.addEventListener('keydown',onDown,true);
    window.addEventListener('keyup',onUp,true);
    window.addEventListener('blur',onBlur);
    document.addEventListener('visibilitychange',onVisibility);
    document.addEventListener('focusin',onFocusIn,true);
    document.addEventListener('focusout',onFocusOut,true);
    return()=>{
      window.removeEventListener('keydown',onDown,true);
      window.removeEventListener('keyup',onUp,true);
      window.removeEventListener('blur',onBlur);
      document.removeEventListener('visibilitychange',onVisibility);
      document.removeEventListener('focusin',onFocusIn,true);
      document.removeEventListener('focusout',onFocusOut,true);
      presses.releaseAll();
      for(const t of timers)clearTimeout(t);
    };
  },[]);
  const ledMode=waiting?'waiting':mode||'idle';
  const box=r=>({left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
  return <div className="meridian-keydeck meridian-keyboard" data-rendered="true" data-keyboard="true" ref={rootRef}
    style={{...box(keydeck),'--kb-sprite':`url("${keydeck.sprite.url}")`,'--kb-sprite-size':`${keydeck.sprite.width}px ${keydeck.sprite.height}px`}}
    data-mode={ledMode} data-reduced={reduced||undefined} role="presentation" aria-hidden="true">
    {keydeck.lens&&<span className="meridian-kd-led" data-mode={ledMode} style={box(keydeck.lens)}/>}
    {keydeck.locks.map(lock=><span key={lock.name} className="meridian-kb-lock" data-lock={lock.name} style={box(lock)}
      ref={el=>{if(el)lockRefs.current.set(lock.name,el);else lockRefs.current.delete(lock.name);}}/>)}
    {keydeck.keys.map(key=><i key={key.code} className="meridian-kb-key" data-code={key.code}
      ref={el=>{if(el)keyRefs.current.set(key.code,el);else keyRefs.current.delete(key.code);}}
      style={{...box(key),backgroundPosition:`${-key.sx}px ${-key.sy}px`}}/>)}
  </div>;
}

/** Physical basalt-desk Command Deck: perspective-matched machined titanium & brass console
 *  keyboard resting cleanly in front of Console_Plinth across Signal, Chat and Log views.
 *  Uses direct DOM dataset toggling for live keystroke feedback so typing triggers zero React renders. */
function MeridianKeydeck({keydeck,mode,waiting,reduced}){
  const deckRef=useRef(null);
  const keyRefs=useRef(new Map());
  const timersRef=useRef(new Map());
  const txTimerRef=useRef(null);

  const pulseCap=id=>{
    const el=keyRefs.current.get(id);
    if(!el)return;
    el.dataset.pressed='true';
    const prev=timersRef.current.get(id);
    if(prev)clearTimeout(prev);
    timersRef.current.set(id,setTimeout(()=>{
      el.removeAttribute('data-pressed');
      timersRef.current.delete(id);
    },reduced?90:155));
  };

  const pulseTransmit=()=>{
    const deck=deckRef.current;
    if(!deck)return;
    deck.dataset.tx='true';
    if(txTimerRef.current)clearTimeout(txTimerRef.current);
    txTimerRef.current=setTimeout(()=>{
      deck.removeAttribute('data-tx');
      txTimerRef.current=null;
    },reduced?140:380);
  };

  useEffect(()=>{
    const isComposer=el=>el&&el.tagName==='TEXTAREA'&&el.getAttribute('aria-label')==='Message';
    const onFocusIn=e=>{if(isComposer(e.target)&&deckRef.current)deckRef.current.dataset.focused='true';};
    const onFocusOut=e=>{if(isComposer(e.target)&&deckRef.current)deckRef.current.removeAttribute('data-focused');};
    const onKeyDown=e=>{
      if(!isComposer(document.activeElement))return;
      const cap=mapKeyToDeckCap(e);
      if(cap)pulseCap(cap);
      if(cap==='tx'&&!e.shiftKey)pulseTransmit();
    };
    if(isComposer(document.activeElement)&&deckRef.current)deckRef.current.dataset.focused='true';
    document.addEventListener('focusin',onFocusIn,true);
    document.addEventListener('focusout',onFocusOut,true);
    window.addEventListener('keydown',onKeyDown,true);
    return()=>{
      document.removeEventListener('focusin',onFocusIn,true);
      document.removeEventListener('focusout',onFocusOut,true);
      window.removeEventListener('keydown',onKeyDown,true);
      for(const t of timersRef.current.values())clearTimeout(t);
      timersRef.current.clear();
      if(txTimerRef.current)clearTimeout(txTimerRef.current);
    };
  },[reduced]);

  const handleCapClick=key=>{
    pulseCap(key.id);
    const ta=document.querySelector('.composer textarea[aria-label="Message"]');
    if(key.id==='tx'){
      const btn=document.querySelector('.composer .send-button:not(.stop)');
      if(btn&&!btn.disabled){pulseTransmit();btn.click();return;}
    }
    ta?.focus?.();
  };

  const ledMode=waiting?'waiting':mode||'idle';
  const cap=(key,capStyle)=><button
    key={key.id}
    ref={el=>{if(el)keyRefs.current.set(key.id,el);else keyRefs.current.delete(key.id);}}
    type="button"
    tabIndex={-1}
    className={'meridian-kd-cap meridian-kd-cap-'+key.kind}
    data-key={key.id}
    data-home={key.home||undefined}
    style={capStyle}
    aria-label={key.id==='tx'?'Send message':key.id==='bs'?'Focus composer (backspace)':'Focus message deck'}
    onMouseDown={e=>e.preventDefault()}
    onClick={()=>handleCapClick(key)}
  >
    {key.label?<span className="meridian-kd-legend">{key.label}</span>:null}
    {!keydeck.rendered&&key.kind==='space'?<i className="meridian-kd-spacebar-inlay" aria-hidden="true"/>:null}
    {!keydeck.rendered&&key.home?<i className="meridian-kd-homing" aria-hidden="true"/>:null}
  </button>;

  // Rendered deck (Meridian 2.1 film): the chassis, window, rails and keycaps are in the film.
  // The app adds only light and live controls, placed exactly over the rendered parts.
  if(keydeck.rendered){
    const box=r=>({left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
    const rects=new Map(keydeck.keys.map(key=>[key.id,key]));
    return <div className="meridian-keydeck" data-rendered="true" ref={deckRef}
      style={{left:keydeck.left+'px',top:keydeck.top+'px',width:keydeck.width+'px',height:keydeck.height+'px'}}
      data-mode={ledMode} data-reduced={reduced||undefined} role="presentation">
      <span className="meridian-kd-led" data-mode={ledMode} aria-hidden="true" style={box(keydeck.led)}/>
      <div className="meridian-kd-keys" aria-label="Observatory command deck keys">
        {MERIDIAN_DECK_KEYS.map(key=>rects.has(key.id)?cap(key,box(rects.get(key.id))):null)}
      </div>
    </div>;
  }

  const style={
    left:keydeck.left+'px',
    top:keydeck.top+'px',
    width:keydeck.width+'px',
    height:keydeck.height+'px',
    '--kd-inset':keydeck.insetX+'px',
    '--kd-top-pad':keydeck.topPad+'px',
    '--kd-in-h':keydeck.input.height+'px',
    '--kd-keys-h':keydeck.keyBandH+'px',
    '--kd-gap':keydeck.gapY+'px',
    '--kd-bot-pad':keydeck.botPad+'px'
  };

  return <div className="meridian-keydeck" ref={deckRef} style={style}
    data-mode={ledMode} data-reduced={reduced||undefined} role="presentation">
    <svg className="meridian-kd-chassis" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="mkd-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" className="mkd-stop-top"/>
          <stop offset="18%" className="mkd-stop-mid"/>
          <stop offset="92%" className="mkd-stop-bot"/>
          <stop offset="100%" className="mkd-stop-lip"/>
        </linearGradient>
        <linearGradient id="mkd-rim" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" className="mkd-rim-edge"/>
          <stop offset="50%" className="mkd-rim-center"/>
          <stop offset="100%" className="mkd-rim-edge"/>
        </linearGradient>
        <linearGradient id="mkd-brass" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" className="mkd-brass-edge"/>
          <stop offset="15%" className="mkd-brass-mid"/>
          <stop offset="50%" className="mkd-brass-hi"/>
          <stop offset="85%" className="mkd-brass-mid"/>
          <stop offset="100%" className="mkd-brass-edge"/>
        </linearGradient>
      </defs>
      {/* Perspective machined titanium deck wedge matching the 29mm desk camera */}
      <polygon className="mkd-plate" points="22,2 978,2 1000,97 0,97" fill="url(#mkd-body)"/>
      {/* Sapphire display spill specular highlight along the top bevel */}
      <line className="mkd-top-sheen" x1="23" y1="2.8" x2="977" y2="2.8" stroke="url(#mkd-rim)" strokeWidth="1.4"/>
      {/* Brushed champagne-brass front lip inlay echoing Console_PlinthInlay */}
      <line className="mkd-front-inlay" x1="8" y1="95.5" x2="992" y2="95.5" stroke="url(#mkd-brass)" strokeWidth="2.2"/>
      {/* Side cheek chamfer bevel lines */}
      <line className="mkd-cheek" x1="22" y1="2" x2="0" y2="97" strokeWidth="1.2"/>
      <line className="mkd-cheek" x1="978" y1="2" x2="1000" y2="97" strokeWidth="1.2"/>
    </svg>

    {/* Machined brass hex fasteners & hardware cheek details */}
    <span className="meridian-kd-bolt meridian-kd-bolt-l" aria-hidden="true"/>
    <span className="meridian-kd-bolt meridian-kd-bolt-r" aria-hidden="true"/>
    <span className="meridian-kd-led" data-mode={ledMode} aria-hidden="true"/>
    <span className="meridian-kd-knurl" aria-hidden="true"/>

    {/* Recessed smoked-sapphire command trough well behind the live .composer */}
    <div className="meridian-kd-well" aria-hidden="true"/>

    {/* Sculpted low-profile tactile mechanical keycap row */}
    <div className="meridian-kd-keys" aria-label="Observatory command deck keys">
      {MERIDIAN_DECK_KEYS.map(key=>cap(key,{flexGrow:key.w}))}
    </div>
  </div>;
}

export default function MeridianSignal({geometry,meter,reduced,onPick,onOpenRnd,onView,view,privateChat,needsInput,offline,words,mode,metrics,usage,...data}){
  const [tuned,setTuned]=useState(null),[clock,setClock]=useState(data.now),[hidden,setHidden]=useState(()=>typeof document!=='undefined'&&document.hidden);
  const previous=useRef(new Map());
  const hasLiveTask = Boolean(data.waiting || data.tasks?.some(t => t.state === 'running'));
  useEffect(()=>{
    const onVis=()=>{setHidden(document.hidden);if(!document.hidden)setClock(Date.now());};
    document.addEventListener('visibilitychange',onVis);
    const timer=setInterval(()=>{if(!document.hidden)setClock(Date.now());},hasLiveTask?1000:10000);
    return()=>{document.removeEventListener('visibilitychange',onVis);clearInterval(timer);};
  },[hasLiveTask]);
  const now=Math.max(data.now,clock);
  const sidereal=gornergratSidereal(now);
  const lines=taskStrip(data.tasks,data.rows,now,{recent:HOUR});
  const lanes=laneIndex(lines,[],previous.current);
  previous.current=lanes;
  const viewData=meterView({...data,now,tuned,count:MAX_CHANNELS,words},lanes);
  const channels=lines.slice(0,MAX_CHANNELS).map(line=>{
    const title=line.state==='running'&&line.id===data.research?.conversationId?(data.research.task||data.research.name||line.title):line.title;
    const status=line.state==='running'?(data.waiting&&line.id===data.selectedId?'Needs input':'Active'):line.state==='failed'?'Failed':'Finished';
    const startedAt=line.startedAt??(line.kind==='research'?data.researchAt:null);
    const dur=meterElapsed(line.state==='running'?(startedAt==null?NaN:now-new Date(startedAt).getTime()):line.took);
    return {line,title,status,dur};
  });
  const activeCount=lines.filter(l=>l.state==='running').length;
  const waitingEntry=channels.find(c=>c.status==='Needs input')||(data.waiting?channels[0]:null);
  const tunedLine=viewData.line;
  const tunedIdx=tunedLine?channels.findIndex(c=>c.line.id===tunedLine.id):-1;
  const digest=tunedLine?laneDigest(data.rows,tunedLine.id):{trace:[],steps:0,now:null};
  const stepCat=digest.now?rowCategory(digest.now):null;
  const StepIcon=stepCat?(ICONS[stepCat]||Wrench):Orbit;
  const stepLabel=stepCat?(CAT_LABELS[stepCat]||'Signal'):(offline?'Link':'Standby');
  const rnd=data.research;
  const rndActive=!!rnd&&(rnd.active||rnd.status==='running'||rnd.status==='working');
  const rndName=rnd?.name||rnd?.task||'Research';
  const rndState=rnd?(rndActive?'Active':rnd.status==='queued'||rnd.status==='waiting'?'Queued':'Standby'):'Off';
  const totalStepsHour=data.rows.filter(r=>{const t=Date.parse(r.at);return Number.isFinite(t)&&now-t<=HOUR;}).length;
  const topUsage=Array.isArray(usage)&&usage.length?usage[0]:null;

  const [,setViewportTick]=useState(0);
  useEffect(()=>{
    const onResize=()=>setViewportTick(n=>n+1);
    window.addEventListener('resize',onResize);
    return()=>window.removeEventListener('resize',onResize);
  },[]);
  const layout=meridianBayGeometry(geometry,meter);
  const keydeck=meridianKeydeckGeometry(geometry,meter);
  const docked=Boolean(layout&&!layout.detached);
  const keydeckDocked=Boolean(docked&&keydeck);
  useLayoutEffect(()=>{
    const frame=document.querySelector('.app-frame');
    if(!frame)return;
    if(view)frame.dataset.meridianView=view;
    else frame.removeAttribute('data-meridian-view');
    return()=>{frame.removeAttribute('data-meridian-view');};
  },[view]);
  useLayoutEffect(()=>{
    const frame=document.querySelector('.app-frame');
    if(!frame)return;
    const clear=()=>{
      frame.removeAttribute('data-meridian-bay');
      frame.removeAttribute('data-meridian-keydeck');
      frame.removeAttribute('data-meridian-deck');
      for(const prop of ['--m-bay-left','--m-bay-top','--m-bay-width','--m-bay-height','--m-bay-fit',
        '--m-kd-left','--m-kd-top','--m-kd-width','--m-kd-height','--m-kd-fit',
        '--m-kd-in-left','--m-kd-in-top','--m-kd-in-width','--m-kd-in-height','--m-kd-in-bottom']){
        frame.style.removeProperty(prop);
      }
    };
    if(!docked){clear();return;}
    const {left,top,width,height}=layout.bay;
    frame.dataset.meridianBay='docked';
    frame.style.setProperty('--m-bay-left',left+'px');
    frame.style.setProperty('--m-bay-top',top+'px');
    frame.style.setProperty('--m-bay-width',width+'px');
    frame.style.setProperty('--m-bay-height',height+'px');
    // The largest type the glass holds; the CSS applies the user's text size below it.
    frame.style.setProperty('--m-bay-fit',meridianBayType(height)+'px');
    if(keydeck){
      frame.dataset.meridianKeydeck='docked';
      frame.style.setProperty('--m-kd-left',keydeck.left+'px');
      frame.style.setProperty('--m-kd-top',keydeck.top+'px');
      frame.style.setProperty('--m-kd-width',keydeck.width+'px');
      frame.style.setProperty('--m-kd-height',keydeck.height+'px');
      frame.style.setProperty('--m-kd-in-left',keydeck.input.left+'px');
      frame.style.setProperty('--m-kd-in-top',keydeck.input.top+'px');
      frame.style.setProperty('--m-kd-in-width',keydeck.input.width+'px');
      frame.style.setProperty('--m-kd-in-height',keydeck.input.height+'px');
      frame.style.setProperty('--m-kd-in-bottom',keydeck.input.bottom+'px');
      // The rendered deck (2.1 film) carries its own chassis; the drawn deck paints one.
      frame.dataset.meridianDeck=keydeck.rendered?'rendered':'drawn';
      if(keydeck.rendered)frame.style.setProperty('--m-kd-fit',keydeck.type+'px');
      else frame.style.removeProperty('--m-kd-fit');
    }else{
      frame.removeAttribute('data-meridian-keydeck');
      frame.removeAttribute('data-meridian-deck');
    }
    return clear;
  },[docked,keydeckDocked,layout?.bay.left,layout?.bay.top,layout?.bay.width,layout?.bay.height,
    keydeck?.left,keydeck?.top,keydeck?.width,keydeck?.height,keydeck?.input.left,keydeck?.input.top,keydeck?.input.width,keydeck?.input.height,keydeck?.input.bottom,
    keydeck?.rendered,keydeck?.type]);
  if(!layout)return null;
  const {bay,viewport,detached}=layout;

  // Detached narrow viewport: show the compact 3-column instrument bar only in Signal view.
  if(detached){
    if(view!=='signal')return null;
    const vLeft=Math.max(0,viewport.left),vRight=Math.min(innerWidth,viewport.right),vBottom=Math.min(innerHeight,viewport.bottom);
    const detachedVars={
      '--m-left':vLeft+'px','--m-bottom':Math.max(0,innerHeight-vBottom)+'px','--m-width':Math.max(240,vRight-vLeft)+'px'
    };
    return <section className="meridian-signal meridian-detached" style={detachedVars}
      aria-label="Meridian observatory console" data-reduced={reduced||undefined} data-hidden={hidden||undefined} data-waiting={data.waiting||undefined}>
      <div className="meridian-bay">
        <MeridianReflection reduced={reduced}/>
        <div className="meridian-grid">
          <div className="meridian-col meridian-channels" role="region" aria-label="Active channels">
            <header className="meridian-cap"><span>Channels</span><b>{activeCount?`${activeCount} live`:'Quiet'}</b></header>
            {channels.length?<ul className="meridian-list">{channels.map((ch,idx)=>{
              const selected=ch.line.id===tunedLine?.id;
              return <li key={ch.line.id} data-state={ch.status} data-selected={selected||undefined}>
                <button type="button" className="meridian-ch-btn" aria-pressed={selected} onClick={()=>setTuned(ch.line.id)}>
                  <i className="meridian-dot" aria-hidden="true"/>
                  <span className="meridian-ch-idx">{String(idx+1).padStart(2,'0')}</span>
                  <span className="meridian-ch-title">{ch.title}</span>
                  <time>{ch.dur}</time>
                </button>
                <button type="button" className="meridian-ch-open" aria-label={'Open '+ch.title} title={'Open '+ch.title} onClick={()=>onPick?.(ch.line)}>
                  <ArrowUpRight size={11}/>
                </button>
              </li>;
            })}</ul>:<div className="meridian-empty-ch">{words?.idle||'All channels quiet'}</div>}
          </div>

          <div className="meridian-col meridian-scope" role="region" aria-label="Focused task scope">
            <header className="meridian-scope-head">
              <div className="meridian-scope-title">
                <h3>{viewData.title}</h3>
                {viewData.status&&<em data-state={viewData.status}>{viewData.status}</em>}
              </div>
              <div className="meridian-scope-meta">
                <time>{viewData.elapsed}</time>
                {tunedLine&&<button type="button" className="meridian-open-btn" onClick={()=>onPick?.(tunedLine)}>Open <ArrowUpRight size={10}/></button>}
              </div>
            </header>
            {waitingEntry&&<div className="meridian-beacon">
              <span>{words?.waiting||'Your answer is needed'}</span>
              <button type="button" onClick={()=>onPick?.(waitingEntry.line)}>Answer</button>
            </div>}
            <div className="meridian-step">
              <StepIcon size={12} strokeWidth={1.8} aria-hidden="true"/>
              <p>{offline?'Reconnecting to observatory host…':(viewData.step||viewData.finished?.text||'Observatory standing by. Start a chat or enable R&D to see live telemetry.')}</p>
            </div>
            <div className="meridian-trace" aria-label="Recent step trace">
              {digest.trace.length?digest.trace.slice(-16).map(step=><span key={step.id} data-cat={step.cat} data-status={step.status} data-live={step.live||undefined} title={step.label||step.cat}/>)
                :<span className="meridian-trace-idle"/>}
            </div>
            <footer className="meridian-scope-foot">
              <span className="meridian-cadence-label">60M CADENCE</span>
              <CadenceStrip rows={data.rows} lineId={tunedLine?.id} now={now}/>
            </footer>
          </div>

          <div className="meridian-col meridian-dock" role="region" aria-label="Observatory status and views">
            <header className="meridian-cap"><span>Observatory</span><time>{time24(now)}</time></header>
            <div className="meridian-rnd" data-active={rndActive||undefined}>
              <div><small>R&amp;D STATION</small><strong>{rndName}</strong><span>{rndState}</span></div>
              {onOpenRnd&&<button type="button" onClick={onOpenRnd} aria-label="Open R&D">R&amp;D <ArrowUpRight size={10}/></button>}
            </div>
            <div className="meridian-stats">
              <div><small>ACTIVE</small><b>{activeCount}</b></div>
              <div><small>STEPS/HR</small><b>{totalStepsHour}</b></div>
            </div>
            {onView&&<div className="meridian-modes" role="group" aria-label="Switch view">
              <button type="button" aria-pressed={view==='signal'} disabled={privateChat||needsInput} onClick={()=>onView('signal')}>Signal</button>
              <button type="button" aria-pressed={view==='stream'} disabled={privateChat||needsInput} onClick={()=>onView('stream')}>Log</button>
              <button type="button" aria-pressed={view==='conversation'} onClick={()=>onView('conversation')}>Chat</button>
            </div>}
          </div>
        </div>
      </div>
    </section>;
  }

  // Docked desktop/widescreen:
  // - Signal view dedicates 100% of the sapphire glass to the panoramic Alpine Observatory instrument deck.
  // - Chat and Log keep the unified top bezel strip and mount full-width conversation or work log inside the glass.
  const frameOnly=view!=='signal';
  return <section className={'meridian-signal '+(frameOnly?'meridian-frame-only':'meridian-console')}
    aria-label="Meridian observatory console" data-reduced={reduced||undefined} data-hidden={hidden||undefined} data-waiting={data.waiting||undefined}>
    <div className="meridian-bay" style={bay}>
      <MeridianReflection reduced={reduced}/>
      <header className="meridian-bay-strip" role="region" aria-label="Observatory controls">
        <div className="meridian-strip-meta">
          <i className="meridian-strip-led" data-mode={data.waiting?'waiting':activeCount>0?'working':(mode||'idle')} aria-hidden="true"/>
          <span className="meridian-strip-title">{frameOnly?(view==='stream'?'Observatory log':'Observatory'):'Meridian · 45°59′N 7°47′E'}</span>
          <b data-live={activeCount>0||undefined}>{activeCount?`${activeCount} live`:'Quiet'}</b>
          <time>{time24(now)}</time>
          {!frameOnly&&<span className="meridian-strip-lst" title="Local Sidereal Time at Gornergrat">LST {sidereal.text}</span>}
          {needsInput&&<em className="meridian-strip-alert">Answer needed</em>}
        </div>
        <div className="meridian-strip-actions">
          {onOpenRnd&&<button type="button" className="meridian-strip-rnd" onClick={onOpenRnd} aria-label="Open R&D" title={`${rndName} · ${rndState}`}>R&amp;D <ArrowUpRight size={10}/></button>}
          {onView&&<div className="meridian-modes" role="group" aria-label="Switch view">
            <button type="button" aria-pressed={view==='signal'} disabled={privateChat||needsInput} onClick={()=>onView('signal')}>Signal</button>
            <button type="button" aria-pressed={view==='stream'} disabled={privateChat||needsInput} onClick={()=>onView('stream')}>Log</button>
            <button type="button" aria-pressed={view==='conversation'} onClick={()=>onView('conversation')}>Chat</button>
          </div>}
        </div>
      </header>

      {!frameOnly&&<div className="meridian-deck">
        <TransitScope channels={channels} lanes={lanes} tunedId={tunedLine?.id} onTune={setTuned}
          sidereal={sidereal} activeCount={activeCount} waiting={data.waiting} reduced={reduced} hidden={hidden}/>

        <div className="meridian-telemetry" role="region" aria-label="Focused signal telemetry">
          <header className="meridian-tel-head">
            <div className="meridian-tel-eyebrow">
              <span>{tunedIdx>=0?(tunedLine?.kind==='research'?'R&D STATION LOCK':`LOCKED · CH ${String(tunedIdx+1).padStart(2,'0')}`):'OBSERVATORY STANDBY'}</span>
              {viewData.status&&<em data-state={viewData.status}>{viewData.status}</em>}
            </div>
            <div className="meridian-tel-main">
              <h3 title={viewData.title}>{viewData.title}</h3>
              <div className="meridian-scope-meta">
                <time>{viewData.elapsed}</time>
                {tunedLine&&<button type="button" className="meridian-open-btn" onClick={()=>onPick?.(tunedLine)}>Open <ArrowUpRight size={10}/></button>}
              </div>
            </div>
          </header>

          {waitingEntry&&<div className="meridian-beacon">
            <span>{words?.waiting||'Your answer is needed'}</span>
            <button type="button" onClick={()=>onPick?.(waitingEntry.line)}>Answer</button>
          </div>}

          <div className="meridian-readout-box">
            <div className="meridian-readout-tag">
              <StepIcon size={12} strokeWidth={1.8} aria-hidden="true"/>
              <span>{stepLabel}</span>
              {digest.steps>0&&<small>{digest.steps} step{digest.steps===1?'':'s'}</small>}
            </div>
            <p className="meridian-readout-copy" title={viewData.step||viewData.finished?.text||''}>
              {offline?'Reconnecting to observatory host…':(viewData.step||viewData.finished?.text||'Send a message below or open R&D to follow live telemetry.')}
            </p>
          </div>

          <div className="meridian-activity-band">
            <div className="meridian-trace-row">
              <span className="meridian-trace-label">STEP TRACE</span>
              <div className="meridian-trace" aria-label="Recent step trace">
                {digest.trace.length?digest.trace.slice(-24).map(step=><span key={step.id} data-cat={step.cat} data-status={step.status} data-live={step.live||undefined} title={step.label||step.cat}/>)
                  :<span className="meridian-trace-idle"/>}
              </div>
            </div>
            <CadenceHorizon rows={data.rows} lineId={tunedLine?.id} now={now}/>
          </div>
        </div>

        <aside className="meridian-bank" role="region" aria-label="Channel tuner and station status">
          <header className="meridian-cap">
            <span>Channels</span>
            <b>{activeCount?`${activeCount} live`:'Quiet'}</b>
          </header>

          <div className="meridian-bank-channels">
            {channels.length?<ul className="meridian-list">{channels.map((ch,idx)=>{
              const selected=ch.line.id===tunedLine?.id;
              return <li key={ch.line.id} data-state={ch.status} data-selected={selected||undefined}>
                <button type="button" className="meridian-ch-btn" aria-pressed={selected} onClick={()=>setTuned(ch.line.id)}>
                  <i className="meridian-dot" aria-hidden="true"/>
                  <span className="meridian-ch-idx">{String(idx+1).padStart(2,'0')}</span>
                  <span className="meridian-ch-title">{ch.title}</span>
                  <time>{ch.dur}</time>
                </button>
                <button type="button" className="meridian-ch-open" aria-label={'Open '+ch.title} title={'Open '+ch.title} onClick={()=>onPick?.(ch.line)}>
                  <ArrowUpRight size={11}/>
                </button>
              </li>;
            })}</ul>:<div className="meridian-empty-ch">{words?.idle||'All channels quiet'}</div>}
          </div>

          <div className="meridian-bank-foot">
            <div className="meridian-rnd meridian-rnd-compact" data-active={rndActive||undefined} title={`${rndName} · ${rndState} · ${totalStepsHour} steps/hr`}>
              <span className="meridian-rnd-copy"><strong>{rndName}</strong><em>{rndState}</em></span>
              {onOpenRnd&&<button type="button" onClick={onOpenRnd} aria-label="Open R&D">R&amp;D <ArrowUpRight size={10}/></button>}
            </div>
            <div className="meridian-stats meridian-stats-3">
              <div><small>ACTIVE</small><b>{activeCount}</b></div>
              <div><small>STEPS/HR</small><b>{totalStepsHour}</b></div>
              {topUsage
                ?<div title={`${topUsage.label}: ${topUsage.remaining}% left · stops at ${topUsage.reserve}%`}><small>RESERVE</small><b>{topUsage.remaining}%</b></div>
                :<div><small>CLOSED</small><b>{metrics?.completed??0}</b></div>}
            </div>
          </div>
        </aside>
      </div>}
    </div>
    {keydeck&&(keydeck.keyboard
      ?<MeridianKeyboard keydeck={keydeck} mode={data.waiting?'waiting':activeCount>0?'working':(mode||'idle')} waiting={data.waiting} reduced={reduced}/>
      :<MeridianKeydeck keydeck={keydeck} mode={data.waiting?'waiting':activeCount>0?'working':(mode||'idle')} waiting={data.waiting} reduced={reduced}/>)}
  </section>;
}
