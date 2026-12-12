import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizedPath, pathsEqual, pathWithin } from './path-policy.mjs';

const PATH_KEY = /^(?:path|file_?path|notebook_?path|target_?file|absolute_?path|directory_?path|search_?path|cwd|working_?directory|workdir|dir|directory|folder|file|source|destination|dest|from|to|root|grant_?root|grantroot)$/i;
const COMMAND_KEY = /^(?:command|commandline|cmd)$/i;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const PRIVATE_BLOCK_MESSAGE = 'Exomina account stores and app data are outside agent tool access.';

const realpathNative = typeof realpathSync.native === 'function' ? realpathSync.native : realpathSync;

function resolveRealSync(target, pathApi) {
  let current = target;
  const suffix = [];
  for (let depth = 0; depth < 64; depth++) {
    try {
      const real = realpathNative(current);
      return suffix.length ? pathApi.resolve(real, ...suffix.reverse()) : real;
    } catch {
      const parent = pathApi.dirname(current);
      if (parent === current) return target;
      suffix.push(pathApi.basename(current));
      current = parent;
    }
  }
  return target;
}

function expandEnvRefs(raw, { platform = process.platform, env = process.env } = {}) {
  if (typeof raw !== 'string' || !raw || !env) return raw;
  let value = raw;
  if (platform === 'win32') {
    const lookup = key => {
      const target = key.toLowerCase();
      for (const [k, v] of Object.entries(env)) {
        if (k.toLowerCase() === target && typeof v === 'string') return v;
      }
      return null;
    };
    value = value.replace(/%([A-Za-z0-9_()]+)%/g, (full, name) => lookup(name) ?? full);
    value = value.replace(/\$env:([A-Za-z0-9_]+)/gi, (full, name) => lookup(name) ?? full);
    value = value.replace(/\$env:\{([^}]+)\}/gi, (full, name) => lookup(name) ?? full);
  }
  const home = env.HOME || env.USERPROFILE || '';
  if (home) {
    if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) value = home + value.slice(1);
    value = value.replace(/\$HOME(?=$|[\\/\s"'`;|&<>)\]}])|\$\{HOME\}/g, home);
  }
  return value;
}

export function normalizeCandidatePath(raw, { cwd, platform = process.platform, pathApi = path, env = process.env } = {}) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value || value.length > 4096 || value.includes('\0')) return null;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return null;
  value = expandEnvRefs(value, { platform, env });
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value); } catch { return null; }
  } else if (URL_SCHEME.test(value)) {
    return null;
  }
  if (platform === 'win32') {
    if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1);
    if (/^(?:\\\\\?\\|\\\\\.\\|\\\?\?\\)[A-Za-z]:[\\/]/.test(value)) value = value.slice(4);
    else if (/^(?:\/\/\?\/|\/\/\.\/|\/\?\?\/)[A-Za-z]:\//.test(value)) value = value.slice(4);
  }
  if (pathApi.isAbsolute(value)) return pathApi.resolve(value);
  if (cwd && pathApi.isAbsolute(cwd)) return pathApi.resolve(cwd, value);
  return null;
}

function looksLikePath(value) {
  return /(?:^|[\s"'`])(?:file:\/\/|\\\\\?\\|\\\\\.\\|[A-Za-z]:[\\/]|\/[A-Za-z]:[\\/]|\.\.[\\/])/.test(value);
}

function collectInputs(value, out, depth = 0) {
  if (value == null) return;
  if (depth > 5) { out.overflow = true; return; }
  if (out.paths.length >= 256) { out.overflow = true; return; }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (out.paths.length >= 256) { out.overflow = true; return; }
      if (typeof item === 'string') out.paths.push(item);
      else if (item && typeof item === 'object') collectInputs(item, out, depth + 1);
    }
    return;
  }
  if (typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (out.paths.length >= 256) { out.overflow = true; return; }
    if (typeof entry === 'string') {
      if (COMMAND_KEY.test(key)) out.commands.push(entry);
      else if (PATH_KEY.test(key) || looksLikePath(entry)) out.paths.push(entry);
    } else if (Array.isArray(entry)) {
      if (COMMAND_KEY.test(key)) {
        out.commands.push(entry.filter(item => typeof item === 'string').join(' '));
      } else {
        collectInputs(entry, out, depth + 1);
      }
    } else if (entry && typeof entry === 'object') {
      collectInputs(entry, out, depth + 1);
    }
  }
}

