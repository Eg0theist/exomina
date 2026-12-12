import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {THEMES, THEME_PROFILE} from '../desktop/themes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('built live work themes request status and can open the full research ledger',
  {timeout: 90_000}, async t => {
    const scratch = await mkdtemp(path.join(tmpdir(), 'exomina-research-work-'));
    const dist = path.join(scratch, 'renderer');
    const launcher = path.join(scratch, 'window.cjs');
    let app;
    t.after(async () => {
      try {
        await app?.close();
      } finally {
        await rm(scratch, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
      }
    });
    await build({
      root, configLoader: 'native', logLevel: 'error',
      build: {
        outDir: dist, emptyOutDir: false, rollupOptions: {input: path.join(root, 'preview.html')},
      },
    });
    await writeFile(launcher, `const {app, BrowserWindow, session} = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(scratch, 'profile'))});
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((details, reply) => {
    reply({cancel: /^https?:/.test(details.url)});
  });
  const window = new BrowserWindow({
    show: false, width: 1440, height: 1000, webPreferences: {backgroundThrottling: false},
  });
  return window.loadFile(${JSON.stringify(path.join(dist, 'preview.html'))});
}).catch(error => {console.error(error); app.exit(1);});
`);
    const env = Object.fromEntries(Object.keys(process.env)
      .filter(key => !/ELECTRON_RUN_AS_NODE|token|secret|credential|password|api_?key/i.test(key))
      .map(key => [key, process.env[key]]));
    app = await electron.launch({args: [launcher], cwd: root, env, timeout: 20_000});
    const page = await app.firstWindow();
    // The research readout is hidden on compact displays, including small CI desktops.
    await page.setViewportSize({width: 1440, height: 1000});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8_000);
    const home = page.getByRole('button', {name: 'Exomina home', exact: true});
    await home.waitFor();
    assert.ok(THEMES.some(item => item.id === 'nightshift'));
    assert.equal(THEMES.some(item => item.id === 'penumbra'), THEME_PROFILE === 'personal');
    for (const [theme, selector, allowance] of [
      ['nightshift', '.nightshift-readout', /72% left.*10% reserve/],
      ...(THEME_PROFILE === 'personal' ? [['penumbra', '.scene-readout', /72% left.*stops at 10%/]] : []),
    ]) {
      await t.test(theme, async () => {
        if (theme !== 'nightshift') {
          await page.evaluate(() => localStorage.clear());
          await page.reload();
          await home.waitFor();
        }
        await page.evaluate(async theme => {
          const at = new Date().toISOString();
          window.__exominaPreviewSetChats([{
            id: 'fixture-chat', title: 'Synthetic foreground chat', provider: 'codex',
            messages: [], sessions: {}, updatedAt: at,
          }]);
          const view = {busy: true, activeProgramId: 'fixture', programs: [{
            id: 'fixture', name: 'Synthetic research', status: 'running', enabled: true,
            currentTaskId: 'current', reason: 'Checking a synthetic fixture.',
            tasks: [{id: 'current', title: 'Measure synthetic work', status: 'continue'}],
            steps: [{id: 'step', startedAt: at, status: 'complete',
              report: 'Synthetic retained checkpoint',
              usageBefore: {windows: [{label: 'Session', remainingPercent: 72, reservePercent: 10}]},
            }],
          }]};
          window.__exominaFeatureQa = async method => {
            if (method === 'rnd.view') {
              if (window.qaResearchOffline) {
                throw Error('Synthetic status unavailable');
              }
              return structuredClone(view);
            }
          };
          await window.studio.invoke('settings.save', {appearance: {theme, motion: 'reduced'}});
          window.__exominaPreviewEmit({type: 'state.changed'});
        }, theme);
        await page.locator('[data-chat-id="fixture-chat"] .chat-open').click();
        await page.getByRole('button', {name: 'Hide HUD', exact: true}).click();
        await page.waitForFunction(() => window.__exominaPreviewCalls
          .some(call => call.method === 'rnd.view'));
        const scopes = await page.evaluate(() => window.__exominaPreviewCalls
          .filter(call => call.method === 'rnd.view').map(call => call.payload.scope ?? null));
        assert.ok(scopes.length > 0 && scopes.every(scope => scope === 'work'),
          `${theme} requested R&D view scopes ${JSON.stringify(scopes)}`);

        const readout = page.locator(selector);
        const task = readout.getByRole('heading', {name: 'Measure synthetic work'});
        await task.waitFor();
        assert.match(await readout.innerText(), allowance);
        await page.evaluate(() => {
          window.qaResearchOffline = true;
          window.__exominaPreviewEmit({type: 'rnd.changed'});
        });
        await task.waitFor({state: 'hidden'});
        await page.evaluate(() => {
          window.qaResearchOffline = false;
          window.__exominaPreviewEmit({type: 'transport.reconnected'});
        });
        await task.waitFor();

        await readout.getByRole('button', {name: /^Open research/}).click();
        await page.getByRole('heading', {name: 'R&D mode', exact: true}).waitFor();
        await page.getByText('Step reports (1)', {exact: true}).click();
        await page.getByText('Synthetic retained checkpoint', {exact: true}).waitFor();
        assert.ok(await page.evaluate(() => window.__exominaPreviewCalls
          .some(call => call.method === 'rnd.view' && call.payload.scope === undefined)));
      });
    }
    assert.deepEqual(errors, []);
  });
