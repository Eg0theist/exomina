// Synthetic IPC; real upload/asset/workspace modules, confined to the temporary QA profile.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {waitingBackend} from './qa-waiting-backend.mjs';
import {ChatUploads} from '../desktop/chat-uploads.mjs';
import {AssetStore} from '../desktop/assets.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
export async function composerAttachmentBackend({profile,emit}) {
 const base=await waitingBackend({profile,emit}),workspace=base.store.state.settings.workspace;
 const assets=new AssetStore(profile);await assets.init();
 const workspaceTools=new WorkspaceTools({dataDir:profile,getSettings:()=>base.store.state.settings,approve:async()=>true});
 const uploads=new ChatUploads({dataDir:profile,assets,workspaceTools});await uploads.init();
 base.store.state.conversations=[
  {id:'owner',title:'Image draft owner',provider:'codex',updatedAt:'2026-01-02',messages:[{id:'owner-start',role:'assistant',provider:'codex',content:'Synthetic image review.'}]},
  {id:'elsewhere',title:'Other draft',provider:'codex',updatedAt:'2026-01-01',messages:[{id:'other-start',role:'assistant',provider:'codex',content:'Synthetic unrelated chat.'}]}
 ];
 await base.store.save();
 let sendMode='success',sendGate=null,serial=0;
 return {
  base,
  sendMode(value){sendMode=value;},
  pending(){return {send:!!sendGate};},
  releaseSend(){if(!sendGate)throw Error('No held send');const gate=sendGate;sendGate=null;gate.resolve();},
  open(id){emit({type:'chat.open',conversationId:id});},
  async inspect(uploadId){
   const record=uploads.records[uploadId];if(!record)throw Error('No synthetic upload record');
   const bytes=await readFile(path.join(workspace,record.attachment.relativePath));
   return {sha256:createHash('sha256').update(bytes).digest('hex')};
  },
  async invoke(method,payload={}) {
   if(['workspace.shell','workspace.write','chat.cancel'].includes(method))throw Error('Live operation forbidden by composer fixture');
   if(method==='asset.read')return assets.get(payload.id);
   if(method==='attachment.put')return uploads.put(payload);
   if(method==='chat.send'){
    const records=uploads.resolve(payload.attachments),id=payload.conversationId||'created-'+(++serial);
    await uploads.input(records);
    if(sendMode==='hold')await new Promise((resolve,reject)=>{sendGate={resolve,reject};});
    let chat=base.store.state.conversations.find(chat=>chat.id===id);
    if(!chat){chat={id,title:'Created image chat '+serial,provider:'codex',messages:[]};base.store.state.conversations.unshift(chat);}
    chat.messages.push({id:'sent-'+serial,role:'user',content:payload.text,attachments:records.map(record=>record.attachment)});
    await base.store.save();return {conversationId:id};
   }
   if(method==='conversations.memoryStats')return {deletable:0,shared:0,independent:0};
   if(method==='conversations.delete'){base.store.state.conversations=base.store.state.conversations.filter(chat=>chat.id!==payload.id);await base.store.save();return {};}
   if(method==='usage.refresh')return {usage:{}};
   return base.invoke(null,method,payload);
  },
 };
}
