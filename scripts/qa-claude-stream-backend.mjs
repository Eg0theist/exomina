// Synthetic-only IPC adapter. No provider process, account state or model calls.
import {waitingBackend} from './qa-waiting-backend.mjs';
import {ClaudeUsageActivity} from '../desktop/claude-usage-activity.mjs';
import {RunActivity} from '../desktop/activity.mjs';
import {Store} from '../desktop/store.mjs';
import {CLAUDE_STREAM_LIMITS} from '../desktop/claude-stream-observations.mjs';

export async function claudeStreamBackend({profile,emit}) {
  const base=await waitingBackend({profile,emit,observe:event=>{
    if(event.kind==='dispatch'||event.kind==='ipc'&&event.method==='chat.send')throw Error('Unexpected synthetic work dispatch');
  }});
  const session_id='synthetic-claude-stream',chatId='stream-usage',replyId='stream-usage-reply';
  const makeMapper=()=>new ClaudeUsageActivity({turnId:'synthetic-invocation',sessionId:()=>session_id});
  const start=(id,input=100)=>({type:'stream_event',session_id,event:{type:'message_start',message:{id,model:'claude-synthetic',usage:{input_tokens:input,cache_read_input_tokens:1000,cache_creation_input_tokens:50,output_tokens:0}}}});
  const delta=output_tokens=>({type:'stream_event',session_id,event:{type:'message_delta',usage:{output_tokens}}});
  const stop=()=>({type:'stream_event',session_id,event:{type:'message_stop'}});
  const terminal=()=>({type:'result',session_id,modelUsage:{'claude-synthetic':{inputTokens:9000,cacheReadInputTokens:8000,cacheCreationInputTokens:7000,outputTokens:6000,contextWindow:200000}}});
  let mapper,activity;
  const chat=()=>base.store.conversation(chatId);
  const reply=()=>chat().messages.at(-1);
  const usage=()=>reply().activity.findLast(step=>step.native?.kind==='usage').native;
  function reset() {
    mapper=makeMapper();
    base.store.state.conversations=[{id:chatId,title:'Claude stream observations',provider:'claude',messages:[
      {id:'stream-user',role:'user',content:'Explain this synthetic turn.'},
      {id:replyId,role:'assistant',provider:'claude',content:'Synthetic stream observation.',startedAt:new Date().toISOString()}
    ]}];
    activity=new RunActivity(reply(),{conversationId:chatId,emit});
  }
  const push=event=>activity.native(mapper.observe(event));
  reset();push(start('private-first'));push(delta(10));push(stop());
  Object.assign(base.store.state.settings,{provider:'claude',interfaceView:'advanced'});
  await base.store.save();
  const originalInvoke=base.invoke;
  base.invoke=async(caller,method,payload={})=>{
    const result=await originalInvoke(caller,method,payload);
    if(method==='bootstrap')return {...result,connections:[{id:'claude',connected:true,available:true}],providerModels:{claude:[{id:'auto',label:'Default',isDefault:true}]}};
    return result;
  };
  return {...base,chatId,
    async advance() {
      push(start('private-second',200));push(delta(15));push(start('private-second',200));push(delta(20));push(stop());
      push({...start('private-helper'),parent_tool_use_id:'helper'});
      push({...start('private-foreign'),session_id:'foreign'});
      await base.store.save();return usage();
    },
    async finish() {
      push(start('private-third',300));push(terminal());activity.finish('Synthetic observation finished.');
      await base.store.save();emit({type:'chat.complete',conversationId:chatId});return usage();
    },
    async reopen() {
      await base.store.queue;
      const reopened=new Store(profile,{workspace:base.store.state.settings.workspace,journal:true});await reopened.init();
      base.store.state=reopened.state;
      return usage();
    },
    async scenario(kind) {
      reset();
      if(kind==='bounded'){
        for(let i=1;i<=CLAUDE_STREAM_LIMITS.identities;i++)mapper.observe(start('private-'+i));
        mapper.observe(start('private-overflow'));mapper.observe(delta(99999));
        mapper.observe(start(undefined));push(terminal());
      }else if(kind==='unknown'){
        push(start(undefined));push(terminal());
      }else if(kind==='legacy'){
        push(start('private-legacy'));push(terminal());delete usage().requestObservations;
      }else throw Error('Unknown observation scenario');
      activity.finish('Synthetic '+kind+' observation.');await base.store.save();emit({type:'chat.complete',conversationId:chatId});return usage();
    },
    async close(){await base.close();}
  };
}
