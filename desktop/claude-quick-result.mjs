/** Validate a completed tool-less Claude JSON reply. Legacy minimal results
 * remain supported, but declared discriminants and process status must agree.
 * Never include provider output in errors: this runs on background metadata.
 */
export function claudeQuickResult(stdout, {code, signal} = {}) {
  if (code !== 0 || signal) throw new Error('Claude quick request ended without successful process completion.');
  try {
    const result = JSON.parse(stdout.trim().split('\n').at(-1));
    if (!result || typeof result !== 'object' || Array.isArray(result)
        || typeof result.result !== 'string'
        || Object.hasOwn(result, 'type') && result.type !== 'result'
        || Object.hasOwn(result, 'subtype') && result.subtype !== 'success'
        || Object.hasOwn(result, 'is_error') && result.is_error !== false) throw new Error();
    return result.result;
  } catch {
    throw new Error('Claude quick request returned an invalid or failed result.');
  }
}
