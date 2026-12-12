import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {JOURNAL} from '../desktop/state-journal.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {beginSettingsTransaction} from '../desktop/runtime-settings-transaction.mjs';
import {validateAppearance, resolveTheme} from '../desktop/themes.mjs';

test('failed save restores changed fields and persists rollback once', async () => {
  const settings = {appearance: {textSize: 'default'}, quickAccess: false};
  const transaction = await beginSettingsTransaction(settings, {
    appearance: {textSize: 'large'}, quickAccess: true,
  });
  settings.appearance = {textSize: 'large'};
  settings.quickAccess = true;
  let saves = 0, notices = 0;
  await transaction.rollback({
    persist: async () => { saves++; },
    onRestore: () => { notices++; },
  });
  assert.deepEqual(settings, {appearance: {textSize: 'default'}, quickAccess: false});
  assert.equal(saves, 1);
  assert.equal(notices, 1);
});

test('restoring a failed field preserves an independent change in the same object', async () => {
  const settings = {appearance: {textSize: 'default', motion: 'system'}};
  const transaction = await beginSettingsTransaction(settings, {
    appearance: {textSize: 'large'},
  });
  settings.appearance.textSize = 'large';
  settings.appearance.motion = 'reduced';
  await transaction.rollback();
  assert.deepEqual(settings.appearance, {textSize: 'default', motion: 'reduced'});
});

test('queued edits of the same field can commit either the same value or a new one', async () => {
  for (const next of ['large', 'xl']) {
    const settings = {appearance: {textSize: 'default'}};
    const first = await beginSettingsTransaction(settings, {
      appearance: {textSize: 'large'},
    });
    settings.appearance.textSize = 'large';
    const later = beginSettingsTransaction(settings, {
      appearance: {textSize: next},
    }).then(transaction => {
      assert.equal(settings.appearance.textSize, 'default');
      settings.appearance.textSize = next;
      transaction.commit();
    });
    await first.rollback();
    await later;
    assert.equal(settings.appearance.textSize, next);
  }
});

test('invalid paths are rejected without reserving a write turn', async () => {
  const settings = {quickAccess: false};
  const first = await beginSettingsTransaction(settings, {quickAccess: true});
  settings.quickAccess = true;
  const bad = JSON.parse('{"appearance":{"__proto__":{"polluted":true}}}');
  await assert.rejects(beginSettingsTransaction(settings, bad), /Invalid settings field/);
  assert.equal({}.polluted, undefined);
  const next = beginSettingsTransaction(settings, {quickAccess: false});
  first.commit();
  const transaction = await next;
  settings.quickAccess = false;
  await transaction.rollback();
  assert.equal(settings.quickAccess, true);
});

test('voicePatch restores the changed field of a normalized voice object', async () => {
  const settings = {voice: {voice: 'one', enabled: false}};
  const transaction = await beginSettingsTransaction(settings, {
    voicePatch: {voice: 'two'},
  });
  settings.voice = {voice: 'two', enabled: false};
  await transaction.rollback();
  assert.deepEqual(settings.voice, {voice: 'one', enabled: false});
});

test('failed rollback releases queued claims and never holds other targets', async () => {
  const settings = {model: 'confirmed'};
  const first = await beginSettingsTransaction(settings, {model: 'tentative'});
  settings.model = 'tentative';
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const rollingBack = first.rollback({
    async persist() {
      entered.resolve();
      await release.promise;
      throw Error('Synthetic rollback write failure');
    },
  });
  const rejected = assert.rejects(rollingBack, /Synthetic rollback write failure/);
  let queuedStarted = false;
  const queued = beginSettingsTransaction(settings, {model: 'success'}).then(transaction => {
    queuedStarted = true;
    assert.equal(settings.model, 'confirmed');
    settings.model = 'success';
    transaction.commit();
  });
  try {
    await entered.promise;
    const chat = {};
    const council = await beginSettingsTransaction(chat, {council: true});
    chat.council = true;
    council.commit();
    assert.equal(queuedStarted, false);
    assert.equal(chat.council, true);
  } finally {
    release.resolve();
  }

  await rejected;
  await queued;
  await first.rollback();
  assert.equal(settings.model, 'success');
});

