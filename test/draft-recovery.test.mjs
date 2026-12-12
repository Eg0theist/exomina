import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {DraftRecovery,DRAFT_LIMITS,invokeDraftRecovery,forgetDraftAfterDeletion} from '../desktop/draft-recovery.mjs';
import {DRAFT_CASES,DRAFT_NOW} from './support/draft-recovery-cases.mjs';
const fixture=async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-draft-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=path.join(root,'draft-recovery.json'),ids=new Set([...DRAFT_CASES.map(c=>c.id),...Array.from({length:25},(_,i)=>'chat-'+i)]);let clock=Date.parse(DRAFT_NOW);
 const options={file,eligible:id=>ids.has(id),now:()=>clock};const service=await new DraftRecovery(options).init();
 return {root,file,ids,options,service,advance:ms=>clock+=ms,enable:()=>service.configure({enabled:true,epoch:service.status().epoch}),load:id=>service.load({conversationId:id}),async put(id,text,token){const before=token||await service.load({conversationId:id});return service.save({conversationId:id,text,epoch:before.epoch,revision:before.revision});}};
};
const deferred=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};
for(const c of DRAFT_CASES)test('ordinary restart keeps exact '+c.id+' text',async t=>{const f=await fixture(t);await f.enable();await f.put(c.id,c.text);const next=await new DraftRecovery(f.options).init();assert.deepEqual((await next.load({conversationId:c.id})).saved,{text:c.text,at:Date.parse(DRAFT_NOW)});});

