// Synthetic context-dialog IPC only. No production main, profiles, providers or file pickers.
import {waitingBackend} from './qa-waiting-backend.mjs';
import {assembleReplyPrompt} from '../desktop/prompt-budget.mjs';
import {recordContextMetrics} from '../desktop/context-metrics.mjs';

export async function contextDialogsBackend({profile,emit}) {
  const base=await waitingBackend({profile,emit});
  const calls=[],memories=[];
  let pending=null,mode='success',earlierMode='success';
  Object.assign(base.store.state.settings,{memoryEnabled:true,sounds:{enabled:false}});
  await base.store.save();
  const context=part=>({text:JSON.stringify({snapshot:17,total:2,notes:[{id:'synthetic-'+part,text:part===1?'SYNTHETIC_CONTEXT_FIRST café 🌙':'SYNTHETIC_CONTEXT_EARLIER 茶'}],...(part===1?{nextPart:2,nextCursor:1}:{})})});
  return {
    base,calls,memories,
    setMode(value){mode=value;},
    setEarlierMode(value){earlierMode=value;},
    pending(){return !!pending;},
    release(fail=false){const gate=pending;if(!gate)throw Error('No pending synthetic operation');pending=null;fail?gate.reject(Error('Synthetic context operation failed')):gate.resolve();},
    async publishContextAttempt(cut = false) {
      const chat = base.store.conversation('content-hit');
      const message = chat.messages.at(-1);
      const heading = 's'.repeat(cut ? 158_000 : 146_000) + '\n';
      const sharedText = 'Saved fixture notes. 雪\nImported saved context.\n'
        + 'ω'.repeat(7_000)
        + '\nFull imported conversations are not included in this context.\n';
      const attachmentText = 'Fixture attachment: résumé.txt\n';
      const provider = 'antigravity';
      const attempt = assembleReplyPrompt({
        provider, prefix: heading + sharedText, sharedStart: heading.length, sharedText,
        recentText: 'Recent fixture messages. 🧭\n', statusTail: '',
        requestTail: attachmentText + '\nCurrent user request:\nRead the fixture.',
        attachmentText, tools: [{name: 'read_fixture'}],
      });
      const contextMetrics = recordContextMetrics(message, {
        ...attempt, provider, lane: 'tools',
      });
      await base.store.save();
      emit({type: 'chat.contextMetrics', conversationId: chat.id,
        messageId: message.id, contextMetrics});
      return contextMetrics.snapshots.at(-1);
    },
    async invoke(method,payload={}) {
      calls.push({method,payload:structuredClone(payload)});
      if(['chat.send','chat.cancel','workspace.shell','workspace.write'].includes(method))throw Error('Live action forbidden in context-dialog fixture');
      if(method==='bootstrap')return {...await base.invoke(null,method,payload),memories:structuredClone(memories)};
      if(method==='memory.list'||method==='memory.search')return structuredClone(memories);
      if(method==='memory.wake'){
        if(payload.part===2&&earlierMode==='fail')throw Error('Synthetic earlier context unavailable');
        return context(payload.part||1);
      }
      if(method==='memory.add'){memories.unshift({id:'memory-'+memories.length,date:new Date().toISOString(),text:payload.text,reviewed:true});emit({type:'state.changed'});return structuredClone(memories);}
      if(['data.export','data.transferPreview'].includes(method)){
        if(mode==='hold')await new Promise((resolve,reject)=>{pending={resolve,reject};});
        else if(mode==='fail')throw Error('Synthetic context operation failed');
        return method==='data.export'?{canceled:true}:{documents:3,conversationCount:2,memoryCount:1,token:'synthetic-preview',warnings:['Synthetic preview only.']};
      }
      if(method==='archive.commit')return {added:3,duplicates:0};
      return base.invoke(null,method,payload);
    },
    close:()=>base.close()
  };
}
