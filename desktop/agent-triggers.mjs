import {archives,archive,forgetArchive,missingArchiveRows} from './automation-archive.mjs';
import {workflowUnresolved} from './workflow-journal.mjs';
// Foundation of the always-on agent: event triggers that start an existing Workbench task.
// A trigger watches a folder the user chose. Changes are collected for a short while,
// then the local decision layer (Tier 1/2, processor only) may skip clearly irrelevant
// events, a daily budget caps how many runs can start, and everything lands in a review
// inbox where the user's feedback becomes the decision layer's training data.
// Off by default. Runs are ordinary background tasks: they cannot approve risky actions.
import {randomUUID} from 'node:crypto';
import {watchVerifiedFolder} from './verified-folder-watch.mjs';
import path from 'node:path';
import {fileFilter} from './trigger-file-filter.mjs';
import {normalizeAgentSettings} from './decision-settings.mjs';
import {assertTaskProject, taskProjectMissing} from './task-project.mjs';
import {bindSources, checkSources, sourceBlocked} from './automation-source-binding.mjs';

const SETTLE_MS = 30_000;       // collect a burst of file changes (a copy, a save) into one event
const MAX_BATCH_MS = 120_000;  // continuously changing folders still produce a bounded batch
const MAX_FILES = 40;           // names listed per event
const MAX_UNNAMED = 1_000_000;  // notification count, not a count of files or changes
const INBOX_MAX = 200;
const OBSERVATION_MAX = 20;     // separate retention: diagnostics cannot evict run/review records
const MAX_TRIGGERS = 20;
const SKIP_CONFIDENCE = 0.85;   // the local check may only skip an event when it is this sure
const IGNORED = /(^|[\\/])(~\$|\.~lock|desktop\.ini$|thumbs\.db$)|\.(tmp|part|crdownload|swp)$/i;

const line = (value, max) => String(value || '').replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, max);
const dayKey = date => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
export const agentGate = trigger => `agent.${trigger.id}`;

function retainInbox(rows) {
  // Running claims keep their ordinary slots until the task settles.
  let reports = INBOX_MAX - rows.filter(row => row.status === 'running').length;
  let observations = OBSERVATION_MAX;
  if (reports < 0) {
    throw Error('Wait for running triggers to finish before adding inbox items.');
  }
  return rows.filter(row => {
    if (row.status === 'running') {
      return true;
    }
    const kind = row.observation?.kind;
    if (kind === 'unnamed' || kind === 'watch-error') {
      return observations-- > 0;
    }
    return reports-- > 0;
  });
}

// Shared with the trigger callback; matching has no recursive regexp backtracking.
export {fileFilter} from './trigger-file-filter.mjs';

export function validateTrigger(input, {schedules = []} = {}) {
  const name = line(input.name, 80);
  if (!name) throw Error('Name the trigger.');
  if (typeof input.folder !== 'string' || !path.isAbsolute(input.folder)) throw Error('Choose a folder to watch.');
  if (!schedules.some(task => task.id === input.taskId)) throw Error('Choose the Workbench task this trigger starts.');
  return {name, folder: input.folder, taskId: input.taskId, filter: line(input.filter, 200), condition: line(input.condition, 300), enabled: input.enabled !== false};
}

/** The text the decision layer and the task see for one event. Pure. */
export function describeEvent(trigger, files) {
  const shown = files.slice(0, MAX_FILES);
  return `Files changed in ${trigger.folder}:\n${shown.map(file => '- ' + file).join('\n')}${files.length > shown.length ? `\n(and ${files.length - shown.length} more)` : ''}`;
}

export class AgentTriggers {
  #closed = false;
  #pendingClaims = new Map();
  #closeSave;

  /**
   * @param {object} options
   * @param {object} options.store App store (settings.agent, agentTriggers, agentInbox, schedules).
   * @param {Function} options.runTask (taskId, extraPrompt) => {conversationId, error}
   * @param {Function} [options.decisions] () => DecisionLayer, or null when local decisions are off.
   * @param {Function} [options.sourceState] (trigger) => [{kind,id,version,available}]; optional host source identities.
   */
  constructor({store, runTask, decisions = () => null, cleanup = decisions, emit = () => {}, watch = watchVerifiedFolder, clock = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout, sourceState}) {
    Object.assign(this, {store, runTask, decisions, cleanup, emit, watch, clock, setTimer, clearTimer, sourceState});
    this.watchers = new Map();   // trigger id -> {watcher, files:Set, timer}
    this.unconfirmedObservations = new Set(); // process-local save acknowledgments, never stored
    this.mutations = Promise.resolve();
  }

