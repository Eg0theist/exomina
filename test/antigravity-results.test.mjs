import test from 'node:test';
import assert from 'node:assert/strict';
import { fitAntigravityCall, fitAntigravityDefinition, fitAntigravityResult, ANTIGRAVITY_OFFLOAD_BYTES, ANTIGRAVITY_RESULT_BUDGET, ANTIGRAVITY_PAGE } from '../desktop/antigravity-results.mjs';

const snapshotTool = { name: 'browser_snapshot', description: 'Read the page.', inputSchema: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 24000 }, include_screenshot: { type: 'boolean' } } } };
const element = index => ({ index, tag: 'A', text: 'Open role number ' + index + ' in the careers list', selector: '[data-exomina-node="snap-' + index + '"]', href: 'https://example.test/about/careers/applications/jobs/results/' + String(index).padStart(18, '0') + '-research-engineer' });
// A job page as the browser returns it: the text obeys `limit`, the 150 link entries do not.
const linkHeavyPage = limit => ({ url: 'https://example.test/job', title: 'Research Engineer', readyState: 'complete', text: 'Minimum qualifications. '.repeat(400).slice(0, limit),
  textScope: 'main content', textOffset: 0, totalTextLength: 9600, nextOffset: limit < 9600 ? limit : null, textTruncated: limit < 9600,
  elements: Array.from({ length: 150 }, (_, index) => element(index)), elementsTruncated: true, namesTruncated: false, untrusted: true });
