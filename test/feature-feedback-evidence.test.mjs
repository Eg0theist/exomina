import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFeedbackViewport,checkFeedbackKeyboard} from '../scripts/qa-feature-action-feedback.mjs';

const viewport=()=>({requested:[900,650],applied:[901,651],observed:[901,651],zoomFactor:1});
test('feedback viewport accepts observed native rounding on each axis',()=>assert.equal(checkFeedbackViewport(viewport()),true));
for(const [name,change] of [
 ['stale width',v=>{v.observed[0]=1101;}],
 ['stale height',v=>{v.observed[1]=761;}],
 ['different applied width',v=>{v.applied[0]=1100;v.observed[0]=1100;}],
 ['different applied height',v=>{v.applied[1]=760;v.observed[1]=760;}],
 ['missing width',v=>{v.observed=[651];}],
 ['non-finite size',v=>{v.observed[0]=NaN;}],
 ['different zoom',v=>{v.zoomFactor=1.25;}]
])test('feedback viewport rejects '+name,()=>{const v=viewport();change(v);assert.throws(()=>checkFeedbackViewport(v));});

const keyboard=()=>{
 const before={clientHeight:181,scrollHeight:637,scrollTop:0,bottomGap:456,viewport:[901,651],focused:true};
 return {before,captureOnly:{paints:3,elapsedMs:220,after:{...before,viewport:[...before.viewport]}},after:{...before,viewport:[...before.viewport],scrollTop:456,bottomGap:0},
 keys:[{key:'End',trusted:true,targetIsPanel:true,focused:true,beforeTop:0,prevented:false,propagationObserved:true}]};
};
test('feedback keyboard requires one native End and stable overflow reaching bottom',()=>assert.equal(checkFeedbackKeyboard(keyboard()),true));
test('feedback keyboard accepts the observed fractional bottom offset with a flush content edge',()=>{const v=keyboard();v.after.scrollTop=454.8571472167969;assert.equal(checkFeedbackKeyboard(v),true);});
for(const [name,change] of [
 ['unfinished content edge',v=>{v.after.bottomGap=12;}],
 ['invalid content edge',v=>{v.after.bottomGap=NaN;}],
 ['capture-only scrolling',v=>{v.captureOnly.after.scrollTop=456;}],
 ['no capture-only control',v=>{v.captureOnly.paints=0;}],
 ['missing key',v=>{v.keys=[];}],
 ['duplicate key',v=>{v.keys.push({...v.keys[0]});}],
 ['wrong key',v=>{v.keys[0].key='Home';}],
 ['untrusted key',v=>{v.keys[0].trusted=false;}],
 ['wrong key target',v=>{v.keys[0].targetIsPanel=false;}],
 ['wrong focus at delivery',v=>{v.keys[0].focused=false;}],
 ['cancelled default action',v=>{v.keys[0].prevented=true;}],
 ['unobserved propagation',v=>{v.keys[0].propagationObserved=false;}],
 ['not starting at top',v=>{v.before.scrollTop=100;}],
 ['no scrolling',v=>{v.after.scrollTop=0;}],
 ['partial scrolling',v=>{v.after.scrollTop=10.857;}],
 ['shrunk content',v=>{v.after.scrollHeight=200;v.after.scrollTop=19;}],
 ['no overflow',v=>{v.before.scrollHeight=181;}],
 ['changed viewport width',v=>{v.after.viewport=[1101,651];}],
 ['changed viewport height',v=>{v.after.viewport=[901,761];}],
 ['lost panel focus',v=>{v.after.focused=false;}]
])test('feedback keyboard evidence rejects '+name,()=>{const v=keyboard();change(v);assert.throws(()=>checkFeedbackKeyboard(v));});
