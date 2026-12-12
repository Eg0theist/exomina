import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {copyText} from './Markdown.jsx';
import {draftMatchesSavedNote,recoveryDraftText,recoveryNote,sameRecoveryNote} from './note-recovery.js';

/** Offers no writes: the editor adopts only an explicitly reviewed read snapshot. */
export default function NoteSaveRecovery({draft,canRecover,onRecover,onKeepEditing}){
 const [preview,setPreview]=useState(undefined),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[copied,setCopied]=useState('');
 const live=useRef(true),request=useRef(0),pending=useRef(false);
 useEffect(()=>{live.current=true;return()=>{live.current=false;request.current++;};},[]);
 async function read(confirm=false){
  if(pending.current||!canRecover())return;
  const token=++request.current;pending.current=true;setBusy(true);setError('');setNotice('');
  const owns=()=>live.current&&token===request.current&&canRecover();
  try{
   const latest=recoveryNote(await api.invoke('notes.view'),draft.id);
   if(!owns())return;
   // A lost acknowledgement may have left exactly this draft already saved.
   // Never reconcile text alone: sharing and the normalized title must agree too.
   if(draftMatchesSavedNote(draft,latest)){onRecover(latest);return;}
   if(confirm){
    if(!sameRecoveryNote(preview,latest)){setPreview(latest);setNotice('The saved version changed again. Review it before discarding your draft.');return;}
    onRecover(latest);return;
   }
   setPreview(latest);
  }catch(failure){if(owns())setError(String(failure?.message||failure));}
  finally{if(live.current&&token===request.current){pending.current=false;setBusy(false);}}
 }
 function cancel(){request.current++;pending.current=false;setBusy(false);setPreview(undefined);setNotice('');setError('');onKeepEditing?.();}
 return <section className="scratchpad-recovery" aria-label="Recover unsaved note">
  <p>Your draft is still in this editor. Copy it before discarding changes if you want to keep it.</p>
  <div className="scratchpad-actions">
   <button type="button" className="secondary-button" onClick={event=>{if(!canRecover())return;const ok=copyText(recoveryDraftText(draft),event.currentTarget.ownerDocument);setCopied(ok?'Draft title and text copied. Sharing settings are not included.':'Copy failed. Select the title and text in the editor and copy them.');}}>Copy draft</button>
   <button type="button" className="secondary-button" aria-disabled={busy} onClick={()=>read()}>Review saved version</button>
  </div>
  {copied&&<p role="status">{copied}</p>}
  {busy&&<p role="status">Reading saved note…</p>}
  {error&&<p className="inline-error" role="alert">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
  {preview!==undefined&&<>
   {preview===null?<p>This note was removed elsewhere. Discarding closes this draft.</p>:<details open><summary>Saved version</summary><strong>{preview.title}</strong><pre tabIndex={0}>{preview.text}</pre><p>AI access: {preview.allowAI?'allowed':'not allowed'}</p></details>}
   <p>Discard your unsaved title, text and sharing changes? This does not change the saved note.</p>
   <div className="scratchpad-actions"><button type="button" className="secondary-button" onClick={cancel}>Keep editing</button><button type="button" className="danger-text-button" disabled={busy} onClick={()=>read(true)}>{preview===null?'Discard draft and close':'Discard draft and reload'}</button></div>
  </>}
 </section>;
}
