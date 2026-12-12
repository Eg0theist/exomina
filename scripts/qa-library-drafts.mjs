// Production Library editors, real Workbench and Store, synthetic records only.
// Scratch and hidden Electron profile are unique system-temporary directories.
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
import {Workbench} from '../desktop/workbench.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const kinds={projects:{tab:'Projects',create:'New project',name:'Project name',body:'Project instructions',method:'projects.save'},prompts:{tab:'Saved prompts',create:'New prompt',name:'Prompt name',body:'Reusable prompt',method:'prompts.save'},tasks:{tab:'Scheduled tasks',create:'New scheduled task',name:'Task name',body:'Scheduled task prompt',method:'schedules.save'}};

export const LIBRARY_DRAFT_JOURNEYS=Object.freeze([
  "projectsNewerEdits",
  "projectsEqualTextRetyping",
  "projectsUnchanged",
  "promptsNewerEdits",
  "promptsEqualTextRetyping",
  "promptsUnchanged",
  "tasksNewerEdits",
  "tasksEqualTextRetyping",
  "tasksUnchanged",
  "DifferentEditor",
  "SameEditorReopened",
  "DifferentTabVisit",
  "CommandDraftDuringSave",
  "SynchronousDoubleSubmit",
  "SaveRejection",
  "AcknowledgedCreateRefreshFailure",
  "UnchangedCreateRefreshFailure",
  "EditDuringRefresh",
  "UnmountDuringRefresh",
  "RetiredError",
  "UnmountedAcknowledgement",
  "NarrowLayout"
]);

