import React, {useCallback, useEffect, useRef, useState} from 'react';
import {FlaskConical, FolderOpen, Pause, Pencil, Play, Plus, ArrowRight, ChevronDown, X} from 'lucide-react';
import {api} from './transport.js';
import ModelPicker, {effortText, modelText, resolveModel} from './ModelPicker.jsx';
import useDismiss from './useDismiss.js';
import {modelVisible, preferredModel, providerVisible} from '../desktop/model-preferences.mjs';
import {rndProviderMode, rndSelectable} from '../desktop/rnd-provider.mjs';
import {patchRndForm, rndProviderSelection, rndSavePayload} from './rnd-form.js';
import './rnd.css';

const defaults = {
  name: '', objective: 'Improve everyday usefulness, reliability and clarity. Independently find worthwhile opportunities, investigate alternatives, build and test promising changes, and retain evidence of what worked and what did not.',
  sourceFolder: '', provider: 'codex', model: 'auto', effort: '', reservePercent: 10,
  nearResetReserve: 5, nearResetMinutes: 60, useFinalReserve: false,
  finalReservePercent: 0, finalResetMinutes: 15, intervalMinutes: 30,
  stepMinutes: 45, maxCyclesPerDay: 6, continuous: true, scale: 'projects',
};
const capped = mode => mode === 'steps' || mode === 'api';
const apiReady = connection => Boolean(connection?.rndConnectionId && connection.baseUrl && connection.model && !/^(auto|default)$/i.test(connection.model));
const matchesApi = (brief, connection) => apiReady(connection) && connection.rndConnectionId === brief.connectionId && connection.model === brief.model;
const RETRO_EVERY = 5;
const activeStatus = status => ['preparing', 'starting', 'running', 'stopping'].includes(status);
const readableStatus = value => String(value || 'paused').replaceAll('_', ' ');
const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '';

