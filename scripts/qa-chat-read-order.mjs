// Build the production App and observe delayed chat reads in hidden Electron.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyChatReadOrder({onVisual}={}) {
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-chat-read-order-'
 );
 const renderer = path.join(scratch, 'renderer');
 const profile = path.join(scratch, 'profile');
 const data = path.join(scratch, 'data');
 const report={output,checks:{},errors:[],screens:[],scope:'Production App/preload in hidden Electron; real synthetic Store and RunActivity, controlled IPC delivery. No full main, accounts, provider dispatch or installed acceptance.'};
 let app,page;
 try {
  const started=performance.now();
  await build({
   root, configLoader: 'native', logLevel: 'error',
   cacheDir: path.join(scratch, 'vite-cache'), build: {outDir: renderer},
  });
  report.build = {
   elapsedMs: performance.now() - started,
   indexSha256: createHash('sha256')
    .update(await readFile(path.join(renderer, 'index.html'))).digest('hex'),
  };
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.setPath('sessionData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 let win;const{chatReadOrderBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-chat-read-order-backend.mjs')).href)});
 globalThis.qa=await chatReadOrderBackend({
  profile:${JSON.stringify(data)}, emit:event=>win?.webContents.send('studio:event',event),
 });
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 win=new BrowserWindow({show:false,width:1250,height:950,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(method,payload);});
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
  page=await app.firstWindow();page.setDefaultTimeout(8000);page.on('pageerror',error=>report.errors.push(error.message));
  const until=async(check,label)=>{const end=Date.now()+8000;while(!await check()){assert.ok(Date.now()<end,label);await page.waitForTimeout(20);}};
  const held=async n=>until(async()=>await app.evaluate(()=>qa.held.length)===n,'held response count');
  const settled=async index=>{await until(async()=>await app.evaluate((_e,i)=>qa.held[i].delivered,index),'reply delivered');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));};
  const body=()=>page.locator('.messages').innerText();
  const stop=()=>page.getByRole('button',{name:'Stop this reply',exact:true}).count();
  const capture=async label=>{
   const bytes=await page.screenshot({type:'jpeg',quality:60});
   const file=path.join(output,label+'.jpg');await writeFile(file,bytes);
   const observation={label,file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};report.screens.push(observation);
   if(onVisual)await onVisual({...observation,base64:bytes.toString('base64')});
  };
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  await page.getByText('Streaming control',{exact:true}).first().click();
  await until(async()=>(await body()).includes('Stream control'),'initial chat opens');
  await app.evaluate(()=>qa.holdBootstrap());await held(1);
  const delayedCount=await app.evaluate(()=>qa.status().bootstraps);
  await app.evaluate(()=>qa.stream('LIVE_BEFORE_OLD_BOOTSTRAP'));
  await until(async()=>(await body()).includes('LIVE_BEFORE_OLD_BOOTSTRAP'),'live delta rendered');
  report.before={text:await body(),stop:await stop()};
  await app.evaluate(()=>qa.release(0));await settled(0);
  await page.getByText('Read delivery '+delayedCount,{exact:true}).first().waitFor();
  report.checks.startSurvivesBootstrap={text:await body(),stop:await stop()};
  report.checks.startSurvivesBootstrap.passed=report.checks.startSurvivesBootstrap.text.includes('LIVE_BEFORE_OLD_BOOTSTRAP')&&report.checks.startSurvivesBootstrap.stop===1;
  await capture('delayed-bootstrap');

  // Restore a known running view, then hold a navigation detail before more text.
  await page.getByText('Streaming control',{exact:true}).first().click();
  await until(async()=>(await body()).includes('LIVE_BEFORE_OLD_BOOTSTRAP'),'current details restore text');
  await app.evaluate(()=>qa.refresh());
  await until(async()=>await stop()===1,'fresh run inventory');
  await app.evaluate(()=>qa.holdDetail());
  await page.getByText('Streaming control',{exact:true}).first().click();await held(2);
  await app.evaluate(()=>qa.stream(' LIVE_AFTER_OLD_DETAIL'));
  await until(async()=>(await body()).includes('LIVE_AFTER_OLD_DETAIL'),'second live delta');
  await app.evaluate(()=>qa.release(1));await settled(1);
  report.checks.deltaSurvivesDetail={text:await body(),stop:await stop()};
  report.checks.deltaSurvivesDetail.passed=report.checks.deltaSurvivesDetail.text.includes('LIVE_AFTER_OLD_DETAIL')&&report.checks.deltaSurvivesDetail.stop===1;

  await app.evaluate(()=>{qa.holdDetail();qa.reconnect();});await held(3);
  await app.evaluate(()=>qa.stream(' LIVE_AFTER_RECONNECT_READ'));
  await until(async()=>(await body()).includes('LIVE_AFTER_RECONNECT_READ'),'delta after reconnect read');
  await app.evaluate(()=>qa.release(2));await settled(2);
  report.checks.reconnectKeepsLiveText={text:await body(),stop:await stop()};
  report.checks.reconnectKeepsLiveText.passed=report.checks.reconnectKeepsLiveText.text.includes('LIVE_AFTER_RECONNECT_READ')&&report.checks.reconnectKeepsLiveText.stop===1;

  await app.evaluate(()=>qa.holdBootstrap());await held(4);
  await app.evaluate(()=>qa.holdDetail());
  await page.getByText('Streaming control',{exact:true}).first().click();await held(5);
  await app.evaluate(()=>qa.finish('FINAL_COMPLETED_REPLY'));
  await until(async()=>(await body()).includes('FINAL_COMPLETED_REPLY')&&await stop()===0,'completion reconciles');
  await app.evaluate(()=>qa.holdNextBootstrap());
  await app.evaluate(()=>qa.release(3));await settled(3);await held(6);
  report.checks.completionSurvivesBootstrap={text:await body(),stop:await stop()};
  report.checks.completionSurvivesBootstrap.passed=report.checks.completionSurvivesBootstrap.text.includes('FINAL_COMPLETED_REPLY')&&report.checks.completionSurvivesBootstrap.stop===0;
  await capture('completed-reply');
  await app.evaluate(()=>qa.release(4));await settled(4);
  report.checks.completionSurvivesDetail={text:await body(),stop:await stop()};
  report.checks.completionSurvivesDetail.passed=report.checks.completionSurvivesDetail.text.includes('FINAL_COMPLETED_REPLY')&&report.checks.completionSurvivesDetail.stop===0;
  await app.evaluate(()=>qa.release(5));await settled(5);

  await app.evaluate(()=>qa.restart('ACTIVE_AGAIN'));
  await until(async()=>await stop()===1,'run starts again');
  await app.evaluate(()=>{qa.missCompletion('RECOVERED_MISSED_COMPLETION');qa.holdBootstrap();});await held(7);
  await app.evaluate(()=>qa.holdDetail());
  await page.getByText('Streaming control',{exact:true}).first().click();await held(8);
  await app.evaluate(()=>qa.release(7));await settled(7);
  assert.equal(await stop(),1,'a detail body alone does not end a run');
  assert.equal((await body()).includes('RECOVERED_MISSED_COMPLETION'),false,'loaded active text remains conservative');
  await app.evaluate(()=>qa.release(6));await settled(6);
  await until(async()=>(await body()).includes('RECOVERED_MISSED_COMPLETION')&&await stop()===0,'fresh snapshot recovers missed completion');
  report.checks.freshReadRecoversMissedCompletion={text:await body(),stop:await stop(),passed:true};
  await capture('fresh-recovery');
  await app.evaluate(()=>qa.holdDetail());
  await page.getByText('Streaming control',{exact:true}).first().click();await held(9);
  await page.getByText('Unicode history',{exact:true}).first().click();
  await until(async()=>(await body()).includes('Before 🛰 orbit CAFÉ after'),'other chat opens');
  await app.evaluate(()=>{qa.renameSilent('Current chat title');qa.refresh();});
  await page.getByText('Current chat title',{exact:true}).first().waitFor();
  await app.evaluate(()=>qa.release(8));await settled(8);
  assert.equal(await page.getByText('Current chat title',{exact:true}).count(),1);
  assert.equal(await page.getByText('Streaming control',{exact:true}).count(),0);
  await page.getByText('Current chat title',{exact:true}).click();
  await until(async()=>(await body()).includes('RECOVERED_MISSED_COMPLETION'),'fresh navigation still loads history');
  report.checks.compactTitleSurvivesOldDetail={passed:true,title:'Current chat title',loadedText:await body()};
  await capture('current-title');
  await page.getByText('Unicode history',{exact:true}).first().click();
  await until(async()=>(await body()).includes('Before 🛰 orbit CAFÉ after'),'other chat before host open');
  await app.evaluate(()=>{qa.holdDetail();qa.open('streaming');});await held(10);
  assert.ok((await body()).includes('Before 🛰 orbit CAFÉ after'),'host-open still waits for its first detail');
  await app.evaluate(()=>qa.release(9));await settled(9);
  await until(async()=>(await body()).includes('RECOVERED_MISSED_COMPLETION'),'host-open loads its requested chat');
  report.checks.hostOpenWaitsForDetails={passed:true,loadedText:await body()};

  const streamRow = page.locator('[data-chat-id="streaming"]');
  const foreground = page.getByText('Unicode history', {exact: true}).first();
  await foreground.click();
  await until(async () => (await body()).includes('Before 🛰 orbit CAFÉ after'),
   'foreground history displayed');
  await app.evaluate(() => qa.restart('Background prefix.'));
  await streamRow.locator('[aria-label="Replying"]').waitFor({state: 'attached'});
  await page.evaluate(() => {
   const keys = Object.keys;
   let reads = 0;
   let delivered = 0;
   Object.keys = value => {
    const result = keys(value);
    // Count shallow comparisons of this fixture's reply after a streamed chunk.
    if (value?.role === 'assistant' && typeof value.content === 'string'
        && value.content.includes(' Reply chunk ')) {
     reads++;
    }
    return result;
   };
   const unsubscribe = window.studio.onEvent(event => {
    if (event.type === 'qa.reply-batch') {
     requestAnimationFrame(() => requestAnimationFrame(() => {
      delivered = event.batch;
     }));
    }
   });
   window.replyProbe = {
    reads: () => reads,
    delivered: () => delivered,
    stop() {
     Object.keys = keys;
     unsubscribe();
     delete window.replyProbe;
    },
   };
  });
  const sendBatch = async batch => {
   await app.evaluate((_electron, number) => qa.replyBatch(number), batch);
   await page.waitForFunction(number => window.replyProbe.delivered() === number, batch);
  };
  const draft = page.getByRole('textbox', {name: 'Message', exact: true});
  await draft.fill('Keep this foreground draft.');
  const reads = () => page.evaluate(() => window.replyProbe.reads());
  const batches = 12;
  const before = await reads();
  let expected = 'Background prefix.';
  for (let batch = 1; batch <= batches; batch++) {
   await sendBatch(batch);
   expected += ` Reply chunk ${batch} 🧭.`;
  }
  const backgroundReads = await reads() - before;
  assert.equal(await draft.inputValue(), 'Keep this foreground draft.');
  assert.equal(await draft.evaluate(input => input === document.activeElement), true);
  assert.match(await body(), /Before 🛰 orbit CAFÉ after/);
  assert.equal(await stop(), 0);

  await streamRow.locator('.chat-open').click();
  const reply = page.locator('.messages .message-content').last();
  await until(async () => await reply.innerText() === expected && await stop() === 1,
   'opening the running chat loads the complete reply to date');
  const foregroundBefore = await reads();
  await sendBatch(batches + 1);
  expected += ` Reply chunk ${batches + 1} 🧭.`;
  assert.equal(await reply.innerText(), expected);
  const foregroundReads = await reads() - foregroundBefore;
  await page.evaluate(() => window.replyProbe.stop());

  await foreground.click();
  await until(async () => (await body()).includes('Before 🛰 orbit CAFÉ after'),
   'foreground history restored');
  assert.equal(await draft.inputValue(), 'Keep this foreground draft.');
  const finished = `${expected} Done.`;
  await app.evaluate((_electron, text) => qa.finishRecovery(text), finished);
  await streamRow.locator('[aria-label="New reply"]').waitFor({state: 'attached'});
  await streamRow.locator('.chat-open').click();
  await until(async () => await reply.innerText() === finished && await stop() === 0,
   'background completion opens with its exact saved reply');
  report.checks.backgroundReplyIsolation = {
   passed: backgroundReads === 0 && foregroundReads > 0,
   batches, backgroundReads, foregroundReads,
   draftPreserved: true, completeReply: true, unreadBadge: true,
  };
  assert.deepEqual(report.errors,[]);
  report.passed=Object.values(report.checks).every(check=>check.passed);
 }catch(error){report.passed=false;report.error=error.stack;if(page)report.failureScreen=await page.locator('body').innerText().catch(()=>null);}
 finally {
  if (app) {
   try {
    await app.evaluate(() => qa.close());
   } catch (error) {
    report.closeError = error.message;
    report.passed = false;
   }
   try {
    await app.close();
    report.closed = true;
   } catch (error) {
    report.appCloseError = error.message;
    report.passed = false;
   }
  }
  await finish(report);
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyChatReadOrder();console.log('QA_REPORT '+JSON.stringify(report));if(!report.passed)process.exitCode=1;
}
