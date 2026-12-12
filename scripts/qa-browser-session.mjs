// Production build + two hidden Electron lifecycles; fresh synthetic profile, loopback pages only.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {writeFile, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyBrowserSession({onVisual}={}){
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-browser-session-native-',
 );
 const renderer = path.join(scratch, 'renderer');
 const indexFile = path.join(renderer, 'index.html');
 const report={output,passed:false,scope:'Production-built App/preload, real EmbeddedBrowser + BrowserChoice, real Store journal across two hidden Electron processes. Synthetic IPC adapter and loopback pages only; no production main/accounts/providers/connected browser/installation.',checks:{},screens:[],errors:[],requests:[]};
 const server=createServer((req,res)=>{report.requests.push(req.url);res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});const title=({'/close':'Closed target','/tool':'Tool target','/background':'Background target','/keep':'Retained one','/keep-two':'Retained two'})[req.url]||'Synthetic page';res.end('<!doctype html><title>'+title+'</title><main style="font:24px system-ui;padding:32px"><h1>'+title+'</h1><p>Synthetic local browser page.</p></main>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 let app,page,timer;
 const capture=async name=>{const pixels=await page.screenshot({type:'jpeg',quality:55});const frame=await app.evaluate(({nativeImage},base64)=>{const image=nativeImage.createFromBuffer(Buffer.from(base64,'base64'));return {size:image.getSize(),base64:image.resize({width:960}).toJPEG(55).toString('base64')};},pixels.toString('base64'));const bytes=Buffer.from(frame.base64,'base64'),file=path.join(output,name+'.jpg');assert.ok(bytes.length>1000&&frame.size.width>0&&frame.size.height>0,'Nonempty renderer frame');await writeFile(file,bytes);report.screens.push({name,file,bytes:bytes.length,size:frame.size,sha256:createHash('sha256').update(bytes).digest('hex'),scope:'Main App renderer via CDP; native child-view pixels excluded.'});if(onVisual)await onVisual({name,base64:frame.base64});};
 const close=async()=>{clearTimeout(timer);if(app){await app.evaluate(async()=>qa.close());await app.close();app=null;}};
 try{
  const start = performance.now();
  const warnings = [];
  await build({
    root, configLoader: 'native', cacheDir: path.join(scratch, 'vite-cache'), logLevel: 'warn',
    customLogger: {
      hasWarned: false,
      info() {},
      warn(message) { warnings.push(String(message)); },
      warnOnce(message) { warnings.push(String(message)); },
      error(message) { console.error(message); },
      clearScreen() {},
      hasErrorLogged() { return false; },
    },
    build: { outDir: renderer, emptyOutDir: false },
  });
  report.build = {
   elapsedMs: performance.now() - start,
   indexSha256: createHash('sha256').update(await readFile(indexFile)).digest('hex'),
   warnings,
  };
  const launch=async resume=>{
   const launcher = path.join(scratch, resume ? 'resume.cjs' : 'start.cjs');
   const backendUrl = pathToFileURL(path.join(root,'scripts/qa-browser-session-backend.mjs'));
   await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}
const {app,BrowserWindow,ipcMain,session} = require('electron');
const profile = ${JSON.stringify(path.join(scratch, 'profile'))};
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('mute-audio');
app.on('window-all-closed', () => {});
app.whenReady().then(async()=>{
 const origin=${JSON.stringify(origin)};for(const target of [session.defaultSession,session.fromPartition('persist:exomina-browser')]){target.webRequest.onBeforeRequest((req,done)=>done({cancel:/^https?:/.test(req.url)&&!req.url.startsWith(origin+'/')}));target.setPermissionRequestHandler((_w,_p,done)=>done(false));}
 const win=new BrowserWindow({show:false,width:1360,height:900,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 const {browserSessionBackend} = await import(${JSON.stringify(backendUrl.href)});
 globalThis.qa = await browserSessionBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  window: win,
  origin,
  emit(value) {
   if (!win.isDestroyed()) {
    win.webContents.send('studio:event', value);
   }
  },
  resume: ${resume},
 });
 ipcMain.handle('studio:invoke', (event, method, payload) => {
  if (event.sender !== win.webContents || event.senderFrame?.parent !== null) {
   throw Error('Unexpected synthetic sender');
  }
  return qa.invoke(method, payload);
 });
 await win.loadFile(${JSON.stringify(indexFile)});
}).catch(error=>{console.error(error);app.exit(1);});`);
   const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
   app=await electron.launch({args:[launcher],cwd:root,env,timeout:15000});timer=setTimeout(()=>killQaProcessTree(app?.process()),45000);page=await app.firstWindow();page.setDefaultTimeout(6000);page.on('pageerror',error=>report.errors.push(error.message));await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  };
  const open=async suffix=>{await page.locator('[data-chat-id="session-'+suffix+'"] .chat-open').click();const toggle=page.getByRole('button',{name:'Browser',exact:true});if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();await page.getByRole('tablist',{name:'Browser tabs'}).waitFor();await app.evaluate(async(_e,id)=>qa.ready(id),'session-'+suffix);};
  const state=()=>app.evaluate(()=>qa.browser.state());
  const blank=async()=>{await page.getByRole('tab',{name:'New tab',exact:true}).waitFor();assert.equal(await page.getByLabel('Browser address',{exact:true}).inputValue(),'');const current=await state();assert.equal(current.tabs.length,1);assert.ok(['','about:blank'].includes(current.tabs[0].url));};
  const urls=record=>record.tabs.map(tab=>tab.url);
  const visits = url => report.requests.filter(value => value === url).length;
  const tab = (name, selected) => page.getByRole('tab', { name, exact: true, selected });
  const address = () => page.getByLabel('Browser address', { exact: true }).inputValue();
  const selectKeepTab = async name => {
    await tab(name).click();
    await tab(name, true).waitFor();
    await app.evaluate(() => qa.ready('session-keep'));
  };
  await launch(false);
  await open('close');await page.getByRole('tab',{name:'Closed target',exact:true}).waitFor();await page.getByRole('button',{name:'Close tab Closed target',exact:true}).click();await blank();
  let disk=await app.evaluate(()=>qa.disk());assert.deepEqual(urls(disk['session-close']),['']);report.checks.userCloseSavedBlank=true;
  await open('tool');await page.getByRole('tab',{name:'Tool target',exact:true}).waitFor();await app.evaluate(async()=>qa.browser.call('browser_tab_close',{tab_id:qa.browser.state('session-tool').activeTabId},'session-tool'));await blank();disk=await app.evaluate(()=>qa.disk());assert.deepEqual(urls(disk['session-tool']),['']);assert.deepEqual(await app.evaluate(()=>qa.approvals),['Close browser tab?']);report.checks.approvedToolCloseSavedBlank=true;
  await open('keep');
  await tab('Retained two', true).waitFor();
  assert.equal(visits('/keep-two'), 1);
  assert.equal(visits('/keep'), 0);
  await selectKeepTab('New tab');
  assert.equal(visits('/keep-two'), 1);
  assert.equal(visits('/keep'), 0);
  await app.evaluate(async()=>{await qa.ready('session-background');const id=qa.browser.state('session-background').activeTabId;qa.browser.tab('close',{tabId:id},'session-background');});
  assert.equal((await state()).conversationId,'session-keep');disk=await app.evaluate(()=>qa.disk());assert.deepEqual(urls(disk['session-background']),['']);assert.deepEqual(urls(disk['session-keep']),[origin+'/keep','',origin+'/keep-two']);assert.equal(disk['session-keep'].activeTab,1);report.checks.backgroundOwnerAndActiveBlank=true;
  report.requestsBeforeRestart=[...report.requests];await capture('before-restart');await close();
  await launch(true);
  for(const suffix of ['close','tool','background']){await open(suffix);await blank();}
  await capture('restored-closed-wide');
  for (const url of ['/close', '/tool', '/background']) {
    assert.equal(visits(url), 1, 'Closed page loaded again ' + url);
  }
  report.checks.closedPagesNotNavigatedAfterProcessRestart = true;

  await open('keep');
  await tab('New tab', true).waitFor();
  const restored = await state();
  assert.deepEqual(urls(restored), [origin + '/keep', '', origin + '/keep-two']);
  assert.equal(restored.tabs.findIndex(tab => tab.id === restored.activeTabId), 1);
  assert.equal(await address(), '');
  const tablist = page.getByRole('tablist', { name: 'Browser tabs' });
  assert.deepEqual(await tablist.getByRole('tab').allTextContents(), [
    'Retained one', 'New tab', 'Retained two',
  ]);
  assert.equal(visits('/keep'), 0);
  assert.equal(visits('/keep-two'), 1);
  report.checks.openTabsRestoredWithActiveBlank = true;

  await selectKeepTab('Retained one');
  assert.equal(await address(), origin + '/keep');
  assert.equal(visits('/keep'), 1);
  assert.equal(visits('/keep-two'), 1);
  await selectKeepTab('Retained two');
  assert.equal(await address(), origin + '/keep-two');
  assert.equal(visits('/keep'), 1);
  assert.equal(visits('/keep-two'), 2);
  await selectKeepTab('New tab');
  assert.equal(await address(), '');
  assert.equal(visits('/keep'), 1);
  assert.equal(visits('/keep-two'), 2);
  report.checks.retainedTabsLoadOnSelection = true;

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(780, 850);
  });
  await tab('New tab', true).waitFor();
  await capture('retained-tabs-compact');
  report.nativeState=restored;report.persisted=await app.evaluate(()=>qa.disk());report.ipcCalls=await app.evaluate(()=>qa.calls);assert.ok(!report.ipcCalls.some(method=>/^chat.send|provider.|usage.reset/.test(method)));assert.deepEqual(report.errors,[]);report.checks.noRendererErrorsOrProviderCalls=true;report.passed=true;
 } catch (error) {
  report.failure = String(error.stack || error);
 } finally {
  try {
   await close();
  } catch (error) {
   report.passed = false;
   report.closeFailure = String(error.stack || error);
   await killQaProcessTree(app?.process());
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyBrowserSession({onVisual:process.env.EXOMINA_QA_VISUALS==='1'?value=>console.log('QA_VISUAL '+value.base64):undefined});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
}
