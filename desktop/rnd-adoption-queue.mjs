// One-Click R&D Adoption Queue with symlink/junction-safe path checks,
// unified diff preview, rollback-safe backups, scoped local-only git checkpoints,
// and optional targeted test qualification.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const BOOKKEEPING = /^(?:\.rnd-evidence|\.rnd-research|\.rnd-upstream)(?:\/|$)|^RND-[A-Z-]+\.md$/i;
const MAX_DIFF_BYTES = 512 * 1024;
const MAX_DIFF_LINES = 600;

/** Validates a relative POSIX file path for safe adoption (no traversal or absolute escapes). */
export function normalizeAdoptionPath(rel) {
  if (typeof rel !== 'string') throw Error('Choose a valid relative file path.');
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || /^[a-z]:/i.test(clean)) throw Error(`Invalid adoption path: ${rel}`);
  const parts = clean.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) throw Error(`Unsafe path traversal rejected: ${rel}`);
  if (BOOKKEEPING.test(clean)) throw Error(`R&D bookkeeping file cannot be adopted: ${clean}`);
  return clean;
}

function insideRoot(root, rel) {
  const normalized = normalizeAdoptionPath(rel);
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, ...normalized.split('/'));
  const relative = path.relative(resolvedRoot, full);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw Error(`Path escapes folder root: ${rel}`);
  }
  return { normalized, full, parts: normalized.split('/'), resolvedRoot };
}

/**
 * Walks every existing path segment under root (including parent directories)
 * with lstat so symlinks and Windows junctions cannot redirect reads, writes,
 * or deletions outside the approved root.
 */
async function assertPathSafeInsideRoot(root, rel) {
  const { normalized, full, parts, resolvedRoot } = insideRoot(root, rel);
  const realRoot = await realpath(resolvedRoot);
  let cursor = resolvedRoot;
  let leafInfo = null;
  for (let idx = 0; idx < parts.length; idx++) {
    cursor = path.join(cursor, parts[idx]);
    let info;
    try {
      info = await lstat(cursor);
    } catch (err) {
      if (err.code === 'ENOENT') {
        leafInfo = null;
        break;
      }
      throw err;
    }
    if (info.isSymbolicLink()) {
      throw Error(`Refusing symbolic link or junction in path: ${normalized}`);
    }
    const realCursor = await realpath(cursor);
    const relFromRealRoot = path.relative(realRoot, realCursor);
    if (!relFromRealRoot || relFromRealRoot.startsWith('..') || path.isAbsolute(relFromRealRoot)) {
      throw Error(`Resolved path escapes folder root: ${normalized}`);
    }
    if (idx === parts.length - 1) leafInfo = info;
    else if (!info.isDirectory()) {
      throw Error(`Expected directory along path: ${normalized}`);
    }
  }
  return { normalized, full, info: leafInfo };
}

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

/**
 * Aggregates R&D programs with ready-to-adopt files and detects cross-program overlaps.
 */
export function buildAdoptionQueue(programs = []) {
  const fileOwners = new Map();
  for (const program of Array.isArray(programs) ? programs : []) {
    for (const file of program?.adoption?.files || []) {
      if (!file?.path) continue;
      if (!fileOwners.has(file.path)) fileOwners.set(file.path, []);
      fileOwners.get(file.path).push({ id: program.id, name: program.name || 'R&D brief' });
    }
  }

  const units = [];
  for (const program of Array.isArray(programs) ? programs : []) {
    const files = (program?.adoption?.files || []).map(file => {
      const owners = fileOwners.get(file.path) || [];
      const overlaps = owners.filter(owner => owner.id !== program.id).map(owner => owner.name);
      return {
        ...file,
        overlaps,
        recommended: !file.selfChange && !file.sourceChangedSince && overlaps.length === 0,
      };
    });
    const doneTasks = (program?.tasks || []).filter(
      task => task?.status === 'done' && task.title !== 'Work recorded before task tracking'
    );
    if (!files.length && !doneTasks.length) continue;
    units.push({
      programId: program.id,
      name: program.name || 'R&D brief',
      sourceFolder: program.sourceFolder || '',
      workspace: program.workspace || '',
      checkedAt: program.adoption?.checkedAt || null,
      exact: program.adoption?.exact === true,
      conflicts: files.filter(f => f.sourceChangedSince).length,
      selfChanges: files.filter(f => f.selfChange).length,
      overlaps: files.filter(f => f.overlaps.length > 0).length,
      doneTasks: doneTasks.map(task => ({
        id: task.id,
        title: task.title,
        check: task.check || '',
        review: task.review || '',
        lastAt: task.lastAt || null,
      })),
      files,
    });
  }

  return {
    units,
    totalFiles: units.reduce((sum, u) => sum + u.files.length, 0),
    totalOverlaps: [...fileOwners.values()].filter(owners => owners.length > 1).length,
  };
}

