// Production components and preload, synthetic history only. No account/model/network requests.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {buildQaRenderer, createRenderedQaOutput, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifyDiagnosticHistory(){
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-diagnostic-history-'
 );
 const report={output,checks:{},errors:[],screens:[],scope:'Production-built DiagnosticInspector and ActivityTimeline with production preload/windowMessage/stepDetails; isolated hidden Electron and synthetic IPC. No production main, accounts, providers, network or installed acceptance.'};
 let app,page,stderr='';
 const capture=async name=>{
  const file=path.join(output,name+'.jpg'),bytes=await page.screenshot({type:'jpeg',quality:55});
  await writeFile(file,bytes);report.screens.push({name,file,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,text:await page.locator('main').innerText()});
 };
 try{
  const appRenderer = path.join(scratch, 'app-renderer');
  const renderer = path.join(scratch, 'renderer');
  const started = performance.now();
  await buildQaRenderer(root, appRenderer);
  report.build = {
   productionRenderer: true,
   elapsedMs: performance.now() - started,
   indexSha256: createHash('sha256')
     .update(await readFile(path.join(appRenderer, 'index.html'))).digest('hex'),
  };
  const file=relative=>JSON.stringify(path.join(root,relative).replaceAll('\\','/'));
  const entry=`import React,{useState} from 'react';import{createRoot}from'react-dom/client';import DiagnosticInspector from ${file('src/DiagnosticInspector.jsx')};import ActivityTimeline from ${file('src/ActivityTimeline.jsx')};import{InterfaceViewContext}from ${file('src/InterfaceView.jsx')};import{api}from ${file('src/transport.js')};${['theme.css','styles.css','mobile.css','refresh.css','chat-layout.css','chat-flair.css','live-followups.css','extravagant-themes.css','extensions.css','theme-materials.css','shell-redesign.css','views-redesign.css','sidebar-calm.css'].map(name=>'import '+file('src/'+name)+';').join('')}const seed=await api.invoke('qa.seed');function Harness(){const[mode,setMode]=useState('live');return <main style={{padding:24,width:'100%',height:'100%',overflowY:'auto',maxWidth:900,margin:'auto'}}><h1>Recorded history</h1><label>Message form<select aria-label="Message form" value={mode} onChange={event=>setMode(event.target.value)}>{Object.keys(seed).map(key=><option key={key} value={key}>{key}</option>)}</select></label><section aria-label="Diagnostics comparison"><DiagnosticInspector message={seed[mode]}/></section><section aria-label="Ordinary activity"><InterfaceViewContext.Provider value="advanced"><ActivityTimeline message={seed.saved}/></InterfaceViewContext.Provider></section></main>;}createRoot(document.getElementById('root')).render(<Harness/>);`;
  const componentBuild = await build({
   root,
   configFile: false,
   logLevel: 'error',
   plugins: [{
    name: 'diagnostic-history-entry',
    resolveId: id => id === 'qa-entry.jsx' ? '\0' + id : undefined,
    load: id => id === '\0qa-entry.jsx' ? entry : undefined,
   }],
   build: {
    target: 'esnext',
    outDir: renderer,
    rollupOptions: {
     input: 'qa-entry.jsx',
     output: {format: 'es', entryFileNames: 'entry.js', assetFileNames: '[name][extname]'},
    },
   },
  });
  const cssFiles=(Array.isArray(componentBuild)?componentBuild:[componentBuild]).flatMap(bundle=>bundle.output).filter(asset=>asset.type==='asset'&&asset.fileName.endsWith('.css')).map(asset=>asset.fileName);
  assert.ok(cssFiles.length>0,'component build emits styles');
  for(const file of cssFiles)assert.match(file,/^[a-z0-9_.-]+\.css$/i);
  report.componentStyles={files:cssFiles,observed:false};
  const stylesheetLinks=cssFiles.map(file=>'<link rel="stylesheet" href="'+file+'">').join('');
  await writeFile(path.join(renderer, 'index.html'),
   '<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8">' +
   stylesheetLinks + '</head><body><div id="root"></div>' +
   '<script type="module" src="entry.js"></script></body></html>'
  );
  const profile = path.join(scratch, 'profile');
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  const backend = pathToFileURL(path.join(root, 'scripts/qa-diagnostic-history-backend.mjs')).href;
  await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}\nconst {app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.setPath('sessionData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
 const {diagnosticHistoryBackend} = await import(${JSON.stringify(backend)});
 globalThis.qa = diagnosticHistoryBackend();
 session.defaultSession.webRequest.onBeforeRequest((request, done) => {
  done({cancel: /^https?:/.test(request.url)});
 });
 session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
 const win = new BrowserWindow({
  show: false,
  width: 1000,
  height: 800,
  webPreferences: {
   preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
   contextIsolation: true,
   nodeIntegration: false,
   sandbox: true,
   backgroundThrottling: false,
  },
 });
 win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
 ipcMain.handle('studio:invoke', (event, method, payload) => {
  if (event.sender !== win.webContents || event.senderFrame?.parent !== null) {
   throw Error('Unexpected fixture sender');
  }
  return qa.invoke(method, payload);
 });
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => {
 console.error(error);
 app.exit(1);
});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
  app.process().stderr?.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-8000);});
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.getByRole('heading',{name:'Recorded history',exact:true}).waitFor();
  const diagnostic=page.getByRole('region',{name:'Diagnostics comparison',exact:true});
  await diagnostic.locator('summary').click();
  const styling=await diagnostic.locator('.diagnostic-content').evaluate(node=>({padding:getComputedStyle(node).paddingLeft,summaryDisplay:getComputedStyle(node.previousElementSibling).display}));
  assert.deepEqual(styling,{padding:'12px',summaryDisplay:'flex'},'the production component styles must actually be loaded');
  report.componentStyles.observed=true;
  const search=diagnostic.getByRole('searchbox',{name:'Search recorded events',exact:true});
  await search.fill('DIAGNOSTIC_RESULT_NEEDLE');await diagnostic.getByText('1 matching event.',{exact:false}).waitFor();
  report.checks.liveMatch={passed:true,count:await diagnostic.locator('.diagnostic-event').count()};await capture('live-result');
  await page.getByRole('combobox',{name:'Message form',exact:true}).selectOption('saved');
  // Search remains explicit. Merely opening Diagnostics must not eagerly fetch saved payloads.
  report.saved={matchesBeforeRead:await diagnostic.locator('.diagnostic-event').count(),countText:await diagnostic.locator('.diagnostic-count').innerText(),callsBeforeRead:await app.evaluate(()=>qa.calls.filter(item=>item.method==='conversations.step').length)};
  await capture('saved-result');
  const activity=page.getByRole('region',{name:'Ordinary activity',exact:true});
  await activity.getByRole('button',{name:/Worked for/}).click();await activity.getByRole('button',{name:/Run a synthetic command/}).click();
  await activity.locator('.step-details').filter({hasText:'DIAGNOSTIC_RESULT_NEEDLE'}).waitFor();
  report.checks.savedActivityRead={passed:true,calls:await app.evaluate(()=>qa.calls.filter(item=>item.method==='conversations.step').length)};
  await capture('ordinary-saved-result');
  const load=diagnostic.getByRole('button',{name:'Search saved payloads',exact:true});
  if(await load.count()){
   await load.click();await diagnostic.getByText('1 matching event.',{exact:false}).waitFor();
   report.checks.savedDiagnosticMatch={passed:true,count:await diagnostic.locator('.diagnostic-event').count()};
   await diagnostic.locator('.diagnostic-event-head').click();await diagnostic.getByLabel('Result payload',{exact:true}).filter({hasText:'DIAGNOSTIC_RESULT_NEEDLE'}).waitFor();
   report.checks.savedDiagnosticPayload={passed:true};await capture('searched-saved-result');
  }
  if(report.checks.savedDiagnosticMatch?.passed){
   const mode=page.getByRole('combobox',{name:'Message form',exact:true});
   const scanStatus=()=>diagnostic.locator('.diagnostic-saved-search [role=status]');
   const searchSaved=()=>diagnostic.getByRole('button',{name:/^Search (next )?saved payloads$/});
   const calls=()=>app.evaluate(()=>qa.calls.filter(item=>item.method==='conversations.step'&&item.payload.view==='diagnostics').length);
   const until=async check=>{const end=Date.now()+7000;while(!await check()){assert.ok(Date.now()<end,'synthetic read observation deadline');await page.waitForTimeout(20);}};
   const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const choose=async(name,query)=>{await mode.selectOption(name);await search.fill(query);};
   await choose('bulk','BULK_LATE_NEEDLE');let before=await calls();
   await searchSaved().click();await scanStatus().filter({hasText:'30 of 35'}).waitFor();
   assert.equal(await calls()-before,30);assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);
   await searchSaved().click();await diagnostic.getByText('1 matching event.',{exact:false}).waitFor();
   assert.equal(await calls()-before,35);await scanStatus().filter({hasText:'35 of 35'}).waitFor();
   report.checks.continuation={passed:true,firstBatch:30,totalReads:35};
   const type=diagnostic.getByRole('combobox',{name:'Recorded event type',exact:true});
   await type.selectOption('provider');assert.equal(await searchSaved().count(),0);assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);
   await type.selectOption('tool');await scanStatus().filter({hasText:'0 of 35'}).waitFor();assert.equal(await calls()-before,35);
   await search.fill('workspace_shell');assert.equal(await diagnostic.locator('.diagnostic-event').count(),30);
   await diagnostic.getByRole('button',{name:'Show 5 more events',exact:true}).click();assert.equal(await diagnostic.locator('.diagnostic-event').count(),35);
   assert.equal(await calls()-before,35);report.checks.filtersAndPaging={passed:true,noImplicitReads:true,shown:35};
   await type.selectOption('all');

   await choose('partial','PARTIAL_NEEDLE');before=await calls();await searchSaved().click();
   await scanStatus().filter({hasText:'1 unavailable; 1 failed'}).waitFor();assert.equal(await calls()-before,2);
   assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);assert.equal(await searchSaved().isEnabled(),true);
   await searchSaved().click();await diagnostic.getByText('1 matching event.',{exact:false}).waitFor();assert.equal(await calls()-before,3);
   assert.match(await scanStatus().innerText(),/1 of 3.*3 attempted; 0 truncated; 1 unavailable; 1 failed/);
   assert.equal(await page.evaluate(()=>window.qaInjected),undefined);assert.equal(await diagnostic.locator('script').count(),0);
   report.checks.partialReads={passed:true,attempted:3,read:1,unavailable:1,failed:1,explicitContinuation:true,safeText:true};await capture('partial-saved-search');

   await choose('long','BEYOND_PREFIX_NEEDLE');await searchSaved().click();await scanStatus().filter({hasText:'1 truncated'}).waitFor();
   assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);assert.equal(await searchSaved().isDisabled(),true);
   await search.fill('workspace_shell');await diagnostic.locator('.diagnostic-event-head').click();
   const recorded=await app.evaluate(()=>qa.sourceLengths.longOutput);
   assert.ok(recorded>24000,'the source fixture exceeds the displayed prefix');
   await diagnostic.getByText('Showing the first 24,000 of '+recorded.toLocaleString('en-US')+' recorded characters.',{exact:true}).waitFor();
   assert.equal((await diagnostic.getByLabel('Result payload',{exact:true}).innerText()).length,24000);
   report.checks.prefixLimit={passed:true,displayed:24000,recorded,omittedMarkerNotMatched:true};await capture('bounded-saved-payload');

   await choose('lateA','OLD_SAVED_NEEDLE');await app.evaluate(()=>qa.holdNext('late'));await searchSaved().click();await until(()=>app.evaluate(()=>qa.pending.length===1));
   await search.fill('QUERY_CHANGED');await app.evaluate(()=>qa.release());await settle();
   assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);assert.match(await scanStatus().innerText(),/0 of 1.*0 attempted/);
   report.checks.lateQueryRead={passed:true,discarded:true};

   await search.fill('OLD_SAVED_NEEDLE');await app.evaluate(()=>qa.holdNext('late'));await searchSaved().click();await until(()=>app.evaluate(()=>qa.pending.length===1));
   await diagnostic.locator('summary').click();await app.evaluate(()=>qa.release(true));await diagnostic.locator('summary').click();await settle();
   assert.equal(await diagnostic.getByRole('alert').count(),0);assert.match(await scanStatus().innerText(),/0 of 1.*0 attempted/);
   report.checks.closedLateFailure={passed:true,discarded:true};

   await search.fill('SAVED_NEEDLE');await app.evaluate(()=>qa.holdNext('late'));await searchSaved().click();await until(()=>app.evaluate(()=>qa.pending.length===1));
   await app.evaluate(()=>qa.replaceLate());await mode.selectOption('lateB');await app.evaluate(()=>qa.release());await settle();
   assert.equal(await diagnostic.locator('.diagnostic-event').count(),0);assert.match(await scanStatus().innerText(),/0 of 1.*0 attempted/);
   await searchSaved().click();await diagnostic.getByText('1 matching event.',{exact:false}).waitFor();
   await diagnostic.locator('.diagnostic-event-head').click();await diagnostic.getByLabel('Result payload',{exact:true}).filter({hasText:'NEW_SAVED_NEEDLE'}).waitFor();
   assert.doesNotMatch(await diagnostic.innerText(),/OLD_SAVED_NEEDLE/);
   report.checks.replacedEventRead={passed:true,sameMessageAndStepIds:true,oldScanDiscarded:true,newPayloadVisible:true};await capture('current-replaced-payload');

   // A row read is independently owned by its visible event, even when IDs repeat.
   await app.evaluate(()=>qa.restoreLate());await choose('lateA','workspace_shell');
   const row=diagnostic.locator('.diagnostic-event-head');
   // Filtering can unmount the old row. Establish its observed state instead of
   // assuming that the previous event's expanded state survived the query change.
   if(await row.getAttribute('aria-expanded')==='true')await row.click();
   assert.equal(await row.getAttribute('aria-expanded'),'false');
   await app.evaluate(()=>qa.holdNext('late'));await row.click();await until(()=>app.evaluate(()=>qa.pending.length===1));
   await app.evaluate(()=>qa.replaceLate());await mode.selectOption('lateB');
   await diagnostic.getByLabel('Result payload',{exact:true}).filter({hasText:'NEW_SAVED_NEEDLE'}).waitFor();
   await app.evaluate(()=>qa.release());await settle();assert.doesNotMatch(await diagnostic.innerText(),/OLD_SAVED_NEEDLE/);
   report.checks.replacedOpenRow={passed:true,oldReadDiscarded:true,currentReadVisible:true};

   await page.setViewportSize({width:560,height:800});await diagnostic.locator('.diagnostic-event-head').scrollIntoViewIfNeeded();
   report.layout=await page.evaluate(()=>{
    const content=document.querySelector('.diagnostic-content'),row=document.querySelector('.diagnostic-event-head').getBoundingClientRect();
    return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,contentWidth:content.clientWidth,contentScrollWidth:content.scrollWidth,rowLeft:row.left,rowRight:row.right};
   });
   await capture('compact-current-payload');
   assert.ok(report.layout.scrollWidth<=report.layout.width+1,'page fits the compact viewport');
   assert.ok(report.layout.contentScrollWidth<=report.layout.contentWidth+1,'diagnostic content is not hidden by page overflow clipping');
   assert.ok(report.layout.rowLeft>=0&&report.layout.rowRight<=report.layout.width+1,'event controls fit inside the viewport');
   report.checks.compactLayout={passed:true,width:560};
  }
  report.calls=await app.evaluate(()=>qa.calls);assert.deepEqual(report.errors,[]);
  report.passed=Object.keys(report.checks).length===13&&Object.values(report.checks).every(check=>check.passed);
 }catch(error){report.passed=false;report.error=error.stack;if(page)report.failureText=await page.locator('body').innerText().catch(()=>null);}
 finally {
  if (app) {
   try {
    await app.close();
    report.closed = true;
   } catch (error) {
    report.passed = false;
    report.closeError = error.stack;
   }
  }
  if (stderr.trim()) report.stderr = stderr;
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const report=await qualifyDiagnosticHistory();console.log('QA_REPORT '+JSON.stringify(report));if(!report.passed)process.exitCode=1;}
