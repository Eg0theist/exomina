const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const {prepareNativeQaProfile} = require('./qa-rendered-output.mjs');

const mode = process.argv[2] || 'source';
if (mode !== 'source' && mode !== 'package') {
  throw new Error('Choose source or package for the hidden browser check.');
}
const checkout = path.resolve(__dirname, '..');
const root = mode === 'package'
  ? path.join(checkout, 'release', 'win-unpacked', 'resources', 'app.asar.unpacked')
  : checkout;
const browserModule = path.join(root, 'desktop', 'browser.mjs');
const {output, profile} = prepareNativeQaProfile(app, 'exomina-qa-browser-hidden-input-');
app.whenReady().then(async()=>{
 const report = {
  mode, output, profile, browserModule,
  scope: 'Real Electron BrowserPage with hidden native windows and localhost fixtures.',
  checks: {},
  limitations: [],
 };
 let page, win, other;
 const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><style>body{margin:16px;background:#f1e6d3;color:#172a32}button,input{display:block;margin:24px;padding:12px}#cover{position:fixed;inset:0;display:none;background:#123;z-index:999}#invisible{display:none}</style><h1>Hidden browser fixture</h1><input aria-label="Fixture text" id="field"><button id="button">Increment</button><button id="animate">Animate</button><button id="invisible">Hidden control</button><output id="result">0</output><div id="cover"></div><script>window.clicks=0;window.trust=[];window.frames=0;button.onclick=e=>{result.textContent=++window.clicks;trust.push(e.isTrusted)};animate.onclick=()=>requestAnimationFrame(()=>{window.frames++;document.body.dataset.animated="yes"});field.onkeydown=e=>{if(e.key==="Enter"&&e.isTrusted)document.body.dataset.enter="yes"};</script>');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const decode=r=>JSON.parse(r.content.find(i=>i.type==='text').text);
 try{
  const {BrowserPage}=await import(pathToFileURL(browserModule).href);
  win=new BrowserWindow({show:false,width:1100,height:800});other=new BrowserWindow({show:false,width:1200,height:900});
  let enabled=true,approved=true,active=true,duringApproval;const events=[],approvals=[],focus=BrowserWindow.getFocusedWindow();
  page=new BrowserPage({window:win,browserSession:session.fromPartition('fixture-'+process.pid),emit:e=>events.push(e.type),getSettings:()=>({browserEnabled:enabled}),isActive:()=>active,approve:async request=>{approvals.push(request);await duringApproval?.();return approved;},timeouts:{capture:1000}});
  const read=source=>page.runtime.execute(source),call=(name,input={})=>page.call(name,input,'fixture');
  const waitFor=async source=>{const end=Date.now()+1500;while(!await read(source)){if(Date.now()>end)throw Error('Renderer condition timed out: '+source);await new Promise(r=>setTimeout(r,40));}};
  await call('browser_open',{url:'http://127.0.0.1:'+server.address().port+'/'});
  assert.deepEqual(await read('[innerWidth,innerHeight]'),[500,650]);report.checks.freshHiddenViewport=true;
  const first=decode(await call('browser_snapshot'));assert.equal(first.pageRead.available,true);assert.ok(first.elements.some(e=>e.text==='Increment'));
  if(!first.screenshot.available)report.limitations.push('Initial screenshot before the first compositor frame: '+first.screenshot.reason);
  report.checks.freshHiddenTextAndSelectors=true;
  const html=decode(await call('browser_inspect',{operation:'html'}));assert.match(html.text,/Hidden browser fixture/);report.checks.hiddenHtmlInspection=true;
  await call('browser_type',{selector:first.elements.find(e=>e.tag==='INPUT').selector,text:'Hidden ü 😀'});
  await call('browser_key',{key:'Enter'});assert.equal(await read('field.value'),'Hidden ü 😀');await waitFor('document.body.dataset.enter==="yes"');report.checks.hiddenTrustedTypingAndEnter=true;
  await call('browser_click',{selector:first.elements.find(e=>e.text==='Increment').selector});assert.equal(await read('clicks'),1);assert.deepEqual(await read('trust'),[true]);report.checks.hiddenTrustedClick=true;
  await call('browser_click',{selector:'#animate'});await waitFor('frames===1');report.checks.hiddenAnimationFrame=true;
  assert.equal(page.wc.getBackgroundThrottling(),true);report.checks.throttlingRestored=true;
  page.setWindow(other);assert.deepEqual(page.viewport,{width:500,height:650});await call('browser_click',{selector:'#button'});assert.equal(await read('clicks'),2);report.checks.hiddenOwnerChangePreservesViewport=true;
  page.setBounds({x:0,y:0,width:1,height:1});await call('browser_type',{selector:'#field',text:'Still usable'});assert.deepEqual(await read('[innerWidth,innerHeight]'),[500,650]);report.checks.collapsedBoundsDoNotCollapseHiddenPage=true;
  page.setBounds({x:40,y:40,width:600,height:700});const priorHost=page.backgroundWindow;page.show(true);assert.equal(page.surfaceOwner,other);assert.equal(priorHost.isDestroyed(),true);page.show(false);assert.equal(page.surfaceOwner,page.backgroundWindow);report.checks.hostReleasedWhenPaneOpens=true;
  await call('browser_click',{selector:'#button'});assert.equal(await read('clicks'),3);assert.deepEqual(await read('[innerWidth,innerHeight]'),[600,700]);report.checks.paneTransitionPreservesPage=true;
  const final=await call('browser_snapshot');const png=final.content.find(i=>i.type==='image');report.captureAfterActions=decode(final).screenshot;
  if (png) {
   fs.writeFileSync(path.join(output, 'hidden-' + mode + '.png'), Buffer.from(png.data, 'base64'));
  }
  await assert.rejects(call('browser_click',{selector:'#invisible'}),/not visible/);
  await read('cover.style.display="block"');await assert.rejects(call('browser_click',{selector:'#button'}),/covered/);await read('cover.style.display="none"');report.checks.invisibleAndCoveredTargetsStillRefused=true;
  enabled=false;await assert.rejects(call('browser_click',{selector:'#button'}),/off/);enabled=true;approved=false;await assert.rejects(call('browser_click',{selector:'#button'}),/declined/);approved=true;report.checks.permissionGatesPreserved=true;
  const pending=call('browser_type',{selector:'#field',text:'Preserve attachment'});
  page.show(true);await pending;assert.equal(page.surfaceOwner,other);page.show(false);report.checks.showDuringActionKeepsCurrentOwner=true;
  assert.equal(win.isVisible(),false);assert.equal(other.isVisible(),false);assert.equal(page.backgroundWindow.isVisible(),false);assert.equal(page.visible,false);assert.equal(BrowserWindow.getFocusedWindow(),focus);assert.equal(events.includes('browser.reveal'),false);report.checks.noWindowRevealOrFocusChange=true;
  assert.equal(BrowserWindow.getAllWindows().length,3);report.checks.onlyOneBackgroundHost=true;
  assert.equal(await read('window.open("/popup")===null'),true);report.checks.hiddenPopupsRemainBlocked=true;
  const parallel=call('browser_type',{selector:'#field',text:'Concurrent owner'});
  await new Promise(r=>setTimeout(r,30));
  await assert.rejects(call('browser_click',{selector:'#button'}),/Another browser input/);await parallel;
  assert.equal(page.wc.getBackgroundThrottling(),true);report.checks.concurrentInputRefusedAndThrottlingRestored=true;
  const nativeSend=page.wc.debugger.sendCommand.bind(page.wc.debugger),before=await read('clicks');
  page.wc.debugger.sendCommand=async(method,args)=>{const result=await nativeSend(method,args);if(method==='Runtime.callFunctionOn'&&typeof result.result?.value?.x==='number')page.setBounds({x:0,y:0,width:550,height:680});return result;};
  try{await assert.rejects(call('browser_click',{selector:'#button'}),/layout changed/);}finally{page.wc.debugger.sendCommand=nativeSend;}
  assert.equal(await read('clicks'),before);report.checks.layoutChangeBlocksStalePointer=true;
  assert.ok(approvals.some(a=>a.detail.startsWith('Target page: http://127.0.0.1:')));report.checks.approvalsNameTargetOrigin=true;
  const nativeFrames=page.runtime.renderFrames.bind(page.runtime);let changeDuringWarmup=true;
  page.runtime.renderFrames=async signal=>{await nativeFrames(signal);enabled=false;};
  try{await assert.rejects(call('browser_click',{selector:'#button'}),/tools were disabled/);}finally{enabled=true;page.runtime.renderFrames=nativeFrames;}
  page.runtime.renderFrames=async signal=>{await nativeFrames(signal);active=false;};
  try{await assert.rejects(call('browser_click',{selector:'#button'}),/action was stopped/);}finally{active=true;page.runtime.renderFrames=nativeFrames;}
  assert.equal(await read('clicks'),before);report.checks.permissionRevocationDuringRenderWarmupBlocksInput=true;
  page.runtime.renderFrames=async signal=>{await nativeFrames(signal);if(changeDuringWarmup){changeDuringWarmup=false;await page.navigate('http://127.0.0.1:'+server.address().port+'/warm-change');}};
  try{await assert.rejects(call('browser_click',{selector:'#button'}),/page changed before input/);}finally{page.runtime.renderFrames=nativeFrames;}
  assert.equal(await read('clicks'),0);report.checks.navigationDuringRenderWarmupBlocksInput=true;
  duringApproval=()=>page.navigate('http://127.0.0.1:'+server.address().port+'/changed');
  await assert.rejects(call('browser_click',{selector:'#button'}),/changed during approval/);duringApproval=null;
  assert.equal(await read('clicks'),0);report.checks.navigationDuringApprovalBlocksInput=true;
  const background=page.backgroundWindow,wc=page.wc;page.close();page=null;assert.equal(background.isDestroyed(),true);await new Promise(r=>setImmediate(r));assert.equal(wc.isDestroyed(),true);report.checks.disposesBackgroundWindowAndPage=true;
  report.passed=true;
 }catch(error){report.error=error.stack;report.passed=false;process.exitCode=1;}
 finally {
  page?.close();
  win?.destroy();
  other?.destroy();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const reportFile = path.join(output, 'regression-' + mode + '.json');
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report));
  app.exit(process.exitCode || 0);
 }
}).catch(e=>{console.error(e);app.exit(1)});
