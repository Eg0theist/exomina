// The host for every scene theme, built in or live. The theme supplies colours,
// a few words and a drawing script; this file owns the readable parts (work feed,
// state, research) and hands the script a canvas in a background worker. The
// script is told when work happened and what kind, never what it said.
import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {resolveTheme} from '../desktop/themes.mjs';
import {sceneWorkerSource} from '../desktop/live-themes.mjs';
import {api} from './transport.js';
import {nightshiftSize} from './nightshift.js';
import {useWorkHour,workStamp} from './work-hour.js';
import useFollowScroll from './useFollowScroll.js';
import {useLiveThemes} from './live-themes.js';
import penumbra from './scenes/penumbra.scene.js?raw';
import {ArrowUpRight,Bot,Brain,FilePen,FileText,Flag,Globe2,Image,MessageSquareText,Monitor,Orbit,Search,Sparkles,Terminal,Wrench} from 'lucide-react';
import {LANE_TURNS,duration,laneDigest,laneGroups,laneIndex,latestCompletion,rowCategory,taskStrip} from './scene-feed.js';
import './scene-theme.css';
import './scene-feed.css';
import SceneSignal from './SceneSignal.jsx';
import TimetableSignal from './TimetableSignal.jsx';
import MeterSignal from './MeterSignal.jsx';
import MeridianSignal from './MeridianSignal.jsx';
import ExchangeSignal from './ExchangeSignal.jsx';
import SceneVideo from './SceneVideo.jsx';

const BUILT_IN={penumbra};
// Signal draws the work into the scene; Log is the detailed stream; Conversation is the chat itself.
const VIEW_KEY='exomina.scene.view',VIEWS=['signal','stream','conversation'];
const savedView=()=>{try{const value=localStorage.getItem(VIEW_KEY);return VIEWS.includes(value)?value:'signal';}catch{return 'signal';}};
const clock=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';
const statusLabel={running:'in progress',done:'done',recorded:'',error:'failed',denied:'not allowed',stopped:'stopped',unknown:'unconfirmed'};
export const scenePulses=(rows,now=Date.now())=>rows.map(row=>({id:row.id,at:workStamp(row)||now,kind:row.kind,source:row.source==='R&D'?'research':'chat',status:row.status,live:row.live===true}));

// Every task, research included, takes one turn of the accent hue, so no two lanes share a colour.
// Lightness and chroma have a floor, so themes with a pale accent still give each task a colour of its own.
const laneStyle=(lanes,id)=>({'--lane':`oklch(from var(--t-accent) max(l, 0.72) max(c, 0.13) calc(h + ${LANE_TURNS[(lanes.get(id)||0)%LANE_TURNS.length]}))`});
const STEP_ICON={read:FileText,write:FilePen,execute:Terminal,search:Search,web:Globe2,browser:Globe2,desktop:Monitor,memory:Brain,image:Image,agent:Bot,app:Sparkles,tool:Wrench,note:MessageSquareText,status:MessageSquareText,plan:Flag,thinking:Orbit};
const StepIcon=({row,size=12})=>{const Icon=STEP_ICON[rowCategory(row)]||Wrench;return <Icon size={size} strokeWidth={1.8} aria-hidden="true"/>;};
const glyph=task=>task.kind==='research'?'✦':(String(task.title||'').trim().match(/[\p{L}\p{N}]/u)?.[0]||'•').toUpperCase();
const nowText=row=>!row?'':row.text?row.text.replace(/\s+/g,' '):[row.label,row.target].filter(Boolean).join(' · ');
const isResearch=row=>row.source==='R&D'||row.kind==='research';

