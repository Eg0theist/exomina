import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {currentUserProgramHome} from '../desktop/update-install-mode.mjs';
import {nativeInstallerQaSkip} from './support/native-installer-qa.mjs';

test('current-user Windows migration, update and rollback keep the existing profile',{skip:nativeInstallerQaSkip(),timeout:45000},async()=>{
  const base=fileURLToPath(new URL('../../Workspace/.exomina-qa-temp/',import.meta.url));await mkdir(base,{recursive:true});
  const output=await mkdtemp(path.join(base,'current-user-update-')),env={...process.env};
  for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  await promisify(execFile)(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('../scripts/qa-current-user-update.ps1',import.meta.url)),'-Output',output,'-Installer',fileURLToPath(new URL('../scripts/install-windows.ps1',import.meta.url))],{env,windowsHide:true,timeout:40000});
  const report=JSON.parse(await readFile(path.join(output,'current-user-update.json'),'utf8'));
  assert.equal(report.passed,true,report.error);assert.ok(Object.values(report.checks).every(value=>value===true));
  assert.equal(report.programHome,currentUserProgramHome(report.profileHome,path.join(output,'Local')),'PowerShell and host must select the identical per-profile program path');
});
