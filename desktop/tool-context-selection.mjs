import { TOOL_DISCOVERY_TOOLS } from './scoped-tool-discovery.mjs';

/** Always-on everyday tools kept fixed in tools/list so prompt prefixes stay cache-stable. */
export const CORE_TOOL_NAMES = new Set([
  'workspace_list', 'workspace_read', 'workspace_write', 'workspace_edit', 'workspace_shell',
  'terminal_open', 'terminal_read', 'terminal_input', 'terminal_resize', 'terminal_close',
  'memory_note', 'memory_recall',
  'conversation_find', 'conversation_read', 'conversation_zoom', 'conversation_set_title',
  'ask_user_question', 'ask_user_question_async', 'followup_update', 'task_brief',
  'task_status', 'task_steer',
  'outcome_verify', 'app_inspect',
  'tool_discover', 'tool_details', 'tool_pack', 'exomina_call',
  'request_permission', 'request_tools',
]);

export const TOOL_PACK_LABELS = Object.freeze({
  browser: 'Shared web browser (open, snapshot, inspect, click, type, tabs)',
  research: 'Public research & GitHub (repos, papers, arXiv, issues, PRs)',
  computer: 'Desktop screenshots, input & Cua Driver',
  analysis: 'App analysis & Ghidra reverse engineering',
  notes: 'Scratchpad notes, imported archives & deep memory/chat history',
  media: 'Image generation/reading & WAV audio inspection',
  models: 'Helper models, delegation, handoffs & personalization',
  cloud: 'Codex Cloud, isolated workers, Discord & git worktrees',
  app: 'App settings control, updates, features, skills & pipelines',
  extensions: 'Connected MCP extensions & sandboxed Feature tools',
});

export function packForTool(name) {
  const n = String(name || '');
  if (CORE_TOOL_NAMES.has(n)) return 'core';
  if (n.startsWith('browser_')) return 'browser';
  if (n === 'research_search' || n.startsWith('github_')) return 'research';
  if (n.startsWith('desktop_') || n.startsWith('external_cua_')) return 'computer';
  if (n.startsWith('analysis_') || n.startsWith('ghidra_')) return 'analysis';
  if (n.startsWith('notes_') || n.startsWith('archive_') || n.startsWith('memory_') || n.startsWith('conversation_')) return 'notes';
  if (n.startsWith('image_') || n === 'audio_inspect') return 'media';
  if (n.startsWith('model_') || ['handoff_save', 'soul_reflect', 'personalization_update', 'task_refine', 'verification_journeys'].includes(n)) return 'models';
  if (n.startsWith('codex_cloud_') || n.startsWith('worker_') || n === 'discord_message' || n === 'task_workspace') return 'cloud';
  if (n === 'app_control' || n.startsWith('app_update_') || n === 'app_restart_to_update' || ['extension_add', 'feature_package', 'skill_library', 'tool_pipeline', 'spending_preview', 'request_user_input', 'request_user_input_async', 'question_update', 'report_exomina_issue', 'issue_inbox'].includes(n)) return 'app';
  return 'extensions';
}

