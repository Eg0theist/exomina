import {createHash} from 'node:crypto';
export const recordVersion = record => createHash('sha256').update(JSON.stringify(record)).digest('hex');
const kinds=['file','outcome_mark','tool_step','source_message','journey'],roles=['baseline','supporting','verification'];
export function create(claim,references=[]){
 if(!claim||!['agent','host'].includes(claim.author)||typeof claim.text!=='string'||!claim.text.trim()||claim.text.length>12000)throw Error('A bounded claim and explicit author are required.');
 if(!Array.isArray(references)||references.length>100)throw Error('Select at most 100 evidence references.');
 const refs=references.map(ref=>{
  if(!ref||!kinds.includes(ref.kind)||!roles.includes(ref.role)||typeof ref.id!=='string'||!ref.id||ref.id.length>4000||typeof ref.version!=='string'||!ref.version||ref.version.length>300||ref.kind==='file'&&!/^[a-f0-9]{64}$/i.test(ref.version))throw Error('An exact evidence identity, version and role are required.');
  return Object.freeze({kind:ref.kind,id:ref.id,version:ref.version,role:ref.role});
 });
 return Object.freeze({format:1,claim:Object.freeze({author:claim.author,text:claim.text}),references:Object.freeze(refs)});
}
export function serialise(bundle){return JSON.stringify(create(bundle.claim,bundle.references));}
export function parse(text){if(typeof text!=='string'||text.length>500000)throw Error('Invalid evidence bundle.');const value=JSON.parse(text);if(value.format!==1)throw Error('Unknown evidence bundle format.');return create(value.claim,value.references);}
/** Resolver is host-owned and must enforce current access. No reference supplies its own verdict. */
export async function assess(bundle,resolver){
 bundle=parse(serialise(bundle));
 const references=[];
 for(const ref of bundle.references){
  let status='unreadable',hostChecked=false;
  try{
   const current=await resolver(ref);
   status=!current?'missing':current.status==='unreadable'?'unreadable':current.version===ref.version?'current':'stale';
   hostChecked=status==='current'&&ref.kind==='outcome_mark'&&ref.role==='verification'&&current.record?.checkedBy==='exomina'&&current.record?.status==='verified';
  }catch{}
  references.push({...ref,status,hostChecked,...(status!=='current'?{reopen:{kind:ref.kind,id:ref.id},message:'Reopen '+ref.kind+':'+ref.id}:{})});
 }
 const recheck=references.some(ref=>ref.status!=='current');
 return {claim:bundle.claim,status:recheck?'needs re-check':'unverified',references,notice:'Host checks cover only their observed predicates. Reference identity does not establish that evidence supports the claim.'};
}
