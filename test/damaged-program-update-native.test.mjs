import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeInstallerQaSkip} from './support/native-installer-qa.mjs';

test('an update from Recovery repairs a main program that lost Exomina.exe and ignores an inherited PowerShell 7 module path',{skip:nativeInstallerQaSkip(),timeout:150000},async t=>{
  const base=fileURLToPath(new URL('../../Workspace/.exomina-qa-temp/',import.meta.url));await mkdir(base,{recursive:true});
  const output=await mkdtemp(path.join(base,'damaged-program-update-')),env={...process.env};
  for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  let report;
  try{
    await promisify(execFile)(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('../scripts/qa-damaged-program-update.ps1',import.meta.url)),'-Output',output,'-Installer',fileURLToPath(new URL('../scripts/install-windows.ps1',import.meta.url))],{env,windowsHide:true,timeout:120000});
  }finally{report=JSON.parse(await readFile(path.join(output,'damaged-program-update.json'),'utf8').catch(()=>'{}'));}
  assert.equal(report.passed,true,report.error);
  assert.deepEqual(Object.keys(report.checks).sort(),['damagedCopyPreservedForReview','inheritedPowerShell7ModulePathIgnored','missingLocationFileTreatedAsDamage','oldPathStillRefusesWithoutRepair','onlyRecoveryUpdatesMoveProgram','profileFoldersUntouched','recoveryUpdateInstallsWithVerifiedRollback','runningAppBlocksRepair','shortcutsToRemovedCopyOpenActiveProgram','startupRollbackStillWorks','unverifiedRecoveryKeepsBothCopies']);
  assert.ok(Object.values(report.checks).every(value=>value===true));
  // Passing runs leave nothing behind; failures keep their folder as evidence.
  t.after(()=>rm(output,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
});
