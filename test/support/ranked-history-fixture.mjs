import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ChatMemoryTree} from '../../desktop/chat-memory-tree.mjs';
import {ChatMemorySearch,runIndexRequest} from '../../desktop/chat-memory-search.mjs';
import {ConversationTools} from '../../desktop/conversation-tools.mjs';

export const unpack=response=>JSON.parse(response.content[0].text);
export async function historyFixture(t,{searchPages}={}) {
  const directory=await mkdtemp(path.join(tmpdir(),'exomina-history-pages-'));
  const tree=await new ChatMemoryTree(directory).init(),search=await new ChatMemorySearch(directory).init();
  let shared=true;const chats=[];
  const api=new ConversationTools({getConversations:()=>chats,getMemoryEnabled:()=>shared,getSearch:async()=>search,getChatMemory:async()=>tree,searchPages});
  t.after(async()=>{try{await search.close();}finally{try{await tree.close();}finally{await rm(directory,{recursive:true,force:true});}}});
  const add=async(id,kind,text,extra={})=>{
    let chat=chats.find(row=>row.id===id);if(!chat){chat={id,title:id,messages:[]};chats.push(chat);}
    const record=await tree.append(id,{key:'record-'+(await tree.stats(id)).total,kind,role:kind==='echo'?'tool':'user',text,createdAt:'2026-11-01T00:00:00Z',...extra});return record.id;
  };
  const sync=()=>runIndexRequest(directory,{type:'backfill'});
  const find=async(id,query,args={})=>unpack(await api.call('conversation_find',{conversationId:id,query,...args},id));
  return {tree,search,api,chats,directory,add,sync,find,setShared:value=>{shared=value;}};
}
export async function traverse(f,id,query,sizes=[10]) {
  let offset=0,cursor,round=0;const results=[],pages=[];
  do{
    if(round>1024)throw Error('Search continuation did not terminate.');
    const page=await f.find(id,query,{offset,limit:sizes[round++%sizes.length],...(cursor?{cursor}:{})});
    pages.push(page);results.push(...page.results);offset=page.nextOffset;cursor=page.cursor;
  }while(offset!==null);
  return {results,pages};
}
