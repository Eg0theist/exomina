import React, {useEffect, useRef, useState} from 'react';
import {X} from 'lucide-react';
import {returnToDraft, transcriptPreview} from './chat-transfer.js';
import './chat-transfer.css';

const destinations = {
  ChatGPT: 'https://chatgpt.com/',
  Claude: 'https://claude.ai/new',
  Gemini: 'https://gemini.google.com/app',
};

export default function ChatTransfer({messages, onClose, onOpen, onDraft, phone = false}) {
  const dialog = useRef(null);
  const [service,setService] = useState('ChatGPT');
  const [preview,setPreview] = useState(() => transcriptPreview(messages));
  const [limit,setLimit] = useState(8);
  const [incoming,setIncoming] = useState('');
  const [returning,setReturning] = useState(false);
  const [notice,setNotice] = useState('');
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview.text);
      setNotice('Copied. Paste into the other chat and add your question there.');
    } catch { setNotice('Clipboard unavailable. Select the text and copy it manually.'); }
  };
  return <dialog ref={dialog} className="chat-transfer" aria-labelledby="transfer-heading" onCancel={onClose}>
    <header><h2 id="transfer-heading">Continue elsewhere</h2>
      <button type="button" className="icon-button" aria-label="Close transfer" onClick={onClose}><X size={16}/></button>
    </header>
    <p>Manual transfer. Nothing is sent or synced automatically. Check for private details before copying.</p>
    <div className="transfer-row">
      <select aria-label="Other app" value={service} onChange={e=>setService(e.target.value)}>
        {Object.keys(destinations).map(name=><option key={name}>{name}</option>)}
      </select>
      <button type="button" aria-pressed={!returning} onClick={()=>setReturning(false)}>Take context</button>
      <button type="button" aria-pressed={returning} onClick={()=>setReturning(true)}>Bring back</button>
    </div>
    {returning ? <>
      <label>Paste your exchange from {service}
        <textarea value={incoming} onChange={e=>setIncoming(e.target.value)} maxLength={60000} placeholder="Include who said what, then add your next question in Exomina."/>
      </label>
      <p>This adds a quote after your current draft. You can edit it before sending.</p>
      <button type="button" className="primary-button" disabled={!incoming.trim()} onClick={()=>onDraft(returnToDraft(service,incoming))}>Append to draft</button>
    </> : <>
      <label>Recent messages
        <select disabled={preview.edited} title={preview.edited ? "Close and reopen to reset your edits" : undefined} value={limit} onChange={e=>{setLimit(Number(e.target.value));setPreview(transcriptPreview(messages,Number(e.target.value)));setNotice('');}}>
          {(phone ? [2,8,24,60] : [2,8,24,100]).map(n=><option key={n} value={n}>Last {n}</option>)}
        </select>
      </label>
      <p>{preview.count} included{preview.omitted ? ' · Earlier text omitted' : ''}. {phone ? 'Only text available on this phone. Long messages can be shortened.' : 'Only message text. No separate notes, tools or attachments.'}</p>
      <textarea aria-label="Text to copy" value={preview.text} onChange={e=>{setPreview({...preview,text:e.target.value,edited:true});setNotice('');}}/>
      <div className="transfer-row">
        <button type="button" className="primary-button" disabled={!preview.text.trim()} onClick={copy}>Copy text</button>
        {phone && typeof navigator.share === 'function' && <button type="button" disabled={!preview.text.trim()}
          onClick={async()=>{try {await navigator.share({text:preview.text});} catch(error){if(error.name!=='AbortError')setNotice('Sharing unavailable. Copy the text instead.');}}}>Share text…</button>}
        <button type="button" className="secondary-button" onClick={()=>onOpen(destinations[service])}>Open {service}</button>
      </div>
      <p role="status">{notice}</p>
    </>}
  </dialog>;
}
