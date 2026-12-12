// Presentation of recorded receipts only; no inference about model reasoning.
const time=value=>{
 if(typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=8.64e15)return value;
 if(typeof value!=='string'||!value.trim())return null;
 const n=Date.parse(value);return Number.isFinite(n)?n:null;
};
const kinds={tool:'tool calls',model:'model turns',provider:'model turns',thinking:'model turns',note:'model turns',reroute:'model turns',helper:'helper/worker runs',worker:'helper/worker runs',consult:'helper/worker runs',delegate:'helper/worker runs',approval:'approvals/waits',wait:'approvals/waits',error:'errors'};
/** Every input receipt appears exactly once, even unknown kinds. Missing telemetry
 * is null plus an explicit availability label. No wall-clock estimates or sums
 * of provider cumulative usage snapshots. */
export function runTimeline(events=[]){
 return (Array.isArray(events)?events:[]).map((event,index)=>{
  const e=event&&typeof event==='object'?event:{},kind=String(e.kind||'unavailable');
  const start=time(e.startedAt),end=time(e.endedAt??e.finishedAt);
  const failed=!!e.error||['error','failed','denied','cancelled','stopped'].includes(e.status);
  const phase=kinds[kind]||(kind==='native'&&e.native?.kind==='usage'?'model turns':kind==='status'&&(e.permission||e.notice==='retry')?'approvals/waits':'other');
  const usage=e.usage??(e.native?.kind==='usage'?{scope:'provider snapshot; last turn and cumulative thread totals',last:e.native.last,total:e.native.total}:null);
  return {id:String(e.id??index),index,kind,phase,status:failed?'error':['running','waiting','active','pending'].includes(e.status)?'active':'done',
   recordedStatus:e.status??'unavailable',start,end,durationMs:start!==null&&end!==null&&end>=start?end-start:null,
   timingAvailability:start!==null&&end!==null&&end>=start?'available':'unavailable',
   usage:usage??null,usageAvailability:usage==null?'unavailable':'available',events:[event]};
 }).sort((a,b)=>a.start===null?(b.start===null?a.index-b.index:1):b.start===null?-1:a.start-b.start||a.index-b.index);
}
export function replyTimeline(message){
 return runTimeline([...(Array.isArray(message?.activity)?message.activity:[]),...(Array.isArray(message?.helpers)?message.helpers:[]).map(h=>({...h,kind:'helper'}))]);
}
