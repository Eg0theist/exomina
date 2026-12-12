// Production LocalAISettings + real AgentTriggers and Store. No model or network calls.
// Every profile and watched-folder fixture belongs to a unique system-temp root.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdtemp,mkdir,writeFile,readFile,lstat,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createJourneySelection} from './qa-journeys.mjs';
import {Store} from '../desktop/store.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
export const TRIGGER_SETTINGS_JOURNEYS=Object.freeze([
  "NewerFields",
  "EqualTextRetyping",
  "UnchangedSave",
  "ReplacementVisit",
  "ReopenedSameVisit",
  "CancelSave",
  "SynchronousDoubleSubmit",
  "SaveFailure",
  "RetiredSaveFailure",
  "UnchangedRefreshFailure",
  "AcknowledgedRefreshFailure",
  "ReplacementDuringRefresh",
  "UnmountedSave",
  "FolderReplacement",
  "FolderReopenedSame",
  "FolderCancelled",
  "FolderUnmounted",
  "FolderKeepsUnrelatedEdits",
  "FolderDialogCancelled",
  "RetiredFolderFailure",
  "LatestStatusWins",
  "StatusDoesNotEraseSaveFailure",
  "OlderStatusFailureIgnored",
  "NewerStatusFailureRetained",
  "DownloadProgressRetiresStatus",
  "CancelDownloadKeepsActionLock",
  "StandaloneCancelKeepsActionLock",
  "NarrowCurrentScreen"
]);

