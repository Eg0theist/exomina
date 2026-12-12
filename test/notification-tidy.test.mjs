import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createNotificationTidy, clearNotificationsCommand } from '../desktop/notification-tidy.mjs';

function harness({ enabled = true, attended = true, fail = false } = {}) {
  const state = { attended, clears: 0, warnings: 0, timers: [] };
  const tidy = createNotificationTidy({
    enabled,
    attended: () => state.attended,
    clear: async () => { state.clears++; if (fail) throw Error('PowerShell unavailable'); },
    setTimer: (fn, ms) => { const timer = { fn, ms, cancelled: false }; state.timers.push(timer); return timer; },
    cancelTimer: timer => { if (timer) timer.cancelled = true; },
    warn: () => { state.warnings++; },
  });
  const fire = async () => { for (const timer of state.timers.splice(0)) if (!timer.cancelled) await timer.fn(); };
  return { tidy, state, fire };
}

test('clears entries left from before this start the first time the owner is in Exomina', async () => {
  const { tidy, state } = harness();
  assert.equal(tidy.pending, true);
  await tidy.attended();
  assert.equal(state.clears, 1);
  await tidy.attended();
  await tidy.attended();
  assert.equal(state.clears, 1, 'focusing again with nothing new must not start PowerShell');
});

test('waits while the owner is away, then clears when Exomina comes to the front', async () => {
  const { tidy, state, fire } = harness({ attended: false });
  await tidy.attended();
  tidy.shown();
  await fire();
  assert.equal(state.clears, 0, 'a notification the owner has not seen stays listed');
  state.attended = true;
  await tidy.attended();
  assert.equal(state.clears, 1);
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
  tidy.shown();
  await tidy.attended();
  await fire();
  assert.equal(state.clears, 0);
  assert.equal(state.timers.length, 0);
});

test('the clear command targets only the given app ID and rejects anything that is not one', () => {
  const { file, args } = clearNotificationsCommand('local.exomina.desktop');
  assert.equal(file, 'powershell.exe');
  assert.match(args.at(-1), /::History\.Clear\('local\.exomina\.desktop'\)$/);
  for (const bad of ['', "local.exomina.desktop'); Remove-Item C:\\x; ('", 'a b', 'x;y', '.leading', 42, undefined]) {
    assert.throws(() => clearNotificationsCommand(bad), /valid Windows app ID/);
  }
});

test('Exomina wires every notification and the window focus to the tidy, using its own app ID', async () => {
  const source = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const created = source.match(/new Notification\(/g)?.length || 0;
  const reported = source.match(/notificationTidy\.shown\(\)/g)?.length || 0;
  assert.ok(created >= 3);
  assert.equal(reported, created, 'each shown notification must tell the tidy that something may be waiting');
  assert.match(source, /window\.on\('focus',\(\)=>\{notificationTidy\.attended\(\);\}\)/);
  assert.match(source, /did-finish-load',\(\)=>\{notificationTidy\.attended\(\);\}/);
  assert.match(source, /app\.setAppUserModelId\(windowsAppId\)/);
  assert.match(source, /clearNotificationsCommand\(windowsAppId\)/);
  assert.match(source, /execFile\(file,args,\{windowsHide:true,/);
});
