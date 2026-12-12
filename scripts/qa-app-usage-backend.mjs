// Synthetic full-App usage delivery adapter. No accounts, provider process or network.
import {waitingBackend} from './qa-waiting-backend.mjs';
import {UsageTracker} from '../desktop/usage.mjs';
import {UsagePoller} from '../desktop/usage-poller.mjs';

function deferred() {
  let resolve; const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
export async function appUsageBackend({profile,emit}) {
  const base=await waitingBackend({profile,emit,observe:event=>{
    if(event.kind==='dispatch'||event.kind==='ipc'&&event.method==='chat.send')throw Error('Unexpected synthetic work');
  }});
  base.store.state.conversations=[{id:'usage-delivery',title:'Usage delivery 0',provider:'codex',messages:[]}];
  Object.assign(base.store.state.settings,{interfaceView:'advanced',promptSuggestions:false});
  const calls=[],metadata=[],held=[];
  let bootstrapCount=0,connected=true,nextBootstrap=null,nextRefresh=null;
  const tracker=new UsageTracker({emit});
  const raw=(used,count=0)=>({rateLimits:{primary:{usedPercent:used,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600}},rateLimitResetCredits:{availableCount:count,credits:count?[{id:'synthetic-credit',title:'Synthetic credit',status:'available',resetType:'codexRateLimits',expiresAt:null}]:[]}});
  tracker.update('codex',raw(20));
  const poller=new UsagePoller({tracker,connected:id=>id==='codex'&&connected,providers:{codexUsage:options=>new Promise((resolve,reject)=>metadata.push({options,resolve,reject}))}});
  async function hold(kind,value,gate) {
    if(!gate)return value;
    const record={kind,value,gate,delivered:false};held.push(record);
    await gate.promise; record.delivered=true;return value;
  }
  return {
    calls,metadata,held,tracker,poller,
    status:()=>({bootstrapCount,metadata:metadata.length,held:held.map(({kind,delivered})=>({kind,delivered}))}),
    holdBootstrap(){if(nextBootstrap)throw Error('Bootstrap already held');nextBootstrap=deferred();emit({type:'state.changed'});},
    holdRefresh(){if(nextRefresh)throw Error('Refresh already held');nextRefresh=deferred();},
    release(index){if(!held[index])throw Error('Missing held response');held[index].gate.resolve();},
    publish(used,count=0){tracker.update('codex',raw(used,count));},
    forget(){connected=false;tracker.forget('codex');emit({type:'connections',connections:[{id:'codex',connected:false,available:true}]});},
    reconnect(){connected=true;emit({type:'connections',connections:[{id:'codex',connected:true,available:true}]});},
    settle(index,used,count=0,fail=false){const call=metadata[index];if(!call)throw Error('Missing metadata request');if(fail)call.reject(Error('Synthetic metadata unavailable'));else call.resolve(raw(used,count));},
    async invoke(method,payload={}) {
      calls.push(method);
      if(method==='usage.resetCredit'||method==='chat.send')throw Error('Mutating provider operation forbidden in fixture');
      if(method==='usage.refresh'){
        const gate=nextRefresh;nextRefresh=null;
        const result=await poller.refresh(payload);
        return hold('refresh',result,gate);
      }
      if(method==='bootstrap'){
        const gate=nextBootstrap;nextBootstrap=null;
        const state=await base.invoke(null,method,payload);
        const title='Usage delivery '+(++bootstrapCount);
        return hold('bootstrap',{...state,connections:[{id:'codex',connected,available:true}],usage:tracker.snapshot(),conversations:[{id:'usage-delivery',title,provider:'codex',messages:[]}]},gate);
      }
      return base.invoke(null,method,payload);
    },
    async close(){for(const record of held)record.gate.resolve();nextBootstrap?.resolve();nextRefresh?.resolve();poller.stop();await base.close();}
  };
}
