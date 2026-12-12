// Frozen lifecycle families. Expectations describe host-observed outcomes, not SSH/Docker termination.
export const WORKER_FINALIZATION_FAMILIES = Object.freeze([
  'normal completion', 'explicit stop', 'abort', 'service close', 'deadline',
  'output overflow', 'process failure', 'stdout failure', 'stderr failure',
  'close/grace ordering', 'original-job ownership', 'late cleanup ownership',
]);
export const WORKER_OUTPUT_LIMIT = 512 * 1024;
export const WORKER_STOP_GRACE_MS = 5000;
