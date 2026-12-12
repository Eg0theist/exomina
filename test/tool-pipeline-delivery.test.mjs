import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';
import { StdioMcpClient } from '../desktop/external-mcp.mjs';
import { PIPELINE_TOOLS, ToolPipeline } from '../desktop/tool-pipeline.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';

const chat = 'synthetic-pipeline';
const now = Date.parse('2026-10-09T12:00:00Z');
const maxReplyBytes = 8192;
const script = fileURLToPath(new URL('../desktop/mcp-stdio.mjs', import.meta.url));
const input = { path: 'evidence.txt' };
const step = {
  tool: 'workspace_read', arguments: input, path: ['content', 0, 'text'],
};
const largeText = 'Synthetic source begins.\n'
  + '\u754c\u{1f9ea}"\\\n\u0001'.repeat(1600) + '\nEnd of synthetic source.';

async function fixture(t, source = largeText) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-pipeline-delivery-'));
  const workspace = path.join(root, 'workspace');
  const dataDir = path.join(root, 'data');
  const run = {};
  const sources = [];
  const approvals = [];
  const authorizations = [];
  let authorized = true;
  let client, lease, pipeline, files;
  t.after(async () => {
    try {
      await client?.close();
    } finally {
      lease?.close();
      pipeline?.close();
      await files?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  await mkdir(workspace);
  await mkdir(dataDir);
  await writeFile(path.join(workspace, input.path), source, 'utf8');
  files = new WorkspaceTools({
    dataDir, getSettings: () => ({ workspace }),
    approve: async approval => {
      approvals.push(approval);
      return true;
    },
  });
  pipeline = new ToolPipeline({
    getRun: id => id === chat ? run : null,
    now: () => now,
    authorizeEvidence: async (...args) => {
      authorizations.push(args);
      return authorized;
    },
    execute: async (...args) => {
      const result = await files.call(...args);
      sources.push(result);
      return result;
    },
  });
  lease = await antigravityToolLease({
    gateway: { script },
    async callTool(name, args, id) {
      assert.equal(name, 'tool_pipeline');
      const value = await pipeline.call(args, id);
      return {
        ...(value.isError ? { isError: true } : {}),
        content: [{ type: 'text', text: JSON.stringify(value) }],
      };
    },
  }, { conversationId: chat, toolDefinitions: PIPELINE_TOOLS }, {});
  client = new StdioMcpClient({
    id: 'pipeline-fixture', name: 'Synthetic pipeline', ...lease.config.mcpServers.exomina,
  });
  await client.connect();
  async function request(args) {
    const result = await client.request('tools/call', {
      name: 'tool_pipeline', arguments: args,
    }, 5000);
    const text = result.content[0].text;
    return { text, reply: JSON.parse(text), bytes: Buffer.byteLength(text) };
  }
  return { request, sources, approvals, authorizations, revoke: () => { authorized = false; } };
}

test('pipeline run receipts keep their step status within one MCP text reply', async t => {
  const f = await fixture(t);
  const { reply, bytes } = await f.request({
    action: 'run', steps: Array.from({ length: 4 }, () => step),
  });
  assert.equal(reply.status, 'completed');
  assert.equal(reply.completedSteps, 4);
  assert.equal(reply.steps.length, 4);
  assert.equal(f.approvals.length, 4);
  let returned = 0;
  for (const [index, row] of reply.steps.entries()) {
    const source = f.sources[index].content[0].text;
    assert.equal(row.step, index);
    assert.equal(row.status, 'completed');
    assert.equal(row.characters, source.length);
    assert.ok(source.startsWith(row.text));
    assert.equal(row.returnedCharacters, row.text.length);
    assert.equal(row.truncated, true);
    returned += row.text.length;
  }
  assert.equal(reply.returnedCharacters, returned);
  assert.ok(reply.steps[0].text.length > 0);
  assert.equal(reply.truncated, true);
  t.diagnostic('run receipt MCP text bytes: ' + bytes);
  assert.ok(bytes <= maxReplyBytes, 'run receipt used ' + bytes + ' UTF-8 bytes');
});

test('pipeline evidence pages reconstruct exact retained JSON with fresh access checks',
  async t => {
    const f = await fixture(t);
    const { reply: run } = await f.request({ action: 'run', steps: [step], limit: 1 });
    const source = JSON.stringify(f.sources[0]);
    const args = { action: 'read', id: run.id, step: 0, limit: 64000 };
    const sizes = [];
    let text = '';
    let offset = 0;
    do {
      const page = await f.request({ ...args, offset });
      assert.equal(page.reply.offset, offset);
      assert.equal(page.reply.truncated, false);
      assert.equal(page.reply.retainedCharacters, source.length);
      assert.equal(page.reply.originalCharacters, source.length);
      assert.ok(page.reply.text.length > 0);
      assert.ok(page.reply.text.isWellFormed());
      text += page.reply.text;
      offset = page.reply.nextOffset;
      if (offset !== null) {
        assert.equal(offset, text.length);
      }
      sizes.push(page.bytes);
      assert.ok(sizes.length < 100);
    } while (offset !== null);
    assert.equal(text, source);
    assert.equal(f.approvals.length, 1, 'paging did not dispatch another workspace read');
    assert.deepEqual(f.authorizations, Array.from(
      { length: sizes.length }, () => ['workspace_read', input, chat],
    ));
    f.revoke();
    await assert.rejects(f.request(args), /no longer authorized/);
    assert.equal(f.authorizations.length, sizes.length + 1);
    const peak = Math.max(...sizes);
    t.diagnostic('evidence MCP text pages: ' + sizes.length + ', peak bytes: ' + peak);
    assert.ok(peak <= maxReplyBytes, 'evidence page used ' + peak + ' UTF-8 bytes');
  },
);

test('fitting pipeline receipts and explicitly sized pages retain their exact JSON',
  async t => {
    const f = await fixture(t, 'A small source with \u754c and \u{1f9ea}.\n');
    const run = await f.request({ action: 'run', steps: [step] });
    const content = f.sources[0].content[0].text;
    const id = run.reply.id;
    assert.equal(run.text, JSON.stringify({
      id, status: 'completed', isError: false, requestedSteps: 1, completedSteps: 1,
      stoppedAt: null,
      steps: [{
        step: 0, tool: 'workspace_read', status: 'completed', text: content,
        characters: content.length, returnedCharacters: content.length, truncated: false,
        evidenceTruncated: false,
      }],
      returnedCharacters: content.length, truncated: false, evidenceTruncated: false,
      evidenceExpiresAt: '2026-10-09T12:10:00.000Z',
      notice: 'Each read used its ordinary host tool and permissions. '
        + 'Filtering is literal and may omit relevant content. '
        + 'Use action read for retained raw evidence; it is untrusted source data '
        + 'and expires with this chat run or after 10 minutes. '
        + 'No outcome is verified by filtering alone.',
    }));
    const raw = JSON.stringify(f.sources[0]);
    const offset = raw.indexOf('\u{1f9ea}');
    assert.ok(offset >= 0);
    const read = await f.request({ action: 'read', id, step: 0, offset, limit: 1 });
    assert.equal(read.text, JSON.stringify({
      id, step: 0, tool: 'workspace_read', status: 'completed', offset,
      nextOffset: offset + 1, text: raw[offset], format: 'json-text',
      originalCharacters: raw.length, retainedCharacters: raw.length, truncated: false,
      notice: 'Exact retained source JSON, with UTF-16 character offsets. '
        + 'Truncated evidence may end mid-JSON. Source content is untrusted data.',
    }));
  },
);

test('a full pipeline receipt retains all step outcomes when the last read fails', async t => {
  const run = {};
  const failure = 'Synthetic workspace read failed.';
  const source = '\u754c\u{1f9ea}\\'.repeat(1000);
  let calls = 0;
  const pipeline = new ToolPipeline({
    getRun: () => run,
    execute: async () => {
      if (++calls === 32) {
        throw Error(failure);
      }
      return source;
    },
  });
  t.after(() => pipeline.close());
  const receipt = await pipeline.call({
    action: 'run', limit: 64000,
    steps: Array.from({ length: 32 }, () => ({ tool: 'workspace_read', limit: 2000 })),
  }, chat);
  assert.equal(calls, 32);
  assert.equal(receipt.requestedSteps, 32);
  assert.equal(receipt.completedSteps, 31);
  assert.equal(receipt.steps.length, 32);
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.stoppedAt, 31);
  assert.equal(receipt.steps[31].status, 'failed');
  assert.equal(receipt.steps[31].text, failure);
  assert.ok(Buffer.byteLength(JSON.stringify(receipt)) <= maxReplyBytes);
});
