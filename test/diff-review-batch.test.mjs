import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewFixture,reviewFor,deferred} from './support/diff-review-fixture.mjs';

const review=reviewFor('diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new');
const texts=f=>f.plain(f.render().comments.map(comment=>comment.text));
const pendingBatch=()=>{const gate=deferred(),f=reviewFixture(review,{read:()=>gate.promise});f.keep(5,'First');return {gate,f,pending:f.render().addToDraft()};};

test('successful unchanged batch clears its own comments and keeps origin and prompt metadata',async()=>{
 const f=reviewFixture(review,{conversationId:'origin-chat'});f.keep(4,'Old side');f.keep(5,'New side');
 await f.render().addToDraft();
 assert.deepEqual(texts(f),[]);assert.equal(f.render().busy,false);assert.equal(f.render().error,'');
 assert.equal(f.drafts.length,1);assert.equal(f.drafts[0].id,'origin-chat');
 assert.match(f.drafts[0].text,/Branch: exomina\/task-synthetic\nBase: synthetic-base\nReviewed diff SHA-256: synthetic-revision/);
 assert.match(f.drafts[0].text,/1\. a\.txt:1 \(old\): Old side\n\n2\. a\.txt:1 \(new\): New side$/);
 assert.deepEqual(f.calls,[{method:'taskWorkspace.diff',args:{conversationId:'origin-chat'}}]);
});

test('comment kept during diff validation remains after the initiating batch is drafted',async()=>{
 const {gate,f,pending}=pendingBatch();assert.equal(f.render().busy,true);assert.equal(f.render().addDisabled,true);
 f.keep(5,'Later');assert.deepEqual(texts(f),['First','Later']);assert.equal(f.drafts.length,0);
 gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['Later']);assert.equal(f.render().busy,false);assert.equal(f.drafts.length,1);
 assert.match(f.drafts[0].text,/\(new\): First$/);assert.doesNotMatch(f.drafts[0].text,/Later/);
});

test('multiple later comments retain order and anchors',async()=>{
 const {gate,f,pending}=pendingBatch();f.keep(4,'Later old');f.keep(5,'Later new');
 gate.resolve(review);await pending;
 assert.deepEqual(f.plain(f.render().comments.map(({text,file,line,side})=>({text,file,line,side}))),[
  {text:'Later old',file:'a.txt',line:1,side:'old'},{text:'Later new',file:'a.txt',line:1,side:'new'}
 ]);
});

test('removing a clicked comment while waiting does not remove its same-content replacement',async()=>{
 const {gate,f,pending}=pendingBatch();f.remove(0);f.keep(5,'First');
 gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['First']);assert.equal(f.drafts.length,1);
 assert.match(f.drafts[0].text,/First$/,'the click captures the original batch');
});

test('removing another collected comment preserves remaining late comments',async()=>{
 const {gate,f,pending}=pendingBatch();f.keep(5,'Remove later');f.keep(4,'Keep later');f.remove(1);
 gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['Keep later']);assert.match(f.drafts[0].text,/First$/);
});

test('same-content later comment is distinct even when the original remains',async()=>{
 const {gate,f,pending}=pendingBatch();f.keep(5,'First');gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['First']);assert.equal((f.drafts[0].text.match(/\(new\): First/g)||[]).length,1);
});

test('an unkept comment editor survives validation with its text and anchor',async()=>{
 const {gate,f,pending}=pendingBatch();let view=f.render();view.setAnchor(view.lines[4].anchor);view.setText('Editing \ud83d\ude80\nsecond line');
 assert.equal(f.render().keepDisabled,false,'actual Keep comment remains available while adding a batch');
 gate.resolve(review);await pending;view=f.render();
 assert.equal(view.text,'Editing \ud83d\ude80\nsecond line');assert.equal(view.anchor.side,'old');assert.equal(view.keepDisabled,false);
 view.keepComment({preventDefault(){}});assert.deepEqual(texts(f),['Editing \ud83d\ude80\nsecond line']);
});

test('comments added synchronously by draft insertion are preserved by the functional clear',async()=>{
 let f;const deliveries=[];f=reviewFixture(review,{onDraft:(text,id)=>{deliveries.push({text,id});f.keep(4,'During callback');}});
 f.keep(5,'First');await f.render().addToDraft();
 assert.equal(deliveries.length,1);assert.deepEqual(texts(f),['During callback']);assert.match(deliveries[0].text,/First$/);
});

