import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {FeaturePackages,featureRepliesIdle} from '../desktop/feature-packages.mjs';

test('background R&D and the asking chat do not count as replies in the way',()=>{
  const rnd=['rnd-chat',{rnd:{id:'brief'}}],own=['chat-1',{}],other=['chat-2',{}];
  assert.equal(featureRepliesIdle(new Map(),'chat-1'),true);
  assert.equal(featureRepliesIdle(new Map([rnd,own]),'chat-1'),true);
  assert.equal(featureRepliesIdle(new Map([rnd]),undefined),true);
  assert.equal(featureRepliesIdle(new Map([rnd,own,other]),'chat-1'),false);
  assert.equal(featureRepliesIdle(new Map([own]),undefined),false);
});

// A restart is modelled as a second manager on the same folder: nothing in
// memory carries over, only what was written to disk.
const external={status:[],disconnect:async()=>{},refresh:async()=>{},close:async()=>{}};
async function fixture(){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-feature-restart-'));let servers=[];const state={idle:true};
  const open=()=>new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external,idle:()=>state.idle}).init();
  return {root,state,open,async close(){await rm(root,{recursive:true,force:true});}};
}
const panel=(version='1.0.0',extra={})=>[{name:'exomina-feature.json',text:JSON.stringify({id:'notes-card',name:'Notes card',description:'A static card.',version,apiVersion:1,dataVersion:1,panel:'panel.html',...extra})},{name:'panel.html',text:'<p>Card '+version+'</p>'},...(extra.worker?[{name:extra.worker,text:'process.stdin.resume();'}]:[])];
const saved=async root=>(await readdir(path.join(root,'.previews')).catch(()=>[])).filter(name=>name.endsWith('.json'));

test('a prepared preview and an enabled feature both survive a restart',async()=>{
  const f=await fixture();try{
    const first=await f.open(),preview=first.prepare(panel(),'chat-1');await first.previewSaves;
    assert.deepEqual(await saved(f.root),[preview.previewId+'.json']);
    const second=await f.open(),[kept]=second.previewsFor('chat-1');
    assert.equal(kept.previewId,preview.previewId);assert.equal(kept.sha256,preview.sha256);assert.equal(kept.manifest.version,'1.0.0');
    assert.equal(kept.sourceFiles.find(file=>file.name==='panel.html').text,'<p>Card 1.0.0</p>');
    assert.equal(second.previewsFor('chat-2').length,0,'a kept preview still belongs to its chat');
    await second.activate(preview.previewId,'chat-1');await second.previewSaves;
    assert.deepEqual(await saved(f.root),[],'an activated preview leaves nothing behind');
    const third=await f.open(),[row]=await third.view();
    assert.equal(row.enabled,true);assert.equal(row.version,'1.0.0');assert.equal(third.previewsFor('chat-1').length,0);
    // A revision prepared against the enabled feature also waits across a restart.
    const revision=third.prepare(panel('1.1.0'),'chat-1');await third.previewSaves;
    const fourth=await f.open(),[waiting]=fourth.previewsFor('chat-1');
    assert.equal(waiting.currentVersion,'1.0.0');assert.equal(waiting.stale,false);
    await fourth.activate(revision.previewId,'chat-1');
    const [updated]=await (await f.open()).view();assert.equal(updated.version,'1.1.0');assert.equal(updated.enabled,true);assert.equal(updated.canRollback,true);
    // Off is remembered just as faithfully as On.
    const fifth=await f.open();await fifth.change('notes-card','disable','chat-1');
    assert.equal((await (await f.open()).view())[0].enabled,false);
  }finally{await f.close();}
});

test('a folder preview is kept only while the folder still matches what was shown',async()=>{
  const f=await fixture(),source=await mkdtemp(path.join(tmpdir(),'exomina-feature-source-'));try{
    for(const file of panel())await writeFile(path.join(source,file.name),file.text,'utf8');
    const first=await f.open(),preview=await first.preview(source,'chat-1');await first.previewSaves;
    assert.equal((await f.open()).previewsFor('chat-1')[0].previewId,preview.previewId);
    await writeFile(path.join(source,'panel.html'),'<p>Changed after review</p>','utf8');
    assert.equal((await f.open()).previewsFor('chat-1').length,0);assert.deepEqual(await saved(f.root),[]);
  }finally{await f.close();await rm(source,{recursive:true,force:true});}
});

test('expired, discarded, replaced or altered previews are not offered after a restart',async()=>{
  const f=await fixture();try{
    const first=await f.open();
    const old=first.prepare(panel(),'chat-1'),replacement=first.prepare(panel('1.0.1'),'chat-1');await first.previewSaves;
    assert.deepEqual(await saved(f.root),[replacement.previewId+'.json'],'a newer preview of the same feature replaces the older file');assert.notEqual(old.previewId,replacement.previewId);
    const file=path.join(f.root,'.previews',replacement.previewId+'.json'),record=JSON.parse(await readFile(file,'utf8'));
    // Contents that no longer match the reviewed digest are dropped.
    await writeFile(file,JSON.stringify({...record,files:record.files.map(item=>item.name==='panel.html'?{...item,text:'<p>Swapped</p>'}:item)}),'utf8');
    assert.equal((await f.open()).previewsFor('chat-1').length,0);assert.deepEqual(await saved(f.root),[]);
    await mkdir(path.dirname(file),{recursive:true});await writeFile(file,JSON.stringify({...record,expires:Date.now()-1}),'utf8');
    assert.equal((await f.open()).previewsFor('chat-1').length,0);
    await writeFile(file,JSON.stringify({...record,expires:Date.now()+9e12}),'utf8');
    const far=(await f.open()).previewsFor('chat-1')[0];assert.ok(far.expiresAt<=Date.now()+24*60*60_000+1000,'a stored expiry cannot extend the limit');
    await writeFile(file,'{ not json','utf8');
    const broken=await f.open();assert.equal(broken.previewsFor('chat-1').length,0);assert.equal(broken.warning,undefined,'a bad preview file never blocks features');
    const again=await f.open(),discarded=again.prepare(panel(),'chat-1');again.discard(discarded.previewId,'chat-1');await again.previewSaves;
    assert.deepEqual(await saved(f.root),[]);
  }finally{await f.close();}
});

test('themes and panels can change while replies run; worker packages still wait',async()=>{
  const f=await fixture();try{
    const manager=await f.open();f.state.idle=false;
    const preview=manager.prepare(panel(),'chat-1');await manager.activate(preview.previewId,'chat-1');
    await manager.change('notes-card','disable','chat-1');
    assert.equal((await manager.change('notes-card','enable','chat-1'))[0].enabled,true);
    const revision=manager.prepare(panel('1.1.0'),'chat-1');await manager.activate(revision.previewId,'chat-1');
    assert.equal((await manager.change('notes-card','rollback','chat-1'))[0].version,'1.0.0');
    const withWorker=manager.prepare(panel('1.2.0',{worker:'worker.mjs',trust:'trusted-node'}),'chat-1');
    await assert.rejects(manager.activate(withWorker.previewId,'chat-1'),/Wait for current replies/);
    assert.equal((await manager.view())[0].version,'1.0.0');
  }finally{await f.close();}
});
