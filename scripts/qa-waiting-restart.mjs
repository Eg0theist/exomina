// Graceful App/service restart qualification; production renderer, synthetic IPC.
// No whole-main/profile-security, crash-recovery or native-provider claim.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyWaitingRestart({visuals=false,failAfterOwnedLaunch=false,probeForbiddenOnClose=false}={}){
 const output=await mkdtemp(path.join(os.tmpdir(),'exomina-waiting-restart-'));
 const profile=path.join(output,'data'),dist=path.join(output,'dist');
 const report={scope:'Three fresh hidden Electron processes, same synthetic journal Store and real Workbench/AgentTriggers/Scratchpad/LibrarySearch. Production App, synthetic IPC and task execution. Graceful drained restart only; production main, security readiness, native delivery, crash recovery and unsaved-draft durability are unqualified.',output,checks:{},processes:[],errors:[]};
 let app,page,timedOut=false;
 // Finish cancellation and bounded shutdown before the discovered test deadline.
 const requestOwnedExit=reason=>{
   if(!app)return;
   const entry=report.processes.at(-1);if(entry?.forcedExitRequested)return;
   if(entry){entry.forcedExitRequested=true;entry.forcedExitReason=reason;}
   // Ask only the still-connected owned main to exit itself. Never kill a PID
   // discovered from a log, nor mistake the launcher for the Store writer.
   void app.evaluate(({app})=>app.exit(1)).catch(error=>{if(entry)entry.forcedExitObservation=error.message;});
 };
 const deadline=setTimeout(()=>{timedOut=true;requestOwnedExit('qualification deadline');},90000);
 const noteText='Acknowledged restart note café 🧭',instructions='Acknowledged restart project 🛰',searchText='RESTARTNEEDLE café 🛰';
 const until=async(read,accept)=>{const end=Date.now()+10000;let value;do{assert.equal(timedOut,false,'Qualification deadline exceeded');value=await read();if(accept(value))return value;await new Promise(resolve=>setTimeout(resolve,30));}while(Date.now()<end);throw Error('Observation timed out: '+JSON.stringify(value));};
 const snapshot=()=>app.evaluate(()=>({
   fixture:qa.fixture,project:qa.workbench.project(qa.ids.project),schedules:qa.store.state.schedules,
   trigger:qa.store.state.agentTriggers.find(item=>item.id===qa.ids.trigger),notes:qa.notes.view().notes,
   content:qa.store.conversation('content-hit').messages,chatIds:qa.store.state.conversations.filter(chat=>chat.private!==true).map(chat=>chat.id),
   inbox:qa.agent.inbox(),budget:qa.agent.runsToday(),watching:qa.agent.view().watching.length,executions:qa.executions.slice(),
 }));
 const inspect=async(name,target)=>{
   if(!visuals)return;
   await target?.scrollIntoViewIfNeeded();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const base64=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:960}).toJPEG(50).toString('base64')));
   console.log('QA_VISUAL '+name+' '+base64);
 };
 const readAudit=async entry=>{
   const rows=(await readFile(entry.auditFile,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
   entry.audit=rows;
   const ready=rows.filter(row=>row.kind==='ready');assert.equal(ready.length,1);assert.equal(ready[0].pid,entry.mainPid);assert.equal(path.resolve(ready[0].storeDir),path.resolve(profile));
   entry.forbiddenMethods=rows.filter(row=>row.kind==='ipc').map(row=>row.method);
   entry.dispatches=rows.filter(row=>row.kind==='dispatch').map(row=>row.taskId);
   entry.closeCalls=rows.filter(row=>row.kind==='close').length;
   assert.deepEqual(entry.forbiddenMethods,[],'Forbidden work IPC must remain absent through process shutdown');
   assert.deepEqual(entry.dispatches,entry.launch===3?[report.checks.explicitRepairs?.linkedTaskId]:[]);
   if(entry.launch===1&&report.checks.acknowledgedState)for(const method of ['projects.save','notes.save','workbench.remove'])assert.ok(rows.some(row=>row.kind==='ack'&&row.method===method),'Missing acknowledgment: '+method);
   if(entry.launch===2&&report.checks.explicitRepairs)for(const method of ['schedules.toggle','schedules.save','agent.saveTrigger'])assert.ok(rows.some(row=>row.kind==='ack'&&row.method===method),'Missing acknowledgment: '+method);
 };
 const close=async()=>{
   if(!app)return;
   const instance=app,child=instance.process(),entry=report.processes.at(-1);
   let backendError,closeError;entry.forcedExitRequested??=false;
   const hasExited=()=>child.exitCode!==null||child.signalCode!==null;
   const exited=hasExited()?Promise.resolve():new Promise(resolve=>child.once('exit',resolve));
   const terminate=()=>requestOwnedExit('shutdown deadline');
   const killTimer=setTimeout(()=>{timedOut=true;terminate();},6000);
   let boundTimer;
   try{
     try{
       entry.preCloseForbiddenMethods=await instance.evaluate(()=>globalThis.qa?qa.calls.filter(call=>call.method==='chat.send'||call.method.startsWith('notes.work.')||call.method==='notes.enqueue').map(call=>call.method):[]);
       entry.backendClosed=await instance.evaluate(async(_electron,probe)=>{if(globalThis.qa){await qa.close();globalThis.qaClosed=true;if(probe)await qa.invoke(null,'notes.enqueue');}return globalThis.qaClosed===true;},probeForbiddenOnClose);
     }catch(error){backendError=error;entry.backendClosed=false;}
     try{
       await Promise.race([instance.close(),new Promise((_,reject)=>{boundTimer=setTimeout(()=>reject(Error('Electron closure deadline exceeded')),8000);})]);
     }catch(error){closeError=error;terminate();}
     let exitTimer;
     try{await Promise.race([exited,new Promise((_,reject)=>{exitTimer=setTimeout(()=>reject(Error('Direct Electron child exit remains unverified')),2000);})]);}
     finally{clearTimeout(exitTimer);}
     // Read-only signal-zero probe for this live connection's writer identity.
     // ESRCH is observed absence; EPERM or any other error is an immediate failure.
     // PID reuse conservatively fails this check; it cannot authorize a kill.
     const end=Date.now()+2000;
     for(;;){
       try{process.kill(entry.mainPid,0);}
       catch(error){if(error.code!=='ESRCH')throw error;entry.writerExited=true;break;}
       if(Date.now()>=end)throw Error('Store writer exit remains unverified');
       await new Promise(resolve=>setTimeout(resolve,20));
     }
   }finally{
     clearTimeout(boundTimer);clearTimeout(killTimer);
     entry.exitCode=child.exitCode;entry.signal=child.signalCode;entry.exited=hasExited();
     if(backendError)entry.backendCloseError=backendError.message;
     if(closeError)entry.closeError=closeError.message;
     // Every error still records the direct child's observed outcome.
     app=null;page=null;
   }
   assert.equal(entry.exited,true);assert.equal(entry.writerExited,true);assert.equal(entry.forcedExitRequested,false,'Forced exit is not graceful qualification');assert.equal(entry.exitCode,0);assert.equal(entry.signal,null);
   assert.equal(entry.backendClosed,true);await readAudit(entry);assert.equal(entry.closeCalls,1);
   if(backendError)throw backendError;if(closeError)throw closeError;
 };
 const launch=async resume=>{
   assert.equal(timedOut,false,'Qualification deadline exceeded');
   assert.ok(report.processes.every(entry=>entry.exited),'Previous process must exit before relaunch');
   const launchNumber=report.processes.length+1,auditFile=path.join(output,'process-'+launchNumber+'.jsonl');
   const preload=path.join(output,'preload.cjs'),launcher=path.join(output,resume?'resume.cjs':'seed.cjs');
   await writeFile(preload,"const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('studio:event',listener);return()=>ipcRenderer.removeListener('studio:event',listener)}});");
   await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(output,'browser-profile'))});app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));