  settings() { return normalizeAgentSettings(this.store.state.settings.agent); }
  triggers() { return this.store.state.agentTriggers ||= []; }
  inbox() { return this.store.state.agentInbox ||= []; }
  task(trigger) { return trigger && (this.store.state.schedules || []).find(task => task.id === trigger.taskId); }
  hasTask(trigger) { return !!this.task(trigger); }
  taskReady(trigger) { const task = this.task(trigger); return !!task && !taskProjectMissing(this.store.state, task); }
  eligible(trigger) {
    return !this.#closed && !!trigger && this.settings().enabled && trigger.enabled
      && this.triggers().find(item => item.id === trigger.id) === trigger
      && this.taskReady(trigger);
  }
  view() { return {settings: this.settings(), triggers: this.triggers().map(trigger => ({...trigger, taskMissing:!this.hasTask(trigger), projectMissing:taskProjectMissing(this.store.state, this.task(trigger))})), inbox: this.inbox().slice(0, 50).map(item => this.unconfirmedObservations.has(item.id) ? {...item, persistenceUnconfirmed:true, reason:item.reason+' The initial save of this notice was not confirmed.'} : item), runsToday: this.runsToday(), watching: [...this.watchers].filter(([,entry])=>entry.watcher?.active!==false).map(([id])=>id)}; }

  runsToday() {
    const today = dayKey(this.clock());
    return this.store.state.agentUsage?.day === today ? this.store.state.agentUsage.started : 0;
  }

  async save() {
    await this.store.save();
    if (!this.#closed) {
      this.emit({type: 'agent.changed'});
    }
  }

  mutate(work) { const result = this.mutations.catch(() => {}).then(work); this.mutations = result; return result; }
  saveTrigger(input) { return this.mutate(() => this.updateTrigger(input)); }
  async updateTrigger(input) {
    const previous = input.id ? this.triggers().find(item => item.id === input.id) : null;
    if (input.id && !previous) throw Error('Trigger not found.');
    if (!previous && this.triggers().length >= MAX_TRIGGERS) throw Error(`Use at most ${MAX_TRIGGERS} triggers.`);
    const item = {...previous, ...validateTrigger(input, {schedules: this.store.state.schedules || []}), id: previous?.id || randomUUID(), version:randomUUID()};
    if (item.enabled) assertTaskProject(this.store.state, this.task(item));
    // Saving an enabled trigger is the explicit enable: bind current sources and re-arm.
    if (item.enabled) { delete item.needsSourceReview; if (this.sourceState) item.sourceBinding = await bindSources(this.sourceState, item); }
    if (previous && (previous.condition !== item.condition || previous.filter !== item.filter || previous.folder !== item.folder))
      await this.cleanup()?.forgetSource('agent:' + item.id);
    // Task removal may have completed while learned examples were being cleared.
    // Do not publish an edit which would restore a removed task's active binding.
    if (!this.hasTask(item)) throw Error('Choose the Workbench task this trigger starts.');
    if (item.enabled) assertTaskProject(this.store.state, this.task(item));
    this.store.state.agentTriggers = [...this.triggers().filter(other => other.id !== item.id), item];
    await this.save(); this.refresh();
    return item;
  }

  removeTrigger(id) { return this.mutate(() => this.deleteTrigger(id)); }
  async deleteTrigger(id) {
    this.assertArchiveIdle(id);
    await this.cleanup()?.forgetSource('agent:' + id);
    this.assertArchiveIdle(id);
    const item=this.triggers().find(t=>t.id===id);if(item)archive(this.store.state,'triggers',item,this.inbox().filter(r=>r.triggerId===id),+this.clock());
    this.store.state.agentTriggers = this.triggers().filter(item => item.id !== id);
    await this.save(); this.refresh();
  }

