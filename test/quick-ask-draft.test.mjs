import test from 'node:test';
import assert from 'node:assert/strict';
import {quickAskFixture,keyboard} from './support/quick-ask-fixture.mjs';

async function setup(text='Submitted question'){
 const f=await quickAskFixture();f.change(text);return f;
}

test('unchanged Quick Ask submission clears only after the host accepts it',async()=>{
 const text='  First line\nSecond line 🔎  ',f=await setup(text),pending=f.submit();
 assert.equal(f.requests.length,1);
 assert.deepEqual(f.requests[0].payload,{text,provider:'synthetic',model:'synthetic-model'});
 assert.equal(f.render().text,text,'keep input until accepted');
 assert.equal(f.view().busy,true);
 assert.deepEqual(f.windows,[]);
 f.resolve();await pending;await f.settle();
 assert.equal(f.view().text,'');assert.equal(f.view().busy,false);assert.equal(f.view().error,'');
 assert.deepEqual(f.windows,['quick.hide','main.show','main.focus']);
 assert.deepEqual(f.events,[{type:'chat.open',conversationId:'accepted-chat'}]);
});

for(const [label,newer] of [
 ['different','A newer question'],['empty',''],['whitespace',' \n '],
 ['multiline Unicode','Follow-up 🔎\nAnother line\u0000\uD800'],
 ['large','x'.repeat(100001)]
]){
 test('successful Quick Ask completion preserves newer '+label+' input',async()=>{
  const f=await setup(),pending=f.submit();
  f.change(newer);assert.equal(f.view().busy,true);
  f.resolve();await pending;await f.settle();
  assert.equal(f.view().text,newer);assert.equal(f.view().busy,false);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].payload.text,'Submitted question');
 });
}

test('editing away and back to identical text creates a newer draft',async()=>{
 const f=await setup(),pending=f.submit();
 f.change('Different task');f.change('Submitted question');
 f.resolve();await pending;await f.settle();
 assert.equal(f.view().text,'Submitted question','text equality does not establish ownership');
 assert.equal(f.requests.length,1);
});

test('newer edit before a React-style rerender is preserved by the completion',async()=>{
 const f=await setup(),pending=f.submit();
 f.change('Edited before render',{rerender:false});
 f.resolve();await pending;await f.settle();
 assert.equal(f.view().text,'Edited before render');
});

test('two submissions from the same render invoke the host once',async()=>{
 const f=await setup(),first=f.submit(),second=f.submit();
 assert.equal(f.requests.length,1,'synchronous admission cannot rely on a future render');
 f.resolve();await Promise.all([first,second]);await f.settle();
 assert.equal(f.view().text,'');assert.equal(f.view().busy,false);
 assert.equal(f.windows.filter(value=>value==='quick.hide').length,1);
});

test('a pending submission blocks repeats across edits and rerenders',async()=>{
 const f=await setup(),first=f.submit();
 f.change('Next question');
 await f.submit();
 assert.equal(f.requests.length,1);
 f.resolve();await first;await f.settle();
 assert.equal(f.view().text,'Next question');
 const next=f.submit();
 assert.equal(f.requests.length,2);
 assert.equal(f.requests[1].payload.text,'Next question');
 f.resolve(1,'second-chat');await next;await f.settle();
 assert.equal(f.view().text,'');assert.equal(f.events.length,2);
});

for(const newer of [null,'Newer unsent question']){
 test('failed Quick Ask keeps '+(newer?'newer':'original')+' input and permits deliberate retry',async()=>{
  const f=await setup(),pending=f.submit();
  if(newer)f.change(newer);
  f.reject();await pending;await f.settle();
  assert.equal(f.view().text,newer||'Submitted question');
  assert.equal(f.view().error,'Synthetic submit failure');
  assert.equal(f.view().busy,false);assert.equal(f.requests.length,1);
  assert.deepEqual(f.windows,[]);assert.deepEqual(f.events,[]);
  const retry=f.submit();
  assert.equal(f.requests.length,2);assert.equal(f.requests[1].payload.text,newer||'Submitted question');
  assert.equal(f.render().error,'');
  f.resolve(1);await retry;await f.settle();
  assert.equal(f.view().text,'');assert.equal(f.view().busy,false);
 });
}

test('dismiss and reopen while submit waits preserves newer input after acceptance',async()=>{
 const f=await setup(),pending=f.submit();
 f.key(keyboard('Escape'));
 f.change('Question for later');f.focus();await f.settle();
 f.resolve();await pending;await f.settle();
 assert.equal(f.view().text,'Question for later');
 assert.equal(f.requests.length,1);
 assert.ok(f.calls.some(call=>call.method==='quick.dismiss'));
 assert.equal(f.calls.filter(call=>call.method==='quick.state').length,2);
});

for(const signal of [{nativeEvent:{isComposing:true}},{keyCode:229,nativeEvent:{isComposing:false,keyCode:229}}]){
 test('composition Enter and Escape leave input, pending work and dismissal alone '+JSON.stringify(signal),async()=>{
  const f=await setup(),before=f.calls.length;
  for(const key of ['Enter','Escape']){
   const event=f.key(keyboard(key,signal));
   assert.equal(event.prevented,0);
  }
  await f.settle();
  assert.equal(f.calls.length,before);assert.equal(f.requests.length,0);
  assert.equal(f.view().text,'Submitted question');
 });
}

test('ordinary Enter submits; Shift+Enter stays native',async()=>{
 const f=await setup();
 const newline=f.key(keyboard('Enter',{shiftKey:true}));
 assert.equal(newline.prevented,0);assert.equal(f.requests.length,0);
 const enter=f.key(keyboard('Enter'));
 assert.ok(enter.prevented>0);assert.equal(f.requests.length,1);
 f.resolve();await f.settle();
 assert.equal(f.view().text,'');
});

test('blank submissions stay inert',async()=>{
 const f=await setup(' \n ');
 await f.submit();assert.equal(f.requests.length,0);
 assert.equal(f.view().busy,false);assert.equal(f.view().text,' \n ');
});

test('a missing provider blocks submission without consuming the draft',async()=>{
 const f=await setup();f.chooseProvider('');
 await f.submit();await f.settle();
 assert.equal(f.requests.length,0);assert.equal(f.view().busy,false);
 assert.equal(f.view().text,'Submitted question');
});

test('provider changes during submission do not alter its captured payload',async()=>{
 const f=await setup(),first=f.submit();
 f.chooseProvider('other');f.change('Next provider question');
 assert.equal(f.requests[0].payload.provider,'synthetic');
 f.resolve();await first;await f.settle();
 assert.equal(f.view().text,'Next provider question');
 assert.equal(f.view().provider,'other');
 const second=f.submit();
 assert.equal(f.requests[1].payload.provider,'other');
 assert.equal(f.requests[1].payload.text,'Next provider question');
 f.resolve(1);await second;await f.settle();
 assert.equal(f.view().text,'');
});