test('recovery starts on by default, creates no file until a save, and disabled writes create no file',async t=>{const f=await fixture(t);assert.equal(f.service.status().enabled,true);await assert.rejects(readFile(f.file),{code:'ENOENT'});await f.service.configure({enabled:false,epoch:f.service.status().epoch});assert.equal(f.service.status().enabled,false);await assert.rejects(f.put('chat-0','keep in memory'),{code:'DRAFT_DISABLED'});assert.deepEqual(JSON.parse(await readFile(f.file,'utf8')).records,{});});
test('new chat drafts are supported while temporary, pending, client and deleted identities stay excluded',async t=>{const f=await fixture(t);f.ids.add('new');await f.put('new','Unsent new conversation');const reopened=await new DraftRecovery(f.options).init();assert.equal((await reopened.load({conversationId:'new'})).saved?.text,'Unsent new conversation');for(const id of ['new-private','pending-123','private-chat','scoped-chat','missing']){assert.equal((await f.load(id)).eligible,false);await assert.rejects(f.put(id,'EXCLUDED'),{code:'DRAFT_INELIGIBLE'});}assert.ok(!(await readFile(f.file,'utf8')).includes('EXCLUDED'));});
test('explicit disable clears all text and invalidates every old window token',async t=>{const f=await fixture(t);await f.enable();const a=await f.put('chat-0','retained'),stale=await f.load('chat-1');await f.service.configure({enabled:false,epoch:a.epoch});await f.enable();assert.equal((await f.load('chat-0')).saved,null);await assert.rejects(f.put('chat-1','stale',stale),{code:'DRAFT_CONFLICT'});assert.ok(!(await readFile(f.file,'utf8')).includes('retained'));});
test('two windows racing one revision have exactly one winner',async t=>{const f=await fixture(t);await f.enable();const pin=await f.load('chat-0');const result=await Promise.allSettled([f.put('chat-0','first',pin),f.put('chat-0','second',pin)]);assert.deepEqual(result.map(r=>r.status),['fulfilled','rejected']);assert.equal(result[1].reason.code,'DRAFT_CONFLICT');assert.equal((await f.load('chat-0')).saved.text,'first');});
test('clear tombstones prevent an older window recreating submitted text',async t=>{const f=await fixture(t);await f.enable();const pin=await f.put('chat-0','old text');await f.put('chat-0','',pin);await assert.rejects(f.put('chat-0','old text',pin),{code:'DRAFT_CONFLICT'});const next=await new DraftRecovery(f.options).init();assert.equal((await next.load({conversationId:'chat-0'})).saved,null);});
test('deletion invalidates older saves without touching unrelated drafts',async t=>{const f=await fixture(t);await f.enable();const pin=await f.put('chat-0','delete me');await f.put('chat-1','keep me');f.ids.delete('chat-0');assert.deepEqual(await forgetDraftAfterDeletion(f.service,'chat-0'),{cleared:true});await assert.rejects(f.put('chat-0','late',pin),{code:'DRAFT_INELIGIBLE'});assert.equal((await f.load('chat-0')).saved,null);assert.equal((await f.load('chat-1')).saved.text,'keep me');assert.ok(!(await readFile(f.file,'utf8')).includes('delete me'));});
test('exact seven-day expiry hides and restart removes text',async t=>{const f=await fixture(t);await f.enable();await f.put('chat-0','expires');f.advance(DRAFT_LIMITS.ageMs-1);assert.equal((await f.load('chat-0')).saved.text,'expires');f.advance(1);assert.equal((await f.load('chat-0')).saved,null);const next=await new DraftRecovery(f.options).init();assert.equal((await next.load({conversationId:'chat-0'})).saved,null);assert.ok(!(await readFile(f.file,'utf8')).includes('expires'));});
test('future-dated records are unavailable after a clock rollback',async t=>{const f=await fixture(t);await f.enable();await f.put('chat-0','future');f.advance(-1);assert.equal((await f.load('chat-0')).saved,null);assert.ok((await readFile(f.file,'utf8')).includes('future'),'clock uncertainty must not delete saved text');const next=await new DraftRecovery(f.options).init();assert.ok((await readFile(f.file,'utf8')).includes('future'));f.advance(1);assert.equal((await next.load({conversationId:'chat-0'})).saved.text,'future');});
test('retention capacity refuses extra text; tombstone compaction invalidates older null pins',async t=>{const f=await fixture(t);await f.enable();const old=await f.load('chat-24');for(let i=0;i<20;i++)await f.put('chat-'+i,'record '+i);await assert.rejects(f.put('chat-20','extra'),{code:'DRAFT_CAPACITY'});await f.put('chat-0','');await f.put('chat-20','new');await assert.rejects(f.put('chat-24','late',old),{code:'DRAFT_CONFLICT'});assert.equal((await f.load('chat-1')).saved.text,'record 1');});
test('UTF-8 byte limit accepts exact Unicode boundary and refuses without truncation',async t=>{const f=await fixture(t);await f.enable();const exact='🌙'.repeat(DRAFT_LIMITS.textBytes/4);await f.put('chat-0',exact);await assert.rejects(f.put('chat-0',exact+'a'),{code:'DRAFT_TOO_LARGE'});assert.equal((await f.load('chat-0')).saved.text,exact);});
test('corrupt storage fails closed and remains byte-for-byte unchanged',async t=>{const f=await fixture(t),text='{bad synthetic json';await writeFile(f.file,text);const next=await new DraftRecovery(f.options).init();assert.equal(next.status().available,false);await assert.rejects(next.load({conversationId:'chat-0'}),{code:'DRAFT_STORAGE_UNAVAILABLE'});assert.equal(await readFile(f.file,'utf8'),text);});
test('unsupported storage format is retained and cannot become a fresh enabled file',async t=>{const f=await fixture(t),text='{"format":99,"synthetic":"KEEP"}';await writeFile(f.file,text);const next=await new DraftRecovery(f.options).init();await assert.rejects(next.configure({enabled:true,epoch:next.status().epoch}),{code:'DRAFT_STORAGE_UNAVAILABLE'});assert.equal(await readFile(f.file,'utf8'),text);});
test('link and oversized storage are refused before contents are read',async()=>{for(const info of [{isFile:()=>true,isSymbolicLink:()=>true,size:1},{isFile:()=>true,isSymbolicLink:()=>false,size:DRAFT_LIMITS.fileBytes+1}]){let reads=0;const next=await new DraftRecovery({file:'unused',eligible:()=>true,io:{lstat:async()=>info,readFile:async()=>{reads++;return '{}';}}}).init();assert.equal(reads,0);assert.equal(next.status().available,false);}});
test('failed writes do not publish saved revisions and do not automatically retry', async t => {
 const f = await fixture(t);
 await f.enable();
 const original = f.service.write;
 let writes = 0;
 f.service.write = async (_file, _text, receipt) => {
  writes++;
  receipt.notPublished();
  throw Error('Synthetic disk-full before publication.');
 };
 await assert.rejects(f.put('chat-0', 'not acknowledged'), {code: 'DRAFT_WRITE_FAILED'});
 assert.equal(writes, 1);
 assert.equal((await f.load('chat-0')).saved, null);
 f.service.write = original;
 await f.put('chat-0', 'explicit next edit');
 assert.equal((await f.load('chat-0')).saved.text, 'explicit next edit');
});
test('a configuration write failure preserves the acknowledged enabled state and records',
 async t => {
  const f = await fixture(t);
  await f.enable();
  await f.put('chat-0', 'still saved');
  f.service.write = async (_file, _text, receipt) => {
   receipt.notPublished();
   throw Error('Synthetic failure before publication.');
  };
  const epoch = f.service.status().epoch;
  await assert.rejects(f.service.configure({enabled: false, epoch}), {code: 'DRAFT_WRITE_FAILED'});
  assert.equal(f.service.status().enabled, true);
  assert.equal((await f.load('chat-0')).saved.text, 'still saved');
 });
