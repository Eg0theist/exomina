// Production-built App, synthetic dialogs/IPC, real production folder actions.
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
const bounded=async(promise,ms,label)=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}finally{clearTimeout(timer);}};

export async function qualifyWorkspaceChoices({visuals=false}={}) {
  const run = await createDisposableRenderedQaOutput('exomina-workspace-choices-', {
    splitScratch: true,
  });
  const {output, scratch} = run;
  const report={output,scope:'Production-built App controls through synthetic IPC and dialogs to the exact WorkspaceChoices module delegated to by main, real Workbench/WorkspaceTools/journal Store. Activity and competing calls are synthetic. Full main bootstrap, native dialogs, OS permissions, providers, installed accounts and profile are not tested.',checks:{},errors:[]};
  let app, page, watchdog, timedOut = false;
  try{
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
const{workspaceChoicesBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-workspace-choices-backend.mjs')).href)});
globalThis.qa = await workspaceChoicesBackend({
  root: ${JSON.stringify(scratch)},
  emit: event => window?.webContents.send('studio:event', event),
});
ipcMain.handle('qa:invoke',(event,method,payload)=>qa.invoke(event.sender,method,payload));
window = new BrowserWindow({
  show: false,
  width: 1440,
  height: 1000,
  webPreferences: {
    preload: ${JSON.stringify(preload)},
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
    offscreen: true,
  },
});
window.webContents.setFrameRate(60);
await window.loadFile(${JSON.stringify(path.join(dist, 'index.html'))});
})().catch(error=>{console.error(error);app.exit(1)});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app = await _electron.launch({args: [launcher], cwd: root, env, timeout: 20000});
    watchdog=setTimeout(()=>{timedOut=true;killQaProcessTree(app.process());},80000);
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
    const windowState = await app.evaluate(({BrowserWindow}) => {
      const window = BrowserWindow.getAllWindows()[0];
      return {
        visible: window.isVisible(),
        offscreen: window.webContents.isOffscreen(),
      };
    });
    assert.deepEqual(windowState, {visible: false, offscreen: true});
    const openContext=async()=>{const button=page.getByRole('button',{name:/Chat context and options\. Memory/});if(await button.getAttribute('aria-expanded')!=='true')await button.click();};
    const configure=value=>app.evaluate((_electron,value)=>qa.configure(value),value);
    const snapshot=()=>app.evaluate(()=>qa.snapshot());
    const reset=async()=>{await app.evaluate(()=>qa.reset());await page.getByRole('button',{name:'Exomina home',exact:true}).click();};
    const library=async()=>{await page.getByRole('button',{name:'Library',exact:true}).click();await page.locator('.workbench-card').filter({hasText:'Folder choice project'}).waitFor();};
    const card=()=>page.locator('.workbench-card').filter({has:page.getByRole('heading',{name:'Folder choice project',exact:true})});
    const waitPaused=stage=>bounded((async()=>{while(await app.evaluate(()=>qa.paused())!==stage)await new Promise(resolve=>setTimeout(resolve,30));})(),7000,'Synthetic '+stage+' dialog');
    const record=async(name,extra={})=>{report.checks[name]={passed:true,...extra};console.log(JSON.stringify({journey:name,passed:true}));};

    await reset();await configure({folder:'second'});await openContext();await page.getByRole('button',{name:'Workspace',exact:true}).click();
    await page.getByRole('button',{name:'Workspace',exact:true}).filter({has:page.locator('span',{hasText:'project-second'})}).waitFor();
    let state=await snapshot();assert.equal(state.workspace,state.folders.second);assert.equal(state.providerWorkspace,state.folders.second);assert.equal(state.disk.settings.workspace,state.folders.second);assert.deepEqual(state.chat.sessions,{'api:model':'synthetic-api'});await record('globalSuccess',{nativeSessionsCleared:true,durable:true});

    await reset();await configure({cancel:true});await openContext();await page.getByRole('button',{name:'Workspace',exact:true}).click();
    await page.getByRole('button',{name:'Workspace',exact:true}).filter({has:page.locator('span',{hasText:'project-first'})}).waitFor();state=await snapshot();assert.equal(state.workspace,state.folders.first);assert.equal(state.chat.sessions['codex:auto'],'synthetic-session');await record('globalCancel');

    await reset();await configure({folder:'second',pauseAt:'trust'});await openContext();await page.getByRole('button',{name:'Workspace',exact:true}).click();await waitPaused('trust');await app.evaluate(()=>{qa.activity();qa.release();});
    await page.getByText('Stop active tasks and terminal commands or sessions before changing folders.',{exact:true}).waitFor();state=await snapshot();assert.equal(state.workspace,state.folders.first);assert.equal(state.chat.sessions['codex:auto'],'synthetic-session');await record('globalWorkStarted',{feedbackVisible:true,sessionsPreserved:true});

    await reset();await library();await configure({folder:'second'});await card().getByRole('button',{name:'Choose folder',exact:true}).click();await card().locator('.path-text').filter({hasText:'project-second'}).waitFor();
    state=await snapshot();assert.equal(state.project.folder,state.folders.second);assert.deepEqual(state.project.files,[]);assert.deepEqual(state.chat.sessions,{});assert.equal(state.disk.projects[0].folder,state.folders.second);await record('projectSuccess',{durable:true,sessionsCleared:true});

    for(const variant of ['open','trust']){
      await reset();await library();await configure({folder:'second',...(variant==='open'?{cancel:true}:{decline:true})});await card().getByRole('button',{name:'Choose folder',exact:true}).click();await card().getByRole('button',{name:'Choose folder',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('.workbench-card button:disabled'));
      state=await snapshot();assert.equal(state.project.folder,state.folders.first);assert.equal(state.chat.sessions['codex:auto'],'synthetic-session');await record('projectCancel-'+variant);
    }

    await reset();await library();await configure({folder:'second',pauseAt:'open'});await card().getByRole('button',{name:'Choose folder',exact:true}).click();await waitPaused('open');await app.evaluate(async()=>{await qa.replaceProject();qa.release();});
    await page.getByRole('alert').filter({hasText:'The project changed while choosing its folder or shared files. Choose again.'}).waitFor();await page.getByRole('heading',{name:'Changed project metadata',exact:true}).waitFor();
    state=await snapshot();assert.equal(state.project.folder,state.folders.first);assert.equal(state.project.instructions,'New synthetic instructions');assert.equal(state.disk.projects[0].name,'Changed project metadata');await record('projectReplaced',{feedbackVisible:true,newMetadataPreserved:true});
    if(visuals){await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const jpeg=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:800}).toJPEG(30).toString('base64'));console.log('QA_VISUAL '+jpeg);}

    await reset();await library();await configure({folder:'first',files:['two.txt','one.txt']});await card().getByRole('button',{name:'Add shared files',exact:true}).click();await card().getByRole('button',{name:'Remove shared file two.txt',exact:true}).waitFor();
    state=await snapshot();assert.deepEqual(state.project.files,['one.txt','two.txt']);assert.deepEqual(state.disk.projects[0].files,['one.txt','two.txt']);await card().getByRole('button',{name:'Remove shared file one.txt',exact:true}).click();await card().getByRole('button',{name:'Remove shared file one.txt',exact:true}).waitFor({state:'detached'});
    state=await snapshot();assert.deepEqual(state.disk.projects[0].files,['two.txt']);await record('sharedFilesAndRemoval',{durable:true,deduplicated:true});

    await reset();await library();await configure({cancel:true});await card().getByRole('button',{name:'Add shared files',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.workbench-card button:disabled'));state=await snapshot();assert.deepEqual(state.project.files,['one.txt']);await record('sharedFilesCancel');

    await reset();await library();await configure({folder:'first',files:['two.txt'],pauseAt:'open'});await card().getByRole('button',{name:'Add shared files',exact:true}).click();await waitPaused('open');
    // Simulate a second admitted action while the real file chooser is pending.
    // The competing action uses the same production module, not direct mutation.
    await app.evaluate(async()=>{await qa.competingFolder();qa.release();});
    await page.getByRole('alert').filter({hasText:'The project changed while choosing its folder or shared files. Choose again.'}).waitFor();state=await snapshot();assert.equal(state.project.folder,state.folders.third);assert.deepEqual(state.project.files,[]);assert.deepEqual(state.disk.projects[0].files,[]);await record('sharedFilesFolderChanged',{feedbackVisible:true,newFolderPreserved:true});
    await reset();await configure({folder:'second'});await app.evaluate(()=>qa.failNextSave());await openContext();await page.getByRole('button',{name:'Workspace',exact:true}).click();
    await page.getByText(/Saving was not confirmed\. Folder or shared-file changes may still be active/).waitFor();
    await page.getByRole('button',{name:'Workspace',exact:true}).filter({has:page.locator('span',{hasText:'project-second'})}).waitFor();
    state=await snapshot();assert.equal(state.workspace,state.folders.second);assert.equal(state.disk.settings.workspace,state.folders.first);await record('globalSaveFailure',{feedbackVisible:true,liveFolderRefreshed:true,durabilityNotClaimed:true});
    await configure({folder:'second'});await openContext();await page.getByRole('button',{name:'Workspace',exact:true}).click();
    await page.getByRole('button',{name:'Workspace',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('button[aria-label="Workspace"]:disabled'));
    state=await snapshot();assert.equal(state.disk.settings.workspace,state.folders.second);await record('globalSaveRetry',{durable:true});
    assert.deepEqual(report.errors,[]);assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isVisible())),false);
    report.passed=Object.keys(report.checks).length===12&&Object.values(report.checks).every(check=>check.passed);
  }catch(error){report.error=error.stack;report.passed=false;}
  finally {
    clearTimeout(watchdog);
    if (page) {
      report.finalView = await page.locator('body').innerText({timeout: 2000}).catch(() => null);
    }
    if (timedOut) {
      report.timedOut = true;
      report.passed = false;
    }
    await finishRenderedQaRecovery(run, report, {
      app, closeTimeoutMs: 6000, exitTimeoutMs: 4000,
    });
    console.log('QA_REPORT ' + JSON.stringify(report));
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await qualifyWorkspaceChoices({visuals:process.argv.includes('--visuals')});if(!report.passed)process.exitCode=1;}