test('theme rollback restores its palette and a committed theme can accept a later palette',
  async () => {
    const palette = {baseTheme: 'verdigris', colors: {accent: '#bceacf'}};
    const original = validateAppearance({theme: 'verdigris', customPalette: palette}, {});
    const settings = {appearance: original};
    const changeTheme = {theme: 'paper'};
    const first = await beginSettingsTransaction(settings, {appearance: changeTheme});
    settings.appearance = validateAppearance(changeTheme, settings.appearance);
    assert.equal(settings.appearance.customPalette, null);
    await first.rollback();
    assert.equal(settings.appearance.theme, 'verdigris');
    assert.deepEqual(settings.appearance.customPalette, palette);

    const next = await beginSettingsTransaction(settings, {appearance: changeTheme});
    settings.appearance = validateAppearance(changeTheme, settings.appearance);
    const {accent} = resolveTheme(settings.appearance).colors;
    const chosen = {baseTheme: 'paper', colors: {accent}};
    const changePalette = {customPalette: chosen};
    const later = beginSettingsTransaction(settings, {appearance: changePalette});
    next.commit();
    const last = await later;
    settings.appearance = validateAppearance(changePalette, settings.appearance);
    last.commit();
    await last.rollback();
    assert.equal(settings.appearance.theme, 'paper');
    assert.deepEqual(settings.appearance.customPalette, chosen);
  });

const confirmedModel = 'confirmed-model';
const firstModel = 'first-tentative-model';
const secondModel = 'second-tentative-model';

async function overlapFixture(t, journal, rejectedModels) {
  const rejected = new Set(rejectedModels);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const pending = [];
  let store, openMock;
  const dir = await temporaryDirectory(t, 'exomina-settings-order-', {
    async dispose() {
      release.resolve();
      await Promise.allSettled(pending);
      await Promise.allSettled([store?.queue]);
      if (openMock) {
        openMock.mock.restore();
        syncBuiltinESMExports();
      }
    },
  });
  async function beforeWrite(model) {
    if (!rejected.delete(model)) {
      return;
    }
    if (model === firstModel) {
      entered.resolve();
      await release.promise;
    }
    throw Object.assign(Error('Injected settings write failure for ' + model), {code: 'EIO'});
  }
  store = new Store(dir, {
    journal, journalAgeMs: Infinity,
    async writeState(file, chunks, receipt) {
      const state = JSON.parse(typeof chunks === 'string' ? chunks : chunks.join(''));
      await beforeWrite(state.settings.model);
      await durableReplace(file, chunks, receipt);
    },
  });
  await store.init();
  const {settings} = store.state;
  settings.model = confirmedModel;
  settings.quickAccess = false;
  const chat = store.create('codex');
  await store.save();
  await store.queue;

  if (journal) {
    const file = path.join(dir, JOURNAL), open = fs.open;
    openMock = t.mock.method(fs, 'open', async (target, flags, ...args) => {
      if (target === file && flags === 'a') {
        await beforeWrite(settings.model);
      }
      return open(target, flags, ...args);
    });
    syncBuiltinESMExports();
  }

  async function savePatch(patch) {
    const transaction = await beginSettingsTransaction(settings, patch);
    Object.assign(settings, patch);
    try {
      await store.save();
      transaction.commit();
    } catch (error) {
      await transaction.rollback({persist: () => store.save()});
      throw error;
    }
  }
  return {
    store, settings, chat,
    async overlap(secondPatch) {
      const first = savePatch({model: firstModel});
      pending.push(first);
      await Promise.race([
        entered.promise,
        first.then(() => assert.fail('First save finished before reaching the write gate')),
      ]);
      const second = savePatch(secondPatch);
      pending.push(second);
      release.resolve();
      const results = await Promise.allSettled([first, second]);
      await store.queue;
      return results;
    },
    async reopen() {
      const fresh = new Store(dir, {journal, journalAgeMs: Infinity});
      await fresh.init();
      return fresh;
    },
  };
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';

  test(`overlapping ${mode} settings failures keep the committed value`,
    {timeout: 10000}, async t => {
      const f = await overlapFixture(t, journal, [firstModel, secondModel]);
      const results = await f.overlap({model: secondModel});
      assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
      for (const result of results) {
        assert.match(result.reason.message, /Injected settings write failure/);
      }

      const live = f.settings.model;
      const durable = (await f.reopen()).state.settings.model;
      f.chat.title = 'Unrelated chat title';
      await f.store.save();
      await f.store.queue;
      const reopened = await f.reopen();
      assert.equal(reopened.conversation(f.chat.id).title, f.chat.title);
      assert.deepEqual([live, durable, reopened.state.settings.model],
        [confirmedModel, confirmedModel, confirmedModel]);
    });

  test(`a healthy ${mode} settings save commits after a rejected save`,
    {timeout: 10000}, async t => {
      const f = await overlapFixture(t, journal, [firstModel]);
      const results = await f.overlap({model: secondModel, quickAccess: true});
      assert.equal(results[0].status, 'rejected');
      assert.match(results[0].reason.message, /Injected settings write failure/);
      assert.equal(results[1].status, 'fulfilled', results[1].reason?.message);
      const saved = (await f.reopen()).state.settings;
      assert.deepEqual([f.settings.model, f.settings.quickAccess], [secondModel, true]);
      assert.deepEqual([saved.model, saved.quickAccess], [secondModel, true]);
    });
}
