import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';

const kind=process.platform==='win32'?'junction':'dir';
const manifest={id:'source-check',name:'Source check',description:'Synthetic directory input',version:'1.0.0',apiVersion:1,panel:'panel.html'};
async function put(folder,text='EXPECTED_PACKAGE'){
 await fs.mkdir(folder,{recursive:true});
 await fs.writeFile(path.join(folder,'exomina-feature.json'),JSON.stringify(manifest));
 await fs.writeFile(path.join(folder,'panel.html'),'<p>'+text+'</p>');
}
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-directory-input-'));
 let manager,servers=[];
 t.after(async()=>{await manager?.previewSaves;await manager?.persistence;await fs.rm(root,{recursive:true,force:true});});
 const workspace=path.join(root,'workspace'),data=path.join(root,'data'),source=path.join(workspace,'source'),other=path.join(root,'other'),alias=path.join(workspace,'selected');
 await fs.mkdir(data);await put(source);await put(other,'DIFFERENT_SOURCE');await fs.symlink(source,alias,kind);
 let selected=workspace;
 const tools=new WorkspaceTools({dataDir:data,getSettings:()=>({workspace:selected}),approve:async()=>true});
 const resolver=()=>{const workspace=selected;return createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>selected});};
 manager=await new FeaturePackages({root:path.join(data,'features'),exclude:file=>tools.excludePrivate(file),approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{disconnect:async()=>{},refresh:async()=>{},status:[]}}).init();
 return {root,workspace,data,source,other,alias,tools,manager,resolver,select:value=>{selected=value;},redirect:async target=>{await fs.unlink(alias);await fs.symlink(target,alias,kind);}};
}
const changed=/changed|outside|links|verified|regular|identity/i;

test('preview approval cannot redirect an admitted directory outside its workspace',async t=>{
 const f=await fixture(t);f.manager.approve=async()=>{await f.redirect(f.other);return true;};
 await assert.rejects(f.manager.call({action:'preview',path:f.alias},'chat',{resolveTarget:f.resolver()}),changed);
 assert.equal(f.manager.previews.size,0);
});

test('preview approval cannot replace an admitted directory with a different in-workspace target',async t=>{
 const f=await fixture(t),second=path.join(f.workspace,'second');await put(second,'DIFFERENT_SOURCE');
 f.manager.approve=async()=>{await f.redirect(second);return true;};
 await assert.rejects(f.manager.call({action:'preview',path:f.alias},'chat',{resolveTarget:f.resolver()}),changed);
 assert.equal(f.manager.previews.size,0);
});

test('preview admission retains request path and initiating workspace across approval',async t=>{
 const f=await fixture(t),args={action:'preview',path:f.alias};
 f.manager.approve=async()=>{args.path=f.other;f.select(f.other);return true;};
 await assert.rejects(f.manager.call(args,'chat',{resolveTarget:f.resolver()}),changed);
 assert.equal(f.manager.previews.size,0);
});

test('a stable directory alias previews exact files and activates the captured bytes',async t=>{
 const f=await fixture(t),result=await f.manager.call({action:'preview',path:f.alias},'chat',{resolveTarget:f.resolver()});
 const preview=JSON.parse(result.content[0].text),source=await f.manager.source({previewId:preview.previewId},'chat');
 assert.equal(f.manager.candidate(preview.previewId,'chat').root,await fs.realpath(f.source));
 assert.equal(source.files.find(file=>file.name==='panel.html').text,'<p>EXPECTED_PACKAGE</p>');
 await f.manager.activate(preview.previewId,'chat');
 assert.match((await f.manager.view())[0].panel,/EXPECTED_PACKAGE/);
});

test('a root replaced during exclusion is rejected before a preview is published',async t=>{
 const f=await fixture(t);let swapped=false;
 f.manager.exclude=async file=>{if(file===f.source&&!swapped){swapped=true;await fs.rename(f.source,f.source+'-old');await put(f.source,'DIFFERENT_SOURCE');}};
 await assert.rejects(f.manager.preview(f.source,'chat'),changed);
 assert.equal(swapped,true);assert.equal(f.manager.previews.size,0);
});

