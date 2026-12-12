import test from 'node:test';
import assert from 'node:assert/strict';
import {TitleService,heuristicTitle,cleanTitle} from '../desktop/chat-titles.mjs';
import {QUICK_CASES} from './support/claude-quick-cases.mjs';
import {quickFixture} from './support/claude-quick-fixture.mjs';
const ids=['canonical','failed-subtype','nonzero','wrong-type','malformed-error-flag','declared-error','null','empty'];
for(const id of ids)test(`real Claude quick consumer uses exact output or existing title fallback: ${id}`,async()=>{
  const card=QUICK_CASES.find(c=>c.id===id),f=await quickFixture(card);
  try{
    const service=new TitleService({getProviders:()=>f.manager,getConnections:()=>[{id:'claude',connected:true}],timeout:1000});
    const chat={id:'synthetic-chat',provider:'claude',messages:[{role:'user',content:'Compare synthetic parser results'}]};
    const observed=await service.generate(chat);
    const title=card.reject||!card.text?null:cleanTitle(card.text);
    assert.deepEqual(observed,title?{title,source:'model'}:{title:heuristicTitle(chat.messages[0].content),source:'heuristic'});
    assert.equal(f.calls.length,1);assert.equal(f.events.length,0);
    assert.equal(f.observe().escaped,null);assert.equal(f.observe().acquired,f.observe().released);
    assert.equal(f.manager.claudeAuthWait,null);assert.equal(service.pending.size,0);
  }finally{await f.cleanup();}
});
for(const id of ['canonical','failed-subtype','nonzero'])test(`real Claude quick consumer keeps askAny failure empty without another account: ${id}`,async()=>{
  const card=QUICK_CASES.find(c=>c.id===id),f=await quickFixture(card);
  try{
    const service=new TitleService({getProviders:()=>f.manager,getConnections:()=>[{id:'claude',connected:true}],timeout:1000});
    assert.equal(await service.askAny('Synthetic metadata request',{preferred:'claude'}),card.reject?'':card.text);
    assert.equal(f.calls.length,1);assert.equal(f.events.length,0);
  }finally{await f.cleanup();}
});
