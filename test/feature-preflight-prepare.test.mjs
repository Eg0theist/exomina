import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {preflightPackage} from '../desktop/feature-preflight.mjs';
test('invalid prepare refuses preview before any approval, execution or activation',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'preflight-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let approvals=0;
 const packages=await new FeaturePackages({root,approve:async()=>{approvals++;return true;},getServers:()=>[],saveServers:async()=>{},external:{}}).init();
 const files=[{name:'exomina-feature.json',text:JSON.stringify({id:'preflight-test',name:'Test',version:'1.0.0',description:'Test.',apiVersion:2,app:{script:'logic.js',page:{file:'page.html'}}})},{name:'page.html',text:'<p>Test</p>'},{name:'logic.js',text:'throw Error("must not execute");exomina.bad();'}];
 assert.throws(()=>packages.prepare(files,'chat'),error=>error.diagnostics?.some(d=>d.code==='unknown_api'));
 assert.equal(packages.previews.size,0);assert.equal(approvals,0);assert.equal(Object.keys(packages.records).length,0);
 files[2].text='const alias=exomina;';const preview=packages.prepare(files,'chat');
 assert.equal(preview.preflight.complete,false);assert.equal(preview.preflight.diagnostics[0].severity,'warning');
 assert.equal(approvals,0);await packages.previewSaves;
});
test('repository example packages have no blocking preflight diagnostics',async()=>{
 let count=0;
 async function walk(dir){
  const names=await readdir(dir,{withFileTypes:true});
  if(names.some(x=>x.name==='exomina-feature.json')){
   const manifest=JSON.parse(await readFile(path.join(dir,'exomina-feature.json'),'utf8')),files=[];
   async function collect(root,prefix=''){for(const ent of await readdir(root,{withFileTypes:true})){const name=prefix+ent.name;if(ent.isDirectory())await collect(path.join(root,ent.name),name+'/');else files.push({name,data:await readFile(path.join(root,ent.name))});}}
   await collect(dir);const result=preflightPackage({manifest,files});assert.equal(result.ok,true,dir+': '+JSON.stringify(result.diagnostics));count++;
  }
  for(const ent of names)if(ent.isDirectory())await walk(path.join(dir,ent.name));
 }
 await walk('examples');assert.ok(count>0);
});
