/** Pure durable counters. Limits are policy supplied by the caller, never defaults. */
export const STOP_REASONS = ['limit_reached','no_progress','provider_failure','permission_refused','uncertain_effect'];
export function lineageState(id, counters={}) {
 return {id,revision:0,counters:{routingRounds:0,retries:0,respawns:0,...counters},completions:[],signature:null,repeated:0,stopReason:null};
}
export function transitionLineage(state,event,limits={}) {
 if(event.expectedRevision!==state.revision)return {state,applied:false,reason:'stale'};
 if(event.completionId&&state.completions.includes(event.completionId))return {state,applied:false,reason:'duplicate'};
 const next=structuredClone(state);
 if(event.kind==='count'){
  if(!Object.hasOwn(next.counters,event.counter))throw Error('Unknown lineage counter.');
  const limit=limits[event.counter];if(!Number.isSafeInteger(limit)||limit<0)throw Error('Supply a nonnegative lineage limit.');
  if(next.counters[event.counter]>=limit)next.stopReason='limit_reached';
  else {next.counters[event.counter]++;next.stopReason=null;}
 }else if(event.kind==='failure'){
  if(!STOP_REASONS.includes(event.reason))throw Error('Unknown stop reason.');
  next.stopReason=event.reason;
  if(event.signature!==undefined){
   if(!Number.isSafeInteger(limits.noProgress)||limits.noProgress<1)throw Error('Supply a positive no-progress limit.');
   next.repeated=next.signature===event.signature?next.repeated+1:1;next.signature=event.signature;
   if(next.repeated>=limits.noProgress)next.stopReason='no_progress';
  }
 }else if(event.kind==='rollback'){
  // Compensate only the current reservation; never rewind revisions or completion ids.
  if(!Object.hasOwn(next.counters,event.counter)||next.counters[event.counter]===0)throw Error('Invalid rollback.');
  next.counters[event.counter]--;next.stopReason=null;
 }else if(event.kind==='complete'){next.signature=null;next.repeated=0;next.stopReason=null;}
 else throw Error('Unknown lineage event.');
 if(event.completionId)next.completions.push(event.completionId);
 next.revision++;
 return {state:next,applied:true,reason:next.stopReason};
}
