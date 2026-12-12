import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ProviderManager} from '../../desktop/providers.mjs';
const [scenario,dataDir]=process.argv.slice(2);
const native=fileURLToPath(new URL('./claude-quick-native-child.mjs',import.meta.url));
let launches=0;
const manager=new ProviderManager({dataDir,workspace:dataDir,claudePath:process.execPath,isProviderEnabled:()=>true,
  spawnImpl:(_executable,_args,options)=>{launches++;return spawn(process.execPath,[native,scenario],{cwd:options.cwd,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot||''}});}});
manager.adapters.clear();manager.claudeFreshAt=Date.now();
try{
  const outcome=await manager.oneShot('claude','Synthetic native request',{timeout:3000}).then(text=>({resolution:'resolved',text}),error=>({resolution:'rejected',message:error.message}));
  await new Promise(resolve=>setImmediate(resolve));
  console.log(JSON.stringify({...outcome,launches,metadataRemaining:manager.metadataProcesses.size,runtimeRemaining:manager.runtimeChildren.size}));
}finally{manager.close();}
