import test from 'node:test';
import assert from 'node:assert/strict';
import {coverageMap} from '../desktop/coverage-map.mjs';
test('unexamined requirements stay unchecked and source drift invalidates only linked observations',()=>{
 const requirements=['a','b','c'].map(id=>({id,text:id}));
 const marks=['a','b'].map(id=>({id,checkedBy:'exomina',status:'verified'}));
 const bundles=marks.map(m=>({id:m.id,references:[{kind:'file',id:m.id,version:'1'},{kind:'outcome_mark',id:m.id,role:'verification'}],assessment:{references:[{kind:'outcome_mark',id:m.id,status:'current',hostChecked:true}]}}));
 const bindings=marks.map(m=>({requirementId:m.id,bundleId:m.id,markId:m.id}));
 const data={requirements,marks,bundles,bindings,currentSources:{a:'1',b:'1'}};
 assert.deepEqual(coverageMap(data).map(r=>r.status),['checked','checked','unchecked']);
 data.currentSources.a='2';assert.deepEqual(coverageMap(data).map(r=>r.status),['stale','checked','unchecked']);
 marks[1].status='contradicted';assert.equal(coverageMap(data)[1].status,'failed');
});
test('successful tasks and unlinked checks do not imply requirement coverage; empty view is honest',()=>{
 assert.deepEqual(coverageMap(),[]);
 const rows=coverageMap({plans:[{id:'p',goal:'Goal',steps:[{id:'s',prompt:'Untested',status:'accepted'}]}],marks:[{id:'m',checkedBy:'exomina',status:'verified'}]});
 assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==='unchecked'));
});
