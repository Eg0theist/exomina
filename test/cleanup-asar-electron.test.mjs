import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,utimes} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {createPackage} from '@electron/asar';

const exec=promisify(execFile);
const ELECTRON=path.resolve('node_modules/electron/dist/electron.exe');
const DAY=86400000,HOUR=3600000;
const INSTALLED={id:'11111111-0000-4000-8000-000000000171',version:'0.7.171',builtAt:'2026-12-04T01:31:20.429Z'};

async function hasElectron(){
  return readFile(ELECTRON).then(()=>true,()=>false);
}

async function createRealAsar(scratchRoot,destination){
  const input=path.join(scratchRoot,'asar-input');
  await mkdir(path.join(input,'desktop'),{recursive:true});
  await writeFile(path.join(input,'package.json'),JSON.stringify({name:'fixture',version:'0.7.171'}));
  await writeFile(path.join(input,'desktop','main.mjs'),'export const ok=true;\n');
  await mkdir(path.dirname(destination),{recursive:true});
  await createPackage(input,destination);
  await rm(input,{recursive:true,force:true});
  return (await stat(destination)).size;
}

async function runInElectron(code){
  const {stdout,stderr}=await exec(ELECTRON,['--input-type=module','-e',code],{
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
    windowsHide:true,
    timeout:30000,
    maxBuffer:2*1024*1024,
  });
  return {stdout,stderr};
}

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'exomina-asar-cleanup-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('pruneBuildOutput inside Electron scans a recent build without locking app.asar and removes an idle build cleanly',async t=>{
  if(!await hasElectron())return t.skip('Electron runtime not installed');
  const root=await fixture(t);
  const later=Date.now()+2*DAY;
  const releaseDir=path.join(root,'release'),stage=path.join(releaseDir,'win-unpacked');
  await mkdir(path.join(stage,'resources'),{recursive:true});
  const stampFile=path.join(stage,'exomina.build.json');
  const exeFile=path.join(stage,'Exomina.exe');
  const asarFile=path.join(stage,'resources','app.asar');
  const recentFile=path.join(stage,'zzz-recent.log');
  await writeFile(stampFile,JSON.stringify(INSTALLED));
  await writeFile(exeFile,'MZ'+'x'.repeat(62));
  const asarBytes=await createRealAsar(root,asarFile);
  await writeFile(recentFile,'recent');
  const recentAt=new Date(later-HOUR);
  await utimes(recentFile,recentAt,recentAt);
  const expectedStageBytes=(await stat(stampFile)).size+(await stat(exeFile)).size+asarBytes+(await stat(recentFile)).size;

  const moduleUrl=new URL('../desktop/build-output-cleanup.mjs',import.meta.url).href;
  const code=`
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    import path from 'node:path';
    const rawFs=createRequire(import.meta.url)('original-fs').promises;
    const {pruneBuildOutput}=await import(${JSON.stringify(moduleUrl)});
    const releaseDir=${JSON.stringify(releaseDir)};
    const stage=${JSON.stringify(stage)};
    const status={supported:true,installed:${JSON.stringify(INSTALLED)},staged:null,inProgress:false};

    // 1. Recent pass walks past resources/app.asar before seeing zzz-recent.log.
    // It must not open or lock app.asar, so staging can rename win-unpacked right after.
    const recent=await pruneBuildOutput({release:releaseDir,status,now:${later}});
    assert.equal(recent.reason,'recent',JSON.stringify(recent));
    assert.equal(recent.complete,true,JSON.stringify(recent));
    const moved=path.join(releaseDir,'win-unpacked-renamed');
    await rawFs.rename(stage,moved);
    await rawFs.rename(moved,stage);

    // 2. Idle pass (>1 day past zzz-recent.log) must measure physical app.asar bytes,
    // retire win-unpacked, and remove it completely.
    const idle=await pruneBuildOutput({release:releaseDir,status,now:${later+2*DAY}});
    assert.equal(idle.complete,true,JSON.stringify(idle));
    assert.equal(idle.removed,1,JSON.stringify(idle));
    assert.equal(idle.bytes,${expectedStageBytes},JSON.stringify(idle));
    await assert.rejects(rawFs.lstat(stage),{code:'ENOENT'});
    console.log('OK');
  `;
  const {stdout}=await runInElectron(code);
  assert.match(stdout,/OK/);
});

