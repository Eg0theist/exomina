// Synthetic journeys through the production App, preload and Feature bridge.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {draftPageTitle,draftPanelTitle,previewTitle} from './qa-feature-draft-backend.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const origin = {a:'content-hit',b:'title-hit'};
const titles = {a:'Unicode history',b:'ORBIT title',fresh:'New chat',temporary:'Temporary chat'};
const drafts = {a:'A keeps this paragraph',b:'B keeps a separate paragraph',fresh:'Fresh draft stays here'};
const revised = 'A typed this while waiting';
const handoff = 'Summary from the worksheet\nSecond line: café';
const protectedText = 'Temporary scratch text';
const expectedHold = /^Held: The chat changed before the draft could be added\. Try again in the intended chat\.$/;
const append = (base,text=handoff) => base+'\n\n'+text;
const cases = [
  ['same-chat',{ack:'Added',values:{a:append(drafts.a)},focus:'composer'}],
  ['edit-while-waiting',{ack:'Added',values:{a:append(revised)},focus:'composer'}],
  ['saved-chat-switch',{ack:expectedHold,focus:'preserved',retry:true}],
  ['saved-to-new',{ack:expectedHold,focus:'preserved'}],
  ['new-to-saved',{ack:expectedHold,focus:'preserved'}],
  ['return-to-origin',{ack:expectedHold,focus:'preserved'}],
  ['fresh-new-chat-visit',{ack:expectedHold,focus:'preserved'}],
  ['close-panel',{ack:'Retired',focus:'preserved'}],
  ['temporary-chat',{ack:'Retired',focus:'preserved'}],
  ['page-completion',{ack:'Retired',values:{a:append(drafts.a)},focus:'composer'}],
  ['leave-feature-page',{ack:'Retired',focus:'preserved'}],
  ['empty-request',{ack:/^Held: .*Insert between 1 and 20,000 characters/,focus:'preserved'}],
  ['preview',{ack:'Sample applied',focus:'preserved'}],
];
export const featureDraftJourneys = Object.freeze(cases.map(([name])=>name));

const moduleUrl = relative => pathToFileURL(join(root,relative)).href;
const timer = () => Math.round(performance.now());
const present = (actual,expected) => expected instanceof RegExp ? expected.test(actual) : actual===expected;