  listArchives(){return structuredClone(archives(this.store.state,'triggers',+this.clock()));}
  assertArchiveIdle(id,definition=this.triggers().find(t=>t.id===id)||this.listArchives().find(t=>t.id===id)?.definition){
    if(this.inbox().some(r=>r.triggerId===id&&r.status==='running'))throw Error('Wait for related work to finish.');
    const task=this.task(definition);
    if(task?.recoveryRequired)throw Error('Review recovered delivery history first.');
    if((this.store.state.workflowRuns||[]).some(r=>r.taskId===definition?.taskId&&workflowUnresolved(r)))throw Error('Resolve unfinished workflow first.');
  }
  restoreTrigger(id){return this.mutate(async()=>{
    if(this.triggers().some(t=>t.id===id))throw Error('A trigger with this identity already exists.');
    const saved=this.listArchives().find(x=>x.id===id);if(!saved)throw Error('Archived trigger not found.');
    this.assertArchiveIdle(id,saved.definition);
    if(this.triggers().length>=MAX_TRIGGERS)throw Error('Trigger limit reached.');
    const item={...saved.definition,enabled:false};
    const inbox = this.inbox();
    const older = missingArchiveRows(inbox,saved.history);
    this.store.state.agentInbox = retainInbox([...inbox, ...older]);
    this.store.state.agentTriggers=[...this.triggers(),item];forgetArchive(this.store.state,'triggers',id);
    await this.save();this.refresh();return item;
  });}
  permanentlyDeleteTrigger(id){return this.mutate(async()=>{
    this.assertArchiveIdle(id);
    await this.deleteTrigger(id);
    forgetArchive(this.store.state,'triggers',id);
    this.store.state.agentInbox=this.inbox().filter(r=>r.triggerId!==id);
    await this.save();
  });}

  /** Starts or stops folder watchers to match the settings. Safe to call any time. */
  refresh() {
    if (this.#closed) {
      return;
    }
    const on = this.settings().enabled;
    const wanted = new Map(on ? this.triggers().filter(item => item.enabled && this.taskReady(item)).map(item => [item.id, item]) : []);
    for (const [id, entry] of this.watchers) {
      const trigger = wanted.get(id);
      if (!trigger || trigger !== entry.trigger || this.task(trigger) !== entry.task) { this.stopWatcher(id); }
    }
    for (const [id, trigger] of wanted) {
      if (this.watchers.has(id)) continue;
      try {
        const entry = {folder: trigger.folder, trigger, task:this.task(trigger), files: new Set(), omitted:false, firstAt:null, timer: null, unnamed:null, unnamedTimer:null, verifyingBatches:new Set(), watcher: null};
        // A callback already queued by a removed task must not be redirected to
        // this trigger ID after the saved configuration is rebound to a new task.
        const current = () => this.watchers.get(id) === entry && this.task(trigger) === entry.task && this.eligible(trigger);
        entry.watcher = this.watch(trigger.folder, {recursive: true, persistent: false}, (_type, name) => { if (current()) this.noticed(id, name); });
        entry.watcher.on?.('error', error => { if (current()) this.watchFailed(id, error); });
        entry.watcher.on?.('ready', () => { if (current()) this.emit({type:'agent.changed'}); });
        this.watchers.set(id, entry);
      } catch (error) { this.watchFailed(id, error); }
    }
  }

  stopWatcher(id) {
    const entry = this.watchers.get(id);
    if (!entry) return;
    if (entry.timer) this.clearTimer(entry.timer);
    if (entry.unnamedTimer) this.clearTimer(entry.unnamedTimer);
    entry.unnamed = null;
    entry.unnamedTimer = null;
    try { entry.watcher?.close(); } catch {}
    this.watchers.delete(id);
  }

  stop() { for (const id of [...this.watchers.keys()]) this.stopWatcher(id); }

  close() {
    if (this.#closed) {
      return this.#closeSave;
    }
    this.#closed = true;
    this.stop();
    if (!this.#pendingClaims.size) {
      return;
    }
    const usage = this.store.state.agentUsage;
    for (const [entry, charged] of this.#pendingClaims) {
      entry.status = 'cancelled';
      entry.reason = 'Exomina closed before this trigger could start its task.';
      delete entry.runStarted;
      if (charged === usage) {
        usage.started--;
      }
    }
    this.#pendingClaims.clear();
    // A snapshot save can share a failed batch. Queue the cancellation after it settles.
    this.#closeSave = this.store.queue.catch(() => {}).then(() => this.save());
    return this.#closeSave;
  }

