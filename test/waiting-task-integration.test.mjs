import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, open, readFile, rm} from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {FollowupQueue} from '../desktop/followup-queue.mjs';
import {cancelChat} from '../desktop/chat-cancellation.mjs';
import {readJournal, readLibrary, JOURNAL} from '../desktop/state-journal.mjs';
import {LibrarySearch} from '../desktop/library-search.mjs';
import {requestLibrarySearch} from '../src/library-search-request.js';

const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return {promise, resolve};
};

async function fixture(t, journal) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-waiting-integration-'));
  const entered = deferred(), release = deferred(), events = [], dispatches = [];
  const failure = Error('Synthetic shared snapshot failure');
  let armed = false, fault = null, intercepted = 0, agent, queues;
  const store = new Store(dir, {journal, workspace:path.join(dir, 'workspace'), writeState:async (file, data) => {
    if (!journal && armed && intercepted++ === 0) {
      entered.resolve();
      await release.promise;
      if (fault === 'before') throw failure;
      await durableReplace(file, data);
      if (fault === 'after') throw failure;
      return;
    }
    await durableReplace(file, data);
  }});
  t.after(async () => {
    release.resolve();
    agent?.stop();
    if (queues) await Promise.allSettled([...queues.operations.values()]);
    await store.queue.catch(() => {});
    await rm(dir, {recursive:true, force:true});
  });
  await store.init();
  const work = new Workbench({store, tasksChanged:() => agent?.refresh(),
    execute:async () => { dispatches.push('task'); return {text:'Synthetic result'}; }});
  const task = await work.saveSchedule({name:'Synthetic task', prompt:'Synthetic instruction',
    provider:'fixture', frequency:'daily', time:'09:00', enabled:false});
  const chat = store.create('fixture'), unrelated = store.create('fixture');
  unrelated.messages.push({id:'synthetic-unrelated', role:'user', content:'Synthetic unrelated history'});
  store.state.settings.agent = {enabled:true, dailyBudget:10};
  agent = new AgentTriggers({store, cleanup:() => null, emit:event => events.push(event),
    runTask:(id, extra) => work.run(id, true, extra),
    watch:() => ({on(){}, close(){}})});
  const trigger = await agent.saveTrigger({name:'Synthetic trigger', folder:path.join(dir, 'watched'), taskId:task.id});
  const history = [{id:'synthetic-history', status:'ran', triggerId:trigger.id}];
  store.state.agentInbox = structuredClone(history);
  await store.save();
  await store.queue;

  if (journal) {
    const pass = store.journalPass.bind(store);
    store.journalPass = async (...args) => {
      if (armed && intercepted++ === 0) {
        entered.resolve();
        await release.promise;
      }
      return pass(...args);
    };
  }
  const run = {toolController:new AbortController(), cancelled:false};
  const active = new Map([[chat.id, run]]);
  queues = new FollowupQueue({getChat:id => store.conversation(id),
    save:() => store.save({recent:true}), isActive:id => active.has(id),
    emit:event => events.push(event), send:async () => { dispatches.push('queue'); }});
  const context = {queues, active, emit:event => events.push(event),
    updater:{merge:{}}, approvals:new Map(), providers:{cancel(){}}};
  return {dir, store, work, agent, queues, chat, unrelated, task, trigger, history, run,
    events, dispatches, active, failure, entered, release, intercepted:() => intercepted,
    arm:when => {fault = when; armed = true;},
    enqueue:(text='Synthetic retained input') => queues.enqueue({conversationId:chat.id, queueId:'synthetic-input',
      text, provider:'fixture', model:'synthetic-model', attachments:[]}),
    stop:() => cancelChat(chat.id, context),
    reopen:async () => {
      const reopened = new Store(dir, {journal, workspace:path.join(dir, 'workspace')});
      await reopened.init();
      return reopened;
    }};
}

function assertLocalRetirement(f) {
  assert.equal(f.store.state.schedules.some(item => item.id === f.task.id), false);
  assert.equal(f.agent.triggers().find(item => item.id === f.trigger.id).enabled, false);
  assert.equal(f.agent.watchers.size, 0);
  assert.equal(f.run.cancelled, true);
  assert.equal(f.run.toolController.signal.aborted, true);
  assert.deepEqual(f.store.state.agentInbox, f.history);
}

