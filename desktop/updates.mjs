import {writeFile,mkdir,stat,lstat,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {PublicUpdates,updateUrl,releaseIsNewer,compareVersions,PUBLIC_UPDATE_AUTHENTICATION_REQUIRED} from './public-updates.mjs';
import {UpdateMerge} from './update-merge.mjs';
import {readUpdateState as readJson,writeUpdateState as writePending} from './update-state.mjs';
import {pathsEqual} from './path-policy.mjs';
import {assertDiskSpace} from './disk-guard.mjs';
import {measureUpdatePackage} from './update-space.mjs';
import {updateInstallPlan} from './update-install-mode.mjs';
import {assertUpdateReleased,readUpdateHolds} from './update-holds.mjs';
import {verifyLocalReceipt} from './local-update-receipt.mjs';

/** Written by `npm run package` into the build folder; the installer mirrors it into App\. */
export const STAMP='exomina.build.json';
const RESULT='last-update.json',PENDING='pending-update.json',PROGRESS='install-progress.json',WATCHER='update-watcher.json';
const READY='update-ready.json';
function processAlive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}}
const exists=file=>stat(file).then(()=>true,()=>false);
/** Environment for the Windows PowerShell update coordinator. A module path
 * inherited from PowerShell 7 (Exomina started from pwsh) makes Windows
 * PowerShell fail to load Get-Acl/Set-Acl, which stops the installer. Without
 * the variable, Windows PowerShell uses its own module folders. */
export function windowsPowerShellEnv(base=process.env){
  const env={...base};
  delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  return env;
}
/**
 * How the installed update coordinator is started. Windows PowerShell exits at
 * once, without running its script, when it is created detached (no console),
 * so it is started as an ordinary hidden child. Node ends ordinary children
 * when the app exits; `-Relay` makes the coordinator start its real, independent
 * copy and leave, and that copy acknowledges with this child's process ID.
 */
export function updateHandoffCommand({supervisor,installer,build,installHome,exe,stateDir,buildId,attemptId,appPid,currentUser=false,profileHome,previousApp,receipt,receiptHash,env=process.env}){
  const args=['-NoProfile','-NonInteractive','-File',supervisor,'-Relay','-Installer',installer,'-Build',build,'-InstallHome',installHome,'-Exe',exe,'-State',stateDir,'-BuildId',buildId,'-AttemptId',attemptId,'-AppPid',String(appPid)];
  if(currentUser)args.push('-CurrentUser','-ProfileHome',profileHome,'-PreviousApp',previousApp);
  if(receipt)args.push('-ExpectedManifest',receipt,'-ExpectedManifestHash',receiptHash);
  return {args,options:{detached:false,stdio:'ignore',windowsHide:true,cwd:stateDir,env:windowsPowerShellEnv(env)}};
}
export function canPromoteInstalledSource(update){
  return update?.inProgress===false&&typeof update.installed?.id==='string'&&
    update.lastResult?.buildId===update.installed.id&&update.lastResult.status==='installed';
}
export async function readStamp(dir){
  const value=await readJson(path.join(dir,STAMP));
  if(typeof value?.id!=='string'||!/^[\w-]{8,64}$/.test(value.id))return null;
  return {id:value.id,version:String(value.version||'').slice(0,40),builtAt:String(value.builtAt||'').slice(0,40),...(value.localQualification===1?{localQualification:1}:{}),...(value.resetVersion===true?{resetVersion:true}:{}),...(typeof value.notes==='string'&&value.notes.trim()?{notes:value.notes.slice(0,10000)}:{}),...(value.customized&&typeof value.officialId==='string'?{customized:true,officialId:value.officialId,officialVersion:value.officialVersion}:{})};
}
export function localReleaseEligible(local,installed){
  if(releaseIsNewer(local,installed))return true;
  if(local?.resetVersion===true&&local.localQualification===1&&local.id!==installed?.id){
    const builtAt=Date.parse(local.builtAt),installedAt=Date.parse(installed?.builtAt);
    return Number.isFinite(builtAt)&&Number.isFinite(installedAt)&&builtAt>installedAt;
  }
  return false;
}

