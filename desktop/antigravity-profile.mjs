import { mkdir, writeFile, lstat, realpath, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const ANTIGRAVITY_SETTINGS = Object.freeze({
  useG1Credits: false,
  permissions: {
    allow: ['mcp(exomina/*)'],
    deny: ['read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'command(*)', 'unsandboxed(*)'],
  },
});

/** Interactive ACP profile settings: keep Antigravity's built-in tools enabled
 * (matching Google's ACP terms) while forcing every file, command, and URL action
 * through ACP session/request_permission so Exomina's PermissionPolicy and Private/
 * path guard remain the single source of truth. */
export const ANTIGRAVITY_ACP_SETTINGS = Object.freeze({
  useG1Credits: false,
  agentMode: '',
  toolPermission: 'request-review',
  permissions: {
    allow: ['mcp(exomina/*)'],
    ask: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)'],
    deny: ['unsandboxed(*)'],
  },
});

const equalPath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const prepared = new Map(), turns = new Map(), blockedProfiles = new Map(), startGates = new Map();
const profileKey = home => process.platform === 'win32' ? home.toLowerCase() : home;
const LANES = 'antigravity-lanes', LANE = /^[a-f0-9]{24}$/;
const baseHome = dataDir => path.resolve(dataDir, 'antigravity-home');
const lanesRoot = dataDir => path.resolve(dataDir, LANES);

/** A lane is one chat's own CLI profile folder. Google's CLI reads its tool
 * setup from the profile, so separate folders let separate chats run at the
 * same time without seeing each other's tools. The Google sign-in itself lives
 * in the operating system's credential store and is shared by every folder. */
export function antigravityLaneId(value) { return createHash('sha256').update('exomina-antigravity-lane\0' + String(value)).digest('hex').slice(0, 24); }
/** A session started in a lane can only be resumed there, so its saved ID names the lane. */
export function antigravityLaneSession(lane, id) { return lane && id ? lane + '~' + id : id; }
export function parseAntigravitySession(value) {
  const match = /^([a-f0-9]{24})~([^\s~]+)$/.exec(typeof value === 'string' ? value : '');
  return match ? { lane: match[1], id: match[2] } : { lane: null, id: value ? String(value) : undefined };
}
function laneHome(dataDir, lane) {
  if (!LANE.test(lane || '')) throw new Error('Antigravity lane is invalid.');
  return path.join(lanesRoot(dataDir), lane);
}
/** Homes under this data directory that currently hold or await a turn. */
function busyHomes(dataDir) {
  const base = profileKey(baseHome(dataDir)), root = profileKey(lanesRoot(dataDir)) + path.sep;
  return [...turns.keys()].filter(key => key === base || key.startsWith(root));
}
async function verifyDirectory(directory) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || !equalPath(path.resolve(directory), await realpath(directory))) throw new Error('Antigravity configuration must use an ordinary Exomina-owned directory.');
}
async function ownedDirectory(directory) { await mkdir(directory, { recursive: true, mode: 0o700 }); await verifyDirectory(directory); }
async function configFile(file, value) {
  try { const info = await lstat(file); if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('Antigravity configuration cannot use a redirected file.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await writeFile(file, JSON.stringify(value), { mode: 0o600 });
}

/** HOME is a fresh protected Exomina profile, authenticated only by Google's
 * own CLI flow. No existing Google files or credentials are read or copied. */
export async function prepareAntigravityProfile(dataDir, lane) {
  const home = lane ? laneHome(dataDir, lane) : baseHome(dataDir);
  const key = profileKey(home);
  if (!prepared.has(key)) {
    const ready = (async () => {
      for (const directory of [...(lane ? [lanesRoot(dataDir)] : []), home, path.join(home, '.gemini', 'antigravity-cli'), path.join(home, '.gemini', 'config')]) await ownedDirectory(directory);
      await configFile(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), ANTIGRAVITY_SETTINGS);
      await configFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), { mcpServers: {} });
      return home;
    })().catch(error => { prepared.delete(key); throw error; });
    prepared.set(key, ready);
  }
  return prepared.get(key);
}

/** Removes Exomina's Gemini profile folders. The Google sign-in itself lives in the
 * operating system's credential store and survives this; only the CLI's interactive
 * /logout clears it (AntigravityProvider.signOutOfGoogle). */
export async function resetAntigravityProfile(dataDir) {
  const home = baseHome(dataDir), key = profileKey(home), root = lanesRoot(dataDir);
  if (busyHomes(dataDir).length) throw new Error('Stop the Gemini reply or close its sign-in window before signing out.');
  // Every chat's own folder goes too: their saved sessions belong to the sign-in being removed.
  try { await verifyDirectory(root); await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const laneKey of [...prepared.keys()]) if (laneKey.startsWith(profileKey(root) + path.sep)) prepared.delete(laneKey);
  try { await verifyDirectory(home); } catch (error) { if (error.code === 'ENOENT') { prepared.delete(key); return false; } throw error; }
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  prepared.delete(key);
  return true;
}

