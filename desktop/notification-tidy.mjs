// Windows keeps Exomina's notifications in its notification center until they are opened or
// cleared, and the taskbar shows how many are waiting as a number on Exomina's icon. Once the
// owner is looking at Exomina, those notifications have done their job, so Exomina clears its
// own entries and the number goes away.
//
// Electron can only close notifications created by the current run, and it stops tracking them
// when a banner times out or the app restarts for an update. The clear therefore goes through
// Windows' notification history for Exomina's app ID, which covers entries from earlier runs too.
// It only ever touches Exomina's own app ID.

const APP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** PowerShell command that removes every notification-center entry of one app ID. */
export function clearNotificationsCommand(appId) {
  if (typeof appId !== 'string' || !APP_ID.test(appId)) throw Error('Exomina needs a valid Windows app ID to clear notifications.');
  const script = "[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; "
    + `[Windows.UI.Notifications.ToastNotificationManager]::History.Clear('${appId}')`;
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script] };
}

/**
 * Decides when to clear. `attended` says whether the owner is looking at Exomina right now;
 * `clear` performs the clear. Clears run only when something may be waiting, so focusing the
 * window repeatedly costs nothing.
 */
export function createNotificationTidy({ enabled = true, attended, clear, settleMs = 8000, setTimer = setTimeout, cancelTimer = clearTimeout, warn = () => {} }) {
  // Entries from before this start, for example from just before an update restart, may still be listed.
  let pending = true;
  let running = null;
  let timer = null;
  const tidy = () => {
    if (!enabled || !pending || running || !attended()) return running;
    pending = false;
    // A failed clear is not retried until a new notification arrives, so a broken PowerShell cannot cause a loop.
    running = Promise.resolve().then(clear).catch(error => { warn(error); }).finally(() => { running = null; });
    return running;
  };
  return {
    /** A notification was just shown. When the owner is already in Exomina no focus change follows, so tidy once the banner has been seen. */
    shown() {
      pending = true;
      if (!enabled) return;
      cancelTimer(timer);
      timer = setTimer(() => { timer = null; tidy(); }, settleMs);
      timer?.unref?.();
    },
    /** The owner brought Exomina to the front. */
    attended: tidy,
    get pending() { return pending; },
  };
}
