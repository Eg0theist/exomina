// Shared allowlist of read-only in-app navigation destinations.
// Zero Node built-ins so both desktop and renderer bundles can import it directly.

export const LIBRARY_TABS = Object.freeze([
  ['projects', 'Library · Projects'],
  ['prompts', 'Library · Saved prompts'],
  ['automations', 'Library · Automations'],
  ['plans', 'Library · Work plans'],
  ['tasks', 'Library · Scheduled tasks'],
  ['rnd', 'Library · R&D mode'],
  ['workflows', 'Library · Workflow runs'],
  ['cloud', 'Library · Codex Cloud'],
]);

export const SETTINGS_SECTIONS = Object.freeze([
  ['general', 'Settings · App behavior'],
  ['updates', 'Settings · Updates'],
  ['about', 'Settings · About Exomina'],
  ['defaults', 'Settings · Default AI'],
  ['models', 'Settings · Models & continuity'],
  ['usage', 'Settings · Usage'],
  ['local-ai', 'Settings · Local AI & background tasks'],
  ['personalization', 'Settings · Personalisation'],
  ['spelling', 'Settings · Spelling'],
  ['marketing', 'Settings · Marketing helper'],
  ['appearance', 'Settings · Appearance'],
  ['sounds', 'Settings · Sounds & notifications'],
  ['voice', 'Settings · Voice'],
  ['permissions', 'Settings · Permissions'],
  ['spending', 'Settings · Agent spending'],
  ['clients', 'Settings · Client workspaces'],
  ['memory', 'Settings · Memory & privacy'],
  ['data', 'Settings · Export & transfer'],
  ['integrations', 'Settings · Tools & sync'],
  ['phone', 'Settings · Phone access'],
  ['messaging', 'Settings · Messaging'],
  ['skills', 'Settings · Shared skills'],
  ['workers', 'Settings · Workers'],
]);

export const COMPOSER_CONTROLS = Object.freeze([
  ['context', 'Chat context'],
  ['council', 'Council seats'],
  ['permissions', 'Chat permissions'],
  ['model', 'Model picker'],
]);

const TOP_PAGES = new Map([
  ['chat', { destination: 'chat', page: 'chat', label: 'Current chat', url: 'exomina://chat' }],
  ['connections', { destination: 'connections', page: 'connections', label: 'AI connections', url: 'exomina://connections' }],
  ['tools', { destination: 'tools', page: 'tools', label: 'Tools', url: 'exomina://tools' }],
  ['memory', { destination: 'memory', page: 'memory', label: 'Memory', url: 'exomina://memory' }],
  ['workbench', { destination: 'workbench', page: 'workbench', label: 'Library', url: 'exomina://library' }],
  ['tutorials', { destination: 'tutorials', page: 'tutorials', label: 'Tutorials', url: 'exomina://tutorials' }],
]);

const DESTINATIONS = new Map();
for (const [id, info] of TOP_PAGES) DESTINATIONS.set(id, Object.freeze(info));
for (const [tab, label] of LIBRARY_TABS) {
  const destination = `workbench:${tab}`;
  DESTINATIONS.set(destination, Object.freeze({ destination, page: 'workbench', tab, label, url: `exomina://library/${tab}` }));
}
for (const [section, label] of SETTINGS_SECTIONS) {
  const destination = `settings:${section}`;
  DESTINATIONS.set(destination, Object.freeze({ destination, page: 'settings', settingsSection: section, label, url: `exomina://settings/${section}` }));
}
for (const [control, label] of COMPOSER_CONTROLS) {
  const destination = `composer:${control}`;
  DESTINATIONS.set(destination, Object.freeze({ destination, page: 'chat', control, label, url: `exomina://composer/${control}` }));
}

export const APP_DESTINATIONS = Object.freeze([...DESTINATIONS.keys()]);

/** Resolve a canonical destination ID (used by app_control and renderer navigation). */
export function parseAppDestination(destination) {
  if (typeof destination !== 'string') return null;
  return DESTINATIONS.get(destination) || null;
}

/**
 * Parse an allowlisted read-only `exomina://` link into a canonical destination.
 * Rejects query strings, fragments, credentials, percent-encoding, unknown segments
 * and any path that could trigger an action rather than passive navigation.
 */
export function parseExominaLink(input) {
  if (typeof input !== 'string' || input.length > 200 || /[\x00-\x20\x7f?#%@\\]/.test(input)) return null;
  const match = input.match(/^exomina:\/\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?\/?$/i);
  if (!match) return null;
  const head = match[1].toLowerCase();
  const tail = match[2] ? match[2].toLowerCase() : '';
  if (head === 'library' || head === 'workbench') {
    if (!tail) return parseAppDestination('workbench');
    return parseAppDestination(`workbench:${tail}`);
  }
  if (head === 'settings') {
    if (!tail) return parseAppDestination('settings:general');
    if (tail === 'connections') return parseAppDestination('connections');
    return parseAppDestination(`settings:${tail}`);
  }
  if (head === 'composer') {
    return tail ? parseAppDestination(`composer:${tail}`) : null;
  }
  if (tail) return null;
  if (head === 'projects') return parseAppDestination('workbench:projects');
  if (head === 'prompts') return parseAppDestination('workbench:prompts');
  if (head === 'automations') return parseAppDestination('workbench:automations');
  if (head === 'schedules' || head === 'tasks') return parseAppDestination('workbench:tasks');
  if (head === 'rnd') return parseAppDestination('workbench:rnd');
  return parseAppDestination(head);
}
