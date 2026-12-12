import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {setImmediate as tick} from 'node:timers/promises';
import {ImageSupport} from '../desktop/image-support.mjs';
import {AssetStore} from '../desktop/assets.mjs';
import {fixture,deferred} from './support/media-ownership-cases.mjs';
import {providerFixture} from './support/provider-workspace-fixture.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKxoAAAAASUVORK5CYII=';
const digest=value=>createHash('sha256').update(value).digest('hex');
const saveFailure=/could not safely save/;
function clean(host){assert.equal(host.routes.size,0);assert.equal(host.parents.size,0);}
async function waitTurns(n=3){for(let i=0;i<n;i++)await tick();}

test('concurrent native finish callers share the same failure without consuming a child failure',async()=>{
 const f=fixture({storeFailure:'native-bad'}),work=f.start('valid child');
 await f.ready(1);f.native('native-bad');f.emit(0,'valid child');f.complete(0);
 const finals=Promise.allSettled([f.host.finish('parent'),f.host.finish('parent')]);
 assert.equal((await work).status,'success');
 const values=await finals;assert.deepEqual(values.map(v=>v.status),['rejected','rejected']);
 for(const value of values)assert.match(value.reason.message,saveFailure);
 await f.host.finish('parent');clean(f.host);
});

test('accepted work is registered before finish, including events accepted while it waits',async()=>{
 const f=fixture(),entered=deferred(),release=deferred(),put=f.assets.put;
 f.assets.put=async(...args)=>{if(args[0]==='first'){entered.resolve();await release.promise;}return put(...args);};
 f.native('first');const finish=f.host.finish('parent');await entered.promise;
 f.native('second');let settled=false;finish.then(()=>settled=true);await waitTurns();assert.equal(settled,false);
 release.resolve();await finish;
 assert.deepEqual(f.published.map(p=>p.attachment.id),[digest('first'),digest('second')]);clean(f.host);
});

test('request draining includes its next event while preserving the parent publication order',async()=>{
 const f=fixture(),entered=deferred(),release=deferred(),put=f.assets.put,work=f.start('two images');
 f.assets.put=async(...args)=>{if(args[0]==='first'){entered.resolve();await release.promise;}return put(...args);};
 await f.ready(1);f.emit(0,'first');f.complete(0);await entered.promise;
 f.native('native');f.emit(0,'second');release.resolve();assert.equal((await work).status,'success');
 await f.host.finish('parent');
 assert.deepEqual(f.published.map(p=>p.attachment.id),['first','native','second'].map(digest));clean(f.host);
});

test('a failed write does not block a queued successful image and exposes no storage detail',async()=>{
 const f=fixture({storeFailure:'bad'}),a=f.start('bad'),b=f.start('good');await f.ready(2);
 f.emit(0,'bad');f.emit(1,'good');f.complete(0);f.complete(1);
 const [first,second]=await Promise.all([a,b]);assert.equal(first.status,'save-failure');assert.equal(second.status,'success');
 assert.doesNotMatch(first.text,/PRIVATE_STORAGE_DETAIL/);await f.host.finish('parent');clean(f.host);
});

test('provider failure still settles accepted media, reports no success and releases ownership',async()=>{
 const f=fixture({gateStage:'storage'}),failed=deferred();
 f.host.getProviders=()=>({run:async input=>{
   f.host.handle({type:'chat.image.generated',conversationId:input.conversationId,dataBase64:'accepted',mimeType:'image/png'});
   failed.resolve();throw Error('Synthetic provider failed');
 }});
 const work=f.start('provider fails');await failed.promise;await f.boundary.promise;
 let settled=false;work.then(()=>settled=true);await waitTurns();assert.equal(settled,false);
 f.release.resolve();const result=await work;assert.equal(result.status,'other-error');assert.match(result.text,/Synthetic provider failed/);
 await f.host.finish('parent');assert.equal(f.published.length,1);clean(f.host);
});

test('stop suppresses queued persistence before it begins and settles issued persistence without publication',async()=>{
 const f=fixture({gateStage:'storage'}),work=f.start('stop queued images');await f.ready(1);
 f.emit(0,'issued');f.emit(0,'queued');f.complete(0);await f.boundary.promise;
 f.host.cancel('parent');f.release.resolve();
 assert.equal((await work).status,'stopped');await f.host.finish('parent');
 assert.deepEqual(f.writes,['issued']);assert.equal(f.published.length,0);
 assert.deepEqual(f.cancelled,[f.requests[0].conversationId]);clean(f.host);
});

