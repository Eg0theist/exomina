// Child process for test/startup-optional-packages.test.mjs. Module hooks
// observe or block three optional packages while the real desktop modules
// load. Prints one JSON result line on stdout.
//   graph: link desktop/main.mjs's static graph, then stop before evaluation.
//   fail:  every optional package fails to resolve with a synthetic code.
//   count: count each package's entry loads across first feature uses.
import {registerHooks} from 'node:module';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const mode = process.argv[2];
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'desktop');
const optional = ['qrcode', 'htmlparser2', '@muse-code/sdk'];
const entries = new Map();
const loads = Object.fromEntries(optional.map(name => [name, 0]));
const loadedPackages = new Set();
let localModules = 0;
const packageOf = url => {
  const parts = decodeURIComponent(url).split('/node_modules/');
  if (parts.length < 2) return null;
  const segments = parts.at(-1).split('/');
  return segments.slice(0, segments[0].startsWith('@') ? 2 : 1).join('/');
};
const virtual = {
  'exo-graph:stop': "throw Object.assign(new Error('graph stop'), {code: 'EXO_GRAPH_STOP'});",
  'exo-graph:entry': `import 'exo-graph:stop';\nimport ${JSON.stringify(pathToFileURL(path.join(desktop, 'main.mjs')).href)};`
};
const syntheticSdk = [
  'export function spawnMspConnection() {',
  "  throw Object.assign(new Error('synthetic MSP spawn'), {code: 'EXO_SYNTHETIC_SPAWN'});",
  '}',
  'export class Session {}',
  'export function readSessionDurability() {}'
].join('\n');

registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(virtual, specifier)) return {url: specifier, shortCircuit: true};
    const name = optional.find(item => specifier === item || specifier.startsWith(item + '/'));
    if (name && mode === 'fail') {
      throw Object.assign(new Error(`Synthetic missing package ${name}`), {
        code: 'EXO_SYNTHETIC_MISSING',
        packageName: name
      });
    }
    const result = next(specifier, context);
    if (name === specifier) entries.set(result.url, name);
    return result;
  },
  load(url, context, next) {
    if (Object.hasOwn(virtual, url)) {
      return {format: 'module', source: virtual[url], shortCircuit: true};
    }
    const owner = packageOf(url);
    if (owner) loadedPackages.add(owner);
    else if (url.startsWith(pathToFileURL(desktop).href + '/')) localModules++;
    const name = entries.get(url);
    if (name) loads[name]++;
    if (name === '@muse-code/sdk' && mode === 'count') {
      return {format: 'module', source: syntheticSdk, shortCircuit: true};
    }
    return next(url, context);
  }
});

const outcome = async action => {
  try {
    return {ok: true, value: await action()};
  } catch (error) {
    return {ok: false, code: error?.code || '', packageName: error?.packageName || '',
      message: String(error?.message || error).slice(0, 200)};
  }
};

async function features(scratch) {
  const imported = await outcome(async () => {
    const [archive, panel, muse, remote, crypto] = await Promise.all([
      import('../../desktop/archive.mjs'),
      import('../../desktop/feature-panel.mjs'),
      import('../../desktop/provider-muse.mjs'),
      import('../../desktop/remote-access.mjs'),
      import('../../desktop/remote-crypto.mjs')
    ]);
    return {archive, panel, muse, remote, crypto};
  });
  if (!imported.ok) return {imported, afterImport: {...loads}};
  const {archive, panel, muse, remote, crypto} = imported.value;
  const afterImport = {...loads};
  let tickets = 0;
  const access = new remote.RemoteAccess({dataDir: scratch, encryption: null, invoke: () => {}});
  Object.assign(access, {
    config: {enabled: true, base: 'https://relay.invalid', deviceId: 'synthetic-desktop'},
    identity: await crypto.generateIdentity(),
    client: {pairingTicket: async () => ({ticket: `ticket-${++tickets}`, expiresInSeconds: 60})},
    refresh: async () => access.status()
  });
  const manager = {prepare: async () => {}, dataDir: scratch, environment: () => ({})};
  const provider = new muse.MuseProvider(manager, {runtimePath: process.execPath});
  const result = {
    imported: {ok: true},
    afterImport,
    archiveText: [await outcome(() => archive.htmlText('<p>first</p>')),
      await outcome(() => archive.htmlText('<p>second</p>'))],
    panel: await outcome(() => panel.featurePanelSource('<p>panel</p>').includes('<p>panel</p>')),
    pairing: [await outcome(async () => (await access.newPairing()).pairing?.image?.slice(0, 22)),
      await outcome(async () => (await access.newPairing()).pairing?.image?.slice(0, 22))],
    muse: await Promise.all([
      outcome(() => provider.open({workspace: scratch, readOnly: true})),
      outcome(() => provider.open({workspace: scratch, readOnly: true}))
    ])
  };
  provider.close();
  return {...result, tickets, pairStored: Boolean(access.pair), afterUse: {...loads}};
}

let report;
if (mode === 'graph') {
  const linked = await outcome(() => import('exo-graph:entry'));
  report = {linked, localModules, packages: [...loadedPackages].sort()};
} else {
  const scratch = await mkdtemp(path.join(tmpdir(), 'exo-optional-packages-'));
  try {
    report = await features(scratch);
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}
process.stdout.write(JSON.stringify(report) + '\n');
