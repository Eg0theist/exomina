// Directory identity observations complement fs.watch; they cannot prove event
// completeness, atomically pin a path, or detect a substitution between checks.
import {EventEmitter} from 'node:events';
import {watch as nativeWatch} from 'node:fs';
import {captureRunWorkspace,assertRunWorkspace} from './run-workspace.mjs';

export const FOLDER_WATCH_LIMITS=Object.freeze({healthMs:30_000,eventMs:1_000,probeMs:2_000,outstanding:20});
const unverified=cause=>Object.assign(Error('The watched folder changed or could not be verified. Review the folder and enable the trigger again.'),{code:'watchedFolderUnverified',cause});
const stopped=()=>Object.assign(Error('Folder watching has stopped.'),{code:'watchedFolderStopped'});

/** Slots remain occupied after a caller timeout until the actual OS work settles. */
export function createFolderProbePool(limit=FOLDER_WATCH_LIMITS.outstanding){
 let outstanding=0;
 return {get outstanding(){return outstanding;},run(work){
  if(outstanding>=limit)return Promise.reject(unverified(Error('Folder verification is busy.')));
  outstanding++;const raw=Promise.resolve().then(work);
  raw.then(()=>{outstanding--;},()=>{outstanding--;});return raw;
 }};
}
const probes=createFolderProbePool();

export class VerifiedFolderWatch extends EventEmitter{
 constructor(folder,options,listener,{watch=nativeWatch,capture=captureRunWorkspace,verify=assertRunWorkspace,pool=probes,setTimer=setTimeout,clearTimer=clearTimeout,monotonic=()=>performance.now(),limits=FOLDER_WATCH_LIMITS}={}){
  super();Object.assign(this,{folder,options,listener,watch,capture,verify,pool,setTimer,clearTimer,monotonic,limits});
  this.closed=false;this.active=false;this.failure=null;this.native=null;this.timer=null;this.deadline=null;this.operation=null;
  this.waiters=new Set();
  this.ready=this.open().catch(error=>{if(!this.closed)this.fail(error);return null;});
 }
 async bounded(work){
  if(this.closed)throw this.failure||stopped();
  const raw=this.pool.run(work);let timer,cancel;
  const closed=new Promise((_,reject)=>{cancel=()=>reject(this.failure||stopped());this.waiters.add(cancel);});
  const timeout=new Promise((_,reject)=>{timer=this.setTimer(()=>reject(unverified(Error('Folder verification timed out.'))),this.limits.probeMs);this.deadline=timer;timer?.unref?.();});
  try{return await Promise.race([raw,timeout,closed]);}
  finally{this.waiters.delete(cancel);this.clearTimer(timer);if(this.deadline===timer)this.deadline=null;}
 }
 async open(){
  this.binding=await this.bounded(()=>this.capture({workspace:this.folder,isActive:()=>!this.closed}));
  if(this.closed)return;
  this.native=this.watch(this.binding.workspace,this.options,(type,name)=>{
   if(this.closed)return;
   this.schedule(this.limits.eventMs);this.listener(type,name);
  });
  this.native.on?.('error',error=>{if(!this.closed)this.fail(error);});
  await this.probe();
  if(!this.closed){this.active=true;this.schedule(this.limits.healthMs);this.emit('ready');}
 }
 probe(){
  if(this.closed)return Promise.reject(this.failure||stopped());
  if(this.operation)return this.operation;
  const work=this.bounded(()=>this.verify(this.binding)).catch(error=>{if(!this.closed)this.fail(error);throw this.failure||error;});
  const finished=work.finally(()=>{if(this.operation===finished)this.operation=null;});this.operation=finished;return finished;
 }
 /** Every caller gets an observation started after this request. If an earlier
  * probe is running, wait for it, then share one fresh follow-up with peers. */
 async check(){
  await this.ready;if(this.closed)throw this.failure||stopped();
  const earlier=this.operation;if(earlier)await earlier;
  if(this.closed)throw this.failure||stopped();
  return this.probe();
 }
 schedule(delay){
  if(this.closed)return;
  // Native bursts cannot move the first event deadline. Periodic checks have a
  // slower deadline and may be brought forward once by the first notification.
  const due=this.monotonic()+delay;
  if(this.timer!==null&&this.timerAt<=due)return;
  if(this.timer!==null)this.clearTimer(this.timer);
  this.timerAt=due;this.timer=this.setTimer(()=>{
   this.timer=null;if(this.closed)return;
   this.check().then(()=>this.schedule(this.limits.healthMs),()=>{});
  },delay);this.timer?.unref?.();
 }
 fail(error){
  if(this.closed)return;
  this.failure=error?.code==='watchedFolderUnverified'?error:unverified(error);
  this.close();if(this.listenerCount('error'))this.emit('error',this.failure);
 }
 close(){
  if(this.closed)return;
  this.closed=true;this.active=false;for(const cancel of this.waiters)cancel();this.waiters.clear();
  if(this.timer!==null)this.clearTimer(this.timer);this.timer=null;
  if(this.deadline!==null)this.clearTimer(this.deadline);this.deadline=null;
  try{this.native?.close();}catch{}
 }
}
export const watchVerifiedFolder=(folder,options,listener)=>new VerifiedFolderWatch(folder,options,listener);
