// The Signal view of a scene theme: work drawn into the picture instead of a
// chat-like panel. The canvases come from scene-signal.js; this file adds the
// readable parts that need the DOM: the core line, the task channels you can
// click, the completion banner, the decrypted text under the pointer and a
// plain list for screen readers.
import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {nightshiftSize} from './nightshift.js';
import {helioClock,helioLaneColor} from './heliograph.js';
import {LANE_TURNS,duration,laneDigest,latestCompletion,taskStrip} from './scene-feed.js';
import {cipherTail,decoding,signalCode,signalGeometry,signalHash,signalHit,signalText,signalVerb,startSignal,taskCode} from './scene-signal.js';
import './scene-signal.css';

const stamp=row=>Date.parse(row?.at);
const glyph=task=>task.kind==='research'?'✦':(String(task.title||'').trim().match(/[\p{L}\p{N}]/u)?.[0]||'•').toUpperCase();

/** A line that decodes out of noise whenever it changes. */
function useDecoded(text,reduced){
  const [shown,setShown]=useState(text),seed=signalHash(text);
  useEffect(()=>{
    if(reduced||!text){setShown(text);return;}
    let frame=0,tick=0;const start=performance.now(),span=Math.min(900,260+text.length*6);
    const step=()=>{const progress=(performance.now()-start)/span;if(progress>=1){setShown(text);return;}setShown(decoding(text,progress,seed,tick++));frame=requestAnimationFrame(step);};
    frame=requestAnimationFrame(step);return()=>cancelAnimationFrame(frame);
  },[text,reduced]);
  return shown;
}

function Core({lane,title,rows,tasks,mode,waiting,words,now,reduced,color,finished,finishedColor,style}){
  const plain=(style==='reflections'||style==='visor');
  const digest=lane?laneDigest(rows,lane):{now:null,steps:0},row=digest.now,task=tasks.find(item=>item.id===lane);
  const started=Date.parse(task?.startedAt),last=rows.at(-1);
  let head,sub,line,tone='live',noise='';
  if(waiting){head='AWAITING OPERATOR';sub='input required';line='A question is waiting for you.';tone='waiting';}
  else if(task){head=`${taskCode(lane)} // ${title}`;const code=row?signalCode(row):'BOOT';sub=`${code} ▸ ${row?signalVerb(code):'establishing link'}${Number.isFinite(started)?' · '+duration(now-started):''}`;line=row?signalText(row,220):'Handshake. The first step is on its way.';}
  else if(last){tone='quiet';head=`CARRIER LOST · QUIET SINCE ${helioClock(stamp(last))}`;sub=lane?`${taskCode(lane)} // ${title}`:'';const part=cipherTail(signalText(last,180),.5,signalHash(last.id));line=part.clear;noise=part.noise;}
  else{tone='quiet';head='NO CARRIER';sub=words.idle||'standing by';line=style==='avenue'?'Nothing in the last hour. The street is empty until the next task.':'Nothing in the last hour. The next task lights the rings.';}
  if(plain){
    noise='';
    if(waiting){head='A question needs you';sub='Waiting for your answer';}
    else if(task){head=task.title||title;sub=`${row?signalVerb(signalCode(row)):'Starting'}${Number.isFinite(started)?' · '+duration(now-started):''}`;if(!row)line='The first step will appear here.';}
    else if(last){head=`Last activity · ${helioClock(stamp(last))}`;sub='';line=signalText(last,180);}
    else{head=words.idle||'Only the weather moves';sub='';line=style==='visor'?'New work will appear on the time rail.':'New work will leave a reflection on the street.';}
  }
  const shown=useDecoded(line,reduced||plain);
  // A fresh completion is stamped on top of the core, so callouts keep clear of it like the rest of the core.
  const sealed=finished?(plain?(finished.status==='error'?'Task failed':'Task complete'):finished.status==='error'?'SIGNAL LOST':(words.done||'Task sealed').toUpperCase()):'';
  return <div className="signal-core" data-tone={tone} style={color?{'--lane':color}:undefined}>
    {finished&&<p key={finished.id} className="signal-banner" role="status" data-status={finished.status} style={{'--lane':finishedColor}}>
      <b data-text={sealed}>{sealed}</b><span>{finished.title||finished.source}{finished.took!=null?' · '+duration(finished.took):''}</span></p>}
    <div className="signal-core-body" aria-hidden="true">
      <p className="signal-core-head">{head}</p>
      {sub&&<p className="signal-core-sub">{sub}</p>}
      <p className="signal-core-line" data-size={line.length+noise.length<=70?'l':line.length+noise.length<=150?'m':'s'}>{shown}{noise&&<span className="signal-noise">{noise}</span>}{tone==='live'&&mode!=='idle'&&<i className="signal-cursor"/>}</p>
      {task&&digest.steps>0&&<p className="signal-core-count">{digest.steps} step{digest.steps===1?'':'s'} logged</p>}
    </div>
  </div>;
}

