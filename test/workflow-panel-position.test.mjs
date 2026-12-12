import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_PANELS,
  createWorkflowLayout,
  createWorkflowPreset,
  floatWorkflowPanel,
  getWorkflowPanelPosition,
  setWorkflowPanelPosition,
} from '../src/workflow-layout.js';

test('a position dropdown enables only the selected panel from the default layout',()=>{
  const defaults=createWorkflowLayout();
  for(const panel of WORKFLOW_PANELS){
    assert.equal(getWorkflowPanelPosition(defaults,panel),'hidden');
    for(const position of ['right','bottom']){
      const other=position==='right'?'bottom':'right';
      const next=setWorkflowPanelPosition(defaults,panel,position);
      assert.equal(next.enabled,true);
      assert.deepEqual(next.groups[position],{panels:[panel],active:panel});
      assert.deepEqual(next.groups[other],{panels:[],active:null});
      assert.deepEqual(next.floating,[]);
      for(const entry of WORKFLOW_PANELS){
        assert.equal(getWorkflowPanelPosition(next,entry),entry===panel?position:'hidden');
      }
    }
  }
  assert.deepEqual(defaults,createWorkflowLayout());
});

test('Chat only hides every workspace panel and can add one panel back',()=>{
  const chatOnly=createWorkflowPreset('chat-only');
  assert.equal(chatOnly.enabled,true);
  assert.deepEqual(chatOnly.floating,[]);
  for(const panel of WORKFLOW_PANELS){
    assert.equal(getWorkflowPanelPosition(chatOnly,panel),'hidden');
  }
  const expanded=setWorkflowPanelPosition(chatOnly,'notes','bottom');
  assert.deepEqual(expanded.groups.right,{panels:[],active:null});
  assert.deepEqual(expanded.groups.bottom,{panels:['notes'],active:'notes'});
  assert.deepEqual(setWorkflowPanelPosition(expanded,'notes','hidden'),chatOnly);
});

test('a detached panel can dock or hide without changing unrelated tabs',()=>{
  const detached=floatWorkflowPanel(createWorkflowPreset('coding'),'notes',
    {x:100,y:100,width:760,height:640});
  assert.equal(getWorkflowPanelPosition(detached,'notes'),'floating');
  const docked=setWorkflowPanelPosition(detached,'notes','bottom');
  assert.equal(getWorkflowPanelPosition(docked,'notes'),'bottom');
  assert.deepEqual(docked.floating,[]);
  assert.deepEqual(docked.groups.right,detached.groups.right);
  assert.deepEqual(docked.groups.bottom,{panels:['terminal','notes'],active:'notes'});
  const hidden=setWorkflowPanelPosition(detached,'notes','hidden');
  assert.equal(getWorkflowPanelPosition(hidden,'notes'),'hidden');
  assert.deepEqual(hidden.floating,[]);
  assert.deepEqual(hidden.groups,detached.groups);
});
