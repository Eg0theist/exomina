import { existsSync } from 'node:fs';
import { realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const ANALYSIS_IPC_METHODS = new Set([
  'analysis.newChat', 'analysis.status', 'analysis.nativeDependencies', 'analysis.configureNative',
  'analysis.choose', 'analysis.clear', 'analysis.clearReports', 'analysis.run', 'analysis.report',
  'analysis.cancel', 'analysis.export',
  'ghidra.status', 'ghidra.choose', 'ghidra.start', 'ghidra.adopt', 'ghidra.stop',
  'ghidra.deleteProjects', 'ghidra.editing', 'ghidra.showProject',
]);

/** Handles all `analysis.*` and `ghidra.*` IPC actions on behalf of desktop/main.mjs. */
export async function handleAnalysisIpc(method, payload, ctx) {
  const {
    store, active, policy, window, dialog, shell, emit,
    appAnalysis, ghidraWorkspaces, toolContext, workspaceTools,
    providers, definitions,
  } = ctx;

  switch (method) {
    case 'analysis.newChat': {
      const chat = store.create(store.state.settings.provider || 'codex');
      chat.title = 'App analysis';
      chat.titleSource = 'auto';
      await store.save();
      emit({ type: 'state.changed' });
      return chat;
    }
    case 'ghidra.status':
      return ghidraWorkspaces.status(payload.conversationId);
    case 'ghidra.choose': {
      let chat = payload.conversationId ? store.conversation(payload.conversationId) : null;
      if (chat?.archived) throw Error('Restore this chat before changing its binary.');
      const selected = await dialog.showOpenDialog(window, { title: 'Choose a Windows EXE for Ghidra', properties: ['openFile'], filters: [{ name: 'Windows executable', extensions: ['exe'] }] });
      if (selected.canceled) return { cancelled: true };
      if (!chat) {
        chat = store.create(store.state.settings.provider || 'codex');
        chat.title = 'Ghidra workspace';
        chat.titleSource = 'manual';
      }
      await appAnalysis.select(chat.id, selected.filePaths[0]);
      await store.save();
      emit({ type: 'state.changed' });
      return { conversation: chat, status: ghidraWorkspaces.status(chat.id) };
    }
    case 'ghidra.start': {
      const chat = store.conversation(payload.conversationId);
      if (chat.archived) throw Error('Restore this chat first.');
      const verdict = policy.evaluate({ kind: 'read', tool: 'ghidra_query', target: chat.analysisTarget?.path || '' }, chat.id);
      if (verdict.decision === 'deny') throw Error(verdict.reason);
      return ghidraWorkspaces.start(chat.id, { userAction: true });
    }
    case 'ghidra.adopt': {
      const chat = store.conversation(payload.conversationId);
      if (chat.archived) throw Error('Restore this chat first.');
      const selected = await dialog.showOpenDialog(window, { title: 'Choose a finished Ghidra project (.gpr)', properties: ['openFile'], filters: [{ name: 'Ghidra project', extensions: ['gpr'] }] });
      if (selected.canceled || !selected.filePaths[0]) return ghidraWorkspaces.status(chat.id);
      return ghidraWorkspaces.adopt(chat.id, selected.filePaths[0]);
    }
    case 'ghidra.stop':
      return ghidraWorkspaces.stop(payload.conversationId);
    case 'ghidra.deleteProjects': {
      const chat = store.conversation(payload.conversationId);
      ghidraWorkspaces.assertProjectsDeletable(chat.id);
      const confirm = await dialog.showMessageBox(window, { type: 'warning', buttons: ['Cancel', 'Delete saved projects'], defaultId: 0, cancelId: 0, message: 'Delete all saved Ghidra projects for this chat?', detail: 'Permanently deletes this chat’s derived projects, copied binaries, names, comments, types and recovery checkpoints. Deleted edits cannot be recovered from those checkpoints. Your original binaries are unchanged.' });
      if (confirm.response !== 1) return { cancelled: true };
      return ghidraWorkspaces.deleteProjects(chat.id, { confirmed: true });
    }
    case 'ghidra.editing':
      return ghidraWorkspaces.enableEditing(payload.conversationId, payload.enabled);
    case 'ghidra.showProject': {
      const project = ghidraWorkspaces.status(payload.conversationId).project;
      if (!project) throw Error('Start the workspace first.');
      shell.showItemInFolder(path.join(project, 'Exomina.gpr'));
      return { opened: true };
    }
    case 'analysis.status':
      return payload.conversationId ? appAnalysis.status(payload.conversationId) : { target: null, running: null, reports: [], version: '6.1.0', nativeDependencies: await appAnalysis.statusNativeDependencies() };
    case 'analysis.nativeDependencies':
      return appAnalysis.statusNativeDependencies({ refresh: true });
    case 'analysis.configureNative': {
      if (appAnalysis.busy) throw Error('Finish or cancel running app inspections before changing native analysis setup.');
      if (payload.kind !== 'ghidra' && payload.kind !== 'java') throw Error('Choose either a Ghidra folder or a Java JDK folder.');
      const result = await dialog.showOpenDialog(window, { title: payload.kind === 'ghidra' ? 'Choose Ghidra installation folder' : 'Choose Java JDK installation folder', properties: ['openDirectory'] });
      if (result.canceled) return { cancelled: true };
      if (appAnalysis.busy) throw Error('Finish or cancel running app inspections before changing native analysis setup.');
      const configured = await appAnalysis.configureNative({ [payload.kind === 'ghidra' ? 'ghidraPath' : 'javaPath']: result.filePaths[0] });
      emit({ type: 'analysis.setup' });
      return configured;
    }
    case 'analysis.choose': {
      const chat = store.conversation(payload.conversationId);
      if (chat.archived) throw Error('Restore this chat before changing its analysis target.');
      const result = await dialog.showOpenDialog(window, { title: 'Choose an app to inspect in ' + chat.title, properties: [payload.kind === 'folder' ? 'openDirectory' : 'openFile'] });
      if (result.canceled) return appAnalysis.status(chat.id);
      const selected = await appAnalysis.select(chat.id, result.filePaths[0]);
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return selected;
    }
    case 'analysis.clear': {
      const result = await appAnalysis.clear(payload.conversationId);
      emit({ type: 'state.changed' });
      return result;
    }
    case 'analysis.clearReports': {
      const chat = store.conversation(payload.conversationId);
      appAnalysis.assertReportsDeletable(chat.id);
      const confirm = await dialog.showMessageBox(window, { type: 'warning', buttons: ['Cancel', 'Delete reports'], defaultId: 0, cancelId: 0, message: 'Delete all saved inspection reports for this chat?', detail: 'Permanently deletes this chat’s inspection reports and their copied source snapshots. Your original application files and Ghidra projects are unchanged.' });
      if (confirm.response !== 1) return { cancelled: true };
      return appAnalysis.clearReports(chat.id, { confirmed: true });
    }
    case 'analysis.run':
    case 'analysis.report': {
      const chat = store.conversation(payload.conversationId);
      if (method === 'analysis.run' && active.has(chat.id)) throw Error('The AI is already working in this chat. Ask it to run the inspection, or wait for its reply.');
      const name = method === 'analysis.run' ? 'analysis_run' : 'analysis_report';
      const result = await toolContext.run({ analysisUserAction: true }, () => appAnalysis.call(name, payload, chat.id));
      if (result.isError) {
        const detail = result.content?.find(item => item.type === 'text')?.text;
        let failure;
        try { failure = JSON.parse(detail); } catch {}
        throw Error(typeof failure?.error === 'string' ? `${failure.error}${failure.id ? ` Details were saved in Recent reports (${failure.id}).` : ''}` : detail || 'App analysis failed.');
      }
      return JSON.parse(result.content.find(item => item.type === 'text').text);
    }
    case 'analysis.cancel':
      appAnalysis.cancel(payload.conversationId);
      return { cancelled: true };
    case 'analysis.export': {
      const chat = store.conversation(payload.conversationId);
      const readReport = args => toolContext.run({ analysisUserAction: true }, () => appAnalysis.call('analysis_report', args, chat.id));
      const result = await readReport({ id: payload.id, offset: 0, limit: 64000 });
      if (result.isError) throw Error(result.content?.[0]?.text || 'Report could not be opened.');
      let report = JSON.parse(result.content[0].text), text = report.text;
      while (report.nextOffset !== null && report.nextOffset !== undefined) {
        const next = await readReport({ id: payload.id, offset: report.nextOffset, limit: 64000 });
        if (next.isError) throw Error(next.content?.[0]?.text || 'Report could not be opened.');
        report = JSON.parse(next.content[0].text);
        text += report.text;
        if (text.length > 40 * 1024 * 1024) throw Error('The report exceeds the export size limit.');
      }
      const chosen = await dialog.showSaveDialog(window, { title: 'Export app-analysis evidence', defaultPath: 'app-analysis-' + payload.id + '.json', filters: [{ name: 'JSON evidence report', extensions: ['json'] }] });
      if (chosen.canceled) return { cancelled: true };
      await workspaceTools.excludePrivate(await realpath(path.dirname(chosen.filePath)));
      if (existsSync(chosen.filePath)) await workspaceTools.excludePrivate(await realpath(chosen.filePath));
      await writeFile(chosen.filePath, text, 'utf8');
      return { path: chosen.filePath };
    }
    default:
      throw Error('Unknown analysis method: ' + method);
  }
}
