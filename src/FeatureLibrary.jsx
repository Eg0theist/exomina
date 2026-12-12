import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {errorText,featureRequest,FeatureSettings} from './FeaturePackages.jsx';
import {FeaturePreviewCard,KindBadge,revise} from './FeatureBuildCard.jsx';
import FeatureActionFeedback from './FeatureActionFeedback.jsx';
import {createFeatureActionFeedback} from './feature-action-feedback.js';
import './feature-library.css';

const every=minutes=>minutes%60===0?(minutes===60?'every hour':`every ${minutes/60} hours`):`every ${minutes} minutes`;
const trigger=item=>item.every?every(item.every):`daily at ${item.daily}`;
const when=value=>value?new Date(value).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}):'never';
const ACCESS_LABELS={chats:'Read your chats',notes:'Read notes shared with AI',memory:'Search memory',tasks:'Start tasks in new chats'};

// A rejected save must restore the acknowledged limit even when its value did
// not change (an uncontrolled defaultValue would keep displaying the draft).
function LimitInput({value,max,disabled,onCommit}){
  const [draft,setDraft]=useState(String(value)),current=useRef(value);
  current.current=value;
  useEffect(()=>setDraft(String(value)),[value]);
  return <input type="number" min="0" max={max} step="1" value={draft} disabled={disabled}
    onChange={event=>setDraft(event.target.value)}
    onBlur={async()=>{
      const next=Math.max(0,Math.min(max,Math.floor(Number(draft)||0)));setDraft(String(next));
      if(next!==current.current&&!await onCommit(next))setDraft(String(current.current));
    }}/>;
}

/** Exomina access a feature declared: each switch, the task limit and the log of every use. */
function EngineAccess({row,host,busy,is,act,onOpenChat}){
  const set=(key,on)=>act('access:'+row.id+':'+key,()=>api.invoke('features.access',{id:row.id,key,on}),undefined,`${row.name}: ${ACCESS_LABELS[key]||key}`);
  const tasks=host.access.tasks!==undefined,limit=host.limits?.tasksPerDay??0;
  return <div className="feature-engine" aria-label={`${row.name} access to Exomina`}>
    <span className="feature-label">Access to Exomina</span>
    <div className="feature-engine-switches">{Object.entries(host.access).map(([key,on])=><label key={key}><input type="checkbox" checked={on} disabled={busy} onChange={event=>set(key,event.target.checked)}/>{ACCESS_LABELS[key]||key}</label>)}</div>
    {tasks&&<>
      <div className="feature-limit"><label>Tasks per day<LimitInput value={limit} max={50} disabled={busy} onCommit={value=>act('tasklimit:'+row.id,()=>api.invoke('features.limits',{id:row.id,tasksPerDay:value}),undefined,`${row.name}: Tasks per day`)}/></label><span className="feature-muted">Started today: {host.usage?.tasks??0}. 0 means it cannot start tasks.</span></div>
      <label className="feature-engine-auto"><input type="checkbox" checked={!!host.autoTasks} disabled={busy||is('auto:'+row.id)} onChange={event=>act('auto:'+row.id,()=>api.invoke('features.access',{id:row.id,autoTasks:event.target.checked}),undefined,`${row.name}: Start tasks without asking me each time`)}/>Start tasks without asking me each time</label>
      <p className="feature-muted">{host.autoTasks?'Its tasks start straight away.':'You see and approve each task before it starts.'} Its chats always ask before any change or command. {row.permissions?.network?.length?`Because it can also contact ${row.permissions.network.join(', ')}, a task could read files in your workspace and the feature could send the result there.`:'It can read the replies of the tasks it starts.'}</p>
      {host.tasks?.length>0&&<ul className="feature-engine-tasks">{host.tasks.slice(0,5).map(task=><li key={task.id}><button type="button" className="link-button" onClick={()=>onOpenChat?.(task.id)}>{task.title||'Task'}</button><span className="feature-muted"> · {when(task.at)}</span></li>)}</ul>}
    </>}
    <details className="feature-engine-log"><summary>Access log{host.log?.length?` (${host.log.length})`:''}</summary>
      {host.log?.length?<ol>{host.log.map((entry,index)=><li key={entry.at+':'+index} data-refused={entry.refused||undefined}><time>{when(entry.at)}</time> {entry.refused?'Refused: ':''}{entry.what}</li>)}</ol>:<p className="feature-muted">Nothing yet.</p>}
    </details>
  </div>;
}

