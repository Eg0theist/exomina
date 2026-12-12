// Production-built App + FeatureFrame/bootstrap/protocol + real package/storage
// services. Synthetic IPC/profile only; never owner accounts or provider requests.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {assertFeatureQaTransport} from './qa-feature-transport.mjs';
import {probeFeatureDispatch} from './qa-feature-dispatch.mjs';
import {diagnoseFeatureInput} from './qa-feature-input-diagnostics.mjs';
import {waitForFeatureSavePaint,featureSavePaintPoints,featureSavePaintCode,savePaintLayout} from './qa-feature-save-paint.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,accept,ms=5000){
 const end=Date.now()+ms;
 while(true){const value=await work();if(accept(value))return value;if(Date.now()>=end)throw Error('Input observation timed out: '+JSON.stringify(value));await wait(20);}
}
async function deadline(work,ms,label){
 let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}finally{clearTimeout(timer);}
}
export function checkInputDelivery(observation){
 assert.equal(observation.route,'top-level-pointer','DOM/focus/child-target assistance cannot qualify input');
 assert.equal(typeof observation.documentId,'string');assert.ok(observation.documentId);
 assert.match(observation.token,/^[a-f0-9]{32}$/,'A current mount token is required');
 assert.equal(observation.documentId,observation.startedDocumentId,'Input document changed during the action');
 assert.equal(observation.token,observation.startedToken,'Input mount changed during the action');
 let next=0;
 for(const [type,id] of [['pointerdown','text'],['click','text'],['keydown','text'],['input','text'],['pointerdown','save'],['click','save']]){
  const found=observation.events.findIndex((event,index)=>index>=next&&event.type===type&&event.id===id&&event.trusted===true);
  assert.ok(found>=next,'Trusted '+type+' did not reach '+id+' in order');next=found+1;
 }
 assert.equal(observation.value,observation.expected,'Keyboard text must reach the selected frame');
 assert.equal(observation.saves,1,'Exactly one frame save must complete');
 assert.equal(observation.saved,observation.expected,'Reopened storage must match the input');
 return true;
}
export async function qualifyFeatureInput({onVisual,domOnly=false,diagnostics=false,paintBeforeInput=true,freezeSavePaint=false,launchElectron=options=>electron.launch(options)}={}){
 const output=await mkdtemp(path.join(tmpdir(),'exomina-feature-input-qa-'));
 const trialId=randomUUID().slice(0,8),value=name=>name+' '+trialId;
 const report={at:new Date().toISOString(),output,trialId,scope:'Production-built App/FeaturePage/FeatureDock/FeatureFrame, production bootstrap and custom protocol, real FeaturePackages/FeatureSandbox, synthetic IPC/profile. Trusted Playwright coordinate/keyboard delivery after hidden-renderer capture; current save marker pixels plus exact DOM/storage receipts. Marker evidence is not OCR. Shared production non-dialog feature actions; synthetic outer IPC admission. No native OS input, full main lifecycle, installed/security/profile acceptance or provider calls.',checks:{},errors:[],process:{},domOnly,paintBeforeInput,freezeSavePaint};
 let app,page,exited=false,exitObserved,closed=false,writerPid,launchAttempted=false;
 try{
  const started=performance.now();
  await build({root,logLevel:'error',build:{outDir:path.join(output,'renderer'),emptyOutDir:false}});
  report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(await readFile(path.join(output,'renderer/index.html'))).digest('hex')};
  const preload=path.join(root,'desktop/preload.cjs'),launcher=path.join(output,'launcher.cjs');
  await mkdir(path.join(output,'browser-profile'));
    await writeFile(launcher + '.json', JSON.stringify({
      profile: path.join(output,'browser-profile'),
      backendUrl: pathToFileURL(path.join(root,'scripts/qa-feature-input-backend.mjs')).href,
      dataDir: path.join(output,'fixture'),
      preload,
      transportUrl: pathToFileURL(path.join(root,'scripts/qa-feature-transport.mjs')).href,
      rendererFile: path.join(output,'renderer/index.html'),
      root
    }), 'utf8');
    await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,session,ipcMain,protocol}=require('electron');protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);app.setPath('userData',launchData.profile);app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();let window;const{featureInputBackend}=await import(launchData.backendUrl);globalThis.qa=await featureInputBackend({root:launchData.dataDir,emit:event=>window?.webContents.send('studio:event',event)});
