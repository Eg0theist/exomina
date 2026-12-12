import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../desktop/store.mjs';
import { WorkflowJournal } from '../desktop/workflow-journal.mjs';

// Model boundaries, not power-loss durability: a "crash" makes every later save fail
// without persisting, so the on-disk state is exactly what was committed before it.
const REPORT = 'Failure sequence report\nTotal: 99 EUR.';
const sha = text => createHash('sha256').update(text).digest('hex');
const task = () => ({id:'seq-task',name:'Sequence report',prompt:'p',provider:'codex',model:'auto',projectId:'proj',delivery:'telegram',recipient:'paired-a'});
const POINTS = ['begin','intent','sending','delivery','accepted','receipt'];
const schedules = POINTS.flatMap(point => ['before','after'].map(edge => ({point,edge})));
const rank = status => ({pending:0,blocked:0,not_required:0,sending:1,unknown:1,sent:2,confirmed:2,cancelled:2}[status] ?? -1);

async function harness(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(),'exomina-wfseq-'));
  t.after(async () => {
    const target = path.resolve(dir), base = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(target.startsWith(base) && path.basename(target).startsWith('exomina-wfseq-'));
    await rm(target,{recursive:true,force:true});
  });
  const h = {dir,calls:0,crashed:false,schedule:null,persisted:[],error:null};
  const saveLabel = run => {
    const last = run?.events.at(-1)?.type, attempt = run?.delivery.attempts?.at(-1);
    if (last === 'generation_started') return 'begin';
    if (last === 'artifact_recorded') return 'intent';
    if (last === 'dispatch_committed') return attempt.parts.length ? 'progress' : 'sending';
    if (last === 'delivery_acknowledged') return 'receipt';
    return 'other';
  };
  const hit = (point, edge) => h.schedule && !h.crashed && h.schedule.point === point && h.schedule.edge === edge;
  const crash = point => { h.crashed = true; h.fired = point; throw Object.assign(Error('Injected crash at ' + point),{code:'INJECTED_CRASH'}); };
  h.make = store => new WorkflowJournal({
    store,
    save: async () => {
      if (h.crashed) throw Error('process is gone');
      const label = saveLabel(store.state.workflowRuns?.at(-1));
      if (hit(label,'before')) crash(label);
      await store.save();
      h.persisted.push(structuredClone(store.state.workflowRuns));
      if (hit(label,'after')) crash(label);
    },
    check: () => 'scope-v1',
    approve: async () => true,
    deliver: async (destination,text) => {
      if (hit('delivery','before')) crash('delivery');
      h.calls++;
      if (hit('delivery','after')) crash('delivery');
      const part = {index:0,total:1,sha256:sha(text),bytes:Buffer.byteLength(text),status:'dispatching'};
      await destination.recordProgress(part);
      if (hit('accepted','before')) crash('accepted');
      await destination.recordProgress({...part,status:'acknowledged',messageId:'1001'});
      if (hit('accepted','after')) crash('accepted');
    },
    now: () => new Date('2026-11-16T10:00:00Z'),
  });
  h.open = async () => { const store = new Store(dir); await store.init(); return {store,journal:h.make(store)}; };
  h.writer = async () => { const w = await h.open(); w.store.state.schedules = [task()]; await w.store.save(); return w; };
  h.pipeline = async schedule => {
    h.schedule = schedule; const w = await h.writer();
    try {
      const run = w.journal.begin(w.store.state.schedules[0],'planned'); await w.journal.commit();
      await w.journal.generated(run,{text:REPORT,conversationId:'chat'});
      await w.journal.resume(run.id);
    } catch (error) { h.error = error; }
    h.schedule = null; h.crashed = true; // the old process never acts again
  };
  h.reload = async () => { h.crashed = false; return h.open(); };
  return h;
}

const uncertain = new Set(['sending:after','delivery:before','delivery:after','accepted:before','accepted:after','receipt:before']);
const pendingBeforeSend = new Set(['intent:after','sending:before']);

test('baseline without a crash sends exactly once and records a receipt',async t => {
  const h = await harness(t); await h.pipeline(null);
  const {journal} = await h.reload(); await journal.restore();
  const [run] = journal.runs();
  assert.equal(h.calls,1); assert.equal(run.delivery.status,'sent'); assert.equal(run.status,'complete');
  assert.equal(run.delivery.receipt.attemptId,run.delivery.attemptId);
});

