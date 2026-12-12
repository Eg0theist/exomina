import test from 'node:test';
import assert from 'node:assert/strict';
import {create,assess} from '../desktop/evidence-bundles.mjs';
test('a current host mark never upgrades an agent-authored claim',async()=>{
 const result=await assess(create({author:'agent',text:'Entire product works'},[{kind:'outcome_mark',id:'m',version:'v',role:'verification'}]),async()=>({version:'v',record:{checkedBy:'exomina',status:'verified'}}));
 assert.equal(result.status,'unverified');
 assert.equal(result.references[0].hostChecked,true);
});
