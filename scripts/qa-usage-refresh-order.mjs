// Production usage components, preload, poller and tracker; synthetic metadata only.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {writeFile, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRenderedQaOutput} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const source=file=>JSON.stringify(path.join(root,file).replaceAll('\\','/'));
export async function qualifyUsageRefreshOrder({onVisual}={}){
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-usage-order-');
 const renderer = path.join(scratch, 'renderer');
 const profile = path.join(scratch, 'profile');
 const report={passed:false,output,scope:'Production UsageSidebar and UsageSettings, production preload, UsagePoller and UsageTracker in hidden Electron. Deferred synthetic metadata only; no accounts, network, providers, resets or full main.',checks:{},observations:{},errors:[],images:[]};
 let app,page;
 try{
  const entry=`import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{UsageSidebar,UsageSettings}from ${source('src/Usage.jsx')};import{api}from ${source('src/transport.js')};
import ${source('src/theme.css')};import ${source('src/styles.css')};
const connections=[{id:'codex',connected:true}];
function Harness(){const[usage,setUsage]=useState({}),[settings,setSettings]=useState(false);
useEffect(()=>{const off=api.onEvent(event=>{if(event.type==='usage')setUsage(event.usage);});api.invoke('qa.snapshot').then(setUsage);return off;},[]);
const refresh=()=>api.invoke('usage.refresh',{details:true}).then(setUsage);
return <main style={{padding:24,maxWidth:900,margin:'auto'}}><h1>Subscription usage</h1><button onClick={()=>setSettings(value=>!value)}>{settings?'Hide settings':'Show settings'}</button>
{settings&&<UsageSettings usage={usage} connections={connections} onRefresh={refresh}/>}
<div style={{position:'relative',width:300,marginTop:settings?24:600}}><UsageSidebar usage={usage} connections={connections} onRefresh={refresh}/></div></main>;}
createRoot(document.getElementById('root')).render(<Harness/>);`;
  await build({
   root,
   configFile: false,
   publicDir: false,
   logLevel: 'error',
   plugins: [{
    name: 'qa-usage-entry',
    resolveId: id => id === 'qa-usage-entry' ? '\0qa-usage-entry.jsx' : undefined,
    load: id => id === '\0qa-usage-entry.jsx' ? entry : undefined
   }],
   build: {
    outDir: renderer,
    rollupOptions: {
     input: 'qa-usage-entry',
     output: {format: 'iife', entryFileNames: 'entry.js', assetFileNames: '[name][extname]'}
    }
   }
  });
  await writeFile(path.join(renderer, 'index.html'), [
   '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="entry.css">',
   '<div id="root"></div><script src="entry.js"></script>'
  ].join(''));
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 const{UsageTracker}=await import(${JSON.stringify(pathToFileURL(path.join(root,'desktop/usage.mjs')).href)});
 const{UsagePoller}=await import(${JSON.stringify(pathToFileURL(path.join(root,'desktop/usage-poller.mjs')).href)});
 const qa=globalThis.qa={calls:[],jobs:[],ipc:[],connected:true};
 qa.raw=(used,count,details=false)=>({rateLimits:{primary:{usedPercent:used,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600}},rateLimitResetCredits:{availableCount:count,...(details?{credits:count?[{id:'test-credit',title:'Test credit',status:'available',resetType:'codexRateLimits',expiresAt:null}]:[]}: {})}});
 const win=new BrowserWindow({show:false,width:1000,height:950,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 qa.tracker=new UsageTracker({emit:event=>{if(!win.isDestroyed())win.webContents.send('studio:event',event);}});
 qa.tracker.update('codex',qa.raw(20,0,true));
 qa.poller=new UsagePoller({tracker:qa.tracker,connected:id=>id==='codex'&&qa.connected,providers:{codexUsage:options=>new Promise((resolve,reject)=>qa.calls.push({options,resolve,reject}))}});
 ipcMain.handle('studio:invoke',async(_event,method,payload)=>{qa.ipc.push(method);if(method==='qa.snapshot')return qa.tracker.snapshot();if(method==='usage.refresh')return qa.poller.refresh(payload);throw Error('Unexpected synthetic operation: '+method);});
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));app.on('before-quit',()=>qa.poller.stop());
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});page=await app.firstWindow();page.setDefaultTimeout(8000);page.on('pageerror',error=>report.errors.push(error.message));
  const waitCalls=async expected=>{const deadline=Date.now()+8000;while(await app.evaluate(()=>qa.calls.length)<expected){assert.ok(Date.now()<deadline,'metadata call deadline');await page.waitForTimeout(20);}assert.equal(await app.evaluate(()=>qa.calls.length),expected);};
  const background=()=>app.evaluate(()=>{qa.jobs.push(qa.poller.refresh());});
  const settle=(index,used,count=0,fail=false)=>app.evaluate(async(_,{index,used,count,fail})=>{const c=qa.calls[index];if(fail)c.reject(Error('Synthetic read unavailable'));else c.resolve(qa.raw(used,count,c.options.details===true));await new Promise(setImmediate);},{index,used,count,fail});
  const sidebar=page.locator('.usage-summary');
  const expectLeft=async value=>{await page.waitForFunction(value=>document.querySelector('.usage-summary')?.textContent.includes(value+'%'),value);return sidebar.innerText();};
  const snapshot=()=>app.evaluate(()=>qa.tracker.snapshot().codex);
  const capture=async label=>{if(!onVisual)return;const file=path.join(output,label+'.jpg');await page.screenshot({path:file,type:'jpeg',quality:65});report.images.push({label,path:file});await onVisual({label,path:file});};
  await expectLeft(80);
  await background();await waitCalls(1);await sidebar.click();await waitCalls(2);
  await settle(1,91);await expectLeft(9);await settle(0,12,1);
  report.observations.olderSummary=await expectLeft(9);assert.equal((await snapshot()).resetCredits.availableCount,0);assert.equal((await snapshot()).fetchStatus,'ready');
  report.checks.olderSummaryCannotRestoreFiguresOrCredit=true;await capture('current-sidebar');
  await sidebar.click();await background();await waitCalls(3);await sidebar.click();await waitCalls(4);
  await settle(3,96);await expectLeft(4);await settle(2,0,0,true);await expectLeft(4);
  assert.equal((await snapshot()).fetchStatus,'ready');assert.equal(await page.locator('.usage-details .usage-error').count(),0);report.checks.olderFailureCannotMarkCurrentReadStale=true;
  await sidebar.click();await background();await waitCalls(5);
  await app.evaluate(()=>qa.tracker.update('codex',qa.raw(99,0,true)));await expectLeft(1);await settle(4,12,1);await expectLeft(1);
  assert.equal((await snapshot()).resetCredits.availableCount,0);report.checks.liveObservationSurvivesOldPoll=true;
  await page.getByRole('button',{name:'Show settings',exact:true}).click();await waitCalls(6);await settle(5,0,0,true);
  await page.getByText(/Refresh failed\. Synthetic read unavailable/).waitFor();assert.equal((await snapshot()).windows[0].usedPercent,99);report.checks.currentFailureRetainsStaleFigures=true;
  await page.getByRole('button',{name:'Refresh usage',exact:true}).click();await waitCalls(7);await settle(6,45,1);
  await expectLeft(55);await page.getByText('Provider reports 1 available reset credit.',{exact:true}).waitFor();
  assert.equal(await page.locator('#settings-usage .usage-error').count(),0);assert.equal((await snapshot()).resetCredits.credits[0].id,'test-credit');report.checks.explicitRecoveryRetainsCreditDetails=true;
  report.observations.recoveredSettings=await page.locator('#settings-usage').innerText();
  await capture('recovered-settings');
  await page.getByRole('button', {name: 'Hide settings', exact: true}).click();
  const lastReading = await snapshot();
  await sidebar.click();
  const dialog = page.getByRole('dialog', {name: 'Subscription usage'});
  const refresh = dialog.getByRole('button', {name: 'Refresh usage'});
  await waitCalls(8);
  await dialog.getByText('Refreshing…', {exact: true}).waitFor();
  assert.equal(await refresh.isDisabled(), true);
  await app.evaluate(async () => {
    qa.calls[7].resolve({rateLimitResetCredits: {availableCount: 2}});
    await new Promise(setImmediate);
  });
  const incomplete = await snapshot();
  assert.equal(incomplete.fetchStatus, 'error');
  assert.equal(incomplete.updatedAt, lastReading.updatedAt);
  assert.equal(incomplete.resetCredits.availableCount, 2);
  const refreshFailure = dialog.getByText(/^Refresh failed\./);
  await refreshFailure.waitFor();
  assert.match(await expectLeft(55), /stale/);
  report.observations.incompleteSidebar = await refreshFailure.innerText();
  assert.match(report.observations.incompleteSidebar, /last reported figures/);
  report.checks.incompleteReadLeavesStaleFigures = true;

  await refresh.click();
  await waitCalls(9);
  await settle(8, 38, 2);
  report.observations.retriedSidebar = await expectLeft(62);
  assert.equal((await snapshot()).fetchStatus, 'ready');
  await refreshFailure.waitFor({state: 'hidden'});
  report.checks.incompleteReadAllowsSidebarRetry = true;

  const detailCount = await app.evaluate(() => qa.calls.filter(c => c.options.details).length);
  assert.equal(detailCount, 6);
  assert.deepEqual(await app.evaluate(() => [...new Set(qa.ipc)]), [
    'qa.snapshot', 'usage.refresh',
  ]);
  report.checks.metadataOnlyNoReset = true;
  await page.setViewportSize({width: 800, height: 950});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
    false);
  report.checks.compactLayoutFits = true;
  assert.deepEqual(report.errors,[]);report.calls=await app.evaluate(()=>qa.calls.map(c=>c.options));await app.evaluate(()=>Promise.all(qa.jobs));report.passed=true;
 }catch(error){report.error=error.stack;if(page)report.failureScreen=await page.locator('body').innerText().catch(()=>null);}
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
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyUsageRefreshOrder({onVisual:process.argv.includes('--capture')?async()=>{}:undefined});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
