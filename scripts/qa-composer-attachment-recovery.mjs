import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { _electron as electron } from 'playwright';
import { buildQaRenderer } from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixturePath = new URL('../test/fixtures/composer-attachment-journeys.json', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const originIds = { origin: 'owner', alternate: 'elsewhere' };
const originMessages = {
  origin: 'Synthetic image review.',
  alternate: 'Synthetic unrelated chat.',
};
const fixtureError = 'Synthetic attachment rejected before persistence.';
const limitAlert = 'Attach up to 10 files, with at most 20 MiB in total. Empty files cannot be attached.';
const commandAlert = 'Keep attached files in a chat message. Remove them before using a library command.';
const fileFeedback = /\b(\d+) files? (?:was|were) skipped\b/;
const submitFeedback = /Send was blocked\./;

function launcherSource(output, renderer) {
  return `
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { createHash } = require('node:crypto');
app.setPath('userData', ${JSON.stringify(path.join(output, 'profile'))});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
  const { composerAttachmentBackend } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'scripts/qa-composer-attachment-backend.mjs')).href)});
  let window;
  const qa = await composerAttachmentBackend({
    profile: ${JSON.stringify(path.join(output, 'data'))},
    emit: event => window?.webContents.send('studio:event', event)
  });
  const seeds = structuredClone(qa.base.store.state.conversations);
  let armed, uploadGate, calls = [];
  const boundary = { http: 0, windows: 0, permissions: 0 };
  const probe = globalThis.attachmentJourney = {
    async reset() {
      if (armed || uploadGate || qa.pending().send) throw Error('A fixture gate is still active');
      await qa.base.store.queue;
      qa.base.store.state.conversations = structuredClone(seeds);
      calls = [];
    },
    resize(width, height) {
      window.setContentSize(width, height);
      return window.getContentSize();
    },
    open(id) { qa.open(id); },
    armUpload(fail) {
      if (armed || uploadGate) throw Error('Upload already held');
      armed = { fail };
    },
    armSend() { qa.sendMode('hold'); },
    releaseUpload() {
      if (!uploadGate) throw Error('No upload to release');
      const resolve = uploadGate;
      uploadGate = undefined;
      resolve();
    },
    releaseSend() { qa.sendMode('success'); qa.releaseSend(); },
    stats() { return { calls, boundary, uploadHeld: !!uploadGate, sendHeld: qa.pending().send }; }
  };
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const cancel = /^https?:/.test(request.url);
    if (cancel) boundary.http++;
    done({ cancel });
  });
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => {
    boundary.permissions++;
    done(false);
  });
  window = new BrowserWindow({
    show: false, width: 1060, height: 800, useContentSize: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  // Playwright requires consecutive animation frames for a stable click.
  window.webContents.setFrameRate(60);
  window.webContents.setWindowOpenHandler(() => {
    boundary.windows++;
    return { action: 'deny' };
  });
  ipcMain.handle('studio:invoke', async (event, method, payload = {}) => {
    if (event.sender !== window.webContents || event.senderFrame?.parent !== null) {
      throw Error('Unexpected fixture sender');
    }
    if (method === 'plans.view') return [];
    if (/^(plans\\.|schedules\\.)/.test(method)) {
      calls.push({ method, payload });
      throw Error('Plan and schedule writes are outside the fixture');
    }
    if (method === 'attachment.put') {
      const digest = createHash('sha256').update(Buffer.from(payload.dataBase64, 'base64')).digest('hex');
      const entry = { method, name: payload.name, digest };
      calls.push(entry);
      if (armed) {
        const { fail } = armed;
        armed = undefined;
        await new Promise(resolve => { uploadGate = resolve; });
        if (fail) { entry.failed = true; throw Error(${JSON.stringify(fixtureError)}); }
      }
      const result = await qa.invoke(method, payload);
      entry.uploadId = result.uploadId;
      entry.persistedDigest = (await qa.inspect(result.uploadId)).sha256;
      return result;
    }
    if (method === 'chat.send') {
      const entry = { method, payload: structuredClone(payload) };
      calls.push(entry);
      const result = await qa.invoke(method, payload);
      entry.id = result.conversationId;
      return result;
    }
    return qa.invoke(method, payload);
  });
  await window.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => { console.error(error); app.exit(1); });
`;
}

function fixtureFiles(names, definitions) {
  return names.flatMap(key => {
    const item = definitions[key];
    assert.ok(item, 'unknown fixture file ' + key);
    if (item.names) {
      return item.names.map(name => ({ name, utf8: item.eachUtf8, type: 'text/plain' }));
    }
    return { ...item, type: item.type || (item.name.endsWith('.png') ? 'image/png' : 'text/plain') };
  });
}

function bytesFor(item) {
  if (item.byteLength) return Buffer.alloc(item.byteLength, item.repeatedByte);
  return Buffer.from(item.base64 ?? item.utf8 ?? '', item.base64 ? 'base64' : 'utf8');
}

async function until(read, description) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(20);
  }
  throw Error('Timed out waiting for ' + description);
}

