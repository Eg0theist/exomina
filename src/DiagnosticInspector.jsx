import {replyTimeline} from '../desktop/run-timeline.mjs';
import React, {memo,useEffect,useId,useMemo,useRef,useState} from 'react';
import {ChevronRight,Clock3,Gauge,Search} from 'lucide-react';
import {toolActivityState} from '../desktop/activity-visibility.mjs';
import {formatDuration} from '../desktop/describe.mjs';
import './diagnostic-inspector.css';
import {contextMetricsView} from '../desktop/context-metrics.mjs';
import {api} from './transport.js';
import {createSavedDiagnosticSearch,diagnosticFields as fieldsOf,diagnosticSearchText as searchText,diagnosticType as typeOf,diagnosticTerms,diagnosticFieldLimit as FIELD_LIMIT,diagnosticScanLimits} from './diagnostic-search.js';

const PAGE_SIZE=30,EMPTY_STEPS=Object.freeze([]);
const byteCount=value=>Number.isSafeInteger(value)&&value>=0?`${value.toLocaleString()} bytes`:'Unknown';

function HostContextMetrics({value}){
 const latest=value.snapshots.at(-1);
 return <section aria-label="Host request context"><h4>Host request context</h4><p className="diagnostic-note">Text Exomina supplied before each host request to an adapter. Internal model requests and tool loops are not measured here. This excludes provider instructions, native tool schemas, images and earlier session state. Cache markers are hints supplied to the adapter, which may ignore them; they do not establish a cache hit, token use or savings.</p><dl className="diagnostic-timing"><div><dt>Latest prompt</dt><dd>{byteCount(latest.promptBytes)}</dd></div><div><dt>Conversation memory view</dt><dd>{byteCount(latest.treeViewBytes)}</dd></div><div><dt>Session resumed</dt><dd>{latest.resumedSession?'Yes':'No'}</dd></div><div><dt>Cache-marked text</dt><dd>{byteCount(latest.cacheMarkedBytes)}</dd></div></dl><details><summary>{value.requests.toLocaleString()} host {value.requests===1?'attempt':'attempts'} recorded{value.omitted?` · ${value.omitted.toLocaleString()} older snapshots omitted`:''}</summary><ol className="diagnostic-events">{value.snapshots.map(snapshot=><li className="diagnostic-event" key={snapshot.sequence}><p>Attempt {snapshot.sequence} · {snapshot.provider} · {snapshot.lane} · {byteCount(snapshot.promptBytes)} · {snapshot.resumedSession?'resumed session':'new session'}</p><p className="diagnostic-note">Memory view: {byteCount(snapshot.treeViewBytes)}. Cache-marked text: {byteCount(snapshot.cacheMarkedBytes)}{snapshot.cacheMarkedBlocks!==null?` in ${snapshot.cacheMarkedBlocks} blocks`:''}.</p></li>)}</ol></details></section>;
}