  watchFailed(id, error) {
    const pending = this.watchers.get(id);
    const trigger = this.triggers().find(item => item.id === id);
    if (!trigger || !this.eligible(trigger) || pending && (pending.trigger !== trigger || this.task(trigger) !== pending.task)) return;
    // Capture pending and verified-but-undispatched batches, excluding runs
    // already handed to Workbench.
    const waiting=[...(pending?.verifyingBatches || [])];
    const allFiles=[...new Set([...(pending?.files || []),...waiting.flatMap(batch=>batch.files)])];
    const files=allFiles.slice(0,MAX_FILES), omitted=pending?.omitted===true||waiting.some(batch=>batch.omitted)||allFiles.length>MAX_FILES;
    const unnamed = pending?.unnamed ? {...pending.unnamed} : null;
    this.stopWatcher(id);
    // Stop locally before any save; a normal refresh must not bind a replacement
    // directory. Only an explicit saved enable creates a new watch.
    const rootUnverified=error?.code==='watchedFolderUnverified';
    if(rootUnverified)trigger.enabled=false;
    const observation = {kind:'watch-error', ...(rootUnverified?{rootUnverified:true}:{}), folder:trigger.folder, filesOmitted:omitted, unnamedNotifications:unnamed?.notifications || 0, ...(unnamed ? {countLimited:unnamed.countLimited, firstObservedAt:unnamed.firstObservedAt, lastObservedAt:unnamed.lastObservedAt} : {})};
    const reason = `Could not watch the folder: ${String(error.message).replace(/[.!?]+$/,'')}. Folder watching has stopped.`
      +(files.length ? ' The listed pending matching notifications were not dispatched.' : '')
      +(omitted ? ' Additional pending matching filenames were omitted from the bounded list.' : '')
      +(unnamed ? ` ${this.unnamedDescription(unnamed)} No task was started for those unnamed notifications.` : '');
    this.addObservation({triggerId:id, triggerVersion:trigger.version, triggerName:trigger.name, status:'failed', files, observation, reason}).catch(() => {});
  }

  unnamedDescription(pending) {
    return `The folder watcher reported ${pending.countLimited ? 'at least ' : ''}${pending.notifications} notification${pending.notifications === 1 ? '' : 's'} without a filename; the trigger filter could not be checked for them.`;
  }

  noticedUnnamed(id, entry, trigger) {
    const at = this.clock().toISOString();
    const pending = entry.unnamed ||= {notifications:0, countLimited:false, firstObservedAt:at, lastObservedAt:at};
    pending.notifications = Math.min(MAX_UNNAMED, pending.notifications + 1);
    pending.countLimited = pending.notifications === MAX_UNNAMED;
    pending.lastObservedAt = at;
    if (entry.unnamedTimer) return;
    // An independent fixed window: unknown names must not move a named batch's
    // debounce deadline, affect its local decision, or claim an automatic run.
    entry.unnamedTimer = this.setTimer(() => {
      if (entry.unnamed !== pending) return;
      entry.unnamedTimer = null;
      entry.unnamed = null;
      if (this.watchers.get(id) !== entry || this.triggers().find(item => item.id === id) !== trigger || this.task(trigger) !== entry.task || !this.eligible(trigger)) return;
      this.addObservation({triggerId:id, triggerVersion:trigger.version, triggerName:trigger.name, status:'failed',
        observation:{kind:'unnamed', folder:trigger.folder, unnamedNotifications:pending.notifications, countLimited:pending.countLimited, firstObservedAt:pending.firstObservedAt, lastObservedAt:pending.lastObservedAt},
        reason:this.unnamedDescription(pending)+' No task was started for those unnamed notifications. The watcher was left open.'}).catch(() => {});
    }, SETTLE_MS);
    entry.unnamedTimer?.unref?.();
  }

  async addObservation(item) {
    const id = randomUUID();
    // addInbox inserts synchronously before its first await. Callers have
    // already checked ownership and consumed this evidence exactly once.
    try { return await this.addInbox({...item, id}); }
    catch {
      if (this.inbox().some(entry => entry.id === id)) {
        this.unconfirmedObservations.add(id);
        this.emit({type:'agent.changed'});
      }
      return null; // do not retry an uncertain save
    }
  }

