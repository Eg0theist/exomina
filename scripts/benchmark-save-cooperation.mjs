// Synthetic production-Store measurement. No owner data or provider requests.
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Session} from 'node:inspector/promises';
const arg=name=>process.argv.find(value=>value.startsWith(name+'='))?.slice(name.length+1);
const moduleUrl=arg('--module')?pathToFileURL(path.resolve(arg('--module'))):new URL('../desktop/store.mjs',import.meta.url);
const {Store}=await import(moduleUrl);
const journalUrl=new URL('./state-journal.mjs',moduleUrl);
const {readLibrary}=await import(journalUrl);
const quick=process.argv.includes('--quick'),rounds=Number(arg('--rounds')||3);
const shapes=quick?[{chats:1,messages:10000,body:512}]:[
  {chats:1,messages:100000,body:128},
  {chats:100,messages:1000,body:128},
  {chats:30,messages:1000,body:2048}
];
assert.ok(Number.isInteger(rounds)&&rounds>0&&rounds<=20,'Use --rounds=1 through --rounds=20');
if(arg('--shape')!==undefined)assert.ok(Number.isInteger(Number(arg('--shape')))&&Number(arg('--shape'))>=0&&Number(arg('--shape'))<shapes.length,'Unknown measurement shape');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const results=[];
for(const [shapeIndex,shape] of shapes.entries()){
  if(arg('--shape')!==undefined&&shapeIndex!==Number(arg('--shape')))continue;
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-save-cooperation-'));
  try{
    const store=new Store(dir,{journal:true,journalAgeMs:Infinity,journalBytes:Infinity});await store.init();
    for(let c=0;c<shape.chats;c++){
      const chat=store.create('codex');chat.id='chat-'+c;
      chat.messages=Array.from({length:shape.messages},(_,m)=>({id:'message-'+m,role:m%2?'assistant':'user',content:'x'.repeat(shape.body),createdAt:'2026-01-01T00:00:00.000Z'}));
    }
    await store.save();await store.checkpoint();const stateBytes=(await readFile(path.join(dir,'state.json'))).length;
    // Warm comparison and the JS engine before recorded rounds.
    await store.save({recent:true});await store.queue;
    const samples=[];let phase='idle';
    const journalPass=store.journalPass.bind(store);store.journalPass=async recent=>{phase=recent?'recent':'full';try{return await journalPass(recent);}finally{phase='between';}};
    for(let round=0;round<rounds;round++){
      globalThis.gc?.();await new Promise(r=>setTimeout(r,10));
      const chat=store.state.conversations[0];
      chat.messages[0].content='Old edit '+round;chat.messages.push({role:'user',content:'New input '+round});
      const profiler=process.argv.includes('--profile')?new Session():null;const clockOffset=Number(process.hrtime.bigint())/1e6-performance.now();
      if(profiler){profiler.connect();await profiler.post('Profiler.enable');await profiler.post('Profiler.setSamplingInterval',{interval:500});await profiler.post('Profiler.start');}
      let running=true,last=performance.now(),maxGapMs=0,ticks=0;const gaps=[];
      const pulse=()=>{if(!running)return;const now=performance.now();const gap=now-last;maxGapMs=Math.max(maxGapMs,gap);if(gap>10)gaps.push({ms:gap,phase,startMs:last,endMs:now});last=now;ticks++;setImmediate(pulse);};
      setImmediate(pulse);
      const start=performance.now(),saving=store.save({recent:true}),callMs=performance.now()-start;
      await saving;const recentMs=performance.now()-start;
      await store.queue;const settledMs=performance.now()-start;
      // Include the final synchronous tail of the writer.
      await new Promise(r=>setImmediate(r));running=false;
      let hotFunctions;
      if(profiler){const {profile}=await profiler.post('Profiler.stop');profiler.disconnect();const counts=new Map();for(const id of profile.samples||[])counts.set(id,(counts.get(id)||0)+1);hotFunctions=profile.nodes.map(n=>({name:n.callFrame.functionName,url:n.callFrame.url,line:n.callFrame.lineNumber+1,positions:n.positionTicks,samples:counts.get(n.id)||0})).sort((a,b)=>b.samples-a.samples).slice(0,15);let stamp=profile.startTime/1000-clockOffset;const nodes=new Map(profile.nodes.map(n=>[n.id,n]));for(let i=0;i<(profile.samples||[]).length;i++){stamp+=profile.timeDeltas[i]/1000;for(const gap of gaps)if(stamp>=gap.startMs&&stamp<=gap.endMs){const name=nodes.get(profile.samples[i]).callFrame.functionName||'(anonymous)';gap.functions??={};gap.functions[name]=(gap.functions[name]||0)+1;}}}
      const expected=JSON.parse(JSON.stringify({...store.state,conversations:store.state.conversations.filter(c=>!c.private)}));
      const actual=await readLibrary(dir);assert.deepEqual(actual,expected);
      samples.push({round,callMs,recentMs,settledMs,maxGapMs,ticks,gaps:gaps.sort((a,b)=>b.ms-a.ms).slice(0,5),hotFunctions,reopenedHash:hash(actual)});
    }
    results.push({shape,stateBytes,samples});
  }finally{await rm(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify({node:process.version,module:moduleUrl.href,rounds,results},null,2));

