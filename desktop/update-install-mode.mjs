import path from 'node:path';
import {createHash} from 'node:crypto';

// One program directory per existing profile. Profile storage never moves.
export function currentUserProgramHome(home,localAppData,{pathApi=path}={}){
  if(!home||!localAppData||!pathApi.isAbsolute(home)||!pathApi.isAbsolute(localAppData))throw Error('Windows could not locate the current-user update folder.');
  const identity=pathApi.resolve(home).replace(/[\\/]+$/,'').replaceAll('\\','/').toLowerCase();
  const key=createHash('sha256').update(identity).digest('hex').slice(0,16);
  return pathApi.join(localAppData,'Programs','Exomina',key);
}
export function updateInstallPlan({home,appDir,localAppData,platform=process.platform,pathApi=path}){
  if(platform!=='win32'||!localAppData)return {mode:'administrator',installHome:home};
  const target=currentUserProgramHome(home,localAppData,{pathApi});
  const parent=pathApi.dirname(appDir),name=pathApi.basename(appDir);
  const same=(a,b)=>pathApi.resolve(a).toLowerCase()===pathApi.resolve(b).toLowerCase();
  if(!/^App(?:\.previous-[a-f0-9]{32})?$/i.test(name)||!same(parent,home)&&!same(parent,target))throw Error('This program is outside its installed update layout. Repair the installation before updating.');
  return {mode:'current-user',installHome:target,profileHome:home,previousApp:appDir,migrating:!same(parent,target)};
}
export function updateRestartDetail(plan){
  return plan?.mode==='current-user'
    ?'Exomina restarts when this reply finishes. The update runs under your Windows account without a shell-command or administrator prompt. Program files use your local Programs folder; your existing chats, memory, sign-ins and workspace stay in place.'
    :'Exomina restarts when this reply finishes. Windows asks for administrator approval to replace the protected program files. Declining reopens the current version.';
}
