import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {prepareAppOperation} from '../desktop/app-control-contract.mjs';
import {MuseProvider} from '../desktop/provider-muse.mjs';
import {rndSelfChange} from '../desktop/rnd-adoption.mjs';
import {rndProviderSelection,rndSavePayload} from '../src/rnd-form.js';

const endpoint = {id:'custom-api',connected:true,supportsTools:true,rndConnectionId:'a'.repeat(64),baseUrl:'https://test.invalid/v1',model:'test-v2'};
const brief = {name:'synthetic',objective:'exercise only',sourceFolder:path.resolve('fixture'),provider:endpoint.id};

test('app control binds a paused brief to exactly the reviewed hosted model and endpoint',()=>{
  const plan = (input,connection=endpoint)=>prepareAppOperation('rnd.save',input,{}, {connections:[connection]});
  assert.throws(()=>plan(brief),/Confirm hosted/);
  assert.throws(()=>plan({...brief,allowPaidApi:true,connectionId:'c'.repeat(64)}),/connectionId|unknown|unexpected|unsupported/i);
  const review = plan({...brief,allowPaidApi:true});
  assert.equal(review.after.endpoint,endpoint.baseUrl);
  assert.equal(review.after.model,endpoint.model);
  assert.equal(review.after.enabled,false);
  assert.equal(review.payload.connectionId,endpoint.rndConnectionId);
  assert.equal(review.payload.maxCyclesPerDay,1);
  assert.equal(review.after.hosted,true);
  const state={rndPrograms:[{...review.payload,id:'one',enabled:false}]};
  const action=(operation,connection=endpoint,fields={})=>prepareAppOperation(operation,{id:'one',...fields},state,{connections:[connection]});
  assert.equal(action('rnd.run').before.endpoint,endpoint.baseUrl);
  const night=action('rnd.overnight');
  assert.equal(night.after.dailyStepLimit,1);
  assert.equal(night.after.endsNoLaterThanFirstCurrentAllowanceReset,false);
  assert.throws(()=>action('rnd.run',{...endpoint,rndConnectionId:'b'.repeat(64)}),/changed/);
  assert.doesNotThrow(()=>action('rnd.toggle',null,{enabled:false}));
});

test('changing provider removes previous cost consent, endpoint details and hidden reserve values',()=>{
  const first={...brief,reservePercent:55,...rndProviderSelection(endpoint.id,endpoint),allowPaidApi:true};
  const approved=rndSavePayload(first);
  assert.equal(approved.allowPaidApi,true);
  assert.equal(approved.reservePercent,undefined);
  assert.equal(approved.apiEndpoint,undefined);
  const second=rndSavePayload({...first,...rndProviderSelection('custom-api',{...endpoint,model:'other'})});
  assert.equal(second.allowPaidApi,undefined);
  const native=rndSavePayload({...first,...rndProviderSelection('codex',{},'auto')});
  assert.equal(native.connectionId,undefined);
  assert.equal(native.allowPaidApi,undefined);
  assert.equal(native.reservePercent,55);
});

test('Muse live usage probes close without inference and refuse cached-only readings',async()=>{
  const muse=new MuseProvider({});
  muse.savedLogin=async()=>true;
  let closed=0,opens=0;
  muse.cachedUsage=async()=>({observedAtMs:1});
  muse.open=async options=>{
    assert.equal(options.readOnly,true);
    opens++;
    const probe={close:async()=>{closed++;muse.clients.delete(probe);}};
    muse.clients.add(probe);return probe;
  };
  muse.readClientUsage=async()=>{throw Error('offline');};
  assert.equal((await muse.usage({publish:false})).fromCache,true);
  assert.equal(opens,0);
  await assert.rejects(muse.usage({publish:false,live:true}),/Fresh Muse/);
  muse.readClientUsage=async()=>({observedAtMs:1});
  assert.equal((await muse.usage({publish:false,live:true})).fromCache,false);
  assert.equal(closed,2);
  assert.equal(muse.clients.size,0);
});

test('host-only Muse keeps native discovery out of the candidate and refuses native approval',async()=>{
  const muse=new MuseProvider({approveDetailed:()=>assert.fail('native approval reached the owner')});
  const candidate=process.cwd();
  muse.runSession=async(options,state)=>{
    assert.notEqual(options.workspace,candidate);
    assert.ok(existsSync(options.workspace));
    const reply=await muse.approval({availableChoices:[{decision:'denied',scope:'once',choiceId:'deny'}]},state,options.workspace);
    assert.equal(reply.choiceId,'deny');
    return options.workspace;
  };
  const path=await muse.run({hostToolsOnly:true,workspace:candidate},{});
  assert.ok(!existsSync(path));
});

test('new R&D admission controls are flagged for owner review',async()=>{
  for(const name of ['desktop/rnd-provider.mjs','src/rnd-form.js','desktop/api-agent.mjs','desktop/api-connections.mjs','desktop/provider-muse.mjs','desktop/provider-grok.mjs','desktop/provider-antigravity.mjs']){
    assert.ok(await rndSelfChange(name),name);
  }
});
