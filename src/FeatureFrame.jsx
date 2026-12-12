import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {useWorkHour} from './work-hour.js';
import {scenePulses} from './SceneTheme.jsx';

// Work pulses without text, the same ones live themes receive. Mounted only for features that declared activity access.
function ActivitySource({onPulses}){
  const {rows}=useWorkHour({working:false,waiting:false,message:null,privateChat:false,selectedId:null});
  const pulses=scenePulses(rows),key=pulses.map(pulse=>pulse.id+':'+pulse.status).join('|');
  useEffect(()=>{onPulses(pulses);},[key]);
  return null;
}

const errorText=error=>(error?.message||String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');

/**
 * Shows one sandboxed feature view: an opaque-origin frame served by Exomina
 * with a strict content policy. Its only door is a MessagePort created here
 * for each load and bound to one mount token, so every request is attributed
 * to this mount and re-checked by the desktop host. The frame never gets the
 * app's own bridge.
 *
 * Props: id (installed) or previewId (+conversationId), placement 'page' |
 * 'panel' | 'card', title, onDraftRequest() to bind a draft insert to the
 * current chat visit, pulses (activity without text, forwarded when allowed).
 */
export default function FeatureFrame({id,previewId,conversationId,placement,title,onDraftRequest,pulses:givenPulses,className=''}){
  const [mount,setMount]=useState(null),[error,setError]=useState(''),[generation,setGeneration]=useState(0),[ownPulses,setOwnPulses]=useState(null);
  const pulses=givenPulses||ownPulses;
  const frame=useRef(null),port=useRef(null),draftRequest=useRef(onDraftRequest);
  useLayoutEffect(()=>{draftRequest.current=onDraftRequest;},[onDraftRequest]);
  useEffect(()=>{
    let live=true,token=null;setMount(null);setError('');
    api.invoke('features.mount',{...(previewId?{previewId,conversationId}:{id}),placement}).then(value=>{
      if(!live){api.invoke('features.unmount',{token:value.token}).catch(()=>{});return;}
      token=value.token;setMount(value);
    }).catch(problem=>{if(live)setError(errorText(problem));});
    const off=api.onEvent(event=>{if(event.type==='feature.revoked'&&token&&event.tokens?.includes(token)){token=null;port.current?.close();port.current=null;setMount(null);setError('This feature was turned off, removed or updated.');}});
    return()=>{live=false;off();port.current?.close();port.current=null;if(token)api.invoke('features.unmount',{token}).catch(()=>{});};
  },[id,previewId,conversationId,placement,generation]);
  const connect=()=>{
    const iframe=frame.current,target=iframe?.contentWindow;if(!target||!mount)return;
    port.current?.close();
    const channel=new MessageChannel(),own=channel.port1,token=mount.token;port.current=own;
    const ownsPort=()=>port.current===own&&frame.current===iframe;
    own.onmessage=async event=>{
      const message=event.data;if(!message||typeof message!=='object'||message.t!=='call'||!ownsPort())return;
      let reply;
      let size=Infinity;try{size=JSON.stringify(message.args??null).length;}catch{}
      if(size>2.2*1024*1024){own.postMessage({t:'reply',id:message.id,ok:false,error:'This request is too large.'});return;}
      try{
        const applyDraft=message.method==='draft.insert'?draftRequest.current?.():null;
        const value=await api.invoke('features.bridge',{token,method:String(message.method||''),args:message.args});
        if(!ownsPort())return;
        if(applyDraft&&value&&!value.preview&&typeof value.text==='string')applyDraft(value.text);
        reply={t:'reply',id:message.id,ok:true,value};
      }catch(problem){reply={t:'reply',id:message.id,ok:false,error:errorText(problem)};}
      if(ownsPort())own.postMessage(reply);
    };
    target.postMessage({t:'exomina-init',info:mount.info},'*',[channel.port2]);
    if(mount.info.permissions?.activity&&pulses)own.postMessage({t:'event',name:'activity',data:pulses});
  };
  const pulseKey=(pulses||[]).map(pulse=>pulse.id+':'+pulse.status).join('|');
  useEffect(()=>{if(mount?.info.permissions?.activity&&port.current&&pulses)port.current.postMessage({t:'event',name:'activity',data:pulses});},[pulseKey,mount]);
  if(error)return <div className={`feature-frame-error ${className}`} role="status"><p>{error}</p><button type="button" onClick={()=>setGeneration(value=>value+1)}>Reload</button></div>;
  if(!mount)return <div className={`feature-frame-loading ${className}`} aria-busy="true"/>;
  return <>{mount.info.permissions?.activity&&!givenPulses&&!mount.info.preview&&<ActivitySource onPulses={setOwnPulses}/>}<iframe ref={frame} key={mount.token} className={`feature-frame ${className}`} title={title||mount.info.name} src={mount.url} sandbox="allow-scripts" allow="" referrerPolicy="no-referrer" onLoad={connect}/></>;
}
