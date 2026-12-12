// Production-built UpdateSettings/preload with actual Updater and a synthetic install tree.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createPackage} from '@electron/asar';
import assert from 'node:assert/strict';
import {buildQaRenderer, createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifyUpdateSpace({visuals=false}={}){
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-update-space-rendered-'
 );
 const report={output,passed:false,scope:'Production-built UpdateSettings and production preload, actual Updater with temporary packages, synthetic free space and read errors, inert supervisor. No production main, real approval, network, installer, accounts or app restart.',checks:{},errors:[],screens:[]};
 let app,page;
 const capture=async name=>{
  const item={name,text:await page.locator('#settings-updates').innerText()};
  if(visuals){item.file=path.join(output,name+'.png');await page.screenshot({path:item.file,animations:'disabled'});}
  report.screens.push(item);
 };
 try{
  const appRenderer = path.join(scratch, 'app-renderer');
  const renderer = path.join(scratch, 'renderer');
  const index = path.join(renderer, 'index.html');
  const started = performance.now();
  await buildQaRenderer(root, appRenderer);
  report.build = {
   productionRenderer: true,
   elapsedMs: performance.now() - started,
   indexSha256: createHash('sha256')
    .update(await readFile(path.join(appRenderer, 'index.html'))).digest('hex'),
  };
  const normalize=file=>file.replaceAll('\\','/');
  const entry=`import React from'react';import{createRoot}from'react-dom/client';import UpdateSettings from ${JSON.stringify(normalize(path.join(root,'src/UpdateSettings.jsx')))};${['theme.css','styles.css','mobile.css','refresh.css','shell-redesign.css','views-redesign.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')}const Toggle=({label,checked,disabled})=>React.createElement('button',{role:'switch','aria-label':label,'aria-checked':checked,disabled},checked?'On':'Off');createRoot(document.getElementById('root')).render(React.createElement(UpdateSettings,{Toggle}));`;
  await build({
   root,
   configFile: false,
   cacheDir: path.join(scratch, 'vite-cache'),
   logLevel: 'error',
   plugins: [{
    name: 'update-space-qa-entry',
    resolveId: id => id === 'qa-update-space-entry' ? '\0' + id : undefined,
    load: id => id === '\0qa-update-space-entry' ? entry : undefined,
   }],
   build: {
    outDir: renderer,
    rollupOptions: {
     input: 'qa-update-space-entry',
     output: {format: 'iife', entryFileNames: 'entry.js', assetFileNames: '[name][extname]'},
    },
   },
  });
  await writeFile(index,
   '<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8">' +
   '<link rel="stylesheet" href="style.css"></head>' +
   '<body><main class="settings-panel" style="padding:24px"><div id="root"></div></main>' +
   '<script src="entry.js"></script></body></html>'
  );
  // A real archive is essential: Electron virtualizes app.asar filesystem reads.
  // Build only a harmless fixture archive, never an application package/update.
  const archiveInput = path.join(scratch, 'archive-input');
  const archiveFolder = path.join(
   scratch, 'synthetic-install', 'Source', 'release', 'win-unpacked', 'resources'
  );
  await mkdir(archiveInput);await writeFile(path.join(archiveInput,'fixture.txt'),'synthetic archive payload');
  await mkdir(archiveFolder,{recursive:true});await createPackage(archiveInput,path.join(archiveFolder,'app.asar'));
  const profile = path.join(scratch, 'profile');
  const launcher = path.join(scratch, 'launcher.cjs');
  const backend = pathToFileURL(path.join(root, 'scripts/qa-update-space-backend.mjs')).href;
  await mkdir(profile);
  await writeFile(launcher,`const {app, BrowserWindow, ipcMain, session} = require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
app.setPath('sessionData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
 const {updateSpaceBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = await updateSpaceBackend(${JSON.stringify(scratch)});
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 const win=new BrowserWindow({show:false,width:1000,height:900,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(method,payload);});
 await win.loadFile(${JSON.stringify(index)});
}).catch(error => { console.error(error); app.exit(1); });`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await _electron.launch({args:[launcher],cwd:root,env,timeout:20000});page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  report.archiveSizeCheck=await app.evaluate(()=>qa.archiveSizeCheck);
  assert.deepEqual(report.archiveSizeCheck.measured,{bytes:report.archiveSizeCheck.expectedPhysicalBytes,complete:true},'packaged app.asar must contribute its physical archive bytes');report.checks.physicalArchiveIsCounted=true;
  const section=page.locator('#settings-updates'),apply=section.getByRole('button',{name:'Apply update',exact:true});
  const until=async check=>{const end=Date.now()+7000;while(!await check()){assert.ok(Date.now()<end,'update observation deadline');await page.waitForTimeout(20);}};
  const paint=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await section.getByText('Ready to apply',{exact:true}).waitFor();await until(()=>apply.isEnabled());
  const permissions=section.locator('.update-permissions');
  assert.match(await permissions.innerText(),/protected Windows installation requires administrator approval/);
  await capture('administrator-permissions');
  await app.evaluate(()=>qa.setInstallationMode('current-user'));await page.reload();
  await until(async()=>/without a shell-command or administrator prompt/.test(await permissions.innerText()));
  await until(()=>apply.isEnabled());await capture('current-user-permissions');
  await app.evaluate(()=>qa.setInstallationMode('administrator'));await page.reload();
  await until(async()=>/protected Windows installation requires administrator approval/.test(await permissions.innerText()));
  await until(()=>apply.isEnabled());report.checks.installationModeExplained=true;
  // Record the actual rendered alert history so a transient error is distinguishable from no delivery.
  await page.evaluate(()=>{window.qaAlerts=[];new MutationObserver(()=>{const text=document.querySelector('#settings-updates [role="alert"]')?.textContent||'';if(window.qaAlerts.at(-1)!==text)window.qaAlerts.push(text);}).observe(document.getElementById('settings-updates'),{childList:true,subtree:true,characterData:true});});
  const before=(await app.evaluate(()=>qa.stats())).statusReads;
  await app.evaluate(()=>qa.hold());await apply.click();await until(()=>app.evaluate(()=>qa.stats().waiting));
  assert.equal(await apply.isDisabled(),true);assert.equal(await section.getByRole('button',{name:'Check for updates',exact:true}).isDisabled(),true);report.checks.pendingDisablesActions=true;
  await app.evaluate(()=>qa.release());await until(async()=>{const stats=await app.evaluate(()=>qa.stats());return !stats.inFlight&&stats.statusReads>before;});await until(()=>apply.isEnabled());await paint();
  report.failureState=await app.evaluate(()=>qa.snapshot());report.alertHistory=await page.evaluate(()=>window.qaAlerts);await capture('unreadable');
  assert.equal(report.failureState.spawns,0);assert.equal(report.failureState.pending,null);assert.equal(report.failureState.status.inProgress,false);
  const alert=section.getByRole('alert');assert.equal(await alert.count(),1,'the failed apply reason stays visible after its automatic status refresh');
  assert.match(await alert.innerText(),/^The update files could not be fully measured\./);assert.doesNotMatch(await alert.innerText(),/Error invoking remote method/);report.checks.incompleteMeasurementExplained=true;
  await section.getByRole('button',{name:'Check for updates',exact:true}).click();await until(()=>apply.isEnabled());await paint();
  assert.equal(await alert.count(),0);report.checks.explicitCheckClearsActionError=true;
  await app.evaluate(()=>qa.setMode('low'));const lowBefore=(await app.evaluate(()=>qa.stats())).statusReads;await apply.click();
  await until(async()=>{const stats=await app.evaluate(()=>qa.stats());return !stats.inFlight&&stats.statusReads>lowBefore;});await until(()=>apply.isEnabled());await paint();
  assert.equal(await alert.count(),1);const lowText=await alert.innerText();assert.match(lowText,/^Installing this update needs about/);
  assert.match(lowText,/2\.0 GB.*2\.0 GB/);assert.match(lowText,/Free up at least 1\.01 MB more and try again\./);
  assert.equal(await alert.isVisible(),true);assert.equal(await alert.evaluate(node=>node.scrollWidth<=node.clientWidth),true,'recovery text must wrap inside the alert');
  report.shortfallCases=[{mode:'low',text:lowText}];report.checks.roundedTotalsExplainShortfall=true;await capture('insufficient-space');
  const low=await app.evaluate(()=>qa.snapshot());assert.equal(low.spawns,0);assert.equal(low.pending,null);report.checks.lowSpacePreservesCurrentApp=true;
  await app.evaluate(()=>qa.setMode('low-byte'));const byteBefore=(await app.evaluate(()=>qa.stats())).statusReads;await apply.click();
  await until(async()=>{const stats=await app.evaluate(()=>qa.stats());return !stats.inFlight&&stats.statusReads>byteBefore;});await until(()=>apply.isEnabled());await paint();
  const byteText=await alert.innerText();assert.match(byteText,/2\.0 GB.*2\.0 GB/);assert.match(byteText,/Free up at least 1 byte more and try again\./);
  assert.equal(await alert.isVisible(),true);assert.equal(await alert.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  const byteState=await app.evaluate(()=>qa.snapshot());assert.equal(byteState.spawns,0);assert.equal(byteState.pending,null);
  report.shortfallCases.push({mode:'low-byte',text:byteText});report.checks.oneByteShortfallStaysVisible=true;await capture('insufficient-space-byte');
  await app.evaluate(()=>qa.setMode('healthy'));await apply.click();await until(()=>app.evaluate(()=>qa.receipts.some(item=>item.result==='acknowledged')));await paint();
  assert.equal(await alert.count(),0);assert.equal(await apply.isDisabled(),true);report.recoveredState=await app.evaluate(()=>qa.snapshot());
  assert.equal(report.recoveredState.spawns,1);assert.equal(report.recoveredState.pending?.buildId,'prepared-space-qa');assert.equal(report.recoveredState.status.inProgress,true);report.checks.explicitRetryReachesInertAcknowledgement=true;await capture('retry-acknowledged');
  report.receipts=await app.evaluate(()=>qa.receipts);report.calls=await app.evaluate(()=>qa.calls);assert.deepEqual(report.errors,[]);report.passed=true;
 }catch(error){report.error=error.stack||String(error);if(page)try{report.alertHistory=await page.evaluate(()=>window.qaAlerts);await capture('failure');}catch{}}
 finally {
  if (app) {
   try {
    await app.close();
   } catch (error) {
    report.closeError = error.message;
    report.passed = false;
   }
  }
  await finish(report);
 }
 return report;
}
