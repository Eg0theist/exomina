import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {SearchReadSet} from '../desktop/search-read-set.mjs';
import {LibrarySearch} from '../desktop/library-search.mjs';

// No timers or performance thresholds: these checks establish observation and
// termination semantics. Separate synthetic benchmarks quantify allocations.
test('array reads keep the earliest observation across gaps and repeated reads',()=>{
  for(const positions of [[1,0,1],[2,0,1,2],[0,1,0],[1000,0,1000]]){
    const array=Array.from({length:1001},(_,i)=>'original-'+i);
    const reads=new SearchReadSet(),view=reads.view(array),first=positions[0];
    assert.equal(view[first],array[first]);
    array[first]='changed';
    for(const index of positions.slice(1))void view[index];
    array[first]='original-'+first;
    assert.equal(reads.validate(),false,'observed ABA at '+positions.join(','));
  }
});

test('array-index boundaries, noncanonical names and symbols preserve Object.is observations',()=>{
  const symbol=Symbol('synthetic');
  for(const key of ['0','1','1000000','4294967294','4294967295','01','-0','1.0','1e0','',symbol]){
    const array=[];array[key]=-0;
    const reads=new SearchReadSet(),view=reads.view(array);
    assert.ok(Object.is(view[key],-0));assert.equal(reads.validate(),true);
    array[key]=0;assert.equal(reads.validate(),false,String(key));
  }
  const array=[NaN],reads=new SearchReadSet(),view=reads.view(array);
  assert.ok(Number.isNaN(view[0]));array[0]=NaN;assert.equal(reads.validate(),true);
});

test('array gets distinguish values while observed membership, descriptors, keys and length retain their meaning',()=>{
  const array=Array(4),reads=new SearchReadSet(),view=reads.view(array);
  assert.equal(view[0],undefined);array[0]=undefined;
  assert.equal(reads.validate(),true,'a get alone does not distinguish a hole');
  const changes=[
    [v=>void(1 in v),a=>a[1]=undefined],
    [v=>void Object.getOwnPropertyDescriptor(v,'1'),a=>a[1]=undefined],
    [v=>void Reflect.ownKeys(v),a=>a[1]=undefined],
    [v=>void v.length,a=>a.push('new')],
    [v=>void v[0],a=>a.reverse()],
  ];
  for(const [observe,change] of changes){
    const target=['first',,'last'],r=new SearchReadSet();observe(r.view(target));
    assert.equal(r.validate(),true);change(target);assert.equal(r.validate(),false);
  }
});

test('small property lists and Map fallback retain undefined, symbols and every original value',()=>{
  const symbol=Symbol('field'),target={first:undefined,[symbol]:'symbol'};
  for(let i=0;i<24;i++)target['field-'+i]=i;
  const reads=new SearchReadSet(),view=reads.view(target);
  assert.equal(view.first,undefined);assert.equal(view[symbol],'symbol');
  for(let i=0;i<24;i++)assert.equal(view['field-'+i],i);
  assert.equal(reads.size,26);assert.equal(reads.validate(),true);
  target.first='new';assert.equal(view.first,'new');target.first=undefined;
  assert.equal(reads.validate(),false,'list-to-Map migration preserves the earliest observation');
});

test('many distinct property names and wide fallback records remain fully observed',()=>{
  const reads=new SearchReadSet(),targets=[];
  for(let i=0;i<1200;i++){
    const target={['key-'+i]:undefined};targets.push(target);
    assert.equal(reads.view(target)['key-'+i],undefined);
  }
  assert.equal(reads.size,1200);assert.equal(reads.validate(),true);
  targets[1100]['key-1100']='changed';void reads.view(targets[1100])['key-1100'];
  targets[1100]['key-1100']=undefined;
  assert.equal(reads.validate(),false,'distinct keys do not omit undefined values or ABA checks');
  const bounded=new SearchReadSet();
  for(let i=0;i<1200;i++)void bounded.view({['key-'+i]:i})['key-'+i];
  const wide=Object.fromEntries(Array.from({length:24},(_,i)=>['different-'+i,i]));
  const view=bounded.view(wide);
  for(let i=0;i<24;i++)assert.equal(view['different-'+i],i);
  assert.equal(bounded.validate(),true);wide['different-1']='changed';
  assert.equal(bounded.validate(),false,'wide Map conversion does not lose old fields');
});

