import {lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {pathsEqual} from './path-policy.mjs';

const changed=()=>Error('The attachment project folder changed or cannot be verified. Attach these files again in the current folder.');
const invalid=()=>Error('The attachment has invalid workspace or placement metadata. Attach it again.');
const absolute=value=>typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sameIdentity=(a,b)=>a!==null&&b!==null&&a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs;
const validIdentity=value=>value===null||value&&typeof value==='object'&&/^(?:0|[1-9][0-9]*)$/.test(value.dev)&&/^[1-9][0-9]*$/.test(value.ino)&&/^[1-9][0-9]*$/.test(value.birthtimeNs)&&['dev','ino','birthtimeNs'].every(key=>typeof value[key]==='string');

async function directoryIdentity(root){
 const info=await lstat(root,{bigint:true});
 if(!info.isDirectory()||info.isSymbolicLink()||!pathsEqual(await realpath(root),root))throw changed();
 // Keep unsupported volumes usable, without treating a missing identity as proof.
 return info.ino>0n&&info.dev>=0n&&info.birthtimeNs>0n
  ?{dev:String(info.dev),ino:String(info.ino),birthtimeNs:String(info.birthtimeNs)}:null;
}

/** Capture starts at put admission, before waiting for an earlier upload or assets. */
export async function captureUploadWorkspace(workspaceTools,workspace){
 const root=await realpath(workspace),identity=await directoryIdentity(root);
 const binding={workspace,root,identity};
 await assertUploadWorkspace(binding,workspaceTools);
 return binding;
}

/** Root observations detect changes; they do not pin an inode against later IO. */
export async function assertUploadWorkspace(binding,workspaceTools,{selection=true}={}){
 try{
 const selected=()=>!selection||pathsEqual(binding.workspace,workspaceTools.getSettings().workspace);
 if(!selected()||!pathsEqual(await realpath(binding.workspace),binding.root))throw changed();
 await workspaceTools.excludePrivate(binding.root);
 const current=await directoryIdentity(binding.root);
 if(binding.identity!==null&&!sameIdentity(binding.identity,current))throw changed();
 if(!selected()||!pathsEqual(await realpath(binding.workspace),binding.root))throw changed();
 }catch(error){if(['ENOENT','ENOTDIR','ELOOP'].includes(error.code))throw changed();throw error;}
}

export function assertUploadOwnership(binding,ownership){
 if(!pathsEqual(binding.root,ownership.workspace)||binding.identity!==null&&!sameIdentity(binding.identity,ownership.root))throw changed();
}

/** Use existing disposal provenance for input too; malformed records never fall
 * back to legacy. Plain legacy paths retain compatibility, not historical proof. */
export function uploadWorkspacePlacement(record){
 // Older reserved-name normalization could prefix an already 160-char name.
 // Read those 161–165-char records without relabeling; new names stay <=160.
 const {workspace,attachment:a,ownership}=record||{};
 if(!absolute(workspace)||!a||typeof a.name!=='string'||!a.name||a.name.length>165||
  /[\\/<>:"|?*\x00-\x1f\x7f]/.test(a.name)||/[. ]$/.test(a.name)||!UUID.test(a.uploadId)||
  typeof a.relativePath!=='string'||!Number.isSafeInteger(a.bytes)||a.bytes<0||a.bytes>20*1024*1024||
  !['file','image'].includes(a.kind)||record.text!==null&&typeof record.text!=='string')throw invalid();
 const parts=a.relativePath.split(/[\\/]/);
 if(parts.length!==3||parts[0]!=='.exomina-attachments'||!UUID.test(parts[1])||parts[2]!==a.name||
  path.normalize(a.relativePath)!==path.join(...parts))throw invalid();
 if(ownership!==undefined&&(ownership?.version!==1||!absolute(ownership.workspace)||!Object.hasOwn(ownership,'root')||!validIdentity(ownership.root)))throw invalid();
 const root=ownership===undefined?path.resolve(workspace):ownership.workspace;
 const binding={workspace:path.resolve(workspace),root,identity:ownership?.root??null};
 return {binding,file:path.join(root,...parts),name:a.name};
}

export async function assertUploadInput(placement,workspaceTools){
 await assertUploadWorkspace(placement.binding,workspaceTools);
 const current=await workspaceTools.fileTarget(placement.file);
 if(!pathsEqual(current.root,placement.binding.root)||!pathsEqual(current.actual,placement.file))throw changed();
 await assertUploadWorkspace(placement.binding,workspaceTools);
}
