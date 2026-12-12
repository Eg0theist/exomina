import {_electron as electron} from 'playwright';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {inlineStressText} from '../test/support/inline-markdown-cases.mjs';
import {buildQaRenderer, createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function runInlineMarkdownQa({baseline=false,onVisual}={}){
 const {output, scratch, finish} = await createRenderedQaOutput(
   'exomina-inline-markdown-'
 );
 const report={output,baseline,passed:false,cases:[],screens:[],errors:[],scope:'Production-built App/preload, run-owned Store/profile/IPC and synthetic clipboard sink. No main, account, provider, installed-app or real clipboard acceptance.'};
 let app,page;
 try{
  const renderer = path.join(scratch, 'renderer');
  const start = performance.now();
  await buildQaRenderer(root, renderer);
  report.build = {
    elapsedMs: performance.now() - start,
    indexSha256: createHash('sha256')
      .update(await readFile(path.join(renderer, 'index.html'))).digest('hex'),
  };
  const profile = path.join(scratch, 'profile');
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 const backend = await import(${JSON.stringify(pathToFileURL(
  path.join(root, 'scripts/qa-inline-markdown-backend.mjs')
 ).href)});
 globalThis.qa = await backend.inlineMarkdownBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  output: ${JSON.stringify(scratch)},
 });
session.defaultSession.webRequest.onBeforeRequest((request,done)=>done({cancel:/^https?:/.test(request.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
const win = new BrowserWindow({
 show: false,
 width: 1360,
 height: 900,
 webPreferences: {
  preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  backgroundThrottling: false,
  offscreen: true,
 },
});
// Playwright requires consecutive animation frames for a stable click.
win.webContents.setFrameRate(60);
win.webContents.setWindowOpenHandler(()=>({action:'deny'}));ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected sender');return qa.invoke(method,payload);});
await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error=>{
 console.error(error);
 app.exit(1);
});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app = await electron.launch({args: [launcher], cwd: root, env, timeout: 20000});
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(error.message));
  report.window = await app.evaluate(({BrowserWindow}) => {
   const win = BrowserWindow.getAllWindows()[0];
   const offscreen = win.webContents.isOffscreen();
   return {
    visible: win.isVisible(),
    offscreen,
    frameRate: offscreen ? win.webContents.getFrameRate() : null,
   };
  });
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  await page.evaluate(()=>{window.__qaCopied=[];document.execCommand=command=>{if(command!=='copy')throw Error('Unexpected editing command');window.__qaCopied.push(document.activeElement?.value??null);return true;};});
  for(const size of [{name:'wide',width:1360,height:900},{name:'compact',width:780,height:850}]){
   await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(size.width,size.height),size);
   for(const family of ['brackets','backticks']){
    if(size.width<=860)await page.getByRole('button',{name:'Open navigation',exact:true}).click();
    await page.evaluate(()=>{window.__qaLag={max:0,last:performance.now(),samples:0};window.__qaLagTimer=setInterval(()=>{const now=performance.now();window.__qaLag.max=Math.max(window.__qaLag.max,now-window.__qaLag.last-10);window.__qaLag.last=now;window.__qaLag.samples++;},10);});
    const started=performance.now();await page.locator('[data-chat-id="inline-'+family+'"] .chat-open').click();
    const row=page.locator('.message.assistant'),content=row.locator('.message-content').first();await content.waitFor();
    const actual=await content.innerText(),expected=inlineStressText(family,65536);
    const openingMs=performance.now()-started;
    await page.waitForTimeout(30);const lag=await page.evaluate(()=>{clearInterval(window.__qaLagTimer);return window.__qaLag;});
    const result={size:size.name,family,viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight})),characters:actual.length,literalExact:actual===expected,openingMs,maxTimerLagMs:lag.max,timerSamples:lag.samples};report.cases.push(result);
    const composer=page.locator('.composer textarea');await composer.focus();
    await composer.evaluate(node=>{window.__qaInputStarted=performance.now();node.addEventListener('input',()=>{window.__qaInput={elapsedMs:performance.now()-window.__qaInputStarted,value:node.value};},{once:true});});
    await page.keyboard.insertText('SYNTHETIC_INPUT');const response=await page.evaluate(()=>window.__qaInput);
    result.nativeInputResponseMs=response.elapsedMs;result.nativeInputExact=response.value==='SYNTHETIC_INPUT';await composer.fill('');
    await page.keyboard.press('Control+f');const search=page.getByRole('searchbox',{name:'Find in this chat',exact:true});await search.fill('END_SENTINEL');
    const marks=await content.locator('mark').evaluateAll(nodes=>nodes.map(node=>({at:Number(node.dataset.searchStart),text:node.textContent})));result.sourceExact=marks.some(mark=>mark.at===expected.indexOf('END_SENTINEL')&&mark.text==='END_SENTINEL');await page.keyboard.press('Escape');
    await row.getByRole('button',{name:'Copy reply',exact:true}).click();result.copyExact=await page.evaluate(()=>window.__qaCopied.at(-1))===expected;
    if(family==='brackets'){
     const bytes=await page.screenshot({type:'jpeg',quality:55}),file=path.join(output,size.name+'.jpg');await writeFile(file,bytes);report.screens.push({name:size.name,file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
     if(onVisual){const base64=await app.evaluate(({nativeImage},base64)=>nativeImage.createFromBuffer(Buffer.from(base64,'base64')).resize({width:960}).toJPEG(55).toString('base64'),bytes.toString('base64'));await onVisual({name:size.name,base64});}
    }
   }
  }
  const originals=await app.evaluate(()=>qa.store.state.conversations.map(chat=>chat.messages[0].content));
  report.originalsUnchanged=originals.every((text,index)=>text===inlineStressText(['brackets','backticks'][index],65536));
  report.noLiveDispatch=await app.evaluate(()=>!qa.calls.some(call=>/^(chat\.|provider\.)/.test(call.method)&&call.method!=='chat.queue.copy'));
  report.passed=report.cases.length===4&&report.cases.every(item=>item.literalExact&&item.sourceExact&&item.copyExact&&item.nativeInputExact&&(baseline||item.maxTimerLagMs<=250&&item.nativeInputResponseMs<=250))&&report.errors.length===0&&report.originalsUnchanged&&report.noLiveDispatch;
 }catch(error){report.failure=error.stack;if(page){report.alerts=await page.getByRole('alert').allTextContents().catch(()=>[]);report.headings=await page.getByRole('heading').allTextContents().catch(()=>[]);report.pageSummary=await page.locator('body').innerText().then(text=>text.slice(0,1200)).catch(()=>null);report.lastCalls=app?await app.evaluate(()=>qa.calls.slice(-12)).catch(()=>[]):[];}}
 finally {
  if (app) {
   try {
    await app.evaluate(async () => qa.close());
   } catch (error) {
    report.closeError = error.message;
    report.passed = false;
   }
   try {
    await app.close();
   } catch (error) {
    report.closeError ??= error.message;
    report.passed = false;
   }
  }
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await runInlineMarkdownQa({baseline:process.argv.includes('--baseline')});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;}
