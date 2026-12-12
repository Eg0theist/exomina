import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {LiveFollowups} from '../desktop/live-followups.mjs';
import {fixture,png,textUpload} from './support/upload-disposal-fixture.mjs';

async function selected(t){
 const f=await fixture(t),alias=path.join(f.root,'selected'),second=path.join(f.root,'second'),kind=process.platform==='win32'?'junction':'dir';
 await fs.mkdir(second);await fs.symlink(f.workspace,alias,kind);f.settings.workspace=alias;
 return {...f,alias,second,redirect:async()=>{await fs.unlink(alias);await fs.symlink(second,alias,kind);}};
}

test('prepared attachment paths reach an inert initial provider handoff without using later global settings',async t=>{
 const f=await selected(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]),input=await f.uploads.input(records),calls=[];
 const runner={run:async request=>{calls.push(request);return {text:'Synthetic handoff'};}};
 f.settings.workspace=f.second;await f.redirect();
 await runner.run({prompt:input.context,images:input.images,attachments:input.files});
 assert.equal(calls.length,1);assert.deepEqual(calls[0].attachments,[{path:path.join(f.workspace,a.relativePath),name:a.name}]);
 assert.equal(await fs.readFile(calls[0].attachments[0].path,'utf8'),'SYNTHETIC_UPLOAD');
 assert.match(calls[0].prompt,/SYNTHETIC_UPLOAD/);
});

test('actual LiveFollowups preserves canonical files across steer, side answer and completion continuation',async t=>{
 const f=await selected(t),a=await f.put({name:'synthetic.png',mimeType:'image/png',dataBase64:png});
 const run={message:{id:'reply',content:'Synthetic task',activity:[]},cancelled:false},chat={id:'chat',messages:[]},seen=[];
 let redirected=false;
 const agent=new LiveFollowups({
  getRun:()=>run,getChat:()=>chat,save:async()=>{},emit:()=>{},stop:()=>{},
  prepare:async payload=>{
   const records=f.uploads.resolve(payload.attachments),input=await f.uploads.input(records);
   return {selection:{provider:'synthetic',model:'synthetic'},native:false,prompt:input.context+payload.text,images:input.images,attachments:records.map(row=>row.attachment),files:input.files};
  },
  steer:async(_id,prepared)=>{if(!redirected){redirected=true;await f.redirect();f.settings.workspace=f.second;}seen.push({stage:'steer',files:prepared.files});return false;},
  execute:async request=>{seen.push({stage:'answer',files:request.files});assert.equal(request.images[0].dataBase64,png);return {text:'Synthetic answer'};},
 });
 await agent.send({conversationId:'chat',text:'Inspect this reference.',provider:'synthetic',attachments:[a.uploadId]});
 await agent.settle('chat');
 await agent.beforeComplete('chat',{text:'Synthetic completion'},async request=>{
  seen.push({stage:'continuation',files:request.files});
  for(const item of request.items)await agent.update('chat',{id:item.id,status:'handled',summary:'Synthetic file contract checked'});
  return {text:'Synthetic final'};
 });
 assert.deepEqual(seen.slice(0,2).map(row=>row.stage).sort(),['answer','steer']);assert.equal(seen[2].stage,'continuation');
 for(const row of seen){assert.deepEqual(row.files,[{path:path.join(f.workspace,a.relativePath),name:a.name}]);assert.equal((await fs.readFile(row.files[0].path)).toString('base64'),png);}
 assert.equal(agent.inputs.size,0);assert.equal(agent.pending.size,0);
});

test('actual LiveFollowups admits no steer or side answer when attachment preparation detects a changed root',async t=>{
 const f=await selected(t),a=await f.put(textUpload()),run={message:{id:'reply'},cancelled:false};let calls=0;
 await f.redirect();
 const agent=new LiveFollowups({getRun:()=>run,getChat:()=>({messages:[]}),save:async()=>{},emit:()=>{},stop:()=>{},
  prepare:async payload=>f.uploads.input(f.uploads.resolve(payload.attachments)),steer:async()=>{calls++;},execute:async()=>{calls++;}});
 await assert.rejects(agent.send({conversationId:'chat',text:'Synthetic followup',attachments:[a.uploadId]}),/folder changed|again/i);
 assert.equal(calls,0);assert.deepEqual(run.message.followups,[]);assert.equal(agent.pending.size,0);
});
