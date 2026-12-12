import {normalizeAppearance} from '../desktop/themes.mjs';

function previewPatch(current, patch) {
  const base = normalizeAppearance(current);
  const next = {...base, ...patch};
  // Use the same theme/palette dependency as the host's validateAppearance.
  if ('theme' in patch && patch.theme !== base.theme && !('customPalette' in patch)) next.customPalette = null;
  return normalizeAppearance(next);
}

/** Reconcile one window's serialized Appearance saves with host snapshots. */
export function createAppearanceUpdates(initial) {
  let confirmed = normalizeAppearance(initial), revision = 0;
  const pending = [];
  const preview = () => pending.reduce((value, entry) => previewPatch(value, entry.patch), confirmed);
  return {
    read: () => revision,
    begin(patch) {
      const entry = {patch: structuredClone(patch)};
      pending.push(entry);
      revision++;
      return entry;
    },
    preview,
    finish(entry, appearance) {
      const index = pending.indexOf(entry);
      if (index < 0) return preview();
      if (appearance !== undefined) confirmed = normalizeAppearance(appearance);
      pending.splice(index, 1);
      revision++;
      return preview();
    },
    snapshot(settings, started) {
      // Capture a pure commit function before scheduling a React state update.
      // It must not consult mutable pending entries when React replays it.
      if (pending.length) {
        const next = {...settings, appearance: preview()};
        return () => next;
      }
      if (started !== revision) return previous => ({...settings, appearance: previous.appearance});
      const next = {...settings, appearance: normalizeAppearance(settings.appearance)};
      confirmed = next.appearance;
      return () => next;
    },
  };
}
