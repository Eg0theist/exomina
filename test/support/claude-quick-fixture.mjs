import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {ProviderManager} from '../../desktop/providers.mjs';

export class QuickChild extends EventEmitter {
  constructor(){super();this.stdin=new PassThrough();this.stdout=new PassThrough();this.stderr=new PassThrough();this.exitCode=null;this.signalCode=null;}
  finish(code=0,signal=null){this.exitCode=code;this.signalCode=signal;this.emit('close',code,signal);}
  kill(){if(this.exitCode===null&&!this.signalCode)this.finish(null,'SIGTERM');}
}

/** Calls the real public oneShot entry. Only the native executable is synthetic.
 * An escaped close-handler throw is measured, then an injected child error ends
 * that failed baseline request; this does not turn the observation into a pass.
 */
export async function quickFixture(card){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'exomina-quick-completion-'));
  const events=[],calls=[],children=[],leases=[];let acquired=0,released=0,escaped=null,finishCount=0;
  let manager;
  manager=new ProviderManager({dataDir,workspace:dataDir,claudePath:process.execPath,isProviderEnabled:()=>true,
    getRuntimePath:async()=>{if(card.scenario==='shutdown-during-lookup')manager.close();return process.execPath;},
    emit:event=>events.push(event),spawnImpl:(executable,args,options)=>{
      calls.push({args:[...args],cwd:options.cwd,shell:options.shell});
      if(card.scenario==='spawn-failure')throw Error('Synthetic launch failure');
      const child=new QuickChild();children.push(child);
      child.stdin.once('finish',()=>queueMicrotask(()=>{
        if(card.scenario==='timeout')return;
        if(card.scenario==='stdout-error')child.stdout.emit('error',Error('Synthetic output failure'));
        if(card.scenario==='stderr-error')child.stderr.emit('error',Error('Synthetic stderr failure'));
        if(card.scenario==='child-error')child.emit('error',Error('Synthetic child failure'));
        child.stdout.write(card.wire??'');
        try{child.finish(card.code===undefined?0:card.code,card.signal??null);}
        catch(error){escaped=error.message;child.emit('error',Error('Synthetic containment after escaped close callback'));}
      }));
      return child;
    }});
  manager.adapters.clear();
  const auth=manager.claudeAuthTurn.bind(manager);
  manager.claudeAuthTurn=async()=>{const done=await auth();acquired++;leases.push(done);return ok=>{released++;done(ok);};};
  const cleanup=async()=>{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.finish();
    for(const done of leases)done(false);
    manager.close();await new Promise(resolve=>setImmediate(resolve));
    await rm(dataDir,{recursive:true,force:true});
  };
  return {manager,events,calls,children,dataDir,cleanup,observe:()=>({acquired,released,authHeld:!!manager.claudeAuthWait,escaped,finishCount}),
    async run(){
      const began=performance.now();
      const outcome=await manager.oneShot('claude','Synthetic background request',{timeout:card.scenario==='timeout'?20:1000})
        .then(text=>{finishCount++;return {resolution:'resolved',text};},error=>{finishCount++;return {resolution:'rejected',message:error.message};});
      // A second terminal event supplies a known exit after the synthetic
      // unknown-exit case; it must never settle the promise a second time.
      if(card.id==='unknown-exit')children[0].finish(0);
      if(card.scenario==='timeout'){
        const child=children[0];child.stdout.write(card.wire);child.finish();
      }
      await new Promise(resolve=>setImmediate(resolve));
      return {id:card.id,family:card.family,...outcome,...this.observe(),launchAttempts:calls.length,
        childCount:children.length,metadataRemaining:manager.metadataProcesses.size,runtimeRemaining:manager.runtimeChildren.size,
        emitted:events.length,elapsedMs:performance.now()-began};
    }};
}

export async function measureQuickCase(card){const f=await quickFixture(card);try{return await f.run();}finally{await f.cleanup();}}
export function expectedQuickOutcome(card,observed){
  return observed.escaped===null&&observed.finishCount===1&&observed.emitted===0&&observed.metadataRemaining===0&&observed.runtimeRemaining===0
    &&observed.launchAttempts===(card.noLaunch?0:1)&&observed.acquired===observed.released&&!observed.authHeld
    &&(card.reject?observed.resolution==='rejected':observed.resolution==='resolved'&&observed.text===card.text);
}