const snapshotResult = (limit, image = false) => ({ content: [{ type: 'text', text: JSON.stringify(linkHeavyPage(limit)) }, ...(image ? [{ type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' }] : [])] });
const sizeOf = result => {
  const texts = result.content.filter(block => block.type === 'text');
  return texts.reduce((sum, block) => sum + Buffer.byteLength(block.text, 'utf8'), 0) + Math.max(0, texts.length - 1);
};

test('a page snapshot of a link-heavy page arrives inline: the text page is kept whole and elements fill what is left', () => {
  // The case that failed: even a 3,500-character text page came with every link entry and was moved out of reach.
  const raw = snapshotResult(3500, true);
  assert.ok(sizeOf(raw) > 3 * ANTIGRAVITY_RESULT_BUDGET, 'the unshaped result is far beyond what this connection delivers');
  const fitted = fitAntigravityResult('browser_snapshot', raw);
  assert.ok(sizeOf(fitted) <= ANTIGRAVITY_RESULT_BUDGET);
  assert.equal(fitted.content.some(block => block.type === 'image'), false);
  const page = JSON.parse(fitted.content[0].text);
  assert.equal(page.text.length, 3500);
  assert.equal(page.nextOffset, 3500, 'the way to the next text page survives');
  assert.equal(page.elementsTotal, 150);
  assert.ok(page.elements.length > 0 && page.elements.length < 150);
  assert.equal(page.elementsNextOffset, page.elements.length);
  assert.match(page.elementsNotice, /elements_offset:\d+/);
  // Continuing from the reported offset reaches every element exactly once.
  const seen = [...page.elements.map(item => item.index)];
  for (let next = page.elementsNextOffset, rounds = 0; next !== null; rounds++) {
    assert.ok(rounds < 60);
    const more = JSON.parse(fitAntigravityResult('browser_snapshot', snapshotResult(1), { elementsOffset: next }).content[0].text);
    assert.equal(more.elementsOffset, next);
    seen.push(...more.elements.map(item => item.index));
    next = more.elementsNextOffset;
  }
  assert.deepEqual(seen, Array.from({ length: 150 }, (_, index) => index));
});

test('a small snapshot passes through untouched', () => {
  const small = { content: [{ type: 'text', text: JSON.stringify({ ...linkHeavyPage(500), elements: [element(0)] }) }] };
  assert.deepEqual(fitAntigravityResult('browser_snapshot', small), small);
});

test('snapshot calls default screenshots off, honor explicit include_screenshot:true, and cap page size', () => {
  assert.deepEqual(fitAntigravityCall(snapshotTool, {}), { args: { include_screenshot: false, limit: ANTIGRAVITY_PAGE }, elementsOffset: 0, requestedScreenshot: false });
  assert.deepEqual(fitAntigravityCall(snapshotTool, { limit: 24000, offset: 6000, include_screenshot: true, elements_offset: 40 }), { args: { limit: ANTIGRAVITY_PAGE, offset: 6000, include_screenshot: true }, elementsOffset: 40, requestedScreenshot: true });
  assert.deepEqual(fitAntigravityCall(snapshotTool, { limit: 3500 }).args, { limit: 3500, include_screenshot: false });
  assert.throws(() => fitAntigravityCall(snapshotTool, { elements_offset: -1 }), /elements_offset/);
  const described = fitAntigravityDefinition(snapshotTool);
  assert.match(described.description, /elements_offset/);
  assert.match(described.description, /include_elements:false/);
  assert.match(described.description, /include_screenshot:true/);
  assert.deepEqual(described.inputSchema.properties.elements_offset, { type: 'integer', minimum: 0 });
  assert.equal(snapshotTool.inputSchema.properties.elements_offset, undefined, 'the shared definition is not changed');
});

test('other tools keep their arguments, except a character page larger than this connection delivers', () => {
  const reader = { name: 'workspace_read', inputSchema: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer', maximum: 32000 } } } };
  assert.deepEqual(fitAntigravityCall(reader, { path: 'a.md' }).args, { path: 'a.md' });
  assert.deepEqual(fitAntigravityCall(reader, { path: 'a.md', limit: 32000 }).args, { path: 'a.md', limit: ANTIGRAVITY_PAGE });
  const lister = { name: 'conversation_find', inputSchema: { type: 'object', properties: { limit: { type: 'integer', maximum: 20 } } } };
  assert.deepEqual(fitAntigravityCall(lister, { limit: 20 }).args, { limit: 20 });
  assert.deepEqual(fitAntigravityCall({ name: 'memory_note', inputSchema: { type: 'object' } }, { text: 'x' }).args, { text: 'x' });
  assert.deepEqual(fitAntigravityCall(undefined, undefined), { args: undefined, elementsOffset: 0, requestedScreenshot: false });
});

test('any other oversized result stops early and says how to read the rest; small results and images are untouched', () => {
  const small = { content: [{ type: 'text', text: 'ok' }], structuredContent: { accepted: true } };
  assert.equal(fitAntigravityResult('workspace_shell', small), small);
  const big = { content: [{ type: 'text', text: 'line of command output\n'.repeat(2000) }, { type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' }], isError: false };
  const fitted = fitAntigravityResult('workspace_shell', big);
  assert.ok(sizeOf(fitted) <= ANTIGRAVITY_RESULT_BUDGET);
  assert.match(fitted.content[0].text, /^\[Exomina: this result was 46000 characters\./);
  assert.match(fitted.content[0].text, /offset and limit/);
  assert.ok(fitted.content[0].text.includes('line of command output\nline of command output'));
  assert.deepEqual(fitted.content[1], big.content[1]);
  assert.equal(fitted.isError, false);
});

test('inline budget uses the measured 10 KiB UTF-8 byte ceiling across ASCII, multi-byte UTF-8, snapshots, and multi-block results', () => {
  assert.equal(ANTIGRAVITY_OFFLOAD_BYTES, 10240);
  assert.ok(ANTIGRAVITY_RESULT_BUDGET > 8500 && ANTIGRAVITY_RESULT_BUDGET <= ANTIGRAVITY_OFFLOAD_BYTES);
  assert.equal(ANTIGRAVITY_PAGE, 8000);

  // 9,500-byte ASCII output stays inline untouched (previously cut at 8,500).
  const ascii9500 = { content: [{ type: 'text', text: 'a'.repeat(9500) }] };
  assert.equal(fitAntigravityResult('workspace_shell', ascii9500), ascii9500);

  // 6,000 two-byte UTF-8 chars (12,000 bytes > 10,240 offload cutoff) are trimmed cleanly by UTF-8 bytes.
  const german = { content: [{ type: 'text', text: 'ä'.repeat(6000) }] };
  const fittedGerman = fitAntigravityResult('workspace_shell', german);
  assert.ok(sizeOf(fittedGerman) <= ANTIGRAVITY_RESULT_BUDGET);
  assert.equal(fittedGerman.content[0].text.includes('\uFFFD'), false);

  // Multi-byte browser_snapshot trims text cleanly, keeps valid JSON, and preserves exact nextOffset.
  const mbPage = {
    url: 'https://example.test/de', title: 'Übersicht', readyState: 'complete',
    text: 'ä'.repeat(6000), textScope: 'main content', textOffset: 100,
    totalTextLength: 6100, nextOffset: null, textTruncated: false,
    elements: [element(0)], elementsTruncated: false, namesTruncated: false, untrusted: true
  };
  const fittedSnap = fitAntigravityResult('browser_snapshot', { content: [{ type: 'text', text: JSON.stringify(mbPage) }] });
  assert.ok(sizeOf(fittedSnap) <= ANTIGRAVITY_RESULT_BUDGET);
  const parsedSnap = JSON.parse(fittedSnap.content[0].text);
  assert.equal(parsedSnap.textTruncated, true);
  assert.equal(parsedSnap.nextOffset, 100 + parsedSnap.text.length);
  assert.ok(parsedSnap.text.length > 4000 && parsedSnap.text.length < 6000);

  // Multiple text blocks account for the 1-byte newline join separator agy.exe uses.
  const twoBlocks = { content: [{ type: 'text', text: 'a'.repeat(5120) }, { type: 'text', text: 'b'.repeat(5120) }] };
  const fittedBlocks = fitAntigravityResult('workspace_shell', twoBlocks);
  assert.ok(sizeOf(fittedBlocks) <= ANTIGRAVITY_RESULT_BUDGET);
  const justFits = { content: [{ type: 'text', text: 'a'.repeat(5100) }, { type: 'text', text: 'b'.repeat(5099) }] };
  assert.equal(fitAntigravityResult('workspace_shell', justFits), justFits);
  const overflowsBySep = { content: [{ type: 'text', text: 'a'.repeat(5100) }, { type: 'text', text: 'b'.repeat(5100) }] };
  assert.ok(sizeOf(fitAntigravityResult('workspace_shell', overflowsBySep)) <= ANTIGRAVITY_RESULT_BUDGET);
});

test('fitAntigravityDefinition compacts oversized tool schemas under the eager CLI cutoff without mutating originals', async () => {
  const { personalizationDefinitions } = await import('../desktop/personalization.mjs');
  const { OUTCOME_TOOL } = await import('../desktop/outcome-marks.mjs');
  const { APP_INSPECTION_TOOLS } = await import('../desktop/app-inspection.mjs');
  const { QUESTION_TOOLS } = await import('../desktop/user-questions.mjs');
  const { GHIDRA_TOOLS } = await import('../desktop/ghidra-workspaces.mjs');
  const { TASK_REFINEMENT_TOOL } = await import('../desktop/task-refinement.mjs');
  const { fitAntigravityDefinition: fitDef, ANTIGRAVITY_TOOL_DEF_BUDGET } = await import('../desktop/antigravity-results.mjs');
  assert.ok(ANTIGRAVITY_TOOL_DEF_BUDGET >= 900 && ANTIGRAVITY_TOOL_DEF_BUDGET <= 1100);

  const bigTools = [
    personalizationDefinitions.find(t => t.name === 'soul_reflect'),
    OUTCOME_TOOL,
    APP_INSPECTION_TOOLS[0],
    QUESTION_TOOLS.find(t => t.name === 'ask_user_question'),
    GHIDRA_TOOLS.find(t => t.name === 'ghidra_query'),
    TASK_REFINEMENT_TOOL,
    snapshotTool,
  ];
  for (const original of bigTools) {
    const before = JSON.stringify(original);
    const fitted = fitDef(original);
    assert.equal(JSON.stringify(original), before, `${original.name} original definition must not be mutated`);
    const bytes = Buffer.byteLength(JSON.stringify(fitted), 'utf8');
    assert.ok(bytes <= ANTIGRAVITY_TOOL_DEF_BUDGET, `${original.name} compacted to ${bytes} bytes (limit ${ANTIGRAVITY_TOOL_DEF_BUDGET})`);
    for (const prop of Object.keys(original.inputSchema?.properties || {})) {
      assert.ok(prop in (fitted.inputSchema?.properties || {}), `${original.name} kept top-level property ${prop}`);
    }
    if (original.inputSchema?.required) {
      assert.deepEqual(fitted.inputSchema.required, original.inputSchema.required, `${original.name} kept required fields`);
    }
  }
  const fittedSoul = fitDef(personalizationDefinitions.find(t => t.name === 'soul_reflect'));
  assert.ok(fittedSoul.inputSchema.properties.action.enum.includes('self_add'));
  assert.ok(fittedSoul.inputSchema.properties.kind.enum.includes('stance'));
});
