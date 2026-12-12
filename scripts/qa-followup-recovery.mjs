// Built production App, actual queue/Store, isolated synthetic IPC and no network.
import {_electron as electron} from 'playwright';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {
  buildQaRenderer, closeRenderedQa, createDisposableRenderedQaOutput,
  killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyFollowupRecovery({visuals=false,onVisual}={}){
  const {output, finish} = await createDisposableRenderedQaOutput('exomina-queue-rendered-');
  const report={scope:'Built production App with actual FollowupQueue, Store/journal and durableReplace; synthetic IPC, upload metadata and send boundary. No production main, provider, phone, cloud, OS protection or installed-package acceptance.',output,checks:{},errors:[]};
  let app, child, page, watchdog, timedOut = false;
  try{
    const dist=path.join(output,'dist'),started=performance.now();
    await buildQaRenderer(root, dist);
    report.buildMs=performance.now()-started;
    const preload=path.join(output,'preload.cjs'),launcher=path.join(output,'launcher.cjs');
    await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const fn=(_event,value)=>callback(value);ipcRenderer.on('studio:event',fn);return()=>ipcRenderer.removeListener('studio:event',fn)}});`);
    await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',${JSON.stringify(path.join(output,'browser-profile'))});app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();globalThis.blocked=[];session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{const cancel=/^https?:/.test(details.url);if(cancel)blocked.push(details.url);callback({cancel});});
const{recoveryBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-followup-recovery-backend.mjs')).href)});let window;globalThis.qa=await recoveryBackend({profile:${JSON.stringify(path.join(output,'data'))},emit:event=>window?.webContents.send('studio:event',event)});ipcMain.handle('qa:invoke',(event,method,payload)=>qa.invoke(event.sender,method,payload));
window = new BrowserWindow({
  show: false, width: 1440, height: 1000,
  webPreferences: {
    preload: ${JSON.stringify(preload)},
    contextIsolation: true, nodeIntegration: false,
    sandbox: true, backgroundThrottling: false,
  },
});
await window.loadFile(${JSON.stringify(path.join(dist,'index.html'))});
})().catch(error => {
  console.error(error);
  app.exit(1);
});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app = await electron.launch({args: [launcher], cwd: root, env, timeout: 30000});
    child = app.process();
    watchdog = setTimeout(() => {
      timedOut = true;
      killQaProcessTree(child);
    }, 180000);
    page=await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',error=>report.errors.push(error.message));
    const until=async(read,accept)=>{const end=Date.now()+12000;let value;do{value=await read();if(accept(value))return value;await new Promise(resolve=>setTimeout(resolve,30));}while(Date.now()<end);throw Error('Observation timed out: '+JSON.stringify(value));};
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
    const open=async title=>{await page.locator('.chat-open').filter({hasText:title}).click();await page.getByLabel('Message',{exact:true}).waitFor();};
    const row=text=>page.locator('.queued-item').filter({has:page.getByText(text,{exact:true})});
    const draft=()=>page.getByLabel('Message',{exact:true});
    const capture=async(name,target=page.locator('.queued-list'))=>{
      await target.scrollIntoViewIfNeeded();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      if(visuals){const data=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:960}).toJPEG(40).toString('base64'));if(onVisual)await onVisual(name,data);else console.log('QA_VISUAL '+name+' '+data);}
    };
    const journey=async(name,check)=>{console.log('Recovery journey '+name);report.checks[name]=await check();console.log(JSON.stringify({journey:name,...report.checks[name]}));};

    await journey('restartHeld',async()=>{
      await open('Recovery origin');
      const item=row('Queued recovery α 🧭');await item.getByText(/will not send automatically/).waitFor();
      assert.match(await item.innerText(),/1 attachment\(s\) unavailable/);
      assert.equal(await item.getByRole('button',{name:'Copy to draft',exact:true}).isEnabled(),true);
      assert.equal(await app.evaluate(()=>qa.deliveries.length),0);
      await capture('held-recovery');
      await open('Uncertain start');const uncertain=row('Possibly started input');
      await uncertain.getByText(/may already have started/).waitFor();
      assert.equal(await app.evaluate(()=>qa.view('uncertain')[0].messageSaved),true);
      await capture('uncertain-recovery');
      return {passed:true,heldAfterRealStoreReopen:true,uncertainAndLinkedMessageVisible:true,automaticDeliveries:0};
    });
    await journey('delayedCopy',async()=>{
      await open('Recovery origin');await draft().fill('Draft before copy');
      await app.evaluate(()=>qa.holdCopy());await row('Queued recovery α 🧭').getByRole('button',{name:'Copy to draft',exact:true}).click();
      await until(()=>app.evaluate(()=>qa.gateState().copyStarted),Boolean);
      await draft().fill('Typed while copy waited');await open('Other draft');await draft().fill('Destination draft');
      await app.evaluate(()=>qa.releaseCopy());
      await page.getByText('Copied to the message box. The recovery stays until you discard it.',{exact:true}).waitFor();
      assert.equal(await draft().inputValue(),'Destination draft');
      await open('Recovery origin');await until(()=>draft().inputValue(),value=>value==='Queued recovery α 🧭\n\nTyped while copy waited');
      assert.equal(await page.getByRole('button',{name:'Remove Unavailable attachment',exact:true}).count(),1);
      assert.equal(await page.getByRole('button',{name:'Remove fixture.txt',exact:true}).count(),1);
      await row('Queued recovery α 🧭').getByRole('button',{name:'Copy to draft',exact:true}).click();
      await until(()=>app.evaluate(()=>qa.calls.filter(call=>call.method==='chat.queue.copy').length),n=>n===2);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal(await draft().inputValue(),'Queued recovery α 🧭\n\nTyped while copy waited');
      assert.equal(await page.getByRole('button',{name:'Remove fixture.txt',exact:true}).count(),1);
      await page.getByRole('button',{name:'Remove Unavailable attachment',exact:true}).click();
      assert.equal(await page.getByRole('button',{name:'Remove Unavailable attachment',exact:true}).count(),0);
      assert.equal(await app.evaluate(()=>qa.view('origin').length),1);
      await capture('copied-recovery');
      return {passed:true,originDraftExact:true,destinationDraftUnchanged:true,repeatedCopyDeduplicated:true,missingReferenceVisibleAndRemoved:true,recoveryRetained:true};
    });
    await journey('explicitDiscard',async()=>{
      await row('Queued recovery α 🧭').getByRole('button',{name:'Discard recovery',exact:true}).click();
      await row('Queued recovery α 🧭').waitFor({state:'detached'});
      const reopened=await app.evaluate(()=>qa.reopen());assert.equal(reopened.origin,undefined);assert.equal(reopened.uncertain.length,1);
      await page.reload();await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();await open('Recovery origin');
      assert.equal(await page.locator('.queued-item').count(),0);assert.equal(await app.evaluate(()=>qa.deliveries.length),0);
      return {passed:true,discardAbsentAfterRealStoreReopen:true,otherRecoveryRetained:true,automaticDeliveries:0};
    });
    await journey('waitingReturn',async()=>{
      // Reopen holds all saved input. Re-arm only a fresh item in this session.
      await app.evaluate(async()=>{await qa.invoke(null,'chat.queue.discard',{conversationId:'waiting',id:qa.view('waiting')[0].id});});
      await app.evaluate(async()=>{qa.activate('waiting');await qa.invoke(null,'chat.send',{conversationId:'waiting',provider:'codex',text:'Fresh waiting input',attachments:[],followupMode:'queue'});});
      await open('Waiting return');await draft().fill('Newer local text');
      const id=await app.evaluate(()=>qa.view('waiting')[0].id);
      await app.evaluate((_electron,id)=>qa.holdDiscard('waiting',id),id);
      assert.deepEqual(await app.evaluate(()=>({started:qa.gateState().discardStarted,completed:qa.gateState().discardCompleted})),{started:false,completed:false});
      try{
        await row('Fresh waiting input').getByRole('button',{name:'Return this follow-up to draft',exact:true}).click();
        await until(()=>app.evaluate(()=>qa.gateState().discardStarted),Boolean);
        await until(()=>draft().inputValue(),value=>value==='Fresh waiting input\n\nNewer local text');
        await row('Fresh waiting input').getByRole('button',{name:'Discard recovery',exact:true}).waitFor();
        assert.equal(await app.evaluate((_electron,id)=>qa.view('waiting').some(item=>item.id===id),id),true);
      }finally{await app.evaluate(()=>qa.releaseDiscard());}
      await until(()=>app.evaluate(()=>qa.gateState().discardCompleted),Boolean);
      // Ordinary waiting input is safely back in the draft, so its temporary
      // held copy is cleared. Stopped/uncertain recoveries remain separate.
      await row('Fresh waiting input').waitFor({state:'detached'});
      assert.equal(await app.evaluate(()=>qa.view('waiting').length),0);
      const reopened=await app.evaluate(()=>qa.reopen());
      assert.equal(reopened.waiting,undefined);
      assert.equal(await app.evaluate(()=>qa.deliveries.length),0);
      assert.equal(await draft().inputValue(),'Fresh waiting input\n\nNewer local text');
      await capture('returned-waiting',draft());
      return {passed:true,returnedDraftExact:true,discardAfterDraftTransfer:true,heldCopyCleared:true,absentAfterRealStoreReopen:true,automaticDeliveries:0};
    });
    await journey('stopAdmission',async()=>{
      await app.evaluate(()=>{qa.activate('stop');globalThis.heldWrite=qa.holdWrite();});
      await open('Stop during admission');
      await page.evaluate(()=>{window.admission=window.studio.invoke('chat.send',{conversationId:'stop',provider:'codex',text:'Stop-gated follow-up',attachments:[],followupMode:'queue'}).then(()=>({ok:true}),error=>({error:error.message}));});
      await until(()=>app.evaluate(()=>heldWrite.started),Boolean);
      await page.getByRole('button',{name:'Stop this reply',exact:true}).click();
      await until(()=>app.evaluate(()=>qa.calls.filter(call=>call.method==='chat.cancel'&&call.conversationId==='stop').length),n=>n===1);
      await app.evaluate(()=>heldWrite.resolve());assert.deepEqual(await page.evaluate(()=>window.admission),{ok:true});
      const item=row('Stop-gated follow-up');await item.getByText(/Stopped follow-up/).waitFor();
      await app.evaluate(()=>qa.finish('stop'));assert.equal(await app.evaluate(()=>qa.deliveries.length),0);
      await capture('stopped-recovery');
      return {passed:true,heldThroughStop:true,automaticDeliveries:0};
    });
    await journey('unconfirmedSave',async()=>{
      await app.evaluate(()=>{qa.activate('fault');qa.failWrite();});
      await open('Unconfirmed save');
      const failure=await page.evaluate(()=>window.studio.invoke('chat.send',{conversationId:'fault',provider:'codex',text:'Unconfirmed follow-up',attachments:[],followupMode:'queue'}).then(()=>null,error=>error.message));
      assert.match(failure,/Synthetic recovery save rejection/);
      const item=row('Unconfirmed follow-up');await item.getByText(/Saving was not confirmed/).waitFor();
      await item.getByRole('button',{name:'Copy to draft',exact:true}).click();await until(()=>draft().inputValue(),value=>value==='Unconfirmed follow-up');
      assert.equal(await app.evaluate(()=>qa.view('fault').length),1);await app.evaluate(()=>qa.finish('fault'));
      assert.equal(await app.evaluate(()=>qa.deliveries.length),0);await capture('unconfirmed-recovery');
      return {passed:true,saveError:failure,unconfirmedInputCopyable:true,automaticDeliveries:0};
    });
    await journey('positiveDelivery',async()=>{
      await app.evaluate(async()=>{qa.activate('delivery');await qa.invoke(null,'chat.send',{conversationId:'delivery',provider:'codex',text:'Fresh delivery control',attachments:[],followupMode:'queue'});await qa.finish('delivery');});
      assert.deepEqual(await app.evaluate(()=>qa.deliveries),[{conversationId:'delivery',text:'Fresh delivery control'}]);
      assert.equal(await app.evaluate(()=>qa.view('delivery').length),0);
      return {passed:true,freshEligibleInputDeliveredOnce:true};
    });
    report.windowsHidden=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().every(window=>!window.isVisible()));
    assert.equal(report.windowsHidden,true);
    report.passed=Object.values(report.checks).every(check=>check.passed)&&report.errors.length===0;
  }catch(error){report.error=error.stack;report.passed=false;}
  finally{
    if(page)report.finalView=await page.locator('body').innerText().catch(()=>null);
    if (app) {
      report.backend = await app.evaluate(() => ({
        calls: qa.calls,
        deliveries: qa.deliveries,
        ignored: qa.ignored,
        blocked,
      })).catch(() => null);
      await closeRenderedQa(app, child, report);
    }
    clearTimeout(watchdog);
    if (timedOut) {
      report.timedOut = true;
      report.passed = false;
    }
    await finish(report);
    console.log(JSON.stringify(report,null,2));
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const report=await qualifyFollowupRecovery({visuals:process.argv.includes('--visuals')});if(!report.passed)process.exitCode=1;
}
