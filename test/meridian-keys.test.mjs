import test from 'node:test';
import assert from 'node:assert/strict';
import {createKeyPresses,showsKeystrokes,RELEASE_ONLY_KEYS} from '../src/meridian-keys.js';

const field=(tagName,attrs={},extra={})=>({tagName,getAttribute:name=>attrs[name]??null,...extra});

test('keystrokes show for the message box or no field, never for other fields',()=>{
  assert.equal(showsKeystrokes(field('TEXTAREA',{'aria-label':'Message'})),true);
  assert.equal(showsKeystrokes(null),true,'nothing focused');
  assert.equal(showsKeystrokes(field('BODY')),true);
  assert.equal(showsKeystrokes(field('BUTTON')),true,'shortcuts on a button are not private');
  for(const el of [field('INPUT',{type:'password'}),field('INPUT',{type:'text'}),field('TEXTAREA',{'aria-label':'Notes'}),
    field('TEXTAREA'),field('SELECT'),field('DIV',{},{isContentEditable:true})])
    assert.equal(showsKeystrokes(el),false,el.tagName);
});

function tracker(options={}){
  const log=[],timers=[];
  const presses=createKeyPresses({onChange:(code,on)=>log.push((on?'+':'-')+code),setTimer:(fn,ms)=>timers.push({fn,ms}),...options});
  return {presses,log,timers};
}

test('a held key goes down once, ignores repeats and comes up on release',()=>{
  const {presses,log}=tracker();
  presses.keydown({code:'KeyH',timeStamp:10});
  presses.keydown({code:'KeyH',timeStamp:40,repeat:true});
  presses.keydown({code:'ShiftLeft',timeStamp:50});
  assert.equal(presses.size,2);
  presses.keyup({code:'KeyH',timeStamp:90});
  presses.keyup({code:'ShiftLeft',timeStamp:95});
  assert.deepEqual(log,['+KeyH','+ShiftLeft','-KeyH','-ShiftLeft']);
  presses.keyup({code:'KeyH',timeStamp:99});
  assert.deepEqual(log.length,4,'a stray release changes nothing');
});

test('AltGr never shows the Control key Windows adds to it; a real Control stays',()=>{
  const {presses,log}=tracker();
  presses.keydown({code:'ControlLeft',timeStamp:100});
  presses.keydown({code:'AltRight',timeStamp:100.4});
  presses.keyup({code:'ControlLeft',timeStamp:180});
  presses.keyup({code:'AltRight',timeStamp:181});
  assert.deepEqual(log,['+ControlLeft','-ControlLeft','+AltRight','-AltRight']);
  assert.equal(presses.size,0);
  const real=tracker();
  real.presses.keydown({code:'ControlLeft',timeStamp:0});
  real.presses.keydown({code:'AltRight',timeStamp:400});
  assert.equal(real.presses.isDown('ControlLeft'),true,'Control held well before Alt Gr is a real Control');
  assert.equal(real.presses.isDown('AltRight'),true);
});

test('Print Screen, which arrives only on release, flashes briefly; other unpaired releases do not',()=>{
  assert.ok(RELEASE_ONLY_KEYS.has('PrintScreen'));
  const {presses,log,timers}=tracker({flashMs:140});
  presses.keyup({code:'PrintScreen',timeStamp:5});
  assert.deepEqual(log,['+PrintScreen']);
  assert.equal(timers.length,1);assert.equal(timers[0].ms,140);
  timers[0].fn();
  assert.deepEqual(log,['+PrintScreen','-PrintScreen']);
  presses.keyup({code:'KeyQ',timeStamp:9});
  assert.equal(log.length,2);
});

test('keys typed where they must not show never light, and a hidden Print Screen does not flash',()=>{
  const {presses,log,timers}=tracker();
  presses.keydown({code:'KeyP',timeStamp:1},false);
  presses.keyup({code:'KeyP',timeStamp:2},false);
  presses.keyup({code:'PrintScreen',timeStamp:3},false);
  assert.deepEqual(log,[]);assert.equal(timers.length,0);
  presses.keydown({code:'KeyA',timeStamp:4},true);
  presses.keyup({code:'KeyA',timeStamp:5},false);
  assert.deepEqual(log,['+KeyA','-KeyA'],'a key shown going down always comes back up');
});

test('leaving the window releases every key, and bad events are ignored',()=>{
  const {presses,log}=tracker();
  for(const code of ['KeyW','KeyA','ShiftLeft'])presses.keydown({code,timeStamp:1});
  presses.releaseAll();
  assert.equal(presses.size,0);
  assert.deepEqual(log.slice(3).sort(),['-KeyA','-KeyW','-ShiftLeft']);
  for(const bad of [null,{},{code:''},{code:7}])assert.doesNotThrow(()=>{presses.keydown(bad);presses.keyup(bad);});
  assert.equal(log.length,6);
  const quiet=createKeyPresses({onChange:()=>{throw Error('render failed');}});
  assert.doesNotThrow(()=>quiet.keydown({code:'KeyZ',timeStamp:1}),'a failing view never breaks typing');
});
