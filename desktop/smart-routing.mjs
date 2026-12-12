// Cross-provider Smart Routing: routes short, simple lookup turns to available
// light-tier models across connected, project-allowed providers while preserving
// the user's chosen flagship model for complex, tool-heavy, or multi-step work.
// Zero Node built-ins so both desktop and tests can import it cleanly.
import { modelTier, backgroundEffort, backgroundApiModel } from './model-tiers.mjs';
import { modelVisible } from './model-preferences.mjs';

const COMPLEX_HINTS = new RegExp([
  '```',
  '\\b[a-z]:\\\\',
  '(^|\\s)[.~]?/[\\w.-]+/',
  'https?://',
  '\\.(m?js|jsx|tsx?|py|json|md|css|html?|ps1|sh|sql|rs|go|cpp|cs|java|yaml|yml|toml)\\b',
  '\\b(implement|refactor|architect|debug|audit|diagnose|investigate|build|package|install|deploy|migrate|rewrite|analyze|analyse|critique|compare|prove|formalize|theorem|chapter|manuscript|comprehensive|deep dive)\\b',
  '\\b(implementier|analysier|überarbeit|programmier|architektur|beweis|kapitel)\\w*\\b',
].join('|'), 'i');

/**
 * Returns true only for short, straightforward conversational / lookup prompts
 * that do not carry tool, coding, file, or deep-reasoning cues.
 */
export function isSimpleLookupTurn({ text = '', attachments = [], lane = 'auto', previousUsedTools = false } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (Array.isArray(attachments) && attachments.length > 0) return false;
  if (lane === 'tools') return false;
  if (previousUsedTools) return false;
  if (clean.length > 260) return false;
  if (clean.split(/\r?\n/).length > 3) return false;
  if (COMPLEX_HINTS.test(clean)) return false;
  return true;
}

const isConnectionReady = conn => Boolean(conn && !conn.checking && conn.available !== false && (conn.connected || conn.configured));

/**
 * Picks a light-tier model across connected providers when Smart Route is enabled
 * and the turn is a simple lookup. Always respects project allow/block rules,
 * model visibility, and usage exhaustion callbacks.
 */
export function chooseSmartRoute({
  enabled = false,
  text = '',
  attachments = [],
  lane = 'auto',
  previousUsedTools = false,
  current = { provider: 'codex', model: 'auto', effort: '' },
  connections = [],
  providerModels = {},
  usage = {},
  allowProvider = () => true,
  usageBlocked = () => false,
  preferences = {},
  council = false,
  privateChat = false,
  background = false,
} = {}) {
  if (!enabled || council || privateChat || background) {
    return { routed: false, target: current, reason: '' };
  }
  if (!isSimpleLookupTurn({ text, attachments, lane, previousUsedTools })) {
    return { routed: false, target: current, reason: '' };
  }
  // If the user already selected a light model, keep it as-is.
  if (current?.model && current.model !== 'auto' && current.model !== 'default' && modelTier(current.model) === 'light') {
    return { routed: false, target: current, reason: '' };
  }

  const readyConnections = (Array.isArray(connections) ? connections : []).filter(
    conn => isConnectionReady(conn) && allowProvider(conn.id)
  );
  // Prefer the active provider first, then other connected providers in deterministic order.
  const orderedProviders = [
    ...readyConnections.filter(c => c.id === current?.provider),
    ...readyConnections.filter(c => c.id !== current?.provider),
  ];

  for (const conn of orderedProviders) {
    const models = Array.isArray(providerModels?.[conn.id]) ? providerModels[conn.id] : [];
    const lightCandidates = models.filter(item =>
      item &&
      item.id &&
      !['auto', 'default'].includes(item.id) &&
      item.available !== false &&
      !item.requiresExplicitSelection &&
      modelVisible(preferences, conn.id, item.id) &&
      modelTier(item) === 'light'
    );

    for (const candidate of lightCandidates) {
      const target = {
        provider: conn.id,
        model: candidate.id,
        effort: backgroundEffort(candidate.efforts),
      };
      if (usageBlocked(usage?.[conn.id], target)) continue;
      return {
        routed: true,
        target,
        label: candidate.label || candidate.id,
        reason: `Quick lookup routed to ${candidate.label || candidate.id}`,
      };
    }

    // API providers that don't expose a full model list still have known light defaults.
    const apiLight = backgroundApiModel(conn.id, current?.provider === conn.id ? current?.model : '');
    if (apiLight) {
      const target = { provider: conn.id, model: apiLight, effort: '' };
      if (!usageBlocked(usage?.[conn.id], target)) {
        return {
          routed: true,
          target,
          label: apiLight,
          reason: `Quick lookup routed to ${apiLight}`,
        };
      }
    }
  }

  return { routed: false, target: current, reason: '' };
}
