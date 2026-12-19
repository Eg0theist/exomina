// Windows keeps an app's notifications in its notification center until they are opened or
// cleared, and the taskbar shows how many are waiting as a number on Exomina's icon.
// Exomina suppresses Action Center storage for its own app ID, clears any Windows taskbar badge
// and notification history unconditionally on startup, clears again once a toast banner settles
// (even while Exomina is in the background) or is dismissed, and rechecks after focus if a
// banner was still active. It only ever touches Exomina's own app ID.

const APP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** PowerShell command that suppresses Action Center retention and clears badges + toast history for one app ID. */
export function clearNotificationsCommand(appId) {
  if (typeof appId !== 'string' || !APP_ID.test(appId)) throw Error('Exomina needs a valid Windows app ID to clear notifications.');
  const script = `$id = '${appId}'; `
    + "try { $reg = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\' + $id; "
    + "if (-not (Test-Path -LiteralPath $reg)) { New-Item -Path $reg -Force | Out-Null }; "
    + "New-ItemProperty -Path $reg -Name 'ShowInActionCenter' -Value 0 -PropertyType DWord -Force | Out-Null } catch {}; "
    + 'try { [void][Windows.UI.Notifications.BadgeUpdateManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; '
    + '[Windows.UI.Notifications.BadgeUpdateManager]::CreateBadgeUpdaterForApplication($id).Clear() } catch {}; '
    + '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; '
    + '[Windows.UI.Notifications.ToastNotificationManager]::History.Clear($id)';
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script] };
}

/**
 * Decides when to clear Windows notification history and taskbar badges for Exomina.
 * Startup and settled/dismissed banners clear unconditionally so the taskbar icon never keeps
 * a stale count badge even while the owner is working in another window. Focusing Exomina
 * while nothing is pending costs nothing.
 */
export function createNotificationTidy({
  enabled = true,
  attended,
  clear,
  settleMs = 8000,
  dismissSettleMs = 500,
  setTimer = setTimeout,
  cancelTimer = clearTimeout,
  warn = () => {},
}) {
  // Entries from before this start (for example from before an update restart) may still be listed.
  let pending = true;
  let running = null;
  let timer = null;
  let recheckOnSettle = false;
  let rerunForced = false;

  const runClear = (force = false) => {
    if (!enabled || !pending) return running;
    if (running) {
      if (force) rerunForced = true;
      return running;
    }
    if (!force && !attended()) return running;
    pending = false;
    rerunForced = false;
    // A failed clear is not retried in a loop until a new notification or dismissal arrives.
    running = Promise.resolve().then(clear).catch(error => { warn(error); }).finally(() => {
      running = null;
      if (rerunForced && pending && !timer) {
        rerunForced = false;
        runClear(true);
      }
    });
    return running;
  };

  const armTimer = (ms, { keepRecheck = false } = {}) => {
    if (!enabled) return;
    cancelTimer(timer);
    if (!keepRecheck) recheckOnSettle = false;
    timer = setTimer(() => {
      timer = null;
      if (recheckOnSettle) {
        recheckOnSettle = false;
        pending = true;
      }
      runClear(true);
    }, ms);
    timer?.unref?.();
  };

  return {
    /** Clear stale notifications/badges from earlier runs unconditionally on app startup. */
    startup() {
      return runClear(true);
    },
    /** A notification was just shown. Clear after the banner finishes even if Exomina stays in the background. */
    shown() {
      pending = true;
      armTimer(settleMs);
    },
    /** A notification was closed, clicked, or programmatically dismissed. Clear promptly. */
    dismissed() {
      pending = true;
      armTimer(dismissSettleMs);
    },
    /** The owner brought Exomina to the front. If a banner is still settling, also recheck once it settles. */
    attended() {
      if (!enabled || !attended()) return running;
      if (timer) recheckOnSettle = true;
      return runClear(false);
    },
    get pending() { return pending; },
  };
}
