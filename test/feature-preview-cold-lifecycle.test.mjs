import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PreviewColdLifecycle} from '../scripts/qa-feature-preview-cold-lifecycle.mjs';

// These adapters start no process and perform no filesystem operation.
function adapter({processThrows=false,closeThrows=false,drainThrows=false}={}){
 const child=new EventEmitter();Object.assign(child,{pid:123,exitCode:null,signalCode:null});
 let evaluations=0,closes=0;
 const app={process(){if(processThrows)throw Error('Synthetic process bookkeeping failure');return child;},
  async evaluate(){evaluations++;if(evaluations===1&&!processThrows)return 456;if(drainThrows)throw Error('Synthetic drain failure');},
  async close(){closes++;if(closeThrows)throw Error('Synthetic close failure');child.emit('exit',0,null);}};
 return {app,child,get closes(){return closes;}};
}
test('launch rejection is recorded even after an earlier successful close',async()=>{
 const lifecycle=new PreviewColdLifecycle({writerGone:async()=>{}}),first=adapter();
 await lifecycle.open(async()=>first.app,{number:1});await lifecycle.close();assert.equal(lifecycle.safeToRemove,true);
 await assert.rejects(lifecycle.open(async()=>{throw Error('Synthetic launch rejection');},{number:2}),/launch rejection/);
 assert.equal(lifecycle.receipts.length,2);assert.equal(lifecycle.receipts[1].launchRejected,true);assert.equal(lifecycle.safeToRemove,false);
});
test('post-launch bookkeeping failure retains the exact returned handle',async()=>{
 const lifecycle=new PreviewColdLifecycle({writerGone:async()=>{}}),fake=adapter({processThrows:true});
 await assert.rejects(lifecycle.open(async()=>fake.app,{number:1}),/bookkeeping/);
 assert.equal(lifecycle.current.app,fake.app);assert.equal(lifecycle.receipts[0].handleOwned,true);assert.equal(lifecycle.safeToRemove,false);
 await assert.rejects(lifecycle.close(),/exit observation unavailable/);
 assert.equal(fake.closes,1);assert.equal(lifecycle.current.app,fake.app);assert.equal(lifecycle.safeToRemove,false);
});
test('failed close retains ownership and cannot silently retry or authorize removal',async()=>{
 const lifecycle=new PreviewColdLifecycle({writerGone:async()=>{},timeoutMs:5}),fake=adapter({closeThrows:true});
 await lifecycle.open(async()=>fake.app,{number:1});
 await assert.rejects(lifecycle.close(),/Synthetic close failure/);
 assert.equal(lifecycle.current.app,fake.app);assert.equal(lifecycle.safeToRemove,false);
 await assert.rejects(lifecycle.close(),/without retry/);assert.equal(fake.closes,1);
 await assert.rejects(lifecycle.open(async()=>adapter().app,{number:2}),/remains unresolved/);
});
test('failed drain retains scratch even when the owned process exits',async()=>{
 const lifecycle=new PreviewColdLifecycle({writerGone:async()=>{}}),fake=adapter({drainThrows:true});
 await lifecycle.open(async()=>fake.app,{number:1});await assert.rejects(lifecycle.close(),/drain failure/);
 assert.equal(lifecycle.receipts[0].launcherExitObserved,true);assert.equal(lifecycle.receipts[0].writerAbsent,true);
 assert.equal(lifecycle.safeToRemove,false);assert.equal(lifecycle.current.app,fake.app);
});
test('only a drained and exited owned writer authorizes fixture removal',async()=>{
 const lifecycle=new PreviewColdLifecycle({writerGone:async pid=>assert.equal(pid,456)}),fake=adapter();
 await lifecycle.open(async()=>fake.app,{number:1});await lifecycle.close();
 assert.equal(lifecycle.current,null);assert.equal(lifecycle.safeToRemove,true);
 assert.equal(lifecycle.receipts[0].closed,true);assert.equal(fake.closes,1);
});
