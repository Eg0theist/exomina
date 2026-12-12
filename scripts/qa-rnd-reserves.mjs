// Production component and reserve validator with synthetic IPC and brief data.
// Does not open the owner's profile, start R&D, or make network requests.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {rndSpec} from '../desktop/rnd.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=await mkdtemp(path.join(root,'../Workspace/qa-rnd-reserves-'));
const renderer=path.join(output,'renderer');await mkdir(renderer);
const component=path.join(root,'src/RndMode.jsx').replaceAll('\\','/');
const initial={id:'synthetic',name:'Reserve check',objective:'Check settings only.',sourceFolder:'C:/synthetic',provider:'codex',model:'auto',reservePercent:50,nearResetReserve:50,nearResetMinutes:60,finalReservePercent:50,finalResetMinutes:15,useFinalReserve:false,enabled:false,status:'paused'};
let programs=[initial],saveCount=0;
await build({root,configFile:false,logLevel:'error',plugins:[{name:'rnd-reserve-entry',resolveId:id=>id==='qa-entry'?'\0qa-entry':undefined,load:id=>id==='\0qa-entry'?`import React from 'react';import{createRoot}from'react-dom/client';import RndMode from ${JSON.stringify(component)};createRoot(document.getElementById('root')).render(React.createElement(RndMode,{catalog:[{id:'codex',name:'Test AI'}],connections:[{id:'codex',connected:true}]}));`:undefined}],build:{outDir:renderer,emptyOutDir:false,rollupOptions:{input:'qa-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
await writeFile(path.join(renderer,'index.html'),'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"><style>body{font:14px sans-serif;margin:24px;background:#17191f;color:#eee;--line:#555;--text:#eee;--text-3:#bbb;--warn:#fca}button,input,textarea,select{font:inherit;padding:6px}label{display:grid;gap:5px}.workbench-form-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:15px}.workbench-actions{display:flex;gap:12px}.rnd-editor{display:grid;gap:20px}button{cursor:pointer}.icon-button{display:inline-flex}</style></head><body><div id="root"></div><script>window.studio={invoke:async(method,payload)=>{const result=await window.qaCall({method,payload});if(result.error)throw Error(result.error);return result.value;},onEvent:()=>()=>{}};</script><script src="entry.js"></script></body></html>','utf8');
const launcher=path.join(output,'launcher.cjs');
await writeFile(launcher + '.json', JSON.stringify({
  profile: path.join(output,'profile'),
  rendererFile: path.join(renderer,'index.html')
}), 'utf8');
await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));new BrowserWindow({show:false,width:1200,height:1000}).loadFile(launchData.rendererFile);});`);
const report={passed:false,output,checks:{},errors:[],limitations:['Production R&D component with synthetic IPC and the real reserve validator.','Does not change or start a live R&D brief.']};
let app,page;
try{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:30000});page=await app.firstWindow();page.setDefaultTimeout(10000);
  page.on('pageerror',error=>report.errors.push(error.message));
  await page.exposeFunction('qaCall',async({method,payload})=>{try{
    if(method==='rnd.view')return {value:{programs}};
    assert.equal(method,'rnd.save');const value={...programs[0],...rndSpec(payload),enabled:false,status:'paused'};saveCount++;programs=[value];return {value};
  }catch(error){return {error:error.message};}});
  await page.reload();
  const editor=page.locator('.rnd-editor'),edit=()=>page.getByRole('button',{name:'Edit R&D brief Reserve check',exact:true}).click();
  await edit();await page.getByLabel('Normal reserve (%)',{exact:true}).fill('30');
  assert.equal(await page.getByLabel('Near-reset reserve (%)',{exact:true}).inputValue(),'30');
  assert.equal(await page.getByLabel('Final reserve (%)',{exact:true}).count(),0);
  await page.screenshot({path:path.join(output,'30-30.png'),fullPage:true});
  await page.getByRole('button',{name:'Save & close',exact:true}).click();await editor.waitFor({state:'detached'});
  assert.equal(saveCount,1);assert.equal(programs[0].reservePercent,30);assert.equal(programs[0].nearResetReserve,30);report.checks.disabledFinal30_30SavesAndCloses=true;
  await edit();await page.getByRole('button',{name:'Close R&D editor',exact:true}).click();await editor.waitFor({state:'detached'});report.checks.cornerCloseWorks=true;
  await edit();await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});report.checks.escapeClosesUnchangedEditor=true;
  await edit();await page.getByLabel('Normal reserve (%)',{exact:true}).fill('20');
  await page.keyboard.press('Escape');await page.getByRole('alertdialog',{name:'Discard unsaved changes?'}).waitFor();
  await page.getByRole('button',{name:'Keep editing',exact:true}).click();assert.equal(await page.getByLabel('Normal reserve (%)',{exact:true}).inputValue(),'20');
  await page.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Discard changes',exact:true}).click();await editor.waitFor({state:'detached'});
  assert.equal(saveCount,1);assert.equal(programs[0].reservePercent,30);report.checks.unsavedCloseProtectsEditsAndDiscardDoesNotSave=true;
  await edit();await page.getByRole('checkbox',{name:'Use a smaller reserve just before reset',exact:true}).check();await page.getByLabel('Final reserve (%)',{exact:true}).fill('40');
  await page.getByRole('button',{name:'Save & close',exact:true}).click();await page.getByRole('alert').filter({hasText:'Final reserve 40% is above near-reset reserve 30%'}).waitFor();
  assert.equal(await editor.count(),1);assert.equal(saveCount,1);report.checks.activeInvalidReserveNamesFieldAndKeepsForm=true;
  await page.setViewportSize({width:560,height:900});await page.screenshot({path:path.join(output,'narrow.png'),fullPage:true});
  assert.equal(await editor.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);report.checks.narrowFormFits=true;
  assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=error.stack;process.exitCode=1;await page?.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});}
finally{await app?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2),'utf8');console.log(JSON.stringify(report,null,2));}
