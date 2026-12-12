import test from 'node:test';import assert from 'node:assert/strict';
import {TaskRefinement} from '../desktop/task-refinement.mjs';
import {promptIdentity,experimentDimensions,correctnessGate,validateExperiment,isHeldoutTraining,learningHash} from '../desktop/skill-learning.mjs';
test('comparison correctness gate blocks false/null/unknown despite parsing and feedback improvements; legacy adopts',async()=>{
 for(const correctness of [false,null,undefined,true,'legacy']){
 const record={id:'r',status:'compared',...(correctness==='legacy'?{}:{dimensions:{baseline:experimentDimensions(),candidate:experimentDimensions({correctness:correctness??null,parseValidity:true,userFeedback:'excellent'})}})};
 const chat={id:'a',approachRefinements:[record]},store={state:{conversations:[chat],settings:{}},save:async()=>{}};
 const service=new TaskRefinement({store,getRun:()=>({})}), action=service.call({action:'adopt',id:'r',lesson:'lesson',appliesWhen:'condition',caveat:'caveat'},'a');
 if(correctness===true||correctness==='legacy')await action;else await assert.rejects(action,/correctness/);
 }
});
test('identity/schema and dimensions validation rejects malformed loaded experiments',()=>{
 const identity=promptIdentity('exact\n',{type:'string'});assert.notDeepEqual(identity,promptIdentity('exact',{type:'string'}));assert.notDeepEqual(identity,promptIdentity('exact\n',{type:'number'}));
 validateExperiment({});validateExperiment({identity,dimensions:experimentDimensions({correctness:true})});
 for(const record of [{identity:null},{identity:{...identity,schemaSha256:'bad'}},{dimensions:null},{dimensions:{correctness:1}},{dimensions:{latencyMs:-1}},{dimensions:{usage:{cost:-1}}},{experiment:{baseline:identity,candidate:null}}])assert.throws(()=>validateExperiment(record));
 assert.throws(()=>correctnessGate(experimentDimensions({parseValidity:true,userFeedback:'great'})),/correctness/);
});
test('holdouts are refused across revisions, ancestor and sibling learned skills',()=>{
 const bindings={input:'heldout'},source={id:'original'},learned={id:'candidate',learning:{source:{id:'original',revision:1},cases:[{bindingsHash:learningHash(bindings)}]}},sibling={id:'sibling',learning:{source:{id:'original',revision:2},cases:[]}};
 for(const skill of [source,learned,sibling])assert.equal(isHeldoutTraining([source,learned,sibling],skill,bindings),true);
 assert.equal(isHeldoutTraining([source,learned,sibling],{id:'unrelated'},bindings),false);assert.equal(isHeldoutTraining([source,learned],source,{input:'training'}),false);
});
