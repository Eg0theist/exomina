import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {temporaryDirectory} from './support/temporary-directory.mjs';

// PowerShell functions see their callers' locals. A local named like a script
// parameter silently changes what every called function reads; 0.7.77's
// current-user seed broke the "is Exomina closed?" check exactly this way.
const powershell=()=>path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const checker=fileURLToPath(new URL('../scripts/check-ps-scope.ps1',import.meta.url));
const check=file=>new Promise(resolve=>{
  const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  execFile(powershell(),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',checker,'-Path',file],{env,windowsHide:true,timeout:60000},(error,stdout)=>resolve({code:error?error.code:0,result:JSON.parse(stdout.trim())}));
});
const options={skip:process.platform!=='win32',timeout:90000};

test('the installer passes no per-install value through dynamic scope',options,async()=>{
  const {code,result}=await check(fileURLToPath(new URL('../scripts/install-windows.ps1',import.meta.url)));
  assert.deepEqual(result.findings,[],JSON.stringify(result.findings));
  assert.equal(code,0);
  assert.ok(result.functions>20&&result.scriptVariables>20,'the checker must actually see the installer');
});

test('the scope check catches the 0.7.77 seed pattern',options,async t=>{
  const directory=await temporaryDirectory(t,'exomina-ps-scope-');
  const file=path.join(directory,'seed.ps1');
  await writeFile(file,[
    'param([int]$UpdateLauncherPid = 0, [string]$BuildId = "")',
    'function Assert-Stopped { Get-Process | Where-Object { $_.Id -ne $UpdateLauncherPid } }',
    'function Assert-Explicit { Get-Process | Where-Object { $_.Id -ne $script:UpdateLauncherPid } }',
    'function Install-Program([string]$from) { Assert-Stopped; Assert-Explicit }',
    'function Initialize-Seed { $UpdateLauncherPid = 0; Install-Program "x" }',
    'function Read-Build([string]$BuildId) { Write-Output $BuildId }',
    'Initialize-Seed',
  ].join('\r\n'),'utf8');
  const {code,result}=await check(file);
  assert.equal(code,1);
  assert.deepEqual(result.findings.map(f=>`${f.variable} ${f.caller}->${f.callee}`),['UpdateLauncherPid Initialize-Seed->Assert-Stopped'],
    'only the bare nested read is a finding; $script: reads and a function reading its own parameter are not');
});
