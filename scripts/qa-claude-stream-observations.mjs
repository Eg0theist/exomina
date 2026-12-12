// Current production-built App in a hidden Electron window, synthetic IPC/profile.
// Numeric stream fixtures use the production mapper, RunActivity and journal Store.
// External network, permissions, provider processes and real accounts are excluded.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createDisposableRenderedQaOutput, finishRenderedQaRecovery} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyClaudeStreamObservations({onVisual}={}){
  const run = await createDisposableRenderedQaOutput('exomina-claude-stream-qa-');
  const {output} = run;
  const report = {
    output,
    passed: false,
    scope: 'Production-built App in hidden Electron; synthetic IPC with actual ' +
      'ClaudeUsageActivity, RunActivity and journal Store. No production main/native ' +
      'provider transport, accounts, model requests, network or subscription measurement.',
    checks: {},
    errors: [],
  };
  let app, child, page;
  try{
    const started=performance.now();
    const buildResult=await build({root,logLevel:'error',build:{outDir:path.join(output,'renderer'),emptyOutDir:false}});
    report.build={elapsedMs:performance.now()-started,indexSha256:createHash('sha256').update(await readFile(path.join(output,'renderer/index.html'))).digest('hex'),chunks:buildResult.output?.length};
    await mkdir(path.join(output,'browser-profile'));
    const preload=path.join(output,'preload.cjs'),launcher=path.join(output,'launcher.cjs');
    await writeFile(preload,"const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('studio:event',listener);return()=>ipcRenderer.removeListener('studio:event',listener);}});");
    await writeFile(launcher,[
      "const{app,BrowserWindow,session,ipcMain}=require('electron');",
      "app.setPath('userData',"+JSON.stringify(path.join(output,'browser-profile'))+");",
      "app.commandLine.appendSwitch('mute-audio');",
      "(async()=>{await app.whenReady();let window;",
      "const{claudeStreamBackend}=await import("+JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-claude-stream-backend.mjs')).href)+");",
      "globalThis.qa=await claudeStreamBackend({profile:"+JSON.stringify(path.join(output,'data'))+",emit:event=>window?.webContents.send('studio:event',event)});",
      "session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));",
      "session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));",
      "ipcMain.handle('qa:invoke',(event,method,payload)=>{if(event.sender!==window.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(null,method,payload);});",
      "window=new BrowserWindow({show:false,width:1250,height:950,webPreferences:{preload:"+JSON.stringify(preload)+",contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});",
      "window.webContents.setWindowOpenHandler(()=>({action:'deny'}));",
      "await window.loadFile("+JSON.stringify(path.join(output,'renderer/index.html'))+");",
      "})().catch(error=>{console.error(error);app.exit(1);});"
    ].join('\n'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env,timeout:25000});
    child = app.process();
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    const openChat=async()=>{
      await page.locator('[data-chat-id="stream-usage"] .chat-open').click();
      const work=page.locator('.activity').last();
      if(await work.locator('.activity-head').getAttribute('aria-expanded')!=='true')await work.locator('.activity-head').click();
      await work.locator('.native-kind-usage .step-head').click();
      await work.getByRole('heading',{name:'Provider reported totals',exact:true}).waitFor();
      return work;
    };
    let work=await openChat();
    const observed=()=>work.getByRole('region',{name:'Observed Claude stream',exact:true});
    await observed().getByText('1 distinct streamed message observed.',{exact:true}).waitFor();
    await observed().getByRole('heading',{name:'Observed in this stream',exact:true}).waitFor();
    await observed().getByText(/It excludes earlier launches, unreported calls and helper streams/).waitFor();
    assert.equal(await observed().getByRole('listitem').count(),0,'recent rows start collapsed');
    const initial=await app.evaluate(()=>qa.advance());
    await observed().getByText('2 distinct streamed messages observed.',{exact:true}).waitFor();
    assert.equal(initial.requestObservations.observed,2);
    await observed().getByText('Recent streamed messages (2)',{exact:true}).click();
    await observed().getByText('Each row retains the latest reported fields for its message ID. Replayed starts can differ from the latest request snapshot above; fields are not guaranteed final.',{exact:true}).waitFor();
    assert.equal(await observed().getByRole('listitem').count(),2);
    const rows=observed().getByRole('listitem');
    await rows.nth(0).getByText('Message 1 · Stream end observed · Usage may combine start and cumulative delta fields',{exact:true}).waitFor();
    const counter=(row,label)=>row.locator('dl div').filter({has:page.locator('dt').filter({hasText:new RegExp('^'+label+'$')})}).locator('dd');
    assert.equal(await counter(rows.nth(0),'Output').textContent(),'10');
    assert.equal(await counter(rows.nth(1),'Output').textContent(),'20');
    assert.equal(await counter(rows.nth(1),'Input').textContent(),'1,250');
    assert.equal(await work.locator('.native-kind-usage').count(),1);
    report.checks.liveDeduplicatedObservations={passed:true,observed:2,rows:2,outputs:[10,20],helperAndForeignExcluded:true};
    async function visual(name){
      if(!onVisual)return;
      await observed().scrollIntoViewIfNeeded();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const frame=await app.evaluate(({BrowserWindow})=>{
        const window=BrowserWindow.getAllWindows()[0];
        return window.webContents.capturePage().then(image=>({jpeg:image.resize({width:1000}).toJPEG(65).toString('base64'),size:image.getSize()}));
      });
      await onVisual(name,frame.jpeg);
      (report.frames??=[]).push({name,size:frame.size,claim:'Layout/text inspection only; numeric correctness and saves use DOM and fresh Store receipts.'});
    }
    await visual('live');
    const final=await app.evaluate(()=>qa.finish());
    await observed().getByText('3 distinct streamed messages observed.',{exact:true}).waitFor();
    await observed().getByText('Message 3 · No stream end observed · Start fields only',{exact:true}).waitFor();
    assert.equal(final.last.inputTokens,1350);assert.equal(final.total.inputTokens,24000);
    assert.equal(final.requestObservations.rows[2].stopObserved,false);
    const fresh=await app.evaluate(()=>qa.reopen());
    assert.deepEqual(fresh.requestObservations,final.requestObservations);
    await page.reload();await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();work=await openChat();
    await observed().getByText('3 distinct streamed messages observed.',{exact:true}).waitFor();
    await observed().getByText('Recent streamed messages (3)',{exact:true}).click();
    assert.equal(await observed().getByRole('listitem').count(),3);
    await observed().getByText('Message 3 · No stream end observed · Start fields only',{exact:true}).waitFor();
    report.checks.persistedInterruptedObservation={passed:true,observed:3,latestInput:1350,providerTotalInput:24000,freshStoreEqual:true};
    await visual('reopened');
    const bounded=await app.evaluate(()=>qa.scenario('bounded'));
    await page.reload();await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();work=await openChat();
    await observed().getByText('At least 4,096 distinct streamed messages observed.',{exact:true}).waitFor();
    await observed().getByText('4,064 earlier message snapshots omitted.',{exact:true}).waitFor();
    await observed().getByText('Some starts had no usable message ID and are not counted.',{exact:true}).waitFor();
    await observed().getByText('The identity limit was reached. Additional unseen IDs and their counters were not recorded.',{exact:true}).waitFor();
    await observed().getByText('Recent streamed messages (32)',{exact:true}).click();
    assert.equal(await observed().getByRole('listitem').count(),32);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded.requestObservations))<12000);
    report.checks.boundedSavedHistory={passed:true,observed:4096,retained:32,omitted:4064,bytes:Buffer.byteLength(JSON.stringify(bounded.requestObservations)),lowerBoundVisible:true};
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(580,820));
    await page.waitForFunction(()=>innerWidth<=582);
    await observed().scrollIntoViewIfNeeded();
    const bounds=await observed().evaluate(element=>({left:element.getBoundingClientRect().left,right:element.getBoundingClientRect().right,width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth}));
    assert.ok(bounds.left>=-1&&bounds.right<=bounds.width+1&&bounds.overflow<=1,JSON.stringify(bounds));
    report.checks.narrowLayout={passed:true,...bounds};
    await visual('bounded-narrow');
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1250,950));
    await page.waitForFunction(()=>innerWidth>=1240);
    await app.evaluate(()=>qa.scenario('legacy'));await page.reload();
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();work=await openChat();
    assert.equal(await observed().count(),0);
    assert.equal(await work.getByRole('heading',{name:'Provider reported totals',exact:true}).count(),1);
    report.checks.oldHistory={passed:true,noInventedObservations:true,providerTotalsVisible:true};
    await app.evaluate(()=>qa.scenario('unknown'));await page.reload();
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();work=await openChat();
    await observed().getByText('0 distinct streamed messages observed.',{exact:true}).waitFor();
    await observed().getByText('Some starts had no usable message ID and are not counted.',{exact:true}).waitFor();
    assert.equal(await observed().getByRole('list').count(),0);
    assert.equal(await page.getByText(/private-first|private-second|private-helper|private-overflow/).count(),0);
    report.checks.unknownIdentity={passed:true,noInventedRows:true,unusableStartVisible:true};
    assert.deepEqual(report.errors,[]);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack;
  } finally {
    await finishRenderedQaRecovery(run, report, {app, child, closeTimeoutMs: 8000});
  }
  return report;
}
