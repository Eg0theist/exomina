import test from 'node:test';
import assert from 'node:assert/strict';
import {RunActivity} from '../desktop/activity.mjs';

function run(){
  const events=[],message={role:'assistant',content:''};
  const activity=new RunActivity(message,{conversationId:'c1',emit:event=>events.push(event),now:()=>Date.parse('2026-11-17T15:00:00Z')});
  return {message,activity,events};
}
const notes=message=>message.activity.filter(step=>step.kind==='note').map(step=>step.text);
const ANSWER='All four pieces are built in Source.\n\n## Verified\n\n- 14 new tests pass.\n\n<next-prompt>Package and install the follow-up steering build</next-prompt>';

// The 0.7.91 reply: a finished answer, then Exomina's delivery check continued the
// reply to package it. Only the packaging summary reached the reply; the report was
// filed as a work note.
test('a host continuation adds to a finished answer instead of filing it as a work note', () => {
  const {message,activity,events}=run();
  activity.delta('Mapping follow-ups first.','b1');
  activity.tool({id:'t1',name:'Read',input:{file_path:'a.mjs'}});activity.tool({id:'t1',name:'Read',status:'done'});
  activity.delta(ANSWER,'b2');
  activity.seal();
  activity.permission('Checking the standing packaging and installation instruction before finishing.');
  activity.delta('Checking the update state first:','b3');
  activity.tool({id:'t2',name:'app_update_status'});
  assert.match(events.findLast(event=>event.type==='chat.segment').content,/^All four pieces/,'the window keeps the sealed answer while the continuation runs');
  activity.tool({id:'t2',name:'app_update_status',status:'done'});
  activity.delta('Packaged 0.7.91 and approved the restart.','b4');
  activity.finish('Packaged 0.7.91 and approved the restart.');
  assert.match(message.content,/^All four pieces are built in Source\./);
  assert.match(message.content,/14 new tests pass\.\n\nPackaged 0\.7\.91 and approved the restart\.$/);
  assert.doesNotMatch(message.content,/next-prompt|Package and install the follow-up/,'the sealed suggestion is stale and dropped');
  assert.deepEqual(notes(message),['Mapping follow-ups first.','Checking the update state first:']);
});

test('a continuation that ends on a tool call promotes only its own narration', () => {
  const {message,activity}=run();
  activity.delta('Earlier narration.','b1');activity.tool({id:'t1',name:'Bash',status:'done'});
  activity.delta('The answer.','b2');activity.seal();
  activity.delta('Handled the follow-up.','b3');activity.tool({id:'t2',name:'followup_update',status:'done'});
  activity.finish('');
  assert.equal(message.content,'The answer.\n\nHandled the follow-up.');
  assert.deepEqual(notes(message),['Earlier narration.']);
});

test('a continuation that repeats the sealed answer does not duplicate it', () => {
  const {message,activity}=run();
  activity.delta('The answer.','b1');activity.seal();
  activity.tool({id:'t1',name:'Bash',status:'done'});
  activity.finish('The answer.');
  assert.equal(message.content,'The answer.');
});

test('replies without a host continuation keep the existing rule', () => {
  const {message,activity}=run();
  activity.delta('Narration before work.','b1');activity.tool({id:'t1',name:'Bash',status:'done'});
  activity.delta('Final answer.','b2');activity.finish('Final answer.');
  assert.equal(message.content,'Final answer.');assert.deepEqual(notes(message),['Narration before work.']);
});