export const updateDefinitions=[
  {name:'app_update_prepare',description:'Prepare an isolated three-way merge of the downloaded release, its official baseline and customized Source. Returns a workspace and conflict list. Never executes project code or installs. Requires approval to read/copy app source.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'app_update_resolve',description:'After editing one conflict in the prepared update workspace, mark that file reviewed. Deletions are supported. Rejects leftover merge markers; edits invalidate verification. Requires approval.',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}},
  {name:'app_update_verify',description:'After resolving update conflicts, ask approval to install npm dependencies, run tests and package ONLY the isolated update workspace. Project and dependency scripts execute under the user account. Failed checks block installation. Requires Node/npm; can take several minutes.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'app_update_status',description:'Check the running Exomina build, waiting update and exact live restart blockers, including open terminals, commands, analysis, replies and voice. Counts include the reply calling this tool. Does not read terminal output or account stores.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'app_restart_to_update',description:'Ask permission to restart Exomina and install the exact waiting update. Always asks. Current-user Windows updates can be approved in a paired chat and need no shell or administrator prompt. Older protected installations may still require Windows administrator approval. Exomina restarts after this reply finishes. Finish your reply normally after calling this.',inputSchema:{type:'object',properties:{reason:{type:'string',description:'One sentence shown to the user, for example what the update changes.'}},additionalProperties:false}},
];

/** Installs a verified public download or local package. Current-user updates
 * use a per-profile Programs folder and retain the original profile binding.
 * Protected installation fallback still requires Windows' own UAC consent.
 */
export class Updater {
  constructor({packaged,appDir,home,localAppData,manualUpdates=false,repositoryUrl='',resourcesDir,stateDir,exePath,channelFile,emit=()=>{},fetchImpl=fetch,extractImpl,allowLoopback=false,spawnImpl=spawn,isProcessAlive=processAlive,readyTimeoutMs=20000,powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')}){
    Object.assign(this,{packaged,appDir,home,stateDir,exePath,spawnImpl,powershell,isProcessAlive,readyTimeoutMs});
    this.localAppData=localAppData;this.programHome=appDir?path.dirname(appDir):home;
    this.manualUpdates=manualUpdates;
    this.repositoryUrl=/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(repositoryUrl)?repositoryUrl:'';
    this.installer=resourcesDir&&path.join(resourcesDir,'app.asar.unpacked','scripts','install-windows.ps1');
    this.runner=resourcesDir&&path.join(resourcesDir,'app.asar.unpacked','desktop','update-runner.ps1');
    this.supervisor=resourcesDir&&path.join(resourcesDir,'app.asar.unpacked','desktop','update-supervisor.ps1');
    this.build=home&&path.join(home,'Source','release','win-unpacked');
    this.channelFile=channelFile;this.feedUrl='';this.automatic=true;
    this.public=new PublicUpdates({stateDir,emit,fetchImpl,spawnImpl,extractImpl,allowLoopback,powershell});
    this.merge=new UpdateMerge({home,appDir,stateDir,emit,powershell});
    this.launched=false;this.launchPromise=null;this.startingAttempt=null;
  }
  async init({feedUrl,automatic=true}={}){
    const channel=this.channelFile?await readJson(this.channelFile):null;
    this.public.configureTrust(channel?.format===2?channel:null);
    this.defaultFeed=channel?.feedUrl||'';
    try{this.configure({feedUrl,automatic});}catch(error){this.feedUrl='';this.automatic=automatic;this.public.notify({phase:'error',message:error.message});}
    if(this.stateDir)await this.public.init();
  }
  configure({feedUrl,automatic=this.automatic}={}){
    const source=feedUrl===undefined?this.feedUrl||this.defaultFeed:feedUrl||this.defaultFeed;
    this.feedUrl=source?updateUrl(source,{allowLoopback:this.public.allowLoopback}):'';
    this.automatic=automatic;
  }
  // Missing bundled trust keeps checks discovery-only and preserves preference.
  async check({download=this.automatic&&this.public.downloadSupported}={}){
    const status=await this.status();
    if(!status.supported)throw Error(status.reason);
    if(this.feedUrl)await this.public.check({feedUrl:this.feedUrl,installed:status.installed,download});
    return this.status();
  }
  start(){
    const check=()=>{if(this.automatic&&this.feedUrl)this.check().catch(()=>{});};check();
    clearInterval(this.timer);this.timer=setInterval(check,6*60*60*1000);this.timer.unref?.();
  }
  close(){clearInterval(this.timer);this.public.close();}
  installPlan(){return updateInstallPlan({home:this.home,appDir:this.appDir,localAppData:this.localAppData});}
  async status({revalidatePublic=false}={}){
    let lastResult=this.stateDir?await readJson(path.join(this.stateDir,RESULT)):null;
    if(this.manualUpdates)return {supported:false,manualUpdates:true,installed:this.appDir?await readStamp(this.appDir):null,repositoryUrl:this.repositoryUrl,reason:'This private beta updates by running the latest installer from GitHub Releases. Your chats and sign-ins are kept. Repository access is required.',lastResult};
    if(!this.packaged||!this.home)return {supported:false,reason:'Updates install only into an installed Exomina (C:\\Program Files\\Exomina layout), not a development or portable copy.',lastResult};
    if(!await exists(this.installer)||!await exists(this.runner))return {supported:false,reason:'This installation predates automatic updates. Install once with scripts\\install-windows.ps1; later updates install themselves.',lastResult};
    const [installed,local,remote]=await Promise.all([readStamp(this.appDir),readStamp(this.build),this.public.ready(this.feedUrl,{revalidate:revalidatePublic})]);
    const candidates=[];
    if(local&&localReleaseEligible(local,installed)&&await exists(path.join(this.build,'Exomina.exe')))candidates.push({staged:local,buildPath:this.build,source:'local'});
    if(remote&&releaseIsNewer(remote.release,installed))candidates.push({staged:remote.release,buildPath:remote.buildPath,source:'public'});
    candidates.sort((a,b)=>compareVersions(b.staged.version,a.staged.version)||Date.parse(b.staged.builtAt)-Date.parse(a.staged.builtAt));
    const holds=candidates.length?await readUpdateHolds(path.dirname(this.build)):[];
    const selected=candidates.find(candidate=>!holds.some(entry=>entry.id===candidate.staged.id)),staged=selected?.staged,available=!!selected;
    // A build the user declined, or that failed, is not retried on every launch; a newer package or "Restart and install" retries it.
    // Readiness establishes the handoff; a live runner or elevated installer
    // remains active regardless of how long consent, copying or verification takes.
    const pending=await readJson(path.join(this.stateDir,PENDING)),started=Date.parse(pending?.startedAt);
    const acknowledgement=await readJson(path.join(this.stateDir,READY));
    const [progress,watcher]=await Promise.all([readJson(path.join(this.stateDir,PROGRESS)),readJson(path.join(this.stateDir,WATCHER))]);
    const alive=pid=>{if(!Number.isInteger(pid)||pid<=0)return false;try{return this.isProcessAlive(pid);}catch{return false;}};
    const liveRunner=pending?.ready===true&&acknowledgement?.attemptId===pending.attemptId&&(acknowledgement.supervisorPid||acknowledgement.pid)===pending.pid&&alive(pending.pid);
    const starting=pending?.phase==='starting'&&Number.isFinite(started)&&Date.now()>=started&&Date.now()-started<this.readyTimeoutMs+2000&&(alive(pending.pid)||alive(pending.ownerPid));
    const validInstallation=value=>typeof value?.attemptId==='string'&&/^[a-f0-9-]{36}$/i.test(value.attemptId)&&typeof value.buildId==='string'&&/^[\w-]{8,64}$/.test(value.buildId)&&typeof value.phase==='string'&&!['installed','failed','declined','complete','done'].includes(value.phase)&&Number.isFinite(Date.parse(value.updatedAt));
    // The unelevated watcher is an independent fallback when progress writing
    // fails, or when its first record predates the elevated installer PID.
    const liveInstallation=[progress,watcher].find(value=>validInstallation(value)&&(!pending||(value.attemptId===pending.attemptId&&value.buildId===pending.buildId))&&alive(value.installerPid));
    const liveInstaller=!!liveInstallation;
    const inProgress=!!(liveRunner||starting||liveInstaller||(pending&&this.startingAttempt===pending.attemptId));
    // Copying must keep other launches out, but the newly installed build must
    // open its workspace while the supervisor waits for its health response.
    // Keep inProgress true so this does not permit a second installer/retry.
    let verifyingStartup=false;
    if(inProgress&&installed?.id===pending?.buildId&&pathsEqual(this.appDir,path.join(this.programHome,'App'))){
      const [report,challenge]=await Promise.all(['install-report.json','program-cleanup-pending.json'].map(name=>readJson(path.join(this.stateDir,name))));
      const matches=value=>value?.attemptId===pending.attemptId&&value?.buildId===installed.id;
      const control=report?.programCleanup,created=Date.parse(challenge?.createdAt),expiry=Date.parse(challenge?.expiresAt),now=Date.now();
      verifyingStartup=matches(report)&&report.ok===true&&matches(control)&&control.monitored===true&&alive(control.pid)&&
        matches(challenge)&&challenge.schema===1&&/^[a-f0-9]{32}$/.test(challenge.token||'')&&challenge.token===control.token&&
        Number.isFinite(created)&&Number.isFinite(expiry)&&created<=now&&now<expiry&&expiry-created<=180000&&
        ((matches(lastResult)&&lastResult.status==='verifying-startup')||(matches(watcher)&&watcher.phase==='verifying-startup'));
    }
    if(pending&&!inProgress){
      // A runner can finish its result before removing pending state. Preserve
      // that concrete outcome instead of replacing it with a generic crash.
      const sameAttempt=lastResult?.attemptId&&lastResult.attemptId===pending.attemptId&&lastResult.buildId===pending.buildId&&lastResult.status!=='verifying-startup';
      if(!sameAttempt){
        lastResult={buildId:pending.buildId,attemptId:pending.attemptId,status:'failed',message:'The previous updater stopped before it finished. Exomina has reopened; you can retry the update.',finishedAt:new Date().toISOString()};
        await writeFile(path.join(this.stateDir,RESULT),JSON.stringify(lastResult),{mode:0o600});
      }
      await rm(path.join(this.stateDir,PENDING),{force:true});
    }
    // An old failure notice is not the outcome of an installation still running.
    if(liveInstaller&&lastResult?.buildId===liveInstallation.buildId&&(!lastResult.attemptId||lastResult.attemptId===liveInstallation.attemptId))lastResult=null;
    const autoBlocked=!inProgress&&available&&lastResult?.buildId===staged.id&&lastResult.status!=='installed';
    const release=this.public.feedUrl===this.feedUrl&&releaseIsNewer(this.public.release,installed)?this.public.release:null;
    const merge=available?await this.merge.inspect({installed,staged,source:selected.source,buildPath:selected.buildPath}):null;
    return {supported:true,installed,staged:staged||null,available,autoBlocked,inProgress,verifyingStartup,installation:this.installPlan(),buildPath:selected?.buildPath||this.build,source:selected?.source,lastResult,merge,remote:{configured:!!this.feedUrl,feedUrl:this.feedUrl,release,checkedAt:this.public.checkedAt,progress:this.public.progress,downloadSupported:this.public.downloadSupported,reason:this.public.downloadSupported?'':PUBLIC_UPDATE_AUTHENTICATION_REQUIRED}};
  }
  /** Reads the result of the update that ran before this launch, once. */
  async takeResult(){
    if(!this.stateDir)return null;
    const file=path.join(this.stateDir,RESULT),value=await readJson(file);
    if(!value||value.seen||value.status==='verifying-startup')return null;
    await writeFile(file,JSON.stringify({...value,seen:true}),{mode:0o600}).catch(()=>{});
    return value;
  }
  /** Called after backend initialization, main-page load and a stable interval.
   * The elevated installer helper validates the process path/start time itself;
   * this record never supplies deletion targets or permission to start helpers.
   */
  async confirmStartup({now=Date.now(),pid=process.pid,rendererPid}={}){
    if(!this.packaged||!this.home||!this.stateDir||!pathsEqual(this.appDir,path.join(this.programHome,'App'))||!Number.isInteger(pid)||pid<=0||!Number.isInteger(rendererPid)||rendererPid<=0)return false;
    const file=path.join(this.stateDir,'program-cleanup-pending.json');
    const metadata=await lstat(file).catch(()=>null);if(!metadata?.isFile()||metadata.isSymbolicLink())return false;
    const challenge=await readJson(file),stamp=await readStamp(this.appDir);
    const created=Date.parse(challenge?.createdAt),expiry=Date.parse(challenge?.expiresAt);
    if(challenge?.schema!==1||!/^[a-f0-9]{32}$/.test(challenge.token||'')||challenge.buildId!==stamp?.id||!Number.isFinite(created)||!Number.isFinite(expiry)||now<created||now>=expiry||expiry-created>180000||expiry<=created)return false;
    await writePending(path.join(this.stateDir,'program-cleanup-health.json'),{schema:1,token:challenge.token,buildId:stamp.id,pid,rendererPid,ready:true,readyAt:new Date(now).toISOString()});
    return true;
  }
  /** Wait for the runner to acknowledge startup before allowing Exomina to quit. */
  launch(request={}){
    if(this.launchPromise)return this.launchPromise;
    const promise=this.launchAttempt(request);this.launchPromise=promise;
    const clear=()=>{if(this.launchPromise===promise)this.launchPromise=null;};
    promise.then(clear,clear);return promise;
  }
  async launchAttempt({conversationId,expectedBuildId,expectedReleaseId}={}){
    const current=await this.status();
    if(!current.supported)throw Error(current.reason);
    if(!current.available)throw Error('No downloaded or locally packaged update is ready to apply.');
    const selectedId=expectedReleaseId||(!current.merge?.required?expectedBuildId:null);
    if(selectedId&&current.staged?.id!==selectedId)throw Error('The staged update changed after restart approval. Review the new build before approving another restart.');
    if(this.public.work)throw Error('Wait for the update download to finish or cancel it before applying.');
    if(current.inProgress)return current;
    await this.merge.assertProgramUnmodified(current.installed);
    // The previous program stays on disk until the new one proves it can start.
    const installation=this.installPlan();
    let checked;
    if(current.source==='public'){
      checked=await this.public.ready(this.feedUrl);
      if(!checked||checked.release.id!==current.staged.id||checked.buildPath!==current.buildPath)throw Error('The public update changed or could not be authenticated. Download and verify it again.');
    }
    if(current.merge?.required){checked=await this.merge.approvedBuild(current);current.buildPath=checked.buildPath;current.staged=checked.staged;}
    if(expectedBuildId&&current.staged?.id!==expectedBuildId)throw Error('The prepared update differs from the approved build. Review it before approving another restart.');
    await assertUpdateReleased(path.dirname(this.build),current.buildPath,current.staged.id);
    // When running from Recovery, check the normal installation before closing
    // the working window. In a current-user installation, files that are only
    // missing (protection software can remove Exomina.exe) mark it damaged: the
    // installer moves it aside and rebuilds the rollback from this verified
    // recovery copy. Changed or added files are customizations and still stop
    // the update, as does damage the protected installer cannot repair.
    const canonical=path.join(installation.installHome,'App');
    if(!pathsEqual(this.appDir,canonical)&&await exists(canonical)){
      const repairable=installation.mode==='current-user';
      const rollback=await readStamp(canonical);
      if(rollback&&await exists(path.join(canonical,'Exomina.exe'))){
        try{await this.merge.assertProgramUnmodified(rollback,canonical,{required:true});}
        catch(error){if(error.code!=='PROGRAM_FILES_MISSING'||!repairable)throw error;}
      }else if(!repairable)throw Error('The installed program is incomplete. Exomina Recovery will stay open. Repair the installed program before applying an update.');
    }
    // Measure the final approved package after authentication and merge selection.
    // Keep the current source's destination and migration copy allowance.
    const size=await measureUpdatePackage(current.buildPath);
    if(size.complete!==true)throw Object.assign(Error('The update files could not be fully measured. Exomina will stay open. Check that the prepared update is readable, then try applying it again.'),{code:'UPDATE_SIZE_UNKNOWN'});
    await assertDiskSpace(installation.installHome,size.bytes*(installation.migrating?2:1),{label:'Installing this update'});
    if(!checked&&current.source==='local'&&current.staged.localQualification===1){
      checked=await verifyLocalReceipt(path.dirname(this.build),current.buildPath,current.staged.id);
    }
    this.launched=false;
    await mkdir(this.stateDir,{recursive:true});
    const pending=path.join(this.stateDir,PENDING);
    const record={buildId:current.staged.id,conversationId:conversationId||null,startedAt:new Date().toISOString(),attemptId:randomUUID(),phase:'starting',ownerPid:process.pid};
    this.startingAttempt=record.attemptId;
    try{await writePending(pending,record,{claim:true});}
    catch(error){
      this.startingAttempt=null;
      if(error.code==='EEXIST'){
        const active=await this.status();if(active.inProgress)return active;
        throw Error('Another update handoff changed state. Retry the update.');
      }
      throw error;
    }
    const build=current.buildPath;
    const {args,options}=updateHandoffCommand({supervisor:this.supervisor,installer:this.installer,build,installHome:installation.installHome,exe:this.exePath,stateDir:this.stateDir,buildId:current.staged.id,attemptId:record.attemptId,appPid:process.pid,
      currentUser:installation.mode==='current-user',profileHome:installation.profileHome,previousApp:installation.previousApp,receipt:checked?.receipt,receiptHash:checked?.receiptHash});
    let child;
    try{
      // Only the OS shell and the installed coordinator run before activation.
      // Neither one locks an Exomina image during the directory swap.
      child=this.spawnImpl(this.powershell,args,options);
      let failure,childExitCode,acknowledgement;
      child.on('error',e=>{failure=Error(`The updater could not start (${e.code||'process error'}).`);});
      // The coordinator relays itself out of the app's process job. Its original
      // process exits successfully before the replacement acknowledges readiness.
      child.on('exit',code=>{childExitCode=code;if(code!==0)failure=Error(`The updater exited before it was ready (code ${code}).`);});
      await writePending(pending,{...record,pid:child.pid});
      const deadline=Date.now()+this.readyTimeoutMs;
      while(true){
        if(failure)throw failure;
        const ready=await readJson(path.join(this.stateDir,READY));
        if(ready?.attemptId===record.attemptId&&ready.pid===child.pid){acknowledgement=ready;break;}
        if(Date.now()>=deadline)throw Error(childExitCode===0?'The updater exited before it was ready (code 0).':'The updater did not confirm startup. Exomina will stay open.');
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      await writePending(pending,{...record,phase:'ready',pid:acknowledgement.supervisorPid||child.pid,bootstrapPid:child.pid,ready:true});
      child.unref?.();this.launched=true;
      return current;
    }catch(error){
      child?.kill?.();
      const concrete=await readJson(path.join(this.stateDir,RESULT));
      if(concrete?.attemptId===record.attemptId&&concrete.buildId===record.buildId&&concrete.status==='failed'&&typeof concrete.message==='string'&&concrete.message){error=Error(concrete.message);}
      else await writeFile(path.join(this.stateDir,RESULT),JSON.stringify({buildId:record.buildId,attemptId:record.attemptId,status:'failed',message:error.message,finishedAt:new Date().toISOString()}),{mode:0o600});
      await rm(pending,{force:true});
      throw error;
    }finally{this.startingAttempt=null;}
  }
}
