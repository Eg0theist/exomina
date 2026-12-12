// Production-built App/preload, production parser and Store; synthetic IPC only.
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const cases=[
 {id:'literal-inline',text:'Use <next-prompt> as a literal tag. Keep this explanation.',visible:'Keep this explanation.'},
 {id:'literal-fence',text:'Example:\n```xml\n<next-prompt>Show the report</next-prompt>\n```\nKeep this explanation.',visible:'<next-prompt>Show the report</next-prompt>'},
 {id:'literal-suffix',text:'Before.\n<next-prompt>Show the report</next-prompt>\nKeep this explanation.',visible:'Keep this explanation.'},
 {id:'incomplete-history',text:'An interrupted reply.\n<next-pro',visible:'<next-pro'},
];
const userText='Literal user marker <next-prompt>must remain</next-prompt>';
export async function qualifyNextPromptText({onVisual}={}) {
 const {output, scratch, finish} = await createRenderedQaOutput(
  'exomina-next-prompt-text-'
 );
 const renderer = path.join(scratch, 'renderer');
 const profile = path.join(scratch, 'profile');
 const data = path.join(scratch, 'data');
 const report={output,passed:false,scope:'Production-built App and preload, production next-prompt parser and Store. Synthetic IPC; no production main, provider request, personal profile or network.',checks:{},observations:[],errors:[]};
 let app,page;
 try {
  await build({
   root, configLoader: 'native', logLevel: 'error',
   cacheDir: path.join(scratch, 'vite-cache'),
   build: {outDir: renderer, emptyOutDir: false},
  });
  report.build=true;
  await mkdir(profile);
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
app.setPath('sessionData',${JSON.stringify(profile)});
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
 let win;const{waitingBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-waiting-backend.mjs')).href)});
 const{extractNextPrompt}=await import(${JSON.stringify(pathToFileURL(path.join(root,'desktop/next-prompt.mjs')).href)});
 const base=await waitingBackend({
  profile:${JSON.stringify(data)}, emit:event=>win?.webContents.send('studio:event',event),
 });
 const fixtures=${JSON.stringify([...cases,{id:'stream-control',text:''},{id:'stream-literal',text:''},{id:'stream-diverge',text:''}])};
 Object.assign(base.store.state.settings,{interfaceView:'advanced',promptSuggestions:true,sounds:{enabled:false}});
 base.store.state.conversations=fixtures.map(item=>({id:item.id,title:item.id,provider:'codex',updatedAt:new Date().toISOString(),messages:[{id:item.id+'-user',role:'user',content:${JSON.stringify(userText)}},{id:item.id+'-answer',role:'assistant',provider:'codex',content:item.text}]}));
 const split=extractNextPrompt(${JSON.stringify("Answer.\n<next-prompt>Literal earlier record</next-prompt>\n<next-prompt>Show the report</next-prompt>")});
 base.store.state.conversations.push({id:'already-extracted',title:'already-extracted',provider:'codex',messages:[{id:'already-user',role:'user',content:'Inspect the saved answer.'},{id:'already-answer',role:'assistant',provider:'codex',content:split.text,nextPrompt:split.suggestion}]});
 await base.store.save();
 globalThis.qa={base,
  read:id=>base.store.conversation(id).messages.at(-1),
  start(id){const chat=base.store.conversation(id);base.active.set(id,{});base.emit({type:'chat.started',conversationId:id,provider:'codex',messageId:chat.messages.at(-1).id,text:chat.messages[0].content});},
  delta(id,text){this.read(id).content+=text;base.emit({type:'chat.delta',conversationId:id,text});},
  async finish(id,error=false){const message=this.read(id),result=extractNextPrompt(message.content);message.content=result.text;if(result.suggestion)message.nextPrompt=result.suggestion;else delete message.nextPrompt;base.active.delete(id);await base.store.save();base.emit({type:error?'chat.error':'chat.complete',conversationId:id,silent:true,error:error?'Stopped.':undefined});},
  async reopen(id){
   const {Store} = await import(
    ${JSON.stringify(pathToFileURL(path.join(root, 'desktop/store.mjs')).href)}
   );
   await base.store.queue;
   const store = new Store(${JSON.stringify(data)}, {journal:true});
   await store.init();
   return store.conversation(id).messages.at(-1);
  }
 };
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:/^https?:/.test(details.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 win=new BrowserWindow({show:false,width:1100,height:850,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');if(method==='chat.send')throw Error('Provider dispatch forbidden in fixture');return base.invoke(null,method,payload);});
 await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});page=await app.firstWindow();page.setDefaultTimeout(7000);
  page.on('pageerror',error=>report.errors.push(error.message));
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  const open=async id=>{await page.locator('[data-chat-id="'+id+'"] .chat-open').click();await page.locator('.message.user .message-content').waitFor();};
  const body=()=>page.locator('.message.assistant .message-content').last();
  const visual=async label=>{if(onVisual){await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));const bytes=await page.screenshot({type:'jpeg',quality:60});const base64=await app.evaluate(({nativeImage},base64)=>nativeImage.createFromBuffer(Buffer.from(base64,'base64')).resize({width:800}).toJPEG(65).toString('base64'),bytes.toString('base64'));await onVisual({label,base64});}};
  for(const item of cases){
   await open(item.id);
   // A chat-specific text fragment proves the selected reply has rendered.
   await body().filter({hasText:item.text.split('\n')[0].split('<')[0].trim()}).waitFor();
   const before=await body().innerText();
   report.checks[item.id+'-display']=before.includes(item.visible);
   if(item.id==='literal-inline')report.checks.userTextUnchanged=(await page.locator('.message.user .message-content').innerText())===userText;
   await app.evaluate((_electron,id)=>qa.finish(id),item.id);
   // Completion triggers fresh Store-backed conversations.get; navigate away/back to await settled readback.
   await open('stream-control');await open(item.id);
   const stored=await app.evaluate((_electron,id)=>qa.reopen(id),item.id),after=await body().innerText();
   report.checks[item.id+'-saved']=stored.content===item.text&&!stored.nextPrompt&&after.includes(item.visible);
   report.observations.push({id:item.id,before,after,stored});
   if(item.id==='literal-fence')await visual('literal-code');
  }
  await open('already-extracted');
  await body().filter({hasText:'Answer.'}).waitFor();
  report.checks.completedReplyNotParsedTwice=(await body().innerText()).includes('<next-prompt>Literal earlier record</next-prompt>');
  await open('stream-literal');
  await app.evaluate(()=>{qa.start('stream-literal');qa.delta('stream-literal','Example:\n```xml\n<next-prompt>Show the report</next-prompt>');});
  await page.locator('.message.assistant.is-streaming').waitFor();
  await body().locator('code').filter({hasText:'<next-prompt>Show the report</next-prompt>'}).waitFor();
  report.checks.literalCodeVisibleDuringStream=true;
  await app.evaluate(()=>qa.delta('stream-literal','\n```\nKeep this explanation.'));
  await body().filter({hasText:'Keep this explanation.'}).waitFor();
  await app.evaluate(()=>qa.finish('stream-literal'));
  await page.locator('.message.assistant:not(.is-streaming)').waitFor();
  report.checks.streamedCodeSavedIntact=(await app.evaluate(()=>qa.reopen('stream-literal'))).content==='Example:\n```xml\n<next-prompt>Show the report</next-prompt>\n```\nKeep this explanation.';
  await open('stream-diverge');
  await app.evaluate(()=>{qa.start('stream-diverge');qa.delta('stream-diverge','Answer remains.\n<next-prompt>Show the report</next-prompt>');});
  await page.locator('.message.assistant.is-streaming').waitFor();
  await body().filter({hasText:'Answer remains.'}).waitFor();
  report.checks.completeRecordHiddenWhileStreaming=await body().innerText()==='Answer remains.';
  await app.evaluate(()=>qa.delta('stream-diverge','\nThis is an example, not a suggestion.'));
  await body().filter({hasText:'This is an example, not a suggestion.'}).waitFor();
  report.checks.divergentStreamRestoresLiteral=(await body().innerText()).includes('<next-prompt>Show the report</next-prompt>');
  await app.evaluate(()=>qa.finish('stream-diverge'));
  await page.locator('.message.assistant:not(.is-streaming)').waitFor();
  report.checks.divergentStreamHasNoSuggestion=!(await app.evaluate(()=>qa.reopen('stream-diverge'))).nextPrompt;
  await open('stream-control');
  await app.evaluate(()=>{qa.start('stream-control');qa.delta('stream-control','Answer remains.\n<next-pro');});
  await page.locator('.message.assistant.is-streaming').waitFor();await body().filter({hasText:'Answer remains.'}).waitFor();
  report.checks.streamingPrefixHidden=await body().innerText()==='Answer remains.';
  await app.evaluate(()=>qa.finish('stream-control',true));
  await page.locator('.message.assistant:not(.is-streaming)').waitFor();
  await open('literal-inline');await open('stream-control');
  report.checks.stoppedIncompleteRestored=(await body().innerText()).includes('<next-pro');
  await visual('stopped-incomplete');
  // A new synthetic answer tests normal extraction and insertion without sending.
  await app.evaluate(()=>{qa.read('stream-control').content='';delete qa.read('stream-control').nextPrompt;qa.base.emit({type:'state.changed'});});
  await open('literal-inline');await open('stream-control');
  await app.evaluate(()=>{qa.start('stream-control');qa.delta('stream-control','Answer remains.\n<next-prompt>Show the report</next-prompt>');});
  await page.locator('.message.assistant.is-streaming').waitFor();
  await app.evaluate(()=>qa.finish('stream-control'));
  await page.locator('.next-prompt-use').waitFor();
  const composer=page.getByRole('textbox',{name:'Message',exact:true});
  report.checks.validSuggestionExtracted=(await app.evaluate(()=>qa.reopen('stream-control'))).content==='Answer remains.'&&(await body().innerText())==='Answer remains.';
  await page.locator('.next-prompt-use').click();
  report.checks.suggestionInsertsWithoutSending=await composer.inputValue()==='Show the report'&&!await app.evaluate(()=>qa.base.calls.some(call=>call.method==='chat.send'));
  await visual('suggestion-inserted');
  assert.deepEqual(report.errors,[]);report.passed=Object.values(report.checks).every(Boolean);
 }catch(error){report.error=error.stack;if(page)report.failureScreen=await page.locator('body').innerText().catch(()=>null);}
 finally {
  if (app) {
   try {
    await app.evaluate(() => qa.base.close());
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
 const report=await qualifyNextPromptText();console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
}
