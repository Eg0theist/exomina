import {lstat,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {durableReplace} from './durable-state.mjs';

export const DRAFT_LIMITS=Object.freeze({records:20,textBytes:32768,ageMs:7*86400000,fileBytes:1024*1024});
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const identity=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(v)&&!['new-private','__proto__','constructor','prototype'].includes(v)&&!v.startsWith('pending-');
const token=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
const fail=(code,message)=>Object.assign(Error(message),{code});
const conflict=()=>fail('DRAFT_CONFLICT','Saved draft changed in another window. Your current text was kept. Reload saved draft to review it.');
const fresh=()=>({format:1,enabled:true,epoch:randomUUID(),records:{}});
const bytes=s=>Buffer.byteLength(s,'utf8');
const unavailable = 'Draft recovery is unavailable. Saved text may remain on this device.';
function valid(value){
 if(!object(value)||value.format!==1||typeof value.enabled!=='boolean'||!token(value.epoch)||!object(value.records)||Object.keys(value.records).length>DRAFT_LIMITS.records)throw Error('Invalid draft file');
 for(const [id,row]of Object.entries(value.records))if(!identity(id)||!object(row)||!token(row.revision)||typeof row.text!=='string'||bytes(row.text)>DRAFT_LIMITS.textBytes||!Number.isFinite(row.at)||row.at<0)throw Error('Invalid draft record');
 if(!value.enabled&&Object.keys(value.records).length)throw Error('Disabled file contains draft text');
 return value;
}

/** Only the trusted main desktop frame receives draft text. */
export function invokeDraftRecovery(service,method,payload,{caller,mainCaller}){
 if(!caller||caller!==mainCaller)throw fail('DRAFT_CALLER','Draft recovery is available only in the main desktop window.');
 if(!service)throw fail('DRAFT_STORAGE_UNAVAILABLE','Draft recovery is not ready.');
 return Promise.resolve().then(()=>service.invoke(method,payload)).then(value=>({format:'draft-recovery-reply-v1',value}),error=>({format:'draft-recovery-reply-v1',error:{code:typeof error.code==='string'?error.code:'DRAFT_UNAVAILABLE',message:error.message||'Draft recovery could not finish.'}}));
}
export function personalDraftEligible(id,getChats,scopes){
 if(!identity(id))return false;
 if(id==='new')return true;
 const chat=getChats().find(chat=>chat.id===id);
 return !!chat&&chat.private!==true&&!scopes.isScoped(id);
}
export function draftRecoveryMainCaller(event,mainContents){
 return !!mainContents&&event.sender===mainContents&&event.senderFrame===mainContents.mainFrame;
}
/** Chat deletion already succeeded; cleanup must not misreport it as a failed send/delete. */
export async function forgetDraftAfterDeletion(service,id){
 try{await service?.forget(id);return {cleared:true};}
 catch {
  if (!service.fault) {
   service.fault = unavailable;
   service.changed();
  }
  return {cleared:false};
 }
}

/** One host-owned writer. Tokens protect windows sharing this instance, not
 * independent processes or external file writers. Never infer message delivery.
 * This dedicated file is deliberately outside chat/Store/export/tool schemas.
 */
export class DraftRecovery{
 constructor({
  file, eligible, changed = () => {}, now = Date.now,
  write = durableReplace, io = {lstat, readFile},
 }) {
  Object.assign(this, {file, eligible, changed, now, write, io});
  this.state = fresh();
  this.queue = Promise.resolve();
  this.fault = '';
 }
 async init(){
  try{
   let info;try{info=await this.io.lstat(this.file);}catch(error){if(error.code==='ENOENT')return this;throw error;}
   if(!info.isFile()||info.isSymbolicLink()||info.size>DRAFT_LIMITS.fileBytes)throw Error('Invalid draft storage');
   const text=await this.io.readFile(this.file,'utf8');if(bytes(text)>DRAFT_LIMITS.fileBytes)throw Error('Oversized draft storage');
   this.state=valid(JSON.parse(text));
   const next=structuredClone(this.state);let removed=false;
   for(const [id,row]of Object.entries(next.records))if(!this.allowed(id)||this.expired(row)){delete next.records[id];removed=true;}
   if(removed){next.epoch=randomUUID();await this.commit(next);}
  } catch {
   this.fault ||= unavailable;
  }
  return this;
 }
 allowed(id){try{return identity(id)&&this.eligible(id)===true;}catch{return false;}}
 expired(row){return this.now()-row.at>=DRAFT_LIMITS.ageMs;}
 assertReady() {
  if (this.fault) {
   throw fail('DRAFT_STORAGE_UNAVAILABLE', this.fault);
  }
 }
 status() {
  return {
   available: !this.fault, enabled: !this.fault && this.state.enabled,
   epoch: this.state.epoch, limits: DRAFT_LIMITS,
   ...(this.fault ? {error: this.fault} : {}),
  };
 }
 serial(fn){const next=this.queue.catch(()=>{}).then(fn);this.queue=next;return next;}
 async commit(next) {
  const text = JSON.stringify(valid(next)) + '\n';
  if (bytes(text) > DRAFT_LIMITS.fileBytes) {
   throw fail('DRAFT_CAPACITY',
    'Saved draft storage reached its 1 MiB limit. Current text stays in this window.');
  }
  let published;
  try {
   await this.write(this.file, text, {
    notPublished: () => { published = false; },
    committed: () => { published = true; },
   });
  } catch {
   if (published === false) {
    throw fail('DRAFT_WRITE_FAILED', 'Draft text was not saved. Keep this window open.');
   }
   if (published !== true) {
    // The file may have changed. Other windows must stop using its old tokens.
    this.fault = 'Could not confirm the draft storage change. ' +
     'Restart Exomina to check saved drafts.';
    this.changed();
    this.assertReady();
   }
  }
  this.state = next;
 }
 async configure({enabled,epoch}={}){return this.serial(async()=>{
  this.assertReady();if(typeof enabled!=='boolean')throw fail('DRAFT_INVALID','Choose whether to save draft text.');
  if(epoch!==this.state.epoch)throw conflict();
  if(enabled===this.state.enabled)return this.status();
  const next={...fresh(),enabled};await this.commit(next);this.changed();return this.status();
 });}
 async prune(){
  const next=structuredClone(this.state);let removed=false;
  for(const [id,row]of Object.entries(next.records))if(this.expired(row)||!this.allowed(id)){delete next.records[id];removed=true;}
  if(!removed)return;
  next.epoch=randomUUID();
  try {
   await this.commit(next);
  } catch (error) {
   if (this.fault) {
    throw error;
   }
   this.fault = unavailable;
   throw fail('DRAFT_STORAGE_UNAVAILABLE',
    'Old saved text could not be cleared. Draft recovery is unavailable.');
  }
 }
 load({conversationId}={}){return this.serial(async()=>{
  this.assertReady();await this.prune();if(!this.allowed(conversationId))return {...this.status(),eligible:false,revision:null,saved:null};
  const row=this.state.records[conversationId];
  return {...this.status(),eligible:true,revision:row?.revision||null,saved:this.state.enabled&&row?.text&&!this.expired(row)&&row.at<=this.now()?{text:row.text,at:row.at}:null};
 });}
 async save({conversationId,text,epoch,revision}={}){return this.serial(async()=>{
  this.assertReady();if(!this.state.enabled)throw fail('DRAFT_DISABLED','Draft recovery is turned off. Current text stays in this window.');
  await this.prune();
  if(!this.allowed(conversationId))throw fail('DRAFT_INELIGIBLE','Draft recovery is only for existing personal saved chats.');
  if(typeof text!=='string'||bytes(text)>DRAFT_LIMITS.textBytes)throw fail('DRAFT_TOO_LARGE','Draft text is over the 32 KiB recovery limit. It stays in this window.');
  const current=this.state.records[conversationId];
  if(epoch!==this.state.epoch||revision!==(current?.revision||null))throw conflict();
  if(!current&&!text)return {...this.status(),eligible:true,revision:null,saved:null};
  const next=structuredClone(this.state);
  if(!current&&Object.keys(next.records).length>=DRAFT_LIMITS.records){
   // Tombstone removal invalidates every old null/revision token before reuse.
   for(const [id,row]of Object.entries(next.records))if(!row.text||this.expired(row)||!this.allowed(id))delete next.records[id];
   if(Object.keys(next.records).length>=DRAFT_LIMITS.records)throw fail('DRAFT_CAPACITY','Twenty chat drafts are retained. Turn recovery off to clear them before saving more.');
   next.epoch=randomUUID();
  }
  const row={revision:randomUUID(),text,at:this.now()};next.records[conversationId]=row;
  await this.commit(next);
  if(!this.allowed(conversationId)){
   const cleared=structuredClone(this.state);cleared.epoch=randomUUID();delete cleared.records[conversationId];
   try {
    await this.commit(cleared);
   } catch {
    this.fault ||= unavailable;
   }
   throw fail('DRAFT_INELIGIBLE','This chat is no longer eligible for draft recovery.');
  }
  return {...this.status(),eligible:true,revision:row.revision,saved:text?{text,at:row.at}:null};
 });}
 /** Host lifecycle hook, never a model or remote operation. Failure remains explicit. */
 forget(conversationId){return this.serial(async()=>{
  this.assertReady();if(!Object.hasOwn(this.state.records,conversationId))return this.status();
  const next=structuredClone(this.state);delete next.records[conversationId];next.epoch=randomUUID();await this.commit(next);this.changed();return this.status();
 });}
 invoke(method,payload={}){
  if(method==='drafts.status')return this.status();
  if(method==='drafts.configure')return this.configure(payload);
  if(method==='drafts.load')return this.load(payload);
  if(method==='drafts.save')return this.save(payload);
  throw fail('DRAFT_INVALID','Unknown draft recovery operation.');
 }
}