test('acknowledgment waits for the persistence callback and uses its exact text snapshot',async t=>{const f=await fixture(t);await f.enable();const gate=deferred(),original=f.service.write;f.service.write=async(...args)=>{await gate.promise;await original(...args);};let settled=false;const pending=f.put('chat-0','acknowledged only after write').then(r=>{settled=true;return r;});await new Promise(r=>setImmediate(r));assert.equal(settled,false);gate.resolve();await pending;assert.equal((await f.load('chat-0')).saved.text,'acknowledged only after write');});
test('a scope revoked during persistence is purged before successful publication',async t=>{const f=await fixture(t);await f.enable();const gate=deferred(),original=f.service.write;let entered;const started=new Promise(r=>entered=r);f.service.write=async(...args)=>{entered();await gate.promise;await original(...args);};const pending=f.put('chat-0','revoked text');await started;f.ids.delete('chat-0');gate.resolve();await assert.rejects(pending,{code:'DRAFT_INELIGIBLE'});assert.ok(!(await readFile(f.file,'utf8')).includes('revoked text'));});
test('status exposes metadata only and an excluded load cannot reveal a retained draft',async t=>{const f=await fixture(t);await f.enable();await f.put('chat-0','SYNTHETIC_PRIVATE_MARKER');assert.ok(!JSON.stringify(f.service.status()).includes('SYNTHETIC_PRIVATE_MARKER'));f.ids.delete('chat-0');assert.ok(!JSON.stringify(await f.load('chat-0')).includes('SYNTHETIC_PRIVATE_MARKER'));});
test('main-frame routing rejects tools, remote and foreign windows before touching the service',async()=>{let calls=0;const service={invoke(){calls++;return 'allowed';}},mainCaller={};for(const caller of [undefined,null,{}, {tool:true}])assert.throws(()=>invokeDraftRecovery(service,'drafts.load',{}, {caller,mainCaller}),{code:'DRAFT_CALLER'});assert.equal(calls,0);assert.deepEqual(await invokeDraftRecovery(service,'drafts.status',{}, {caller:mainCaller,mainCaller}),{format:'draft-recovery-reply-v1',value:'allowed'});});
test('failed draft cleanup reports its own uncertainty after deletion without reversing the deletion',async t=>{const f=await fixture(t);await f.enable();await f.put('chat-0','old');f.service.write=async()=>{throw Error('synthetic failure');};assert.deepEqual(await forgetDraftAfterDeletion(f.service,'chat-0'),{cleared:false});assert.equal(f.service.status().available,false);});
test('malformed payloads never create records under prototype or arbitrary keys',async t=>{const f=await fixture(t);await f.enable();for(const id of ['__proto__','constructor','prototype','a/b','x'.repeat(101)])await assert.rejects(f.put(id,'bad'),{code:'DRAFT_INELIGIBLE'});assert.deepEqual(f.service.state.records,{});});

