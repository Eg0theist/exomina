import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {FeaturePackages,validateFeatureManifest,featureKind,permissionLines,widenedPermissions} from '../desktop/feature-packages.mjs';
import {encodePortable,decodePortable,PORTABLE_LIMIT} from '../desktop/feature-portable.mjs';
import {assertFixtureRemovalWaits} from './support/fixture-write-observation.mjs';

const sha=text=>createHash('sha256').update(Buffer.from(text,'utf8')).digest('hex');
const base=(extra={})=>({id:'board',name:'Board',description:'A card board.',version:'1.0.0',apiVersion:2,app:{page:{file:'page.html',title:'Board'}},...extra});
const fullApp=()=>({page:{file:'page.html',title:'Board'},panel:{file:'panel.html',title:'Side'},script:'logic.js',tools:[{name:'add_card',description:'Add a card',inputSchema:{type:'object',properties:{}}}],automations:[{id:'digest',title:'Morning digest',daily:'08:00'},{id:'poll',title:'Poll',every:30}]});

// ---------- A. manifest ----------
test('apiVersion 1 static panel manifest still validates',()=>{
  const m=validateFeatureManifest({id:'old',name:'Old',description:'Old panel.',version:'1.0.0',apiVersion:1,panel:'panel.html'});
  assert.equal(m.apiVersion,1);assert.equal(m.panel,'panel.html');assert.equal(m.theme,undefined);assert.equal(m.app,undefined);
  assert.equal(featureKind(m),'static');
});
test('apiVersion 2 app manifest validates; hosts normalised; false permissions omitted',()=>{
  const m=validateFeatureManifest(base({app:fullApp(),permissions:{network:['API.Example.com','*.example.org'],ai:true,draft:true,notify:false,activity:false}}));
  assert.equal(m.apiVersion,2);
  assert.deepEqual(m.permissions,{network:['*.example.org','api.example.com'],ai:true,draft:true});
  assert.equal(m.app.tools[0].name,'add_card');assert.equal(m.app.automations.length,2);
  assert.deepEqual(m.app.automations[1],{id:'poll',title:'Poll',every:30});
});
test('invalid manifests are rejected',()=>{
  const bad=(value,pattern,label)=>assert.throws(()=>validateFeatureManifest(value),pattern||Error,label);
  bad(base({apiVersion:1}),/apiVersion 2/,'app with v1');
  bad(base({worker:'w.mjs',trust:'trusted-node'}),/not both/,'app with worker');
  bad({...base(),app:undefined,panel:'p.html',permissions:{ai:true}},/permissions/,'permissions without app');
  bad(base({app:{page:{file:'page.html',title:'B'},tools:[{name:'a',description:'d'}]}}),/app\.script/,'tools without script');
  const withTools=tools=>base({app:{script:'logic.js',tools}});
  const tool=(name,extra={})=>({name,description:'d',...extra});
  bad(withTools([tool('Add')]),/tool names/,'capital');
  bad(withTools([tool('a'.repeat(25))]),/tool names/,'too long');
  bad(withTools([tool('same'),tool('same')]),/unique/,'dup tools');
  bad(withTools([tool('a',{inputSchema:{type:'array'}})]),/inputSchema/,'schema type');
  const withAuto=item=>base({app:{script:'logic.js',automations:[{id:'x',title:'X',...item}]}});
  bad(withAuto({every:30,daily:'08:00'}),/either every/,'both');
  bad(withAuto({every:5}),/15 to 1440/,'every 5');
  bad(withAuto({daily:'24:00'}),/daily time/,'daily 24:00');
  for(const host of ['localhost','10.0.0.1','http://x.com','example.local'])bad(base({permissions:{network:[host]}}),null,'host '+host);
  bad(base({permissions:{bogus:true}}),/permissions may list/,'unknown permission');
  bad(base({app:{page:{file:'page.html',title:'B'},extra:1}}),/app may contain/,'unknown app key');
  bad(base({app:{page:{file:'__logic__.html',title:'B'}}}),/\.html file/,'reserved entry');
  bad(base({app:{page:{file:'dir\\page.html',title:'B'}}}),/\.html file/,'backslash entry');
});
test('featureKind classifies manifests',()=>{
  assert.equal(featureKind({worker:'w.mjs'}),'trusted');assert.equal(featureKind({app:{}}),'sandboxed');
  assert.equal(featureKind({theme:{}}),'theme');assert.equal(featureKind({panel:'p.html'}),'static');
});
test('permissionLines describes access',()=>{
  const plain=validateFeatureManifest(base());
  assert.ok(permissionLines(plain).includes('No internet access.'));
  const net=validateFeatureManifest(base({app:fullApp(),permissions:{network:['api.example.com','b.example.org'],ai:true}}));
  const lines=permissionLines(net);
  assert.ok(lines.includes('Internet: only api.example.com, b.example.org'));
  assert.ok(lines.some(line=>/daily limit/.test(line)));
  const worker=permissionLines({worker:'w.mjs',app:undefined});
  assert.equal(worker.length,1);assert.match(worker[0],/^Full access/);
});
test('widenedPermissions lists only newly granted access',()=>{
  const current=validateFeatureManifest(base({app:{script:'logic.js',tools:[{name:'one',description:'d'}],automations:[{id:'a',title:'A',every:30}]},permissions:{network:['a.example.com']}}));
  const next=validateFeatureManifest(base({app:{script:'logic.js',tools:[{name:'one',description:'d'},{name:'two',description:'d'}],automations:[{id:'a',title:'A',every:30},{id:'b',title:'B',every:60}]},permissions:{network:['a.example.com','b.example.com'],ai:true}}));
  const out=widenedPermissions(next,current).join('\n');
  assert.match(out,/b\.example\.com/);assert.doesNotMatch(out,/a\.example\.com/);assert.match(out,/AI/);assert.match(out,/two/);assert.match(out,/New automations: b/);
  assert.deepEqual(widenedPermissions(current,current),[]);
  assert.deepEqual(widenedPermissions(next,null),[]);
});

