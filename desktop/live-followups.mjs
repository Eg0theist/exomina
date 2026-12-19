import { randomUUID } from 'node:crypto';
import { FOLLOWUP_READ_INSTRUCTIONS, FOLLOWUP_STEERING_INSTRUCTIONS, FOLLOWUP_WRITE_INSTRUCTIONS, FOLLOWUP_WRITE_TOOLS, readFollowupTool } from './followup-tools.mjs';
import { appendHostNotice } from './next-prompt.mjs';
import { checkQuote } from './task-steering.mjs';

const MAX_SIDE_WRITES = 5;
const STATUS_PAGE_BYTES = 8192;
const STATUS_CAPTURE_BYTES = 1024 * 1024;
const STATUS_CAPTURE_TTL_MS = 2 * 60_000;
// Without a host steering adapter, follow-ups keep their earlier read-only scope.
const NO_STEERING = { status: async () => { throw Error('Live status is unavailable here.'); }, guard: async () => { throw Error('Steering is unavailable here.'); }, stopMain: async () => { throw Error('Steering is unavailable here.'); }, writes: () => false, checkWrite: async () => { throw Error('Follow-up writes are off.'); }, wrote: async () => {} };

export const followupInstructions = 'The user sent a follow-up during ongoing work. Answer questions and status requests briefly now, then continue the original task. Incorporate corrections, clarifications and additional work into the task before finishing. Call followup_update with the supplied id when you start handling it, and again with handled plus a concrete summary once answered or completed and verified. Use blocked with the reason if user input or an external limitation prevents completion. Keep unfinished original work active unless the user explicitly asks to stop or replace it.\n';

export const FOLLOWUP_TOOL = {
  name: 'followup_update',
  description: 'Track a user follow-up received during this task. Mark working when you pick it up; mark handled only after answering the question or doing and verifying the requested work. Supply a concrete summary. If required input, permission or an external limitation prevents completion, mark blocked and explain it. A parallel answer alone does not complete a request for changes. Resolve every supplied follow-up id before your final reply.',
  inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 100 }, status: { type: 'string', enum: ['working', 'handled', 'blocked'] }, summary: { type: 'string', maxLength: 2000 } }, required: ['id', 'status'], additionalProperties: false },
};
const terminal = item => ['handled', 'blocked', 'cancelled'].includes(item.taskStatus);

export function followupTranscript(message) {
  return (message.followups || []).map(item => ({ id: item.id, question: item.text, provider: item.provider, model: item.model, mode: item.mode, status: item.status, answer: item.answer, error: item.error, taskStatus: item.taskStatus, summary: item.summary, ...(item.completionDeferred ? { completionDeferred: item.completionDeferred, attachments: item.attachments || [] } : {}) }));
}

const parked = item => item.completionDeferred?.kind === 'update_restart' && !terminal(item);
export const RESTART_RESUME_HOURS = 6;

/** After an approved restart: the chats whose parked follow-ups should continue, once each.
 * Nothing is marked here; call resumed() when the continuation was accepted. */
export function restartResumptions(chats, now = Date.now()) {
  const result = [];
  for (const chat of chats || []) {
    if (chat.private || chat.rndProgramId) continue;
    const items = (chat.messages || []).flatMap(message => message.followups || []).filter(item => parked(item) && !item.completionDeferred.resumedAt
      && now - Date.parse(item.completionDeferred.at) < RESTART_RESUME_HOURS * 3600000);
    if (!items.length) continue;
    const text = 'Exomina has reopened after the approved restart. Continue what was still open when it closed:\n'
      + items.map(item => '- ' + String(item.text || '').slice(0, 2000)).join('\n');
    result.push({ conversationId: chat.id, items, text, resumed: (at = new Date()) => { for (const item of items) item.completionDeferred.resumedAt = at.toISOString(); } });
  }
  return result;
}

