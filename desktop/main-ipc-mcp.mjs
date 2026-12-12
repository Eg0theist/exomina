import { existsSync } from 'node:fs';
import path from 'node:path';
import { bundledCuaPath } from './runtime-targets.mjs';
import { driverConfig, approvedDriverLaunch } from './computer-connection.mjs';
import { SKILL_NAME, installSkill, skillStatus } from './computer-setup.mjs';
import { SUNO_MCP, validateRemoteServer } from './remote-mcp.mjs';

export const MCP_IPC_METHODS = new Set([
  'mcp.chooseDriver', 'computer.status', 'computer.setup', 'mcp.connectDriver',
  'mcp.disconnectDriver', 'mcp.extensionChange', 'mcp.refresh',
  'remoteMcp.add', 'remoteMcp.connect', 'remoteMcp.disconnect', 'remoteMcp.remove',
  'toolUpdates.view', 'toolUpdates.check', 'toolUpdates.install', 'toolUpdates.rollback',
]);

/** Handles MCP, computer-use driver, remote MCP, and tool-update IPC actions for desktop/main.mjs. */
export async function handleMcpIpc(method, payload, ctx) {
  const {
    store, active, window, dialog, emit, invoke,
    runtimeRoot, accountsDir, accountsReady, samePath,
    external, remoteMcpAuth, featurePackages, toolUpdates,
    providers, definitions,
  } = ctx;

  switch (method) {
    case 'mcp.chooseDriver': {
      if (active.size) throw Error('Stop the active run first.');
      const result = await dialog.showOpenDialog(window, { title: 'Choose the official cua-driver.exe', properties: ['openFile'], filters: [{ name: 'Windows executable', extensions: ['exe'] }] });
      if (result.canceled) return { path: store.state.settings.cuaDriverPath || '' };
      const chosen = result.filePaths[0];
      store.state.settings.cuaDriverPath = chosen;
      store.state.settings.cuaDriverBundled = samePath(chosen, bundledCuaPath(runtimeRoot));
      await store.save();
      emit({ type: 'state.changed' });
      return { path: chosen };
    }
    case 'computer.status': {
      const bundled = bundledCuaPath(runtimeRoot), config = driverConfig(store.state.settings);
      return {
        enabled: config?.enabled === true,
        automatic: !!config && approvedDriverLaunch(store.state.settings, config),
        bundled: existsSync(bundled),
        usingBundled: samePath(store.state.settings.cuaDriverPath || '.', bundled),
        skill: await skillStatus({ source: path.join(runtimeRoot, 'vendor', 'cua-driver', 'skills', SKILL_NAME), accountsDir }),
      };
    }
    case 'computer.setup': {
      if (active.size) throw Error('Wait for running replies to finish first.');
      const bundled = bundledCuaPath(runtimeRoot);
      if (!existsSync(bundled) && !store.state.settings.cuaDriverPath) throw Error('This Exomina build does not include the Cua Driver.');
      if (existsSync(bundled)) {
        store.state.settings.cuaDriverPath = bundled;
        store.state.settings.cuaDriverBundled = true;
      }
      await accountsReady();
      const skill = await installSkill({ source: path.join(runtimeRoot, 'vendor', 'cua-driver', 'skills', SKILL_NAME), accountsDir });
      await store.save();
      const connection = await invoke('mcp.connectDriver');
      return { skill, connection };
    }
    case 'mcp.connectDriver': {
      if (active.size) throw Error('Stop the active run first.');
      const command = store.state.settings.cuaDriverPath;
      if (!command) throw Error('Choose cua-driver.exe first.');
      const servers = (store.state.settings.externalMcpServers || []).filter(s => s.id !== 'cua');
      servers.push({ id: 'cua', name: 'Cua Driver', command, args: ['mcp'], env: { DO_NOT_TRACK: '1', CUA_TELEMETRY: '0', CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false' }, enabled: true });
      store.state.settings.externalMcpServers = servers;
      await store.save();
      const result = await external.refresh(undefined, { serverIds: ['cua'] });
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return result;
    }
    case 'mcp.disconnectDriver': {
      if (active.size) throw Error('Stop the active run first.');
      store.state.settings.externalMcpServers = (store.state.settings.externalMcpServers || []).map(s => s.id === 'cua' ? { ...s, enabled: false } : s);
      delete store.state.settings.cuaDriverApproval;
      await store.save();
      await external.refresh(undefined, { serverIds: ['cua'], requestApproval: false });
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return {};
    }
    case 'mcp.extensionChange': {
      if (payload.id?.startsWith('pkg_')) return featurePackages.change(payload.id.slice(4), payload.action === 'reconnect' ? 'enable' : payload.action);
      const current = store.state.settings.externalMcpServers?.find(server => server.id === payload.id && server.id !== 'cua' && server.transport !== 'http');
      if (!current || !['enable', 'disable', 'remove', 'reconnect'].includes(payload.action)) throw Error('Choose an existing local extension and action.');
      if (['enable', 'reconnect'].includes(payload.action) && active.size) throw Error('Wait for replies to finish before reconnecting this tool.');
      if (payload.action !== 'reconnect') {
        store.state.settings.externalMcpServers = store.state.settings.externalMcpServers.flatMap(server => server.id !== current.id ? [server] : payload.action === 'remove' ? [] : [{ ...server, enabled: payload.action === 'enable' }]);
        await store.save();
      }
      await external.disconnect(current.id);
      if (['enable', 'reconnect'].includes(payload.action)) await external.refresh(undefined, { serverIds: [current.id] });
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return external.status;
    }
    case 'mcp.refresh': {
      if (active.size) throw Error('Stop the active run first.');
      const result = await external.refresh();
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return result;
    }
    case 'remoteMcp.add': {
      if (active.size) throw Error('Stop the active run before adding a service.');
      if (!payload || Object.keys(payload).some(key => !['id', 'name', 'url', 'preset'].includes(key))) throw Error('Use only the remote service name, ID and address.');
      const config = payload.preset === 'suno' ? { ...SUNO_MCP } : validateRemoteServer({ id: payload.id, name: payload.name, transport: 'http', url: payload.url, enabled: false });
      const previous = store.state.settings.externalMcpServers || [];
      if (previous.some(server => server.id === config.id)) throw Error('That service ID is already in use.');
      if (previous.some(server => server.transport === 'http' && new URL(server.url).href === new URL(config.url).href)) throw Error('That remote service address is already configured.');
      if (previous.length >= 20) throw Error('At most 20 MCP connections are supported.');
      const next = [...previous, config];
      store.state.settings.externalMcpServers = next;
      try { await store.save(); } catch (error) { if (store.state.settings.externalMcpServers === next) store.state.settings.externalMcpServers = previous; throw error; }
      emit({ type: 'state.changed' });
      return { saved: true, connected: false, id: config.id };
    }
    case 'remoteMcp.connect': {
      if (active.size) throw Error('Stop the active run before connecting a service.');
      if (!payload || Object.keys(payload).some(key => key !== 'id')) throw Error('Use the saved service ID.');
      const config = store.state.settings.externalMcpServers?.find(server => server.id === payload.id && server.transport === 'http');
      if (!config) throw Error('This remote service is unavailable.');
      remoteMcpAuth.available();
      const previous = store.state.settings.externalMcpServers, next = previous.map(server => server === config ? { ...server, enabled: true } : server);
      store.state.settings.externalMcpServers = next;
      try { await store.save(); } catch (error) { if (store.state.settings.externalMcpServers === next) store.state.settings.externalMcpServers = previous; throw error; }
      const result = await external.refresh(undefined, { serverIds: [config.id], requestApproval: true });
      providers.toolDefinitions = definitions();
      emit({ type: 'state.changed' });
      return result;
    }
    case 'remoteMcp.disconnect':
    case 'remoteMcp.remove': {
      if (!payload || Object.keys(payload).some(key => key !== 'id')) throw Error('Use the saved service ID.');
      const config = store.state.settings.externalMcpServers?.find(server => server.id === payload.id && server.transport === 'http');
      if (!config) throw Error('This remote service is unavailable.');
      store.state.settings.externalMcpServers = store.state.settings.externalMcpServers.map(server => server === config ? { ...server, enabled: false } : server);
      await external.disconnect(config.id);
      providers.toolDefinitions = definitions();
      if (method === 'remoteMcp.remove') {
        await remoteMcpAuth.remove(config.url);
        store.state.settings.externalMcpServers = store.state.settings.externalMcpServers.filter(server => server.id !== config.id);
      }
      await store.save();
      emit({ type: 'state.changed' });
      return { connected: false, removed: method === 'remoteMcp.remove' };
    }
    case 'toolUpdates.view': return toolUpdates.view();
    case 'toolUpdates.check': return toolUpdates.check();
    case 'toolUpdates.install': return toolUpdates.install(payload.id);
    case 'toolUpdates.rollback': return toolUpdates.rollback(payload.id);
    default:
      throw Error('Unknown MCP method: ' + method);
  }
}
