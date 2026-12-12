import fs from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {ProviderManager} from '../../desktop/providers.mjs';
import {captureRunWorkspace} from '../../desktop/run-workspace.mjs';

export const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
class Child extends EventEmitter{
 constructor(){super();this.stdin=new PassThrough();this.stdout=new PassThrough();this.stderr=new PassThrough();this.killed=false;}
 kill(){if(this.killed)return;this.killed=true;this.emit('close',0);}
 finish(){if(this.killed)return;this.stdout.write(JSON.stringify({type:'result',subtype:'success',result:'Synthetic completion',session_id:'fixture-session'})+'\n');this.stdout.end();this.stderr.end();this.emit('close',0);}
}
export async function providerFixture(t,{exclude=async()=>{}}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-provider-workspace-'));
 const first=path.join(root,'first'),second=path.join(root,'second'),alias=path.join(root,'selected'),dataDir=path.join(root,'data');
 let manager;t.after(async()=>{manager?.close();await fs.rm(root,{recursive:true,force:true});});
 await Promise.all([first,second,dataDir].map(p=>fs.mkdir(p)));
 const linkKind=process.platform==='win32'?'junction':'dir';await fs.symlink(first,alias,linkKind);
 const settings={workspace:alias},calls=[],started=deferred();let threadHook=async()=>{},resumeMismatch=false,executableHook=async()=>{},spawnHook,turnHook=()=>{};
 const capture=()=>captureRunWorkspace({workspace:settings.workspace,getWorkspace:()=>settings.workspace,exclude});
 manager=new ProviderManager({dataDir,workspace:first,isProviderEnabled:()=>true,getWorkspaceBinding:options=>options.workspaceBinding||capture(),spawnImpl:(_file,args,options)=>{
  const child=new Child();calls.push({kind:'claude-spawn',resolved:realpathSync(options.cwd),cwd:options.cwd});if(spawnHook)spawnHook(child,args,options);else setImmediate(()=>child.finish());return child;
 }});
 manager.adapters.clear();manager.claudeFreshAt=Date.now();manager.validateEffort=async()=>undefined;manager.validateSpeed=async()=>undefined;manager.executable=async()=>{await executableHook();return process.execPath;};
 const rpc={closed:false,request:async(method,params)=>{
  calls.push({kind:method,params,...(params?.cwd?{cwd:params.cwd,resolved:await fs.realpath(params.cwd)}:{})});
  if(method==='account/read')return {account:{type:'chatgpt'}};
  if(method==='thread/start'||method==='thread/resume'){
   await threadHook(method,params);
   return {thread:{id:'fixture-thread',status:{type:'idle'}},cwd:params.cwd,sandbox:{type:resumeMismatch&&method==='thread/resume'?'readOnly':'workspaceWrite'},approvalPolicy:params.approvalPolicy,approvalsReviewer:params.approvalsReviewer};
  }
  if(method==='turn/start'){setImmediate(()=>{started.resolve();turnHook();});return {turn:{id:'fixture-turn'}};}
  if(method==='turn/steer')return {turnId:params.expectedTurnId};
  if(['turn/interrupt','thread/unsubscribe'].includes(method))return {};
  throw Error('Unexpected inert request: '+method);
 },close(){}};
 manager.getCodex=async()=>rpc;manager.rpc=rpc;
 const complete=()=>manager.codexNotification('turn/completed',{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed',items:[]}});
 return {root,first,second,alias,dataDir,manager,calls,settings,capture,started,complete,
  redirect:async()=>{await fs.unlink(alias);await fs.symlink(second,alias,linkKind);},
  request:(provider='claude',extra={})=>({provider,conversationId:'synthetic',prompt:'Synthetic project work',workspace:settings.workspace,noTools:true,noAuthRetry:true,...extra}),
  onThread:fn=>{threadHook=fn;},onTurn:fn=>{turnHook=fn;},onSpawn:fn=>{spawnHook=fn;},onExecutable:fn=>{executableHook=fn;},mismatchedResume:()=>{resumeMismatch=true;}
 };
}
