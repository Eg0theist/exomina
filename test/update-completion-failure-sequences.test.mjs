import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingUpdateReceipt, settleUpdateReceipts, updateCompletionContext, cancelUpdateReceipt } from '../desktop/update-completion.mjs';

const APPROVED = 'build-2026-11-16-abcdef';
const mark = (over = {}) => ({id:'mark-1',checkedBy:'exomina',kind:'update_installed',status:'verified',observed:{buildId:APPROVED},at:'2026-11-16T10:00:00Z',...over});
const saved = () => JSON.parse(JSON.stringify([{id:'reply',pendingUpdate:pendingUpdateReceipt({id:APPROVED,version:'1.0.0'},new Date('2026-11-16T09:00:00Z'))}]));
const receipt = messages => messages[0].pendingUpdate;
const unverified = (messages, installed) => {
  const text = updateCompletionContext(messages,installed);
  assert.match(text,/installation-unverified/); assert.doesNotMatch(text,/running-approved-build/);
};

test('full sequence: pending -> restart -> running build observed -> verified mark -> settled',()=>{
  const messages = saved();
  unverified(messages,null);                       // before restart / stamp unavailable
  unverified(messages,{id:'old-build'});           // restarted into the old build
  assert.match(updateCompletionContext(messages,{id:APPROVED}),/running-approved-build/);
  assert.equal(receipt(messages).status,'restart-approved'); // observation alone never completes it
  assert.equal(settleUpdateReceipts(messages,mark()),true);
  assert.equal(receipt(messages).status,'installed-verified'); assert.equal(receipt(messages).markId,'mark-1');
  assert.equal(updateCompletionContext(messages,{id:APPROVED}),'');
});

test('interruption at each step leaves the persisted receipt pending and re-settleable',()=>{
  // crash after approval is saved, after observation, and after settle but before it is saved
  const persisted = saved(); const reloaded = () => JSON.parse(JSON.stringify(persisted));
  assert.equal(receipt(reloaded()).status,'restart-approved');
  assert.match(updateCompletionContext(reloaded(),{id:APPROVED}),/running-approved-build/);
  const inMemory = reloaded(); assert.equal(settleUpdateReceipts(inMemory,mark()),true); // lost before save
  assert.equal(receipt(persisted).status,'restart-approved');
  const again = reloaded(); assert.equal(settleUpdateReceipts(again,mark()),true);
  assert.equal(receipt(again).status,'installed-verified');
});

test('mismatching running build never reports completion and never settles',()=>{
  const messages = saved();
  for (const id of ['other-build',APPROVED + '-x',APPROVED.slice(0,-1),APPROVED.toUpperCase(),' ' + APPROVED,'',undefined,null,0]) unverified(messages,{id});
  unverified(messages,undefined); unverified(messages,{});
  assert.equal(receipt(messages).status,'restart-approved');
});

test('mark must be exomina-checked, update_installed, verified, with exactly the approved build id',()=>{
  const bad = [
    mark({observed:{buildId:'other-build'}}),
    mark({observed:{buildId:APPROVED.slice(0,-1)}}),          // approved id starts with the mark id
    mark({observed:{buildId:APPROVED + '-extra'}}),           // mark id starts with the approved id
    mark({observed:{buildId:APPROVED.slice(0,10) + 'zzzz'}}), // shared prefix only
    mark({observed:{buildId:APPROVED.toUpperCase()}}),
    mark({observed:{buildId:APPROVED + ' '}}),
    mark({observed:{buildId:[APPROVED]}}),
    mark({observed:{buildId:''}}), mark({observed:{}}), mark({observed:null}), mark({observed:undefined}),
    mark({status:'contradicted'}), mark({status:'unverified'}), mark({status:undefined}),
    mark({kind:'update_staged'}), mark({kind:undefined}),
    mark({checkedBy:'model'}), mark({checkedBy:undefined}),
    null, undefined, {},
  ];
  for (const candidate of bad) {
    const messages = saved();
    assert.equal(settleUpdateReceipts(messages,candidate),false,JSON.stringify(candidate));
    assert.equal(receipt(messages).status,'restart-approved'); assert.equal(receipt(messages).markId,undefined);
    unverified(messages,{id:'old-build'});
  }
});

test('missing or non-matching receipt shapes are not settled by a good mark',()=>{
  const messages = [{id:'a'},{id:'b',pendingUpdate:{buildId:'other-build',status:'restart-approved'}},
    {id:'c',pendingUpdate:{buildId:APPROVED,status:'restart-cancelled'}},{id:'d',pendingUpdate:{buildId:APPROVED,status:'installed-verified',markId:'earlier'}},
    {id:'e',pendingUpdate:{buildId:APPROVED + '0',status:'restart-approved'}}];
  assert.equal(settleUpdateReceipts(messages,mark()),false);
  assert.equal(messages[1].pendingUpdate.status,'restart-approved'); assert.equal(messages[2].pendingUpdate.status,'restart-cancelled');
  assert.equal(messages[3].pendingUpdate.markId,'earlier'); assert.equal(messages[4].pendingUpdate.status,'restart-approved');
});

test('duplicated receipts settle only when each has the exact approved id',()=>{
  const one = saved()[0], two = structuredClone(one), other = structuredClone(one); other.pendingUpdate.buildId = APPROVED + '2';
  const messages = [one,{...two,id:'reply2'},{...other,id:'reply3'}];
  assert.equal(settleUpdateReceipts(messages,mark()),true);
  assert.equal(messages[0].pendingUpdate.status,'installed-verified'); assert.equal(messages[1].pendingUpdate.status,'installed-verified');
  assert.equal(messages[2].pendingUpdate.status,'restart-approved');
  unverified([messages[2]],{id:APPROVED});
});

test('settle called twice reports change once and keeps the first mark',()=>{
  const messages = saved();
  assert.equal(settleUpdateReceipts(messages,mark()),true);
  assert.equal(settleUpdateReceipts(messages,mark({id:'mark-2',at:'2026-11-17'})),false);
  assert.equal(receipt(messages).markId,'mark-1'); assert.equal(receipt(messages).verifiedAt,'2026-11-16T10:00:00Z');
});

test('a cancelled receipt is not completed by a later matching mark',()=>{
  const messages = saved();
  assert.equal(cancelUpdateReceipt(messages[0],'Stopped'),true);
  assert.equal(settleUpdateReceipts(messages,mark()),false); assert.equal(receipt(messages).status,'restart-cancelled');
  assert.equal(updateCompletionContext(messages,{id:APPROVED}),'');
});

test('a corrupt receipt without a build id is never reported as running the approved build',()=>{
  for (const installed of [null,undefined,{},{id:null}]) {
    const messages = [{id:'x',pendingUpdate:{status:'restart-approved'}}];
    unverified(messages,installed);
  }
  const messages = JSON.parse(JSON.stringify([{id:'x',pendingUpdate:pendingUpdateReceipt({})}]));
  unverified(messages,null);
  assert.equal(settleUpdateReceipts(messages,mark({observed:{buildId:undefined}})),false);
});
