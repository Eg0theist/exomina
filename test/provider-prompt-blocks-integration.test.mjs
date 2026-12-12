import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ProviderManager} from '../desktop/providers.mjs';
import {QuickChild} from './support/claude-quick-fixture.mjs';

const blocks=[{text:'Stable instructions.\n'},{text:'Earlier chat α😀\n',cache:true},{text:'Current request.',cache:true}];
const prompt=blocks.map(block=>block.text).join('');
const image={mimeType:'image/png',dataBase64:'aW1hZ2U='};
for(const card of [
 {id:'valid',promptBlocks:blocks,expected:blocks.map((block,index)=>({type:'text',text:block.text,...(index===1?{cache_control:{type:'ephemeral',ttl:'1h'}}:{})}))},
 {id:'plain',expected:[{type:'text',text:prompt}]},
 {id:'mismatched',promptBlocks:[{text:'Different prompt.',cache:true}],expected:[{type:'text',text:prompt}]},
])test('provider integration preserves upstream prompt blocks and quick completion: '+card.id,{timeout:10000},async t=>{
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'exomina-provider-composition-')),children=[],frames=[];
 const original=structuredClone(card.promptBlocks);
 const manager=new ProviderManager({dataDir,workspace:dataDir,claudePath:process.execPath,isProviderEnabled:()=>true,getRuntimePath:async()=>process.execPath,
  gateway:{url:'http://127.0.0.1:1',token:'synthetic-token',script:path.join(dataDir,'gateway.mjs')},
  emit:()=>{},spawnImpl:(_executable,args)=>{
   const child=new QuickChild();children.push(child);
   if(args.includes('stream-json'))child.stdin.on('data',chunk=>frames.push(JSON.parse(chunk.toString())));
   else child.stdin.once('finish',()=>queueMicrotask(()=>{child.stdout.write(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Background reply.'})+'\n');child.finish();}));
   return child;
  }});
 manager.adapters.clear();manager.claudeFreshAt=Date.now();
 t.after(async()=>{manager.close();for(const child of children)child.kill();await new Promise(resolve=>setImmediate(resolve));await rm(dataDir,{recursive:true,force:true});});
 const pending=manager.run({provider:'claude',conversationId:'synthetic-main',prompt,promptBlocks:card.promptBlocks,images:[image]});
 let rejected;pending.catch(error=>{rejected=error;});
 while(!frames.length){t.signal.throwIfAborted();if(rejected)throw rejected;await new Promise(resolve=>setImmediate(resolve));}
 const child=children[0];child.stdout.write(JSON.stringify({type:'result',subtype:'success',session_id:'synthetic-session',result:'Main reply.'})+'\n');child.finish();
 assert.equal((await pending).text,'Main reply.');
 assert.equal(await manager.oneShot('claude','Synthetic background request',{timeout:1000}),'Background reply.');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(frames[0].message.content,[...card.expected,{type:'image',source:{type:'base64',media_type:image.mimeType,data:image.dataBase64}}]);
 assert.deepEqual(card.promptBlocks,original);
 assert.equal(manager.quickRequests.size,0);assert.equal(manager.metadataProcesses.size,0);
});