export async function qualifyTriggerSettings({visuals=false,only=null,onProgress=()=>{},componentPath=path.join(root,'src/LocalAISettings.jsx')}={}) {
  const selection=createJourneySelection(TRIGGER_SETTINGS_JOURNEYS,only);
  const output=await mkdtemp(path.join(os.tmpdir(),'exomina-trigger-settings-'));
  const report={output,scope:'Production-built LocalAISettings, real AgentTriggers and Store on synthetic data. Synthetic IPC, status/hardware and native folder dialog; full App/main dispatch and native input are outside this fixture.',selection:{expected:[...selection.expected]},checks:{},errors:[]};
  const folder = path.join(output, 'watched');
  const otherFolder = path.join(output, 'other-watched');
  let store, agent;
  let writeGate=null,writeCalls=0,folderGate=null,downloadGate=null,cancelGate=null,statusPlans=[],calls=[],app,page,watchdog;
  const gates=[];
  let activeJourney=null;
  const trace=phase=>onProgress({journey:activeJourney,phase});
  const view=(runsToday=0)=>({agent:{...structuredClone(agent.view()),runsToday},models:[],status:null});
  const invoke=async({method,payload})=>{
    const call={method,payload:structuredClone(payload),done:false};calls.push(call);
    try {
      let value;
      if(method==='agent.saveTrigger')value=await agent.saveTrigger(payload);
      else if(method==='agent.chooseFolder'){const gate=folderGate;folderGate=null;value=gate?await gate.promise:folder;}
      else if(method==='decision.tier2.download'){const gate=downloadGate;downloadGate=null;if(gate)await gate.promise;value={};}
      else if(method==='decision.tier2.cancel'){const gate=cancelGate;cancelGate=null;if(gate)await gate.promise;value={};}
      else if(method==='decision.status'){const plan=statusPlans.shift();if(plan?.gate)await plan.gate.promise;if(plan?.error)throw Error(plan.error);value=plan?.value||view();}
      else throw Error('Unexpected synthetic IPC: '+method);
      return {value:structuredClone(value)};
    } catch(error){return {error:error.message};}
    finally{call.done=true;}
  };
  const normalized=file=>file.replaceAll('\\','/');
  const nativeEntry="window.qaListeners=new Set();window.qaEvent=event=>{for(const f of window.qaListeners)f(event);};window.studio={invoke:async(method,payload={})=>{const reply=await window.qaCall({method,payload});if(reply.error)throw Error(reply.error);return reply.value;},onEvent:listener=>{window.qaListeners.add(listener);return()=>window.qaListeners.delete(listener);}};";
  try {
    store = new Store(path.join(output, 'data'));
    await store.init();
    await mkdir(folder);
    await mkdir(otherFolder);
    agent = new AgentTriggers({
      store,
      runTask: async () => {
        throw Error('No model requests');
      },
      watch: () => {
        throw Error('No real watchers');
      },
    });
    const saveStore = store.save.bind(store);
    store.save = async () => {
      writeCalls++;
      const gate = writeGate;
      writeGate = null;
      if (gate) {
        await gate.promise;
      }
      return saveStore();
    };
    const entry = "import 'qa-trigger-native';import React,{useState}from'react';" +
      "import{createRoot}from'react-dom/client';import LocalAISettings from " +
      JSON.stringify(normalized(componentPath)) + ";\n" +
    ['theme.css','styles.css','mobile.css','refresh.css','chat-layout.css','chat-flair.css','live-followups.css','extravagant-themes.css','extensions.css','theme-materials.css','shell-redesign.css','views-redesign.css','settings-layout.css'].map(file=>'import '+JSON.stringify(normalized(path.join(root,'src',file)))+';').join('\n')+
    "\nfunction Toggle({label,checked,disabled,onChange}){return React.createElement('input',{type:'checkbox','aria-label':label,checked,disabled,onChange:e=>onChange(e.target.checked)});}"+
    "\nfunction Harness(){const[generation,setGeneration]=useState(0),[mounted,setMounted]=useState(true);window.qaReset=()=>{setGeneration(g=>g+1);setMounted(true);};window.qaUnmount=()=>setMounted(false);return mounted?React.createElement(LocalAISettings,{key:generation,settings:{agent:{enabled:false},decisionLayer:{enabled:true}},saveSettings:async()=>{throw Error('Unexpected settings write');},Toggle,tasks:[{id:'synthetic-task',name:'Synthetic task'}],onOpen:()=>{},onTasks:()=>{}}):React.createElement('p',null,'Fixture unmounted');}"+
    "\ncreateRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));window.qaReady=true;";
    const started=performance.now();
    await build({root,configFile:false,logLevel:'error',plugins:[{name:'trigger-settings-entry',resolveId:id=>['qa-trigger-entry','qa-trigger-native'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-trigger-entry'?entry:id==='\0qa-trigger-native'?nativeEntry:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-trigger-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
    report.build={elapsedMs:performance.now()-started,entrySha256:createHash('sha256').update(await readFile(path.join(output,'renderer/entry.js'))).digest('hex')};
    await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root" style="max-width:640px;padding:16px"></div><script src="entry.js"></script></body></html>');
    await mkdir(path.join(output,'profile'));
    const launcher=path.join(output,'launcher.cjs');
    await writeFile(launcher, `${QA_HEADLESS_LAUNCHER_GUARD}
const {app, BrowserWindow, session} = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(output, 'profile'))});
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((request, callback) => {
    callback({cancel: /^https?:/.test(request.url)});
  });
  const window = new BrowserWindow({
    show: false,
    width: 560,
    height: 900,
    webPreferences: {backgroundThrottling: false, offscreen: true},
  });
  window.webContents.setFrameRate(60);
  window.loadFile(${JSON.stringify(path.join(output, 'renderer/index.html'))});
});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});
    watchdog=setTimeout(()=>killQaProcessTree(app.process()),220000);
    page=await app.firstWindow();page.setDefaultTimeout(5000);page.on('pageerror',e=>report.errors.push(e.message));
    await page.exposeFunction('qaCall',invoke);await page.reload();await page.waitForFunction(()=>window.qaReady===true);
    const windowState = await app.evaluate(({BrowserWindow}) => {
      const window = BrowserWindow.getAllWindows()[0];
      return {
        visible: window.isVisible(),
        offscreen: window.webContents.isOffscreen(),
      };
    });
    assert.deepEqual(windowState, {visible: false, offscreen: true});
    // Preserve the original Windows content width when window insets change.
    const viewport = {width: 547, height: await page.evaluate(() => innerHeight)};
    await page.setViewportSize(viewport);
    assert.deepEqual(
      await page.evaluate(() => ({width: innerWidth, height: innerHeight})),
      viewport,
    );
    const settled=()=>new Promise(resolve=>setTimeout(resolve,90));
    const until=async fn=>{const end=Date.now()+5000;while(!await fn()){if(Date.now()>end)throw Error('Synthetic backend observation timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
    const flush=async()=>{await until(()=>calls.every(call=>call.done));await settled();};
    const seed=async name=>agent.saveTrigger({name,folder,taskId:'synthetic-task',filter:'',condition:'',enabled:false});
    let seeded;
    const reset=async()=>{
      trace('reset.release-gates');for(const gate of gates.splice(0))gate.resolve(folder);
      trace('reset.flush');await flush();trace('reset.stop-agent');agent.stop();writeGate=null;folderGate=null;downloadGate=null;cancelGate=null;statusPlans=[];
      Object.assign(store.state,{agentTriggers:[],agentInbox:[],schedules:[{id:'synthetic-task',name:'Synthetic task',enabled:false}],projects:[]});
      store.state.settings.agent={enabled:false};
      trace('reset.seed-a');const first=await seed('Existing A');trace('reset.seed-b');const second=await seed('Existing B');seeded=[first,second];
      calls=[];writeCalls=0;trace('reset.remount');await page.evaluate(()=>window.qaReset());await settled();trace('reset.mounted-flush');await flush();trace('reset.finished');
    };
    const name=()=>page.getByLabel('Trigger name',{exact:true});
    const condition=()=>page.getByLabel('When should it run? (optional)',{exact:true});
    const open=async()=>{await page.getByRole('button',{name:'Add a folder trigger',exact:true}).click();await name().fill('Original trigger');await page.getByRole('button',{name:'Choose folder',exact:true}).click();await flush();await page.getByLabel('Task to run',{exact:true}).selectOption('synthetic-task');await condition().fill('Original condition');};
    const edit=async which=>{await page.locator('.local-ai-trigger').filter({hasText:which}).getByRole('button',{name:'Edit',exact:true}).click();};
    const submit=()=>page.locator('.local-ai-form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    const saves=()=>calls.filter(call=>call.method==='agent.saveTrigger');
    const holdWrite=()=>{const gate=deferred();gates.push(gate);writeGate=gate;return gate;};
    const holdFolder=()=>{const gate=deferred();gates.push(gate);folderGate=gate;return gate;};
    const statusPlan=(options={})=>{const gate=deferred();gates.push(gate);statusPlans.push({gate,...options});return gate;};
    const emit=(event={type:'agent.changed'})=>page.evaluate(value=>window.qaEvent(value),event);
    const journey=async(label,fn)=>{
      if(!selection.begin(label))return;
      activeJourney=label;trace('journey.start');let timer;console.log('QA_START '+label);
      try{report.checks[label]={passed:true,...await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Journey timed out: '+label)),16000);})])};}
      catch(error){report.checks[label]={passed:false,error:error.stack};if(error.message.startsWith('Journey timed out:'))throw error;}
      finally{clearTimeout(timer);trace('journey.release-gates');for(const gate of gates.splice(0))gate.resolve(folder);trace('journey.flush');await flush();trace('journey.finished');}
      console.log(JSON.stringify({journey:label,...report.checks[label]}));
    };
    for(const equal of [false,true])await journey(equal?'EqualTextRetyping':'NewerFields',async()=>{
      await reset();await open();const gate=holdWrite();await submit();await until(()=>writeCalls===1);
      await name().fill('Newer trigger');await condition().fill('Newer condition');await page.getByLabel('File names (optional)',{exact:true}).fill('*.pdf');
      if(equal){await name().fill('Original trigger');await condition().fill('Original condition');await page.getByLabel('File names (optional)',{exact:true}).fill('');}
      gate.resolve();await flush();
      assert.equal(await name().count(),1,'newer draft remains open');assert.equal(await name().inputValue(),equal?'Original trigger':'Newer trigger');
      assert.equal(await condition().inputValue(),equal?'Original condition':'Newer condition');
      const id=store.state.agentTriggers.find(t=>t.name==='Original trigger').id;
      await submit();await flush();assert.equal(saves().length,2);assert.equal(saves()[1].payload.id,id);assert.equal(store.state.agentTriggers.length,3);
      assert.equal(await name().count(),0);return {identityReused:true,records:store.state.agentTriggers.length};
    });
    await journey('UnchangedSave',async()=>{await reset();await open();await submit();await flush();assert.equal(await name().count(),0);assert.equal(saves().length,1);assert.equal(store.state.agentTriggers.length,3);return {closed:true};});
    for(const target of ['Existing B','Existing A'])await journey(target==='Existing A'?'ReopenedSameVisit':'ReplacementVisit',async()=>{
      await reset();await edit('Existing A');const gate=holdWrite();await submit();await until(()=>writeCalls===1);await edit(target);await name().fill('Replacement draft');gate.resolve();await flush();
      assert.equal(await name().count(),1);assert.equal(await name().inputValue(),'Replacement draft');assert.equal(saves()[0].payload.id,seeded[0].id);return {preserved:true};
    });
    await journey('CancelSave',async()=>{await reset();await edit('Existing A');const gate=holdWrite();await submit();await until(()=>writeCalls===1);await page.getByRole('button',{name:'Cancel',exact:true}).click();gate.resolve();await flush();assert.equal(await name().count(),0);return {closed:true};});
    await journey('SynchronousDoubleSubmit',async()=>{
      await reset();await open();const gate=holdWrite();await page.locator('.local-ai-form').evaluate(form=>{for(let i=0;i<2;i++)form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});await until(()=>writeCalls>=1);gate.resolve();await flush();
      assert.equal(saves().length,1);assert.equal(store.state.agentTriggers.length,3);return {saves:saves().length};
    });
    await journey('SaveFailure',async()=>{
      await reset();await open();const gate=holdWrite();await submit();await until(()=>writeCalls===1);await name().fill('Keep rejected draft');gate.reject(Error('Synthetic save failure'));await flush();
      assert.equal(await name().inputValue(),'Keep rejected draft');assert.match(await page.getByRole('alert').innerText(),/save.*not confirmed/i);assert.equal(saves().length,1);return {alert:await page.getByRole('alert').innerText()};
    });
    await journey('RetiredSaveFailure',async()=>{
      await reset();await edit('Existing A');const gate=holdWrite();await submit();await until(()=>writeCalls===1);await edit('Existing B');gate.reject(Error('Old form failure'));await flush();
      assert.equal(await page.getByRole('alert').count(),0);assert.equal(await name().inputValue(),'Existing B');return {isolated:true};
    });
    for(const newer of [false,true])await journey(newer?'AcknowledgedRefreshFailure':'UnchangedRefreshFailure',async()=>{
      await reset();await open();const gate=holdWrite();await submit();await until(()=>writeCalls===1);
      if(newer)await name().fill('Newer after saved');
      statusPlans.push({error:'Synthetic status failure'});gate.resolve();await flush();
      assert.match(await page.getByRole('alert').innerText(),/saved.*refresh/i);
      if(newer){assert.equal(await name().inputValue(),'Newer after saved');const id=store.state.agentTriggers.find(t=>t.name==='Original trigger').id;await submit();await flush();assert.equal(saves()[1].payload.id,id);assert.equal(store.state.agentTriggers.length,3);}
      else assert.equal(await name().count(),0);
      return {savedRecordCount:store.state.agentTriggers.length};
    });
    await journey('ReplacementDuringRefresh',async()=>{
      await reset();await edit('Existing A');const gate=statusPlan({error:'Retired refresh failure'});await submit();await until(()=>statusPlans.length===0);await edit('Existing B');gate.resolve();await flush();
      assert.equal(await name().inputValue(),'Existing B');assert.equal(await page.getByRole('alert').count(),0);return {isolated:true};
    });
    await journey('UnmountedSave',async()=>{
      await reset();await edit('Existing A');const gate=holdWrite();await submit();await until(()=>writeCalls===1);const before=calls.filter(c=>c.method==='decision.status').length;await page.evaluate(()=>window.qaUnmount());await page.getByText('Fixture unmounted',{exact:true}).waitFor();gate.resolve();await flush();
      assert.equal(calls.filter(c=>c.method==='decision.status').length,before);return {noRetiredRefresh:true};
    });
    for(const scenario of ['Replacement','ReopenedSame','Cancelled','Unmounted'])await journey('Folder'+scenario,async()=>{
      await reset();await edit('Existing A');const gate=holdFolder();await page.getByRole('button',{name:'Choose folder',exact:true}).click();await until(()=>folderGate===null);
      if(scenario==='Replacement')await edit('Existing B');
      else if(scenario==='ReopenedSame')await edit('Existing A');
      else if(scenario==='Cancelled')await page.getByRole('button',{name:'Cancel',exact:true}).click();
      else {await page.evaluate(()=>window.qaUnmount());await page.getByText('Fixture unmounted',{exact:true}).waitFor();}
      gate.resolve(otherFolder);await flush();
      if(['Cancelled','Unmounted'].includes(scenario))assert.equal(await name().count(),0,'closed form is not resurrected');
      else {assert.equal(await name().inputValue(),scenario==='Replacement'?'Existing B':'Existing A');assert.equal(await page.locator('.local-ai-form .path-text').innerText(),folder);}
      return {isolated:true};
    });
    await journey('FolderKeepsUnrelatedEdits',async()=>{
      await reset();await edit('Existing A');const gate=holdFolder();await page.getByRole('button',{name:'Choose folder',exact:true}).click();await until(()=>folderGate===null);await name().fill('Edited during picker');gate.resolve(otherFolder);await flush();
      assert.equal(await name().inputValue(),'Edited during picker');assert.equal(await page.locator('.local-ai-form .path-text').innerText(),otherFolder);return {preserved:true};
    });
    await journey('FolderDialogCancelled',async()=>{
      await reset();await edit('Existing A');const gate=holdFolder();await page.getByRole('button',{name:'Choose folder',exact:true}).click();await until(()=>folderGate===null);gate.resolve(null);await flush();assert.equal(await page.locator('.local-ai-form .path-text').innerText(),folder);return {preserved:true};
    });
    await journey('RetiredFolderFailure',async()=>{
      await reset();await edit('Existing A');const gate=holdFolder();await page.getByRole('button',{name:'Choose folder',exact:true}).click();await until(()=>folderGate===null);await edit('Existing B');gate.reject(Error('Old chooser failed'));await flush();assert.equal(await page.getByRole('alert').count(),0);return {isolated:true};
    });
    await journey('LatestStatusWins',async()=>{
      await reset();const older=statusPlan({value:view(11)});await emit();await until(()=>statusPlans.length===0);const newer=statusPlan({value:view(22)});await emit();await until(()=>statusPlans.length===0);newer.resolve();await settled();older.resolve();await flush();
      assert.match(await page.getByText(/started today/).innerText(),/^22 started today/);return {newerRetained:true};
    });
    await journey('StatusDoesNotEraseSaveFailure',async()=>{
      await reset();await open();const older=statusPlan({value:view()});await emit();await until(()=>statusPlans.length===0);const gate=holdWrite();await submit();await until(()=>writeCalls===1);gate.reject(Error('Synthetic save failure'));await settled();older.resolve();await flush();assert.match(await page.getByRole('alert').innerText(),/save.*not confirmed/i);return {failureRetained:true};
    });
    await journey('OlderStatusFailureIgnored',async()=>{
      await reset();const older=statusPlan({error:'Old status error'});await emit();await until(()=>statusPlans.length===0);const newer=statusPlan({value:view(22)});await emit();await until(()=>statusPlans.length===0);newer.resolve();await settled();older.resolve();await flush();
      assert.equal(await page.getByRole('alert').count(),0);assert.match(await page.getByText(/started today/).innerText(),/^22 started today/);return {isolated:true};
    });
    await journey('NewerStatusFailureRetained',async()=>{
      await reset();const older=statusPlan({value:view(11)});await emit();await until(()=>statusPlans.length===0);const newer=statusPlan({error:'Current status failure'});await emit();await until(()=>statusPlans.length===0);newer.resolve();await settled();older.resolve();await flush();
      assert.match(await page.getByRole('alert').innerText(),/Current status failure/);assert.match(await page.getByText(/started today/).innerText(),/^0 started today/);return {failureRetained:true};
    });
    await journey('DownloadProgressRetiresStatus',async()=>{
      await reset();await page.locator('.local-ai-details').first().locator('summary').click();const older=statusPlan({value:view()});await emit();await until(()=>statusPlans.length===0);
      await emit({type:'decision.download',id:'synthetic-model',done:2000000,total:3000000});await settled();older.resolve();await flush();assert.equal(await page.locator('.local-ai-progress progress').count(),1);assert.equal(await page.locator('.local-ai-progress span').innerText(),'2 / 3 MB');return {progressRetained:true};
    });
    await journey('CancelDownloadKeepsActionLock',async()=>{
      await reset();await edit('Existing A');const gate=holdWrite();await submit();await until(()=>writeCalls===1);
      await emit({type:'decision.download',id:'synthetic-model',done:2000000,total:3000000});await page.locator('.local-ai-details').first().locator('summary').click();await page.getByRole('button',{name:'Cancel download',exact:true}).click();await until(()=>calls.some(c=>c.method==='decision.tier2.cancel'&&c.done));await settled();
      assert.equal(await page.getByRole('button',{name:'Refresh status',exact:true}).isDisabled(),true);await submit();await settled();assert.equal(saves().length,1);gate.resolve();await flush();return {cancelAllowed:true,lockPreserved:true};
    });
    await journey('StandaloneCancelKeepsActionLock',async()=>{
      await reset();await page.locator('.local-ai-details').first().locator('summary').click();await emit({type:'decision.download',id:'old-model',done:1,total:2});
      const late=statusPlan({error:'Old cancellation refresh failure'});await page.getByRole('button',{name:'Cancel download',exact:true}).click();await until(()=>statusPlans.length===0);
      statusPlans.push({value:{...view(),models:[{id:'synthetic-model',name:'Synthetic checker',sizeMb:3}]}});await emit();await settled();assert.equal(await page.getByRole('button',{name:'Synthetic checker · 3 MB',exact:true}).isDisabled(),true);late.resolve();await flush();await page.getByRole('button',{name:'Synthetic checker · 3 MB',exact:true}).click();await flush();assert.equal(await page.getByRole('alert').count(),0);return {standaloneLockPreserved:true};
    });
    await journey('NarrowCurrentScreen',async()=>{
      await reset();trace('narrow.open');await open();trace('narrow.hold-write');const gate=holdWrite();await submit();trace('narrow.await-write');await until(()=>writeCalls===1);trace('narrow.edit');await condition().fill('Newer unsaved condition');trace('narrow.release-write');gate.resolve();await flush();trace('narrow.assert');
      assert.equal(await condition().count(),1);assert.equal(await condition().inputValue(),'Newer unsaved condition');
      const status=await page.getByRole('status').innerText();assert.match(status,/Earlier version saved/);
      await page.locator('.local-ai-form').scrollIntoViewIfNeeded();await settled();
      const dimensions=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));assert.ok(dimensions.scrollWidth<=dimensions.width,JSON.stringify(dimensions));
      report.visualDom={condition:await condition().inputValue(),status,...dimensions};
      if(visuals){const screenshot=await page.screenshot({type:'jpeg',quality:55,fullPage:true,animations:'disabled',timeout:10000});console.log('QA_VISUAL '+screenshot.toString('base64'));}
      return report.visualDom;
    });
    report.passed=selection.finish(report.checks)&&report.errors.length===0;
  } catch(error){report.failure=error.stack;report.passed=false;}
  finally {
    trace('fixture.finally');
    clearTimeout(watchdog);
    for (const gate of gates) {
      gate.resolve(folder);
    }
    agent?.stop();
    let closed=!app;
    if(app){let closeTimer;try{await Promise.race([app.close(),new Promise((_,reject)=>{closeTimer=setTimeout(()=>reject(Error('Fixture close timed out')),7000);})]);closed=true;}catch(error){await killQaProcessTree(app.process());report.closeError=error.message;report.passed=false;}finally{clearTimeout(closeTimer);}}
    if (closed) {
      try {
        trace('fixture.agent-settle');
        await agent?.mutations.catch(() => {});
        trace('fixture.store-settle');
        await store?.queue;
        trace('fixture.remove-owned-root');
        assert.equal(path.dirname(output), path.resolve(os.tmpdir()));
        const info = await lstat(output);
        assert.ok(info.isDirectory() && !info.isSymbolicLink());
        await rm(output, {recursive: true, force: true, maxRetries: 0});
        report.scratchRemoved = true;
      } catch (error) {
        report.cleanupError = error.message;
        report.passed = false;
      }
    }
  }
  return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const report=await qualifyTriggerSettings({visuals:process.argv.includes('--visuals'),only:process.argv.includes('--visual-only')?'NarrowCurrentScreen':null});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;}