// One card per task: who it is, what it is doing this moment, and the shape of its recent steps.
// Clicking a card shows only that task in the stream; the arrow opens its chat.
function TaskStrip({strip,lanes,now,rows,selectedId,focus,onFocus,onPick}){
  if(!strip.length)return null;
  return <ul className="scene-tasks" aria-label="Tasks" data-focus={focus||undefined}>{strip.map(task=>{
    const started=Date.parse(task.startedAt),digest=laneDigest(rows,task.id);
    const meta=task.state==='running'?(Number.isFinite(started)?duration(now-started):'running'):task.state==='failed'?'stopped':`done${task.took!=null?' · '+duration(task.took):''}`;
    const current=task.state==='running'?digest.now:null;
    return <li key={task.id} style={laneStyle(lanes,task.id)}>
      <button type="button" className="scene-task" data-state={task.state} data-current={task.id===selectedId||undefined} aria-pressed={focus===task.id} onClick={()=>onFocus(focus===task.id?null:task.id)} title={focus===task.id?'Show every task':'Show only this task'}>
        <i aria-hidden="true" data-glyph={task.state==='done'?'✓':task.state==='failed'?'!':glyph(task)}/><span>{task.title}</span><small>{meta}</small>
        <em className="scene-task-now">{current?<><StepIcon row={current} size={11}/><q>{nowText(current)}</q></>:<q>{task.state==='running'?'Starting…':`${digest.steps} step${digest.steps===1?'':'s'}`}</q>}</em>
        <b className="scene-trace" aria-hidden="true">{digest.trace.map(step=><s key={step.id} data-cat={step.cat} data-status={step.status} data-live={step.live||undefined}/>)}</b>
      </button>
      <button type="button" className="scene-task-open" aria-label={`Open ${task.title}`} title={`Open ${task.title}`} onClick={()=>onPick(task)}><ArrowUpRight size={13}/></button></li>;})}
  </ul>;
}

function Feed({rows,tasks,live,words,selectedId,offline,onConversation,onPick,laneMemory}){
  const follow=useFollowScroll(true,selectedId,{intentOnly:true}),[now,setNow]=useState(Date.now),opened=useRef(Date.now());
  const hasRunning=Boolean(live||tasks?.some(t=>t.state==='running'));
  useEffect(()=>{
    const sync=()=>{if(!document.hidden)setNow(Date.now());};
    const timer=setInterval(sync,hasRunning?1000:15000);
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  },[hasRunning]);
  const shown=rows.slice(-60),stamp=workStamp(shown.at(-1)),seconds=Number.isFinite(stamp)?Math.max(0,Math.floor((now-stamp)/1000)):null;
  // Colours stick to their task for as long as it is in view, even when others start or finish.
  const lanes=laneMemory.current=laneIndex(tasks,shown,laneMemory.current),strip=taskStrip(tasks,shown,now),finished=latestCompletion(shown,now);
  const doneCount=rows.filter(row=>row.kind==='done'&&row.status==='done').length;
  const fresh=row=>workStamp(row)>=opened.current-1500;
  const [focus,setFocus]=useState(null),focusTask=strip.find(task=>task.id===focus);
  // A focus on a task that has left the strip falls back to every task.
  useEffect(()=>{if(focus&&!focusTask)setFocus(null);},[focus,focusTask]);
  const visible=focusTask?shown.filter(row=>row.lane===focus):shown,many=new Set(visible.map(row=>row.lane)).size>1;
  const state=tasks.length>1?`${tasks.length} ${words.tasks||'tasks running'}`:live?words.working||'Working':words.idle||'Standing by';
  return <section className="scene-feed" aria-label="Live work stream" data-tasks={tasks.length}>
    <header>
      <div className="scene-feed-title"><span>{words.heading||'The work, as it happens'}</span><span data-live={live}>{live&&<i aria-hidden="true"/>}{state}</span></div>
      <TaskStrip strip={strip} lanes={lanes} now={now} rows={shown} selectedId={selectedId} focus={focusTask?focus:null} onFocus={setFocus} onPick={onPick}/>
      {focusTask&&<p className="scene-focus" role="status" style={laneStyle(lanes,focus)}><span>Only</span><b>{focusTask.title}</b><button type="button" onClick={()=>setFocus(null)}>Show every task</button></p>}
      {finished&&<p key={finished.id} className="scene-feed-flash" role="status" data-status={finished.status} style={laneStyle(lanes,finished.lane)}>
        <b>{finished.status==='error'?'Stopped':words.done||'Finished'}</b><span>{finished.title||finished.source}</span>{finished.took!=null&&<small>{duration(finished.took)}</small>}</p>}
    </header>
    <div className="scene-feed-scroll" ref={follow.ref} onScroll={follow.onScroll} onWheel={follow.onIntent} onPointerDown={follow.onIntent} onTouchStart={follow.onIntent} onKeyDown={follow.onIntent} tabIndex={0} aria-label="Recent work activity">
      <ol className="scene-stream">{laneGroups(visible).map(group=><li key={group.id} className="scene-group" data-many={many||undefined} style={laneStyle(lanes,group.lane)}>
        {many&&<div className="scene-lane-mark" aria-hidden="true"><i data-glyph={glyph({title:group.title,kind:group.rows[0]?.source==='R&D'?'research':'chat'})}/><span>{group.title}</span><time>{clock(group.from)}{clock(group.to)!==clock(group.from)?' – '+clock(group.to):''}</time></div>}
        <ol>{group.rows.map(row=>row.kind==='done'
        ?<li key={row.id} className="scene-row kind-done" data-status={row.status} data-fresh={fresh(row)||undefined}>
          <time dateTime={row.at||undefined}>{clock(row.at)}</time>
          <div className="scene-done"><b>{row.status==='error'?'Stopped with a problem':words.done||'Finished'}</b><span>{row.title||row.source}</span>{row.took!=null&&<small>took {duration(row.took)}</small>}</div>
        </li>
        :<li key={row.id} className={`scene-row kind-${row.kind}`} data-cat={rowCategory(row)} data-status={row.status} data-live={row.live} data-fresh={fresh(row)||undefined} data-source={isResearch(row)?'research':'chat'}>
          <time dateTime={row.at||undefined}>{clock(row.at)}</time>
          <span className="scene-glyph" aria-hidden="true"><StepIcon row={row}/></span>
          <div>{row.text?<p>{row.text}</p>:<p>{row.label}{row.target&&<code>{row.target}</code>}</p>}
            {row.kind!=='note'&&statusLabel[row.status]&&<small>{statusLabel[row.status]}</small>}</div>
        </li>)}</ol></li>)}</ol>
      {!shown.length&&<p className="scene-feed-empty">{live?'Work is in progress. Its next visible update will appear here.':'Nothing in the last hour. Visible progress and tool activity appear here when work starts.'}</p>}
    </div>
    <footer><span>{offline?'R&D activity unavailable. Reconnecting…':seconds!==null?`Last visible update ${seconds<60?seconds+'s':Math.floor(seconds/60)+'m'} ago`:live?'Waiting for the first visible update':'Ready for the next task'}{doneCount>0&&<em> · {doneCount} finished this hour</em>}</span>
      {follow.paused?<button type="button" onClick={follow.resume}>Follow live ↓</button>:<button type="button" onClick={onConversation}>Read conversation ↗</button>}</footer>
  </section>;
}

