import assert from 'node:assert/strict';
import { createMemoryAddDraft, MEMORY_NOTE_MAX_BYTES, normalizeMemoryDraft } from '../../src/memory-add-draft.js';

const clone = value => structuredClone(value);
const turn = () => new Promise(resolve => setImmediate(resolve));
export function event() { return { prevented: 0, preventDefault() { this.prevented++; } }; }
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes,no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export function memoryAddFixture({ memory, isWeb = false } = {}) {
  const requests = [], calls = [], events = [], errors = [], notices = [], records = [], refreshes = [];
  let renderView, memoryDraft = '', addingMemory = false, busyAction = '';
  let memoryQuery = '', memorySearchQuery = '', memoryResults = null;
  let data = { memories: [] }, refreshFailure = null, refreshHold = null;
  const backend = memory || {
    async note(text, options) {
      assert.equal(options.manual, true);
      if (/[\r\n\0]/.test(text)) throw Error(`A memory must be one line, between 1 and ${MEMORY_NOTE_MAX_BYTES} UTF-8 bytes.`);
      records.push({ id: 'saved-' + records.length, text });
    },
    async list() { return clone(records); },
  };
  const draft = createMemoryAddDraft({
    setDraft: value => { memoryDraft = value; },
    setOpen: value => { addingMemory = value; },
  });

  async function save(text) {
    const payload = { text };
    calls.push({ method: 'memory.add', payload });
    const gate = deferred();
    requests.push({ payload, resolve: gate.resolve, reject: gate.reject });
    await gate.promise;
    await backend.note(text, { manual: true });
    events.push({ type: 'state.changed' });
    return backend.list();
  }

  function render() {
    const input = memoryDraft;
    renderView = {
      memoryDraft, addingMemory, busyAction, memoryQuery, memorySearchQuery, memoryResults,
      saveDisabled: !normalizeMemoryDraft(input) || Buffer.byteLength(normalizeMemoryDraft(input)) > MEMORY_NOTE_MAX_BYTES || busyAction === 'memory-add',
      async submit(event) {
        event.preventDefault();
        await draft.submit(input, async (text, clearIfCurrent) => {
          busyAction = 'memory-add';
          try {
            data = { ...data, memories: await save(text) };
            if (clearIfCurrent()) {
              memoryQuery = '';
              memorySearchQuery = '';
              memoryResults = null;
            }
            notices.push(isWeb ? 'Memory saved in your private workspace.' : 'Memory saved on this device.');
            refreshes.push('bootstrap');
            if (refreshHold) await refreshHold.promise;
            if (refreshFailure) throw refreshFailure;
            data = { ...data, memories: await backend.list() };
          } catch (error) {
            errors.push(error.message);
          } finally {
            busyAction = '';
          }
        });
      },
    };
    return renderView;
  }

  const show = open => { draft.show(open); render(); };
  render();
  return {
    calls, requests, events, errors, notices, refreshes, backend, render,
    view: () => renderView, data: () => clone(data),
    change(value, { rerender = true } = {}) { draft.change(value); if (rerender) render(); },
    open: () => show(true), firstOpen: () => show(true),
    close: () => show(false), cancel: () => show(false),
    // Rendered dialog tests exercise the actual pointer event and its dismissal rules.
    backdrop({ outside = true } = {}) { if (outside) show(false); },
    submit() {
      const e = event();
      const pending = renderView.submit(e);
      render();
      return { event: e, pending: pending.finally(render) };
    },
    async settle() { await turn(); return render(); },
    setSearch(query) {
      memoryQuery = memorySearchQuery = query;
      memoryResults = [{ id: 'filtered', text: query }];
      render();
    },
    failRefresh(error = Error('Synthetic refresh failure')) { refreshFailure = error; },
    holdRefresh() { refreshHold = deferred(); return { release: () => refreshHold.resolve() }; },
  };
}
