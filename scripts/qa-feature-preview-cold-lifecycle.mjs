// QA ownership ledger. Failed or unresolved launches never authorize scratch removal.
// No retry, process search or force-kill fallback.
import assert from 'node:assert/strict';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function deadline(work,ms,label){let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}finally{clearTimeout(timer);}}
async function observeWriterGone(pid){
 const end=Date.now()+6000;
 while(true){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}
  if(Date.now()>=end)throw Error('Owned writer absence timed out');await wait(20);
 }
}
export class PreviewColdLifecycle{
 constructor({receipts=[],writerGone=observeWriterGone,timeoutMs=7000}={}){this.receipts=receipts;this.writerGone=writerGone;this.timeoutMs=timeoutMs;this.current=null;}
 get safeToRemove(){return this.receipts.every(receipt=>receipt.closed===true);}
 async open(launch,receipt){
  assert.equal(this.current,null,'Prior owned launch remains unresolved');
  this.receipts.push(receipt);receipt.attempted=true;
  let app;
  try{app=await launch();}catch(error){receipt.launchRejected=true;receipt.unresolved='Launch rejected; possible partial-launch ownership is unknown';throw error;}
  // Own the returned handle before calling any method on it.
  const owned={app,receipt,exited:null};this.current=owned;receipt.handleOwned=true;
  try{
   const child=app.process();receipt.launcherPid=child.pid;
   owned.exited=child.exitCode!==null||child.signalCode!==null?Promise.resolve().then(()=>{receipt.launcherExitObserved=true;}):new Promise(resolve=>child.once('exit',()=>{receipt.launcherExitObserved=true;resolve();}));
   receipt.writerPid=await app.evaluate(()=>process.pid);
   assert.ok(Number.isSafeInteger(receipt.writerPid)&&receipt.writerPid>0);
   child.stderr?.on('data',bytes=>{receipt.stderr=((receipt.stderr||'')+bytes).slice(-2500);});
   return owned;
  }catch(error){receipt.unresolved='Post-launch setup failed with owned handle retained';throw error;}
 }
 async close(){
  const owned=this.current;if(!owned)return;
  const {app,receipt,exited}=owned,problems=[];
  if(receipt.closeAttempted)throw Error('Owned close already attempted; unresolved handle retained without retry');
  receipt.closeAttempted=true;
  try{await deadline(app.evaluate(()=>qa.close()),this.timeoutMs,'Fixture drain');receipt.servicesDrained=true;}catch(error){problems.push(error.message);}
  try{await deadline(app.close(),this.timeoutMs,'Electron close');}catch(error){problems.push(error.message);}
  if(exited)try{await deadline(exited,this.timeoutMs,'Owned launcher exit');}catch(error){problems.push(error.message);}
  else problems.push('Owned launcher exit observation unavailable');
  if(receipt.writerPid)try{await this.writerGone(receipt.writerPid);receipt.writerAbsent=true;}catch(error){problems.push(error.message);}
  else problems.push('Owned writer identity unavailable');
  receipt.closed=problems.length===0&&receipt.servicesDrained===true&&receipt.launcherExitObserved===true&&receipt.writerAbsent===true;
  if(receipt.closed){delete receipt.unresolved;this.current=null;}
  else receipt.unresolved=problems.join('; ')||'Owned close incomplete';
  assert.equal(receipt.closed,true,receipt.unresolved);
 }
}
