import test from 'node:test';
import assert from 'node:assert/strict';
import {claudeModelIdentity,claudePickerModels,needsFableUpgradeProbe,withoutSupersededFable} from '../desktop/claude-models.mjs';

test('Fable release probing is limited to known old identities on a supported runtime', () => {
  const pinned = [{id:'claude-fable-5-1[1m]',resolvedModel:'claude-fable-5-1'}];
  assert.equal(needsFableUpgradeProbe(pinned,'2.1.321'),true);
  assert.equal(needsFableUpgradeProbe(pinned,'2.1.320'),false);
  assert.equal(needsFableUpgradeProbe(pinned,''),false);
  assert.equal(needsFableUpgradeProbe([{id:'opus'}],'2.1.321'),false);
  assert.equal(needsFableUpgradeProbe([{id:'fable',resolvedModel:'claude-fable-5-2'}],'2.1.321'),false);
  assert.equal(needsFableUpgradeProbe([...pinned,{id:'fable',resolvedModel:'claude-fable-5-3'}],'2.1.400'),false);
  assert.equal(needsFableUpgradeProbe([{id:'fable',resolvedModel:'custom-deployment'}],'2.1.321'),false);
});

test('Claude picker puts the newest Fable above Opus without changing defaults or pinned choices', () => {
  const models = [{id:'default',isDefault:true},{id:'opus'},{id:'claude-fable-5-1[1m]',resolvedModel:'claude-fable-5-1'},
    {id:'sonnet'},{id:'fable',resolvedModel:'claude-fable-5-2',requiresExplicitSelection:true},{id:'haiku'}];
  const ordered = claudePickerModels(models);
  assert.deepEqual(ordered.map(model=>model.id),['default','fable','claude-fable-5-1[1m]','opus','sonnet','haiku']);
  assert.equal(ordered[0],models[0]);
  assert.equal(ordered[1],models[4]);
  assert.equal(ordered[1].isDefault,undefined);
  assert.equal(ordered[1].requiresExplicitSelection,true);
  assert.equal(models[1].id,'opus','sorting must not mutate the catalogue');
  assert.deepEqual(claudePickerModels([{id:'sonnet'}]),[{id:'sonnet'}]);
});

test('older Fable rows are hidden only when a newer Fable is present', () => {
  const old = {id:'claude-fable-5-1[1m]',resolvedModel:'claude-fable-5-1'}, latest = {id:'claude-fable-5-2',resolvedModel:'claude-fable-5-2'};
  const alias = {id:'fable',resolvedModel:'claude-fable-5-2'}, custom = {id:'fable-custom',resolvedModel:'vendor/fable'};
  assert.deepEqual(withoutSupersededFable([{id:'opus'},old,{id:'sonnet'},latest]).map(m=>m.id),['opus','sonnet','claude-fable-5-2']);
  assert.deepEqual(withoutSupersededFable([{id:'opus'},old]).map(m=>m.id),['opus','claude-fable-5-1[1m]'],'only Fable available stays');
  assert.deepEqual(withoutSupersededFable([alias,latest,old]).map(m=>m.id),['fable','claude-fable-5-2'],'equal versions both stay');
  assert.deepEqual(withoutSupersededFable([custom,latest,old]).map(m=>m.id),['fable-custom','claude-fable-5-2'],'unparseable identities are untouched');
  assert.deepEqual(withoutSupersededFable([{id:'claude-fable-5'},{id:'claude-fable-5-2'}]).map(m=>m.id),['claude-fable-5-2']);
  assert.deepEqual(withoutSupersededFable([]),[]);
});

test('Claude aliases show the actual resolved model, including the provider default', () => {
  for (const [family,version] of [['fable','5-2'],['opus','5-5'],['sonnet','5-5'],['haiku','5-5']]) {
    const name=family[0].toUpperCase()+family.slice(1),resolvedModel=`claude-${family}-${version}`;
    assert.deepEqual(claudeModelIdentity({value:family,displayName:name,resolvedModel}),{label:`${name} ${version.replace('-','.')}`,resolvedModel,resolvedLabel:`${name} ${version.replace('-','.')}`});
  }
  assert.equal(claudeModelIdentity({value:'default',displayName:'Default (recommended)',resolvedModel:'claude-opus-5-5'}).label,'Default (Opus 5.5)');
});

test('Claude labels distinguish pinned old versions and prefer resolution over stale display text', () => {
  assert.equal(claudeModelIdentity({value:'claude-fable-5-1[1m]',displayName:'Fable'}).label,'Fable 5.1 (1M)');
  assert.equal(claudeModelIdentity({value:'claude-haiku-4-5-20251001',displayName:'Haiku'}).label,'Haiku 4.5');
  assert.equal(claudeModelIdentity({value:'fable',displayName:'Fable 5.1',description:'Fable 5.1 · Prior version',resolvedModel:'claude-fable-5-2'}).label,'Fable 5.2');
});

test('older metadata uses its own version description without guessing from a fixed catalogue', () => {
  assert.equal(claudeModelIdentity({value:'sonnet',displayName:'Sonnet',description:'Sonnet 4.6 · Coding · $3/$15 per Mtok'}).label,'Sonnet 4.6');
  assert.equal(claudeModelIdentity({value:'default',displayName:'Default',description:'Use the default model (currently Sonnet 4.6) · $3/$15 per Mtok'}).label,'Default (Sonnet 4.6)');
  assert.deepEqual(claudeModelIdentity({value:'fable',displayName:'Fable',description:'Most capable'}),{label:'Fable'});
  assert.equal(claudeModelIdentity({value:'fable',displayName:'Fable',resolvedModel:'vendor/custom-version',description:'Fable 5.2 · Coding'}).label,'vendor/custom-version');
});
