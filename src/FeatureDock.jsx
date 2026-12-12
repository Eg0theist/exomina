import React,{useEffect,useRef,useState} from 'react';
import {Blocks,X} from 'lucide-react';
import FeatureFrame from './FeatureFrame.jsx';
import './feature-library.css';

/** Header button that lists panels and opens one beside the chat. */
export function FeaturePanelButton({panels,active,onPick}){
  const [open,setOpen]=useState(false),box=useRef(null);
  useEffect(()=>{if(!open)return undefined;const close=event=>{if(!box.current?.contains(event.target))setOpen(false);},key=event=>{if(event.key==='Escape')setOpen(false);};document.addEventListener('mousedown',close);document.addEventListener('keydown',key);return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',key);};},[open]);
  return <div className="feature-panel-menu" ref={box}><button type="button" className="icon-button" aria-label="Feature panels" aria-haspopup="menu" aria-expanded={open} title="Feature panels" onClick={()=>setOpen(value=>!value)}><Blocks size={16}/></button>
    {open&&<div className="feature-panel-popover" role="menu">{panels.map(panel=><button type="button" role="menuitemradio" aria-checked={active?.id===panel.id} key={panel.id} onClick={()=>{setOpen(false);onPick(panel);}}>{panel.title}</button>)}{!panels.length&&<p>Nothing to show.</p>}</div>}</div>;
}

/** Right-hand panel beside the chat. `panel` is {id,title} or {previewId,conversationId,title,name}. */
export function FeatureDock({panel,onClose,onDraftRequest,pulses}){
  return <aside className="feature-dock" aria-label={`${panel.title} panel`}>
    <header><strong>{panel.title}</strong>{panel.previewId&&<span className="tag">Preview, not enabled</span>}<button type="button" className="icon-button" aria-label="Close panel" onClick={onClose}><X size={16}/></button></header>
    <div className="feature-dock-body">{panel.previewId?<FeatureFrame key={panel.previewId} previewId={panel.previewId} conversationId={panel.conversationId} placement="panel" title={panel.title} pulses={pulses}/>:<FeatureFrame key={panel.id} id={panel.id} placement="panel" title={panel.title} onDraftRequest={onDraftRequest} pulses={pulses}/>}</div>
  </aside>;
}

/** Full page for an installed feature (id) or a preview (preview). */
export function FeaturePage({id,title,preview,onBack,onDraftRequest,pulses}){
  return <div className="feature-page">
    {preview&&<div className="feature-page-banner" role="status"><span>Preview of {preview.name}. Not enabled.</span><button type="button" onClick={onBack}>Back to chat</button></div>}
    <div className="feature-page-body">{preview?<FeatureFrame key={preview.previewId} previewId={preview.previewId} conversationId={preview.conversationId} placement="page" title={title} pulses={pulses}/>:<FeatureFrame key={id} id={id} placement="page" title={title} onDraftRequest={onDraftRequest} pulses={pulses}/>}</div>
  </div>;
}