const{waitingBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-waiting-backend.mjs')).href)});
const{appendFileSync}=require('node:fs');
globalThis.qaAudit=event=>appendFileSync(${JSON.stringify(auditFile)},JSON.stringify(event)+'\\n');
const observe=event=>{if(event.kind!=='ipc'||event.method==='chat.send'||event.method.startsWith('notes.work.')||event.method==='notes.enqueue')qaAudit(event);};
let window;globalThis.qa=await waitingBackend({profile:${JSON.stringify(profile)},resume:${JSON.stringify(resume)},observe,emit:event=>window?.webContents.send('studio:event',event)});
qaAudit({kind:'ready',pid:process.pid,storeDir:qa.store.dir});
await qa.workbench.start();await qa.workbench.tick();await qa.store.queue;globalThis.qaStartupEvaluated=true;
ipcMain.handle('qa:invoke',async(event,method,payload)=>{const result=await qa.invoke(event.sender,method,payload);if(['projects.save','notes.save','workbench.remove','schedules.toggle','schedules.save','agent.saveTrigger'].includes(method))qaAudit({kind:'ack',method});return result;});
window=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload:${JSON.stringify(preload)},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
await window.loadFile(${JSON.stringify(path.join(dist,'index.html'))});
app.on('before-quit',event=>{if(globalThis.qaClosed)return;event.preventDefault();qa.close().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)});});
globalThis.qaWindowReady=true;
})().catch(error=>{console.error(error);app.exit(1)});`);
   const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
   for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
   app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
   const child=app.process();
   report.processes.push({launch:launchNumber,pid:child.pid,launcherPid:child.pid,resume,requestedProfile:path.resolve(profile),auditFile});
   const entry=report.processes.at(-1);entry.mainPid=await app.evaluate(()=>process.pid);
   entry.processRelation=entry.mainPid===entry.launcherPid?'same-process':'separate-launcher-and-writer';
   assert.equal(timedOut,false,'Qualification deadline exceeded');
   await until(()=>app.evaluate(()=>globalThis.qaStartupEvaluated===true&&globalThis.qaWindowReady===true),ready=>ready===true);entry.backendReady=true;entry.windowReady=true;
   if(failAfterOwnedLaunch)throw Error('Synthetic qualification failure after process ownership');
   page=await app.firstWindow();page.setDefaultTimeout(10000);page.on('pageerror',error=>report.errors.push(error.message));
   await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
   report.processes.at(-1).canonicalProfile=await realpath(profile);
   await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
   assert.equal(await app.evaluate(()=>globalThis.qaStartupEvaluated),true);
   assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isVisible())),false);
 };
 const library=()=>page.getByRole('button',{name:'Library',exact:true}).click();
 const tasks=async()=>{await library();await page.getByRole('tab',{name:'Scheduled tasks',exact:true}).click();};
 const card=name=>page.locator('.workbench-card').filter({has:page.getByRole('heading',{name,exact:true})});
 const settings=async()=>{await page.keyboard.press('Control+,');const search=page.getByRole('searchbox',{name:'Search settings',exact:true});await search.fill('local AI');await search.press('Enter');await page.locator('#settings-local-ai').waitFor();};
 const notes=async()=>{await page.getByRole('button',{name:'Exomina home',exact:true}).click();await page.locator('[data-chat-id="title-hit"] .chat-open').click();await page.locator('.notes-toggle:visible').click();const panel=page.getByRole('dialog',{name:'Notes',exact:true});await panel.waitFor();await panel.getByRole('button',{name:'Your notes',exact:true}).click();return panel;};
 const record=(name,values)=>{report.checks[name]={passed:true,...values};console.log(JSON.stringify({journey:name,...report.checks[name]}));};
 try{
   const start=performance.now();await build({root,logLevel:'error',build:{outDir:dist,emptyOutDir:false}});
   report.build={elapsedMs:performance.now()-start,indexSha256:createHash('sha256').update(await readFile(path.join(dist,'index.html'))).digest('hex')};
   await launch(false);
   await library();await card('Referenced project').getByRole('button',{name:'Edit Referenced project',exact:true}).click();
   await page.getByLabel('Project instructions',{exact:true}).fill(instructions);await page.getByRole('button',{name:'Save',exact:true}).click();await page.locator('.workbench-editor').waitFor({state:'detached'});
   const panel=await notes();await panel.getByLabel('Note text',{exact:true}).fill(noteText);await page.locator('.notes-toggle:visible').click();await panel.waitFor({state:'detached'});
   await tasks();await card('Retiring task').getByRole('button',{name:'Remove task Retiring task',exact:true}).click();await page.getByRole('heading',{name:'Retiring task',exact:true}).waitFor({state:'detached'});
   await card('Legacy missing project').getByText('Blocked: project missing',{exact:true}).waitFor();
   // Deliberately overdue: an explicit real tick must not claim or run it on load.
   await app.evaluate(async(_electron,text)=>{qa.store.conversation('content-hit').messages[0].content=text;qa.store.state.schedules.find(task=>task.id===qa.ids.legacy).nextRun='2020-01-01T00:00:00.000Z';await qa.store.save();await qa.workbench.tick();await qa.store.queue;},searchText);
   const saved=await snapshot();
   assert.deepEqual(saved.schedules.map(task=>task.id).sort(),[saved.fixture.ids.linked,saved.fixture.ids.legacy].sort());
   const originalMissing=saved.schedules.find(task=>task.id===saved.fixture.ids.legacy);
   assert.equal(originalMissing.projectId,'removed-project');assert.equal(originalMissing.enabled,true);
   assert.equal(originalMissing.runsStarted,2);assert.deepEqual(originalMissing.last,{status:'complete',conversationId:'previous-result'});
   assert.equal(saved.notes[0].id,saved.fixture.noteId);assert.equal(saved.trigger.taskId,saved.fixture.ids.retiring);
   assert.equal(saved.project.instructions,instructions);assert.equal(saved.notes[0].text,noteText);assert.equal(saved.trigger.enabled,false);assert.equal(saved.watching,0);assert.deepEqual(saved.executions,[]);assert.equal(saved.budget,0);
   record('acknowledgedState',{projectId:saved.project.id,noteId:saved.notes[0].id,removedTask:saved.fixture.ids.retiring,missingProjectHistory:saved.schedules.find(task=>task.id===saved.fixture.ids.legacy).last});
   await close();

   await launch(true);const loaded=await snapshot();assert.equal(await app.evaluate(()=>qa.store.state.conversations.some(chat=>chat.private===true)),false);assert.deepEqual(loaded,saved,'Fresh services must reconstruct exact acknowledged state');
   await tasks();assert.equal(await page.getByRole('heading',{name:'Retiring task',exact:true}).count(),0);
   let missing=card('Legacy missing project');await missing.getByText('Blocked: project missing',{exact:true}).waitFor();assert.equal(await missing.getByRole('button',{name:'Run now',exact:true}).isDisabled(),true);
   await inspect('restart-project-block',missing);
   await settings();const trigger=page.locator('.local-ai-trigger').filter({hasText:'Watched reports'});await trigger.getByText(/Task missing/).waitFor();await inspect('restart-retired-trigger',trigger);
   const restoredPanel=await notes();assert.equal(await restoredPanel.getByLabel('Note text',{exact:true}).inputValue(),noteText);await page.locator('.notes-toggle:visible').click();await restoredPanel.waitFor({state:'detached'});
   await library();await card('Referenced project').getByRole('button',{name:'Edit Referenced project',exact:true}).click();assert.equal(await page.getByLabel('Project instructions',{exact:true}).inputValue(),instructions);await page.getByRole('button',{name:'Cancel',exact:true}).click();
   await page.getByRole('button',{name:'Exomina home',exact:true}).click();const search=page.getByRole('combobox',{name:'Search chats and settings',exact:true});await search.fill('RESTARTNEEDLE');await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'1 RESULT'}).waitFor();assert.deepEqual(await page.locator('.chat-search-results [data-chat-id]').evaluateAll(rows=>rows.map(row=>row.dataset.chatId)),['content-hit']);await page.getByRole('button',{name:'Clear chat search',exact:true}).click();
   await app.evaluate(async()=>{await qa.workbench.tick();await qa.store.queue;});assert.deepEqual(await snapshot(),loaded);
   record('firstRestart',{exactState:true,schedulerEvaluated:true,automaticExecutions:0,budget:loaded.budget,retiredTriggerRendered:true,blockedProjectRendered:true,notesAndLibraryRestored:true,searchResult:'content-hit'});

   await tasks();missing=card('Legacy missing project');await missing.getByRole('button',{name:'Pause',exact:true}).click();await missing.getByRole('button',{name:'Edit Legacy missing project',exact:true}).click();await page.getByLabel('Task project',{exact:true}).selectOption('');await page.getByRole('button',{name:'Save',exact:true}).click();await page.locator('.workbench-editor').waitFor({state:'detached'});await missing.getByText('Paused',{exact:true}).waitFor();
   await settings();await trigger.getByRole('button',{name:'Edit',exact:true}).click();await page.getByLabel('Task to run',{exact:true}).selectOption(saved.fixture.ids.linked);const enabled=page.getByRole('checkbox',{name:'Enable this trigger',exact:true});assert.equal(await enabled.isChecked(),false);await enabled.check();await page.getByRole('button',{name:'Save trigger',exact:true}).click();await until(()=>app.evaluate(()=>qa.agent.view().watching.length),n=>n===1);await app.evaluate(()=>qa.store.queue);
   const repaired=await snapshot(),task=repaired.schedules.find(item=>item.id===saved.fixture.ids.legacy);assert.equal(task.projectId,'');assert.equal(task.enabled,false);assert.ok(Date.parse(task.nextRun)>Date.now());assert.equal(task.runsStarted,2);assert.deepEqual(task.last,saved.schedules.find(item=>item.id===task.id).last);assert.equal(repaired.trigger.taskId,saved.fixture.ids.linked);assert.equal(repaired.trigger.enabled,true);assert.equal(repaired.trigger.id,saved.trigger.id);assert.equal(repaired.budget,0);assert.deepEqual(repaired.executions,[]);
   record('explicitRepairs',{triggerId:repaired.trigger.id,taskId:task.id,linkedTaskId:saved.fixture.ids.linked,historyPreserved:true,projectDetached:true,triggerReboundAndEnabled:true});await close();

   await launch(true);assert.deepEqual(await snapshot(),repaired,'Second restart must preserve repairs without replay');
   await tasks();await card('Legacy missing project').getByText('Paused',{exact:true}).waitFor();assert.equal(await card('Legacy missing project').getByRole('button',{name:'Resume',exact:true}).isEnabled(),true);assert.equal(await card('Legacy missing project').getByText('Blocked: project missing',{exact:true}).count(),0);
   await settings();await page.locator('.local-ai-trigger').filter({hasText:'Watched reports'}).waitFor();await inspect('restart-repaired-trigger',page.locator('.local-ai-trigger').filter({hasText:'Watched reports'}));
   await app.evaluate(()=>qa.file('after-explicit-repair.txt'));
   await until(()=>app.evaluate(()=>qa.agent.inbox().filter(item=>item.status==='ran').length),n=>n===1);await app.evaluate(()=>qa.store.queue);
   // Four shortened debounce periods: recheck one observed run after quiet settlement.
   await page.waitForTimeout(160);await app.evaluate(()=>qa.store.queue);
   const event=await snapshot();assert.equal(event.executions.length,1);assert.equal(event.executions[0].id,saved.fixture.ids.linked);assert.equal(event.budget,1);assert.equal(event.inbox.length,1);assert.deepEqual(event.inbox[0].files,['after-explicit-repair.txt']);assert.equal(event.notes[0].text,noteText);assert.equal(event.project.instructions,instructions);
   record('secondRestartAndFreshEvent',{repairsExact:true,automaticExecutionsOnStartup:0,explicitSyntheticFileEventExecutions:1,quietObservationMs:160,budget:event.budget,eventFiles:event.inbox[0].files});
   assert.deepEqual(report.errors,[]);assert.deepEqual(await app.evaluate(()=>qa.calls.filter(call=>call.method==='chat.send'||call.method.startsWith('notes.work.')||call.method==='notes.enqueue')),[]);
   await close();assert.equal(new Set(report.processes.map(item=>item.canonicalProfile)).size,1);assert.equal(report.processes.length,3);assert.ok(report.processes.every(item=>item.exited&&item.backendClosed));
   report.passed=true;
 }catch(error){report.passed=false;report.error=error.stack;if(page)report.finalView=await page.locator('body').innerText().catch(()=>null);}
 finally{
   if(app)try{await close();}catch(error){report.passed=false;report.closeError=error.stack;}
   clearTimeout(deadline);if(timedOut){report.passed=false;report.timedOut=true;}
   if(report.passed){await rm(output,{recursive:true,force:true,maxRetries:0});report.scratchRemoved=true;}
   else{await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));report.scratchRemoved=false;}
   console.log(JSON.stringify(report,null,2));
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await qualifyWaitingRestart({visuals:process.argv.includes('--visuals')});if(!report.passed)process.exitCode=1;}