function toSlash(value, platform) {
  const s = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMentionsRoot(text, root, allowSubroot, platform) {
  const needle = toSlash(root, platform);
  if (!needle || needle.length < 3) return false;
  let hay = toSlash(text, platform).replace(/file:\/\/\/+/g, '');
  if (allowSubroot) {
    const allowed = toSlash(allowSubroot, platform);
    if (allowed) {
      hay = hay.replace(new RegExp(escapeRegExp(allowed) + '(?=$|/|\\s|["\'`;|&<>)\\]}])', 'g'), '');
    }
  }
  return new RegExp(escapeRegExp(needle) + '(?=$|/|\\s|["\'`;|&<>)\\]}])').test(hay);
}

function extractCommandPaths(command, platform, env) {
  const found = [];
  const seen = new Set();
  const push = candidate => {
    const clean = String(candidate || '').trim().replace(/^["']|["']$/g, '');
    if (!clean || seen.has(clean) || found.length >= 64) return;
    seen.add(clean);
    found.push(clean);
  };
  const source = String(command || '');
  const expanded = expandEnvRefs(source, { platform, env });
  const texts = expanded !== source ? [source, expanded] : [source];
  const absPattern = platform === 'win32'
    ? /(?:"([A-Za-z]:[\\/][^"\r\n]+)"|'([A-Za-z]:[\\/][^'\r\n]+)'|(\/?[A-Za-z]:[\\/][^\s"'`;|&<>)\]}]+))/g
    : /(?:"(\/[^"\r\n]+)"|'([^'\r\n]+)'|(\/[^\s"'`;|&<>)\]}]+))/g;
  // Also catch relative traversals (..\Private, ../Private, ./..., ~\...) and quoted relative paths.
  const relPattern = /(?:"([^"\r\n]*(?:\.\.[\\/]|[\\/]Private\b|\.[\\/][^"\r\n]+|~[\\/][^"\r\n]+))"|'([^'\r\n]*(?:\.\.[\\/]|[\\/]Private\b|\.[\\/][^'\r\n]+|~[\\/][^'\r\n]+))'|((?:~|\.\.?)(?:[\\/][^\s"'`;|&<>)\]}]*)+)|([^\s"'`;|&<>)\]}]*[\\/]Private(?:[\\/][^\s"'`;|&<>)\]}]*)?))/gi;
  for (const text of texts) {
    for (const match of text.matchAll(absPattern)) push(match[1] || match[2] || match[3]);
    for (const match of text.matchAll(relPattern)) push(match[1] || match[2] || match[3] || match[4]);
  }
  return found;
}

/**
 * Shared path boundary protecting Exomina's app data (excluding dataDir/workspace)
 * and account stores across every native provider approval callback (Claude, Codex,
 * Muse, Grok, Antigravity ACP).
 */
