import test from 'node:test';
import assert from 'node:assert/strict';
import {ImageSupport} from '../desktop/image-support.mjs';
const meta={id:'a'.repeat(64),mimeType:'image/png',bytes:10,sha256:'a'.repeat(64)};
function fixture(approved=true){
 const published=[],events=[],runs=[],approvals=[],cancelled=[];let active={};
 const assets={put:async()=>meta,get:async()=>({...meta,dataBase64:'cGl4ZWxz'})};
 const providers={cancel:id=>cancelled.push(id),async run(input){runs.push(input);host.handle({type:'chat.delta',conversationId:input.conversationId,text:'Do not leak this delegated text'});host.handle({type:'chat.image.generated',conversationId:input.conversationId,dataBase64:'synthetic',mimeType:'image/png'});return {text:''};}};
 const host=new ImageSupport({assets,getProviders:()=>providers,getRun:()=>active,getWorkspace:()=>'/synthetic',isConnected:()=>true,canReadAsset:(_id,assetId)=>assetId===meta.id,approve:async request=>{approvals.push(request);return approved;},publish:async(id,attachment)=>published.push({id,attachment}),emit:event=>events.push(event)});
 return {host,published,events,runs,approvals,cancelled,providers,assets,stop:()=>active=null,restart:()=>active={}};
}
test('native image events persist before finish and expose only metadata',async()=>{const f=fixture();assert.equal(f.host.handle({type:'chat.image.generated',conversationId:'chat',dataBase64:'synthetic'}),true);await f.host.finish('chat');assert.equal(f.published.length,1);assert.equal(f.published[0].attachment.kind,'image');assert.ok(!JSON.stringify(f.published).includes('dataBase64'));});
test('another provider delegates only the approved image prompt with no host tools or session reuse',async()=>{const f=fixture();const result=await f.host.call('image_generate',{prompt:'A synthetic green square'},'chat');assert.match(result.content[0].text,/saved in this chat/);assert.equal(f.approvals.length,1);assert.match(f.approvals[0].detail,/OpenAI/);assert.equal(f.runs[0].provider,'codex');assert.deepEqual(f.runs[0].toolDefinitions,[]);assert.equal(f.runs[0].sessionId,undefined);assert.equal(f.published[0].id,'chat');assert.equal(f.events.length,0);});
test('declined, stopped and unavailable image access cannot run or expose pixels',async()=>{const f=fixture(false);await assert.rejects(f.host.call('image_generate',{prompt:'Decline'},'chat'),/declined/);assert.equal(f.runs.length,0);await assert.rejects(f.host.call('image_read',{id:'b'.repeat(64)},'chat'),/not available/);const image=await f.host.call('image_read',{id:meta.id},'chat');assert.equal(image.content[0].type,'image');f.stop();await assert.rejects(f.host.call('image_generate',{prompt:'Stopped'},'chat'),/no longer/);f.host.handle({type:'chat.image.generated',conversationId:'chat',dataBase64:'ignored'});await f.host.finish('chat');assert.equal(f.published.length,0);});
test('storage failures and empty provider results never report image success',async()=>{const f=fixture();f.assets.put=async()=>{throw Error('Private path must not leak')};await assert.rejects(f.host.call('image_generate',{prompt:'Synthetic'},'chat'),/could not safely save/);const g=fixture();g.providers.run=async()=>({text:'No image tool'});await assert.rejects(g.host.call('image_generate',{prompt:'Synthetic'},'chat'),/did not return an image/);});
test('unknown or consumed ChatGPT usage prevents a delegated image request',async()=>{const f=fixture();f.host.checkUsage=async()=>false;await assert.rejects(f.host.call('image_generate',{prompt:'Synthetic'},'chat'),/verified available/);assert.equal(f.approvals.length,0);assert.equal(f.runs.length,0);const g=fixture();let checks=0;g.host.checkUsage=async()=>++checks===1;await assert.rejects(g.host.call('image_generate',{prompt:'Synthetic'},'chat'),/no longer/);assert.equal(g.approvals.length,1);assert.equal(g.runs.length,0);});

test('overlapping generations return only their own saved image IDs',async()=>{
 const f=fixture(),first='a'.repeat(64),second='b'.repeat(64);
 const sessions=new Map();
 f.assets.put=async id=>({...meta,id,sha256:id});
 f.providers.run=options=>new Promise(resolve=>sessions.set(options.prompt.split('\n').at(-1),{id:options.conversationId,resolve}));
 const results=['first','second','empty'].map(prompt=>f.host.call('image_generate',{prompt},'chat'));
 const settled=Promise.allSettled(results);
 await new Promise(resolve=>setImmediate(resolve));
 for(const [name,id] of [['second',second],['first',first]]){
   const child=sessions.get(name);
   f.host.handle({type:'chat.image.generated',conversationId:child.id,dataBase64:id,mimeType:'image/png'});
 }
 for(const child of sessions.values())child.resolve();
 const [a,b,empty]=await settled;
 assert.deepEqual(JSON.parse(a.value.content[0].text).imageIds,[first]);
 assert.deepEqual(JSON.parse(b.value.content[0].text).imageIds,[second]);
 assert.match(empty.reason.message,/did not return an image/);
 assert.deepEqual(f.published.map(item=>item.attachment.id),[second,first]);
});

test('an image from a stopped generation cannot attach to a replacement reply',async()=>{
 const f=fixture();
 let child,finish;
 f.providers.run=options=>new Promise(resolve=>{child=options.conversationId;finish=resolve;});
 const pending=f.host.call('image_generate',{prompt:'Original'},'chat');
 await new Promise(resolve=>setImmediate(resolve));
 f.stop();f.restart();
 f.host.handle({type:'chat.image.generated',conversationId:child,dataBase64:'synthetic',mimeType:'image/png'});
 finish();
 await assert.rejects(pending,/has stopped/);
 assert.deepEqual(f.published,[]);
});

test('explicitly exposed publish failures surface their real reason while unmarked internal errors stay masked',async()=>{
 const f=fixture();
 f.host.publish=async()=>{throw Object.assign(Error('Reply image cap reached (64).'),{expose:true});};
 await assert.rejects(f.host.call('image_generate',{prompt:'Capped'},'chat'),/Reply image cap reached \(64\)/);

 const g=fixture();
 g.host.publish=async()=>{throw Error('EACCES C:\\Program Files\\Exomina\\Private\\secret.json');};
 await assert.rejects(g.host.call('image_generate',{prompt:'Internal'},'chat'),/could not safely save/);
});

test('shelfFull publish result still returns saved imageIds for inspection and export',async()=>{
 const f=fixture();
 f.host.publish=async()=>({attached:false,shelfFull:true,limit:64});
 const result=JSON.parse((await f.host.call('image_generate',{prompt:'Overflow'},'chat')).content[0].text);
 assert.deepEqual(result.imageIds,[meta.id]);
 assert.match(result.message,/inline image shelf|limit/i);
});
