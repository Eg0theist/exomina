import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
export function measureInlineMarkdown({deadlineMs=5000,...options}={}){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('../test/support/inline-markdown-worker.mjs',import.meta.url),{workerData:options});let done=false;
  const finish=async(error,result)=>{if(done)return;done=true;clearTimeout(timer);await worker.terminate();if(error)reject(error);else resolve(result);};
  const timer=setTimeout(()=>finish(Error('Inline scan exceeded finite worker deadline')),deadlineMs);
  worker.once('message',result=>finish(null,result));worker.once('error',error=>finish(error));
  worker.once('exit',code=>{if(!done)finish(Error('Inline measurement worker exited without a result: '+code));});
 });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const reference=process.argv.includes('--reference'),comparison=reference||process.argv.includes('--comparison'),rows=[];
 for(const family of ['brackets','backticks'])rows.push(await measureInlineMarkdown({family,reference,warmups:comparison?1:3,samples:comparison?3:20,deadlineMs:reference?15000:5000}));
 console.log(JSON.stringify({runtime:process.version,platform:process.platform,rows},null,2));
}
