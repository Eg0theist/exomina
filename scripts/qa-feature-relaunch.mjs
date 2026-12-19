// Three cold Electron processes, one durable synthetic fixture, one production build.
// No main startup, account, vault/owner preparation or native-input claim.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {assertFeatureQaTransport} from './qa-feature-transport.mjs';
import {assertLiveStop} from './qa-feature-live-logic.mjs';
import {assertRelaunchReceipt,damagedRelaunchText} from './qa-feature-relaunch-backend.mjs';
import {featureSavePaintCode,featureSavePaintPoints,checkFeatureSavePixels,savePaintLayout} from './qa-feature-save-paint.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url)),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,accept=Boolean,label='observation',ms=7000){
 const end=Date.now()+ms;while(true){const value=await work();if(accept(value))return value;if(Date.now()>=end)throw Error('Feature relaunch timed out: '+label);await wait(20);}
}
async function deadline(work,ms,label){let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}finally{clearTimeout(timer);}}
// Hidden Electron windows may paint a frame before it receives mouse input.
// Verify routing to the original element before a single press, never replay a save.
export async function saveBoardThroughInput(page,frame,value){
 async function clickOnce(target){
  const receipt=await target.evaluateHandle(element=>{
   const state={element,moved:false,clicked:false};
   const observe=event=>{
    if(event.isTrusted&&event.target===element){
     if(event.type==='pointermove')state.moved=true;
     if(event.type==='click')state.clicked=true;
    }
   };
   const types=['pointermove','click'];
   for(const type of types)element.addEventListener(type,observe,true);
   state.clear=()=>{for(const type of types)element.removeEventListener(type,observe,true);};
   return state;
  });
  try{
   await until(async()=>{
    await target.hover();
    return target.evaluate((el,state)=>el===state.element&&state.moved&&el.matches(':hover'),receipt);
   },Boolean,'trusted movement in board control',3000);
   await page.mouse.down();await page.mouse.up();
   await until(()=>receipt.evaluate(state=>state.clicked),Boolean,'trusted board click',2000);
  }finally{
   await receipt.evaluate(state=>state.clear()).finally(()=>receipt.dispose());
  }
 }
 const input=frame.getByRole('textbox',{name:'Board text',exact:true});
 await clickOnce(input);
 await page.keyboard.press('ControlOrMeta+A');await page.keyboard.type(value);
 assert.equal(await input.inputValue(),value,'Typed text must reach the board before saving');
 await clickOnce(frame.getByRole('button',{name:'Save board',exact:true}));
}

