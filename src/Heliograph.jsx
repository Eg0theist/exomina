import React,{useEffect,useRef,useState} from 'react';
import {resolveTheme} from '../desktop/themes.mjs';
import {api} from './transport.js';
import {startHeliograph,helioRays,helioSlotAt,helioLine,helioClock,helioGeometry,helioWork,helioLaneColor,helioOrbits} from './heliograph.js';
import {LANE_TURNS,duration,laneIndex} from './scene-feed.js';
import {useWorkHour,workStamp as stamp} from './work-hour.js';
import './heliograph.css';

function Dial({appearance,theme,hud:bare,working,waiting,message,privateChat,onOpenRnd,selectedId,selectedTitle,others,needsInput}){
  const root=useRef(null),canvas=useRef(null),engine=useRef(null),sceneRef=useRef({}),geometry=useRef(helioGeometry(1,1));
  const [view,setView]=useState('dial'),[focus,setFocus]=useState(null),[laneFocus,setLaneFocus]=useState(null),laneMemory=useRef(new Map());
  const {state,program,rows,tasks,day,offline,now,redraw}=useWorkHour({working,waiting,message,privateChat,selectedId,selectedTitle,others});
  // Every task keeps one colour while it is on the dial, the same turn of the accent the work stream uses.
  const recent=rows.filter(row=>now-stamp(row)<3420000),lanes=laneMemory.current=laneIndex(tasks,recent,laneMemory.current);
  const laneColors=new Map([...lanes].map(([id,index])=>[id,helioLaneColor(theme.colors.accent,LANE_TURNS[index%LANE_TURNS.length])]));
  const orbits=helioOrbits(rows,tasks,lanes,now),focusOrbit=orbits.find(orbit=>orbit.lane===laneFocus)||null;
  useEffect(()=>{if(laneFocus&&!focusOrbit)setLaneFocus(null);},[laneFocus,focusOrbit]);
  const shown=privateChat||needsInput?'conversation':view;
  const rays=helioRays(rows,now,geometry.current.slots),pointed=focus===null?null:rays.find(ray=>ray.slot===focus)||null;
  sceneRef.current={mode:state.mode,rows,day,quiet:!bare||shown!=='dial',focus:pointed?.slot??null,orbits,laneColors,laneFocus:focusOrbit?.lane??null};
  const orbitKey=orbits.map(orbit=>orbit.lane+':'+orbit.running+':'+(orbit.done?.at||'')+':'+orbit.steps.length).join('|');

  useEffect(()=>{
    const run=startHeliograph(canvas.current,{motion:appearance.motion,colors:theme.colors,scene:()=>sceneRef.current,
      onGeometry:g=>{geometry.current=g;const style=root.current?.style;if(style){style.setProperty('--hx',g.cx+'px');style.setProperty('--hy',g.cy+'px');style.setProperty('--hr',g.R+'px');style.setProperty('--ho',g.outer+'px');}redraw();},
      subscribeVisibility:callback=>api.onEvent?.(event=>{if(event.type==='companion.visibility')callback(event.visible===true);})});
    engine.current=run;return()=>{run.stop();engine.current=null;};
  },[appearance.motion,theme.colors.ink,theme.colors.accent,theme.colors.danger,theme.colors.warn]);
  const signature=rows.length+':'+(rows.at(-1)?.id||'')+':'+(rows.at(-1)?.text?.length||0)+':'+(rows.at(-1)?.status||'');
  useEffect(()=>engine.current?.refresh(),[state.mode,bare,shown,signature,pointed?.slot,orbitKey,focusOrbit?.lane]);
  // Point at a ray to read it in full.
  useEffect(()=>{
    if(!bare||shown!=='dial')return setFocus(null);
    const move=event=>{
      if(event.target?.closest?.('.composer-region,.helio-corner'))return setFocus(null);
      const box=canvas.current?.getBoundingClientRect();if(!box)return;
      setFocus(helioSlotAt(event.clientX-box.left,event.clientY-box.top,geometry.current));
    };
    const leave=()=>setFocus(null);window.addEventListener('pointermove',move);document.addEventListener('pointerleave',leave);
    return()=>{window.removeEventListener('pointermove',move);document.removeEventListener('pointerleave',leave);};
  },[bare,shown]);

  const work=helioWork(rows,{working:state.mode==='working'}),liveRow=rows.findLast(row=>row.live&&!["note","status"].includes(row.kind));
  const lastRow=rows.at(-1),prose=rows.findLast(row=>row.text||row.kind==='plan'),tool=rows.findLast(row=>row.kind==='tool');
  const trace=!pointed&&tool&&(tool.live||!prose||stamp(tool)>=stamp(prose))?tool:null;
  const line=pointed?pointed.text:waiting?'A question is waiting for you.':prose?helioLine(prose.text||prose.label,240):state.mode==='working'?'Working. Nothing to show yet.':'No work, no light.';
  const status=pointed?`${helioClock(pointed.at)} · ${pointed.source}${pointed.count>1?` · one of ${pointed.count} here`:''}`:waiting?'Your turn':state.mode==='working'?`${work.doing}${(liveRow||prose||lastRow)?.source?' · '+(liveRow||prose||lastRow).source:''}`:lastRow?`Quiet since ${helioClock(stamp(lastRow))}`:'Nothing this hour';
  return <div className="helio" ref={root} data-mode={state.mode} data-view={bare?shown:undefined}>
    <canvas ref={canvas} className="helio-dial" aria-hidden="true"/>
    {bare&&<>
      {shown==='dial'&&<div className="helio-heart" data-pointed={pointed?'true':undefined}>
        <p className="helio-status">{status}</p>
        <p className="helio-line" data-size={line.length<=70?'l':line.length<=150?'m':'s'}>{line}</p>
        {trace&&<p className="helio-trace">{trace.label}{trace.target&&<code>{trace.target}</code>}</p>}
        {!pointed&&work.tally&&<p className="helio-tally">This hour: {work.tally}</p>}
      </div>}
      {shown==='dial'&&<div className="helio-corner helio-legend">
        <p className="helio-name">Heliograph</p>
        <p>The hand turns once an hour and writes what happens, at the minute it happens. An hour later it writes over it.</p>
        {orbits.length>1||orbits.some(orbit=>orbit.done)?<>
          <p>Each task writes in its own colour and circles inside the dial: its arc is when it worked this hour, each dot a step.</p>
          <ul className="helio-tasks" aria-label="Tasks on the dial" data-focus={focusOrbit?.lane||undefined}>{orbits.map(orbit=>{
            const started=orbit.running?now-orbit.start:null;
            return <li key={orbit.lane} style={{'--lane':laneColors.get(orbit.lane)}}><button type="button" aria-pressed={focusOrbit?.lane===orbit.lane} data-state={orbit.running?'running':orbit.done?.status==='error'?'failed':'done'} onClick={()=>setLaneFocus(focusOrbit?.lane===orbit.lane?null:orbit.lane)} title={focusOrbit?.lane===orbit.lane?'Show every task':'Show only this task on the dial'}>
              <i aria-hidden="true"/><span>{orbit.title}</span><small>{orbit.running?duration(started):orbit.done?(orbit.done.status==='error'?'stopped':'done')+(orbit.done.took!=null?' · '+duration(orbit.done.took):''):'earlier'}</small></button></li>;})}</ul>
        </>:<p className="helio-key"><i data-tone="chat"/>this chat<i data-tone="rnd"/>R&D<i data-tone="fail"/>failed</p>}
        <p>The outer ring is today, hour by hour. Point at a line to read it.</p>
      </div>}
      {shown==='dial'&&(program||offline)&&<section className="helio-corner helio-rnd" aria-label="Background research">
        {offline&&<p className="helio-kicker">R&D can’t be reached right now.</p>}
        {program&&<>
          <p className="helio-kicker">{program.status==='running'?'Meanwhile, R&D is on':`R&D is ${program.status}`}</p>
          <h2>{program.task||program.name}</h2>
          {program.reason&&<p>{program.reason}</p>}
          <p className="helio-sum">{state.completed} {state.completed===1?'task':'tasks'} closed, {state.sources} {state.sources===1?'source':'sources'} kept{state.files!==null&&<>, {state.files} {state.files===1?'file':'files'} for you to review</>}.</p>
          {state.usage.map((item,i)=><p className="helio-sum helio-allowance" key={i}>{item.label}: {item.remaining}% left. It stops at {item.reserve}%.</p>)}
          <button type="button" onClick={onOpenRnd}>Open R&D <span aria-hidden="true">↗</span></button>
        </>}
      </section>}
      <div className="helio-corner helio-controls">
        {privateChat?<span>Temporary chats are never written on the dial.</span>:needsInput?<span>A question needs your answer first.</span>:null}
        <button type="button" disabled={privateChat||needsInput} onClick={()=>setView(shown==='dial'?'conversation':'dial')}>{shown==='dial'?'Read the conversation':'Back to the dial'}</button>      </div>
      <ol className="sr-only helio-log" aria-label="The last hour of work">{rays.map(ray=><li key={ray.id} data-slot={ray.slot} data-tone={ray.tone}><time dateTime={new Date(ray.at).toISOString()}>{helioClock(ray.at)}</time> {ray.source}: {ray.text}</li>)}</ol>
    </>}
  </div>;
}

export default function Heliograph(props){
  const [dark,setDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(()=>{const query=window.matchMedia('(prefers-color-scheme: dark)'),update=()=>setDark(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  const theme=resolveTheme(props.appearance,dark);
  return theme.effect==='heliograph'?<Dial {...props} theme={theme}/>:null;
}
