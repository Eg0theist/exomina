// Built production FeatureFrame/MessagePort/bootstrap with real feature services.
// Unique hidden Electron profile and all generated files live in owned OS temp.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {closeRenderedQa, createDisposableRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifyFeatureStorage({visuals=false}={}){
  const {output, finish} = await createDisposableRenderedQaOutput(
    'exomina-feature-storage-qa-'
  );
  const report={output,scope:'Built production FeatureFrame, production feature bootstrap and custom protocol; real FeaturePackages and FeatureSandbox in hidden Electron. Synthetic top-level IPC, DOM click entry and package; no whole App/main dispatcher, coordinate/native interaction, owner profile or provider calls.',checks:{},errors:[]};
  let app, child, page, watchdog, timedOut = false;
  try{
    const entry=`import React,{useState}from'react';import{createRoot}from'react-dom/client';import FeatureFrame from ${JSON.stringify(path.join(root,'src/FeatureFrame.jsx').replaceAll('\\','/'))};
function Harness(){const[spec,setSpec]=useState({id:'storage-board'}),[revision,setRevision]=useState(0);window.qaMount=value=>{setSpec(value);setRevision(n=>n+1);};return React.createElement('main',null,React.createElement('h1',null,'Feature save qualification'),React.createElement(FeatureFrame,{...spec,key:revision,placement:'page',title:'Storage board'}));}createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
    const started=performance.now();
    await build({configFile:false,root,logLevel:'error',publicDir:false,plugins:[{name:'qa-feature-storage-entry',resolveId:id=>id==='qa-feature-storage-entry'?'\0qa-feature-storage-entry':undefined,load:id=>id==='\0qa-feature-storage-entry'?entry:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-feature-storage-entry',output:{format:'iife',entryFileNames:'entry.js'}}}});
    report.build={elapsedMs:performance.now()-started,entrySha256:createHash('sha256').update(await readFile(path.join(output,'renderer/entry.js'))).digest('hex')};
    await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><meta charset="utf-8"><style>body{background:#10131b;color:#eef;font:16px system-ui;padding:12px}iframe{width:100%;height:470px;border:1px solid #456}</style><div id="root"></div><script src="entry.js"></script>');
    const preload=path.join(output,'preload.cjs'),launcher=path.join(output,'launcher.cjs');
    await mkdir(path.join(output,'browser-profile'));
    await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('studio:event',listener);return()=>ipcRenderer.removeListener('studio:event',listener)}});`);
    await writeFile(launcher + '.json', JSON.stringify({
      profile: path.join(output,'browser-profile'),
      backendUrl: pathToFileURL(path.join(root,'scripts/qa-feature-storage-backend.mjs')).href,
      dataDir: path.join(output,'features'),
      preload,
      rendererFile: path.join(output,'renderer/index.html')
    }), 'utf8');
    await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session,protocol,ipcMain}=require('electron');protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);app.setPath('userData',launchData.profile);app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();let window;const{featureStorageBackend}=await import(launchData.backendUrl);globalThis.qa=await featureStorageBackend({root:launchData.dataDir,emit:event=>window?.webContents.send('studio:event',event)});
