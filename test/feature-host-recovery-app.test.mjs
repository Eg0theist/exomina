import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureHostRecovery} from '../scripts/qa-feature-host-recovery.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

async function checkStaticPanelPreview({app, page}) {
  await app.evaluate(({BrowserWindow}) => {
    const invoke = qa.invoke;
    const preview = {
      previewId: 'synthetic-static-panel',
      kind: 'static',
      manifest: {
        id: 'synthetic-static-panel',
        name: 'Synthetic static panel',
        version: '1.0.0',
        description: 'A browser-side panel sanitization fixture.',
      },
      files: [],
      panel: '<p onclick="">Static panel &amp; café</p>'
        + '<script type="application/json">"discard me"</script>'
        + '<a href="https://example.invalid/"><span>Read-only text</span></a>'
        + '<img src="https://example.invalid/blocked.png" alt="Blocked URL">',
    };
    qa.invoke = async (method, payload) => {
      const value = await invoke(method, payload);
      return method === 'features.view'
        ? {...value, previews: [...value.previews, preview]}
        : value;
    };
    BrowserWindow.getAllWindows()[0].webContents.send('studio:event', {type: 'feature.preview'});
  });

  const selector = 'iframe[title="Synthetic static panel preview"]';
  const panel = page.locator(selector);
  const frame = page.frameLocator(selector);
  await frame.getByText('Static panel & café', {exact: true}).waitFor();
  assert.equal(await panel.getAttribute('sandbox'), '');
  assert.equal(await panel.getAttribute('referrerpolicy'), 'no-referrer');
  const source = await panel.getAttribute('srcdoc');
  assert.match(source, /default-src 'none'/);
  assert.doesNotMatch(source, /<script|onclick|example\.invalid/i);
  await frame.getByText('Read-only text', {exact: true}).waitFor();
  return {staticPanel: {passed: true}};
}

test('built App rechecks saved feature controls and restores navigation without unrelated edits',{timeout:90000},async()=>{
  const report=await qualifyFeatureHostRecovery({wholeApp:true,exercise:checkStaticPanelPreview});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.equal(report.actionFeedback.staticPanel.passed,true);
  assert.deepEqual(Object.keys(report.checks),['unavailableScreen','sharedStorage','explicitRecovery','recheckNavigation','healthyControlReopen','recoveredSurfaces']);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.equal(report.checks.recheckNavigation.unrelatedControlWrites,0);
  assert.deepEqual(report.passiveRecovery,{pages:['Unavailable controls','Healthy controls'],recoveryEvents:1,withheld:0,unrelatedControlWrites:0});
  assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-host-recovery-app'});
});

test('withholding only the recovery notification exposes the mounted App navigation gap',{timeout:90000},async()=>{
  const report=await qualifyFeatureHostRecovery({wholeApp:true,suppressRecoveryNotification:true});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,false,JSON.stringify(report));
  assert.equal(report.checks.explicitRecovery?.passed,true,JSON.stringify(report));
  assert.equal(report.checks.recheckNavigation,undefined);
  assert.match(report.error,/Recovery fixture observation timed out/);
  assert.deepEqual(report.passiveRecovery,{pages:['Healthy controls'],recoveryEvents:1,withheld:1,unrelatedControlWrites:0});
  assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-host-recovery-app:negative'});
});
