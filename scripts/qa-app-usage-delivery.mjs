// Production-built App and preload with real usage services; controlled synthetic IPC delivery.
import {_electron as electron} from 'playwright';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {
  buildQaRenderer, closeRenderedQa, createRenderedQaOutput,
} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyAppUsageDelivery({onVisual}={}) {
  const {output, scratch, finish} = await createRenderedQaOutput('exomina-app-usage-');
  const report={output,passed:false,scope:'Production-built App and preload, real UsageTracker/UsagePoller; synthetic IPC and temporary profile. No production main, accounts, provider requests, network or resets.',checks:{},observations:{},errors:[],images:[]};
  let app,page;
  try {
    const renderer = path.join(scratch, 'renderer');
    const index = path.join(renderer, 'index.html');
    const profile = path.join(scratch, 'profile');
    const started = performance.now();
    await buildQaRenderer(root, renderer);
    report.build = {
      elapsedMs: performance.now() - started,
      indexSha256: createHash('sha256').update(await readFile(index)).digest('hex'),
    };
    await mkdir(profile);
    const launcher = path.join(scratch, 'launcher.cjs');
    await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
app.setPath('sessionData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 let win;const{appUsageBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-app-usage-backend.mjs')).href)});
 globalThis.qa = await appUsageBackend({
  profile: ${JSON.stringify(path.join(scratch, 'data'))},
  emit: event => win?.webContents.send('studio:event', event),
 });
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 win=new BrowserWindow({show:false,width:1250,height:950,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(method,payload);});
 await win.loadFile(${JSON.stringify(index)});
}).catch(error=>{console.error(error);app.exit(1);});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
    page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>report.errors.push(error.message));
    const until=async check=>{const end=Date.now()+7000;while(!await check()){assert.ok(Date.now()<end,'delivery observation deadline');await page.waitForTimeout(20);}};
    const waitHeld=n=>until(async()=>await app.evaluate(()=>qa.held.length)===n);
    const waitMetadata=n=>until(async()=>await app.evaluate(()=>qa.metadata.length)===n);
    const sidebar=page.locator('.usage-summary');
    const left=async n=>page.waitForFunction(n=>document.querySelector('.usage-summary')?.textContent.includes(n+'%'),n);
    const read=async()=>({sidebar:await sidebar.count()?await sidebar.innerText():'',details:await page.locator('.usage-details').count()?await page.locator('.usage-details').innerText():'',host:await app.evaluate(()=>qa.tracker.snapshot())});
    const visual=async label=>{
      if(!onVisual)return;
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const bytes=await page.screenshot({type:'jpeg',quality:60});
      const image={label,base64:bytes.toString('base64')};
      await onVisual(image);report.images.push({label,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    };
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();await left(80);
    await app.evaluate(()=>qa.holdBootstrap());await waitHeld(1);
    await app.evaluate(()=>qa.publish(91));await left(9);
    const count=await app.evaluate(()=>qa.status().bootstrapCount);
    await app.evaluate(()=>qa.release(0));
    await page.getByText('Usage delivery '+count,{exact:true}).waitFor();
    report.observations.bootstrap=await read();
    report.checks.bootstrapCannotReplaceLiveUsage=report.observations.bootstrap.sidebar.includes('9%');
    await visual('bootstrap-current');

    await app.evaluate(()=>{qa.publish(20);qa.holdRefresh();});await left(80);
    await sidebar.click();await waitMetadata(1);
    await app.evaluate(()=>qa.settle(0,91));await waitHeld(2);await left(9);
    await app.evaluate(()=>qa.publish(99));await left(1);
    await app.evaluate(()=>qa.release(1));
    await page.locator('.usage-details button[aria-label="Refresh usage"]:not([disabled])').waitFor();
    report.observations.refresh=await read();
    report.checks.refreshCannotReplaceLiveUsage=report.observations.refresh.sidebar.includes('1%');
    await visual('refresh-current');

    await app.evaluate(()=>qa.holdRefresh());
    await page.getByRole('button',{name:'Refresh usage',exact:true}).click();await waitMetadata(2);
    await app.evaluate(()=>qa.settle(1,12,1));await waitHeld(3);await left(88);
    await app.evaluate(()=>qa.forget());
    await until(async()=>await sidebar.count()===0);
    await app.evaluate(()=>qa.release(2));
    // Reconnection reveals whether the late reply restored the forgotten data.
    // The enabled refresh control proves the awaited reply has settled in React.
    await app.evaluate(()=>qa.reconnect());
    await page.locator('.usage-details button[aria-label="Refresh usage"]:not([disabled])').waitFor();
    report.observations.signOut=await read();
    report.checks.forgottenUsageCannotReturn=!report.observations.signOut.sidebar.includes('%')&&!report.observations.signOut.details.includes('reset credit');

    await app.evaluate(()=>qa.publish(40));await left(60);
    await page.getByRole('button',{name:'Refresh usage',exact:true}).click();
    await waitMetadata(3);await app.evaluate(()=>qa.settle(2,0,0,true));
    await page.getByText(/Refresh failed\. Synthetic metadata unavailable/).waitFor();
    report.checks.currentFailureVisible=(await read()).sidebar.includes('60%');
    await page.getByRole('button',{name:'Refresh usage',exact:true}).click();await waitMetadata(4);
    await app.evaluate(()=>qa.settle(3,45,1));await left(55);
    await page.locator('.usage-details button[aria-label="Refresh usage"]:not([disabled])').waitFor();
    report.observations.recovery=await read();
    report.checks.explicitRecovery=report.observations.recovery.sidebar.includes('55%')&&report.observations.recovery.details.includes('1 reset credit');
    await visual('recovered');
    await app.evaluate(()=>qa.holdRefresh());
    await page.locator('.usage-details').getByRole('button',{name:'Details',exact:true}).click();
    const settings=page.locator('#settings-usage');await settings.waitFor();await waitMetadata(5);
    await app.evaluate(()=>qa.settle(4,20,1));await waitHeld(4);
    await settings.getByText('80% left',{exact:true}).waitFor();
    await app.evaluate(()=>qa.publish(99));await settings.getByText('1% left',{exact:true}).waitFor();
    await app.evaluate(()=>qa.release(3));
    await settings.locator('button[aria-label="Refresh usage"]:not([disabled])').waitFor();
    report.observations.settings=await settings.innerText();
    report.checks.settingsCannotRestoreFiguresOrCredits=report.observations.settings.includes('1% left')&&!report.observations.settings.includes('Provider reports 1 available reset credit.');
    await visual('settings-current');
    report.calls=await app.evaluate(()=>qa.calls);
    report.checks.metadataOnly=!report.calls.some(method=>method==='usage.resetCredit'||method==='chat.send');
    assert.deepEqual(report.errors,[]);
    report.passed=Object.values(report.checks).every(Boolean);
  }catch(error){report.error=error.stack;if(page)report.failureScreen=await page.locator('body').innerText().catch(()=>null);}
  finally {
    if (app) {
      await closeRenderedQa(app, app.process(), report);
      report.closed = !report.closeError;
    }
    await finish(report);
  }
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyAppUsageDelivery();console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
