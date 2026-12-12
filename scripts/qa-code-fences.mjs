// Production-built App/preload in a hidden window. All data/output are run-owned OS-temp.
import {_electron as electron} from 'playwright';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {annotatedFences} from '../test/support/code-fence-fixtures.mjs';
import {wordParagraphs} from '../test/support/reply-package-read.mjs';
import {buildQaRenderer, createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyCodeFences({baseline=false,onVisual,sizes=['wide','compact']}={}) {
 const {output, scratch, finish} = await createRenderedQaOutput('exomina-code-fences-');
 const renderer = path.join(scratch, 'renderer');
 const profile = path.join(scratch, 'profile');
 const backend = pathToFileURL(path.join(root, 'scripts/qa-code-fences-backend.mjs')).href;
 const report={output,baseline,passed:false,cases:[],saves:[],screens:[],errors:[],scope:'Production-built App/preload, synthetic IPC/profile/file choices and clipboard sink; production Store/chat views/reply save. No main, account, provider, native clipboard or Office-app acceptance.'};
 let app, page, stage = 'build renderer';
 const started = performance.now();
 const capture = async name => {
  stage = 'capture ' + name;
  const bytes = await page.screenshot({type: 'jpeg', quality: 60});
  const file = path.join(output, name + '.jpg');
  await writeFile(file, bytes);
  report.screens.push({
   name, file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')
  });
  if (onVisual) {
   const base64 = await app.evaluate(({nativeImage}, input) => nativeImage
    .createFromBuffer(Buffer.from(input, 'base64')).resize({width: 960})
    .toJPEG(55).toString('base64'), bytes.toString('base64'));
   await onVisual({name, base64});
  }
 };
 try{
  await buildQaRenderer(root, renderer);
  report.build = {
   productionRenderer: true,
   elapsedMs: performance.now() - started,
   indexSha256: createHash('sha256')
    .update(await readFile(path.join(renderer, 'index.html'))).digest('hex')
  };
  stage = 'prepare Electron';
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
 const {codeFenceBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = await codeFenceBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  workspace: ${JSON.stringify(path.join(scratch, 'workspace'))},
  output: ${JSON.stringify(output)}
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
   offscreen: true
  }
 });
 // Playwright waits for consecutive frames before clicking a stable element.
 win.webContents.setFrameRate(60);
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected sender');return qa.invoke(method,payload);});
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  stage = 'launch Electron';
  app = await electron.launch({args: [launcher], cwd: root, env, timeout: 20000});
  app.once('close', () => { report.closed = true; });
  stage = 'load renderer';
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => report.errors.push(error.message));
  report.window = await app.evaluate(({BrowserWindow}) => {
   const win = BrowserWindow.getAllWindows()[0];
   return {visible: win.isVisible(), offscreen: win.webContents.isOffscreen()};
  });
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  // Intercept only in this synthetic renderer; never touch the system clipboard.
  await page.evaluate(()=>{window.__qaCopied=[];document.execCommand=command=>{if(command!=='copy')throw Error('Unexpected editing command');window.__qaCopied.push(document.activeElement?.value??null);return true;};});
  for(const size of [{name:'wide',width:1360,height:900},{name:'compact',width:780,height:850}].filter(size=>sizes.includes(size.name))){
   stage = 'resize ' + size.name;
   await app.evaluate(({BrowserWindow}, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
   }, size);
   for(const fixture of annotatedFences){
    stage = 'inspect ' + size.name + '/' + fixture.id;
    if(size.width<=860)await page.getByRole('button',{name:'Open navigation',exact:true}).click();
    await page.locator('[data-chat-id="fence-'+fixture.id+'"] .chat-open').click();await page.getByRole('heading',{name:'Fixture '+fixture.id,exact:true}).waitFor();
    const row=page.locator('.message.assistant'),content=row.locator('.message-content').first();
    const observed=await content.evaluate(node=>({codes:[...node.querySelectorAll('.code-block')].map(block=>({text:block.querySelector('pre code, .selectable-text code, code')?.textContent??'',language:block.querySelector('.code-language')?.textContent??''})),paragraphs:[...node.querySelectorAll(':scope > p')].map(p=>p.textContent),unsafe:node.querySelectorAll('script,img,iframe').length}));
    const result={size:size.name,id:fixture.id,observed,codeExact:observed.codes.length===1&&observed.codes[0].text===fixture.body&&observed.codes[0].language===fixture.language,afterExact:fixture.after===null||observed.paragraphs.includes(fixture.after),passive:observed.unsafe===0,copyExact:false};
    const copy=row.getByRole('button',{name:'Copy code',exact:true});
    if(await copy.count()===1){await copy.click();const copied=await page.evaluate(()=>window.__qaCopied.at(-1));result.copied=copied;result.copyExact=copied===fixture.body;}
    // Real App source highlighting: one complete body line, or language for empty code.
    await page.keyboard.press('Control+f');const search=page.getByRole('searchbox',{name:'Find in this chat',exact:true});await search.fill(fixture.query);
    const expectedAt=fixture.body?fixture.start+fixture.body.indexOf(fixture.query):fixture.languageStart;
    const marks=await content.locator('mark').evaluateAll(nodes=>nodes.map(node=>({at:Number(node.dataset.searchStart),text:node.textContent})));
    result.sourceExact=marks.some(mark=>mark.at===expectedAt&&mark.text===fixture.query);result.marks=marks;
    await page.keyboard.press('Escape');
    const codeBox=await row.locator('.code-block').first().boundingBox();result.inViewport=!!codeBox&&codeBox.x>=0&&codeBox.x+codeBox.width<=size.width+1;
    report.cases.push(result);
    if(['attributes','marker-label'].includes(fixture.id))await capture(size.name+'-'+fixture.id);
    if(size.name==='wide'&&['attributes','tilde'].includes(fixture.id)){
     for(const [label,format] of [['Plain text','txt'],['Word document','docx'],['Markdown','md']]){
      stage = 'save ' + size.name + '/' + fixture.id + '/' + format;
      const next = await app.evaluate(() => qa.saved.length);
      const expectedPath = path.join(output, 'saved-' + next + '.' + format);
      await row.getByRole('button',{name:'Save reply as a file',exact:true}).click();await page.getByRole('menuitem',{name:new RegExp('^'+label)}).click();
      await page.waitForFunction(expected=>document.querySelector('.reply-export-status[role="status"]')?.title===expected,expectedPath);
      const saved=await app.evaluate(()=>qa.saved.at(-1)),bytes=await readFile(saved.path);
      const exact=format==='md'?bytes.toString('utf8')===fixture.source:format==='txt'?bytes.toString('utf8').includes(fixture.body):JSON.stringify(wordParagraphs(bytes).filter(p=>p.style==='Code').map(p=>p.text))===JSON.stringify(fixture.body.split('\n'));
      report.saves.push({id:fixture.id,format,path:saved.path,bytes:bytes.length,exact});
     }
    }
   }
  }
  stage = 'verify Store';
  const state = await app.evaluate(() => ({
   calls: qa.calls,
   contents: qa.store.state.conversations.map(chat => chat.messages[0].content)
  }));
  report.noLiveDispatch=!state.calls.some(call=>/^(chat\.|workspace\.|provider\.)/.test(call.method)&&!['chat.queue.copy','workspace.window.list','workspace.browser.owner'].includes(call.method));
  report.originalsUnchanged=JSON.stringify(state.contents)===JSON.stringify(annotatedFences.map(f=>f.source));
  report.passed=report.cases.length===sizes.length*12&&report.cases.every(x=>x.codeExact&&x.afterExact&&x.passive&&x.copyExact&&x.sourceExact&&x.inViewport)&&report.saves.length===(sizes.includes('wide')?6:0)&&report.saves.every(x=>x.exact)&&report.errors.length===0&&report.noLiveDispatch&&report.originalsUnchanged;
 } catch (error) {
  report.failureStage = stage;
  report.failure = error.stack;
  if (page) {
   report.alerts = await page.getByRole('alert').allTextContents().catch(() => []);
   report.lastCalls = await app.evaluate(() => qa.calls.slice(-12)).catch(() => []);
  }
 } finally {
  if (app) {
   try {
    await app.evaluate(() => qa.close());
   } catch (error) {
    report.closeError = error.message;
    report.passed = false;
   }
   try {
    await app.close();
   } catch (error) {
    report.appCloseError = error.message;
    report.passed = false;
   }
  }
  report.elapsedMs = Math.round(performance.now() - started);
  await finish(report);
 }
 return report;
}
