// Production component and reserve validator with synthetic IPC and brief data.
// Does not open the owner's profile, start R&D, or make network requests.
import {build} from 'vite';
import {_electron as electron} from 'playwright';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {rndSpec} from '../desktop/rnd.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=await mkdtemp(path.join(root,'../Workspace/qa-rnd-reserves-'));
const renderer=path.join(output,'renderer');await mkdir(renderer);
const component=path.join(root,'src/RndMode.jsx').replaceAll('\\','/');
const initial={id:'synthetic',name:'Reserve check',objective:'Check settings only.',sourceFolder:'C:/synthetic',provider:'codex',model:'auto',reservePercent:50,nearResetReserve:50,nearResetMinutes:60,finalReservePercent:50,finalResetMinutes:15,useFinalReserve:false,enabled:false,status:'paused'};
const providerFixtures = {
  codex: {model: 'gpt-6.2', label: 'Synthetic Codex'},
  'custom-api': {model: 'local/tool-model:qa', label: 'Synthetic local model', baseUrl: 'http://127.0.0.1:1234/v1', local: true, rndConnectionId: 'a'.repeat(64)},
  'openai-api': {model: 'gpt-qa-hosted', label: 'Synthetic hosted model', baseUrl: 'https://api.openai.com/v1', rndConnectionId: 'b'.repeat(64)},
  grok: {model: 'grok-qa', label: 'Synthetic Grok', rndConnectionId: 'c'.repeat(64)},
  antigravity: {model: 'gemini-qa', label: 'Synthetic Gemini', rndConnectionId: 'd'.repeat(64)},
};
const catalog = PROVIDER_CATALOG.filter(({id}) => Object.hasOwn(providerFixtures, id));
const connections = catalog.map(({id, name, mode, baseUrl}) => {
  const fixture = providerFixtures[id];
  return {id, name, mode, connected: true, available: true, supportsTools: true,
    baseUrl: fixture.baseUrl ?? baseUrl, rndConnectionId: fixture.rndConnectionId,
    ...(mode === 'api' ? {model: fixture.model} : {}),
    ...(fixture.local ? {local: true} : {})};
});
const providerModels = Object.fromEntries(Object.entries(providerFixtures).map(([id, {model, label}]) => [id, [{id: model, label}]]));
const pickerProps = {catalog, connections, providerModels};
const providerSaveAttempts = [];
let programs=[initial],saveCount=0;
await build({root,configFile:false,logLevel:'error',plugins:[{name:'rnd-reserve-entry',resolveId:id=>id==='qa-entry'?'\0qa-entry':undefined,load:id=>id==='\0qa-entry'?`import React from 'react';import{createRoot}from'react-dom/client';import RndMode from ${JSON.stringify(component)};createRoot(document.getElementById('root')).render(React.createElement(RndMode,${JSON.stringify(pickerProps)}));`:undefined}],build:{outDir:renderer,emptyOutDir:false,rollupOptions:{input:'qa-entry',output:{format:'iife',entryFileNames:'entry.js',assetFileNames:'[name][extname]'}}}});
await writeFile(path.join(renderer,'index.html'),'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"><style>body{font:14px sans-serif;margin:24px;background:#17191f;color:#eee;--line:#555;--text:#eee;--text-3:#bbb;--warn:#fca}button,input,textarea,select{font:inherit;padding:6px}label{display:grid;gap:5px}.workbench-form-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:15px}.workbench-actions{display:flex;gap:12px}.rnd-editor{display:grid;gap:20px}button{cursor:pointer}.icon-button{display:inline-flex}</style></head><body><div id="root"></div><script>window.studio={invoke:async(method,payload)=>{const result=await window.qaCall({method,payload});if(result.error)throw Error(result.error);return result.value;},onEvent:()=>()=>{}};</script><script src="entry.js"></script></body></html>','utf8');
const launcher=path.join(output,'launcher.cjs');
await writeFile(launcher + '.json', JSON.stringify({
  profile: path.join(output,'profile'),
  rendererFile: path.join(renderer,'index.html')
}), 'utf8');
await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));new BrowserWindow({show:false,width:1200,height:1000}).loadFile(launchData.rendererFile);});`,'utf8');
const report={passed:false,output,checks:{},errors:[],limitations:['Production R&D component with synthetic IPC, the production brief validator and synthetic connections.','Does not change or start a live R&D brief.']};
let app,page;
try{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({args:[launcher],cwd:root,env,timeout:30000});page=await app.firstWindow();page.setDefaultTimeout(10000);
  page.on('pageerror',error=>report.errors.push(error.message));
  await page.exposeFunction('qaCall',async({method,payload})=>{try{
    if(method==='rnd.view')return {value:{programs}};
    assert.equal(method,'rnd.save');
    assert.ok(Object.hasOwn(providerFixtures, payload.provider));
    if (payload.provider !== 'codex') providerSaveAttempts.push(payload);
    if (payload.provider === 'openai-api') assert.equal(payload.allowPaidApi, true);
    const spec = rndSpec(payload);
    const value={...programs[0],...spec,enabled:false,status:'paused'};saveCount++;programs=[value];return {value};
  }catch(error){return {error:error.message};}});
  await page.reload();
  const editor=page.locator('.rnd-editor'),edit=()=>page.getByRole('button',{name:'Edit R&D brief Reserve check',exact:true}).click();
  await edit();await page.getByLabel('Normal reserve (%)',{exact:true}).fill('30');
  assert.equal(await page.getByLabel('Near-reset reserve (%)',{exact:true}).inputValue(),'30');
  assert.equal(await page.getByLabel('Final reserve (%)',{exact:true}).count(),0);
  await page.screenshot({path:path.join(output,'30-30.png'),fullPage:true});
  await page.getByRole('button',{name:'Save & close',exact:true}).click();await editor.waitFor({state:'detached'});
  assert.equal(saveCount,1);assert.equal(programs[0].reservePercent,30);assert.equal(programs[0].nearResetReserve,30);report.checks.disabledFinal30_30SavesAndCloses=true;
  await edit();await page.getByRole('button',{name:'Close R&D editor',exact:true}).click();await editor.waitFor({state:'detached'});report.checks.cornerCloseWorks=true;
  await edit();await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});report.checks.escapeClosesUnchangedEditor=true;
  await edit();await page.getByLabel('Normal reserve (%)',{exact:true}).fill('20');
  await page.keyboard.press('Escape');await page.getByRole('alertdialog',{name:'Discard unsaved changes?'}).waitFor();
  await page.getByRole('button',{name:'Keep editing',exact:true}).click();assert.equal(await page.getByLabel('Normal reserve (%)',{exact:true}).inputValue(),'20');
  await page.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Discard changes',exact:true}).click();await editor.waitFor({state:'detached'});
  assert.equal(saveCount,1);assert.equal(programs[0].reservePercent,30);report.checks.unsavedCloseProtectsEditsAndDiscardDoesNotSave=true;
  await edit();await page.getByRole('checkbox',{name:'Use a smaller reserve just before reset',exact:true}).check();await page.getByLabel('Final reserve (%)',{exact:true}).fill('40');
  await page.getByRole('button',{name:'Save & close',exact:true}).click();await page.getByRole('alert').filter({hasText:'Final reserve 40% is above near-reset reserve 30%'}).waitFor();
  assert.equal(await editor.count(),1);assert.equal(saveCount,1);report.checks.activeInvalidReserveNamesFieldAndKeepsForm=true;
  await page.setViewportSize({width:560,height:900});await page.screenshot({path:path.join(output,'narrow.png'),fullPage:true});
  assert.equal(await editor.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);report.checks.narrowFormFits=true;
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Discard changes',exact:true}).click();
  await editor.waitFor({state:'detached'});
  await page.setViewportSize({width:1200,height:1000});

  const picker = editor.getByRole('button',{name:'Choose R&D AI, model and effort',exact:true})
    .or(editor.locator('.rnd-model-trigger'));
  const choose = async (provider, pickModel = true) => {
    await picker.click();
    const connection = editor.getByRole('combobox',{name:'AI connection',exact:true});
    await connection.selectOption(provider);
    assert.equal(await connection.inputValue(), provider);
    if (pickModel && !providerFixtures[provider].baseUrl) {
      const model = editor.getByRole('listbox',{name:'Model',exact:true})
        .getByRole('option',{name:providerFixtures[provider].label,exact:true});
      await model.click();
    }
    if (await connection.isVisible()) await picker.click();
    await connection.waitFor({state:'hidden'});
  };
  const continuous = editor.getByRole('checkbox',{name:'Keep going continuously',exact:true});
  const dailyLimit = editor.getByRole('spinbutton',{name:'Daily step limit',exact:true});
  const paidConsent = editor.getByRole('checkbox',{name:/paid|billing|charges|cost/i});
  const save = editor.getByRole('button',{name:'Save & close',exact:true});
  const assertContinuousCap = async () => {
    assert.equal(await continuous.isChecked(), true);
    await dailyLimit.waitFor({state:'visible'});
    assert.equal(await editor.getByRole('spinbutton',{name:/%/}).count(), 0);
  };
  const saveChoice = async (provider, maxCyclesPerDay) => {
    const attemptsBefore = providerSaveAttempts.length;
    const savesBefore = saveCount;
    await save.click();
    await editor.waitFor({state:'detached'});
    assert.equal(saveCount, savesBefore + 1);
    assert.equal(providerSaveAttempts.length, attemptsBefore + 1);
    const payload = providerSaveAttempts.at(-1);
    const fixture = providerFixtures[provider];
    assert.equal(payload.provider, provider);
    assert.equal(payload.model, fixture.model);
    assert.equal(payload.maxCyclesPerDay, maxCyclesPerDay);
    if (fixture.baseUrl) assert.equal(payload.connectionId, fixture.rndConnectionId);
    if (provider === 'openai-api') assert.equal(payload.allowPaidApi, true);
  };

  await edit();
  await choose('custom-api');
  await assertContinuousCap();
  assert.equal(await paidConsent.count(), 0);
  await choose('codex', false);
  assert.equal(await editor.getByLabel('Normal reserve (%)',{exact:true}).inputValue(), '30');
  assert.equal(await editor.getByLabel('Near-reset reserve (%)',{exact:true}).inputValue(), '30');
  await editor.getByRole('checkbox',{name:'Use a smaller reserve just before reset',exact:true}).waitFor();
  assert.equal(await dailyLimit.count(), 0);
  report.checks.switchingBackToCodexRestoresReserveControls=true;

  await choose('custom-api');
  await assertContinuousCap();
  await dailyLimit.fill('4');
  await saveChoice('custom-api', 4);
  report.checks.localContinuousSavesExactConnectionAndModelWithDailyLimit=true;

  await edit();
  await choose('openai-api');
  await assertContinuousCap();
  await paidConsent.waitFor();
  assert.equal(await paidConsent.isChecked(), false);
  // A DOM click also covers a disabled submit button without waiting for it to enable.
  const attemptsBeforeConsent = providerSaveAttempts.length;
  await save.evaluate(button => button.click());
  assert.equal(await editor.count(), 1);
  await paidConsent.check();
  await dailyLimit.fill('3');
  await saveChoice('openai-api', 3);
  assert.equal(providerSaveAttempts.length, attemptsBeforeConsent + 1);
  report.checks.hostedApiRequiresExplicitConsentAndSavesExactConnectionAndModel=true;

  await edit();
  assert.equal(await paidConsent.isChecked(), false);
  await choose('antigravity');
  await editor.getByLabel('Normal reserve (%)',{exact:true}).waitFor();
  assert.equal(await dailyLimit.count(), 0);
  report.checks.geminiKeepsReserveControls=true;
  await choose('grok');
  await assertContinuousCap();
  assert.equal(await dailyLimit.inputValue(), '1');
  await dailyLimit.fill('5');
  await saveChoice('grok', 5);
  report.checks.grokContinuousSavesModelWithDailyLimit=true;
  assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=error.stack;process.exitCode=1;await page?.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});}
finally{await app?.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2),'utf8');console.log(JSON.stringify(report,null,2));}
