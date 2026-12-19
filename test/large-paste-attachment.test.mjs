import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createDraftStore, updateDraft } from '../src/chat-drafts.js';
import { quotePaste } from '../src/quote-paste.js';
import { ChatUploads } from '../desktop/chat-uploads.mjs';
import { AssetStore } from '../desktop/assets.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import {
  LARGE_PASTE_CHARS,
  MESSAGE_MAX_CHARS,
  shouldAttachLargePaste,
  pastedTextFilename,
  createLargePasteAttachment,
  largePasteNotice,
} from '../src/large-paste.js';

const appSource = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
const attachmentSource = await readFile(new URL('../src/ChatAttachments.jsx', import.meta.url), 'utf8');

function section(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `actual source markers exist: ${start}`);
  return text.slice(from, to);
}

const addSource = section(appSource, '  async function addAttachments(files) {', '  function pasteAttachments(');
const pasteSource = section(appSource, '  function pasteAttachments(event) {', '  async function sendMessage(');
const base64Source = section(
  attachmentSource,
  'export function fileBase64(file) {',
  'export function AttachmentDraft(',
).replace('export function', 'function');

const nextTick = () => new Promise(resolve => setImmediate(resolve));

async function makePasteHarness(t, { workspace = true, privateChat = false, isDesktop = true, busy = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-large-paste-'));
  const dataDir = path.join(root, 'data');
  const workspaceDir = path.join(root, 'workspace');
  await mkdir(dataDir);
  await mkdir(workspaceDir);
  const settings = { workspace: workspace ? workspaceDir : '' };
  const assets = new AssetStore(dataDir);
  await assets.init();
  const workspaceTools = new WorkspaceTools({ dataDir, getSettings: () => settings, approve: async () => true });
  const backend = new ChatUploads({ dataDir, assets, workspaceTools });
  await backend.init();
  t.after(async () => {
    assets.close();
    await rm(root, { recursive: true, force: true });
  });

  const store = createDraftStore();
  const key = privateChat ? 'new-private' : 'new';
  let attachmentState = {};
  let uploading = busy;
  const uploadLock = { current: busy ? { key } : false };
  const errors = [];
  const notices = [];
  const feedbackReports = [];
  const idleWaiters = [];
  const notifyIdle = () => {
    if (uploading) return;
    while (idleWaiters.length) idleWaiters.shift()();
  };
  async function waitIdle() {
    await nextTick();
    if (!uploading) {
      await backend.queue.catch(() => {});
      await nextTick();
      return;
    }
    await new Promise(resolve => idleWaiters.push(resolve));
    await backend.queue.catch(() => {});
    await nextTick();
  }

  class NodeFileReader {
    readAsDataURL(input) {
      Promise.resolve()
        .then(async () => {
          const bytes = Buffer.from(await input.arrayBuffer());
          this.result = `data:${input.type || 'application/octet-stream'};base64,${bytes.toString('base64')}`;
          this.onload?.();
        })
        .catch(() => {
          this.onerror?.();
        });
    }
  }

  function render() {
    const context = {
      File,
      Blob,
      Promise,
      Array,
      isDesktop,
      privateChat,
      settings,
      attachmentKey: key,
      draftAttachments: attachmentState[key] || [],
      uploadLock,
      uploading,
      attachmentFeedback: {
        report: (k, count) => feedbackReports.push({ key: k, count }),
        clear: () => {},
      },
      setUploading: value => {
        uploading = value;
        if (!value) notifyIdle();
      },
      setError: value => { if (value) errors.push(value); },
      setNotice: value => { if (value) notices.push(value); },
      displayError: err => err?.message || String(err),
      setAttachmentDrafts: change => {
        attachmentState = typeof change === 'function' ? change(attachmentState) : change;
      },
      setDraft: change => store.update(previous => updateDraft(previous, key, change)),
      api: {
        invoke: async (method, payload) => {
          assert.equal(method, 'attachment.put');
          return backend.put(payload);
        },
      },
      FileReader: NodeFileReader,
      quotePaste,
      createLargePasteAttachment,
      largePasteNotice,
      document: { execCommand: () => false },
      requestAnimationFrame: fn => fn(),
    };
    vm.createContext(context);
    vm.runInContext(
      `${base64Source}\n${addSource}\n${pasteSource}\nglobalThis.paste = pasteAttachments;`,
      context,
    );
    return context.paste;
  }

  return {
    workspaceDir,
    backend,
    store,
    errors,
    notices,
    feedbackReports,
    waitIdle,
    getAttachments: () => Array.from(attachmentState[key] || []),
    paste({ value = '', start = value.length, end = value.length, text = '', files = [] }) {
      let prevented = false;
      const element = {
        value,
        selectionStart: start,
        selectionEnd: end,
        setSelectionRange: () => {},
      };
      const event = {
        currentTarget: element,
        clipboardData: {
          files,
          getData: type => (type === 'text/plain' ? text : ''),
        },
        preventDefault: () => { prevented = true; },
      };
      render()(event);
      return { prevented };
    },
  };
}

test('large-paste helpers enforce thresholds, selection math, UTF-8 byte counts, and non-colliding names', () => {
  assert.equal(MESSAGE_MAX_CHARS, 100_000);
  assert.equal(LARGE_PASTE_CHARS, 20_000);

  assert.equal(shouldAttachLargePaste('', 0, 0, ''), false);
  assert.equal(shouldAttachLargePaste('', 0, 0, 'x'.repeat(LARGE_PASTE_CHARS - 1)), false);
  assert.equal(shouldAttachLargePaste('', 0, 0, 'x'.repeat(LARGE_PASTE_CHARS)), true);

  // Pushing a draft past 100,000 characters triggers conversion even below LARGE_PASTE_CHARS.
  const existing90k = 'a'.repeat(90_000);
  assert.equal(shouldAttachLargePaste(existing90k, 90_000, 90_000, 'b'.repeat(10_000)), false);
  assert.equal(shouldAttachLargePaste(existing90k, 90_000, 90_000, 'b'.repeat(10_001)), true);
  // Replacing a 10,000-char selection keeps the combined draft at 92,000 <= 100,000.
  assert.equal(shouldAttachLargePaste(existing90k, 0, 10_000, 'b'.repeat(12_000)), false);

  assert.equal(pastedTextFilename([]), 'pasted-text.txt');
  assert.equal(pastedTextFilename([{ name: 'pasted-text.txt' }]), 'pasted-text-2.txt');
  assert.equal(
    pastedTextFilename([{ name: 'Pasted-Text.TXT' }, { name: 'pasted-text-2.txt' }]),
    'pasted-text-3.txt',
  );

  const umlautText = 'Ä'.repeat(LARGE_PASTE_CHARS);
  const created = createLargePasteAttachment('', 0, 0, umlautText, []);
  assert.ok(created);
  assert.equal(created.name, 'pasted-text.txt');
  assert.equal(created.chars, LARGE_PASTE_CHARS);
  assert.equal(created.bytes, LARGE_PASTE_CHARS * 2);
  assert.equal(created.file.name, 'pasted-text.txt');
  assert.equal(created.file.type, 'text/plain');
  assert.equal(created.file.size, LARGE_PASTE_CHARS * 2);
  assert.match(largePasteNotice(created), /pasted-text\.txt/);
});

test('pasting a 20,388-word message auto-attaches pasted-text.txt, preserves prompt text, and feeds ChatUploads', async t => {
  const harness = await makePasteHarness(t);
  const words = Array.from({ length: 20_388 }, (_, i) => `word${i}`).join(' ');
  assert.ok(words.length > MESSAGE_MAX_CHARS, '20,388 words exceeds the 100,000-char message cap');

  const { prevented } = harness.paste({ value: 'Please review this draft:', text: words });
  assert.equal(prevented, true);

  await harness.waitIdle();
  const attached = harness.getAttachments();
  assert.equal(harness.errors.length, 0, `unexpected errors: ${harness.errors.join('; ')}`);
  assert.equal(attached.length, 1);
  assert.equal(attached[0].name, 'pasted-text.txt');
  assert.equal(attached[0].kind, 'file');
  assert.equal(attached[0].bytes, Buffer.byteLength(words, 'utf8'));
  assert.equal(harness.errors.length, 0);
  assert.equal(harness.notices.length, 1);
  assert.match(harness.notices[0], /pasted-text\.txt/);

  // Verify the actual file written into the workspace matches the pasted text byte-for-byte.
  const onDisk = await readFile(path.join(harness.workspaceDir, attached[0].relativePath), 'utf8');
  assert.equal(onDisk, words);

  // Verify ChatUploads.input accepts and delivers it without hitting the 100k message cap.
  const records = harness.backend.resolve([attached[0].uploadId]);
  const prepared = await harness.backend.input(records);
  assert.equal(prepared.files.length, 1);
  assert.match(prepared.context, /pasted-text\.txt/);
  assert.match(prepared.context, /"truncated":true/);

  // A second large paste gets a non-colliding filename.
  const second = 'Z'.repeat(LARGE_PASTE_CHARS);
  const res2 = harness.paste({ value: 'Please review this draft:', text: second });
  assert.equal(res2.prevented, true);
  await harness.waitIdle();
  assert.deepEqual(
    harness.getAttachments().map(item => item.name),
    ['pasted-text.txt', 'pasted-text-2.txt'],
  );
});

test('large paste alongside clipboard files attaches both in one batch', async t => {
  const harness = await makePasteHarness(t);
  const extraFile = new File(['hello'], 'note.txt', { type: 'text/plain' });
  const hugeText = 'Q'.repeat(LARGE_PASTE_CHARS);

  const { prevented } = harness.paste({ text: hugeText, files: [extraFile] });
  assert.equal(prevented, true);
  await harness.waitIdle();

  assert.deepEqual(
    harness.getAttachments().map(item => item.name),
    ['note.txt', 'pasted-text.txt'],
  );
  assert.equal(harness.notices.length, 1);
});

test('large paste stays native when attachments are unavailable (private chat, web mode, or no workspace)', async t => {
  const hugeText = 'W'.repeat(LARGE_PASTE_CHARS + 5000);
  for (const opts of [
    { privateChat: true },
    { isDesktop: false },
    { workspace: false },
  ]) {
    const harness = await makePasteHarness(t, opts);
    const { prevented } = harness.paste({ text: hugeText });
    assert.equal(prevented, false, `must not swallow paste for ${JSON.stringify(opts)}`);
    await harness.waitIdle();
    assert.equal(harness.getAttachments().length, 0);
    assert.equal(harness.notices.length, 0);
  }
});

test('busy upload or >20 MiB paste does not emit a misleading attached notice', async t => {
  const busyHarness = await makePasteHarness(t, { busy: true });
  const busyRes = busyHarness.paste({ text: 'B'.repeat(LARGE_PASTE_CHARS) });
  assert.equal(busyRes.prevented, true);
  await nextTick();
  assert.equal(busyHarness.feedbackReports.length, 1);
  assert.equal(busyHarness.notices.length, 0);

  const hugeHarness = await makePasteHarness(t);
  const over20MiB = 'X'.repeat(20 * 1024 * 1024 + 10);
  const hugeRes = hugeHarness.paste({ text: over20MiB });
  assert.equal(hugeRes.prevented, true);
  await hugeHarness.waitIdle();
  assert.equal(hugeHarness.getAttachments().length, 0);
  assert.equal(hugeHarness.errors.length, 1);
  assert.match(hugeHarness.errors[0], /20 MiB/);
  assert.equal(hugeHarness.notices.length, 0);
});
