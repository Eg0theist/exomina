// Production-built Notes, actual Scratchpad + Store, synthetic IPC and model boundaries.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {Scratchpad} from '../desktop/scratchpad.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
export async function qualifyNoteWorkRecovery({visuals=false}={}){
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-note-work-recovery-ui-');
 const report={output,scope:'Production-built Notes component in hidden Electron, actual Scratchpad and Store, synthetic IPC and model responses. Full App/main routing, real subscriptions and native input are not exercised.',checks:{},errors:[]};
 let app,page,pad,store,fault=null,ackFault=false,mode='complete',gate=null,request=null,calls=0,choices=0,serial=0,watchdog;const cancelled=[];
 const notify=()=>{if(page&&!page.isClosed())void page.evaluate(()=>window.qaEmit?.({type:'notes.changed'})).catch(()=>{});};
 const reset=async()=>{
  gate?.resolve();if(pad){pad.close();await pad.pending;}
  fault=null;ackFault=false;mode='complete';gate=null;request=null;calls=0;choices=0;cancelled.length=0;
  const directory=path.join(scratch,'data-'+(++serial));
  store=new Store(directory,{journal:true,writeState:async(...args)=>{if(fault){const error=fault;fault=null;throw Error(error);}return durableReplace(...args);}});await store.init();
  const realSave=store.save.bind(store);store.save=async(...args)=>{const rejected=ackFault;ackFault=false;const result=await realSave(...args);if(rejected)throw Error('Synthetic unconfirmed acknowledgement');return result;};
  pad=new Scratchpad({store,scope:()=>directory,emit:notify,cancel:id=>cancelled.push(id),choose:async()=>{choices++;return {text:'{"noteId":null}'};},execute:async value=>{
   calls++;request=value;await value.onStarted('synthetic-chat');
   if(mode==='held'){await gate.promise;return {text:'Late synthetic result'};}
   if(mode==='progress-failure'){fail();try{await pad.progress('synthetic-chat',{status:'continue',summary:'Unconfirmed new checkpoint',nextStep:'Read back output'});}catch{}return {text:'Handled synthetic rejection'};}
   await pad.progress('synthetic-chat',{status:'complete',summary:'Synthetic result verified',evidence:['Synthetic read-back passed']});return {text:'Verified'};
  }});
  await pad.configure({...pad.settings(),provider:'synthetic',enabled:true,onlyWhenIdle:false,maxSteps:3});
  const note=await pad.create();await pad.update({...note,title:'Synthetic notebook task',text:'Check the synthetic output',allowAI:true});
  const job=await pad.enqueue({id:note.id,text:note.text});job.steps=1;job.checkpoint='Earlier acknowledged checkpoint';await pad.save();
  await page.evaluate(()=>window.qaReset());await page.getByRole('button',{name:/^Work queue/}).click();await page.getByRole('button',{name:'Resume task',exact:true}).waitFor();
  return {note,job};
 };
 const fail=()=>{store.needsSnapshot=true;store.state.syntheticFault=(store.state.syntheticFault||0)+1;fault='Synthetic checkpoint failure';};
 const invoke=async({method,payload={}})=>{
  try{
   let value;
   if(method==='notes.view')value=pad.view();
   else if(method==='notes.save')value=await pad.update(payload);
   else if(method==='notes.enqueue')value=await pad.enqueue({id:payload.id,text:payload.text});
   else if(method==='notes.work.start')value=await pad.startItem(payload.id,{manual:true});
   else if(method==='notes.work.scan')value=await pad.scan(true);
   else if(method==='notes.work.retry-save')value=await pad.retryWorkSave();
   else if(method==='notes.work.settings')value=await pad.configure(payload);
   else if(method==='notes.work.pause')value=await pad.configure({...pad.settings(),enabled:false});
   else if(method==='notes.job.remove')value=await pad.removeJob(payload.id);
   else throw Error('Unexpected fixture IPC: '+method);
   return {value:structuredClone(value)};
  }catch(error){return {error:error.message};}
 };
 try{
  const native=`window.qaListeners=new Set();window.qaEmit=event=>{for(const fn of window.qaListeners)fn(event);};window.studio={invoke:async(method,payload={})=>{const reply=await window.qaCall({method,payload});if(reply.error)throw Error(reply.error);return reply.value;},onEvent:fn=>{window.qaListeners.add(fn);return()=>window.qaListeners.delete(fn);}};`;
  const normalize=file=>file.replaceAll('\\','/');
  const entry=`import 'qa-note-native';import React,{useState}from'react';import{createRoot}from'react-dom/client';import Scratchpad from ${JSON.stringify(normalize(path.join(root,'src/Scratchpad.jsx')))};${['theme.css','styles.css','mobile.css','refresh.css','shell-redesign.css','views-redesign.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')}
function Harness(){const[generation,setGeneration]=useState(0);window.qaReset=()=>setGeneration(value=>value+1);return React.createElement(Scratchpad,{key:generation,embedded:true,workspace:'Synthetic workspace',providers:[{id:'synthetic',name:'Synthetic AI',mode:'subscription'}],connections:[{id:'synthetic',connected:true}],onInsert:()=>{},onOpenChat:()=>{}});}createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));`;
  const started=performance.now();await build({root,configFile:false,logLevel:'error',plugins:[{name:'note-work-recovery-entry',resolveId:id=>['qa-note-native','qa-note-entry'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-note-native'?native:id==='\0qa-note-entry'?entry:undefined}],build:{outDir:path.join(scratch,'renderer'),rollupOptions:{input:'qa-note-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});report.componentBuildMs=performance.now()-started;
  await writeFile(path.join(scratch,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script src="entry.js"></script></body></html>');
  await mkdir(path.join(scratch,'profile'));const launcher=path.join(scratch,'launcher.cjs');
  await writeFile(launcher + '.json', JSON.stringify({
    profile: path.join(scratch,'profile'),
    rendererFile: path.join(scratch,'renderer/index.html')
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));new BrowserWindow({show:false,width:560,height:900,webPreferences:{backgroundThrottling:false}}).loadFile(launchData.rendererFile);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});watchdog=setTimeout(()=>killQaProcessTree(app.process()),180000);
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));await page.exposeFunction('qaCall',invoke);
  // Initial load waits for a synthetic service before the renderer is reloaded.
  pad=new Scratchpad({store:{state:{},save:async()=>{}}});await page.reload();
  const until=async check=>{const deadline=Date.now()+7000;while(!await check()){if(Date.now()>deadline)throw Error('Synthetic state observation timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
  const recovery=()=>page.getByRole('button',{name:'Retry work save',exact:true});
  const assertFailure=async()=>{await recovery().waitFor();await until(()=>recovery().isEnabled());assert.equal(await page.getByRole('alert').count(),1);assert.equal(pad.view().activeId,null);assert.equal(pad.view().scanning,false);assert.equal(pad.settings().enabled,false);};
  const retry=async()=>{await recovery().click();await recovery().waitFor({state:'detached'});assert.match((await page.getByRole('status').allTextContents()).join(' '),/Work state saved/);assert.equal(pad.settings().enabled,false);};
  const journey=async(name,work)=>{console.log('QA_START '+name);try{report.checks[name]={passed:true,...await work()};}catch(error){report.checks[name]={passed:false,error:error.stack};}console.log(JSON.stringify({journey:name,...report.checks[name]}));};
  await journey('FailedStartRetryAndExplicitResume',async()=>{
   const{job}=await reset();fail();await page.getByRole('button',{name:'Resume task',exact:true}).click();await assertFailure();assert.equal(calls,0);
   fail();await recovery().click();await assertFailure();assert.equal(calls,0);
   await page.getByText('Progress & evidence',{exact:true}).click();assert.equal(await page.getByText('Earlier acknowledged checkpoint',{exact:true}).count(),1);
   report.visualDom={notice:await page.getByRole('alert').innerText(),buttons:await page.getByRole('button').allTextContents(),...await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}))};assert.ok(report.visualDom.scrollWidth<=report.visualDom.width,JSON.stringify(report.visualDom));
   if(visuals){const screenshot=await page.screenshot({type:'jpeg',quality:45,animations:'disabled'});console.log('QA_VISUAL '+screenshot.toString('base64'));}
   await retry();assert.equal(calls,0);assert.equal(await page.getByLabel('Run approved notes automatically').isChecked(),false);
   await page.getByRole('button',{name:'Resume task',exact:true}).click();await until(()=>job.status==='complete');await pad.pending;assert.equal(calls,1);return {executions:1,saveOnlyRetryExecutions:0,checkpointRetained:true};
  });
  await journey('FailedScanRetryDoesNotPlan',async()=>{
   await reset();fail();await page.getByRole('button',{name:'Pick an idea from approved notes',exact:true}).click();await assertFailure();assert.equal(choices,0);await retry();assert.equal(choices,0);
   await page.getByRole('button',{name:'Pick an idea from approved notes',exact:true}).click();await until(()=>choices===1&&!pad.view().scanning);assert.equal(calls,0);return {choicesAfterExplicitPick:choices};
  });
  await journey('HandledProgressFailureStopsContinuation',async()=>{
   const{job}=await reset();mode='progress-failure';await page.getByRole('button',{name:'Resume task',exact:true}).click();await assertFailure();await pad.pending;assert.equal(calls,1);assert.equal(job.checkpoint,'Earlier acknowledged checkpoint');await retry();assert.equal(calls,1);return {executions:1,checkpointRetained:true};
  });
  await journey('ConcurrentQueueFailureWaitsForLateResult',async()=>{
   const{job}=await reset();mode='held';gate=deferred();await page.getByRole('button',{name:'Resume task',exact:true}).click();await until(()=>request!==null&&job.conversationId==='synthetic-chat');
   await page.getByRole('button',{name:'Your notes',exact:true}).click();fail();await page.getByRole('button',{name:'Queue as task',exact:true}).click();await page.getByRole('button',{name:/^Work queue/}).click();await recovery().waitFor();assert.equal(await recovery().isDisabled(),true);assert.match((await page.getByRole('status').allTextContents()).join(' '),/Waiting for pending note work/);
   await request.onStarted('late-synthetic-chat');assert.ok(cancelled.includes('late-synthetic-chat'));gate.resolve();await pad.pending;await until(()=>recovery().isEnabled());assert.equal(calls,1);assert.equal(job.status,'paused');await retry();assert.equal(calls,1);return {executions:1,recoveryWaited:true,lateChatCancelled:true};
  });
  await journey('LostAcknowledgementRemainsPausedAfterReopen',async()=>{
   const{job}=await reset();ackFault=true;await page.getByRole('button',{name:'Resume task',exact:true}).click();await assertFailure();assert.equal(calls,0);await retry();
   const reopened=new Store(store.dir,{journal:true});await reopened.init();assert.equal(reopened.state.scratchpad.settings.enabled,false);assert.equal(reopened.state.scratchpad.jobs.find(item=>item.id===job.id).status,'paused');assert.equal(reopened.state.scratchpad.workPersistenceFailure,undefined);return {executions:0,reopenedPaused:true};
  });
  report.passed=Object.keys(report.checks).length===5&&Object.values(report.checks).every(check=>check.passed)&&report.errors.length===0;
 }catch(error){report.failure=error.stack;report.passed=false;}
 finally{
  clearTimeout(watchdog);
  gate?.resolve();
  try {
   pad?.close();
   await pad?.pending;
   await store?.queue;
  } catch (error) {
   report.teardownError = error.message;
   report.passed = false;
  }
  if (app) {
   let timer;
   try {
    const deadline = new Promise((_, reject) => {
     timer = setTimeout(() => reject(Error('Fixture close timed out')), 7000);
    });
    await Promise.race([app.close(), deadline]);
   } catch (error) {
    await killQaProcessTree(app.process());
    report.closeError = error.message;
    report.passed = false;
   } finally {
    clearTimeout(timer);
   }
  }
  await finish(report);
 }
 return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const report=await qualifyNoteWorkRecovery({visuals:process.argv.includes('--visuals')});console.log('QA_REPORT '+JSON.stringify(report));if(!report.passed)process.exitCode=1;}
