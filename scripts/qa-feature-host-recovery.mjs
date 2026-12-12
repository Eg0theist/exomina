// Bounded hidden-renderer integration of the real Features screen, surfaces
// hook and saved feature controls. Generated files belong to one OS-temp root.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {assertFeatureQaTransport} from './qa-feature-transport.mjs';
import {probeFeatureDispatch} from './qa-feature-dispatch.mjs';
import {runLiveFeatureLogicJourneys} from './qa-feature-live-logic.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const source=file=>JSON.stringify(path.join(root,file).replaceAll('\\','/'));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,accept,timeout=7000){
  const deadline=Date.now()+timeout;
  while(true){const value=await work();if(accept(value))return value;if(Date.now()>=deadline)throw Error('Recovery fixture observation timed out: '+JSON.stringify(value));await delay(20);}
}
async function deadline(work,ms,label){
  let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}
  finally{clearTimeout(timer);}
}
export async function qualifyFeatureHostRecovery({onVisual,exercise,failDrain=false,wholeApp=false,suppressRecoveryNotification=false,controlCommitJourneys=false,stopJourneys=false,liveLogicJourneys=false}={}){
  const output=await mkdtemp(path.join(tmpdir(),'exomina-feature-host-qa-'));
  const report={output,wholeApp,scope:'Production FeatureLibrary, useFeatureSurfaces and real FeaturePackages/FeatureSandbox in hidden Electron; synthetic top-level IPC and surface-list shell. No whole App/main, owner profile, accounts, network, model requests or native dialogs.',checks:{},errors:[]};
  let app,page,exited=false,exitObserved,closed=false,writerPid;
  try{
    const entry=`import React from'react';import{createRoot}from'react-dom/client';import FeatureLibrary from ${source('src/FeatureLibrary.jsx')};import useFeatureSurfaces from ${source('src/useFeatureSurfaces.js')};import ${source('src/theme.css')};import ${source('src/styles.css')};import ${source('src/feature-controls.css')};
function Harness(){const surfaces=useFeatureSurfaces();return React.createElement('main',{style:{padding:24,maxWidth:900,margin:'auto'}},React.createElement('h1',null,'Features'),React.createElement('nav',{'aria-label':'Synthetic surface shell'},...['pages','panels'].map(kind=>React.createElement('ul',{key:kind,'aria-label':kind==='pages'?'Sidebar feature pages':'Chat feature panels'},...surfaces[kind].map(row=>React.createElement('li',{key:row.id},row.name))))),React.createElement(FeatureLibrary));}createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
    const started=performance.now();
    if(wholeApp)await build({root,logLevel:'error',build:{outDir:path.join(output,'renderer'),emptyOutDir:false}});
    else await build({configFile:false,root,logLevel:'error',publicDir:false,plugins:[{name:'qa-feature-host-entry',resolveId:id=>id==='qa-feature-host-entry'?'\0qa-feature-host-entry':undefined,load:id=>id==='\0qa-feature-host-entry'?entry:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-feature-host-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
    report.build={elapsedMs:performance.now()-started,entrySha256:createHash('sha256').update(await readFile(path.join(output,wholeApp?'renderer/index.html':'renderer/entry.js'))).digest('hex')};
    if(!wholeApp)await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="entry.css"><div id="root" style="overflow:auto;height:100vh"></div><script src="entry.js"></script>');
    const preload=path.join(root,'desktop/preload.cjs'),launcher=path.join(output,'launcher.cjs');
    await mkdir(path.join(output,'browser-profile'));
        await writeFile(launcher + '.json', JSON.stringify({
          profile: path.join(output,'browser-profile'),
          backendUrl: pathToFileURL(path.join(root,'scripts/qa-feature-host-recovery-backend.mjs')).href,
          dataDir: path.join(output,'features'),
          root,
          waitingUrl: pathToFileURL(path.join(root,'scripts/qa-waiting-backend.mjs')).href,
          appData: path.join(output,'app-data'),
          preload,
          transportUrl: pathToFileURL(path.join(root,'scripts/qa-feature-transport.mjs')).href,
          rendererFile: path.join(output,'renderer/index.html'),
          liveLogicJourneys,
          wholeApp
        }), 'utf8');
        await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session,ipcMain,protocol}=require('electron');if(launchData.liveLogicJourneys){protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);}app.setPath('userData',launchData.profile);app.commandLine.appendSwitch('mute-audio');(async()=>{await app.whenReady();let window;const{featureHostRecoveryBackend}=await import(launchData.backendUrl);globalThis.qa=await featureHostRecoveryBackend({root:launchData.dataDir,liveLogic:launchData.liveLogicJourneys,runtimeRoot:launchData.root,emit:event=>window?.webContents.send('studio:event',event)});if(launchData.wholeApp){const{waitingBackend}=await import(launchData.waitingUrl);const shell=await waitingBackend({profile:launchData.appData,observe:event=>{if(event.kind==='dispatch'||event.kind==='ipc'&&(event.method==='chat.send'||event.method.startsWith('notes.work.')||event.method==='notes.enqueue'))throw Error('Unexpected fixture work dispatch');},emit:event=>window?.webContents.send('studio:event',event)});shell.store.state.settings.interfaceView='advanced';qa.shell=shell;const featureInvoke=qa.invoke,featureClose=qa.close;qa.invoke=(method,payload)=>method.startsWith('features.')?featureInvoke(method,payload):shell.invoke(null,method,payload);qa.close=async()=>{await featureClose();await shell.close();};}session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));window=new BrowserWindow({show:false,width:launchData.wholeApp?1440:1050,height:launchData.wholeApp?1000:950,webPreferences:{preload:launchData.preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));const{installFeatureQaTransport}=await import(launchData.transportUrl);globalThis.qaTransportEntries=0;globalThis.qaTransport=await installFeatureQaTransport({window,rendererFile:launchData.rendererFile,root:launchData.root,session:session.defaultSession,ipcMain,invoke:(method,payload)=>{if(method==='qa.transport.probe'){qaTransportEntries++;return payload;}return qa.invoke(method,payload);},probeCount:()=>qaTransportEntries});await window.loadFile(launchData.rendererFile);})().catch(error=>{console.error(error);app.exit(1);});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env,timeout:25000});
    const child=app.process();exited=child.exitCode!==null||child.signalCode!==null;
    exitObserved=exited?Promise.resolve():new Promise(resolve=>child.once('exit',()=>{exited=true;resolve();}));
    writerPid=await app.evaluate(()=>process.pid);report.process={launcherPid:child.pid,writerPid};
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
    await page.waitForFunction(()=>Boolean(window.studio));
    await app.evaluate(()=>qaTransport.probe());
    report.transport=await app.evaluate(()=>qaTransport.snapshot());
    report.dispatch=await probeFeatureDispatch({app,page,id:'broken-controls'});
    report.rendererLifecycle=[];
    page.on('crash',()=>report.rendererLifecycle.push('renderer crash'));
    page.on('close',()=>report.rendererLifecycle.push('page closed'));
    await app.evaluate(({BrowserWindow})=>{
      globalThis.qaRendererLifecycle=[];
      for(const window of BrowserWindow.getAllWindows()){
        window.webContents.on('render-process-gone',(_event,details)=>qaRendererLifecycle.push({event:'render-process-gone',reason:details.reason,exitCode:details.exitCode}));
        window.webContents.on('destroyed',()=>qaRendererLifecycle.push({event:'webcontents-destroyed'}));
        window.on('closed',()=>qaRendererLifecycle.push({event:'window-closed'}));
      }
    });
    if(wholeApp){
      await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
      await page.addInitScript(() => {
        if (window.top === window) {
          localStorage.setItem('exomina.sidebar.featuresOpen', '1');
        }
      });
      await page.reload(); // Fresh synthetic preference: grouped feature navigation stays expanded.
      report.scope='Production-built App in hidden Electron; actual Tools / Features, sidebar and chat-panel menus. Shared production non-dialog feature actions backed by real FeaturePackages/FeatureSandbox and existing waitingBackend, with synthetic outer IPC admission. Full production main, native security/input and installed behavior remain unqualified.';
      await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
      await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
      await page.getByRole('button',{name:'Tools',exact:true}).click();
      await delay(1200); // Settle any ordinary initial settings-change refresh first.
    }
    const broken=page.getByRole('article',{name:'Unavailable controls installed feature',exact:true});
    const healthy=page.getByRole('article',{name:'Healthy controls installed feature',exact:true});
    const surface=async label=>{
      if(!wholeApp)return page.getByRole('list',{name:label,exact:true}).locator('li').allTextContents();
      if(label==='Sidebar feature pages'){
        const nav=page.getByRole('navigation',{name:'Main navigation',exact:true});
        return nav.getByRole('button',{name:/^(Unavailable|Healthy) controls$/}).allTextContents();
      }
      await page.getByRole('button',{name:'Exomina home',exact:true}).click();
      await page.getByRole('button',{name:'Feature panels',exact:true}).click();
      const rows=await page.getByRole('menuitemradio').allTextContents();
      await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'Tools',exact:true}).click();
      return rows;
    };
    await broken.getByRole('button',{name:'Check saved controls again',exact:true}).waitFor();
    await healthy.getByRole('checkbox',{name:'Read your chats',exact:true}).waitFor();
    assert.match(await broken.getByRole('status').textContent(),/saved controls could not be read/);
    assert.equal(await broken.getByRole('checkbox').count(),0);
    assert.equal(await broken.getByRole('spinbutton').count(),0);
    assert.equal(await broken.getByRole('button',{name:'Run now',exact:true}).count(),0);
    assert.equal((await broken.locator('.inline-status').textContent()).trim(),'On');
    await until(()=>surface('Sidebar feature pages'),rows=>JSON.stringify(rows)===JSON.stringify(['Healthy controls']));
    assert.deepEqual(await surface('Chat feature panels'),['Healthy controls']);
    report.checks.unavailableScreen={passed:true,hostControlsAbsent:true,featureStillOn:true,healthyPageAndPanelPresent:true};
    report.checks.sharedStorage=await app.evaluate(()=>qa.damagedProbe());report.checks.sharedStorage.passed=true;
    if(onVisual){
      await broken.scrollIntoViewIfNeeded();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      report.screen={error:await broken.getByRole('status').textContent(),brokenHostCheckboxes:await broken.getByRole('checkbox').count(),healthyHostCheckboxes:await healthy.getByRole('checkbox').count()};
      const jpeg=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:840}).toJPEG(55).toString('base64')));
      await onVisual('unavailable-controls',jpeg);
    }
    if(suppressRecoveryNotification)await app.evaluate(()=>{qa.notifications.suppress=true;});
    await app.evaluate(()=>qa.restore());
    await broken.getByRole('button',{name:'Check saved controls again',exact:true}).click();
    await broken.getByRole('checkbox',{name:'Read your chats',exact:true}).waitFor();
    assert.equal(await broken.getByRole('button',{name:'Check saved controls again',exact:true}).count(),0);
    assert.equal(await broken.getByRole('checkbox',{name:'Read your chats',exact:true}).isChecked(),false);
    for(const name of ['Read notes shared with AI','Search memory','Start tasks in new chats'])assert.equal(await broken.getByRole('checkbox',{name,exact:true}).isChecked(),true);
    assert.equal(await broken.getByRole('checkbox',{name:'Start tasks without asking me each time',exact:true}).isChecked(),false);
    assert.match(await broken.locator('.feature-automation .feature-muted').last().textContent(),/Off.*Last run never/);
    assert.equal(await broken.getByRole('checkbox',{name:'Show in sidebar',exact:true}).isChecked(),true);
    assert.equal(await broken.getByRole('checkbox',{name:'Available beside chats',exact:true}).isChecked(),false);
    assert.equal(await broken.getByRole('spinbutton',{name:'AI requests per day',exact:true}).inputValue(),'3');
    assert.equal(await broken.getByRole('spinbutton',{name:'Tasks per day',exact:true}).inputValue(),'2');
    report.checks.explicitRecovery={passed:true,...await app.evaluate(()=>qa.recoveredProbe())};
    {
      // This must work before an unrelated healthy setting emits state.changed.
      try{
        // Passive DOM reads only: no navigation, expansion, remount or healthy edit.
        await until(()=>surface('Sidebar feature pages'),rows=>rows.length===2&&rows.includes('Unavailable controls')&&rows.includes('Healthy controls'));
      }finally{
        report.passiveRecovery={pages:await surface('Sidebar feature pages'),...await app.evaluate(()=>({recoveryEvents:qa.events.filter(event=>event.type==='state.changed').length,withheld:qa.notifications.withheld,unrelatedControlWrites:qa.calls.filter(call=>call.method==='features.access').length}))};
      }
      assert.deepEqual(await surface('Chat feature panels'),['Healthy controls']);
      report.checks.recheckNavigation={passed:true,recoveryEvents:await app.evaluate(()=>qa.events.filter(event=>event.type==='state.changed').length),unrelatedControlWrites:await app.evaluate(()=>qa.calls.filter(call=>call.method==='features.access').length),pages:await surface('Sidebar feature pages'),panels:await surface('Chat feature panels')};
      assert.equal(report.checks.recheckNavigation.unrelatedControlWrites,0);
      assert.equal(report.checks.recheckNavigation.recoveryEvents,1);
      if(onVisual){
        await broken.getByRole('checkbox',{name:'Read your chats',exact:true}).scrollIntoViewIfNeeded();
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const jpeg=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:840}).toJPEG(45).toString('base64')));
        await onVisual('recovered-controls',jpeg);
      }
    }
    // A later ordinary control write must remain compatible with recovery.
    await healthy.getByRole('checkbox',{name:'Read your chats',exact:true}).click();
    await until(()=>healthy.getByRole('checkbox',{name:'Read your chats',exact:true}).isChecked(),checked=>checked===false);
    await until(()=>app.evaluate(()=>qa.calls.filter(call=>call.method==='features.access'&&call.id==='healthy-controls').length),n=>n===1);
    await until(()=>healthy.getByRole('checkbox',{name:'Read your chats',exact:true}).isEnabled(),Boolean);
    report.checks.healthyControlReopen={passed:true,...await app.evaluate(()=>qa.healthyReopen())};
    await until(()=>surface('Sidebar feature pages'),rows=>rows.length===2&&rows.includes('Unavailable controls')&&rows.includes('Healthy controls'));
    assert.deepEqual(await surface('Chat feature panels'),['Healthy controls']);
    report.checks.recoveredSurfaces={passed:true,refreshTrigger:'recovery notification, then ordinary healthy control save',pages:await surface('Sidebar feature pages'),panels:await surface('Chat feature panels')};
    if(controlCommitJourneys){
      report.controlCommit={};
      const error=page.getByRole('alert').filter({hasText:'Synthetic saved-control write failed.'});
      const snapshot=()=>app.evaluate(()=>qa.controlSnapshot());
      let attempt=0;
      const checkFailed=async(action,verify)=>{
        report.controlCommitAttempt={attempt:++attempt,stage:'snapshot'};
        const before=await snapshot();
        await app.evaluate(()=>qa.failNextControlWrite());
        report.controlCommitAttempt.stage='action';
        await action();
        report.controlCommitAttempt.stage='error';
        await error.waitFor();
        report.controlCommitAttempt.stage='ready';
        await until(()=>broken.getByRole('checkbox',{name:'Read your chats',exact:true}).isEnabled(),Boolean);
        report.controlCommitAttempt.stage='verify';
        const after=await snapshot();
        assert.deepEqual(after,before);
        await verify();
      };
      const chat=broken.getByRole('checkbox',{name:'Read your chats',exact:true});
      await checkFailed(()=>chat.click(),async()=>assert.equal(await chat.isChecked(),false));
      await chat.click();await until(()=>chat.isChecked(),Boolean);
      await until(()=>chat.isEnabled(),Boolean);
      assert.equal((await snapshot()).access.chats,true);
      report.controlCommit.access={passed:true,failedSaveStayedOff:true,retryOn:true};

      const automatic=broken.getByRole('checkbox',{name:'Start tasks without asking me each time',exact:true});
      await checkFailed(()=>automatic.click(),async()=>assert.equal(await automatic.isChecked(),false));
      await automatic.click();await until(()=>automatic.isChecked(),Boolean);await until(()=>automatic.isEnabled(),Boolean);
      report.controlCommit.automaticTasks={passed:true,failedSaveKeptApproval:true,retryOn:true};

      const limit=broken.getByRole('spinbutton',{name:'AI requests per day',exact:true});
      await checkFailed(async()=>{await limit.fill('7');await limit.blur();},async()=>assert.equal(await limit.inputValue(),'3'));
      if(onVisual){
        await limit.scrollIntoViewIfNeeded();
        const jpeg=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:1000}).toJPEG(50).toString('base64')));
        await onVisual('rejected-feature-limit',jpeg);
      }
      await limit.fill('7');await limit.blur();await until(async()=> (await snapshot()).limits.aiPerDay,n=>n===7);
      const taskLimit=broken.getByRole('spinbutton',{name:'Tasks per day',exact:true});
      await checkFailed(async()=>{await taskLimit.fill('5');await taskLimit.blur();},async()=>assert.equal(await taskLimit.inputValue(),'2'));
      await taskLimit.fill('5');await taskLimit.blur();await until(async()=> (await snapshot()).limits.tasksPerDay,n=>n===5);
      report.controlCommit.limits={passed:true,failedSaveRestoredValue:true,retryValue:7,failedTaskSaveRestoredValue:true,taskRetryValue:5};

      const placement=broken.getByRole('checkbox',{name:'Available beside chats',exact:true});
      await checkFailed(()=>placement.click(),async()=>assert.equal(await placement.isChecked(),false));
      await placement.click();await until(()=>placement.isChecked(),Boolean);await until(()=>placement.isEnabled(),Boolean);
      report.controlCommit.placement={passed:true,failedSaveStayedUnavailable:true,retryAvailable:true};

      const automation=broken.locator('.feature-automation').filter({hasText:'Poll'});
      await checkFailed(()=>automation.getByRole('button',{name:'Turn on',exact:true}).click(),async()=>assert.match(await automation.locator('.feature-muted').last().textContent(),/^Off/));
      await automation.getByRole('button',{name:'Turn on',exact:true}).click();
      await automation.getByRole('button',{name:'Turn off',exact:true}).waitFor();
      const reopened=await app.evaluate(()=>qa.controlsReopen());
      assert.equal(reopened.access.chats,true);assert.equal(reopened.autoTasks,true);assert.equal(reopened.limits.aiPerDay,7);assert.equal(reopened.limits.tasksPerDay,5);assert.equal(reopened.placements.panel,true);assert.equal(reopened.automations.poll.enabled,true);
      report.controlCommit.automation={passed:true,failedSaveStayedOff:true,retryOn:true};
      report.controlCommit.freshReopen={passed:true,allRetriedChoicesRetained:true};
      delete report.controlCommitAttempt;
      if(onVisual){
        await automatic.scrollIntoViewIfNeeded();
        const jpeg=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:1000}).toJPEG(55).toString('base64')));
        await onVisual('committed-feature-controls',jpeg);
      }
    }
    if(liveLogicJourneys){
      assert.equal(controlCommitJourneys,true,'Live logic qualification follows the committed-control setup.');
      assert.equal(stopJourneys,false,'Actual-host and stand-in probes must not be mixed.');
      report.liveLogic=await runLiveFeatureLogicJourneys({app,page,broken,onVisual});
      report.scope+=' Stop uses the actual FeatureLogicHost, custom-scheme logic document, sandboxed iframe and MessageChannel; synthetic engine responses only.';
    }
    if(stopJourneys){
      assert.equal(controlCommitJourneys,true,'Stop qualification follows the committed-control setup.');
      report.stop={};
      const automation=broken.locator('.feature-automation').filter({hasText:'Poll'});
      const run=automation.getByRole('button',{name:'Run now',exact:true});
      const stop=automation.getByRole('button',{name:'Stop',exact:true});
      const state=automation.locator('.feature-muted').last();
      const ready=()=>until(()=>run.isEnabled(),Boolean);
      const start=async restartFails=>{
        await ready();
        await app.evaluate((_electron,restartFails)=>qa.installStopProbe({restartFails}),restartFails);
        await run.click();await stop.waitFor();
        assert.match(await state.textContent(),/^Running now/);
        await until(()=>broken.getByRole('checkbox',{name:'Read your chats',exact:true}).isEnabled(),Boolean);
      };
      const observed=async enabled=>{
        await stop.waitFor({state:'hidden'});await ready();
        const probe=await app.evaluate(()=>qa.stopProbeSnapshot());
        assert.equal(probe.invocations,1);assert.equal(probe.restarts,1);assert.equal(probe.signalAborted,true);
        for(const view of [probe.current,probe.reopened]){
          assert.equal(view.enabled,enabled);assert.equal(view.running,false);assert.equal(view.lastStatus,'stopped');
        }
        assert.match(await state.textContent(),enabled?/^On/:/^Off/);
        assert.match(await state.textContent(),/\(stopped\)/);
        return {passed:true,...probe};
      };

      await start(false);await app.evaluate(()=>qa.failNextControlWrite());await stop.click();
      await page.getByRole('alert').filter({hasText:'Synthetic saved-control write failed.'}).waitFor();
      report.stop.saveFailure=await observed(true);

      await start(true);await stop.click();
      await page.getByRole('alert').filter({hasText:'Off setting was saved, but stopping its running script could not be confirmed.'}).waitFor();
      report.stop.restartFailure=await observed(false);
      if(onVisual){
        await automation.scrollIntoViewIfNeeded();
        const jpeg=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:1000}).toJPEG(55).toString('base64')));
        await onVisual('stop-restart-failure',jpeg);
        await page.getByRole('alert').scrollIntoViewIfNeeded();
        const messageJpeg=(await page.getByRole('alert').screenshot({type:'jpeg',quality:70})).toString('base64');
        await onVisual('stop-error-message',messageJpeg);
      }

      await start(false);await stop.click();
      report.stop.success=await observed(false);
      assert.equal(await page.getByRole('alert').count(),0);
    }
    if(exercise)report.actionFeedback=await exercise({app,page,onVisual});
    if(wholeApp)report.appMethods=await app.evaluate(()=>qa.shell.calls.map(call=>call.method));
    report.transport=await app.evaluate(()=>qaTransport.snapshot());assertFeatureQaTransport(report.transport);
    report.scope+=' Actual desktop/preload.cjs and production feature guards with synthetic dispatcher; unconditional HTTP(S) denial remains. Shared production non-dialog feature action bodies are exercised; full main is not.';
    console.log('QA_FEATURE_TRANSPORT '+JSON.stringify(report.transport));
    assert.deepEqual(report.errors,[]);report.passed=true;
  }catch(error){
    report.passed=false;report.error=error.stack;
    if(error.feedback)report.actionFeedback=error.feedback;
    if(error.liveLogicReport)report.liveLogic=error.liveLogicReport;
    if(error.liveLogicObservation)report.liveLogicObservation=error.liveLogicObservation;
    try{report.rendererLifecycle.push(...await app.evaluate(()=>qaRendererLifecycle));}catch{}
    try{report.observed=await page?.evaluate(()=>document.body.innerText);}catch{}
  }
  finally{
    if(app){
      const closeErrors=[];
      try{
        await deadline(app.evaluate(async(_electron,fail)=>{if(fail)throw Error('Synthetic fixture drain failure');await qa.close();},failDrain),5000,'Fixture service drain');
        report.process.servicesDrained=true;
      }catch(error){closeErrors.push(error.message);}
      // A rejected or timed-out drain must never skip the owned child close.
      try{await deadline(app.close(),5000,'Owned Electron close');}catch(error){closeErrors.push(error.message);}
      if(!exited){
        report.process.forcedQuitRequested=true;
        try{await deadline(app.evaluate(({app})=>app.exit(1)),2000,'Owned Electron exit');}catch{}
        if(!exited)await killQaProcessTree(app.process(),{mainPid:writerPid});
      }
      try{
        await deadline(exitObserved,5000,'Owned launcher exit');
        assert.ok(exited,'Owned Electron launcher exit was not observed');
        report.process.launcherExitObserved=true;
        await until(async()=>{try{process.kill(writerPid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},Boolean,5000);
        report.process.writerAbsent=true;closed=true;
      }catch(error){closeErrors.push(error.message);}
      if(report.process.forcedQuitRequested)closeErrors.push('Forced quit cannot qualify normal graceful cleanup');
      if(closeErrors.length){report.passed=false;report.closeError=closeErrors.join('; ');}
    }
    if(!app||closed){
      try{assert.equal((await lstat(output)).isSymbolicLink(),false);await rm(output,{recursive:true,force:true});report.scratchRemoved=true;}
      catch(error){report.passed=false;report.cleanupError=error.message;}
    }else report.scratchRemoved=false;
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const report=await qualifyFeatureHostRecovery({wholeApp:process.argv.includes('--app'),controlCommitJourneys:process.argv.includes('--control-commits'),stopJourneys:process.argv.includes('--stop-journeys'),liveLogicJourneys:process.argv.includes('--live-logic'),suppressRecoveryNotification:process.argv.includes('--suppress-recovery'),onVisual:process.argv.includes('--visuals')?(name,jpeg)=>console.log('QA_VISUAL '+name+' '+jpeg):undefined});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
