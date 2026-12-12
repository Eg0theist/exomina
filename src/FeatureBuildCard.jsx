import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import FeatureFrame from './FeatureFrame.jsx';
import {errorText, StaticFeaturePanel} from './FeaturePackages.jsx';
import './feature-library.css';

export const KIND_LABELS={sandboxed:'Walled off',theme:'Look',static:'Panel',trusted:'Full access'};
const ENGINE_LABELS={chats:'chats',notes:'notes',memory:'memory',tasks:'tasks'};
/** A sandboxed feature that asked for chats, notes, memory or tasks is no longer only walled off: say what it reaches. */
export const engineReach=permissions=>Object.keys(ENGINE_LABELS).filter(key=>permissions?.[key]===true);
export const KindBadge=({kind,permissions})=>{
  const reach=kind==='sandboxed'?engineReach(permissions):[];
  if(reach.length)return <span className="tag feature-kind" data-kind="engine" title={`Sandboxed, with access you approve to your ${reach.map(key=>ENGINE_LABELS[key]).join(', ')}`}>Uses Exomina</span>;
  return KIND_LABELS[kind]?<span className="tag feature-kind" data-kind={kind}>{KIND_LABELS[kind]}</span>:null;
};
export const revise=(id,version,previewId)=>`Revise Exomina feature ${id} (${version}). Read its package with feature_package source using ${previewId?`previewId ${previewId}`:`id ${id}`}, then prepare the complete revised package with the same feature id and dataVersion. Show me the new preview before activation.\n\nChanges I want: `;

/** One preview waiting for review. Used in the chat that built it and in the Library for shared features. Nothing is enabled until the button is clicked. */
export function FeaturePreviewCard({preview,conversationId,onDraft,onPreviewPlacement,onChanged}){
  const [pending,setPending]=useState(''),[error,setError]=useState('');
  const payload=conversationId?{conversationId}:{},manifest=preview.manifest,app=manifest.app;
  const run=async(key,operation)=>{setPending(key);setError('');try{await operation();}catch(e){setError(errorText(e));}finally{setPending('');onChanged?.();}};
  const placement=name=>onPreviewPlacement?.({previewId:preview.previewId,conversationId,placement:name,name:manifest.name});
  const live=preview.kind==='sandboxed'&&(app?.page||app?.panel);
  return <article className="feature-preview-card" aria-label={`${manifest.name} preview`}>
    <div className="feature-card-head"><strong>{manifest.name} · {manifest.version}</strong><KindBadge kind={preview.kind} permissions={manifest.permissions}/>{preview.imported&&<span className="tag">Shared</span>}</div>
    <p>{manifest.description}</p>
    {preview.currentVersion&&<p className="feature-muted">Update from {preview.currentVersion}.</p>}
    {preview.warning&&!preview.permissionLines?.length&&<p className="feature-muted">{preview.warning}</p>}
    {preview.sourceNotice&&<p role="status" className="feature-muted">{preview.sourceNotice}</p>}
    {preview.permissionLines?.length>0&&<ul className="feature-lines">{preview.permissionLines.map(line=><li key={line}>{line}</li>)}</ul>}
    {preview.widened?.length>0&&<div className="feature-widened" role="status"><strong>New access in this version:</strong><ul>{preview.widened.map(line=><li key={line}>{line}</li>)}</ul></div>}
    {manifest.theme&&<p className="feature-theme-swatches" aria-label="Theme colours">{Object.entries(manifest.theme.colors).filter(([name])=>name!=='shadow').map(([name,colour])=><i key={name} title={name} style={{background:colour}}/>)}<span>Enabling it also switches the app to it. Other themes stay under Appearance.</span></p>}
    {live?<><div className="feature-live-preview"><FeatureFrame previewId={preview.previewId} conversationId={conversationId} placement="card" title={`${manifest.name} preview`}/></div><p className="feature-muted">Preview with sample data. Internet, AI, notifications and the message box are not used in previews.</p></>
      :preview.panel ? <StaticFeaturePanel
        key={'panel:' + preview.previewId}
        className="feature-static-preview"
        title={manifest.name + ' preview'}
        html={preview.panel}
      /> : null}
    {live&&onPreviewPlacement&&<div className="feature-actions">{app.page&&<button type="button" onClick={()=>placement('page')}>Preview as page</button>}{app.panel&&<button type="button" onClick={()=>placement('panel')}>Preview beside chat</button>}</div>}
    {manifest.settings?.length>0&&<p className="feature-muted">Settings after enabling: {manifest.settings.map(field=>field.label).join(', ')}.</p>}
    {preview.stale&&<p className="feature-muted">This feature changed since this preview. Ask for a fresh revision.</p>}
    <details><summary>Review package · {preview.files.length} files</summary><code>SHA-256 {preview.sha256}</code><pre>{preview.files.map(file=>file.name+' '+file.sha256).join('\n')}</pre>{preview.sourceFiles?.map(file=><details key={file.name}><summary>{file.name}</summary><pre>{file.text}</pre></details>)}</details>
    {error&&<p className="inline-error" role="alert">{error}</p>}
    <div className="feature-actions"><button type="button" className="primary-button" disabled={!!pending||preview.stale} onClick={()=>run('enable',async()=>{await api.invoke('features.activate',{...payload,previewId:preview.previewId});if(manifest.theme)await api.invoke('features.useTheme',{id:manifest.id});})}>{pending==='enable'?'Waiting for approval…':manifest.theme?(preview.currentVersion?'Enable update and use it':'Enable and use as theme'):preview.currentVersion?'Enable update':'Enable'}</button>
      {onDraft&&<button type="button" disabled={!!pending} onClick={()=>onDraft(revise(manifest.id,manifest.version,preview.previewId))}>Ask for changes</button>}
      <button type="button" disabled={!!pending} onClick={()=>run('discard',()=>api.invoke('features.discard',{...payload,previewId:preview.previewId}))}>Discard preview</button></div>
  </article>;
}

/** Shows previews built in this chat. Renders nothing when there are none. */
export default function FeatureBuildCard({conversationId,onDraft,onPreviewPlacement}){
  const [previews,setPreviews]=useState([]),request=useRef(0);
  const refresh=()=>{const serial=++request.current;return api.invoke('features.view',{conversationId}).then(value=>{if(serial===request.current)setPreviews(value.previews||[]);}).catch(()=>{});};
  useEffect(()=>{
    setPreviews([]);if(!conversationId)return undefined;
    refresh();
    // A new preview for this chat shows at once; general state changes refresh at most once per second.
    let timer=null;
    const off=api.onEvent(event=>{if(event.type==='feature.preview'&&event.conversationId===conversationId)refresh();else if(event.type==='state.changed'&&!timer)timer=setTimeout(()=>{timer=null;refresh();},1000);});
    return()=>{request.current++;clearTimeout(timer);off();};
  },[conversationId]);
  if(!conversationId||!previews.length)return null;
  return <section className="feature-build-card" aria-label="Feature ready to review">{previews.map(preview=><FeaturePreviewCard key={preview.previewId} preview={preview} conversationId={conversationId} onDraft={onDraft} onPreviewPlacement={onPreviewPlacement} onChanged={refresh}/>)}</section>;
}
