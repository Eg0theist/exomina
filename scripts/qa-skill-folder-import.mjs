// Production skill library panel and backend in an isolated renderer, synthetic IPC and a synthetic skills folder.
// No full-app startup, real account, folder picker, model inference or external network.
// Optional argument: a real skills folder to scan instead of the synthetic one (read only).
import { build } from 'vite';
import { _electron as electron } from 'playwright';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { SkillLibrary } from '../desktop/skill-library.mjs';
import { SkillFolderImports } from '../desktop/skill-folder-import.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await mkdtemp(path.join(root, '../Workspace/qa-skill-folder-'));
const data = path.join(output, 'data'); await mkdir(data);
let folder = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (!folder) {
  folder = path.join(output, 'sample-skills');
  const files = {
    'LICENSE': 'MIT License\n',
    'seo/titles/SKILL.md': '---\nname: titles\ndescription: Write search titles that earn the click.\n---\n\n# Titles\n\nWrite three options.\n',
    'seo/titles/examples.md': 'Example titles.\n',
    'seo/titles/scripts/check.sh': 'echo check\n',
    'content/intro/SKILL.md': '# Intro writer\n\nWrite a short opening paragraph for an article.\n',
    'content/huge/SKILL.md': '# Huge\n\n' + 'x'.repeat(25000),
  };
  for (const [name, text] of Object.entries(files)) { const file = path.join(folder, ...name.split('/')); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text, 'utf8'); }
}
const chat = { id: 'folder-qa' }, approvals = [];
const library = await new SkillLibrary({ dir: path.join(data, 'skills'), getChat: id => id === chat.id ? chat : null, getSettings: () => ({ memoryEnabled: true }), approve: async request => { approvals.push(request.title); return true; } }).init();
const folders = new SkillFolderImports({ library });
const component = path.join(root, 'src/SkillLibrary.jsx').replaceAll('\\', '/');
await build({ root, configFile: false, logLevel: 'error', plugins: [{ name: 'qa-folder-entry', resolveId: id => id === 'qa-folder-entry' ? '\0qa-folder-entry' : undefined, load: id => id === '\0qa-folder-entry' ? `import React from 'react';import{createRoot}from'react-dom/client';import SkillLibrary from ${JSON.stringify(component)};createRoot(document.getElementById('root')).render(React.createElement(SkillLibrary,{conversationId:'folder-qa',onNotice:text=>{window.__notice=text;},invoke:async(method,payload)=>{const result=await window.qaCall({method,payload});if(result.error)throw Error(result.error);return result.value;}}));` : undefined }], build: { outDir: path.join(output, 'renderer'), emptyOutDir: false, rollupOptions: { input: 'qa-folder-entry', output: { format: 'iife', entryFileNames: 'entry.js', assetFileNames: '[name][extname]' } } } });
const renderer = path.join(output, 'renderer');
await writeFile(path.join(renderer, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"><style>body{font:14px sans-serif;margin:20px;background:#15161a;color:#e8e6e1}input,textarea,select{padding:6px}button{padding:6px}h4{margin:12px 0}</style></head><body><div id="root"></div><script src="entry.js"></script></body></html>', 'utf8');
const launcher = path.join(output, 'launcher.cjs');
await writeFile(launcher + '.json', JSON.stringify({
  profile: path.join(data, 'electron'),
  rendererFile: path.join(renderer, 'index.html')
}), 'utf8');
await writeFile(launcher,`const launchData = require(__filename + '.json');\nconst{app,BrowserWindow,session}=require('electron');app.setPath('userData',launchData.profile);app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));const w=new BrowserWindow({show:false,width:1200,height:1000});w.loadFile(launchData.rendererFile);});`);
const report = { passed: false, output, folder, checks: {}, errors: [], limitations: ['Actual skill library panel and backend in an isolated Electron renderer with synthetic IPC.', 'The native folder picker, the approval card and full-app navigation are not covered.'] };
let app, page;
try {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [launcher], cwd: root, env, timeout: 30000 }); page = await app.firstWindow(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.exposeFunction('qaCall', async ({ method, payload }) => { try { assert.equal(payload.conversationId, chat.id); if (method === 'skills.folder.scan') return { value: await folders.scan(folder, chat.id) }; if (method === 'skills.folder.import') return { value: await folders.import({ scanId: payload.scanId, keys: payload.keys, scope: payload.scope }, chat.id, { userInitiated: true }) }; if (method === 'verification.call' || method === 'outcomes.call') return { value: { journeys: [], marks: [], records: [] } }; assert.equal(method, 'skills.call'); return { value: await library.call(payload.args, payload.conversationId, { userInitiated: true }) }; } catch (error) { return { error: error.message }; } });
  await page.reload();
  await page.getByRole('button', { name: 'Import a skills folder', exact: true }).click();
  const panel = page.locator('.skill-folder-import'); await panel.waitFor();
  const rows = panel.locator('.skill-folder-list label'), total = await rows.count();
  report.checks.listed = total; assert.ok(total >= 2);
  report.checks.heading = await panel.locator('h3').innerText();
  const picked = await panel.locator('.skill-folder-list input:checked').count(), blocked = await panel.locator('.skill-folder-list label.blocked').count();
  report.checks.preselected = picked; report.checks.blocked = blocked; assert.equal(picked, total - blocked);
  if (!process.argv[2]) {
    assert.equal(total, 3); assert.equal(blocked, 1);
    assert.match(await panel.innerText(), /Licence file: MIT License/);
    // The example and inherited licence are references. The script stays out.
    assert.match(await rows.filter({ hasText: 'titles' }).first().innerText(), /2 reference notes · 1 left out/);
    assert.match(await rows.filter({ hasText: 'titles' }).first().innerText(), /scripts or configuration/);
    assert.equal(await panel.locator('label.blocked input').isDisabled(), true);
    report.checks.syntheticDetails = true;
  }
  assert.equal(await page.locator('.skill-library').evaluate(element => element.scrollWidth > element.clientWidth + 1), false); report.checks.fitsWidth = true;
  await page.screenshot({ path: path.join(output, 'scan.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Select none', exact: true }).click();
  assert.equal(await panel.locator('.skill-folder-list input:checked').count(), 0);
  assert.equal(await panel.getByRole('button', { name: /^Import 0 selected$/ }).isDisabled(), true); report.checks.nothingSelectedCannotImport = true;
  await panel.getByRole('button', { name: 'Select all', exact: true }).click();
  await panel.getByLabel('Share imported skills with').selectOption('all');
  assert.match(await panel.innerText(), /You confirm the list before it is saved/);
  await panel.getByLabel('Share imported skills with').selectOption('chat');
  await panel.getByRole('button', { name: new RegExp(`^Import ${picked} selected$`) }).click();
  await panel.waitFor({ state: 'detached' });
  await page.waitForFunction(count => document.querySelectorAll('.skill-library-list > button:not(.text-button)').length >= Math.min(count, 50), picked);
  assert.equal(library.state.skills.length, picked); assert.equal(approvals.length, 1);
  report.checks.imported = picked; report.checks.approvalTitle = approvals[0]; report.checks.notice = await page.evaluate(() => window.__notice);
  assert.match(report.checks.notice, new RegExp(`^${picked} skills? imported\\.$`));
  await page.locator('.skill-library-list > button:not(.text-button)').first().click();
  await page.locator('.skill-library-instructions').waitFor();
  assert.match(await page.locator('.skill-library-detail').innerText(), /Text only: no scripts, hooks or services were installed/); report.checks.importedSkillOpensWithCaveat = true;
  await page.screenshot({ path: path.join(output, 'imported.png'), fullPage: true });
  await page.getByRole('button', { name: 'Import a skills folder', exact: true }).click();
  await page.locator('.skill-folder-import').waitFor();
  assert.ok(await page.locator('.skill-folder-import').getByText('A skill with this name is already in this chat\'s library.').count() >= 1);
  assert.equal(await page.locator('.skill-folder-import .skill-folder-list input:checked').count(), 0); report.checks.rescanMarksDuplicatesAndPreselectsNone = true;
  await page.setViewportSize({ width: 560, height: 900 });
  assert.equal(await page.locator('.skill-library').evaluate(element => element.scrollWidth > element.clientWidth + 1), false); report.checks.narrowFits = true;
  await page.screenshot({ path: path.join(output, 'narrow.png') });
  assert.deepEqual(report.errors, []); report.passed = true;
} catch (error) { report.error = error.stack; if (page) { await writeFile(path.join(output, 'failure.html'), await page.content().catch(() => ''), 'utf8'); await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); } process.exitCode = 1; }
finally { await app?.close(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8'); console.log(JSON.stringify(report, null, 2)); }
