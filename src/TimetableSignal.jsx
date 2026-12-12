import React,{useEffect,useId,useState} from 'react';
import {ArrowUpRight,ChevronDown,Clock3} from 'lucide-react';
import {laneDigest,latestCompletion,taskStrip} from './scene-feed.js';
import './timetable-signal.css';

const clock=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const lastHour=3600000;
function stamp(value){
  const time=typeof value==='number'?value:Date.parse(value);
  return Number.isFinite(time)?clock.format(time):'··:··';
}

function Flaps({label}){
  return <span className="timetable-flaps" aria-label={label}><span aria-hidden="true">{[...label].map((letter,index)=><i key={index}>{letter}</i>)}</span></span>;
}

export default function TimetableSignal({rows,tasks,research,researchAt,waiting,selectedId,onPick,offline,heading}){
  const [now,setNow]=useState(Date.now),[expanded,setExpanded]=useState(null),detailId=useId();
  useEffect(()=>{
    const tick=()=>{if(!document.hidden)setNow(Date.now());};
    const timer=setInterval(tick,15000);document.addEventListener('visibilitychange',tick);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[]);
  const board=taskStrip(tasks,rows,now,{recent:lastHour});
  const finished=latestCompletion(rows,now);
  return <section className="timetable-signal" aria-label="Station work board">
    <span className="timetable-announce" role="status">{finished&&`${finished.title||finished.source} ${finished.status==='error'?'failed':'finished'}.`}</span>
    <header><h2>{heading||'Work board'}</h2><span className="timetable-clock" title="Local time"><Clock3 size={15} aria-hidden="true"/><time>{stamp(now)}</time></span></header>
    {board.length>0?<><div className="timetable-columns" aria-hidden="true"><span>Time</span><span>Task</span><span>Status</span></div>
      <ul>{board.map(task=>{
        const open=expanded===task.id,status=task.state==='running'?(waiting&&task.id===selectedId?'Waiting':'Active'):task.state==='failed'?'Failed':'Done';
        const onResearch=task.state==='running'&&task.id===research?.conversationId;
        const title=(onResearch&&(research.task||research.name))||task.title;
        const time=task.state!=='running'?task.at:task.startedAt||(onResearch?researchAt:null);
        const current=open?laneDigest(rows,task.id).now:null;
        return <li key={task.id} data-status={status}>
          <button type="button" className="timetable-row" aria-label={title+', '+status} aria-expanded={open} aria-controls={open?detailId:undefined} onClick={()=>setExpanded(open?null:task.id)}>
            <time title={task.state!=='running'?'Finished':task.startedAt?'Started':'Latest activity'}>{stamp(time)}</time>
            <span className="timetable-task" title={title}>{title}</span>
            <Flaps key={status} label={status}/><ChevronDown size={13} aria-hidden="true"/>
          </button>
          {open&&<div className="timetable-detail" id={detailId}>
            <p>{current?.text||[current?.label,current?.target].filter(Boolean).join(' · ')||(task.state==='running'?'Waiting for the first visible step.':'No step details in the last hour.')}</p>
            <button type="button" onClick={()=>onPick(task)}>Open {task.kind==='research'?'research':'chat'} <ArrowUpRight size={13} aria-hidden="true"/></button>
          </div>}
        </li>;
      })}</ul></>:<p className="timetable-empty">No active or recently finished tasks.</p>}
    {offline&&<p className="timetable-offline" role="status">Reconnecting to research activity…</p>}
  </section>;
}
