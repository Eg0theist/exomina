import assert from 'node:assert/strict';
import test from 'node:test';
import {fallbackTargets, runWithFallback, usageExhausted} from '../desktop/model-preferences.mjs';
import {bindReplyProjectPolicy, projectProviderBlockReason} from '../desktop/project-context.mjs';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';

const lead = {provider: 'codex', model: 'auto'};
const backup = {provider: 'claude', model: 'auto'};
const connections = [lead, backup].map(({provider: id}) => ({id, connected: true}));
const preferences = {fallback: {mode: 'ordered', targets: [backup]}};
const allowanceFailure = () => Object.assign(Error('Synthetic usage limit'), {usageLimited: true});

async function fixture(name = 'Fixture') {
  const store = new Store('synthetic');
  store.save = async () => {};
  const workbench = new Workbench({store});
  const project = await workbench.saveProject({name, instructions: ''});
  const chat = {projectId: project.id};
  const block = async provider => workbench.saveProject({
    id: project.id, name: project.name, instructions: '', blockedProviders: [provider],
  });
  const policy = bindReplyProjectPolicy({
    projectId: project.id, getProject: id => workbench.project(id),
    getAttachedProjectId: () => chat.projectId,
  });
  return {block, policy, project, workbench, chat};
}

test('a project edit during the handoff checkpoint stops the second host invocation', {
  timeout: 5000,
}, async () => {
  const {block, policy: {validateSelection}} = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const invoked = [];
  const switches = [];
  const reply = runWithFallback({
    initial: lead, enabled: true, candidates: () => [backup], validateSelection,
    onSwitch: async () => {
      entered.resolve();
      await release.promise;
    },
    run: async (selection, attempt, from) => {
      invoked.push(selection.provider);
      if (attempt) {
        switches.push([from?.provider, selection.provider]);
      }
      if (selection === lead) {
        throw allowanceFailure();
      }
      return {text: 'continued'};
    },
  });
  const result = reply.then(value => ({value}), error => ({error}));
  try {
    await entered.promise;
    await block(backup.provider);
  } finally {
    release.resolve();
  }
  const {error} = await result;
  assert.deepEqual(invoked, [lead.provider]);
  assert.deepEqual(switches, []);
  assert.match(error?.message ?? '', /Fixture.*blocks Claude/);
  assert.equal(usageExhausted(error), false);
});

test('a project edit during usage refresh removes the revoked provider from the candidates', {
  timeout: 5000,
}, async () => {
  const {block, policy: {allowProvider, validateSelection}, project} = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const invoked = [];
  let switches = 0;
  const limit = allowanceFailure();
  const reply = runWithFallback({
    initial: lead, enabled: true, validateSelection,
    candidates: current => fallbackTargets({preferences, connections, current, allowProvider}),
    refreshUsage: async () => {
      entered.resolve();
      await release.promise;
    },
    onSwitch: () => { switches++; },
    run: async selection => {
      invoked.push(selection.provider);
      throw limit;
    },
  });
  const checked = assert.rejects(reply, error => error === limit && error.fallbackExhausted);
  try {
    await entered.promise;
    await block(backup.provider);
    assert.equal(projectProviderBlockReason(project, backup.provider), '');
    assert.equal(allowProvider(backup.provider), false);
  } finally {
    release.resolve();
  }
  await checked;
  assert.deepEqual(invoked, [lead.provider]);
  assert.equal(switches, 0);
});

test('a revoked lead reports its project rule before checking usage', async () => {
  const {block, policy: {validateSelection}} = await fixture('Subscription usage exhausted');
  await block(lead.provider);
  let quotaReads = 0;
  let invocations = 0;
  for (const enabled of [true, false]) {
    await assert.rejects(runWithFallback({
      initial: lead, enabled, validateSelection, candidates: () => [backup],
      blocked: () => { quotaReads++; return false; },
      run: async () => { invocations++; return {text: 'invoked'}; },
    }), error => error.code === 'PROJECT_PROVIDER_BLOCKED' && !usageExhausted(error));
  }
  assert.equal(quotaReads, 0);
  assert.equal(invocations, 0);
});

test('an allowed fallback carries the outgoing selection to the invocation exactly once', async () => {
  const {policy: {allowProvider, validateSelection}} = await fixture();
  const events = [];
  const result = await runWithFallback({
    initial: lead, enabled: true, validateSelection,
    candidates: current => fallbackTargets({preferences, connections, current, allowProvider}),
    onSwitch: async () => { events.push('checkpoint'); },
    run: async (selection, attempt, from) => {
      events.push([selection.provider, attempt, from?.provider]);
      if (!attempt) {
        throw allowanceFailure();
      }
      return {text: 'recovered'};
    },
  });
  assert.deepEqual(events, [
    [lead.provider, 0, undefined], 'checkpoint', [backup.provider, 1, lead.provider],
  ]);
  assert.equal(result.selection.provider, backup.provider);
  assert.equal(result.text, 'recovered');
});

test('Stop during a handoff checkpoint leaves only the first provider invoked', async () => {
  let cancelled = false;
  const invoked = [];
  await assert.rejects(runWithFallback({
    initial: lead, enabled: true, candidates: () => [backup], cancelled: () => cancelled,
    onSwitch: async () => { cancelled = true; },
    run: async selection => {
      invoked.push(selection.provider);
      throw allowanceFailure();
    },
  }), /Stopped/);
  assert.deepEqual(invoked, [lead.provider]);
});

test('the originating project still applies after reassignment and missing origins fail closed', async () => {
  const {block, policy, chat, project, workbench} = await fixture();
  const other = await workbench.saveProject({
    name: 'Attached', instructions: '', blockedProviders: [lead.provider],
  });
  await block(backup.provider);
  chat.projectId = other.id;
  assert.throws(() => policy.validateSelection(lead), /Attached.*blocks ChatGPT/);
  assert.throws(() => policy.validateSelection(backup), /Fixture.*blocks Claude/);

  await workbench.remove('projects', project.id);
  assert.throws(() => policy.validateSelection(backup), /project used by this reply was removed/);
});

test('a reply without a project accepts an ordinary selection', () => {
  const policy = bindReplyProjectPolicy({
    getProject: () => assert.fail('Unexpected project lookup'),
    getAttachedProjectId: () => undefined,
  });
  assert.equal(policy.allowProvider(lead.provider), true);
  assert.doesNotThrow(() => policy.validateSelection(lead));
});

test('a late policy refusal cannot be mistaken for an unavailable fallback model', async () => {
  const {block, policy: {validateSelection}} = await fixture('Model not available');
  const later = {provider: 'grok', model: 'auto'};
  const switches = [];
  const invoked = [];
  await assert.rejects(runWithFallback({
    initial: lead, enabled: true, validateSelection, candidates: () => [backup, later],
    onSwitch: (from, to) => { switches.push(to.provider); },
    run: async (target, attempt) => {
      if (attempt === 1) {
        await block(backup.provider);
      }
      validateSelection(target);
      invoked.push(target.provider);
      if (attempt === 0) {
        throw allowanceFailure();
      }
      return {text: 'continued'};
    },
  }), {code: 'PROJECT_PROVIDER_BLOCKED'});
  assert.deepEqual(switches, [backup.provider]);
  assert.deepEqual(invoked, [lead.provider]);
});
