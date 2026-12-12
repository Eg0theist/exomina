import test from 'node:test';
import assert from 'node:assert/strict';
import { backupState } from '../desktop/library-backup.mjs';
import { councilTask, councilContext } from '../desktop/council.mjs';

test('transfer preserves chosen model defaults while leaving local permissions behind', () => {
  const choices = {model:'example', effort:'high', speed:'fast'};
  const {settings} = backupState({settings:{...choices,permissionMode:'full',browserEnabled:true,managedRuntimes:{local:true}}});
  for (const [key,value] of Object.entries(choices)) assert.equal(settings[key],value);
  assert.equal(settings.permissionMode,'ask');
  assert.equal(settings.browserEnabled,false);
  assert.equal(settings.managedRuntimes,undefined);
  assert.equal(backupState({settings:{model:'bad\nname'}}).settings.model,undefined);
});

test('council requests independent checks and retains consequential dissent', () => {
  assert.match(councilTask('decide'),/strongest alternative/);
  const review = councilContext([{name:'Reviewer', text:'Check the dataset.', answer:'Check the dataset.'}]);
  assert.match(review,/minority warning/);
  assert.match(review,/next concrete check/);
});
