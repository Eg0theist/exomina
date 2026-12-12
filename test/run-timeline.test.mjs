import test from 'node:test';
import assert from 'node:assert/strict';
import {runTimeline,replyTimeline} from '../desktop/run-timeline.mjs';
test('all receipts represented, ordered, unknown and errors visible',()=>{
 const events=[{kind:'future',startedAt:20},{kind:'tool',startedAt:10,endedAt:17,status:'failed'},{kind:'approval',status:'waiting'},null];
 const rows=runTimeline(events);
 assert.equal(rows.flatMap(r=>r.events).length,events.length);
 assert.equal(rows[0].phase,'tool calls');assert.equal(rows[0].status,'error');assert.equal(rows[0].durationMs,7);
 assert.equal(rows[1].phase,'other');assert.equal(rows[1].kind,'future');assert.equal(rows[2].status,'active');
});
test('missing and reversed times and absent usage never estimated',()=>{
 for(const e of [{kind:'tool',startedAt:10},{startedAt:20,endedAt:10},{}]){
  const [r]=runTimeline([e]);assert.equal(r.durationMs,null);assert.equal(r.timingAvailability,'unavailable');assert.equal(r.usageAvailability,'unavailable');
 }
});
test('helpers and provider snapshots retain observed scope without summation or mutation',()=>{
 const m={activity:[{kind:'native',native:{kind:'usage',last:{totalTokens:3},total:{totalTokens:10}}}],helpers:[{id:'h',kind:'consult',startedAt:1,finishedAt:9,status:'complete'}]};
 const before=JSON.stringify(m),rows=replyTimeline(m);
 assert.equal(rows.length,2);assert.equal(rows[0].phase,'helper/worker runs');assert.equal(rows[0].durationMs,8);
 assert.equal(rows[1].usage.total.totalTokens,10);assert.equal(JSON.stringify(m),before);
});
