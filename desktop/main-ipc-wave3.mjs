// Wave 3 IPC router: Morning Strip + System Health, Unified Automations overview,
// and One-Click R&D Adoption Queue (diff preview + backup/git-checkpoint adoption).
import path from 'node:path';
import { buildMorningStrip } from './morning-strip.mjs';
import { buildReleasePipeline } from './system-health.mjs';
import { buildAutomationsOverview } from './automations-hub.mjs';
import { buildAdoptionQueue, previewAdoptionDiff, adoptSelectedFiles } from './rnd-adoption-queue.mjs';

export const WAVE3_IPC_METHODS = new Set([
  'home.morningStrip',
  'automations.overview',
  'rnd.adoption.queue',
  'rnd.adoption.diff',
  'rnd.adoption.apply',
]);

// Destination-root lock so two adoption runs cannot interleave on the same source folder.
const activeAdoptionRoots = new Set();

export async function handleWave3Ipc(method, payload = {}, deps) {
  const {
    store,
    workbench,
    agentTriggers,
    workPlans,
    featurePackages,
    featureSandbox,
    rnd,
    updater,
    approvals,
    active,
    external,
    remoteAccess,
    cloudClient,
    hub,
    chatMemory,
    homeDir,
    dataDir,
  } = deps;

  switch (method) {
    case 'home.morningStrip': {
      const updateStatus = updater ? await updater.status().catch(() => null) : null;
      const wb = workbench?.view?.() || {};
      const plansRaw = workPlans?.view?.();
      const workPlansList = Array.isArray(plansRaw) ? plansRaw : (plansRaw?.plans || []);
      const rndView = rnd?.view?.() || {};
      const mcpStatus = external?.status || [];
      const strip = buildMorningStrip({
        conversations: store.state.conversations || [],
        approvals: [...(approvals?.values?.() || [])].map(({ finish, ...rest }) => rest),
        schedules: wb.schedules || [],
        workflowRuns: wb.workflowRuns || [],
        rndPrograms: rndView.programs || [],
        workPlans: workPlansList,
        projects: wb.projects || [],
        updateStatus,
        integrations: {
          mcpServers: store.state.settings?.externalMcpServers || [],
          mcpStatus,
          phone: remoteAccess?.status?.() || null,
          sync: cloudClient?.status?.() || null,
          messaging: hub?.view?.() || null,
          chatMemory: chatMemory?.status?.() || null,
        },
        runningIds: [...(active?.keys?.() || [])],
      });
      return {
        ...strip,
        pipeline: buildReleasePipeline(updateStatus),
      };
    }

    case 'automations.overview': {
      const wb = workbench?.view?.() || {};
      const trig = agentTriggers?.view?.() || {};
      const plansRaw = workPlans?.view?.();
      const workPlansList = Array.isArray(plansRaw) ? plansRaw : (plansRaw?.plans || []);
      let features = [];
      try {
        const list = featurePackages?.view ? await featurePackages.view({ content: false }) : [];
        features = await Promise.all(list.map(async item => ({
          ...item,
          hostState: featureSandbox?.hostView
            ? await featureSandbox.hostView(item.id).catch(() => null)
            : (featureSandbox?.view ? await featureSandbox.view(item.id).catch(() => null) : null),
        })));
      } catch {
        features = [];
      }
      const overview = buildAutomationsOverview({
        schedules: wb.schedules || [],
        triggers: trig.triggers || [],
        triggerSettings: trig.settings || {},
        workPlans: workPlansList,
        features,
        projects: wb.projects || [],
      });
      return {
        ...overview,
        schedules: wb.schedules || [],
        triggers: trig.triggers || [],
        triggerSettings: trig.settings || {},
        workPlans: workPlansList,
        features,
      };
    }

    case 'rnd.adoption.queue': {
      const rndView = rnd?.view?.() || {};
      return buildAdoptionQueue(rndView.programs || []);
    }

    case 'rnd.adoption.diff': {
      const program = rnd.program(payload.id);
      if (!program.workspace || !program.sourceFolder) {
        throw Error('This R&D brief has no candidate workspace yet.');
      }
      return previewAdoptionDiff({
        workspace: program.workspace,
        sourceFolder: program.sourceFolder,
        filePath: payload.path,
      });
    }

    case 'rnd.adoption.apply': {
      if (active?.size) {
        throw Error('Finish active replies before adopting R&D candidate files.');
      }
      const program = rnd.program(payload.id);
      if (!program.workspace || !program.sourceFolder) {
        throw Error('This R&D brief has no candidate workspace yet.');
      }
      if (rnd.activeToken?.program === program) {
        throw Error('Pause or wait for this R&D step to finish before adopting its files.');
      }
      const rootKey = path.resolve(program.sourceFolder).toLowerCase();
      if (activeAdoptionRoots.has(rootKey)) {
        throw Error('Another adoption is already running for this source folder.');
      }
      activeAdoptionRoots.add(rootKey);
      try {
        const backupRoot = path.join(dataDir || homeDir || path.dirname(program.sourceFolder), 'rnd-adoption-backups');
        const result = await adoptSelectedFiles({
          workspace: program.workspace,
          sourceFolder: program.sourceFolder,
          files: Array.isArray(payload.files) ? payload.files : [],
          programName: program.name,
          backupRoot,
          runTests: payload.runTests === true,
          createGitCheckpoints: payload.createGitCheckpoints !== false,
        });
        let updatedView = null;
        let refreshError = '';
        try {
          updatedView = await rnd.refreshAdoption(program.id);
        } catch (err) {
          refreshError = err?.message || String(err);
          updatedView = rnd.view();
        }
        return { ...result, rnd: updatedView, ...(refreshError ? { refreshError } : {}) };
      } finally {
        activeAdoptionRoots.delete(rootKey);
      }
    }

    default:
      throw Error(`Unsupported Wave 3 IPC method: ${method}`);
  }
}
