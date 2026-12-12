import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';
import { ANTIGRAVITY_RESULT_BUDGET } from '../desktop/antigravity-results.mjs';

const script = fileURLToPath(new URL('../desktop/mcp-stdio.mjs', import.meta.url));
const image = { mimeType: 'image/png', dataBase64: 'cGl4ZWxz' };

async function fixture(t, overrides = {}) {
  const state = { conversationId: 'antigravity-test', toolDefinitions: [
    { name: 'memory_note', inputSchema: { type: 'object' } },
    { name: 'browser_snapshot', inputSchema: { type: 'object' } },
    { name: 'browser_inspect', inputSchema: { type: 'object' } },
    { name: 'image_read', description: 'Read a saved image.', inputSchema: { type: 'object' } },
    { name: 'model_consult', inputSchema: { type: 'object' } },
    { name: 'request_user_input_async', inputSchema: { type: 'object' } },
    { name: 'request_permission', inputSchema: { type: 'object' } },
  ] };
  const calls = [], manager = { gateway: { script }, callTool: async (name, args, id) => { calls.push({ name, args, id }); return { content: [{ type: 'text', text: name }], structuredContent: { accepted: true } }; } };
  const lease = await antigravityToolLease(manager, state, { images: [image], ...overrides });
  t.after(() => lease?.close());
  const child = lease && spawn(lease.config.mcpServers.exomina.command, lease.config.mcpServers.exomina.args, { env: { ...process.env, ...lease.config.mcpServers.exomina.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => child?.kill());
  let nextId = 0, buffered = '';
  const pending = new Map();
  child?.stdout.on('data', chunk => {
    buffered += chunk;
    let index;
    while ((index = buffered.indexOf('\n')) >= 0) {
      const result = JSON.parse(buffered.slice(0, index)); buffered = buffered.slice(index + 1);
      pending.get(result.id)?.(result);
    }
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId, timer = setTimeout(() => reject(new Error('MCP test timed out.')), 5000);
    pending.set(id, result => { clearTimeout(timer); pending.delete(id); resolve(result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { state, manager, calls, lease, request };
}

test('Antigravity MCP exposes the run allowlist and dispatches browser, memory and question calls through the host', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('initialize')).result.serverInfo.name, 'exomina');
  const tools = (await f.request('tools/list')).result.tools.map(tool => tool.name);
  assert.deepEqual(tools, ['memory_note', 'browser_snapshot', 'browser_inspect', 'image_read', 'model_consult', 'request_user_input_async', 'antigravity_attachment_read']);
  // Listing tools is not using them; a launch that only listed them may still be retried.
  assert.equal(f.lease.used(), false);
  for (const name of ['memory_note','browser_snapshot','request_user_input_async']) {
    const response = await f.request('tools/call', { name, arguments: { test: true } });
    assert.equal(response.result.content[0].text, name);
    assert.deepEqual(response.result.structuredContent, { accepted: true });
  }
  assert.equal(f.calls.length, 3);
  assert.equal(f.lease.used(), true, 'a turn that called a host tool is never repeated');
  assert.ok(f.calls.every(call => call.id === f.state.conversationId));
  assert.ok((await f.request('tools/call', { name: 'workspace_shell', arguments: {} })).error);
  assert.equal(f.calls.length, 3);
});

test('Antigravity attachment tool returns the original supplied pixels without local file access', async t => {
  const f = await fixture(t);
  const result = (await f.request('tools/call', { name: 'antigravity_attachment_read', arguments: { index: 0 } })).result;
  assert.deepEqual(result.content[1], { type: 'image', data: image.dataBase64, mimeType: image.mimeType });
  assert.match(f.lease.imageContext, /imageIndex.*0/);
  for (const args of [{ index: 1 }, { index: -1 }, { index: 0, path: 'C:\\private' }, { index: '0' }]) {
    assert.ok((await f.request('tools/call', { name: 'antigravity_attachment_read', arguments: args })).error);
  }
  assert.equal(f.calls.length, 0);
});

test('cancelled or completed Antigravity turns cannot call their old bridge', async t => {
  for (const ended of ['cancelled', 'turnEnded']) {
    const f = await fixture(t); f.state[ended] = true;
    assert.ok((await f.request('tools/list')).error);
    assert.ok((await f.request('tools/call', { name: 'memory_note', arguments: {} })).error);
    assert.equal(f.calls.length, 0);
    f.lease.close();
  }
});

test('the host permission refusal and image screenshots are preserved in MCP results', async t => {
  const f = await fixture(t);
  f.manager.callTool = async () => ({ isError: true, content: [{ type: 'text', text: 'Browser sharing was declined.' }, { type: 'image', data: 'c2NyZWVuc2hvdA==', mimeType: 'image/png' }] });
  assert.deepEqual((await f.request('tools/call', { name: 'browser_snapshot', arguments: {} })).result, await f.manager.callTool());
});

test('Gemini can pass the exact authorized saved image to the existing visual review tool',async t=>{
  const f=await fixture(t),id='a'.repeat(64);
  f.manager.callTool=async (name,args,chat)=>{
    assert.equal(chat,f.state.conversationId);
    if(name==='image_read'&&args.id===id)return {content:[{type:'image',data:image.dataBase64,mimeType:image.mimeType}]};
    if(name==='model_consult'){
      assert.deepEqual(args.image_ids,[id]);
      return {content:[{type:'text',text:'Visual review result'}]};
    }
    return {isError:true,content:[{type:'text',text:'Image access was denied.'}]};
  };
  const request=(name,args)=>f.request('tools/call',{name,arguments:args}).then(reply=>reply.result);
  const result=await request('image_read',{id});
  assert.equal(result.isError,true);
  assert.ok(result.content.every(block=>block.type==='text'));
  const receipt=JSON.parse(result.content[0].text);
  assert.equal(receipt.pixelsDelivered,false);
  assert.deepEqual(receipt.image_ids,[id]);
  assert.match(receipt.message,/model_consult.*asks the user/);
  const review=await request('model_consult',{image_ids:receipt.image_ids,task:'Inspect the authorized pixels.'});
  assert.equal(review.content[0].text,'Visual review result');
  const denied=await request('image_read',{id:'b'.repeat(64)});
  assert.deepEqual(denied,{isError:true,content:[{type:'text',text:'Image access was denied.'}]});
});

test('tool-free runs expose no MCP lease and reject unsupported direct image input explicitly', async t => {
  const f = await fixture(t, { noTools: true, images: [] });
  assert.equal(f.lease, null);
  await assert.rejects(antigravityToolLease(f.manager, f.state, { noTools: true, images: [image] }), /tool-free helper/);
  await assert.rejects(antigravityToolLease(f.manager, f.state, { images: [{ ...image, mimeType: 'image/svg+xml' }] }), /PNG, JPEG or WebP/);
  await assert.rejects(antigravityToolLease(f.manager, f.state, { images: [{ ...image, dataBase64: 'pixels' }] }), /total at most/);
});

test('a link-heavy page snapshot reaches Gemini inline through the bridge instead of an oversized result', async t => {
  const f = await fixture(t);
  const elements = Array.from({ length: 150 }, (_, index) => ({ index, tag: 'A', text: 'Open role number ' + index, selector: '[data-exomina-node="snap-' + index + '"]', href: 'https://example.test/about/careers/applications/jobs/results/' + String(index).padStart(18, '0') }));
  f.manager.callTool = async (name, args, id) => { f.calls.push({ name, args, id }); return { content: [{ type: 'text', text: JSON.stringify({ url: 'https://example.test/job', text: 'q'.repeat(args.limit), nextOffset: args.limit, elements }) }] }; };
  await f.request('initialize');
  const listed = (await f.request('tools/list')).result.tools.find(tool => tool.name === 'browser_snapshot');
  assert.match(listed.description, /elements_offset/);
  const response = await f.request('tools/call', { name: 'browser_snapshot', arguments: { limit: 3500 } });
  assert.deepEqual(f.calls.at(-1).args, { limit: 3500, include_screenshot: false });
  const text = response.result.content[0].text, page = JSON.parse(text);
  assert.ok(Buffer.byteLength(text, 'utf8') <= ANTIGRAVITY_RESULT_BUDGET, 'the result is small enough to arrive inline');
  assert.equal(page.text.length, 3500);
  assert.equal(page.elementsTotal, 150);
  assert.ok(page.elementsNextOffset > 0);
  const more = JSON.parse((await f.request('tools/call', { name: 'browser_snapshot', arguments: { limit: 1, elements_offset: page.elementsNextOffset } })).result.content[0].text);
  assert.deepEqual(f.calls.at(-1).args, { limit: 1, include_screenshot: false });
  assert.equal(more.elements[0].index, page.elementsNextOffset);
});

test('Antigravity honors explicit browser_snapshot include_screenshot:true and browser_inspect operation:image via saved chat assets', async t => {
  const f = await fixture(t), saved = [];
  const shotId = '1'.repeat(64), imgId = '2'.repeat(64);
  f.manager.saveVisualAsset = async (chatId, block) => {
    saved.push({ chatId, mimeType: block.mimeType, data: block.data });
    return { id: saved.length === 1 ? shotId : imgId, mimeType: block.mimeType };
  };
  f.manager.callTool = async (name, args, chatId) => {
    f.calls.push({ name, args, chatId });
    if (name === 'browser_snapshot') {
      return { content: [
        { type: 'text', text: JSON.stringify({ url: 'https://example.test/post', text: 'Post body', elements: [], screenshot: { available: !!args.include_screenshot } }) },
        ...(args.include_screenshot ? [{ type: 'image', mimeType: 'image/png', data: image.dataBase64 }] : []),
      ] };
    }
    if (name === 'browser_inspect' && args.operation === 'image') {
      return { content: [
        { type: 'text', text: JSON.stringify({ untrusted: true, operation: 'image', pageUrl: 'https://example.test/post', resourceUrl: args.url, mimeType: 'image/png' }) },
        { type: 'image', mimeType: 'image/png', data: image.dataBase64 },
      ] };
    }
    if (name === 'model_consult') {
      return { content: [{ type: 'text', text: 'Reviewed ' + args.image_ids.join(',') }] };
    }
    return { content: [{ type: 'text', text: 'ok' }] };
  };

  // Default snapshot omits screenshot and does not save an asset.
  const textOnly = (await f.request('tools/call', { name: 'browser_snapshot', arguments: {} })).result;
  assert.equal(f.calls.at(-1).args.include_screenshot, false);
  assert.equal(saved.length, 0);
  assert.equal(JSON.parse(textOnly.content[0].text).screenshot.available, false);

  // Explicit include_screenshot:true saves screenshot asset and returns image_ids for approved visual review.
  const withShot = (await f.request('tools/call', { name: 'browser_snapshot', arguments: { include_screenshot: true } })).result;
  assert.equal(f.calls.at(-1).args.include_screenshot, true);
  assert.equal(withShot.content.every(b => b.type === 'text'), true);
  const shotData = JSON.parse(withShot.content[0].text);
  assert.equal(shotData.screenshot.available, true);
  assert.equal(shotData.screenshot.pixelsDelivered, false);
  assert.deepEqual(shotData.screenshot.image_ids, [shotId]);
  assert.match(shotData.screenshot.message, /model_consult/);

  // browser_inspect operation:image saves loaded page image and returns image_ids usable by model_consult.
  const withImg = (await f.request('tools/call', { name: 'browser_inspect', arguments: { operation: 'image', url: 'https://cdn.example.test/d1.png' } })).result;
  assert.equal(withImg.isError, undefined);
  assert.equal(withImg.content.every(b => b.type === 'text'), true);
  const imgData = JSON.parse(withImg.content[0].text);
  assert.equal(imgData.pixelsDelivered, false);
  assert.deepEqual(imgData.image_ids, [imgId]);
  assert.match(imgData.message, /model_consult/);

  const review = (await f.request('tools/call', { name: 'model_consult', arguments: { image_ids: imgData.image_ids, task: 'Read diagram label.' } })).result;
  assert.equal(review.content[0].text, 'Reviewed ' + imgId);
});

test('closing an Antigravity lease settles its native call before host work finishes', {
  timeout: 12000,
}, async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let dispatches = 0;
  f.manager.callTool = async () => {
    dispatches++;
    entered.resolve();
    await release.promise;
    finished.resolve();
    return {content: [{type: 'text', text: 'Held result'}]};
  };

  const pending = f.request('tools/call', {name: 'memory_note'});
  try {
    await Promise.race([
      entered.promise,
      pending.then(() => assert.fail('Native call completed before the tool entered.')),
    ]);
    f.lease.close();
    const reply = await pending;
    assert.equal(reply.id, 1);
    assert.match(reply.error?.message, /connection to Exomina.s tool server dropped/);
    assert.match(reply.error.message, /check its result before repeating/);

    const healthy = await fixture(t);
    const next = await healthy.request('tools/call', {name: 'memory_note'});
    assert.equal(next.result.content[0].text, 'memory_note');

    release.resolve();
    await finished.promise;
    assert.equal(dispatches, 1);
  } finally {
    release.resolve();
  }
});

test('ACP fallback exomina_call stays ultra-compact and safely dispatches allowlisted host tools through the full bridge', async t => {
  const f = await fixture(t, { inlineImages: true, acpFallback: true, images: [] });
  await f.request('initialize');
  const listed = (await f.request('tools/list')).result.tools;
  const dispatchDef = listed.find(tool => tool.name === 'exomina_call');
  assert.ok(dispatchDef, 'ACP lease exposes exomina_call fallback');
  assert.ok(Buffer.byteLength(JSON.stringify(dispatchDef), 'utf8') <= 500, 'exomina_call stays tiny so it is always eager');
  assert.ok(f.lease.toolNames.includes('exomina_call'));

  const ok = await f.request('tools/call', { name: 'exomina_call', arguments: { name: 'browser_snapshot', arguments: { limit: 24000 } } });
  assert.equal(ok.result.content[0].text, 'browser_snapshot');
  assert.deepEqual(f.calls.at(-1), { name: 'browser_snapshot', args: { limit: 8000, include_screenshot: false }, id: f.state.conversationId });

  for (const bad of [
    { name: 'workspace_shell', arguments: {} },
    { name: 'request_permission', arguments: {} },
    { name: 'exomina_call', arguments: { name: 'memory_note' } },
    { name: 'memory_note', arguments: 'not-an-object' },
    { name: '' },
  ]) {
    const res = await f.request('tools/call', { name: 'exomina_call', arguments: bad });
    assert.ok(res.error, `expected error for ${JSON.stringify(bad)}`);
  }
});