for (const schedule of schedules) {
  const key = schedule.point + ':' + schedule.edge;
  test(`crash ${schedule.edge} ${schedule.point}: restore and resume never deliver an uncertain effect again`,async t => {
    const h = await harness(t); await h.pipeline(schedule);
    assert.equal(h.fired,schedule.point,key + ' must actually fire');
    const callsAtCrash = h.calls;
    if (schedule.point === 'begin' || schedule.point === 'intent' || key === 'sending:before') assert.equal(callsAtCrash,0,'crash before sending was committed must not call delivery');
    if (key === 'delivery:before') assert.equal(callsAtCrash,0);
    assert.ok(callsAtCrash <= 1);

    const a = await h.reload(); await a.journal.restore();
    const runs = a.journal.runs();
    if (uncertain.has(key)) {
      assert.equal(runs.length,1); assert.equal(runs[0].delivery.status,'unknown'); assert.notEqual(runs[0].status,'complete');
      await assert.rejects(a.journal.resume(runs[0].id),/cannot be retried|Reconcile/);
      // A second instance restored from the same persisted state has the same answer.
      const b = await h.reload(); await b.journal.restore();
      assert.equal(b.journal.runs()[0].delivery.status,'unknown');
      await assert.rejects(b.journal.resume(b.journal.runs()[0].id),/cannot be retried|Reconcile/);
      await b.journal.restore(); await a.journal.restore();
      assert.equal(h.calls,callsAtCrash,'no automatic redelivery');
    } else if (key === 'receipt:after') {
      assert.equal(runs[0].delivery.status,'sent'); assert.equal(runs[0].status,'complete');
      const receipt = structuredClone(runs[0].delivery.receipt);
      await a.journal.restore(); const b = await h.reload(); await b.journal.restore();
      await assert.rejects(b.journal.resume(b.journal.runs()[0].id),/cannot be retried|Reconcile/);
      assert.deepEqual(b.journal.runs()[0].delivery.receipt,receipt);
      assert.equal(b.journal.runs()[0].delivery.status,'sent');
      assert.equal(h.calls,1);
    } else if (schedule.point === 'begin' || key === 'intent:before') {
      assert.ok(runs.every(run => run.delivery.status !== 'sent'));
      for (const run of runs) await assert.rejects(a.journal.resume(run.id));
      assert.equal(h.calls,0);
    } else {
      assert.ok(pendingBeforeSend.has(key),'unclassified crash point ' + key);
      assert.equal(runs[0].delivery.status,'pending'); assert.equal(runs[0].status,'ready');
      // Only an explicit, approved resume may send, and exactly once across instances.
      await a.journal.resume(runs[0].id); assert.equal(h.calls,1);
      const b = await h.reload(); await b.journal.restore();
      await assert.rejects(b.journal.resume(b.journal.runs()[0].id),/cannot be retried|Reconcile/);
      assert.equal(h.calls,1); assert.equal(b.journal.runs()[0].delivery.status,'sent');
    }
    assert.ok(h.calls <= 1,'delivery spy is called at most once per effect');
  });
}

test('every persisted snapshot across all crash points only ever moves forward',async t => {
  for (const schedule of [null,...schedules]) {
    const h = await harness(t); await h.pipeline(schedule);
    let best = -1;
    for (const snapshot of h.persisted) {
      const run = snapshot.at(-1); if (!run) continue;
      const level = rank(run.delivery.status);
      assert.ok(level >= best,`persisted delivery status went backwards at ${schedule?.point}:${schedule?.edge}`);
      best = Math.max(best,level);
    }
  }
});

test('a committed receipt is never downgraded by restore, recovery, resolve or cancel',async t => {
  const h = await harness(t); await h.pipeline(null);
  const {store,journal} = await h.reload(); const before = structuredClone(journal.runs()[0]);
  store.recovery = {backup:'older'}; await journal.restore();
  const [run] = journal.runs();
  assert.deepEqual(run.delivery.receipt,before.delivery.receipt); assert.equal(run.delivery.status,'sent'); assert.equal(run.status,'complete');
  await assert.rejects(journal.resolve(run.id,{resolution:'not_sent',evidence:'Checked the recipient history.'}),/unknown/);
  await assert.rejects(journal.cancel(run.id),/cannot be discarded/);
  await assert.rejects(journal.resume(run.id),/cannot be retried/);
  assert.equal(run.delivery.status,'sent'); assert.equal(h.calls,1);
});

test('two instances restored from the same persisted state cannot both deliver after one has committed',async t => {
  const h = await harness(t); await h.pipeline({point:'intent',edge:'after'});
  const a = await h.reload(); await a.journal.restore();
  const id = a.journal.runs()[0].id;
  await a.journal.resume(id); assert.equal(h.calls,1);
  const b = await h.reload(); await b.journal.restore();
  await assert.rejects(b.journal.resume(id),/cannot be retried/);
  const c = await h.reload(); await c.journal.restore();
  await assert.rejects(c.journal.resume(id),/cannot be retried/);
  assert.equal(h.calls,1);
});
