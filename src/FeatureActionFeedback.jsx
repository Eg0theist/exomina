import React,{useLayoutEffect,useRef} from 'react';

/** In the same scroll context as the controls, without a portal, timeout or
 * focus transfer. Each changed result has its own concise live message. */
export default function FeatureActionFeedback({entries,pending,onDismiss,onRefresh}){
  const panel=useRef(null),newest=entries.at(-1);
  useLayoutEffect(()=>{
    // Reveal the latest result inside the bounded panel. Never scroll the page
    // or move a reader who is using the feedback controls themselves.
    if(panel.current&&!panel.current.contains(document.activeElement))panel.current.scrollTop=0;
  },[newest]);
  if(!entries.length)return null;
  return <section ref={panel} className="feature-action-feedback" aria-label="Feature action feedback" tabIndex="0">
    {entries.slice().reverse().map(entry=><div className="feature-action-result" key={entry.key} data-state={entry.status}>
      <p role={entry.status==='error'||entry.status==='warning'?'alert':'status'} aria-atomic="true">
        <strong>{entry.label}</strong><span>{entry.message}</span>
      </p>
      {entry.status!=='pending'&&<button type="button" aria-label={`Dismiss ${entry.label} feedback`} onClick={()=>onDismiss(entry.key)}>Dismiss</button>}
    </div>)}
    {entries.some(entry=>entry.status==='warning'||entry.key==='load'||entry.key==='refresh'&&entry.status==='error')&&<button type="button" disabled={pending.has('refresh')} onClick={onRefresh}>Refresh feature list</button>}
  </section>;
}