function restoredQueue(store, dispatches) {
  const queue = new FollowupQueue({getChat:id => store.conversation(id),
    save:() => store.save({recent:true}), send:async () => { dispatches.push('recovered'); }});
  assert.deepEqual(queue.restore(store.state.conversations), []);
  return queue;
}

for (const journal of [false, true]) {
  for (const first of ['admission', 'removal']) {
    test('overlapping ' + first + ' and Stop retain queue recovery and task retirement; journal=' + journal,
      {timeout:10000}, async t => {
        const f = await fixture(t, journal);
        f.arm(null);
        let admission, removal;
        try {
          if (first === 'admission') admission = f.enqueue();
          else removal = f.work.remove('schedules', f.task.id);
          await f.entered.promise;
          if (first === 'admission') removal = f.work.remove('schedules', f.task.id);
          else admission = f.enqueue();
          f.stop();
          assertLocalRetirement(f);
          f.release.resolve();
          await Promise.all([admission, removal]);
          await Promise.all([...f.queues.operations.values()]);
          await f.store.queue;
          f.active.delete(f.chat.id);
          await f.queues.drain(f.chat.id);
          assert.equal(f.queues.view(f.chat.id)[0].recovered, true);

          const reopened = await f.reopen();
          assert.equal(reopened.state.schedules.some(item => item.id === f.task.id), false);
          assert.equal(reopened.state.agentTriggers.find(item => item.id === f.trigger.id).enabled, false);
          assert.deepEqual(reopened.state.agentInbox, f.history);
          assert.deepEqual(reopened.conversation(f.unrelated.id).messages, f.unrelated.messages);
          const recovered = restoredQueue(reopened, f.dispatches);
          assert.equal(recovered.view(f.chat.id)[0].text, 'Synthetic retained input');
          assert.equal(recovered.view(f.chat.id)[0].recovered, true);
          await recovered.drain(f.chat.id);
          await f.agent.handle(f.trigger, ['late-synthetic.txt']);
          assert.deepEqual(f.dispatches, []);
          assert.equal(f.events.some(event => event.type === 'chat.queue.error'), false);
        } finally {
          f.release.resolve();
          await Promise.allSettled([admission, removal]);
        }
      });
  }
}

for (const when of ['before', 'after']) {
  test('rejected shared admission snapshot ' + when + ' replacement holds input and reports removal uncertainty',
    {timeout:10000}, async t => {
      const f = await fixture(t, false);
      f.arm(when);
      const admission = assert.rejects(f.enqueue(), error => error === f.failure);
      let removal;
      try {
        await f.entered.promise;
        removal = assert.rejects(f.work.remove('schedules', f.task.id), error => error === f.failure);
        f.stop();
        assertLocalRetirement(f);
        f.release.resolve();
        await Promise.all([admission, removal]);
        await Promise.all([...f.queues.operations.values()]);
        const item = f.queues.view(f.chat.id)[0];
        assert.equal(item.recovered, true);
        assert.equal(item.saveUnconfirmed, true);
        f.active.delete(f.chat.id);
        await f.queues.drain(f.chat.id);
        await f.agent.handle(f.trigger, ['late-synthetic.txt']);

        const reopened = await f.reopen();
        // The held snapshot was captured before removal. Rejection is never a
        // retirement acknowledgement, even when that earlier snapshot reached disk.
        assert.equal(reopened.state.schedules.some(item => item.id === f.task.id), true);
        assert.equal(reopened.state.agentTriggers.find(item => item.id === f.trigger.id).enabled, true);
        assert.deepEqual(reopened.state.agentInbox, f.history);
        assert.deepEqual(reopened.conversation(f.unrelated.id).messages, f.unrelated.messages);
        const recovered = restoredQueue(reopened, f.dispatches);
        assert.equal(recovered.view(f.chat.id).length, when === 'after' ? 1 : 0);
        await recovered.drain(f.chat.id);
        assert.deepEqual(f.dispatches, []);
        assert.equal(f.intercepted(), 1, 'the rejected shared save is not retried');
      } finally {
        f.release.resolve();
        await Promise.allSettled([admission, removal]);
      }
    });
}

