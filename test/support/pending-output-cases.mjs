import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ChatMemoryTree} from '../../desktop/chat-memory-tree.mjs';
import {ChatMemoryService} from '../../desktop/chat-memory-service.mjs';

export const pendingOutputCases=Object.freeze([
 'fenced-native-terminal','before-commit-native-terminal','before-commit-finish',
 'after-commit-native-terminal','after-commit-status','multi-output-finish',
].map(name=>Object.freeze({name,texts:Object.freeze(name==='multi-output-finish'?['Exact first source 😀\0tail','Exact second source é\nend']:['Exact '+name+' source 😀\0tail'])})));
export const outputKey=(id='tool-0',chatId='chat')=>`native:run:${id}`;
export async function recordingFixture(t){
 const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-pending-output-'));
 const tree=await new ChatMemoryTree(scratch,{repairInWorker:false}).init();
 const settings={chatMemoryEnabled:true,chatMemorySummaries:false};let privateChat=false;
 const statuses=[];const service=new ChatMemoryService({tree,settings:()=>settings,isPrivate:()=>privateChat,onStatus:value=>statuses.push(value)});
 const originalAppend=tree.append.bind(tree),originalStats=tree.stats.bind(tree);
 const restore=()=>{tree.append=originalAppend;tree.stats=originalStats;};
 t.after(async()=>{restore();await service.close();await fs.rm(scratch,{recursive:true,force:true});});
 const event=(id,text,status='done',chatId='chat')=>service.providerEvent({type:'chat.tool',conversationId:chatId,provider:'synthetic',id,name:'workspace_read',...(text!==undefined?{output:text}:{}),status},'run');
 const input=async(id='tool-0',chatId='chat')=>{service.providerEvent({type:'chat.tool',conversationId:chatId,id,name:'workspace_read',input:{path:'synthetic-'+id+'.txt'},status:'working'},'run');await service.queue;};
 const rows=async(chatId='chat')=>(await tree.originals(chatId,{limit:128})).originals;
 const finish=()=>service.finish({id:'chat',messages:[]});
 const unFence=async()=>{let page;do{page=await tree.repairJoinedCaches('chat',{limit:64});}while(page.phase!=='done');const released=await tree.finishJoinedMaintenance('chat');if(!released.released)throw Error('Synthetic maintenance fence could not be released');};
 return {tree,service,settings,statuses,event,input,rows,finish,unFence,restore,setPrivate:value=>privateChat=value,originalAppend,originalStats};
}