async function runJourney({
  app, page, journey, fixture, stock, capture, trace, checkNoticeLifetime, viewport,
}) {
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  const busy = page.locator('.composer .attachment-uploading');
  const goal = page.getByLabel('Shared goal', { exact: true });
  const probe = (operation, ...args) => app.evaluate(
    (_electron, { operation, args }) => globalThis.attachmentJourney[operation](...args),
    { operation, args },
  );
  // Wait for React commits and the paste fallback's caret adjustment in a hidden window.
  const uiTurn = () => page.evaluate(() => new Promise(resolve => {
    const timeout = setTimeout(resolve, 45);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve();
    }));
  }));
  const select = range => message.evaluate((node, value) => {
    node.focus();
    node.setSelectionRange(...value);
  }, range);
  let activeChat;
  const open = async chat => {
    await probe('open', chat === 'created' ? createdId : originIds[chat]);
    await page.getByText(originMessages[chat] || journey.draft, { exact: true }).first().waitFor();
    await message.waitFor();
    activeChat = chat;
  };
  const navAction = async name => {
    const menu = page.getByRole('button', { name: 'Open navigation', exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('button', { name, exact: true }).click();
  };
  let createdId;
  const observations = { id: journey.id, family: journey.family, recoveryActions: [], checkpoints: {} };
  const recovery = action => { observations.recoveryActions.push(action); };
  const action = async ({ input, files: keys = [], text = '', repeat = 1 }) => {
    if (input === 'enter' || input === 'shift-enter') {
      for (let count = 0; count < repeat; count++) {
        await message.press(input === 'enter' ? 'Enter' : 'Shift+Enter');
      }
      return;
    }
    const files = fixtureFiles(keys, fixture.files);
    if (input === 'picker') {
      await page.locator('.composer input[type=file]').setInputFiles(files.map(item => ({
        name: item.name,
        mimeType: item.type,
        buffer: bytesFor(item),
      })));
      return;
    }
    assert.ok(input === 'paste' || input === 'drop', 'unknown input ' + input);
    const target = input === 'paste' ? message : page.locator('.composer');
    const handled = await target.evaluate((element, { input, files, text }) => {
      const data = new DataTransfer();
      if (text) data.setData('text/plain', text);
      for (const item of files) {
        const content = item.byteLength
          ? new Uint8Array(item.byteLength).fill(item.repeatedByte)
          : item.base64
            ? Uint8Array.from(atob(item.base64), character => character.charCodeAt(0))
            : item.utf8;
        data.items.add(new File([content], item.name, { type: item.type }));
      }
      if (input === 'paste') {
        element.focus();
        return !element.dispatchEvent(new ClipboardEvent('paste', {
          clipboardData: data, bubbles: true, cancelable: true,
        }));
      }
      return !element.dispatchEvent(new DragEvent('drop', {
        dataTransfer: data, bubbles: true, cancelable: true,
      }));
    }, { input, files, text });
    assert.equal(handled, true, 'frozen paste/drop is handled by the composer');
  };
  const snapshot = async () => {
    const dom = await page.evaluate(() => {
      const composer = document.querySelector('.composer');
      const editor = composer?.querySelector('textarea[aria-label="Message"]');
      const submit = composer?.querySelector('button[type="submit"]');
      const status = composer?.querySelector('.attachment-feedback');
      const rect = status?.getBoundingClientRect();
      const region = status?.closest('[role="status"]');
      const describedBy = editor?.getAttribute('aria-describedby')?.split(/\s+/) || [];
      return {
        text: editor?.value ?? null,
        selection: editor ? [editor.selectionStart, editor.selectionEnd] : null,
        files: Array.from(composer?.querySelectorAll('.attachment-draft .attachment-chip span[title]') || [], el => el.textContent),
        progress: !!composer?.querySelector('.attachment-uploading'),
        feedback: status?.textContent || '',
        feedbackVisible: !!rect && rect.width > 0 && rect.height > 0
          && rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1
          && status.scrollWidth <= status.clientWidth + 1 && getComputedStyle(status).visibility === 'visible',
        feedbackAccessible: !!region && region.getAttribute('aria-atomic') === 'true'
          && !!status.id && describedBy.includes(status.id) && !status.closest('[aria-hidden="true"], [hidden]'),
        sendDisabled: submit?.disabled ?? null,
        alerts: Array.from(document.querySelectorAll('.feedback[role="alert"]'), el => el.textContent),
        temporaryBanner: !!document.querySelector('.temporary-chat-banner'),
        viewport: [innerWidth, innerHeight],
      };
    });
    const { calls } = await probe('stats');
    return {
      ...dom,
      planVisible: await goal.isVisible(),
      sends: calls.filter(call => call.method === 'chat.send'),
      uploads: calls.filter(call => call.method === 'attachment.put'),
      planWrites: calls.filter(call => /^(plans|schedules)\./.test(call.method)).length,
    };
  };
  const fileNames = keys => fixtureFiles(keys, fixture.files).map(file => file.name);
  const matchingUpload = (record, key) => {
    const [file] = fixtureFiles([key], fixture.files);
    return record.name === file.name && record.digest === hash(bytesFor(file));
  };
  const requireFeedback = (actual, expected, phase) => {
    const fileExpected = expected.startsWith('file');
    const blockedSend = expected === 'submit' || expected === 'file-remains-visible-after-blocked-enter';
    if (stock && expected !== 'none') {
      assert.equal(actual.feedback, '', phase + ' stock action-specific feedback');
      return;
    }
    if (expected === 'none') {
      assert.equal(actual.feedback, '', phase + ' unexpected feedback');
      return;
    }
    if (fileExpected) {
      assert.equal(Number(fileFeedback.exec(actual.feedback)?.[1]), journey.attempt.files.length, phase);
      assert.match(actual.feedback, phase === 'held' ? /Add .* again once preparation finishes/ : /Add .* again to include/);
    } else {
      assert.doesNotMatch(actual.feedback, fileFeedback, phase);
    }
    assert.equal(submitFeedback.test(actual.feedback), blockedSend, phase + ' blocked submit');
    assert.equal(actual.feedbackVisible, true, phase + ' feedback lies in the viewport and wraps');
    assert.equal(actual.feedbackAccessible, true, phase + ' live status and textarea description');
  };
  const checkpoint = async (name, expected, supplied) => {
    trace?.(name);
    const actual = supplied || await snapshot();
    observations.checkpoints[name] = actual;
    assert.deepEqual(actual.viewport, viewport, name + ' viewport');
    assert.equal(actual.planWrites, 0, name + ' writes');
    for (const key of ['text', 'selection', 'sendDisabled', 'planVisible', 'temporaryBanner']) {
      if (Object.hasOwn(expected, key)) assert.deepEqual(actual[key], expected[key], name + ' ' + key);
    }
    if (expected.files) assert.deepEqual(actual.files, fileNames(expected.files), name + ' chips');
    if (expected.uploads) {
      assert.equal(actual.uploads.length, expected.uploads.length, name + ' upload count');
      for (const [index, key] of expected.uploads.entries()) {
        assert.ok(matchingUpload(actual.uploads[index], key), name + ' ordered upload ' + key);
      }
    }
    if (Object.hasOwn(expected, 'sends')) assert.equal(actual.sends.length, expected.sends, name + ' sends');
    if (expected.feedback) requireFeedback(actual, expected.feedback, name);
    if (expected.existingLimitAlert) assert.ok(actual.alerts.includes(limitAlert), name + ' existing limit');
    if (expected.fixtureFailureAlert) assert.ok(actual.alerts.includes(fixtureError), name + ' failure alert');
    return actual;
  };
  const chipsByChat = async (name, expected) => {
    for (const [chat, files] of Object.entries(expected)) {
      if (chat !== activeChat) await open(chat);
      await checkpoint(name + '-' + chat, {
        files,
        ...(journey.switchBeforeAttempt && chat !== journey.switchBeforeAttempt ? { feedback: 'none' } : {}),
      });
    }
  };
  const waitForUploads = async () => {
    await uiTurn();
    await busy.waitFor({ state: 'hidden' });
    await uiTurn();
  };
  const start = performance.now();
  trace?.('reset');
  await probe('reset');
  await page.reload({ waitUntil: 'domcontentloaded' });
  trace?.('loaded');
  await message.waitFor();
  if (journey.initialChat === 'temporary') {
    await navAction('Start temporary chat');
    await page.locator('.temporary-chat-banner').waitFor();
  } else if (journey.initialChat !== 'new') {
    if (journey.alternateDraft !== undefined) {
      await open('alternate');
      await message.fill(journey.alternateDraft);
    }
    await open('origin');
  }
  await message.fill(journey.draft);
  await select(journey.selection || [journey.draft.length, journey.draft.length]);

  if (journey.beforeHold) {
    await action(journey.beforeHold);
    await waitForUploads();
  }
  if (journey.attempt.holdSend) {
    await probe('armSend');
    await action(journey.attempt);
    await until(async () => (await probe('stats')).sendHeld, 'held new-chat Send');
    await message.fill(journey.nextDraft);
  }
  if (journey.hold) {
    trace?.('starting hold');
    await probe('armUpload', !!journey.hold.failBeforePersistence);
    await action(journey.hold);
    await until(async () => (await probe('stats')).uploadHeld, 'held attachment');
    await busy.waitFor();
    if (journey.switchBeforeAttempt) await open(journey.switchBeforeAttempt);
  }
  trace?.('starting attempt');
  const attemptStart = performance.now();
  if (!journey.attempt.holdSend) await action(journey.attempt);
  if (journey.id === 'l3') {
    await uiTurn();
    await checkpoint('empty-file', {
      text: journey.draft, files: [], uploads: [], sends: 0, existingLimitAlert: true,
    });
  }
  if (journey.extraAttempt) await action(journey.extraAttempt);

  if (journey.held) {
    if (stock && journey.id === 's4') {
      await goal.waitFor();
      const actual = await snapshot();
      assert.equal(await goal.inputValue(), journey.afterRecovery.goal, 'premature preview is the command we entered');
      await checkpoint('held', { ...journey.held, text: null, planVisible: true }, actual);
    } else {
      await uiTurn();
      await checkpoint('held', { planVisible: false, ...journey.held });
    }
    observations.attemptToHeldSnapshotMs = Math.round(performance.now() - attemptStart);
    if (capture && journey.id === 'b4') await capture(page, 'blocked-file-and-send');
  }
  if (journey.switchAfterHeldCheckpoint) {
    for (const chat of journey.switchAfterHeldCheckpoint) {
      await open(chat);
      await checkpoint('switched-' + chat, journey.afterSwitch[chat]);
    }
  }
  if (journey.attempt.holdSend) {
    assert.deepEqual(journey.releaseOrder, ['send', 'upload']);
    await probe('releaseSend');
    const first = await until(async () => (await probe('stats')).calls.find(call => call.method === 'chat.send')?.id, 'new chat acknowledgement');
    createdId = first;
    activeChat = 'created';
    await page.locator(`.chat-list-entry.selected[data-chat-id=${JSON.stringify(createdId)}]`)
      .waitFor({ state: 'attached' });
    await uiTurn();
  }
  if (journey.hold) {
    trace?.('releasing upload');
    await probe('releaseUpload');
  }
  await waitForUploads();
  if (stock && journey.id === 's4') {
    await checkpoint('settled-preview', { sends: 0, planVisible: true, uploads: ['alpha'] });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    recovery('close premature preview');
    await open('origin');
    recovery('return to draft');
  }
  const ready = journey.settled || journey.ready;
  const fileBlocked = journey.held?.feedback.startsWith('file');
  const settledFeedback = fileBlocked ? { feedback: journey.held.feedback } : {};
  if (journey.held?.feedback === 'submit' && !stock) settledFeedback.feedback = 'submit';
  await checkpoint('settled', {
    sends: 0, uploads: journey.held?.uploads, ...ready, ...settledFeedback,
  });
  if (capture && journey.id === 'b4') await capture(page, 'after-upload');
  if (ready.chipsByChat) {
    const owner = journey.switchBeforeAttempt || (journey.attempt.holdSend ? 'created' : 'origin');
    await chipsByChat('settled', ready.chipsByChat);
    if (owner === 'origin' && !journey.recover.includes('return-alternate')) await open('origin');
    if (owner === 'created') await open('created');
  }

  if (checkNoticeLifetime && journey.id === 'm2') {
    await open('alternate');
    await checkpoint('notice-hidden-in-other-chat', { text: '', files: [], feedback: 'none' });
    await open('origin');
    const { text } = journey.held;
    await checkpoint('notice-with-mixed-draft', { text, files: ready.files, feedback: 'file' });
    const edited = text + ' edited';
    await message.fill(edited);
    await uiTurn();
    await checkpoint('notice-cleared-by-edit', { text: edited, feedback: 'none' });
    await message.fill(text);
    await uiTurn();
    await checkpoint('notice-stays-cleared', { text, feedback: 'none' });
  }

  for (const step of journey.recover) {
    if (step.endsWith('-files-only')) {
      // A hidden progress indicator can mean React has not painted the retry yet.
      // Observe its start before releasing the fixture, then wait for it to settle.
      await probe('armUpload', false);
      await action({ ...journey.attempt, input: step.replace('-files-only', ''), text: '' });
      recovery(step);
      await until(async () => (await probe('stats')).uploadHeld, 'retried attachment');
      await busy.waitFor();
      await probe('releaseUpload');
      await waitForUploads();
      await checkpoint('after-file-retry', { feedback: 'none' });
    } else if (step === 'return-alternate') {
      await open('alternate');
      recovery(step);
    } else if (step === 'click-send') {
      await send.click();
      recovery(step);
    } else if (step === 'enter' || step === 'shift-enter') {
      await action({ input: step });
      recovery(step);
    } else if (step === 'remove-alpha') {
      await page.getByRole('button', { name: 'Remove ' + fileNames(['alpha'])[0], exact: true }).click();
      recovery(step);
    } else if (step === 'observe-chips' || step === 'observe-two-distinct-ids-and-digests') {
      const chat = journey.switchBeforeAttempt || 'origin';
      const files = journey.send?.files || journey.afterRecovery.chipsByChat[chat];
      await checkpoint('review-retried-chips', { files, sends: 0 });
    } else if (step === 'observe-draft') {
      await checkpoint('deliberate-newline', journey.beforeSend);
    } else if (step === 'observe-attached-file-command-hold') {
      const actual = await checkpoint('attached-command', {
        text: journey.draft, files: ['alpha'], sends: 0, planVisible: false,
      });
      assert.ok(actual.alerts.includes(commandAlert));
    } else {
      assert.fail('Unknown recovery step ' + step);
    }
  }

  if (journey.afterRecovery?.planVisible) {
    await goal.waitFor();
    assert.equal(await goal.inputValue(), journey.afterRecovery.goal);
  }
  if (journey.send) {
    await until(async () => (await probe('stats')).calls.filter(call => call.method === 'chat.send')
      .every(call => call.id) && (await probe('stats')).calls.filter(call => call.method === 'chat.send')
      .length === (journey.afterRecovery?.sends || 1), 'deliberate send result');
  }
  await uiTurn();
  const final = await checkpoint('final', journey.afterRecovery || { sends: journey.send ? 1 : 0 });
  if (journey.afterRecovery?.chipsByChat) {
    await chipsByChat('recovered', journey.afterRecovery.chipsByChat);
  }
  const expectedKeys = [
    ...(journey.beforeHold?.files || []),
    ...(journey.hold?.files || []),
    ...(!journey.hold && !journey.ready?.existingLimitAlert && !journey.ready?.temporaryBanner
      ? journey.attempt.files || [] : []),
    ...(journey.recover.some(step => step.endsWith('-files-only')) ? journey.attempt.files : []),
  ];
  assert.equal(final.uploads.length, expectedKeys.length, 'final upload attempt count');
  const uploadIDs = new Map();
  for (const [index, key] of expectedKeys.entries()) {
    const upload = final.uploads[index];
    assert.ok(matchingUpload(upload, key), 'attempt order or digest: ' + key);
    if (index === 0 && journey.hold?.failBeforePersistence) {
      assert.equal(upload.failed, true);
      assert.equal(upload.uploadId, undefined);
    } else {
      assert.match(upload.uploadId, /^[a-f0-9-]{36}$/);
      assert.equal(upload.persistedDigest, upload.digest, 'exact persisted file bytes: ' + key);
      uploadIDs.set(key, upload.uploadId);
    }
  }
  assert.equal(new Set(uploadIDs.values()).size, uploadIDs.size, 'each admitted file has a distinct ID');
  const expectedSend = (expected, chatId, attachments) => ({
    ...(chatId ? { conversationId: chatId } : {}),
    text: expected,
    attachments,
    provider: 'codex',
    model: undefined,
  });
  if (journey.attempt.holdSend) {
    assert.deepEqual(final.sends[0].payload, expectedSend(journey.draft, null, []));
  }
  if (journey.send) {
    const { chat, text, files } = journey.send;
    assert.deepEqual(final.sends.at(-1).payload,
      expectedSend(text, chat === 'created' ? createdId : originIds[chat], files.map(key => uploadIDs.get(key))));
    assert.equal(final.feedback, '');
  }
  observations.elapsedMs = Math.round(performance.now() - start);
  return observations;
}

async function rendererSizes(renderer) {
  const files = await readdir(path.join(renderer, 'assets'));
  const totals = { js: 0, css: 0, gzipJs: 0, gzipCss: 0 };
  for (const file of files) {
    const type = path.extname(file).slice(1);
    if (type !== 'js' && type !== 'css') continue;
    const bytes = await readFile(path.join(renderer, 'assets', file));
    totals[type] += bytes.length;
    totals[type === 'js' ? 'gzipJs' : 'gzipCss'] += gzipSync(bytes).length;
  }
  return totals;
}

export async function runComposerAttachmentJourneys({
  stock = false, ids, layouts, orders, onVisual, onProgress, checkNoticeLifetime = false,
} = {}) {
  const fixtureBytes = await readFile(fixturePath);
  const fixture = JSON.parse(fixtureBytes);
  const report = { treatment: stock ? 'stock with manual recovery' : 'feedback with deliberate recovery',
    fixtureSha256: hash(fixtureBytes), batches: [], errors: [], rendererErrors: [] };
  const selected = ids ? fixture.journeys.filter(journey => ids.includes(journey.id)) : fixture.journeys;
  assert.equal(selected.length, ids?.length ?? 24);
  const output = await mkdtemp(path.join(tmpdir(), 'exomina-composer-attachment-'));
  let app;
  try {
    const renderer = path.join(output, 'renderer');
    const buildStart = performance.now();
    await buildQaRenderer(root, renderer);
    report.buildMs = Math.round(performance.now() - buildStart);
    report.bundleBytes = await rendererSizes(renderer);
    const launcher = path.join(output, 'launcher.cjs');
    await writeFile(launcher, launcherSource(output, renderer));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const name of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(name)) delete env[name];
    }
    const launchStart = performance.now();
    app = await electron.launch({ args: [launcher], cwd: root, env, timeout: 24000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => report.rendererErrors.push(error.message));
    report.window = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const offscreen = window.webContents.isOffscreen();
      return {
        visible: window.isVisible(),
        offscreen,
        frameRate: offscreen ? window.webContents.getFrameRate() : null,
      };
    });
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    report.launchToComposerMs = Math.round(performance.now() - launchStart);
    report.electron = await app.evaluate(() => process.versions.electron);
    for (const { width, height } of layouts || fixture.protocol.layouts) {
      await app.evaluate((_electron, size) => globalThis.attachmentJourney.resize(...size), [width, height]);
      await page.setViewportSize({ width, height });
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      for (const order of orders || fixture.protocol.orders) {
        const batch = { width, height, order, journeys: [] };
        report.batches.push(batch);
        const capture = onVisual && !stock && order === 'listed' ? async (page, phase) => {
          const image = await page.locator('.composer').screenshot({ type: 'jpeg', quality: 55 });
          const tree = await page.locator('.composer').ariaSnapshot();
          await onVisual({ width, height, phase, tree, jpegBase64: image.toString('base64') });
        } : undefined;
        for (const journey of order === 'listed' ? selected : [...selected].reverse()) {
          onProgress?.(`${width}x${height} ${order} ${journey.id}`);
          try {
            batch.journeys.push(await runJourney({
              app, page, journey, fixture, stock, capture, checkNoticeLifetime, viewport: [width, height],
              trace: ids?.length === 1 ? onProgress : undefined,
            }));
          } catch (error) {
            report.errors.push({ width, height, order, journey: journey.id, error: error.stack });
            onProgress?.(error.stack);
            return report;
          }
        }
      }
    }
    report.boundary = await app.evaluate(() => globalThis.attachmentJourney.stats().boundary);
    assert.deepEqual(report.boundary, { http: 0, windows: 0, permissions: 0 });
    assert.deepEqual(report.rendererErrors, []);
    report.passed = true;
    return report;
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const visuals = [];
  const single = process.argv.find(arg => arg.startsWith('--case='))?.slice('--case='.length);
  const report = await runComposerAttachmentJourneys({
    stock: process.argv.includes('--stock'),
    ids: single ? [single] : undefined,
    layouts: single ? [{ width: 560, height: 720 }] : undefined,
    orders: single ? ['listed'] : undefined,
    onVisual: process.argv.includes('--visual') ? item => visuals.push(item) : undefined,
    onProgress: process.argv.includes('--progress') ? line => console.log(line) : undefined,
  });
  if (!single) {
    for (const batch of report.batches) {
      batch.journeys = batch.journeys.map(journey => {
        const { checkpoints, ...rest } = journey;
        const { held, settled, final } = checkpoints;
        return {
          ...rest,
          held: held && {
            feedback: held.feedback, planVisible: held.planVisible, text: held.text,
            selection: held.selection,
          },
          settled: { feedback: settled.feedback, files: settled.files, sends: settled.sends.length },
          final: { uploads: final.uploads.length, sends: final.sends.length },
        };
      });
    }
  }
  if (visuals.length) report.visuals = visuals;
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
}