test('same-size replacement just before a file opens cannot publish substituted bytes',async t=>{
 const f=await fixture(t),file=path.join(f.source,'panel.html');let swapped=false;
 const originalRead=fs.readFile,originalOpen=fs.open;
 const swap=async value=>{if(String(value)===file&&!swapped){swapped=true;await fs.rename(file,file+'.old');await fs.writeFile(file,'<p>DIFFERENT_TEXT__</p>');assert.equal((await fs.stat(file)).size,(await fs.stat(file+'.old')).size);}};
 t.mock.method(fs,'readFile',async(value,...args)=>{await swap(value);return originalRead(value,...args);});
 t.mock.method(fs,'open',async(value,...args)=>{await swap(value);return originalOpen(value,...args);});syncBuiltinESMExports();
 try{await assert.rejects(f.manager.preview(f.source,'chat'),changed);}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(swapped,true);assert.equal(f.manager.previews.size,0);
});

test('declined preview performs no package file reads and publishes nothing',async t=>{
 const f=await fixture(t);f.manager.approve=async()=>false;
 let reads=0;const original=fs.open;
 t.mock.method(fs,'open',async(...args)=>{reads++;return original(...args);});syncBuiltinESMExports();
 try{await assert.rejects(f.manager.call({action:'preview',path:f.alias},'chat',{resolveTarget:f.resolver()}),/declined/);}
 finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(reads,0);assert.equal(f.manager.previews.size,0);
});

test('only the copied preview path is used after approval mutates caller input',async t=>{
 const f=await fixture(t),args={action:'preview',path:f.alias};
 f.manager.approve=async()=>{args.path=f.other;return true;};
 const preview=JSON.parse((await f.manager.call(args,'chat',{resolveTarget:f.resolver()})).content[0].text);
 assert.equal((await f.manager.source({previewId:preview.previewId},'chat')).files.find(file=>file.name==='panel.html').text,'<p>EXPECTED_PACKAGE</p>');
});

test('stable direct previews restore by canonical path and digest after reopen',async t=>{
 const f=await fixture(t),preview=await f.manager.preview(f.alias,'chat');
 await f.manager.previewSaves;
 const restored=await new FeaturePackages({root:f.manager.root,approve:async()=>true,getServers:()=>[],saveServers:async()=>{},external:{},exclude:file=>f.tools.excludePrivate(file)}).init();
 assert.equal(restored.previewsFor('chat').length,1);
 assert.equal((await restored.source({previewId:preview.previewId},'chat')).sha256,preview.sha256);
 await restored.previewSaves;
});

test('files already read must remain unchanged until the complete inventory is accepted',async t=>{
 const f=await fixture(t),panel=path.join(f.source,'panel.html');
 await fs.writeFile(path.join(f.source,'zz-last.txt'),'tail');
 const original=fs.open;let changedFile=false;
 t.mock.method(fs,'open',async(file,...args)=>{
  if(String(file)===path.join(f.source,'zz-last.txt')&&!changedFile){changedFile=true;await fs.writeFile(panel,'<p>DIFFERENT_TEXT__</p>');}
  return original(file,...args);
 });syncBuiltinESMExports();
 try{await assert.rejects(f.manager.preview(f.source,'chat'),changed);}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(changedFile,true);assert.equal(f.manager.previews.size,0);
});

test('a file added during capture prevents publication of a partial inventory',async t=>{
 const f=await fixture(t),original=fs.open;let added=false;
 t.mock.method(fs,'open',async(file,...args)=>{
  if(String(file)===path.join(f.source,'panel.html')&&!added){added=true;await fs.writeFile(path.join(f.source,'late.txt'),'late');}
  return original(file,...args);
 });syncBuiltinESMExports();
 try{await assert.rejects(f.manager.preview(f.source,'chat'),changed);}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(added,true);assert.equal(f.manager.previews.size,0);
});