/** Removes one chat's own folder, for example when the chat is deleted. A folder in use is left alone. */
export async function removeAntigravityLane(dataDir, lane) {
  const home = laneHome(dataDir, lane), key = profileKey(home);
  if (turns.has(key) || blockedProfiles.has(key)) return false;
  try { await verifyDirectory(lanesRoot(dataDir)); await verifyDirectory(home); } catch (error) { if (error.code === 'ENOENT') { prepared.delete(key); return false; } throw error; }
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  prepared.delete(key);
  return true;
}
export function antigravityLaneBusy(dataDir, lane) { return turns.has(profileKey(laneHome(dataDir, lane))); }
export async function antigravityLaneExists(dataDir, lane) {
  try { await verifyDirectory(laneHome(dataDir, lane)); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

/** Login-renewal guard. Each CLI process checks, and when needed renews, the
 * shared Google sign-in while it starts. Processes therefore start one at a
 * time: the next one launches only after the previous one reports it is up,
 * exits, or the hold limit passes. Returns the release function. */
export async function acquireAntigravityStart(dataDir, { holdMs = 20000, state } = {}) {
  const key = profileKey(path.resolve(dataDir)), previous = startGates.get(key) || Promise.resolve();
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const chained = previous.then(() => gate);
  startGates.set(key, chained);
  chained.then(() => { if (startGates.get(key) === chained) startGates.delete(key); });
  let timer;
  const release = () => { clearTimeout(timer); open(); };
  if (state) {
    // A turn stopped while it waits never launches, and never holds up the ones behind it.
    const earlier = state.adapterCancel;
    const stoppedWaiting = new Promise((_, reject) => { state.adapterCancel = () => { earlier?.(); reject(new Error('Stopped.')); }; });
    try { if (state.cancelled) throw new Error('Stopped.'); await Promise.race([previous, stoppedWaiting]); if (state.cancelled) throw new Error('Stopped.'); }
    catch (error) { release(); throw error; }
    finally { state.adapterCancel = earlier || null; }
  } else await previous;
  timer = setTimeout(open, holdMs); timer.unref?.();
  return release;
}

export const ANTIGRAVITY_NO_BROWSER = 'exomina-opens-google-sign-in';

/** What the CLI's first-run setup saves when it is finished (CLI 1.5.15). A profile
 * without it opens the colour-scheme and terms screens before anything else. */
export const ANTIGRAVITY_SETUP_DONE = Object.freeze({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true });

/** Lets the interactive CLI go straight to its prompt in an Exomina-owned profile:
 * first-run setup marked done, and the profile folder itself trusted (the CLI
 * otherwise asks "Do you trust the contents of this project?" and waits). Only the
 * sign-out uses this, and the profile is removed right after. The setup's data-use
 * choice is saved with the Google account, not here, so nothing is decided for the
 * person. */
export async function markAntigravitySetupDone(home) {
  const cli = path.join(home, '.gemini', 'antigravity-cli'), cache = path.join(cli, 'cache');
  await verifyDirectory(home); await ownedDirectory(cache);
  await configFile(path.join(cache, 'onboarding.json'), ANTIGRAVITY_SETUP_DONE);
  await configFile(path.join(cli, 'settings.json'), { ...ANTIGRAVITY_SETTINGS, trustedWorkspaces: [path.resolve(home)] });
}

/** Go's runtime refuses to start when GODEBUG names a setting it has removed. */
export const antigravityTlsSwitchRefused = text => /removed GODEBUG "?tlsmlkem\b/i.test(String(text || ''));

export function antigravityEnvironment(base, home, { signIn = false, classicTls = true } = {}) {
  const isolated = { ...base, HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'),
  };
  // SSH variables switch the CLI to Google's remote copy-and-paste sign-in. A
  // desktop host never inherits an unrelated terminal's SSH state.
  for (const key of Object.keys(isolated)) if (['SSH_CLIENT', 'SSH_TTY', 'SSH_CONNECTION'].includes(key.toUpperCase())) delete isolated[key];
  // Left on, the CLI starts a detached background updater on its own schedule,
  // and at once in every new profile folder. That updater has no console, so
  // the `agy --version` check it runs gets a new, visible console: on Windows a
  // terminal window that takes the focus for a moment, over a game or video.
  // The CLI's own switch turns the updater off. It accepts 'true' and ignores
  // '1'. Exomina runs `agy update` itself instead (AntigravityProvider.scheduleUpdate).
  isolated.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  // Google's CLI is a Go program, and Go's TLS offers a post-quantum key share by
  // default, which makes its first handshake message about 1.2 KB larger. Some
  // networks hold or drop that larger message. On 2026-11-23 this PC's
  // post-quantum handshakes to Google took 2.3 seconds or failed after 10 (plain
  // ones about 0.1), the CLI's startup sign-in check retried for minutes and a
  // reply failed with "write EOF". Go's documented switch keeps the classic X25519
  // exchange, which curl and Windows use. A tlsmlkem value the person set
  // themselves is kept. A CLI whose Go runtime no longer accepts the switch
  // refuses to start; the provider then launches it with classicTls false.
  if (classicTls) {
    const godebugKey = Object.keys(isolated).find(key => key.toUpperCase() === 'GODEBUG') || 'GODEBUG';
    const current = String(isolated[godebugKey] || '').trim();
    if (!/(^|,)\s*tlsmlkem\s*=/i.test(current)) isolated[godebugKey] = current ? `${current},tlsmlkem=0` : 'tlsmlkem=0';
  }
  if (signIn) {
    // During sign-in the CLI would open Google's page itself and hand this
    // isolated profile environment to the browser it starts. Exomina opens the
    // same official page with the desktop's own environment instead, so the
    // CLI's launcher finds nothing: BROWSER names no program and the Windows
    // system directory holding its URL launcher is left off PATH. The CLI then
    // just prints the address and keeps waiting for Google's return.
    isolated.BROWSER = ANTIGRAVITY_NO_BROWSER;
    const pathKey = Object.keys(isolated).find(key => key.toUpperCase() === 'PATH');
    if (process.platform === 'win32' && pathKey) isolated[pathKey] = String(isolated[pathKey]).split(';').filter(entry => !/^[a-z]:\\windows\\system32\\?$/i.test(entry.trim())).join(';');
  }
  return isolated;
}

/** The CLI reads its tool setup from its profile folder, so one folder runs one
 * turn at a time, including tool-free helpers. Without a lane the turn uses the
 * shared sign-in profile; with a lane it uses that chat's own folder and runs
 * beside turns in other folders. Sign-in (idleOnly) needs every folder idle,
 * and new turns wait while a sign-in is open. Locks span adapter/manager
 * instances; a queued turn can be stopped before it launches. onWait is told
 * why a turn has to wait ('turn' or 'sign-in') before it starts waiting. */
export async function acquireAntigravityTurn(dataDir, state, { idleOnly = false, lane, onWait } = {}) {
  const home = await prepareAntigravityProfile(dataDir, lane), key = profileKey(home);
  const previous = turns.get(key);
  if (blockedProfiles.has(key)) throw Object.assign(new Error('Antigravity could not confirm that its previous process stopped. Restart Exomina before using this connection again.'), { handoffUnsafe: true });
  if (idleOnly && busyHomes(dataDir).length) throw new Error('Stop the Antigravity reply or close its sign-in window before opening another sign-in.');
  const signIn = lane ? turns.get(profileKey(baseHome(dataDir))) : null;
  const ahead = [previous?.promise, signIn?.exclusive ? signIn.promise : null].filter(Boolean);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const entry = { promise: (previous?.promise || Promise.resolve()).then(() => gate), blocked: false, exclusive: idleOnly };
  if (ahead.length) { try { onWait?.({ reason: previous && !previous.exclusive ? 'turn' : 'sign-in' }); } catch { /* A notice never blocks a turn. */ } }
  turns.set(key, entry);
  entry.promise.then(() => { if (turns.get(key) === entry) turns.delete(key); });
  const unlock = () => { if (blockedProfiles.get(key) === entry) blockedProfiles.delete(key); release(); };
  let cancelWait;
  const cancelled = new Promise((_, reject) => { cancelWait = () => reject(new Error('Stopped.')); });
  state.adapterCancel = cancelWait;
  try { if (state.cancelled) throw new Error('Stopped.'); await Promise.race([Promise.all(ahead), cancelled]); if (state.cancelled) throw new Error('Stopped.'); }
  catch (error) { unlock(); state.adapterCancel = null; throw error; }
  const settingsFile = path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), config = path.join(home, '.gemini', 'config', 'mcp_config.json');
  let closed = false;
  return { path: home,
    async configure(value, settings = ANTIGRAVITY_SETTINGS) {
      await verifyDirectory(home); await verifyDirectory(path.dirname(settingsFile)); await verifyDirectory(path.dirname(config));
      await configFile(settingsFile, settings);
      await configFile(config, value || { mcpServers: {} });
    },
    block() { blockedProfiles.set(key, entry); },
    async close() { if (closed) return; closed = true; try { await verifyDirectory(home); await verifyDirectory(path.dirname(config)); await configFile(config, { mcpServers: {} }); }
      // The holder is done: with nobody queued behind it, the folder is idle at once.
      finally { unlock(); if (turns.get(key) === entry) turns.delete(key); } },
  };
}
