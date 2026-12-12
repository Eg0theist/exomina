// Hidden production WorkPlans screen with real coordinated controller and Store.
// Send preparation/inference are synthetic; this does not launch production main.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const url=file=>pathToFileURL(path.join(root,file)).href;
const file=file=>JSON.stringify(path.join(root,file).replaceAll('\\','/'));
export async function qualifyPlanStartStop({baseline=false,onVisual}={}){
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-plan-start-qa-');
 const report = {
  output,
  baseline,
  scope: 'Production WorkPlans screen, CoordinatedWorkPlans, plan capabilities, turn-save boundary'
    + ' and Store in hidden Electron; synthetic preload dispatch and sender.'
    + ' No production main, native provider, account or network acceptance.',
  checks: {},
  errors: [],
 };
 let app, page;
 try{
  const entry=`import React from'react';import{createRoot}from'react-dom/client';import WorkPlans from ${file('src/WorkPlans.jsx')};import ${file('src/theme.css')};import ${file('src/styles.css')};import ${file('src/workbench.css')};function Harness(){return React.createElement('main',{style:{padding:24,maxWidth:1000,margin:'auto'}},React.createElement('h1',null,'Work plans'),React.createElement(WorkPlans,{catalog:[{id:'codex',name:'Synthetic connected AI'}],projects:[],conversations:[],onOpen(){}}));}createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
  const started=performance.now();await build({root,configFile:false,publicDir:false,logLevel:'error',plugins:[{name:'qa-plan-entry',resolveId:id=>id==='qa-plan-entry'?'\0qa-plan-entry':undefined,load:id=>id==='\0qa-plan-entry'?entry:undefined}],build:{outDir:path.join(scratch,'renderer'),rollupOptions:{input:'qa-plan-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});report.buildMs=performance.now()-started;
  await writeFile(path.join(scratch,'renderer/index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="entry.css"><div id="root"></div><script src="entry.js"></script>');
  await mkdir(path.join(scratch,'profile'));
  const launcher=path.join(scratch,'launcher.cjs');await writeFile(launcher + '.json', JSON.stringify({
    profile: path.join(scratch,'profile'),
    dataDir: path.join(scratch,'data'),
    workspace: path.join(scratch,'workspace'),
    preload: path.join(root,'desktop/preload.cjs'),
    rendererFile: path.join(scratch,'renderer/index.html'),
    storeUrl: url('desktop/store.mjs'),
    workPlanCoordinatorUrl: url('desktop/work-plan-coordinator.mjs'),
    planStartsUrl: url('desktop/plan-starts.mjs'),
    followupQueueUrl: url('desktop/followup-queue.mjs')
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',launchData.profile);app.commandLine.appendSwitch('mute-audio');(async()=>{await app.whenReady();const{Store}=await import(launchData.storeUrl);const{CoordinatedWorkPlans}=await import(launchData.workPlanCoordinatorUrl);const{assertPlanStart,bindPlanStart,finishPlanExecution}=await import(launchData.planStartsUrl);const{persistTurnStart}=await import(launchData.followupQueueUrl);const store=new Store(launchData.dataDir,{journal:true,workspace:launchData.workspace});await store.init();const active=new Map();let window;globalThis.qa={pauseHeld:false,pauseWaiters:[],holding:true,waiters:[],sent:0,activated:0,providers:0,staleErrors:[],release(){this.holding=false;for(const resolve of this.waiters.splice(0))resolve();}};const plans=new CoordinatedWorkPlans({store,providerReady:()=>true,isActive:id=>active.has(id),cancel:id=>active.delete(id),emit:event=>window?.webContents.send('studio:event',event),send:async request=>{qa.sent++;if(qa.holding)await new Promise(resolve=>qa.waiters.push(resolve));assertPlanStart(request);const chat=store.create('codex'),run={};chat.messages.push({role:'user',content:request.text},{role:'assistant',content:'Synthetic finished worker'});active.set(chat.id,run);bindPlanStart(request,{conversationId:chat.id,cancel:()=>{if(active.get(chat.id)===run)active.delete(chat.id);}});qa.activated++;try{await persistTurnStart(request,{save:()=>store.save({recent:true}),sync:async()=>{}});assertPlanStart(request);qa.providers++;return{conversationId:chat.id};}finally{active.delete(chat.id);finishPlanExecution(request);}}});qa.plans=plans;qa.store=store;qa.active=active;const input={name:'Startup cancellation fixture',goal:'Review synthetic evidence without real inference',steps:[{name:'Investigate',prompt:'Read fixture',provider:'codex',after:'independent'},{name:'Synthesis',prompt:'Use accepted result',provider:'codex',after:'previous'}]};qa.input=input;qa.plan=await plans.create(input);session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,callback)=>callback(false));window=new BrowserWindow({show:false,width:1100,height:1000,webPreferences:{preload:launchData.preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));ipcMain.handle('studio:invoke',(_event,method,payload={})=>{if(method==='plans.view')return plans.view();if(method==='plans.run')return plans.run(payload);if(method==='plans.start')return plans.start(payload);if(method==='plans.stop')return plans.stop(payload);if(method==='plans.pause')return (async()=>{const result=await plans.pause(payload);if(qa.pauseHeld)await new Promise(resolve=>qa.pauseWaiters.push(resolve));return result;})();if(method==='plans.remove')return plans.remove(payload);throw Error('Unexpected QA method '+method);});await window.loadFile(launchData.rendererFile);})().catch(e=>{console.error(e);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',e=>report.errors.push(e.message));
  const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Startup cancellation fixture',exact:true})});await card.getByRole('button',{name:'Run plan',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.work-plans button')?.disabled===true);await app.evaluate(async()=>{const deadline=Date.now()+5000;while(!qa.waiters.length){if(Date.now()>deadline)throw Error('No pending sender');await new Promise(r=>setTimeout(r,10));}});
  report.beforePause={sent:await app.evaluate(()=>qa.sent),activated:await app.evaluate(()=>qa.activated),pauseCount:await card.getByRole('button',{name:'Pause plan',exact:true}).count()};
  if(onVisual&&!baseline){const capture=path.join(output,'automatic-starting.png');await page.screenshot({path:capture});await onVisual({path:capture,label:'automatic-starting',imageData:await app.evaluate(({nativeImage},file)=>nativeImage.createFromPath(file).resize({width:700}).toJPEG(60).toString('base64'),capture)});}
  if(baseline){report.checks.pauseUnavailableDuringStartup=report.beforePause.pauseCount===0;await page.screenshot({path:path.join(output,'baseline-starting.png')});await onVisual?.({path:path.join(output,'baseline-starting.png'),label:'baseline-starting'});}
  else{
   await app.evaluate(()=>{qa.pauseHeld=true;});await card.getByRole('button',{name:'Pause plan',exact:true}).click();await app.evaluate(async()=>{const end=Date.now()+5000;while(!qa.pauseWaiters.length){if(Date.now()>end)throw Error('Pause acknowledgement not held');await new Promise(r=>setTimeout(r,10));}});await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Pause plan'));assert.equal(await card.getByRole('button',{name:'Run plan',exact:true}).isDisabled(),true);report.checks.cancellationOwnershipRendersWhileAcknowledgementHeld=true;await app.evaluate(()=>{qa.pauseHeld=false;for(const resolve of qa.pauseWaiters.splice(0))resolve();});await card.getByText(/Automatic coordination.*paused/).waitFor();report.checks.pauseAvailableDuringStartup=true;
   await card.getByRole('button',{name:'Resume plan',exact:true}).click();await page.getByRole('alert').filter({hasText:'pending plan start'}).waitFor();report.checks.pendingResumeExplained=true;
   await app.evaluate(()=>qa.release());await app.evaluate(async()=>{const deadline=Date.now()+5000;while(qa.plans.pumping.size){if(Date.now()>deadline)throw Error('Startup did not settle');await new Promise(r=>setTimeout(r,10));}});
   report.afterPause=await app.evaluate(()=>({sent:qa.sent,activated:qa.activated,providers:qa.providers,active:qa.active.size,pending:qa.plans.planStarts.pending(qa.plan.id),phase:qa.plan.phase}));
   assert.deepEqual(report.afterPause,{sent:1,activated:0,providers:0,active:0,pending:false,phase:'paused'});report.checks.revokedSenderDidNotActivateOrDispatch=true;
   await page.waitForTimeout(100);assert.equal(await page.getByRole('alert').filter({hasText:'This plan start was stopped'}).count(),0,'superseded start failure must not replace the latest action result');report.checks.supersededStartFailureIgnored=true;
   await page.setViewportSize({width:800,height:1000});assert.equal(await page.locator('.work-plans').evaluate(e=>e.scrollWidth>e.clientWidth+1),false);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'supported-width document must fit');await page.screenshot({path:path.join(output,'paused-startup.png')});if(onVisual)await onVisual({path:path.join(output,'paused-startup.png'),label:'paused-startup',imageData:await app.evaluate(({nativeImage},file)=>nativeImage.createFromPath(file).resize({width:560}).toJPEG(60).toString('base64'),path.join(output,'paused-startup.png'))});report.checks.compactPausedScreen=true;
   await card.getByRole('button',{name:'Remove plan',exact:true}).click();await page.getByText('Create a work plan for a new goal, a project or a finished answer from an existing chat.').waitFor();report.checks.removalAfterSettlement=true;
   await app.evaluate(async()=>{qa.holding=true;qa.plan=await qa.plans.create({...qa.input,name:'Human startup fixture',reviewMode:'human'});});
   const human=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Human startup fixture',exact:true})});
   await human.getByRole('button',{name:'Start Investigate',exact:true}).click();await app.evaluate(async()=>{const end=Date.now()+5000;while(!qa.waiters.length){if(Date.now()>end)throw Error('Human sender missing');await new Promise(r=>setTimeout(r,10));}});
   await human.getByRole('button',{name:'Stop Investigate',exact:true}).click();report.checks.humanStopAvailableDuringStartup=true;
   await app.evaluate(()=>qa.release());await page.waitForTimeout(100);await human.getByText('Stopped before the chat started. Start this step when you are ready.').waitFor();
   const humanState=await app.evaluate(()=>({sent:qa.sent,activated:qa.activated,providers:qa.providers,active:qa.active.size,pending:qa.plans.planStarts.pending(qa.plan.id)}));assert.deepEqual(humanState,{sent:2,activated:0,providers:0,active:0,pending:false});report.humanAfterStop=humanState;assert.equal(await human.getByRole('button',{name:'Start Investigate',exact:true}).isEnabled(),true);report.checks.humanRevocationAndRecovery=true;
   assert.equal(await page.getByRole('alert').filter({hasText:'This plan start was stopped'}).count(),0);report.checks.supersededHumanFailureIgnored=true;
   await page.screenshot({path:path.join(output,'human-interrupted.png')});if(onVisual)await onVisual({path:path.join(output,'human-interrupted.png'),label:'human-interrupted',imageData:await app.evaluate(({nativeImage},file)=>nativeImage.createFromPath(file).resize({width:560}).toJPEG(60).toString('base64'),path.join(output,'human-interrupted.png'))});
   await human.getByRole('button',{name:'Remove plan',exact:true}).click();await page.getByText('Create a work plan for a new goal, a project or a finished answer from an existing chat.').waitFor();report.checks.humanRemovalAfterSettlement=true;
  }
  assert.deepEqual(report.errors,[]);report.passed=Object.values(report.checks).every(Boolean);
 }catch(error){report.error=error.stack;report.passed=false;}
 finally {
  if (app) {
   try {
    await app.evaluate(async () => {
     qa.release();
     for (const resolve of qa.pauseWaiters.splice(0)) {
      resolve();
     }
     qa.plans.close();
     await qa.store.queue;
    });
   } catch (error) {
    report.teardownError = error.message;
    report.passed = false;
   }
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
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await qualifyPlanStartStop({baseline:process.argv.includes('--baseline')});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;}
