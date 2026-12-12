import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { ClaudeStreamInput, cachedTextBlocks } from '../desktop/claude-stream-input.mjs';
import { chatViewBlocks } from '../desktop/chat-memory-context.mjs';

const IMAGE = { mimeType: 'image/png', dataBase64: 'aW1hZ2U=' };
function lane(t) {
  const stream = new PassThrough(), frames = [];
  stream.on('data', data => frames.push(JSON.parse(data.toString())));
  const input = new ClaudeStreamInput({ stream, isActive: () => true, sessionId: () => '' });
  t.after(() => { input.close(); stream.destroy(); });
  return { input, frames };
}
// The shape main.mjs builds: instructions, the chat view in four-line blocks
// (the last whole one marked), then the per-turn rest, itself marked.
function assembled(lineCount) {
  const lines = Array.from({ length: lineCount }, (_, index) => `${index}+1|summary ${index}`);
  const blocks = [{ text: 'Stable instructions.\n' }, ...chatViewBlocks(lines), { text: 'Time: now.\nCurrent user request:\nHi', cache: true }];
  return { prompt: blocks.map(block => block.text).join(''), blocks };
}
const marked = content => content.filter(block => block.cache_control);

test('a new Claude session sends the assembled blocks with one marker after the stable prefix', async t => {
  const { input, frames } = lane(t), { prompt, blocks } = assembled(10);
  await input.send({ prompt, images: [IMAGE], initial: true, blocks });
  const content = frames[0].message.content, text = content.filter(block => block.type === 'text');
  assert.equal(text.map(block => block.text).join(''), prompt, 'the model still receives the exact prompt');
  assert.equal(marked(content).length, 1, 'one marker leaves room for the runtime\'s own within the API limit of four');
  assert.deepEqual(marked(content)[0].cache_control, { type: 'ephemeral', ttl: '1h' }, 'the pinned runtime rejects a shorter lifetime before its own markers');
  assert.equal(marked(content)[0].text, '4+1|summary 4\n5+1|summary 5\n6+1|summary 6\n7+1|summary 7\n', 'the marker sits on the last whole chat-view block');
  assert.equal(text.at(-1).cache_control, undefined, 'the final per-turn block is never marked');
  assert.equal(content.at(-1).type, 'image', 'images still follow the text');
});

test('the next turn keeps every earlier block byte-identical, so the cached boundary is found again', () => {
  const first = assembled(10), next = assembled(13);
  const a = cachedTextBlocks(first.prompt, first.blocks), b = cachedTextBlocks(next.prompt, next.blocks);
  const boundary = a.findIndex(block => block.cache_control);
  assert.deepEqual(b.slice(0, boundary + 1).map(block => block.text), a.slice(0, boundary + 1).map(block => block.text));
  assert.ok(b.findIndex(block => block.cache_control) > boundary, 'the marker moves forward as the view grows');
});

test('mismatched, oversized or unmarked blocks fall back to the single text block', () => {
  const { prompt, blocks } = assembled(10), single = [{ type: 'text', text: prompt }];
  assert.deepEqual(cachedTextBlocks(prompt, undefined), single);
  assert.deepEqual(cachedTextBlocks(prompt + 'x', blocks), [{ type: 'text', text: prompt + 'x' }], 'blocks that do not reproduce the prompt are ignored');
  assert.deepEqual(cachedTextBlocks(prompt, [{ text: prompt, cache: true }]), single, 'a lone final block is not marked');
  assert.deepEqual(cachedTextBlocks(prompt, blocks.map(({ text }) => ({ text }))), single);
  assert.deepEqual(cachedTextBlocks('x'.repeat(1001), Array.from({ length: 1001 }, () => ({ text: 'x', cache: true }))), [{ type: 'text', text: 'x'.repeat(1001) }]);
  assert.deepEqual(cachedTextBlocks(prompt, [{ text: prompt, cache: 'yes' }]), single);
});

test('follow-ups into a running turn stay a single text block', async t => {
  const { input, frames } = lane(t), { prompt, blocks } = assembled(10);
  input.send({ prompt: 'Also check the logs.', messageId: 'f1', blocks });
  assert.deepEqual(frames[0].message.content, [{ type: 'text', text: 'Also check the logs.' }]);
  void prompt;
});
