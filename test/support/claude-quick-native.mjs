import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
export function runNativeQuick(scenario){
  const profile=mkdtempSync(path.join(os.tmpdir(),'exomina-native-quick-'));
  try{
    const began=performance.now();
    const proc=spawnSync(process.execPath,[fileURLToPath(new URL('./claude-quick-native-host.mjs',import.meta.url)),scenario,profile],{encoding:'utf8',windowsHide:true,shell:false,timeout:10000,maxBuffer:32000,env:{SystemRoot:process.env.SystemRoot||''}});
    let outcome=null;try{outcome=JSON.parse(proc.stdout.trim().split('\n').at(-1));}catch{}
    return {scenario,hostExitCode:proc.status,signal:proc.signal,error:proc.error?.message??null,stdout:proc.stdout,stderr:proc.stderr,outcome,elapsedMs:performance.now()-began};
  }finally{rmSync(profile,{recursive:true,force:true});}
}
