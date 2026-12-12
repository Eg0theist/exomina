import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,lstat,rm,rmdir,symlink,link,rename,unlink,cp,copyFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createPackage} from '@electron/asar';
import {stagingPaths,stageBuild,recoverStaging,inspectPackage,withStagingLock,assertPackageIdle,withholdStage,qualificationPath,qualificationHash} from '../scripts/stage-build.mjs';
import {programImageHash} from '../desktop/update-holds.mjs';
import {verifyLocalReceipt} from '../desktop/local-update-receipt.mjs';
import {packageLocal} from '../scripts/package-local.mjs';

const idle=async()=>{};
async function fixture(t){
  const home=await mkdtemp(path.join(os.tmpdir(),'exomina-staging-')),root=path.join(home,'Source');
  t.after(async()=>{assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith('exomina-staging-'));await rm(home,{recursive:true,force:true});});
  await mkdir(root);const p=stagingPaths(root);await mkdir(p.work,{recursive:true});
  await mkdir(path.join(home,'App'));await writeFile(path.join(home,'App','keep'),'installed');
  await mkdir(path.join(home,'App.previous-current'));await writeFile(path.join(home,'App.previous-current','keep'),'rollback');
  const make=async(dir,revision,{padding=0}={})=>{
    const build={id:'synthetic-build-'+revision,version:'0.5.0-beta.'+revision,builtAt:new Date(1700000000000+revision*1000).toISOString()};
    await mkdir(path.join(dir,'resources','app.asar.unpacked','desktop'),{recursive:true});
    const input=path.join(home,'asar-input-'+revision);await mkdir(input);
    if(padding)await writeFile(path.join(input,'a-padding.bin'),Buffer.alloc(padding,revision));
    await writeFile(path.join(input,'package.json'),JSON.stringify({version:build.version}));
    // The pinned ASAR API resolves with its output stream before the final
    // buffered write finishes. Inventory only a completed fixture archive.
    await createPackage(input,path.join(dir,'resources','app.asar'));
    await writeFile(path.join(dir,'Exomina.exe'),'synthetic executable '+revision);await writeFile(path.join(dir,'exomina.build.json'),JSON.stringify(build));
    await writeFile(path.join(dir,'resources','app.asar.unpacked','desktop','app-version.json'),JSON.stringify({version:build.version}));
    return build;
  };
  const protectedUnchanged=async()=>{for(const [folder,value] of [['App','installed'],['App.previous-current','rollback']])assert.equal(await readFile(path.join(home,folder,'keep'),'utf8'),value);};
  return {home,root,p,make,protectedUnchanged};
}
const present=file=>lstat(file).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});

test('withdrawal also retains a package whose executable has already gone missing',async t=>{
  const f=await fixture(t),old=await f.make(f.p.stage,1),exeSha256=await programImageHash(f.p.stage);
  await unlink(path.join(f.p.stage,'Exomina.exe'));
  const held=await withholdStage({root:f.root,expectedId:old.id,exeSha256,idle});
  assert.equal(await present(f.p.stage),false);
  assert.equal(await present(path.join(held.retained,'Exomina.exe')),false);
  assert.equal(JSON.parse(await readFile(path.join(held.retained,'exomina.build.json'),'utf8')).id,old.id);
});