test('stop during publication reports stopped without claiming to roll back the issued publication',async()=>{
 const f=fixture(),entered=deferred(),release=deferred(),publish=f.host.publish,work=f.start('publication in flight');
 f.host.publish=async(...args)=>{entered.resolve();await release.promise;return publish(...args);};
 await f.ready(1);f.emit(0,'issued');f.complete(0);await entered.promise;
 f.host.cancel('parent');release.resolve();assert.equal((await work).status,'stopped');
 await f.host.finish('parent');assert.equal(f.published.length,1);clean(f.host);
});

for(const stage of ['usage-first','approval','usage-second'])test('defensive run replacement during '+stage+' cannot launch under a different reply',async()=>{
 const f=fixture({gateStage:stage}),work=f.start('original prompt');await f.boundary.promise;
 f.runs.set('parent',{message:{id:'new-reply'}});f.release.resolve();
 assert.equal((await work).status,'stopped');assert.equal(f.requests.length,0);await f.host.finish('parent');clean(f.host);
});

test('older finish cannot delete newer run state and old media cannot publish to the replacement',async()=>{
 const f=fixture({gateStage:'storage'}),work=f.start('original');await f.ready(1);
 f.emit(0,'old');f.complete(0);await f.boundary.promise;
 const oldFinish=f.host.finish('parent');
 f.runs.set('parent',{message:{id:'new-reply'}});f.native('new');f.release.resolve();
 assert.equal((await work).status,'stopped');await oldFinish;
 await f.host.finish('parent');assert.deepEqual(f.published.map(p=>[p.attachment.id,p.owner]),[[digest('new'),'new-reply']]);clean(f.host);
});

test('finishing accepted media during admission does not split the later publication queue',async()=>{
 const f=fixture({gateStage:'approval'}),work=f.start('admission');await f.boundary.promise;
 await f.host.finish('parent');assert.equal(f.host.parents.size,1);
 f.release.resolve();await f.ready(1);f.emit(0,'child');f.native('native');f.complete(0);
 assert.equal((await work).status,'success');await f.host.finish('parent');
 assert.deepEqual(f.published.map(p=>p.attachment.id),['child','native'].map(digest));clean(f.host);
});

test('delegated incidental text stays private and tool activity stops with its owner',async()=>{
 const f=fixture(),work=f.start('activity');await f.ready(1);
 const conversationId=f.requests[0].conversationId;
 assert.equal(f.host.handle({type:'chat.delta',conversationId,text:'not parent text'}),true);
 assert.equal(f.host.handle({type:'chat.tool',conversationId,name:'imageGeneration'}),true);
 assert.equal(f.events.length,1);assert.equal(f.events[0].conversationId,'parent');
 f.host.cancel('parent');f.host.handle({type:'chat.tool',conversationId,name:'late'});
 assert.equal(f.events.length,1);f.complete(0);assert.equal((await work).status,'stopped');
 await f.host.finish('parent');clean(f.host);
});

test('real AssetStore rejects malformed sibling bytes without borrowing a valid saved image',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-media-ownership-')),store=new AssetStore(root);
 t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
 const f=fixture();f.host.assets=store;
 const a=f.start('valid'),b=f.start('invalid');await f.ready(2);
 f.emit(0,png);f.emit(1,'not-base64');f.complete(0);f.complete(1);
 assert.deepEqual((await Promise.all([a,b])).map(r=>r.status),['success','save-failure']);
 await f.host.finish('parent');assert.equal(f.published.length,1);
 const meta=f.published[0].attachment,stored=await store.get(meta.id);
 assert.equal(stored.dataBase64,png);assert.equal(meta.sha256,digest(Buffer.from(png,'base64')));
 assert.equal(JSON.stringify(f.published).includes('dataBase64'),false);clean(f.host);
});

test('real ProviderManager final-turn fallback is accepted before delegated completion and real storage settlement',async t=>{
 const f=await providerFixture(t),run={message:{id:'parent-reply'}},published=[],store=new AssetStore(path.join(f.root,'media'));
 try {
   const host=new ImageSupport({assets:store,getRun:id=>id==='parent'?run:null,getWorkspace:()=>f.first,getProviders:()=>f.manager,isConnected:()=>true,checkUsage:async()=>true,approve:async()=>true,publish:async(_id,asset)=>published.push(asset)});
   f.manager.emit=event=>host.handle(event);
   f.onTurn(()=>f.manager.codexNotification('turn/completed',{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed',items:[{type:'imageGeneration',id:'final-image',status:'completed',result:png}]}}));
   const result=await host.call('image_generate',{prompt:'Synthetic provider-boundary fixture'},'parent');
   assert.match(result.content[0].text,/saved in this chat/);assert.equal(published.length,1);
   assert.equal((await store.get(published[0].id)).dataBase64,png);
   await host.finish('parent');clean(host);
 } finally {store.close();}
});
