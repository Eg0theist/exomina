import test from 'node:test';
import assert from 'node:assert/strict';
import {approvalWindowMs,restartOutcome,APPROVAL_MS,APPROVAL_AWAY_MS} from '../desktop/approval-window.mjs';

test('approvals wait longer while desktop requests are forwarded to Discord',()=>{
  assert.equal(approvalWindowMs(null),APPROVAL_MS);
  assert.equal(approvalWindowMs({desktopIdentity:()=>null}),APPROVAL_MS);
  assert.equal(approvalWindowMs({desktopIdentity:()=>({chatKey:'1'})}),APPROVAL_AWAY_MS);
  assert.equal(approvalWindowMs({desktopIdentity:()=>{throw Error('x');}}),APPROVAL_MS);
});
test('restart outcomes say who did what: unanswered, stopped, blocked or declined',()=>{
  const timedOut=restartOutcome({approved:false,scope:'deny',timedOut:true});
  assert.match(timedOut,/Nobody answered/);assert.match(timedOut,/did not decline/);assert.doesNotMatch(timedOut,/user declined/);
  assert.match(restartOutcome({approved:false,scope:'deny',stopped:true}),/reply stopped/);
  assert.match(restartOutcome({approved:false,scope:'once',message:'This tool was turned off in Tools.'}),/blocked: This tool was turned off/);
  assert.match(restartOutcome({approved:false,scope:'deny'}),/^The user declined the restart\./);
  assert.match(restartOutcome({approved:false,scope:'deny',message:'not now'}),/declined the restart: not now/);
});
