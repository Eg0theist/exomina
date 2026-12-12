/** Read-only projection. Bindings must be explicit; task success never implies coverage. */
export function coverageMap({plans=[],requirements,journeys=[],marks=[],bundles=[],bindings=[],currentSources={}}={}){
 const requested=requirements||plans.flatMap(p=>[{id:p.id,text:p.goal,taskIds:p.steps.map(s=>s.id)},...p.steps.map(s=>({id:s.id,text:s.prompt,taskIds:[s.id]}))]);
 const tasks=plans.flatMap(p=>p.steps);
 return requested.flatMap(requirement=>{
  const links=bindings.filter(b=>b.requirementId===requirement.id);
  if(!links.length)return [{requirement,task:null,paths:[],check:null,result:null,status:'unchecked'}];
  return links.map(link=>{
   const task=tasks.find(t=>t.id===link.taskId)||null,journey=journeys.find(j=>(j.journey?.id||j.id)===link.journeyId);
   const bundle=bundles.find(b=>b.id===link.bundleId);
   const references=bundle?.bundle?.references||bundle?.references||[];
   const mark=marks.find(m=>m.id===link.markId&&m.checkedBy==='exomina');
   const sources=[...Object.entries(journey?.fingerprint?.sources||{}),...references.filter(r=>r.kind==='file').map(r=>[r.id,r.version]),...Object.entries(link.sources||{})];
   const paths=[...new Set(sources.map(([p])=>p))];
   const stale=sources.some(([p,version])=>!version||currentSources[p]!==version)||bundle?.assessment?.status==='needs re-check';
   const checked=mark&&references.some(r=>r.kind==='outcome_mark'&&r.id===mark.id&&r.role==='verification')&&bundle?.assessment?.references?.some(r=>r.kind==='outcome_mark'&&r.id===mark.id&&r.status==='current'&&r.hostChecked);
   const status=mark?.status==='contradicted'?'failed':!checked?'unchecked':stale?'stale':'checked';
   return {requirement,task,paths,check:mark?{id:mark.id,kind:mark.kind}:null,result:mark?{status:mark.status,observed:mark.observed,at:mark.at}:null,status};
  });
 });
}
