import test from 'node:test';
import assert from 'node:assert/strict';
import {parseComposerCommand,composerCommandMatches,goalPlanDraft} from '../desktop/composer-commands.mjs';
test('composer commands parse explicit local actions without executing work',()=>{
  assert.deepEqual(parseComposerCommand('/help'),{kind:'help'});
  assert.deepEqual(parseComposerCommand('/goal Fix the parser'),{kind:'goal',goal:'Fix the parser'});
  assert.deepEqual(parseComposerCommand('/loop 2h Check progress'),{kind:'loop',intervalMinutes:120,maxRuns:12,prompt:'Check progress'});
  assert.equal(parseComposerCommand('explain /goal please'),null);
  assert.equal(parseComposerCommand('/unknown task'),null);
  assert.throws(()=>parseComposerCommand('/loop 0m task'),/interval/);
  assert.throws(()=>parseComposerCommand('/loop 25h task'),/interval/);
  assert.throws(()=>parseComposerCommand('/loop 5s task'),/Use \/loop/);
  assert.throws(()=>parseComposerCommand('/tasks discard all'),/without extra/);
});
test('existing saved prompts take priority over built-in names',()=>{
  const prompts=[{shortcut:'goal',text:'Our existing prompt'}];
  assert.equal(parseComposerCommand('/goal test',prompts),null);
  assert.deepEqual(composerCommandMatches('/go',prompts),[]);
  assert.equal(composerCommandMatches('/lo',prompts)[0].name,'loop');
  assert.deepEqual(composerCommandMatches('/loop 30m',prompts),[]);
});
test('goal draft uses selected project, bounded requests and dependent verification',()=>{
  const draft=goalPlanDraft('Implement and verify export','claude','project');
  assert.equal(draft.projectId,'project');assert.equal(draft.maxRequests,8);
  assert.equal(draft.steps[1].after,'previous');assert.equal(draft.steps[0].provider,'claude');
  assert.equal(draft.goal,'Implement and verify export');
});