test('serialized file budget refuses escaped control text before creating an unreadable file',async t=>{const f=await fixture(t);await f.enable();const text='\u0001'.repeat(DRAFT_LIMITS.textBytes);for(let i=0;i<5;i++)await f.put('chat-'+i,text);const before=await readFile(f.file);await assert.rejects(f.put('chat-5',text),{code:'DRAFT_CAPACITY'});assert.deepEqual(await readFile(f.file),before);const next=await new DraftRecovery(f.options).init();assert.equal(next.status().available,true);assert.equal((await next.load({conversationId:'chat-4'})).saved.text,text);});
test('serialized IPC error replies preserve conflict identity without Error properties',async t=>{const f=await fixture(t);await f.enable();const caller={},pin=await f.load('chat-0');await f.put('chat-0','first',pin);const raw=await invokeDraftRecovery(f.service,'drafts.save',{conversationId:'chat-0',text:'stale',epoch:pin.epoch,revision:pin.revision},{caller,mainCaller:caller});const reply=JSON.parse(JSON.stringify(raw));assert.equal(reply.error.code,'DRAFT_CONFLICT');assert.ok(!JSON.stringify(reply).includes('first'));});

test('production eligibility follows real client project bindings, new-chat drafts and live chat removal',async()=>{const {ClientScopes}=await import('../desktop/client-scopes.mjs'),{personalDraftEligible}=await import('../desktop/draft-recovery.mjs');const store={state:{conversations:[{id:'personal',messages:[]},{id:'temporary',private:true,messages:[]},{id:'client-chat',projectId:'project',messages:[]}],clientScopes:{version:1,revision:1,organizations:[{id:'org',name:'Synthetic organization',members:[{principalId:'owner',role:'admin',clientIds:[]}]}],clients:[{id:'client',organizationId:'org',name:'Synthetic client',status:'active'}],bindings:[{kind:'project',id:'project',organizationId:'org',clientId:'client'}]}}};const scopes=new ClientScopes({store,getPrincipal:()=> 'owner',getChat:id=>store.state.conversations.find(c=>c.id===id)}),eligible=id=>personalDraftEligible(id,()=>store.state.conversations,scopes);assert.equal(eligible('personal'),true);assert.equal(eligible('new'),true);for(const id of ['temporary','client-chat','new-private','pending-1','missing'])assert.equal(eligible(id),false,id);store.state.conversations=[];assert.equal(eligible('personal'),false);assert.equal(eligible('new'),true);});

test('expiry is persisted during a running host and invalidates a loaded revision',async t=>{const f=await fixture(t);await f.enable();const old=await f.put('chat-0','expired now');f.advance(DRAFT_LIMITS.ageMs);const current=await f.load('chat-0');assert.equal(current.saved,null);assert.notEqual(current.epoch,old.epoch);assert.ok(!(await readFile(f.file,'utf8')).includes('expired now'));await assert.rejects(f.put('chat-0','stale revival',old),{code:'DRAFT_CONFLICT'});});
test('failed expiry cleanup is explicit and cannot offer expired text', async t => {
 const f = await fixture(t);
 await f.enable();
 await f.put('chat-0', 'expired residue');
 f.advance(DRAFT_LIMITS.ageMs);
 f.service.write = async (_file, _text, receipt) => {
  receipt.notPublished();
  throw Error('Synthetic expiry write failure before publication.');
 };
 await assert.rejects(f.load('chat-0'), {code: 'DRAFT_STORAGE_UNAVAILABLE'});
 assert.equal(f.service.status().available, false);
 assert.match(f.service.status().error, /may remain/);
});
test('frame identity rejects a same-window child even with the same URL',async()=>{const {draftRecoveryMainCaller}=await import('../desktop/draft-recovery.mjs');const mainFrame={url:'file:///synthetic/index.html'},main={mainFrame};assert.equal(draftRecoveryMainCaller({sender:main,senderFrame:mainFrame},main),true);assert.equal(draftRecoveryMainCaller({sender:main,senderFrame:{url:mainFrame.url,parent:mainFrame}},main),false);assert.equal(draftRecoveryMainCaller({sender:{mainFrame},senderFrame:mainFrame},main),false);});
