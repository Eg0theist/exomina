import React, { createContext, useContext, useState } from 'react';
import { ArrowRight, Download, Folder, Globe2, Paperclip, PenLine, Sparkles } from 'lucide-react';
import { AmbitionIdeas } from './Ambition.jsx';
import GettingStarted from './GettingStarted.jsx';
import MorningStrip from './MorningStrip.jsx';
import FirstRunFlow, { firstRunSteps } from './FirstRunFlow.jsx';
import { SETUP_PROMPT } from './setup-prompt.js';
import './interface-view.css';

const VIEW_KEY = 'exomina.interfaceView';
export const InterfaceViewContext = createContext('standard');
export const useStandardView = () => useContext(InterfaceViewContext) === 'standard';
export const useDiagnosticsView = () => useContext(InterfaceViewContext) === 'diagnostics';

// Standard names a reasoning level by its outcome; the provider's own effort ids stay underneath.
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const TIERS = [['quick', 'Quick', 'Short answers, fastest', ['low', 'minimal', 'none']], ['balanced', 'Balanced', 'Good for most work', ['medium']], ['thorough', 'Thorough', 'Careful work, takes longer', ['high', 'xhigh']]];
export function effortTiers(efforts = []) {
  const ids = efforts.map(item => item.id);
  return TIERS.map(([id, label, note, prefer]) => ({ id, label, note, effort: prefer.find(value => ids.includes(value)) })).filter(tier => tier.effort);
}
export function effortTierLabel(efforts = [], effort) {
  const tier = effortTiers(efforts).find(item => item.effort === effort);
  if (tier) return tier.label;
  const rank = EFFORT_ORDER.indexOf(effort);
  return rank < 0 ? '' : rank <= 2 ? 'Quick' : rank === 3 ? 'Balanced' : 'Thorough';
}

// This device's presentation preference never changes provider or permission settings.
export function useInterfaceView() {
  const [view, setView] = useState(() => {
    try { const saved=localStorage.getItem(VIEW_KEY);return ['standard','advanced','diagnostics'].includes(saved)?saved:'standard'; }
    catch { return 'standard'; }
  });
  function chooseView(next) {
    if (!['standard', 'advanced', 'diagnostics'].includes(next)) return;
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Still works for this session. */ }
    setView(next);
  }
  return [view, chooseView];
}

export default function InterfaceView({ view, onChange, compact = false }) {
  return <label className={`interface-view ${compact ? 'compact' : ''}`}>
    <span>{compact ? 'View' : 'Interface view'}</span>
    <select aria-label={compact ? 'Interface view' : 'Settings interface view'} value={view} onChange={event => onChange(event.target.value)} title="Standard focuses on tasks. Advanced shows practical controls. Diagnostics adds searchable recorded events. All use the same access and AI settings.">
      <option value="standard">Standard</option><option value="advanced">Advanced</option><option value="diagnostics">Diagnostics</option>
    </select>
  </label>;
}

const STARTS = [['files', Paperclip, 'A file'], ['website', Globe2, 'A website'], ['text', PenLine, 'A text'], ['folder', Folder, 'A folder']];

function SetupEntry({ onIdea, prominent }) {
  return <button type="button" className={`home-setup-entry ${prominent ? 'prominent' : ''}`} onClick={() => onIdea(SETUP_PROMPT)}>
    <Sparkles size={16} strokeWidth={1.7}/><span><strong>Set Exomina up for you</strong><small>Describe your work and goals. You get a suggested setup and choose what to keep. Everything stays changeable.</small></span><ArrowRight size={13}/>
  </button>;
}

/** Everyday work starts with the message box; optional examples never send a request. */
export function StandardHome({ Logo, live = [], onStart, onOpen, onImport, onIdea, importing = false, connections, conversations, onConnections, onControls, onTutorials, workspace = '', onChooseFolder, onOpenLibrary, onSettings, onNavigate, onLibraryTab, onReviewApproval, morningStrip = null, firstRunDismissed = false, onDismissFirstRun }) {
  const returning = !!conversations?.length;
  const firstRun = firstRunSteps({ connections, workspace, conversations, dismissed: firstRunDismissed });
  const hasMorningStrip = Boolean(!firstRun.shouldShow && morningStrip && (
    morningStrip.verifiedChanged?.length || morningStrip.waitingOnYou?.length || morningStrip.resume?.length
  ));
  return <div className={hasMorningStrip ? 'standard-home has-morning-strip' : 'standard-home'}>
    <span className="welcome-mark"><Logo /></span>
    <h1>What do you want to get done?</h1>
    <p>{returning ? 'Bring a question, a project, or an unfinished idea.' : 'Tell Exomina what you need. Review its work as you go.'}</p>
    <FirstRunFlow connections={connections} workspace={workspace} conversations={conversations} dismissed={firstRunDismissed} onConnections={onConnections} onChooseFolder={onChooseFolder} onIdea={onIdea} onOpenLibrary={onOpenLibrary} onDismiss={onDismissFirstRun} />
    {!firstRun.shouldShow && <MorningStrip strip={morningStrip} onOpenChat={onOpen} onNavigate={onNavigate} onSettings={onSettings} onLibraryTab={onLibraryTab} onReviewApproval={onReviewApproval} />}
    {!firstRun.shouldShow && <GettingStarted compact connections={connections} conversations={conversations} onConnections={onConnections} onStart={()=>onStart()} onControls={onControls}/>}
    {onTutorials && <button type="button" className="text-button home-tutorial-entry" onClick={onTutorials}>Getting started<ArrowRight size={13}/></button>}
    <div className="standard-from" role="group" aria-label="Starting points">{STARTS.map(([id, Icon, title]) => <button type="button" key={id} onClick={() => onStart(id)}><Icon size={19} strokeWidth={1.5}/><span>{title}</span><ArrowRight size={13}/></button>)}</div>
    {onIdea && !returning && <SetupEntry onIdea={onIdea} prominent/>}
    {(onIdea || onTutorials || onImport) && <details className="standard-explore"><summary>Ideas &amp; examples</summary>
      {onIdea && returning && <SetupEntry onIdea={onIdea}/>}
      <div className="standard-home-help">{onImport && <button type="button" className="text-button standard-import" disabled={importing} onClick={onImport}><Download size={14}/>{importing ? 'Importing…' : 'Import chats'}</button>}</div>
      {onIdea && <AmbitionIdeas onUse={onIdea}/>}
    </details>}
    {live.length > 0 && <button type="button" className="welcome-live" onClick={() => onOpen(live[0])}><span className="activity-pulse" />{live.length === 1 ? <>“{live[0].title}” is still working</> : <>{live.length} chats are still working</>}<ArrowRight size={13} /></button>}
  </div>;
}

export function AdvancedViewHint({ onChange, children }) {
  return <div className="advanced-view-hint"><p>{children}</p><button type="button" className="text-button" onClick={() => onChange('advanced')}>Show Advanced view</button></div>;
}