session.defaultSession.protocol.handle('exomina-feature',request=>qa.sandbox.serve(request));session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));

window=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload:launchData.preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));const{installFeatureQaTransport}=await import(launchData.transportUrl);globalThis.qaTransportEntries=0;globalThis.qaTransport=await installFeatureQaTransport({window,rendererFile:launchData.rendererFile,root:launchData.root,session:session.defaultSession,ipcMain,invoke:(method,payload)=>{if(method==='qa.transport.probe'){qaTransportEntries++;return payload;}return qa.invoke(method,payload);},probeCount:()=>qaTransportEntries});await window.loadFile(launchData.rendererFile);})().catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  launchAttempted=true;
  app=await launchElectron({args:[launcher],cwd:root,env,timeout:25000});
  const child=app.process();exited=child.exitCode!==null||child.signalCode!==null;
  exitObserved=exited?Promise.resolve():new Promise(resolve=>child.once('exit',()=>{exited=true;resolve();}));
  writerPid=await app.evaluate(()=>process.pid);report.process={launcherPid:child.pid,writerPid};
  child.stderr?.on('data',chunk=>{report.stderr=((report.stderr||'')+chunk).slice(-5000);});
  page=await app.firstWindow();page.setDefaultTimeout(6000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.waitForFunction(()=>Boolean(window.studio));
  await app.evaluate(()=>qaTransport.probe());
  report.transport=await app.evaluate(()=>qaTransport.snapshot());
  report.dispatch=await probeFeatureDispatch({app,page,id:'input-board'});
  await page.evaluate(()=>{window.qaParentInput=[];for(const type of ['pointerdown','click'])document.addEventListener(type,event=>qaParentInput.push({type,id:event.target.id,tag:event.target.tagName,trusted:event.isTrusted,x:event.clientX,y:event.clientY}),true);});
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  const nav=page.getByRole('navigation',{name:'Main navigation',exact:true});
  const openPage=async()=>{await nav.getByRole('button',{name:'Input board',exact:true}).click();};
  let frameSelector='iframe.feature-frame';
  const frame=()=>page.frameLocator(frameSelector).first();
  const ready=async()=>{await frame().locator('#status').filter({hasText:'Ready'}).waitFor();};
  const token=async()=>new URL(await page.locator(frameSelector).first().getAttribute('src')).hostname.slice(1);
  const stale=async retired=>{const result=await app.evaluate(async(_electron,token)=>{try{await qa.sandbox.call(token,'storage.set',{key:'board',value:'retired frame'});return {rejected:false};}catch(error){return {rejected:true,message:error.message};}},retired);assert.equal(result.rejected,true,'Retired mount must reject writes');return result;};
  async function trustedClick(target){
   // A newly painted iframe can still route pointer events to its parent.
   // Only the move can repeat. Never replay a press, a read or a save.
   const start=await target.evaluate(el=>({id:el.id,documentId:qaInput.documentId,token:location.hostname.slice(1),
    sequence:qaInput.pointer?.sequence??0,offset:qaInput.events.length}));
   let moves=0;
   await until(async()=>{
    if(moves++ && paintBeforeInput)await app.evaluate(async({BrowserWindow})=>{await BrowserWindow.getAllWindows()[0].webContents.capturePage();});
    await target.hover();
    return target.evaluate((el,from)=>qaInput.documentId===from.documentId&&location.hostname.slice(1)===from.token&&
     el.id===from.id&&qaInput.pointer?.sequence>from.sequence&&qaInput.pointer.id===el.id&&el.matches(':hover'),start);
   },Boolean,3000);
   await page.mouse.down();
   await page.mouse.up();
   await until(()=>target.evaluate((el,from)=>{
    const events=qaInput.events.slice(from.offset);
    return qaInput.documentId===from.documentId&&location.hostname.slice(1)===from.token&&el.id===from.id&&
     ['pointerdown','click'].every((type,i)=>events[i]?.type===type&&events[i].trusted&&events[i].id===el.id);
   },start),Boolean,2000);
   (report.pointerReceipts??=[]).push({stage:report.currentStage,id:start.id,documentId:start.documentId,moves});
  }
  async function saveStage(name,expected,{preview=false,previous}={}){
   report.currentStage=name;
   await ready();
   if(name==='initialPage'){report.frameTransport=await app.evaluate(()=>qaTransport.probeFeatureFrame());await ready();}
   if(preview){
    const marker=await frame().locator('#directory-source').textContent();
    assert.equal(marker,report.directoryPreview.marker,'The rendered frame must show the exact reviewed directory source');
    (report.directorySurfaces??=[]).push({stage:name,marker});
   }
   const input=frame().getByRole('textbox',{name:'Board text',exact:true});
   const read=frame().getByRole('button',{name:'Read board',exact:true});
   if(paintBeforeInput){
    // Scroll and settle the actual click target before painting a hidden frame.
    await (previous===undefined?input:read).click({trial:true});
    const bytes=await app.evaluate(async({BrowserWindow},freeze)=>{const image=await BrowserWindow.getAllWindows()[0].webContents.capturePage();if(freeze)globalThis.qaInputFrozenCapture=image;return image.toPNG().toString('base64');},freezeSavePaint);
    (report.paintReceipts??=[]).push({stage:name,bytes:Buffer.from(bytes,'base64').length,sha256:createHash('sha256').update(Buffer.from(bytes,'base64')).digest('hex')});
   }
   assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false,'Fixture must remain hidden');
   if(previous!==undefined){await trustedClick(read);await frame().locator('#value').filter({hasText:JSON.stringify(previous)}).waitFor();assert.equal(await frame().locator('#value').textContent(),JSON.stringify(previous));}
   const before=await frame().locator('body').evaluate(()=>({documentId:window.qaInput.documentId,eventStart:window.qaInput.events.length,saves:window.qaInput.saves}));
   const startedToken=await token();
   if(domOnly){await input.fill(expected);await frame().getByRole('button',{name:'Save board',exact:true}).evaluate(button=>button.click());await frame().locator('#status').filter({hasText:'Saved '+expected}).waitFor();report.rejectedInput={expected,saved:await app.evaluate(()=>qa.fresh()),status:await frame().locator('#status').textContent()};}
   else{await trustedClick(input);await page.keyboard.press('ControlOrMeta+A');await page.keyboard.type(expected);await trustedClick(frame().getByRole('button',{name:'Save board',exact:true}));}
   const events=await frame().locator('body').evaluate((_body,start)=>window.qaInput.events.slice(start),before.eventStart);
   // Inspect receipt before waiting for storage: a missing click must not be
   // hidden by a handler-only fallback or an unrelated previous successful save.
   for(const [type,id]of [['pointerdown','text'],['click','text'],['keydown','text'],['input','text'],['pointerdown','save'],['click','save']])
    assert.ok(events.some(event=>event.type===type&&event.id===id&&event.trusted),'Trusted '+type+' did not reach '+id);
   await frame().locator('#status').filter({hasText:'Saved '+expected}).waitFor();
   const observation=await frame().locator('body').evaluate((_body,before)=>({...window.qaInput,events:window.qaInput.events.slice(before.eventStart),saves:window.qaInput.saves-before.saves,value:document.querySelector('#text').value}),before);
   const saved=await app.evaluate(()=>qa.fresh());
   observation.expected=expected;observation.saved=preview?await frame().locator('body').evaluate(async()=>exomina.storage.get('board')):saved;
   Object.assign(observation,{route:'top-level-pointer',startedDocumentId:before.documentId,startedToken,token:await token()});
   checkInputDelivery(observation);
   // Read through the feature's normal handler after acknowledgment. The old
   // pre-save readback remains independently checked at each replacement.
   await trustedClick(read);
   await frame().locator('#value').filter({hasText:JSON.stringify(expected)}).waitFor();
   const marker=()=>frame().locator('#paint');
   // Preview cards have an ordinary inner scroll viewport. Bring the receipt
   // into it only after the trusted action is already independently checked.
   await marker().scrollIntoViewIfNeeded();
   const observe=async()=>({
    ...await frame().locator('body').evaluate(()=>({documentId:qaInput.documentId,token:location.hostname.slice(1),saves:qaInput.saves,value:document.querySelector('#text').value,status:document.querySelector('#status').textContent,readback:document.querySelector('#value').textContent,paintCode:qaInput.paintCode})),
    rect:await marker().boundingBox(),viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
   });
   const points=featureSavePaintPoints(featureSavePaintCode(startedToken,before.documentId,observation.saves));
   let painted;
   try{painted=await waitForFeatureSavePaint({expected:{documentId:before.documentId,token:startedToken,saves:observation.saves,value:expected},observe,capture:view=>app.evaluate(async({BrowserWindow},{view,points,layout,freeze,wantImage})=>{
    const image=freeze?globalThis.qaInputFrozenCapture:await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    if(!image)throw Error('Frozen capture requires the declared before-input paint');
    const {width,height}=image.getSize(1),bitmap=image.toBitmap({scaleFactor:1});
    if(bitmap.length!==width*height*4)throw Error('Unsupported native bitmap shape');
    const rect=view.rect,viewport=view.viewport;
    const samples=points.map(point=>{
     const x=Math.floor((rect.x+point.x*rect.width/layout.width)*width/viewport.width),y=Math.floor((rect.y+point.y*rect.height/layout.height)*height/viewport.height);
     if(x<0||y<0||x>=width||y>=height)return [];
     return [...bitmap.subarray((y*width+x)*4,(y*width+x)*4+4)];
    });
    return {width,height,rect,viewport,samples,...(wantImage?{jpeg:image.resize({width:1000}).toJPEG(50).toString('base64')}:{})};
   },{view,points,layout:savePaintLayout,freeze:freezeSavePaint,wantImage:!!onVisual})});}
   catch(error){if(error.paintObservation)report.rejectedPaint={stage:name,...error.paintObservation};throw error;}
   report.checks[name]={passed:true,token:await token(),preview,observation,visual:painted.receipt,...(preview?{installedSaved:saved}:{})};
   if(onVisual)await onVisual(name,painted.image.jpeg);
  }
  await openPage();await saveStage('initialPage',value('page first'));
  let retired=await token();
  await app.evaluate(()=>qa.install('1.1.0'));
  await page.getByRole('status').filter({hasText:'turned off, removed or updated'}).waitFor();
  report.retiredUpdate=await stale(retired);
  await page.getByRole('button',{name:'Reload',exact:true}).click();
  await saveStage('updatedPage',value('page updated'),{previous:value('page first')});assert.notEqual(await token(),retired);
  retired=await token();await page.getByRole('button',{name:'Exomina home',exact:true}).click();await page.locator('iframe.feature-frame').waitFor({state:'detached'});
  report.retiredNavigation=await stale(retired);
  await openPage();await saveStage('remountedPage',value('page remounted'),{previous:value('page updated')});assert.notEqual(await token(),retired);
  retired=await token();
  await page.getByRole('button',{name:'Exomina home',exact:true}).click();
  await page.getByRole('button',{name:'Feature panels',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Input board',exact:true}).click();
  await saveStage('chatPanel',value('panel first'),{previous:value('page remounted')});assert.notEqual(await token(),retired);
  retired=await token();await page.getByRole('button',{name:'Close panel',exact:true}).click();await page.locator('iframe.feature-frame').waitFor({state:'detached'});
  report.retiredPanel=await stale(retired);
  await page.getByRole('button',{name:'Feature panels',exact:true}).click();await page.getByRole('menuitemradio',{name:'Input board',exact:true}).click();
  await saveStage('reopenedPanel',value('panel reopened'),{previous:value('panel first')});assert.notEqual(await token(),retired);
  await page.getByRole('button',{name:'Close panel',exact:true}).click();
  await app.evaluate(()=>qa.toggle(false));
  await nav.getByRole('button',{name:'Input board',exact:true}).waitFor({state:'detached'});
  await app.evaluate(()=>qa.toggle(true));await openPage();await saveStage('reenabledPage',value('page enabled'),{previous:value('panel reopened')});
  await page.getByRole('button',{name:'Close panel',exact:true}).count().then(n=>assert.equal(n,0));
  await page.getByText('Unicode history',{exact:true}).first().click();
  report.directoryRejections={};
  for(const mode of ['aliasRedirect','workspaceSwitch','directoryReplace']){
   report.directoryRejections[mode]=await app.evaluate((_electron,mode)=>qa.directoryTrial(mode),mode);
   assert.equal(await page.getByRole('article',{name:'Input board preview',exact:true}).count(),0,'A rejected directory must not publish a preview card');
   assert.equal(await page.locator('iframe.feature-frame').count(),0,'A rejected directory must not mount a preview');
  }
  report.directoryPreview=await app.evaluate(()=>qa.preview());
  const preview=page.getByRole('article',{name:'Input board preview',exact:true});
  await preview.waitFor();await saveStage('previewCard',value('preview card'),{preview:true});
  await preview.getByRole('button',{name:'Preview as page',exact:true}).click();
  await saveStage('previewPage',value('preview page'),{preview:true,previous:value('preview card')});
  await page.getByRole('button',{name:'Back to chat',exact:true}).click();
  await preview.getByRole('button',{name:'Preview beside chat',exact:true}).click();
  // A preview card remains mounted beside the panel; qualify the panel itself.
  frameSelector='.feature-dock iframe.feature-frame';
  await saveStage('previewPanel',value('preview panel'),{preview:true,previous:value('preview page')});
  for(const name of ['previewCard','previewPage','previewPanel'])assert.equal(report.checks[name].installedSaved,value('page enabled'));
  assert.equal(new Set(Object.values(report.checks).map(check=>check.observation.documentId)).size,9,'Every action must address a distinct current document');
  report.transport=await app.evaluate(()=>qaTransport.snapshot());assertFeatureQaTransport(report.transport);
  report.scope+=' Actual desktop/preload.cjs and production feature guards; synthetic dispatcher. Same-mount feature reload permitted and cross-mount navigation blocked. Direct subframe IPC is unexercised because the production bridge is absent.';
  console.log('QA_FEATURE_TRANSPORT '+JSON.stringify(report.transport));
  assert.deepEqual(report.errors,[]);report.passed=true;delete report.currentStage;
 }catch(error){
  report.passed=false;report.error=error.stack;
  try{report.transport=await app.evaluate(()=>qaTransport.snapshot());}catch{}
  try{
   report.observed=await page.evaluate(()=>({text:document.body.innerText,active:document.activeElement?.tagName,visibility:document.visibilityState,parentInput:window.qaParentInput,frames:[...document.querySelectorAll('iframe.feature-frame')].map(node=>({src:node.src,rect:node.getBoundingClientRect().toJSON()}))}));
   report.frameObservations=await Promise.all(page.frames().filter(frame=>frame!==page.mainFrame()).map(frame=>frame.evaluate(()=>({text:document.body.innerText,input:window.qaInput,value:document.querySelector('#text')?.value,active:document.activeElement?.id,visibility:document.visibilityState})).catch(error=>({error:error.message}))));
   report.backend=await app.evaluate(async()=>({saved:await qa.saved(),mounts:[...qa.sandbox.mounts.keys()],calls:qa.calls}));
   if(diagnostics)report.routing=await diagnoseFeatureInput({app,page});
   if(onVisual)await onVisual('failure-'+report.currentStage,await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:1000}).toJPEG(50).toString('base64'))));
  }catch(problem){report.observationError=problem.message;}
 }finally{
  if(app){
   const errors=[];
   try{await deadline(app.evaluate(()=>qa.close()),5000,'Fixture drain');report.process.servicesDrained=true;}catch(error){errors.push(error.message);}
   try{await deadline(app.close(),5000,'Owned Electron close');}catch(error){errors.push(error.message);}
   try{
    await deadline(exitObserved,5000,'Owned launcher exit');report.process.launcherExitObserved=true;
    await until(async()=>{try{process.kill(writerPid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},Boolean,5000);
    report.process.writerAbsent=true;closed=true;
   }catch(error){errors.push(error.message);}
   if(errors.length){report.passed=false;report.closeError=errors.join('; ');}
  }
  if(!launchAttempted||closed){
   try{assert.equal((await lstat(output)).isSymbolicLink(),false);await rm(output,{recursive:true,force:true});report.scratchRemoved=true;}catch(error){report.passed=false;report.cleanupError=error.message;}
  }else{report.scratchRemoved=false;report.cleanupUnverified=app?'Owned writer exit was not established; scratch retained.':'Launch did not return an owned app handle; possible partial-launch exit is unverified and scratch was retained.';}
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyFeatureInput({domOnly:process.argv.includes('--dom-only'),onVisual:process.argv.includes('--visuals')?(name,jpeg)=>console.log('QA_VISUAL '+name+' '+jpeg):undefined});
 console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
