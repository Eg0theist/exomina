// Production-built App with synthetic IPC and real journal saves in Electron main.
import {_electron} from 'playwright';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  buildQaRenderer, createDisposableRenderedQaOutput, finishRenderedQaRecovery,
  killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifySaveWindow({visuals=false}={}) {
  const qaOutput = await createDisposableRenderedQaOutput('exomina-save-window-', {
    splitScratch: true,
  });
  const {output, scratch} = qaOutput;
  const report={output,scope:'Current production-built App in hidden Electron; synthetic IPC to real Workbench and journal Store running in Electron main. Generated 100,000-message histories only, no provider sends. Actual main dispatch, installed profile and packaged OS behavior remain outside this check.',checks:{},errors:[]};
  let app, page, watchdog, timedOut = false;
  const bounded=async(promise,ms,label)=>{
    let timer;
    try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}
    finally{clearTimeout(timer);}
  };
  try {
    const dist = path.join(scratch, 'dist');
    const started = performance.now();
    await buildQaRenderer(root, dist);
    report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(await readFile(path.join(dist,'index.html'))).digest('hex')};
    const preload=path.join(scratch,'preload.cjs'),launcher=path.join(scratch,'launcher.cjs');
    await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('studio:event',listener);return()=>ipcRenderer.removeListener('studio:event',listener)}});`);
    await writeFile(launcher, `${QA_HEADLESS_LAUNCHER_GUARD}
