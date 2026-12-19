// Build in one fixed candidate slot; the last good update remains available.
import {spawn} from 'node:child_process';
import {lstat,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {preparePackageVersion,recordPackageVersion} from './package-version.mjs';
import {withStagingLock,stageBuild,inspectPackage,qualificationHash,qualificationPath} from './stage-build.mjs';
import {pruneQaOutputs} from './qa-output-cleanup.mjs';
import {assertUpdateReleased,assertLocalQualificationAllowed,validImageHash} from '../desktop/update-holds.mjs';
import {writeUpdateState} from '../desktop/update-state.mjs';
import {plainPath} from '../desktop/update-source.mjs';

// Protection software can quarantine a file shortly after the candidate exits.
const QUALIFICATION_SETTLE_MS=20000;

// After a detection, protection software can keep refusing the default
// node_modules\electron\dist\electron.exe path. EXOMINA_ELECTRON_DIST may name
// another folder holding the same Electron version, verified by its owner.
export async function electronDistArgs(root,env=process.env){
  const dist=env.EXOMINA_ELECTRON_DIST;
  if(!dist)return [];
  const expected=JSON.parse(await readFile(path.join(root,'node_modules','electron','package.json'),'utf8')).version;
  const actual=(await readFile(path.join(dist,'version'),'utf8')).trim();
  if(actual!==expected)throw Error(`EXOMINA_ELECTRON_DIST holds Electron ${actual}; this Source uses ${expected}.`);
  return ['--config.electronDist='+path.resolve(dist)];
}
async function qualify({root,paths,inspection,expectedHash,run,settleMs=QUALIFICATION_SETTLE_MS}){
  const {candidate,release}=paths,{id}=inspection.build;
  if(!validImageHash(expectedHash)||qualificationHash(inspection)!==expectedHash)throw Error('The candidate differs from the requested inventory hash.');
  await assertLocalQualificationAllowed(release,candidate,id);
  await run(root,['scripts/qa-update-candidate.mjs',candidate]);
  await run(root,['scripts/qa-update-handoff.mjs',candidate]);
  if(settleMs>0)await new Promise(resolve=>setTimeout(resolve,settleMs));
  let after;
  try{after=await inspectPackage(candidate,{expectedId:id});}
  catch(error){throw Error('Program files changed during qualification ('+error.message+'). The package was withheld.');}
  if(qualificationHash(after)!==expectedHash)throw Error('Program files changed during qualification. The package was withheld.');
  const report=qualificationPath(candidate,id);await plainPath(report);
  await writeUpdateState(report,{format:1,buildId:id,inventorySha256:expectedHash,retainedProfile:true,updateHandoff:true});
  return {status:'qualified',buildId:id,inventorySha256:expectedHash,report};
}

export async function packageLocal({root=path.resolve(import.meta.dirname,'..'),keepVersion=false,resetVersion=false,candidateOnly=false,qualifyId,expectedHash,promoteId,run=runNode,settleMs,prepare=preparePackageVersion,record=recordPackageVersion,stage=stageBuild,prune=prefixes=>pruneQaOutputs(prefixes,{work:path.resolve(root,'../Workspace')})}={}){
  return withStagingLock(root,async p=>{
    for(const file of [p.journal,p.previous,...(qualifyId||promoteId?[]:[p.candidate])]){
      if(await lstat(file).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))throw Error('A previous build transaction remains at '+file+'. Inspect/recover it before packaging; no new package was created.');
    }
    if(qualifyId)return qualify({root,paths:p,inspection:await inspectPackage(p.candidate,{expectedId:qualifyId}),expectedHash,run,settleMs});
    if(promoteId){
      const result=await stage({root,candidate:p.candidate,expectedId:promoteId,locked:true});
      await record(root,result.build);
      return result;
    }
    const version=await prepare(root,{keepVersion:keepVersion||resetVersion,...(resetVersion?{resetVersion:true}:{})});console.log('Packaging Exomina '+version);
    await run(root,['node_modules/vite/bin/vite.js','build']);
    for(const script of ['prepare-taskbar-icon.mjs','prepare-windows-interop.mjs','prepare-grok-runtime.mjs','prepare-analysis-node.mjs','prepare-muse-runtime.mjs'])await run(root,['scripts/'+script]);
    await run(root,['node_modules/electron-builder/cli.js','--win','dir','--config.directories.output='+path.dirname(p.candidate),...await electronDistArgs(root)]);
    await run(root,['scripts/stamp-build.mjs','--build-dir',p.candidate,...(resetVersion?['--reset-version']:[])]);
    const inspection=await inspectPackage(p.candidate),inventorySha256=qualificationHash(inspection);
    await assertUpdateReleased(p.release,p.candidate,inspection.build.id);
    if(candidateOnly){
      return {status:'candidate-only',build:inspection.build,candidate:p.candidate,inventorySha256,executed:false,staged:false};
    }
    await qualify({root,paths:p,inspection,expectedHash:inventorySha256,run,settleMs});
    const result=await stage({root,candidate:p.candidate,locked:true});
    await record(root,result.build);
    // Each check removes its own folder when it passes. Clear week-old ones
    // left by failed or interrupted runs; recent failures stay for diagnosis.
    await prune(['qa-update-candidate-','qa-update-handoff-']).catch(error=>console.warn('QA output cleanup skipped: '+error.message));
    return result;
  },{reclaimCandidate:!qualifyId&&!promoteId});
}
async function runNode(root,args){
  await new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:root,stdio:'inherit',windowsHide:true,shell:false});child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error(args[0]+' failed ('+code+').')));});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  let options;
  if(args[0]==='--qualify'&&args.length===3)options={qualifyId:args[1],expectedHash:args[2]};
  else if(args[0]==='--promote'&&args.length===2)options={promoteId:args[1]};
  else if(args.every(arg=>['--keep-version','--reset-version','--candidate-only'].includes(arg)))options={keepVersion:args.includes('--keep-version'),resetVersion:args.includes('--reset-version'),candidateOnly:args.includes('--candidate-only')};
  else throw Error('Use package-local.mjs [--keep-version] [--reset-version] [--candidate-only], --qualify <id> <inventory-sha256>, or --promote <id>.');
  packageLocal(options).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
