import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createNotificationTidy, clearNotificationsCommand } from '../desktop/notification-tidy.mjs';

function harness({ enabled = true, attended = true, fail = false, holdClear = false } = {}) {
  const state = { attended, clears: 0, warnings: 0, timers: [], resolvers: [] };
  const tidy = createNotificationTidy({
    enabled,
    attended: () => state.attended,
    clear: async () => {
      state.clears++;
      if (holdClear) await new Promise(resolve => { state.resolvers.push(resolve); });
      if (fail) throw Error('PowerShell unavailable');
    },
    setTimer: (fn, ms) => { const timer = { fn, ms, cancelled: false }; state.timers.push(timer); return timer; },
    cancelTimer: timer => { if (timer) timer.cancelled = true; },
    warn: () => { state.warnings++; },
  });
  const fire = async () => { for (const timer of state.timers.splice(0)) if (!timer.cancelled) await timer.fn(); };
  return { tidy, state, fire };
}

test('startup clears stale entries even before the window is focused or shown', async () => {
  const { tidy, state } = harness({ attended: false });
  assert.equal(tidy.pending, true);
  await tidy.startup();
  assert.equal(state.clears, 1);
  assert.equal(tidy.pending, false);
  await tidy.attended();
  assert.equal(state.clears, 1, 'focusing later with nothing new must not start PowerShell');
});

test('clears entries left from before this start the first time the owner is in Exomina', async () => {
  const { tidy, state } = harness();
  assert.equal(tidy.pending, true);
  await tidy.attended();
  assert.equal(state.clears, 1);
  await tidy.attended();
  await tidy.attended();
  assert.equal(state.clears, 1, 'focusing again with nothing new must not start PowerShell');
});

test('clears after the banner settles even while the owner is in another window so no taskbar badge lingers', async () => {
  const { tidy, state, fire } = harness({ attended: false });
  await tidy.startup();
  assert.equal(state.clears, 1);
  tidy.shown();
  assert.equal(state.timers.at(-1).ms, 8000);
  await fire();
  assert.equal(state.clears, 2, 'must clear after banner settles even while unfocused');
  assert.equal(tidy.pending, false);
});

test('focusing Exomina while a toast banner is still active clears now and rechecks once the banner settles', async () => {
  const { tidy, state, fire } = harness({ attended: false });
  await tidy.startup();
  assert.equal(state.clears, 1);
  tidy.shown();
  state.attended = true;
  await tidy.attended();
  assert.equal(state.clears, 2, 'focusing clears immediately');
  await fire();
  assert.equal(state.clears, 3, 'settle recheck prevents a banner expiring after focus from leaving a taskbar 1');
  await tidy.attended();
  assert.equal(state.clears, 3, 'subsequent focus does nothing once settled');
});

test('dismissing or closing a notification schedules a prompt clear even while unfocused', async () => {
  const { tidy, state, fire } = harness({ attended: false });
  await tidy.startup();
  assert.equal(state.clears, 1);
  tidy.dismissed();
  assert.equal(state.timers.at(-1).ms, 500);
  await fire();
  assert.equal(state.clears, 2);
});

test('a notification shown or dismissed while a clear is already running triggers a follow-up clear', async () => {
  const { tidy, state, fire } = harness({ attended: false, holdClear: true });
  const first = tidy.startup();
  await Promise.resolve();
  assert.equal(state.clears, 1);
  tidy.dismissed();
  // Even if the settle timer fires while the first clear is still in flight, a follow-up clear runs when it finishes.
  const fired = fire();
  assert.equal(state.clears, 1);
  state.resolvers.shift()();
  await first;
  await fired;
  await Promise.resolve();
  assert.equal(state.clears, 2);
  state.resolvers.shift()();
  await Promise.resolve();
  assert.equal(tidy.pending, false);
});

test('a notification shown while the owner is in Exomina is cleared after its banner settles', async () => {
  const { tidy, state, fire } = harness();
  await tidy.attended();
  assert.equal(state.clears, 1);
  tidy.shown();
  assert.equal(state.timers.at(-1).ms, 8000);
  await fire();
  assert.equal(state.clears, 2);
});

test('several notifications in a row lead to one clear', async () => {
  const { tidy, state, fire } = harness();
  await tidy.attended();
  tidy.shown(); tidy.shown(); tidy.shown();
  await fire();
  assert.equal(state.clears, 2);
});

test('a failed clear is reported once and not retried until a new notification', async () => {
  const { tidy, state } = harness({ fail: true });
  await tidy.attended();
  await tidy.attended();
  assert.deepEqual([state.clears, state.warnings], [1, 1]);
  tidy.shown();
  await tidy.attended();
  assert.equal(state.clears, 2);
});

test('does nothing off Windows', async () => {
  const { tidy, state, fire } = harness({ enabled: false });
  await tidy.startup();
  tidy.shown();
  tidy.dismissed();
  await tidy.attended();
  await fire();
  assert.equal(state.clears, 0);
  assert.equal(state.timers.length, 0);
});

test('the clear command suppresses Action Center storage, clears badges and toast history only for the given app ID, and rejects invalid IDs', () => {
  const { file, args } = clearNotificationsCommand('local.exomina.desktop');
  assert.equal(file, 'powershell.exe');
  const script = args.at(-1);
  assert.match(script, /\$id = 'local\.exomina\.desktop';/);
  assert.match(script, /ShowInActionCenter/);
  assert.match(script, /BadgeUpdateManager\]::CreateBadgeUpdaterForApplication\(\$id\)\.Clear\(\)/);
  assert.match(script, /ToastNotificationManager\]::History\.Clear\(\$id\)$/);
  for (const bad of ['', "local.exomina.desktop'); Remove-Item C:\\x; ('", 'a b', 'x;y', '.leading', 42, undefined]) {
    assert.throws(() => clearNotificationsCommand(bad), /valid Windows app ID/);
  }
});

test('Exomina wires startup, every notification, dismissal, window focus and overlay reset to the tidy using its own app ID', async () => {
  const source = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const created = source.match(/new Notification\(/g)?.length || 0;
  const reported = source.match(/notificationTidy\.shown\(\)/g)?.length || 0;
  assert.ok(created >= 3);
  assert.equal(reported, created, 'each shown notification must tell the tidy that something may be waiting');
  assert.match(source, /notificationTidy\.startup\(\)/);
  assert.match(source, /notificationTidy\.dismissed\(\)/);
  assert.match(source, /setOverlayIcon\(null,\s*''\)/);
  assert.match(source, /window\.on\('focus',\(\)=>\{notificationTidy\.attended\(\);\}\)/);
  assert.match(source, /did-finish-load',\(\)=>\{notificationTidy\.startup\(\);\}/);
  assert.match(source, /app\.setAppUserModelId\(windowsAppId\)/);
  assert.match(source, /clearNotificationsCommand\(windowsAppId\)/);
  assert.match(source, /execFile\(file,args,\{windowsHide:true,/);
});
