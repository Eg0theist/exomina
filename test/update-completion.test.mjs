import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pendingUpdateReceipt,updateCompletionContext,settleUpdateReceipts,pruneSupersededUpdateReceipts,cancelUpdateReceipt,restartApprovalCovers} from '../desktop/update-completion.mjs';

test('restart receipt survives JSON save and compares exact fresh running identity',()=>{
  const receipt=pendingUpdateReceipt({id:'new-build',version:'0.7.14'},new Date('2026-11-07T22:00:00Z'));
  const messages=JSON.parse(JSON.stringify([{id:'reply',pendingUpdate:receipt}]));
  const before=updateCompletionContext(messages,{id:'old-build'});
  assert.match(before,/installation-unverified/);assert.doesNotMatch(before,/running-approved-build/);
  const after=updateCompletionContext(messages,{id:'new-build'});
  assert.match(after,/running-approved-build/);assert.match(after,/verify the installed outcome/);
  assert.equal(messages[0].pendingUpdate.status,'restart-approved');
  assert.match(updateCompletionContext(messages,{id:'new-build-other'}),/installation-unverified/);
});

test('missing stamp stays unverified and ordinary chat has no checkpoint',()=>{
  assert.equal(updateCompletionContext([{content:'installed new-build'}],{id:'new-build'}),'');
  assert.match(updateCompletionContext([{pendingUpdate:{buildId:'new-build',status:'restart-approved'}}],null),/installation-unverified/);
});

test('only a matching host installed mark closes the saved checkpoint',()=>{
  const messages=[{pendingUpdate:pendingUpdateReceipt({id:'new-build'})}];
  const mark={id:'mark',checkedBy:'exomina',kind:'update_installed',status:'verified',observed:{buildId:'new-build'},at:'2026-11-07'};
  assert.equal(settleUpdateReceipts(messages,{...mark,status:'contradicted'}),false);
  assert.equal(settleUpdateReceipts(messages,{...mark,kind:'update_staged'}),false);
  assert.equal(settleUpdateReceipts(messages,{...mark,observed:{buildId:'other-build'}}),false);
  assert.equal(settleUpdateReceipts(messages,mark),true);
  assert.equal(messages[0].pendingUpdate.markId,'mark');
  assert.equal(updateCompletionContext(messages,{id:'new-build'}),'');
});

test('a restart approval covers only the exact build that was waiting when it was given',()=>{
  // One chat approved 0.7.105; another chat then staged 0.7.106 over it.
  const approval={conversationId:'other-chat',buildId:'build-105',releaseId:'build-105'};
  assert.equal(restartApprovalCovers(approval,{buildId:'build-105',releaseId:'build-105'}),true);
  assert.equal(restartApprovalCovers(approval,{releaseId:'build-105'}),true);
  assert.equal(restartApprovalCovers(approval,{buildId:'build-106',releaseId:'build-106'}),false);
  assert.equal(restartApprovalCovers(approval,{releaseId:'build-106'}),false);
  // A merged update keeps its release but can change the approved merge build.
  const merged={conversationId:'chat',buildId:'merge-a',releaseId:'official-1'};
  assert.equal(restartApprovalCovers(merged,{buildId:'merge-b',releaseId:'official-1'}),false);
  assert.equal(restartApprovalCovers(null,{buildId:'build-106'}),false);
  assert.equal(restartApprovalCovers(approval,{}),false);
});

test('a restart request retires an approval for a replaced build instead of reusing it',async()=>{
  const source=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  const start=source.indexOf('async function updateTool(');
  const tool=source.slice(start,source.indexOf('\n}\n',start));
  const reuse=tool.indexOf('A restart is already approved');
  const check=tool.indexOf('restartApprovalCovers(restartRequested,{buildId:approvedPackage.id,releaseId:update.staged.id})');
  assert.ok(reuse>0,'the tool still reports an approval that covers this build');
  assert.ok(check>0&&check<reuse,'an approval must be checked against the waiting build before the restart is called approved');
  assert.match(tool.slice(check,reuse),/restartRequested=null/,'a stale approval is retired before asking for the waiting build');
  assert.match(tool.slice(0,tool.indexOf("if(['app_update_prepare'")),/restartApproved:covered/,'status reports an approval only for the waiting build');
});

