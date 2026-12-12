// Production storage component/preload with actual DiskGuard and synthetic-only data.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {buildQaRenderer, createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifyDiskUsage({visuals=false}={}){
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-disk-usage-rendered-'
 );
 const report={output,passed:false,scope:'Production-built DiskSpaceSettings and production preload; actual DiskGuard with synthetic filesystem delay/errors and temporary data. Full renderer build separately. No production main, accounts, network, cleanup or installation.',checks:{},errors:[],screens:[]};
 let app,page;
 const capture=async name=>{
  const item={name,text:await page.locator('.disk-space-row').innerText()};
  if(visuals){item.file=path.join(output,name+'.png');await page.screenshot({path:item.file,animations:'disabled'});}
  report.screens.push(item);
 };
 try{
  const appRenderer = path.join(scratch, 'app-renderer');
  const renderer = path.join(scratch, 'renderer');
  const started = performance.now();
  await buildQaRenderer(root, appRenderer);
  report.build = {
   productionRenderer: true,
   elapsedMs: performance.now() - started,
   indexSha256: createHash('sha256')
     .update(await readFile(path.join(appRenderer, 'index.html'))).digest('hex'),
  };
  const normalize=file=>file.replaceAll('\\','/');
  const entry=`import React from'react';import{createRoot}from'react-dom/client';import DiskSpaceSettings from ${JSON.stringify(normalize(path.join(root,'src/DiskSpaceSettings.jsx')))};${['theme.css','styles.css','mobile.css','refresh.css','shell-redesign.css','views-redesign.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')}createRoot(document.getElementById('root')).render(React.createElement(DiskSpaceSettings));`;
  await build({
   root,
   configFile: false,
   logLevel: 'error',
   plugins: [{
    name: 'disk-usage-qa-entry',
    resolveId: id => id === 'qa-disk-entry' ? '\0' + id : undefined,
    load: id => id === '\0qa-disk-entry' ? entry : undefined,
   }],
   build: {
    outDir: renderer,
    rollupOptions: {
     input: 'qa-disk-entry',
     output: {format: 'iife', entryFileNames: 'entry.js', assetFileNames: '[name][extname]'},
    },
   },
  });
  await writeFile(path.join(renderer, 'index.html'),
   '<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8">' +
   '<link rel="stylesheet" href="style.css"></head><body>' +
   '<main class="settings-panel" style="padding:24px"><div id="root"></div></main>' +
   '<script src="entry.js"></script></body></html>'
  );
  const profile = path.join(scratch, 'profile');
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  const backend = pathToFileURL(path.join(root, 'scripts/qa-disk-usage-backend.mjs')).href;
  await writeFile(launcher,`const {app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
 const {diskUsageBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = await diskUsageBackend(${JSON.stringify(scratch)});
 session.defaultSession.webRequest.onBeforeRequest((request, done) => {
  done({cancel: /^https?:/.test(request.url)});
 });
 session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
 const win = new BrowserWindow({
  show: false,
  width: 1000,
  height: 800,
  webPreferences: {
   preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
   contextIsolation: true,
   nodeIntegration: false,
   sandbox: true,
   backgroundThrottling: false,
  },
 });
 win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
 ipcMain.handle('studio:invoke', (event, method, payload) => {
  if (event.sender !== win.webContents || event.senderFrame?.parent !== null) {
   throw Error('Unexpected fixture sender');
  }
  return qa.invoke(method, payload);
 });
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => {
 console.error(error);
 app.exit(1);
});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await _electron.launch({args:[launcher],cwd:root,env,timeout:20000});
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  const measure=page.getByRole('button',{name:'Show what uses space',exact:true});
  const until=async check=>{const end=Date.now()+7000;while(!await check()){assert.ok(Date.now()<end,'storage observation deadline');await page.waitForTimeout(20);}};
  const settle=()=>until(()=>measure.isEnabled());
  const rows=()=>page.locator('.disk-space-folders li').allTextContents();
  const notice=()=>page.getByText('Some folders could not be fully measured because of scan limits or read errors. Sizes may be low.',{exact:true});
  await measure.waitFor();await page.getByText(/10.0 GB free/).waitFor();
  await app.evaluate(()=>qa.hold());await measure.click();await until(()=>app.evaluate(()=>qa.waiting()));
  assert.equal(await page.locator('.settings-row-actions button:disabled').count(),3);report.checks.pendingDisablesActions=true;
  await app.evaluate(()=>qa.release());await settle();
  let visible=await rows(),receipts=await app.evaluate(()=>qa.receipts);
  assert.equal(receipts[0].usage.complete,false);assert.equal(receipts[0].lateCalls,0);assert.ok(visible.some(text=>/Images and attachments.*Partial: [24] KB/.test(text)));assert.ok(visible.some(text=>/Temporary files.*Not measured/.test(text)));assert.equal(await notice().count(),1);
  report.checks.partialSizesAreQualified=true;await capture('partial');
  await app.evaluate(()=>qa.setMode('healthy'));await measure.click();await settle();visible=await rows();
  assert.ok(visible.some(text=>/Images and attachments.*6 KB/.test(text)));assert.ok(visible.some(text=>/Temporary files.*8 KB/.test(text)));assert.ok(visible.every(text=>!/Partial:|Not measured/.test(text)));assert.equal(await notice().count(),0);
  report.checks.explicitRemeasurementRecovers=true;await capture('recovered');
  await app.evaluate(()=>qa.setMode('error'));await measure.click();await settle();visible=await rows();
  assert.ok(visible.some(text=>/Images and attachments.*Not measured/.test(text)));assert.ok(visible.some(text=>/Chat memory and search.*1 KB/.test(text)));assert.equal(await notice().count(),1);assert.equal(await page.getByRole('alert').count(),0);
  report.checks.unreadableGroupRemainsVisible=true;await capture('unreadable');
  await app.evaluate(()=>qa.setMode('empty'));await measure.click();await settle();assert.deepEqual(await rows(),[]);assert.equal(await notice().count(),0);
  report.checks.completeEmptyGroupsStayHidden=true;await capture('empty');
  report.receipts=await app.evaluate(()=>qa.receipts);report.calls=await app.evaluate(()=>qa.calls);
  assert.deepEqual(report.calls,['disk.status','disk.usage','disk.usage','disk.usage','disk.usage']);assert.deepEqual(report.errors,[]);
  report.passed=true;
 }catch(error){report.error=error.stack||String(error);}
 finally {
  if (app) {
   try {
    await app.close();
   } catch (error) {
    report.passed = false;
    report.closeError = error.message;
   }
  }
  await finish(report);
 }
 return report;
}