test('DiskGuard inside Electron measures and prunes temp folders containing app.asar without locking them',async t=>{
  if(!await hasElectron())return t.skip('Electron runtime not installed');
  const root=await fixture(t);
  const later=Date.now()+2*DAY;
  const tempRoot=path.join(root,'temp'),scratch=path.join(tempRoot,'exomina-qa-asar-1');
  const asarFile=path.join(scratch,'resources','app.asar');
  const asarBytes=await createRealAsar(root,asarFile);

  const moduleUrl=new URL('../desktop/disk-guard.mjs',import.meta.url).href;
  const code=`
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    import path from 'node:path';
    const rawFs=createRequire(import.meta.url)('original-fs').promises;
    const {measureUsageFolder,pruneTemporaryFiles}=await import(${JSON.stringify(moduleUrl)});
    const tempRoot=${JSON.stringify(tempRoot)};
    const scratch=${JSON.stringify(scratch)};

    const usage=await measureUsageFolder(tempRoot);
    assert.deepEqual(usage,{bytes:${asarBytes},complete:true});
    // Must not lock app.asar during usage scan.
    const moved=path.join(tempRoot,'exomina-qa-asar-moved');
    await rawFs.rename(scratch,moved);
    await rawFs.rename(moved,scratch);

    const pruned=await pruneTemporaryFiles(tempRoot,{now:${later},maxAgeDays:1});
    assert.equal(pruned.complete,true,JSON.stringify(pruned));
    assert.equal(pruned.removed,1,JSON.stringify(pruned));
    assert.equal(pruned.bytes,${asarBytes},JSON.stringify(pruned));
    await assert.rejects(rawFs.lstat(scratch),{code:'ENOENT'});
    console.log('OK');
  `;
  const {stdout}=await runInElectron(code);
  assert.match(stdout,/OK/);
});

test('managed maintenance inside Electron removes synthetic install payloads containing app.asar',async t=>{
  if(!await hasElectron())return t.skip('Electron runtime not installed');
  const root=await fixture(t);
  const later=Date.now()+10*DAY;
  const workspace=path.join(root,'workspace');
  const qaDir=path.join(workspace,'qa-update-Ab12Cd');
  const installDir=path.join(qaDir,'install');
  await mkdir(installDir,{recursive:true});
  await writeFile(path.join(qaDir,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
  const asarBytes=await createRealAsar(root,path.join(installDir,'resources','app.asar'));

  const moduleUrl=new URL('../desktop/managed-maintenance.mjs',import.meta.url).href;
  const code=`
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    const rawFs=createRequire(import.meta.url)('original-fs').promises;
    const {runManagedMaintenance}=await import(${JSON.stringify(moduleUrl)});
    const result=await runManagedMaintenance({workspace:${JSON.stringify(workspace)},now:${later},idleCheck:async()=>true});
    assert.equal(result.complete,true,JSON.stringify(result));
    assert.equal(result.removed,1,JSON.stringify(result));
    assert.equal(result.bytes,${asarBytes},JSON.stringify(result));
    await assert.rejects(rawFs.lstat(${JSON.stringify(installDir)}),{code:'ENOENT'});
    console.log('OK');
  `;
  const {stdout}=await runInElectron(code);
  assert.match(stdout,/OK/);
});

test('workspaceArchivePreview inside Electron measures folders containing app.asar without locking them',async t=>{
  if(!await hasElectron())return t.skip('Electron runtime not installed');
  const root=await fixture(t);
  const workspace=path.join(root,'workspace'),project=path.join(workspace,'demo-app');
  const asarFile=path.join(project,'resources','app.asar');
  const asarBytes=await createRealAsar(root,asarFile);

  const moduleUrl=new URL('../desktop/workspace-archive-preview.mjs',import.meta.url).href;
  const code=`
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    import path from 'node:path';
    const rawFs=createRequire(import.meta.url)('original-fs').promises;
    const {workspaceArchivePreview}=await import(${JSON.stringify(moduleUrl)});
    const preview=await workspaceArchivePreview(${JSON.stringify(workspace)},{minBytes:1});
    assert.equal(preview.complete,true,JSON.stringify(preview));
    assert.equal(preview.entries.length,1,JSON.stringify(preview));
    assert.equal(preview.entries[0].bytes,${asarBytes},JSON.stringify(preview));
    const moved=path.join(${JSON.stringify(workspace)},'demo-app-moved');
    await rawFs.rename(${JSON.stringify(project)},moved);
    await rawFs.rename(moved,${JSON.stringify(project)});
    console.log('OK');
  `;
  const {stdout}=await runInElectron(code);
  assert.match(stdout,/OK/);
});
