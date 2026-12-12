import test from 'node:test';
import assert from 'node:assert/strict';
import {clipToolHistory} from '../desktop/chat-memory-records.mjs';
import {pendingOutputCases,recordingFixture,outputKey} from './support/pending-output-cases.mjs';

for(const c of pendingOutputCases)test('retained native output: '+c.name,async t=>{
 const f=await recordingFixture(t);
 for(let i=0;i<c.texts.length;i++)await f.input('tool-'+i);
 const before=await f.rows();let failures=0,attempts=[];
 if(c.name==='fenced-native-terminal')await f.tree.beginJoinedMaintenance('chat');
 else if(c.name==='after-commit-status')f.tree.stats=async(...args)=>{if(failures++===0)throw Error('Synthetic post-commit statistics failure');return f.originalStats(...args);};
 else f.tree.append=async(chatId,source)=>{if(source.kind==='echo'){attempts.push(structuredClone(source));if(failures++===0){if(c.name==='after-commit-native-terminal')await f.originalAppend(chatId,source);throw Error('Synthetic '+c.name+' write failure');}}return f.originalAppend(chatId,source);};
 for(let i=0;i<c.texts.length;i++)f.event('tool-'+i,c.texts[i],c.name.endsWith('finish')?'working':'done');
 await f.service.queue;if(c.name.endsWith('finish'))await f.finish();
 assert.equal(f.service.failures,1);assert.ok(f.service.lastError);assert.ok(f.service.pendingOutputs.has(outputKey()));
 const pinned=structuredClone(f.service.pendingOutputs.get(outputKey()).attempt);
 f.restore();if(c.name==='fenced-native-terminal')await f.unFence();
 // Storage identity, rather than the bounded in-memory dedup cache, must make
 // an uncertain after-commit retry safe.
 f.service.seen.clear();await f.finish();
 const rows=await f.rows(),echoes=rows.filter(row=>row.kind==='echo');
 assert.deepEqual(rows.slice(0,before.length),before);
 assert.deepEqual(echoes.map(row=>row.text),c.texts);
 assert.equal(new Set(rows.map(row=>row.eventKey)).size,rows.length);
 assert.equal(echoes[0].eventKey,'native:run:tool-0:output:part:0');assert.equal(echoes[0].eventKey,pinned.key+':part:0');assert.equal(echoes[0].date,pinned.createdAt);
 assert.deepEqual(echoes[0].metadata,pinned.metadata);
 assert.equal(f.service.pendingOutputs.size,0);assert.equal(f.service.failures,1);
 const committed=await f.rows();await f.finish();assert.deepEqual(await f.rows(),committed);
});

for(const commit of [false,true])test('newer output and status after '+(commit?'uncertain commit':'refused append')+' retain source-linked observations',async t=>{
 const f=await recordingFixture(t);await f.input();let failed=false;
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo'&&!failed){failed=true;if(commit)await f.originalAppend(chatId,source);throw Error('Synthetic uncertainty');}return f.originalAppend(chatId,source);};
 f.event('tool-0','First complete snapshot','done');await f.service.queue;
 const original=structuredClone(f.service.pendingOutputs.get(outputKey()).attempt);
 f.restore();f.service.seen.clear();
 f.event('tool-0','Later corrected snapshot','error');await f.service.queue;
 const echoes=(await f.rows()).filter(row=>row.kind==='echo');
 assert.deepEqual(echoes.map(row=>[row.text,row.metadata.status]),[['First complete snapshot','done'],['Later corrected snapshot','error']]);
 assert.equal(echoes[0].date,original.createdAt);assert.equal(echoes[0].eventKey,original.key+':part:0');
 assert.match(echoes[1].eventKey,/:output:revision:[a-f0-9]{64}:part:0$/);
 assert.equal(echoes[1].metadata.originalEventKey,echoes[0].eventKey);assert.equal(echoes[1].metadata.revisedObservation,true);
 assert.equal(f.service.pendingOutputs.size,0);assert.equal(f.service.failures,1);
});

test('a failed revision retries identically after seen eviction and another observation',async t=>{
 const f=await recordingFixture(t);await f.input();let mode='first';
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo'&&mode!=='ready'){if(mode==='first'){mode='revision';throw Error('Synthetic first refusal');}if(source.key.includes(':revision:')){await f.originalAppend(chatId,source);mode='ready';throw Error('Synthetic revision post-commit refusal');}}return f.originalAppend(chatId,source);};
 f.event('tool-0','First observation');await f.service.queue;
 f.event('tool-0','Second observation','error');await f.service.queue;
 const pending=structuredClone(f.service.pendingOutputs.get(outputKey()).attempt);
 assert.match(pending.key,/:revision:/);f.restore();f.service.seen.clear();
 f.event('tool-0','Third observation','done');await f.service.queue;
 const rows=(await f.rows()).filter(row=>row.kind==='echo');
 assert.deepEqual(rows.map(row=>row.text),['First observation','Second observation','Third observation']);
 assert.equal(rows[1].date,pending.createdAt);assert.equal(rows[1].eventKey,pending.key+':part:0');assert.equal(f.service.pendingOutputs.size,0);
});

