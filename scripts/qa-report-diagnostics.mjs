// Synthetic rendered checks only. Spec reports assertion detail at suite end;
// this line can preserve a bounded failure snapshot when file output is forwarded.
// Node may still buffer behind earlier files. It cannot diagnose a crash or hang.
const prefix='QA_FAILURE ';
export const renderedDiagnosticMaxBytes=8192;
const clip=(value,size)=>typeof value==='string'?value.slice(0,size):undefined;
const flags=source=>Object.fromEntries(['servicesDrained','launcherExitObserved','writerAbsent','forcedQuitRequested'].filter(key=>typeof source?.[key]==='boolean').map(key=>[key,source[key]]));
const groups=report=>Object.fromEntries(['checks','controlCommit','liveLogic','stop','actionFeedback'].filter(key=>report?.[key]&&typeof report[key]==='object').map(key=>[key,Object.entries(report[key]).filter(([,value])=>value?.passed===true).slice(0,20).map(([name])=>clip(name,64))]));
const assertionSummary=error=>{
  if(error?.code!=='ERR_ASSERTION')return error?.stack||error?.message||String(error);
  // Report assertions often carry the whole serialized report as their message.
  // Preserve comparison metadata and call sites without copying that payload.
  const comparison=Object.fromEntries(['actual','expected'].filter(key=>error[key]===null||['boolean','number'].includes(typeof error[key])).map(key=>[key,error[key]]));
  const frames=typeof error.stack==='string'?error.stack.split('\n').filter(line=>/^\s+at /.test(line)).slice(0,5).join('\n'):'';
  return 'AssertionError [ERR_ASSERTION] '+clip(error.operator,64)+' '+JSON.stringify(comparison)+'\n'+frames;
};
export function renderedFailureDiagnostic(label,error,report={}){
  const snapshot={label:clip(label,96),snapshot:'assertion failure; not independent cleanup verification',
    assertion:clip(assertionSummary(error),1800),error:clip(report.error,1800),
    currentStage:clip(report.currentStage,96),attempt:report.controlCommitAttempt&&{attempt:Number.isFinite(report.controlCommitAttempt.attempt)?report.controlCommitAttempt.attempt:undefined,stage:clip(report.controlCommitAttempt.stage,96)},
    completed:groups(report),rendererErrors:Array.isArray(report.errors)?report.errors.slice(0,4).map(value=>clip(value,240)):undefined,
    closeError:clip(report.closeError,400),cleanupError:clip(report.cleanupError,400),process:flags(report.process),scratchRemoved:typeof report.scratchRemoved==='boolean'?report.scratchRemoved:undefined};
  const line = prefix + JSON.stringify(snapshot) + '\n';
  if (Buffer.byteLength(line) <= renderedDiagnosticMaxBytes) {
    return line;
  }
  // Leave room for the lifecycle fields even with JSON control escapes.
  const compact = {
    label: snapshot.label, snapshot: snapshot.snapshot,
    assertion: clip(snapshot.assertion, 256), error: clip(snapshot.error, 256),
    currentStage: snapshot.currentStage, attempt: snapshot.attempt,
    closeError: clip(snapshot.closeError, 128), cleanupError: clip(snapshot.cleanupError, 128),
    process: snapshot.process, scratchRemoved: snapshot.scratchRemoved, truncated: true,
  };
  return prefix + JSON.stringify(compact) + '\n';
}
// Wrap the unchanged assertions, including their async reopen/cleanup checks.
// Expected negative checks are silent when their outer assertions succeed.
export async function withRenderedFailureDiagnostics(report,verify,{label='Rendered check',write=line=>process.stderr.write(line)}={}){
  try{return await verify();}
  catch(error){
    let line;
    try{line=renderedFailureDiagnostic(label,error,report);}
    catch{line=prefix+'{"diagnosticUnavailable":true}\n';}
    // Never wait for an optional writer: a stalled diagnostic must not turn the
    // original assertion into a timeout. Consume asynchronous rejection only.
    try{Promise.resolve(write(line)).catch(()=>{});}catch{/* Preserve the assertion. */}
    throw error;
  }
}
