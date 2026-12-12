import React, { useCallback, useEffect, useState } from 'react';
import { Blocks, Check, ChevronDown, ExternalLink, FileCode2, LoaderCircle, Monitor, Plus, RefreshCw, Unplug } from 'lucide-react';
import { api } from './transport.js';

function Spinner({ size = 14 }) {
  return <LoaderCircle size={size} className="spin" aria-hidden="true" />;
}

export function DriverPanel({ settings, status, busyAction, act, refresh, openExternal }) {
  const driver = (status || []).find(item => item.id === 'cua');
  const enabled = settings.externalMcpServers?.some(item => item.id === 'cua' && item.enabled) || false;
  const [setup, setSetup] = useState(null);
  const load = useCallback(() => api?.invoke('computer.status').then(setSetup).catch(() => setSetup(null)), []);
  useEffect(() => { load(); }, [load, driver?.connected]);
  if (setup?.bundled) {
    const ready = driver?.connected && setup.skill?.current;
    return <section className="driver-panel"><div className="driver-panel-heading"><div className="driver-symbol"><Monitor size={22} /><span className="driver-plug"><Unplug size={10} /></span></div><div><span className="eyebrow">COMPUTER USE</span><h2>Let your AI use this computer</h2></div><span className={`tag ${driver?.connected ? 'mint' : ''}`}>{driver?.connected ? `On · ${driver.toolCount || 0} tools` : enabled ? 'On · disconnected' : 'Off'}</span></div>
      <p>Your AI can look at the screen and use the mouse and keyboard to work in other apps. Everything needed is included with Exomina, and you approve each action before it happens.</p>
      <ul className="setup-checklist">
        <li className={setup.usingBundled || driver?.connected ? 'done' : ''}><Check size={13} />Cua Driver, included with Exomina{setup.skill?.bundled ? ` (version ${setup.skill.bundled})` : ''}</li>
        <li className={setup.skill?.current ? 'done' : ''}><Check size={13} />{setup.skill?.current ? 'Computer-use skill installed for Claude and ChatGPT' : setup.skill?.installed ? 'Computer-use skill needs an update' : 'Computer-use skill for Claude and ChatGPT'}</li>
        <li className={driver?.connected ? 'done' : ''}><Check size={13} />Connected to your chats</li>
      </ul>
      {driver?.error && <div className="inline-error" role="alert">{driver.error}</div>}
      <div className="driver-actions">
        {!ready && <button className="primary-button" disabled={!!busyAction} onClick={() => act('computer-setup', async () => { await api.invoke('computer.setup'); await refresh(); await load(); })}>{busyAction === 'computer-setup' ? <Spinner size={14} /> : <Monitor size={14} />}{driver?.connected ? 'Finish setup' : 'Set up computer use'}</button>}
        {enabled && <button className="secondary-button" disabled={!!busyAction} onClick={() => act('driver-disconnect', async () => { await api.invoke('mcp.disconnectDriver'); await refresh(); await load(); })}><Unplug size={14} />Turn off</button>}
        <details className="driver-advanced"><summary>Advanced</summary><p>Use a different cua-driver.exe instead of the included one.</p><div className="driver-path"><FileCode2 size={14} /><span title={settings.cuaDriverPath}>{settings.cuaDriverPath || 'Included driver'}</span><button onClick={() => act('driver-choose', async () => { await api.invoke('mcp.chooseDriver'); await refresh(); await load(); })}>Choose file</button></div><button className="text-button" onClick={() => openExternal('https://cua.ai/docs/cua-driver/quickstart')}>About Cua Driver <ExternalLink size={12} /></button></details>
      </div>
      <p className="setup-note">Once activated, computer use stays on across restarts and updates until you turn it off. Exomina reconnects the driver automatically; each action still uses your approval settings.</p>
    </section>;
  }
  return <section className="driver-panel"><div className="driver-panel-heading"><div className="driver-symbol"><Monitor size={22} /><span className="driver-plug"><Unplug size={10} /></span></div><div><span className="eyebrow">COMPUTER USE</span><h2>Computer use with Cua Driver</h2></div><span className={`tag ${driver?.connected ? 'mint' : ''}`}>{driver?.connected ? `${driver.toolCount || 0} tools connected` : 'Optional MCP connection'}</span></div><p>Choose your installed Windows Cua Driver, then connect it. Its desktop tools are available to your connected providers, with approval required for each action.</p><div className="driver-path"><FileCode2 size={14} /><span title={settings.cuaDriverPath}>{settings.cuaDriverPath || 'No driver selected'}</span><button onClick={() => act('driver-choose', async () => { await api.invoke('mcp.chooseDriver'); await refresh(); })}>Choose file</button></div>{driver?.error && <div className="inline-error" role="alert">{driver.error}</div>}<div className="driver-actions"><button className="text-button" onClick={() => openExternal('https://cua.ai/docs/cua-driver/quickstart')}>Get Cua Driver <ExternalLink size={12} /></button>{driver?.connected ? <button className="secondary-button" disabled={!!busyAction} onClick={() => act('driver-disconnect', async () => { await api.invoke('mcp.disconnectDriver'); await refresh(); })}><Unplug size={14} />Disconnect</button> : <button className="secondary-button" disabled={!settings.cuaDriverPath || !!busyAction} onClick={() => act('driver-connect', async () => { await api.invoke('mcp.connectDriver'); await refresh(); })}>{busyAction === 'driver-connect' ? <Spinner size={14} /> : <Plus size={14} />}Connect driver</button>}</div></section>;
}