test('permanent failure stays pending without a retry timer; unrelated chats continue',async t=>{
 const f=await recordingFixture(t);await f.input();let calls=0;
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo'){calls++;throw Error('Synthetic persistent refusal');}return f.originalAppend(chatId,source);};
 f.event('tool-0','Retain until an existing explicit flush');await f.service.queue;
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(calls,1);
 await f.service.append('other',{key:'unrelated',kind:'user',text:'Unrelated source'});assert.equal((await f.rows('other')).length,1);
 const pending=f.service.pendingOutputs.get(outputKey());await f.finish();assert.equal(calls,2);assert.deepEqual(f.service.pendingOutputs.get(outputKey()).attempt,pending.attempt);
 assert.match(f.service.status('chat').lastError,/persistent refusal/);assert.equal((await f.rows()).filter(row=>row.kind==='echo').length,0);
});

for(const state of ['private','disabled','removed','closed'])test(state+' lifecycle discards retained output without replay',async t=>{
 const f=await recordingFixture(t);await f.input();
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo')throw Error('Synthetic held source');return f.originalAppend(chatId,source);};
 f.event('tool-0','Must not replay across '+state);await f.service.queue;assert.equal(f.service.pendingOutputs.size,1);f.restore();
 if(state==='private')f.setPrivate(true);if(state==='disabled')f.settings.chatMemoryEnabled=false;
 if(state==='removed')await f.service.remove('chat');
 if(state==='closed'){await f.service.close();f.event('tool-0','After close');assert.equal(f.service.pendingOutputs.size,0);return;}
 await f.service.enqueue(()=>f.service.flushChatOutputs('chat'));assert.equal(f.service.pendingOutputs.size,0);
 if(state!=='removed')assert.equal((await f.rows()).filter(row=>row.kind==='echo').length,0);
});

test('new snapshots replace entries without retiring a concurrently retained replacement',async t=>{
 const f=await recordingFixture(t);await f.input();let release,started;
 const entered=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo'){started();await gate;}return f.originalAppend(chatId,source);};
 f.event('tool-0','First snapshot');await entered;
 const first=f.service.pendingOutputs.get(outputKey());
 // Model a direct replacement while append awaits IO. Normal producer events
 // are serialized; deletion/configuration can occur outside that queue.
 const replacement={...first,text:'Replacement snapshot',capturedAt:new Date().toISOString()};f.service.pendingOutputs.set(outputKey(),replacement);release();await f.service.queue;
 assert.equal(f.service.pendingOutputs.get(outputKey()),replacement);f.restore();await f.finish();
 assert.deepEqual((await f.rows()).filter(row=>row.kind==='echo').map(row=>row.text),['First snapshot','Replacement snapshot']);
});

test('capture redacts and clips retained text; FIFO capacity and close remain bounded',async t=>{
 const f=await recordingFixture(t);f.tree.append=async(chatId,source)=>{if(source.kind==='echo')throw Error('Synthetic capacity-held failure');return f.originalAppend(chatId,source);};
 f.event('held','Pending uncertain source','done');await f.service.queue;assert.ok(f.service.pendingOutputs.get(outputKey('held')).attempt);
 const raw='password=synthetic-secret\n'+'😀'.repeat(40000)+'\nsource tail';
 for(let i=0;i<4097;i++)f.event('capacity-'+i,i===4096?raw:'small output','working');
 await f.service.queue;assert.equal(f.service.pendingOutputs.size,4096);assert.equal(f.service.pendingOutputs.has(outputKey('capacity-0')),false);assert.equal(f.service.pendingOutputs.has(outputKey('held')),false,'Existing FIFO cap can evict a failed attempted observation; recovery is conditional on retention.');
 const retained=f.service.pendingOutputs.get(outputKey('capacity-4096'));assert.equal(retained.text,clipToolHistory(raw));assert.ok(retained.text.length<=30000);assert.equal(retained.text.includes('synthetic-secret'),false);assert.match(retained.text,/source tail$/);
 await f.service.close();assert.equal(f.service.pendingOutputs.size,0);
});

for(const changed of [false,true])test(changed?'status-only update after a held attempt is a linked observation':'an identical snapshot after a held attempt is one original',async t=>{
 const f=await recordingFixture(t);await f.input();let failed=false;
 f.tree.append=async(chatId,source)=>{if(source.kind==='echo'&&!failed){failed=true;await f.originalAppend(chatId,source);throw Error('Synthetic uncertain commit');}return f.originalAppend(chatId,source);};
 f.event('tool-0','Exact stable payload','done');await f.service.queue;f.restore();f.service.seen.clear();
 f.event('tool-0',changed?undefined:'Exact stable payload',changed?'error':'done');await f.service.queue;
 const echoes=(await f.rows()).filter(row=>row.kind==='echo');assert.deepEqual(echoes.map(row=>row.metadata.status),changed?['done','error']:['done']);assert.ok(echoes.every(row=>row.text==='Exact stable payload'));assert.equal(f.service.pendingOutputs.size,0);
});
