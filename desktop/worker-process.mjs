const ignoreError = () => {};
const errorText = error => String(error?.message || error || 'Unknown process error').slice(0, 2000);

/** Own one worker's local process observation. A returned receipt never proves
 * that a container or a remote process stopped. onStop keeps its original
 * executable/name checks and reports cleanup dispatch, not cleanup completion.
 */
export function observeWorkerProcess({child, onStop, timeoutMs, outputLimit, stopGraceMs = 5000, signal}) {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  let output = '', truncated = false, reason = null, failure = null, finalized = false;
  let closeObserved = false, exitCode = null, exitSignal = null, cleanupPending = false;
  let cleanup = {status: 'not-requested'}, stopError = '', timer, grace;
  const observedErrors = []; let observedErrorCount = 0;

  const reportCleanup = update => {
    if (finalized) return;
    if (update.stopError) stopError = errorText(update.stopError);
    if (update.error) cleanup = {status: 'failed', error: errorText(update.error)};
  };
  const finalize = () => {
    if (finalized) return;
    finalized = true;
    clearTimeout(timer); clearTimeout(grace);
    signal?.removeEventListener('abort', abort);
    child.stdout.removeListener('data', read); child.stderr.removeListener('data', read);
    child.removeListener('close', closed);
    for (const target of [child, child.stdout, child.stderr]) {
      target.on('error', ignoreError);
      target.removeListener('error', target === child ? processError : target === child.stdout ? stdoutError : stderrError);
    }
    const result = {
      exitCode: closeObserved ? exitCode : Number.isInteger(child.exitCode) ? child.exitCode : null,
      signal: closeObserved ? exitSignal : typeof child.signalCode === 'string' ? child.signalCode : null,
      output, truncated, timedOut: reason === 'timeout', cancelled: reason === 'cancelled',
      outputClosed: closeObserved,
      ...(reason ? {stopReason: reason, cleanup: {...cleanup}} : {}),
      ...(stopError ? {stopError} : {}),
      ...(observedErrorCount ? {observedErrors: observedErrors.map(error => ({...error})), observedErrorCount, errorsTruncated: observedErrorCount > observedErrors.length} : {}),
      ...(cleanup.error ? {cleanupError: cleanup.error} : {}),
      ...(!closeObserved || cleanupPending ? {abandoned:
        (!closeObserved ? 'The worker did not report closed output before the stopping grace expired. Termination is unconfirmed; captured output may be incomplete.' : '') +
        (cleanupPending ? (closeObserved ? '' : ' ') + 'Cleanup verification or dispatch is still pending for this original job; cleanup is unconfirmed.' : '')} : {}),
    };
    output = ''; // Passive late-error listeners must not retain the captured text.
    if (!closeObserved) {
      // Detach only our read handles. This does not kill descendants or establish
      // physical draining. Error listeners remain to contain late native errors.
      for (const stream of [child.stdout, child.stderr]) try { stream.destroy(); } catch {}
      try { child.unref?.(); } catch {}
    }
    if (failure) {
      const details = [result.abandoned, stopError && 'Stop request failed: ' + stopError, cleanup.error && 'Cleanup failed: ' + cleanup.error,
        observedErrorCount > 1 && 'Additional process/pipe errors were observed: ' + observedErrors.slice(1).map(item => item.source + ': ' + item.message).join('; ')].filter(Boolean).join(' ');
      const error = Error('Worker process or output failed: ' + errorText(failure) + (details ? ' ' + details.slice(0, 3000) : ''));
      error.workerResult = result;
      reject(error);
    } else resolve(result);
  };
  const completeIfReady = () => { if (closeObserved && !cleanupPending) finalize(); };
  const stop = (cause = 'cancelled', error) => {
    if (finalized || reason) return;
    reason = cause; failure = error || null;
    clearTimeout(timer);
    cleanupPending = true; cleanup = {status: 'pending'};
    // Set state and deadline before invoking adapters: kill can synchronously
    // throw, emit an error or close. Repeated stops cannot extend this grace.
    grace = setTimeout(finalize, stopGraceMs);
    let request;
    try { request = onStop(reportCleanup); }
    catch (error) { reportCleanup({error}); }
    Promise.resolve(request).then(result => {
      if (finalized) return;
      cleanupPending = false;
      if (cleanup.status !== 'failed') cleanup = {status: result?.status || 'not-applicable'};
      completeIfReady();
    }, error => {
      if (finalized) return;
      cleanupPending = false; reportCleanup({error}); completeIfReady();
    });
  };
  function read(chunk) {
    if (finalized || closeObserved) return;
    const text = String(chunk), remaining = outputLimit - output.length;
    output += text.slice(0, Math.max(0, remaining));
    if (text.length > remaining) { truncated = true; stop('output-limit'); }
  }
  const fail = (source, error) => {
    if (finalized) return;
    observedErrorCount++;
    if (observedErrors.length < 8) observedErrors.push({source, message: errorText(error)});
    // Retain new observations even when the initiating stop cause already won.
    stop('error', error);
  };
  const processError = error => fail('process', error), stdoutError = error => fail('stdout', error), stderrError = error => fail('stderr', error);
  const abort = () => stop('cancelled');
  child.on('error', processError); child.stdout.on('error', stdoutError); child.stderr.on('error', stderrError);
  const closed = (code, signal) => {
    if (finalized) return;
    closeObserved = true; exitCode = Number.isInteger(code) ? code : null;
    exitSignal = typeof signal === 'string' ? signal : null;
    completeIfReady();
  };
  child.once('close', closed);
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', read); child.stderr.on('data', read);
  timer = setTimeout(() => stop('timeout'), timeoutMs);
  signal?.addEventListener('abort', abort, {once: true});
  if (signal?.aborted) abort();
  return {promise, stop};
}
