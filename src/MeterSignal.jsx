import React,{useEffect,useRef,useState} from 'react';
import {projectRect} from './scene-video.js';
import {meterView} from './meter-signal.js';
import './meter-signal.css';

export default function MeterSignal({geometry,meter,reduced,onPick,offline,...data}){
  const [tuned,setTuned]=useState(null),[clock,setClock]=useState(data.now);
  const previous=useRef(new Map());
  const activeMeter=Boolean(data.waiting||data.tasks?.some(t=>t.state==='running'));
  useEffect(()=>{
    const sync=()=>{if(!document.hidden)setClock(Date.now());};
    const timer=setInterval(sync,activeMeter?1000:10000);
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[activeMeter]);
  const count=meter.keys?.count||0;
  const view=meterView({...data,count,tuned,now:Math.max(data.now,clock)},previous.current);
  previous.current=view.lanes;
  if(!geometry)return null;
  const {frame,viewport}=geometry,glass=projectRect(frame,meter.glass);
  const detached=glass.width<300||glass.left<Math.max(0,viewport.left)||glass.top<Math.max(0,viewport.top)||
    glass.left+glass.width>Math.min(innerWidth,viewport.right)||glass.top+glass.height>Math.min(innerHeight,viewport.bottom);
  const keys=count&&projectRect(frame,meter.keys);
  const detachedPane=detached?{
    '--meter-pane-left':viewport.left+'px','--meter-pane-right':innerWidth-viewport.right+'px',
    '--meter-pane-bottom':innerHeight-viewport.bottom+'px','--meter-pane-width':viewport.right-viewport.left+'px',
    '--meter-pane-height':viewport.bottom-viewport.top+'px'
  }:undefined;
  return <section className={'meter-signal'+(detached?' meter-detached':'')} style={detachedPane}
    aria-label="Dispatch meter" data-reduced={reduced||undefined}>
    {!!keys&&<div className="meter-keys" style={detached?undefined:keys} role="group" aria-label="Line keys">
      {view.lamps.map((entry,index)=><button key={index} type="button" disabled={!entry} style={{left:100*(index+.5)/count+'%'}}
        aria-label={'Line '+(index+1)+': '+(entry?entry.title+', '+entry.status.toLowerCase():'empty')}
        aria-pressed={!!entry&&entry.line.id===view.line?.id} data-state={entry?.status}
        onClick={()=>setTuned(entry.line.id)}/>)}
    </div>}
    <div className="meter-glass" style={detached?undefined:glass}>
      <div className="meter-copy"><h3><span>{view.title}</span>{view.extra>0&&<small>+{view.extra}</small>}</h3>
        <p>{view.step}</p>{offline&&<p role="status">Reconnecting to research activity…</p>}</div>
      <div className="meter-fare"><time>{view.elapsed}</time><span>{view.status}</span>
        {view.line&&<button className="meter-open" type="button" onClick={()=>onPick(view.line)}>Open {view.line.kind==='research'?'research':'chat'}</button>}
      </div>
    </div>
    <span className="exchange-announce" role="status">{view.finished&&`${view.finished.title||view.finished.source} ${view.finished.status==='error'?'failed':'finished'}.`}</span>
  </section>;
}
