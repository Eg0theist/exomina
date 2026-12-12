import {diagnosticFieldLimit,diagnosticText} from '../desktop/diagnostic-payload.mjs';
export {diagnosticFieldLimit};
export const diagnosticScanLimits=Object.freeze({batch:30,matches:100,snippet:320});
const fieldNames=[['Request','input'],['Result','output'],['Detail','detail'],['Update','text'],['Provider data','native'],['Permission','permission']];
const fieldCache=new WeakMap(),searchCache=new WeakMap();
export function diagnosticFields(step){
 let fields=fieldCache.get(step);
 if(!fields){fields=fieldNames.map(([label,name])=>({label,text:diagnosticText(step[name]),length:step.diagnosticLengths?.[name]})).filter(field=>field.text);fieldCache.set(step,fields);}
 return fields;
}
export function diagnosticSearchText(step){
 let text=searchCache.get(step);
 if(text===undefined){text=[step.kind,step.status,step.name,step.title,step.target,...diagnosticFields(step).map(field=>field.text.slice(0,diagnosticFieldLimit))].join(' ').toLocaleLowerCase();searchCache.set(step,text);}
 return text;
}
export const diagnosticType=step=>step.kind==='native'||step.kind==='reroute'?'provider':step.kind==='tool'?'tool':step.kind==='thinking'?'thinking':'update';
export const diagnosticTerms=query=>query.trim().slice(0,200).toLocaleLowerCase().split(/\s+/).filter(Boolean);
export const diagnosticMatches=(step,terms)=>terms.every(term=>diagnosticSearchText(step).includes(term));
function snippetOf(fields,terms){
 for(const [label,name] of fieldNames.slice(0,3)){
  const text=diagnosticText(fields[name]),lower=text.toLocaleLowerCase();
  const at=terms.map(term=>lower.indexOf(term)).find(index=>index>=0);
  if(at!==undefined){const start=Math.max(0,at-60);return {label,text:(start?'…':'')+text.slice(start,start+diagnosticScanLimits.snippet)+(text.length>start+diagnosticScanLimits.snippet?'…':'')};}
 }
 return null;
}

// Explicit serial prefix scanning. Nonmatching payloads are discarded, and only
// bounded match references/snippets survive a request. Disposal stops scheduling;
// it does not cancel an already dispatched IPC request or prove content revisions.
export function createSavedDiagnosticSearch({messageId,steps,query,kind='all',invoke,onChange=()=>{}}){
 const terms=diagnosticTerms(query),eligible=steps.map((step,index)=>({step,index})).filter(({step})=>step.deferred&&(kind==='all'||diagnosticType(step)===kind));
 let disposed=false,busy=false,attempted=0,read=0,unavailable=0,failed=0,truncated=0;
 const matches=[];
 const snapshot=()=>({busy,attempted,read,total:eligible.length,unavailable,failed,truncated,matches:[...matches],limited:matches.length>=diagnosticScanLimits.matches,remaining:eligible.length-attempted});
 const publish=()=>{if(!disposed)onChange(snapshot());};
 return {
  snapshot,
  dispose(){disposed=true;},
  async next(){
   if(disposed||busy||!terms.length||matches.length>=diagnosticScanLimits.matches)return;
   busy=true;publish();
   try{
    for(let count=0;count<diagnosticScanLimits.batch&&attempted<eligible.length&&matches.length<diagnosticScanLimits.matches;count++){
     const {step,index}=eligible[attempted];let fields;
     if(typeof messageId!=='string'||typeof step.id!=='string'){attempted++;unavailable++;publish();continue;}
     try{fields=await invoke('conversations.step',{messageId,stepId:step.id,view:'diagnostics'});}
     catch{if(disposed)return;attempted++;failed++;publish();break;}
     if(disposed)return;
     attempted++;
     if(!fields){unavailable++;publish();continue;}
     read++;
     if(Object.values(fields.diagnosticTruncated||{}).some(Boolean))truncated++;
     if(diagnosticMatches({...step,...fields},terms))matches.push({index,step,snippet:snippetOf(fields,terms)});
     publish();
    }
   }finally{busy=false;publish();}
  }
 };
}
