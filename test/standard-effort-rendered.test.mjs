import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {_electron as electron} from 'playwright';
import {build} from 'vite';
import {
  createDisposableRenderedQaOutput, finishRenderedQaMatrix,
} from '../scripts/qa-rendered-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('Standard shows the active chat effort beside Send when space allows', async () => {
  const run = await createDisposableRenderedQaOutput('exomina-effort-', {splitScratch: true});
  const report = {errors: [], chips: []};
  let app, page, failure;
  try {
    const outDir = path.join(run.scratch, 'renderer');
    await build({
      root, configLoader: 'native', logLevel: 'error',
      cacheDir: path.join(run.scratch, 'vite-cache'),
      build: {outDir, rollupOptions: {input: path.join(root, 'preview.html')}},
    });
    const env = {
      ...process.env,
      EXOMINA_DESIGN_QA_DIR: run.scratch,
      EXOMINA_DESIGN_QA_URL: 'about:blank',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      args: [path.join(root, 'scripts', 'qa-design-main.cjs')], cwd: root, env,
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    await page.goto(pathToFileURL(path.join(outDir, 'preview.html')).href);
    const chip = page.locator('.model-chip');
    const view = page.getByRole('combobox', {name: 'Interface view', exact: true});
    await view.selectOption('standard');
    const check = async (width, expected, speed = '') => {
      await page.setViewportSize({width, height: 900});
      const result = await chip.evaluate(button => {
        const bar = button.closest('.composer-toolbar');
        const send = bar.querySelector('.send-button').getBoundingClientRect();
        const model = button.getBoundingClientRect();
        const sub = button.querySelector('.chip-sub');
        const badge = button.querySelector('.chip-speed');
        const clipped = [button, sub, badge].some(node => node && (
          node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight
        ));
        return {
          width: innerWidth, text: button.innerText,
          tier: sub?.clientWidth ? sub.innerText : '',
          speed: badge?.clientWidth ? badge.innerText : '', clipped,
          fits: model.right <= send.left && send.right <= bar.getBoundingClientRect().right + 1
            && Math.abs(model.y - send.y) < 4,
        };
      });
      report.chips.push(result);
      assert.equal(result.width, width);
      assert.equal(result.tier, expected, JSON.stringify(result));
      assert.equal(result.speed, speed);
      assert.equal(result.clipped, false, JSON.stringify(result));
      assert.equal(result.fits, true, JSON.stringify(result));
    };

    await chip.press('Enter');
    const tiers = page.getByRole('radiogroup', {name: 'How carefully should it work?'});
    for (const label of ['Quick', 'Balanced', 'Thorough']) {
      const radio = tiers.getByRole('radio', {name: new RegExp('^' + label)});
      await radio.press('Space');
      assert.equal(await radio.getAttribute('aria-checked'), 'true');
      await check(1360, label);
    }
    await page.keyboard.press('Escape');
    await check(960, '');
    await check(1100, '');
    await check(1101, 'Thorough');
    await check(1920, 'Thorough');
    await view.selectOption('advanced');
    await check(1360, 'High');
    await view.selectOption('standard');
    await chip.press('Enter');
    await tiers.getByRole('radio', {name: /^Use the default/}).press('Space');
    await page.keyboard.press('Escape');
    await check(1360, '');
    assert.equal(await chip.locator('.chip-sub').count(), 0);
    // An existing chat uses its own provider and can show a speed badge as well.
    await page.evaluate(() => window.studio.invoke('settings.save', {
      provider: 'claude', model: 'auto', effort: 'high', speed: 'fast',
    }));
    await page.locator('[data-chat-id="c1"] .chat-open').press('Enter');
    await chip.locator('.chip-speed.paid').waitFor();
    await check(1360, 'Thorough', 'Fast');
    await check(960, '', 'Fast');
    assert.deepEqual(report.errors, []);
  } catch (error) {
    failure = error;
  }
  await finishRenderedQaMatrix(run, report, {app, page, failure});
});
