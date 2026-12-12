// Runs first inside every sandboxed feature document, before the feature's own
// code. It removes browser APIs that could reach the network outside the
// content policy, and gives the feature its only door to Exomina: a message
// port handed over by the parent frame. Everything sent through it is checked
// again by the desktop host, so nothing here is a security boundary by itself.
export const BOOTSTRAP_SOURCE=String.raw`(()=>{'use strict';
const W=window,parent=W.parent;
for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCSessionDescription','RTCIceCandidate','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCDtlsTransport','RTCIceTransport','RTCSctpTransport','WebTransport','PresentationRequest','SharedWorker','Worker','BroadcastChannel'])try{delete W[name];}catch{}
try{Object.defineProperty(Navigator.prototype,'sendBeacon',{value:()=>false,configurable:false,writable:false});}catch{}
let port=null,seq=0,info=null,resolveReady;const ready=new Promise(resolve=>{resolveReady=resolve;});
const waiting=new Map(),outbox=[],listeners=new Map(),handlers={tool:new Map(),automation:new Map()};
const plain=value=>value===undefined?null:JSON.parse(JSON.stringify(value));
const post=message=>{if(port)port.postMessage(message);else if(outbox.length<200)outbox.push(message);};
const call=(method,args)=>new Promise((resolve,reject)=>{const id=++seq;waiting.set(id,{resolve,reject});post({t:'call',id,method,args:plain(args)});});
const finish=(id,ok,value,error)=>{let result=null;if(ok){try{result=plain(value);}catch{ok=false;error='The result could not be sent. Return plain JSON values.';}}post(ok?{t:'done',id,ok:true,value:result}:{t:'done',id,ok:false,error:String(error&&error.message||error||'Failed.').slice(0,2000)});};
const onPort=event=>{const m=event.data;if(!m||typeof m!=='object')return;
  if(m.t==='reply'){const entry=waiting.get(m.id);if(!entry)return;waiting.delete(m.id);if(m.ok)entry.resolve(m.value);else entry.reject(new Error(String(m.error||'The request failed.')));}
  else if(m.t==='event'){for(const fn of listeners.get(m.name)||[])try{fn(m.data);}catch(error){console.error(error);}}
  else if(m.t==='invoke'){const fn=handlers[m.kind]&&handlers[m.kind].get(m.name);Promise.resolve().then(()=>{if(!fn)throw new Error('This feature has no handler for '+m.name+'.');return fn(m.args||{});}).then(value=>finish(m.id,true,value),error=>finish(m.id,false,null,error));}
};
W.addEventListener('message',event=>{
  const d=event.data;if(event.source!==parent||!d||d.t!=='exomina-init'||!event.ports||!event.ports[0])return;
  event.stopImmediatePropagation();if(port)port.close();port=event.ports[0];port.onmessage=onPort;info=Object.freeze(Object.assign({},d.info||{}));
  for(const message of outbox.splice(0))port.postMessage(message);resolveReady(info);
},true);
W.addEventListener('load',()=>post({t:'loaded'}),{once:true});
const on=(name,fn)=>{if(typeof fn!=='function')throw new TypeError('Pass a function.');const set=listeners.get(name)||new Set();set.add(fn);listeners.set(name,set);return()=>set.delete(fn);};
const handle=kind=>(name,fn)=>{if(typeof fn!=='function')throw new TypeError('Pass a function.');handlers[kind].set(String(name),fn);};
const api={
  ready:()=>ready,
  info:()=>info,
  storage:Object.freeze({get:key=>call('storage.get',{key}),set:(key,value)=>call('storage.set',{key,value}),remove:key=>call('storage.remove',{key}),keys:()=>call('storage.keys',{})}),
  settings:Object.freeze({get:()=>call('settings.get',{})}),
  draft:Object.freeze({insert:text=>call('draft.insert',{text:String(text)})}),
  notify:text=>call('notify',{text:String(text)}),
  fetch:(url,init)=>{init=init||{};return call('net.fetch',{url:String(url),method:init.method,headers:init.headers,body:init.body});},
  ai:Object.freeze({ask:(prompt,options)=>call('ai.ask',{prompt:String(prompt),maxChars:options&&options.maxChars})}),
  chats:Object.freeze({list:options=>call('chats.list',{limit:options&&options.limit}),read:(id,options)=>call('chats.read',{id:String(id),limit:options&&options.limit,skip:options&&options.skip}),open:id=>call('chats.open',{id:String(id)})}),
  notes:Object.freeze({list:()=>call('notes.list',{}),read:(id,options)=>call('notes.read',{id:String(id),offset:options&&options.offset,limit:options&&options.limit})}),
  memory:Object.freeze({search:(query,options)=>call('memory.search',{query:String(query),limit:options&&options.limit})}),
  tasks:Object.freeze({ais:()=>call('tasks.ais',{}),start:(prompt,options)=>call('tasks.start',{prompt:String(prompt),title:options&&options.title!=null?String(options.title):undefined,ai:options&&options.ai!=null?String(options.ai):undefined}),status:id=>call('tasks.status',{id:String(id)})}),
  on,
  tools:Object.freeze({handle:handle('tool')}),
  automations:Object.freeze({handle:handle('automation')})
};
Object.defineProperty(W,'exomina',{value:Object.freeze(api),enumerable:true});
})();`;
