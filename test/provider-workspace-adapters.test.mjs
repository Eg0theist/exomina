import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {providerFixture} from './support/provider-workspace-fixture.mjs';
import {GrokProvider} from '../desktop/provider-grok.mjs';
import {AntigravityProvider} from '../desktop/provider-antigravity.mjs';
import {MuseProvider} from '../desktop/provider-muse.mjs';
import {ApiAgent} from '../desktop/api-agent.mjs';
import {acquireAntigravityTurn} from '../desktop/antigravity-profile.mjs';

const changed=error=>error.code==='runWorkspaceChanged';
for(const stage of ['initialization','session'])test(`Grok blocks ${stage} substitution before the next project-bearing handoff`,async t=>{
 const f=await providerFixture(t),adapter=new GrokProvider(f.manager),requests=[];let closed=false;
 adapter.runtimeCwd=path.join(f.dataDir,'inert-grok');
 adapter.rpc=async()=>{
  if(stage==='initialization')await f.redirect();
  return {initialized:{authMethods:[{id:'grok.com'}],_meta:{defaultAuthMethodId:'grok.com',modelState:{currentModelId:'grok-4.6',availableModels:[{modelId:'grok-4.6',name:'Synthetic Grok'}]}}},rpc:{request:async(method,params)=>{requests.push({method,params});if(method==='session/new'){await f.redirect();return {sessionId:'synthetic-grok'};}return {stopReason:'end_turn'};},notify(){},close(){closed=true;}}};
 };
 f.manager.adapters.set('grok',adapter);
 await assert.rejects(f.manager.run(f.request('grok')),changed);
 assert.equal(requests.some(row=>row.method==='session/prompt'),false);
 assert.equal(requests.length,stage==='initialization'?0:1);assert.equal(closed,true);
 if(requests.length){assert.equal(requests[0].params.cwd,adapter.runtimeCwd);assert.ok(requests[0].params._meta.rules.includes(f.first));}
});
test('Antigravity rechecks after environment preparation and releases its inert project lease',async t=>{
 const f=await providerFixture(t),adapter=new AntigravityProvider(f.manager,{executablePath:process.execPath});
 adapter.environment=async()=>{await f.redirect();return {};};f.manager.adapters.set('antigravity',adapter);
 await assert.rejects(f.manager.run(f.request('antigravity')),changed);assert.equal(f.calls.length,0);
 const lease=await acquireAntigravityTurn(f.dataDir,{}, {idleOnly:true});await lease.close();
});
test('Muse rechecks after executable/profile preparation before starting MSP',async t=>{
 const f=await providerFixture(t),spawns=[],adapter=new MuseProvider(f.manager,{spawnMsp:options=>{spawns.push(options);throw Error('Unexpected MSP launch');}});
 adapter.savedLogin=async()=>true;adapter.executable=async()=>{await f.redirect();return process.execPath;};f.manager.adapters.set('muse-code',adapter);
 await assert.rejects(f.manager.run(f.request('muse-code',{noTools:false})),changed);assert.equal(spawns.length,0);
});
for(const stage of ['session','turn'])test(`Muse rejects substitution before ${stage} dispatch and closes its synthetic client`,async t=>{
 const f=await providerFixture(t),adapter=new MuseProvider(f.manager),requests=[];let closed=0;
 f.manager.getPermissionMode=()=> 'read-only';adapter.savedLogin=async()=>true;adapter.readClientUsage=async()=>{};
 const connection={onNotification(){return ()=>{};},mintCommandId:()=> 'synthetic-muse',command:async(method,params)=>{requests.push({method,params});if(method==='session/start')await f.redirect();return {};}};
 adapter.open=async()=>{if(stage==='session')await f.redirect();return {host:{initializeResult:{grantedCapabilities:[]},connection},close:async()=>{closed++;}};};
 f.manager.adapters.set('muse-code',adapter);
 await assert.rejects(f.manager.run(f.request('muse-code',{noTools:false})),changed);
 assert.equal(requests.length,stage==='session'?0:1);assert.equal(closed,1);
 if(requests.length){assert.equal(requests[0].method,'session/start');assert.equal(requests[0].params.workspaceRoot,f.first);}
});
const connection={protocol:'openai',baseUrl:'http://localhost:12345',model:'synthetic'};
const response=message=>new Response(JSON.stringify({choices:[{message,finish_reason:'stop'}]}),{headers:{'content-type':'application/json'}});
for(const stage of ['connection','meter'])test(`API prevents prepared-project substitution during ${stage} lookup from reaching fetch`,async t=>{
 const f=await providerFixture(t);let fetches=0;
 const api=new ApiAgent({getWorkspaceBinding:options=>options.workspaceBinding||f.capture(),getConnection:async()=>{if(stage==='connection')await f.redirect();return connection;},getTools:()=>[],meter:stage==='meter'?{reserveTokens:f.redirect}:null,fetchImpl:async()=>{fetches++;return response({content:'Synthetic'});}});t.after(()=>api.close());
 await assert.rejects(api.run(f.request('synthetic-api')),changed);assert.equal(fetches,0);assert.equal(api.active.size,0);
});
test('API refuses a changed project before executing returned file tool calls',async t=>{
 const f=await providerFixture(t);let fetches=0,tools=0;
 const api=new ApiAgent({getWorkspaceBinding:()=>f.capture(),getConnection:()=>connection,getTools:()=>[{name:'workspace_read',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}}],callTool:async()=>{tools++;return {content:[]};},fetchImpl:async()=>{fetches++;await f.redirect();return response({tool_calls:[{id:'read',type:'function',function:{name:'workspace_read',arguments:'{"path":"synthetic.txt"}'}}]});}});t.after(()=>api.close());
 await assert.rejects(api.run(f.request('synthetic-api')),changed);assert.equal(fetches,1);assert.equal(tools,0);
});