// ---------- B. portable codec ----------
const sample=[{name:'b.txt',text:'second é'},{name:'a.txt',text:'first'}];
test('encode/decode round trip with exact keys and no data',()=>{
  const text=encodePortable({files:sample.map(file=>({name:file.name,data:Buffer.from(file.text)}))});
  const parsed=JSON.parse(text);
  assert.deepEqual(Object.keys(parsed).sort(),['files','format','formatVersion','sha256']);
  assert.ok(!('settings' in parsed)&&!('data' in parsed));
  const files=decodePortable(text);
  assert.deepEqual([...files].sort((a,b)=>a.name<b.name?-1:1),[{name:'a.txt',text:'first'},{name:'b.txt',text:'second é'}]);
});
test('decodePortable rejects malformed, foreign, tampered and oversized input',()=>{
  const good=JSON.parse(encodePortable({files:[{name:'a.txt',text:'hello'}]}));
  const enc=value=>JSON.stringify(value);
  assert.throws(()=>decodePortable('not json'),/not an Exomina/);
  assert.throws(()=>decodePortable(enc({...good,format:'other'})),/not an Exomina/);
  assert.throws(()=>decodePortable(enc({...good,formatVersion:2})),/newer/);
  assert.throws(()=>decodePortable(enc({...good,data:{secret:1}})),/unexpected fields/);
  assert.throws(()=>decodePortable(enc({...good,files:[{name:'a.txt',text:'hello',sha256:'x'}]})),/malformed/);
  assert.throws(()=>decodePortable(enc({...good,files:[{name:'a.txt',text:'hellO'}]})),/changed or damaged/);
  assert.throws(()=>decodePortable('x'.repeat(PORTABLE_LIMIT+1)),/1 MiB/);
});
test('encodePortable refuses binary files and oversized output',()=>{
  assert.throws(()=>encodePortable({files:[{name:'bin.dat',data:Buffer.from([0xff,0xfe,0x00,0xc3])}]}),/not text/);
  assert.throws(()=>encodePortable({files:[{name:'big.txt',text:'x'.repeat(PORTABLE_LIMIT)}]}),/1 MiB/);
});

