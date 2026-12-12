// Existing production inbox, supplied by real AgentTriggers/Store on synthetic data.
// Transient hidden Electron window; no accounts, model requests or live filesystem watches.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdtemp,mkdir,writeFile,lstat,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {observationFixture,settle} from '../test/support/trigger-observation-fixture.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyTriggerObservations({visuals=false}={}){
  const output=await mkdtemp(path.join(os.tmpdir(),'exomina-trigger-observation-qa-'));
  const report={scope:'Production-built LocalAISettings inbox with production AgentTriggers and Store; synthetic IPC, watch callbacks, clock, timers and provider stub. Full App/main and native delivery are outside scope.',checks:[],errors:[],output};
  let app,f,watchdog;
  try{
    const store=new Store(path.join(output,'data'),{journal:false});await store.init();
    store.state.settings.agent={enabled:true,dailyBudget:10};store.state.schedules=[{id:'task',name:'Synthetic task'}];
    f=await observationFixture({store});
    f.watches[0].callback('change',null);await f.advance(30000);await store.queue;await settle();
    const expectedFiles=['reports/Quarterly summary.txt','notes/Δοκιμή 🌍.txt',...Array.from({length:42},(_,i)=>'reports/item-'+i+'.txt')];
    for(const name of expectedFiles)f.watches[0].callback('change',name);
    f.watches[0].handlers.error(Error('Synthetic watcher closure'));await store.queue;await settle();
    f.agent.refresh();const save=store.save.bind(store);store.save=async()=>{throw Error('Synthetic notice acknowledgment loss');};
    f.watches.at(-1).callback('change',null);await f.advance(60000);await settle();store.save=save;
    assert.equal(f.agent.view().inbox.length,3);assert.equal(f.agent.view().inbox[0].persistenceUnconfirmed,true);
    assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);
    const normalized=file=>file.replaceAll('\\','/');
    const native="window.qaListeners=new Set();window.qaEmit=e=>{for(const f of window.qaListeners)f(e);};window.studio={invoke:async(method,payload={})=>{const r=await window.qaCall({method,payload});if(r.error)throw Error(r.error);return r.value;},onEvent:f=>{window.qaListeners.add(f);return()=>window.qaListeners.delete(f);}};";
    const entry="import 'qa-observation-native';import React from 'react';import{createRoot}from'react-dom/client';import LocalAISettings from "+JSON.stringify(normalized(path.join(root,'src/LocalAISettings.jsx')))+";\n"+
      ['theme.css','styles.css','mobile.css','refresh.css','chat-layout.css','chat-flair.css','live-followups.css','extravagant-themes.css','extensions.css','theme-materials.css','shell-redesign.css','views-redesign.css','settings-layout.css'].map(file=>'import '+JSON.stringify(normalized(path.join(root,'src',file)))+';').join('\n')+
      "\nfunction Toggle({label,checked,disabled}){return React.createElement('input',{type:'checkbox','aria-label':label,checked,disabled,readOnly:true});}createRoot(document.getElementById('root')).render(React.createElement(LocalAISettings,{settings:{agent:{enabled:true},decisionLayer:{enabled:false}},saveSettings:async()=>{throw Error('Unexpected settings action');},Toggle,tasks:[{id:'task',name:'Synthetic task'}],onOpen:()=>{throw Error('Unexpected chat open');},onTasks:()=>{throw Error('Unexpected navigation');}}));";
    const buildStart=performance.now();
    await build({root,configFile:false,logLevel:'error',plugins:[{name:'observation-inbox-fixture',resolveId:id=>['qa-observation-entry','qa-observation-native'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-observation-entry'?entry:id==='\0qa-observation-native'?native:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-observation-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
    report.fixtureBuildMs=performance.now()-buildStart;
    await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><main id="root" style="max-width:640px;padding:16px;margin:auto"></main><script src="entry.js"></script></body></html>');
    await mkdir(path.join(output,'profile'));
    const launcher=path.join(output,'launcher.cjs');
    await writeFile(launcher,QA_HEADLESS_LAUNCHER_GUARD+"\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',"+JSON.stringify(path.join(output,'profile'))+");app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));new BrowserWindow({show:false,width:1280,height:900,webPreferences:{backgroundThrottling:false}}).loadFile("+JSON.stringify(path.join(output,'renderer/index.html'))+");});");
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});
    watchdog=setTimeout(()=>killQaProcessTree(app.process()),55000);
    const page=await app.firstWindow();page.setDefaultTimeout(5000);page.on('pageerror',e=>report.errors.push(e.message));
    await page.exposeFunction('qaCall',({method})=>method==='decision.status'?{value:{agent:structuredClone(f.agent.view()),models:[],status:null}}:{error:'Unexpected synthetic IPC: '+method});
    await page.reload();await page.locator('.local-ai-inbox').first().waitFor();
    for(const [width,height] of [[1280,900],[780,850]]){
      await page.setViewportSize({width,height});const rows=page.locator('.local-ai-inbox');assert.equal(await rows.count(),3);
      const reasons=await rows.locator('p').allTextContents();assert.equal(reasons.length,3);
      assert.match(reasons[0],/1 notification without a filename/);assert.match(reasons[0],/initial save.*not confirmed/);
      assert.match(reasons[1],/watching has stopped/);assert.match(reasons[1],/pending matching notifications were not dispatched/);assert.match(reasons[1],/Additional pending matching filenames were omitted/);
      assert.match(reasons[2],/watcher was left open/);
      assert.deepEqual(await rows.locator('strong').allTextContents(),Array(3).fill('Synthetic folder · failed'));
      assert.equal(await rows.getByRole('button').count(),0,'diagnostics expose no feedback/open-result action');
      const summary=rows.nth(1).locator('summary');await summary.focus();await page.keyboard.press('Enter');
      assert.deepEqual(await rows.nth(1).locator('li').allTextContents(),expectedFiles.slice(0,40));
      await page.keyboard.press('Enter');assert.equal(await rows.nth(1).locator('details').getAttribute('open'),null);
      await page.getByRole('heading',{name:'Review inbox',exact:true}).scrollIntoViewIfNeeded();
      const dimensions=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,rows:[...document.querySelectorAll('.local-ai-inbox')].map(node=>({client:node.clientWidth,scroll:node.scrollWidth}))}));
      assert.ok(dimensions.scrollWidth<=width);assert.ok(dimensions.rows.every(x=>x.scroll<=x.client+1));
      report.checks.push({width,height,passed:true,reasons,exactPendingPaths:40,noFeedback:true,noHorizontalOverflow:true});
      if(visuals)console.log('QA_VISUAL '+(await page.screenshot({type:'jpeg',quality:55,animations:'disabled',timeout:10000})).toString('base64'));
    }
    assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);assert.deepEqual(report.errors,[]);report.passed=true;
  }catch(error){report.passed=false;report.failure=error.stack;}
  finally{
    clearTimeout(watchdog);f?.agent.stop();if(f)await f.store.queue.catch(()=>{});
    let closed=!app;if(app){let timer;try{await Promise.race([app.close(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic window close timed out')),7000);})]);closed=true;}catch(error){await killQaProcessTree(app.process());report.closeError=error.message;report.passed=false;}finally{clearTimeout(timer);}}
    if(closed&&report.passed){try{assert.equal(path.dirname(output),path.resolve(os.tmpdir()));assert.ok((await lstat(output)).isDirectory());await rm(output,{recursive:true,force:true,maxRetries:0});report.scratchRemoved=true;}catch(error){report.cleanupError=error.message;report.passed=false;}}
  }
  return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const report=await qualifyTriggerObservations({visuals:process.argv.includes('--visuals')});console.log('QA_REPORT '+JSON.stringify(report));if(!report.passed)process.exitCode=1;}