const EventRow=memo(function EventRow({step:listed,index,messageId,snippet}){
 const [loaded,setLoaded]=useState(null);
 const current=loaded?.listed===listed&&loaded.messageId===messageId?loaded:null;
 const step=current?.fields?{...listed,...current.fields}:listed;
 const [open,setOpen]=useState(false),state=step.kind==='tool'?toolActivityState(step):step.status||'recorded';
 useEffect(()=>{
  let cancelled=false;
  setLoaded(null);
  if(open&&listed.deferred){
   const publish=value=>{if(!cancelled)setLoaded({listed,messageId,...value});};
   publish({pending:true});
   api.invoke('conversations.step',{messageId,stepId:listed.id,view:'diagnostics'}).then(fields=>publish(fields?{fields}:{missing:true}),()=>publish({failed:true}));
  }
  return()=>{cancelled=true;};
 },[open,listed,messageId]);
 const started=Date.parse(step.startedAt||''),ended=Date.parse(step.endedAt||''),duration=ended-started;
 const time=Number.isFinite(started)?new Date(started).toLocaleTimeString():'';
 const fields=open?fieldsOf(step):[];
 return <li className={`diagnostic-event diagnostic-${state}`}>
  <button type="button" className="diagnostic-event-head" aria-expanded={open} onClick={()=>setOpen(!open)}><span className="diagnostic-index">{index+1}</span><span><strong>{step.name||step.title||step.kind||'Event'}</strong><small>{step.kind||'event'} · {state}{time?' · '+time:''}{Number.isFinite(duration)&&duration>=0?' · '+(formatDuration(duration)||'under 1s'):''}</small></span><ChevronRight size={14} className={open?'is-open':''}/></button>
  {snippet&&<p className="diagnostic-note diagnostic-match">{snippet.label}: {snippet.text}</p>}
  {open&&<div className="diagnostic-event-body">{step.title&&step.name&&<p>{step.title}</p>}{step.target&&<p className="diagnostic-target">{step.target}</p>}{current?.pending&&<p role="status">Loading saved payload…</p>}{current?.missing&&<p>The saved payload is no longer available.</p>}{current?.failed&&<p role="alert">The saved payload could not be read. Close and reopen this event to try again.</p>}{fields.map(({label,text,length})=><section key={label}><h4>{label}</h4><pre tabIndex={0} aria-label={label+' payload'}>{text.slice(0,FIELD_LIMIT)}</pre>{(length||text.length)>FIELD_LIMIT&&<p className="diagnostic-limit">Showing the first {FIELD_LIMIT.toLocaleString()} of {(length||text.length).toLocaleString()} recorded characters.</p>}</section>)}{!fields.length&&!listed.deferred&&<p>No additional payload was recorded for this event.</p>}</div>}
 </li>;
});