/** Directions reach the native task while a brief read-only reply runs alongside it. */
export class LiveFollowups {
  constructor({ getRun, getChat, prepare, steer, execute, stop, save, emit, settled = () => {}, ended = () => {}, onFollowup = () => {}, completionBoundary = () => null, postponeBoundary = async () => false, steering = NO_STEERING }) {
    Object.assign(this, { getRun, getChat, prepare, steer, execute, stop, save, emit, settled, ended, onFollowup, completionBoundary, postponeBoundary, steering: { ...NO_STEERING, ...steering } });
    this.routes = new Map(); this.pending = new Map(); this.inputs = new Map();
  }
  get busy() { return this.pending.size > 0; }
  toolInstructions() {
    const writes = this.steering.writes();
    return (writes ? FOLLOWUP_READ_INSTRUCTIONS.replace('click or type in the browser, write, run', 'click or type in the browser, run') : FOLLOWUP_READ_INSTRUCTIONS)
      + FOLLOWUP_STEERING_INSTRUCTIONS + (writes ? FOLLOWUP_WRITE_INSTRUCTIONS : '');
  }
  parent(id) { return this.routes.get(id); }
  readScope(id) {
    const work = this.pending.get(id);
    return work && this.routes.get(id) === work.parent ? work : null;
  }
  liveRead(work) { return !work.cancelled && !work.run.cancelled && this.getRun(work.parent) === work.run && work.item.status === 'answering'; }
  async read(id, name, args, dispatch) {
    const work = this.readScope(id);
    if (!work) throw Error('This follow-up answer has stopped.');
    const publish = () => this.publish(work.parent, work.run.message, work.item);
    if (name === 'task_status') return this.status(work, args);
    if (name === 'task_steer') return this.steerMain(work, args || {});
    if (FOLLOWUP_WRITE_TOOLS.has(name) && this.steering.writes()) return this.write(work, name, args || {}, dispatch, publish);
    return readFollowupTool(work, name, args, { live: () => this.liveRead(work), dispatch: (tool, input) => dispatch(tool, input, work.parent), publish });
  }
  text(value) { return { content: [{ type: 'text', text: JSON.stringify(value) }] }; }
  async status(work, args = {}) {
    if (!this.liveRead(work)) {
      throw Error('This follow-up answer has stopped.');
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).some(key => key !== 'cursor')) {
      throw Error('Pass only the task status cursor, or omit it for a fresh read.');
    }
    const { cursor } = args;
    if (cursor !== undefined) {
      const match = typeof cursor === 'string' && /^([0-9a-f-]{36}):([1-9]\d{0,6})$/.exec(cursor);
      if (!match) {
        throw Error('Use the task status nextCursor from the previous page.');
      }
      const capture = work.statusCapture;
      if (capture?.expiresAt <= Date.now()) {
        work.statusCapture = null;
      }
      if (work.statusCapture?.id !== match[1]) {
        throw Error('This task status snapshot expired or was replaced. Request a fresh read.');
      }
      const offset = Number(match[2]);
      if (offset >= capture.text.length || capture.text.codePointAt(offset - 1) > 0xFFFF) {
        throw Error('Use the task status nextCursor from the previous page.');
      }
      return this.#statusPage(capture, offset);
    }
    const request = (work.statusCalls || 0) + 1;
    if (request > 6) {
      throw Error('Status was already read several times. Answer from those readings.');
    }
    work.statusCalls = request;
    work.statusCapture = null;
    const status = await this.steering.status(work.parent);
    if (!this.liveRead(work)) {
      throw Error('This follow-up answer has stopped.');
    }
    if (work.statusCalls !== request) {
      throw Error('A newer task status read replaced this request.');
    }
    const result = this.text(status);
    const text = result.content[0].text;
    const textBytes = Buffer.byteLength(text);
    if (textBytes <= STATUS_PAGE_BYTES
      && Buffer.byteLength(JSON.stringify(result)) <= STATUS_PAGE_BYTES) {
      return result;
    }
    if (textBytes > STATUS_CAPTURE_BYTES) {
      throw Error('Task status is too large to capture. Try again after some steps finish.');
    }
    const capture = {
      id: randomUUID(),
      expiresAt: Date.now() + STATUS_CAPTURE_TTL_MS,
      text,
      summary: {
        running: status.running,
        startedSecAgo: status.startedSecAgo,
        acceptingFollowups: status.acceptingFollowups,
        runningSteps: status.now?.length ?? 0,
        recentSteps: status.recent?.length ?? 0,
      },
    };
    const page = this.#statusPage(capture, 0);
    work.statusCapture = capture;
    return page;
  }

  #statusPage({ id, text, summary }, offset) {
    const encode = end => this.text({
      ...summary,
      text: text.slice(offset, end),
      nextCursor: end < text.length ? id + ':' + end : null,
    });
    // A null cursor is shorter, so test the complete remainder separately.
    if (text.length - offset <= STATUS_PAGE_BYTES) {
      const final = encode(text.length);
      if (Buffer.byteLength(JSON.stringify(final)) <= STATUS_PAGE_BYTES) {
        return final;
      }
    }
    let low = offset + 1;
    let high = Math.min(text.length - 1, offset + STATUS_PAGE_BYTES);
    let best;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const end = text.codePointAt(middle - 1) > 0xFFFF ? middle - 1 : middle;
      const page = encode(end);
      if (Buffer.byteLength(JSON.stringify(page)) <= STATUS_PAGE_BYTES) {
        if (end > offset) {
          best = page;
        }
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (!best) {
      throw Error('A task status page could not fit. Request a fresh read.');
    }
    return best;
  }
  /** Narrowing only, and only on the user's own words in this follow-up. */
  async steerMain(work, { action, guard, command, quote }) {
    if (!this.liveRead(work)) throw Error('This follow-up answer has stopped.');
    if (action === 'stop') {
      checkQuote(work.item.text, quote, 'stop');
      work.stoppedMain = true;
      Object.assign(work.item, { steered: { action: 'stop', quote: String(quote).slice(0, 500), at: new Date().toISOString() }, taskStatus: 'handled', summary: 'Stopped the main task as you asked.', handledAt: new Date().toISOString() });
      await this.save(); this.publish(work.parent, work.run.message, work.item);
      // Let this tool result return before the stop also ends the side answer.
      setImmediate(() => this.steering.stopMain(work.parent, quote));
      return this.text({ stopped: true, note: 'The main task is stopping now. This answer will end with it.' });
    }
    if (action !== 'guard') throw Error('Choose guard or stop.');
    checkQuote(work.item.text, quote, guard, command);
    const result = await this.steering.guard(work.parent, { kind: guard, command, quote, followupId: work.item.id });
    work.item.steered = { action: 'guard', guard, ...(command ? { command } : {}), at: new Date().toISOString() };
    await this.save(); this.publish(work.parent, work.run.message, work.item);
    return this.text({ enforced: true, guard: result.guard, alreadyActive: !result.added, note: 'The host now refuses matching actions for the main task and follow-ups. Only the user can lift it.' });
  }
  /** Lane-scoped: never a file the main task has written or used this run. */
  async write(work, name, args, dispatch, publish) {
    if (!this.liveRead(work)) throw Error('This follow-up answer has stopped.');
    if ((work.writeCalls || 0) >= MAX_SIDE_WRITES) throw Error('This follow-up reached its write limit. Leave further edits to the main task.');
    const absolute = await this.steering.checkWrite(work.parent, args.path);
    work.writeCalls = (work.writeCalls || 0) + 1;
    const step = { name, status: 'running', path: absolute };
    work.item.writes ??= []; work.item.writes.push(step); publish();
    try {
      const result = await dispatch(name, args, work.parent);
      if (result?.isError) { step.status = 'error'; return result; }
      step.status = 'done';
      await this.steering.wrote(work.parent, absolute, work.item.id);
      return result;
    } catch (error) { step.status = 'error'; throw error; }
    finally { publish(); }
  }
  publish(parent, message, item) {
    this.emit({ type: 'chat.followup', conversationId: parent, messageId: message.id, followup: structuredClone(item) });
  }
  async send(payload) {
    const parent = payload.conversationId, run = this.getRun(parent);
    if (!run || run.cancelled || run.acceptingFollowups === false) throw Error('The task has finished. Send your message again as a normal reply.');
    if ([...this.pending.values()].filter(item => item.parent === parent).length >= 10) throw Error('Up to ten follow-ups can be in progress at once.');
    if (this.pending.size >= 6) throw Error('Wait for one of the current follow-up answers to finish.');
    const item = { id: randomUUID(), text: payload.text.trim(), provider: payload.provider, model: payload.model,
      createdAt: new Date().toISOString(), status: 'sending', taskStatus: 'pending', attachments: [], ...(payload.questionId ? { questionId: payload.questionId } : {}) };
    run.message.followups ??= []; run.message.followups.push(item);
    const work = { parent, run, item, cancelled: false };
    // Reserve before asynchronous attachment preparation: finishing must wait for accepted input.
    work.done = new Promise(resolve => { work.release = resolve; });
    this.pending.set(item.id, work);
    let prepared, anchorStep;
    try {
      prepared = await this.prepare(payload, run);
      if (this.getRun(parent) !== run || run.cancelled) throw Error('The task stopped while preparing your message. Send it again.');
      Object.assign(item, { provider: prepared.selection.provider, model: prepared.selection.model, attachments: prepared.attachments || [] });
      this.inputs.set(item.id, prepared);
      // Anchor every follow-up inline at the moment it is sent so subsequent work
      // always flows underneath it (never stuck at the bottom waiting for pickup).
      // Mutate locally before save(), and emit the activity step only after save()
      // succeeds so a storage failure never leaves a ghost step in the renderer.
      if (!item.activityId) {
        item.activityId = 'followup:' + item.id;
        anchorStep = { id: item.activityId, kind: 'followup', followupId: item.id, status: 'running', startedAt: item.createdAt };
        run.message.activity ??= [];
        run.message.activity.push(anchorStep);
      }
      await this.save();
      if (anchorStep) run.activity?.send(anchorStep);
    } catch (error) {
      this.pending.delete(item.id); this.inputs.delete(item.id); work.release();
      run.message.followups = run.message.followups.filter(entry => entry !== item);
      if (anchorStep && Array.isArray(run.message.activity)) run.message.activity = run.message.activity.filter(step => step !== anchorStep);
      throw error;
    }
    if (!work.cancelled && !run.cancelled && this.getRun(parent) === run) {
      try { this.onFollowup(parent, run, { phase: 'accepted', items: [item] }); } catch {}
    }
    this.publish(parent, run.message, item);
    work.promise = this.perform(work, prepared).finally(() => { this.pending.delete(item.id); this.routes.delete(item.id); work.release(); try { this.ended(item.id); } catch {} this.settled(); });
    work.promise.catch(() => {});
    return { conversationId: parent, followup: item.id };
  }
  async perform(work, prepared) {
    const { parent, run, item } = work;
    try {
      if (work.cancelled || run.cancelled) throw Error('Stopped.');
      const delivery = Promise.resolve().then(() => this.steer(parent, prepared, item.id)).then(delivered => {
        item.deliveredToMain = !!delivered; if (delivered) item.deliveredAt = new Date().toISOString();
        if (!work.cancelled && !run.cancelled) this.publish(parent, run.message, item);
      }, error => { item.deliveryError = String(error.message || error).slice(0, 1000); });
      // Delivery and the answer are independent: a slow native steer must not
      // hold up a question. Only the main task can perform or verify changes.
      item.mode = 'parallel'; item.status = 'answering';
      this.routes.set(item.id, parent);
      await this.save();
      this.publish(parent, run.message, item);
      const answer = Promise.resolve().then(async () => {
        // Stop can arrive while the answer status is being saved, before the
        // provider owns a request to cancel.
        if (work.cancelled || run.cancelled) {
          throw Error('Stopped.');
        }
        const snapshot = this.snapshot(this.getChat(parent), run.message);
        const instructions = 'Answer the user\'s follow-up while their original task continues. '
          + (prepared.readOnlyTools === false ? 'This provider supports tool-free side answers only. '
            : this.toolInstructions())
          + 'Use the supplied conversation and visible work as source material; '
          + 'do not invent completed actions or hidden runtime state. Answer briefly and directly. '
          + 'Requests to change or extend the work are also tracked for the main task to handle '
          + 'before it finishes; explain this when relevant, without claiming the changes are '
          + 'already done.';
        const request = '\nUser follow-up:\n' + prepared.prompt;
        const result = await this.execute({
          ...prepared, conversationId: item.id, parentId: parent,
          prompt: instructions + '\nConversation and work snapshot:\n' + snapshot + request,
          ...(prepared.selection.provider === 'antigravity' ? {
            compactPrompt: instructions
              + '\n[Conversation and work snapshot omitted to fit the provider message limit.]\n'
              + request,
          } : {}),
        });
        if (!work.cancelled && !run.cancelled) {
          item.answer = String(result.text || '').slice(0, 100000);
          item.status = 'answered';
          this.publish(parent, run.message, item);
        }
      });
      const [reply] = await Promise.allSettled([answer, delivery]);
      if (reply.status === 'rejected') {
        throw reply.reason;
      }
      if (work.cancelled || run.cancelled) {
        throw Error('Stopped.');
      }
    } catch (error) {
      // Stopping the main task on the user's word ends this answer too; that is its success.
      if (work.stoppedMain) { item.status = 'answered'; item.answer ||= 'Stopped the main task as you asked.'; }
      else { item.status = 'failed'; item.error = String(error.message || error).slice(0, 1000); }
    } finally {
      work.statusCapture = null;
      item.finishedAt = new Date().toISOString();
      await this.save(); this.publish(parent, run.message, item);
    }
  }
  unresolved(run) { return (run.message.followups || []).filter(item => item.taskStatus && !terminal(item)); }
  /** Accepted during this task and never picked up by it. Ending the reply now would drop them. */
  untouched(parent) {
    const run = this.getRun(parent);
    return run && !run.cancelled ? (run.message.followups || []).filter(item => item.taskStatus === 'pending') : [];
  }
  deferred(parent, currentMessage) {
    return (this.getChat(parent)?.messages || []).filter(message => message !== currentMessage).flatMap(message => message.followups || [])
      .filter(item => item.completionDeferred?.kind === 'update_restart' && !terminal(item));
  }
  /** keepAnswer is host-only: the provider turn has ended, so the reply's text so
   * far is its finished answer, not narration to file above the card. */
  async update(parent, { id, status, summary }, { keepAnswer = false } = {}) {
    const run = this.getRun(parent);
    let message = run?.message, item = message?.followups?.find(entry => entry.id === id);
    // An approved restart deliberately ends the active turn before verification
    // is possible. Only those explicitly deferred cards can be picked up by a
    // later task in the same chat; other historical cards retain their boundary.
    if (run && !item) {
      message = this.getChat(parent)?.messages?.find(entry => entry.followups?.some(followup => followup.id === id && followup.completionDeferred?.kind === 'update_restart' && !terminal(followup)));
      item = message?.followups?.find(entry => entry.id === id);
    }
    if (!run || run.cancelled || !item) throw Error('This follow-up does not belong to the active task.');
    if (!['working', 'handled', 'blocked'].includes(status)) throw Error('Choose working, handled or blocked.');
    if (item.taskStatus === 'cancelled') throw Error('This follow-up was stopped.');
    if (typeof summary !== 'undefined' && (typeof summary !== 'string' || summary.length > 2000)) throw Error('Use a short follow-up summary.');
    if (status !== 'working' && !summary?.trim()) throw Error('Explain what was completed or what prevents completion.');
    // The first pickup anchors the card at this point in the timeline, above subsequent work.
    // Narration written before it is filed above the card; a finished answer stays the reply.
    if (!item.activityId) {
      item.activityId = 'followup:' + item.id;
      const step = { id: item.activityId, kind: 'followup', followupId: item.id, status: 'running', startedAt: new Date().toISOString() };
      if (message === run.message && run.activity) { if (!keepAnswer) run.activity.cut(); run.activity.add(step); }
      else { message.activity ??= []; message.activity.push(step); }
    }
    // The main task's first word on a follow-up is its acknowledgement.
    if (item.taskStatus === 'pending' || !item.taskStatus) item.acknowledgedAt ??= new Date().toISOString();
    item.taskStatus = status;
    if (summary?.trim()) item.summary = summary.trim();
    if (status !== 'working') {
      delete item.completionDeferred;
      item.handledAt = new Date().toISOString();
      const step = message.activity?.find(entry => entry.id === item.activityId);
      if (step) { step.status = status === 'handled' ? 'done' : 'denied'; step.endedAt = item.handledAt; if (message === run.message) run.activity?.send(step); }
    }
    await this.save(); this.publish(parent, message, item);
    return { id, status, summary: item.summary };
  }
  async settle(parent) {
    for (;;) {
      const work = [...this.pending.values()].filter(entry => entry.parent === parent);
      if (!work.length) return;
      await Promise.all(work.map(entry => entry.done));
    }
  }
  async failed(parent, reason) {
    const run = this.getRun(parent);
    if (!run) return;
    await this.settle(parent); run.acceptingFollowups = false;
    for (const item of this.unresolved(run)) await this.update(parent, { id: item.id, status: 'blocked', summary: 'The main task could not continue: ' + String(reason || 'Unknown error').slice(0,1000) + '. Continue this task to retry the follow-up.' });
    for (const item of run.message.followups || []) this.inputs.delete(item.id);
  }
  batch(items) {
    const selected = []; let chars = 0, bytes = 0, files = 0;
    for (const item of items) {
      const prepared = this.inputs.get(item.id), size = (prepared?.prompt || item.text || '').length;
      const attached = prepared?.attachments || item.attachments || [], addedBytes = attached.reduce((n, file) => n + (file.bytes || 0), 0);
      if (selected.length && (chars + size > 120000 || files + attached.length > 10 || bytes + addedBytes > 20 * 1024 * 1024 || selected.length >= 10)) break;
      selected.push(item); chars += size; files += attached.length; bytes += addedBytes;
    }
    return selected;
  }
  /** A provider turn ending is not task completion while a user's follow-up is outstanding. */
  async beforeComplete(parent, result, resume) {
    const run = this.getRun(parent), attempts = new Map();
    if (!run) throw Error('The task has stopped.');
    let postponed = false;
    for (;;) {
      run.completedResult = result;
      await this.settle(parent);
      if (run.cancelled) throw Error('Stopped.');
      const outstanding = [...this.unresolved(run), ...this.deferred(parent, run.message)];
      let boundary = this.completionBoundary(parent);
      // A request the task never looked at must not disappear behind a restart: the
      // restart is withdrawn once (the update stays ready) and the task continues.
      if (boundary?.kind === 'update_restart' && !postponed && outstanding.some(item => item.taskStatus === 'pending') && await this.postponeBoundary(parent)) {
        postponed = true; boundary = null;
      }
      if (boundary?.kind === 'update_restart') {
        // Restart requires this reply to finish. Resuming inference here would
        // hold that very gate open, and checking the running build now would
        // inevitably observe the old version. Keep the work pending durably.
        run.acceptingFollowups = false;
        for (const item of outstanding) {
          item.completionDeferred = { kind: 'update_restart', at: new Date().toISOString(), ...(boundary.buildId ? { buildId: boundary.buildId } : {}) };
          await this.update(parent, { id: item.id, status: 'working', summary: 'Waiting for the approved Exomina restart. Continue this request after reopening and verify the running build before marking installation complete.' + (item.summary ? ' Previous progress: ' + item.summary.slice(0, 1400) : '') }, { keepAnswer: true });
        }
        for (const item of run.message.followups || []) this.inputs.delete(item.id);
        return result;
      }
      if (!outstanding.length) {
        // No asynchronous gap between the last check and closing admission.
        run.acceptingFollowups = false;
        for (const item of run.message.followups || []) this.inputs.delete(item.id);
        const blocked = (run.message.followups || []).filter(item => item.taskStatus === 'blocked');
        if (blocked.length) result = appendHostNotice(result, 'Follow-ups needing attention:\n' + blocked.map(item => '- ' + item.text.slice(0,200) + ': ' + item.summary).join('\n'));
        return result;
      }
      const items = this.batch(outstanding);
      // Picking these up must not file the finished answer as a work note before
      // resume() seals it; otherwise the continuation's text replaces the reply.
      let hasFreshAttempt = false;
      for (const item of items) {
        const nextAttempt = (attempts.get(item.id) || 0) + 1;
        attempts.set(item.id, nextAttempt);
        if (nextAttempt === 1) hasFreshAttempt = true;
        await this.update(parent, { id: item.id, status: 'working' }, { keepAnswer: true });
      }
      if (hasFreshAttempt && !run.cancelled && this.getRun(parent) === run) {
        try { this.onFollowup(parent, run, { phase: 'continue', items }); } catch {}
      }
      const prepared = items.map(item => this.inputs.get(item.id));
      const prompt = 'Continue the original task before issuing its final answer. These user follow-ups were accepted while work was active and still need disposition from the main task. Incorporate requested changes and verify them. Brief questions already answered alongside the task may simply be confirmed; a parallel answer does not implement requested changes. Do not repeat completed actions. For each id call followup_update with handled and a concrete result, or blocked and the precise limitation. Your answer to the original task stays visible in the reply, and what you write after your last tool call is added below it: cover what these follow-ups changed, without repeating that answer.\n' + (postponed ? 'The restart approved earlier in this reply was withdrawn so that this work is not lost; the update is still ready. Request the restart again after the follow-ups are handled if installation is still wanted.\n' : '') + 'Follow-ups:\n' + JSON.stringify(items.map((item, index) => ({ id: item.id, request: prepared[index]?.prompt || item.text, parallelAnswer: item.answer, previousSummary: item.summary }))) + '\nVisible work checkpoint:\n' + this.snapshot(this.getChat(parent), run.message);
      result = await resume({ items, prompt, images: prepared.flatMap(input => input?.images || []), files: prepared.flatMap(input => input?.files || []), attachments: items.flatMap(item => item.attachments || []) });
      // A stop that lands after this continuation finished must not drop its answer.
      run.completedResult = result;
      if (run.cancelled) throw Error('Stopped.');
      for (const item of items) if (!terminal(item) && attempts.get(item.id) >= 2) await this.update(parent, { id: item.id, status: 'blocked', summary: 'The model ended without confirming completion of this follow-up. Continue the task to retry it.' });
    }
  }
  snapshot(chat, message) {
    const work = (message.activity || []).filter(step => ['note', 'tool', 'status'].includes(step.kind)).slice(-12)
      .map(({ kind, status, name, title, text, output }) => ({ kind, status, name, title, text: text?.slice(-1000), output: output?.slice(-1500) }));
    const messages = []; let used = JSON.stringify({ work }).length;
    for (const m of (chat.messages || []).slice(-12).reverse()) {
      const entry = { role: m.role, content: String(m.content || '').slice(-9000), followups: followupTranscript(m).slice(-4)
        .map(item => ({ ...item, question: item.question?.slice(-2000), answer: item.answer?.slice(-2500) })) };
      const size = JSON.stringify(entry).length;
      if (used + size > 78000) break;
      messages.unshift(entry); used += size;
    }
    return JSON.stringify({ messages, work });
  }
  handle(event) {
    const parent = this.routes.get(event.conversationId), work = this.pending.get(event.conversationId);
    if (!parent || !work) return false;
    if (event.type === 'chat.delta' && !work.cancelled) {
      work.item.answer = ((work.item.answer || '') + event.text).slice(0, 100000);
      this.publish(parent, work.run.message, work.item);
    }
    return event.type !== 'usage';
  }
  cancel(parent) {
    for (const work of this.pending.values()) if (work.parent === parent) { work.cancelled = true; this.stop(work.item.id); }
    const run = this.getRun(parent);
    const endedAt = new Date().toISOString();
    for (const item of run?.message.followups || []) {
      if (!terminal(item)) {
        item.taskStatus = 'cancelled';
        const step = item.activityId ? run.message.activity?.find(entry => entry.id === item.activityId) : null;
        if (step && step.status === 'running') { step.status = 'stopped'; step.endedAt = endedAt; run.activity?.send(step); }
        this.publish(parent, run.message, item);
      }
      this.inputs.delete(item.id);
    }
  }
  cancelOne(parent, id) {
    const work = this.pending.get(id);
    if (!work || work.parent !== parent || work.item.mode !== 'parallel' || work.item.status !== 'answering') return false;
    work.cancelled = true;
    // Stopping a side answer cannot withdraw a direction already delivered to
    // the main task (or a native delivery that is still being confirmed).
    if (work.item.deliveredToMain === false) {
      work.item.taskStatus = 'cancelled';
      const step = work.item.activityId ? work.run.message.activity?.find(entry => entry.id === work.item.activityId) : null;
      if (step && step.status === 'running') { step.status = 'stopped'; step.endedAt = new Date().toISOString(); work.run.activity?.send(step); }
      this.inputs.delete(id);
    }
    this.stop(id); return true;
  }
  close() { this.inputs.clear(); for (const work of this.pending.values()) { work.cancelled = true; this.stop(work.item.id); } }
}
