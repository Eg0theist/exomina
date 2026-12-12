import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crashCheckpoint, journalCrashFixture } from './support/journal-crash-fixture.mjs';

const childScript = fileURLToPath(new URL('./fixtures/workflow-crash-child.mjs',import.meta.url));

test('real process termination after remote acceptance recovers unknown without a second external effect',{timeout:20000},async t => {
  const { dir, launch } = await journalCrashFixture(t, 'exomina-workflow-crash-');
  const sender = launch(childScript, ['dispatch', dir]);
  const accepted = await crashCheckpoint(sender, 'phase', 'accepted');
  const before = JSON.parse(await readFile(path.join(dir,'state.json'),'utf8'));
  assert.equal(before.workflowRuns[0].id,accepted.runId);
  assert.equal(before.workflowRuns[0].delivery.status,'sending');
  assert.equal(sender.child.kill('SIGKILL'), true);
  const termination = await sender.closed;
  assert.ifError(termination.error);
  assert.ok(termination.signal || termination.code !== 0);
  const recovery = launch(childScript, ['recover', dir]);
  const recovered = await crashCheckpoint(recovery, 'phase', 'recovered');
  const recoveredExit = await recovery.closed;
  assert.ifError(recoveredExit.error);
  assert.equal(recoveredExit.code, 0, recoveredExit.stderr);
  assert.equal(recovered.run.id,accepted.runId); assert.equal(recovered.run.delivery.status,'unknown');
  assert.equal(recovered.run.artifact.text,'Synthetic crash report: €42, customer A.');
  assert.equal(recovered.run.delivery.attempts[0].parts[0].status,'dispatching');
  assert.equal(recovered.run.delivery.attempts[0].contract.automaticReplay,false);
  assert.match(recovered.retryError,/Reconcile/);
  const effects = (await readFile(path.join(dir,'synthetic-recipient.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(effects.length,1); assert.equal(effects[0].recipient,'synthetic-customer-a');
  assert.equal(effects[0].text,recovered.run.artifact.text);
  const after = JSON.parse(await readFile(path.join(dir,'state.json'),'utf8'));
  assert.equal(after.workflowRuns[0].delivery.status,'unknown');
});
