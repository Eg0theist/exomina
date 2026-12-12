// Synthetic data and delayed filesystem receipts; production DiskGuard performs sizing.
import fs from 'node:fs/promises';
import {syncBuiltinESMExports,createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {DiskGuard} from '../desktop/disk-guard.mjs';

export async function diskUsageBackend(output){
 const raw=createRequire(import.meta.url)('original-fs').promises;
 const data=path.join(output,'data'),empty=path.join(output,'empty');await fs.mkdir(empty);
 for(const name of ['chat-memory','assets','runtime-tmp'])await fs.mkdir(path.join(data,name),{recursive:true});
 for(const [name,size]of [['chat-memory/one',1024],['assets/one',2048],['assets/two',4096],['runtime-tmp/one',8192]])await fs.writeFile(path.join(data,name),Buffer.alloc(size,1));
 const guard=new DiskGuard({dataDir:data,statfs:async()=>({bavail:10*1024**3,bsize:1,blocks:20*1024**3})});
 const emptyGuard=new DiskGuard({dataDir:empty});
 let mode='partial',gate=null,waiting=false,inFlight=false;
 const calls=[],receipts=[];
 return {
  calls,receipts,
  setMode(next){if(!['partial','healthy','error','empty'].includes(next))throw Error('Unknown fixture mode');mode=next;},
  hold(){if(gate)throw Error('Already held');let release;const promise=new Promise(resolve=>{release=resolve;});gate={promise,release};},
  waiting:()=>waiting,
  release(){gate?.release();},
  async invoke(method){
   calls.push(method);
   if(method==='disk.status')return guard.status();
   if(method!=='disk.usage')throw Error('Unexpected fixture call: '+method);
   if(inFlight)throw Error('Overlapping fixture measurement');inFlight=true;
   const nativeStat=raw.lstat,nowDescriptor=Object.getOwnPropertyDescriptor(performance,'now');
   let clock=0,assetFiles=0,lateCalls=0,usage;
   try{
    if(gate){waiting=true;await gate.promise;gate=null;waiting=false;}
    if(mode==='partial')Object.defineProperty(performance,'now',{configurable:true,value:()=>clock});
    raw.lstat=async(file,...args)=>{
     if(mode==='partial'&&clock>=5000)lateCalls++;
     if(mode==='error'&&file===path.join(data,'assets'))throw Object.assign(Error('Synthetic unreadable assets'),{code:'EIO'});
     const value=await nativeStat(file,...args);
     if(mode==='partial'&&path.dirname(file)===path.join(data,'assets')&&value.isFile()&&++assetFiles===2)clock=5001;
     return value;
    };
    syncBuiltinESMExports();
    usage=await (mode==='empty'?emptyGuard:guard).usage();
    receipts.push({mode,usage,lateCalls,assetFiles});return usage;
   }finally{
    raw.lstat=nativeStat;syncBuiltinESMExports();
    if(mode==='partial'){if(nowDescriptor)Object.defineProperty(performance,'now',nowDescriptor);else delete performance.now;}
    inFlight=false;
   }
  }
 };
}