export function summarizeToolPacks(tools = []) {
  const groups = new Map();
  for (const tool of tools) {
    const id = packForTool(tool?.name);
    if (id === 'core') continue;
    let entry = groups.get(id);
    if (!entry) {
      entry = { id, label: TOOL_PACK_LABELS[id] || id, count: 0, sample: [] };
      groups.set(id, entry);
    }
    entry.count++;
    if (entry.sample.length < 4) entry.sample.push(tool.name);
  }
  const order = Object.keys(TOOL_PACK_LABELS);
  return [...groups.values()].sort((a, b) => {
    const ai = order.indexOf(a.id), bi = order.indexOf(b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.id.localeCompare(b.id);
  });
}

/** Keep a fixed core + sticky packs in eager tools/list when the full catalog is large (>30).
 * Deferred tools stay callable in one step via tool_pack + exomina_call (or directly). */
export function selectEagerToolDefinitions(tools = [], { stickyPacks = [], threshold = 30 } = {}) {
  const list = Array.isArray(tools) ? tools : [];
  if (list.length <= threshold) {
    return { eager: list, deferred: [], packs: [] };
  }
  const sticky = new Set(stickyPacks);
  const eager = [], deferred = [];
  for (const tool of list) {
    const pack = packForTool(tool?.name);
    if (pack === 'core' || sticky.has(pack)) eager.push(tool);
    else deferred.push(tool);
  }
  return { eager, deferred, packs: summarizeToolPacks(deferred) };
}

export function formatToolPackDirectory(packs = []) {
  if (!Array.isArray(packs) || !packs.length) return '';
  const summary = packs.map(p => `${p.id} (${p.count}: ${p.label})`).join('; ');
  return `\nOn-demand tool packs available in this chat (call tool_pack with pack name to load exact schemas in one step, then invoke via exomina_call under normal permissions): ${summary}.\n`;
}

const tokens = text => [...new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])];
const domains = [['file','folder','directory','workspace'], ['web','website','page','browser'], ['chat','conversation','message'], ['schedule','calendar','reminder'], ['image','picture','photo']];
const definition = ({ name, description, inputSchema }) => structuredClone({ name, description, inputSchema });
/** snapshot must come from ScopedToolDiscovery.snapshot, never the raw catalog.
 * Discovery's two own metadata tools are deliberately excluded by snapshot();
 * restore those built-in scope-bound endpoints, not arbitrary catalog entries.
 * Mandatory tools take precedence over the soft cap. Unknown mandatory names
 * fail closed instead of expanding the permitted catalog. */
export function selectToolContext(snapshot, { request = '', explicit = [], alwaysOn = [], cap = 8 } = {}) {
  if (!snapshot?.scope || !snapshot.revision || !Array.isArray(snapshot.tools)) throw Error('Scoped snapshot required.');
  if (!Number.isSafeInteger(cap) || cap < 0) throw Error('Invalid tool cap.');
  const catalog = [...snapshot.tools, ...TOOL_DISCOVERY_TOOLS];
  const byName = new Map(catalog.map(t => [t.name, t]));
  const mandatory = new Set([...explicit, ...alwaysOn, ...TOOL_DISCOVERY_TOOLS.map(t => t.name)]);
  for (const name of mandatory) if (!byName.has(name)) throw Error('Required tool is outside the permitted scope: ' + name);
  for (const tool of catalog) if (String(request).includes(tool.name)) mandatory.add(tool.name);
  const terms = new Set(tokens(request));
  for (const group of domains) if (group.some(t => terms.has(t))) for (const t of group) terms.add(t);
  const ranked = catalog.map(tool => ({ tool, score: [...terms].reduce((n, t) => n + (tool.name.toLowerCase().includes(t) ? 4 : tool.description.toLowerCase().includes(t) ? 1 : 0), 0) }))
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  const names = new Set(mandatory);
  for (const { tool, score } of ranked) if (score > 0 && names.size < cap) names.add(tool.name);
  const selected = catalog.filter(t => names.has(t.name)).map(definition);
  const deferredCount = catalog.length - selected.length;
  const matchingDeferredCount = ranked.filter(t => t.score > 0 && !names.has(t.tool.name)).length;
  return { scope: snapshot.scope, revision: snapshot.revision, selected, deferredCount, matchingDeferredCount,
    disclosure: `${selected.length} tools selected; ${deferredCount} deferred (${matchingDeferredCount} matching). Use tool_discover/tool_details or an exact tool name; ordinary authorization still applies.` };
}
export function assertToolSelection(selection, snapshot) {
  if (selection.scope !== snapshot.scope || selection.revision !== snapshot.revision) throw Error('Stale tool selection; rebuild from the current scoped catalog.');
}
/** Resolve both initial and deferred names against a FRESH scoped snapshot.
 * Returns metadata, never executes or authorizes a call. */
export async function resolveSelectedTool(discovery, conversationId, selection, name) {
  const snapshot = await discovery.snapshot(conversationId);
  assertToolSelection(selection, snapshot);
  const tool = [...snapshot.tools, ...TOOL_DISCOVERY_TOOLS].find(t => t.name === name);
  if (!tool) throw Error('Tool unavailable in this scope.');
  return definition(tool);
}
