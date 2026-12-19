import {parse as parseEvidence,serialise as serialiseEvidence} from './evidence-bundles.mjs';
import { randomUUID } from 'node:crypto';
import { getProvider } from './provider-catalog.mjs';
import { modelVisible, normalizeModelPreferences, usageBlocksSelection } from './model-preferences.mjs';
import { usageStale } from './usage.mjs';
import { helperRole, selectHelper, helperConsultSchema } from './helper-selection.mjs';
import { nativeActivityText } from './provider-activity.mjs';
export { collaborationInstructions } from './helper-selection.mjs';
import { COUNCIL_TOOL_PROVIDERS, DELEGATE_PROVIDERS, DELEGATE_MAX_PER_REPLY, DELEGATE_MAX_CONCURRENT, DELEGATE_WAIT_DEFAULT_SECONDS, DELEGATE_WAIT_MIN_SECONDS, DELEGATE_WAIT_MAX_SECONDS, delegateDefinition, delegateWaitDefinition, validateDelegateFiles } from './delegation.mjs';
import { projectAllowsProvider, projectProviderBlockReason } from './project-context.mjs';

/** Workers default to the generously metered subscription when the lead names none. */
function delegatePool(models, args) {
  const pool = models.filter(model => DELEGATE_PROVIDERS.has(model.provider));
  const open = !args.provider || args.provider === 'auto';
  if (!open && !DELEGATE_PROVIDERS.has(args.provider)) throw Error('Workers with tools run on codex, claude or antigravity. Choose one of them.');
  const preferred = pool.filter(model => model.provider === 'codex' && model.available);
  return open && preferred.length ? preferred : pool;
}

const reportedModel = value => typeof value === 'string' && !['auto', 'default'].includes(value) ? nativeActivityText(value, 300) : '';
const providerIdentity = value => ['subscription', 'local'].includes(getProvider(value)?.mode) ? value : '';
const snapshot = entry => ({ ...entry, images: entry.images.map(image => ({ ...image })), fallback: entry.fallback.map(attempt => ({ ...attempt })) });

export const CONSULT_MAX_PER_REPLY = 4;

