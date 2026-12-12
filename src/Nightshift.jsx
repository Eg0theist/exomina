import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {resolveTheme} from '../desktop/themes.mjs';
import {api} from './transport.js';
import {startNightshift} from './nightshift.js';
import {nightshiftState} from './nightshift-state.js';
import {workSnapshot,workStreamRows} from '../desktop/work-stream.mjs';
import {subscribeResearchStatus, subscribeWorkStream} from './work-stream-subscription.js';
import useFollowScroll from './useFollowScroll.js';
import './nightshift.css';

const clock=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';
const statusLabel={running:'In progress',done:'Done',recorded:'Recorded',error:'Failed',denied:'Not allowed',stopped:'Stopped',unknown:'Unconfirmed'};

function WorkStream({sources,selectedId,unavailable,onConversation}){
  const rows=workStreamRows(sources),live=sources.some(source=>source.snapshot?.running);
  const follow=useFollowScroll(true,selectedId,{intentOnly:true}),[now,setNow]=useState(Date.now);
  useEffect(()=>{
    const sync=()=>{if(!document.hidden)setNow(Date.now());};
    const timer=setInterval(sync,live?1000:15000);
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[live]);
  const last=rows.at(-1),stamp=Date.parse(last?.at),seconds=Number.isFinite(stamp)?Math.max(0,Math.floor((now-stamp)/1000)):null;
  return <section className="nightshift-feed" aria-label="Live work stream">
    <header className="nightshift-feed-heading"><div><span className="nightshift-label">LIVE WORK</span><h1>The work, as it happens.</h1></div><span className="nightshift-feed-signal" data-live={live}>{live?'WORKING':'STANDING BY'}</span></header>
    <div className="nightshift-feed-sources">{sources.map(source=><span key={source.id}><i data-live={source.snapshot?.running}/>{source.label}</span>)}</div>
    <div className="nightshift-feed-scroll" ref={follow.ref} onScroll={follow.onScroll} onWheel={follow.onIntent} onPointerDown={follow.onIntent} onTouchStart={follow.onIntent} onKeyDown={follow.onIntent} tabIndex={0} aria-label="Recent work activity">
      <ol>{rows.map(row=><li key={row.id} className={`nightshift-feed-row kind-${row.kind}`} data-status={row.status} data-live={row.live}>
        <div className="nightshift-feed-meta"><time dateTime={row.at||undefined}>{clock(row.at)}</time><span>{row.source}</span><span>{row.kind==='note'?'Update':statusLabel[row.status]||'Update'}</span></div>
        {row.text?<p>{row.text}</p>:<><p>{row.label}</p>{row.target&&<code>{row.target}</code>}</>}
      </li>)}</ol>
      {!rows.length&&<p className="nightshift-feed-empty">{live?'Work is in progress. Its next visible update will appear here.':'Visible progress reports and tool activity will appear here when work starts.'}</p>}
    </div>
    <footer className="nightshift-feed-footer"><span>{unavailable?'R&D activity unavailable. Reconnecting…':seconds!==null?`Last visible update ${seconds<60?seconds+'s':Math.floor(seconds/60)+'m'} ago${live?' · work continues':''}`:live?'Waiting for the first visible update':'Ready for the next task'}</span>{follow.paused?<button type="button" onClick={follow.resume}>Follow live ↓</button>:<span className="nightshift-following">Following live ↓</span>}</footer>
    <div className="nightshift-feed-caption">Progress reports · tools · results <button type="button" onClick={onConversation}>Read conversation ↗</button></div>
  </section>;
}

function NightshiftScene({appearance,theme,hud,working,waiting,message,privateChat,onOpenRnd,selectedId,scrollTarget,needsInput}){
  const canvas=useRef(null),engine=useRef(null),mode=useRef('idle');
  const [runtime,setRuntime]=useState({}),[unavailable,setUnavailable]=useState(false);
  const [view,setView]=useState('stream'),[target,setTarget]=useState(null),[background,setBackground]=useState(null),[feedUnavailable,setFeedUnavailable]=useState(false);
  const shownView=privateChat||needsInput?'conversation':view;
  useEffect(()=>{setTarget(hud?scrollTarget?.current:null);},[hud,selectedId,scrollTarget]);
  useEffect(() => {
    if (!hud || privateChat) {
      return;
    }
    return subscribeResearchStatus({
      invoke: api.invoke,
      onEvent: api.onEvent,
      publish: next => {
        setRuntime(next);
        setUnavailable(false);
      },
      unavailable: () => {
        setRuntime({});
        setUnavailable(true);
      },
    });
  }, [hud, privateChat]);
  const state=nightshiftState({runtime:hud?runtime:{},working,waiting,message,privateChat});mode.current=state.mode;
  const researchId=!privateChat?state.program?.conversationId:null;
  useEffect(()=>{
    setBackground(null);setFeedUnavailable(false);
    if(!hud||shownView!=='stream'||!researchId||researchId===selectedId)return;
    return subscribeWorkStream({id:researchId,invoke:api.invoke,onEvent:api.onEvent,publish:next=>{setBackground(next);setFeedUnavailable(false);},unavailable:()=>setFeedUnavailable(true)});
  },[hud,shownView,researchId,selectedId]);
  const sources=[{id:selectedId||'conversation',label:selectedId===researchId?'R&D':'Conversation',snapshot:workSnapshot({id:selectedId,messages:message?[message]:[]},{running:working})}];
  if(researchId&&researchId!==selectedId)sources.push({id:researchId,label:'R&D',snapshot:background?.id===researchId?{...background,running:!feedUnavailable&&background.running}:null});
  useEffect(()=>{
    const shared={motion:appearance.motion,ink:theme.colors.ink,mode:()=>mode.current,subscribeVisibility:callback=>api.onEvent?.(event=>{if(event.type==='companion.visibility')callback(event.visible===true);})};
    const run=startNightshift(canvas.current,{...shared,accent:theme.colors.accent,violet:theme.colors.lilac});
    engine.current=run;return()=>{run.stop();engine.current=null;};
  },[appearance.motion,theme.colors.accent,theme.colors.lilac,theme.colors.ink]);
  useEffect(()=>engine.current?.refresh(),[state.mode]);
  return <div className="nightshift-scene" data-signal={state.mode} data-view={hud?shownView:undefined}>
    <canvas ref={canvas} className="nightshift-field" aria-hidden="true"/>
    {hud&&<><div className="nightshift-signature" aria-hidden="true"><span className="nightshift-wordmark">EXOMINA<span> / NIGHTSHIFT</span></span><span>PERSONAL SOFTWARE · LOCAL ORBIT</span></div>
      <nav className="nightshift-view-switch" aria-label="Nightshift view"><button type="button" aria-pressed={shownView==='stream'} disabled={privateChat||needsInput} onClick={()=>setView('stream')}>Live work</button><button type="button" aria-pressed={shownView==='conversation'} onClick={()=>setView('conversation')}>Conversation</button>{needsInput&&<span>Your answer is needed</span>}</nav>
      {shownView==='stream'&&target&&createPortal(<WorkStream sources={sources} selectedId={selectedId} unavailable={feedUnavailable} onConversation={()=>setView('conversation')}/>,target)}
      <aside className="nightshift-readout" aria-label="Live work observatory">
        <div className="nightshift-state"><i data-mode={state.mode}/><span>{waiting?'Your attention is needed':working?'Conversation in progress':state.program?.status==='running'?'Research in progress':'Standing by'}</span><span className="nightshift-live">LIVE STATE</span></div>
        {unavailable&&<p className="nightshift-offline">R&D status unavailable</p>}
        {state.program&&<section className="nightshift-research"><div className="nightshift-label"><span>RESEARCH & DEVELOPMENT</span><span>{state.program.status}</span></div>
          <h2>{state.program.task||state.program.name}</h2><p className="nightshift-reason">{state.program.reason}</p>
          <div className="nightshift-metrics"><span><b>{state.completed.toString().padStart(2,'0')}</b>candidate tasks</span><span><b>{state.sources.toString().padStart(2,'0')}</b>sources retained</span>{state.files!==null&&<span><b>{state.files.toString().padStart(2,'0')}</b>files to review</span>}</div>
          {state.usage.length>0&&<div className="nightshift-allowance">{state.usage.map((item,i)=><div key={i}><span>{item.label}</span><span>{item.remaining}% left / {item.reserve}% reserve</span></div>)}<small>Snapshot {clock(state.snapshotAt)} · checked before each step</small></div>}
          {state.recent.length>0&&<ol className="nightshift-recent">{state.recent.map((item,i)=><li key={i}><time>{clock(item.at)}</time><span>{item.title}</span></li>)}</ol>}
          <button type="button" onClick={onOpenRnd}>Open research <span aria-hidden="true">↗</span></button>
        </section>}      </aside></>}
  </div>;
}

export default function Nightshift(props){
  const [dark,setDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(()=>{const query=window.matchMedia('(prefers-color-scheme: dark)'),update=()=>setDark(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  const theme=resolveTheme(props.appearance,dark);
  return theme.effect==='nightshift'?<NightshiftScene {...props} theme={theme}/>:null;
}
