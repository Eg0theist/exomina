import test from 'node:test';import assert from 'node:assert/strict';
import {ModelChoiceCheck} from '../desktop/model-choice-check.mjs';
test('model metadata completion is observable without sending inference',async()=>{let applied;const check=new ModelChoiceCheck({load:async()=>({codex:[{id:'new-model'}]}),apply:value=>applied=value,now:()=> 'fixture-time'});const value=await check.refresh();assert.equal(value.status,'ready');assert.equal(value.checkedAt,'fixture-time');assert.equal(value.counts.codex,1);assert.equal(applied.codex[0].id,'new-model');});
test('simultaneous model checks share one request',async()=>{let calls=0,release;const check=new ModelChoiceCheck({load:()=>{calls++;return new Promise(r=>release=r);},apply:()=>{}});const first=check.refresh(),second=check.refresh();assert.equal(first,second);await Promise.resolve();assert.equal(calls,1);release({});await first;});
test('a check that overlaps a connection change reads the changed connection before reporting',async()=>{let generation=0,loads=0,applied;const check=new ModelChoiceCheck({generation:()=>generation,load:async()=>{loads++;if(loads===1){generation++;return{codex:[{id:'replaced-connection-model'}]};}return{codex:[{id:'new-connection-model'}]};},apply:value=>applied=value});const state=await check.refresh();assert.equal(loads,2);assert.equal(applied.codex[0].id,'new-connection-model');assert.equal(state.status,'ready');});
test('three unstable catalog reads keep the last successful check and allow recovery', async () => {
  let generation = 0, loads = 0, unstable = false, time = 'first-check';
  const published = [];
  const check = new ModelChoiceCheck({
    generation: () => generation,
    load: async () => {
      loads++;
      if (unstable) {
        generation++;
        return {codex: []};
      }
      return {codex: [{id: `model-${generation}`}]};
    },
    apply: models => published.push(models),
    now: () => time,
  });
  const ready = await check.refresh();
  unstable = true;
  time = 'unstable-check';
  const failed = await check.refresh();
  assert.equal(loads, 4);
  assert.equal(published.length, 1, 'An unstable check must not publish a catalog.');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.checkedAt, ready.checkedAt);
  assert.deepEqual(failed.counts, ready.counts);
  assert.ok(failed.error);

  unstable = false;
  time = 'recovered-check';
  assert.deepEqual(await check.refresh(), {
    status: 'ready', checkedAt: time, counts: {codex: 1}, error: null,
  });
  assert.equal(loads, 5);
  assert.deepEqual(published.map(models => models.codex[0].id), ['model-0', 'model-3']);
});

test('a runtime change at catalog publication gets a fresh check', async () => {
  let generation = 0, loads = 0;
  const published = [];
  const changed = Promise.withResolvers();
  const check = new ModelChoiceCheck({
    generation: () => generation,
    load: () => {
      const id = `model-${generation}`;
      if (++loads === 1) {
        // Change the runtime between the old read's check and its publish callback.
        queueMicrotask(() => queueMicrotask(() => {
          generation++;
          changed.resolve(check.refresh());
        }));
      }
      return Promise.resolve({codex: [{id}]});
    },
    apply: models => published.push([generation, models.codex[0].id]),
  });
  await check.refresh();
  assert.equal((await changed.promise).status, 'ready');
  assert.equal(loads, 2);
  assert.deepEqual(published, [[0, 'model-0'], [1, 'model-1']]);
});
test('metadata failure preserves the last successful catalogue and completion time',async()=>{let fail=false,applies=0;const check=new ModelChoiceCheck({load:async()=>{if(fail)throw Error('provider-private detail');return{codex:[{id:'old'}]};},apply:()=>applies++,now:()=> 'saved-time'});await check.refresh();fail=true;const state=await check.refresh();assert.equal(state.status,'failed');assert.equal(state.checkedAt,'saved-time');assert.equal(state.counts.codex,1);assert.equal(applies,1);assert.doesNotMatch(state.error,/provider-private/);});
