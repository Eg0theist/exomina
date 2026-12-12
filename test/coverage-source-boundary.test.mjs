import test from 'node:test';
import assert from 'node:assert/strict';
import {coverageMap} from '../desktop/coverage-map.mjs';
test('a newer binding cannot overwrite the source version of a linked observation',()=>{
 const rows=coverageMap({requirements:[{id:'r'}],bindings:[{requirementId:'r',bundleId:'b',markId:'m',sources:{a:'new'}}],bundles:[{id:'b',references:[{kind:'file',id:'a',version:'old'},{kind:'outcome_mark',id:'m',role:'verification'}],assessment:{references:[{kind:'outcome_mark',id:'m',status:'current',hostChecked:true}]}}],marks:[{id:'m',checkedBy:'exomina',status:'verified'}],currentSources:{a:'new'}});
 assert.equal(rows[0].status,'stale');
});
