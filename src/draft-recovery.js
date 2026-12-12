// Text stays in this renderer until the main-owned service acknowledges it.
// Saved drafts restore straight into an empty composer on reopen, while newer
// local input is never overwritten and stays separate from recovery candidates.
export async function draftRecoveryRequest(api,method,payload={}){
 const reply=await api.invoke(method,payload);
 if(reply?.format!=='draft-recovery-reply-v1')throw Error('Draft recovery returned an unreadable response.');
 if(reply.error)throw Object.assign(Error(reply.error.message||'Draft recovery could not finish.'),{code:reply.error.code});
 return reply.value;
}
export class DraftRecoveryClient{
 constructor({api,store,schedule=(fn,ms)=>setTimeout(fn,ms),unschedule=id=>clearTimeout(id),delay=250,now=Date.now}){
  Object.assign(this,{api,store,schedule,unschedule,delay,now});this.entries=new Map();this.closed=false;
  this.stopEvents=api.onEvent?.(event=>{if(event.type==='drafts.changed')for(const [id,e]of this.entries){this.unschedule(e.timer);e.timer=null;e.generation++;e.loaded=false;e.candidate=null;this.publish(e,{phase:'loading'});this.load(id,{preserveLocal:true});}});
  this.onPageHide=()=>this.flush();
  this.onVisibility=()=>{if(globalThis.document?.visibilityState==='hidden')this.flush();};
  if(typeof globalThis.window?.addEventListener==='function'){
   globalThis.window.addEventListener('pagehide',this.onPageHide);
   globalThis.window.addEventListener('beforeunload',this.onPageHide);
  }
  if(typeof globalThis.document?.addEventListener==='function'){
   globalThis.document.addEventListener('visibilitychange',this.onVisibility);
  }
 }
 entry(id){if(!this.entries.has(id)){
  const existing=this.store.get(id);
  const e={id,generation:0,edits:0,loaded:false,saving:false,blocked:false,dirty:existing!=='',editedLocally:existing!=='',hydrating:false,candidate:null,token:null,timer:null,listeners:new Set(),view:{phase:'loading',enabled:false,eligible:false,candidate:null,error:''}};
  e.stop=this.store.subscribe(id,()=>{
   if(e.hydrating)return;
   e.editedLocally=true;e.edits++;e.dirty=true;e.blocked=false;
   if(e.loaded)this.defer(e);
  });this.entries.set(id,e);
 }return this.entries.get(id);}
 publish(e,change={}){e.view={...e.view,...change,candidate:e.candidate};for(const listener of e.listeners)listener();}
 subscribe(id,listener){const e=this.entry(id);e.listeners.add(listener);return()=>e.listeners.delete(listener);}
 snapshot(id){return this.entry(id).view;}
 activate(id){const e=this.entry(id);if(!e.loaded&&!e.loading)this.load(id);return e;}
 async load(id,{preserveLocal=false}={}){
  const e=this.entry(id),generation=++e.generation;e.loading=true;this.publish(e,{phase:'loading',error:''});
  try{
   const result=await draftRecoveryRequest(this.api,'drafts.load',{conversationId:id});if(e.generation!==generation)return;
   e.token={epoch:result.epoch,revision:result.revision};e.loaded=true;e.blocked=false;
   const freshSaved=result.enabled&&result.saved&&result.saved.text&&this.now()-result.saved.at<7*86400000&&result.saved.at<=this.now()?result.saved:null;
   const current=this.store.get(id);
   if(freshSaved&&!preserveLocal&&!e.editedLocally&&current===''){
    e.hydrating=true;
    try{this.store.update(previous=>({...previous,[id]:freshSaved.text}));}
    finally{e.hydrating=false;}
    e.candidate=null;e.dirty=false;
    this.publish(e,{enabled:result.enabled,eligible:result.eligible,phase:'saved',error:'',conflict:false});
    return;
   }
   e.candidate=freshSaved&&current!==freshSaved.text?freshSaved:null;
   const matched=freshSaved?.text===current;
   this.publish(e,{enabled:result.enabled,eligible:result.eligible,phase:e.candidate?'review':matched?'saved':'idle',error:'',conflict:false});
   if(!e.candidate&&e.dirty)this.defer(e);
  }catch(error){if(e.generation===generation){e.blocked=true;this.publish(e,{phase:'error',error:error.message||'Draft recovery could not be read.'});}}
  finally{if(e.generation===generation)e.loading=false;}
 }
 defer(e){
  this.unschedule(e.timer);e.timer=null;
  if(this.closed||!e.loaded||!e.view.enabled||!e.view.eligible||e.candidate||e.blocked)return;
  if(e.view.phase!=='saving'||e.view.error)this.publish(e,{phase:'saving',error:''});if(e.saving)return;
  const wait=this.store.get(e.id)===''?0:this.delay;
  e.timer=this.schedule(()=>{e.timer=null;this.save(e);},wait);
 }
 flush(id){
  if(this.closed)return;
  const targets=id!==undefined?(this.entries.has(id)?[this.entries.get(id)]:[]):[...this.entries.values()];
  for(const e of targets){
   if(e.timer!==null){this.unschedule(e.timer);e.timer=null;}
   if(e.loaded&&e.view.enabled&&e.view.eligible&&!e.candidate&&!e.blocked&&!e.saving&&e.dirty){
    this.save(e);
   }
  }
 }
 async save(e,{text=this.store.get(e.id),dismiss=false}={}){
  if(e.saving||e.blocked||!e.loaded)return;
  const generation=e.generation,edits=e.edits;e.saving=true;e.dirty=false;
  this.publish(e,{phase:'saving',error:''});
  try{
   const result=await draftRecoveryRequest(this.api,'drafts.save',{conversationId:e.id,text,...e.token});if(e.generation!==generation)return;
   e.token={epoch:result.epoch,revision:result.revision};if(dismiss)e.candidate=null;
   const unchanged=e.edits===edits&&this.store.get(e.id)===text;
   this.publish(e,{phase:unchanged?(text?'saved':'cleared'):'saving',error:'',conflict:false});
   e.dirty=!unchanged;
  }catch(error){if(e.generation===generation){e.blocked=true;e.dirty=true;this.publish(e,{phase:'error',error:error.message||'Draft text was not saved.',conflict:error.code==='DRAFT_CONFLICT'});}}
  finally{e.saving=false;if(e.dirty&&!e.blocked&&!e.candidate)this.defer(e);}
 }
 restore(id){const e=this.entry(id);if(!e.candidate||this.store.get(id)!=='')return false;
  if(this.now()-e.candidate.at>=7*86400000||e.candidate.at>this.now()){this.load(id,{preserveLocal:true});return false;}
  const text=e.candidate.text;e.hydrating=true;
  try{this.store.update(previous=>({...previous,[id]:text}));}
  finally{e.hydrating=false;}
  e.editedLocally=true;e.candidate=null;e.dirty=true;
  this.defer(e);return true;
 }
 dismiss(id){const e=this.entry(id);return this.save(e,{text:'',dismiss:true});}
 retry(id){const e=this.entry(id);if(!e.loaded||e.candidate||e.view.conflict)return this.load(id,{preserveLocal:true});e.blocked=false;return this.save(e);}
 dispose(){
  this.closed=true;this.stopEvents?.();
  if(typeof globalThis.window?.removeEventListener==='function'){
   globalThis.window.removeEventListener('pagehide',this.onPageHide);
   globalThis.window.removeEventListener('beforeunload',this.onPageHide);
  }
  if(typeof globalThis.document?.removeEventListener==='function'){
   globalThis.document.removeEventListener('visibilitychange',this.onVisibility);
  }
  for(const e of this.entries.values()){this.unschedule(e.timer);e.generation++;e.loaded=false;e.stop();}this.entries.clear();
 }
}
const clients=new WeakMap();
export function draftRecoveryClient(api,store){let client=clients.get(store);if(!client){client=new DraftRecoveryClient({api,store});clients.set(store,client);}return client;}