export function createPrivatePathGuard({ dataDir, privateDirs = [], platform = process.platform, pathApi = path, env = process.env } = {}) {
  const opts = { platform, pathApi };
  const resolvedData = dataDir ? pathApi.resolve(dataDir) : null;
  const resolvedPrivate = privateDirs.filter(Boolean).map(dir => pathApi.resolve(dir));

  function rootSet() {
    const dataRoots = [];
    if (resolvedData) {
      const real = resolveRealSync(resolvedData, pathApi);
      dataRoots.push({ root: resolvedData, allow: pathApi.join(resolvedData, 'workspace') });
      if (!pathsEqual(real, resolvedData, opts)) {
        dataRoots.push({ root: real, allow: pathApi.join(real, 'workspace') });
      }
    }
    const extraRoots = [];
    for (const dir of resolvedPrivate) {
      if (resolvedData && pathsEqual(dir, resolvedData, opts)) continue;
      extraRoots.push(dir);
      const real = resolveRealSync(dir, pathApi);
      if (!pathsEqual(real, dir, opts)) extraRoots.push(real);
    }
    return { dataRoots, extraRoots };
  }

  function isProtectedPath(candidate, { cwd, accountsOnly = false } = {}) {
    const abs = normalizeCandidatePath(candidate, { cwd, platform, pathApi, env });
    if (!abs) return false;
    const real = resolveRealSync(abs, pathApi);
    const { dataRoots, extraRoots } = rootSet();
    for (const check of [abs, real]) {
      if (!accountsOnly) {
        for (const { root, allow } of dataRoots) {
          if (pathWithin(root, check, opts) && !pathWithin(allow, check, opts)) return true;
        }
      }
      for (const root of extraRoots) {
        if (pathWithin(root, check, opts)) return true;
      }
    }
    return false;
  }

  function isProtectedCommand(command, { cwd, accountsOnly = false } = {}) {
    if (typeof command !== 'string' || !command.trim()) return false;
    const expanded = expandEnvRefs(command, { platform, env });
    const texts = expanded !== command ? [command, expanded] : [command];
    const { dataRoots, extraRoots } = rootSet();
    for (const text of texts) {
      if (!accountsOnly) {
        for (const { root, allow } of dataRoots) {
          if (textMentionsRoot(text, root, allow, platform)) return true;
        }
      }
      for (const root of extraRoots) {
        if (textMentionsRoot(text, root, null, platform)) return true;
      }
    }
    for (const token of extractCommandPaths(command, platform, env)) {
      if (isProtectedPath(token, { cwd, accountsOnly })) return true;
    }
    return false;
  }

  /**
   * Evaluates a tool approval request. Native provider tools (tool names containing
   * a provider dot prefix such as claude.*, codex.*, antigravity.*, grok.*, muse-code.*)
   * are checked against both app dataDir (excluding dataDir/workspace) and privateDirs.
   * Host workspace_shell and interactive terminal tools are checked against privateDirs
   * (account stores).
   */
  function check({ action = {}, input, locations, cwd } = {}) {
    if (action?.host === true) return { blocked: false };
    const tool = String(action?.tool || '');
    const isNative = tool.includes('.');
    const isHostShell = tool === 'workspace_shell' || tool === 'terminal_input' || tool === 'terminal_open';
    if (!isNative && !isHostShell) return { blocked: false };
    const accountsOnly = isHostShell;

    const bag = { paths: [], commands: [], overflow: false };
    if (input && typeof input === 'object') {
      collectInputs(input, bag, 0);
      if (tool === 'terminal_input' && typeof input.text === 'string' && input.text.trim()) {
        bag.commands.push(input.text);
      }
    }
    if (Array.isArray(locations)) collectInputs(locations, bag, 0);
    if (typeof action?.target === 'string' && action.target.trim()) {
      if (action.kind === 'execute') bag.commands.push(action.target);
      else if (action.kind === 'read' || action.kind === 'write') bag.paths.push(action.target);
    }
    if (bag.overflow) {
      return { blocked: true, reason: 'Tool input exceeded Exomina’s path-inspection limit and was refused for safety.' };
    }

    for (const candidate of bag.paths) {
      if (isProtectedPath(candidate, { cwd, accountsOnly })) {
        return { blocked: true, reason: PRIVATE_BLOCK_MESSAGE, matchedPath: candidate };
      }
    }
    for (const command of bag.commands) {
      if (isProtectedCommand(command, { cwd, accountsOnly })) {
        return { blocked: true, reason: PRIVATE_BLOCK_MESSAGE, matchedPath: command.slice(0, 200) };
      }
    }
    return { blocked: false };
  }

  return { check, isProtectedPath, isProtectedCommand, message: PRIVATE_BLOCK_MESSAGE };
}

export { PRIVATE_BLOCK_MESSAGE };