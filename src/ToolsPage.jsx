import React from 'react';
import { ArrowRight, Blocks, Brain, FolderOpen, Globe2, Monitor, ShieldCheck, Terminal } from 'lucide-react';
import { modeInfo } from './PermissionControls.jsx';
import FeatureControls from './FeatureControls.jsx';
import FeatureLibrary from './FeatureLibrary.jsx';
import ToolUpdates from './ToolUpdates.jsx';
import Recommendations from './Recommendations.jsx';
import Extensions from './Extensions.jsx';
import AppAnalysis from './AppAnalysis.jsx';
import BrowserConnection from './BrowserConnection.jsx';
import { DriverPanel } from './McpSetupPanels.jsx';

const folderLabel = path => path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'Choose a project';

export default function ToolsPage({
  data,
  settings,
  standardView,
  busyAction,
  runningIds,
  conversation,
  Toggle,
  EmptyState,
  openSettings,
  chooseWorkspace,
  saveSettings,
  featureDraft,
  previewPlacement,
  selectConversation,
  insertPrompt,
  act,
  refresh,
  openExternal,
}) {
  const configuredExternal = (settings.externalMcpServers || []).filter(
    server => server.enabled && server.id !== 'cua' && !server.featurePackage,
  );
  const offlineExternal = configuredExternal.filter(
    server => !(data.mcpStatus || []).find(item => item.id === server.id)?.connected,
  ).length;
  const connectedSummary = offlineExternal
    ? `${offlineExternal} offline · Extensions and online services`
    : 'Extensions and online services';

  return (
    <div className="content-page tools-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">TOOLS</div>
          <h1>Tools</h1>
          <p>Choose the access and services available to your AI.</p>
        </div>
        <button className="tag tag-button" onClick={() => openSettings('permissions')} title="Change what agents may do without asking">
          <ShieldCheck size={13} />Default permissions: {modeInfo(data.permissionModes, settings.permissionMode).label}
        </button>
      </div>

      <div className="capability-grid">
        <article className="capability-card">
          <div className="capability-top">
            <div className="capability-icon mint">{standardView ? <FolderOpen size={21} /> : <Terminal size={21} />}</div>
            {!standardView && <span className="tag">Provider tools</span>}
          </div>
          <h3>{standardView ? 'Your files' : 'Code & terminal'}</h3>
          <p>{standardView
            ? 'Your AI can read and work on files in the folder you choose, within the permission level you set.'
            : 'Connected providers can work with files and run approved terminal commands. Codex and Claude Code can also use their native tools.'}</p>
          <button className="text-button" onClick={chooseWorkspace}>
            <FolderOpen size={15} />{settings.workspace ? folderLabel(settings.workspace) : 'Choose a project'}<ArrowRight size={14} />
          </button>
        </article>

        <article className="capability-card">
          <div className="capability-top">
            <div className="capability-icon warm"><Globe2 size={21} /></div>
            <Toggle label="Enable browser tools" checked={settings.browserEnabled} onChange={value => saveSettings({ browserEnabled: value })} disabled={busyAction === 'settings'} />
          </div>
          <h3>{standardView ? 'Use websites' : 'Browser tools'}</h3>
          <p>{standardView
            ? 'Let your AI open and read websites in Exomina’s browser. Clicking and typing on a page follow your permission level.'
            : 'Your connected providers can use the embedded browser. Enable this to allow browser actions after approval.'}</p>
          <span className={`inline-status ${settings.browserEnabled ? 'enabled' : ''}`}><span />{settings.browserEnabled ? 'Enabled for new requests' : 'Disabled by default'}</span>
        </article>

        <article className="capability-card">
          <div className="capability-top">
            <div className="capability-icon lilac"><Monitor size={21} /></div>
            <Toggle label="Enable desktop tools" checked={settings.desktopEnabled} onChange={value => saveSettings({ desktopEnabled: value })} disabled={busyAction === 'settings'} />
          </div>
          <h3>{standardView ? 'Control this PC' : 'Computer use'}</h3>
          <p>{standardView
            ? 'Let your AI look at your screen and use the mouse and keyboard. You approve each step first.'
            : 'Allow screenshots and desktop input. You review each requested operation before it runs.'}</p>
          <span className={`inline-status ${settings.desktopEnabled ? 'enabled' : ''}`}><span />{settings.desktopEnabled ? 'Enabled · action approval required' : 'Disabled by default'}</span>
        </article>
      </div>

      <FeatureControls settings={settings} tools={data.tools} saveSettings={saveSettings} busy={busyAction === 'settings'} />

      <details className="tools-section" open>
        <summary><h2>Features</h2><span>Add-ons you made or were given</span></summary>
        <FeatureLibrary onBuild={text => { featureDraft(text, true); }} onPreviewPlacement={previewPlacement} onOpenChat={id => selectConversation({ id })} onOpenAppearance={() => openSettings('appearance')} />
      </details>

      <details className="tools-section">
        <summary><h2>Tool updates</h2><span>Keep separate tools current</span></summary>
        <ToolUpdates settings={settings} saveSettings={saveSettings} refresh={refresh} />
      </details>

      <details className="tools-section">
        <summary><h2>Discover tools</h2><span>Suggestions for your work</span></summary>
        <Recommendations onAsk={insertPrompt} connections={data.connections} providers={data.providers || []} onOpenChat={async id => { await refresh(); await selectConversation({ id }); }} />
      </details>

      <details className="tools-section">
        <summary><h2>Connected tools</h2><span>{connectedSummary}</span></summary>
        <Extensions settings={settings} status={data.mcpStatus} busyAction={busyAction} act={act} refresh={refresh} hasActiveRun={runningIds.length > 0} />
      </details>

      <details className="tools-section">
        <summary><h2>App analysis</h2><span>Inspect source code and executables</span></summary>
        <AppAnalysis conversationId={conversation?.id} conversationTitle={conversation?.title} onOpenChat={async chat => { if (chat) { await refresh(); await selectConversation(chat); } else if (conversation) await selectConversation(conversation); }} />
      </details>

      <details className="tools-section">
        <summary><h2>Browser connection</h2><span>{settings.browserSource === 'connected' ? 'Your browser' : 'Built-in browser'}</span></summary>
        <BrowserConnection source={settings.browserSource || 'embedded'} act={act} refresh={refresh} busyAction={busyAction} />
      </details>

      <details className="tools-section">
        <summary><h2>Computer use setup</h2><span>{settings.desktopEnabled ? 'Enabled' : 'Off'}</span></summary>
        <DriverPanel settings={settings} status={data.mcpStatus} busyAction={busyAction} act={act} refresh={refresh} openExternal={openExternal} />
      </details>

      <details className="tool-details tools-section">
        <summary className="section-title"><h2>Available in this app</h2><span>{data.tools.length} {data.tools.length === 1 ? 'capability' : 'capabilities'}</span></summary>
        <p className="connection-small">Connected providers can use these shared workspace, browser, memory and desktop tools. Model support and native tools still differ by provider.</p>
        <div className="tool-list">
          {data.tools.length ? data.tools.map((tool, index) => (
            <div className="tool-row" key={`${tool.name}-${index}`}>
              <span className="tool-row-icon">
                {String(tool.category).toLowerCase().includes('memory') ? <Brain size={17} />
                  : String(tool.category).toLowerCase().includes('desktop') ? <Monitor size={17} />
                    : String(tool.category).toLowerCase().includes('browser') ? <Globe2 size={17} />
                      : <Blocks size={17} />}
              </span>
              <div><strong>{tool.name}</strong><p>{tool.description}</p></div>
              <span className="tool-category">{tool.category}</span>
              <span className={`tool-state ${tool.enabled ? 'enabled' : ''}`}><span />{tool.enabled ? 'Available' : 'Off'}</span>
            </div>
          )) : <EmptyState icon={Blocks} title="Tool list unavailable">Open the desktop app to see the tools available on this computer.</EmptyState>}
        </div>
      </details>
    </div>
  );
}