export function AdvancedMcp({ settings, status, act, refresh, busyAction }) {
  const [config, setConfig] = useState(JSON.stringify(settings.externalMcpServers || [], null, 2));
  const [changed, setChanged] = useState(false);
  const [configError, setConfigError] = useState('');
  useEffect(() => { if (!changed) setConfig(JSON.stringify(settings.externalMcpServers || [], null, 2)); }, [settings.externalMcpServers, changed]);
  async function saveConfig(event) {
    event.preventDefault(); setConfigError('');
    let servers;
    try { servers = JSON.parse(config); if (!Array.isArray(servers)) throw new Error('Use a JSON array of MCP server configurations.'); if (servers.some(server => !server || typeof server.id !== 'string' || typeof server.command !== 'string' || (server.args !== undefined && (!Array.isArray(server.args) || server.args.some(arg => typeof arg !== 'string'))))) throw new Error('Each server needs an id and executable command, with an optional args array of strings.'); }
    catch (error) { setConfigError(error.message); return; }
    await act('mcp-save', async () => { await api.invoke('settings.save', { externalMcpServers: servers }); setChanged(false); await refresh(); });
  }
  return <details className="advanced-mcp"><summary><Blocks size={15} /><span>Other MCP servers</span><span className="tag">Advanced</span><ChevronDown size={14} /></summary><div className="advanced-mcp-body"><p>Add local MCP servers to make their tools available to your connected providers. Configuration is saved locally. Connecting starts the executable after your approval.</p><form onSubmit={saveConfig}><label className="input-label" htmlFor="mcp-config">Server configurations (JSON)</label><textarea id="mcp-config" value={config} spellCheck={false} rows={7} placeholder={'[{"id":"example","name":"My server","command":"C:\\\\tools\\\\server.exe","args":[],"enabled":true}]'} onChange={event => { setConfig(event.target.value); setChanged(true); }} />{configError && <p className="inline-error" role="alert">{configError}</p>}<div className="mcp-config-actions"><span>Fields: id, name, command, args, enabled</span><button type="submit" className="secondary-button" disabled={!changed || !!busyAction}>{busyAction === 'mcp-save' ? <Spinner size={13} /> : <Check size={13} />}Save</button><button type="button" className="secondary-button" disabled={changed || !!busyAction} onClick={() => act('mcp-refresh', async () => { await api.invoke('mcp.refresh'); await refresh(); })}>{busyAction === 'mcp-refresh' ? <Spinner size={13} /> : <RefreshCw size={13} />}Connect servers</button></div></form>{(status || []).length > 0 && <div className="mcp-status-list">{status.map(server => <div key={server.id}><span className={`inline-status ${server.connected ? 'enabled' : ''}`}><span />{server.id}</span><span>{server.connected ? `${server.toolCount || 0} tools connected` : server.error || 'Disconnected'}</span></div>)}</div>}</div></details>;
}