test('after an incident only the withdrawn image stays refused and new files qualify on this PC first',async t=>{
  const host=await fixture(t);
  const old=await host.make(host.p.stage,1),hash=await programImageHash(host.p.stage);
  const withdraw={root:host.root,expectedId:old.id,exeSha256:hash,idle};
  await assert.rejects(withholdStage({...withdraw,exeSha256:'0'.repeat(64)}),/differs/);
  const retained=await withholdStage(withdraw);
  assert.deepEqual(await withholdStage(withdraw),retained);
  assert.equal(await present(host.p.stage),false);
  assert.equal(await programImageHash(retained.retained),hash);
  const calls=[];
  // An explicit candidate-only build never runs and cannot be staged unqualified.
  const next=await packageLocal({root:host.root,candidateOnly:true,prepare:async()=> '0.5.0-beta.2',run:async(root,args)=>{
    calls.push(args[0]);
    if(args[0].includes('electron-builder')){
      const stamp=await host.make(host.p.candidate,2);
      await writeFile(path.join(host.p.candidate,'exomina.build.json'),JSON.stringify({...stamp,localQualification:1}));
    }
  }});
  assert.equal(next.status,'candidate-only');
  assert.equal(calls.some(name=>name.includes('qa-update')),false);
  const promote=()=>stageBuild({root:host.root,idle});
  await assert.rejects(promote(),/needs a Windows qualification report/);
  const qualify={qualifyId:next.build.id,expectedHash:next.inventorySha256,settleMs:0};
  // The withdrawn image never runs, even under a new build stamp.
  const image=path.join(host.p.candidate,'Exomina.exe'),original=await readFile(image);
  await copyFile(path.join(retained.retained,'Exomina.exe'),image);
  const withdrawnHash=qualificationHash(await inspectPackage(host.p.candidate));
  await assert.rejects(packageLocal({...qualify,expectedHash:withdrawnHash,root:host.root,run:async()=>assert.fail('a withdrawn image must not run')}),/withdrawn/);
  await assert.rejects(promote(),/withdrawn/);
  await writeFile(image,original);
  // The local run is the protection canary: a file removed while the
  // candidate ran withholds the package and leaves no qualification report.
  await assert.rejects(packageLocal({...qualify,root:host.root,run:async(root,args)=>{if(args[0].includes('qa-update-candidate'))await unlink(image);}}),/changed during qualification.*withheld/);
  await writeFile(image,original);
  await assert.rejects(promote(),/needs a Windows qualification report/);
  const runs=[];
  const report=await packageLocal({...qualify,root:host.root,run:async(root,args)=>runs.push(args[0])});
  assert.deepEqual(runs,['scripts/qa-update-candidate.mjs','scripts/qa-update-handoff.mjs']);
  assert.equal(report.status,'qualified');
  await writeFile(image,'unqualified bytes');await assert.rejects(promote(),/does not match/);
  await writeFile(image,original);
  assert.equal((await promote()).build.id,next.build.id);
  assert.equal((await verifyLocalReceipt(host.p.release,host.p.stage,next.build.id)).receiptHash,next.inventorySha256);
  await host.protectedUnchanged();
});

test('normal packaging after a withdrawal qualifies the new files on this PC before staging them',async t=>{
  const f=await fixture(t);
  const old=await f.make(f.p.stage,1);
  await withholdStage({root:f.root,expectedId:old.id,exeSha256:await programImageHash(f.p.stage),idle});
  const runs=[];
  const result=await packageLocal({root:f.root,settleMs:0,prepare:async()=> '0.5.0-beta.2',record:async()=>{},prune:async()=>{},stage:options=>stageBuild({...options,idle}),run:async(root,args)=>{
    runs.push(args[0]);
    if(args[0].includes('electron-builder')){
      const stamp=await f.make(f.p.candidate,2);
      await writeFile(path.join(f.p.candidate,'exomina.build.json'),JSON.stringify({...stamp,localQualification:1}));
    }
  }});
  assert.deepEqual(runs.filter(name=>name.includes('qa-update')),['scripts/qa-update-candidate.mjs','scripts/qa-update-handoff.mjs']);
  assert.equal(result.build.id,'synthetic-build-2');
  assert.equal((await inspectPackage(f.p.stage)).build.id,'synthetic-build-2');
  await f.protectedUnchanged();
});

test('promotion reads fresh archive headers after package paths are replaced',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);
  // Offset zero happened to work for all original one-file archive fixtures.
  // Real releases change archive header sizes and packed-file offsets.
  for(const [revision,padding] of [[2,4096],[3,8192]]){
    const next=await f.make(f.p.candidate,revision,{padding});
    await inspectPackage(f.p.stage); // Prime the old pathname's ASAR cache.
    const result=await stageBuild({root:f.root,expectedId:next.id,idle});
    assert.equal(result.build.id,next.id);
    assert.equal((await inspectPackage(f.p.stage)).build.version,next.version);
    await f.protectedUnchanged();
  }
});

