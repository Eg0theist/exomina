import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ToolUpdates,driverRelease,newerVersion} from '../desktop/tool-updates.mjs';
import {driverLaunchSignature} from '../desktop/computer-connection.mjs';
import {CUA_SIGNING_AUTHORITY_KEY,inspectDriverPackage} from '../desktop/tool-update-trust.mjs';
const trusted={status:'Valid',subject:'CN="Cua AI, Inc.", O="Cua AI, Inc.", L=San Francisco, S=California, C=US',authorityKeySha256:CUA_SIGNING_AUTHORITY_KEY,codeSigning:true};
const bytes=Buffer.from('synthetic signed archive'),sha=createHash('sha256').update(bytes).digest('hex');
function release(version='0.36.0',extra={}){return{tag_name:'cua-driver-rs-v'+version,draft:false,prerelease:true,assets:[{name:`cua-driver-rs-${version}-windows-x86_64-binary.zip`,browser_download_url:`https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/cua-driver-rs-${version}-windows-x86_64-binary.zip`,size:bytes.length,digest:'sha256:'+sha}],...extra};}
test('upstream stable tags qualify even when GitHub labels them prerelease; nightlies and unsigned downloads do not',()=>{
 assert.equal(driverRelease([release('0.33.4'),release(),release('99.0.0-rc.1'),release('100.0.0',{draft:true})]).version,'0.36.0');
 const unsafe=release();unsafe.assets[0].browser_download_url='https://attacker.invalid/file.zip';assert.throws(()=>driverRelease([unsafe]),/verifiable/);
 const unsigned=release();delete unsigned.assets[0].digest;assert.throws(()=>driverRelease([unsigned]),/verifiable/);
 for(const [a,b,result]of [['0.36.0','0.33.4',true],['0.9.0','0.10.0',false],['1.0.0-rc.1','0.3.0',false],['1.0.0','1.0.0',false]])assert.equal(newerVersion(a,b),result);
});
async function fixture(t,options={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-tool-update-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'runtime');await mkdir(path.join(runtime,'vendor/cua-driver'),{recursive:true});await mkdir(path.join(runtime,'desktop'));await writeFile(path.join(runtime,'package.json'),JSON.stringify({dependencies:{'@openai/codex':'0.160.1'}}));await writeFile(path.join(runtime,'vendor/cua-driver/provenance.json'),JSON.stringify({version:'0.33.4'}));
 const command=path.join(runtime,'vendor/cua-driver/cua-driver.exe');await writeFile(command,'synthetic previous driver');
 const config={id:'cua',command,args:['mcp'],enabled:true},settings={externalMcpServers:[config],cuaDriverPath:command,cuaDriverBundled:true,cuaDriverApproval:{signature:driverLaunchSignature(config),bundled:true},toolUpdates:{automatic:true,checkAutomatically:true}};
 const calls=[],external={status:[{id:'cua',connected:true}],async disconnect(id){calls.push(['disconnect',id]);this.status=[];},async refresh(_id,args){calls.push(['refresh',args]);this.status=[{id:'cua',connected:!options.failConnect||settings.cuaDriverPath===command}];}},requests=[];
 const fetcher = async (url, {signal}) => {
  requests.push(url);
  const supplied = await options.onFetch?.({url, settings, signal});
  if (supplied instanceof Response) {
   return supplied;
  }
  if (url.includes('/releases?')) {
   return Response.json([release()]);
  }
  if (new URL(url).hostname === 'registry.npmjs.org') {
   return Response.json({version: '0.161.0'});
  }
  return new Response(options.corrupt ? Buffer.from('corrupt') : bytes);
 };
 let idle=true,signer='CN=trusted-publisher',probeCount=0,failSave=!!options.failSave;
 const service=await new ToolUpdates({root:path.join(root,'managed'),runtimeRoot:runtime,getSettings:()=>settings,saveSettings:async patch=>{Object.assign(settings,patch);if(failSave&&patch.managedCua){failSave=false;throw Error('synthetic durable write failure');}},external,idle:()=>idle,fetcher,platform:'win32',arch:'x64',verifySignature:async file=>{await options.onSignature?.({file,settings});return file===command||signer==='CN=trusted-publisher'?trusted:{...trusted,authorityKeySha256:'unapproved'};},run:async(_command,args)=>{const dir=args[args.indexOf('-Destination')+1];await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'cua-driver.exe'),'synthetic verified driver');if(options.sidecar)await writeFile(path.join(dir,options.sidecar),'synthetic sidecar');},probe:async()=>{probeCount++;await options.onProbe?.({setIdle:value=>idle=value,settings});return {version:'0.36.0',toolCount:60};}}).init();t.after(()=>service.close());
 return {root,service,settings,calls,requests,command,setIdle:value=>idle=value,setSigner:value=>signer=value,probes:()=>probeCount};
}
test('verified driver update reconnects only its process and retains a usable previous version',async t=>{
 const f=await fixture(t);await f.service.check();assert.equal(f.service.view().tools[0].available,true);assert.equal(f.service.view().tools[1].live,false);await f.service.install();assert.equal(f.settings.managedCua.version,'0.36.0');assert.equal(f.settings.managedCua.previous.config.command,f.command);assert.equal(await readFile(f.command,'utf8'),'synthetic previous driver');assert.equal(f.probes(),1);assert.deepEqual(f.calls[0],['disconnect','cua']);assert.equal(f.settings.cuaDriverApproval.signature,driverLaunchSignature(f.settings.externalMcpServers[0]));await f.service.rollback();assert.equal(f.settings.cuaDriverPath,f.command);assert.equal(f.service.view().tools[0].installed,'0.33.4');
});
test('connection update checks distinguish upstream releases from separately installable updates',async t=>{
 const f=await fixture(t);await f.service.check();const tool=f.service.view().tools.find(tool=>tool.id==='codex');
 assert.equal(tool.installed,'0.160.1');assert.equal(tool.latest,'0.161.0');assert.equal(tool.available,true);assert.equal(tool.live,false);assert.equal(tool.updateMethod,'app-release');assert.match(tool.reason,/cannot be installed separately/);assert.equal(f.calls.length,0);
});

