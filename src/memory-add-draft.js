export const MEMORY_NOTE_MAX_BYTES = 512;

export function normalizeMemoryDraft(raw) {
  return String(raw ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

export function memoryDraftByteLength(raw) {
  return new TextEncoder().encode(normalizeMemoryDraft(raw)).length;
}

/** Only the draft and dialog session that submitted a note can be cleared on success. */
export function createMemoryAddDraft({ setDraft, setOpen }) {
  let revision = 0;
  let session = 0;
  let saving = false;

  function change(text) {
    revision++;
    setDraft(text);
  }

  function show(open) {
    session++;
    setOpen(open);
  }

  async function submit(draft, run) {
    const text = normalizeMemoryDraft(draft);
    if (!text || text.includes('\0') || new TextEncoder().encode(text).length > MEMORY_NOTE_MAX_BYTES || saving) return;

    const submittedRevision = revision;
    const submittedSession = session;
    saving = true;
    try {
      await run(text, () => {
        if (revision !== submittedRevision || session !== submittedSession) return false;
        change('');
        show(false);
        return true;
      });
    } finally {
      saving = false;
    }
  }

  return { change, show, submit };
}