export default function SceneSignal({rows,tasks,lanes,colors,mode,waiting,words={},selectedId,reduced,onPick,live,feed='right',style='rings'}){
  const root=useRef(null),base=useRef(null),overlay=useRef(null),engine=useRef(null),sceneRef=useRef({}),avoidAt=useRef(0),geometry=useRef(signalGeometry(1,1));
  const [now,setNow]=useState(Date.now),[focus,setFocus]=useState(null),[hover,setHover]=useState(null);
  const activeTick=Boolean(live||waiting||tasks?.some(t=>t.state==='running'));
  useEffect(()=>{
    const sync=()=>{if(!document.hidden)setNow(Date.now());};
    const timer=setInterval(sync,activeTick?1000:15000);
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[activeTick]);
  const laneColors=new Map([...lanes].map(([id,index])=>[id,helioLaneColor(colors.accent,LANE_TURNS[index%LANE_TURNS.length])]));
  const strip=taskStrip(tasks,rows,now),focusTask=strip.find(task=>task.id===focus);
  useEffect(()=>{if(focus&&!focusTask)setFocus(null);},[focus,focusTask]);
  const coreLane=focusTask?.id||tasks.find(task=>task.id===selectedId)?.id||tasks[0]?.id||rows.at(-1)?.lane||null;
  const coreTitle=(strip.find(task=>task.id===coreLane)?.title||rows.findLast(row=>row.lane===coreLane)?.title||'').toUpperCase();
  const finished=latestCompletion(rows,now,7000);
  const rowsById=new Map(rows.map(row=>[row.id,row]));

  // The boxes callouts must stay out of: the composer and every readable corner.
  function avoid(){
    const box=root.current?.getBoundingClientRect();if(!box)return [];
    const main=root.current.closest('.main-shell')||document;
    return [...main.querySelectorAll('.composer-region,.scene-readout,.scene-view-switch,.scene-signature,.signal-tasks,.signal-core')].map(el=>el.getBoundingClientRect()).filter(r=>r.width&&r.height).map(r=>({x:r.left-box.left-12,y:r.top-box.top-10,w:r.width+24,h:r.height+20}));
  }
  sceneRef.current={...sceneRef.current,feed,style,rows,rowsById,tasks,lanes,laneColors,colors,mode:waiting?'waiting':mode,focus:focusTask?.id||null,hovered:hover?.id||null,
    flash:finished?{at:stamp(finished),lane:finished.lane,status:finished.status}:null};
  const dataKey=rows.length+':'+(rows.at(-1)?.id||'')+':'+(rows.at(-1)?.status||'')+':'+(rows.at(-1)?.text?.length||0)+':'+tasks.map(task=>task.id).join(',')+':'+(focusTask?.id||'')+':'+(hover?.id||'')+':'+mode+':'+waiting;

  useEffect(()=>{
    const box=root.current;if(!box)return;
    const run=startSignal(base.current,overlay.current,{reduced:()=>reduced||window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scene:()=>{const t=performance.now();if(t-avoidAt.current>500){avoidAt.current=t;sceneRef.current.avoid=avoid();}return sceneRef.current;},
      onLayout:(layout,g)=>{geometry.current=g;box.__signalLayout=layout;const style=box.style;style.setProperty('--sx',g.cx+'px');style.setProperty('--sy',g.cy+'px');style.setProperty('--si',g.inner+'px');style.setProperty('--cx',g.core.x+'px');style.setProperty('--cy',g.core.y+'px');style.setProperty('--cw',g.core.width+'px');box.dataset.align=g.core.align;}});
    engine.current=run;
    const size=()=>{const rect=box.getBoundingClientRect(),fit=nightshiftSize(rect.width,rect.height,window.devicePixelRatio);avoidAt.current=0;run.size(rect.width||1,rect.height||1,fit.ratio);};
    const observer=new ResizeObserver(size);observer.observe(box);size();
    const shown={app:true};const visibility=()=>run.visibility(shown.app&&!document.hidden);
    document.addEventListener('visibilitychange',visibility);
    const unsubscribe=api.onEvent?.(event=>{if(event.type==='companion.visibility'){shown.app=event.visible===true;visibility();}});
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',visibility);unsubscribe?.();run.stop();engine.current=null;};
  },[reduced]);
  useEffect(()=>{engine.current?.refresh();},[dataKey,colors.accent,feed,style]);
  // Point at a callout or a blip to decrypt it.
  useEffect(()=>{
    let frame=0;
    const move=event=>{if(frame)return;frame=requestAnimationFrame(()=>{frame=0;
      if(event.target?.closest?.('.composer-region,.signal-tasks,.scene-view-switch,.scene-readout,.sidebar,.topbar')){setHover(null);return;}
      const box=root.current?.getBoundingClientRect();if(!box)return;const x=event.clientX-box.left,y=event.clientY-box.top,id=signalHit(engine.current?.layout(),x,y);
      setHover(old=>id?(old?.id===id&&Math.abs(old.x-x)<40&&Math.abs(old.y-y)<40?old:{id,x,y}):null);});};
    const leave=()=>setHover(null);
    window.addEventListener('pointermove',move,{passive:true});document.documentElement.addEventListener('pointerleave',leave);
    return()=>{cancelAnimationFrame(frame);window.removeEventListener('pointermove',move);document.documentElement.removeEventListener('pointerleave',leave);};
  },[]);
  const hovered=hover&&rowsById.get(hover.id);
  return <div className="scene-signal" ref={root} data-mode={waiting?'waiting':mode} data-style={style}>
    <canvas ref={base} className="signal-canvas" aria-hidden="true"/>
    <canvas ref={overlay} className="signal-canvas" aria-hidden="true"/>
    <div className="signal-scan" aria-hidden="true"/>
    <Core lane={coreLane} title={coreTitle} rows={rows} tasks={tasks} mode={mode} waiting={waiting} words={words} now={now} reduced={reduced} color={coreLane?laneColors.get(coreLane):null} finished={finished} finishedColor={finished?laneColors.get(finished.lane)||colors.accent:null} style={style}/>
    {strip.length>0&&<ul className="signal-tasks" aria-label="Channels" data-focus={focusTask?focus:undefined}>{strip.map(task=>{
      const started=Date.parse(task.startedAt),digest=laneDigest(rows,task.id),code=digest.now?signalCode(digest.now):'BOOT';
      const meta=task.state==='running'?`${Number.isFinite(started)?duration(now-started):'live'} · ${code}`:task.state==='failed'?'signal lost':`sealed${task.took!=null?' · '+duration(task.took):''}`;
      return <li key={task.id} style={{'--lane':laneColors.get(task.id)}} data-state={task.state}>
        <button type="button" className="signal-task" aria-pressed={focus===task.id} onClick={()=>setFocus(focus===task.id?null:task.id)} title={focus===task.id?'Show every task':'Follow only this task'}>
          <b aria-hidden="true">{(style==='reflections'||style==='visor')?(task.state==='done'?'✓':task.state==='failed'?'!':'·'):`[${task.state==='done'?'✓':task.state==='failed'?'!':glyph(task)}]`}</b><span>{task.title}</span><small>{(style==='reflections'||style==='visor')?meta:taskCode(task.id)+' · '+meta}</small>
          <s aria-hidden="true">{digest.trace?.map(step=>step.status==='error'||step.status==='denied'?'×':step.live?'▮':'▪').join('')}</s></button>
        <button type="button" className="signal-task-open" aria-label={`Open ${task.title}`} title={`Open ${task.title}`} onClick={()=>onPick(task)}>↗</button>
      </li>;})}</ul>}
    {hovered&&<div className="signal-peek" style={{left:hover.x,top:hover.y,'--lane':laneColors.get(hovered.lane)||colors.accent}} data-side={hover.x>geometry.current.width*.6?'left':'right'} aria-hidden="true">
      <small>{helioClock(stamp(hovered))} · {taskCode(hovered.lane)} · {signalCode(hovered)} · {hovered.title||hovered.source}</small><p>{signalText(hovered,600)}</p></div>}
    <ol className="sr-only" aria-label="The last hour of work">{rows.slice(-40).map(row=><li key={row.id}><time dateTime={row.at||undefined}>{helioClock(stamp(row))}</time> {row.title||row.source}: {signalText(row,400)}</li>)}</ol>
    {!live&&!rows.length&&<span className="sr-only">Nothing in the last hour.</span>}
  </div>;
}
