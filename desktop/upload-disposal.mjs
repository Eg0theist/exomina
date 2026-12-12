import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathsEqual} from './path-policy.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const MAX_BYTES=20*1024*1024;
const unsafe=()=>Error('The attachment copy changed or cannot be verified safely. Its record was retained; review the file before discarding this chat.');
const malformed=()=>Error('The attachment has invalid cleanup path or metadata. Its record was retained for review.');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Persist strings: filesystem inode values can exceed Number's exact range.
// Zero/unavailable inodes are not deletion authority on an unsupported volume.
function identity(info,file=false){
 if(info.ino<=0n||info.dev<0n||typeof info.birthtimeNs!=='bigint'||info.birthtimeNs<=0n)return null;
 return {dev:String(info.dev),ino:String(info.ino),birthtimeNs:String(info.birthtimeNs),
  ...(file?{size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)}:{})};
}
async function entry(file){
 try{return await fs.lstat(file,{bigint:true});}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function directory(file,expected){
 const info=await entry(file);if(!info)return false;
 if(!info.isDirectory()||info.isSymbolicLink()||!pathsEqual(await fs.realpath(file),file))throw unsafe();
 if(expected!==undefined&&(!expected||!equal(identity(info),expected)))throw unsafe();
 return identity(info);
}

/** New records bind cleanup to the physical publication location. The file was
 * exclusively opened; the per-upload directory must also be exclusively made.
 * Failed capture leaves publication unacknowledged, never authorizes cleanup. */
export async function captureUploadOwnership(workspace,destination,accepted){
 const root=await fs.realpath(workspace),container=path.dirname(path.dirname(destination)),folder=path.dirname(destination);
 if(!pathsEqual(path.dirname(container),root))throw unsafe();
 const ownership={version:1,workspace:root,root:await directory(root),container:await directory(container),folder:await directory(folder),file:identity(accepted,true)};
 if([ownership.root,ownership.container,ownership.folder].includes(false))throw unsafe();
 const current=await entry(destination);
 if(!current?.isFile()||current.isSymbolicLink()||current.nlink!==1n||!equal(identity(current,true),ownership.file))throw unsafe();
 return ownership;
}

export function uploadRecordSnapshot(record){
 return structuredClone({workspace:record?.workspace,attachment:record?.attachment,ownership:record?.ownership});
}
export const sameUploadRecord=(record,snapshot)=>equal(uploadRecordSnapshot(record),snapshot);

function placement(record,id){
 const {workspace,attachment:a,ownership}=record;
 if(typeof workspace!=='string'||!path.isAbsolute(workspace)||workspace.includes('\0')||!a||a.uploadId!==id||!UUID.test(id)||typeof a.relativePath!=='string'||typeof a.name!=='string'||!a.name||a.name.length>160||
  /[\\/<>:"|?*\x00-\x1f\x7f]/.test(a.name)||/[. ]$/.test(a.name)||/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(a.name)||
  !Number.isSafeInteger(a.bytes)||a.bytes<0||a.bytes>MAX_BYTES||!HASH.test(a.sha256))throw malformed();
 const parts=a.relativePath.split(/[\\/]/);
 if(parts.length!==3||parts[0]!=='.exomina-attachments'||!UUID.test(parts[1])||parts[2]!==a.name||path.normalize(a.relativePath)!==path.join(...parts))throw malformed();
 if(ownership!==undefined&&(ownership?.version!==1||typeof ownership.workspace!=='string'||!path.isAbsolute(ownership.workspace)||['root','container','folder','file'].some(key=>!Object.hasOwn(ownership,key))))throw malformed();
 const root=ownership?.workspace||path.resolve(workspace),container=path.join(root,parts[0]),folder=path.join(container,parts[1]);
 return {record,id,root,container,folder,file:path.join(folder,a.name)};
}

async function ancestors(plan){
 const {record,root,container,folder}=plan,own=record.ownership;
 if(own&&['root','container','folder','file'].some(key=>!own[key]))throw unsafe();
 // New records support a configured workspace alias only while it still names
 // the captured canonical root. Legacy records cannot prove an alias's history.
 if(!pathsEqual(await fs.realpath(record.workspace),root))throw unsafe();
 if(!own&&!pathsEqual(path.resolve(record.workspace),root))throw unsafe();
 const roots=[];
 for(const [file,key] of [[root,'root'],[container,'container'],[folder,'folder']]){
  const observed=await directory(file,own?own[key]:undefined);
  if(observed===false){
   // The workspace itself must remain available. Below a verified parent,
   // absent entries are an idempotent completion, never a link to follow.
   if(file===root)throw unsafe();
   return {missing:true,roots};
  }
  if(observed===null)throw unsafe();
  roots.push(observed);
 }
 return {missing:false,roots};
}

/** Verify one exact copy with bounded reads. No directory enumeration, recursive
 * deletion or shared AssetStore disposal belongs to this authority. */
export async function prepareUploadDisposal(record,id,excludePrivate){
 const plan=placement(record,id);
 await excludePrivate(plan.root);
 const parents=await ancestors(plan);plan.parents=parents;
 if(parents.missing){plan.info=null;return plan;}
 const before=await entry(plan.file);
 if(!before){plan.info=null;return plan;}
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size!==BigInt(record.attachment.bytes))throw unsafe();
 const info=identity(before,true);
 if(!info||record.ownership&&(!record.ownership.file||!equal(info,record.ownership.file)))throw unsafe();
 const handle=await fs.open(plan.file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
 try{
  if(!equal(identity(await handle.stat({bigint:true}),true),info))throw unsafe();
  const hash=createHash('sha256'),buffer=Buffer.alloc(64*1024);let offset=0;
  while(offset<record.attachment.bytes){
   const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,record.attachment.bytes-offset),offset);
   if(!bytesRead)throw unsafe();hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
  }
  if(hash.digest('hex')!==record.attachment.sha256||!equal(identity(await handle.stat({bigint:true}),true),info))throw unsafe();
 }finally{await handle.close();}
 plan.info=info;
 // Recheck names as well as the opened object after the asynchronous reads.
 await assertUploadDisposal(plan);
 return plan;
}

async function assertUploadDisposal(plan){
 const parents=await ancestors(plan);
 if(!equal(parents,plan.parents))throw unsafe();
 if(parents.missing)return false;
 const current=await entry(plan.file);
 if(!current)return false;
 if(!plan.info||!current.isFile()||current.isSymbolicLink()||current.nlink!==1n||!equal(identity(current,true),plan.info))throw unsafe();
 return true;
}

/** This is a checked pathname operation, not an openat-style race-proof unlink.
 * Leave directories intact for added work and for safely retrying missing files. */
export async function removeUploadCopy(plan){
 if(!await assertUploadDisposal(plan))return;
 try{await fs.unlink(plan.file);}
 catch(error){if(error.code!=='ENOENT')throw error;await assertUploadDisposal(plan);}
}
