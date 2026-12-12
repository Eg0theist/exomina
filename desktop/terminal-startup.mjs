import path from 'node:path';
import {realpath,lstat} from 'node:fs/promises';
import {pathsEqual} from './path-policy.mjs';

const changed=()=>Object.assign(Error('The terminal workspace or starting folder changed or could not be verified. Review the folder and open a new terminal.'),{code:'TERMINAL_DIRECTORY_CHANGED'});
const absolute=value=>typeof value==='string'&&value.length>0&&value.length<=32768&&!value.includes('\0')&&path.isAbsolute(value);
const decimal=value=>typeof value==='string'&&/^(?:0|[1-9][0-9]{0,39})$/.test(value);
function identity(info){
  if(!info.isDirectory()||info.isSymbolicLink()||typeof info.dev!=='bigint'||info.dev<0n||typeof info.ino!=='bigint'||info.ino<=0n||typeof info.birthtimeNs!=='bigint'||info.birthtimeNs<=0n)throw changed();
  return {dev:String(info.dev),ino:String(info.ino),birthtimeNs:String(info.birthtimeNs)};
}
function directory(value){
  if(!value||!absolute(value.configured)||!absolute(value.canonical)||!decimal(value.dev)||!decimal(value.ino)||value.ino==='0'||!decimal(value.birthtimeNs)||value.birthtimeNs==='0')throw changed();
  return Object.freeze({configured:value.configured,canonical:value.canonical,dev:value.dev,ino:value.ino,birthtimeNs:value.birthtimeNs});
}
/** Comparison data, not authorization. Copy primitives before any await so the
 * authenticated transport and in-process caller cannot mutate pending checks. */
export function terminalStartupReceipt(value,{workspace,startDirectory}={}){
  if(!value||value.version!==1)throw changed();
  const receipt=Object.freeze({version:1,workspace:directory(value.workspace),startDirectory:directory(value.startDirectory)});
  for(const [key,expected] of Object.entries({workspace,startDirectory}))if(expected!==undefined&&(!absolute(expected)||!pathsEqual(expected,receipt[key].configured)&&!pathsEqual(expected,receipt[key].canonical)))throw changed();
  return receipt;
}
/** Observe both configured aliases and canonical directory identities. This is
 * substitution detection, not an atomic cwd handle or a monitor of running
 * shells. Directory content edits are intentionally allowed. */
export async function assertTerminalStartup(value,{workspace,startDirectory,validateDirectory=async()=>{}}={}){
  const receipt=terminalStartupReceipt(value,{workspace,startDirectory});
  try{
    for(const entry of [receipt.workspace,receipt.startDirectory]){
      if(!pathsEqual(await realpath(entry.configured),entry.canonical))throw changed();
      await validateDirectory(entry.canonical);
      const current=identity(await lstat(entry.canonical,{bigint:true}));
      if(current.dev!==entry.dev||current.ino!==entry.ino||current.birthtimeNs!==entry.birthtimeNs||!pathsEqual(await realpath(entry.canonical),entry.canonical)||!pathsEqual(await realpath(entry.configured),entry.canonical))throw changed();
    }
  }catch(error){if(error.code==='TERMINAL_DIRECTORY_CHANGED')throw error;throw Object.assign(changed(),{cause:error});}
  return receipt;
}
/** Capture before approval/loading and verify the complete observation before
 * accepting it. Filesystems without meaningful identity fail closed. */
export async function captureTerminalStartup({workspace,startDirectory,validateDirectory=async()=>{}}){
  try{
    const entries={};
    for(const [key,configured] of Object.entries({workspace,startDirectory})){
      if(!absolute(configured))throw changed();
      const canonical=await realpath(configured);
      entries[key]={configured:path.resolve(configured),canonical,...identity(await lstat(canonical,{bigint:true}))};
    }
    return await assertTerminalStartup({version:1,...entries},{workspace,startDirectory,validateDirectory});
  }catch(error){if(error.code==='TERMINAL_DIRECTORY_CHANGED')throw error;throw Object.assign(changed(),{cause:error});}
}
