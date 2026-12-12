import assert from 'node:assert/strict';
import test from 'node:test';
import { TUTORIAL_DEMOS } from '../src/tutorial-demos.mjs';
import { checkSceneText, checkTranscript, withTutorialRenderer } from '../scripts/qa-tutorial-demos.mjs';

test('illustrated demos expose each example and let keyboard users read the current transcript', { timeout: 120000 }, async () => {
  await withTutorialRenderer({ size: [640, 700] }, async ({ page, region }) => {
    const stage = region.locator('.tutorial-demo-stage');
    const details = region.locator('details');
    const summary = details.locator('summary');
    const choose = title => region.getByRole('button', { name: title, exact: true });
    const next = region.getByRole('button', { name: 'Next demo scene', exact: true });
    const guide = region.getByRole('button', { name: 'Try the guided steps', exact: true });

    const current = TUTORIAL_DEMOS[0];
    await choose(current.title).press('Enter');
    assert.equal(await details.getByRole('listitem').count(), 0);
    for (const [index, scene] of current.scenes.entries()) {
      await checkSceneText(stage, scene);
      if (index + 1 < current.scenes.length) await next.press('Enter');
    }
    const sceneBeforeDisclosure = await stage.getAttribute('data-scene');

    await guide.focus();
    await page.keyboard.press('Tab');
    assert.ok(await summary.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Enter');
    await checkTranscript(details, current.scenes);
    assert.equal(await stage.getAttribute('data-scene'), sceneBeforeDisclosure);
    assert.ok(await summary.evaluate(node => node === document.activeElement));

    const second = TUTORIAL_DEMOS[1];
    await choose(second.title).press('Enter');
    await checkSceneText(stage, second.scenes[0]);
    await checkTranscript(details, second.scenes);
    await summary.press('Space');
    assert.equal(await details.getByRole('listitem').count(), 0);
  });
});
