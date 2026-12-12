import React,{useRef,useState} from 'react';
import {api} from './transport.js';
import MemoryKnowledge from './MemoryKnowledge.jsx';
export default function MemoryEvidence({onOpenChat}){
 const[query,setQuery]=useState(''),[value,setValue]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const pending=useRef(false);
 async function load(){if(pending.current)return;pending.current=true;setBusy(true);setError('');setNotice('');try{setValue(await api.invoke('memory.quality',{query}));}catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}}
 async function record(args){if(pending.current)return;pending.current=true;setBusy(true);setError('');setNotice('');let recorded=false;try{await api.invoke('memory.evidence',args);recorded=true;setNotice(args.action==='clearCorrection'?'Correction link removed. Original notes are unchanged.':'Memory review saved.');setValue(await api.invoke('memory.quality',{query}));}catch(e){setError(recorded?'Review change saved, but results could not be refreshed. '+e.message:e.message);}finally{pending.current=false;setBusy(false);}}
 const sources=note=><div>{note.sourceChatIds?.map((id,index)=><button key={id} type="button" className="text-button" onClick={()=>onOpenChat?.(id)}>Open source chat {index+1}</button>)}</div>;
 return <><MemoryKnowledge/><details className="memory-evidence"><summary>Review memory changes and possible contradictions</summary>
  <p>Review related notes before treating old information as current. Confirmation records your review of the note.</p>
  <form onSubmit={e=>{e.preventDefault();load();}}><input aria-label="Memory review topic" value={query} onChange={e=>setQuery(e.target.value)} placeholder="A name, project, setting or topic"/><button className="secondary-button" disabled={busy}>Find related notes</button></form>
  {value&&<><p>{value.scanned} notes checked, up to 300 per search. {value.notice}</p>
   {value.conflicts.map(pair=><article key={pair.id}><strong>{pair.reason}</strong><p>{pair.a.text}</p>{sources(pair.a)}<p>{pair.b.text}</p>{sources(pair.b)}<small>{pair.notice}</small>
    <div className="modal-actions"><button disabled={busy} onClick={()=>record({id:pair.a.id,otherId:pair.b.id,action:'superseded'})}>Second note replaces first</button><button disabled={busy} onClick={()=>record({id:pair.b.id,otherId:pair.a.id,action:'superseded'})}>First note replaces second</button><button disabled={busy} onClick={()=>record({id:pair.a.id,otherId:pair.b.id,action:'coexist'})}>Both can apply</button></div>
   </article>)}
   {!value.conflicts.length&&<p>No potential contradictions found in this bounded search.</p>}
   {value.notes.slice(0,30).map(note=><article key={note.id}><p>{note.text}</p><small>Note ID: {note.id} · Saved {note.date||'date unknown'} · {note.evidence?.confirmedAt?'Confirmed '+new Date(note.evidence.confirmedAt).toLocaleString():'Not explicitly confirmed'}</small>{sources(note)}
    {note.assessment&&<p>{note.assessment.check||note.assessment.later||note.assessment.claim||'No matching external receipt'}</p>}
    {note.knowledge?.map((fact,index)=><p key={index}>{fact.entity.name} ({fact.entity.type}) · {fact.predicate} · {fact.stale?'Source changed; review annotation':fact.applicable?'Current validity':'Historical or future validity'}</p>)}
    {!!note.dependents?.length&&<p>{note.dependents.length} dependent notes may need review if this changes.</p>}
    {note.evidence?.supersededBy&&<p>Updated by: {note.evidence.supersededBy.text}</p>}
    {note.evidence?.supersession&&!note.evidence.supersededBy&&<p>No single current correction could be established. Review the direct links below.</p>}
    {note.correctionLinks?.map(link=><div key={link.id}><p>Direct correction: {link.unavailable?'Memory no longer available.':link.text}</p><small>Memory ID: {link.id}</small> <button disabled={busy} aria-label={`Remove correction link to ${link.unavailable?'unavailable memory':link.text} (${link.id})`} onClick={()=>record({id:note.id,otherId:link.id,action:'clearCorrection'})}>Remove correction link</button></div>)}
    {note.moreCorrectionLinks&&<p>More correction links remain. This bounded review shows the first 32 direct links.</p>}
    <button disabled={busy} onClick={()=>record({id:note.id,action:'confirm'})}>Confirm this note</button>
   </article>)}
  </>}{notice&&<p role="status">{notice}</p>}{error&&<p className="inline-error" role="alert">{error}</p>}
 </details></>;
}
