// Crash-only subprocess fixture. The parent owns and removes its temporary directory.
import path from 'node:path';
import {Store} from '../../desktop/store.mjs';
import {FollowupQueue,queuedMessageFields,persistTurnStart} from '../../desktop/followup-queue.mjs';

const [dir,pauseAt]=process.argv.slice(2);
const store=new Store(dir,{workspace:path.join(dir,'workspace'),journal:true});await store.init();
const chat=store.create('fixture');await store.save();
let active=true;
async function checkpoint(stage){
  if(stage!==pauseAt)return;
  // Keep the process available for a forced termination, without clean exit/checkpoint.
  process.once('disconnect', () => process.exit(1));
  setTimeout(() => process.exit(1), 30000);
  process.send({stage,conversationId:chat.id});
  await new Promise(()=>{});
}
const queue=new FollowupQueue({getChat:id=>store.conversation(id),isActive:()=>active,
  save:async()=>{
    await store.save({recent:true});
    const item=chat.queuedFollowups?.items[0];
    await checkpoint(!item?'cleanup-saved':item.state==='pending'?'admission-saved':'claim-saved');
  },
  send:async payload=>{
    chat.messages.push({role:'user',content:payload.text,...queuedMessageFields(payload)},{role:'assistant',content:''});
    await persistTurnStart(payload,{save:()=>store.save({recent:true}),sync:()=>checkpoint('message-saved')});
    chat.syntheticAcceptedStarts=(chat.syntheticAcceptedStarts||0)+1;
  }});
await queue.enqueue({conversationId:chat.id,queueId:'crash-attempt',text:'Synthetic subprocess input 🌙',provider:'fixture',model:'sample',attachments:[]});
active=false;await queue.drain(chat.id);
throw Error('The requested crash checkpoint was not reached.');