async function deadline(work,ms,label) {
  let timeout;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{
      timeout = setTimeout(()=>reject(Error(label+' timed out')),ms);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

async function until(observe,accept,label) {
  const deadline = Date.now()+6000;
  while (Date.now()<deadline) {
    const value = await observe();
    if (accept(value)) return value;
    await delay(20);
  }
  throw Error('Timed out waiting for '+label);
}

function fixtureLauncher({output,renderer,width,height}) {
  const paths = {
    root,output,renderer,width,height,preload:join(root,'desktop','preload.cjs'),
    backend:moduleUrl('scripts/qa-feature-draft-backend.mjs'),
    transport:moduleUrl('scripts/qa-feature-transport.mjs'),
  };
  return `const {app,BrowserWindow,session,protocol,ipcMain}=require('electron');
const path=require('node:path');
const paths=${JSON.stringify(paths)};
protocol.registerSchemesAsPrivileged([{scheme:'exomina-feature',privileges:{standard:true,secure:true}}]);
app.setPath('userData',path.join(paths.output,'profile'));
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async()=>{
  const {featureDraftBackend}=await import(paths.backend);
  const {installFeatureQaTransport}=await import(paths.transport);
  const win=new BrowserWindow({show:false,useContentSize:true,width:paths.width,height:paths.height,
    webPreferences:{preload:paths.preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  const backend=await featureDraftBackend({output:paths.output,emit:event=>win.webContents.send('studio:event',event)});
  const requests=[];
  const record=details=>{if(/^https?:/i.test(details.url))requests.push(details.url);};
  const current=session.defaultSession;
  current.webRequest.onCompleted(record);
  current.webRequest.onErrorOccurred(record);
  current.setPermissionRequestHandler((_web,_permission,done)=>done(false));
  current.protocol.handle('exomina-feature',request=>backend.serve(request));
  await installFeatureQaTransport({window:win,rendererFile:paths.renderer,root:paths.root,session:current,ipcMain,invoke:backend.invoke});
  globalThis.fixture={backend,requests,win};
  await win.loadFile(paths.renderer);
}).catch(error=>{console.error(error);app.exit(1);});`;
}

async function replayCell({output,renderer,width,height,journey,visuals,trace}) {
  const [name,expect] = journey;
  await mkdir(output);
  await mkdir(join(output,'profile'));
  const launcher = join(output,'launch.cjs');
  await writeFile(launcher,fixtureLauncher({output,renderer,width,height}));
  const env = {...process.env,TEMP:output,TMP:output,TMPDIR:output};
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of Object.keys(env)) if (/token|secret|password|api_?key|credential|authorization/i.test(key)) delete env[key];

  const report = {width,height,journey:name,errors:[],checks:{},process:{}};
  const start = timer();
  const step = label => {
    report.lastPhase = label;
    if (trace) console.log('QA_PHASE '+width+' '+name+' '+(timer()-start)+'ms '+label);
  };
  let app,launcherProcess,exit,writerPid,page;
  try {
    step('launch');
    app = await electron.launch({args:[launcher],cwd:root,env,timeout:25000});
    launcherProcess = app.process();
    exit = launcherProcess.exitCode!==null || launcherProcess.signalCode!==null
      ? Promise.resolve() : new Promise(resolve=>launcherProcess.once('exit',resolve));
    launcherProcess.stderr?.on('data',chunk=>{report.stderr=((report.stderr||'')+chunk).slice(-3000);});
    const main = (fn,arg,label) => deadline(app.evaluate(fn,arg),6500,label);
    writerPid = await main(()=>process.pid,undefined,'Fixture writer PID');
    step('window');
    page = await app.firstWindow({timeout:12000});
    page.setDefaultTimeout(6500);
    await page.setViewportSize({width,height});
    page.on('pageerror',problem=>report.errors.push(problem.message));
    const fromBackend = (method,...args) => main((_electron,{method,args})=>fixture.backend[method](...args),{method,args},'Backend '+method);
    const composer = page.getByRole('textbox',{name:'Message',exact:true});
    const panelMenu = page.getByRole('button',{name:'Feature panels',exact:true});
    const closePanel = page.getByRole('button',{name:'Close panel',exact:true});
    const topbarTitle = page.locator('.topbar-heading');
    const openNav = page.getByRole('button',{name:'Open navigation',exact:true});
    const mainNav = page.getByRole('navigation',{name:'Main navigation',exact:true});
    const dockSelector = '.feature-dock iframe.feature-frame';
    const pageSelector = '.feature-page iframe.feature-frame';
    // Hidden windows throttle the animation frames Playwright uses to check
    // pointer stability. Exercise the rendered controls through their click handlers.
    const activate = async control => {
      await control.waitFor({state:'visible'});
      await control.evaluate(button=>{
        if (button.disabled) throw Error('Cannot activate a disabled control');
        button.click();
      });
    };
    const paint = () => deadline(page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0))),5500,'Renderer turn');
    const status = selector => page.frameLocator(selector).locator('#draft-status');
    const token = selector => page.locator(selector).getAttribute('src');
    const seenTitle = title => topbarTitle.filter({hasText:new RegExp('^'+title+'$')}).waitFor({state:'attached'});
    const observe = () => deadline(page.evaluate(()=>{
      const input = document.querySelector('textarea[aria-label="Message"]');
      const focus = document.activeElement;
      return {
        title:document.querySelector('.topbar-heading')?.textContent,
        text:input?.value ?? null,
        focus:focus===input?'composer':focus?.getAttribute('aria-label')||focus?.tagName,
        selection:input?[input.selectionStart,input.selectionEnd,input.selectionDirection]:null,
      };
    }),5500,'Composer readback');
    const open = async target => {
      if (await deadline(openNav.isVisible(),5500,'Compact navigation visibility')) await deadline(activate(openNav),7500,'Open compact navigation');
      const destination = target==='fresh' ? page.locator('.new-chat-button')
        : target==='temporary' ? page.getByRole('button',{name:'Start temporary chat',exact:true})
        : page.locator('[data-chat-id="'+origin[target]+'"] .chat-open');
      await deadline(activate(destination),7500,'Open '+target);
      await deadline(seenTitle(titles[target]),7500,'Title for '+target);
      await paint();
    };
    const openPage = async () => {
      if (await openNav.isVisible()) await activate(openNav);
      await activate(mainNav.getByRole('button',{name:draftPageTitle,exact:true}));
      await seenTitle(draftPageTitle);
    };
    const openPanel = async (title=draftPanelTitle) => {
      await activate(panelMenu);
      await activate(page.getByRole('menuitemradio',{name:title,exact:true}));
    };
    const ready = selector => page.frameLocator(selector).locator('#draft-add:enabled').waitFor();
    const request = async (selector,{hold=true,text=handoff}={}) => {
      await ready(selector);
      step('draft-ready');
      if (hold) await fromBackend('arm');
      const box = page.frameLocator(selector);
      const entry = box.getByRole('textbox',{name:'Worksheet text'});
      await entry.fill(text);
      assert.equal(await entry.inputValue(),text);
      await activate(box.getByRole('button',{name:'Add to message',exact:true}));
      step('draft-activated');
      await status(selector).filter({hasText:/^(Waiting|Added|Held:|Sample applied)/}).waitFor();
      if (hold) await until(()=>fromBackend('held'),value=>value?.text===text && value.preview===false,'authorized draft reply');
      step('draft-host-observed');
    };
    const release = async () => {
      await fromBackend('release');
      await until(()=>fromBackend('finished'),Boolean,'bridge release');
    };
    const reply = async selector => {
      await status(selector).filter({hasText:/^(Added|Held:|Sample applied)/}).waitFor();
      return status(selector).textContent();
    };
    const retired = async (selector,source) => {
      await page.locator(selector).waitFor({state:'detached'});
      await until(()=>fromBackend('mounted',source),value=>value===false,'old Feature mount cleanup');
    };
    const seed = async () => {
      for (const key of ['fresh','b','a']) {
        await open(key);
        await composer.fill(drafts[key]);
      }
      if (await closePanel.isVisible()) await activate(closePanel);
    };
    const readDrafts = async () => {
      const values = {};
      for (const key of ['a','b','fresh']) {
        step('read-draft-'+key);
        await open(key);
        values[key] = await deadline(composer.inputValue(),7500,'Draft value for '+key);
      }
      return values;
    };
    const settle = async () => {
      await paint();
      await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
    };

    step('initial-document');
    await seenTitle(titles.fresh);
    await composer.waitFor();
    await panelMenu.waitFor();
    report.readyMs = timer()-start;
    assert.deepEqual(await page.evaluate(()=>[innerWidth,innerHeight]),[width,height]);
    assert.equal(await app.evaluate(()=>fixture.win.isVisible()),false);

    {
      step('seeding-drafts');
      await seed();
      let selector = dockSelector;
      if (name==='page-completion' || name==='leave-feature-page') {
        selector = pageSelector;
        await openPage();
      } else if (name==='preview') {
        await fromBackend('preparePreview');
        const card = page.getByRole('article',{name:previewTitle+' preview',exact:true});
        await activate(card.getByRole('button',{name:'Preview beside chat',exact:true}));
      } else {
        if (name==='new-to-saved' || name==='fresh-new-chat-visit') await open('fresh');
        await openPanel();
      }

      const limited = name==='empty-request' || name==='preview';
      await request(selector,{hold:!limited,text:name==='empty-request'?' ':handoff});
      const source = await token(selector);
      if (name==='edit-while-waiting') await composer.fill(revised);
      else if (name==='saved-chat-switch' || name==='new-to-saved' || name==='leave-feature-page') await open('b');
      else if (name==='saved-to-new' || name==='fresh-new-chat-visit') await open('fresh');
      else if (name==='return-to-origin') {
        await open('b');
        await open('a');
      } else if (name==='close-panel') await activate(closePanel);
      else if (name==='temporary-chat') {
        await open('temporary');
        await composer.fill(protectedText);
      }

      const isRetired = expect.ack==='Retired';
      if (isRetired && name!=='page-completion') await retired(selector,source);
      if (!isRetired) assert.equal(await token(selector),source,'An in-place hold must keep the same Feature mount');
      if (['saved-chat-switch','saved-to-new','new-to-saved','return-to-origin','fresh-new-chat-visit','close-panel','leave-feature-page'].includes(name)) {
        await panelMenu.focus();
        await settle();
      }
      const before = await observe();
      if (!limited) await release();
      step('released');
      let ack = 'Retired';
      if (name==='page-completion') {
        await seenTitle(titles.a);
        await retired(selector,source);
      } else if (!isRetired) ack = await reply(selector);
      step('reply-observed');
      await settle();
      step('reply-settled');
      const after = await observe();

      if (visuals && name==='saved-chat-switch') {
        // A hidden window can retain its first compositor frame. Request a
        // current page screenshot after the reply and composer readback.
        const image = await page.screenshot({type:'jpeg',quality:35,scale:'css',timeout:8000});
        report.visual = image.toString('base64');
      }

      let retry;
      if (expect.retry && present(ack,expect.ack)) {
        await open('a');
        await request(selector,{hold:false});
        const acknowledgement = await reply(selector);
        await settle();
        retry = {ack:acknowledgement,view:await observe()};
      }
      const values = await readDrafts();
      const expectedValues = {...drafts,...expect.values,...(expect.retry?{a:append(drafts.a)}:{})};
      const expectedView = name==='page-completion'?titles.a:before.title;
      const focusOkay = expect.focus==='composer'?after.focus==='composer':after.focus===before.focus;
      const selectionOkay = expect.focus!=='preserved'||JSON.stringify(after.selection)===JSON.stringify(before.selection);
      const correct = present(ack,expect.ack) && after.title===expectedView && focusOkay && selectionOkay &&
        (name!=='temporary-chat'||after.text===protectedText) &&
        (!expect.retry||retry?.ack==='Added'&&retry.view.focus==='composer'&&retry.view.text===expectedValues.a) &&
        Object.keys(expectedValues).every(key=>values[key]===expectedValues[key]);
      report.checks[name] = {correct,ack,before,after,values,retry};
    }
    report.backend = await main(()=>({...fixture.backend.observations(),requests:fixture.requests}),undefined,'Fixture observations');
    const {retry} = report.checks[name];
    const expectedCall = {text:name==='empty-request'?' ':handoff,allowed:name!=='empty-request',held:!['empty-request','preview'].includes(name)};
    assert.equal(report.backend.calls.length,retry?2:1,'Each draft action must reach the host once');
    for (const [index,call] of report.backend.calls.entries()) {
      assert.equal(call.text,expectedCall.text);
      assert.equal(call.allowed,expectedCall.allowed);
      assert.equal(call.held,index===0&&expectedCall.held);
      if (call.allowed) assert.equal(call.preview,name==='preview');
    }
  } catch (error) {
    report.error = error.stack;
    report.failedPhase = report.lastPhase;
    step('collecting-error');
    if (page && !page.isClosed()) {
      const [visible,backend] = await Promise.allSettled([
        deadline(page.evaluate(()=>document.body.innerText.slice(0,1000)),2000,'Error document snapshot'),
        deadline(app.evaluate(()=>({...fixture.backend.observations(),requests:fixture.requests})),2000,'Error backend snapshot'),
      ]);
      if (visible.status==='fulfilled') report.visible = visible.value;
      if (backend.status==='fulfilled') report.backend = backend.value;
    }
  } finally {
    if (app) {
      step('closing');
      const errors = [];
      try {
        await deadline(app.evaluate(()=>fixture.backend.close()),5000,'Fixture drain');
        report.process.servicesDrained = true;
      } catch (error) { errors.push(error.message); }
      try { await deadline(app.close(),5000,'Owned Electron close'); }
      catch (error) { errors.push(error.message); launcherProcess.kill(); }
      try {
        await deadline(exit,5000,'Owned launcher exit');
        report.process.launcherExitObserved = true;
        await until(()=>{
          if (!writerPid) throw Error('Fixture writer PID was not observed');
          try { process.kill(writerPid,0); return false; }
          catch (error) { if (error.code==='ESRCH') return true; throw error; }
        },Boolean,'fixture writer exit');
        report.process.writerAbsent = true;
        report.closed = true;
      } catch (error) { errors.push(error.message); }
      if (errors.length) report.closeErrors = errors;
    }
  }
  report.elapsedMs = timer()-start;
  if (!report.error && !report.closeErrors) delete report.lastPhase;
  return report;
}