function Scene({appearance,theme,hud,working,waiting,message,privateChat,onOpenRnd,onOpenChat,selectedId,selectedTitle,others,scrollTarget,needsInput,announceRef}){
  const [frameTarget,setFrameTarget]=useState(null);
  useEffect(()=>{setFrameTarget(document.querySelector('.app-frame'));},[]);
  // A portal changing containers remounts its video and worker. The visor uses
  // one window backdrop for both HUD states; CSS handles the framing change.
  const windowBackdrop=theme.chrome==='visor'||theme.chrome==='meridian';
  const backdropTarget=windowBackdrop?frameTarget:null;
  const holder=useRef(null),worker=useRef(null),latest=useRef({}),laneMemory=useRef(new Map());
  const [view,setViewState]=useState(savedView),[target,setTarget]=useState(null),[problem,setProblem]=useState('');
  const [nativeLayout,setNativeLayout]=useState(null);
  const setView=next=>{setViewState(next);if(next!=='conversation')try{localStorage.setItem(VIEW_KEY,next);}catch{/* The choice simply resets next time. */}};
  const {state,program,rows,tasks,offline,now}=useWorkHour({working,waiting,message,privateChat,selectedId,selectedTitle,others});
  const shownView=privateChat||needsInput?'conversation':view;
  const source=theme.sceneSource||BUILT_IN[theme.scene]||'';
  const reduced=appearance.motion==='reduced';
  const pulses=scenePulses(rows),pulseKey=pulses.map(pulse=>pulse.id+pulse.status).join('|');
  const sceneState={mode:state.mode,full:!!hud,colors:theme.colors,tasks:tasks.length};
  const stateKey=JSON.stringify(sceneState);
  latest.current={sceneState,pulses,reduced};
  // The scroll box mounts only after the workspace finishes loading, so a restart can begin with it missing: look again after every render.
  useEffect(()=>{const next=hud?scrollTarget?.current||null:null;setTarget(previous=>previous===next?previous:next);});
  useEffect(()=>{
    setProblem('');setNativeLayout(null);const box=holder.current;if(!box||!source)return;
    let run,url,dead=false,frame=0,pointer=null;const canvas=document.createElement('canvas');canvas.className='scene-field';canvas.setAttribute('aria-hidden','true');box.replaceChildren(canvas);box.dataset.scene='starting';
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    const size=()=>{const rect=box.getBoundingClientRect(),fit=nightshiftSize(rect.width,rect.height,window.devicePixelRatio);return {width:rect.width||1,height:rect.height||1,ratio:fit.ratio};};
    let shown=true;const live=()=>({...latest.current.sceneState,reduced:latest.current.reduced||motion.matches,visible:shown&&!document.hidden});
    try{
      url=URL.createObjectURL(new Blob([sceneWorkerSource(source)],{type:'text/javascript'}));run=new Worker(url,{name:'exomina-scene'});
      run.onmessage=event=>{if(dead)return;if(event.data?.type==='ready'){box.dataset.scene='ready';const layout=event.data.signalLayout;setNativeLayout(['timetable','exchange'].includes(layout)?layout:null);}if(event.data?.type==='error'){box.dataset.scene='failed';setProblem(String(event.data.message||'The scene stopped.'));}};
      run.onerror=event=>{event.preventDefault?.();if(!dead){box.dataset.scene='failed';setProblem(String(event.message||'The scene could not start.'));}};
      const surface=canvas.transferControlToOffscreen();
      run.postMessage({type:'init',canvas:surface,size:size(),state:live(),pulses:latest.current.pulses},[surface]);
    }catch(error){box.dataset.scene='failed';setProblem(String(error?.message||error));}
    const send=value=>{try{run?.postMessage(value);}catch{/* A stopped scene simply stays still. */}};
    worker.current={send,live};
    const observer=new ResizeObserver(()=>send({type:'size',size:size()}));observer.observe(box);
    const refresh=()=>send({type:'state',state:live()});
    const move=event=>{const rect=box.getBoundingClientRect();pointer={x:event.clientX-rect.left,y:event.clientY-rect.top};if(!frame)frame=setTimeout(()=>{frame=0;send({type:'pointer',pointer});},40);};
    const leave=()=>send({type:'pointer',pointer:null});
    document.addEventListener('visibilitychange',refresh);motion.addEventListener('change',refresh);window.addEventListener('pointermove',move,{passive:true});document.documentElement.addEventListener('pointerleave',leave);
    const unsubscribe=api.onEvent?.(event=>{if(event.type==='companion.visibility'){shown=event.visible===true;refresh();}});
    return()=>{dead=true;worker.current=null;clearTimeout(frame);observer.disconnect();document.removeEventListener('visibilitychange',refresh);motion.removeEventListener('change',refresh);window.removeEventListener('pointermove',move);document.documentElement.removeEventListener('pointerleave',leave);unsubscribe?.();run?.terminate();if(url)URL.revokeObjectURL(url);canvas.remove();};
  },[source,theme.generation,backdropTarget]);
  useEffect(()=>{worker.current?.send({type:'state',state:worker.current.live()});},[stateKey,reduced]);
  useEffect(()=>{worker.current?.send({type:'pulses',pulses:latest.current.pulses});},[pulseKey]);
  // While the stream is on screen it announces finished chats itself, so the app's own notice stays quiet.
  const streaming=!!(hud&&(shownView==='signal'||shownView==='stream'&&target));
  useEffect(()=>{if(!announceRef)return;announceRef.current=streaming;return()=>{announceRef.current=false;};},[announceRef,streaming]);
  const words=theme.words||{},live=tasks.length>0||working||program?.status==='running';
  const pick=task=>{if(task.kind==='research')onOpenRnd?.();else if(task.id===selectedId)setView('conversation');else onOpenChat?.(task.id);};
  const [geometry,setGeometry]=useState(null);
  const meter=theme.signal==='meter',meridian=theme.signal==='meridian';
  const NativeSignal=meridian?MeridianSignal:meter?MeterSignal:nativeLayout==='exchange'?ExchangeSignal:nativeLayout==='timetable'?TimetableSignal:null;
  const background=<>{theme.video&&<SceneVideo media={theme.video} reduced={reduced} onProblem={setProblem} centered={!!NativeSignal} hud={hud} focus={theme.meter?.glass} onGeometry={meter||meridian?setGeometry:undefined}/>}<div className="scene-holder" ref={holder}/></>;
  return <div className="scene-theme" data-signal={state.mode} data-view={hud?shownView:undefined} data-layout={meridian?"meridian":meter?"meter":nativeLayout||undefined}>
    {windowBackdrop
      ? backdropTarget&&createPortal(<div className="scene-window-background" aria-hidden="true">{background}</div>,backdropTarget)
      : background}
    {hud&&<>{!meridian&&<div className="scene-signature" aria-hidden="true"><span>{words.signature||theme.name}</span><span>{words.strap||''}</span></div>}
      <nav className="scene-view-switch" aria-label="View"><button type="button" aria-pressed={shownView==='signal'} disabled={privateChat||needsInput} onClick={()=>setView('signal')} title="The work, drawn into the scene">Signal</button><button type="button" aria-pressed={shownView==='stream'} disabled={privateChat||needsInput} onClick={()=>setView('stream')} title="Every step, in detail">Log</button><button type="button" aria-pressed={shownView==='conversation'} onClick={()=>setView('conversation')}>Conversation</button>{needsInput&&<span>Your answer is needed</span>}</nav>
      {meridian
        ?(<MeridianSignal meter={theme.meter} geometry={geometry} reduced={reduced} words={words} rows={rows} tasks={tasks} research={program} researchAt={state.snapshotAt} waiting={waiting} selectedId={selectedId} onPick={pick} onOpenRnd={onOpenRnd} onView={setView} view={shownView} privateChat={privateChat} needsInput={needsInput} offline={offline} heading={words.heading} now={now} mode={state.mode} metrics={{completed:state.completed,sources:state.sources,files:state.files}} usage={state.usage}/>)
        :(shownView==='signal'&&(NativeSignal?<NativeSignal meter={theme.meter} geometry={geometry} reduced={reduced} words={words} rows={rows} tasks={tasks} research={program} researchAt={state.snapshotAt} waiting={waiting} selectedId={selectedId} onPick={pick} onOpenRnd={onOpenRnd} onView={setView} view={shownView} privateChat={privateChat} needsInput={needsInput} offline={offline} heading={words.heading} now={now}/>:<SceneSignal rows={rows} tasks={tasks} lanes={laneMemory.current=laneIndex(tasks,rows.slice(-60),laneMemory.current)} colors={theme.colors} mode={state.mode} waiting={waiting} words={words} selectedId={selectedId} reduced={reduced} onPick={pick} live={live} feed={theme.feed||'right'} style={theme.signal==='avenue'?'reflections':theme.signal==='visor'?'visor':'rings'}/>))}
      {shownView==='stream'&&target&&createPortal(<Feed rows={rows} tasks={tasks} live={live} words={words} selectedId={selectedId} offline={offline} onConversation={()=>setView('conversation')} onPick={pick} laneMemory={laneMemory}/>,target)}
      <aside className="scene-readout" aria-label="Current state">
        <div className="scene-state"><i data-mode={state.mode}/><span>{waiting?words.waiting||'Your attention is needed':tasks.length>1?`${tasks.length} tasks in progress`:working?'Conversation in progress':program?.status==='running'?'Research in progress':tasks.length?'Another chat in progress':words.idle||'Standing by'}</span></div>
        {problem&&<p className="scene-problem" role="status">This theme’s scene stopped: {problem}</p>}
        {theme.pending&&<p className="scene-problem" role="status">This live theme is not available. Choose another in Appearance, or turn its feature back on.</p>}
        {program&&<section><span className="scene-label">Research & development · {program.status}</span>
          <h2>{program.task||program.name}</h2>{program.reason&&<p>{program.reason}</p>}
          <div className="scene-metrics"><span><b>{state.completed}</b> tasks closed</span><span><b>{state.sources}</b> sources kept</span>{state.files!==null&&<span><b>{state.files}</b> files to review</span>}</div>
          {state.usage.map((item,index)=><div className="scene-allowance" key={index}><span>{item.label}</span><span>{item.remaining}% left · stops at {item.reserve}%</span></div>)}
          <button type="button" onClick={onOpenRnd}>Open research ↗</button></section>}
      </aside></>}
  </div>;
}

export default function SceneTheme(props){
  useLiveThemes();
  const [dark,setDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(()=>{const query=window.matchMedia('(prefers-color-scheme: dark)'),update=()=>setDark(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  const theme=resolveTheme(props.appearance,dark);
  return theme.effect==='scene'?<Scene key={theme.id} {...props} theme={theme}/>:null;
}
