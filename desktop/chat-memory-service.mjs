import {attribution as workerAttribution} from './worker-observations.mjs';
import { randomUUID } from 'node:crypto';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import { attachmentReferences, clipToolHistory, fingerprint, historyObject, historyText, recordableTool, splitHistory } from './chat-memory-records.mjs';
import { chatMemoryEnabled } from './chat-memory-context.mjs';
import { recallBlock, recallTerms } from './chat-memory-recall.mjs';

const TRANSCRIPT_SLICE_MS = 6;

// Live cards publish the whole growing answer for rendering. Only a settled card
// is source history. Older imported cards may have no runtime status or date.
export const completedFollowupAnswer = item => Boolean(item?.answer &&
  (item.finishedAt && !['sending', 'answering'].includes(item.status) || !item.status));

/** Bridges existing transcripts and visible runtime events to the immutable source log. */
export class ChatMemoryService {
  #closing = null;
  #followupRepair = null;

  constructor({ tree, compactor, search = null, settings = () => ({}), isActive = () => false, isHostTool = () => false, isPrivate = () => false, onStatus = () => {} }) {
    Object.assign(this, { tree, compactor, search, settings, isActive, isHostTool, isPrivate, onStatus });
    this.queue = Promise.resolve(); this.imported = new Set(); this.positions = new Map(); this.buffers = new Map(); this.toolNames = new Map(); this.pendingOutputs = new Map(); this.removed = new Set(); this.seen = new Map(); this.chatStats = new Map(); this.catchingUp = new Map(); this.maintainingJoins = new Map(); this.preparedChats = new Set(); this.closed = false; this.lastError = null; this.failures = 0; this.batchDepth = 0;
  }
  enqueue(operation) {
    const next = this.queue.then(() => this.closed ? undefined : operation());
    this.queue = next.catch(error => { this.failures++; this.lastError = historyText(error.message || error).slice(0, 300); this.onStatus(this.status()); });
    return this.queue;
  }
  async record(chatId, event) {
    // Private chats never enter the tree or the search index.
    if (this.closed || this.removed.has(chatId) || this.isPrivate(chatId) || !chatMemoryEnabled(this.settings())) return;
    const key = `${chatId}\0${event.key}`;
    const revisable = /^(?:legacy:|followup:|question:|helper:)/.test(event.key), observation = revisable ? fingerprint(JSON.stringify(event)) : '';
    if (this.seen.has(key) && (!revisable || this.seen.get(key) === observation)) return;
    const text = historyText(event.text), chunks = event.kind === 'echo' ? [clipToolHistory(text)] : splitHistory(text);
    for (let index = 0; index < chunks.length; index++) {
      const source = { ...event, role: event.role || (event.kind === 'user' ? 'user' : ['tool','echo'].includes(event.kind) ? 'tool' : 'assistant'), key: `${event.key}:part:${index}`, text: chunks[index], metadata: historyObject({ ...event.metadata, ...(chunks.length > 1 ? { part: index + 1, parts: chunks.length } : {}) }) };
      try { await this.tree.append(chatId, source); }
      catch (error) {
        // Transcript cards/activity can acquire corrected dates or revised text.
        // Preserve both observed versions; never rewrite an immutable original.
        if (error.code !== 'CHAT_MEMORY_EVENT_CONFLICT' || !revisable) throw error;
        const revision = fingerprint(JSON.stringify([source.text, source.role, source.kind, source.createdAt ?? null, source.metadata]));
        await this.tree.append(chatId, { ...source, key: source.key + ':revision:' + revision, metadata: { ...source.metadata, revisedObservation: true, originalEventKey: source.key } });
      }
    }
    this.seen.set(key, observation); if (this.seen.size > 8192) this.seen.delete(this.seen.keys().next().value);
    if (!this.batchDepth) await this.publishStats(chatId);
  }
  async publishStats(chatId) { this.chatStats.set(chatId, await this.tree.stats(chatId)); this.compactor?.notify(chatId); if(!this.repairing)this.search?.touch(chatId); this.onStatus(this.status(chatId)); }
  append(chatId, event) { return this.enqueue(() => this.record(chatId, event)); }
  #canSync(chat) {
    return chat && !this.closed && !this.removed.has(chat.id) && chat.private !== true
      && !this.isPrivate(chat.id) && chatMemoryEnabled(this.settings());
  }
  async sync(chat) {
    if (!this.#canSync(chat)) {
      return;
    }
    const chatId = chat.id;
    await this.enqueue(async () => {
      if (!this.#canSync(chat)) {
        return;
      }
      this.batchDepth++;
      try {
        const first = !this.imported.has(chatId);
        const start = first ? 0 : Math.max(0, (this.positions.get(chatId) || 0) - 2);
        const transcript = chat.messages || [];
        const through = transcript.length;
        const messages = transcript.slice(start, through);
        let yieldAt = performance.now() + TRANSCRIPT_SLICE_MS;
        for (let index = 0; index < messages.length; index++) {
          // Keep the recording queue and let input, timers and IPC run between
          // messages. A single message's source events keep their usual order.
          if (index > 0 && performance.now() >= yieldAt) {
            await yieldTurn();
            if (!this.#canSync(chat)) {
              return;
            }
            yieldAt = performance.now() + TRANSCRIPT_SLICE_MS;
          }
          const message = messages[index];
          const messageId = message.id || `legacy-${start + index}`;
          const createdAt = message.createdAt || message.startedAt || null;
          if (message.role === 'assistant' && this.isActive(chatId) && !message.finishedAt) {
            continue;
          }
          if (!['user', 'assistant', 'system', 'tool'].includes(message.role)) {
            continue;
          }
          if (message.role === 'assistant' && !message.createdAt && !message.chatMemoryRecorded) {
            for (const step of message.activity || []) {
              if (step.kind === 'thinking') {
                continue;
              }
              const stepId = step.id || fingerprint(JSON.stringify(step));
              const key = `legacy:${messageId}:activity:${stepId}`;
              const source = {legacy: true, sourceMessageId: messageId};
              if (step.kind === 'tool' && recordableTool(step.name)) {
                const metadata = {...source, availableToolExcerpt: true};
                if (step.input) {
                  await this.record(chatId, {
                    key: key + ':input', kind: 'tool', text: `${step.name}\n${step.input}`,
                    createdAt: step.startedAt || null, metadata,
                  });
                }
                if (step.output || step.detail) {
                  await this.record(chatId, {
                    key: key + ':output', kind: 'echo', text: step.output || step.detail,
                    createdAt: step.endedAt || null, metadata,
                  });
                }
              } else if (step.kind === 'note' || step.kind === 'status') {
                await this.record(chatId, {
                  key, kind: 'assistant', text: step.text || '',
                  createdAt: step.endedAt || step.startedAt || null, metadata: source,
                });
              }
            }
          }
          const content = String(message.content || '');
          const metadata = {
            sourceMessageId: messageId, provider: message.provider, failed: Boolean(message.error),
            attachments: attachmentReferences(message), legacy: !message.createdAt,
            dateKnown: Boolean(createdAt),
          };
          if (content || message.attachments?.length) {
            const digest = fingerprint(JSON.stringify([content, createdAt, metadata]));
            const role = message.role;
            await this.record(chatId, {
              key: `message:${messageId}:${digest}`,
              kind: role === 'tool' ? 'echo' : message.error ? 'assistant_error' : role,
              role, text: content, createdAt, metadata,
            });
          }
          for (const item of message.followups || []) {
            await this.recordFollowup(chatId, item);
          }
          for (const question of message.questions || []) {
            await this.recordQuestion(chatId, question);
          }
          for (const helper of message.helpers || []) {
            if (helper.text && helper.status === 'complete') {
              const model = helper.effectiveModel || helper.model;
              await this.record(chatId, {
                key: `helper:${helper.id}:complete`, kind: 'work',
                text: `[${helper.provider}/${model}] ${helper.text}`,
                createdAt: helper.finishedAt || null, metadata: {provider: helper.provider},
              });
            }
          }
        }
        if (this.#canSync(chat)) {
          this.imported.add(chatId);
          this.positions.set(chatId, through);
        }
      } finally {
        this.batchDepth--;
        if (this.#canSync(chat)) {
          await this.publishStats(chatId);
        }
      }
    });
  }
  async recordFollowup(chatId, item, {repair=true}={}) {
    if (this.closed || this.removed.has(chatId) || this.isPrivate(chatId) || !chatMemoryEnabled(this.settings())) return;
    if (item.text || item.question) await this.record(chatId, { key: `followup:${item.id}:user`, kind: 'user', text: item.text || item.question, createdAt: item.createdAt || item.queuedAt || null, metadata: { followupId: item.id } });
    if (completedFollowupAnswer(item)) {
      await this.record(chatId, { key: `followup:${item.id}:answer`, kind: 'assistant', text: item.answer, createdAt: item.finishedAt || null, metadata: { followupId: item.id, provider: item.provider } });
      const repaired = repair ? await this.tree.repairFollowupDuplicates?.(chatId, item.id, splitHistory(item.answer), item.finishedAt || null) : null;
      if (repaired?.removed) {
        await this.publishStats(chatId);
      }
    }
    if (item.taskStatus || item.summary) await this.record(chatId, { key: `followup:${item.id}:resolution:${fingerprint(JSON.stringify([item.taskStatus,item.summary,item.taskUpdatedAt||null]))}`, kind: 'work', text: `Follow-up ${item.id}: ${item.taskStatus || item.status || 'pending'}. ${item.summary || ''}`, createdAt: item.taskUpdatedAt || null, metadata: { followupId: item.id } });
  }
  /** One local migration through the same recording/privacy path as normal sync. */
  async repairFollowupHistory(chats) {
    const result = { chats: 0, answers: 0, retired: 0, failed: false };
    if (this.#closing) {
      return result;
    }
    this.#followupRepair ??= this.#repairFollowupHistory(chats, result).finally(() => {
      this.#followupRepair = null;
    });
    return this.#followupRepair;
  }

  async #repairFollowupHistory(chats, result) {
    this.repairing = true;
    try {
      if (!chatMemoryEnabled(this.settings())) {
        return result;
      }
      for (const chat of chats) {
        if (this.#closing) {
          break;
        }
        if (chat.private === true || this.isPrivate(chat.id) || this.removed.has(chat.id)) {
          continue;
        }
        const items = (chat.messages || []).flatMap(message => message.followups || [])
          .filter(completedFollowupAnswer);
        if (!items.length) {
          continue;
        }
        const before = await this.tree.stats(chat.id);
        for (const item of items) {
          if (this.#closing) {
            return result;
          }
          await this.enqueue(async () => {
            if (this.#closing) {
              return;
            }
            try {
              await this.recordFollowup(chat.id, item, {repair: false});
            } catch (error) {
              result.failed = true;
              throw error;
            }
          });
          // Allow the window to paint and user actions to run between cards.
          await yieldTurn();
        }
        if (this.#closing) {
          break;
        }
        await this.enqueue(async () => {
          if (this.#closing || this.removed.has(chat.id) || chat.private === true
              || this.isPrivate(chat.id) || !chatMemoryEnabled(this.settings())) {
            return;
          }
          try {
            const latest = [...new Map(items.map(item => [item.id, item])).values()];
            const cards = latest.map(item => ({
              followupId: item.id, parts: splitHistory(item.answer), createdAt: item.finishedAt || null,
            }));
            const repaired = await this.tree.repairFollowupBatch(chat.id, cards);
            if (repaired.incomplete) {
              throw Error('A completed follow-up answer could not be located for cleanup.');
            }
            if (repaired.removed && !this.#closing) {
              await this.publishStats(chat.id);
            }
          } catch (error) {
            result.failed = true;
            throw error;
          }
        });
        if (this.#closing) {
          break;
        }
        const after = await this.tree.stats(chat.id);
        result.chats++;
        result.answers += items.length;
        const retired = (after.retiredDuplicates || 0) - (before.retiredDuplicates || 0);
        result.retired += Math.max(0, retired);
        if (retired && !this.#closing) {
          this.search?.touch(chat.id);
        }
      }
      return result;
    } catch (error) {
      result.failed = true;
      throw error;
    } finally {
      this.repairing = false;
      this.repairFailed = result.failed;
      this.repairResult = result;
      if (!this.#closing) {
        this.compactor?.notify('*');
        this.onStatus(this.status());
      }
    }
  }
  async recordQuestion(chatId,group){
    await this.record(chatId,{key:'question:'+group.id+':asked',kind:'assistant',text:'Question card '+group.id+':\n'+JSON.stringify(group.questions),createdAt:group.createdAt||null,metadata:{questionId:group.id}});
    if(group.answers)await this.record(chatId,{key:'question:'+group.id+':answered:'+fingerprint(JSON.stringify(group.answers)),kind:'user',text:'User answers to question card '+group.id+':\n'+JSON.stringify(group.answers),createdAt:group.answeredAt||null,metadata:{questionId:group.id}});
    if(group.status==='irrelevant')await this.record(chatId,{key:'question:'+group.id+':irrelevant',kind:'work',text:'Question card '+group.id+' no longer relevant: '+group.reason,createdAt:null,metadata:{questionId:group.id}});
  }
  takeBuffer(chatId) { const buffer = this.buffers.get(chatId); this.buffers.delete(chatId); return buffer; }
  flushBuffer(chatId, buffer) {
    if (buffer?.text) return this.record(chatId, { key: `narration:${buffer.runId}:${randomUUID()}`, kind: 'assistant', text: buffer.text, createdAt: buffer.createdAt, metadata: { provider: buffer.provider, completedSegment: true } });
  }
  providerEvent(event, runId) {
    if (this.closed || !event.conversationId || !runId || this.removed.has(event.conversationId) || this.isPrivate(event.conversationId) || !chatMemoryEnabled(this.settings())) return;
    if (event.type === 'chat.delta' && event.text) {
      const buffer = this.buffers.get(event.conversationId) || { text: '', runId, provider: event.provider, createdAt: new Date().toISOString() };
      buffer.text += event.text; this.buffers.set(event.conversationId, buffer); return;
    }
    if (['chat.tool', 'chat.retry', 'chat.notice'].includes(event.type)) { const buffer = this.takeBuffer(event.conversationId); this.enqueue(async () => {
      await this.flushBuffer(event.conversationId, buffer);
      const nameKey = `${event.conversationId}\0${runId}\0${event.id || event.name}`;
      if (event.name) { this.toolNames.set(nameKey, event.name); if (this.toolNames.size > 8192) this.toolNames.delete(this.toolNames.keys().next().value); }
      const name = event.name || this.toolNames.get(nameKey);
      if (event.type !== 'chat.tool' || !name || !recordableTool(name) || this.isHostTool(name)) return;
      const key = `native:${runId}:${event.id || name}`;
      if (event.input !== undefined) await this.record(event.conversationId, { key: key + ':input', kind: 'tool', text: `${name}\n${JSON.stringify(historyObject(event.input))}`, createdAt: new Date().toISOString() });
      // Streamed output grows by snapshot; keep only the latest per call and store it once the call ends.
      const output = event.historyOutput || event.output;
      if (output) { this.pendingOutputs.set(key, { ...this.pendingOutputs.get(key), chatId: event.conversationId, key, text: clipToolHistory(output), tool: name, status: event.status, capturedAt: new Date().toISOString() }); if (this.pendingOutputs.size > 4096) this.pendingOutputs.delete(this.pendingOutputs.keys().next().value); }
      else if (event.status && this.pendingOutputs.has(key)) this.pendingOutputs.set(key, { ...this.pendingOutputs.get(key), status: event.status, capturedAt: new Date().toISOString() });
      if (['done', 'error'].includes(event.status) || (output && event.input !== undefined)) await this.flushOutput(key);
    }); }
  }
  async flushOutput(key) {
    let pending = this.pendingOutputs.get(key); if (!pending) return;
    // Keep a complete immutable attempt: append can commit before a later
    // observer fails. A subsequent existing flush must replay the same source.
    if (!pending.attempt) {
      pending = { ...pending, attempt: { key: key + ':output', kind: 'echo', text: pending.text, createdAt: pending.capturedAt || new Date().toISOString(), metadata: historyObject({ tool: pending.tool, status: pending.status }) } };
      this.pendingOutputs.set(key, pending);
    }
    const attempt = pending.attempt;
    await this.record(pending.chatId, attempt);
    if (this.pendingOutputs.get(key) !== pending) return;
    const metadata = historyObject({ tool: pending.tool, status: pending.status });
    if (pending.text === attempt.text && JSON.stringify(metadata) === JSON.stringify({ tool: attempt.metadata.tool, status: attempt.metadata.status })) {
      this.pendingOutputs.delete(key); return;
    }
    // A newer snapshot arrived while an earlier attempt was held. Preserve
    // both observations without changing an original or re-executing a tool.
    const createdAt = pending.capturedAt;
    const revision = fingerprint(JSON.stringify([pending.text, createdAt, metadata]));
    const latest = { ...pending, attempt: { key: key + ':output:revision:' + revision, kind: 'echo', text: pending.text, createdAt, metadata: { ...metadata, revisedObservation: true, originalEventKey: key + ':output:part:0' } } };
    this.pendingOutputs.set(key, latest);
    await this.record(latest.chatId, latest.attempt);
    if (this.pendingOutputs.get(key) === latest) this.pendingOutputs.delete(key);
  }
  async flushChatOutputs(chatId) { for (const [key, pending] of [...this.pendingOutputs]) if (pending.chatId === chatId) await this.flushOutput(key); }
  hostCall(chatId, key, name, args, attribution) {
    const identity=workerAttribution(attribution);
    const buffer = this.takeBuffer(chatId);
    return this.enqueue(async () => { await this.flushBuffer(chatId, buffer); if (recordableTool(name)) await this.record(chatId, { key: `host:${key}:input`, kind: 'tool', text: `${name}\n${JSON.stringify(historyObject(args))}`, metadata: identity?{attribution:identity}:{}, createdAt: new Date().toISOString() }); });
  }
  hostResult(chatId, key, name, text, attribution) { const identity=workerAttribution(attribution); return recordableTool(name) ? this.append(chatId, { key: `host:${key}:output`, kind: 'echo', text, createdAt: new Date().toISOString(), metadata: { tool: name, ...(identity?{attribution:identity}:{}) } }) : Promise.resolve(); }
  emitted({type, conversationId, followup, question, helper}) {
    if (type === 'chat.followup' && followup && !this.isPrivate(conversationId)) {
      this.enqueue(() => this.recordFollowup(conversationId, followup));
    } else if (type === 'chat.question' && question && !this.isPrivate(conversationId)) {
      this.enqueue(() => this.recordQuestion(conversationId, question));
    } else if (
      type === 'chat.helper' && helper?.status === 'complete' && helper.text
      && !this.isPrivate(conversationId)
    ) {
      const model = helper.effectiveModel || helper.model;
      this.append(conversationId, {
        key: `helper:${helper.id}:complete`,
        kind: 'work',
        text: `[${helper.provider}/${model}] ${helper.text}`,
        createdAt: helper.finishedAt || null,
        metadata: {provider: helper.provider},
      });
    }
  }
  async prepare(chat, {voice = false} = {}) {
    const unavailable = {usable: false, text: '', lines: [], stats: {enabled: false}};
    if (!this.#canSync(chat)) {
      return unavailable;
    }
    // Explicit joined-cache maintenance must start before this chat prepares context.
    this.preparedChats.add(chat.id);
    try {
      const failures = this.failures;
      await this.sync(chat); await this.queue;
      if (!this.#canSync(chat)) {
        return unavailable;
      }
      this.catchUp(chat.id);
      if (this.failures !== failures) {
        throw Error('The full chat log could not be updated. Recent-message context is being used.');
      }
      let plan;
      if (voice) {
        plan = {view: await this.tree.voiceView(chat.id)};
      } else {
        const {total, ...formatted} = await this.tree.turnPrompt(chat.id);
        plan = {...formatted, view: {total}};
      }
      this.chatStats.set(chat.id, await this.tree.stats(chat.id));
      this.lastError = null;
      return {...plan, stats: this.status(chat.id)};
    } catch (error) {
      this.lastError = String(error.message || error).slice(0,300); this.onStatus(this.status(chat.id));
      return { usable: false, text: '', lines: [], stats: this.status(chat.id) };
    }
  }
  async joinedMaintenanceStatus(chat,options={}) {
    if(!Number.isSafeInteger(options.limit??20)||(options.limit??20)<1||(options.limit??20)>64)throw Error('Invalid maintenance status limit.');
    if(!chat||chat.private===true||this.isPrivate(chat.id)||this.removed.has(chat.id))throw Error('This chat is unavailable.');
    return this.tree.joinedMaintenanceStatus(chat.id,options);
  }
  /** Explicit administration only. The ordinary recording queue waits behind
   * this run; no provider is started or woken by completion. Failed/blocked runs
   * retain the durable fence and can be inspected/resumed explicitly. */
  maintainJoinedHistory(chat,{limit=64,reset=false}={}) {
    if(!Number.isSafeInteger(limit)||limit<1||limit>64||typeof reset!=='boolean')return Promise.reject(Error('Invalid maintenance options.'));
    const unavailable=()=>this.closed?'closed':this.repairing?'other-maintenance':!chat||chat.private===true||this.isPrivate(chat.id)?'private':this.removed.has(chat.id)?'deleted':!chatMemoryEnabled(this.settings())?'disabled':this.isActive(chat.id)?'active':null;
    const reason=unavailable();if(reason)return Promise.resolve({completed:false,reason});
    if(this.preparedChats.has(chat.id))return Promise.resolve({completed:false,reason:'context-already-prepared-reopen-required'});
    if(this.maintainingJoins.has(chat.id))return this.maintainingJoins.get(chat.id);
    // Mark the chat before waiting for previous recordings or async model gates.
    const held=this.compactor?.holdChat?.(chat.id)??Promise.resolve();
    const operation=async()=>{
      await held;
      await this.catchingUp.get(chat.id);
      const reason=unavailable();if(reason)return {completed:false,reason};
      const started=await this.tree.beginJoinedMaintenance(chat.id);
      if(started.missing)return {completed:true,missing:true,pages:0};
      let report,pages=0;
      do {
        const reason=unavailable();if(reason)return {completed:false,reason,pages};
        report=await this.tree.repairJoinedCaches(chat.id,{limit,reset:pages===0&&(reset||started.newRun===true)});pages++;
        if(report.phase==='restart-required')return {completed:false,reason:'restart-required',pages,report};
        await new Promise(resolve=>setImmediate(resolve));
      } while(report.phase!=='done');
      const publication=await this.tree.finishJoinedMaintenance(chat.id);
      return {completed:publication.released,pages,report,publication};
    };
    const run=this.queue.then(operation);
    this.queue=run.catch(error=>{this.failures++;this.lastError=String(error.message||error).slice(0,300);this.onStatus(this.status(chat.id));});
    const finished=run.finally(async()=>{
      try {
      const state=await this.tree.joinedMaintenanceStatus(chat.id,{limit:1});
      if(!state.fenced)this.compactor?.releaseChat?.(chat.id);
      this.onStatus(this.status(chat.id));
      } finally { if(this.maintainingJoins.get(chat.id)===finished)this.maintainingJoins.delete(chat.id); }
    });
    this.maintainingJoins.set(chat.id,finished);
    return finished;
  }
  /** Builds queued tool-only entries page by page in the background; SQLite only, never a model request. */
  catchUp(chatId) {
    if (this.maintainingJoins.has(chatId)) return;
    if (this.catchingUp.has(chatId) || typeof this.tree.classifyDeterministic !== 'function') return this.catchingUp.get(chatId);
    const run = (async () => {
      let cursor = null, classified = 0;
      if (!await this.tree.deterministicPending?.(chatId)) return;
      do {
        if (this.closed || this.removed.has(chatId)) return;
        const page = await this.tree.classifyDeterministic(chatId, { cursor });
        cursor = page.cursor; classified += page.classified;
        await new Promise(resolve => setImmediate(resolve));
      } while (cursor);
      if (classified && !this.closed && !this.removed.has(chatId)) await this.publishStats(chatId);
    })().catch(() => {}).finally(() => this.catchingUp.delete(chatId));
    this.catchingUp.set(chatId, run);
    return run;
  }
  /** A few earlier passages matching concrete terms in the recent conversation. Never blocks or fails a reply. */
  recall(chat, messages, view) {
    try {
      if (!this.search || this.settings().chatMemoryRecall === false || !chatMemoryEnabled(this.settings())) return '';
      const terms = recallTerms(messages);
      if (!terms.length) return '';
      const entries = view?.entries || view?.nodes || [], newestId = view?.total ?? (entries.reduce((high, entry) => Math.max(high, (entry.id ?? 0) + (entry.count ?? 1)), 0) || Infinity);
      return recallBlock(this.search.find(terms.join(' '), { chatIds: [chat.id], limit: 12 }), { newestId, terms });
    } catch { return ''; }
  }
  clearToolNames(chatId) { for (const key of this.toolNames.keys()) if (key.startsWith(chatId+'\0')) this.toolNames.delete(key); }
  async finish(chat) { if(chat.private===true||this.isPrivate(chat.id))return; this.buffers.delete(chat.id); await this.enqueue(() => this.flushChatOutputs(chat.id)); await this.sync(chat); await this.queue; this.clearToolNames(chat.id); this.search?.touch(chat.id); }
  status(chatId) {
    return { enabled: chatMemoryEnabled(this.settings()), summariesEnabled: this.settings().chatMemorySummaries !== false && this.settings().chatMemoryOnDemand === true, ...(this.chatStats.get(chatId) || {}), repair: { running: this.repairing === true, failed: this.repairFailed === true, ...(this.repairResult || {}) }, background: this.compactor?.stats?.() || { state: 'starting' }, backfill: this.backfill?.status?.() || null, lastError: this.lastError };
  }
  async inspectSnapshot(chatId) {
    const pending = this.queue;
    if(!this.repairing)await pending;
    if (this.removed.has(chatId) || this.isPrivate(chatId)) return { enabled: false, lastError: 'This chat is unavailable.' };
    const stats = await this.tree.stats(chatId);
    const progress = await this.tree.progress?.([chatId], { limit: 1 });
    return { ...this.status(chatId), ...stats, progress: progress?.totals || null, coverage: { transcriptSynced: this.imported.has(chatId), throughMessages: this.positions.get(chatId) || 0, pendingRecording: this.queue !== pending } };
  }
  async remove(chatId) { this.removed.add(chatId); this.buffers.delete(chatId); for (const [key, pending] of [...this.pendingOutputs]) if (pending.chatId === chatId) this.pendingOutputs.delete(key); await this.compactor?.cancelChat?.(chatId); await this.queue; this.clearToolNames(chatId); await this.tree.removeChat(chatId); await this.search?.remove(chatId); this.imported.delete(chatId); this.positions.delete(chatId); this.chatStats.delete(chatId); }
  close() {
    // Drain accepted recordings, then wait for any repair read already in flight.
    this.#closing ??= this.queue.then(async () => {
      this.closed = true;
      await Promise.allSettled([this.#followupRepair, ...this.catchingUp.values()]);
      this.repairing = false;
      this.buffers.clear();
      this.pendingOutputs.clear();
      await Promise.allSettled([...this.maintainingJoins.values()]);
      await this.compactor?.close();
      await this.search?.close();
      await this.tree.close();
    });
    return this.#closing;
  }
}