// ---------- B. FeaturePackages ----------
async function fixture(){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-portable-'));let servers=[];const approvals=[];
  const external={status:[],async disconnect(id){this.status=this.status.filter(item=>item.id!==id);},async refresh(_c,{serverIds}){for(const id of serverIds)this.status.push({id,connected:true});}};
  const manager=await new FeaturePackages({root,approve:async request=>{approvals.push(request);return true;},getServers:()=>servers,saveServers:async value=>{servers=value;},external}).init();
  return {
    root, manager, approvals,
    async close() {
      await manager.previewSaves;
      await rm(root, {recursive: true, force: true});
    },
  };
}
const sandboxedFiles=(version='1.0.0',permissions)=>[
  {name:'exomina-feature.json',text:JSON.stringify(base({version,app:{page:{file:'page.html',title:'Board'},script:'logic.js'},...(permissions?{permissions}:{})}))},
  {name:'page.html',text:'<h1>Board</h1>'},{name:'logic.js',text:'// logic'}];
const workerFiles=()=>[
  {name:'exomina-feature.json',text:JSON.stringify({id:'wk',name:'Worker',description:'A worker.',version:'1.0.0',apiVersion:1,worker:'worker.mjs',trust:'trusted-node'})},
  {name:'worker.mjs',text:'// worker'}];

test('portable fixture waits for a queued import preview save', async t => {
  const f = await fixture();
  const gate = Promise.withResolvers();
  let removal;
  const close = () => removal ??= f.close();
  t.after(async () => {
    gate.resolve();
    await f.manager.previewSaves;
    await close();
  });

  f.manager.previewStore(() => gate.promise);
  const preview = f.manager.importPortable(encodePortable({files: sandboxedFiles()}), 'chat');
  assert.equal(preview.imported, true);
  await assertFixtureRemovalWaits(t, f.root, close, f.manager.previewSaves, gate.resolve);
  assert.equal(f.manager.previewWarning, undefined);
});

test('importPortable gives an imported sandboxed preview; activation records origin and export round trips',async()=>{
  const f=await fixture();try{
    const text=encodePortable({files:sandboxedFiles()});
    const preview=f.manager.importPortable(text,'chat');
    assert.equal(preview.imported,true);assert.equal(preview.kind,'sandboxed');
    await f.manager.activate(preview.previewId,'chat');
    assert.match(f.approvals.at(-1).detail,/Imported from a shared file/);
    assert.equal(f.manager.record('board').origin,'imported');
    const row=(await f.manager.view())[0];assert.equal(row.origin,'imported');assert.equal(row.shareable,true);
    const out=await f.manager.exportPortable('board');
    assert.equal(out.name,'board-1.0.0.exomina-feature');
    assert.equal(decodePortable(out.text).length,3);
    assert.equal(JSON.parse(out.text).sha256,out.sha256);assert.equal(out.sha256,preview.sha256);
    await assert.rejects(f.manager.exportPortable('missing'),/installed feature/);
  }finally{await f.close();}
});
test('importPortable refuses full-access workers',async()=>{
  const f=await fixture();try{
    assert.throws(()=>f.manager.importPortable(encodePortable({files:workerFiles()}),'chat'),/full-access/);
    assert.equal(f.manager.previews.size,0);
  }finally{await f.close();}
});
test('exportPortable refuses an installed trusted worker (activated through a fake external)',async()=>{
  const f=await fixture();try{
    const preview=f.manager.prepare(workerFiles(),'chat');assert.equal(preview.kind,'trusted');
    await f.manager.activate(preview.previewId,'chat');
    const row=(await f.manager.view())[0];assert.equal(row.shareable,false);assert.equal(row.origin,'local');
    await assert.rejects(f.manager.exportPortable('wk'),/cannot be shared/);
  }finally{await f.close();}
});
test('activating an update that adds a network host shows NEW ACCESS with the host',async()=>{
  const f=await fixture();try{
    await f.manager.activate(f.manager.prepare(sandboxedFiles('1.0.0'),'chat').previewId,'chat');
    assert.doesNotMatch(f.approvals.at(-1).detail,/NEW ACCESS/);
    const next=f.manager.prepare(sandboxedFiles('1.1.0',{network:['api.example.com']}),'chat');
    assert.ok(next.widened.includes('Internet: api.example.com'));
    await f.manager.activate(next.previewId,'chat');
    assert.match(f.approvals.at(-1).detail,/NEW ACCESS/);assert.match(f.approvals.at(-1).detail,/api\.example\.com/);
  }finally{await f.close();}
});