// The marker lives in the document being inspected, including the feature child.
// A current parent-only marker cannot establish that its child has painted.
export async function captureFeatureRelaunchView({app,page,target,wantImage=false,freeze=false}){
 const token=randomUUID().replaceAll('-',''),documentId=randomUUID().replaceAll('-',''),code=featureSavePaintCode(token,documentId,1),points=featureSavePaintPoints(code);
 if(freeze)await app.evaluate(async({BrowserWindow})=>{globalThis.qaRelaunchFrozenCapture=await BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/renderer/index.html')).webContents.capturePage();});
 const id='qa-relaunch-paint-'+token;
 await target.evaluate((body,{id,code})=>{
  const canvas=document.createElement('canvas');canvas.id=id;canvas.width=200;canvas.height=32;canvas.setAttribute('aria-label','Synthetic relaunch paint receipt');
  canvas.style.cssText='position:fixed;top:12px;right:12px;width:200px;height:32px;z-index:2147483647;pointer-events:none';body.appendChild(canvas);
  const ctx=canvas.getContext('2d');ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(0,0,200,32);
  const bits=[...code].flatMap(hex=>[3,2,1,0].map(shift=>(parseInt(hex,16)>>shift)&1));
  for(let i=0;i<bits.length;i++){const gray=bits[i]?224:32;ctx.fillStyle='rgb('+gray+','+gray+','+gray+')';ctx.fillRect(4+(i%48)*4,4+Math.floor(i/48)*4,4,4);}
 },{id,code});
 let attempts=0,lastMismatch;const started=performance.now();
 try{
  while(performance.now()-started<5000){
   const marker=target.locator('#'+id),rect=await marker.boundingBox(),viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
   let image;try{image=await deadline(app.evaluate(async({BrowserWindow},{rect,viewport,points,layout,freeze,wantImage})=>{
    const native=freeze?globalThis.qaRelaunchFrozenCapture:await BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/renderer/index.html')).webContents.capturePage();
    const {width,height}=native.getSize(1),bitmap=native.toBitmap({scaleFactor:1});if(bitmap.length!==width*height*4)throw Error('Unsupported relaunch bitmap shape');
    const samples=points.map(point=>{const x=Math.floor((rect.x+point.x*rect.width/layout.width)*width/viewport.width),y=Math.floor((rect.y+point.y*rect.height/layout.height)*height/viewport.height);return x<0||y<0||x>=width||y>=height?[]:[...bitmap.subarray((y*width+x)*4,(y*width+x)*4+4)];});
    return {width,height,rect,viewport,samples,...(wantImage?{jpeg:native.resize({width:1100}).toJPEG(65).toString('base64')}:{})};
   },{rect,viewport,points,layout:savePaintLayout,freeze,wantImage}),Math.max(1,5000-(performance.now()-started)),'Relaunch paint capture');}
   // The last capture only has what remains of the 5s budget. Running out of it after
   // earlier captures were read is the paint timeout, not a hung first capture.
   catch(error){if(attempts>0&&performance.now()-started>=4900)break;throw error;}
   attempts++;
   assert.deepEqual(await marker.boundingBox(),rect,'Relaunch marker moved during capture');
   assert.deepEqual(await page.evaluate(()=>({width:innerWidth,height:innerHeight})),viewport);
   try{checkFeatureSavePixels(image,code);return {jpeg:image.jpeg,receipt:{passed:true,attempts,samples:image.samples.length,elapsedMs:performance.now()-started,scope:'Current marker in the inspected document; text glyphs require visual inspection.'}};}catch(error){lastMismatch=error.message;}
   await wait(20);
  }
  throw Error('Relaunch paint timed out: '+lastMismatch);
 }finally{await target.locator('#'+id).evaluate(element=>element.remove()).catch(()=>{});}
}
export async function qualifyFeatureRelaunch({onVisual,freezeRelaunchPaint=false,launchElectron=options=>electron.launch(options)}={}){
 const output=await mkdtemp(path.join(tmpdir(),'exomina-feature-relaunch-qa-')),fixture=path.join(output,'fixture'),trial=randomUUID().slice(0,8);
 const report={at:new Date().toISOString(),output,trial,scope:'Production-built App, actual preload/feature guards/FeatureLogicHost/registry/sandbox. Three fresh hidden Electron processes and browser profiles share only an isolated synthetic durable fixture. Synthetic top-level dispatcher and waitingBackend; HTTP(S) denied. No production main, native OS input/security, accounts, models, packaging or installed acceptance.',launches:[],checks:{},errors:[]};
 let current,page,launchAttempted=false,unknownLaunch=false,stage='build',lastToken,expected,lastDurable;
 const env={...process.env};
 for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization|^(NODE_OPTIONS|BUN_OPTIONS|ELECTRON_RUN_AS_NODE)$/i.test(key))delete env[key];
 const capture=async name=>{
  const isBoard=name.includes('board'),target=isBoard?page.frameLocator('iframe.feature-frame').first().locator('body'):page.locator('body');
  if(!isBoard)await board().getByRole('spinbutton',{name:'AI requests per day',exact:true}).scrollIntoViewIfNeeded();
  const painted=await captureFeatureRelaunchView({app:current.app,page,target,wantImage:!!onVisual,freeze:freezeRelaunchPaint});
  (report.captures??=[]).push({name,...painted.receipt});
  if(onVisual)await onVisual(name,painted.jpeg);
 };
 const nav=()=>page.getByRole('navigation',{name:'Main navigation',exact:true});
 const board=()=>page.getByRole('article',{name:'Restart board installed feature',exact:true});
 const unavailable=()=>page.getByRole('article',{name:'Unreadable at restart installed feature',exact:true});
 const expandFeatures=async()=>{const toggle=nav().getByRole('button',{name:'Features',exact:true});await toggle.waitFor();if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();};
 const tools=async()=>{await page.getByRole('button',{name:'Tools',exact:true}).click();await board().getByRole('checkbox',{name:'Read your chats',exact:true}).waitFor();};
 const ready=()=>until(()=>board().getByRole('checkbox',{name:'Read your chats',exact:true}).isEnabled(),Boolean,'controls ready');
 const snapshot=()=>current.app.evaluate(()=>qa.receipt());
 const durable=()=>current.app.evaluate(()=>qa.durable());
 async function close(){
  if(!current)return;
  const {app,receipt,exited}=current;const failures=[];
  try{await deadline(app.evaluate(()=>qa.close()),7000,'Relaunch service drain');receipt.servicesDrained=true;}catch(error){failures.push(error.message);}
  try{await deadline(app.close(),6000,'Relaunch Electron close');}catch(error){failures.push(error.message);}
  if(!receipt.launcherExitObserved){
   try{await deadline(exited,4000,'Relaunch launcher exit');}catch(error){failures.push(error.message);}
  }
  if(!receipt.launcherExitObserved){
   receipt.forced=true;await killQaProcessTree(app.process(),{mainPid:receipt.writerPid});
   try{await deadline(exited,4000,'Relaunch forced launcher exit');}catch(error){failures.push(error.message);}
  }
  try{await until(()=>{try{process.kill(receipt.writerPid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},Boolean,'writer absence',5000);receipt.writerAbsent=true;}catch(error){failures.push(error.message);}
  receipt.closed=receipt.servicesDrained===true&&receipt.launcherExitObserved===true&&receipt.writerAbsent===true&&!receipt.forced;
  current=null;page=null;
  assert.equal(failures.length,0,failures.join('; '));assert.equal(receipt.closed,true,'Only a drained, exited writer qualifies a relaunch');
 }
 async function open(number){
  stage='launch '+number;
  assert.ok(!current,'Each prior owned process must already be closed');
  const browserProfile=path.join(output,'browser-'+number),rendererFile=path.join(output,'renderer/index.html'),launcher=path.join(output,'launcher-'+number+'.cjs');
  await mkdir(browserProfile);
  const module=file=>pathToFileURL(path.join(root,file)).href;
  await writeFile(launcher + '.json', JSON.stringify({
    browserProfile,
    fixture,
    root,
    preload: path.join(root,'desktop/preload.cjs'),
    rendererFile,
    qaFeatureRelaunchBackendUrl: module('scripts/qa-feature-relaunch-backend.mjs'),
    qaFeatureTransportUrl: module('scripts/qa-feature-transport.mjs'),
    resume: number>1
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}\nconst{app,BrowserWindow,session,ipcMain,protocol}=require('electron');protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);app.setPath('userData',launchData.browserProfile);app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();let window;const{featureRelaunchBackend}=await import(launchData.qaFeatureRelaunchBackendUrl);globalThis.qa=await featureRelaunchBackend({root:launchData.fixture,resume:launchData.resume,liveLogic:true,runtimeRoot:launchData.root,emit:event=>window?.webContents.send('studio:event',event)});
session.defaultSession.protocol.handle('exomina-feature',request=>qa.sandbox.serve(request));session.defaultSession.setPermissionRequestHandler((_web,_permission,done)=>done(false));session.defaultSession.setPermissionCheckHandler(()=>false);
window=new BrowserWindow({show:false,width:1440,height:1100,webPreferences:{preload:launchData.preload,contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
const{installFeatureQaTransport}=await import(launchData.qaFeatureTransportUrl);let entries=0;globalThis.qaTransport=await installFeatureQaTransport({window,rendererFile:launchData.rendererFile,root:launchData.root,session:session.defaultSession,ipcMain,invoke:(method,payload)=>{if(method==='qa.transport.probe'){entries++;return payload;}return qa.invoke(method,payload);},probeCount:()=>entries});await window.loadFile(launchData.rendererFile);})().catch(error=>{console.error(error);app.exit(1);});`);
  launchAttempted=true;
  let app;try{app=await launchElectron({args:[launcher],cwd:root,env,timeout:25000});}catch(error){unknownLaunch=true;throw error;}
  const receipt={number,resume:number>1,browserProfile,launcherPid:app.process().pid},child=app.process();
  const exited=child.exitCode!==null||child.signalCode!==null?Promise.resolve().then(()=>{receipt.launcherExitObserved=true;}):new Promise(resolve=>child.once('exit',()=>{receipt.launcherExitObserved=true;resolve();}));
  current={app,receipt,exited};report.launches.push(receipt);
  child.stderr?.on('data',bytes=>{receipt.stderr=((receipt.stderr||'')+bytes).slice(-2500);});
  receipt.writerPid=await app.evaluate(()=>process.pid);
  assert.ok(!report.launches.slice(0,-1).some(row=>row.writerPid===receipt.writerPid),'Each launch requires a different writer process');
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  await app.evaluate(()=>qaTransport.probe());receipt.transport=await app.evaluate(()=>qaTransport.snapshot());assertFeatureQaTransport(receipt.transport);
  receipt.seedCalls=await app.evaluate(()=>qa.seedCalls);assert.equal(receipt.seedCalls,number===1?2:0);
  receipt.buildSha256=createHash('sha256').update(await readFile(rendererFile)).digest('hex');assert.equal(receipt.buildSha256,report.build.indexSha256);
  if(number>1){
   receipt.resumed=await snapshot();assertRelaunchReceipt(receipt.resumed,expected);
   const cold=await durable();for(const key of ['marker','registry','host','board','unreadable'])assert.deepEqual(cold[key],lastDurable[key],'No seed/reconstruction on cold resume: '+key);
   receipt.diskUnchangedAtResume=true;
  }
  await tools();
 }
 async function saveBoard(value,previous=null){
  await nav().getByRole('button',{name:'Restart board',exact:true}).click();
  const frame=page.frameLocator('iframe.feature-frame').first();
  await frame.locator('#status').filter({hasText:'Ready'}).waitFor();
  assert.equal(await frame.locator('#value').textContent(),JSON.stringify(previous));
  await frame.getByRole('textbox',{name:'Board text',exact:true}).click({trial:true});
  await current.app.evaluate(async({BrowserWindow})=>{const window=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/renderer/index.html'));await window.webContents.capturePage();});
  await saveBoardThroughInput(page,frame,value);
  await frame.locator('#status').filter({hasText:'Saved '+value}).waitFor();
  assert.equal(await frame.locator('#value').textContent(),JSON.stringify(value));
  const events=await frame.locator('body').evaluate(()=>window.relaunchInput.slice());
  let start=0;for(const [type,id]of [['pointerdown','text'],['click','text'],['keydown','text'],['input','text'],['pointerdown','save'],['click','save']]){
   const next=events.findIndex((event,index)=>index>=start&&event.type===type&&event.id===id&&event.trusted);assert.ok(next>=start,'Trusted '+type+' reaches '+id);start=next+1;
  }
  const token=new URL(await page.locator('iframe.feature-frame').first().getAttribute('src')).hostname.slice(1);
  report.checks['board'+report.launches.length]={passed:true,value,token,trustedEvents:true};
  await capture('saved-board-'+report.launches.length);lastToken=token;await tools();
 }
 async function rejectedLimit(value){
  const before=await durable();await current.app.evaluate(()=>qa.failNextControlWrite());
  const input=board().getByRole('spinbutton',{name:'AI requests per day',exact:true});
  await input.fill(String(value));await input.blur();
  await page.getByRole('alert').filter({hasText:'Synthetic relaunch control write failed.'}).waitFor();await ready();
  assert.equal(await input.inputValue(),'7');
  const after=await durable();assert.deepEqual(after.host,before.host,'Rejected control write must leave the durable bytes unchanged');
  report.checks['rejected'+report.launches.length]={passed:true,rejected:value,hostSha256:after.host.sha256};
 }
 try{
  const started=performance.now();await build({root,logLevel:'error',build:{outDir:path.join(output,'renderer'),emptyOutDir:false}});
  report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(await readFile(path.join(output,'renderer/index.html'))).digest('hex')};
  await open(1);stage='initial controls';
  await unavailable().getByRole('button',{name:'Check saved controls again',exact:true}).waitFor();
  assert.equal(await unavailable().getByRole('checkbox').count(),0);
  assert.equal(await nav().getByRole('button',{name:'Unreadable at restart',exact:true}).count(),0);
  const setCheck=async(name,wanted)=>{const checkbox=board().getByRole('checkbox',{name,exact:true});if(await checkbox.isChecked()!==wanted)await checkbox.click();await ready();assert.equal(await checkbox.isChecked(),wanted);};
  await setCheck('Read notes shared with AI',false);await setCheck('Start tasks without asking me each time',true);await setCheck('Available beside chats',false);
  for(const [name,value]of [['AI requests per day',7],['Tasks per day',4]]){const input=board().getByRole('spinbutton',{name,exact:true});await input.fill(String(value));await input.blur();await ready();assert.equal(await input.inputValue(),String(value));}
  await saveBoard('first '+trial);
  stage='live Stop';
  const automation=board().locator('.feature-automation').filter({hasText:'Poll'});
  await automation.getByRole('button',{name:'Turn on',exact:true}).click();await ready();
  await current.app.evaluate(()=>qa.live.arm());await automation.getByRole('button',{name:'Run now',exact:true}).click();
  // Poll the in-memory gate only. Reopening host.json during the run claim
  // can block the atomic replace on Windows. Inspect durable state once gated.
  await until(()=>current.app.evaluate(()=>qa.live.progress()),value=>value.entered&&value.framePresent,'actual live engine gate');
  const running=await current.app.evaluate(()=>qa.live.snapshot());
  assert.ok(running.entered&&running.framePresent);
  assert.equal(running.stored['live-starts'],1);
  await automation.getByRole('button',{name:'Stop',exact:true}).click();
  await automation.getByRole('button',{name:'Stop',exact:true}).waitFor({state:'hidden'});await ready();
  await until(()=>current.app.evaluate(()=>qa.live.snapshot()),value=>!value.framePresent,'retired script');
  await current.app.evaluate(()=>qa.live.release());
  const stopped=await until(()=>current.app.evaluate(()=>qa.live.snapshot()),value=>value.gateSettled&&value.inflight===0,'stopped engine drain');
  assertLiveStop(stopped);assert.equal(stopped.current.enabled,false);assert.equal(stopped.stored['live-finished'],undefined);
  report.checks.stop={passed:true,starts:stopped.stored['live-starts'],token:running.token,lastStatus:stopped.current.lastStatus};
  const committed=await snapshot();
  assert.deepEqual(committed.controls,{placements:{page:true,panel:false},limits:{aiPerDay:7,tasksPerDay:4},access:{chats:true,notes:false,memory:true,tasks:true},autoTasks:true,automation:{enabled:false,lastStatus:'stopped'}});
  report.checks.controls={passed:true,controls:committed.controls};
  await rejectedLimit(19);await capture('rejected-controls-before-relaunch');
  expected=await snapshot();lastDurable=await durable();await close();

  await open(2);stage='cold readback';
  for(const [name,value]of [['Read notes shared with AI',false],['Start tasks without asking me each time',true],['Available beside chats',false],['Show in sidebar',true]])assert.equal(await board().getByRole('checkbox',{name,exact:true}).isChecked(),value);
  assert.equal(await board().getByRole('spinbutton',{name:'AI requests per day',exact:true}).inputValue(),'7');
  assert.equal(await board().getByRole('spinbutton',{name:'Tasks per day',exact:true}).inputValue(),'4');
  assert.match(await board().locator('.feature-automation .feature-muted').last().textContent(),/^Off.*\(stopped\)/);
  report.checks.disabledTick=await current.app.evaluate(()=>qa.tickDisabled());
  report.checks.tokens=await current.app.evaluate((_electron,token)=>qa.tokenProbe(token),lastToken);assert.equal(report.checks.tokens.value,'first '+trial);
  await saveBoard('second '+trial,'first '+trial);
  await unavailable().getByRole('button',{name:'Check saved controls again',exact:true}).waitFor();
  assert.equal(await unavailable().getByRole('checkbox').count(),0);assert.equal((await durable()).unreadable.sha256,createHash('sha256').update(damagedRelaunchText).digest('hex'));
  await current.app.evaluate(()=>qa.restoreUnreadable());await unavailable().getByRole('button',{name:'Check saved controls again',exact:true}).click();
  await unavailable().getByRole('checkbox',{name:'Read your chats',exact:true}).waitFor();assert.equal(await unavailable().getByRole('checkbox',{name:'Read your chats',exact:true}).isChecked(),false);
  // Recovery adds the second page, so the real sidebar now groups both pages.
  // Observe that group before expanding it; expansion does not remount the App.
  await expandFeatures();
  await nav().getByRole('button',{name:'Unreadable at restart',exact:true}).waitFor();
  report.checks.recovery={passed:true,explicitRecheck:true,healthyUnaffected:true};
  await rejectedLimit(23);await capture('recovered-controls-after-relaunch');
  expected=await snapshot();lastDurable=await durable();await close();

  await open(3);stage='third launch recovery';
  assert.equal(await unavailable().getByRole('button',{name:'Check saved controls again',exact:true}).count(),0);
  assert.equal(await unavailable().getByRole('checkbox',{name:'Read your chats',exact:true}).isChecked(),false);
  await expandFeatures();
  await nav().getByRole('button',{name:'Unreadable at restart',exact:true}).waitFor();
  await nav().getByRole('button',{name:'Restart board',exact:true}).click();
  const frame=page.frameLocator('iframe.feature-frame').first();await frame.locator('#status').filter({hasText:'Ready'}).waitFor();
  assert.equal(await frame.locator('#value').textContent(),JSON.stringify('second '+trial));
  await capture('cold-board-third-launch');
  report.checks.thirdLaunch={passed:true,recoveredControls:true,board:'second '+trial};
  await tools();await capture('cold-controls-third-launch');
  assert.deepEqual(report.errors,[]);await close();report.passed=true;
 }catch(error){report.passed=false;report.stage=stage;report.error=error.stack;
  if(page&&!page.isClosed())try{report.observed=(await page.locator('body').innerText()).slice(0,12000);}catch{}
 }finally{
  if(current)try{await close();}catch(error){report.passed=false;report.closeError=error.message;}
  const safe=!unknownLaunch&&(!launchAttempted||report.launches.length>0&&report.launches.every(row=>row.closed));
  if(safe){try{assert.equal((await lstat(output)).isSymbolicLink(),false);await rm(output,{recursive:true,force:true});report.scratchRemoved=true;}catch(error){report.passed=false;report.cleanupError=error.message;}}
  else{report.scratchRemoved=false;report.cleanupUnverified='Retained scratch: owned launch/exit/drain could not be fully observed.';}
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyFeatureRelaunch({onVisual:process.argv.includes('--visuals')?async(name,jpeg)=>console.log('QA_RELAUNCH_VISUAL '+JSON.stringify({name,jpeg})):undefined});
 console.log('QA_RELAUNCH_REPORT '+JSON.stringify(report));if(!report.passed)process.exitCode=1;
}
