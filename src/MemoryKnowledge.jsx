import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import './memory-knowledge.css';

export default function MemoryKnowledge({invoke=api.invoke}){
  const [value,setValue]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[query,setQuery]=useState(''),[asOf,setAsOf]=useState('');
  const [selected,setSelected]=useState(''),[name,setName]=useState(''),[type,setType]=useState('project'),[aliases,setAliases]=useState('');
  const [noteId,setNoteId]=useState(''),[predicate,setPredicate]=useState('status'),[validFrom,setValidFrom]=useState(''),[validTo,setValidTo]=useState(''),[dependentId,setDependentId]=useState('');
  const [entityNotice,setEntityNotice]=useState(''),[editorEntity,setEditorEntity]=useState(null);
  const editorSession=useRef(0),editorRevision=useRef(0),selectedId=useRef(''),pending=useRef(false),alive=useRef(true),index=useRef(null);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  function showIndex(next){index.current=next;setValue(next);}
  function rememberEntity(entity){
    const current=index.current;if(!current)return;
    const listed=current.entities.some(item=>item.id===entity.id);
    showIndex({...current,entities:listed?current.entities.map(item=>item.id===entity.id?entity:item):[...current.entities,entity]});
  }
  async function operation(input,onAcknowledged){
    if(pending.current||!alive.current)return;
    pending.current=true;setBusy(true);setError('');
    try{
      const result=await invoke('memory.knowledge',input);
      if(!alive.current)return result;
      if(input.action==='inspect')showIndex(result);
      else{
        // Own the mutation acknowledgment before a separate, fallible read.
        onAcknowledged?.(result);
        try{
          const next=await invoke('memory.knowledge',{action:'inspect',query,asOf:asOf||undefined,...((input.noteId||noteId)?{noteId:input.noteId||noteId}:{})});
          if(alive.current)showIndex(next);
        }catch(e){if(alive.current)setError('Changes saved, but the index could not refresh: '+e.message);}
      }
      return result;
    }catch(e){if(alive.current)setError(e.message);}
    finally{pending.current=false;if(alive.current)setBusy(false);}
  }
  function choose(id){
    editorSession.current++;editorRevision.current++;selectedId.current=id;
    setSelected(id);setEntityNotice('');
    const entity=index.current?.entities.find(item=>item.id===id)||(editorEntity?.id===id?editorEntity:null);
    setEditorEntity(entity||null);
    setName(entity?.name||'');setType(entity?.type||'project');setAliases(entity?.aliases.join(', ')||'');
  }
  function editEntity(patch){
    editorRevision.current++;setEntityNotice('');
    if('name' in patch)setName(patch.name);
    if('type' in patch)setType(patch.type);
    if('aliases' in patch)setAliases(patch.aliases);
  }
  async function saveEntity(event){
    event.preventDefault();
    if(pending.current||!alive.current)return;
    setEntityNotice('');
    const session=editorSession.current,revision=editorRevision.current;
    await operation({action:'define',...(selected?{id:selected}:{}),type,name,aliases:aliases.split(',').map(item=>item.trim()).filter(Boolean)},result=>{
      if(!result?.id)return;
      // Reselection during a delayed/failed refresh must see this saved version.
      rememberEntity(result);
      if(session!==editorSession.current)return;
      selectedId.current=result.id;setSelected(result.id);setEditorEntity(result);
      setEntityNotice(revision===editorRevision.current?'Saved entity changes.':'Saved the submitted version. Save again to include later edits.');
    });
  }
  async function forgetEntity(){
    if(pending.current||!alive.current)return;
    setEntityNotice('');
    const id=selected,session=editorSession.current,revision=editorRevision.current;
    await operation({action:'forget',id},result=>{
      if(!result?.removed)return;
      const current=index.current;
      if(current)showIndex({...current,entities:current.entities.filter(entity=>entity.id!==id)});
      if(selectedId.current!==id)return;
      if(session===editorSession.current&&revision===editorRevision.current){
        choose('');setEntityNotice('Entity annotations removed. Original notes remain.');
      }else{
        // A later editor may still refer to the now-removed entity. Retain its
        // fields as a new entity rather than saving against a deleted identity.
        editorSession.current++;selectedId.current='';setSelected('');setEditorEntity(null);
        setEntityNotice('Entity annotations removed. Your edits remain as a new entity.');
      }
    });
  }
  // A refresh may fail or omit the current entity on a filtered/index page.
  // Keep its acknowledged identity available in the controlled selector.
  const indexedEntities=value?.entities||[];
  const entityOptions=editorEntity?.id===selected&&!indexedEntities.some(entity=>entity.id===selected)?[editorEntity,...indexedEntities]:indexedEntities;
  return <details className="memory-evidence memory-knowledge"><summary>Entities, aliases and dated facts</summary>
    <p>Link shared notes to a person, project or system. Explicit aliases improve recall across renamed projects. Dates describe when a fact applies; they do not verify its truth.</p>
    <form onSubmit={e=>{e.preventDefault();operation({action:'inspect',query,asOf:asOf||undefined});}}>
      <label>Find an entity<input aria-label="Entity search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Name or alias"/></label>
      <label>As of<input aria-label="Entity facts as of" type="date" value={asOf} onChange={e=>setAsOf(e.target.value)}/></label>
      <button disabled={busy}>Inspect index</button>
    </form>
    {value&&<>
      <p>{value.notice}</p>{value.ambiguous&&<p role="status">Several entities share this name. Their notes remain separate.</p>}
      {value.nextOffset!==null&&<button type="button" disabled={busy} onClick={()=>operation({action:'inspect',query,asOf:asOf||undefined,offset:value.nextOffset})}>Next index page</button>}
      <form onSubmit={saveEntity}>
        <label>Entity<select aria-label="Memory entity" value={selected} onChange={e=>choose(e.target.value)}><option value="">New entity</option>{entityOptions.map(entity=><option key={entity.id} value={entity.id}>{entity.name} ({entity.type})</option>)}</select></label>
        <label>Name<input aria-label="Entity name" value={name} onChange={e=>editEntity({name:e.target.value})} required maxLength={120}/></label>
        <label>Type<select aria-label="Entity type" value={type} onChange={e=>editEntity({type:e.target.value})}>{value.types.map(item=><option key={item}>{item}</option>)}</select></label>
        <label>Aliases, separated by commas<input aria-label="Entity aliases" value={aliases} onChange={e=>editEntity({aliases:e.target.value})}/></label>
        <button disabled={busy}>{selected?'Save entity changes':'Create entity'}</button>{selected&&<button type="button" disabled={busy} onClick={forgetEntity}>Remove entity annotations</button>}
        {entityNotice&&<p role="status">{entityNotice}</p>}
      </form>
      {selected&&<form onSubmit={e=>{e.preventDefault();operation({action:'link',noteId,entityId:selected,predicate,validFrom:validFrom||undefined,validTo:validTo||undefined});}}>
        <p>Choose a note below to annotate it, or paste its ID from memory recall.</p>
        <label>Shared note ID<input aria-label="Fact source note ID" value={noteId} onChange={e=>setNoteId(e.target.value)} required/></label>
        <label>Fact label<input aria-label="Fact label" value={predicate} onChange={e=>setPredicate(e.target.value)} required maxLength={80}/></label>
        <label>Valid from<input aria-label="Fact valid from" type="date" value={validFrom} onChange={e=>setValidFrom(e.target.value)}/></label>
        <label>Valid until (exclusive)<input aria-label="Fact valid until" type="date" value={validTo} onChange={e=>setValidTo(e.target.value)}/></label>
        <button disabled={busy}>Link shared note</button>
      </form>}
      {value.notes.map(note=><article key={note.id}><p>{note.text}</p><small>Note ID: {note.id}</small><button type="button" disabled={busy} onClick={()=>{setNoteId(note.id);operation({action:'inspect',noteId:note.id,query,asOf:asOf||undefined});}}>Inspect this note</button>
        {note.knowledge.map((fact,index)=><p key={index}>{fact.entity.name} · {fact.predicate} · {fact.validFrom?.slice(0,10)||'no start'} to {fact.validTo?.slice(0,10)||'no end'} · {fact.stale?'source changed, review needed':fact.applicable?'applies at selected date':'outside validity'}</p>)}
      </article>)}
      {value.note&&<article><p>{value.note.text}</p>{value.facts.map((fact,index)=><div key={index}><p>{fact.entity.name} · {fact.predicate} · {fact.stale?'Source changed; review this link':fact.applicable?'Applies at selected date':'Outside validity'}</p><button disabled={busy} onClick={()=>operation({action:'unlink',noteId:value.note.id,entityId:fact.entity.id,predicate:fact.predicate})}>Remove fact link</button></div>)}
        <p>{value.dependents.length} dependent notes need review if this source changes.</p>{value.dependents.map(note=><p key={note.id}>{note.text}</p>)}
        <form onSubmit={e=>{e.preventDefault();operation({action:'depends',sourceId:value.note.id,dependentId});}}><label>Dependent note ID<input aria-label="Dependent note ID" required value={dependentId} onChange={e=>setDependentId(e.target.value)}/></label><button disabled={busy}>Record dependency</button><button type="button" disabled={busy||!dependentId} onClick={()=>operation({action:'depends',sourceId:value.note.id,dependentId,remove:true})}>Remove dependency</button></form>
      </article>}
    </>}
    {error&&<p className="inline-error" role="alert">{error}</p>}
  </details>;
}