for (const journal of [false, true]) {
  test('short writes preserve shared queue retirement and searchable history; journal=' + journal,
    {timeout:10000}, async t => {
      const f = await fixture(t, journal);
      const visible = '😀 visible café 漢字', queued = 'Queued café 🧪\u0000 ending';
      f.chat.messages.push({id:'synthetic-visible', role:'user', content:visible});
      await f.store.save();
      await f.store.queue;
      const before = await readLibrary(f.dir);
      const snapshot = await readFile(path.join(f.dir, 'state.json'));
      const batches = journal ? (await readJournal(path.join(f.dir, JOURNAL))).batches.length : 0;
      const probe = await open(path.join(f.dir, 'probe'), 'w');
      const prototype = Object.getPrototypeOf(probe);
      await probe.close();
      const write = prototype.write, sync = prototype.sync;
      const entered = deferred(), release = deferred();
      let calls = 0, flushes = 0, target, admissionDone = false, removalDone = false;
      const writes = t.mock.method(prototype, 'write', async function(buffer, offset, length, position) {
        assert.ok(Buffer.isBuffer(buffer), 'the production writer passes encoded bytes');
        target = this;
        if (++calls === 2) { entered.resolve(); await release.promise; }
        return write.call(this, buffer, offset, Math.min(length, calls === 1 ? 3 : 17), position);
      });
      const flush = t.mock.method(prototype, 'sync', function() {
        if (this === target) flushes++;
        return sync.call(this);
      });
      t.after(() => release.resolve());
      const admission = f.enqueue(queued);
      admission.then(() => { admissionDone = true; }, () => { admissionDone = true; });
      let removal;
      const search = store => {
        const service = new LibrarySearch({getConversations:() => store.state.conversations,
          scheduling:{maxSteps:1}});
        const caller = new EventEmitter();
        return query => requestLibrarySearch((method, payload) => service.invoke(caller, method, payload), {query});
      };
      try {
        await entered.promise;
        removal = f.work.remove('schedules', f.task.id);
        removal.then(() => { removalDone = true; }, () => { removalDone = true; });
        f.stop();
        assertLocalRetirement(f);
        assert.equal(admissionDone, false);
        assert.equal(removalDone, false);
        assert.equal(flushes, 0, 'partial bytes are not flushed as a complete save');
        assert.deepEqual(await readLibrary(f.dir), before, 'pending bytes cannot replace acknowledged history');
        const searching = search(f.store);
        const hit = (await searching('visible café')).results[0];
        assert.equal(hit.chat.id, f.chat.id);
        assert.equal(hit.start, 3, 'search targets retain UTF-16 offsets');
        assert.deepEqual(await searching('Queued café'), {results:[], truncated:false},
          'persisting recovery metadata does not turn unsent input into a history hit');
        release.resolve();
        await Promise.all([admission, removal]);
        await Promise.all([...f.queues.operations.values()]);
        await f.store.queue;
        assert.ok(calls > 2, 'real successful prefixes required byte completion');
        assert.ok(flushes > 0);
        assert.deepEqual(await readLibrary(f.dir), JSON.parse(JSON.stringify(f.store.state)));
        if (journal) {
          const saved = await readJournal(path.join(f.dir, JOURNAL));
          assert.equal(saved.damaged, false);
          assert.ok(saved.batches.length > batches, 'the journal path appended actual batches');
          assert.deepEqual(await readFile(path.join(f.dir, 'state.json')), snapshot,
            'this journal case must not silently fall back to a snapshot');
        }
        writes.mock.restore();
        flush.mock.restore();
        const reopened = await f.reopen();
        assert.equal(reopened.state.schedules.some(item => item.id === f.task.id), false);
        assert.equal(reopened.state.agentTriggers.find(item => item.id === f.trigger.id).enabled, false);
        assert.deepEqual(reopened.state.agentInbox, f.history);
        assert.deepEqual(reopened.conversation(f.unrelated.id).messages, f.unrelated.messages);
        assert.equal(reopened.conversation(f.chat.id).messages[0].content, visible);
        const recovered = restoredQueue(reopened, f.dispatches);
        assert.equal(recovered.view(f.chat.id)[0].text, queued, 'queue text survives byte splits and reopening');
        assert.equal(recovered.view(f.chat.id)[0].recovered, true);
        await recovered.drain(f.chat.id);
        await f.agent.handle(f.trigger, ['late-synthetic.txt']);
        assert.deepEqual(f.dispatches, []);
        const reopenedSearch = search(reopened);
        assert.equal((await reopenedSearch('visible café')).results[0].start, 3);
        assert.deepEqual(await reopenedSearch('Queued café'), {results:[], truncated:false});
      } finally {
        release.resolve();
        await Promise.allSettled([admission, removal]);
        writes.mock.restore();
        flush.mock.restore();
      }
    });
}