export default function RndMode({catalog = [], providerModels = {}, modelPreferences, connections = [], standard = false, onView, onConnections, onModelOptions, onOpen}) {
  const connectionFor = provider => connections.find(connection => connection.id === provider);
  const providerName = provider => catalog.find(item => item.id === provider)?.name || provider;
  const providers = catalog.filter(({id}) => {
    const mode = rndProviderMode(id), connection = connectionFor(id);
    if (!mode || !connection || !rndSelectable(connection)) return false;
    const apiMode = mode === 'api';
    return providerVisible(modelPreferences, id, connection, apiMode ? [] : providerModels[id]) &&
      (!apiMode || (apiReady(connection) && modelVisible(modelPreferences, id, connection.model)));
  });
  const providerSelection = provider => rndProviderSelection(
    provider, connectionFor(provider), preferredModel(modelPreferences, provider, providerModels[provider]) || 'auto',
  );
  const [programs, setPrograms] = useState([]), [form, setForm] = useState(null), [runtime, setRuntime] = useState({});
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [selectedAdopt, setSelectedAdopt] = useState({});
  const [diffPreviews, setDiffPreviews] = useState({});
  const [adoptReceipts, setAdoptReceipts] = useState({});
  const [adoptingId, setAdoptingId] = useState('');
  const [qualifyOnAdopt, setQualifyOnAdopt] = useState(false);
  const [modelOpen, setModelOpen] = useState(false), modelArea = useRef(null);
  const initialForm = useRef(null), [discardOpen, setDiscardOpen] = useState(false);
  const openForm = value => {initialForm.current = JSON.stringify(value); setDiscardOpen(false); setForm(value);};
  const closeForm = useCallback(() => {
    if (busy) return;
    if (form && JSON.stringify(form) !== initialForm.current) setDiscardOpen(true);
    else {setDiscardOpen(false); setForm(null);}
  }, [busy, form]);
  useEffect(() => {
    if (!form || modelOpen || busy) return;
    const escape = event => {if(event.key === 'Escape' && !event.defaultPrevented) {event.preventDefault(); if(discardOpen)setDiscardOpen(false);else closeForm();}};
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [form, modelOpen, busy, discardOpen, closeForm]);
  const closeModel = useCallback(() => setModelOpen(false), []);
  useDismiss(modelArea, modelOpen, closeModel);
  useEffect(closeModel, [form?.id, form === null, closeModel]);
  const mode = form ? rndProviderMode(form.provider) : null;
  const apiMode = mode === 'api', hasCap = capped(mode);
  const connection = connectionFor(form?.provider);
  const visibleProvider = providers.some(item => item.id === form?.provider);
  const apiBound = apiMode && visibleProvider && matchesApi(form, connection) &&
    connection.baseUrl === form.apiEndpoint && Boolean(connection.local) === form.apiLocal;
  const canSave = visibleProvider && (!apiMode || (apiBound && (connection.local || form.allowPaidApi === true)));
  useEffect(() => {
    if (apiMode && !apiBound && form.allowPaidApi) {
      setForm(previous => previous === form ? {...previous, allowPaidApi: false} : previous);
    }
  }, [apiMode, apiBound, form]);
  const models = providerModels[form?.provider] || [];
  const selectedModel = resolveModel(models, form?.model);
  useEffect(() => {
    let live = true, request = 0;
    const load = async () => {
      const revision = ++request;
      try {const result = await api.invoke('rnd.view'); if (live && revision === request) {setPrograms(result.programs || []); setRuntime(result); setLoading(false);}}
      catch (issue) {if (live && revision === request) {setError(issue.message); setLoading(false);}}
    };
    load();
    const unsubscribe = api.onEvent?.(event => {if (['rnd.changed', 'transport.reconnected'].includes(event.type)) load();});
    const timer = setInterval(load, 5000);
    return () => {live = false; clearInterval(timer); unsubscribe?.();};
  }, []);
  const act = async (method, payload) => {
    setBusy(true); setError('');
    try {const result = await api.invoke(method, payload); const value = await api.invoke('rnd.view'); setPrograms(value.programs || []); setRuntime(value); return result;}
    catch (issue) {setError(issue.message); return null;}
    finally {setBusy(false);}
  };
  const patch = changes => setForm(previous => patchRndForm(previous, changes));
  const chooseModel = (model, requestedEffort = form.effort) => {
    if (!modelVisible(modelPreferences, form.provider, model)) return;
    const next = resolveModel(models, model);
    patch({model, effort: next?.efforts?.some(item => item.id === requestedEffort) ? requestedEffort : ''});
  };
  const chooseProvider = provider => {
    if (providers.some(item => item.id === provider)) patch(providerSelection(provider));
  };
  const editBrief = program => {
    const value = {...defaults, ...program};
    if (capped(rndProviderMode(program.provider))) value.maxCyclesPerDay = program.maxCyclesPerDay ?? 1;
    if (rndProviderMode(program.provider) === 'api') {
      const current = connectionFor(program.provider);
      value.allowPaidApi = false;
      if (matchesApi(program, current)) {
        value.apiEndpoint = current.baseUrl;
        value.apiLocal = Boolean(current.local);
      }
    }
    setError('');
    openForm(value);
  };
  const chooseFolder = async () => {const result = await act('rnd.folder', {}); if (result?.folder) patch({sourceFolder: result.folder});};
  const overlapOwners = new Map();
  for (const p of programs) {
    for (const f of p.adoption?.files || []) {
      if (!overlapOwners.has(f.path)) overlapOwners.set(f.path, []);
      overlapOwners.get(f.path).push({ id: p.id, name: p.name || 'R&D brief' });
    }
  }
  const selectedForProgram = (program, files) => {
    const existing = selectedAdopt[program.id];
    if (existing) return existing;
    return files
      .filter(f => !f.selfChange && !f.sourceChangedSince && (overlapOwners.get(f.path)?.length || 0) <= 1)
      .map(f => f.path);
  };
  const toggleAdoptFile = (program, files, filePath) => {
    const current = new Set(selectedForProgram(program, files));
    if (current.has(filePath)) current.delete(filePath);
    else current.add(filePath);
    setSelectedAdopt(prev => ({ ...prev, [program.id]: [...current] }));
  };
  const toggleDiffPreview = async (programId, filePath) => {
    const key = `${programId}:${filePath}`;
    if (diffPreviews[key]) {
      setDiffPreviews(prev => { const next = { ...prev }; delete next[key]; return next; });
      return;
    }
    setDiffPreviews(prev => ({ ...prev, [key]: { loading: true } }));
    try {
      const diff = await api.invoke('rnd.adoption.diff', { id: programId, path: filePath });
      setDiffPreviews(prev => ({ ...prev, [key]: diff }));
    } catch (issue) {
      setDiffPreviews(prev => ({ ...prev, [key]: { error: issue.message || String(issue) } }));
    }
  };
  const applyAdoption = async (program, files) => {
    const chosen = selectedForProgram(program, files);
    if (!chosen.length) { setError('Select at least one changed file to adopt.'); return; }
    setAdoptingId(program.id);
    setError('');
    try {
      const receipt = await api.invoke('rnd.adoption.apply', { id: program.id, files: chosen, runTests: qualifyOnAdopt, createGitCheckpoints: true });
      setAdoptReceipts(prev => ({ ...prev, [program.id]: receipt }));
      setSelectedAdopt(prev => { const next = { ...prev }; delete next[program.id]; return next; });
      if (receipt?.rnd?.programs) { setPrograms(receipt.rnd.programs); setRuntime(receipt.rnd); }
      else { const value = await api.invoke('rnd.view'); setPrograms(value.programs || []); setRuntime(value); }
    } catch (issue) {
      setError(issue.message || String(issue));
    } finally {
      setAdoptingId('');
    }
  };
  const number = (key, label, min, max, extra = {}) => <label>{label}<input aria-label={label} type="number" required min={min} max={max} step={1} value={form[key]} onChange={event => patch({[key]: event.target.value === '' ? '' : Number(event.target.value)})} {...extra}/></label>;
  return <section className="rnd-mode" aria-label="Research and development mode">
    <div className="rnd-heading"><div><h2><FlaskConical size={21}/>R&D mode</h2><p>Give a project an ongoing brief. Exomina finds useful work, investigates it and develops candidate improvements while you are away.</p></div><button className="primary-button" disabled={busy || !providers.length} onClick={() => {setError(''); openForm({...defaults, ...providerSelection(providers[0].id)});}}><Plus size={15}/>New R&D brief</button></div>
    <details className="view-help rnd-help"><summary>How autonomous work runs</summary><p>Each bounded step uses the selected connection. Connections with reported allowances check those allowances against your reserves. Unknown or stale usage stops new requests on those connections, and readings can lag during an active request. Grok and API connections use a daily step limit in all modes, including overnight, and run without helper AIs. API work runs in the background with estimated token limits and up to 16 rounds per step. Continuous work moves straight to its next step when a slot is available and the applicable limits allow it. Turn continuous mode off to schedule gaps and give chat replies priority.</p><p>The selected source is copied into a separate candidate workspace, including allowed uncommitted code. Known credential filenames, private app folders and generated files are excluded; source code can still contain sensitive data. The workspace is not a process sandbox: commands follow your current Tools permissions and can access beyond this folder. Actions that need approval stop the step for review. Candidate changes are retained; R&D does not automatically install or publish them.</p><p>Each new task starts by scouting: R&D reads your saved notes, memory and chats (read-only, never private chats) to understand needs, searches public repositories, issues, papers and discussions, reads X/Twitter search results, profiles, posts and lists when the shared browser is signed in there (reading only; account, message and settings pages are refused), and records the sources it examined. Name accounts or lists in the objective to have it follow them first. With allowance reserves, R&D can ask another connected AI for a critical review, using that subscription’s allowance and respecting the same reserve. Public research needs Browser tools on; notes and chats need shared memory on.</p><p>Every {RETRO_EVERY} finished tasks, R&D reviews its own track record instead: tasks finished, rejected and parked, steps per task, which source kinds led anywhere, allowance per step and files that left Ready to adopt. Exomina measures these, not R&D. It may then change one thing about its own workflow, judged by later measurements. Any candidate change to R&D's control files or Exomina's safety checks is flagged under Ready to adopt for your review.</p><p>Transient errors park their task and retry other work with a delay, up to 15 minutes after repeated failures. An empty survey stays enabled and scouts again in five minutes. Permissions, persistence failures and crash recovery still stop unsafe execution. After an interruption, inspect its report and candidate files before resuming. Exomina must be open and the computer awake.</p></details>
    {!providers.length && <p className="rnd-notice">Connect a supported AI with tools and check its visibility in model options to create a brief.</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
    {runtime.maintenance && <p className="rnd-notice">Storage maintenance checked {when(runtime.maintenance.at)}: {runtime.maintenance.removed || 0} disposable items removed, {((runtime.maintenance.bytes || 0) / 1048576).toFixed(1)} MB reclaimed.{runtime.maintenance.complete === false ? ' The review was bounded; more items may remain.' : ''}{runtime.maintenance.error ? ` ${runtime.maintenance.error}` : ''}</p>}
    {form && <form className="workbench-editor rnd-editor" onSubmit={async event => {event.preventDefault(); if (busy || !canSave) return; const submitted=form; if (await act('rnd.save', rndSavePayload(submitted))) setForm(current=>current===submitted?null:current);}}>
      <div className="rnd-editor-heading"><h3>{form.id ? 'Edit R&D brief' : 'New R&D brief'}</h3><button type="button" className="icon-button" aria-label="Close R&D editor" disabled={busy} onClick={closeForm}><X size={17}/></button></div>
      {discardOpen && <div role="alertdialog" aria-label="Discard unsaved changes?" className="rnd-discard"><p>Discard unsaved changes?</p><div className="workbench-actions"><button type="button" className="secondary-button" onClick={()=>setDiscardOpen(false)} autoFocus>Keep editing</button><button type="button" className="secondary-button" onClick={()=>{setDiscardOpen(false);setForm(null);}}>Discard changes</button></div></div>}
      <fieldset disabled={busy}>
        <label>Brief name<input aria-label="R&D brief name" required maxLength={80} placeholder="Improve Exomina" value={form.name} onChange={event => patch({name: event.target.value})}/></label>
        <label>Standing objective<textarea aria-label="R&D standing objective" required rows={5} maxLength={6000} value={form.objective} onChange={event => patch({objective: event.target.value})}/></label>
        <div className="rnd-folder"><label>Project source folder<input aria-label="R&D source folder" required readOnly value={form.sourceFolder} placeholder="Choose the source to improve"/></label><button type="button" className="secondary-button" onClick={chooseFolder}><FolderOpen size={15}/>Choose folder</button></div>
        <small>The first step prepares a separate candidate copy. Later steps continue there.</small>
        <div className="rnd-model-choice" ref={modelArea}>
          <span>{apiMode ? 'AI connection and configured model' : 'AI connection, model and effort'}</span>
          <button type="button" className="secondary-button rnd-model-trigger" aria-label="Choose R&D AI and model" aria-haspopup="dialog" aria-expanded={modelOpen} onClick={() => setModelOpen(!modelOpen)}>
            <span>{providerName(form.provider)} · {apiMode ? form.model : modelText(models, form.model)}{!apiMode && form.effort ? ` · ${effortText(selectedModel?.efforts, form.effort)}` : ''}</span><ChevronDown size={14}/>
          </button>
          {modelOpen && (apiMode ? (
            <div className={`model-popover model-choice-panel${standard ? ' standard-choice' : ''}`} role="dialog" aria-label="Choose R&D AI connection">
              <div className="model-provider-row">
                <label>AI connection<select aria-label="AI connection" value={apiBound ? form.provider : ''} onChange={event => chooseProvider(event.target.value)}>
                  {!apiBound && <option value="" disabled>Choose a connection</option>}
                  {providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                <button type="button" className="secondary-button" onClick={() => {closeModel(); onConnections?.();}}>Manage AI connections</button>
              </div>
              {standard ? <button type="button" className="menu-footer" onClick={() => onView?.('advanced')}>More options in Advanced view</button> :
                <button type="button" className="menu-footer" onClick={() => {closeModel(); onModelOptions?.();}}>Visible models &amp; fallback settings…</button>}
            </div>
          ) : <ModelPicker native models={models} model={form.model} effort={form.effort} onModel={chooseModel} onEffort={effort => patch({effort})} onClose={closeModel} catalog={visibleProvider ? providers : [{id:form.provider, name:`${providerName(form.provider)} (unavailable)`}, ...providers]} connections={connections} preferences={modelPreferences} provider={form.provider} onProvider={chooseProvider} standard={standard} onAdvanced={() => onView?.('advanced')} onManage={() => {closeModel(); onConnections?.();}} onOptions={() => {closeModel(); onModelOptions?.();}}/>)}
        </div>
        {!apiMode && !visibleProvider && <p role="status">Choose an available AI connection to save this brief.</p>}
        {apiMode && <fieldset disabled={busy}>
          <legend>API endpoint and data</legend>
          {apiBound ? <>
            <div><strong>Endpoint</strong> <span className="path-text">{form.apiEndpoint}</span></div>
            <div><strong>Model</strong> <span className="path-text">{form.model}</span></div>
            <p>R&amp;D sends the brief and task context, which may include project source, notes and tool results, to this endpoint. The connection supplies the model.</p>
            {!connection.local && <label className="rnd-checkbox"><input type="checkbox" required checked={form.allowPaidApi === true} onChange={event => patch({allowPaidApi: event.target.checked})}/><span>I allow background R&amp;D requests to this endpoint and accept any API charges.</span></label>}
          </> : <p role="alert">This API connection is unavailable, hidden or has changed. Choose a connection again to review its endpoint and model before saving.</p>}
        </fieldset>}
      </fieldset>
      {mode === 'reserve' && <fieldset disabled={busy}><legend>Allowance to preserve</legend><div className="workbench-form-grid">{number('reservePercent', 'Normal reserve (%)', 0, 95)}{number('nearResetReserve', 'Near-reset reserve (%)', 0, 95)}{number('nearResetMinutes', 'Near-reset window (minutes)', 1, 1440)}</div><p>Each allowance keeps its own reserve. An approaching weekly reset does not remove a shorter session allowance’s reserve.</p><label className="rnd-checkbox"><input type="checkbox" checked={form.useFinalReserve} onChange={event => patch({useFinalReserve: event.target.checked})}/><span>Use a smaller reserve just before reset</span></label>{form.useFinalReserve && <div className="workbench-form-grid">{number('finalReservePercent', 'Final reserve (%)', 0, 95)}{number('finalResetMinutes', 'Final reset window (minutes)', 1, 1440)}</div>}</fieldset>}
      <fieldset disabled={busy}>
        <legend>Work pace</legend>
        <label className="rnd-checkbox"><input type="checkbox" checked={form.continuous!==false} onChange={event => patch({continuous: event.target.checked})}/><span>Keep going continuously</span></label>
        <p>{hasCap ? 'Start the next step immediately while an execution slot is available and the daily step limit allows it.' : 'Start the next step immediately, keep working alongside ordinary chats, and use allowance reserves instead of a daily step cap.'} Finished tasks lead straight to scouting the next one. Temporary service errors back off and retry. Permissions, storage failures and crash recovery still stop unsafe work.</p>
        <div className="workbench-form-grid">
          <label>Task size<select aria-label="Task size" value={form.scale==='fixes'?'fixes':'projects'} onChange={event=>patch({scale:event.target.value})}><option value="projects">Projects: larger work over several steps</option><option value="fixes">Fixes: one small improvement per task</option></select></label>
          {number('stepMinutes', 'Save point every (minutes)', 5, 180)}
          {form.continuous === false && number('intervalMinutes', 'Step interval (minutes)', 1, 1440)}
          {(hasCap || form.continuous === false) && number('maxCyclesPerDay', 'Daily step limit', 1, 100)}
        </div>
        {hasCap && <p>The daily limit resets at midnight UTC and applies to continuous, scheduled, manual and overnight work. Steps run without helper AIs.{apiMode ? ' API requests run in the background with estimated token limits and up to 16 rounds per step.' : ' Grok does not report quota usage.'}</p>}
        <p>{mode === 'reserve' && 'Steps have no tool-call limit and tasks have no allowance limit of their own. The reserve above is checked before every tool call. '}At each save point the step writes its checkpoint and the next step continues the same task.{form.continuous === false ? ' Scheduled work yields to chat replies and uses the interval and daily cap.' : ''}</p>
      </fieldset>
      <div className="workbench-actions"><button type="button" className="secondary-button" disabled={busy} onClick={closeForm}>Close</button><button className="primary-button" disabled={busy || !canSave}>{busy ? 'Saving…' : 'Save & close'}</button><small>Saves the brief paused.</small></div>
    </form>}
    {loading ? <p role="status">Loading R&D briefs…</p> : <div className="workbench-cards">{programs.map(program => {
      const running = activeStatus(program.status), history = program.steps || program.history || [];
      const programMode = rndProviderMode(program.provider), staysCapped = capped(programMode);
      const programConnection = connectionFor(program.provider);
      const apiBlocked = programMode === 'api' && (!matchesApi(program, programConnection) ||
        !rndSelectable(programConnection) || (!programConnection.local && program.allowPaidApi !== true));
      const dailyLimit = program.maxCyclesPerDay ?? 1;
      const capText = `${dailyLimit} ${dailyLimit === 1 ? 'step' : 'steps'} per day`;
      return <article className="workbench-card rnd-card" key={program.id} aria-label={`R&D brief ${program.name}`}>
        <div className="workbench-card-title"><h2>{program.name}</h2><span className="tag" role="status">{readableStatus(program.status || (program.enabled ? 'waiting' : 'paused'))}</span><button className="icon-button" aria-label={`Edit R&D brief ${program.name}`} disabled={busy || running || program.enabled} onClick={() => editBrief(program)}><Pencil size={15}/></button></div>
        <p className="rnd-objective">{program.objective}</p>
        <small>Source: <span className="path-text">{program.sourceFolder}</span></small>
        {program.workspace && <small>Candidate: <span className="path-text">{program.workspace}</span></small>}
        <small>{providerName(program.provider)} · {programMode === 'api' ? program.model : modelText(providerModels[program.provider] || [], program.model)}{programMode !== 'api' && program.effort ? ` · ${effortText(resolveModel(providerModels[program.provider] || [], program.model)?.efforts, program.effort)}` : ''}{programMode === 'reserve' ? ` · ${program.reservePercent}% reserve` : ''} · Up to {program.stepMinutes} minutes per step · {program.continuous !== false ? `Continuous · ${staysCapped ? capText : 'no daily step cap'}` : capText}</small>
        {programMode === 'api' && matchesApi(program, programConnection) && <small>Endpoint <span className="path-text">{programConnection.baseUrl}</span> · Up to 16 rounds per step</small>}
        {apiBlocked && <p className="rnd-notice" role="status">Review this brief’s API connection and save it again before starting work.</p>}
        {programMode === 'reserve' && <small>{program.nearResetReserve}% reserve within {program.nearResetMinutes} minutes of each reset{program.useFinalReserve ? `; ${program.finalReservePercent}% within the final ${program.finalResetMinutes} minutes` : ''}</small>}
        {program.overnight && <p className="rnd-notice" role="status">{staysCapped ? `Overnight runs within the daily limit of ${capText} and ends by ${when(program.overnight.until)}.` : `Overnight uses remaining allowance with 0% reserve, one minute between steps and no daily step cap. Stops by ${when(program.overnight.until)}, before any allowance resets.${program.overnight.awaitingAllowance ? ' Waiting for fresh usage to confirm the reset deadline.' : ''}`} {runtime.awake?.active ? 'Sleep prevention is active; the screen may turn off.' : runtime.awake?.error ? `Sleep prevention failed: ${runtime.awake.error}` : 'Sleep prevention is not active.'} Normal settings are retained.</p>}
        {program.dailyCount != null && <small>{program.dailyCount} steps started today (UTC){program.enabled && program.nextRunAt ? ` · Next: ${when(program.nextRunAt)}` : ''}</small>}
        {program.reason && <p className="rnd-reason" role="status">{program.reason}</p>}
        {program.conversationId && <button className="text-button" onClick={() => onOpen?.({id: program.conversationId})}>Open R&D chat (all steps)<ArrowRight size={13}/></button>}
        {(program.tasks || []).length > 0 && <details className="rnd-history"><summary>Tasks ({program.tasks.length}){program.ideas?.length ? ` · ${program.ideas.length} ideas waiting` : ''}</summary>{[...program.tasks].reverse().map(task => <section key={task.id} className="rnd-step"><div><strong>{task.title}</strong><span className="tag">{task.area}</span>{task.kind === 'workflow' && <span className="tag rnd-flag">R&D workflow</span>}<span className="tag">{task.id === program.currentTaskId ? 'in progress' : readableStatus(task.status)}</span><time>{task.steps} step{task.steps === 1 ? '' : 's'} · {when(task.lastAt)}</time></div>{task.doneWhen && <p><strong>Done when:</strong> {task.doneWhen}</p>}{task.baseline && <p><strong>Before:</strong> {task.baseline}</p>}{task.check && <p><strong>Check:</strong> {task.check}</p>}{task.summary && <p>{task.summary}</p>}{task.note && <p role="status">{task.note}</p>}</section>)}{program.ideas?.length > 0 && <><h4>Ideas for later</h4><ul>{program.ideas.map(idea => <li key={idea.title}><strong>{idea.title}</strong> ({idea.area}){idea.why ? `: ${idea.why}` : ''}</li>)}</ul></>}</details>}
        {(() => {
          const done = (program.tasks || []).filter(task => task.status === 'done' && task.title !== 'Work recorded before task tracking');
          const files = program.adoption?.files || [];
          const chosen = selectedForProgram(program, files);
          const chosenSet = new Set(chosen);
          const receipt = adoptReceipts[program.id];
          if (!done.length && !program.adoption && !receipt) return null;
          return <details className="rnd-history rnd-adoption"><summary>Ready to adopt ({done.length} finished task{done.length === 1 ? '' : 's'} · {files.length} changed file{files.length === 1 ? '' : 's'}{program.adoption?.conflicts ? ` · ${program.adoption.conflicts} also changed in source` : ''}{program.adoption?.selfChanges ? ` · ${program.adoption.selfChanges} change R&D or a safety check` : ''})</summary>
            <p>Finished work stays in the candidate until you adopt it. Adopting creates a file backup plus local-only git checkpoints before and after. Optionally run matching unit tests with the checkbox below.</p>
            {done.length > 0 && <ul>{done.map(task => <li key={task.id}><strong>{task.title}</strong>{task.check ? ` · Check: ${task.check}` : ''}{task.review ? ` · Review: ${task.review}` : ''}</li>)}</ul>}
            {program.adoption?.selfChanges > 0 && <p className="rnd-notice rnd-self-change" role="alert">Review flagged files yourself before adopting them. They change how R&D itself works or a safety check Exomina enforces, such as usage reserves, permissions, the private-text guard or the X reading limits.</p>}
            {program.adoption?.error && <p role="status">Could not check changed files: {program.adoption.error}</p>}
            {files.length > 0 && <ul className="rnd-files rnd-adoption-queue">{files.map(file => {
              const overlaps = (overlapOwners.get(file.path) || []).filter(owner => owner.id !== program.id).map(owner => owner.name);
              const diffKey = `${program.id}:${file.path}`;
              const preview = diffPreviews[diffKey];
              return <li key={file.path} className={file.selfChange ? 'rnd-self-change' : undefined}>
                <div className="rnd-adopt-row">
                  <label className="rnd-adopt-check">
                    <input type="checkbox" checked={chosenSet.has(file.path)} disabled={busy || running || adoptingId === program.id} onChange={() => toggleAdoptFile(program, files, file.path)} />
                    <span className="path-text">{file.path}</span>
                  </label>
                  <span className="tag">{file.status}</span>
                  {file.selfChange && <span className="tag rnd-flag">{file.selfChange}</span>}
                  {file.sourceChangedSince && <span className="tag rnd-flag">Source changed</span>}
                  {overlaps.length > 0 && <span className="tag rnd-flag">Also in {overlaps.join(', ')}</span>}
                  <button type="button" className="text-button" onClick={() => toggleDiffPreview(program.id, file.path)}>{preview ? 'Hide diff' : 'View diff'}</button>
                </div>
                {preview && <div className="rnd-diff-preview">
                  {preview.loading ? <small>Loading diff…</small> : preview.error ? <p className="inline-error">{preview.error}</p> : <>
                    <small>+{preview.added || 0} / -{preview.removed || 0}{preview.truncated ? ' (truncated)' : ''}{preview.note ? ` · ${preview.note}` : ''}</small>
                    {preview.lines?.length > 0 && <pre className="rnd-diff-code">{preview.lines.map((line, idx) => <span key={idx} className={`rnd-diff-line ${line.type}`}>{line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '} {line.text}{'\n'}</span>)}</pre>}
                  </>}
                </div>}
              </li>;
            })}</ul>}
            {program.adoption?.truncated && <p role="status">The list was shortened; more files differ.</p>}
            {receipt && <div className="rnd-adopt-receipt" role="status">
              <strong>Adopted {receipt.adopted?.length || 0} file{(receipt.adopted?.length || 0) === 1 ? '' : 's'}</strong>
              <small>Backup: <span className="path-text">{receipt.backupDir}</span></small>
              {(receipt.beforeCommit || receipt.afterCommit) && <small>Local git checkpoints: {receipt.beforeCommit || 'none'} → {receipt.afterCommit || 'none'} (local only, not pushed)</small>}
              {receipt.testResult && <small>Qualification: {receipt.testResult.ran ? (receipt.testResult.passed ? `Passed (${receipt.testResult.files.length} test files) · ${receipt.testResult.summary}` : `Failed · ${receipt.testResult.summary}`) : receipt.testResult.summary}</small>}
              {receipt.refreshError && <small>Adopted cleanly, but refreshing candidate status failed: {receipt.refreshError}</small>}
            </div>}
            <label className="rnd-adopt-check" style={{ marginTop: 8, fontSize: 12.5 }}>
              <input type="checkbox" checked={qualifyOnAdopt} disabled={busy || running || adoptingId === program.id} onChange={e => setQualifyOnAdopt(e.target.checked)} />
              <span>Run matching unit tests on this computer after adopting (executes candidate test code)</span>
            </label>
            <div className="workbench-actions">
              <button type="button" className="primary-button" disabled={busy || running || adoptingId === program.id || !chosen.length} onClick={() => applyAdoption(program, files)}>{adoptingId === program.id ? 'Backing up & adopting…' : qualifyOnAdopt ? `Backup, Adopt & Test (${chosen.length})` : `Backup & Adopt (${chosen.length})`}</button>
              <button type="button" className="secondary-button" disabled={busy || running} onClick={() => act('rnd.adoption', {id: program.id})}>Check changed files</button>
              {program.adoption?.checkedAt && <small>Checked {when(program.adoption.checkedAt)}</small>}
            </div>
          </details>;
        })()}
        {(() => {
          const closed = Number.isInteger(program.tasksClosed) ? program.tasksClosed : (program.tasks || []).filter(task => ['done', 'rejected', 'parked'].includes(task.status) && task.kind !== 'workflow' && task.title !== 'Work recorded before task tracking').length;
          const last = (program.retrospectives || []).at(-1), left = Math.max(0, RETRO_EVERY - (closed - (last?.atClosed || 0)));
          const change = last?.taskId && (program.tasks || []).find(task => task.id === last.taskId);
          return <small>Workflow retrospective: {left ? `due after ${left} more finished task${left === 1 ? '' : 's'}` : 'due at the next new task'}{last ? ` · last ${when(last.at)}${change ? `: “${change.title}” (${readableStatus(change.status)})` : ''}` : ''}</small>;
        })()}
        {(program.research || []).length > 0 && <details className="rnd-history"><summary>Research record ({program.research.length} sources)</summary><p>Public sources R&D examined, with its own assessment. Read the source before relying on a claim.</p><ul>{[...program.research].reverse().map(item => <li key={item.url}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> <span className="tag">{item.kind}</span> <span className="tag">{item.verdict}</span>{item.finding ? `: ${item.finding}` : ''}</li>)}</ul></details>}
        {program.status === 'interrupted' && <p className="rnd-notice">Inspect the last report and candidate files before resuming. The interrupted step will not be replayed automatically.</p>}
        <div className="workbench-actions">{program.enabled || running ? <button className="secondary-button" disabled={busy} onClick={() => act('rnd.stop', {id: program.id})}><Pause size={14}/>Pause R&D</button> : <><button className="primary-button" disabled={busy || apiBlocked} onClick={() => act('rnd.toggle', {id: program.id, enabled: true})}><Play size={14}/>{history.length ? 'Resume R&D' : 'Start R&D'}</button><button className="secondary-button" disabled={busy || apiBlocked || program.status === 'interrupted'} onClick={() => act('rnd.run', {id: program.id})}>Run one step</button><button className="secondary-button" disabled={busy || apiBlocked || program.recoveryRequired} onClick={() => act('rnd.overnight', {id: program.id, hours:8})}>{staysCapped ? 'Run overnight · keep daily limit' : 'Run overnight · use remaining allowance'}</button></>}</div>
        {!program.overnight && !program.enabled && <small>{staysCapped ? `Overnight runs for up to eight hours within the daily limit of ${capText}. Keeps the computer awake.` : <>Overnight runs for up to eight hours or until the first allowance reset, with a 0% reserve and no daily step cap. Keeps the computer awake. Save points come at least every 45 minutes. Each task runs until its done check passes, then the next step surveys the project and picks different work; a task that stops making progress is parked. {program.continuous!==false?'Transient failures retry other work after a delay.':'Three problem steps in a row stop scheduled work.'} Starting recurring work with every reserve at zero also uses a finite overnight session.</>}</small>}
        {history.length > 0 && <details className="rnd-history"><summary>Step reports ({history.length})</summary><p>These are AI reports. A finished step does not establish that its changes work or its claims were verified.</p>{[...history].reverse().map(step => <section key={step.id} className="rnd-step"><div><strong>{readableStatus(step.status)}</strong>{step.taskTitle && <span>{step.selecting ? 'New task: ' : ''}{step.taskTitle}</span>}<time>{when(step.startedAt)}</time></div>{step.error && <p role="status">{step.error}</p>}{step.report && <pre>{step.report}</pre>}{step.conversationId && step.conversationId !== program.conversationId && <button className="text-button" onClick={() => onOpen?.({id: step.conversationId})}>Open step chat<ArrowRight size={13}/></button>}</section>)}</details>}
      </article>;
    })}</div>}
    {!loading && !programs.length && !form && <div className="workbench-empty"><FlaskConical size={30} strokeWidth={1.3}/><h3>Give a project room to improve</h3><p>Set its direction and work limits, save a paused brief, then start when ready.</p></div>}
  </section>;
}
