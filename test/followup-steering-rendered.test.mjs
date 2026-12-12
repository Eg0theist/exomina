import test from 'node:test';
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
test('rendered steering guards, lift IPC and follow-up statuses', {timeout:60000}, async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'steering-ui-'));
  let app;
  try {
    const renderer=path.join(temp,'renderer');
    await build({root,logLevel:'error',build:{outDir:renderer,emptyOutDir:false}});
    const preload=path.join(temp,'preload.cjs');
    await writeFile(preload,`const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(m,p)=>ipcRenderer.invoke('qa',m,p),onEvent:cb=>{const fn=(_,e)=>cb(e);ipcRenderer.on('studio:event',fn);return()=>ipcRenderer.removeListener('studio:event',fn)}});`);
    const launcher=path.join(temp,'launcher.cjs');
    await writeFile(launcher + '.json', JSON.stringify({
      profile: path.join(temp,'browser'),
      backendUrl: pathToFileURL(path.join(root,'scripts/qa-followup-recovery-backend.mjs')).href,
      dataDir: path.join(temp,'data'),
      preload,
      rendererFile: path.join(renderer,'index.html')
    }), 'utf8');
    await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,ipcMain,session}=require('electron');app.setPath('userData',launchData.profile);(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));const{recoveryBackend}=await import(launchData.backendUrl);let win;globalThis.qa=await recoveryBackend({profile:launchData.dataDir,emit:e=>win?.webContents.send('studio:event',e)});globalThis.guards=[{id:'g1',kind:'no_push',quote:'Do not push'},{id:'g2',kind:'deny_command',command:'git reset',quote:'Do not reset'}];globalThis.followup={id:'f1',text:'Keep my changes',status:'answered',provider:'codex',deliveredAt:'2026-11-17T10:00:00Z',acknowledgedAt:'2026-11-17T10:01:00Z',steered:{action:'guard',guard:'no_push'},writes:[{name:'write',path:'src/example.jsx',status:'done'}]};globalThis.calls=[];ipcMain.handle('qa',async(e,m,p={})=>{calls.push({method:m,...p});if(m==='chat.guard.remove'){guards=guards.filter(g=>g.id!==p.id);return{removed:true,guards};}const result=await qa.invoke(e.sender,m,p);if(m==='conversations.get'&&p.id==='origin'){result.guards=guards;result.messages.at(-1).followups=[followup];}return result;});win=new BrowserWindow({show:false,width:1440,height:1100,webPreferences:{preload:launchData.preload,contextIsolation:true}});globalThis.emit=e=>win.webContents.send('studio:event',e);await win.loadFile(launchData.rendererFile);})();`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env});
    const page=await app.firstWindow();page.setDefaultTimeout(12000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
    await page.locator('.chat-open').filter({hasText:'Recovery origin'}).click();
    await page.getByRole('button',{name:'Lift guard: No pushing',exact:true}).waitFor();
    assert.equal(await page.locator('.chat-guard').count(),2);
    assert.equal(await page.locator('.chat-guard').first().getAttribute('title'),'Do not push');
    await page.getByRole('button',{name:'Lift guard: Blocked: git reset',exact:true}).waitFor();
    const card=page.locator('.live-followup');
    for(const text of ['Acknowledged','Guard set: No pushing','src/example.jsx · done'])await card.getByText(text,{exact:true}).waitFor();
    assert.equal(await card.getByText('Reached the main task',{exact:true}).count(),0);
    await page.screenshot({path:path.join(temp,'steering.png')});
    if(process.env.EXOMINA_QA_VISUALS==='1')console.log('QA_VISUAL '+await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:800}).toJPEG(45).toString('base64'))));
    await page.getByRole('button',{name:'Lift guard: No pushing',exact:true}).click();
    await page.getByRole('button',{name:'Lift guard: No pushing',exact:true}).waitFor({state:'detached'});
    assert.deepEqual(await app.evaluate(()=>calls.find(c=>c.method==='chat.guard.remove')),{method:'chat.guard.remove',conversationId:'origin',id:'g1'});
    await app.evaluate(()=>emit({type:'chat.guards',conversationId:'origin',guards:[{id:'g3',kind:'read_only',quote:'Only read'}]}));
    await page.getByRole('button',{name:'Lift guard: Read only',exact:true}).waitFor();
    assert.equal(await page.locator('.chat-guard').count(),1);
    for(const [fields,text] of [[{acknowledgedAt:null},'Reached the main task'],[{acknowledgedAt:null,remindedAt:'2026-11-17T10:02:00Z'},'Reminder sent'],[{steered:{action:'stop'}},'Stopped the main task']]){
      await app.evaluate((_,fields)=>{Object.assign(followup,fields);emit({type:'chat.followup',conversationId:'origin',messageId:'origin-reply',followup});},fields);
      await card.getByText(text,{exact:true}).waitFor();
    }
    await app.evaluate(()=>emit({type:'chat.guards',conversationId:'origin',guards:[]}));
    await page.locator('.chat-guards').waitFor({state:'detached'});
    await app.evaluate(()=>emit({type:'chat.segment',conversationId:'origin',content:'Segment carry-over α😀',step:{id:'segment-one',kind:'text',text:'Earlier segment',status:'done'}}));
    const content=page.locator('.message.assistant .message-content').first();
    await content.getByText('Segment carry-over α😀',{exact:true}).waitFor();
    assert.equal(await content.innerText(),'Segment carry-over α😀');
    await app.evaluate(()=>emit({type:'chat.segment',conversationId:'origin',step:{id:'segment-two',kind:'text',text:'Second segment',status:'done'}}));
    await page.getByText('Segment carry-over α😀',{exact:true}).waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
  } finally {if(app){try{await app.evaluate(()=>qa.close());}finally{await app.close();}}await rm(temp,{recursive:true,force:true});}
});