  noticed(id, name) {
    const entry = this.watchers.get(id);
    const trigger = this.triggers().find(item => item.id === id);
    if (!entry || entry.trigger !== trigger || this.task(trigger) !== entry.task || !this.eligible(trigger)) return;
    if (name === null || name === undefined || name === '' || Buffer.isBuffer(name) && name.length === 0) {
      this.noticedUnnamed(id, entry, trigger);
      return;
    }
    if (!name) return;
    const file = String(name);
    if (IGNORED.test(file) || !fileFilter(trigger.filter)(file)) return;
    if (entry.files.size < MAX_FILES || entry.files.has(file)) entry.files.add(file); else entry.omitted=true;
    entry.firstAt ??= +this.clock();
    if (entry.timer) this.clearTimer(entry.timer);
    const delay = Math.max(0,Math.min(SETTLE_MS, MAX_BATCH_MS-(+this.clock()-entry.firstAt)));
    entry.timer = this.setTimer(() => { entry.timer = null; const files = [...entry.files], omitted=entry.omitted;entry.files.clear();entry.firstAt=null;entry.omitted=false;const current = this.triggers().find(item => item.id === id); if (current === trigger && this.watchers.get(id) === entry && this.task(trigger) === entry.task && this.eligible(current)) this.handle(current, files, {omitted,origin:entry}).catch(() => {}); }, delay);
    entry.timer?.unref?.();
  }

  async addInbox(item) {
    const entry = this.insertInbox(item);
    await this.save();
    return entry;
  }

  insertInbox(item) {
    const entry = {id: randomUUID(), at: this.clock().toISOString(), ...item};
    this.store.state.agentInbox = retainInbox([entry, ...this.inbox()]);
    for (const id of this.unconfirmedObservations) {
      if (!this.inbox().some(item => item.id === id)) {
        this.unconfirmedObservations.delete(id);
      }
    }
    return entry;
  }

