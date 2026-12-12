import {lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathsEqual,normalizedPath} from './path-policy.mjs';

const bindings=new WeakSet();
const projectKeys=new WeakMap();
const changed=()=>Object.assign(Error('The project folder changed or could not be verified. Review the folder and start a new request. Already-running work may still need to be stopped.'),{code:'runWorkspaceChanged'});
const absolute=value=>typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0');
function identity(info){
 if(!info.isDirectory()||info.isSymbolicLink()||typeof info.dev!=='bigint'||info.dev<0n||typeof info.ino!=='bigint'||info.ino<=0n||typeof info.birthtimeNs!=='bigint'||info.birthtimeNs<=0n)throw changed();
 return {dev:info.dev,ino:info.ino,birthtimeNs:info.birthtimeNs};
}
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs;

/** One accepted project for a run. Observations detect substitutions, not an
 * atomic inode pin or a monitor of already-running native tools. Content edits
 * are allowed. A changed selection restored between observations is unobserved. */
export async function captureRunWorkspace({workspace,getWorkspace=()=>workspace,isActive=()=>true,exclude=async()=>{}}){
 if(!absolute(workspace))throw changed();
 const configured=path.resolve(workspace);let failure,root,accepted;
 const live=()=>{if(!isActive())throw Object.assign(Error('The project task has stopped.'),{code:'runWorkspaceStopped'});};
 const selected=()=>{const current=getWorkspace();if(!absolute(current)||!pathsEqual(configured,current))throw changed();};
 const assert=async()=>{
  if(failure)throw failure;
  try{
   live();selected();
   if(!pathsEqual(await realpath(configured),root))throw changed();
   await exclude(root);
   if(!same(accepted,identity(await lstat(root,{bigint:true})))||!pathsEqual(await realpath(root),root))throw changed();
   selected();
   if(!pathsEqual(await realpath(configured),root))throw changed();
   live();selected();if(failure)throw failure;
  }catch(error){failure||=['runWorkspaceChanged','runWorkspaceStopped'].includes(error.code)?error:Object.assign(changed(),{cause:error});throw failure;}
 };
 try{live();selected();root=await realpath(configured);accepted=identity(await lstat(root,{bigint:true}));await assert();}
 catch(error){if(['runWorkspaceChanged','runWorkspaceStopped'].includes(error.code))throw error;throw Object.assign(changed(),{cause:error});}
 const binding=Object.freeze({workspace:root,configured,assert});bindings.add(binding);
 projectKeys.set(binding,createHash('sha256').update(JSON.stringify([normalizedPath(root),String(accepted.dev),String(accepted.ino),String(accepted.birthtimeNs)])).digest('hex'));
 return binding;
}

export async function assertRunWorkspace(binding){
 if(!bindings.has(binding))throw Error('A captured run project is required.');
 await binding.assert();
}

/** Read-only preparation must finish under the same project as it began. */
export async function withRunWorkspace(binding,operation){
 await assertRunWorkspace(binding);
 const result=await operation(binding.workspace);
 await assertRunWorkspace(binding);
 return result;
}

/** Preserve the exact project across an approval without changing declines. */
export async function approveRunWorkspace(binding,request){
 if(binding)await assertRunWorkspace(binding);
 const result=await request();
 if(binding&&result.approved)await assertRunWorkspace(binding);
 return result;
}

/** Supplying a factory makes the project contract mandatory for an app runner.
 * Low-level protocol consumers without a factory retain their legacy contract. */
export async function bindWorkspaceRequest(options,getBinding){
 if(!getBinding&&!options.workspaceBinding)return {...options};
 const binding=options.workspaceBinding||await getBinding(options);
 if(!bindings.has(binding)||options.workspace!==undefined&&(!absolute(options.workspace)||!pathsEqual(options.workspace,binding.workspace)&&!pathsEqual(options.workspace,binding.configured)))throw changed();
 await assertRunWorkspace(binding);
 return {...options,workspace:binding.workspace,workspaceBinding:binding};
}

/** Child work must reuse its live parent's binding; it must never recapture the
 * current folder and combine it with context prepared for the earlier project. */
export function parentRunWorkspace(run){
 if(!run||run.cancelled||!bindings.has(run.workspaceBinding))throw Error('The parent project task has stopped or has no captured project.');
 return run.workspaceBinding;
}

/** Session provenance is separate from per-turn liveness. Legacy sessions lack
 * this receipt, so prompt planning must build a fresh conversation view for them. */
export function savedRunSession(chat,key,binding){
 if(!bindings.has(binding))throw Error('A captured run project is required.');
 const session=chat.sessions?.[key],receipt=chat.sessionWorkspaces?.[key];
 return typeof session==='string'&&session&&receipt?.sessionId===session&&receipt.project===projectKeys.get(binding)?session:undefined;
}

export function rememberRunSession(chat,key,sessionId,binding){
 if(!bindings.has(binding))throw Error('A captured run project is required.');
 chat.sessions??={};
 if(typeof sessionId!=='string'||!sessionId){delete chat.sessions[key];if(chat.sessionWorkspaces)delete chat.sessionWorkspaces[key];return;}
 chat.sessions[key]=sessionId;chat.sessionWorkspaces??={};
 chat.sessionWorkspaces[key]={sessionId,project:projectKeys.get(binding)};
}

/** Application runner factory. Active jobs receive a retained binding too,
 * including entry paths which do not go through the ordinary chat composer. */
export async function resolveRunWorkspace(options,{getRun,getWorkspace,defaultWorkspace,isInert=()=>false,exclude}){
 const run=getRun(options.conversationId),retained=options.workspaceBinding||run?.workspaceBinding;
 if(retained)return retained;
 const workspace=options.workspace||defaultWorkspace;
 const binding=await captureRunWorkspace({workspace,...(run?{
  getWorkspace:()=>getWorkspace(options.conversationId),
  isActive:()=>getRun(options.conversationId)===run&&!run.cancelled,
 }:{}),...(isInert(options.conversationId)?{}:{exclude})});
 if(run){if(getRun(options.conversationId)!==run||run.cancelled)throw Error('The run has stopped.');run.workspaceBinding=binding;}
 return binding;
}