/** Inspects existing presentation records. It does not request provider internals. */
export default function DiagnosticInspector({message}){
 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[kind,setKind]=useState('all'),[limit,setLimit]=useState(PAGE_SIZE),resultId=useId();
 const steps=Array.isArray(message?.activity)?message.activity:EMPTY_STEPS,terms=diagnosticTerms(query);
 const owner=useMemo(()=>({messageId:message?.id,steps,query,kind,open}),[message?.id,steps,query,kind,open]);
 const scanRef=useRef(null),[scanView,setScanView]=useState(null);
 useEffect(()=>{
  if(!open)return;
  const controller=createSavedDiagnosticSearch({messageId:message?.id,steps,query,kind,invoke:api.invoke.bind(api),onChange:state=>setScanView({owner,state})});
  scanRef.current={owner,controller};setScanView({owner,state:controller.snapshot()});
  return()=>{controller.dispose();if(scanRef.current?.controller===controller)scanRef.current=null;};
 },[owner]);
 const scan=scanView?.owner===owner?scanView.state:null;
 const matched=new Map((scan?.matches||[]).map(match=>[match.index,match]));
 const eligible=steps.filter(step=>step.deferred&&(kind==='all'||typeOf(step)===kind)).length;
 const searchable=useMemo(()=>open?steps.map((step,index)=>({step,index})):[],[open,steps]);
 const rows=searchable.filter(row=>(kind==='all'||typeOf(row.step)===kind)&&(matched.has(row.index)||terms.every(term=>searchText(row.step).includes(term))));
 const timings=[['Preparation',message?.timing?.prepareMs],['Runtime ready',message?.timing?.runtimeMs],['First output',message?.timing?.firstOutputMs]].filter(([,value])=>Number.isFinite(value)&&value>=0);
 const context=open?contextMetricsView(message?.contextMetrics):null;
 return <details className="diagnostic-inspector" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary><Gauge size={14}/><strong>Diagnostics</strong><span>{steps.length} recorded events</span></summary>
  {open&&<div className="diagnostic-content"><p className="diagnostic-note">Recorded details for this reply. Provider internals and fields that were never supplied are unavailable. Saved history may omit older events.</p>
   <section aria-label="Run timeline"><h4>Run timeline</h4><p className="diagnostic-note">Observed receipts only. Model internals are unavailable. Times cover each receipt; usage snapshots may overlap and are not added together.</p><ol className="diagnostic-events">{replyTimeline(message).map((phase,index)=><li className={'diagnostic-note diagnostic-'+phase.status} key={index}><strong>{phase.phase} · {phase.kind} · {phase.status}</strong><p className="diagnostic-note">Start: {phase.start===null?'unavailable':new Date(phase.start).toLocaleTimeString()} · End: {phase.end===null?'unavailable':new Date(phase.end).toLocaleTimeString()} · Duration: {phase.durationMs===null?'unavailable':phase.durationMs+' ms'} · Recorded status: {phase.recordedStatus}</p><p className="diagnostic-note">Usage: {phase.usage===null?'unavailable':JSON.stringify(phase.usage)}</p></li>)}</ol>{!replyTimeline(message).length&&<p className="diagnostic-note">No timeline events were recorded for this reply. Timing and usage are unavailable.</p>}</section>
   {context&&<HostContextMetrics value={context}/>}
   {!!timings.length&&<dl className="diagnostic-timing">{timings.map(([label,value])=><div key={label}><dt><Clock3 size={11}/>{label}</dt><dd>{(value/1000).toFixed(2)}s</dd></div>)}</dl>}
   <div className="diagnostic-filters"><label><Search size={13}/><input aria-label="Search recorded events" aria-describedby={resultId} type="search" maxLength={200} placeholder="Tool, command, error or text…" value={query} onChange={event=>{setQuery(event.target.value);setLimit(PAGE_SIZE);}}/></label><select aria-label="Recorded event type" value={kind} onChange={event=>{setKind(event.target.value);setLimit(PAGE_SIZE);}}><option value="all">All events</option><option value="tool">Tools</option><option value="provider">Provider data</option><option value="thinking">Thinking</option><option value="update">Progress & decisions</option></select></div>
   <p className="diagnostic-count" id={resultId}>{rows.length} matching {rows.length===1?'event':'events'}. Search checks up to {FIELD_LIMIT.toLocaleString()} characters per payload field.</p>
   {!!eligible&&<div className="diagnostic-saved-search"><p className="diagnostic-note" role="status">Saved payloads searched: {scan?.read||0} of {eligible}. {scan?.attempted||0} attempted; {scan?.truncated||0} truncated; {scan?.unavailable||0} unavailable; {scan?.failed||0} failed. Each field is searched only through its first {FIELD_LIMIT.toLocaleString()} characters.{scan?.busy?' Searching…':''}{scan?.limited?' Match limit reached. Narrow the search to inspect remaining payloads.':''}{!!scan?.failed?' Change the search or reopen Diagnostics to retry failed reads.':''}</p><button type="button" className="text-button" disabled={!terms.length||!scan||scan.busy||scan.limited||!scan.remaining} onClick={()=>{if(scanRef.current?.owner===owner)void scanRef.current.controller.next();}}>{scan?.attempted?'Search next saved payloads':'Search saved payloads'}</button><p className="diagnostic-note">Search up to {diagnosticScanLimits.batch} more saved events per click. At most {diagnosticScanLimits.matches} matching saved events are retained for this search; changing the search or event type starts over.</p></div>}
   <ol className="diagnostic-events" aria-label="Recorded events">{rows.slice(0,limit).map(({step,index})=><EventRow key={(message?.id||'message')+':'+(step.id||'event')+':'+index} step={step} index={index} messageId={message?.id} snippet={matched.get(index)?.snippet}/>)}</ol>
   {!rows.length&&<p className="diagnostic-note">{eligible&&(scan?.read||0)<eligible?'No matches in loaded fields. Some saved payloads have not been searched.':'No recorded events match these filters within the searched field limits.'}</p>}{rows.length>limit&&<button type="button" className="text-button" onClick={()=>setLimit(value=>value+PAGE_SIZE)}>Show {Math.min(PAGE_SIZE,rows.length-limit)} more events</button>}
  </div>}
 </details>;
}
