import test from 'node:test';
import assert from 'node:assert/strict';
import {returnQueuedFollowup} from '../src/queued-followups.js';
import {createDraftStore} from '../src/chat-drafts.js';

test('overlapping and later repeated recovery copies keep one leading copy with newer draft edits',async()=>{
  const store=createDraftStore();store.update({origin:'New draft'});
  const replies=[],item={id:'held',recovered:true,text:'Queued input',attachments:[]};
  let attachments={};
  const action=()=>returnQueuedFollowup({invoke:()=>new Promise(resolve=>replies.push(resolve)),conversationId:'origin',item,setDrafts:store.update,setAttachments:change=>{attachments=change(attachments);}});
  const first=action(),second=action();
  replies[1]({...item,retained:true});await second;
  replies[0]({...item,retained:true});await first;
  assert.equal(store.get('origin'),'Queued input\n\nNew draft');
  const third=action();replies[2]({...item,retained:true});await third;
  assert.equal(store.get('origin'),'Queued input\n\nNew draft');assert.deepEqual(attachments,{});
  store.update({origin:'Replacement text'});
  const fourth=action();replies[3]({...item,retained:true});await fourth;
  assert.equal(store.get('origin'),'Queued input\n\nReplacement text','a later replacement can be copied into');
});
