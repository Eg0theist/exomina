// Production-module benchmark on newly owned synthetic system-temp fixtures.
// No real profile, workspace cleanup, account, process scan or model request.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {syncBuiltinESMExports} from 'node:module';
import {reviewManagedMaintenance} from '../desktop/managed-maintenance.mjs';
import {pruneTemporaryFiles} from '../desktop/disk-guard.mjs';

const options=Object.fromEntries(process.argv.slice(2).map(arg=>{const match=/^--(leaves|samples)=(\d+)$/.exec(arg);if(!match)throw Error('Use --leaves=N and --samples=N only.');return [match[1],Number(match[2])];}));
const leaves=options.leaves??512,samples=options.samples??3;
assert.ok(Number.isSafeInteger(leaves)&&leaves>=1&&leaves<=8192);
assert.ok(Number.isSafeInteger(samples)&&samples>=1&&samples<=10);
const base=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-recent-cleanup-benchmark-'));
const now=Date.now()+20*86400000,oldText='Old synthetic work.',nativeStat=fs.lstat,nativeOpen=fs.opendir;
const results=[];let active=false,counts,recentRoot;
fs.lstat=async(file,...args)=>{if(active){counts.stats++;if(String(file).startsWith(recentRoot+path.sep))counts.recentDescendantStats++;}return nativeStat(file,...args);};
fs.opendir=async(file,...args)=>{if(active){counts.opens++;if(file===recentRoot||String(file).startsWith(recentRoot+path.sep))counts.recentTreeOpens++;}return nativeOpen(file,...args);};
syncBuiltinESMExports();
try{
 for(const kind of ['managed','runtime'])for(const nested of [false,true]){
  const workspace=path.join(base,kind+'-'+(nested?'descendant':'root'));await fs.mkdir(workspace);
  const first=path.join(workspace,kind==='managed'?'qa-first-aBc123':'first'),later=path.join(workspace,kind==='managed'?'qa-later-dEf456':'later');
  recentRoot=kind==='managed'?path.join(first,'data'):first;
  const old=kind==='managed'?path.join(later,'data'):later;
  await fs.mkdir(recentRoot,{recursive:true});await fs.mkdir(old,{recursive:true});
  if(kind==='managed')for(const folder of [first,later]){
   await fs.writeFile(path.join(folder,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
   await fs.writeFile(path.join(folder,'result.json'),'Keep benchmark evidence.');
  }
  const large=nested?path.join(recentRoot,'z-large'):recentRoot;
  if(nested)await fs.mkdir(large);
  for(let index=0;index<leaves;index++)await fs.writeFile(path.join(large,'leaf-'+String(index).padStart(5,'0')+'.tmp'),'Synthetic data.');
  const witness=nested?path.join(recentRoot,'a-recent.tmp'):recentRoot;
  if(nested)await fs.writeFile(witness,'Recent synthetic data.');
  await fs.utimes(witness,new Date(now),new Date(now));
  const measurements=[];
  for(let sample=0;sample<samples;sample++){
   await fs.mkdir(old,{recursive:true});await fs.writeFile(path.join(old,'old.tmp'),oldText);
   counts={stats:0,opens:0,recentDescendantStats:0,recentTreeOpens:0};active=true;
   const start=performance.now();
   let result;try{result=kind==='managed'?await reviewManagedMaintenance({workspace,now}):await pruneTemporaryFiles(workspace,{now});}
   finally{active=false;}
   const elapsedMs=performance.now()-start;
   assert.equal(result.complete,true,'The normal-budget pass must finish.');
   const outcome=kind==='managed'?{candidates:result.candidates.length,eligibleBytes:result.candidates.reduce((sum,item)=>sum+item.bytes,0),complete:result.complete}:{removed:result.removed,bytes:result.bytes,kept:result.kept,complete:result.complete};
   if(kind==='managed'){assert.equal(outcome.candidates,1);assert.equal(outcome.eligibleBytes,Buffer.byteLength(oldText));}
   else{assert.equal(outcome.removed,1);assert.equal(outcome.bytes,Buffer.byteLength(oldText));assert.equal(outcome.kept,1);}
   measurements.push({elapsedMs,...counts,outcome});
  }
  assert.equal(await fs.readFile(path.join(large,'leaf-00000.tmp'),'utf8'),'Synthetic data.');
  if(kind==='managed')for(const folder of [first,later])assert.equal(await fs.readFile(path.join(folder,'result.json'),'utf8'),'Keep benchmark evidence.');
  const ordered=measurements.map(item=>item.elapsedMs).sort((a,b)=>a-b);
  results.push({kind,witness:nested?'descendant':'root',leaves,samples,medianMs:ordered[Math.floor(ordered.length/2)],measurements});
 }
 console.log(JSON.stringify({node:process.version,platform:process.platform,leaves,samples,results,limitations:'Synthetic warm filesystem; elapsed time includes native filesystem operations and varies by host. Counts cover lstat/opendir calls, not physical I/O or complete CPU/heap allocation. No real host cleanup or free-space gain measured.'},null,2));
}finally{
 active=false;fs.lstat=nativeStat;fs.opendir=nativeOpen;syncBuiltinESMExports();
 assert.equal(path.dirname(base),path.resolve(os.tmpdir()));
 assert.ok(path.basename(base).startsWith('exomina-recent-cleanup-benchmark-'));
 assert.equal((await fs.lstat(base)).isSymbolicLink(),false);
 await fs.rm(base,{recursive:true,force:true,maxRetries:0});
}