export async function qualifyLibraryDrafts({visuals=false,only=null}={}) {
  const selection=createJourneySelection(LIBRARY_DRAFT_JOURNEYS,only);
  const output=await mkdtemp(path.join(os.tmpdir(),'exomina-library-drafts-'));
  const report={output,scope:'Production-built Workbench component in hidden Electron; real Workbench saves and real Store in a synthetic profile. Synthetic IPC adapter; full App/main dispatcher and native desktop interaction are not covered.',selection:{expected:[...selection.expected]},checks:{},errors:[]};
  let store, work;
  let writeGate=null,writeCalls=0,refreshGate=null,refreshFailure=false,calls=[],app,page,watchdog;const gates=[];
  const view=()=>structuredClone(work.view());
  const resetData=()=>{Object.assign(store.state,{projects:[],prompts:[],schedules:[],workflowRuns:[],conversations:[]});calls=[];writeCalls=0;writeGate=null;refreshGate=null;refreshFailure=false;};
  const invoke=async({method,payload})=>{
    calls.push({method,payload:structuredClone(payload)});
    try{
      let value;
      if(method==='projects.save')value=await work.saveProject(payload);
      else if(method==='prompts.save')value=await work.savePrompt(payload);
      else if(method==='schedules.save')value=await work.saveSchedule(payload);
      else if(method==='qa.refresh') {if(refreshGate)await refreshGate.promise;if(refreshFailure)throw Error('Synthetic refresh failure');value=view();}
      else throw Error('Unexpected synthetic IPC: '+method);
      return {value:structuredClone(value)};
    }catch(error){return {error:error.message};}
  };
  const normalize=file=>file.replaceAll('\\','/');
  const nativeEntry=`window.studio={invoke:async(method,payload={})=>{const reply=await window.qaCall({method,payload});if(reply.error)throw Error(reply.error);return reply.value;},onEvent:()=>()=>{}};`;
  try {
    console.log('QA_OUTPUT '+output);
    store = new Store(path.join(output, 'data'));
    await store.init();
    work = new Workbench({
      store,
      execute: async () => {
        throw Error('No model requests in this fixture');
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
    const entry = `import 'qa-library-native';import React,{useState} from 'react';` +
      `import{createRoot}from'react-dom/client';import Workbench from ` +
      `${JSON.stringify(normalize(path.join(root,'src/Workbench.jsx')))};
${['theme.css','styles.css','mobile.css','refresh.css','chat-layout.css','chat-flair.css','live-followups.css','extravagant-themes.css','extensions.css','theme-materials.css','shell-redesign.css','views-redesign.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')}
function Harness(){const[value,setValue]=useState({}),[generation,setGeneration]=useState(0),[mounted,setMounted]=useState(true),[command,setCommand]=useState(null);
window.qaValue=value=>setValue(value);window.qaReset=value=>{setValue(value);setGeneration(g=>g+1);setMounted(true);setCommand(null);};window.qaUnmount=()=>setMounted(false);window.qaCommand=request=>setCommand(request);
return mounted?React.createElement(Workbench,{key:generation,value,catalog:[{id:'codex',name:'Synthetic AI'}],commandRequest:command,onCommandConsumed:()=>setCommand(null),refresh:async()=>setValue(await window.studio.invoke('qa.refresh')),onNew:()=>{},onOpen:()=>{},onPrompt:()=>{}}):React.createElement('p',null,'Fixture unmounted');}
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));window.qaReady=true;`;
    const started=performance.now();
    await build({root,configFile:false,logLevel:'error',plugins:[{name:'library-drafts-entry',resolveId:id=>['qa-library-entry','qa-library-native'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-library-entry'?entry:id==='\0qa-library-native'?nativeEntry:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-library-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
    const built=await readFile(path.join(output,'renderer/entry.js'));
    report.build={elapsedMs:performance.now()-started,entrySha256:createHash('sha256').update(built).digest('hex')};
    await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script src="entry.js"></script></body></html>');
    await mkdir(path.join(output,'profile'));
    const launcher=path.join(output,'launcher.cjs');
    await writeFile(launcher + '.json', JSON.stringify({
      profile: path.join(output,'profile'),
      rendererFile: path.join(output,'renderer/index.html')
    }), 'utf8');
    await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));new BrowserWindow({show:false,width:560,height:900,webPreferences:{backgroundThrottling:false}}).loadFile(launchData.rendererFile);});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});
    watchdog=setTimeout(()=>killQaProcessTree(app.process()),180000);
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',e=>report.errors.push(e.message));
    await page.exposeFunction('qaCall',invoke);await page.reload();await page.waitForFunction(()=>window.qaReady===true);
    const settled=()=>page.evaluate(()=>new Promise(resolve=>{setTimeout(resolve,80);requestAnimationFrame(()=>requestAnimationFrame(resolve));}));
    const until=async fn=>{const end=Date.now()+7000;while(!await fn()){if(Date.now()>end)throw Error('Synthetic backend observation timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
    const reset=async({seed=false}={})=>{resetData();if(seed){await work.saveProject({name:'Existing A',instructions:'Existing A instructions'});await work.saveProject({name:'Existing B',instructions:'Existing B instructions'});await work.savePrompt({name:'Existing prompt',shortcut:'existing',text:'Existing prompt text'});writeCalls=0;calls=[];}await page.evaluate(value=>window.qaReset(value),view());await settled();};
    const open=async kind=>{const k=kinds[kind];await page.getByRole('tab',{name:k.tab,exact:true}).click();await page.getByRole('button',{name:k.create,exact:true}).click();await page.getByLabel(k.name,{exact:true}).fill('Original '+kind);await page.getByLabel(k.body,{exact:true}).fill('Original instructions');if(kind==='prompts')await page.getByLabel('Prompt shortcut',{exact:true}).fill('synthetic');};
    const submit=()=>page.locator('.workbench-editor').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    const saves=()=>calls.filter(call=>/^(projects|prompts|schedules)\.save$/.test(call.method));
    const hold=()=>{const gate=deferred();gates.push(gate);writeGate=gate;return gate;};
    const complete=async gate=>{gate.resolve();await until(()=>calls.some(call=>call.method==='qa.refresh'));await settled();};
    const journey=async(name,fn)=>{
      if(!selection.begin(name))return;
      console.log('QA_START '+name);let timer;
      try{report.checks[name]={passed:true,...await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Journey timed out: '+name)),18000);})])};}
      catch(error){report.checks[name]={passed:false,error:error.stack};if(error.message.startsWith('Journey timed out:'))throw error;}finally{clearTimeout(timer);}
      for(const gate of gates.splice(0))gate.resolve();
      await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
      console.log(JSON.stringify({journey:name,...report.checks[name]}));
    };
    for(const kind of Object.keys(kinds)) {
      const k=kinds[kind];
      await journey(kind+'NewerEdits',async()=>{
        await reset();await open(kind);const gate=hold();await submit();await until(()=>writeCalls===1);
        await page.getByLabel(k.name,{exact:true}).fill('Newer '+kind);await page.getByLabel(k.body,{exact:true}).fill('Newer instructions');await complete(gate);
        assert.equal(await page.getByLabel(k.name,{exact:true}).count(),1,'newer editor remains open');assert.equal(await page.getByLabel(k.name,{exact:true}).inputValue(),'Newer '+kind);assert.equal(await page.getByLabel(k.body,{exact:true}).inputValue(),'Newer instructions');
        assert.equal(saves()[0].payload.name,'Original '+kind);assert.equal(saves()[0].payload.id,undefined);
        const saved=view()[kind==='tasks'?'schedules':kind][0];await submit();await until(()=>writeCalls===2);await page.locator('.workbench-editor').waitFor({state:'detached'});
        assert.equal(saves()[1].payload.id,saved.id);assert.equal(view()[kind==='tasks'?'schedules':kind].length,1);assert.equal(view()[kind==='tasks'?'schedules':kind][0].name,'Newer '+kind);
        return {requests:saves(),records:view()[kind==='tasks'?'schedules':kind].length};
      });
      await journey(kind+'EqualTextRetyping',async()=>{
        await reset();await open(kind);const gate=hold();await submit();await until(()=>writeCalls===1);
        await page.getByLabel(k.body,{exact:true}).fill('Changed');await page.getByLabel(k.body,{exact:true}).fill('Original instructions');await complete(gate);
        assert.equal(await page.getByLabel(k.body,{exact:true}).count(),1,'retyped editor remains open');assert.equal(await page.getByLabel(k.body,{exact:true}).inputValue(),'Original instructions');return {preserved:true};
      });
      await journey(kind+'Unchanged',async()=>{
        await reset();await open(kind);await submit();await page.locator('.workbench-editor').waitFor({state:'detached'});assert.equal(writeCalls,1);return {records:view()[kind==='tasks'?'schedules':kind].length};
      });
    }
    for(const scenario of ['DifferentEditor','SameEditorReopened','DifferentTabVisit'])await journey(scenario,async()=>{
      await reset({seed:true});await page.getByRole('button',{name:'Edit Existing A',exact:true}).click();const gate=hold();await submit();await until(()=>writeCalls===1);
      if(scenario==='DifferentTabVisit'){await page.getByRole('tab',{name:'Saved prompts',exact:true}).click();await page.getByRole('button',{name:'Edit Existing prompt',exact:true}).click();await page.getByLabel('Prompt name',{exact:true}).fill('Replacement visit');}
      else{await page.getByRole('button',{name:scenario==='SameEditorReopened'?'Edit Existing A':'Edit Existing B',exact:true}).click();await page.getByLabel('Project name',{exact:true}).fill('Replacement visit');}
      await complete(gate);const label=scenario==='DifferentTabVisit'?'Prompt name':'Project name';assert.equal(await page.getByLabel(label,{exact:true}).count(),1,'replacement visit remains open');assert.equal(await page.getByLabel(label,{exact:true}).inputValue(),'Replacement visit');
      assert.equal(saves()[0].method,'projects.save');return {preserved:true};
    });
    await journey('CommandDraftDuringSave',async()=>{
      await reset();await open('projects');const gate=hold();await submit();await until(()=>writeCalls===1);await page.evaluate(()=>window.qaCommand({id:'synthetic-loop',kind:'loop',prompt:'Command draft',provider:'codex',intervalMinutes:30,maxRuns:4}));await page.getByLabel('Task name',{exact:true}).waitFor();await complete(gate);
      assert.equal(await page.getByLabel('Task name',{exact:true}).count(),1);assert.equal(await page.getByLabel('Scheduled task prompt',{exact:true}).inputValue(),'Command draft');return {preserved:true};
    });
    await journey('SynchronousDoubleSubmit',async()=>{
      await reset();await open('projects');const gate=hold();await page.locator('.workbench-editor').evaluate(form=>{for(let i=0;i<2;i++)form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
      await until(()=>writeCalls>=1);await settled();gate.resolve();await until(()=>calls.some(call=>call.method==='qa.refresh'));await settled();assert.equal(saves().length,1);assert.equal(view().projects.length,1);return {saveCalls:saves().length};
    });
    await journey('SaveRejection',async()=>{
      await reset();await open('projects');const gate=hold();await submit();await until(()=>writeCalls===1);await page.getByLabel('Project name',{exact:true}).fill('Keep on rejection');gate.reject(Error('Synthetic write failure'));await page.getByRole('alert').waitFor();
      assert.equal(await page.getByLabel('Project name',{exact:true}).inputValue(),'Keep on rejection');assert.equal(calls.filter(call=>call.method==='qa.refresh').length,0);return {alert:await page.getByRole('alert').innerText()};
    });
    await journey('AcknowledgedCreateRefreshFailure',async()=>{
      await reset();await open('projects');const gate=hold();refreshFailure=true;await submit();await until(()=>writeCalls===1);await page.getByLabel('Project name',{exact:true}).fill('Keep after refresh failure');gate.resolve();await page.getByRole('alert').waitFor();
      assert.equal(await page.getByLabel('Project name',{exact:true}).count(),1,'newer draft remains after refresh rejection');assert.equal(await page.getByLabel('Project name',{exact:true}).inputValue(),'Keep after refresh failure');assert.match(await page.getByRole('alert').innerText(),/saved.*refresh/i);
      const id=view().projects[0].id;refreshFailure=false;await submit();await page.locator('.workbench-editor').waitFor({state:'detached'});assert.equal(saves()[1].payload.id,id);assert.equal(view().projects.length,1);return {idRetained:true};
    });
    await journey('UnchangedCreateRefreshFailure',async()=>{
      await reset();await open('projects');refreshFailure=true;await submit();await page.getByRole('alert').waitFor();assert.equal(await page.locator('.workbench-editor').count(),0);assert.match(await page.getByRole('alert').innerText(),/saved.*refresh/i);assert.equal(view().projects.length,1);return {alert:await page.getByRole('alert').innerText()};
    });
    await journey('EditDuringRefresh',async()=>{
      await reset();await open('projects');refreshGate=deferred();await submit();await until(()=>calls.some(call=>call.method==='qa.refresh'));await page.locator('.workbench-editor').waitFor({state:'detached'});
      // Keep the same component; a new editor visit owns its own error state.
      await page.evaluate(value=>window.qaValue(value),view());await page.getByRole('button',{name:'Edit Original projects',exact:true}).click();await page.getByLabel('Project name',{exact:true}).fill('During refresh');refreshFailure=true;refreshGate.resolve();await settled();assert.equal(await page.getByRole('alert').count(),0);assert.equal(await page.getByLabel('Project name',{exact:true}).inputValue(),'During refresh');return {preserved:true};
    });
    await journey('UnmountDuringRefresh',async()=>{
      await reset();await open('projects');refreshGate=deferred();await submit();await until(()=>calls.some(call=>call.method==='qa.refresh'));await page.evaluate(()=>window.qaUnmount());await page.getByText('Fixture unmounted',{exact:true}).waitFor();refreshFailure=true;refreshGate.resolve();await settled();assert.equal(await page.getByRole('alert').count(),0);return {retired:true};
    });
    await journey('RetiredError',async()=>{
      await reset();await open('projects');const gate=hold();await submit();await until(()=>writeCalls===1);await page.getByRole('tab',{name:'Saved prompts',exact:true}).click();gate.reject(Error('Retired project failure'));await until(()=>!writeGate);await settled();assert.equal(await page.getByRole('alert').count(),0);return {alerts:0};
    });
    await journey('UnmountedAcknowledgement',async()=>{
      await reset();await open('projects');const gate=hold();await submit();await until(()=>writeCalls===1);await page.evaluate(()=>window.qaUnmount());await page.getByText('Fixture unmounted',{exact:true}).waitFor();gate.resolve();await settled();await new Promise(resolve=>setTimeout(resolve,60));assert.equal(calls.filter(call=>call.method==='qa.refresh').length,0);assert.equal(view().projects.length,1);return {confirmedRecordRemains:true};
    });
    await journey('NarrowLayout',async()=>{await reset();await open('projects');await settled();const dimensions=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));assert.ok(dimensions.scrollWidth<=dimensions.width,JSON.stringify(dimensions));if(visuals){const gate=hold();await submit();await until(()=>writeCalls===1);await page.getByLabel('Project instructions',{exact:true}).fill('Newer unsaved instructions');await complete(gate);const visualDom=await page.evaluate(()=>({name:document.querySelector('[aria-label="Project name"]').value,instructions:document.querySelector('[aria-label="Project instructions"]').value,status:document.querySelector('[role=status]')?.textContent}));assert.equal(visualDom.instructions,'Newer unsaved instructions');assert.match(visualDom.status,/Earlier version saved/);report.visualDom=visualDom;const screenshot=await page.screenshot({type:'jpeg',quality:55,fullPage:true,animations:'disabled',timeout:10000});console.log('QA_VISUAL '+screenshot.toString('base64'));}return dimensions;});
    report.passed=selection.finish(report.checks)&&report.errors.length===0;
  }catch(error){report.failure=error.stack;report.passed=false;}
  finally {
    clearTimeout(watchdog);
    for(const gate of gates)gate.resolve();
    refreshGate?.resolve();
    let closed=!app;
    if(app){
      let closeTimer;
      try{await Promise.race([app.close(),new Promise((_,reject)=>{closeTimer=setTimeout(()=>reject(Error('Fixture close timed out')),7000);})]);closed=true;}
      catch(error){await killQaProcessTree(app.process());report.closeError=error.message;report.passed=false;}
      finally{clearTimeout(closeTimer);}
    }
    if(closed){
      try{
        await store?.queue;
        // Teardown only this invocation's fresh, unchanged system-temp root.
        assert.equal(path.dirname(output),path.resolve(os.tmpdir()));
        const info=await lstat(output);
        assert.ok(info.isDirectory()&&!info.isSymbolicLink());
        await rm(output,{recursive:true,force:true,maxRetries:0});
        report.scratchRemoved=true;
      }catch(error){report.cleanupError=error.message;report.passed=false;}
    }
  }
  return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const report=await qualifyLibraryDrafts({visuals:process.argv.includes('--visuals'),only:process.argv.includes('--layout-only')?'NarrowLayout':null});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;}
