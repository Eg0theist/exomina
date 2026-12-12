import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {fileFilter,AgentTriggers} from '../desktop/agent-triggers.mjs';
import {filterCases,stressCases} from './support/trigger-filter-cases.mjs';

// Declared legacy semantics, not extracted/evaluated production source. Inputs
// for this oracle are short so the old regexp itself cannot stall the runner.
function legacyFilter(pattern) {
  const parts=String(pattern||'').split(/[,;]/).map(part=>part.trim()).filter(Boolean);
  if(!parts.length)return()=>true;
  const regexes=parts.map(part=>new RegExp('^'+part.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')+'$','i'));
  return name=>regexes.some(regex=>regex.test(path.basename(name)));
}
for(const [id,pattern,name,expected] of filterCases)test('trigger filter: '+id,()=>{
  assert.equal(fileFilter(pattern)(name),expected);
  assert.equal(legacyFilter(pattern)(name),expected,'independent corpus also fixes legacy interpretation');
});

function words(alphabet,max) {
  const all=[''];let last=[''];
  for(let length=1;length<=max;length++){last=last.flatMap(prefix=>alphabet.map(unit=>prefix+unit));all.push(...last);}
  return all;
}
test('exhaustive and seeded safe patterns preserve the old regexp language',t=>{
  let comparisons=0;
  const names=words(['a','b','\n'],3);
  for(const pattern of words(['*','?','a','\n'],4)) {
    const actual=fileFilter(pattern),expected=legacyFilter(pattern);
    for(const name of names){assert.equal(actual(name),expected(name),JSON.stringify({pattern,name}));comparisons++;}
  }
  let state=0x7a16be31;
  const pick=max=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%max;};
  const alphabet=['a','A','b','*','?','.','[',']','(',')','+','^','$','{','}','|','\\','/',';',',',' ','\n','\r','\u2028','\u2029','é','É','µ','Μ','K','k','ſ','s','ß','ı','I','\ud800','\udfff'];
  for(let i=0;i<30000;i++){
    const pattern=Array.from({length:pick(8)},()=>alphabet[pick(alphabet.length)]).join('');
    const name=Array.from({length:pick(9)},()=>alphabet[pick(alphabet.length)]).join('');
    assert.equal(fileFilter(pattern)(name),legacyFilter(pattern)(name),JSON.stringify({pattern,name}));comparisons++;
  }
  assert.ok(comparisons>=20000);t.diagnostic('differential pairs: '+comparisons);
});
test('all BMP units preserve non-Unicode ignoreCase folding',t=>{
  let comparisons=0;
  for(let code=0;code<=0xffff;code++){
    const unit=String.fromCharCode(code),actual=fileFilter(unit),expected=legacyFilter(unit);
    for(const name of [unit,unit.toUpperCase(),unit.toLowerCase()]){
      assert.equal(actual(name),expected(name),JSON.stringify({code,name}));comparisons++;
    }
  }
  t.diagnostic('BMP case pairs: '+comparisons);
});
test('the declared separated and adjacent-star cases complete in an owned worker',async t=>{
  const worker=new Worker(new URL('./support/trigger-filter-worker.mjs',import.meta.url));
  t.after(()=>worker.terminate());
  const results=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{void worker.terminate();reject(Error('Trigger matching did not complete within the 5-second worker deadline.'));},5000);
    worker.once('message',message=>{clearTimeout(timer);resolve(message);});
    worker.once('error',error=>{clearTimeout(timer);reject(error);});
    worker.once('exit',code=>{clearTimeout(timer);if(code!==0)reject(Error('Matching worker exited '+code));});
  });
  assert.deepEqual(results,stressCases.map(item=>({id:item.id,actual:item.expected})));
});

