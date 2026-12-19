import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {nativeInstallerQaSkip} from './support/native-installer-qa.mjs';

const run=promisify(execFile);
const production=name=>new URL('../desktop/'+name,import.meta.url);
async function fixture(t,{canonical=false}={}){
  const root=await mkdtemp(path.join(tmpdir(),'exomina native update '));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:150}));
  const state=path.join(root,'state'),installed=canonical?path.join(root,'App','resources','app.asar.unpacked','desktop'):path.join(root,'installed scripts'),candidate=path.join(root,'candidate');
  await Promise.all([state,installed,candidate,path.join(root,'App')].map(dir=>mkdir(dir,{recursive:true})));
  const supervisor=path.join(installed,'update-supervisor.ps1'),runner=path.join(installed,'update-runner.ps1'),installer=path.join(installed,'installer.ps1');
  await copyFile(production('update-supervisor.ps1'),supervisor);
  await copyFile(production('update-fallback.ps1'),path.join(installed,'update-fallback.ps1'));
  const attempt=randomUUID(),id='synthetic-qualification',record={attemptId:attempt,buildId:id};
  await writeFile(path.join(candidate,'Exomina.exe'),'plain text; never executable');
  await writeFile(path.join(state,'pending-update.json'),JSON.stringify(record));
  const inspect=async name=>JSON.parse(await readFile(path.join(state,name),'utf8'));
  const launch=()=>run(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-File',supervisor,'-Installer',installer,'-Build',candidate,'-InstallHome',root,'-Exe',canonical?path.join(root,'App','Exomina.exe'):path.join(root,'missing previous.exe'),
      '-State',state,'-BuildId',id,'-AttemptId',attempt,'-AppPid','2147483646','-CurrentUser','-ProfileHome',root,'-PreviousApp',installed],
    {windowsHide:true,timeout:20000});
  return {root,state,installed,candidate,runner,installer,id,record,inspect,launch};
}

test('the OS supervisor and installed runner report an installer refusal with an inert candidate', {skip:nativeInstallerQaSkip()},async t=>{
  const f=await fixture(t);await copyFile(production('update-runner.ps1'),f.runner);
  // The real current-user runner invokes only this harmless fixture installer.
  await writeFile(f.installer,`param($InstallHome,$Build,$Owner,$Report,$UpdateLauncherPid,$BuildId,$AttemptId,[switch]$CurrentUser,$ProfileHome,$PreviousApp)
if (-not $CurrentUser -or -not [IO.File]::Exists((Join-Path $Build 'Exomina.exe')) -or $ProfileHome -ne $InstallHome) {exit 3}
[IO.File]::WriteAllText($Report,(@{ok=$false;buildId=$BuildId;attemptId=$AttemptId;installerPid=$PID;error='Synthetic inventory refusal'}|ConvertTo-Json -Compress))
exit 1`);
  await f.launch();
  assert.equal((await f.inspect('update-ready.json')).attemptId,f.record.attemptId);
  const result=await f.inspect('last-update.json');
  assert.equal(result.status,'failed');assert.match(result.message,/Synthetic inventory refusal/);
  assert.equal((await f.inspect('update-reopen.json')).status,'failed');
});

test('emergency recovery reads the original helper and recognizes its console reply after activation', {skip:nativeInstallerQaSkip()},async t=>{
  for(const [name,canonical,altered] of [['outside the exchanged folder',false,false],['moved with the previous program',true,false],['previous helper changed',true,true]]){
    await t.test(name,async t=>{
      const f=await fixture(t,{canonical}),previous=path.join(f.root,'App.previous-'+randomUUID().replaceAll('-',''));
      const previousScripts=path.join(previous,'resources','app.asar.unpacked','desktop');
      const script='param($InstallHome,$Previous,$BuildId,$CreatedAt)\n[IO.File]::WriteAllText((Join-Path $InstallHome "fallback-called.txt"),"called")\n[Console]::WriteLine("previous-program-ready")';
      await mkdir(previousScripts,{recursive:true});
      await writeFile(path.join(f.installed,'update-fallback.ps1'),script);
      await writeFile(path.join(previousScripts,'update-fallback.ps1'),altered?script+'\n# Changed bytes':script);
      await writeFile(path.join(f.root,'App','exomina.build.json'),JSON.stringify({id:f.id}));
      const control={...f.record,monitored:true,pid:2147483645,token:'a'.repeat(32),previous,createdAt:new Date().toISOString()};
      await writeFile(path.join(f.state,'install-report.json'),JSON.stringify({...f.record,ok:true,programCleanup:control}));
      await writeFile(path.join(f.state,'update-reopen.json'),JSON.stringify({...f.record,status:'launched'}));
      // In the swapped layout the new App can already be missing its helper.
      await writeFile(f.runner,canonical?'[IO.File]::Delete((Join-Path $PSScriptRoot "update-fallback.ps1"))':'exit 0');
      // The final launch is deliberately stopped by the missing fixture EXE.
      await assert.rejects(f.launch());
      const result=await f.inspect('last-update.json');assert.equal(result.status,'failed');
      if(altered){
        await assert.rejects(readFile(path.join(f.root,'fallback-called.txt')),{code:'ENOENT'});
        assert.match(result.message,/recovery helper changed/i);
      }else{
        assert.equal(await readFile(path.join(f.root,'fallback-called.txt'),'utf8'),'called');
        assert.match(result.message,/executable is missing/i);
      }
    });
  }
});

