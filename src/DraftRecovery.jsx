import {useCallback,useEffect,useMemo,useState,useSyncExternalStore} from 'react';
import {draftRecoveryClient,draftRecoveryRequest} from './draft-recovery.js';
import './draft-recovery.css';

export function DraftRecoverySettings({api}){
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let live=true;draftRecoveryRequest(api,'drafts.status').then(value=>{if(live)setState(value);},()=>{if(live)setError('Draft recovery could not be read.');});return()=>{live=false;};},[api]);
 async function change(enabled) {
  setBusy(true);
  setError('');
  try {
   const updated = await draftRecoveryRequest(api, 'drafts.configure', {
    enabled,
    epoch: state.epoch,
   });
   setState(updated);
  } catch (error) {
   if (error.code !== 'DRAFT_CONFLICT') {
    if (error.code === 'DRAFT_STORAGE_UNAVAILABLE') {
     setState(current => ({...current, available: false, enabled: false}));
    }
    setError(error.message || 'Draft recovery could not be changed.');
    return;
   }
   try {
    const current = await draftRecoveryRequest(api, 'drafts.status');
    setState(current);
    if (current.available) {
     setError('Draft recovery changed. Check the setting and try again.');
    }
   } catch {
    setError('Draft recovery status could not be refreshed. Try again.');
   }
  } finally {
   setBusy(false);
  }
 }
 return <div className="settings-row"><div><strong>Keep text drafts on this device</strong><p>On by default. Keeps text you start typing in your message box if Exomina restarts or crashes (up to 20 saved chats plus a new-chat draft, 32 KiB each, kept for seven days). Temporary and client chats are excluded. Attachments are not recovered. Turning this off clears saved drafts.</p>{(error||state?.error)&&<p role="alert" className="inline-error">{error||state.error}</p>}</div><input type="checkbox" aria-label="Keep text drafts on this device" checked={state?.enabled===true} disabled={busy||!state?.available} onChange={event=>change(event.target.checked)}/></div>;
}

export default function DraftRecovery({api,store,conversationId}){
 const client=useMemo(()=>draftRecoveryClient(api,store),[api,store]);
 const subscribe=useCallback(callback=>client.subscribe(conversationId,callback),[client,conversationId]);
 const snapshot=useCallback(()=>client.snapshot(conversationId),[client,conversationId]);
 const value=useSyncExternalStore(subscribe,snapshot,snapshot);
 const subscribeText=useCallback(callback=>store.subscribe(conversationId,callback),[store,conversationId]);
 const readText=useCallback(()=>store.get(conversationId),[store,conversationId]);
 const text=useSyncExternalStore(subscribeText,readText,readText);
 useEffect(()=>{client.activate(conversationId);},[client,conversationId]);
 if((!value.enabled||!value.eligible)&&value.phase!=='error')return null;
 const statusText=value.phase==='saving'?'Saving draft text…':value.phase==='saved'?'Draft text saved on this device.':value.phase==='cleared'?'Saved draft cleared.':value.phase==='idle'?'Text drafts are kept on this device; attachments are not recovered.':'';
 const visible=Boolean(value.candidate||value.phase==='error');
 if(!visible)return <span className="draft-recovery-sr" role="status">{statusText}</span>;
 return <aside className="draft-recovery" aria-label="Text draft recovery">
  {value.candidate&&<div className="draft-recovery-candidate"><strong>Saved text from an earlier session</strong><p>Your current text is kept. Review the saved draft below before restoring or dismissing it.</p><details><summary>Review saved draft text</summary><pre>{value.candidate.text}</pre></details><div className="draft-recovery-actions"><button type="button" disabled={text!==''||value.phase==='saving'||value.phase==='error'} onClick={()=>client.restore(conversationId)}>Restore saved draft text</button><button type="button" disabled={value.phase==='saving'||value.phase==='error'} onClick={()=>client.dismiss(conversationId)}>Dismiss saved draft</button></div>{text!==''&&<p>Your current text is kept. Clear the message box to restore the saved text.</p>}</div>}
  {value.phase==='error'?<div role="alert"><span>{value.error}</span> <button type="button" onClick={()=>value.conflict?client.load(conversationId,{preserveLocal:true}):client.retry(conversationId)}>{value.conflict?'Reload saved draft':'Retry draft recovery'}</button></div>:<p role="status">{statusText}</p>}
 </aside>;
}
