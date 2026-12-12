/** Native visibility stays accurate when detached panels keep Chromium awake. */
export function createWindowVisibility(doc = globalThis.document) {
  let nativeVisible = true;
  const listeners = new Set();
  const isVisible = () => nativeVisible && !doc?.hidden;
  return {
    isVisible,
    setNativeVisible(next) {
      if (next === nativeVisible) {
        return;
      }
      nativeVisible = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(callback) {
      let previous = isVisible();
      const changed = () => {
        const visible = isVisible();
        if (visible !== previous) {
          previous = visible;
          callback(visible);
        }
      };
      listeners.add(changed);
      doc?.addEventListener('visibilitychange', changed);
      return () => {
        listeners.delete(changed);
        doc?.removeEventListener('visibilitychange', changed);
      };
    },
  };
}

export const mainWindowVisibility = createWindowVisibility();

/** Marks the document while the Exomina window is not the active window, so the chat's
 * decorative "working" pulses can rest (see window-activity.css). Theme films and scene
 * displays are unaffected. Returns a function that stops tracking. */
export function trackWindowActivity(target = globalThis.window, root = globalThis.document?.documentElement) {
  if (!target?.addEventListener || !root?.dataset) return () => {};
  const set = active => { if (active) delete root.dataset.windowInactive; else root.dataset.windowInactive = ''; };
  const focus = () => set(true), blur = () => set(false);
  target.addEventListener('focus', focus);
  target.addEventListener('blur', blur);
  set(root.ownerDocument?.hasFocus?.() !== false);
  return () => { target.removeEventListener('focus', focus); target.removeEventListener('blur', blur); delete root.dataset.windowInactive; };
}
