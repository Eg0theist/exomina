import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { ImageSupport } from '../desktop/image-support.mjs';
import { PermissionPolicy, hostAction } from '../desktop/permissions.mjs';
import { COUNCIL_TOOLS, COUNCIL_INSTRUCTIONS } from '../desktop/delegation.mjs';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';

// Minimal valid 1x1 RGBA PNG
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function fixture(t, { mode = 'full', rules = [], outsideReadMode } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-council-e-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  const externalDemo = path.join(root, 'ExternalDriveDemo');
  for (const dir of [dataDir, accountsDir, workspace, externalDemo]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(path.join(externalDemo, 'REBUILD_BRIEF.md'), '# Syndicate Hotel Brief\nCheck R3-1.\n', 'utf8');
  await writeFile(path.join(externalDemo, 'R3_1_reference.png'), PNG_1X1);
  await writeFile(path.join(externalDemo, 'not-an-image.png'), 'plain text pretending to be png', 'utf8');
  await writeFile(path.join(workspace, 'in-workspace.png'), PNG_1X1);
  await writeFile(path.join(accountsDir, 'secret.json'), '{"token":"secret"}', 'utf8');
  await writeFile(path.join(accountsDir, 'secret.png'), PNG_1X1);

  let currentMode = mode;
  const approvals = [];
  const policy = new PermissionPolicy({
    getSettings: () => ({ permissionMode: currentMode, permissionRules: rules }),
  });

  const approve = async request => {
    const action = request.action || hostAction(request.tool || 'workspace_read', request.input || {});
    const verdict = policy.evaluate(action, request.conversationId, {
      requireConfirmation: request.requireConfirmation === true,
    });
    approvals.push({ request, verdict });
    if (verdict.decision === 'deny') return false;
    return true;
  };

  const tools = new WorkspaceTools({
    dataDir,
    privateDirs: [accountsDir],
    getSettings: () => ({ workspace, additionalWorkspaces: [] }),
    approve,
    outsideReadMode: outsideReadMode || (id => {
      if (!id) return 'none';
      return policy.modeFor(id) === 'full' ? 'allow' : 'ask';
    }),
  });

  const run = { id: 'run-1' };
  const imageHost = new ImageSupport({
    assets: { get: async () => null, put: async () => null },
    getProviders: () => null,
    getRun: id => (id === 'chat-1' ? run : null),
    getWorkspace: () => workspace,
    getWorkspaceTools: () => tools,
    isConnected: () => false,
    canReadAsset: () => false,
    approve,
    publish: async () => {},
  });

  return {
    root, dataDir, accountsDir, workspace, externalDemo,
    tools, imageHost, policy, approvals,
    setMode: next => { currentMode = next; },
  };
}

test('Full access lets workspace_list and workspace_read inspect explicit absolute paths outside workspace while blocking writes, traversal, Private, and deny rules', async t => {
  const f = await fixture(t, { mode: 'full' });

  // 1. Listing an external folder succeeds without requiring interactive confirmation in Full access
  const listed = JSON.parse((await f.tools.call('workspace_list', { path: f.externalDemo }, 'chat-1')).content[0].text);
  assert.ok(listed.some(entry => entry.name === 'REBUILD_BRIEF.md'));
  assert.equal(f.approvals.at(-1).request.requireConfirmation, undefined);

  // 2. Reading an external file succeeds in Full access
  const read = JSON.parse((await f.tools.call('workspace_read', {
    path: path.join(f.externalDemo, 'REBUILD_BRIEF.md'),
  }, 'chat-1')).content[0].text);
  assert.match(read.text, /Syndicate Hotel Brief/);
  assert.equal(f.approvals.at(-1).request.requireConfirmation, undefined);

  // 3. Writes outside workspace stay strictly blocked even in Full access
  await assert.rejects(
    f.tools.call('workspace_write', { path: path.join(f.externalDemo, 'nope.txt'), text: 'blocked' }, 'chat-1'),
    /outside/i
  );
  await assert.rejects(
    f.tools.call('workspace_edit', {
      path: path.join(f.externalDemo, 'REBUILD_BRIEF.md'),
      old_text: 'Syndicate',
      new_text: 'Edited',
    }, 'chat-1'),
    /outside/i
  );

  // 4. Relative traversal outside workspace stays strictly blocked even in Full access
  const relEscape = path.relative(f.workspace, path.join(f.externalDemo, 'REBUILD_BRIEF.md'));
  await assert.rejects(
    f.tools.call('workspace_read', { path: relEscape }, 'chat-1'),
    /outside/i
  );

  // 5. Private/account stores stay strictly blocked, including via junction from external folder
  await assert.rejects(
    f.tools.call('workspace_read', { path: path.join(f.accountsDir, 'secret.json') }, 'chat-1'),
    /account stores/i
  );
  const linkToPrivate = path.join(f.externalDemo, 'private-link');
  await symlink(f.accountsDir, linkToPrivate, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    f.tools.call('workspace_read', { path: path.join(linkToPrivate, 'secret.json') }, 'chat-1'),
    /account stores/i
  );

  // 6. UNC network paths and reserved Windows device names are refused before filesystem access
  if (process.platform === 'win32') {
    await assert.rejects(
      f.tools.call('workspace_read', { path: '\\\\example-server\\share\\file.txt' }, 'chat-1'),
      /network|device/i
    );
    await assert.rejects(
      f.tools.call('workspace_read', { path: path.join(f.externalDemo, 'CON.txt') }, 'chat-1'),
      /device/i
    );
  }
});

test('Ask mode requires explicit confirmation for outside-workspace reads while in-workspace reads stay automatic, and deny rules still block Full access', async t => {
  const f = await fixture(t, { mode: 'ask' });
  await writeFile(path.join(f.workspace, 'local.txt'), 'inside\n', 'utf8');

  // Inside workspace: no confirmation required
  await f.tools.call('workspace_read', { path: 'local.txt' }, 'chat-1');
  assert.equal(f.approvals.at(-1).request.requireConfirmation, undefined);
  assert.equal(f.approvals.at(-1).verdict.decision, 'allow');

  // Outside workspace in Ask mode: requires confirmation
  await f.tools.call('workspace_read', { path: path.join(f.externalDemo, 'REBUILD_BRIEF.md') }, 'chat-1');
  assert.equal(f.approvals.at(-1).request.requireConfirmation, true);
  assert.equal(f.approvals.at(-1).verdict.decision, 'ask');

  // Deny rule blocks even in Full access mode
  const deniedFixture = await fixture(t, {
    mode: 'full',
    rules: [{ id: 'r1', effect: 'deny', tool: 'workspace_read', match: '*REBUILD_BRIEF*' }],
  });
  await assert.rejects(
    deniedFixture.tools.call('workspace_read', { path: path.join(deniedFixture.externalDemo, 'REBUILD_BRIEF.md') }, 'chat-1'),
    /declined/i
  );
});

test('image_read reads local PNG/JPEG/WebP images by path (inside and outside workspace), validates format, blocks Private, and classifies as read', async t => {
  assert.deepEqual(
    hostAction('image_read', { path: 'E:/KhyraWorkshop/ref.png' }),
    { kind: 'read', tool: 'image_read', target: 'E:/KhyraWorkshop/ref.png' }
  );

  const f = await fixture(t, { mode: 'full' });

  // Local image inside workspace
  const inside = await f.imageHost.call('image_read', { path: 'in-workspace.png' }, 'chat-1');
  assert.equal(inside.content[0].type, 'image');
  assert.equal(inside.content[0].mimeType, 'image/png');
  assert.equal(inside.content[0].data, PNG_1X1.toString('base64'));

  // Local image outside workspace in Full access
  const outside = await f.imageHost.call('image_read', {
    path: path.join(f.externalDemo, 'R3_1_reference.png'),
  }, 'chat-1');
  assert.equal(outside.content[0].type, 'image');
  assert.equal(outside.content[0].mimeType, 'image/png');
  assert.equal(outside.content[0].data, PNG_1X1.toString('base64'));
  assert.equal(f.approvals.at(-1).request.requireConfirmation, undefined);

  // Non-image file disguised with .png extension is refused
  await assert.rejects(
    f.imageHost.call('image_read', { path: path.join(f.externalDemo, 'not-an-image.png') }, 'chat-1'),
    /PNG, JPEG and WebP/i
  );

  // Private image is refused before approval
  await assert.rejects(
    f.imageHost.call('image_read', { path: path.join(f.accountsDir, 'secret.png') }, 'chat-1'),
    /account stores/i
  );

  // Providing both id and path, or neither, is rejected
  await assert.rejects(
    f.imageHost.call('image_read', {}, 'chat-1'),
    /id or .*path/i
  );
  await assert.rejects(
    f.imageHost.call('image_read', { id: 'a'.repeat(64), path: 'in-workspace.png' }, 'chat-1'),
    /not both/i
  );

  // Ask mode requires confirmation for outside-workspace image_read
  f.setMode('ask');
  await f.imageHost.call('image_read', { path: path.join(f.externalDemo, 'R3_1_reference.png') }, 'chat-1');
  assert.equal(f.approvals.at(-1).request.requireConfirmation, true);
  assert.equal(f.approvals.at(-1).verdict.decision, 'ask');
});

test('Council tools include image_read and image_inspect, instructions explain path reads, and Antigravity offload guard covers path-based image_read', async t => {
  assert.ok(COUNCIL_TOOLS.has('image_read'));
  assert.ok(COUNCIL_TOOLS.has('image_inspect'));
  assert.match(COUNCIL_INSTRUCTIONS, /image_read/);
  assert.match(COUNCIL_INSTRUCTIONS, /absolute/i);

  const lease = await antigravityToolLease(
    {
      gateway: { script: 'stub' },
      callTool: async (name, args) => {
        if (name === 'image_read' && args.path) {
          return { content: [{ type: 'image', data: PNG_1X1.toString('base64'), mimeType: 'image/png' }] };
        }
        throw Error('unexpected');
      },
    },
    {
      conversationId: 'chat-1',
      cancelled: false,
      turnEnded: false,
      toolDefinitions: [
        { name: 'image_read', description: 'Read image', inputSchema: { type: 'object' } },
      ],
    },
    {}
  );
  t.after(() => lease.close());

  const rpcUrl = lease.config.mcpServers.exomina.env.EXOMINA_TOOL_GATEWAY;
  const token = lease.config.mcpServers.exomina.env.EXOMINA_TOOL_TOKEN;
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      method: 'tools/call',
      conversationId: 'chat-1',
      params: { name: 'image_read', arguments: { path: 'E:/KhyraWorkshop/R3_1.png' } },
    }),
  });
  const payload = await res.json();
  assert.equal(payload.isError, true);
  const body = JSON.parse(payload.content[0].text);
  assert.equal(body.pixelsDelivered, false);
  assert.equal(body.path, 'E:/KhyraWorkshop/R3_1.png');
});

test('main.mjs wires outsideReadMode on WorkspaceTools, fitLocalImage on ImageSupport, and enforces policy on image_read', async () => {
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /outsideReadMode\s*:/);
  assert.match(main, /fitLocalImage\s*:/);
  assert.match(main, /name==='image_read'\|\|name==='image_inspect'\|\|name==='image_export'/);
});
