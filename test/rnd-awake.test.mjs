import test from 'node:test';
import assert from 'node:assert/strict';
import {RndAwake} from '../desktop/rnd-awake.mjs';
test('overnight keeps the host awake until pause or expiry and releases only its own blocker',()=>{
  let now=1000,next=1;const held=new Map([[0,'other feature']]),blocker={start:type=>{held.set(next,type);return next++;},isStarted:id=>held.has(id),stop:id=>held.delete(id)};
  const wake=new RndAwake({blocker,now:()=>now});
  const p={enabled:true,overnight:{until:new Date(2000).toISOString()}};
  assert.equal(wake.sync({programs:[p]}).active,true);assert.equal(held.get(1),'prevent-app-suspension');
  wake.sync({programs:[p]});assert.equal(held.size,2);
  now=2000;assert.equal(wake.sync({programs:[p]}).active,false);assert.equal(held.has(0),true);
  now=1000;wake.sync({programs:[p]});p.enabled=false;wake.sync({programs:[p]});assert.equal(held.size,1);
  p.enabled=true;wake.sync({programs:[p]});wake.close();assert.equal(held.size,1);
});
