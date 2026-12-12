import {randomUUID} from 'node:crypto';
import {readWatchResult} from './schedule-watch.mjs';

const reportLimit = 256 * 1024;
const untouchedRun = chat => chat && !chat.watchTaskId && !chat.private && !chat.channel
  && !chat.pinned && !chat.archived && (chat.messages || []).filter(row => row.role === 'user').length === 1;
const ownRun = (chat, taskId) => untouchedRun(chat) && (chat.background === true || chat.watchScanTaskId === taskId);

/** A scan uses a fresh restricted chat. Only its finished report enters this
 * normal conversation, so discussing a find never changes the next scan. */
export class WatchReports {
  constructor({store, sync = async () => {}, discard = async () => false, isActive = () => false, waitForIdle = async () => {}, now = () => new Date()}) {
    Object.assign(this, {store, sync, discard, isActive, waitForIdle, now});
  }

  async publish({task, conversationId, report, runId, createdAt, onSaved = async () => {}}) {
    if (!task?.id || !runId || task.watch !== true || task.conversationId || task.delivery !== 'desktop') throw Error('Choose a desktop watch with its own report chat.');
    if (typeof report !== 'string' || !report.trim() || Buffer.byteLength(report, 'utf8') > reportLimit) throw Error('The watch report must contain text up to 256 KiB.');
    // A watch may share another watch's report chat, so related watches collect in one place.
    // If that watch is gone or no longer keeps its own chat, this watch keeps its own instead.
    const schedules = this.store.state.schedules || [];
    const host = task.reportTaskId && task.reportTaskId !== task.id ? schedules.find(item => item.id === task.reportTaskId && item.watch === true && !item.conversationId && !item.reportTaskId && (item.projectId || '') === (task.projectId || '')) : null;
    const owner = host || task;
    const shared = !!host || schedules.some(item => item.reportTaskId === task.id && item.id !== task.id);
    const projectId = owner.projectId || '';
    const matchesRun = row => row.watchReport?.taskId === task.id
      && row.watchReport.runId === runId;
    const findReportChat = () => {
      const {conversations, clientScopes} = this.store.state;
      const bindings = clientScopes?.bindings;
      const scopedProject = bindings?.some(binding =>
        binding.kind === 'project' && binding.id === projectId);
      let configured, saved;
      for (const chat of conversations) {
        if (!chat.watchTaskId || chat.private || chat.channel || chat.background
          || (chat.projectId || '') !== projectId) {
          continue;
        }
        if (!configured && chat.watchTaskId === owner.id) {
          configured = chat;
        }
        // A receipt can be durable before its workflow link is saved. Recover
        // its original destination even if the watch now sends elsewhere.
        if (scopedProject || chat.watchScanTaskId || bindings?.some(binding =>
          binding.kind === 'chat' && binding.id === chat.id)) {
          continue;
        }
        if (!chat.messages.some(matchesRun)) {
          continue;
        }
        if (saved && saved !== chat) {
          throw Error('More than one saved report matches this watch run. '
            + 'Review the report chats before retrying.');
        }
        saved = chat;
      }
      return saved || configured;
    };
    let chat = findReportChat();
    while (chat && this.isActive(chat.id)) {
      const waitingId = chat.id;
      await this.waitForIdle(waitingId);
      // The chat can be removed, moved or replaced while the reply finishes.
      chat = findReportChat();
      if (chat?.id === waitingId && this.isActive(waitingId)) {
        throw Error('The watch report chat is replying. The scan report has been kept.');
      }
    }
    if (!chat) {
      chat = this.store.create(task.provider);
      Object.assign(chat, {title: owner.name, titleSource: 'manual', watchTaskId: owner.id});
      if (projectId) {
        chat.projectId = projectId;
      }
    }
    if (!chat.messages.some(matchesRun)) {
      const timestamp = createdAt && Number.isFinite(Date.parse(createdAt)) ? createdAt : this.now().toISOString();
      // In a shared chat each find names the watch it came from.
      const content = shared ? `**${String(task.name || 'Watch').replace(/[*\r\n]/g, ' ').trim()}**\n\n${report}` : report;
      chat.messages.push({id: randomUUID(), role: 'assistant', content, createdAt: timestamp, provider: task.provider,
        watchReport: {taskId: task.id, runId}});
      // A later discussion must see the appended report, even if it previously
      // used a persistent provider session that knows only the earlier turns.
      chat.sessions = {}; delete chat.sessionSeen; delete chat.contextSent;
      chat.updatedAt = this.now().toISOString();
    }
    task.watchReportChatId = chat.id;
    // Persist the destination before cleaning up anything. A failed or repeated
    // save can only reuse this run's message, never append it twice.
    await this.store.save();
    await this.sync(chat);
    // Bind the workflow to its durable destination before removing its scan.
    await onSaved(chat.id);
    const source = this.store.state.conversations.find(item => item.id === conversationId);
    let removed = !source;
    if (source && source.id !== chat.id && ownRun(source, task.id) && !this.isActive(source.id)) {
      removed = await this.discard(source.id).catch(() => false);
    }
    return {conversationId: chat.id, cleanupPending: !removed && source?.id !== chat.id};
  }

  /** Move reports already bound to completed desktop workflows. Do not infer
   * ownership from a title, copy scanner prompts, or remove a user's discussion. */
  async migrate(tasks, runs) {
    const results = [];
    for (const task of tasks || []) {
      if (task.watch !== true || task.conversationId || task.delivery !== 'desktop') continue;
      const reports = (runs || []).filter(run => run.taskId === task.id && run.status === 'complete' && run.delivery?.channel === 'desktop' && run.artifact?.text)
        .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
      for (const run of reports) {
        const source = this.store.state.conversations.find(chat => chat.id === run.conversationId);
        if (!source || !untouchedRun(source) || this.isActive(source.id) || (source.projectId || '') !== (task.projectId || '')) continue;
        const request = source.messages.find(row => row.role === 'user');
        if (!ownRun(source, task.id) && (request?.scheduled || source.titleSource !== 'manual' || source.title !== task.name || source.permissionMode !== 'read-only')) continue;
        const reply = [...source.messages].reverse().find(row => row.role === 'assistant');
        if (readWatchResult(reply?.content).report !== run.artifact.text) continue;
        // Older scans lost their background flag when they finished. A saved
        // workflow plus the unchanged report proves which scan this was.
        source.watchScanTaskId = task.id;
        const result = await this.publish({task, conversationId: source.id, report: run.artifact.text, runId: run.id, createdAt: run.finishedAt || run.startedAt,
          onSaved:async targetId=>{run.conversationId=targetId;if(task.last?.conversationId===source.id)task.last.conversationId=targetId;await this.store.save();}});
        results.push(result);
      }
    }
    return results;
  }
}