test('successive promotions retain exactly one stage and remove superseded bytes',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);
  for(const revision of [2,3,4]){
    const build=await f.make(f.p.candidate,revision),seen=[];
    const result=await stageBuild({root:f.root,expectedId:build.id,idle,verify:async dir=>seen.push(dir)});
    assert.deepEqual(seen,[f.p.candidate,f.p.stage]);assert.equal(result.cleanup.status,'removed');assert.ok(result.cleanup.bytes>0);
    assert.equal((await inspectPackage(f.p.stage)).build.id,build.id);
    assert.equal(await present(f.p.candidate),false);assert.equal(await present(f.p.previous),false);assert.equal(await present(f.p.journal),false);
    assert.deepEqual((await readdir(f.p.work)).sort(),['candidate']);await f.protectedUnchanged();
  }
});
test('an invalid candidate never displaces the current stage',async t=>{
  const f=await fixture(t),old=await f.make(f.p.stage,1);await f.make(f.p.candidate,2);
  await writeFile(path.join(f.p.candidate,'resources','app.asar.unpacked','desktop','app-version.json'),'{"version":"wrong"}');
  await assert.rejects(stageBuild({root:f.root,idle}),/versions/);assert.equal((await inspectPackage(f.p.stage)).build.id,old.id);assert.equal(await present(f.p.journal),false);await f.protectedUnchanged();
});
test('post-promotion verification failure restores the stage and preserves candidate',async t=>{
  const f=await fixture(t),old=await f.make(f.p.stage,1),next=await f.make(f.p.candidate,2);
  await assert.rejects(stageBuild({root:f.root,idle,verify:async dir=>{if(dir===f.p.stage)throw Error('synthetic verification failure');}}),/synthetic verification/);
  assert.equal((await inspectPackage(f.p.stage)).build.id,old.id);assert.equal((await inspectPackage(f.p.candidate)).build.id,next.id);assert.equal(await present(f.p.journal),false);await f.protectedUnchanged();
});
test('first stage succeeds without a previous package',async t=>{
  const f=await fixture(t),next=await f.make(f.p.candidate,1);const result=await stageBuild({root:f.root,idle});assert.equal(result.build.id,next.id);assert.equal(result.cleanup.bytes,0);await f.protectedUnchanged();
});
test('cleanup defers safely, blocks another promotion, and resumes from a remaining subset',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);const next=await f.make(f.p.candidate,2);
  const result=await stageBuild({root:f.root,idle:async dir=>{if(dir===f.p.previous)throw Error('synthetic locked file');}});
  assert.equal(result.cleanup.status,'deferred');assert.equal((await inspectPackage(f.p.stage)).build.id,next.id);
  await assert.rejects(stageBuild({root:f.root,idle}),/unfinished staging transaction/);
  await unlink(path.join(f.p.previous,'Exomina.exe')); // Simulate a partially completed deletion.
  assert.equal((await recoverStaging({root:f.root,idle})).cleanup.status,'removed');assert.equal(await present(f.p.previous),false);assert.equal(await present(f.p.journal),false);await f.protectedUnchanged();
});
test('changed and unexpected previous files are retained during cleanup recovery',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);await f.make(f.p.candidate,2);
  await stageBuild({root:f.root,idle:async dir=>{if(dir===f.p.previous)throw Error('defer');}});
  await writeFile(path.join(f.p.previous,'personal.txt'),'keep');
  const result=await recoverStaging({root:f.root,idle});assert.equal(result.cleanup.status,'deferred');assert.equal(await readFile(path.join(f.p.previous,'personal.txt'),'utf8'),'keep');assert.equal(await present(path.join(f.p.previous,'Exomina.exe')),true);
});
test('a crash during an uncommitted swap restores old stage without deleting either input',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);await f.make(f.p.candidate,2);
  const previous=await inspectPackage(f.p.stage),next=await inspectPackage(f.p.candidate);
  await writeFile(f.p.journal,JSON.stringify({schema:1,phase:'prepared',candidate:f.p.candidate,previous,next}));await rename(f.p.stage,f.p.previous);await rename(f.p.candidate,f.p.stage);
  assert.equal((await recoverStaging({root:f.root,idle})).status,'restored');assert.equal((await inspectPackage(f.p.stage)).build.id,previous.build.id);assert.equal((await inspectPackage(f.p.candidate)).build.id,next.build.id);await f.protectedUnchanged();
});
test('external paths, unexpected directories and hard links are refused before mutations',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);const outside=path.join(f.home,'App','candidate','win-unpacked');await f.make(outside,2);
  await assert.rejects(stageBuild({root:f.root,candidate:outside,idle}),/Candidate must/);
  await f.make(f.p.candidate,3);await mkdir(path.join(f.p.candidate,'Private'));await assert.rejects(stageBuild({root:f.root,idle}),/Unexpected package directory/);await rmdir(path.join(f.p.candidate,'Private'));
  await link(path.join(f.p.stage,'Exomina.exe'),path.join(f.p.candidate,'linked.exe'));await assert.rejects(stageBuild({root:f.root,idle}),/Linked package/);await f.protectedUnchanged();
});
test('linked staging ancestors and recovery paths outside Workspace are refused',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);await f.make(f.p.candidate,2);
  const next=await inspectPackage(f.p.candidate);await writeFile(f.p.journal,JSON.stringify({schema:1,phase:'prepared',candidate:path.join(f.home,'App','missing'),next,previous:await inspectPackage(f.p.stage)}));
  await assert.rejects(recoverStaging({root:f.root,idle}),/Candidate must/);await unlink(f.p.journal);
  const alternate=path.join(f.home,'linked-source');await symlink(f.root,alternate,process.platform==='win32'?'junction':'dir');await assert.rejects(withStagingLock(alternate,async()=>{}),/Linked source/);await f.protectedUnchanged();
});
test('the staging lock rejects concurrent writers and remains owned by its holder',async t=>{
  const f=await fixture(t);
  await withStagingLock(f.root,async()=>{await assert.rejects(withStagingLock(f.root,async()=>assert.fail()),/Another build/);assert.equal(await present(f.p.lock),true);});assert.equal(await present(f.p.lock),false);
});
test('package orchestration uses the fixed candidate and leaves current stage on build failure',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);const calls=[];
  let recorded;
  await packageLocal({root:f.root,prepare:async root=>{assert.equal(root,f.root);return '0.5.0-beta.2';},record:async(root,build)=>{assert.equal(root,f.root);recorded=build;},run:async(root,args)=>{calls.push(args);if(args[0].includes('electron-builder'))await f.make(f.p.candidate,2);},stage:options=>stageBuild({...options,idle})});
  assert.equal(recorded.id,'synthetic-build-2');
  assert.ok(calls.find(args=>args[0].includes('electron-builder')).includes('--config.directories.output='+path.dirname(f.p.candidate)));assert.equal((await inspectPackage(f.p.stage)).build.id,'synthetic-build-2');
  await assert.rejects(packageLocal({root:f.root,prepare:async()=> '0.5.0-beta.3',run:async(root,args)=>{if(args[0].includes('electron-builder')){await f.make(f.p.candidate,3);throw Error('synthetic build failure');}}}),/synthetic build failure/);
  assert.equal((await inspectPackage(f.p.stage)).build.id,'synthetic-build-2');await assert.rejects(packageLocal({root:f.root,prepare:async()=>assert.fail('version must not advance')}),/previous build transaction/);await f.protectedUnchanged();
});

