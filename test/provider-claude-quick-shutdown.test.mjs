import test from 'node:test';
import assert from 'node:assert/strict';
import {QUICK_CASES} from './support/claude-quick-cases.mjs';
import {quickFixture} from './support/claude-quick-fixture.mjs';
const canonical=QUICK_CASES.find(c=>c.id==='canonical');
async function untilStarted(f){const deadline=Date.now()+1000;while(!f.children[0]?.stdin.writableEnded){if(Date.now()>deadline)throw Error('Synthetic request did not start');await new Promise(resolve=>setImmediate(resolve));}return f.children[0];}

test('shutdown rejects an active quick request without waiting for a native terminal event',async()=>{
  const f=await quickFixture({...canonical,scenario:'timeout'});
  try{
    const task=f.manager.oneShot('claude','Synthetic pending request',{timeout:1000});
    const rejection=assert.rejects(task,/closed/),child=await untilStarted(f);
    child.kill=()=>{};
    f.manager.close();
    await rejection;
    assert.equal(f.manager.claudeAuthWait,null);assert.equal(f.observe().released,1);assert.equal(f.manager.quickRequests.size,0);
    child.finish();await new Promise(resolve=>setImmediate(resolve));
  }finally{await f.cleanup();}
});

test('queued successful close after shutdown cannot resolve an active quick request',async()=>{
  const f=await quickFixture({...canonical,scenario:'timeout'});
  try{
    const task=f.manager.oneShot('claude','Synthetic pending request',{timeout:1000});
    const outcome=task.then(text=>({text}),error=>({error:error.message})),child=await untilStarted(f);
    child.kill=()=>{child.stdout.write(canonical.wire);child.finish();};
    f.manager.close();assert.deepEqual(await outcome,{error:'Provider manager is closed.'});
    assert.equal(f.observe().released,1);assert.equal(f.manager.quickRequests.size,0);assert.equal(f.events.length,0);
  }finally{await f.cleanup();}
});

test('stderr errors are routed by the existing production pipe watcher before and after settlement',async()=>{
  const f=await quickFixture({...canonical,scenario:'stderr-error'});
  try{
    assert.equal((await f.run()).resolution,'rejected');
    const child=f.children[0];
    assert.doesNotThrow(()=>child.stderr.emit('error',Error('Synthetic late stderr failure')));
    assert.doesNotThrow(()=>child.stdout.emit('error',Error('Synthetic late stdout failure')));
    assert.equal(f.observe().released,1);assert.equal(f.manager.quickRequests.size,0);
  }finally{await f.cleanup();}
});

test('a normally completed quick request unregisters its shutdown callback',async()=>{
  const f=await quickFixture(canonical);
  try{
    assert.equal((await f.run()).text,canonical.text);assert.equal(f.manager.quickRequests.size,0);
    f.manager.close();assert.equal(f.observe().released,1);
    assert.doesNotThrow(()=>f.children[0].emit('error',Error('Synthetic late child failure')));
  }finally{await f.cleanup();}
});
