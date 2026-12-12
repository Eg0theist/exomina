// Stored with the existing library snapshot/journal, never a second store.
export const ARCHIVE_LIMIT=100, ARCHIVE_AGE_MS=90*86400000;
const HISTORY_LIMIT=200;
export function archives(state,kind,now=Date.now()){
 return (state.automationArchives||[]).filter(x=>now-Date.parse(x.archivedAt)<=ARCHIVE_AGE_MS).slice(0,ARCHIVE_LIMIT).filter(x=>x.kind===kind);
}
export function archive(state,kind,definition,history,now=Date.now()){
 const recent=kind==='triggers'
  ? history.slice(0,HISTORY_LIMIT)
  : history.slice(-HISTORY_LIMIT);
 const entry={
  kind,id:definition.id,archivedAt:new Date(now).toISOString(),
  definition:structuredClone(definition),history:structuredClone(recent)
 };
 state.automationArchives=[entry,...(state.automationArchives||[]).filter(x=>!(x.kind===kind&&x.id===definition.id)&&now-Date.parse(x.archivedAt)<=ARCHIVE_AGE_MS)].slice(0,ARCHIVE_LIMIT);
}
export function forgetArchive(state,kind,id){state.automationArchives=(state.automationArchives||[]).filter(x=>x.kind!==kind||x.id!==id);}

export function missingArchiveRows(current,saved){
 const ids=new Set(current.map(row=>row.id));
 const missing=[];
 for(const row of saved){
  if(ids.has(row.id)){
   continue;
  }
  ids.add(row.id);
  missing.push(row);
 }
 return missing;
}

export function restoreWorkflowHistory(current,saved,unresolved){
 // The live ledger is oldest first, with its current records in append order.
 const history=[...missingArchiveRows(current,saved),...current];
 let excess=history.length-HISTORY_LIMIT;
 if(excess<=0){
  return history;
 }
 const recent=history.filter(run=>{
  if(excess>0&&!unresolved(run)){
   excess--;
   return false;
  }
  return true;
 });
 if(excess>0){
  throw Error('Resolve unfinished workflow runs before restoring this task.');
 }
 return recent;
}
