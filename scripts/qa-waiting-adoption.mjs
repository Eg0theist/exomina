// Built production renderer and real local services with isolated synthetic IPC.
// All scratch, profiles and build output are owned system-temporary directories.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyWaitingChanges({buildOnly=false,smoke=false,visuals=false}={}) {
  const output=await mkdtemp(path.join(os.tmpdir(),'exomina-waiting-qa-'));
  const dist=path.join(output,'dist');
  const report={scope:'Built production App in hidden Electron, synthetic IPC backed by actual Store, Scratchpad, Workbench, AgentTriggers, ArchiveStore and LibrarySearch. Main dispatcher, provider delivery and OS storage protection are outside this fixture. Native folder events use an explicitly shortened 40 ms debounce.',checks:{},errors:[],output};
  let app,page,watchdog,timedOut=false;
  try {
    const started=performance.now();
    await build({root,logLevel:'error',build:{outDir:dist,emptyOutDir:false}});
    const html=await readFile(path.join(dist,'index.html'),'utf8');
    report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(html).digest('hex')};
    if(buildOnly){report.passed=true;return report;}
    const preload=path.join(output,'preload.cjs'),launcher=path.join(output,'launcher.cjs');
    await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('studio:event',listener);return()=>ipcRenderer.removeListener('studio:event',listener)}});`);
    await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}
const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(output,'browser-profile'))});app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));
const {waitingBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-waiting-backend.mjs')).href)});
let window;globalThis.qa=await waitingBackend({profile:${JSON.stringify(path.join(output,'data'))},emit:event=>window?.webContents.send('studio:event',event)});
ipcMain.handle('qa:invoke',(event,method,payload)=>qa.invoke(event.sender,method,payload));
window=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload:${JSON.stringify(preload)},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
await window.loadFile(${JSON.stringify(path.join(dist,'index.html'))});
app.on('before-quit',event=>{event.preventDefault();qa.close().finally(()=>app.exit());});
})().catch(error=>{console.error(error);app.exit(1)});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env,timeout:30000});
    // Own the exact child returned by this launch. A stalled inspector must not
    // leave the fixture alive after the test runner's own timeout fires.
    watchdog=setTimeout(()=>{timedOut=true;killQaProcessTree(app.process());},180000);
    page=await app.firstWindow();page.setDefaultTimeout(12000);
    page.on('pageerror',error=>report.errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
    report.initialView=await page.locator('body').innerText();
    if(smoke){assert.deepEqual(report.errors,[]);report.passed=true;return report;}
    const until=async(read,accept)=>{
      const end=Date.now()+12000;
      let value;
      do {value=await read();if(accept(value))return value;await new Promise(resolve=>setTimeout(resolve,40));}while(Date.now()<end);
      throw Error('Observation timed out: '+JSON.stringify(value));
    };
    const journey=async(name,check)=>{
      console.log('Starting '+name);
      try {report.checks[name]={passed:true,...await check()};}
      catch(error){report.checks[name]={passed:false,error:error.stack,view:await page.locator('body').innerText()};}
      await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
      console.log(JSON.stringify({journey:name,...report.checks[name]}));
    };
    const inspect=async(name,target)=>{
      if(!visuals)return;
      await target?.scrollIntoViewIfNeeded();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const screenshot=await app.evaluate(async({BrowserWindow})=>{
        const image=await BrowserWindow.getAllWindows()[0].webContents.capturePage();
        return image.resize({width:960}).toJPEG(40).toString('base64');
      });
      console.log('QA_VISUAL '+name+' '+screenshot);
    };
    const library=async()=>{await page.getByRole('button',{name:'Library',exact:true}).click();};
    const localSettings=async()=>{
      await page.keyboard.press('Control+,');
      const search=page.getByRole('searchbox',{name:'Search settings',exact:true});
      await search.fill('local AI');await search.press('Enter');
      await page.locator('#settings-local-ai').waitFor();
    };
    const taskCard=name=>page.locator('.workbench-card').filter({has:page.getByRole('heading',{name,exact:true})});

    await journey('taskRetirement',async()=>{
      const before=await app.evaluate(()=>({watching:qa.agent.view().watching.length,runs:qa.agent.runsToday(),inbox:qa.agent.inbox().length}));
      assert.equal(before.watching,1);
      await library();await page.getByRole('tab',{name:'Scheduled tasks',exact:true}).click();
      await taskCard('Retiring task').getByRole('button',{name:'Remove task Retiring task',exact:true}).click();
      await page.getByRole('heading',{name:'Retiring task',exact:true}).waitFor({state:'detached'});
      await localSettings();
      const trigger=page.locator('.local-ai-trigger').filter({hasText:'Watched reports'});
      await trigger.getByText(/Task missing/).waitFor();
      await trigger.getByRole('button',{name:'Edit',exact:true}).click();
      const enabled=page.getByRole('checkbox',{name:'Enable this trigger',exact:true});
      assert.equal(await enabled.isChecked(),false);assert.equal(await enabled.isDisabled(),true);
      assert.equal(await page.getByRole('button',{name:'Save trigger',exact:true}).isDisabled(),true);
      const missing=await page.getByLabel('Task to run',{exact:true}).locator('option:checked').textContent();
      assert.match(missing,/Task missing/);
      await inspect('retired-task',page.locator('.local-ai-form'));
      await app.evaluate(()=>qa.file('after-removal.txt'));
      await page.waitForTimeout(120);
      assert.deepEqual(await app.evaluate(()=>({watching:qa.agent.view().watching.length,runs:qa.agent.runsToday(),inbox:qa.agent.inbox().length})),{watching:0,runs:before.runs,inbox:before.inbox});
      await page.getByLabel('Task to run',{exact:true}).selectOption(await app.evaluate(()=>qa.ids.linked));
      assert.equal(await enabled.isChecked(),false);await enabled.check();
      await page.getByRole('button',{name:'Save trigger',exact:true}).click();
      await page.locator('.local-ai-form').waitFor({state:'detached'});
      await until(()=>app.evaluate(()=>qa.agent.view().watching.length),n=>n===1);
      await app.evaluate(()=>qa.file('fresh-rebound.txt'));
      await until(()=>app.evaluate(()=>qa.executions.length),n=>n===1);
      await page.locator('.local-ai-inbox').filter({hasText:'Watched reports · ran'}).waitFor();
      return {before,missingSelection:missing,rebound:await app.evaluate(()=>({watching:qa.agent.view().watching.length,runs:qa.agent.runsToday(),inbox:qa.agent.view().inbox.map(item=>({status:item.status,files:item.files}))})),observedText:await trigger.innerText()};
    });

    await journey('projectSchedules',async()=>{
      await library();
      await page.getByRole('button',{name:'Remove project Referenced project',exact:true}).click();
      const removal=page.getByRole('alert').filter({hasText:'used by 1 scheduled task'});
      await removal.waitFor();const removalText=await removal.innerText();
      await page.getByRole('tab',{name:'Scheduled tasks',exact:true}).click();
      let card=taskCard('Legacy missing project');
      await card.getByText('Blocked: project missing',{exact:true}).waitFor();
      assert.equal(await card.getByRole('button',{name:'Run now',exact:true}).isDisabled(),true);
      await inspect('missing-project',card);
      await card.getByRole('button',{name:'Pause',exact:true}).click();
      await until(()=>app.evaluate(()=>qa.store.state.schedules.find(task=>task.id===qa.ids.legacy).enabled),value=>value===false);
      assert.equal(await card.getByRole('button',{name:'Resume',exact:true}).isDisabled(),true);
      await card.getByRole('button',{name:'Edit Legacy missing project',exact:true}).click();
      const projectSelect=page.getByLabel('Task project',{exact:true});
      assert.equal(await projectSelect.inputValue(),'removed-project');
      assert.match(await projectSelect.locator('option:checked').textContent(),/Project missing/);
      await projectSelect.selectOption('');
      await page.getByRole('button',{name:'Save',exact:true}).click();
      await page.locator('.workbench-editor').waitFor({state:'detached'});
      await card.getByText('Paused',{exact:true}).waitFor();
      const repaired=await app.evaluate(()=>qa.store.state.schedules.find(task=>task.id===qa.ids.legacy));
      assert.equal(repaired.runsStarted,2);assert.equal(repaired.last.conversationId,'previous-result');
      assert.equal(repaired.projectId,'');assert.ok(Date.parse(repaired.nextRun)>Date.now());
      assert.equal(await card.getByRole('button',{name:'Resume',exact:true}).isEnabled(),true);
      await card.getByRole('button',{name:'Resume',exact:true}).click();
      await card.getByRole('button',{name:'Pause',exact:true}).waitFor();
      // A pre-I/O synthetic storage fault exercises real Workbench feedback and form retention.
      await card.getByRole('button',{name:'Edit Legacy missing project',exact:true}).click();
      await page.getByLabel('Task name',{exact:true}).fill('Edited after storage failure');
      await app.evaluate(()=>{qa.store.needsSnapshot=true;const original=qa.store.writeState;qa.store.writeState=async()=>{qa.store.writeState=original;throw Error('Synthetic save failure');};});
      await page.getByRole('button',{name:'Save',exact:true}).click();
      const saveError=page.getByRole('alert').filter({hasText:'Saving was not confirmed'});
      await saveError.waitFor();const failureText=await saveError.innerText();
      assert.equal(await page.getByLabel('Task name',{exact:true}).inputValue(),'Edited after storage failure');
      await page.getByRole('button',{name:'Cancel',exact:true}).click();
      // Explicitly detach the referenced schedule, then remove its project.
      await taskCard('Linked schedule').getByRole('button',{name:'Edit Linked schedule',exact:true}).click();
      await projectSelect.selectOption('');await page.getByRole('button',{name:'Save',exact:true}).click();
      await page.locator('.workbench-editor').waitFor({state:'detached'});
      await page.getByRole('tab',{name:'Projects',exact:true}).click();
      await page.getByRole('button',{name:'Remove project Referenced project',exact:true}).click();
      await page.getByRole('heading',{name:'Referenced project',exact:true}).waitFor({state:'detached'});
      return {removalText,failureText,repaired:{projectId:repaired.projectId,runsStarted:repaired.runsStarted,last:repaired.last,nextRun:repaired.nextRun},remainingProjects:await app.evaluate(()=>qa.store.state.projects.length)};
    });

    await journey('importedContext',async()=>{
      await page.keyboard.press('Control+,');
      await page.getByRole('navigation',{name:'Settings sections',exact:true}).getByRole('button',{name:'Memory & privacy',exact:true}).click();
      await page.getByRole('button',{name:'View saved memories',exact:true}).click();
      await page.getByLabel('Search imported context',{exact:true}).fill('Paged Unicode');
      await page.getByRole('button',{name:'Search archive',exact:true}).click();
      await page.locator('.archive-result').filter({hasText:'Paged Unicode record'}).click();
      const dialog=page.getByRole('dialog',{name:'Paged Unicode record',exact:true});
      await dialog.getByText('synthetic-conversation.json',{exact:true}).waitFor();
      await dialog.getByRole('button',{name:'Load more',exact:true}).waitFor();
      const first=await dialog.locator('.archive-record-text').textContent();
      assert.match(first,/AFTER_NUL café 🛰/);
      await dialog.getByRole('button',{name:'Load more',exact:true}).click();
      await dialog.getByRole('button',{name:'Load more',exact:true}).waitFor({state:'detached'});
      const text=await dialog.locator('.archive-record-text').textContent();
      const expected=await app.evaluate(()=>qa.original);
      assert.equal(text,expected);
      const payload=await app.evaluate(()=>{
        const doc=qa.archive.search('Paged Unicode',1).results[0];
        const first=qa.archive.read(doc.id,0,12000),second=qa.archive.read(doc.id,first.nextOffset,12000);
        return {text:first.text+second.text,total:first.totalCharacters,next:second.nextOffset,source:first.sourceFile};
      });
      assert.equal(payload.text,expected);assert.equal(payload.next,null);
      const automatic=await app.evaluate(()=>({chat:qa.archive.wakeContext(12000),voice:qa.archive.wakeContext(1000)}));
      for(const value of Object.values(automatic)){assert.match(value,/SAVED_BEFORE\u0000SAVED_AFTER café 🛰/);assert.doesNotMatch(value,/FINAL_ARCHIVE_MARKER/);}
      const count=await dialog.locator('.archive-record-bottom').innerText();
      await inspect('imported-record',dialog.locator('.archive-record-bottom'));
      await dialog.getByRole('button',{name:'Done',exact:true}).click();
      return {firstRenderedCharacters:first.length,renderedCharacters:text.length,expectedUtf16Characters:expected.length,count,source:payload.source,automaticChatCharacters:automatic.chat.length,automaticVoiceCharacters:automatic.voice.length,payloadExact:true,renderedSuffixAndUnicode:true};
    });

    await journey('librarySearch',async()=>{
      await page.getByRole('button',{name:'Exomina home',exact:true}).click();
      const search=page.getByRole('combobox',{name:'Search chats and settings',exact:true});
      await search.fill('orbit');
      await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'3 RESULTS'}).waitFor();
      const ids=await page.locator('.chat-search-results [data-chat-id]').evaluateAll(rows=>rows.map(row=>row.dataset.chatId));
      assert.deepEqual(ids,['title-hit','content-hit','archived-hit']);
      console.log('Search phase title and content navigation');
      await page.locator('[data-chat-id="title-hit"] .chat-open').click();
      assert.equal(await page.getByRole('searchbox',{name:'Find in this chat',exact:true}).count(),0);
      await page.locator('[data-chat-id="content-hit"] .chat-open').click();
      await page.getByRole('searchbox',{name:'Find in this chat',exact:true}).waitFor();
      await page.locator('[data-message-index="1"] mark').filter({hasText:/orbit/i}).waitFor();
      await search.fill('NESTEDNEEDLE');
      await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'1 RESULT'}).waitFor();
      assert.equal(await page.locator('.chat-search-results [data-chat-id="content-hit"]').count(),1);
      await page.locator('[data-chat-id="content-hit"] .chat-open').click();
      await page.getByRole('note',{name:'Search match in progress update',exact:true}).locator('mark').filter({hasText:'NESTEDNEEDLE'}).waitFor();
      console.log('Search phase mutation and explicit retry');
      await page.getByRole('button',{name:'Clear chat search',exact:true}).click();
      await app.evaluate(()=>{qa.gate.hold=true;});
      await search.fill('orbit');
      await until(()=>app.evaluate(()=>qa.gate.waiters.length),n=>n>0);
      const started=performance.now();
      await library();await page.getByRole('tab',{name:'Scheduled tasks',exact:true}).click();
      await page.getByRole('heading',{name:'Linked schedule',exact:true}).waitFor();
      const otherActionMs=performance.now()-started;
      // A raw message alias changes during a suspended production scan.
      await app.evaluate(()=>{qa.store.conversation('content-hit').messages[1].content+=' changed while searching';qa.gate.release();});
      await page.getByRole('alert').filter({hasText:'Chats changed during search'}).waitFor();
      await inspect('search-retry',page.locator('.chat-search-results'));
      const retry=page.getByRole('button',{name:'Search again',exact:true});
      await retry.click();
      await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'3 RESULTS'}).waitFor();
      const afterRetry=await app.evaluate(()=>qa.searches.length);
      await page.waitForTimeout(150);assert.equal(await app.evaluate(()=>qa.searches.length),afterRetry);
      console.log('Search phase replacement query and Unicode');
      await app.evaluate(()=>{qa.gate.hold=true;});
      await search.fill('not-found');
      await until(()=>app.evaluate(()=>qa.gate.waiters.length),n=>n>0);
      await search.fill('CAFÉ');await app.evaluate(()=>qa.gate.release());
      await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'1 RESULT'}).waitFor();
      assert.equal(await page.locator('.chat-search-results [data-chat-id="content-hit"]').count(),1);
      await page.getByRole('button',{name:'Clear chat search',exact:true}).click();
      assert.equal(await search.evaluate(element=>document.activeElement===element),true);
      console.log('Search phase live streaming');

      await page.locator('[data-chat-id="streaming"] .chat-open').click();
      await app.evaluate(()=>qa.stream('Initial streamed-needle 🛰'));
      await page.locator('.message.assistant').filter({hasText:'Initial streamed-needle 🛰'}).waitFor();
      await app.evaluate(()=>{qa.gate.hold=true;});
      await search.fill('streamed-needle');
      await until(()=>app.evaluate(()=>qa.gate.waiters.length),n=>n>0);
      await page.getByRole('status').filter({hasText:'Searching…'}).waitFor();
      // Production RunActivity events continue to reach the selected chat while
      // the actual LibrarySearch scan is waiting between cooperative slices.
      await app.evaluate(()=>{
        qa.stream(' continued during search');
        qa.activity.thinking({id:'synthetic-thinking',start:true,text:'HIDDEN_STREAM_THOUGHT'});
        qa.stream('Later answer during search');
      });
      await page.locator('.message.assistant .message-content').filter({hasText:'Later answer during search'}).waitFor();
      await app.evaluate(()=>qa.finishStream('Final streamed-needle café 🛰'));
      await page.locator('.message.assistant .message-content').filter({hasText:'Final streamed-needle café 🛰'}).waitFor();
      await app.evaluate(()=>qa.gate.release());
      await until(()=>app.evaluate(()=>qa.searches.at(-1)?.query),value=>value==='streamed-needle');
      const streamingAttempt=await app.evaluate(()=>qa.searches.at(-1));
      if(streamingAttempt.invalidated)await page.getByRole('button',{name:'Search again',exact:true}).click();
      await page.locator('.chat-search-results .chat-group-heading').filter({hasText:'1 RESULT'}).waitFor();
      assert.deepEqual(await page.locator('.chat-search-results [data-chat-id]').evaluateAll(rows=>rows.map(row=>row.dataset.chatId)),['streaming']);
      await search.fill('HIDDEN_STREAM_THOUGHT');
      await page.getByText('No matching chats. Try another phrase.',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Clear chat search',exact:true}).click();

      console.log('Search phase native reload cancellation');
      await app.evaluate(()=>{qa.gate.hold=true;});
      await search.fill('orbit');
      await until(()=>app.evaluate(()=>qa.gate.waiters.length),n=>n>0);
      await page.reload();
      await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
      await app.evaluate(()=>qa.gate.release());
      await until(()=>app.evaluate(()=>qa.search.active.size),n=>n===0);
      assert.equal(await search.inputValue(),'');
      assert.equal(await page.locator('.chat-search-results').count(),0);
      const results=await app.evaluate(()=>qa.searches.map(result=>({query:result.query,cancelled:!!result.cancelled,invalidated:!!result.invalidated,count:result.results.length})));
      assert.ok(results.some(result=>result.invalidated));assert.ok(results.some(result=>result.cancelled));
      return {ids,otherAppActionDuringHeldSearchMs:otherActionMs,results,clearRestoredFocus:true,titleAndNestedNavigation:true,streamedAnswerNarrationThinkingAndCompletion:true,streamingAttemptInvalidated:!!streamingAttempt.invalidated,reloadCancelledSearch:true};
    });
    await journey('notesToolbarLifecycle',async()=>{
      await page.locator('[data-chat-id="title-hit"] .chat-open').click();
      const toggle=page.locator('.notes-toggle:visible'),panel=page.getByRole('dialog',{name:'Notes',exact:true});
      const openNotes=async()=>{
        await toggle.click();await panel.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        await panel.getByRole('button',{name:'Your notes',exact:true}).click();
        await panel.getByLabel('Note text',{exact:true}).waitFor();
      };
      await openNotes();
      const text=panel.getByLabel('Note text',{exact:true});
      assert.equal(await text.inputValue(),'Earlier saved text');
      // Closing a clean editor exercises the current App -> Scratchpad contract.
      await toggle.click();await panel.waitFor({state:'detached'});
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      await openNotes();
      const accepted='Saved through toolbar close café 🧭';
      const counts=await app.evaluate(()=>({started:qa.noteSave.started,completed:qa.noteSave.completed}));
      await app.evaluate(()=>qa.holdNoteSave());
      try{
        await text.fill(accepted);await toggle.click();
        await until(()=>app.evaluate(()=>qa.noteSave.started),n=>n===counts.started+1);
        assert.equal(await panel.isVisible(),true);
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        assert.equal(await app.evaluate(()=>qa.noteSave.completed),counts.completed);
        assert.equal(await text.inputValue(),accepted);
      }finally{await app.evaluate(()=>qa.releaseNoteSave());}
      await panel.waitFor({state:'detached'});
      assert.equal((await app.evaluate(()=>qa.reopenNote())).text,accepted);
      await openNotes();assert.equal(await text.inputValue(),accepted);
      const unsaved='Retained after failed toolbar close 🛰';
      const failedCounts=await app.evaluate(()=>({started:qa.noteSave.started,completed:qa.noteSave.completed}));
      await app.evaluate(()=>qa.holdNoteSave(true));
      try{
        await text.fill(unsaved);await toggle.click();
        await until(()=>app.evaluate(()=>qa.noteSave.started),n=>n===failedCounts.started+1);
        assert.equal(await panel.isVisible(),true);
        assert.equal(await text.inputValue(),unsaved);
        assert.equal(await app.evaluate(()=>qa.noteSave.completed),failedCounts.completed);
      }finally{await app.evaluate(()=>qa.releaseNoteSave());}
      const error=panel.getByRole('alert').filter({hasText:'Synthetic note save failure'});
      await error.waitFor();
      assert.equal(await panel.isVisible(),true);
      assert.equal(await toggle.getAttribute('aria-expanded'),'true');
      assert.equal(await text.inputValue(),unsaved);
      assert.equal((await app.evaluate(()=>qa.reopenNote())).text,accepted);
      await inspect('notes-save-retained',error);
      await panel.getByRole('button',{name:'Retry save',exact:true}).click();
      await until(()=>panel.getByRole('status').innerText(),value=>value==='Saved');
      assert.equal((await app.evaluate(()=>qa.reopenNote())).text,unsaved);
      await toggle.click();await panel.waitFor({state:'detached'});
      await openNotes();assert.equal(await text.inputValue(),unsaved);
      await text.focus();await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
      assert.equal(await toggle.evaluate(element=>document.activeElement===element),true);
      const forbidden=await app.evaluate(()=>qa.calls.filter(call=>call.method==='chat.send'||call.method.startsWith('notes.work.')||call.method==='notes.enqueue'));
      assert.deepEqual(forbidden,[]);
      return {cleanToggleClosed:true,delayedCloseWaitedForSave:true,failedCloseRetainedDraft:true,explicitRetryReopenedExact:true,escapeRestoredToolbarFocus:true,automaticSendsOrWork:0};
    });
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isVisible())),false);
    report.passed=Object.values(report.checks).every(check=>check.passed)&&report.errors.length===0;
  } catch(error){report.error=error.stack;report.passed=false;}
  finally {
    if(page)report.finalView=await page.locator('body').innerText().catch(()=>null);
    if(app){
      if(!timedOut)report.backend=await app.evaluate(()=>({methods:qa.calls.map(call=>call.method),executions:qa.executions,searches:qa.searches.map(result=>({query:result.query,cancelled:!!result.cancelled,invalidated:!!result.invalidated,count:result.results.length})),watching:qa.agent.view().watching})).catch(()=>null);
      await app.close().catch(async error=>{await killQaProcessTree(app.process());report.closeError=error.message;});
    }
    clearTimeout(watchdog);
    if(timedOut){report.timedOut=true;report.passed=false;}
    // Only this invocation's mkdtemp root is eligible for fixture teardown.
    await rm(output,{recursive:true,force:true,maxRetries:0});
    report.scratchRemoved=true;
    console.log(JSON.stringify(report,null,2));
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const report=await qualifyWaitingChanges({buildOnly:process.argv.includes('--build-only'),smoke:process.argv.includes('--smoke'),visuals:process.argv.includes('--visuals')});
  if(!report.passed)process.exitCode=1;
}
