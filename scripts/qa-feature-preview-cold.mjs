// Genuine cold-process pending-preview QA. Synthetic outer dispatch; no main/security claim.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {PreviewColdLifecycle} from './qa-feature-preview-cold-lifecycle.mjs';
import {assertFeatureQaTransport} from './qa-feature-transport.mjs';
import {captureFeatureRelaunchView} from './qa-feature-relaunch.mjs';
import {COLD_PREVIEW_ID,COLD_PREVIEW_OWNER,COLD_INSTALLED_VALUE} from './qa-feature-preview-cold-backend.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export function assertColdPreviewRestoration(before,after){
 assert.equal(after.seedId,before.seedId,'Fixture identity must survive');
 assert.equal(after.seedCalls,0,'Cold resume must not seed a package or preview');
 assert.deepEqual(after.previews.stable,before.previews.stable,'Stable reviewed source identity, bytes, owner and expiry must survive');
 assert.equal(after.previews.changed,null,'Changed source must not be offered');
 assert.equal(after.previews.missing,null,'Unavailable source must not be offered');
 assert.equal(after.generation,before.generation,'Reopen must not install or update');
 assert.equal(after.board,COLD_INSTALLED_VALUE,'Sample preview data must not change installed data');
 return true;
}
export async function qualifyFeaturePreviewCold({onVisual,freezeColdPaint=false,launchElectron=options=>electron.launch(options)}={}){
 const output=await mkdtemp(path.join(tmpdir(),'exomina-preview-cold-qa-')),fixture=path.join(output,'fixture'),trial=randomUUID().slice(0,8);
 const report={at:new Date().toISOString(),output,trial,scope:'Production-built App, production preload/feature guards/registry/sandbox/shared non-dialog dispatcher. Three hidden Electron processes with separate browser profiles share one synthetic durable fixture. Source admission and activation approval callbacks are synthetic. HTTP(S) denied; no production main, native security/input, accounts, provider requests, packaging or installation.',launches:[],checks:{},captures:[],errors:[]};
 const lifecycle=new PreviewColdLifecycle({receipts:report.launches});
 let current=null,page,stage='build',selector='iframe.feature-frame';
 const env={...process.env};
 for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization|^(NODE_OPTIONS|BUN_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(key))delete env[key];
 const card=()=>page.getByRole('article',{name:'Reviewed folder board preview',exact:true});
 const frame=()=>page.frameLocator(selector).first();
 const snapshot=()=>current.app.evaluate(()=>qa.receipt());
 const durable=()=>current.app.evaluate(()=>qa.durable());
 async function close(){
  try{await lifecycle.close();}finally{current=lifecycle.current;if(!current)page=null;}
 }
 async function open(number){
  assert.equal(current,null,'Each prior owned process must be closed');
  stage='launch '+number;
  const browserProfile=path.join(output,'browser-'+number),rendererFile=path.join(output,'renderer/index.html'),launcher=path.join(output,'launcher-'+number+'.cjs');
  await mkdir(browserProfile);
  const module=file=>pathToFileURL(path.join(root,file)).href;
  await writeFile(launcher + '.json', JSON.stringify({
    browserProfile,
    fixture,
    preload: path.join(root,'desktop/preload.cjs'),
    rendererFile,
    root,
    qaFeaturePreviewColdBackendUrl: module('scripts/qa-feature-preview-cold-backend.mjs'),
    qaFeatureTransportUrl: module('scripts/qa-feature-transport.mjs'),
    resume: number>1
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,session,ipcMain,protocol}=require('electron');protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);app.setPath('userData',launchData.browserProfile);app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();let window;const{featurePreviewColdBackend}=await import(launchData.qaFeaturePreviewColdBackendUrl);globalThis.qa=await featurePreviewColdBackend({root:launchData.fixture,resume:launchData.resume,emit:event=>window?.webContents.send('studio:event',event)});
session.defaultSession.protocol.handle('exomina-feature',request=>qa.sandbox.serve(request));session.defaultSession.setPermissionRequestHandler((_web,_permission,done)=>done(false));session.defaultSession.setPermissionCheckHandler(()=>false);
window=new BrowserWindow({show:false,width:1440,height:1100,webPreferences:{preload:launchData.preload,contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
const{installFeatureQaTransport}=await import(launchData.qaFeatureTransportUrl);let entries=0;globalThis.qaTransport=await installFeatureQaTransport({window,rendererFile:launchData.rendererFile,root:launchData.root,session:session.defaultSession,ipcMain,invoke:(method,payload)=>{if(method==='qa.transport.probe'){entries++;return payload;}return qa.invoke(method,payload);},probeCount:()=>entries});await window.loadFile(launchData.rendererFile);})().catch(error=>{console.error(error);app.exit(1);});`);
  const receipt={number,browserProfile};
  try{current=await lifecycle.open(()=>launchElectron({args:[launcher],cwd:root,env,timeout:25000}),receipt);}
  finally{current=lifecycle.current;}
  const {app}=current;
  assert.ok(!report.launches.slice(0,-1).some(row=>row.writerPid===receipt.writerPid));
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  receipt.seedCalls=await app.evaluate(()=>qa.seedCalls);assert.equal(receipt.seedCalls,number===1?4:0);
  await app.evaluate(()=>qaTransport.probe());receipt.transport=await app.evaluate(()=>qaTransport.snapshot());assertFeatureQaTransport(receipt.transport);
  receipt.buildSha256=createHash('sha256').update(await readFile(rendererFile)).digest('hex');assert.equal(receipt.buildSha256,report.build.indexSha256);
 }
 async function chat(){selector='iframe.feature-frame';await page.getByText('Unicode history',{exact:true}).first().click();await card().waitFor();}
 async function capture(name){
  const target=frame().locator('body');
  const painted=await captureFeatureRelaunchView({app:current.app,page,target,wantImage:!!onVisual,freeze:freezeColdPaint&&name==='cold-card'});
  report.captures.push({name,...painted.receipt});if(onVisual)await onVisual(name,painted.jpeg);
 }
 async function save(name,value,previous,{installed=false}={}){
  stage=name;await frame().locator('#status').filter({hasText:'Ready'}).waitFor();
  assert.equal(await frame().locator('#source').textContent(),'Original directory source');
  assert.equal(await frame().locator('#value').textContent(),JSON.stringify(previous));
  await current.app.evaluate(async({BrowserWindow})=>{const window=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/renderer/index.html'));if(window.isVisible())throw Error('QA window must be hidden');await window.webContents.capturePage();});
  const initial=await frame().locator('body').evaluate(()=>({documentId:coldInput.documentId,start:coldInput.events.length}));
  const token=new URL(await page.locator(selector).first().getAttribute('src')).hostname.slice(1);
  await frame().getByRole('textbox',{name:'Board text',exact:true}).click();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.type(value);
  await frame().getByRole('button',{name:'Save board',exact:true}).click();
  await frame().locator('#status').filter({hasText:'Saved '+value}).waitFor();
  assert.equal(await frame().locator('#value').textContent(),JSON.stringify(value));
  const observation=await frame().locator('body').evaluate((_body,start)=>({documentId:coldInput.documentId,events:coldInput.events.slice(start),value:document.querySelector('#text').value}),initial.start);
  assert.equal(observation.documentId,initial.documentId);assert.equal(observation.value,value);
  assert.equal(new URL(await page.locator(selector).first().getAttribute('src')).hostname.slice(1),token);
  let next=0;for(const [type,id]of [['pointerdown','text'],['click','text'],['keydown','text'],['input','text'],['pointerdown','save'],['click','save']]){
   const index=observation.events.findIndex((event,index)=>index>=next&&event.type===type&&event.id===id&&event.trusted);assert.ok(index>=next,'Trusted '+type+' reaches '+id);next=index+1;
  }
  const stored=await frame().locator('body').evaluate(()=>exomina.storage.get('board'));assert.equal(stored,value);
  const receipt=await snapshot();assert.equal(receipt.board,installed?value:COLD_INSTALLED_VALUE);
  report.checks[name]={passed:true,value,previous,token,documentId:observation.documentId,trustedEvents:true,installedBoard:receipt.board,source:'Original directory source'};
  await capture(name);
  return token;
 }
 try{
  const started=performance.now();await build({root,logLevel:'error',build:{outDir:path.join(output,'renderer'),emptyOutDir:false}});
  report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(await readFile(path.join(output,'renderer/index.html'))).digest('hex')};
  current=null;await open(1);report.before=await snapshot();report.durableBefore=await durable();
  assert.equal(report.before.version,'1.0.0');assert.ok(Object.values(report.before.previews).every(Boolean));
  await chat();
  // Several cards exist on the first launch; select the reviewed stable card explicitly.
  selector='article[aria-label="Reviewed folder board preview"] iframe.feature-frame';
  const retired=await save('initial-card','first sample '+trial,null);
  report.mutations=await current.app.evaluate(()=>qa.alterForCold());await close();
  await open(2);stage='cold restoration';report.restored=await snapshot();assertColdPreviewRestoration(report.before,report.restored);
  assert.deepEqual(await durable(),report.durableBefore,'Stable preview, registry, installed data and seed cannot be rewritten on resume');
  report.checks.restoration={passed:true,stableUnchanged:true,invalidAbsent:true,noActivation:true,durableUnchanged:true};
  report.checks.rejections={passed:true,...await current.app.evaluate((_electron,token)=>qa.assertRejected(token),retired)};
  await chat();
  assert.equal(await page.getByRole('article',{name:'Changed folder board preview',exact:true}).count(),0);
  assert.equal(await page.getByRole('article',{name:'Missing folder board preview',exact:true}).count(),0);
  assert.equal(await page.getByRole('region',{name:'Feature ready to review'}).getByRole('article').count(),1);
  await save('cold-card','cold card '+trial,null);
  await card().getByRole('button',{name:'Preview as page',exact:true}).click();
  await save('cold-page','cold page '+trial,'cold card '+trial);
  await page.getByRole('button',{name:'Back to chat',exact:true}).click();await card().getByRole('button',{name:'Preview beside chat',exact:true}).click();
  selector='.feature-dock iframe.feature-frame';await save('cold-panel','cold panel '+trial,'cold page '+trial);
  await page.getByRole('button',{name:'Close panel',exact:true}).click();selector='iframe.feature-frame';
  stage='activate reviewed update';await card().getByRole('button',{name:'Enable update',exact:true}).click();await card().waitFor({state:'detached'});
  const activated=await snapshot(),source=await current.app.evaluate(()=>qa.installedSource());
  assert.equal(activated.version,'1.1.0');assert.notEqual(activated.generation,report.before.generation);
  assert.equal(activated.board,COLD_INSTALLED_VALUE);assert.equal(activated.previews.stable,null);
  assert.equal(source.digest,report.before.previews.stable.digest);assert.deepEqual(source.files,report.before.previews.stable.files);
  assert.equal(activated.approvals.length,1);assert.equal(activated.approvals[0].kind,'execute');assert.equal(activated.approvals[0].target,report.before.previews.stable.root);
  report.checks.activation={passed:true,source,generation:activated.generation,approval:activated.approvals[0],installedBoard:activated.board};
  report.durableActivated=await durable();await close();
  await open(3);stage='cold installed update';
  const installed=await snapshot();assert.equal(installed.generation,activated.generation);assert.equal(installed.version,'1.1.0');assert.equal(installed.board,COLD_INSTALLED_VALUE);
  assert.equal(installed.approvals.length,0);assert.ok(Object.values(installed.previews).every(value=>value===null));
  assert.deepEqual(await durable(),report.durableActivated);assert.deepEqual(await current.app.evaluate(()=>qa.installedSource()),source);
  report.checks.installedReopen={passed:true,generation:installed.generation,reviewedSource:true,durableUnchanged:true,noPreviews:true};
  const nav=page.getByRole('navigation',{name:'Main navigation',exact:true}),toggle=nav.getByRole('button',{name:'Features',exact:true});
  if(await toggle.count()&&await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  await nav.getByRole('button',{name:'Reviewed folder board',exact:true}).click();
  await save('installed-page','installed after reopen '+trial,COLD_INSTALLED_VALUE,{installed:true});
  assert.deepEqual(report.errors,[]);await close();report.passed=true;
 }catch(error){
  report.passed=false;report.stage=stage;report.error=error.stack;
  if(page&&!page.isClosed())try{report.observed=(await page.locator('body').innerText()).slice(0,14000);}catch{}
 }finally{
  if(current&&!current.receipt.closeAttempted)try{await close();}catch(error){report.passed=false;report.closeError=error.message;}
  const safe=lifecycle.safeToRemove;
  if(safe){try{assert.equal((await lstat(output)).isSymbolicLink(),false);await rm(output,{recursive:true,force:true});report.scratchRemoved=true;}catch(error){report.passed=false;report.cleanupError=error.message;}}
  else{report.scratchRemoved=false;report.cleanupUnverified='Owned launch/exit/drain not established; fixture retained.';}
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyFeaturePreviewCold();console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
