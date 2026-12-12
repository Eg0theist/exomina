import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {verifiedManifest,verifyRuntimeBytes,extractRuntimePackage,runtimeTarget,runtimeProgram,NPM_RUNTIME_KEY,safePackagePath} from '../desktop/connection-runtime-packages.mjs';
import {ConnectionRuntimeUpdates} from '../desktop/connection-runtime-updates.mjs';
import {ToolUpdates} from '../desktop/tool-updates.mjs';
import {ProviderManager} from '../desktop/providers.mjs';
import {hasRuntimeOption,assertRuntimeHelp} from '../desktop/connection-runtime-probe.mjs';

const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),signingKey={id:'synthetic-registry-key',key:pair.publicKey.export({type:'spki',format:'der'}).toString('base64')};
function tar(entries){const chunks=[];for(const {name,body=Buffer.alloc(0),type='0',link=''}of entries){const bytes=Buffer.from(body),header=Buffer.alloc(512);header.write(name,0,100);header.write('0000755\0',100);header.write('0000000\0',108);header.write('0000000\0',116);header.write(bytes.length.toString(8).padStart(11,'0')+'\0',124);header.write('00000000000\0',136);header.fill(32,148,156);header.write(type,156);header.write(link,157,100);header.write('ustar\0',257);const checksum=header.reduce((n,v)=>n+v,0);header.write(checksum.toString(8).padStart(6,'0')+'\0 ',148);chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));}chunks.push(Buffer.alloc(1024));return gzipSync(Buffer.concat(chunks));}
function signed(name,version,bytes,unpackedSize,extra={}){const integrity='sha512-'+createHash('sha512').update(bytes).digest('base64'),value={name,version,dist:{integrity,unpackedSize,tarball:`https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,signatures:[{keyid:signingKey.id,sig:sign('sha256',Buffer.from(`${name}@${version}:${integrity}`),pair.privateKey).toString('base64')}]},...extra};return value;}
function release(id,version){const target=runtimeTarget(id,'win32','x64'),native=id==='codex'?version+'-win32-x64':version,manifest=JSON.stringify({name:target.package,version:native,os:['win32'],cpu:['x64'],scripts:{postinstall:'MUST NEVER RUN'}}),program=runtimeProgram(target),content=Buffer.from('Synthetic native executable '+id+' '+version),entries=[{name:'package/package.json',body:manifest},{name:'package/'+program,body:content}];if(id==='codex')entries.push({name:'package/vendor/x86_64-pc-windows-msvc/bin/rg.exe',body:'synthetic sidecar'});const bytes=tar(entries),size=entries.reduce((n,e)=>n+Buffer.byteLength(e.body),0),metadata=signed(target.package,native,bytes,size,{os:['win32'],cpu:['x64']});return {target,bytes,metadata,root:id==='codex'?signed(target.package,version,Buffer.from('root'),4,{optionalDependencies:{'@openai/codex-win32-x64':`npm:@openai/codex@${native}`}}):metadata};}
async function fixture(t,options={}){
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-runtime-update-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const managed = path.join(root, 'managed'), runtime = path.join(root, 'runtime');
  await mkdir(managed);
  await mkdir(runtime);
  await writeFile(path.join(runtime, 'package.json'), JSON.stringify({dependencies: {
    '@openai/codex': '0.160.1', '@anthropic-ai/claude-code-win32-x64': '2.1.289',
  }}));
  const settings={toolUpdates:{automatic:true,automaticConnections:false,checkAutomatically:false},externalMcpServers:[]},requests=[],probes=[],switches=[];let idle=true,version={codex:'0.166.0',claude:'2.1.317'},failSave=!!options.failSave;
  const providers=new ProviderManager({dataDir:path.join(root,'synthetic-accounts'),workspace:root,codexPath:process.execPath,claudePath:process.execPath,getRuntimePath:id=>service.runtimeExecutable(id)});t.after(()=>providers.close());const change=providers.withRuntimeChange.bind(providers);providers.withRuntimeChange=async(id,callback)=>{switches.push(id);await change(id,callback);};
  const fetcher = async (url, {signal}) => {
    requests.push(url);
    await options.onFetch?.({url, signal, settings, setIdle: value => { idle = value; }});
    if (new URL(url).hostname !== 'registry.npmjs.org') {
      return new Response('[]');
    }
    const id = url.includes('anthropic') ? 'claude' : 'codex';
    const entry = release(id, version[id]);
    if (url.endsWith('.tgz')) {
      return new Response(options.corrupt ? Buffer.from('wrong archive') : entry.bytes);
    }
    if (url.endsWith('/latest')) {
      const current = entry.root;
      return Response.json(options.badSignature
        ? {...current, dist: {...current.dist, signatures: []}}
        : current);
    }
    return Response.json(entry.metadata);
  };
  const service=await new ToolUpdates({root:managed,runtimeRoot:runtime,getSettings:()=>settings,saveSettings:async patch=>{Object.assign(settings,patch);if(failSave&&patch.managedRuntimes?.codex){failSave=false;throw Error('Synthetic durable-save failure');}},providers,external:{},idle:()=>idle,fetcher,platform:'win32',arch:'x64',connectionChanged:options.connectionChanged,connectionChangedWaitMs:options.connectionChangedWaitMs,connectionSigningKey:signingKey,connectionProbe:async(id,command,version,directory)=>{probes.push({id,command,version});await options.onProbe?.({id,command,settings,setIdle:v=>idle=v,providers});return {version,checks:['synthetic offline handshake']};}}).init();t.after(()=>service.close());
  return {
    root, managed, settings, providers, service, requests, probes, switches,
    setIdle: value => { idle = value; },
    setVersion: (id, value) => { version[id] = value; },
    failNextSave: () => { failSave = true; },
  };
}
test('closing during Codex metadata prevents its native lookup', {timeout: 10_000}, async t => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let hold = false;
  const codexLatest = `/${encodeURIComponent('@openai/codex')}/latest`;
  const f = await fixture(t, {onFetch: async ({url, signal}) => {
    if (hold && new URL(url).pathname === codexLatest) {
      started.resolve(signal);
      await reply.promise;
    }
  }});
  const first = await f.service.check();
  assert.equal(first.tools.find(tool => tool.id === 'codex').latest, '0.166.0');
  assert.equal(first.tools.find(tool => tool.id === 'claude').latest, '2.1.317');
  assert.equal(f.requests.length, 4, 'driver, Codex root and native metadata, and Claude');

  const cache = path.join(f.managed, 'status.json');
  const saved = await readFile(cache);
  const saves = t.mock.method(f.service, 'record', f.service.record.bind(f.service));
  const events = t.mock.method(f.service, 'changed', () => {});
  f.setVersion('codex', '0.167.0');
  hold = true;
  const work = f.service.check();
  const signal = await started.promise;
  const requestsAtClose = f.requests.length;
  const eventsAtClose = events.mock.callCount();
  f.service.close();
  reply.resolve();
  await work;

  assert.deepEqual({
    aborted: signal.aborted,
    lateRequests: f.requests.length - requestsAtClose,
    lateEvents: events.mock.callCount() - eventsAtClose,
    lateSaves: saves.mock.callCount(),
    cachePreserved: (await readFile(cache)).equals(saved),
    probes: f.probes.length,
    switches: f.switches.length,
    codexLatest: f.service.view().tools.find(tool => tool.id === 'codex').latest,
  }, {
    aborted: true, lateRequests: 0, lateEvents: 0, lateSaves: 0, cachePreserved: true,
    probes: 0, switches: 0, codexLatest: '0.166.0',
  });
});

test('a public connection installs without a bundled fallback, survives reload and refuses a fictitious rollback',async t=>{
 const f=await fixture(t);delete f.service.connections.packageInfo.dependencies['@anthropic-ai/claude-code-win32-x64'];
 f.providers.bundledExecutable=async()=>null;
 assert.equal(f.service.connections.enabled('claude'),true);
 assert.equal(f.service.connections.installed('claude'),null);
 const row=await f.service.connections.check('claude');assert.equal(row.available,true);
 await f.service.install('claude');assert.equal(f.service.connections.installed('claude'),'2.1.317');
 assert.equal(f.settings.managedRuntimes.claude.previous,null);
 assert.ok(await f.providers.executable('claude'));
 assert.equal((await f.service.connections.check('claude')).canRollback,false);
 await assert.rejects(f.service.rollback('claude'),/No previous/);
 f.providers.isProviderEnabled=()=>false;
 assert.equal(f.service.connections.enabled('claude'),false);
 assert.equal(await f.providers.executable('claude'),null);
});
test('registry signatures bind package name, version and SHA-512; unknown signing keys and mismatched platforms fail closed',()=>{
 const entry=release('codex','0.166.0'),v=entry.metadata;assert.equal(verifiedManifest(v,v.name,v.version,{platform:'win32',arch:'x64',key:signingKey}).integrity,v.dist.integrity);assert.throws(()=>verifiedManifest(v,v.name,v.version),/signature/);assert.throws(()=>verifiedManifest({...v,version:'0.999.0-win32-x64'},v.name,'0.999.0-win32-x64',{key:signingKey}),/verifiable|signature/);assert.throws(()=>verifiedManifest(v,v.name,v.version,{platform:'darwin',arch:'arm64',key:signingKey}),/operating system/);assert.throws(()=>verifiedManifest({...v,dist:{...v.dist,tarball:'https://attacker.invalid/download'}},v.name,v.version,{key:signingKey}),/verifiable/);assert.throws(()=>verifyRuntimeBytes(Buffer.from('corrupt'),v.dist),/checksum/);assert.equal(NPM_RUNTIME_KEY.id,'SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U');
});
test('manual updates select the correct connection, leave bundled files intact, persist across service recreation, and restore a fallback live',async t=>{
 const f=await fixture(t);await f.service.check();for(const id of ['codex','claude']){const row=f.service.view().tools.find(tool=>tool.id===id);assert.equal(row.live,true);assert.equal(row.updateMethod,'connection-runtime');assert.equal(row.available,true);await f.service.install(id);assert.equal(f.settings.managedRuntimes[id].version,id==='codex'?'0.166.0':'2.1.317');assert.equal(await f.providers.executable(id),f.settings.managedRuntimes[id].command);assert.equal(f.service.view().tools.find(tool=>tool.id===id).canRollback,true);}
 assert.deepEqual(f.switches,['codex','claude']);assert.equal(f.probes.length,2);const second=new ConnectionRuntimeUpdates({root:f.managed,packageInfo:f.service.package,getSettings:()=>f.settings,providers:f.providers});assert.equal(await second.executable('codex'),f.settings.managedRuntimes.codex.command);await f.service.rollback('codex');assert.equal(await f.providers.executable('codex'),process.execPath);assert.equal(f.service.view().failedVersions.codex,'0.166.0');assert.equal(f.settings.managedRuntimes.claude.version,'2.1.317');
});
test('successive updates retain only the active and previous native packages',async t=>{const f=await fixture(t);await f.service.install('codex');const first=f.settings.managedRuntimes.codex;f.setVersion('codex','0.167.0');await f.service.install('codex');f.setVersion('codex','0.168.0');await f.service.install('codex');assert.equal(f.settings.managedRuntimes.codex.previous.version,'0.167.0');assert.equal((await readdir(f.managed)).filter(name=>name.startsWith('connection-')).length,2);await assert.rejects(readFile(first.command));await f.service.rollback('codex');assert.equal(f.settings.managedRuntimes.codex.version,'0.167.0');});

test('missing connection repair uses the existing manual action and keeps rollback', async t => {
  const f = await fixture(t);
  await f.service.install('codex');
  f.setVersion('codex', '0.167.0');
  f.setVersion('claude', '2.1.289');
  await f.service.install('codex');
  const active = f.settings.managedRuntimes.codex;
  const bytes = await readFile(active.command);
  const previous = structuredClone(active.previous);
  await rm(active.command);
  await assert.rejects(f.providers.executable('codex'), {
    code: 'ENOENT', message: /missing.*Tools.*Tool updates/i,
  });

  const row = (await f.service.check()).tools.find(tool => tool.id === 'codex');
  assert.equal(row.available, true, 'the existing update button can repair the missing file');
  assert.equal(row.live, true);
  assert.equal(row.repair, true);
  assert.match(row.reason, /missing.*restore/i);
  assert.equal(row.canRollback, true);
  f.settings.toolUpdates.automaticConnections = true;
  const requestCount = f.requests.length;
  await f.service.tick();
  assert.equal(f.requests.length, requestCount);
  assert.equal(f.settings.managedRuntimes.codex.command, active.command);

  const result = await f.service.install('codex');
  const repaired = f.settings.managedRuntimes.codex;
  const updated = result.tools.find(tool => tool.id === 'codex');
  assert.equal(repaired.version, active.version);
  assert.equal(repaired.integrity, active.integrity);
  assert.notEqual(repaired.command, active.command);
  assert.deepEqual(repaired.previous, previous);
  assert.deepEqual(await readFile(repaired.command), bytes);
  assert.equal(await f.providers.executable('codex'), repaired.command);
  assert.equal(updated.available, false);
  assert.equal(updated.repair, undefined);
  assert.equal(updated.error, undefined);
  assert.match(updated.reason, /restored/i);
  await f.service.rollback('codex');
  assert.equal(await f.providers.executable('codex'), previous.command);
});

test('missing connection repair requires the recorded release integrity', async t => {
  const f = await fixture(t);
  await f.service.install('claude');
  const active = f.settings.managedRuntimes.claude;
  await rm(active.command);
  active.integrity = 'sha512-' + Buffer.alloc(64).toString('base64');
  const row = await f.service.connections.check('claude');
  assert.match(row.error, /missing/i);
  assert.equal(row.available, false);
  const downloads = f.requests.filter(url => url.endsWith('.tgz')).length;
  await assert.rejects(f.service.install('claude'), /missing/i);
  assert.equal(f.requests.filter(url => url.endsWith('.tgz')).length, downloads);
  assert.equal(f.settings.managedRuntimes.claude.command, active.command);
});

test('missing connection repair stays manual with a stale newer-version check', async t => {
  const f = await fixture(t);
  await f.service.install('codex');
  const active = f.settings.managedRuntimes.codex;
  f.setVersion('claude', '2.1.289');
  f.setVersion('codex', '0.167.0');
  const newer = await f.service.check();
  assert.equal(newer.tools.find(tool => tool.id === 'codex').available, true);
  f.setVersion('codex', active.version);
  await rm(active.command);
  f.settings.toolUpdates.automaticConnections = true;
  await f.service.tick();
  assert.equal(f.probes.length, 1);
  assert.equal(f.settings.managedRuntimes.codex.command, active.command);
  assert.equal(f.service.view().failedVersions.codex, undefined);
  assert.equal(f.service.view().tools.find(tool => tool.id === 'codex').latest, active.version);
  const requestCount = f.requests.length;
  await f.service.tick();
  assert.equal(f.requests.length, requestCount, 'stale availability does not cause repeated checks');
});

test('missing connection repair stops if the original executable reappears', async t => {
  let restore;
  const f = await fixture(t, {onProbe: async () => { await restore?.(); }});
  await f.service.install('claude');
  const active = f.settings.managedRuntimes.claude;
  const bytes = await readFile(active.command);
  await rm(active.command);
  restore = () => writeFile(active.command, bytes);
  const before = structuredClone(active);
  await assert.rejects(f.service.install('claude'), /reappeared|available again/i);
  assert.equal(f.probes.length, 2, 'the original returned during the repair probe');
  assert.deepEqual(f.settings.managedRuntimes.claude, before);
  assert.equal(await f.providers.executable('claude'), active.command);
  const row = await f.service.connections.check('claude');
  assert.equal(row.available, false);
  assert.equal(row.repair, undefined);
  assert.equal((await readdir(f.managed)).filter(name => name.startsWith('connection-')).length, 1);
});

test('missing connection repair rejects a present executable at the same version', async t => {
  const f = await fixture(t);
  await f.service.install('codex');
  const active = f.settings.managedRuntimes.codex;
  const row = await f.service.connections.check('codex');
  assert.equal(row.available, false);
  assert.equal(row.repair, undefined);
  await assert.rejects(f.service.install('codex'), /up to date/i);
  assert.equal(f.probes.length, 1);
  assert.equal(await f.providers.executable('codex'), active.command);
});

test('missing connection repair refuses a directory at the executable path', async t => {
  const f = await fixture(t);
  await f.service.install('claude');
  const active = f.settings.managedRuntimes.claude;
  await rm(active.command);
  await mkdir(active.command);
  const row = await f.service.connections.check('claude');
  assert.match(row.error, /replaced.*another file/i);
  assert.equal(row.repair, undefined);
  await assert.rejects(f.service.install('claude'), /replaced.*another file/i);
  assert.equal(f.probes.length, 1);
  assert.equal(f.settings.managedRuntimes.claude.command, active.command);
});

test('missing connection repair preserves the recorded selection if saving fails', async t => {
  const f = await fixture(t);
  await f.service.install('codex');
  const active = structuredClone(f.settings.managedRuntimes.codex);
  await rm(active.command);
  f.failNextSave();
  await assert.rejects(f.service.install('codex'), /Synthetic durable-save failure/);
  assert.deepEqual(f.settings.managedRuntimes.codex, active);
  assert.equal(f.probes.length, 2);
  const row = await f.service.connections.check('codex');
  assert.equal(row.repair, true);
  assert.equal(row.canRollback, true);
  assert.deepEqual((await readdir(f.managed)).sort(), [path.basename(active.directory), 'status.json']);
});
for(const kind of ['signature','checksum','durable-save'])test(`${kind} failure preserves the active connection and removes unactivated packages`,async t=>{
 const f=await fixture(t,{badSignature:kind==='signature',corrupt:kind==='checksum',failSave:kind==='durable-save'});await f.service.check();await assert.rejects(f.service.install('codex'));assert.equal(f.settings.managedRuntimes?.codex,undefined);assert.equal(await f.providers.executable('codex'),process.execPath);assert.equal((await readdir(f.managed)).filter(name=>name.startsWith('connection-')).length,0);if(kind!=='durable-save')assert.equal(f.probes.length,0);
});
for(const kind of ['work','automatic-off','changed-selection'])test(`${kind} arriving during validation prevents activation without undoing the new state`,async t=>{
 const f=await fixture(t,{onProbe:({settings,setIdle})=>{if(kind==='work')setIdle(false);else if(kind==='automatic-off')settings.toolUpdates.automaticConnections=false;else settings.managedRuntimes={codex:{version:'0.165.0'}};}});if(kind==='automatic-off')f.settings.toolUpdates.automaticConnections=true;await assert.rejects(f.service.install('codex'),/changed/);assert.equal(f.switches.length,0);if(kind==='automatic-off')assert.equal(f.settings.toolUpdates.automaticConnections,false);if(kind==='changed-selection')assert.equal(f.settings.managedRuntimes.codex.version,'0.165.0');assert.equal((await readdir(f.managed)).filter(name=>name.startsWith('connection-')).length,0);
});
test('an existing computer-driver opt-in does not opt the user into automatic AI connection updates',async t=>{const f=await fixture(t);await f.service.check();const count=f.requests.length;await f.service.tick();assert.equal(f.requests.length,count);assert.equal(f.probes.length,0);f.settings.toolUpdates.automaticConnections=true;await f.service.tick();assert.equal(f.probes.length,2);});
test('a connection update or rollback rereads model choices from the changed connection before it reports done',async t=>{
 const seen=[];let f,finished=0;f=await fixture(t,{connectionChanged:async id=>{seen.push({id,busy:f.service.view().busy,version:f.settings.managedRuntimes?.[id]?.version??'bundled',staleModels:f.providers.modelCache.has(id)});await new Promise(resolve=>setTimeout(resolve,20));finished++;}});
 f.providers.modelCache.set('codex',{time:Date.now(),models:[{id:'replaced-connection-model'}]});
 await f.service.install('codex');assert.equal(finished,1,'the update waits for the model check');
 await f.service.rollback('codex');assert.equal(finished,2);
 assert.deepEqual(seen,[{id:'codex',busy:true,version:'0.166.0',staleModels:false},{id:'codex',busy:true,version:'bundled',staleModels:false}]);
 assert.equal(f.service.view().busy,false);
});
for(const mode of ['fails','stalls'])test(`a model check that ${mode} cannot fail a connection update or hold the update lock`,async t=>{
 const f=await fixture(t,{connectionChangedWaitMs:50,connectionChanged:async()=>{if(mode==='fails')throw Error('Synthetic model list failure');await new Promise(()=>{});}});
 await f.service.install('codex');const view=f.service.view();
 assert.equal(view.busy,false);assert.equal(view.error,'');assert.equal(view.failedVersions?.codex,undefined);assert.equal(f.settings.managedRuntimes.codex.version,'0.166.0');
});
test('failed and rolled-back versions are not automatically retried',async t=>{const f=await fixture(t,{corrupt:true});f.settings.toolUpdates.automaticConnections=true;await f.service.check();await f.service.tick();const count=f.requests.length;await f.service.tick();assert.equal(f.requests.length,count);assert.equal(f.service.view().failedVersions.codex,'0.166.0');});
test('work is rejected before download; the global update lock prevents overlapping installs',async t=>{let releaseProbe,entered;const ready=new Promise(r=>entered=r),f=await fixture(t,{onProbe:async()=>{entered();await new Promise(r=>releaseProbe=r);}});f.setIdle(false);await assert.rejects(f.service.install('codex'),/idle/);assert.equal(f.requests.length,0);f.setIdle(true);const installing=f.service.install('codex');await ready;await assert.rejects(f.service.install('claude'),/already in progress/);await assert.rejects(f.service.check(),/already in progress/);releaseProbe();await installing;});
test('tampering with an executable or sidecar blocks launch and restoration; outside managed paths are never executed',async t=>{const f=await fixture(t);await f.service.install('codex');const first=f.settings.managedRuntimes.codex;await writeFile(first.command,'tampered');await assert.rejects(f.providers.executable('codex'),/changed on disk/);f.settings.managedRuntimes.codex={...first,directory:f.root};await assert.rejects(f.providers.executable('codex'),/outside/);});
test('a bad compatibility probe cannot replace the working connection',async t=>{const f=await fixture(t,{onProbe:()=>{throw Error('Synthetic incompatible protocol');}});await assert.rejects(f.service.install('claude'),/incompatible protocol/);assert.equal(f.switches.length,0);assert.equal(f.settings.managedRuntimes?.claude,undefined);});
test('provider transition rejects sign-in, metadata, native children and active replies while preserving session state',async t=>{
 const f=await fixture(t),p=f.providers;for(const [collection,key,value]of [[p.active,'chat',{provider:'codex',sessionId:'keep'}],[p.loginProcesses,'claude',{}],[p.metadataProcesses,null,{}],[p.modelRequests,'codex',Promise.resolve([])]]){collection instanceof Map?collection.set(key,value):collection.add(value);await assert.rejects(p.withRuntimeChange('codex',async()=>assert.fail('must not activate')),/wait/);collection.clear();}
 let entered,release;const ready=new Promise(r=>entered=r),pending=p.withRuntimeChange('codex',async()=>{entered();await new Promise(r=>release=r);});await ready;await assert.rejects(p.prepare(),/activated/);await assert.rejects(p.executable('claude'),/activated/);assert.throws(()=>p.spawn(process.execPath,[],'codex'),/activated/);release();await pending;assert.equal(p.closed,false);
});
for(const entry of [{name:'package/../escaped'},{name:'package/C:evil'},{name:'package/nul.txt'},{name:'package/bad. '},{name:'package/link',type:'2',link:'../outside'},{name:'package/hard',type:'1',link:'package/target'},{name:'package/dev',type:'3'}])test(`archive refuses ${entry.name} type ${entry.type||'file'}`,async t=>{const dir=await mkdtemp(path.join(process.cwd(),'runtime-archive-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));await assert.rejects(extractRuntimePackage(tar([{body:'bad',...entry}]),dir),/Unsafe|links|special/);});
test('archive rejects case collisions, directory/file conflicts, truncated data, bombs and writes into nonempty folders',async t=>{const root=await mkdtemp(path.join(process.cwd(),'runtime-archive-test-'));t.after(()=>rm(root,{recursive:true,force:true}));let n=0;for(const entries of [[{name:'package/A',body:'1'},{name:'package/a',body:'2'}],[{name:'package/a',body:'1'},{name:'package/a/b',body:'2'}]]){const dir=path.join(root,String(n++));await mkdir(dir);await assert.rejects(extractRuntimePackage(tar(entries),dir),/Duplicate|Conflicting/);}const dir=path.join(root,'bomb');await mkdir(dir);await assert.rejects(extractRuntimePackage(tar([{name:'package/a',body:Buffer.alloc(10000)}]),dir,{limit:20}),/size limit/);await writeFile(path.join(dir,'keep'),'existing');await assert.rejects(extractRuntimePackage(tar([]),dir),/empty folder/);assert.throws(()=>safePackagePath('package/dir\\..\\escape'),/Unsafe/);});
test('platform mapping is explicit for all six native targets and rejects unsupported processors',()=>{for(const id of ['codex','claude'])for(const platform of ['win32','darwin','linux'])for(const arch of ['x64','arm64']){const target=runtimeTarget(id,platform,arch);assert(runtimeProgram(target));}assert.throws(()=>runtimeTarget('codex','linux','ia32'),/not available/);});
test('native help option discovery accepts punctuation and rejects a longer or prefixed option',()=>{assert(hasRuntimeOption('Use stdio (via --permission-prompt-tool) or none.','--permission-prompt-tool'));assert(hasRuntimeOption('Load "--mcp-config".','--mcp-config'));assert(!hasRuntimeOption('--strict-mcp-config','--mcp-config'));assert(!hasRuntimeOption('--input-format-other','--input-format'));});
test('Codex runtime probe accepts modern help without legacy cloud subcommand and still requires app-server',()=>{assert.doesNotThrow(()=>assertRuntimeHelp('codex','Commands:\n  exec  Run Codex\n  app-server  Run the app server\nOptions:\n  --cloud  Open the session on Codex Cloud\n'));assert.throws(()=>assertRuntimeHelp('codex','Commands:\n  exec  Run Codex\nOptions:\n  --cloud\n'),/app-server/);});
test('a newer bundled connection takes precedence after an app upgrade',async t=>{const f=await fixture(t);await f.service.install('codex');f.service.connections.packageInfo.dependencies['@openai/codex']='0.170.0';assert.equal(f.service.connections.installed('codex'),'0.170.0');assert.equal(await f.providers.executable('codex'),process.execPath);const row=await f.service.connections.check('codex');assert.equal(row.available,false);assert.equal(row.canRollback,false);});
test('pruning recognizes Windows case variants and in-progress staging folders',async t=>{const f=await fixture(t);await f.service.install('codex');const record=f.settings.managedRuntimes.codex;f.settings.managedRuntimes.codex={...record,directory:record.directory.toUpperCase(),command:record.command.toUpperCase()};await f.service.connections.prune();assert(await readFile(record.command));const staged=path.join(f.managed,'connection-claude-2.1.318-00000000-0000-4000-8000-000000000000');await mkdir(staged);f.service.connections.staging.add(staged);await f.service.connections.prune();assert((await readdir(f.managed)).includes(path.basename(staged)));});
test('an executable lookup prevents a transition; a returned stale executable cannot start after a switch',async t=>{const f=await fixture(t),p=f.providers;let entered,releaseLookup;const ready=new Promise(r=>entered=r);p.getRuntimePath=async()=>{entered();await new Promise(r=>releaseLookup=r);return process.execPath;};const lookup=p.executable('codex');await ready;await assert.rejects(p.withRuntimeChange('codex',async()=>{}),/wait/);releaseLookup();const executable=await lookup;await p.withRuntimeChange('codex',async()=>{});assert.throws(()=>p.spawn(executable,[],'codex'),/replaced/);});
