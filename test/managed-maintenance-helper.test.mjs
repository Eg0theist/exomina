import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';

// Capture the real default idle-check command without launching PowerShell or
// enumerating personal process metadata. All copied runtime files are fixtures.
test('maintenance launches the physical helper in source and packaged layouts',{skip:process.platform!=='win32'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-maintenance-helper-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const original=childProcess.execFile,calls=[];let stdout='idle\r\n',failure;
 const fake=()=>{throw Error('Unexpected callback process launch.');};
 fake[promisify.custom]=async(...args)=>{calls.push(args);if(failure)throw failure;return {stdout};};
 childProcess.execFile=fake;syncBuiltinESMExports();
 t.after(()=>{childProcess.execFile=original;syncBuiltinESMExports();});
 const directory=path.join(root,'synthetic fixture with spaces');await mkdir(directory);
 let packaged;
 for(const [name,relative,physical] of [
  ['source','source tree/desktop','source tree/desktop'],
  ['packaged','resources/app.asar/desktop','resources/app.asar.unpacked/desktop'],
  ['unpacked','resources/app.asar.unpacked/desktop','resources/app.asar.unpacked/desktop'],
  ['lookalike','my-app.asar/desktop','my-app.asar/desktop']
 ])await t.test(name,async()=>{
  const desktop=path.join(root,relative),helper=path.join(root,physical,'managed-maintenance-idle.ps1');
  await mkdir(desktop,{recursive:true});await mkdir(path.dirname(helper),{recursive:true});
  for(const file of ['managed-maintenance.mjs','update-source.mjs'])await copyFile(new URL('../desktop/'+file,import.meta.url),path.join(desktop,file));
  await writeFile(helper,'# Synthetic helper sentinel: never execute.');
  const runtime=await import(pathToFileURL(path.join(desktop,'managed-maintenance.mjs')));
  if(name==='packaged')packaged=runtime;
  assert.equal(await runtime.managedMaintenanceIdle(directory),true);
  const [executable,args,options]=calls.at(-1);
  assert.equal(executable,path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'));
  assert.deepEqual(args,['-NoProfile','-NonInteractive','-File',helper,'-Directory',directory]);
  assert.equal(await readFile(args[args.indexOf('-File')+1],'utf8'),'# Synthetic helper sentinel: never execute.');
  assert.equal(options.timeout,15000);assert.equal(options.maxBuffer,16384);assert.equal(options.windowsHide,true);
 });
 await t.test('busy, malformed and unknown output never admit cleanup',async()=>{
  for(stdout of ['busy\r\n','','unknown','idle extra'])assert.equal(await packaged.managedMaintenanceIdle(directory),false);
  stdout=' idle\r\n';assert.equal(await packaged.managedMaintenanceIdle(directory),true);
  failure=Error('Synthetic helper execution denied.');
  await assert.rejects(packaged.managedMaintenanceIdle(directory),/Synthetic helper execution denied/);
  const workspace=path.join(root,'workspace'),fixture=path.join(workspace,'qa-test-aBc123');
  await mkdir(path.join(fixture,'data'),{recursive:true});
  await writeFile(path.join(fixture,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
  await writeFile(path.join(fixture,'data','keep.txt'),'Synthetic payload retained on helper failure.');
  const result=await packaged.runManagedMaintenance({workspace,now:Date.now()+10*86400000});
  assert.equal(result.removed,0);assert.equal(result.attempted,1);
  assert.match(result.skipped[0].reason,/Synthetic helper execution denied/);
  assert.equal(await readFile(path.join(fixture,'data','keep.txt'),'utf8'),'Synthetic payload retained on helper failure.');
 });
});
