import test from 'node:test';
import assert from 'node:assert/strict';
import {stepDetails,windowMessage} from '../desktop/chat-window-view.mjs';
import {diagnosticFieldLimit,diagnosticPayload,diagnosticText} from '../desktop/diagnostic-payload.mjs';
import {createSavedDiagnosticSearch,diagnosticScanLimits,diagnosticMatches,diagnosticTerms} from '../src/diagnostic-search.js';
const step=(id,extra={})=>({id,kind:'tool',name:'workspace_shell',status:'done',deferred:true,...extra});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const scanner=(steps,invoke,extra={})=>createSavedDiagnosticSearch({messageId:'message',steps,query:'needle',invoke,...extra});

test('diagnostic view bounds only the response; legacy details and original storage remain whole',()=>{
 const original=step('one',{input:{command:'snow 雪'},output:'x'.repeat(diagnosticFieldLimit+7),detail:null});delete original.deferred;
 const message={id:'message',activity:[original]},chats=[{messages:[message]}];
 assert.equal(windowMessage(message).activity[0].deferred,true);
 const normal=stepDetails(chats,{messageId:'message',stepId:'one'});
 assert.equal(normal.input,original.input);assert.equal(normal.output.length,diagnosticFieldLimit+7);assert.equal(normal.detail,null);
 assert.deepEqual(Object.keys(normal),['input','output','detail']);
 const view=stepDetails(chats,{messageId:'message',stepId:'one',view:'diagnostics'});
 assert.equal(view.input,JSON.stringify(original.input,null,2));assert.equal(view.output.length,diagnosticFieldLimit);
 assert.equal(view.diagnosticLengths.output,diagnosticFieldLimit+7);assert.equal(view.diagnosticTruncated.output,true);
 assert.equal(view.diagnosticTruncated.input,false);assert.equal(view.diagnosticLengths.detail,0);assert.equal(Object.hasOwn(view,'detail'),false);
 assert.equal(original.output.length,diagnosticFieldLimit+7);assert.equal(Object.hasOwn(original,'diagnosticLengths'),false);
 assert.deepEqual(stepDetails(chats,{messageId:'message',stepId:'one',view:'unknown'}),normal);
 assert.equal(stepDetails(chats,{messageId:'message',stepId:'missing',view:'diagnostics'}),null);
});

test('display lengths use serialized characters; empty, missing, null and unavailable values are explicit',()=>{
 const fields=diagnosticPayload({input:'',output:{snow:'雪😀'},detail:undefined});
 assert.equal(fields.input,'');assert.equal(fields.diagnosticLengths.input,0);assert.equal(fields.output,JSON.stringify({snow:'雪😀'},null,2));
 assert.equal(fields.diagnosticLengths.output,fields.output.length);assert.equal(Object.hasOwn(fields,'detail'),false);
 assert.equal(diagnosticText(null),'');const cyclic={};cyclic.self=cyclic;assert.match(diagnosticText(cyclic),/could not be displayed/);
});

test('no eager reads; one activation scans at most one serial batch and continuation reaches a late result',async()=>{
 const steps=Array.from({length:1037},(_,index)=>step(String(index)));let calls=0,active=0,maxActive=0;
 const search=scanner(steps,async(method,payload)=>{
  assert.equal(method,'conversations.step');assert.equal(payload.view,'diagnostics');assert.equal(payload.messageId,'message');
  calls++;active++;maxActive=Math.max(maxActive,active);await Promise.resolve();active--;
  return diagnosticPayload({output:payload.stepId==='1036'?'needle':'other'});
 });
 assert.equal(calls,0);assert.equal(search.snapshot().total,1037);
 await search.next();assert.equal(calls,diagnosticScanLimits.batch);assert.equal(search.snapshot().matches.length,0);
 while(search.snapshot().remaining)await search.next();
 assert.equal(calls,1037);assert.equal(maxActive,1);assert.equal(search.snapshot().read,1037);
 assert.deepEqual(search.snapshot().matches.map(item=>item.index),[1036]);
 assert.equal(search.snapshot().matches[0].step,steps[1036]);assert.equal(Object.hasOwn(search.snapshot().matches[0],'fields'),false);
 await search.next();assert.equal(calls,1037);
});