/** Everything installed, in one calm list, with sharing and the review queue for features opened from a file. */
export default function FeatureLibrary({onBuild,onPreviewPlacement,onOpenChat,onOpenAppearance}){
  const [rows,setRows]=useState([]),[previews,setPreviews]=useState([]),[hosts,setHosts]=useState({}),[warning,setWarning]=useState(''),[idea,setIdea]=useState(''),[pending,setPending]=useState(new Set()),[feedback,setFeedback]=useState([]);
  const request=useRef(0);
  const refresh=async()=>{
    const serial=++request.current;
    const [view,found]=await Promise.all([api.invoke('features.view',{}),api.invoke('features.hosts',{})]);
    if(serial!==request.current)return;
    setRows(view.packages||[]);setPreviews(view.previews||[]);setWarning(view.warning||'');setHosts(found||{});
  };
  const currentRefresh=useRef(refresh);currentRefresh.current=refresh;
  const actions=useRef(null);
  if(!actions.current)actions.current=createFeatureActionFeedback({refresh:()=>currentRefresh.current(),formatError:errorText,changed:(entries,pending)=>{setFeedback(entries);setPending(pending);}});
  useEffect(()=>{
    refresh().catch(e=>actions.current.fail('load','Feature list',e));
    const off=api.onEvent(event=>{if(event.type==='state.changed'||event.type==='feature.preview')refresh().catch(()=>{});});
    const timer=setInterval(()=>refresh().catch(()=>{}),10_000);
    return()=>{request.current++;clearInterval(timer);off();};
  },[]);
  const act=(key,operation,message,label)=>operation
    ?actions.current.run(key,label,operation,message)
    :actions.current.run(key,label,refresh,message,false);
  const features=rows.filter(row=>!row.theme),themeCount=rows.length-features.length;
  const busy=pending.size>0,is=key=>pending.has(key);
  const change=(row,action,message)=>act(action+':'+row.id,()=>api.invoke('features.change',{id:row.id,action}),message,`${row.name}: ${{disable:'Turn off',enable:'Turn on',remove:'Remove feature',rollback:'Restore previous version'}[action]}`);
  const build=text=>{onBuild?.(text);actions.current.notice('draft','Build a feature in chat','Request added to your message. Review it and send when ready.');};
  const send=()=>{if(!idea.trim())return;build(featureRequest(idea));setIdea('');};
  const share=row=>act('share:'+row.id,()=>api.invoke('features.export',{id:row.id}),saved=>saved?.saved?`Saved to ${saved.saved}`:undefined,`${row.name}: Share`);
  return <section className="feature-library" aria-label="Features">
    <p className="connection-small">Small add-ons you or your AI made, or that someone shared with you. Nothing turns on until you say so.</p>
    <FeatureActionFeedback entries={feedback} pending={pending} onDismiss={key=>actions.current.dismiss(key)} onRefresh={()=>actions.current.refresh()}/>
    <div className="feature-library-bar">
      <button type="button" disabled={busy} onClick={()=>act('import',()=>api.invoke('features.import',{}),undefined,'Open a shared feature')}>Open a shared feature…</button>
      <div className="feature-idea"><input aria-label="Idea for a new feature" value={idea} maxLength={2000} placeholder="Build a feature in chat, for example a release checklist" onChange={event=>setIdea(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();send();}}}/><button type="button" disabled={!idea.trim()||!onBuild} onClick={send}>Build a feature in chat</button></div>
    </div>
    {previews.length>0&&<div className="feature-review-list"><h3>Waiting for review</h3>{previews.map(preview=><FeaturePreviewCard key={preview.previewId} preview={preview} onDraft={onBuild} onPreviewPlacement={onPreviewPlacement} onChanged={()=>refresh().catch(()=>{})}/>)}</div>}
    {!features.length&&!themeCount&&!previews.length&&<p className="feature-empty">No features yet. Ask for one in chat, or open a shared one.</p>}
    {themeCount>0&&<p className="feature-muted feature-themes-note">Themes you add are in {onOpenAppearance?<button type="button" className="link-button" onClick={onOpenAppearance}>Settings → Appearance</button>:'Settings → Appearance'}.</p>}
    {features.map(row=>{
      const host=hosts[row.id],app=row.app,placement=(name,value)=>act('place:'+row.id+':'+name,()=>api.invoke('features.placement',{id:row.id,[name]:value}),undefined,`${row.name}: ${name==='page'?'Show in sidebar':'Available beside chats'}`);
      return <article className="feature-row-card" key={row.id} aria-label={`${row.name} installed feature`}>
        <div className="feature-card-head"><strong>{row.name}</strong><span className="feature-muted">{row.version}</span><KindBadge kind={row.kind} permissions={row.permissions}/>{row.origin==='imported'&&<span className="tag">Shared</span>}<span className={`inline-status ${row.enabled?'enabled':''}`}><span />{row.enabled?'On':'Off'}</span></div>
        <p>{row.description}</p>
        {host?.error&&<div role="status"><p className="inline-error">{host.error}</p><button type="button" disabled={busy} onClick={()=>act('recheck:'+row.id,undefined,undefined,`${row.name}: Check saved controls again`)}>Check saved controls again</button></div>}
        {!host?.error&&row.kind==='sandboxed'&&app&&(app.page||app.panel)&&<div className="feature-placements"><span className="feature-label">Where it appears</span>
          {app.page&&<label><input type="checkbox" checked={host?.placements?.page!==false} disabled={!host||busy} onChange={event=>placement('page',event.target.checked)}/>Show in sidebar</label>}
          {app.panel&&<label><input type="checkbox" checked={host?.placements?.panel!==false} disabled={!host||busy} onChange={event=>placement('panel',event.target.checked)}/>Available beside chats</label>}</div>}
        {app?.tools?.length>0&&<p className="feature-muted">Gives your AI: {app.tools.map(tool=>tool.name).join(', ')}</p>}
        {row.permissionLines?.length>0&&<div><span className="feature-label">Access</span><ul className="feature-lines">{row.permissionLines.map(line=><li key={line}>{line}</li>)}</ul></div>}
        {!host?.error&&row.permissions?.ai&&<div className="feature-limit"><label>AI requests per day<LimitInput value={host?.limits?.aiPerDay??0} max={500} disabled={!host||busy} onCommit={value=>act('limit:'+row.id,()=>api.invoke('features.limits',{id:row.id,aiPerDay:value}),undefined,`${row.name}: AI requests per day`)}/></label><span className="feature-muted">Used today: {host?.usage?.ai??0}. 0 means it cannot ask your AI.</span></div>}
        {!host?.error&&host?.access&&Object.keys(host.access).length>0&&<EngineAccess row={row} host={host} busy={busy} is={is} act={act} onOpenChat={onOpenChat}/>}
        {!host?.error&&app?.automations?.length>0&&<div className="feature-automations"><span className="feature-label">Automations</span>{app.automations.map(item=>{
          const state=host?.automations?.[item.id]||{},key='auto:'+row.id+':'+item.id,waiting=[...pending].some(value=>value.startsWith(key+':')),go=action=>act(key+':'+action,()=>api.invoke('features.automation',{id:row.id,automation:item.id,action}),undefined,`${row.name}: ${item.title} — ${{stop:'Stop',run:'Run now',off:'Turn off',on:'Turn on'}[action]}`);
          return <div className="feature-automation" key={item.id}><div><strong>{item.title}</strong><span className="feature-muted"> · {trigger(item)}</span>
            <p className="feature-muted">{state.running?'Running now':state.enabled?'On':'Off'} · Last run {when(state.lastRun)}{state.lastStatus?` (${state.lastStatus})`:''}</p>{state.lastError&&<p className="inline-error" role="status">{state.lastError}</p>}</div>
            <div className="feature-actions">{state.running&&<button type="button" className="primary-button" onClick={()=>go('stop')}>Stop</button>}<button type="button" disabled={!host||waiting} onClick={()=>go(state.enabled?'off':'on')}>{state.enabled?'Turn off':'Turn on'}</button><button type="button" disabled={!host||waiting||state.running||!row.enabled} onClick={()=>go('run')}>Run now</button></div></div>;})}</div>}
        {row.error&&<p className="inline-error" role="status">{row.error}</p>}
        <div className="feature-actions">
          {row.enabled?<button type="button" disabled={is('disable:'+row.id)} onClick={()=>change(row,'disable',`${row.name} is off.`)}>Turn off</button>
            :<button type="button" disabled={busy} onClick={()=>change(row,'enable')}>{is('enable:'+row.id)?'Waiting for approval…':'Turn on'}</button>}
          {onBuild&&<button type="button" onClick={()=>build(revise(row.id,row.version))}>Revise in chat</button>}
          {row.shareable&&<button type="button" disabled={is('share:'+row.id)} onClick={()=>share(row)}>Share…</button>}
          {row.canRollback&&<button type="button" disabled={busy} onClick={()=>change(row,'rollback','Previous version restored. Feature data was kept.')}>Restore previous version{row.previousVersion?` (${row.previousVersion})`:''}</button>}
          <button type="button" disabled={is('remove:'+row.id)} onClick={()=>change(row,'remove','Feature removed. Saved feature data was kept.')}>Remove feature</button></div>
        {row.settings?.length>0&&<FeatureSettings key={'settings:'+row.generation} row={row} busy={busy} save={values=>act('settings:'+row.id,()=>api.invoke('features.settings',{id:row.id,values}),'Feature settings saved.',`${row.name}: Save feature settings`)}/>}
      </article>;})}
    {warning&&<p className="inline-error" role="status">{warning}</p>}
  </section>;
}