test('original lookup is request-local, does not add dependencies and preserves ordinary symbol fields',()=>{
  const symbol=Symbol('ordinary data'),target={nested:{text:'value'},[symbol]:'saved symbol'};
  const reads=new SearchReadSet(),view=reads.view(target),other=new SearchReadSet(),otherView=other.view(target);
  assert.equal(reads.original(view),target);assert.equal(reads.size,0);
  assert.equal(reads.original(target),target);assert.equal(reads.original(null),null);
  assert.equal(reads.original(undefined),undefined);assert.equal(reads.original('text'),'text');
  assert.equal(reads.original(otherView),otherView,'one request cannot unwrap another request');
  assert.equal(view[symbol],'saved symbol');assert.equal(view.nested,view.nested);
  assert.deepEqual(Reflect.ownKeys(view),Reflect.ownKeys(target));
  const size=reads.size;assert.equal(reads.original(view.nested),target.nested);
  assert.equal(reads.size,size,'unwrapping an already observed nested view is untracked');
  assert.equal(reads.validate(),true);target.nested.text='new';
  assert.equal(reads.validate(),true,'original lookup alone does not observe nested text');
});

test('wide array prefix, out-of-order fallback and sparse membership all validate together',()=>{
  for(const change of [a=>a[0]='changed',a=>a[60]='changed',a=>a.reverse(),a=>a.length=1]){
    const array=Array.from({length:64},(_,i)=>'value-'+i),reads=new SearchReadSet(),view=reads.view(array);
    void view[60];for(let i=0;i<64;i++)assert.equal(view[i],array[i]);
    void view.length;assert.equal(reads.validate(),true);change(array);assert.equal(reads.validate(),false);
  }
  const array=Array(64),reads=new SearchReadSet(),view=reads.view(array);
  for(let i=0;i<64;i++)assert.equal(view[i],undefined);
  assert.equal(40 in view,false);assert.equal(reads.validate(),true);
  array[40]=undefined;assert.equal(reads.validate(),false);
});

test('array representation boundaries preserve growing, shrinking and out-of-order undefined observations',()=>{
  for(const length of [31,32]){
    for(const mutate of [array=>array.push('new'),array=>array.length--,array=>array[5]='changed']){
      const array=Array.from({length},(_,i)=>i===5?undefined:'value-'+i),reads=new SearchReadSet(),view=reads.view(array);
      assert.equal(view[5],undefined); // generic first observation before a contiguous prefix
      for(let i=0;i<length;i++)assert.equal(view[i],array[i]);
      assert.equal(view.length,length);assert.equal(reads.validate(),true);
      mutate(array);assert.equal(reads.validate(),false);
    }
    const array=Array(length).fill('stable'),reads=new SearchReadSet(),view=reads.view(array);
    assert.equal(view[0],'stable');array.push('unobserved');
    assert.equal(reads.validate(),true,'choosing a representation does not itself observe array length');
    assert.equal(view[array.length-1],'unobserved');array[0]='changed';void view[0];array[0]='stable';
    assert.equal(reads.validate(),false,'growth across a representation threshold does not rescue ABA');
  }
});

test('change notification latches once before notification and default read views stay usable',()=>{
  const target={value:'old'};let notifications=0,reads;
  reads=new SearchReadSet({onChange:()=>{notifications++;assert.equal(reads.validate(),false);}});
  const view=reads.view(target);assert.equal(view.value,'old');target.value='new';
  assert.equal(view.value,'new');target.value='old';assert.equal(view.value,'old');
  target.value='other';assert.equal(view.value,'other');
  assert.equal(notifications,1);assert.equal(reads.validate(),false);
  const plain=new SearchReadSet(),copy=plain.view(target);void copy.value;
  target.value='latest';assert.equal(copy.value,'latest');assert.equal(plain.validate(),false);
});

