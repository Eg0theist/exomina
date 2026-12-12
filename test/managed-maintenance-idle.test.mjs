import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

// The harness shadows Get-CimInstance before executing the actual helper.
// No real process enumeration, filesystem fixture or deletion is involved.
test('production PowerShell maintenance idle guard handles synthetic process states',{skip:process.platform!=='win32'},async t=>{
 const helper=fileURLToPath(new URL('../desktop/managed-maintenance-idle.ps1',import.meta.url));
 const harness=fileURLToPath(new URL('./fixtures/managed-maintenance-idle.ps1',import.meta.url));
 const target=fileURLToPath(new URL('./fixtures/synthetic fixture with spaces',import.meta.url));
 const executable=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout,stderr}=await promisify(execFile)(executable,['-NoProfile','-NonInteractive','-File',harness,'-Helper',helper,'-Target',target],{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:32768});
 assert.equal(stderr,'');
 const observations=JSON.parse(stdout);
 assert.equal(observations.length,18);
 for(const observed of observations)await t.test(observed.name,()=>{
  assert.equal(observed.queries,1,'Exactly one synthetic process query; no retries.');
  if(observed.expected==='error'){
   assert.match(observed.error,/Synthetic process provider unavailable/);
   assert.deepEqual(observed.output,[]);
  }else{
   assert.equal(observed.error,null);
   assert.deepEqual(observed.output,[observed.expected]);
  }
 });
});