test('a failed retained-profile check withholds the candidate and preserves the last good update',async t=>{
  const f=await fixture(t);await f.make(f.p.stage,1);const calls=[];
  await assert.rejects(packageLocal({root:f.root,prepare:async()=> '0.5.0-beta.2',record:async()=>assert.fail('failed candidate must not be recorded'),
    run:async(root,args)=>{calls.push(args[0]);if(args[0].includes('electron-builder'))await f.make(f.p.candidate,2);if(args[0]==='scripts/qa-update-candidate.mjs')throw Error('Synthetic legacy profile refused');},
    stage:()=>assert.fail('failed candidate must not be promoted')}),/legacy profile refused/);
  assert.ok(calls.indexOf('scripts/qa-update-candidate.mjs')>calls.indexOf('scripts/stamp-build.mjs'));
  assert.equal((await inspectPackage(f.p.stage)).build.id,'synthetic-build-1');assert.equal((await inspectPackage(f.p.candidate)).build.id,'synthetic-build-2');await f.protectedUnchanged();
});
test('Windows process check detects a package script in use',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);await f.make(f.p.candidate,1);const script=path.join(f.p.candidate,'resources','hold.mjs');await writeFile(script,"console.log('ready');setInterval(()=>{},1000);");
  const child=spawn(process.execPath,[script],{windowsHide:true,stdio:['ignore','pipe','ignore']});t.after(()=>child.kill());await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',resolve);});
  await assert.rejects(assertPackageIdle(f.p.candidate),/in use|process state/);child.kill();await new Promise(resolve=>child.once('exit',resolve));
});
test('a stale staging lock from an exited build is reclaimed with its unpromoted candidate',async t=>{
  const f=await fixture(t);
  const exited=spawn(process.execPath,['-e','']);await new Promise(r=>exited.once('close',r));
  await writeFile(f.p.lock,JSON.stringify({pid:exited.pid,startedAt:new Date().toISOString()}));
  await mkdir(f.p.candidate,{recursive:true});await writeFile(path.join(f.p.candidate,'partial'),'x');
  let ran=false;await withStagingLock(f.root,async()=>{ran=true;});
  assert.equal(ran,true);assert.equal(await present(f.p.lock),false);assert.equal(await present(path.dirname(f.p.candidate)),false);
  // An unreadable owner is never presumed gone.
  await writeFile(f.p.lock,'');await assert.rejects(withStagingLock(f.root,async()=>assert.fail()),/Another build/);await unlink(f.p.lock);
  // With a transaction journal, the candidate stays for recovery.
  await writeFile(f.p.lock,JSON.stringify({pid:exited.pid}));await mkdir(f.p.candidate,{recursive:true});await writeFile(f.p.journal,'{}');
  await withStagingLock(f.root,async()=>{});assert.equal(await present(f.p.candidate),true);
});