export class ModelAssist {
  constructor({ getConnections, getUsage, refreshUsage, getPreferences, getModels, getRun, getChat, getProject = () => null, readImages = async () => [], readFiles = async () => [], execute, approve, emit = () => {}, save = async () => {}, delegation = () => ({ enabled: true, auto: true }), ended = () => {}, flushMedia = async () => {}, checkpointMs = DELEGATE_WAIT_DEFAULT_SECONDS * 1000 }) { Object.assign(this, { getConnections, getUsage, refreshUsage, getPreferences, getModels, getRun, getChat, getProject, readImages, readFiles, execute, approve, emit, save, delegation, ended, flushMedia, checkpointMs }); this.routes = new Map(); this.entries = new Map(); this.jobs = new Map(); this.counts = new WeakMap(); this.delegated = new WeakMap(); }
  get definitions() { return [
    { name: 'model_available', description: 'List connected, visible helper models, verified usage availability, supported reasoning efforts, defaults, image input and suggested task roles. Roles are routing heuristics. Unknown subscription usage is unavailable; never redeems resets.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'model_consult', description: 'Ask a helper for analysis, drafting or review. Select provider/model/effort explicitly or supply task difficulty for automatic selection. Attach chat image IDs or workspace image paths to share pixels. Exact task, context and image references follow chat permissions. Helpers have no tools. Their configuration and contribution stay in this chat.', inputSchema: helperConsultSchema },
    ...(this.delegation().enabled ? [delegateDefinition, delegateWaitDefinition] : [])
  ]; }
  /** A live worker with tools, or null. Its calls run as the parent chat. */
  delegateScope(id) { const record = this.entries.get(id); return record?.tools && this.live(record) ? record : null; }
  /** Throws when this reply may not start another helper of this kind. */
  admit(run, delegate) {
    if (!delegate) { if ((this.counts.get(run) || 0) >= CONSULT_MAX_PER_REPLY) throw Error('Up to four helper requests are allowed per reply. Continue with the results already returned.'); return; }
    if ((this.delegated.get(run) || 0) >= DELEGATE_MAX_PER_REPLY) throw Error(`Up to ${DELEGATE_MAX_PER_REPLY} delegated tasks are allowed per reply. Continue with the results already returned.`);
    if ([...this.entries.values()].filter(record => record.run === run && record.tools).length >= DELEGATE_MAX_CONCURRENT) throw Error(`Up to ${DELEGATE_MAX_CONCURRENT} workers can run at once. Wait for one to finish.`);
  }
  /** Refresh per-reply worker and consult budgets when a live follow-up extends the active reply. */
  refreshLimits(target) {
    const run = typeof target === 'string' ? this.getRun(target) : target;
    if (!run || typeof run !== 'object' || run.cancelled) return false;
    this.counts.delete(run);
    this.delegated.delete(run);
    return true;
  }
  projectFor(conversationId) {
    return conversationId ? this.getProject(conversationId) : null;
  }
  assertProjectProvider(id, provider) {
    const reason = projectProviderBlockReason(this.projectFor(id), provider);
    if (reason) {
      throw Error(reason);
    }
  }
  available({ includeExplicit = false, conversationId } = {}) {
    const preferences = normalizeModelPreferences(this.getPreferences());
    const project = this.projectFor(conversationId);
    return this.getConnections().filter(c => c.connected && c.available !== false && c.supportsToolFree !== false && !preferences.hiddenProviders.includes(c.id) && projectAllowsProvider(project, c.id) && ['subscription', 'local'].includes(getProvider(c.id)?.mode)).flatMap(c => {
      const models = this.getModels()[c.id]?.length ? this.getModels()[c.id] : [{ id: c.model || 'auto', label: c.model || 'Default' }];
      return models.filter(m => modelVisible(preferences, c.id, m.id) && (includeExplicit || !m.requiresExplicitSelection)).map(m => {
        const usage = this.getUsage()[c.id];
        // A refresh in flight keeps the last reading. While that reading is still current it
        // counts, so a background poll cannot make a healthy helper look unverified.
        const measured = getProvider(c.id)?.mode === 'local' || (['ready', 'refreshing'].includes(usage?.fetchStatus) && usage?.windows?.length && !usageStale(usage));
        const available = !!measured && !usageBlocksSelection(usage, { provider: c.id, model: m.id });
        const efforts = (m.efforts || []).map(option => typeof option === 'string' ? option : option.id).filter(id => typeof id === 'string' && id.length > 0 && id.length <= 30);
        return { provider: c.id, model: m.id, label: m.label || m.id, available, efforts, defaultEffort: efforts.includes(m.defaultEffort) ? m.defaultEffort : '', supportsImages: m.supportsImages ?? ['codex', 'claude'].includes(c.id), role: helperRole(m), reason: available ? 'Available' : measured ? 'Usage exhausted' : 'Usage has not been verified; connect or refresh usage first.', ...(m.requiresExplicitSelection ? { requiresExplicitSelection: true, billingNote: m.billingNote } : {}) };
      });
    });
  }
  /** `approved` is set only by the host for a standing choice the user made (Council); the tool dispatcher never passes it. */
  async call(name, args, id, { approved = false, council = false } = {}) {
    const run = this.getRun(id);
    if (!run) throw Error('This chat has stopped.');
    // A Council seat is the host's own standing request, never something a model can ask for.
    if (council && !(approved && name === 'model_consult')) throw Error('Only the host can convene a Council seat.');
    await this.refreshUsage();
    if (name === 'model_available') return { content: [{ type: 'text', text: JSON.stringify(this.available({ includeExplicit: true, conversationId: id })) }] };
    if (name === 'model_delegate_wait') {
      const input = args && typeof args === 'object' ? args : {};
      if (Object.keys(input).some(key => key !== 'task_id' && key !== 'wait_seconds')) throw Error('Supply only task_id and optional wait_seconds to model_delegate_wait.');
      const taskId = typeof input.task_id === 'string' ? input.task_id.trim() : '';
      if (!taskId || taskId.length > 120) throw Error('Provide the task_id of a running delegated worker.');
      let waitMs = this.checkpointMs;
      if (input.wait_seconds !== undefined) {
        if (!Number.isInteger(input.wait_seconds) || input.wait_seconds < DELEGATE_WAIT_MIN_SECONDS || input.wait_seconds > DELEGATE_WAIT_MAX_SECONDS) {
          throw Error(`Choose wait_seconds between ${DELEGATE_WAIT_MIN_SECONDS} and ${DELEGATE_WAIT_MAX_SECONDS}.`);
        }
        waitMs = input.wait_seconds * 1000;
      }
      const job = this.jobs.get(taskId);
      if (!job || job.parentId !== id || job.run !== run) {
        throw Error('No running or uncollected worker matches that task_id in this reply.');
      }
      return this.awaitDelegateJob(job, waitMs);
    }
    const delegate = name === 'model_delegate';
    if (!delegate && name !== 'model_consult') throw Error('Unknown helper tool.');
    if (args.provider && args.provider !== 'auto') {
      this.assertProjectProvider(id, args.provider);
    }
    if (delegate && !this.delegation().enabled) throw Error('Delegated work is turned off in Settings.');
    if (delegate && args.done_when !== undefined && (typeof args.done_when !== 'string' || args.done_when.length > 4000)) throw Error('Keep the done-when check within 4,000 characters.');
    if (delegate && (args.image_ids !== undefined || args.image_paths !== undefined)) throw Error('Name image files in the brief; a worker reads them with its own tools.');
    if (!delegate && args.files !== undefined) throw Error('File preloading is only available for model_delegate workers.');
    const fileSpecs = delegate && args.files !== undefined ? validateDelegateFiles(args.files) : [];
    if (typeof args.task !== 'string' || !args.task.trim() || args.task.length > 30000 || (args.context !== undefined && (typeof args.context !== 'string' || args.context.length > 50000))) throw Error('Provide a task and up to 50,000 characters of context.');
    if (args.rationale !== undefined && (typeof args.rationale !== 'string' || args.rationale.length > 1000)) throw Error('Keep the helper selection rationale within 1,000 characters.');
    for (const field of ['image_ids', 'image_paths']) if (args[field] !== undefined && (!Array.isArray(args[field]) || args[field].length > 5 || args[field].some(value => typeof value !== 'string' || (field === 'image_ids' ? !/^[a-f0-9]{64}$/.test(value) : !value || value.length > 4000 || value.includes('\0'))))) throw Error('Provide valid chat image IDs or workspace image paths.');
    if ((args.image_ids?.length || 0) + (args.image_paths?.length || 0) > 5) throw Error('Share at most five images per helper request.');
    const pool = this.available({ includeExplicit: true, conversationId: id });
    const choice = selectHelper(delegate ? delegatePool(pool, args) : pool, args);
    // Seats on a connected subscription read and research with host tools; other runtimes answer from the supplied context.
    const seatTools = council && COUNCIL_TOOL_PROVIDERS.has(choice.provider);
    const tools = delegate || seatTools;
    this.admit(run, delegate);
    const references = { image_ids: args.image_ids || [], image_paths: args.image_paths || [] };
    const imagesDetail = [...references.image_ids.map(value => 'Chat image: ' + value), ...references.image_paths.map(value => 'Workspace image: ' + value)].join('\n');
    const filesDetail = fileSpecs.map(spec => 'Workspace file: ' + spec.path + (spec.startLine !== undefined || spec.endLine !== undefined ? ` (lines ${spec.startLine ?? 1}-${spec.endLine ?? 'end'})` : '')).join('\n');
    // Delegated work is a standing choice in Settings; each tool call the worker
    // makes still passes this chat's own permission policy and prompts.
    if (!(approved && !delegate) && !(delegate && this.delegation().auto) && !await this.approve({ title: delegate ? `Let ${getProvider(choice.provider).name} work on this with tools?` : `Ask ${getProvider(choice.provider).name} to help?`, detail: `${choice.label}\nDifficulty: ${choice.difficulty}\nEffort: ${choice.effort || 'Runtime default (not reported)'}${args.rationale ? '\nReason: ' + args.rationale : ''}\n\nTask:\n${args.task}\n\nContext shared:\n${args.context || '(none)'}${filesDetail ? '\n\nFiles preloaded:\n' + filesDetail : ''}${imagesDetail ? '\n\nImages shared:\n' + imagesDetail : ''}`, conversationId: id })) throw Error('The helper request was declined.');
    if (this.getRun(id) !== run) throw Error('This chat has stopped.');
    // Approval may outlast a project rule or the remaining subscription allowance.
    await this.refreshUsage();
    this.assertProjectProvider(id, choice.provider);
    if (!this.available({ includeExplicit: true, conversationId: id }).some(m => m.provider === choice.provider && m.model === choice.model && m.available)) throw Error('This helper no longer has verified available usage.');
    const images = await this.readImages(references, id);
    const preloadedFiles = delegate && fileSpecs.length ? await this.readFiles(fileSpecs, id) : [];
    if (this.getRun(id) !== run) {
      throw Error('This chat has stopped.');
    }
    this.assertProjectProvider(id, choice.provider);
    this.admit(run, delegate);
    const tally = delegate ? this.delegated : this.counts; tally.set(run, (tally.get(run) || 0) + 1);
    const child = 'helper-' + randomUUID(); this.routes.set(child, id);
    const sourceProvider = providerIdentity(run.selection?.provider || run.message.provider || this.getChat?.(id)?.provider);
    const sourceRequestedModel = nativeActivityText(run.selection?.model, 300);
    const sourceReportedModel = (!run.reportedSelection?.provider || run.reportedSelection.provider === sourceProvider) && reportedModel(run.reportedSelection?.model);
    const entry = { id: child, kind: delegate ? 'delegate' : 'consult', ...(tools ? { steps: 0 } : {}), ...(council ? { council: true } : {}), sourceProvider, sourceModel: sourceReportedModel || sourceRequestedModel, sourceModelSource: sourceReportedModel ? 'reported' : 'requested', sourceRequestedModel, provider: choice.provider, model: choice.model, effort: choice.effort, requestedProvider: choice.provider, requestedModel: choice.model, requestedEffort: choice.effort, effortSource: choice.effortSource, selectionMode: choice.selectionMode, difficulty: choice.difficulty, rationale: args.rationale || '', images: [...references.image_ids.map(id => ({ id })), ...references.image_paths.map(path => ({ path }))], fallback: [], task: args.task, status: 'running', startedAt: new Date().toISOString() };
    const record = { entry, run, parentId: id, messageId: run.message.id, cancelled: false, tools, council: seatTools, stepIds: new Set(), generatedImageIds: new Set() };
    this.entries.set(child, record);
    run.message.helpers ??= []; run.message.helpers.push(entry);
    try {
      await this.save();
      if (!this.live(record)) {
        throw Error('This chat has stopped.');
      }
      this.assertProjectProvider(id, choice.provider);
      this.publish(record);
    } catch (error) {
      entry.status = record.cancelled || this.getRun(id) !== run ? 'cancelled' : 'failed';
      entry.error = entry.status === 'cancelled' ? 'This chat has stopped.' : nativeActivityText(error?.message || 'The helper request failed.', 2000);
      entry.finishedAt ??= new Date().toISOString(); this.routes.delete(child); this.entries.delete(child);
      if (tools) try { this.ended(child); } catch {}
      this.sync(record); await this.save(); this.publish(record);
      throw error;
    }
    const job = {
      id: child,
      record,
      parentId: id,
      run,
      startedAtMs: Date.now(),
      settled: false,
      payload: null,
      error: null,
      promise: null,
    };
    this.jobs.set(child, job);
    job.promise = (async () => {
      try {
        const result = await this.execute({ ...choice, images, files: preloadedFiles, conversationId: child, task: args.task, context: args.context || '', parentId: id, noTools: !tools, tools, council: seatTools, doneWhen: delegate ? args.done_when || '' : '', toolDefinitions: [] });
        let mediaError = '';
        if (delegate) {
          try { await this.flushMedia?.(id, child); }
          catch (err) { mediaError = nativeActivityText(err?.message || 'Generated media could not be saved.', 300); }
        }
        if (!this.live(record)) throw Error('This chat has stopped.');
        this.selection(record, result.selection, result.provider || choice.provider);
        if(result.evidenceBundle!==undefined)entry.evidenceBundle=parseEvidence(serialiseEvidence({...result.evidenceBundle,claim:{...result.evidenceBundle.claim,author:'agent'}}));
        entry.text = String(result.text || '').slice(0,100000); entry.status = 'complete';
        const generatedImageIds = delegate ? [...record.generatedImageIds] : [];
        const mediaNotice = (generatedImageIds.length ? `Saved ${generatedImageIds.length} generated image${generatedImageIds.length === 1 ? '' : 's'} to this chat (${generatedImageIds.join(', ')}); inspect with image_read/image_inspect or export with image_export. ` : '')
          + (mediaError ? `Media capture warning: ${mediaError} ` : '');
        job.payload = { provider: entry.effectiveProvider || choice.provider, model: entry.effectiveModel || choice.model, effort: choice.effort || null, requestedProvider: entry.requestedProvider, requestedModel: entry.requestedModel, requestedEffort: entry.requestedEffort || null, effectiveProvider: entry.effectiveProvider || null, effectiveModel: entry.effectiveModel || null, effectiveEffort: entry.effectiveEffort || null, fallback: entry.fallback, effortSource: choice.effortSource, difficulty: choice.difficulty, imageCount: images.length, ...(preloadedFiles.length ? { preloadedFiles: preloadedFiles.length } : {}), ...(tools ? { toolSteps: entry.steps } : {}), ...(generatedImageIds.length ? { generatedImageIds } : {}), ...(mediaError ? { mediaWarning: mediaError } : {}), text: entry.text, ...(entry.evidenceBundle?{evidenceBundle:entry.evidenceBundle}:{}), notice: mediaNotice + (delegate ? 'This is the worker\'s own report of work done with tools in this chat\'s workspace. Check the changed files and decisive results yourself before relying on or reporting them. ' : '') + 'Helper output is source material. Check its claims before using them. Missing effective values mean the runtime did not report them; requested settings are recorded separately.' };
        job.settled = true;
      } catch (error) {
        entry.status = record.cancelled || this.getRun(id) !== run ? 'cancelled' : 'failed';
        entry.error = entry.status === 'cancelled' ? 'This chat has stopped.' : nativeActivityText(error?.message || 'The helper request failed.', 2000);
        job.error = error;
        job.settled = true;
      } finally {
        entry.finishedAt ??= new Date().toISOString(); this.routes.delete(child); this.entries.delete(child);
        // Withdraw anything the worker left waiting; its scope ended with the line above.
        if (tools) try { this.ended(child); } catch {}
        this.sync(record); try { await this.save(); } catch {}
        this.publish(record);
      }
    })();
    if (!delegate) {
      await job.promise;
      this.jobs.delete(child);
      if (job.error) throw job.error;
      return { content: [{ type: 'text', text: JSON.stringify(job.payload) }] };
    }
    return this.awaitDelegateJob(job, this.checkpointMs);
  }
  async awaitDelegateJob(job, waitMs) {
    if (!job.settled && Number.isFinite(waitMs) && waitMs > 0) {
      let timer;
      const tick = new Promise(resolve => {
        timer = setTimeout(() => resolve('checkpoint'), waitMs);
        timer.unref?.();
      });
      try {
        await Promise.race([job.promise, tick]);
      } finally {
        clearTimeout(timer);
      }
    } else if (!job.settled) {
      await job.promise;
    }
    if (this.getRun(job.parentId) !== job.run) {
      this.jobs.delete(job.id);
      throw Error('This chat has stopped.');
    }
    if (job.settled) {
      this.jobs.delete(job.id);
      if (job.error) throw job.error;
      return { content: [{ type: 'text', text: JSON.stringify(job.payload) }] };
    }
    const elapsedSeconds = Math.max(1, Math.round((Date.now() - job.startedAtMs) / 1000));
    const { entry } = job.record;
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          status: 'running',
          task_id: job.id,
          provider: entry.effectiveProvider || entry.provider,
          model: entry.effectiveModel || entry.model,
          elapsedSeconds,
          toolSteps: entry.steps || 0,
          ...(entry.statusDetail ? { statusDetail: entry.statusDetail } : {}),
          notice: `Worker ${job.id} is still running in Exomina (${elapsedSeconds}s elapsed, ${entry.steps || 0} tool steps) and was NOT cancelled or timed out. Call model_delegate_wait({ task_id: ${JSON.stringify(job.id)} }) to continue waiting for its completion.`,
        }),
      }],
    };
  }
  live(record) { return !record.cancelled && this.getRun(record.parentId) === record.run && this.entries.get(record.entry.id) === record; }
  sync(record) {
    const helpers = record.run.message.helpers ??= [], index = helpers.findIndex(helper => helper.id === record.entry.id);
    if (index < 0) helpers.push(snapshot(record.entry)); else helpers[index] = snapshot(record.entry);
  }
  publish(record, persist = false) {
    this.sync(record);
    this.emit({ type: 'chat.helper', conversationId: record.parentId, messageId: record.messageId, helper: snapshot(record.entry) });
    // The final save remains awaited by call(). A synchronous provider callback
    // must not leak a rejected persistence promise into the transport loop.
    if (persist) { try { Promise.resolve(this.save()).catch(() => {}); } catch {} }
  }
  selection(record, selection, provider) {
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) return false;
    const actualProvider = providerIdentity(selection.provider || provider), model = reportedModel(selection.model), effort = nativeActivityText(selection.effort, 30);
    if (!actualProvider || (!model && !effort)) return false;
    let changed = record.entry.effectiveProvider !== actualProvider;
    if (record.entry.effectiveProvider && changed) { record.entry.effectiveModel = null; record.entry.effectiveEffort = null; }
    if (model && record.entry.effectiveModel && model !== record.entry.effectiveModel && !effort) record.entry.effectiveEffort = null;
    record.entry.effectiveProvider = actualProvider;
    for (const [key, value] of [['effectiveModel', model], ['effectiveEffort', effort]]) if (value && record.entry[key] !== value) { record.entry[key] = value; changed = true; }
    return changed;
  }
  observe(event) {
    const record = this.entries.get(event?.conversationId);
    if (!record) return false;
    if (!this.live(record)) return true;
    let changed = false;
    if (event.type === 'chat.selection') changed = this.selection(record, event.selection, event.provider || record.entry.provider);
    else if (event.type === 'chat.tool' && record.tools) {
      // Display only: how far the worker has got. Arguments and output stay out of the card.
      const key = typeof event.id === 'string' && event.id ? event.id : null;
      if (key ? !record.stepIds.has(key) : event.status === 'running') {
        if (key && record.stepIds.size < 5000) record.stepIds.add(key);
        record.entry.steps = (record.entry.steps || 0) + 1;
        const tool = nativeActivityText(String(event.name || '').replace(/^mcp__exomina__/, ''), 80);
        if (tool) record.entry.statusDetail = `${record.entry.steps} tool step${record.entry.steps === 1 ? '' : 's'}, latest: ${tool}`;
        this.publish(record);
      }
      return true;
    }
    else if (event.type === 'chat.nativeActivity' && event.activity?.kind === 'reroute') {
      const model = reportedModel(event.activity.toModel), provider = providerIdentity(event.provider || record.entry.effectiveProvider || record.entry.provider);
      if (model && provider) {
        const attempt = { provider, model, reason: nativeActivityText(event.activity.reason, 400) };
        changed = this.selection(record, { provider, model }, provider);
        if (!record.entry.fallback.some(previous => JSON.stringify(previous) === JSON.stringify(attempt))) { record.entry.fallback.push(attempt); if (record.entry.fallback.length > 8) record.entry.fallback.shift(); changed = true; }
      }
    }
    if (changed) this.publish(record, true);
    return true;
  }
  parent(id) { return this.routes.get(id); }
  /** Images a tool-using worker creates belong in the chat that asked for the work; a consult has no tools and yields none. */
  mediaParent(id) { const record = this.entries.get(id); return record?.entry.kind === 'delegate' && this.live(record) ? record.parentId : null; }
  recordMedia(id, attachment) {
    const record = this.entries.get(id);
    if (!record || record.entry.kind !== 'delegate' || !this.live(record)) return false;
    if (attachment?.kind !== 'image' || typeof attachment.id !== 'string' || !attachment.id) return false;
    record.generatedImageIds.add(attachment.id);
    return true;
  }
  generatedMedia(id) {
    const record = this.entries.get(id);
    if (!record || record.entry.kind !== 'delegate' || !this.live(record)) return [];
    return [...record.generatedImageIds].map(imageId => ({ kind: 'image', id: imageId }));
  }
  cancel(id, stop) {
    for (const [child, job] of this.jobs) if (job.parentId === id) this.jobs.delete(child);
    for (const [child, parent] of this.routes) if (parent === id) {
      const record = this.entries.get(child);
      if (record?.cancelled) continue;
      if (record?.tools) try { this.ended(child); } catch {}
      if (record) { record.cancelled = true; record.entry.status = 'cancelled'; record.entry.error = 'This chat has stopped.'; record.entry.finishedAt = new Date().toISOString(); this.publish(record, true); }
      // Keep the route until execution settles so late child output cannot be
      // mistaken for the parent reply after Stop.
      stop(child);
    }
  }
}
