import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';

const lifecycles=new WeakMap();
let installedVersion;
function nativeVersion(){
  if(installedVersion===undefined){try{installedVersion=createRequire(import.meta.url)('@lydell/node-pty/package.json').version;}catch{installedVersion=null;}}
  return installedVersion;
}

/** Capture only the exact resources owned at spawn. No PID discovery and no
 * native-handle cleanup is performed after the public (output-drained) exit. */
export function capturePtyLifecycle(pty,{platform=process.platform,version,backend='unknown'}={}){
  if(lifecycles.has(pty))return;
  const state={exited:false,releaseAttempted:false,connectionDisposed:false,stopPromise:null,nativeStopAttempted:false,resources:null,warnings:[]};
  lifecycles.set(pty,state);
  if(platform!=='win32'||pty.remote||!pty._agent)return;
  const agent=pty._agent,connection=agent._conoutSocketWorker,worker=connection?._worker,input=agent._inSocket,output=agent._outSocket;
  // Backend is supplied by our spawn site, not guessed from private flags:
  // the installed distribution omits the flags present in upstream source.
  if(backend!=='windows-conpty'||(version??nativeVersion())!=='1.1.0'||agent._useConpty===false||agent._useConptyDll===true||
    typeof connection?.dispose!=='function'||typeof worker?.terminate!=='function'||
    typeof input?.destroy!=='function'||typeof output?.destroy!=='function'){
    state.warnings.push('Terminal adapter resource cleanup is unavailable for this backend.');return;
  }
  state.resources={connection,dispose:connection.dispose.bind(connection),worker,input,output,
    destroyInput:input.destroy.bind(input),destroyOutput:output.destroy.bind(output),
    close:typeof pty._close==='function'?pty._close.bind(pty):null,
    nativeKill:typeof agent._ptyNative?.kill==='function'?agent._ptyNative.kill.bind(agent._ptyNative):null,handle:agent._pty};
}
function stateFor(pty){capturePtyLifecycle(pty);return lifecycles.get(pty);}
function attempt(state,label,action){
  try{const pending=action();if(pending&&typeof pending.then==='function')Promise.resolve(pending).catch(()=>{state.warnings.push(label);});}
  catch{state.warnings.push(label);}
}
function disposeConnection(state){
  if(state.connectionDisposed||!state.resources)return;
  state.connectionDisposed=true;
  attempt(state,'Terminal output worker disposal failed.',state.resources.dispose);
}

/** Called at the start of the owner's public-exit callback, before callbacks
 * can reenter Stop. Output already delivered stays in the owner's transcript.
 * A failure on one resource must not suppress the other releases/bookkeeping. */
export function ptyDidExit(pty){
  const state=stateFor(pty);state.exited=true;
  if(!state.releaseAttempted){
    state.releaseAttempted=true;
    if(state.resources){disposeConnection(state);attempt(state,'Terminal input socket disposal failed.',state.resources.destroyInput);attempt(state,'Terminal output socket disposal failed.',state.resources.destroyOutput);}
  }
  return ptyResourceStatus(pty);
}
export function ptyResourceStatus(pty){
  const state=lifecycles.get(pty);
  return state?{exited:state.exited,supported:!!state.resources,nativeStopSupported:nativeStopSupported(state.resources),releaseAttempted:state.releaseAttempted,warnings:[...state.warnings]}:null;
}
const nativeStopSupported=resources=>!!(resources?.close&&resources.nativeKill&&Number.isSafeInteger(resources.handle)&&resources.handle>=0);
export function terminatePtyTree(pid,{spawnProcess=spawn}={}){
  return new Promise((resolve,reject)=>{
    const killer=spawnProcess(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});
    killer.once('error',reject);killer.once('exit',(code,signal)=>{
      if(code===0&&!signal)resolve();
      else reject(Error('The terminal process tree did not close (taskkill '+(signal||'exit '+code)+').'));
    });
  });
}

/** One Stop request per owned PTY, including overlap with its natural exit.
 * The live Stop path retains the pinned native close needed on Windows. The
 * asynchronous tree stop must not resume native killing after public exit. */
export function stopOwnedPty(pty,{platform=process.platform,killTree=terminatePtyTree}={}){
  const state=stateFor(pty);
  if(state.exited)return Promise.resolve();
  if(state.stopPromise)return state.stopPromise;
  state.stopPromise=Promise.resolve().then(async()=>{
    if(state.exited)return;
    if(pty.remote)return pty.kill();
    if(platform==='win32'&&Number.isInteger(pty.pid)&&pty.pid>0){
      await killTree(pty.pid);
      if(state.exited)return;
      const resources=state.resources;
      if(nativeStopSupported(resources)){
        // _close itself may have partial effects before throwing.
        state.nativeStopAttempted=true;
        resources.close();
        if(state.exited)return;
        resources.input.readable=false;resources.output.readable=false;
        try{resources.nativeKill(resources.handle);}finally{disposeConnection(state);}
        return;
      }
    }
    if(!state.exited){state.nativeStopAttempted=true;await pty.kill();}
  }).catch(error=>{
    if(state.exited)return;
    // A failed tree request may be tried again explicitly. Once native close
    // was attempted, do not risk double-closing its console on another Stop.
    if(!state.nativeStopAttempted&&!state.exited)state.stopPromise=null;
    throw error;
  });
  return state.stopPromise;
}