test('busy work prevents installation before any download',async t=>{const f=await fixture(t);await f.service.check();const requests=f.requests.length;f.setIdle(false);await assert.rejects(f.service.install(),/idle/);assert.equal(f.requests.length,requests);assert.equal(f.settings.cuaDriverPath,f.command);});
test('packaged runtime can read the manifest from its separate application archive path',async t=>{const f=await fixture(t),service=await new ToolUpdates({root:path.join(f.root,'separate-managed'),runtimeRoot:path.join(f.root,'unpacked'),packagePath:path.join(f.root,'runtime/package.json'),getSettings:()=>f.settings,saveSettings:async()=>{},external:f.service.external,idle:()=>true}).init();t.after(()=>service.close());assert.equal(service.package.dependencies['@openai/codex'],'0.160.1');});
test('turning automatic installation off during a check prevents subsequent staging',async t=>{const f=await fixture(t,{onFetch:({settings})=>{settings.toolUpdates={...settings.toolUpdates,automatic:false};}});await f.service.tick();assert.equal(f.probes(),0);assert.equal(f.calls.length,0);assert(f.requests.every(url=>!url.endsWith('.zip')));});

for (const [stage, target, response] of [
 ['a GitHub page', 'api.github.com', () => Response.json(Array(100).fill({draft: true}))],
 ['a GitHub redirect', 'api.github.com', () => new Response(null, {
  status: 302, headers: {location: 'https://api.github.com/repos/example/tool/releases?'}
 })],
 ['a bundled registry read', 'registry.npmjs.org', () => Response.json({version: '0.162.0'})],
]) {
 test(`closing during ${stage} retires the metadata check`, {timeout: 10_000}, async t => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let hold = false;
  const f = await fixture(t, {onFetch: ({url, signal}) => {
   if (hold && new URL(url).hostname === target) {
    hold = false;
    if (target === 'registry.npmjs.org') {
     signal.addEventListener('abort', () => reply.reject(signal.reason), {once: true});
    }
    started.resolve(signal);
    return reply.promise;
   }
  }});
  f.service.package.dependencies['@muse-code/sdk'] = '1.0.0';
  await f.service.check();

  const cache = path.join(f.root, 'managed', 'status.json');
  const saved = await readFile(cache);
  const saves = t.mock.method(f.service, 'record', f.service.record.bind(f.service));
  const events = t.mock.method(f.service, 'changed', () => {});
  const install = t.mock.method(f.service, 'install', async () => {});
  hold = true;
  const background = stage === 'a GitHub page';
  if (background) {
   f.service.state.checkedAt = minutesAgo(25 * 60);
  }
  const work = background ? f.service.tick() : f.service.check();
  const signal = await started.promise;
  const requestsAtClose = f.requests.length;
  const eventsAtClose = events.mock.callCount();
  f.service.close();
  reply.resolve(response());
  await work;

  assert.deepEqual({
   aborted: signal.aborted,
   lateRequests: f.requests.length - requestsAtClose,
   lateEvents: events.mock.callCount() - eventsAtClose,
   lateInstalls: install.mock.callCount(),
   lateSaves: saves.mock.callCount(),
   cachePreserved: (await readFile(cache)).equals(saved),
   busy: f.service.view().busy,
  }, {
   aborted: true, lateRequests: 0, lateEvents: 0, lateInstalls: 0, lateSaves: 0,
   cachePreserved: true, busy: false,
  });
  await f.service.check();
  assert.equal(f.requests.length, requestsAtClose, 'a retired service cannot check again');
 });
}

