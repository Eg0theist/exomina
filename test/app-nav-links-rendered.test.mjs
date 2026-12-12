import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRenderedQaOutput} from '../scripts/qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));

test('clickable exomina:// links jump to Library tabs, Settings sections and composer popovers without mutating state',{timeout:90000},async()=>{
 const {scratch,finish}=await createRenderedQaOutput('exomina-app-nav-links-');
 let app,passed=false;
 try{
  const renderer=path.join(scratch,'renderer');
  await build({root,logLevel:'error',build:{outDir:renderer}});
  const profile=path.join(scratch,'profile');
  await mkdir(profile,{recursive:true});
  const backendFile=path.join(scratch,'backend.mjs');
  await writeFile(backendFile,`import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Store} from ${JSON.stringify(pathToFileURL(path.join(root,'desktop/store.mjs')).href)};
import {PROVIDER_CATALOG} from ${JSON.stringify(pathToFileURL(path.join(root,'desktop/provider-catalog.mjs')).href)};
import {windowChat,windowLibrary} from ${JSON.stringify(pathToFileURL(path.join(root,'desktop/chat-window-view.mjs')).href)};
export async function createBackend({profile,output}){
 const workspace=path.join(output,'workspace');await mkdir(workspace,{recursive:true});
 const store=new Store(profile,{workspace});await store.init();
 Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,quickAccess:false,memoryEnabled:false,chatMemoryEnabled:false,chatMemorySummaries:false,browserEnabled:false,desktopEnabled:false,attentionNotifications:false,decisionLayer:{enabled:false},agent:{enabled:false},sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
 store.state.projects=[{id:'p1',name:'Exomina Audit',folder:'',files:[],instructions:'Read-only'}];
 store.state.prompts=[{id:'pr1',name:'Round 1',shortcut:'audit-start',text:'Audit'}];
 store.state.conversations=[{
  id:'nav-chat',title:'Nav link check',titleSource:'manual',provider:'codex',council:true,
  createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
  messages:[{
   id:'m1',role:'assistant',provider:'codex',
   content:[
    'Jump to [Open Context](exomina://composer/context) or [Choose Council seats](exomina://composer/council) or [Change permissions](exomina://composer/permissions).',
    'Open [Projects tab](exomina://library/projects), [Prompts tab](exomina://library/prompts), or [Models & continuity](exomina://settings/models).',
    'Blocked: [Unknown target](exomina://unknown/bad) and [Query target](exomina://settings/models?mutate=1).',
   ].join('\\n\\n'),
  }],
 }];
 await store.save();
 const calls=[];
 return {calls,async invoke(method,payload={}){
  calls.push(method);
  switch(method){
   case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
   case 'bootstrap':return {
    settings:store.state.settings,
    providers:PROVIDER_CATALOG,
    connections:[
     {id:'codex',connected:true,available:true},
     {id:'antigravity',connected:true,available:true},
    ],
    providerModels:{
     codex:[{id:'auto',label:'Default',isDefault:true},{id:'gpt-6.2-astra',label:'GPT-6.2-Astra'}],
     antigravity:[{id:'gemini-4-neon',label:'Gemini 4 Neon',isDefault:true}],
    },
    libraryCompact:payload.compact===true,
    conversations:windowLibrary(store.state.conversations,payload),
    workbench:{projects:store.state.projects,prompts:store.state.prompts,tasks:[],schedules:[],running:[],workflowRuns:[],archives:[]},
    memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},
    activeRuns:[],queues:{},approvals:[],tools:[],usage:{},
    permissionModes:[{id:'read',label:'Read only',summary:'Read only'},{id:'ask',label:'Ask',summary:'Ask before changes'}],
    version:'synthetic',
    runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},
    security:{ready:true,protected:false,supported:true,needsRecovery:false},
   };
   case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id)):store.conversation(payload.id);
   case 'conversations.work':return {conversationId:payload.id,running:false,messages:store.conversation(payload.id).messages};
   case 'workbench.view':return {projects:store.state.projects,prompts:store.state.prompts,tasks:[],schedules:[],running:[],workflowRuns:[],archives:[]};
   case 'automations.archives':return {schedules:[],triggers:[]};
   case 'window.state':return {maximized:false};
   case 'window.chat':case 'window.hud':case 'workspace.browser.owner':case 'app.inspection.report':case 'browser.status':case 'memory.quality':case 'chat.queue.copy':case 'clientScope.view':case 'data.exportInfo':case 'decisionLayer.status':return {};
   case 'features.hosts':case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':case 'skills.list':case 'permissions.rules':return [];
   case 'notes.view':case 'scratchpad.status':return {notes:[],total:0};
   case 'features.view':return {packages:[],previews:[],warning:''};
   case 'update.status':return {supported:false};
   case 'sound.status':return {available:false};
   case 'disk.status':return {supported:false};
   default:throw Error('Unexpected synthetic route: '+method);
  }
 }};
}`);
  const launcher=path.join(scratch,'launcher.cjs');
  await writeFile(launcher,`const {app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 const {createBackend}=await import(${JSON.stringify(pathToFileURL(backendFile).href)});
 globalThis.qa=await createBackend({profile:${JSON.stringify(path.join(scratch,'data'))},output:${JSON.stringify(scratch)}});
 session.defaultSession.webRequest.onBeforeRequest((req,done)=>done({cancel:/^https?:/.test(req.url)}));
 session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 const win=new BrowserWindow({
  show:false,width:1360,height:900,
  webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true},
 });
 win.webContents.setFrameRate(60);
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{
  if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected sender');
  return qa.invoke(method,payload);
 });
 await win.loadFile(${JSON.stringify(path.join(renderer,'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
  const page=await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));

  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  await page.locator('[data-chat-id="nav-chat"] .chat-open').click();
  await page.locator('.message.assistant a.app-nav-link').first().waitFor();

  // Only the 6 allowlisted links render as clickable app-nav-link pills; blocked ones stay plain text.
  const navLinks=await page.locator('.message.assistant a.app-nav-link').allTextContents();
  assert.deepEqual(navLinks,['Open Context','Choose Council seats','Change permissions','Projects tab','Prompts tab','Models & continuity']);
  assert.equal(await page.getByRole('link',{name:'Unknown target'}).count(),0);
  assert.equal(await page.getByRole('link',{name:'Query target'}).count(),0);
  assert.match(await page.locator('.message.assistant').innerText(),/Unknown target.*Query target/);

  // 1. Composer Context popover
  await page.getByRole('link',{name:'Open Context',exact:true}).click();
  await page.locator('#chat-context-options:not([hidden])').waitFor();
  await page.getByRole('button',{name:'Close chat context',exact:true}).click();

  // 2. Composer Council seats popover
  await page.getByRole('link',{name:'Choose Council seats',exact:true}).click();
  await page.getByRole('dialog',{name:'Council seats',exact:true}).waitFor();
  await page.keyboard.press('Escape');

  // 3. Composer Permissions popover
  await page.getByRole('link',{name:'Change permissions',exact:true}).click();
  await page.getByRole('dialog',{name:'Permission level for this chat',exact:true}).waitFor();
  await page.keyboard.press('Escape');

  // 4. Library -> Projects tab
  await page.getByRole('link',{name:'Projects tab',exact:true}).click();
  await page.getByRole('tab',{name:'Projects',selected:true}).waitFor();

  // 5. Return to chat, Library -> Saved prompts tab
  await page.locator('[data-chat-id="nav-chat"] .chat-open').click();
  await page.getByRole('link',{name:'Prompts tab',exact:true}).click();
  await page.getByRole('tab',{name:'Saved prompts',selected:true}).waitFor();

  // 6. Return to chat, Settings -> Models & continuity
  await page.locator('[data-chat-id="nav-chat"] .chat-open').click();
  await page.getByRole('link',{name:'Models & continuity',exact:true}).click();
  await page.getByRole('heading',{name:'Models & continuity'}).waitFor();

  const calls=await app.evaluate(()=>globalThis.qa.calls);
  assert.ok(!calls.includes('chat.openLink'),'exomina:// links must navigate in-app without calling chat.openLink');
  assert.ok(!calls.some(m=>/\.save$|\.set|\.configure$|\.delete$|\.remove$/.test(m)),'clicking exomina:// links must never mutate state');
  assert.deepEqual(errors,[]);
  passed=true;
 }finally{
  if(app)await app.close().catch(()=>{});
  await finish({passed});
 }
});