async function fixture(t,filter,{budget=10}={}) {
  const jobs=new Map(),watches=[],runs=[];
  let tick=0;
  const store={state:{settings:{agent:{enabled:true,dailyBudget:budget}},schedules:[{id:'task'}],agentTriggers:[],agentInbox:[]},save:async()=>{}};
  const agent=new AgentTriggers({store,clock:()=>new Date(Date.UTC(2026,0,1)+tick),
    runTask:async(id,extra)=>{runs.push({id,extra});return {status:'complete'};},
    watch:(_folder,_options,callback)=>{const watch={callback,closed:false};watches.push(watch);return {on(){},close(){watch.closed=true;}};},
    setTimer:(fn,delay)=>{const id={};jobs.set(id,{fn,delay});return id;},clearTimer:id=>jobs.delete(id)});
  t.after(()=>agent.stop());
  const trigger=await agent.saveTrigger({name:'Synthetic files',folder:path.resolve('synthetic-trigger-folder'),taskId:'task',filter});
  const flush=async()=>{
    const job=[...jobs.values()][0];assert.ok(job,'a matching event should schedule a batch');
    jobs.clear();job.fn();
    for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
  };
  return {agent,store,jobs,watches,runs,trigger,flush,setTick:value=>{tick=value;}};
}
test('production callback filters pathological misses, keeps exact matches and batches duplicates',async t=>{
  const f=await fixture(t,'*a'.repeat(48)+'b;*.pdf');
  f.watches[0].callback('rename','a'.repeat(255));assert.equal(f.jobs.size,0);
  for(const name of ['nested/REPORT.PDF','a'.repeat(254)+'b','nested/REPORT.PDF','other.txt','incomplete.pdf.tmp'])f.watches[0].callback('change',name);
  assert.deepEqual([...f.agent.watchers.get(f.trigger.id).files],['nested/REPORT.PDF','a'.repeat(254)+'b']);
  assert.equal(f.jobs.size,1);assert.equal([...f.jobs.values()][0].delay,30000);
  await f.flush();assert.equal(f.runs.length,1);
  assert.match(f.runs[0].extra,/nested\/REPORT\.PDF/);assert.equal(f.agent.runsToday(),1);
});
test('editing a filter replaces the watcher and rejects its queued old callback and timer',async t=>{
  const f=await fixture(t,'*.pdf');const old=f.watches[0];
  old.callback('change','old.pdf');const oldJob=[...f.jobs.values()][0].fn;
  await f.agent.saveTrigger({...f.trigger,filter:'*.md'});
  assert.equal(old.closed,true);assert.equal(f.jobs.size,0);
  old.callback('change','late.pdf');oldJob();assert.equal(f.jobs.size,0);
  const current=f.watches.at(-1);
  current.callback('change','not-selected.pdf');assert.equal(f.jobs.size,0);
  current.callback('change','new.md');await f.flush();
  assert.equal(f.runs.length,1);assert.match(f.runs[0].extra,/new\.md/);assert.doesNotMatch(f.runs[0].extra,/old\.pdf|late\.pdf/);
});
test('in-place filter changes still apply without a predicate cache',async t=>{
  const f=await fixture(t,'*.pdf');
  f.trigger.filter='*.md';
  f.watches[0].callback('change','old.pdf');assert.equal(f.jobs.size,0);
  f.watches[0].callback('change','selected.md');await f.flush();
  assert.equal(f.runs.length,1);assert.match(f.runs[0].extra,/selected\.md/);
});
test('task identity replacement and trigger removal retire pending matching work',async t=>{
  const f=await fixture(t,'*.pdf');const old=f.watches[0];
  old.callback('change','old.pdf');const oldJob=[...f.jobs.values()][0].fn;
  f.store.state.schedules=[{id:'task'}];f.agent.refresh();
  old.callback('change','late.pdf');oldJob();assert.equal(f.jobs.size,0);
  f.watches.at(-1).callback('change','remove.pdf');const removedJob=[...f.jobs.values()][0].fn;
  await f.agent.removeTrigger(f.trigger.id);removedJob();
  assert.equal(f.runs.length,0);assert.equal(f.jobs.size,0);assert.equal(f.agent.runsToday(),0);
});
test('matched batches still obey budget and the forty-name omission boundary',async t=>{
  const f=await fixture(t,'*.txt',{budget:1});
  for(let i=0;i<45;i++)f.watches[0].callback('change','report-'+i+'.txt');
  const entry=f.agent.watchers.get(f.trigger.id);assert.equal(entry.files.size,40);assert.equal(entry.omitted,true);
  await f.flush();assert.equal(f.runs.length,1);assert.match(f.runs[0].extra,/Additional changed files were omitted/);
  f.watches[0].callback('change','later.txt');await f.flush();
  assert.equal(f.runs.length,1);assert.equal(f.agent.inbox()[0].status,'over-budget');
});
