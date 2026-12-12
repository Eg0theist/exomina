import test, { before, after } from 'node:test';
import { build } from 'vite';
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {SETUP_PROMPT} from '../src/setup-prompt.js';

const root=fileURLToPath(new URL('..',import.meta.url));
let rendererRoot;

before(async () => {
  rendererRoot = await mkdtemp(path.join(os.tmpdir(), 'exomina-home-renderer-'));
  await build({ root, logLevel: 'error', build: { outDir: rendererRoot } });
});

after(async () => {
  if (rendererRoot) await rm(rendererRoot, { recursive: true, force: true });
});

async function launch(temp,fresh){
  const preload=path.join(temp,'preload.cjs');
  await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(m,p)=>ipcRenderer.invoke('qa',m,p),onEvent:cb=>{const fn=(_,e)=>cb(e);ipcRenderer.on('studio:event',fn);return()=>ipcRenderer.removeListener('studio:event',fn)}});`);
  const launcher=path.join(temp,'launcher.cjs');
  // A fresh profile has no chats; the recovery fixture's chats stand in for a returning user.
  await writeFile(launcher + '.json', JSON.stringify({
    profile: path.join(temp,'browser'),
    backendUrl: pathToFileURL(path.join(root,'scripts/qa-followup-recovery-backend.mjs')).href,
    dataDir: path.join(temp,'data'),
    preload,
    rendererFile: path.join(rendererRoot,'index.html'),
    fresh
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',launchData.profile);(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));const{recoveryBackend}=await import(launchData.backendUrl);let win;globalThis.qa=await recoveryBackend({profile:launchData.dataDir,emit:e=>win?.webContents.send('studio:event',e)});globalThis.calls=[];ipcMain.handle('qa',async(e,m,p={})=>{calls.push(m);const result=await qa.invoke(e.sender,m,p);if(m==='bootstrap'&&launchData.fresh)result.conversations=[];return result;});win=new BrowserWindow({show:false,width:1280,height:1000,webPreferences:{preload:launchData.preload,contextIsolation:true}});await win.loadFile(launchData.rendererFile);})();`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  return electron.launch({args:[launcher],cwd:root,env});
}
const entry=page=>page.getByRole('button',{name:/^Set Exomina up for you/});

for(const fresh of [true,false])test(`personal setup entry for a ${fresh?'new':'returning'} user fills the message box without sending`,{timeout:60000},async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'home-setup-'));
  let app;
  try{
    app=await launch(temp,fresh);
    const page=await app.firstWindow();page.setDefaultTimeout(12000);
    await page.getByRole('heading',{name:'What do you want to get done?'}).waitFor();
    if(fresh)await entry(page).waitFor();
    else{
      assert.equal(await entry(page).isVisible(),false,'kept out of the way for returning users');
      await page.locator('.standard-explore>summary').click();
    }
    await page.screenshot({path:path.join(temp,'setup-entry.png')});
    await entry(page).click();
    const box=page.getByRole('textbox',{name:'Message',exact:true});
    await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message"]')?.value.length>0);
    assert.equal(await box.inputValue(),SETUP_PROMPT);
    assert.equal((await app.evaluate(()=>calls)).includes('chat.send'),false,'nothing is sent until the user sends it');
  }finally{if(app)await app.close();await rm(temp,{recursive:true,force:true});}
});