for(const kind of ['checksum','publisher','connection','durable-save'])test(`${kind} failure keeps or restores the previous driver without repeated automatic attempts`,async t=>{
 const f=await fixture(t,{corrupt:kind==='checksum',failConnect:kind==='connection',failSave:kind==='durable-save',onProbe:kind==='new-work'?({setIdle})=>setIdle(false):undefined});await f.service.check();if(kind==='publisher')f.setSigner('CN=unexpected-publisher');await assert.rejects(f.service.install());assert.equal(f.settings.cuaDriverPath,f.command);assert.equal(f.service.view().failedVersion,'0.36.0');const count=f.requests.length;f.setIdle(true);await f.service.tick();assert.equal(f.requests.length,count,'failed version must not retry every minute');
});

for(const change of ['new-work','revoke','custom'])test(`${change} during staging prevents activation and preserves the user change`,async t=>{
 const f=await fixture(t,{onProbe:({settings,setIdle})=>{if(change==='new-work')setIdle(false);if(change==='revoke')delete settings.cuaDriverApproval;if(change==='custom'){settings.externalMcpServers[0].command=path.join(f.root,'custom.exe');settings.cuaDriverBundled=false;}}});await f.service.check();await assert.rejects(f.service.install(),/settings changed/);assert.equal(f.service.view().failedVersion,undefined);assert.equal(f.calls.length,0);assert.equal(f.settings.managedCua,undefined);if(change==='revoke')assert.equal(f.settings.cuaDriverApproval,undefined);if(change==='custom')assert.match(f.settings.externalMcpServers[0].command,/custom\.exe$/);
});
test('unrelated connection changes survive staging and rollback',async t=>{
 const other={id:'other',command:'unrelated.exe',enabled:false,args:[]},f=await fixture(t,{onProbe:({settings})=>settings.externalMcpServers.push(other)});await f.service.check();await f.service.install();assert.deepEqual(f.settings.externalMcpServers[1],other);await f.service.rollback();assert.deepEqual(f.settings.externalMcpServers[1],other);
});
test('unknown sidecar code is refused before starting the downloaded process',async t=>{const f=await fixture(t,{sidecar:'version.dll'});await f.service.check();await assert.rejects(f.service.install(),/Unexpected file/);assert.equal(f.probes(),0);assert.equal(f.settings.cuaDriverPath,f.command);});
test('every allowed library needs the pinned publisher key',async t=>{
 const f=await fixture(t),dir=path.join(f.root,'program');await mkdir(dir);await writeFile(path.join(dir,'cua-driver.exe'),'exe');await writeFile(path.join(dir,'cua_driver_sdk.dll'),'dll');await assert.rejects(inspectDriverPackage(dir,async file=>file.endsWith('.dll')?{...trusted,authorityKeySha256:'other'}:trusted),/publisher key/);
});
const minutesAgo=minutes=>new Date(Date.now()-minutes*60000).toISOString();
test('a check that reaches no update source is retried within the hour instead of counting as the day\'s check',async t=>{
 let offline=true;const f=await fixture(t,{onFetch:()=>{if(offline)throw TypeError('fetch failed');}});f.settings.toolUpdates.automatic=false;
 await f.service.check();assert(f.service.view().tools.length>=2&&f.service.view().tools.every(tool=>tool.error),'every lookup failed');
 let count=f.requests.length;f.service.state.checkedAt=minutesAgo(59);await f.service.tick();assert.equal(f.requests.length,count,'no retry before the hour is up');
 offline=false;f.service.state.checkedAt=minutesAgo(61);await f.service.tick();assert(f.requests.length>count,'retried within the hour');assert(f.service.view().tools.every(tool=>!tool.error));
 count=f.requests.length;f.service.state.checkedAt=minutesAgo(120);await f.service.tick();assert.equal(f.requests.length,count,'a complete check counts as the day\'s check');
});
test('lookups that keep failing back off from an hour to a day; unreachable checks keep the backoff and a complete check resets it',async t=>{
 let mode='github';const f=await fixture(t,{onFetch:({url})=>{if(mode==='offline'||mode==='github'&&new URL(url).hostname==='api.github.com')throw TypeError('fetch failed');}});
 const hoursUntilNext=()=>{const view=f.service.view();return (Date.parse(view.nextCheckAt)-Date.parse(view.checkedAt))/3600000;};
 const partial=[];for(let n=0;n<7;n++){await f.service.check();partial.push(hoursUntilNext());}
 assert.deepEqual(partial,[1,2,4,8,16,24,24]);
 mode='offline';await f.service.check();assert.equal(hoursUntilNext(),1);
 mode='github';await f.service.check();assert.equal(hoursUntilNext(),24,'an unreachable check neither resets nor extends the backoff');
 mode='online';await f.service.check();assert.equal(hoursUntilNext(),24);
 mode='github';await f.service.check();assert.equal(hoursUntilNext(),1,'a complete check resets the backoff');
});
test('rollback holds its busy lock before signature verification yields',async t=>{
 let block=false,entered,release;const ready=new Promise(resolve=>entered=resolve),f=await fixture(t,{onSignature:async()=>{if(block){entered();await new Promise(resolve=>release=resolve);}}});await f.service.check();await f.service.install();block=true;const restoring=f.service.rollback();await ready;await assert.rejects(f.service.check(),/already in progress/);await assert.rejects(f.service.install(),/already in progress/);release();await restoring;
});