  /** One collected event: local check, budget, then the Workbench task. */
  async handle(trigger, files, {omitted = false, origin = this.watchers.get(trigger?.id)} = {}) {
    if (!files.length || !this.eligible(trigger)) {
      return null;
    }
    const task = this.task(trigger);
    const current = () => this.eligible(trigger) && this.task(trigger) === task
      && (!origin || this.watchers.get(trigger.id) === origin && origin.folder === trigger.folder);
    if (!current()) {
      return null;
    }
    const checked = typeof origin?.watcher?.check === 'function';
    const batch = {files: files.slice(0, MAX_FILES), omitted};
    const verify = async () => {
      if (!current()) {
        return false;
      }
      try {
        await origin.watcher.check();
      } catch {
        return false;
      }
      return current();
    };
    if (checked) {
      origin.verifyingBatches.add(batch);
    }
    let entry;
    try {
      if ((checked && !await verify()) || !current()) {
        return null;
      }
      const input = describeEvent(trigger, files)
        + (omitted ? '\nAdditional changed files were omitted from this bounded list.' : '');
      const base = {
        triggerId: trigger.id,
        triggerVersion: trigger.version,
        triggerName: trigger.name,
        files: batch.files,
        input,
      };
      const sourced = () => this.sourceState && trigger.sourceBinding;
      if (sourced()) {
        const early = await checkSources(this.sourceState, trigger);
        if (!current()) {
          return null;
        }
        if (early) {
          return this.sourceStop(trigger, {...base, ...early});
        }
      }
      const review = task.needsSourceReview;
      if (review) {
        return this.addInbox({
          ...base,
          status: review.status,
          source: review.source,
          reason: `The task “${line(task.name, 80)}” is waiting for source review. `
            + 'Nothing was read or started. Enable the task again to bind its current sources.',
        });
      }
      const layer = this.decisions();
      if (layer && !omitted && input.length <= 4000) {
        // Always-on checks may use processor tiers only.
        const verdict = await layer.ask({
          gate: agentGate(trigger), kind: 'noul', input, hypothesis: trigger.condition,
          question: trigger.condition, threshold: SKIP_CONFIDENCE, background: true, maxTier: 2,
        }).catch(() => null);
        const verified = !checked || await verify();
        if (!verified || !current()) {
          return null;
        }
        if (verdict && !verdict.abstained && verdict.answer === false) {
          return this.addInbox({
            ...base, status: 'skipped',
            reason: `The local check judged this event irrelevant (Tier ${verdict.tier}). `
              + 'Review it here if it should have run.',
          });
        }
      }
      if (!current()) {
        return null;
      }
      const {dailyBudget} = this.settings();
      const day = dayKey(this.clock());
      const saved = this.store.state.agentUsage;
      const usage = saved?.day === day ? saved : {day, started: 0};
      if (usage.started >= dailyBudget) {
        return this.addInbox({
          ...base, status: 'over-budget',
          reason: `Today's limit of ${dailyBudget} automatic runs is reached. Nothing was sent.`,
        });
      }
      // Persist the claim before handoff. Quit owns the slots still held here.
      entry = this.insertInbox({...base, status: 'running', runStarted: true});
      usage.started++;
      this.store.state.agentUsage = usage;
      this.#pendingClaims.set(entry, usage);
      try {
        await this.save();
      } catch (error) {
        if (this.#closed) {
          return entry;
        }
        // A task removal can share this rejected save. Retire only this claim.
        if (this.task(trigger) !== task || taskProjectMissing(this.store.state, task)) {
          entry.status = 'cancelled';
          entry.reason = 'The task or its project changed before this run could start. '
            + 'The save failed; persistence is unverified.';
          this.emit({type: 'agent.changed'});
        }
        throw error;
      }

      const verified = !checked || await verify();
      let late;
      if (verified && current()) {
        if (checked) {
          origin.verifyingBatches.delete(batch);
        }
        if (sourced()) {
          late = await checkSources(this.sourceState, trigger);
        }
      }
      if (this.#closed) {
        return entry;
      }
      this.#pendingClaims.delete(entry);
      if (!verified || !current()) {
        entry.status = 'cancelled';
        entry.reason = 'The agent, trigger, task, project or watched folder changed '
          + 'before this run could start.';
        await this.save();
        return entry;
      }
      if (late) {
        return this.sourceStop(trigger, Object.assign(entry, late));
      }
      try {
        const result = await this.runTask(
          trigger.taskId, `Started automatically by the trigger “${trigger.name}”.\n${input}`,
        );
        if (result?.status === 'complete' && !result.error) {
          entry.status = 'ran';
        } else if (sourceBlocked(result?.status)) {
          Object.assign(entry, {
            status: result.status, reason: result.reason || result.error, source: result.source,
          });
        } else {
          entry.status = 'failed';
          entry.reason = result?.error || 'The task did not complete.';
        }
        entry.conversationId = result?.conversationId;
      } catch (error) {
        entry.status = 'failed';
        entry.reason = error.message;
      }
      await this.save();
      return entry;
    } finally {
      if (entry) {
        this.#pendingClaims.delete(entry);
      }
      if (checked) {
        origin.verifyingBatches.delete(batch);
      }
    }
  }

  /** Disable for source review; record the inbox entry (new or the claimed one). Not a failure. */
  async sourceStop(trigger, entry) {
    trigger.enabled = false;
    trigger.needsSourceReview = {status:entry.status, source:entry.source, at:this.clock().toISOString()};
    const saved = this.inbox().includes(entry) ? (await this.save(), entry) : await this.addInbox(entry);
    this.refresh();
    return saved;
  }

  /** "Should this have run?" from the inbox. The answer trains the trigger's local check. */
  feedback(id, shouldRun) { return this.mutate(() => this.saveFeedback(id, shouldRun)); }
  async saveFeedback(id, shouldRun) {
    const entry = this.inbox().find(item => item.id === id);
    if (!entry?.input) throw Error('This inbox entry cannot be rated.');
    if (typeof shouldRun !== 'boolean') throw Error('Choose yes or no.');
    const trigger = this.triggers().find(item => item.id === entry.triggerId);
    if (!trigger) throw Error('The trigger was removed.');
    if (entry.triggerVersion !== trigger.version) throw Error('This trigger changed after the event. New events can teach its updated check.');
    await this.decisions()?.record({gate: agentGate(trigger), kind: 'noul', input: entry.input, answer: shouldRun, source: 'agent:' + trigger.id, key:entry.id});
    entry.feedback = shouldRun;
    await this.save();
    return entry;
  }

  start() {
    if (this.#closed) {
      return;
    }
    // Runs interrupted by a restart are not repeated automatically.
    for (const item of this.inbox()) if (item.status === 'running') Object.assign(item, {status: 'failed', reason: 'Exomina closed during this run. Open its chat to check the result.'});
    this.refresh();
  }
}
