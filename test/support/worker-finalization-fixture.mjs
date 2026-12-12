import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {EventEmitter, once} from 'node:events';
import {PassThrough} from 'node:stream';
import {Workers} from '../../desktop/workers.mjs';
import {WorkspaceTools} from '../../desktop/workspace-tools.mjs';

// Keep the watchdog independent of the clock used to exercise worker deadlines.
const watchdogTimeout = setTimeout, clearWatchdog = clearTimeout;

export function gate() { let release; const promise = new Promise(resolve => { release = resolve; }); return {promise, release}; }
export async function within(promise, ms = 500) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = watchdogTimeout(() => reject(Error('Worker fixture did not settle')), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearWatchdog(timer);
  }
}
export function fakeChild() {
  const child = new EventEmitter();
  Object.assign(child, {stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, kills: 0, unrefs: 0});
  child.kill = () => { child.kills++; return false; };
  child.unref = () => { child.unrefs++; };
  return child;
}
export async function workerFixture(t, {backend = 'ssh', stopGraceMs = 35, spawnJob} = {}) {
  const base = await mkdtemp(path.join(tmpdir(), 'exomina-worker-finalization-'));
  const events = [], jobs = [], cleanups = [], approvals = [], pendingCalls = [];
  const launches = new EventEmitter(), fixtureStop = new AbortController();
  let workers;
  t.after(async () => {
    fixtureStop.abort();
    workers?.close();
    if (!spawnJob) {
      for (const {child} of jobs) {
        child.emit('close', null, 'SIGTERM');
        child.stdout.destroy();
        child.stderr.destroy();
      }
      await within(Promise.allSettled(pendingCalls), 2000);
    }
    await rm(base, {recursive: true, force: true});
  });
  const project = path.join(base, 'project'), data = path.join(base, 'private'), installed = path.join(base, 'installed');
  for (const directory of [project, data, installed]) await mkdir(directory);
  const executable = path.join(installed, backend + '.exe'); await writeFile(executable, 'inert approved fixture runtime');
  const tools = new WorkspaceTools({dataDir: data, getSettings: () => ({workspace: project}), approve: async () => true});
  workers = new Workers({dir: path.join(data, 'workers'), workspaceTools: tools, ...(stopGraceMs === null ? {} : {stopGraceMs}),
    executableCandidates: () => [executable], approve: async request => { approvals.push(request); return true; }, emit: event => events.push(event),
    spawnImpl: (file, args, options) => {
      if (args.includes('rm') || args.includes('/pid')) { const child = fakeChild(); cleanups.push({file, args: [...args], child}); return child; }
      const child = spawnJob ? spawnJob(file, args, options) : fakeChild();
      const job = {file, args: [...args], options, child};
      jobs.push(job);
      launches.emit('job', job);
      return child;
    },
  });
  await workers.init();
  await workers.save(backend === 'docker' ? {id: 'fixture', name: 'Synthetic worker', backend, image: 'example.invalid/reviewed@sha256:' + 'a'.repeat(64)} : {id: 'fixture', name: 'Synthetic worker', backend, host: 'user@example.test', directory: '/srv/fixture'});
  events.length = 0;
  return {workers, events, jobs, cleanups, approvals, executable,
    async start({chat = 'origin', signal, timeoutSeconds = 20} = {}) {
      const listener = new AbortController();
      const launched = once(launches, 'job', {signal: listener.signal});
      const pending = workers.call(
        {action: 'run', id: 'fixture', command: 'SYNTHETIC ONLY', timeoutSeconds},
        chat, {signal: signal ?? fixtureStop.signal},
      );
      pendingCalls.push(pending);
      try {
        const launch = await within(Promise.race([launched, pending]), 2000);
        assert.ok(Array.isArray(launch), 'Worker settled without a launch');
        const [job] = launch;
        return {
          pending, child: job.child, job,
          id: [...workers.running.values()].find(job => job.conversationId === chat)?.id,
        };
      } finally {
        listener.abort();
      }
    },
  };
}
