import CoverageView from './CoverageView.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {goalPlanDraft} from '../desktop/composer-commands.mjs';
import './work-plans.css';
const initial=provider=>({name:'',goal:'',projectId:'',sourceChatId:'',reviewMode:'automatic',coordinatorProvider:provider,maxRequests:20,steps:[{name:'Investigate',prompt:'Investigate the goal and report evidence, options and uncertainties.',provider,after:'independent'},{name:'Independent review',prompt:'Independently assess the goal, likely pitfalls and alternatives.',provider,after:'independent'},{name:'Synthesis',prompt:'Compare the accepted findings and propose a supported recommendation.',provider,after:'all'}]});
export default function WorkPlans({catalog,projects,conversations,onOpen,draftRequest,onDraftConsumed,coverageRecords={}}){
 const[plans,setPlans]=useState([]),[form,setForm]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(!draftRequest)return;const provider=catalog.some(p=>p.id===draftRequest.provider)?draftRequest.provider:catalog[0]?.id||'codex';setForm(goalPlanDraft(draftRequest.goal,provider,draftRequest.projectId));onDraftConsumed?.();},[draftRequest?.id]);
 const[readError,setReadError]=useState('');
 const[,refreshAction]=useState(0);
 const ownership=useRef({session:null,read:null,action:null});
 // Polls and post-action refreshes share one owner. A mutation invalidates reads
 // immediately, before its backend work starts; polls wait until its reload ends.
 // A slow poll finishes before the next starts, so interval ticks cannot starve it.
 async function load(action=null){
  const state=ownership.current,session=state.session;
  if(!session||state.action!==action)return;
  const read={};state.read=read;
  const current=()=>state.session===session&&state.read===read;
  try{const value=await api.invoke('plans.view');if(current()){setPlans(value);setReadError('');}}
  catch(e){if(current())setReadError('Could not refresh work plans: '+(e?.message||String(e)));}
  finally{if(state.read===read)state.read=null;}
 }
 useEffect(()=>{
  const state=ownership.current,session={};state.session=session;setBusy(false);
  load();const timer=setInterval(()=>{if(!state.read)load();},3000);
  return()=>{clearInterval(timer);if(state.session===session){state.session=null;state.read=null;state.action=null;}};
 },[]);
 async function act(method,payload){
  const state=ownership.current,session=state.session;
  const interrupting=['plans.pause','plans.stop'].includes(method)&&['plans.run','plans.start'].includes(state.action?.method);
  if(!session||state.action&&!interrupting)return;
  const action={method,payload};state.action=action;refreshAction(value=>value+1);state.read=null;setBusy(true);setError('');setReadError('');
  try{
   const value=await api.invoke(method,payload);if(state.session!==session||state.action!==action)return;
   // A saved mutation remains acknowledged even when only its list reload fails.
   await load(action);if(state.session===session&&state.action===action)return value;
  }catch(e){if(state.session===session&&state.action===action)setError(e?.message||String(e));}
  finally{if(state.action===action){state.action=null;if(state.session===session)setBusy(false);}}
 }
 // A start can be awaiting its child ID. Offer Stop/Pause immediately, and let
 // that action supersede the waiting start without publishing its stale result.
 const starting=ownership.current.action;
 const startingPlan=['plans.run','plans.start'].includes(starting?.method)?starting.payload.id:null;
 const stopBusy=busy&&startingPlan===null;
 const startingStep=(plan,step)=>starting?.method==='plans.start'&&startingPlan===plan.id&&starting.payload.stepId===step.id;
 const patch=(index,changes)=>setForm(f=>({...f,steps:f.steps.map((s,i)=>i===index?{...s,...changes}:s)}));
 return <section className="work-plans" aria-label="Coordinated work plans"><div className="workbench-intro"><p>Split a goal across AIs in separate chats. Independent steps can run together. Start the plan once. The coordinator checks results, requests revisions and advances dependent steps automatically. Workers follow your existing permissions; coordinator reviews are read-only. Human review is optional. Worker and review requests both use your allowance.</p><button className="secondary-button" disabled={busy||!catalog.length} onClick={()=>setForm(initial(catalog[0]?.id))}>New work plan</button></div>
 {(error||readError)&&<p role="alert" className="inline-error">{error||readError}</p>}
 {form&&<form className="workbench-editor" onSubmit={async e=>{e.preventDefault();if(await act('plans.create',form))setForm(null);}}><label>Plan name<input aria-label="Plan name" required maxLength={80} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>Shared goal<textarea aria-label="Shared goal" required maxLength={12000} value={form.goal} onChange={e=>setForm({...form,goal:e.target.value})}/></label><label>Project<select aria-label="Plan project" value={form.projectId} onChange={e=>setForm({...form,projectId:e.target.value})}><option value="">Default workspace</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Include a finished answer from a chat<select aria-label="Plan source chat" value={form.sourceChatId} onChange={e=>setForm({...form,sourceChatId:e.target.value})}><option value="">Start fresh</option>{conversations.filter(c=>!c.private).map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label><label>Coordination<select aria-label="Plan coordination" value={form.reviewMode} onChange={e=>setForm({...form,reviewMode:e.target.value})}><option value="automatic">Automatic (recommended)</option><option value="human">I review and start each step</option></select></label>{form.reviewMode==='automatic'&&<><label>Coordinator AI<select aria-label="Coordinator AI" value={form.coordinatorProvider} onChange={e=>setForm({...form,coordinatorProvider:e.target.value})}>{catalog.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Worker and coordinator request budget<select aria-label="Plan request budget" value={form.maxRequests} onChange={e=>setForm({...form,maxRequests:Number(e.target.value)})}>{[8,20,40,64].map(n=><option key={n} value={n}>{n} requests</option>)}</select></label><p>Up to two simultaneous chats and two worker revision rounds per step. Pause stops the plan. After an app restart, saved plans wait for you to resume them.</p></>}<p>The selected chat’s latest finished answer and each accepted hand-off include up to 24,000 characters. Longer answers are labelled as shortened. Sign-ins, hidden reasoning and tool permissions are not copied.</p>
 {form.steps.map((s,i)=><fieldset key={i} disabled={busy}><legend>Step {i+1}</legend><label>Name<input aria-label={`Step ${i+1} name`} required maxLength={80} value={s.name} onChange={e=>patch(i,{name:e.target.value})}/></label><label>AI<select aria-label={`Step ${i+1} AI`} value={s.provider} onChange={e=>patch(i,{provider:e.target.value})}>{catalog.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Starts after<select aria-label={`Step ${i+1} dependency`} value={s.after} onChange={e=>patch(i,{after:e.target.value})}><option value="independent">Independent</option>{i>0&&<><option value="previous">Previous accepted result</option><option value="all">All earlier accepted results</option></>}</select></label><label>Request<textarea aria-label={`Step ${i+1} request`} required maxLength={12000} value={s.prompt} onChange={e=>patch(i,{prompt:e.target.value})}/></label></fieldset>)}
 <div className="workbench-actions"><button type="button" className="secondary-button" disabled={busy||form.steps.length>=8} onClick={()=>setForm(f=>({...f,steps:[...f.steps,{name:'Next step',prompt:'',provider:catalog[0]?.id,after:'previous'}]}))}>Add step</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>setForm(null)}>Cancel</button><button className="primary-button" disabled={busy}>Save work plan</button></div></form>}
 {plans.map(plan=><article key={plan.id} className="workbench-card"><div className="workbench-card-title"><h2>{plan.name}</h2><button className="text-button" disabled={busy||plan.phase==='running'||plan.steps.some(s=>['running','starting','coordinator reviewing'].includes(s.status))} onClick={()=>act('plans.remove',{id:plan.id})}>Remove plan</button></div><p>{plan.goal}</p><p role="status">{plan.reviewMode==='automatic'?'Automatic coordination':'Human review'} · {startingPlan===plan.id?'starting':plan.phase} · {plan.requestCount}/{plan.maxRequests} requests</p>{plan.issue&&<p role="alert">{plan.issue}</p>}{plan.reviewMode==='automatic'&&<div className="workbench-actions">{plan.phase==='running'||startingPlan===plan.id?<button className="secondary-button" disabled={stopBusy} onClick={()=>act('plans.pause',{id:plan.id})}>Pause plan</button>:plan.phase!=='complete'&&<button className="primary-button" disabled={busy} onClick={()=>act('plans.run',{id:plan.id})}>{plan.phase==='idle'?'Run plan':'Resume plan'}</button>}</div>}{plan.source&&<small>Includes: {plan.source.title}{plan.source.truncated?' (shortened)':''}</small>}{plan.steps.map(s=><div className="work-plan-step" key={s.id}><strong>{s.name}</strong><span>{catalog.find(p=>p.id===s.provider)?.name||s.provider} · {startingStep(plan,s)?'starting':s.status}</span>{s.accepted?.truncated&&<small>Accepted hand-off shortened to 24,000 characters.</small>}{s.error&&<p>{s.error}</p>}<div className="workbench-actions">{plan.reviewMode==='human'&&s.canStart&&!s.attempted&&!startingStep(plan,s)&&<button className="primary-button" disabled={busy} onClick={()=>act('plans.start',{id:plan.id,stepId:s.id})}>Start {s.name}</button>}{s.conversationId&&<button className="secondary-button" onClick={()=>onOpen({id:s.conversationId})}>Open {s.name} chat</button>}{s.status==='review'&&(plan.reviewMode==='human'||plan.phase==='paused')&&<button className="secondary-button" disabled={busy} onClick={()=>act('plans.accept',{id:plan.id,stepId:s.id})}>Accept {s.name} result</button>}{s.review?.conversationId&&<button className="secondary-button" onClick={()=>onOpen({id:s.review.conversationId})}>Open {s.name} coordinator</button>}{s.review?.decision&&<details><summary>Coordinator assessment: {s.review.decision.action}</summary><p>{s.review.decision.reason}</p><ul>{s.review.decision.checks.map((check,i)=><li key={i}>{check}</li>)}</ul></details>}{(s.status==='running'||startingStep(plan,s))&&<button className="secondary-button" disabled={stopBusy} onClick={()=>act('plans.stop',{id:plan.id,stepId:s.id})}>Stop {s.name}</button>}</div></div>)}{plan.events?.length>0&&<details><summary>Coordination history</summary><ol>{plan.events.map((event,i)=><li key={i}><time>{new Date(event.at).toLocaleString()}</time> · {event.kind}: {event.detail}</li>)}</ol></details>}</article>)}
 {!plans.length&&!form&&<p>Create a work plan for a new goal, a project or a finished answer from an existing chat.</p>}
 {Object.keys(coverageRecords||{}).length>0&&<CoverageView plans={plans} records={coverageRecords}/>}
 </section>;
}
