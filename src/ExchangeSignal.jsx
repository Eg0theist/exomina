import React,{useEffect,useRef,useState} from 'react';
import {ArrowUpRight,ChevronLeft,ChevronRight} from 'lucide-react';
import {laneDigest,laneIndex,latestCompletion,taskStrip} from './scene-feed.js';
import './exchange-signal.css';

const HOUR=3600000, SOCKETS=8, BINS=30;
const pad=value=>String(value).padStart(2,'0');
// Projected centers of the eight drilled openings in the baked instrument.
const contacts=[[31.96,31.67],[26.74,28.09],[21.52,31.67],[17.99,41.27],
  [17.28,53.78],[19.62,65.17],[24.26,71.76],[29.71,71.43]];
const contactPosition=index=>({left:contacts[index][0]+'%',top:contacts[index][1]+'%'});
const timeOf=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});

function GlassReflection(){
  const surface=useRef(null);
  useEffect(()=>{
    const canvas=surface.current,context=canvas.getContext('2d');
    if(!context)return;
    const frame=canvas.closest('.app-frame');
    if(!frame)return;
    let previous=-Infinity;
    const reflect=event=>{
      if(document.hidden)return;
      const source=event?.target||frame.querySelector('.scene-video video, .scene-video[data-still] img');
      if(!source?.matches?.('.scene-video video, .scene-video img')||!frame.contains(source))return;
      if(source.tagName==='VIDEO'&&source.readyState<2||source.tagName==='IMG'&&!source.naturalWidth)return;
      const now=performance.now();
      if(event?.type==='timeupdate'&&now-previous<450)return;
      previous=now;
      context.drawImage(source,0,0,canvas.width,canvas.height);
    };
    reflect();
    // Reuse media events, including the reduced-motion poster. No pixel readback or second decoder.
    for(const event of ['loadeddata','timeupdate','load'])frame.addEventListener(event,reflect,true);
    return ()=>{for(const event of ['loadeddata','timeupdate','load'])frame.removeEventListener(event,reflect,true);};
  },[]);
  return <canvas className="exchange-reflection" width={96} height={44} ref={surface} aria-hidden="true"/>;
}

// One mark per two minutes, measured on the selected line. Empty periods get a baseline only.
function Traffic({rows,lane,now}){
  const counts=Array(BINS).fill(0);
  for(const row of rows){
    if(row.lane!==lane)continue;
    const bin=BINS-1-Math.floor((now-Date.parse(row.at))/(HOUR/BINS));
    if(bin>=0&&bin<BINS)counts[bin]++;
  }
  const max=Math.max(1,...counts), total=counts.reduce((sum,value)=>sum+value,0);
  return <div className="exchange-traffic" role="img" aria-label={total+' activity events on this line in the last hour'}>
    {counts.map((count,i)=><i key={i} data-on={count>0||undefined} style={{height:count?(18+82*Math.sqrt(count/max))+'%':'1px'}}/>)}
  </div>;
}

export default function ExchangeSignal({rows,tasks,research,waiting,selectedId,onPick,offline,now}){
  const [tuned,setTuned]=useState(null);
  const memory=useRef(new Map());
  const lines=taskStrip(tasks,rows,now,{recent:HOUR});
  const ids=memory.current=laneIndex(lines,[],memory.current);
  const selected=lines.find(line=>line.id===tuned)||lines[0];
  const number=selected?ids.get(selected.id)+1:null;
  const bank=number?Math.floor((number-1)/SOCKETS):0;
  const bySocket=new Map(lines.map(line=>[ids.get(line.id),line]));
  const ordered=[...bySocket].sort(([a],[b])=>a-b);
  const title=line=>line.id===research?.conversationId&&line.state==='running'?(research.task||research.name||line.title):line.title;
  const status=line=>line.state==='running'?(waiting&&line.id===selectedId?'Needs input':'Active'):line.state==='failed'?'Failed':'Finished';
  const detail=selected?laneDigest(rows,selected.id).now:null;
  const current=detail?.text||[detail?.label,detail?.target].filter(Boolean).join(' · ');
  const finished=latestCompletion(rows,now);
  const changeBank=direction=>{
    const match=direction>0?ordered.find(([index])=>index>=(bank+1)*SOCKETS):ordered.findLast(([index])=>index<bank*SOCKETS);
    if(match)setTuned(match[1].id);
  };
  return <section className="exchange-signal" aria-label="Telephone exchange">
    <h2 className="exchange-announce">Line finder</h2>
      <div className="exchange-dial" role="group" aria-label="Line selector">
        {Array.from({length:SOCKETS},(_,index)=>{
          const slot=bank*SOCKETS+index,line=bySocket.get(slot);
          return line?<button key={slot} type="button" className="exchange-socket" style={contactPosition(index)}
            aria-label={'Line '+pad(slot+1)+', '+title(line)+', '+status(line)} aria-pressed={line.id===selected?.id}
            title={title(line)+' · '+status(line)} onClick={()=>setTuned(line.id)}>{slot+1}</button>:
            <span key={slot} className="exchange-socket vacant" aria-hidden="true" style={contactPosition(index)}>{slot+1}</span>;
        })}
        <div className="exchange-hub" aria-hidden="true">{number?pad(number):'–'}</div>
      </div>
      <div className="exchange-receiver">
        <GlassReflection/>
        <div className="exchange-state" data-state={selected?status(selected):'Idle'}><i aria-hidden="true"/>{selected?status(selected):'On hook'}<span>{tasks.length} live</span></div>
        {selected?<><h3 title={title(selected)}>{title(selected)}</h3>
          <p title={current}>{current||(selected.state==='running'?'Waiting for the first visible step.':'No step details in the last hour.')}</p>
          <button className="exchange-open" type="button" onClick={()=>onPick(selected)}>Open {selected.kind==='research'?'research':'chat'}<ArrowUpRight size={13} aria-hidden="true"/></button>
        </>:<h3>No recent calls</h3>}
        {selected&&<footer>
      <Traffic rows={rows} lane={selected.id} now={now}/>
      <div className="exchange-scale"><time>{timeOf(now-HOUR)}</time><span>Line traffic</span><time>{timeOf(now)}</time></div>
        </footer>}
      </div>
      {selected&&ordered.at(-1)[0]>=SOCKETS&&<div className="exchange-banks"><button type="button" aria-label="Previous bank" disabled={ordered[0][0]>=bank*SOCKETS} onClick={()=>changeBank(-1)}><ChevronLeft size={14}/></button>
        <span>Bank {bank+1}</span><button type="button" aria-label="Next bank" disabled={ordered.at(-1)[0]<(bank+1)*SOCKETS} onClick={()=>changeBank(1)}><ChevronRight size={14}/></button></div>}
    {offline&&<p className="exchange-offline" role="status">Reconnecting to research activity…</p>}
    <span className="exchange-announce" role="status">{finished&&`${finished.title||finished.source} ${finished.status==='error'?'failed':'finished'}.`}</span>
  </section>;
}
