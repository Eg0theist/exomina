import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {currentUserProgramHome} from '../desktop/update-install-mode.mjs';
import {currentUserRedirect} from '../desktop/update-redirect.mjs';

test('old shortcuts redirect only to a completed newer program bound to the same profile',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'exomina-redirect-'));
  try{
    const home=path.join(root,'Profile'),appDir=path.join(home,'App'),localAppData=path.join(root,'Local'),stateDir=path.join(root,'updates'),target=path.join(currentUserProgramHome(home,localAppData),'App');
    for(const folder of [appDir,target,stateDir])await mkdir(folder,{recursive:true});
    const save=(folder,file,value)=>writeFile(path.join(folder,file),JSON.stringify(value),'utf8');
    const options={home,appDir,localAppData,stateDir,platform:'win32'};
    await save(appDir,'exomina.build.json',{id:'original',version:'0.7.77'});await save(target,'exomina.build.json',{id:'updated',version:'0.7.78'});await save(target,'exomina.paths.json',{home});await writeFile(path.join(target,'Exomina.exe'),'synthetic executable, never run');
    for(const status of ['failed','verifying-startup','rolled-back','installed-unverified']){
      await save(stateDir,'last-update.json',{status,buildId:'updated'});assert.equal(await currentUserRedirect(options),null,status);
    }
    await save(stateDir,'last-update.json',{status:'installed',buildId:'different'});assert.equal(await currentUserRedirect(options),null);
    await save(stateDir,'last-update.json',{status:'installed',buildId:'updated'});assert.equal(await currentUserRedirect(options),path.join(target,'Exomina.exe'));
    assert.equal(await currentUserRedirect({...options,appDir:target}),null,'No redirect loop');
    const recovery=path.join(path.dirname(target),'App.previous-'+'a'.repeat(32));
    await mkdir(recovery);
    await save(recovery,'exomina.build.json',{id:'retained',version:'0.7.77'});
    assert.equal(await currentUserRedirect({...options,appDir:recovery}),null,'Recovery opens the retained version');
    await save(target,'exomina.paths.json',{home:path.join(root,'another-profile')});assert.equal(await currentUserRedirect(options),null);
  }finally{await rm(root,{recursive:true,force:true});}
});
