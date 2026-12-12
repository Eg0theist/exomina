// Existing hidden-window QA pattern, production-built App/preload; no production main/accounts.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {
 createRenderedQaOutput, finishRenderedQaRecovery, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyMcpSession({onVisual}={}){
 const run = await createRenderedQaOutput('exomina-mcp-session-');
 const {output, scratch} = run;
 const renderer = path.join(scratch, 'renderer');
 const profile = path.join(scratch, 'profile');
 const backend = pathToFileURL(path.join(root, 'scripts/qa-mcp-session-backend.mjs')).href;
 const report = {
  output,
  passed: false,
  scope: 'Production-built App/preload, production Store + ExternalMcpTools with two finite ' +
   'stdio fixtures; hidden synthetic IPC/profile, outbound HTTP denied. No production-main ' +
   'wiring, accounts, provider requests, installed build or live service.',
  checks: {},
  screens: [],
  errors: [],
 };
 let app, child, page, timer;
 const capture=async name=>{const pixels=await page.screenshot({type:'jpeg',quality:60}),frame=await app.evaluate(({nativeImage},base64)=>{const image=nativeImage.createFromBuffer(Buffer.from(base64,'base64'));return {size:image.getSize(),base64:image.resize({width:1100}).toJPEG(60).toString('base64')};},pixels.toString('base64'));const bytes=Buffer.from(frame.base64,'base64'),file=path.join(output,name+'.jpg');assert.ok(bytes.length>1000);await writeFile(file,bytes);report.screens.push({name,file,size:frame.size,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});if(onVisual)await onVisual({name,base64:frame.base64});};
 try{
  const start = performance.now(), warnings = [];
  await build({
   root,
   logLevel: 'warn',
   customLogger: {
    hasWarned: false,
    info() {},
    warn: message => warnings.push(String(message)),
    warnOnce: message => warnings.push(String(message)),
    error: console.error,
    clearScreen() {},
    hasErrorLogged() {
     return false;
    }
   },
   build: {outDir: renderer, emptyOutDir: false}
  });
  report.build = {
   elapsedMs: performance.now() - start,
   indexSha256: createHash('sha256')
    .update(await readFile(path.join(renderer, 'index.html'))).digest('hex'),
   warnings
  };
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher, `${QA_HEADLESS_LAUNCHER_GUARD}
const {app, BrowserWindow, ipcMain, session} = require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
app.setPath('sessionData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
 session.defaultSession.webRequest.onBeforeRequest((req, done) => {
  done({cancel: /^https?:/.test(req.url)});
 });
 session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
 const win = new BrowserWindow({
  show: false,
  width: 1360,
  height: 1000,
  webPreferences: {
   preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
   contextIsolation: true,
   nodeIntegration: false,
   sandbox: true,
   backgroundThrottling: false
  }
 });
 win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
 const {mcpSessionBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = await mcpSessionBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  nodeExecutable: ${JSON.stringify(process.execPath)},
  emit: value => {
   if (!win.isDestroyed()) {
    win.webContents.send('studio:event', value);
   }
  }
 });
 ipcMain.handle('studio:invoke', (event, method, payload) => {
  if (event.sender !== win.webContents || event.senderFrame?.parent !== null) {
   throw Error('Unexpected synthetic sender');
  }
  return qa.invoke(method, payload);
 });
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => {
 console.error(error);
 app.exit(1);
});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app = await electron.launch({args: [launcher], cwd: root, env, timeout: 15000});
  child = app.process();
  timer = setTimeout(() => { killQaProcessTree(child); }, 40000);
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.getByRole('button', {name: 'Exomina home', exact: true}).waitFor();
  await page.getByRole('button', {name: 'Tools', exact: true}).click();
  const connectedTools = page.getByRole('heading', {name: 'Connected tools', exact: true});
  await page.locator('details.tools-section').filter({has: connectedTools})
   .locator(':scope > summary').click();
  await page.setViewportSize({width: 1280, height: 1000});
  const target=page.locator('.extension-row').filter({has:page.getByText('Finite session target',{exact:true})}),healthy=page.locator('.extension-row').filter({has:page.getByText('Healthy session control',{exact:true})});await target.getByText('1 tool',{exact:true}).waitFor();await healthy.getByText('1 tool',{exact:true}).waitFor();await target.scrollIntoViewIfNeeded();await capture('connected');report.checks.initialConnected=true;
  const before=await app.evaluate(()=>qa.snapshot());await app.evaluate(()=>qa.endTarget());await target.getByText('Not running',{exact:true}).waitFor();await target.getByText('MCP session ended. Reconnect it in Settings. Inspect the target before retrying an interrupted action.',{exact:true}).waitFor();await healthy.getByText('1 tool',{exact:true}).waitFor();report.checks.terminalEventUpdatesExistingUi=true;
  const after=await app.evaluate(()=>qa.snapshot());assert.equal(after.names.length,1);assert.equal(after.events.length,before.events.length+1);assert.equal(after.approvals.length,before.approvals.length);assert.equal(after.status.find(s=>s.id==='ended').connected,false);report.checks.noReplayOrNewApproval=true;
  assert.equal((await app.evaluate(()=>qa.callHealthy())).content[0].text,'healthy-exact-result');report.checks.healthySiblingWorks=true;await target.scrollIntoViewIfNeeded();await capture('disconnected');
  report.state=await app.evaluate(()=>qa.snapshot());assert.ok(!report.state.calls.some(method=>/^chat.send|provider\.|remoteMcp\./.test(method)));assert.deepEqual(report.errors,[]);report.checks.noRendererErrorOrLiveDispatch=true;report.passed=true;
 }catch(error){report.failure=String(error.stack||error);if(page){report.text=await page.locator('body').innerText().catch(()=>null);await capture('failure').catch(()=>{});}}
 finally {
  clearTimeout(timer);
  await finishRenderedQaRecovery(run, report, {app, child, closeTimeoutMs: 8000});
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await qualifyMcpSession({onVisual:process.env.EXOMINA_QA_VISUALS==='1'?value=>console.log('QA_VISUAL '+value.base64):undefined});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;}
