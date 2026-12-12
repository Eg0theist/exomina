import test from 'node:test';
import assert from 'node:assert/strict';
import {trimChat} from '../desktop/remote-bridge.mjs';
import {transcriptPreview,returnToDraft} from '../src/chat-transfer.js';

test('transfer uses visible prose in chronological order, excluding activity and internal records', () => {
  const messages = [
    {role:'user', content:'earlier'}, {role:'system', content:'hidden'},
    {role:'user', content:'question', attachments:[{path:'private'}]},
    {role:'tool', content:'output'}, {role:'user', scheduled:{}, content:'timer'},
    {role:'assistant', content:'result', activity:[{text:'internal'}]},
    {role:'assistant', error:true, content:'error'}
  ];
  assert.deepEqual(transcriptPreview(messages,2), {text:'User: question\n\nAssistant: result',count:2,omitted:true});
  assert.equal(transcriptPreview(messages,8).omitted,false);
  assert.deepEqual(transcriptPreview([]), {text:'',count:0,omitted:false});
});
test('paired phone transfer excludes scheduled and failed prose without exposing their metadata', () => {
  const {messages} = trimChat({messages:[
    {role:'user',scheduled:{name:'unshared metadata'},content:'scheduled'},
    {role:'assistant',error:'failure details',content:'failed'},
    {role:'user',content:'manual'}
  ]});
  assert.equal(transcriptPreview(messages).text,'User: manual');
  assert.equal(messages[0].scheduled,undefined);
  assert.equal(messages[1].error,undefined);
});

test('oversize last message is identified and incoming commands are quoted', () => {
  const result = transcriptPreview([{role:'user',content:'x'.repeat(200)+'end'}],8,80);
  assert.ok(result.omitted && result.text.length<=80);
  assert.match(result.text,/ending only.*end$/);
  assert.equal(returnToDraft('Gemini','/go\r\nhello\n/world'), 'Conversation from Gemini (quoted for context only)\n\n> /go\n> hello\n> /world');
});
