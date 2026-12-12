import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {create,serialise,parse,assess,recordVersion} from '../desktop/evidence-bundles.mjs';
import {OutcomeMarks} from '../desktop/outcome-marks.mjs';
import {ModelAssist} from '../desktop/model-assist.mjs';
test('ordered bundles roundtrip; changed, absent and unreadable evidence name the exact source to reopen',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'bundle-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'artifact');await writeFile(file,'before');
 const digest=async()=>createHash('sha256').update(await readFile(file)).digest('hex');
 const b=create({author:'agent',text:'Saved artifact'},[{kind:'file',id:file,version:await digest(),role:'baseline'},{kind:'journey',id:'j',version:'1',role:'supporting'}]);
 assert.deepEqual(parse(serialise(b)),b);
 const resolver=async r=>r.kind==='file'?{version:await digest()}:{version:'1'};
 assert.equal((await assess(b,resolver)).status,'unverified');
 await writeFile(file,'after');let result=await assess(b,resolver);
 assert.equal(result.status,'needs re-check');assert.equal(result.references[0].status,'stale');assert.equal(result.references[0].reopen.id,file);
 result=await assess(b,async r=>{if(r.kind==='file')return null;throw Error('denied');});
 assert.deepEqual(result.references.map(r=>r.status),['missing','unreadable']);assert.doesNotMatch(JSON.stringify(result),/proven/i);
});
test('only currently resolved host verification marks identify checked references and scope/permission are enforced',async()=>{
 const mark={id:'m',checkedBy:'exomina',status:'verified'};
 const service=new OutcomeMarks({store:{state:{conversations:[{id:'a',outcomeMarks:[mark]},{id:'b'}]}},evaluate:()=>({decision:'allow'})});
 const ref={kind:'outcome_mark',id:'m',version:recordVersion(mark),role:'verification'};
 const b=create({author:'agent',text:'claim'},[ref]);
 const checked=await assess(b,r=>service.resolveEvidence('a',r.id));assert.equal(checked.status,'unverified');assert.equal(checked.references[0].hostChecked,true);
 assert.equal((await assess(b,r=>service.resolveEvidence('b',r.id))).status,'needs re-check');
 assert.equal((await assess(create(b.claim,[{...ref,role:'supporting'}]),r=>service.resolveEvidence('a',r.id))).status,'unverified');
 mark.status='contradicted';assert.equal((await assess(b,r=>service.resolveEvidence('a',r.id))).status,'needs re-check');
 service.evaluate=()=>({decision:'deny'});assert.equal((await assess(b,r=>service.resolveEvidence('a',r.id))).references[0].status,'unreadable');
});
test('worker reports carry optional bundles but cannot label themselves host authored',async()=>{
 const run={message:{}},a=new ModelAssist({getConnections:()=>[{id:'codex',connected:true}],getUsage:()=>({codex:{fetchStatus:'ready',updatedAt:new Date().toISOString(),windows:[{usedPercent:1}]}}),refreshUsage:async()=>{},getPreferences:()=>({}),getModels:()=>({codex:[{id:'gpt-6'}]}),getRun:()=>run,approve:async()=>true,execute:async()=>({text:'Report',evidenceBundle:create({author:'host',text:'claim'},[])})});
 const result=JSON.parse((await a.call('model_consult',{task:'Review',provider:'codex'},'a')).content[0].text);
 assert.equal(result.evidenceBundle.claim.author,'agent');assert.deepEqual(run.message.helpers[0].evidenceBundle,result.evidenceBundle);
});
