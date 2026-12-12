import test from 'node:test';
import assert from 'node:assert/strict';
import { formatChatView } from '../desktop/chat-memory-context.mjs';
import { selectTaskContext, digestKey } from '../desktop/task-aware-context.mjs';
const entries = Array.from({length: 12}, (_, id) => ({id, count:1, text:'important source ' + id + ' '.repeat(200), settled:true}));
test('off is byte-identical to the original formatter including dates and pending entries', () => {
  const view = {entries:[{id:0,count:2,text:'a\nb',date:'2026-01-01T12:00:00Z'}, {id:2,count:1,text:null,pending:true}]};
  const expected = '<chat>\n0+2|(2026-01-01) a b\n2+1|(not summarized yet: zoom it)\n</chat>\n';
  for (const options of [{}, {taskAware:false, budget:0,openItems:[]}]) {
    const actual = formatChatView(view, options);
    assert.equal(actual.text, expected);
    assert.equal(actual.bytes, Buffer.byteLength(expected));
    assert.deepEqual(Object.keys(actual), ['text','bytes','usable','lines','pending']);
  }
});
test('enabled formatter protects old transitive dependency while coarsening settled branches', () => {
  const openItems = [{id:'late',sources:[{id:11,count:1}],dependsOn:['middle']}, {id:'middle',status:'done',sources:[{id:4,count:1}],dependsOn:['early']}, {id:'early',status:'done',sources:[{id:0,count:1}]}];
  const result = formatChatView({entries},{taskAware:true,openItems,budget:1300});
  assert.ok(result.text.length <= 1300);
  assert.match(result.text, /0\+1\|important source 0/);
  assert.match(result.text, /1\+1\|\(settled branch/);
  assert.equal(result.taskContext.decisions[4].detail,'detailed');
  assert.equal(entries[1].text.length, 218);
});
test('global instructions, preferences, decisions, pending and unclassified content survive impossible budget', () => {
  const protectedEntries = [{globalInstruction:true},{preference:true},{unresolvedDecision:true},{kind:'decision'},{pending:true},{settled:false}].map((flags,id)=>({...entries[id],...flags}));
  const r = selectTaskContext({entries:protectedEntries,budget:0});
  assert.equal(r.overBudget,true);
  assert.ok(r.decisions.every(d=>d.detail==='detailed'));
});
test('cycles terminate; missing dependency conservatively retains everything', () => {
  const r = selectTaskContext({entries,budget:0,openItems:[{id:'a',sources:[{id:0,count:1}],dependsOn:['a','missing']}]});
  assert.ok(r.incompleteDependencies);
  assert.ok(r.decisions.every(d=>d.detail==='detailed'));
});
test('digest identity invalidates every changed member and version', () => {
  const key = digestKey(entries);
  for (let i=0;i<entries.length;i++) {
    assert.notEqual(key,digestKey(entries.map((e,j)=>i===j?{...e,text:'changed'}:e)));
    assert.notEqual(key,digestKey(entries.map((e,j)=>i===j?{...e,contentVersion:2}:e)));
  }
  const cache = new Map();
  selectTaskContext({entries,budget:0,digestCache:cache});
  const changed = entries.map(e=>({...e,text:e.text+'new'}));
  selectTaskContext({entries:changed,budget:0,digestCache:cache});
  assert.equal(cache.size,24);
});
