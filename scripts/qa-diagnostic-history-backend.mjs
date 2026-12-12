// Synthetic fixtures for the production-component diagnostic check only.
import {windowMessage,stepDetails} from '../desktop/chat-window-view.mjs';
const tool=(id,output,extra={})=>({id,kind:'tool',category:'execute',name:'workspace_shell',title:'Run a synthetic command',status:'done',input:'{"command":"synthetic"}',output,startedAt:'2026-11-14T00:00:00Z',endedAt:'2026-11-14T00:00:01Z',...extra});
const message=(id,activity)=>({id,role:'assistant',content:'Synthetic result.',activity,finishedAt:'2026-11-14T00:00:02Z'});
const padding='prefix '.repeat(60);
export function diagnosticHistoryBackend(){
 const live=message('message-one',[tool('tool-one',padding+'DIAGNOSTIC_RESULT_NEEDLE')]);
 const bulk=message('message-bulk',Array.from({length:35},(_,index)=>tool('bulk-'+index,padding+(index===34?'BULK_LATE_NEEDLE':'ordinary result'))));
 const partial=message('message-partial',[tool('missing',padding),tool('failed',padding),tool('present',padding+'PARTIAL_NEEDLE <script>window.qaInjected=1</script>')]);
 const long=message('message-long',[tool('long', 'x'.repeat(24020)+'BEYOND_PREFIX_NEEDLE')]);
 const lateA=message('message-late',[tool('late',padding+'OLD_SAVED_NEEDLE',{title:'Old synthetic event'})]);
 const lateB=message('message-late',[tool('late',padding+'NEW_SAVED_NEEDLE',{title:'New synthetic event'})]);
 const chats=[{messages:[live,bulk,partial,long,lateA]}],calls=[],pending=[];
 let hold=null;
 return {
  calls,pending,sourceLengths:{longOutput:long.activity[0].output.length},seed:{live,saved:windowMessage(live),bulk:windowMessage(bulk),partial:windowMessage(partial),long:windowMessage(long),lateA:windowMessage(lateA),lateB:windowMessage(lateB)},
  holdNext(id){hold=id;},
  replaceLate(){chats[0].messages[chats[0].messages.length-1]=lateB;},
  restoreLate(){chats[0].messages[chats[0].messages.length-1]=lateA;},
  release(error=false){const item=pending.shift();if(!item)throw Error('No held fixture read');error?item.reject(Error('synthetic held failure')):item.resolve(item.fields);},
  invoke(method,payload){
   calls.push({method,payload});
   if(method==='qa.seed')return this.seed;
   if(method!=='conversations.step')throw Error('Unexpected synthetic method: '+method);
   const fields=stepDetails(chats,payload);
   if(payload.view==='diagnostics'&&hold===payload.stepId){hold=null;return new Promise((resolve,reject)=>pending.push({fields,resolve,reject}));}
   if(payload.stepId==='missing')return null;
   if(payload.stepId==='failed')throw Error('synthetic read unavailable');
   return fields;
  }
 };
}
