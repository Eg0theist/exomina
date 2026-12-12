import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {ChatUploads} from '../../desktop/chat-uploads.mjs';
import {AssetStore} from '../../desktop/assets.mjs';
import {WorkspaceTools} from '../../desktop/workspace-tools.mjs';

export const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8QsAAAAASUVORK5CYII=';
export const textUpload=(name='upload.txt',body='SYNTHETIC_UPLOAD')=>({name,dataBase64:Buffer.from(body).toString('base64')});
export const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
export async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-upload-disposal-'));
 const originals=new Map();let assets,uploads;
 t.after(async()=>{
  await uploads?.queue.catch(()=>{});
  for(const [method,original] of originals)fs[method]=original;
  syncBuiltinESMExports();assets?.close();
  await fs.rm(root,{recursive:true,force:true});
 });
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');
 await fs.mkdir(dataDir);await fs.mkdir(workspace);
 const settings={workspace};assets=new AssetStore(dataDir);await assets.init();
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>true});
 uploads=new ChatUploads({dataDir,assets,workspaceTools:tools});await uploads.init();
 const file=path.join(dataDir,'chat-uploads.json');
 const reopen=async()=>{const next=new ChatUploads({dataDir,assets,workspaceTools:tools});await next.init();return next;};
 return {root,dataDir,workspace,settings,assets,tools,uploads,file,reopen,
  put:(value=textUpload())=>uploads.put(value),
  location:attachment=>path.join(workspace,attachment.relativePath),
  bytes:()=>fs.readFile(file,'utf8'),
  hook(method,action){
   if(!originals.has(method))originals.set(method,fs[method]);
   const original=originals.get(method);
   fs[method]=(...args)=>action((...values)=>original.apply(fs,values),...args);
   syncBuiltinESMExports();
  }
 };
}
