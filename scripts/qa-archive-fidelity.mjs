// Builds the actual renderer; never opens an owner profile or makes provider calls.
import {_electron as electron} from 'playwright';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  buildQaRenderer, closeRenderedQa, createDisposableRenderedQaOutput,
  killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
export async function qualifyArchiveFidelity({visuals=false}={}){
 const {output, finish} = await createDisposableRenderedQaOutput('exomina-archive-fidelity-qa-');
 const dist = path.join(output, 'dist');
 const report={scope:'Production-build App, isolated hidden Electron and synthetic IPC calling real ArchiveStore and file exporter. Production main/dialogs, cloud delivery and installation are unqualified.',output,checks:{},errors:[]};
 let app, child, page, deadline, timedOut = false;
 try{
  const start = performance.now();
  await buildQaRenderer(root, dist);
  report.build={elapsedMs:performance.now()-start,indexSha256:createHash('sha256').update(await readFile(path.join(dist,'index.html'))).digest('hex')};
  const preload=path.join(output,'preload.cjs'),launcher=path.join(output,'launcher.cjs');
  await writeFile(preload,"const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(method,payload)=>ipcRenderer.invoke('qa:invoke',method,payload),onEvent:()=>()=>{}});");
  await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}
const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(output,'profile'))});app.commandLine.appendSwitch('mute-audio');
(async()=>{await app.whenReady();session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:/^https?:/.test(details.url)}));
const{archiveFidelityBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-archive-fidelity-backend.mjs')).href)});
globalThis.qa=await archiveFidelityBackend(${JSON.stringify(path.join(output,'data'))});
ipcMain.handle('qa:invoke',(_event,method,payload)=>qa.invoke(method,payload));
const window=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload:${JSON.stringify(preload)},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
await window.loadFile(${JSON.stringify(path.join(dist,'index.html'))});
})().catch(error=>{console.error(error);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
  app = await electron.launch({args: [launcher], cwd: root, env, timeout: 30000});
  child = app.process();
  deadline = setTimeout(() => {
   timedOut = true;
   killQaProcessTree(child);
  }, 90000);
  page=await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',error=>report.errors.push(error.message));
  await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
  await page.getByRole('combobox',{name:'Interface view',exact:true}).first().selectOption('advanced');
  await page.keyboard.press('Control+,');
  await page.getByRole('navigation',{name:'Settings sections',exact:true}).getByRole('button',{name:'Memory & privacy',exact:true}).click();
  await page.getByRole('button',{name:'View saved memories',exact:true}).click();
  const expected=await app.evaluate(()=>({text:qa.original,title:qa.title,sourceFile:qa.sourceFile,long:qa.long}));
  const search=async(query,title=expected.title)=>{
   const before=await app.evaluate(()=>qa.searches.length);
   await page.getByLabel('Search imported context',{exact:true}).fill(query);
   await page.getByRole('button',{name:'Search archive',exact:true}).click();
   const end=Date.now()+12000;
   while(await app.evaluate(()=>qa.searches.length)===before){assert.ok(Date.now()<end,'archive request reaches the production service');await new Promise(resolve=>setTimeout(resolve,40));}
   await page.locator('.archive-result-count').filter({hasText:'1 record found'}).waitFor();
   await page.waitForFunction(title=>document.querySelector('.archive-result strong')?.textContent===title,title);
   assert.equal(await page.locator('.archive-result').count(),1);
   return page.locator('.archive-result').first();
  };
  for(const fts of [true,false]){
   await app.evaluate((_electron,value)=>{qa.archive.fts=value;},fts);
   const result=await search('SUFFIXNEEDLE');
   assert.equal(await result.locator('strong').textContent(),expected.title);
   assert.equal(await result.locator('p').textContent(),expected.text);
   await result.click();const dialog=page.getByRole('dialog');
   assert.equal(await dialog.locator('.archive-record-text').textContent(),expected.text);
   assert.ok((await dialog.locator('.archive-record-source').textContent()).includes(expected.sourceFile));
   assert.equal(await dialog.getByRole('button',{name:'Load more',exact:true}).count(),0);
   report.checks[fts?'ftsSuffix':'fallbackSuffix']={exactPreview:true,exactRecord:true,exactTitle:true,exactSource:true,utf16Characters:expected.text.length};
   if(visuals&&fts){
    await dialog.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const capture=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:960}).toJPEG(45).toString('base64'));
    console.log('QA_VISUAL '+capture);
   }
   await dialog.getByRole('button',{name:'Done',exact:true}).click();
  }
  await app.evaluate(()=>{qa.archive.fts=true;});
  const far=await search('FARNEEDLE','Long source');
  const preview=await far.locator('p').textContent();
  assert.equal(preview,Array.from(expected.long).slice(0,260).join(''));assert.ok(!preview.includes('FARNEEDLE'));
  await far.click();const dialog=page.getByRole('dialog');
  await dialog.locator('.archive-record-text').waitFor();
  await dialog.getByRole('button',{name:'Load more',exact:true}).click();
  await dialog.getByRole('button',{name:'Load more',exact:true}).waitFor({state:'detached'});
  assert.ok((await dialog.locator('.archive-record-text').textContent())===expected.long,'exact paged archive text');
  report.checks.farMatch={leadingPreviewCodepoints:Array.from(preview).length,exactPagedRecord:true,utf16Characters:expected.long.length};
  await dialog.getByRole('button',{name:'Done',exact:true}).click();
  await page.keyboard.press('Control+,');
  await page.getByRole('navigation',{name:'Settings sections',exact:true}).getByRole('button',{name:'Export & transfer',exact:true}).click();
  for(const format of ['json','markdown']){
   await page.getByRole('button',{name:'Export data',exact:true}).click();
   const form=page.getByRole('dialog',{name:'Export your data',exact:true});
   await form.getByLabel('Include',{exact:true}).selectOption('all');await form.getByLabel('Format',{exact:true}).selectOption(format);
   await form.getByRole('button',{name:'Export',exact:true}).click();await form.waitFor({state:'detached'});
   const saved=await app.evaluate(()=>qa.exports.at(-1));
   const text=await readFile(saved.target,'utf8');
   if(format==='json'){
    const documents=JSON.parse(text).documents,record=documents.find(doc=>doc.title===expected.title);
    assert.equal(record.text,expected.text);assert.equal(record.sourceFile,expected.sourceFile);assert.equal(record.sources[0].sourceFile,expected.sourceFile);
    assert.equal(documents.find(doc=>doc.title==='Long source').text,expected.long);
   }else{assert.ok(text.includes(expected.text));assert.ok(text.includes(expected.long));}
   report.checks[format+'FileExport']={viaRenderedControl:true,exactBodies:true,bytes:Buffer.byteLength(text),...(format==='json'?{exactProvenance:true}:{})};
  }
  report.windows=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(window=>({visible:window.isVisible()})));
  report.searches=await app.evaluate(()=>qa.searches);
  assert.ok(report.searches.some(value=>value.query==='SUFFIXNEEDLE'&&value.fts===true&&value.total===1));
  assert.ok(report.searches.some(value=>value.query==='SUFFIXNEEDLE'&&value.fts===false&&value.total===1));
  assert.ok(report.windows.every(window=>!window.visible));assert.deepEqual(report.errors,[]);report.passed=true;
 }catch(error){report.passed=false;report.error=error.stack;if(page)report.view=(await page.locator('body').innerText().catch(()=>'' )).slice(-3000);}
 finally{
  if (app) {
   await closeRenderedQa(app, child, report);
  }
  clearTimeout(deadline);
  report.timedOut = timedOut;
  if (timedOut) {
   report.passed = false;
  }
  await finish(report);
  console.log(JSON.stringify(report));
 }
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const report=await qualifyArchiveFidelity({visuals:process.argv.includes('--visuals')});if(!report.passed)process.exitCode=1;
}
