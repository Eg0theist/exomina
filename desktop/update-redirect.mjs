import {readFile,lstat,open} from 'node:fs/promises';
import path from 'node:path';
import {currentUserProgramHome} from './update-install-mode.mjs';
import {compareVersions} from './public-updates.mjs';
import {plainPath} from './update-source.mjs';

const read=async file=>JSON.parse(await readFile(file,'utf8'));
/** Older desktop/pinned shortcuts keep working after the program moves. Only
 * a matching completed installation can redirect; pending/failed builds cannot. */
export async function currentUserRedirect({home,appDir,localAppData,stateDir,platform=process.platform}){
  if(platform!=='win32'||!home||!localAppData||!stateDir)return null;
  const programHome=currentUserProgramHome(home,localAppData);
  const target=path.join(programHome,'App');
  // A Recovery shortcut deliberately opens the retained program.
  if(/^App\.previous-[a-f0-9]{32}$/i.test(path.relative(programHome,appDir)))return null;
  if(path.resolve(appDir).toLowerCase()===target.toLowerCase())return null;
  try{
    await plainPath(target);await plainPath(path.join(stateDir,'last-update.json'));
    const [outcome,candidate,original,binding]=await Promise.all([read(path.join(stateDir,'last-update.json')),read(path.join(target,'exomina.build.json')),read(path.join(appDir,'exomina.build.json')),read(path.join(target,'exomina.paths.json'))]);
    if(outcome.status!=='installed'||candidate.id!==outcome.buildId||candidate.id===original.id||compareVersions(candidate.version,original.version)<0)return null;
    if(typeof binding.home!=='string'||path.resolve(target,binding.home).toLowerCase()!==path.resolve(home).toLowerCase())return null;
    const executable=path.join(target,'Exomina.exe'),metadata=await lstat(executable);
    if(!metadata.isFile()||metadata.isSymbolicLink()||metadata.nlink!==1)return null;
    // Windows can still list an executable after security software blocks opening it.
    const file=await open(executable,'r');
    await file.close();
    return executable;
  }catch{return null;}
}