test('the native supervisor requires the monitored verdict from this installation', {skip:nativeInstallerQaSkip()},async t=>{
  for(const [name,token,status] of [['matched','a','installed'],['stale','b','failed']]){
    await t.test(name,async t=>{
      const f=await fixture(t),control={...f.record,monitored:true,pid:2147483645,token:'a'.repeat(32)};
      await writeFile(path.join(f.root,'App','exomina.build.json'),JSON.stringify({id:f.id}));
      for(const [file,value] of Object.entries({
        'install-report.json':{...f.record,ok:true,programCleanup:control},
        'update-reopen.json':{...f.record,status:'launched'},
        'update-activation.json':{...f.record,schema:1,status:'healthy',token:token.repeat(32)}
      }))await writeFile(path.join(f.state,file),JSON.stringify(value));
      await writeFile(f.runner,'# The synthetic runner has already published the prepared records.\nexit 0');
      // A stale verdict must never be accepted on a missing recovery path.
      if(status==='failed')await assert.rejects(f.launch());else await f.launch();
      assert.equal((await f.inspect('last-update.json')).status,status);
      await assert.rejects(readFile(path.join(f.state,'pending-update.json')),{code:'ENOENT'});
    });
  }
});

test('the coordinator started the way the app starts it acknowledges, then outlives the app and finishes', {skip:nativeInstallerQaSkip()},async t=>{
  const f=await fixture(t);await copyFile(production('update-runner.ps1'),f.runner);
  await writeFile(f.installer,`param($InstallHome,$Build,$Owner,$Report,$UpdateLauncherPid,$BuildId,$AttemptId,[switch]$CurrentUser,$ProfileHome,$PreviousApp)
[IO.File]::WriteAllText($Report,(@{ok=$false;buildId=$BuildId;attemptId=$AttemptId;installerPid=$PID;error='Synthetic inventory refusal'}|ConvertTo-Json -Compress))
exit 1`);
  const input={supervisor:path.join(f.installed,'update-supervisor.ps1'),installer:f.installer,build:f.candidate,installHome:f.root,exe:path.join(f.root,'missing previous.exe'),stateDir:f.state,
    buildId:f.id,attemptId:f.record.attemptId,currentUser:true,profileHome:f.root,previousApp:f.installed};
  // The stand-in app exits as soon as the coordinator acknowledges, as Exomina does.
  const app=await run(process.execPath,[fileURLToPath(new URL('./helpers/update-handoff-parent.mjs',import.meta.url)),JSON.stringify(input)],{windowsHide:true,timeout:40000});
  const handoff=JSON.parse(app.stdout.trim().split('\n').pop());
  assert.equal(handoff.acknowledged,true,'The coordinator did not acknowledge: '+app.stdout);
  assert.notEqual(handoff.supervisorPid,handoff.childPid,'The working coordinator must be independent of the app\'s own child.');
  // Only a coordinator that survived the app can run the installer and record its refusal.
  let result=null;const deadline=Date.now()+40000;
  while(Date.now()<deadline){try{result=await f.inspect('last-update.json');if(result.attemptId===f.record.attemptId)break;}catch{}await new Promise(resolve=>setTimeout(resolve,250));}
  assert.equal(result?.attemptId,f.record.attemptId,'No outcome was recorded after the app closed.');
  assert.equal(result.status,'failed');assert.match(result.message,/Synthetic inventory refusal/);
  // The coordinator works from the state folder; let it leave before the folder is removed.
  const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
  while(alive(handoff.supervisorPid)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
});
