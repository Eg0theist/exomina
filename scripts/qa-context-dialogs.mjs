// Production-built App and preload, isolated hidden Electron, synthetic context operations.
import {_electron as electron} from 'playwright';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {buildQaRenderer, createRenderedQaOutput} from './qa-rendered-output.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));

export async function qualifyContextDialogs({baseline=false,onVisual}={}) {
  const {output, scratch, finish} = await createRenderedQaOutput(
    'exomina-context-dialogs-'
  );
  const report={output,baseline,passed:false,checks:{},errors:[],screens:[],scope:'Production-built App and preload in hidden Electron; synthetic context IPC and temporary profile. No production main, real account, file picker, provider request, installation or screen-reader acceptance.'};
  let app,page;
  const check=(name,value,details)=>{report.checks[name]={passed:!!value,...details};};
  const capture=async name=>{
    const bytes=await page.screenshot({type:'jpeg',quality:55}),file=path.join(output,name+'.jpg');
    await writeFile(file,bytes);
    report.screens.push({name,file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    if(onVisual) {
      // Return a bounded visual through the caller, without reading the temporary
      // screenshot back or making an evidence-directory dependency in this check.
      const base64=await app.evaluate(({nativeImage},base64)=>nativeImage.createFromBuffer(Buffer.from(base64,'base64')).resize({width:960}).toJPEG(65).toString('base64'),bytes.toString('base64'));
      await onVisual({name,base64});
    }
  };
  try {
    const renderer = path.join(scratch, 'renderer');
    const started = performance.now();
    await buildQaRenderer(root, renderer);
    report.build = {
      productionRenderer: true,
      elapsedMs: performance.now() - started,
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
 const{contextDialogsBackend}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-context-dialogs-backend.mjs')).href)});
 let win;
 globalThis.qa=await contextDialogsBackend({
   profile: ${JSON.stringify(path.join(scratch,'data'))},
   emit: event => win?.webContents.send('studio:event',event),
 });
 session.defaultSession.webRequest.onBeforeRequest((request,done)=>done({cancel:/^https?:/.test(request.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
 win=new BrowserWindow({show:false,width:1360,height:900,webPreferences:{preload:${JSON.stringify(path.join(root,'desktop/preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 ipcMain.handle('studio:invoke',(event,method,payload)=>{if(event.sender!==win.webContents||event.senderFrame?.parent!==null)throw Error('Unexpected fixture sender');return qa.invoke(method,payload);});
 await win.loadFile(${JSON.stringify(path.join(renderer,'index.html'))});
}).catch(error=>{console.error(error);app.exit(1);});`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    for(const key of Object.keys(env))if(/token|secret|password|api_?key|credential|authorization/i.test(key))delete env[key];
    app=await electron.launch({args:[launcher],cwd:root,env,timeout:20000});
    page=await app.firstWindow();page.setDefaultTimeout(6000);
    page.on('pageerror',error=>report.errors.push(error.message));
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    await page.evaluate(()=>localStorage.setItem('exomina.interfaceView','advanced'));
    await page.reload();
    await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();
    const dataPage=async()=>{
      await page.keyboard.press('Control+,');
      const search=page.getByRole('searchbox',{name:'Search settings',exact:true});
      await search.fill('Export & transfer');await search.press('Enter');
      await page.locator('#settings-data').waitFor();
    };
    const memoryPage=async()=>{
      await page.keyboard.press('Control+,');
      const search=page.getByRole('searchbox',{name:'Search settings',exact:true});
      await search.fill('Memory & privacy');await search.press('Enter');
      await page.getByRole('button',{name:'View saved memories',exact:true}).click();
      await page.getByRole('heading',{name:'Memory',exact:true}).waitFor();
    };
    const dialogs=[
      {id:'export',title:'Export your data',open:async()=>{await dataPage();return page.getByRole('button',{name:'Export data',exact:true});},close:'Close export'},
      {id:'transfer',title:'Move your saved context',open:async()=>{await dataPage();return page.getByRole('button',{name:'Move context to another device',exact:true});},close:'Close transfer'},
      {id:'preview',title:'Saved memory context',open:async()=>{await memoryPage();return page.getByRole('button',{name:'View context',exact:true});},close:'Done'},
      {id:'add',title:'Add a memory',open:async()=>{await memoryPage();return page.getByRole('button',{name:'Add a memory',exact:true});},close:'Cancel'}
    ];
    const cycle=async(dialog,key)=>{
      const observations=[];
      for(let index=0;index<12;index++){
        await page.keyboard.press(key);
        observations.push(await dialog.evaluate(node=>({inside:node.contains(document.activeElement),active:document.activeElement?.getAttribute('aria-label')||document.activeElement?.id||document.activeElement?.textContent?.trim().slice(0,60)})));
      }
      return observations;
    };
    for(const size of [{name:'wide',width:1360,height:900},{name:'compact',width:960,height:680}]){
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(size.width,size.height),size);
      for(const item of dialogs) {
        const trigger=await item.open();await trigger.click();
        const dialog=page.getByRole('dialog',{name:item.title,exact:true});await dialog.waitFor();
        const prefix=size.name+'-'+item.id;
        check(prefix+'-initial-focus',await dialog.evaluate(node=>node.contains(document.activeElement)));
        const forward=await cycle(dialog,'Tab'),reverse=await cycle(dialog,'Shift+Tab');
        check(prefix+'-tab-contained',[...forward,...reverse].every(item=>item.inside),{forward,reverse});
        // Focus inside before testing window-level shortcuts, independently of a Tab failure.
        await dialog.getByRole('button',{name:item.close,exact:true}).focus();
        await page.keyboard.press('Control+,');
        const remained=await dialog.count()>0&&await dialog.isVisible();
        check(prefix+'-settings-shortcut-contained',remained);
        if(!remained) { await capture(prefix+'-shortcut-left-dialog');continue; }
        await page.keyboard.press('Control+b');await page.keyboard.press('Control+f');await page.keyboard.press('Control+k');await page.keyboard.press('Control+Shift+h');
        await page.keyboard.press('Control+n');
        check(prefix+'-new-chat-contained',await dialog.count()>0&&await dialog.isVisible());
        if(!await dialog.count()){await capture(prefix+'-new-chat-left-dialog');continue;}
        // The page is unchanged only if its context heading/panel still exists.
        check(prefix+'-background-preserved',await page.locator(item.id==='add'||item.id==='preview'?'.memory-page':'#settings-data').count()>0);
        const bounds=await dialog.boundingBox();
        check(prefix+'-layout',bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=size.width+1&&bounds.y+bounds.height<=size.height+1,{bounds});
        // The background action is inert. Add-memory also permits an idle
        // backdrop press to dismiss, so require no click-through and reopen it.
        const background=page.getByRole('button',{name:'Exomina home',exact:true}),backgroundBounds=await background.boundingBox();
        if(backgroundBounds){
          await page.mouse.click(backgroundBounds.x+backgroundBounds.width/2,backgroundBounds.y+backgroundBounds.height/2);
          const backgroundPreserved=await page.locator(item.id==='add'||item.id==='preview'?'.memory-page':'#settings-data').count()>0;
          if(item.id==='add') {
            await dialog.waitFor({state:'detached'});
            check(prefix+'-pointer-contained',backgroundPreserved,{allowedBackdropDismissal:true});
            check(prefix+'-backdrop-focus-return',await trigger.evaluate(node=>node===document.activeElement));
            await trigger.click();await dialog.waitFor();
          }else check(prefix+'-pointer-contained',await dialog.isVisible()&&backgroundPreserved,{allowedBackdropDismissal:false});
        }else check(prefix+'-pointer-contained',false,{reason:'Background control unavailable'});
        await capture(prefix);
        await dialog.getByRole('button',{name:item.close,exact:true}).click();
        check(prefix+'-focus-return',await trigger.count()>0&&await trigger.evaluate(node=>node===document.activeElement));
        if(!await trigger.count()){await page.reload();await page.getByRole('button',{name:'Exomina home',exact:true}).waitFor();continue;}
        await trigger.click();await dialog.waitFor();await page.keyboard.press('Escape');
        check(prefix+'-escape',await dialog.count()===0);
        // Baseline custom dialogs may not close on Escape; explicitly close before the next flow.
        if(await dialog.count())await dialog.getByRole('button',{name:item.close,exact:true}).click();
      }
    }
    if(!baseline) {
      await dataPage();await page.getByRole('button',{name:'Export data',exact:true}).click();
      let dialog=page.getByRole('dialog',{name:'Export your data',exact:true});
      await dialog.getByLabel('Include',{exact:true}).selectOption('memory');
      await dialog.getByLabel('Format',{exact:true}).selectOption('markdown');
      await app.evaluate(()=>qa.setMode('hold'));
      await dialog.getByRole('button',{name:'Export',exact:true}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(node=>node.getAttribute('aria-label')==='Close export'&&node.disabled));
      // Disabling the submitter can leave focus on the document body.
      // Exercise the window shortcut in that state, outside the dialog's key handler.
      await page.evaluate(()=>document.activeElement?.blur());
      await page.keyboard.press('Escape');await page.keyboard.press('Control+n');
      check('pending-export-stays-open',await dialog.isVisible()&&await dialog.getByRole('button',{name:'Close export',exact:true}).isDisabled());
      await app.evaluate(()=>qa.release(true));
      await dialog.getByRole('alert').filter({hasText:'Synthetic context operation failed'}).waitFor({timeout:15000});
      check('export-failure-preserves-selections',await dialog.getByLabel('Include',{exact:true}).inputValue()==='memory'&&await dialog.getByLabel('Format',{exact:true}).inputValue()==='markdown');
      await app.evaluate(()=>qa.setMode('success'));
      await dialog.getByRole('button',{name:'Export',exact:true}).click();
      await dialog.getByRole('button',{name:'Close export',exact:true}).waitFor({state:'visible'});
      const exports=await app.evaluate(()=>qa.calls.filter(call=>call.method==='data.export'));
      check('explicit-export-retry-exact',exports.length===2&&exports.every(call=>JSON.stringify(call.payload)===JSON.stringify({scope:'memory',format:'markdown'})),{calls:exports});
      await capture('export-retry');await dialog.getByRole('button',{name:'Close export',exact:true}).click();

      await page.getByRole('button',{name:'Move context to another device',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'Move your saved context',exact:true});
      await app.evaluate(()=>qa.setMode('hold'));
      await dialog.getByRole('button',{name:'Choose export to import',exact:true}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(node=>node.textContent==='Close transfer'&&node.disabled));
      await page.keyboard.press('Escape');await page.keyboard.press('Control+,');
      check('pending-transfer-stays-open',await dialog.isVisible());
      await app.evaluate(()=>qa.release(true));
      await dialog.getByRole('alert').waitFor();
      await app.evaluate(()=>qa.setMode('success'));
      await dialog.getByRole('button',{name:'Choose export to import',exact:true}).click();
      await dialog.getByRole('heading',{name:'Review before importing',exact:true}).waitFor();
      check('transfer-explicit-preview-no-commit',await app.evaluate(()=>qa.calls.filter(call=>call.method==='data.transferPreview').length===2&&!qa.calls.some(call=>call.method==='archive.commit')));
      await capture('transfer-review');await dialog.getByRole('button',{name:'Close transfer',exact:true}).click();

      await memoryPage();await page.getByRole('button',{name:'View context',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'Saved memory context',exact:true});
      await app.evaluate(()=>qa.setEarlierMode('fail'));
      await dialog.getByRole('button',{name:'Load earlier context',exact:true}).click();await dialog.getByRole('alert').waitFor();
      check('context-failure-preserves-first-page',(await dialog.innerText()).includes('SYNTHETIC_CONTEXT_FIRST'));
      await app.evaluate(()=>qa.setEarlierMode('success'));
      await dialog.getByRole('button',{name:'Load earlier context',exact:true}).click();
      await dialog.getByText(/All context pages loaded/).waitFor();
      check('context-explicit-retry-retains-pages',(await dialog.innerText()).includes('SYNTHETIC_CONTEXT_EARLIER')&&(await dialog.innerText()).includes('SYNTHETIC_CONTEXT_FIRST'));
      await dialog.getByLabel('Saved memory context text',{exact:true}).focus();await page.keyboard.press('Control+a');
      check('context-select-all-confined',await page.evaluate(()=>{const selected=window.getSelection(),preview=document.querySelector('.context-preview');return preview.contains(selected.anchorNode)&&preview.contains(selected.focusNode)&&selected.toString().includes('SYNTHETIC_CONTEXT_EARLIER');}));
      await capture('context-pages');await dialog.getByRole('button',{name:'Done',exact:true}).click();

      await page.getByRole('button',{name:'Add a memory',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'Add a memory',exact:true});
      const draft='Synthetic draft café 🌙';
      await dialog.getByLabel('What should be saved?',{exact:true}).fill(draft);
      await page.keyboard.press('Control+n');await page.keyboard.press('Control+,');await page.keyboard.press('Control+f');await page.keyboard.press('Control+k');
      check('memory-draft-and-page-preserved',await dialog.getByLabel('What should be saved?',{exact:true}).inputValue()===draft&&await page.locator('.memory-page').count()===1);
      await capture('memory-draft');
      await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
      await page.getByRole('button',{name:'Add a memory',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'Add a memory',exact:true});
      check('memory-dismiss-reopen-retains-draft',await dialog.getByLabel('What should be saved?',{exact:true}).inputValue()===draft);
      // Padding is inside the dialog, and must not count as a backdrop click.
      const memoryBounds=await dialog.boundingBox();
      await page.mouse.click(memoryBounds.x+5,memoryBounds.y+5);
      check('memory-padding-does-not-dismiss',await dialog.isVisible());
      await page.mouse.move(memoryBounds.x+5,memoryBounds.y+5);await page.mouse.down();await page.mouse.move(2,2);await page.mouse.up();
      check('memory-content-drag-does-not-dismiss',await dialog.isVisible());
      await page.mouse.click(2,2);await dialog.waitFor({state:'detached'});
      await page.getByRole('button',{name:'Add a memory',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'Add a memory',exact:true});
      check('memory-backdrop-retains-draft',await dialog.getByLabel('What should be saved?',{exact:true}).inputValue()===draft);
      await dialog.getByRole('button',{name:'Save memory',exact:true}).click();
      await dialog.waitFor({state:'detached'});
      const memories=await app.evaluate(()=>qa.calls.filter(call=>call.method==='memory.add'));
      check('memory-submit-exact',memories.length===1&&memories[0].payload.text===draft,{calls:memories});

      const openMeter = async () => {
        await page.getByRole('button', {name: 'Exomina home', exact: true}).click();
        await page.locator('[data-chat-id="content-hit"] .chat-open').click();
        await page.getByText('Before 🛰 orbit CAFÉ after', {exact: true}).waitFor();
        await page.getByRole('button', {name: /^Chat context and options\./}).click();
      };
      await openMeter();
      const meter = page.locator('.context-meter-embedded');
      const rows = meter.locator('.context-meter-row');
      const readRows = () => rows.evaluateAll(items => items.map(row =>
        [...row.querySelectorAll(':scope > span')].map(cell => cell.textContent),
      ));
      const trimmed = await app.evaluate(() => qa.publishContextAttempt());
      const memory = rows.filter({hasText: 'Memory & notes'});
      await memory.waitFor();
      const measured = Object.fromEntries(await readRows());
      check('context-meter-retained', trimmed.breakdown.memoryBytes < 1024
        && measured['Memory & notes'] === trimmed.breakdown.memoryBytes + ' B'
        && measured['Chat history'] === trimmed.breakdown.chatBytes + ' B'
        && measured.Attachments === trimmed.breakdown.attachmentsBytes + ' B'
        && !measured['Unclassified prompt context'], {rows: measured});
      await capture('context-meter-retained');
      const cut = await app.evaluate(() => qa.publishContextAttempt(true));
      const unclassified = rows.filter({hasText: 'Unclassified prompt context'});
      await unclassified.waitFor();
      const guarded = Object.fromEntries(await readRows());
      const formatted = Math.round(cut.promptBytes / 1024) + ' KB';
      check('context-meter-final-cut', await rows.count() === 1
        && guarded['Unclassified prompt context'] === formatted
        && cut.breakdown.unclassifiedBytes === cut.promptBytes
        && await meter.getByTitle('100% of provider prompt budget').count() === 1,
      {rows: guarded});
      await capture('context-meter-final-cut');
      await page.reload();
      await openMeter();
      await unclassified.waitFor();
      check('context-meter-reopens', JSON.stringify(await readRows())
        === JSON.stringify(Object.entries(guarded)));
    }
    check('no-page-errors',report.errors.length===0,{errors:report.errors});
    check('no-live-dispatch',!await app.evaluate(()=>qa.calls.some(call=>call.method==='chat.send')));
    report.passed=Object.values(report.checks).every(value=>value.passed);
  } catch(error) {report.failure=error.stack;}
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
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const report=await qualifyContextDialogs({baseline:process.argv.includes('--baseline')});
 console.log('QA_REPORT '+JSON.stringify(report));if(!report.baseline&&!report.passed)process.exitCode=1;
}
