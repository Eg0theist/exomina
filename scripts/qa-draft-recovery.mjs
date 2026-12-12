// Production Vite App/preload, finite hidden processes and synthetic profile only.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {DRAFT_CASES} from '../test/support/draft-recovery-cases.mjs';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyDraftRecovery({baseline=false,onVisual}={}){
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-draft-recovery-');
 const report={output,baseline,passed:false,scope:'Real production-built App and preload; synthetic IPC backend and profile, no production-main/owner accounts/model/installation.',checks:{},screens:[],errors:[],recoveries:[],processCalls:[]};
 let app,page,timer;
 const close = async (expectedDraftError = null) => {
  if (!app) {
   return;
  }
  try {
   report.processCalls.push(await app.evaluate(() => qa.calls.map(c => c.method)));
   await app.evaluate(async (_electron, expectedDraftError) => {
    try {
     await qa.close();
    } catch (error) {
     if (!expectedDraftError || error.code !== expectedDraftError) {
      throw error;
     }
     // The scenario has already asserted this failed draft request.
     await qa.store.queue;
    }
   }, expectedDraftError);
  } finally {
   await app.close().finally(() => clearTimeout(timer));
   app = null;
  }
 };
 const capture=async name=>{const bytes=await page.screenshot({type:'jpeg',quality:55});const file=path.join(output,name+'.jpg');await writeFile(file,bytes);report.screens.push({name,file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),size:await page.evaluate(()=>({width:innerWidth,height:innerHeight}))});if(onVisual)await onVisual({name,base64:bytes.toString('base64')});};
 try{
  const start = performance.now();
  const warnings = [];
  const renderer = path.join(scratch, 'renderer');
  const result = await build({
   root,
   configLoader: 'native',
   cacheDir: path.join(scratch, 'vite-cache'),
   logLevel: 'warn',
   customLogger: {
    hasWarned: false,
    info() {},
    warn(message) { warnings.push(String(message)); },
    warnOnce(message) { warnings.push(String(message)); },
    error(message) { console.error(message); },
    clearScreen() {},
    hasErrorLogged() { return false; },
   },
   build: { outDir: renderer, emptyOutDir: false },
  });
  report.build={elapsedMs:performance.now()-start,warnings,files:[result].flat().flatMap(r=>r.output).map(p=>{const b=p.type==='chunk'?Buffer.from(p.code):Buffer.from(p.source);return {path:p.fileName,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')};})};
  const profile = path.join(scratch, 'profile');
  const data = path.join(scratch, 'data');
  const backend = pathToFileURL(path.join(root, 'scripts/qa-draft-recovery-backend.mjs')).href;
  const launch=async resume=>{
   const launcher = path.join(scratch, resume ? 'resume.cjs' : 'start.cjs');
   await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}
const {app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.setPath('sessionData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.on('window-all-closed',()=>{});
app.whenReady().then(async () => {
 session.defaultSession.webRequest.onBeforeRequest((request, done) => {
  done({cancel: /^https?:/.test(request.url)});
 });
 session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
 const win = new BrowserWindow({
  show: false,
  width: 1360,
  height: 900,
  webPreferences: {
   preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
   contextIsolation: true,
   nodeIntegration: false,
   sandbox: true,
   backgroundThrottling: false,
  },
 });
 win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
 const {draftRecoveryBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = await draftRecoveryBackend({
  window: win,
  profile: ${JSON.stringify(data)},
  emit: value => win.webContents.send('studio:event', value),
  resume: ${resume},
  baseline: ${baseline},
 });
 ipcMain.handle('studio:invoke', (event, method, payload) => {
  if (!qa.accepts(event)) {
   throw Error('Unexpected synthetic sender');
  }
  return qa.invoke(method, payload);
 });
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => {
 console.error(error);
 app.exit(1);
});`);
   const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const k of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(k))delete env[k];
   app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});timer=setTimeout(()=>killQaProcessTree(app?.process()),90000);page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',e=>report.errors.push(e.message));await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1360,900));
  };
  const open=async id=>{await page.locator('[data-chat-id="'+id+'"] .chat-open').click();await page.getByLabel('Message',{exact:true}).waitFor();};
  const input=()=>page.getByLabel('Message',{exact:true});
 const draftToggle=checked=>page.getByRole('checkbox',{name:'Keep text drafts on this device',exact:true,checked}).and(page.locator(':enabled'));
  await launch(false);
  if(!baseline){
   await page.getByRole('button',{name:'Settings',exact:true}).click();
   await draftToggle(true).waitFor();
   report.checks.defaultEnabledInSettings=true;
   await capture('settings-default-on');
   await page.getByRole('button',{name:'Exomina home',exact:true}).click();
   await input().waitFor();
   await input().fill('Unsent new chat message before restart');
   await page.getByRole('status').filter({hasText:'Draft text saved on this device.'}).waitFor({state:'attached'});
  }
  for(const c of DRAFT_CASES){await open(c.id);await input().fill(c.text);if(!baseline)await page.getByRole('status').filter({hasText:'Draft text saved on this device.'}).waitFor({state:'attached'});}
  await open(DRAFT_CASES[0].id);assert.equal(await input().inputValue(),DRAFT_CASES[0].text);report.checks.inSessionNavigationPreservesText=true;
  await close();await launch(true);
  if(!baseline){
   await input().waitFor();
   await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message"]')?.value==='Unsent new chat message before restart');
   report.checks.newChatDraftRestoredAfterRestart=true;
   await input().fill('');
   await page.getByRole('status').filter({hasText:'Saved draft cleared.'}).waitFor({state:'attached'});
  }
  for(const c of DRAFT_CASES){await open(c.id);if(!baseline)await page.waitForFunction(expected=>document.querySelector('textarea[aria-label="Message"]')?.value===expected,c.text);const after=await input().inputValue();report.recoveries.push({id:c.id,expected:c.text,actual:after,exact:after===c.text,automaticInsertion:after!==''});}
  await capture(baseline?'baseline-after-restart':'restored-wide');
  if(!baseline){
   await input().fill('Newest text before Send');await page.getByRole('status').filter({hasText:'Draft text saved on this device.'}).waitFor({state:'attached'});await page.getByRole('button',{name:'Send message',exact:true}).click();await page.getByRole('status').filter({hasText:'Saved draft cleared.'}).waitFor({state:'attached'});assert.equal(await input().inputValue(),'');report.checks.sendDoesNotWaitForRecoveryOrRestoreText=true;
   await close();await launch(true);
   await open(DRAFT_CASES[2].id);assert.equal(await input().inputValue(),'');assert.equal(await page.getByRole('button',{name:'Restore saved draft text',exact:true}).count(),0);report.checks.acknowledgedClearSurvivesAnotherRestart=true;
   await open(DRAFT_CASES[1].id);await page.waitForFunction(expected=>document.querySelector('textarea[aria-label="Message"]')?.value===expected,DRAFT_CASES[1].text);
   await input().fill('Newer local text is kept');
   await page.getByRole('status').filter({hasText:'Draft text saved on this device.'}).waitFor({state:'attached'});
   await app.evaluate(async (_electron, id) => {
    const cur = await qa.drafts.load({conversationId: id});
    await qa.drafts.save({conversationId: id, text: 'Other window saved text', epoch: cur.epoch, revision: cur.revision});
    qa.drafts.changed();
   }, DRAFT_CASES[1].id);
   await page.getByRole('button',{name:'Restore saved draft text',exact:true}).waitFor();
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(780,850));
   await page.getByText('Review saved draft text',{exact:true}).click();await capture('review-compact');
   report.checks.compactGeometry=await page.evaluate(()=>innerWidth>=760&&innerWidth<=800&&document.documentElement.scrollWidth<=innerWidth);assert.equal(report.checks.compactGeometry,true);
   assert.equal(await page.getByRole('button',{name:'Restore saved draft text',exact:true}).isDisabled(),true);report.checks.newerInputCannotBeOverwritten=true;
   await app.evaluate(() => {
    const write = qa.drafts.write;
    qa.drafts.write = async (_file, _text, receipt) => {
     qa.drafts.write = write;
     receipt.notPublished();
     throw Error('Synthetic draft persistence failure before publication.');
    };
   });
   await page.getByRole('button',{name:'Dismiss saved draft',exact:true}).click();await page.getByRole('alert').filter({hasText:'Draft text was not saved.'}).waitFor();assert.equal(await input().inputValue(),'Newer local text is kept');
   const attempts=await app.evaluate(()=>qa.calls.filter(c=>c.method==='drafts.save').length);await page.waitForTimeout(650);assert.equal(await app.evaluate(()=>qa.calls.filter(c=>c.method==='drafts.save').length),attempts);report.checks.failedClearPreservesTextWithoutRetry=true;await capture('failed-clear-compact');
   await page.getByRole('button',{name:'Retry draft recovery',exact:true}).click();await page.getByRole('button',{name:'Dismiss saved draft',exact:true}).click();await page.getByRole('status').filter({hasText:'Draft text saved on this device.'}).waitFor({state:'attached'});assert.equal(await input().inputValue(),'Newer local text is kept');report.checks.explicitRecoveryKeepsNewerInput=true;
   await app.evaluate((_electron, targetId)=>{const load=qa.drafts.load.bind(qa.drafts);qa.drafts.load=async payload=>{if(payload?.conversationId===targetId){qa.drafts.load=load;throw Error('Synthetic initial draft read failure');}return load(payload);};}, DRAFT_CASES[0].id);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1360,900));await page.reload();await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();await open(DRAFT_CASES[0].id);await page.getByRole('alert').filter({hasText:'Synthetic initial draft read failure'}).waitFor();await page.getByRole('button',{name:'Retry draft recovery',exact:true}).click();await page.getByRole('button',{name:'Restore saved draft text',exact:true}).waitFor();assert.equal(await input().inputValue(),'');report.checks.initialReadFailureIsVisibleAndRetryable=true;
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1360,900));
   await page.getByRole('button',{name:'Settings',exact:true}).click();
   await draftToggle(true).waitFor();
   const { oldEpoch, epoch, from } = await app.evaluate(async (_electron, id) => {
    const oldEpoch = qa.drafts.status().epoch;
    await qa.drafts.forget(id);
    qa.preferenceWrites = 0;
    const write = qa.drafts.write;
    qa.drafts.write = (...args) => {
     qa.preferenceWrites++;
     return write(...args);
    };
    return { oldEpoch, epoch: qa.drafts.status().epoch, from: qa.calls.length };
   }, DRAFT_CASES[0].id);
   assert.notEqual(epoch, oldEpoch);
   const draftFile = path.join(data, 'draft-recovery.json');
   const retained = await readFile(draftFile, 'utf8');
   assert.ok(Object.keys(JSON.parse(retained).records).length > 0);
   const settingsState = () => app.evaluate((_electron, from) => ({
    calls: qa.calls.slice(from)
     .filter(({ method }) => method === 'drafts.configure' || method === 'drafts.status'),
    writes: qa.preferenceWrites,
   }), from);
   const conflictAlert = page.getByRole('alert').filter({ hasText: /draft.*changed/i });

   await draftToggle(true).click();
   await conflictAlert.waitFor();
   await draftToggle(true).waitFor();
   const { calls, writes } = await settingsState();
   assert.deepEqual(calls[0], {
    method: 'drafts.configure', payload: { enabled: false, epoch: oldEpoch },
   });
   assert.equal(calls.filter(c => c.method === 'drafts.configure').length, 1);
   assert.equal(writes, 0);
   assert.equal(await readFile(draftFile, 'utf8'), retained);
   report.staleOptOut = {
    configureCallsBeforeSecondClick: 1,
    statusReadsBeforeSecondClick: calls.filter(c => c.method === 'drafts.status').length,
    writesBeforeSecondClick: writes,
    retainedAfterFirstClick: true,
    alert: await conflictAlert.innerText(),
   };
   await capture('settings-conflict');

   await draftToggle(true).click();
   try {
    await draftToggle(false).waitFor();
   } finally {
    const { calls, writes } = await settingsState();
    const configureCalls = calls.filter(c => c.method === 'drafts.configure');
    report.staleOptOut.configureCallsAfterSecondClick = configureCalls.length;
    report.staleOptOut.secondClickUsedFreshEpoch = configureCalls[1]?.payload.epoch === epoch;
    report.staleOptOut.writesAfterSecondClick = writes;
    const disk = JSON.parse(await readFile(draftFile, 'utf8'));
    report.staleOptOut.enabledAfterSecondClick = disk.enabled;
    report.staleOptOut.recordCountAfterSecondClick = Object.keys(disk.records).length;
   }
   const afterSecondClick = await settingsState();
   assert.deepEqual(afterSecondClick.calls, [
    { method: 'drafts.configure', payload: { enabled: false, epoch: oldEpoch } },
    { method: 'drafts.status', payload: {} },
    { method: 'drafts.configure', payload: { enabled: false, epoch } },
   ]);
   assert.equal(afterSecondClick.writes, 1);
   assert.equal(await conflictAlert.count(), 0);
   assert.equal(report.staleOptOut.enabledAfterSecondClick, false);
   assert.equal(report.staleOptOut.recordCountAfterSecondClick, 0);
   report.checks.staleOptOutRecoversInOpenSettings = true;
   await capture('settings-opt-out');
   assert.deepEqual(await app.evaluate(()=>{
    const {available,enabled}=qa.drafts.status();
    return {available,enabled,records:qa.drafts.state.records};
   }),{available:true,enabled:false,records:{}});
   report.checks.explicitOptOutClearsSavedRecords = true;

   await draftToggle(false).click();
   await draftToggle(true).waitFor();
   const staleSave = await app.evaluate(async (_electron, id) => {
    const loaded = await qa.drafts.load({conversationId: id});
    const saved = await qa.drafts.save({
     conversationId: id, text: 'Synthetic draft before uncertain opt-out',
     epoch: loaded.epoch, revision: loaded.revision,
    });
    const write = qa.drafts.write;
    qa.uncertainWrites = 0;
    qa.drafts.write = async (file, text) => {
     qa.uncertainWrites++;
     // Use the actual replacement, then simulate losing its confirmation.
     await write(file, text);
     throw Error('Synthetic loss of draft write confirmation.');
    };
    return {conversationId: id, text: 'Synthetic stale edit',
     epoch: saved.epoch, revision: saved.revision};
   }, DRAFT_CASES[0].id);

   await draftToggle(true).click();
   const uncertainAlert = () => page.getByRole('alert').filter({hasText: /restart Exomina/i});
   await uncertainAlert().waitFor();
   const unavailableToggle = page.getByRole('checkbox', {
    name: 'Keep text drafts on this device', exact: true, checked: false,
   }).and(page.locator(':disabled'));
   await unavailableToggle.waitFor();
   const afterUncertain = await readFile(draftFile, 'utf8');
   const disk = JSON.parse(afterUncertain);
   assert.equal(disk.enabled, false);
   assert.deepEqual(disk.records, {});
   const stale = await app.evaluate(async (_electron, payload) => {
    const reply = await qa.invoke('drafts.save', payload);
    return {error: reply.error?.code, writes: qa.uncertainWrites};
   }, staleSave);
   assert.deepEqual(stale, {error: 'DRAFT_STORAGE_UNAVAILABLE', writes: 1});
   assert.equal(await readFile(draftFile, 'utf8'), afterUncertain);
   report.uncertainOptOut = {
    alert: await uncertainAlert().innerText(), checked: false, disabled: true,
    staleSave: stale.error, writes: stale.writes, persistedDrafts: Object.keys(disk.records).length,
   };
   report.checks.uncertainOptOutStopsWrites = true;
   await capture('settings-uncertain-opt-out');

   await close(stale.error);
   await launch(true);
   await page.getByRole('button', {name: 'Settings', exact: true}).click();
   await draftToggle(false).scrollIntoViewIfNeeded();
   assert.equal(await uncertainAlert().count(), 0);
   assert.equal(await readFile(draftFile, 'utf8'), afterUncertain);
   report.checks.uncertainOptOutReopensOff = true;
   await capture('settings-after-uncertain-reopen');
  }
  report.calls=[...report.processCalls.flat(),...await app.evaluate(()=>qa.calls.map(c=>c.method))];report.checks.noAutomaticSends=report.calls.filter(m=>m==='chat.send').length===(baseline?0:1);assert.equal(report.checks.noAutomaticSends,true);assert.deepEqual(report.errors,[]);report.exact=report.recoveries.filter(r=>r.exact).length;report.total=report.recoveries.length;report.passed=baseline?report.exact===0:report.exact===report.total;
 }catch(error){report.failure=String(error.stack||error);}
 finally {
  try {
   await close();
  } catch (error) {
   report.passed = false;
   report.closeFailure = String(error.stack || error);
   await killQaProcessTree(app?.process());
  }
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const r=await qualifyDraftRecovery({baseline:process.argv.includes('--baseline'),onVisual:process.env.EXOMINA_QA_VISUALS==='1'?v=>console.log('QA_VISUAL '+v.base64):undefined});console.log(JSON.stringify(r));if(!r.passed)process.exitCode=1;}