test('repeated structural observations notify once and preserve a thrown callback identity',()=>{
  const cases=[
    [view=>void Reflect.ownKeys(view),target=>target.extra=true],
    [view=>void('extra' in view),target=>target.extra=true],
    [view=>void Object.getOwnPropertyDescriptor(view,'value'),target=>Object.defineProperty(target,'value',{enumerable:false})],
    [view=>void view.value,target=>target.value='changed'],
  ];
  for(const [observe,change] of cases){
    const target={value:'old'},sentinel=Symbol('synthetic invalidation');let calls=0;
    const reads=new SearchReadSet({onChange:()=>{calls++;throw sentinel;}}),view=reads.view(target);
    observe(view);change(target);assert.throws(()=>observe(view),error=>error===sentinel);
    observe(view);assert.equal(calls,1);assert.equal(reads.validate(),false);
  }
});

const input=count=>[{id:'synthetic',title:'Synthetic history',messages:Array.from({length:count},()=>({role:'assistant',content:'no match'}))}];
const run=(service,owner=new EventEmitter())=>service.search(owner,{requestId:'one',query:'needle'});

test('an already inconsistent production search stops before traversing the remaining message bodies',async t=>{
  const count=200,chats=input(count),owner=new EventEmitter();let turns=0;
  const service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:1,yieldTurn:async()=>{
    // The projection has collected question groups and observed message zero.
    // Before messageTextSteps reads its content, replace it through a raw alias.
    if(++turns===count+4)chats[0].messages[0].content='different nonmatching body';
  }}});
  const result=await run(service,owner);
  assert.deepEqual(result,{results:[],truncated:false,invalidated:true});
  assert.ok(turns<count+12,'do not scan the far tail after an observed mismatch: '+turns);
  assert.equal(service.active.size,0);assert.equal(owner.eventNames().length,0);
  t.diagnostic('200-message changed-read scan: '+turns+' cooperative turns');
});

test('whole-library replacement stops at the next cooperative checkpoint',async()=>{
  let chats=input(200),turns=0;const owner=new EventEmitter();
  const service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:1,yieldTurn:async()=>{
    turns++;chats=input(1);
  }}});
  assert.deepEqual(await run(service,owner),{results:[],truncated:false,invalidated:true});
  assert.equal(turns,1);assert.equal(service.active.size,0);assert.equal(owner.eventNames().length,0);
});

test('a no-yield scan still rejects library replacement before its publication microtask',async()=>{
  let chats=input(1),turns=0;const owner=new EventEmitter();
  const service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:100000,maxMs:100000,yieldTurn:async()=>{turns++;}}});
  const pending=run(service,owner);chats=input(1);
  assert.deepEqual(await pending,{results:[],truncated:false,invalidated:true});
  assert.equal(turns,0);assert.equal(service.active.size,0);assert.equal(owner.eventNames().length,0);
});

test('cancellation wins over invalidation at the same checkpoint and unrelated scan errors propagate',async()=>{
  let chats=input(10),service;
  const owner=new EventEmitter();
  service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:1,yieldTurn:async()=>{
    chats=input(1);service.cancel(owner,{requestId:'one'});
  }}});
  assert.deepEqual(await run(service,owner),{results:[],truncated:false,cancelled:true});
  assert.equal(owner.eventNames().length,0);assert.equal(service.active.size,0);
  const failure={synthetic:'unrelated error'},other=new EventEmitter();
  const failing=new LibrarySearch({getConversations:()=>input(1),scheduling:{maxSteps:1,yieldTurn:async()=>{throw failure;}}});
  await assert.rejects(run(failing,other),error=>error===failure);
  assert.equal(other.eventNames().length,0);assert.equal(failing.active.size,0);
});
