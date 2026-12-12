import test from 'node:test';
import assert from 'node:assert/strict';
import {claudeQuickResult} from '../desktop/claude-quick-result.mjs';
import {QUICK_CASES} from './support/claude-quick-cases.mjs';
import {QuickChild,quickFixture} from './support/claude-quick-fixture.mjs';
const canonical=QUICK_CASES.find(c=>c.id==='canonical');

test('explicit invalid discriminants are refused while unknown metadata stays opaque',()=>{
  for(const [key,values] of Object.entries({type:[null,false,42,'assistant'],subtype:[null,false,42,'error_future'],is_error:[null,0,'false',true]}))
    for(const value of values)assert.throws(()=>claudeQuickResult(JSON.stringify({result:'never publish', [key]:value}),{code:0}),/invalid or failed/);
  assert.equal(claudeQuickResult(JSON.stringify({result:'exact',unused:{private:'not an error'}}),{code:0}),'exact');
  for(const wire of ['null','[]','42','false','"text"','{}',''])assert.throws(()=>claudeQuickResult(wire,{code:0}),/invalid or failed/);
});

test('validation errors never echo payload text or untrusted error details',()=>{
  const sentinel='SYNTHETIC_PRIVATE_PAYLOAD_DO_NOT_ECHO';
  for(const wire of [JSON.stringify({result:sentinel,is_error:true,errors:[sentinel]}),sentinel,JSON.stringify({result:sentinel,type:sentinel})]){
    assert.throws(()=>claudeQuickResult(wire,{code:0}),error=>!error.message.includes(sentinel));
  }
});

test('a synchronous launch failure releases the real auth gate for a later independent request',async()=>{
  const f=await quickFixture(QUICK_CASES.find(c=>c.id==='spawn-failure'));
  try{
    assert.equal((await f.run()).resolution,'rejected');assert.equal(f.manager.claudeAuthWait,null);
    f.manager.spawnImpl=()=>{const child=new QuickChild();f.children.push(child);child.stdin.once('finish',()=>queueMicrotask(()=>{child.stdout.write(canonical.wire);child.finish();}));return child;};
    assert.equal(await f.manager.oneShot('claude','Later independent request',{timeout:1000}),canonical.text);
    assert.equal(f.observe().acquired,2);assert.equal(f.observe().released,2);
  }finally{await f.cleanup();}
});

test('shutdown while an actual auth wait is pending cannot launch after it releases',async()=>{
  const f=await quickFixture(canonical);let release;
  try{
    release=await f.manager.claudeAuthTurn();
    const original=f.manager.claudeAuthTurn.bind(f.manager);let enter;
    const entered=new Promise(resolve=>{enter=resolve;});
    f.manager.claudeAuthTurn=()=>{enter();return original();};
    const task=f.manager.oneShot('claude','Synthetic waiting request',{timeout:1000});
    const rejection=assert.rejects(task,/closed/);
    await entered;f.manager.close();release(false);await rejection;
    assert.equal(f.calls.length,0);assert.equal(f.observe().acquired,f.observe().released);
  }finally{release?.(false);await f.cleanup();}
});

test('synchronous stdin failure finalizes once and late pipe errors remain contained',async()=>{
  const f=await quickFixture(canonical);
  try{
    f.manager.spawnImpl=()=>{const child=new QuickChild();f.children.push(child);child.stdin.end=()=>{throw Error('Synthetic stdin failure');};return child;};
    await assert.rejects(f.manager.oneShot('claude','Synthetic request',{timeout:1000}),/Synthetic stdin failure/);
    const child=f.children[0];assert.doesNotThrow(()=>child.stdout.emit('error',Error('Synthetic late pipe failure')));
    child.stdout.write(canonical.wire);child.finish();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.observe().released,1);assert.equal(f.manager.metadataProcesses.size,0);assert.equal(f.events.length,0);
  }finally{await f.cleanup();}
});

test('cleanup promise rejection cannot escape a completed background request',async()=>{
  const f=await quickFixture(canonical);
  try{
    f.manager.stopClaude=async()=>{throw Error('Synthetic cleanup failure');};
    assert.equal((await f.run()).text,canonical.text);
    await new Promise(resolve=>setImmediate(resolve));assert.equal(f.manager.metadataProcesses.size,0);assert.equal(f.observe().released,1);
  }finally{await f.cleanup();}
});