test('stopped or failed reply withdraws its pending update checkpoint',()=>{
  for(const reason of ['Stopped','Reply failed','Handover failed']){
    const message={pendingUpdate:pendingUpdateReceipt({id:'new-build'})};
    assert.equal(cancelUpdateReceipt(message,reason),true);
    assert.equal(updateCompletionContext([message],{id:'old-build'}),'');
    assert.equal(message.pendingUpdate.reason,reason);
  }
});

test('superseded zombie checkpoints from older versions are suppressed and pruned without claiming verified install',()=>{
  const m54={id:'m54',pendingUpdate:pendingUpdateReceipt({id:'build-54',version:'0.7.54'},new Date('2026-10-15T10:00:00Z'))};
  const m80={id:'m80',pendingUpdate:pendingUpdateReceipt({id:'build-80',version:'0.7.80'},new Date('2026-11-14T10:00:00Z'))};
  const m114={id:'m114',pendingUpdate:pendingUpdateReceipt({id:'build-114',version:'0.7.114'},new Date('2026-11-19T18:30:00Z'))};
  const running114={id:'build-114',version:'0.7.114'};

  // While 0.7.114 is running, 0.7.54 and 0.7.80 do not haunt the prompt; 0.7.114 still asks for verification.
  const ctx=updateCompletionContext([m54,m80,m114],running114);
  assert.doesNotMatch(ctx,/build-54|0.7.54|build-80|0.7.80/);
  assert.match(ctx,/build-114/);
  assert.match(ctx,/running-approved-build/);

  // Pruning retires only the superseded receipts as restart-superseded (never installed-verified).
  assert.equal(pruneSupersededUpdateReceipts([m54,m80,m114],running114,new Date('2026-11-19T19:00:00Z')),true);
  assert.equal(m54.pendingUpdate.status,'restart-superseded');
  assert.equal(m80.pendingUpdate.status,'restart-superseded');
  assert.equal(m54.pendingUpdate.supersededBy,'build-114');
  assert.equal(m54.pendingUpdate.supersededVersion,'0.7.114');
  assert.equal(m114.pendingUpdate.status,'restart-approved');
  assert.equal(pruneSupersededUpdateReceipts([m54,m80,m114],running114),false);
});

test('older or same-version running builds do not supersede an unverified update checkpoint',()=>{
  const m108={id:'m108',pendingUpdate:pendingUpdateReceipt({id:'build-108',version:'0.7.108'})};
  const runningOld={id:'build-107',version:'0.7.107'};
  assert.match(updateCompletionContext([m108],runningOld),/installation-unverified/);
  assert.equal(pruneSupersededUpdateReceipts([m108],runningOld),false);
  assert.equal(m108.pendingUpdate.status,'restart-approved');

  const sameVersionOtherBuild={id:'build-108-alt',version:'0.7.108'};
  assert.match(updateCompletionContext([m108],sameVersionOtherBuild),/installation-unverified/);
  assert.equal(pruneSupersededUpdateReceipts([m108],sameVersionOtherBuild),false);
});

test('a later verified update in the same chat supersedes earlier unverified receipts but not newer ones',()=>{
  const early={id:'early',pendingUpdate:pendingUpdateReceipt({id:'build-a'})};
  const verified={id:'mid',pendingUpdate:{buildId:'build-b',version:null,status:'installed-verified',at:'2026-11-18T00:00:00Z',markId:'mark-b'}};
  const later={id:'later',pendingUpdate:pendingUpdateReceipt({id:'build-c'})};
  const messages=[early,verified,later];

  const ctx=updateCompletionContext(messages,{id:'build-b'});
  assert.doesNotMatch(ctx,/build-a/);
  assert.match(ctx,/build-c/);
  assert.match(ctx,/installation-unverified/);

  assert.equal(pruneSupersededUpdateReceipts(messages,{id:'build-b'}),true);
  assert.equal(early.pendingUpdate.status,'restart-superseded');
  assert.equal(later.pendingUpdate.status,'restart-approved');
});