session.defaultSession.protocol.handle('exomina-feature',request=>qa.sandbox.serve(request));session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
ipcMain.handle('qa:invoke',(event,method,payload)=>{if(event.sender!==window.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(method,payload);});
window=new BrowserWindow({show:false,width:1000,height:700,webPreferences:{preload:launchData.preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));await window.loadFile(launchData.rendererFile);
})().catch(error=>{console.error(error);app.exit(1)});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app = await electron.launch({args: [launcher], cwd: root, env, timeout: 25000});
    child = app.process();
    watchdog = setTimeout(() => {
      timedOut = true;
      killQaProcessTree(child);
    }, 65000);
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));report.navigations=[];page.on('framenavigated',frame=>report.navigations.push({url:frame.url(),at:Date.now()}));
    // DOM entry is deliberate: the hidden custom-scheme frame stopped receiving
    // coordinate clicks after replacement during fixture development. This checks
    // real page handlers/MessagePorts, not native pointer delivery.
    const click=locator=>locator.evaluate(button=>button.click());
    const frame=()=>page.frameLocator('iframe.feature-frame');
    const ready=async()=>{await frame().locator('#status').filter({hasText:'Ready'}).waitFor();};
    const save=async text=>{await frame().getByRole('textbox',{name:'Board text'}).fill(text);await click(frame().getByRole('button',{name:'Save board',exact:true}));};
    const status=()=>frame().locator('#status');
    const read=async expected=>{await click(frame().getByRole('button',{name:'Read saved board',exact:true}));await frame().locator('#value').filter({hasText:JSON.stringify(expected)}).waitFor();assert.equal(await frame().locator('#value').textContent(),JSON.stringify(expected));};
    const until=async fn=>{const end=Date.now()+7000;while(!await fn()){if(Date.now()>end)throw Error('Backend observation timed out');await new Promise(resolve=>setTimeout(resolve,15));}};
    await ready();await save('acknowledged board');await status().filter({hasText:'Saved board'}).waitFor();await read('acknowledged board');assert.equal(await app.evaluate(()=>qa.fresh()),'acknowledged board');report.checks.acknowledgedReopen={passed:true};
    await app.evaluate(()=>qa.failNext());await save('failed edit');await status().filter({hasText:'Save failed:'}).waitFor();await read('acknowledged board');assert.equal(await app.evaluate(()=>qa.fresh()),'acknowledged board');report.checks.failedWrite={passed:true,observedStatus:await status().textContent()};
    if(visuals){
      await status().evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      report.visualDom=await status().textContent();
      const capture=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:900}).toJPEG(45).toString('base64')));console.log('QA_VISUAL failed-write '+capture);}
    const before=await app.evaluate(()=>qa.hold());await save('delayed edit');await until(async()=>await app.evaluate(()=>qa.stats().entered)>before);await read('acknowledged board');await app.evaluate(()=>qa.release());await status().filter({hasText:'Saved board'}).waitFor();await read('delayed edit');report.checks.pendingRead={passed:true};
    await click(frame().getByRole('button',{name:'Save 24 cards'}));await status().filter({hasText:'Saved 24 cards'}).waitFor();const stored=await app.evaluate(()=>qa.saved());for(let i=0;i<24;i++)assert.deepEqual(stored['card-'+i],{i,text:'card '+i});report.checks.concurrentBridge={passed:true,cards:24};
    const beforeUpdate=await app.evaluate(()=>qa.hold());await save('stale generation');await until(async()=>await app.evaluate(()=>qa.stats().entered)>beforeUpdate);await app.evaluate(()=>qa.install('1.1.0'));await page.getByRole('status').filter({hasText:'turned off, removed or updated'}).waitFor();await app.evaluate(()=>qa.release());await app.evaluate(()=>Promise.all([...qa.sandbox.saves.values()]));assert.equal(await app.evaluate(()=>qa.fresh()),'delayed edit');await click(page.getByRole('button',{name:'Reload',exact:true}));await ready();await read('delayed edit');await save('replacement generation');await status().filter({hasText:'Saved board'}).waitFor();assert.equal(await app.evaluate(()=>qa.fresh()),'replacement generation');report.checks.updateDuringSave={passed:true};
    const preview=await app.evaluate(()=>qa.preview());await page.evaluate(spec=>window.qaMount(spec),preview);await ready();await save('preview only');await status().filter({hasText:'Saved board'}).waitFor();await read('preview only');assert.equal(await app.evaluate(()=>qa.fresh()),'replacement generation');report.checks.previewIsolation={passed:true};
    assert.deepEqual(report.errors,[]);report.passed=true;
  }catch(error){
    report.error=error.stack;report.passed=false;
    try{report.observed=await page?.evaluate(()=>({text:document.body.innerText,frames:[...document.querySelectorAll('iframe')].map(frame=>({src:frame.src}))}));report.frameObservations=await Promise.all(page.frames().filter(frame=>frame!==page.mainFrame()).map(frame=>frame.evaluate(()=>({body:document.body.innerText,read:window.qaRead,clicks:window.qaClicks,onclick:typeof document.querySelector('#read')?.onclick,rect:document.querySelector('#read')?.getBoundingClientRect().toJSON(),info:window.exomina?.info()})).catch(error=>error.message)));report.backendObservation=await app?.evaluate(async()=>({saved:await qa.saved(),fresh:await qa.fresh(),mounts:[...qa.sandbox.mounts.values()].map(mount=>({token:mount.token,generation:mount.generation})),stats:qa.stats()}));}catch(problem){report.observationError=problem.message;}
  }
  finally{
    if (app) {
      await closeRenderedQa(app, child, report);
    }
    clearTimeout(watchdog);
    if (timedOut) {
      report.timedOut = true;
      report.passed = false;
    }
    await finish(report);
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const report=await qualifyFeatureStorage({visuals:process.argv.includes('--visuals')});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