test('AND terms span metadata and deferred fields, type scope preserves source indices and avoids duplicates',async()=>{
 const steps=[step('skip',{kind:'native'}),step('one'),step('two')],requests=[];
 const search=scanner(steps,async(_method,payload)=>{requests.push(payload.stepId);return diagnosticPayload({input:'alpha',output:'needle'});},{query:'WORKSPACE_SHELL alpha needle',kind:'tool'});
 await search.next();await search.next();
 assert.deepEqual(requests,['one','two']);assert.deepEqual(search.snapshot().matches.map(item=>item.index),[1,2]);
 assert.equal(diagnosticMatches({...steps[1],input:'alpha',output:'needle'},diagnosticTerms('workspace_shell alpha needle')),true);
 assert.equal(diagnosticMatches({...steps[1],input:'alpha'},diagnosticTerms('workspace_shell alpha needle')),false);
});

test('prefix-only scans disclose truncation and do not invent matches beyond the prefix',async()=>{
 const search=scanner([step('one')],async()=>diagnosticPayload({output:'x'.repeat(diagnosticFieldLimit)+'needle'}));
 await search.next();assert.equal(search.snapshot().read,1);assert.equal(search.snapshot().truncated,1);assert.equal(search.snapshot().matches.length,0);assert.equal(search.snapshot().remaining,0);
});

test('missing and failed reads retain honest partial counts, stop on failure and never auto-retry',async()=>{
 const requested=[],search=scanner([step('missing'),step('failed'),step('good')],async(_method,{stepId})=>{
  requested.push(stepId);if(stepId==='missing')return null;if(stepId==='failed')throw Error('synthetic unavailable');return diagnosticPayload({output:'needle'});
 });
 await search.next();assert.deepEqual(requested,['missing','failed']);
 assert.deepEqual([search.snapshot().attempted,search.snapshot().read,search.snapshot().unavailable,search.snapshot().failed,search.snapshot().remaining],[2,0,1,1,1]);
 await search.next();assert.deepEqual(requested,['missing','failed','good']);assert.equal(search.snapshot().matches.length,1);assert.equal(search.snapshot().busy,false);
});

for(const outcome of ['success','error'])test('disposal drops late '+outcome+' and stops further scheduling and notifications',async()=>{
 const held=deferred();let calls=0,notifications=0;
 const search=scanner([step('one'),step('two')],()=>{calls++;return held.promise;},{onChange:()=>notifications++});
 const pending=search.next();assert.equal(calls,1);const before=notifications;search.dispose();
 if(outcome==='success')held.resolve(diagnosticPayload({output:'needle'}));else held.reject(Error('late failure'));
 await pending;assert.equal(calls,1);assert.equal(notifications,before);assert.equal(search.snapshot().attempted,0);assert.equal(search.snapshot().matches.length,0);
});

test('overlapping activations coalesce and blank queries issue no requests',async()=>{
 const held=deferred();let calls=0;
 const search=scanner([step('one')],()=>{calls++;return held.promise;});
 const first=search.next();await search.next();assert.equal(calls,1);held.resolve(diagnosticPayload({output:'needle'}));await first;
 const blank=scanner([step('two')],()=>{throw Error('must not invoke');},{query:'  '});await blank.next();assert.equal(blank.snapshot().attempted,0);
});

test('match retention is bounded; successful prefixes are not retained and snippets stay small',async()=>{
 const search=scanner(Array.from({length:200},(_,index)=>step(String(index))),async()=>diagnosticPayload({output:'needle '+ 'x'.repeat(diagnosticFieldLimit)}));
 for(let i=0;i<10;i++)await search.next();const view=search.snapshot();
 assert.equal(view.attempted,diagnosticScanLimits.matches);assert.equal(view.matches.length,diagnosticScanLimits.matches);assert.equal(view.limited,true);assert.equal(view.remaining,100);
 assert.ok(view.matches.every(match=>match.snippet.text.length<=diagnosticScanLimits.snippet+2&&!Object.hasOwn(match,'fields')));
 assert.ok(JSON.stringify(view).length<100000);
});

test('invalid identifiers are counted unavailable without issuing malformed reads',async()=>{
 const search=scanner([step(null)],()=>{throw Error('must not read');});await search.next();assert.equal(search.snapshot().unavailable,1);assert.equal(search.snapshot().read,0);
});
