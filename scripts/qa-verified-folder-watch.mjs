// Current production review/settings component, real AgentTriggers and Store.
// All directories are synthetic system-temp fixtures; no accounts or providers.
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdtemp,mkdir,writeFile,rename,lstat,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function qualifyVerifiedFolderWatch({visuals=false}={}){
 const output=await mkdtemp(path.join(os.tmpdir(),'exomina-folder-review-qa-'));
 const report={scope:'Default production Vite build plus production LocalAISettings component with real AgentTriggers/Store/native root verification and synthetic IPC; full App/main, installed state and real providers are outside scope.',checks:[],errors:[],output};
 let agent,app,watchdog,store;
 try{
  const started=performance.now();await build({root,logLevel:'error',build:{outDir:path.join(output,'production'),emptyOutDir:true}});report.productionBuildMs=performance.now()-started;
  store=new Store(path.join(output,'data'),{journal:false});await store.init();store.state.settings.agent={enabled:true,dailyBudget:10};store.state.schedules=[{id:'task',name:'Synthetic task'}];
  const folder=path.join(output,'watched');await mkdir(folder);let runs=0;
  agent=new AgentTriggers({store,runTask:async()=>{runs++;throw Error('No provider requests in QA');}});
  const trigger=await agent.saveTrigger({name:'Synthetic folder review',folder,taskId:'task',filter:'*.txt'}),watcher=agent.watchers.get(trigger.id).watcher;await watcher.ready;assert.equal(watcher.active,true);
  const files=['reports/Quarterly summary.txt','notes/Δοκιμή 🌍.txt'];for(const f of files)agent.noticed(trigger.id,f);
  await rename(folder,path.join(output,'old-root'));await mkdir(folder);await watcher.check().catch(()=>{});await store.queue;
  assert.equal(trigger.enabled,false);assert.equal(agent.inbox().length,1);assert.deepEqual(agent.inbox()[0].files,files);assert.equal(runs,0);
  const normalize=p=>p.replaceAll('\\','/');
  const native="window.qaListeners=new Set();window.studio={invoke:async(method,payload={})=>{const reply=await window.qaCall({method,payload});if(reply.error)throw Error(reply.error);return reply.value;},onEvent:f=>{window.qaListeners.add(f);return()=>window.qaListeners.delete(f);}};";
  const entry="import 'qa-folder-native';import React from 'react';import{createRoot}from'react-dom/client';import LocalAISettings from "+JSON.stringify(normalize(path.join(root,'src/LocalAISettings.jsx')))+";\n"+
   ['theme.css','styles.css','mobile.css','refresh.css','chat-layout.css','chat-flair.css','live-followups.css','extravagant-themes.css','extensions.css','theme-materials.css','shell-redesign.css','views-redesign.css','settings-layout.css'].map(file=>'import '+JSON.stringify(normalize(path.join(root,'src',file)))+';').join('\n')+
   "\nfunction Toggle({label,checked,disabled}){return React.createElement('input',{type:'checkbox','aria-label':label,checked,disabled,readOnly:true});}createRoot(document.getElementById('root')).render(React.createElement(LocalAISettings,{settings:{agent:{enabled:true,dailyBudget:10},decisionLayer:{enabled:false}},saveSettings:async()=>{throw Error('Unexpected settings write');},Toggle,tasks:[{id:'task',name:'Synthetic task'}],onOpen:()=>{throw Error('No result chat');},onTasks:()=>{throw Error('Unexpected navigation');}}));";
  const fixtureStart=performance.now();await build({root,configFile:false,logLevel:'error',plugins:[{name:'folder-review-fixture',resolveId:id=>['qa-folder-entry','qa-folder-native'].includes(id)?'\0'+id:undefined,load:id=>id==='\0qa-folder-entry'?entry:id==='\0qa-folder-native'?native:undefined}],build:{outDir:path.join(output,'renderer'),rollupOptions:{input:'qa-folder-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});report.fixtureBuildMs=performance.now()-fixtureStart;
  await writeFile(path.join(output,'renderer/index.html'),'<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><main id="root" style="max-width:640px;padding:16px;margin:auto"></main><script src="entry.js"></script></body></html>');
  await mkdir(path.join(output,'profile'));const launcher=path.join(output,'launcher.cjs');await writeFile(launcher,QA_HEADLESS_LAUNCHER_GUARD+"\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',"+JSON.stringify(path.join(output,'profile'))+");app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));new BrowserWindow({show:false,width:1280,height:900,webPreferences:{backgroundThrottling:false}}).loadFile("+JSON.stringify(path.join(output,'renderer/index.html'))+");});");
  const env={...process.env};for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization|^(NODE_OPTIONS|BUN_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(key))delete env[key];
  app=await _electron.launch({args:[launcher],cwd:root,env,timeout:30000});watchdog=setTimeout(()=>killQaProcessTree(app.process()),55000);
  const page=await app.firstWindow();page.setDefaultTimeout(5000);page.on('pageerror',e=>report.errors.push(e.message));
  await page.exposeFunction('qaCall',async({method,payload})=>{try{
   if(method==='decision.status')return {value:{agent:structuredClone(agent.view()),models:[],status:null}};
   if(method==='agent.saveTrigger'){const value=await agent.saveTrigger(payload);await agent.watchers.get(value.id)?.watcher.ready;return {value:structuredClone(value)};}
   throw Error('Unexpected synthetic IPC: '+method);
  }catch(e){return {error:e.message};}});
  await page.reload();await page.locator('.local-ai-inbox').waitFor();
  for(const [width,height] of [[1280,900],[780,850]]){
   await page.setViewportSize({width,height});const card=page.locator('.local-ai-inbox');assert.equal(await card.count(),1);const reason=await card.locator('p').textContent();assert.match(reason,/watched folder changed or could not be verified/);assert.match(reason,/enable the trigger again/);assert.match(reason,/watching has stopped/);
   assert.match(await page.locator('.local-ai-trigger small').textContent(),/Paused/);assert.equal(await card.getByRole('button').count(),0);
   await card.locator('summary').focus();await page.keyboard.press('Enter');assert.deepEqual(await card.locator('li').allTextContents(),files);await page.keyboard.press('Enter');
   await page.getByRole('heading',{name:'Review inbox',exact:true}).scrollIntoViewIfNeeded();const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,card:{client:document.querySelector('.local-ai-inbox').clientWidth,scroll:document.querySelector('.local-ai-inbox').scrollWidth}}));assert.ok(dimensions.scroll<=width);assert.ok(dimensions.card.scroll<=dimensions.card.client+1);
   report.checks.push({kind:'stopped-review',width,height,passed:true,reason,exactPaths:files.length,noTaskActions:true,noHorizontalOverflow:true});
   if(visuals)console.log('QA_VISUAL '+(await page.screenshot({type:'jpeg',quality:55,animations:'disabled',timeout:10000})).toString('base64'));
  }
  await page.locator('.local-ai-trigger').getByRole('button',{name:'Edit',exact:true}).click();const enabled=page.getByLabel('Enable this trigger',{exact:true});assert.equal(await enabled.isChecked(),false);await enabled.check();await page.getByRole('button',{name:'Save trigger',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('.local-ai-form'));assert.match(await page.locator('.local-ai-trigger small').textContent(),/Enabled/);assert.equal(agent.view().watching.length,1);assert.equal(agent.runsToday(),0);assert.equal(runs,0);assert.equal(agent.inbox().length,1);report.checks.push({kind:'explicit-reenable',passed:true,noPastEventRuns:true});
  assert.deepEqual(report.errors,[]);report.passed=true;
 }catch(error){report.passed=false;report.failure=error.stack;}
 finally{
  clearTimeout(watchdog);agent?.stop();if(store)await store.queue.catch(()=>{});
  let closed=!app;if(app){let timer;try{await Promise.race([app.close(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic window close timed out')),7000);})]);closed=true;}catch(e){await killQaProcessTree(app.process());report.closeError=e.message;report.passed=false;}finally{clearTimeout(timer);}}
  if(closed&&report.passed){assert.equal(path.dirname(output),path.resolve(os.tmpdir()));assert.ok((await lstat(output)).isDirectory());await rm(output,{recursive:true,force:true,maxRetries:0});report.scratchRemoved=true;}
 }
 return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const result=await qualifyVerifiedFolderWatch({visuals:process.argv.includes('--visuals')});console.log('QA_REPORT '+JSON.stringify(result));if(!result.passed)process.exitCode=1;}
