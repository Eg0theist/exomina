import test from 'node:test';
import assert from 'node:assert/strict';
import {CoordinatedWorkPlans} from '../desktop/work-plan-coordinator.mjs';
test('duplicate resolved review is ignored after serialisation without producing another acceptance event',async()=>{
 const review={conversationId:'review',resolved:true,sourceHash:'unused'};
 const step={id:'step',conversationId:'worker',review,accepted:{text:'retained'}};
 const plan=JSON.parse(JSON.stringify({id:'plan',steps:[step],events:[]}));
 const store={state:{workPlans:[plan],conversations:[]},save:async()=>{throw Error('duplicate must not save');}};
 const coordinator=new CoordinatedWorkPlans({store,isActive:()=>false});
 await coordinator.applyReview(plan,plan.steps[0]);
 assert.deepEqual(plan.events,[]);assert.equal(plan.steps[0].accepted.text,'retained');
 coordinator.close();
});