test('next deliberate batch drafts only preserved comments and then clears them',async()=>{
 const {gate,f,pending}=pendingBatch();f.keep(4,'Second batch');gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['Second batch']);await f.render().addToDraft();
 assert.equal(f.calls.length,2);assert.equal(f.drafts.length,2);assert.match(f.drafts[1].text,/1\. a\.txt:1 \(old\): Second batch$/);
 assert.doesNotMatch(f.drafts[1].text,/\(new\): First/);assert.deepEqual(texts(f),[]);
});

for(const mode of ['failure','changed','truncated'])test('pending '+mode+' preserves the live collection without a draft',async()=>{
 const {gate,f,pending}=pendingBatch();f.keep(4,'Later');f.remove(0);
 if(mode==='failure')gate.reject(Error('Synthetic diff read failed'));
 else gate.resolve({...review,...(mode==='changed'?{revision:'changed'}:{truncated:true})});
 await pending;
 assert.equal(f.drafts.length,0);assert.deepEqual(texts(f),['Later']);assert.equal(f.render().busy,false);assert.ok(f.render().error);
});

test('truncated reviewed snapshot keeps original and later comments',async()=>{
 // This handler check remains defensive even if a previously collected review becomes truncated.
 const gate=deferred(),snapshot={...review},f=reviewFixture(snapshot,{read:()=>gate.promise});f.keep(5,'First');snapshot.truncated=true;
 try{const pending=f.render().addToDraft();f.render().setComments(old=>[...old,{...old[0],text:'Later'}]);gate.resolve({...snapshot,truncated:false});await pending;
 assert.equal(f.drafts.length,0);assert.deepEqual(texts(f),['First','Later']);assert.match(f.render().error,/too large/);
 }finally{snapshot.truncated=false;}
});

test('a throwing draft callback preserves all current comments and reports the failure',async()=>{
 const gate=deferred(),f=reviewFixture(review,{read:()=>gate.promise,onDraft:()=>{throw Error('Synthetic insertion failure');}});
 f.keep(5,'First');const pending=f.render().addToDraft();f.keep(4,'Later');gate.resolve(review);await pending;
 assert.deepEqual(texts(f),['First','Later']);assert.match(f.render().error,/Synthetic insertion failure/);assert.equal(f.render().busy,false);
});

test('the 20-comment bound remains while validation is pending, and replacement at the bound survives',async()=>{
 const gate=deferred(),f=reviewFixture(review,{read:()=>gate.promise});for(let i=0;i<20;i++)f.keep(5,'Initial '+i);
 const pending=f.render().addToDraft();f.keep(4,'Over limit');assert.equal(f.render().comments.length,20);assert.match(f.render().error,/current batch/);
 f.remove(0);f.keep(4,'Replacement at bound');assert.equal(f.render().comments.length,20);
 gate.resolve(review);await pending;assert.deepEqual(texts(f),['Replacement at bound']);assert.equal(f.drafts.length,1);
 assert.equal((f.drafts[0].text.match(/\(new\): Initial /g)||[]).length,20);assert.doesNotMatch(f.drafts[0].text,/Over limit|Replacement/);
});

for(const replay of [false,true]){
 const suffix=replay?' with updater replay':'';
 test('queued Keep update immediately before completion retains its comment'+suffix,async()=>{
  const gate=deferred(),f=reviewFixture(review,{read:()=>gate.promise,queued:true,replay});f.keep(5,'First');
  const pending=f.render().addToDraft();f.queueKeep(4,'Queued later');
  // No render commits this Keep update before addToDraft queues its cleanup.
  gate.resolve(review);await pending;
  assert.deepEqual(texts(f),['Queued later']);assert.equal(f.drafts.length,1);assert.match(f.drafts[0].text,/First$/);
 });
 test('queued Keep from insertion callback survives cleanup'+suffix,async()=>{
  let f;const deliveries=[];f=reviewFixture(review,{queued:true,replay,onDraft:(text,id)=>{deliveries.push({text,id});f.queueKeep(4,'Callback later');}});
  f.keep(5,'First');await f.render().addToDraft();
  assert.deepEqual(texts(f),['Callback later']);assert.equal(deliveries.length,1);assert.match(deliveries[0].text,/First$/);
 });
 test('queued remove and identical replacement remain distinct from clicked batch'+suffix,async()=>{
  const gate=deferred(),f=reviewFixture(review,{read:()=>gate.promise,queued:true,replay});f.keep(5,'First');
  const pending=f.render().addToDraft();f.remove(0);f.queueKeep(5,'First');gate.resolve(review);await pending;
  assert.deepEqual(texts(f),['First']);assert.equal(f.drafts.length,1);assert.match(f.drafts[0].text,/First$/);
 });
}
