import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ScopedToolDiscovery, TOOL_DISCOVERY_TOOLS, TOOL_PACK_TOOL, EXOMINA_CALL_TOOL_DEFINITION } from '../desktop/scoped-tool-discovery.mjs';
import { selectEagerToolDefinitions, formatToolPackDirectory, packForTool } from '../desktop/tool-context-selection.mjs';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';
import { archiveWakeContext } from '../desktop/archive-context.mjs';
import { SkillLibrary } from '../desktop/skill-library.mjs';
import { hostAction } from '../desktop/permissions.mjs';

const simpleSchema = { type: 'object', properties: { q: { type: 'string' } }, additionalProperties: false };

function largeCatalog() {
  const names = [
    'workspace_list', 'workspace_read', 'workspace_write', 'workspace_edit', 'workspace_shell',
    'terminal_open', 'terminal_read', 'terminal_input', 'terminal_resize', 'terminal_close',
    'memory_note', 'memory_recall', 'conversation_find', 'conversation_read', 'conversation_zoom', 'conversation_set_title',
    'ask_user_question', 'ask_user_question_async', 'followup_update', 'outcome_verify', 'app_inspect',
    'browser_open', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_inspect',
    'analysis_select', 'analysis_read', 'ghidra_status', 'ghidra_query',
    'research_search', 'github_read',
    'notes_list', 'notes_read', 'archive_search',
    'image_read', 'audio_inspect',
    'model_available', 'model_consult', 'model_delegate',
    'codex_cloud_list', 'worker_run',
    'app_control', 'app_update_status', 'skill_library',
    'external_suno_generate',
    ...Array.from({ length: 30 }, (_, i) => `external_cua_action_${i}`),
  ];
  return [
    ...names.map(name => ({ name, description: `Tool ${name}`, inputSchema: simpleSchema })),
    ...TOOL_DISCOVERY_TOOLS,
    TOOL_PACK_TOOL,
    EXOMINA_CALL_TOOL_DEFINITION,
  ];
}

test('selectEagerToolDefinitions keeps a compact fixed core and defers specialized/Cua packs', () => {
  const full = largeCatalog();
  assert.ok(full.length > 70);
  const { eager, deferred, packs } = selectEagerToolDefinitions(full);
  assert.ok(eager.length <= 28, `expected <= 28 eager tools, got ${eager.length}`);
  assert.ok(eager.some(t => t.name === 'workspace_read'));
  assert.ok(eager.some(t => t.name === 'app_inspect'));
  assert.ok(eager.some(t => t.name === 'outcome_verify'));
  assert.ok(eager.some(t => t.name === 'tool_pack'));
  assert.ok(eager.some(t => t.name === 'exomina_call'));
  assert.ok(!eager.some(t => t.name.startsWith('external_cua_')));
  assert.ok(!eager.some(t => t.name.startsWith('browser_')));
  assert.ok(deferred.some(t => t.name === 'browser_open'));
  assert.ok(packs.some(p => p.id === 'computer' && p.count === 30));
  assert.ok(packs.some(p => p.id === 'browser' && p.count === 5));

  // Sticky analysis pack includes analysis & ghidra tools eagerly without changing other packs
  const withAnalysis = selectEagerToolDefinitions(full, { stickyPacks: ['analysis'] });
  assert.ok(withAnalysis.eager.some(t => t.name === 'ghidra_query'));
  assert.ok(!withAnalysis.eager.some(t => t.name.startsWith('external_cua_')));

  const dirText = formatToolPackDirectory(packs);
  assert.match(dirText, /tool_pack/);
  assert.match(dirText, /exomina_call/);
  assert.match(dirText, /browser \(5:/);
  assert.match(dirText, /computer \(30:/);
});

test('ScopedToolDiscovery tool_pack loads an entire permitted pack in one call and respects scope/denials', async () => {
  const full = largeCatalog();
  const denied = new Set(['browser_click']);
  const discovery = new ScopedToolDiscovery({
    getCatalog: () => full,
    getScope: () => 'scope-1',
    getEligible: () => true,
    evaluate: tool => ({ decision: denied.has(tool.name) ? 'deny' : 'ask' }),
  });

  const listed = await discovery.call('tool_pack', { list: true }, 'c1');
  assert.ok(listed.packs.some(p => p.pack === 'browser' && p.count === 4));

  const browserPack = await discovery.call('tool_pack', { pack: 'browser' }, 'c1');
  assert.deepEqual(browserPack.packs, ['browser']);
  assert.equal(browserPack.tools.length, 4);
  assert.ok(browserPack.tools.every(t => t.inputSchema && t.pack === 'browser'));
  assert.ok(!browserPack.tools.some(t => t.name === 'browser_click'), 'denied tool must stay excluded');

  // Permission classification for tool_pack and exomina_call
  assert.equal(hostAction('tool_pack', { pack: 'browser' }).kind, 'read');
  assert.equal(hostAction('exomina_call', { name: 'browser_open', arguments: { url: 'https://example.com' } }).kind, 'browser');
  assert.equal(packForTool('external_cua_click'), 'computer');
});

test('antigravityToolLease trims eager tools/list while keeping deferred tools callable via exomina_call', async t => {
  const full = largeCatalog();
  const dispatched = [];
  const manager = {
    gateway: { script: path.resolve('desktop', 'mcp-stdio.mjs') },
    callTool: async (name, args, id) => {
      dispatched.push({ name, args, id });
      return { content: [{ type: 'text', text: `ran:${name}` }] };
    },
  };
  const state = { conversationId: 'chat-pack', toolDefinitions: full, cancelled: false, turnEnded: false };
  const lease = await antigravityToolLease(manager, state, { inlineImages: true, acpFallback: true, images: [] });
  t.after(() => lease.close());

  assert.ok(lease.toolNames.length <= 28, `expected <= 28 eager ACP tools, got ${lease.toolNames.length}`);
  assert.ok(lease.toolNames.includes('workspace_read'));
  assert.ok(lease.toolNames.includes('tool_pack'));
  assert.ok(lease.toolNames.includes('exomina_call'));
  assert.ok(!lease.toolNames.includes('external_cua_action_0'));

  // Invoke a deferred tool through the gateway's exomina_call endpoint
  const res = await fetch(lease.config.mcpServers.exomina.env.EXOMINA_TOOL_GATEWAY, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + lease.config.mcpServers.exomina.env.EXOMINA_TOOL_TOKEN,
    },
    body: JSON.stringify({
      method: 'tools/call',
      conversationId: 'chat-pack',
      params: { name: 'exomina_call', arguments: { name: 'browser_open', arguments: { q: 'https://example.com' } } },
    }),
  });
  const body = await res.json();
  assert.equal(body.content[0].text, 'ran:browser_open');
  assert.equal(dispatched[0].name, 'browser_open');
});