for(const variation of ['growth','truncation','short reads']){
 test('descriptor reads handle '+variation+' without accepting inconsistent bytes',async t=>{
  const f=await fixture(t),file=path.join(f.source,'panel.html'),original=fs.open;let touched=false,closed=0;
  t.mock.method(fs,'open',async(value,...args)=>{
   const handle=await original(value,...args);if(String(value)!==file)return handle;
   return {stat:(...args)=>handle.stat(...args),close:async()=>{closed++;await handle.close();},
    read:async(buffer,offset,length,position)=>{
     if(!touched){touched=true;if(variation==='growth')await fs.appendFile(file,'EXTRA');if(variation==='truncation')await fs.truncate(file,1);}
     return handle.read(buffer,offset,variation==='short reads'?Math.min(length,2):length,position);
    }};
  });syncBuiltinESMExports();
  try{
   if(variation==='short reads'){
    const snapshot=await f.manager.snapshot(f.source);assert.equal(snapshot.files.find(file=>file.name==='panel.html').data.toString(),'<p>EXPECTED_PACKAGE</p>');
   }else await assert.rejects(f.manager.preview(f.source,'chat'),changed);
  }finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.equal(touched,true);assert.equal(closed,1);
 });
}

for(const variation of ['symbolic link','hard link']){
 test('existing '+variation+' inside the package is refused',async t=>{
  const f=await fixture(t),file=path.join(f.source,'extra.txt');
  if(variation==='hard link')await fs.link(path.join(f.other,'panel.html'),file);
  else await fs.symlink(path.join(f.other,'panel.html'),file,'file');
  await assert.rejects(f.manager.preview(f.source,'chat'),/links|regular/);
  assert.equal(f.manager.previews.size,0);
 });
}

test('nested ordinary files and empty assets retain deterministic names and digests',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.source,'assets'));await fs.writeFile(path.join(f.source,'assets','empty.txt'),'');
 const one=await f.manager.snapshot(f.source),two=await f.manager.snapshot(f.source);
 assert.equal(one.digest,two.digest);assert.equal(one.files.find(file=>file.name==='assets/empty.txt').data.length,0);
});

test('oversize files are rejected before any descriptor read',async t=>{
 const f=await fixture(t),file=path.join(f.source,'large.bin'),handle=await fs.open(file,'w');await handle.truncate(8*1024*1024+1);await handle.close();
 await assert.rejects(f.manager.preview(f.source,'chat'),/8 MiB/);assert.equal(f.manager.previews.size,0);
});

test('directory enumeration remains bounded for invalid oversized inventories',async t=>{
 const f=await fixture(t);
 for(let i=0;i<200;i++)await fs.writeFile(path.join(f.source,'entry-'+String(i).padStart(3,'0')+'.txt'),'');
 await assert.rejects(f.manager.preview(f.source,'chat'),/count exceeds/);assert.equal(f.manager.previews.size,0);
});

test('managed snapshots reject a generation linked outside the feature root',async t=>{
 const f=await fixture(t),alias=path.join(f.manager.root,'redirected');await fs.symlink(f.other,alias,kind);
 await assert.rejects(f.manager.snapshot(alias,{managed:true}),/Invalid installed/);
});

test('a FIFO substituted at open is rejected without blocking the reader',{skip:process.platform==='win32',timeout:10000},async t=>{
 const f=await fixture(t),file=path.join(f.source,'panel.html');
 const moduleUrl=new URL('../desktop/feature-directory-input.mjs',import.meta.url).href;
 const code=`
  import assert from 'node:assert/strict';
  import fs from 'node:fs/promises';
  import {spawnSync} from 'node:child_process';
  import {syncBuiltinESMExports} from 'node:module';
  import {readFeatureDirectory} from ${JSON.stringify(moduleUrl)};
  const file=${JSON.stringify(file)},source=${JSON.stringify(f.source)},nativeOpen=fs.open;let swapped=false;
  fs.open=async(value,...args)=>{
   if(String(value)===file&&!swapped){
    swapped=true;await fs.unlink(file);
    const made=spawnSync('mkfifo',[file],{encoding:'utf8',timeout:2000});
    assert.equal(made.status,0,made.error?.message||made.stderr);
   }
   return nativeOpen(value,...args);
  };
  syncBuiltinESMExports();
  await assert.rejects(readFeatureDirectory(source),/changed|verified/);
  assert.equal(swapped,true);console.log('FIFO_REJECTED');
 `;
 // The parent deadline kills a regression that blocks in open(), including
 // before the child can verify its descriptor or run its own timeout.
 const result=await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{timeout:6000,maxBuffer:64*1024});
 assert.match(result.stdout,/FIFO_REJECTED/);
});
