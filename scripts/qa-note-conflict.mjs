// Real Notes component and Scratchpad/Store; only IPC, clipboard and external edits are synthetic.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {Scratchpad} from '../desktop/scratchpad.mjs';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
export async function qualifyNoteConflict({baseline=false,visuals=false}={}){
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-note-conflict-');
 const report={output,baseline,scope:'Production-built Notes in hidden Electron, actual Scratchpad and Store, synthetic IPC/clipboard/external edits. No full main, native input, real accounts or network.',checks:{},errors:[]};
 let app,page,pad,store,serial=0,saveGate=null,readGate=null,readFailure=false,writeFailure=false,lostReply=false,watchdog;
 const calls=[],insertions=[];let inFlight=0;
 const until=async check=>{const end=Date.now()+7000;while(!await check()){if(Date.now()>end)throw Error('Synthetic observation timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
 const invoke=async({method,payload={}})=>{
  inFlight++;calls.push({method,payload:structuredClone(payload)});
  try{
   let value;
   if(method==='notes.view'){
    if(readFailure){readFailure=false;throw Error('Synthetic read failure');}
    value=structuredClone(pad.view());
    if(readGate){const gate=readGate;readGate=null;gate.ready.resolve();await gate.release.promise;}
   }else if(method==='notes.save'){
    if(saveGate){const gate=saveGate;saveGate=null;gate.ready.resolve();await gate.release.promise;}
    if(writeFailure){writeFailure=false;throw Error('Synthetic write unavailable');}
    value=await pad.update(payload);
    if(lostReply){lostReply=false;throw Error('Synthetic lost acknowledgement');}
   }else if(method==='notes.create')value=await pad.create();
   else if(method==='notes.remove')value=await pad.remove(payload.id);
   else throw Error('Unexpected fixture IPC: '+method);
   return {value:structuredClone(value)};
  }catch(error){return {error:error.message};}finally{inFlight--;}
 };
 const reset=async()=>{
  await page.evaluate(()=>window.qaHide());await page.locator('.scratchpad-panel').waitFor({state:'detached'});await until(()=>inFlight===0);
  if(pad)pad.close();
  saveGate=null;readGate=null;readFailure=false;writeFailure=false;lostReply=false;
  store=new Store(path.join(scratch,'data-'+(++serial)));await store.init();
  pad=new Scratchpad({store});
  const other=await pad.create();await pad.update({...other,title:'Other note',text:'Other saved body'});
  const note=await pad.create();await pad.update({...note,title:'Original title',text:'Original body\n',allowAI:false});
  calls.length=0;insertions.length=0;
  await page.evaluate(()=>window.qaReset());
  await until(async()=>await page.getByLabel('Note title',{exact:true}).inputValue()==='Original title');
  return {note:structuredClone(note),other:structuredClone(other)};
 };
 const draftText='Local draft\n\nCafé 🌙\n  keep whitespace  \n';
 const conflict=async()=>{
  const {note,other}=await reset();
  const gate=saveGate={ready:deferred(),release:deferred()};
  await page.getByLabel('Note text',{exact:true}).fill(draftText);await gate.ready.promise;
  const external=await pad.update({...note,title:'Saved elsewhere',text:'External saved version\n',allowAI:true});
  gate.release.resolve();await page.getByRole('button',{name:'Retry save',exact:true}).waitFor();
  assert.equal(await page.getByLabel('Note text',{exact:true}).inputValue(),draftText);
  return {note,other,external:structuredClone(external)};
 };
 const journey=async(name,work)=>{console.log('QA_START '+name);try{report.checks[name]={passed:true,...await work()};}catch(error){report.checks[name]={passed:false,error:error.stack};}console.log(JSON.stringify({journey:name,...report.checks[name]}));};
 const capture=async name=>{
  report.screens||=[];report.screens.push({name,...await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,text:document.querySelector('.scratchpad-panel')?.innerText}))});
  if(visuals){const file=path.join(output,name+'.png');await page.screenshot({path:file,animations:'disabled'});report.screens.at(-1).file=file;}
 };
 try{
  if(!baseline){await build({root,logLevel:'error',build:{outDir:path.join(scratch,'app-renderer')}});report.productionRendererBuild=true;}
  const native="window.qaListeners=new Set();window.qaEmit=event=>{for(const fn of window.qaListeners)fn(event);};window.qaClipboard=[];window.qaCopyFails=false;document.execCommand=command=>{if(command!=='copy')throw Error('Unexpected clipboard command');if(window.qaCopyFails)return false;window.qaClipboard.push(document.activeElement.value);return true;};window.studio={invoke:async(method,payload={})=>{const reply=await window.qaCall({method,payload});if(reply.error)throw Error(reply.error);return reply.value;},onEvent:fn=>{window.qaListeners.add(fn);return()=>window.qaListeners.delete(fn);}};";
  const normalize=file=>file.replaceAll('\\','/');
  const entry=`import 'qa-note-native';import React,{useState}from'react';import{createRoot}from'react-dom/client';import Scratchpad from ${JSON.stringify(normalize(path.join(root,'src/Scratchpad.jsx')))};${['theme.css','styles.css','mobile.css','refresh.css','shell-redesign.css','views-redesign.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')}
function Harness(){const[generation,setGeneration]=useState(0),[visible,setVisible]=useState(true);window.qaReset=()=>{setVisible(true);setGeneration(value=>value+1);};window.qaHide=()=>setVisible(false);return visible?React.createElement(Scratchpad,{key:generation,embedded:true,onInsert:text=>window.qaInsert(text),onOpenChat:()=>{}}):null;}createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));`;
  await build({root,configFile:false,logLevel:'error',plugins:[{name:'note-conflict-entry',resolveId:id=>['qa-note-native','qa-note-entry'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-note-native'?native:id==='\0qa-note-entry'?entry:undefined}],build:{outDir:path.join(scratch,'renderer'),rollupOptions:{input:'qa-note-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
  report.componentBuild=true;
  await writeFile(path.join(scratch,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script src="entry.js"></script></body></html>');
  await mkdir(path.join(scratch,'profile'));const launcher=path.join(scratch,'launcher.cjs');
  await writeFile(launcher + '.json', JSON.stringify({
    profile: path.join(scratch,'profile'),
    rendererFile: path.join(scratch,'renderer/index.html')
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));new BrowserWindow({show:false,width:560,height:1000,webPreferences:{backgroundThrottling:false}}).loadFile(launchData.rendererFile);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});watchdog=setTimeout(()=>killQaProcessTree(app.process()),180000);
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.exposeFunction('qaCall',invoke);await page.exposeFunction('qaInsert',text=>insertions.push(text));
  pad=new Scratchpad({store:{state:{},save:async()=>{}}});await page.reload();
  if(baseline){
   await journey('ConflictBlocksEveryExit',async()=>{
    const {note,other,external}=await conflict();
    await page.getByRole('button',{name:'Retry save',exact:true}).click();
    await until(async()=>await page.getByRole('button',{name:'Retry save',exact:true}).getAttribute('aria-disabled')==='false');
    for(const label of ['Close notes','New note','Add to next message']){await page.getByRole('button',{name:label,exact:true}).click();await until(async()=>await page.getByLabel('Note text',{exact:true}).isEnabled());}
    await page.getByLabel('Choose note',{exact:true}).selectOption(other.id);await until(async()=>await page.getByLabel('Note text',{exact:true}).isEnabled());
    assert.equal(await page.getByLabel('Choose note',{exact:true}).inputValue(),note.id);assert.equal(await page.getByLabel('Note text',{exact:true}).inputValue(),draftText);
    assert.deepEqual(pad.data().notes.find(item=>item.id===note.id),external);assert.equal(insertions.length,0);assert.equal(pad.data().notes.length,2);
    const saves=calls.filter(call=>call.method==='notes.save');assert.equal(saves.length,6);assert.ok(saves.every(call=>call.payload.revision===note.revision));
    assert.equal(await page.getByRole('button',{name:'Review saved version',exact:true}).count(),0);
    await capture('baseline-blocked');return {rejectedSaveAttempts:saves.length,oldRevision:note.revision,currentRevision:external.revision,draftRetained:true,navigationBlocked:true,noRecoveryControl:true};
   });
  }else{
   const review=()=>page.getByRole('button',{name:'Review saved version',exact:true});
   const discard=()=>page.getByRole('button',{name:'Discard draft and reload',exact:true});
   const editor=()=>page.getByLabel('Note text',{exact:true});
   const saved=async text=>{await until(async()=>await editor().inputValue()===text&&await page.locator('.scratchpad-save [role=status]').innerText()==='Saved');};
   const unchanged=async expected=>{assert.equal(await editor().inputValue(),draftText);assert.deepEqual(pad.data().notes.find(note=>note.id===expected.id),expected);};
   await journey('CopyReviewCancelAndExplicitReload',async()=>{
    const {note,other,external}=await conflict();
    const writesBefore=calls.filter(call=>call.method==='notes.save').length;
    await page.getByRole('button',{name:'Copy draft',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.qaClipboard.at(-1)),'Original title\n\n'+draftText);
    await review().click();await discard().waitFor();await unchanged(external);
    assert.equal(await page.locator('.scratchpad-recovery pre').textContent(),external.text);
    assert.match(await page.locator('.scratchpad-recovery').innerText(),/AI access: allowed/);
    await capture('review-conflict');
    await page.getByRole('button',{name:'Keep editing',exact:true}).click();await review().waitFor();await unchanged(external);
    await review().click();await discard().click();await saved(external.text);
    assert.equal(await page.getByLabel('Note title',{exact:true}).inputValue(),external.title);
    assert.equal(await page.getByRole('checkbox',{name:/Allow AI to read/}).isChecked(),true);
    assert.equal(calls.filter(call=>call.method==='notes.save').length,writesBefore,'recovery never writes');
    await page.getByLabel('Choose note',{exact:true}).selectOption(other.id);await saved(other.text);
    await page.getByLabel('Choose note',{exact:true}).selectOption(note.id);await saved(external.text);
    await editor().fill('Resolved edit after reload');await saved('Resolved edit after reload');
    assert.equal(pad.data().notes.find(item=>item.id===note.id).text,'Resolved edit after reload');
    const reopened=new Store(store.dataDir||path.join(scratch,'data-'+serial));await reopened.init();
    assert.equal(reopened.state.scratchpad.notes.find(item=>item.id===note.id).text,'Resolved edit after reload');
    return {draftCopiedExactly:true,reviewAndCancelReadOnly:true,navigationRecovered:true,newEditsPersisted:true};
   });
   await journey('ChangedSavedVersionRequiresNewConfirmation',async()=>{
    const {external}=await conflict();await review().click();await discard().waitFor();
    const newest=await pad.update({...external,title:'Newest saved title',text:'Newest saved body',allowAI:false});
    await discard().click();await until(async()=>await page.locator('.scratchpad-recovery').innerText().then(text=>text.includes('changed again')));
    await unchanged(newest);assert.equal(await page.locator('.scratchpad-recovery pre').innerText(),newest.text);
    await capture('changed-again');await discard().click();await saved(newest.text);return {reconfirmationRequired:true};
   });
   await journey('FailedReviewAndConfirmationKeepDraft',async()=>{
    const {external}=await conflict();readFailure=true;await review().click();
    await page.locator('.scratchpad-recovery [role=alert]').waitFor();await unchanged(external);assert.equal(await discard().count(),0);
    await review().click();await discard().waitFor();readFailure=true;await discard().click();
    await page.locator('.scratchpad-recovery [role=alert]').waitFor();await unchanged(external);
    await discard().click();await saved(external.text);return {failedReadsPreserve:true,explicitReadRetryRecovers:true};
   });
   await journey('ClipboardFailureNeverDiscards',async()=>{
    const {external}=await conflict();await page.evaluate(()=>{window.qaCopyFails=true;});
    await page.getByRole('button',{name:'Copy draft',exact:true}).click();
    assert.match(await page.locator('.scratchpad-recovery').innerText(),/Copy failed/);await unchanged(external);
    await page.evaluate(()=>{window.qaCopyFails=false;});await review().click();await discard().click();await saved(external.text);
    return {manualCopyFallback:true,copyNotRequiredToDiscard:true};
   });
   await journey('DeletedNoteCanBeClosedWithoutRecreation',async()=>{
    const {note,other}=await conflict();await pad.remove(note.id);await review().click();
    const close=page.getByRole('button',{name:'Discard draft and close',exact:true});await close.waitFor();
    assert.equal(await editor().inputValue(),draftText);await capture('deleted-note');await close.click();
    await editor().waitFor({state:'detached'});assert.equal(pad.data().notes.length,1);assert.equal(pad.data().notes[0].id,other.id);
    await page.getByLabel('Choose note',{exact:true}).selectOption(other.id);await saved(other.text);return {noRecreation:true,navigationRecovered:true};
   });
   await journey('DeletionBetweenReviewAndConfirmationRequiresReview',async()=>{
    const {note}=await conflict();await review().click();await discard().waitFor();await pad.remove(note.id);await discard().click();
    await page.getByRole('button',{name:'Discard draft and close',exact:true}).waitFor();assert.equal(await editor().inputValue(),draftText);
    assert.match(await page.locator('.scratchpad-recovery').innerText(),/changed again/);return {draftRetainedUntilNewConfirmation:true};
   });
   await journey('LostAcknowledgementReconcilesExactSavedDraft',async()=>{
    const {note}=await reset();lostReply=true;await editor().fill(draftText);await review().waitFor();
    assert.equal(pad.data().notes.find(item=>item.id===note.id).text,draftText);await review().click();await saved(draftText);
    assert.equal(calls.filter(call=>call.method==='notes.save').length,1);assert.equal(await discard().count(),0);return {savedWithoutSecondWrite:true};
   });
   await journey('TransientWriteFailureStillRetriesNormally',async()=>{
    await reset();writeFailure=true;await editor().fill(draftText);await review().waitFor();
    await page.getByRole('button',{name:'Retry save',exact:true}).click();await saved(draftText);assert.equal(await review().count(),0);
    assert.equal(calls.filter(call=>call.method==='notes.save').length,2);return {ordinaryRetryPreserved:true};
   });
   await journey('DelayedReviewCannotEraseNewTyping',async()=>{
    const {external}=await conflict();const gate=readGate={ready:deferred(),release:deferred()};
    await review().click();await gate.ready.promise;await editor().fill('Newer local draft');gate.release.resolve();
    await review().waitFor();assert.equal(await editor().inputValue(),'Newer local draft');assert.equal(await discard().count(),0);
    assert.deepEqual(pad.data().notes.find(note=>note.id===external.id),external);return {newTypingOwnsEditor:true};
   });
   await journey('DelayedConfirmationCannotEraseNewTyping',async()=>{
    const {external}=await conflict();await review().click();await discard().waitFor();const gate=readGate={ready:deferred(),release:deferred()};
    await discard().click();await gate.ready.promise;await editor().fill('Typed during confirmation');gate.release.resolve();
    await review().waitFor();assert.equal(await editor().inputValue(),'Typed during confirmation');assert.equal(await discard().count(),0);
    assert.deepEqual(pad.data().notes.find(note=>note.id===external.id),external);return {confirmationInvalidated:true};
   });
   await journey('CancelledPendingConfirmationCannotDiscard',async()=>{
    const {external}=await conflict();await review().click();await discard().waitFor();const gate=readGate={ready:deferred(),release:deferred()};
    await discard().click();await gate.ready.promise;await page.getByRole('button',{name:'Keep editing',exact:true}).click();gate.release.resolve();
    await review().waitFor();await unchanged(external);assert.equal(await discard().count(),0);return {cancelInvalidatesRead:true};
   });
   await journey('KeyboardReviewCancelAndReloadRetainFocus',async()=>{
    const {external}=await conflict();await review().focus();await page.keyboard.press('Enter');await discard().waitFor();
    assert.equal(await review().evaluate(element=>element===document.activeElement),true);
    await page.getByRole('button',{name:'Keep editing',exact:true}).focus();await page.keyboard.press('Enter');
    assert.equal(await editor().evaluate(element=>element===document.activeElement),true);await unchanged(external);
    await review().focus();await page.keyboard.press('Enter');await discard().waitFor();await discard().focus();await page.keyboard.press('Enter');
    await saved(external.text);await until(()=>editor().evaluate(element=>element===document.activeElement));return {keyboardFocusRetained:true};
   });
   await journey('RetrySupersedesPendingRecoveryRead',async()=>{
    await reset();writeFailure=true;await editor().fill(draftText);await review().waitFor();const gate=readGate={ready:deferred(),release:deferred()};
    await review().click();await gate.ready.promise;await page.getByRole('button',{name:'Retry save',exact:true}).click();await saved(draftText);gate.release.resolve();
    await until(()=>inFlight===0);await saved(draftText);assert.equal(await discard().count(),0);return {lateReadCannotUndoRetry:true};
   });
   await journey('LateReviewAfterUnmountCannotChangeStoredNote',async()=>{
    const {external}=await conflict();const gate=readGate={ready:deferred(),release:deferred()};
    await review().click();await gate.ready.promise;await page.evaluate(()=>window.qaHide());gate.release.resolve();
    await page.locator('.scratchpad-panel').waitFor({state:'detached'});assert.deepEqual(pad.data().notes.find(note=>note.id===external.id),external);
    return {unmountedReadIgnored:true};
   });
  }
  report.passed=Object.keys(report.checks).length>0&&Object.values(report.checks).every(check=>check.passed)&&report.errors.length===0;
 }catch(error){report.fatal=error.stack;report.passed=false;}
 finally{
  clearTimeout(watchdog);
  saveGate?.release.resolve();
  readGate?.release.resolve();
  pad?.close();
  try {
   if (app) {
    await app.close();
    report.appClosed = true;
   }
   await store?.queue;
  } catch (error) {
   report.closeError = error.message;
   report.passed = false;
  }
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){const report=await qualifyNoteConflict({baseline:process.argv.includes('--baseline'),visuals:process.argv.includes('--visuals')});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;}