test('archiveWakeContext filters topic memories by query while keeping core profile/preferences and index', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE documents (id TEXT, provider TEXT, kind TEXT, title TEXT, text TEXT, imported_at TEXT)`);
  const ins = db.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('1', 'claude', 'memory', 'Profile', 'Alex Example, Hamburg, technical content lead.', '2026-10-01');
  ins.run('2', 'claude', 'memory', 'Preferences', 'Avoid em-dashes and sycophancy.', '2026-10-01');
  ins.run('3', 'claude', 'memory', 'Food', 'Likes steaks and crispy sandwiches.', '2026-10-01');
  ins.run('4', 'claude', 'memory', 'Fantasy Novel', 'Dark fantasy novel The Winter Road, characters Alma and Rina.', '2026-10-01');
  ins.run('5', 'claude', 'memory', 'Gaming', 'Plays Dota 2 on AMD 7950X3D and RTX 4090.', '2026-10-01');

  // Unrelated coding query: includes Profile & Preferences, excludes Food/Fantasy/Gaming bodies, lists index
  const codeCtx = archiveWakeContext(db, 12000, { query: 'Fix permissions.mjs and run npm test in Exomina' });
  assert.match(codeCtx, /Alex Example/);
  assert.match(codeCtx, /Avoid em-dashes/);
  assert.doesNotMatch(codeCtx, /crispy sandwiches/);
  assert.doesNotMatch(codeCtx, /Alma and Rina/);
  assert.match(codeCtx, /Other imported memories available via archive_search:.*Fantasy Novel/);

  // Novel query pulls in Fantasy Novel body while still keeping Food out
  const novelCtx = archiveWakeContext(db, 12000, { query: 'Let us edit the Fantasy prologue with Rina' });
  assert.match(novelCtx, /Alma and Rina/);
  assert.doesNotMatch(novelCtx, /crispy sandwiches/);
  db.close();
});

test('SkillLibrary.context ignores stop-words so unrelated SEO skills are not injected into coding turns', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-w1-skills-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lib = new SkillLibrary({
    dir,
    getChat: () => ({ id: 'c1', projectId: null }),
    getSettings: () => ({ memoryEnabled: true }),
    approve: async () => true,
  });
  await lib.init();
  await lib.call({
    action: 'create',
    scope: 'all',
    name: 'blog-refresher',
    description: 'Refresh and improve existing blog posts to outrank competitors. Use when the user wants to update a blog post.',
    tags: ['seo', 'blog'],
    appliesWhen: 'updating blog posts for search rankings',
    instructions: 'Audit the blog post and refresh headings.',
  }, 'c1');

  // Coding request containing stop-words ("Start", "Wave", "of", "the", "audit", "plan", "use", "when") must NOT trigger blog-refresher
  assert.equal(lib.context('c1', { query: 'Start Wave 1 of the 0.8 audit plan when ready' }), '');

  // Actual blog/SEO request DOES inject blog-refresher
  const matched = lib.context('c1', { query: 'Refresh our existing blog post for SEO rankings' });
  assert.match(matched, /blog-refresher/);
});