const {app, BrowserWindow, ipcMain, session} = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(scratch, 'browser-profile'))});
app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));let window;
const{saveWindowBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-save-window-backend.mjs')).href)});
globalThis.qa = await saveWindowBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  emit: event => window?.webContents.send('studio:event', event),
});
ipcMain.handle('qa:invoke',(event,method,payload)=>qa.invoke(event.sender,method,payload));
window=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload:${JSON.stringify(preload)},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
await window.loadFile(${JSON.stringify(path.join(dist, 'index.html'))});
})().catch(error=>{console.error(error);app.exit(1)});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});
    watchdog=setTimeout(()=>{timedOut=true;killQaProcessTree(app.process());},120000);
    page=await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',error=>report.errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
    // Observation only; product handlers receive ordinary browser input/clicks.
    await page.evaluate(()=>{
      for(const kind of ['input','click'])document.addEventListener(kind,event=>{
        const el=event.target.closest('input,textarea,button');
        if(el)window.studio.invoke('qa.observe',{kind,label:el.getAttribute('aria-label')||el.textContent?.trim().slice(0,80),...(kind==='input'?{value:el.value}:{}),at:Date.now()});
      },true);
    });
    for(const [name,chats,messages] of [['singleHistory',1,100000],['manyHistories',100,1000]]) {
      console.log('QA_START '+name);
      await app.evaluate(async(_electron,shape)=>qa.prepare(...shape),[chats,messages]);
      await page.getByRole('button',{name:'Exomina home',exact:true}).click();
      const composer=page.getByRole('textbox',{name:'Message',exact:true});
      await composer.waitFor();
      await page.evaluate(()=>{
        window.qaFrames={last:performance.now(),ticks:0,maxGapMs:0,running:true};
        function pulse(now){const s=window.qaFrames;if(!s.running)return;s.maxGapMs=Math.max(s.maxGapMs,now-s.last);s.last=now;s.ticks++;requestAnimationFrame(pulse);}requestAnimationFrame(pulse);
      });
      const run=await app.evaluate(()=>qa.start());
      const startAction=performance.now();
      await composer.fill('Unsent draft during '+name+' saves 🛰');
      await composer.press('End');await composer.press('!');
      const draft=await composer.inputValue();
      assert.equal(draft,'Unsent draft during '+name+' saves 🛰!');
      await page.getByRole('button',{name:'Library',exact:true}).click();
      await page.getByRole('button',{name:'Edit Save workload project',exact:true}).click();
      await page.getByLabel('Project instructions',{exact:true}).fill('Saved while '+name+' history bookkeeping was active');
      await page.getByRole('button',{name:'Save',exact:true}).click();
      await page.locator('.workbench-editor').waitFor({state:'detached'});
      await page.getByRole('button',{name:'Edit Save workload project',exact:true}).click();
      const newer='Newer unsaved project draft during '+name;
      await page.getByLabel('Project instructions',{exact:true}).fill(newer);
      const actionMs=performance.now()-startAction;
      const result=await app.evaluate(()=>qa.finish());
      assert.equal(result.id,run.id);assert.ok(result.rounds.length>0);assert.ok(result.mainTicks>0);
      assert.equal(result.reopened.messages,100000);assert.equal(result.reopened.chats,chats);
      assert.equal(result.reopened.project.instructions,'Saved while '+name+' history bookkeeping was active');
      assert.equal(await page.getByLabel('Project instructions',{exact:true}).inputValue(),newer);
      const inputs=result.observations.filter(o=>o.kind==='input'&&o.workloadId===run.id&&!o.workloadDone&&o.saving);
      const clicks=result.observations.filter(o=>o.kind==='click'&&o.workloadId===run.id&&!o.workloadDone&&o.saving);
      assert.ok(inputs.length>0,'Real input IPC must be handled while Store is saving');
      assert.ok(clicks.some(o=>o.label==='Library'),'Library navigation IPC must be handled while Store is saving');
      assert.ok(inputs.some(o=>o.label==='Project instructions'&&o.value===newer),'Newer project input must arrive during an actual save');
      assert.ok(result.observations.some(o=>o.kind==='projectSaveEntry'&&o.saving&&o.workloadId===run.id&&!o.workloadDone),'Project save handler must enter during an actual save');
      assert.ok(result.calls.includes('projects.save'),'Actual project form must save through Workbench');
      const frames=await page.evaluate(()=>{window.qaFrames.running=false;return window.qaFrames;});assert.ok(frames.ticks>0);
      report.checks[name]={passed:true,shape:{chats,messages:100000},rounds:result.rounds,mainTicks:result.mainTicks,maxMainGapMs:result.maxMainGapMs,hiddenFrameDiagnostic:frames,journeyElapsedMs:actionMs,inputEventsDuringSave:inputs.length,libraryClicksDuringSave:clicks.filter(o=>o.label==='Library').length,projectSaveEnteredDuringSave:true,newerInputDuringSave:true,projectSavedExactly:true,unsavedProjectDraftPreserved:true,reopenedExactly:result.reopened.exact,observations:result.observations};
      if(visuals) {
        await bounded(page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))),5000,'Capture paint');
        const image=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:960}).toJPEG(45).toString('base64'));
        console.log('QA_VISUAL '+name+' '+image);
      }
      await page.getByRole('button',{name:'Cancel',exact:true}).click();
      await page.getByRole('button',{name:'Exomina home',exact:true}).click();
      assert.equal(await composer.inputValue(),draft,'Unsent composer draft survives Library navigation and saves');
      report.checks[name].unsentComposerDraftPreserved=true;
      console.log(JSON.stringify({journey:name,passed:true,rounds:result.rounds.length,mainTicks:result.mainTicks,maxMainGapMs:result.maxMainGapMs,projectSaveEnteredDuringSave:true,newerInputDuringSave:true,reopenedExactly:true}));
    }
    assert.deepEqual(report.errors,[]);
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isVisible())),false);
    report.passed=Object.keys(report.checks).length===2&&Object.values(report.checks).every(c=>c.passed);
  } catch(error) {report.error=error.stack;report.passed=false;}
  finally {
    clearTimeout(watchdog);
    if (page) {
      report.finalView = await page.locator('body').innerText({timeout: 3000}).catch(() => null);
    }
    if (timedOut) {
      report.timedOut = true;
      report.passed = false;
    }
    await finishRenderedQaRecovery(qaOutput, report, {
      app, closeTimeoutMs: 20000, exitTimeoutMs: 5000,
    });
    console.log(JSON.stringify(report, null, 2));
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const report=await qualifySaveWindow({visuals:process.argv.includes('--visuals')});if(!report.passed)process.exitCode=1;
}
