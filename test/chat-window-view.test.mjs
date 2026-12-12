import test from 'node:test';
import assert from 'node:assert/strict';
import {windowChat,windowLibrary,windowStep,stepDetails} from '../desktop/chat-window-view.mjs';
import {mergeChatSnapshot} from '../src/chat-snapshot.js';

const big='x'.repeat(5000);
const tool=(id,extra={})=>({id,kind:'tool',name:'shell',title:'Run a command',target:'npm test',status:'done',startedAt:'2026-11-10T01:00:00Z',endedAt:'2026-11-10T01:00:02Z',input:'{"command":"npm test"}'+big,output:big,...extra});
const chat=(id,messages)=>({id,title:id,messages});
const reply=(id,activity)=>({id,role:'assistant',content:'Done.',activity});

test('a finished step keeps what its row shows and leaves out its request and result',()=>{
  const step=tool('s1'),slim=windowStep(step);
  assert.deepEqual(Object.keys(slim).sort(),['deferred','endedAt','id','kind','name','startedAt','status','target','title']);
  assert.equal(slim.deferred,true);assert.equal(step.output,big,'the stored step is untouched');
  const small=tool('s2',{input:'{"q":"a"}',output:'ok'});assert.equal(windowStep(small),small,'short details stay inline');
  const live=tool('s3',{status:'running'});assert.equal(windowStep(live),live);
  const note={id:'n',kind:'note',text:big};assert.equal(windowStep(note),note,'words are never left out');
});

test('a chat for the window is far smaller, and a running reply keeps its last message whole',()=>{
  const stored=chat('c',[{id:'u',role:'user',content:'Go'},reply('a1',[tool('s1'),{id:'n1',kind:'note',text:'Halfway.'},tool('s2')]),reply('a2',[tool('s3')])]);
  const shown=windowChat(stored);
  assert.ok(JSON.stringify(shown).length<JSON.stringify(stored).length/10);
  assert.equal(shown.messages[0],stored.messages[0]);assert.equal(shown.messages[1].activity[1].text,'Halfway.');
  assert.equal(shown.messages[2].activity[0].deferred,true);
  const live=windowChat(stored,{running:true});
  assert.equal(live.messages[2],stored.messages[2]);assert.equal(live.messages[1].activity[0].deferred,true);
  assert.equal(stored.messages[1].activity[0].output,big);
});

test('one step can be asked for by message and step',()=>{
  const chats=[chat('a',[reply('m1',[tool('s1',{output:'first'})])]),chat('b',[reply('m2',[tool('s1',{output:'second',detail:'why'})])])];
  assert.equal(stepDetails(chats,{messageId:'m2',stepId:'s1'}).output,'second');
  assert.equal(stepDetails(chats,{messageId:'m2',stepId:'s1'}).detail,'why');
  assert.equal(stepDetails(chats,{messageId:'m2',stepId:'nope'}),null);
  assert.equal(stepDetails(chats,{messageId:'gone',stepId:'s1'}),null);
  assert.equal(stepDetails(chats,{messageId:{},stepId:'s1'}),null);
});

test('a refresh sends the open chat slim, and only its row while its reply is running in a window that has it',()=>{
  const open=chat('open',[reply('m',[tool('s')])]),other=chat('other',[reply('o',[tool('s')])]),all=[open,other];
  const idle=windowLibrary(all,{compact:true,conversationId:'open',window:true,have:true},new Map());
  assert.equal(idle[0].messages[0].activity[0].deferred,true);assert.equal(idle[1].messagesLoaded,false);
  const active=new Map([['open',{}]]);
  const running=windowLibrary(all,{compact:true,conversationId:'open',window:true,have:true},active);
  assert.equal(running[0].messagesLoaded,false);assert.deepEqual(running[0].messages,[]);
  // The window keeps its live copy in that case, also when its own run list is a moment behind.
  const held=[{...open,messages:[reply('m',[tool('s')]),reply('live',[])]},{...other,messages:[],messagesLoaded:false}];
  for(const runs of [{open:true},{}])assert.equal(mergeChatSnapshot(held,running,runs,'open')[0].messages.length,2);
  const first=windowLibrary(all,{compact:true,conversationId:'open',window:true,have:false},active);
  assert.equal(first[0].messages.length,1,'a window without the chat still receives it');
  assert.equal(first[0].messages[0].activity[0].output,big,'the running message is whole');
  const whole=windowLibrary(all,{compact:true,conversationId:'open'},new Map());
  assert.equal(whole[0],open,'callers that do not ask for the window form get the stored chat');
});