export async function qualifyFeatureDraftTarget({widths=[1060,560],selected=null,visuals=false,trace=false}={}) {
  const output = await mkdtemp(join(tmpdir(),'exomina-feature-draft-'));
  const report = {cells:[]};
  try {
    const start = timer(), rendererDir = join(output,'renderer');
    await build({root,configLoader:'runner',cacheDir:join(output,'vite-cache'),logLevel:'error',
      build:{outDir:rendererDir,emptyOutDir:false}});
    const renderer = join(rendererDir,'index.html');
    report.build = {ms:timer()-start,entry:createHash('sha256').update(await readFile(renderer)).digest('hex')};
    const journeys = cases.filter(([name])=>!selected || selected.includes(name));
    for (const width of widths) {
      for (const journey of journeys) {
        const cell = await replayCell({
          output:join(output,width+'-'+journey[0]),renderer,width,height:width===1060?800:720,journey,visuals,trace,
        });
        report.cells.push(cell);
        if (trace) console.log('QA_RESULT '+width+' '+cell.journey+' '+JSON.stringify({
          correct:cell.checks[cell.journey]?.correct??false,error:cell.error?.split('\n')[0],closed:cell.closed??false,
        }));
        if (!cell.closed) return report;
      }
    }
  } finally {
    if (report.cells.every(cell=>cell.closed)) {
      try {
        await rm(output,{recursive:true,force:true});
        report.scratchRemoved = true;
      } catch (error) {
        report.cleanup = error.code || error.name;
      }
    } else report.cleanup = 'Fixture teardown could not be established';
  }
  return report;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const arg = flag => process.argv.find(value=>value.startsWith(flag+'='))?.slice(flag.length+1);
  const width = arg('--width'), selected = arg('--only')?.split(',');
  assert.ok(!width || ['1060','560'].includes(width));
  assert.ok(!selected || selected.every(name=>featureDraftJourneys.includes(name)));
  const report = await qualifyFeatureDraftTarget({
    widths:width?[Number(width)]:undefined,selected,visuals:process.argv.includes('--visuals'),trace:process.argv.includes('--trace'),
  });
  for (const {visual,width:cellWidth} of report.cells) if (visual) console.log('QA_VISUAL '+cellWidth+' '+visual);
  for (const cell of report.cells) delete cell.visual;
  console.log(JSON.stringify(report));
  if (!report.scratchRemoved || report.cells.some(cell=>cell.error||cell.errors.length||cell.closeErrors||!cell.closed||
      cell.backend.forbidden.length||cell.backend.executions.length||cell.backend.requests.length||
      (!process.argv.includes('--stock')&&!cell.checks[cell.journey]?.correct))) {
    process.exitCode = 1;
  }
}