/**
 * Simple, deterministic line-level diff preview between source and candidate file.
 */
export function computeLineDiff(beforeText, afterText, { maxLines = MAX_DIFF_LINES } = {}) {
  const a = beforeText === null ? [] : String(beforeText).replace(/\r\n/g, '\n').split('\n');
  const b = afterText === null ? [] : String(afterText).replace(/\r\n/g, '\n').split('\n');

  if (a.length * b.length > 2_000_000) {
    const out = [];
    const limit = Math.min(maxLines, Math.max(a.length, b.length));
    for (let i = 0; i < limit; i++) {
      if (a[i] === b[i]) out.push({ type: 'context', text: a[i] ?? '' });
      else {
        if (i < a.length) out.push({ type: 'remove', text: a[i] });
        if (i < b.length) out.push({ type: 'add', text: b[i] });
      }
    }
    return {
      lines: out.slice(0, maxLines),
      added: out.filter(l => l.type === 'add').length,
      removed: out.filter(l => l.type === 'remove').length,
      truncated: out.length >= maxLines || Math.max(a.length, b.length) > maxLines,
    };
  }

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const m = midA.length, n = midB.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const all = [];
  for (let i = Math.max(0, start - 3); i < start; i++) all.push({ type: 'context', text: a[i] });
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) { all.push({ type: 'context', text: midA[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { all.push({ type: 'remove', text: midA[i] }); i++; }
    else { all.push({ type: 'add', text: midB[j] }); j++; }
  }
  while (i < m) { all.push({ type: 'remove', text: midA[i++] }); }
  while (j < n) { all.push({ type: 'add', text: midB[j++] }); }
  const suffixEnd = Math.min(a.length, endA + 4);
  for (let k = endA + 1; k < suffixEnd; k++) all.push({ type: 'context', text: a[k] });

  const added = all.filter(l => l.type === 'add').length;
  const removed = all.filter(l => l.type === 'remove').length;
  const truncated = all.length > maxLines;
  return { lines: truncated ? all.slice(0, maxLines) : all, added, removed, truncated };
}

/**
 * Safely reads source vs candidate file (checking all parent segments for symlinks/junctions)
 * and returns a bounded diff preview.
 */
export async function previewAdoptionDiff({ workspace, sourceFolder, filePath }) {
  if (!workspace || !sourceFolder || !path.isAbsolute(workspace) || !path.isAbsolute(sourceFolder)) {
    throw Error('Choose absolute candidate and source folders.');
  }
  const [cand, src] = await Promise.all([
    assertPathSafeInsideRoot(workspace, filePath),
    assertPathSafeInsideRoot(sourceFolder, filePath),
  ]);
  if (!cand.info && !src.info) throw Error(`File not found in candidate or source: ${cand.normalized}`);
  if ((cand.info?.size || 0) > MAX_DIFF_BYTES || (src.info?.size || 0) > MAX_DIFF_BYTES) {
    return {
      path: cand.normalized,
      status: !src.info ? 'added' : !cand.info ? 'deleted' : 'modified',
      lines: [],
      added: 0,
      removed: 0,
      truncated: true,
      note: 'File exceeds inline preview size limit (512 KiB).',
    };
  }
  const beforeText = src.info ? await readFile(src.full, 'utf8') : null;
  const afterText = cand.info ? await readFile(cand.full, 'utf8') : null;
  const diff = computeLineDiff(beforeText, afterText);
  return {
    path: cand.normalized,
    status: !src.info ? 'added' : !cand.info ? 'deleted' : 'modified',
    ...diff,
  };
}

async function runGit(cwd, args) {
  const { stdout } = await execFileAsync('git', ['--literal-pathspecs', ...args], {
    cwd,
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return args.includes('-z') ? stdout : String(stdout || '').trim();
}

async function isGitRepo(sourceFolder) {
  try {
    return (await runGit(sourceFolder, ['rev-parse', '--is-inside-work-tree'])) === 'true';
  } catch {
    return false;
  }
}

/**
 * Creates a local-only git commit scoped strictly to the specified relative paths,
 * leaving any unrelated staged or unstaged user changes untouched.
 */
async function commitScopedPaths(sourceFolder, relPaths, message, copied = []) {
  if (!relPaths.length || !(await isGitRepo(sourceFolder))) {
    return { isRepo: false, commit: null, created: false };
  }
  // A copy can preserve both size and mtime. Force Git to hash the copied
  // tracked files before asking status, which may trust its cached metadata.
  if (copied.length) {
    const listed = await runGit(sourceFolder, ['ls-files', '-z', '--', ...copied]);
    const tracked = new Set(listed.split('\0'));
    const refresh = copied.filter(rel => tracked.has(rel));
    if (refresh.length) await runGit(sourceFolder, ['add', '--renormalize', '--', ...refresh]);
  }
  // An unsuccessful status read cannot establish a clean tree.
  const pathStatus = await runGit(sourceFolder, ['status', '--porcelain', '--', ...relPaths]);
  const headBefore = await runGit(sourceFolder, ['rev-parse', '--short', 'HEAD']).catch(() => null);
  if (!pathStatus) {
    return { isRepo: true, commit: headBefore, created: false };
  }
  // Stage only these exact paths, then commit ONLY these exact paths (--only).
  await runGit(sourceFolder, ['add', '-A', '--', ...relPaths]);
  const commitArgs = ['commit', '--only', '-m', message, '--', ...relPaths];
  try {
    await runGit(sourceFolder, commitArgs);
  } catch {
    await runGit(sourceFolder, [
      '-c', 'user.name=Exomina Checkpoint',
      '-c', 'user.email=local@exomina.invalid',
      ...commitArgs,
    ]);
  }
  const headAfter = await runGit(sourceFolder, ['rev-parse', '--short', 'HEAD']);
  return { isRepo: true, commit: headAfter, created: headAfter !== headBefore };
}

/**
 * Backs up target files (including rollback on mid-batch failure), creates scoped
 * local-only git checkpoints without sweeping unrelated dirty files, copies or
 * deletes selected candidate files into sourceFolder, and optionally runs matching
 * unit tests when explicitly enabled. Never pushes to any remote.
 */
export async function adoptSelectedFiles({
  workspace,
  sourceFolder,
  files = [],
  programName = 'R&D brief',
  backupRoot,
  runTests = false,
  createGitCheckpoints = true,
} = {}) {
  if (!workspace || !sourceFolder || !path.isAbsolute(workspace) || !path.isAbsolute(sourceFolder)) {
    throw Error('Choose absolute candidate and source folders.');
  }
  if (path.resolve(workspace) === path.resolve(sourceFolder)) {
    throw Error('Candidate and source folders must differ.');
  }
  const selected = [...new Set((Array.isArray(files) ? files : []).map(normalizeAdoptionPath))];
  if (!selected.length) throw Error('Select at least one changed file to adopt.');

  // Pre-validate every path and every parent directory segment before mutating anything.
  const plan = [];
  for (const rel of selected) {
    const [cand, src] = await Promise.all([
      assertPathSafeInsideRoot(workspace, rel),
      assertPathSafeInsideRoot(sourceFolder, rel),
    ]);
    if (!cand.info && !src.info) continue;
    plan.push({
      rel,
      candPath: cand.full,
      srcPath: src.full,
      action: !cand.info ? 'delete' : src.info ? 'modify' : 'add',
      hadSource: Boolean(src.info),
    });
  }
  if (!plan.length) throw Error('None of the selected files exist to adopt.');

  const safeName = String(programName || 'R&D brief').replace(/[\r\n]+/g, ' ').slice(0, 80);
  const relPaths = plan.map(item => item.rel);

  // 1. Scoped pre-adoption checkpoint (only commits selected paths if already modified, never sweeps unrelated work).
  const beforeGit = createGitCheckpoints
    ? await commitScopedPaths(sourceFolder, relPaths, `chore(rnd): pre-adoption checkpoint before ${safeName}`)
    : { isRepo: false, commit: null, created: false };

  // 2. Complete file backup with SHA-256 manifest + rollback records before modifying sourceFolder.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupBase = backupRoot || path.join(path.dirname(sourceFolder), '.exomina-rnd-backups');
  const backupDir = path.join(backupBase, `rnd-adopt-${stamp}`);
  await mkdir(backupDir, { recursive: true });
  const manifest = {
    createdAt: new Date().toISOString(),
    programName: safeName,
    sourceFolder,
    workspace,
    beforeCommit: beforeGit.commit,
    files: [],
  };

  for (const item of plan) {
    if (item.hadSource) {
      const data = await readFile(item.srcPath);
      const backupFile = path.join(backupDir, 'files', ...item.rel.split('/'));
      await mkdir(path.dirname(backupFile), { recursive: true });
      await writeFile(backupFile, data);
      item.backupFile = backupFile;
      manifest.files.push({ path: item.rel, action: item.action, existedBefore: true, previousSha256: sha256(data) });
    } else {
      item.backupFile = null;
      manifest.files.push({ path: item.rel, action: item.action, existedBefore: false, previousSha256: null });
    }
  }
  await writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  // 3. Apply candidate files with automatic rollback if any write or deletion fails mid-batch.
  const applied = [];
  try {
    for (const item of plan) {
      if (item.action === 'delete') {
        await rm(item.srcPath, { force: true });
      } else {
        await mkdir(path.dirname(item.srcPath), { recursive: true });
        await copyFile(item.candPath, item.srcPath);
      }
      applied.push(item);
    }
  } catch (applyError) {
    // Restore every already-mutated file back to its pre-adoption state.
    for (const item of [...applied].reverse()) {
      try {
        if (item.hadSource && item.backupFile) {
          await mkdir(path.dirname(item.srcPath), { recursive: true });
          await copyFile(item.backupFile, item.srcPath);
        } else if (!item.hadSource) {
          await rm(item.srcPath, { force: true });
        }
      } catch {
        // Backup directory remains intact on disk for manual recovery.
      }
    }
    throw Error(`Adoption aborted and rolled back cleanly: ${applyError.message}`);
  }
  const adopted = applied.map(item => ({ path: item.rel, action: item.action }));

  // 4. Scoped post-adoption local git checkpoint (commits only adopted files; never pushes).
  const afterGit = createGitCheckpoints
    ? await commitScopedPaths(
        sourceFolder,
        relPaths,
        `rnd: adopt ${adopted.length} file${adopted.length === 1 ? '' : 's'} from ${safeName}`,
        applied.filter(item => item.action === 'modify').map(item => item.rel)
      )
    : { isRepo: false, commit: null, created: false };

  // 5. Optional targeted test qualification (only runs when caller explicitly opted in).
  let testResult = { ran: false, passed: true, files: [], summary: runTests ? 'No matching test files selected.' : 'Test execution skipped (opt-in).' };
  if (runTests) {
    const candidateTests = new Set();
    for (const item of plan) {
      if (item.action !== 'delete' && /^test\/.+\.test\.mjs$/i.test(item.rel)) {
        candidateTests.add(item.rel);
      } else {
        const stem = path.basename(item.rel).replace(/\.[^.]+$/, '');
        const guessed = `test/${stem}.test.mjs`;
        try {
          const safe = await assertPathSafeInsideRoot(sourceFolder, guessed);
          if (safe.info) candidateTests.add(guessed);
        } catch {
          // Ignore unsafe or missing guessed test paths.
        }
      }
    }
    const testFiles = [...candidateTests].slice(0, 12);
    if (testFiles.length) {
      try {
        const { stdout, stderr } = await execFileAsync(process.execPath, ['--test', ...testFiles], {
          cwd: sourceFolder,
          windowsHide: true,
          timeout: 60_000,
          maxBuffer: 2 * 1024 * 1024,
        });
        const combined = `${stdout || ''}\n${stderr || ''}`.trim();
        testResult = {
          ran: true,
          passed: true,
          files: testFiles,
          summary: combined.split(/\r?\n/).filter(l => /ℹ (tests|pass|fail)/.test(l)).join(' · ') || 'Targeted tests passed.',
        };
      } catch (err) {
        const combined = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`.trim();
        testResult = {
          ran: true,
          passed: false,
          files: testFiles,
          summary: combined.split(/\r?\n/).slice(-8).join('\n').slice(0, 1200),
        };
      }
    }
  }

  return {
    adopted,
    backupDir,
    beforeCommit: beforeGit.commit,
    beforeCheckpointCreated: beforeGit.created,
    afterCommit: afterGit.commit,
    afterCheckpointCreated: afterGit.created,
    testResult,
  };
}
