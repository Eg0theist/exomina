import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Plus, Pencil, Play, Trash2, Pause, ArrowRight } from 'lucide-react';
import { api } from './transport.js';
import {LibraryEditor} from './library-editor.js';
import CodexCloud from './CodexCloud.jsx';
import WorkPlans from './WorkPlans.jsx';
import RndMode from './RndMode.jsx';
import AutomationsHub from './AutomationsHub.jsx';
import {
  scheduleCardModelText, scheduleEffortText, scheduleModelChange, scheduleModelPickerState, scheduleProviderChange,
} from './schedule-model-picker.js';
import {composerCommandMatches} from '../desktop/composer-commands.mjs';
import {
  DEFAULT_WATCH_MAX_RUNS, hasReachedIntervalRunLimit, isUncountedIntervalWatch
} from '../desktop/schedule-watch.mjs';
import { watchReportDestinations } from './watch-report-destinations.js';
import './workbench.css';

const blankTask = { name: '', prompt: '', provider: 'codex', model: 'auto', effort: '', frequency: 'daily', time: '09:00', day: 1, delivery: 'desktop', projectId: '', recipient: '', enabled: true, onceAt: '' };
const scheduleDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const scheduleRunLabels = new Map([
  ['running', 'Last run recorded as running'],
  ['quiet', 'Last run quiet · nothing to report'],
  ['complete', 'Last run completed'],
  ['failed', 'Last run failed'],
  ['source_changed', 'Source changed'],
  ['source_unavailable', 'Source unavailable'],
  ['missed', 'Last run missed'],
  ['deferred', 'Deferred for update']
]);

function scheduleCadence(task) {
  if (task.frequency === 'interval') {
    const interval = `Every ${task.intervalMinutes} minutes`;
    if (isUncountedIntervalWatch(task)) {
      return hasReachedIntervalRunLimit(task)
        ? `${interval} · run limit reached (${task.runsStarted}/${task.maxRuns} counted)`
        : interval + ' · no run limit';
    }
    return `${interval} · ${task.runsStarted || 0}/${task.maxRuns} runs started`;
  }
  if (task.frequency === 'once') return 'Once at ' + new Date(task.onceAt).toLocaleString();
  const recurrence = task.frequency === 'daily' ? 'Every day' : 'Every ' + scheduleDays[task.day];
  return recurrence + ' at ' + task.time;
}

function ScheduleIntervalFields({ form, patch }) {
  const description = useId();
  const continuous = isUncountedIntervalWatch(form);
  const limit = form.maxRuns ?? (continuous ? DEFAULT_WATCH_MAX_RUNS : '');
  const label = continuous ? 'Stored task run limit' : 'Task run limit';
  let guidance;
  if (!Number.isInteger(form.intervalMinutes) || form.intervalMinutes < 5 || form.intervalMinutes > 1440) {
    guidance = 'Choose an interval from 5 to 1,440 minutes.';
  } else if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    guidance = 'Choose a run limit from 1 to 100.';
  } else if (hasReachedIntervalRunLimit(form, limit)) {
    const count = form.runsStarted || 0;
    guidance = (continuous ? 'New starts do not count at this interval. ' : '')
      + `${count} ${count === 1 ? 'start' : 'starts'} already counted. `;
    guidance += count < 100
      ? `Raise the run limit above ${count} to start or resume.`
      : 'This task has reached the largest available run limit of 100.';
  } else if (continuous) {
    guidance = 'New starts do not count while Watch is on at 60 minutes or more. The stored limit applies below 60 minutes or when Watch is off.';
  } else {
    guidance = 'Starting a run, including Run now, counts toward the limit. The task pauses at the limit.';
  }
  return <>
    <label>Every (minutes)
      <input aria-label="Task interval minutes" aria-describedby={description} type="number" min={5} max={1440}
        required value={form.intervalMinutes ?? ''} onChange={event => patch({ intervalMinutes: Number(event.target.value) })}/>
    </label>
    <label>{label}
      <input aria-label={label} aria-describedby={description} type="number" min={1} max={100}
        required value={limit} onChange={event => patch({ maxRuns: Number(event.target.value) })}/>
    </label>
    <div className="workbench-interval-help">
      <p className="workbench-run-limit-status" id={description} role="status">{guidance}</p>
      <p>Tasks created with /loop start paused. Missed intervals are skipped. Runs never overlap and can use several AI requests.</p>
    </div>
  </>;
}

function ProjectSchedules({ tasks, onOpen }) {
  if (!tasks?.length) return null;
  return <div className="project-schedules">
    <h3>Scheduled tasks</h3>
    <ul>{tasks.map(task => {
      const last = task.last?.status;
      return <li key={task.id}>
        <button type="button" onClick={() => onOpen(task.id)}>
          <span className="project-schedule-text">
            <strong>{task.name}</strong>
            <span className="project-schedule-cadence">{scheduleCadence(task)}</span>
            <span>
              <span className="project-schedule-activity">{task.enabled ? 'Schedule active' : 'Schedule paused'}</span>
              {' · '}
              <span className="project-schedule-last">{scheduleRunLabels.get(last) || last || 'No recorded run'}</span>
            </span>
          </span>
          <ArrowRight size={15} aria-hidden="true"/>
        </button>
      </li>;
    })}</ul>
  </div>;
}

function WatchReportDestination({ destination, onOpen }) {
  const titleId = useId();
  const { status, reason, sharedWith, chat } = destination;
  const chatTitle = chat?.title || 'Untitled chat';
  const sharedNameIsTitle = chat && sharedWith === chatTitle;
  let message;
  if (status === 'on-finding') message = 'A report chat is created when a finding is saved.';
  if (status === 'missing-project') message = 'Report chat unavailable while the project is missing.';
  if (status === 'unavailable') message = reason === 'ambiguous'
    ? 'Report chat unavailable because more than one destination matches.'
    : 'Report chat unavailable because its destination could not be verified.';

  return <section className="watch-report-destination" aria-label="Watch reports">
    <h3>Watch reports</h3>
    {sharedWith && <small id={sharedNameIsTitle ? titleId : undefined}>Shared with <span>{sharedWith}</span></small>}
    {chat ? <>
      {!sharedNameIsTitle && <small id={titleId}>{chatTitle}</small>}
      <button type="button" className="text-button" aria-describedby={titleId} onClick={() => onOpen(chat)}>
        Open reports<ArrowRight size={13} aria-hidden="true"/>
      </button>
    </> : <small>{message}</small>}
  </section>;
}

export default function Workbench({ value = {}, conversations = [], catalog = [], rndCatalog = catalog, providerModels = {}, modelPreferences, connections = [], onConnections, onModelOptions, messaging = {}, onOpen, onNew, onPrompt, refresh, standard = false, onView, commandRequest, onCommandConsumed, onOpenTools, onSettings }) {
  const [tab, setTab] = useState('projects'), [form, setForm] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const editor=useRef(null);if(!editor.current)editor.current=new LibraryEditor();
  const [notice,setNotice]=useState('');
  const replaceForm=value=>setForm(editor.current.open(value));
  const pendingTask = useRef(null), cards = useRef(null), tasksTab = useRef(null);
  const chooseTab = (id, taskId = null) => {
    pendingTask.current = taskId;
    setTab(id);
    replaceForm(null);
    setError('');
    setNotice('');
  };
  useLayoutEffect(() => {
    const taskId = pendingTask.current;
    pendingTask.current = null;
    if (tab !== 'tasks' || !taskId) return;
    const target = cards.current?.querySelector(`[data-schedule-heading="${CSS.escape(taskId)}"]`) || tasksTab.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }, [tab]);
  useEffect(()=>()=>editor.current.dispose(),[]);
  const [recoveryEvidence,setRecoveryEvidence] = useState({});
  const [goalDraft,setGoalDraft]=useState(null);
  const [archived,setArchived]=useState({schedules:[],triggers:[]});
  const loadArchives=async()=>{try{const next=await api.invoke('automations.archives');if(next)setArchived({schedules:next.schedules||[],triggers:next.triggers||[]});}catch{}};
  useEffect(()=>{if(tab==='tasks')loadArchives();},[tab,value]);
  const removed=[...archived.schedules,...archived.triggers];
  const restoreRemoved=item=>action(async()=>{const next=await api.invoke('automations.restore',{kind:item.kind,id:item.id});setArchived({schedules:next.schedules||[],triggers:next.triggers||[]});setNotice('Restored, switched off. Review it and switch it on when ready.');});
  const forgetRemoved=item=>{if(!window.confirm('Delete this permanently? It cannot be restored.'))return;action(async()=>{const next=await api.invoke('automations.forget',{kind:item.kind,id:item.id});setArchived({schedules:next.schedules||[],triggers:next.triggers||[]});});};
  useEffect(()=>{if(!commandRequest)return;const request=commandRequest;setError('');setNotice('');replaceForm(null);if(request.kind==='tab'&&['projects','prompts','automations','plans','tasks','rnd','workflows','cloud'].includes(request.tab))setTab(request.tab);else setTab(request.kind==='rnd'?'rnd':['goal','plans'].includes(request.kind)?'plans':'tasks');if(request.kind==='goal')setGoalDraft(request);if(request.kind==='loop'){const loopProvider=catalog.some(p=>p.id===request.provider)?request.provider:catalog[0]?.id||'codex';replaceForm({...blankTask,...scheduleProviderChange(loopProvider,providerModels,modelPreferences),name:request.prompt.slice(0,80),prompt:request.prompt,projectId:request.projectId||'',frequency:'interval',intervalMinutes:request.intervalMinutes,maxRuns:request.maxRuns,enabled:false});}onCommandConsumed?.();},[commandRequest?.id]);
  const projects = value.projects || [], prompts = value.prompts || [], tasks = value.schedules || [], workflowRuns = value.workflowRuns || [];
  const reportDestinations = useMemo(() => tab === 'tasks' ? watchReportDestinations(tasks, conversations) : null,
    [tab, tasks, conversations]);
  const tasksByProject = new Map();
  if (tab === 'projects') {
    for (const task of tasks) {
      if (!task.projectId || task.projectMissing) continue;
      if (!tasksByProject.has(task.projectId)) tasksByProject.set(task.projectId, []);
      tasksByProject.get(task.projectId).push(task);
    }
  }
  const taskPicker = tab === 'tasks' && form
    ? scheduleModelPickerState(form, providerModels, modelPreferences)
    : null;
  const taskBlocked = id => tasks.some(task=>task.id===id&&task.recoveryRequired)||workflowRuns.some(run => run.taskId===id && !['complete','failed','cancelled'].includes(run.status));
  const action = async (fn, {saving=false}={}) => {
    const owner=editor.current,operation=owner.begin();
    if(!operation)return;
    setError('');setNotice('');setBusy(true);
    try {
      let saved;
      try { saved=await fn(operation); }
      catch(e) { if(owner.owns(operation))setError(saving?'Save was not confirmed. '+e.message:e.message);return; }
      if(!owner.current(operation))return;
      if(saving) {
        const result=owner.acknowledge(operation,saved);
        if(result) {
          setForm(owner.form);
          if(result==='edited')setNotice('Earlier version saved. Your newer changes are not saved yet.');
        }
      }
      try { await refresh(); }
      catch(e) { if(owner.owns(operation))setError((saving?'Saved. The Library could not be refreshed. ':'Action completed, but the Library could not be refreshed. ')+e.message); }
    } finally { if(owner.finish(operation))setBusy(false); }
  };
  const edit = item => { setError('');setNotice('');replaceForm(item); };
  const patch = changes => setForm(editor.current.edit(changes));
  const save = event => {
    event.preventDefault();if(!editor.current.form)return;
    const method=tab==='projects'?'projects.save':tab==='prompts'?'prompts.save':'schedules.save';
    action(operation=>api.invoke(method,operation.form),{saving:true});
  };
  const create = () => edit(tab==='projects' ? { name:'', instructions:'', allowedProviders:[], blockedProviders:[] } : tab==='prompts' ? { name:'', shortcut:'', text:'' } : { ...blankTask, ...scheduleProviderChange(catalog[0]?.id || 'codex', providerModels, modelPreferences) });
  const createLabel=tab==='projects'?'New project':tab==='prompts'?'New prompt':'New scheduled task';
  const items=tab==='projects'?projects:tab==='prompts'?prompts:tasks;
  return <div className="content-page workbench-page">
    <div className="page-heading"><div><h1>Library</h1><p>Projects, reusable prompts and ongoing work.</p></div>{['projects','prompts','tasks'].includes(tab)&&<button className="primary-button" disabled={busy} onClick={create}><Plus size={15}/>{createLabel}</button>}</div>
    <div className="workbench-tabs" role="tablist" aria-label="Work library" onKeyDown={event=>{const buttons=[...event.currentTarget.querySelectorAll('[role=tab]')],index=buttons.indexOf(event.target);if(index<0||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[next].click();buttons[next].focus();}}>{[['projects','Projects'],['prompts','Saved prompts'],['automations','Automations'],['plans','Work plans'],['tasks','Scheduled tasks'],['rnd','R&D mode'],['workflows','Workflow runs'],['cloud','Codex Cloud']].map(([id,label]) => <button key={id} ref={id==='tasks'?tasksTab:null} type="button" role="tab" tabIndex={tab===id?0:-1} aria-selected={tab===id} onClick={() => chooseTab(id)}>{label}</button>)}</div>
    {tab==='automations'?<AutomationsHub schedules={tasks} projects={projects} conversations={conversations} onChooseTab={chooseTab} onSettings={onSettings} onOpenChat={onOpen} onOpenTools={onOpenTools} onRefresh={refresh}/>:tab==='rnd'?<RndMode catalog={rndCatalog} providerModels={providerModels} modelPreferences={modelPreferences} connections={connections} standard={standard} onView={onView} onConnections={onConnections} onModelOptions={onModelOptions} onOpen={onOpen}/>:tab==='plans'?<WorkPlans draftRequest={goalDraft} onDraftConsumed={()=>setGoalDraft(null)} catalog={catalog} projects={projects} conversations={conversations} onOpen={onOpen}/>:tab==='cloud' ? <CodexCloud /> : tab==='workflows' ? <>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <WorkflowRuns runs={workflowRuns} busy={busy} action={action} onOpen={onOpen} conversations={conversations}/>
    </> : <>
    <div className="workbench-intro"><p>{tab==='projects' ? `${projects.length} ${projects.length===1?'project':'projects'} · Shared files and instructions for related chats` : tab==='prompts' ? `${prompts.length} saved ${prompts.length===1?'prompt':'prompts'} · Type / in any message to use one` : `${tasks.length} scheduled ${tasks.length===1?'task':'tasks'} · Runs while Exomina is open`}</p><details className="view-help"><summary>{tab==='tasks'?'How schedules run':'How it works'}</summary><p>{tab==='projects'?'A project shares its folder, files and instructions with its chats. Each chat keeps its own history.':tab==='prompts'?'Choosing a saved prompt adds its text to the message box. You can edit it before sending.':'Your PC must be awake, Exomina open and your AI connected with available usage. Times follow this computer’s time zone. Generation uses Read only permissions. External delivery waits for your review in Workflow runs. Resolve or cancel an unfinished workflow before the next run.'}</p></details></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {form && <form className="workbench-editor" onSubmit={save}>
      <label>{tab==='projects'?'Project name':tab==='prompts'?'Prompt name':'Task name'}<input aria-label={tab==='projects'?'Project name':tab==='prompts'?'Prompt name':'Task name'} value={form.name} required maxLength={80} onChange={e=>patch({name:e.target.value})}/></label>
      {tab==='projects' ? <>
        <label>Instructions for every chat in this project<textarea aria-label="Project instructions" value={form.instructions} rows={5} maxLength={30000} onChange={e=>patch({instructions:e.target.value})} placeholder="For example: Write in German. Use the attached brand guide. Ask before changing existing files."/></label>
        <div className="workbench-provider-rules">
          <span className="field-label">AI access rules (enforced across replies, fallback, Council and helpers)</span>
          <div className="workbench-provider-rule-row" style={{display:'flex',flexWrap:'wrap',gap:'8px',marginTop:'6px'}}>
            {catalog.map(p => {
              const allowed = Array.isArray(form.allowedProviders) ? form.allowedProviders : [];
              const blocked = Array.isArray(form.blockedProviders) ? form.blockedProviders : [];
              const state = blocked.includes(p.id) ? 'blocked' : allowed.includes(p.id) ? 'allowed' : 'default';
              const cycle = () => {
                const nextAllowed = allowed.filter(id => id !== p.id);
                const nextBlocked = blocked.filter(id => id !== p.id);
                if (state === 'default') nextBlocked.push(p.id);
                else if (state === 'blocked') nextAllowed.push(p.id);
                patch({ allowedProviders: nextAllowed, blockedProviders: nextBlocked });
              };
              return <button key={p.id} type="button" className={`secondary-button small${state==='blocked'?' danger-outline':state==='allowed'?' active':''}`} onClick={cycle} title="Click to cycle: Default → Block → Allow only → Default">
                {p.name}: {state==='blocked'?'Blocked':state==='allowed'?'Allowed only':'Default'}
              </button>;
            })}
          </div>
          <small>Click any AI to cycle Default → Blocked → Allowed only. Leave all Default for no restriction.</small>
        </div>
      </> : <>
        {tab==='prompts' && <label>Shortcut<input aria-label="Prompt shortcut" placeholder="rewrite" value={form.shortcut} maxLength={30} required onChange={e=>patch({shortcut:e.target.value})}/></label>}
        <label>{tab==='prompts'?'Reusable prompt':'What should the AI do?'}<textarea aria-label={tab==='prompts'?'Reusable prompt':'Scheduled task prompt'} value={tab==='prompts'?form.text:form.prompt} required rows={5} onChange={e=>patch(tab==='prompts'?{text:e.target.value}:{prompt:e.target.value})} placeholder={tab==='prompts'?'Rewrite the following text for…':'Summarise the week’s project progress using our project chats.'}/></label>
      </>}
      {tab==='tasks' && <div className="workbench-form-grid">
        <label>AI<select aria-label="Scheduled task AI" value={form.provider} onChange={e=>patch(scheduleProviderChange(e.target.value, providerModels, modelPreferences))}>{catalog.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Model{taskPicker?.useSelect ? <select aria-label="Scheduled task model" value={taskPicker.currentModel} onChange={e=>patch(scheduleModelChange(form, e.target.value, providerModels))}>
          {taskPicker.showAutoOption && <option value="auto">{taskPicker.defaultModelLabel ? `Provider default (${taskPicker.defaultModelLabel})` : 'Provider default'}</option>}
          {taskPicker.visible.map(m=><option key={m.id} value={m.id}>{m.label || m.id}</option>)}
          {taskPicker.unlistedCurrent && <option value={taskPicker.currentModel}>{taskPicker.currentModel} (current choice)</option>}
        </select> : <input aria-label="Scheduled task model" value={form.model} onChange={e=>patch(scheduleModelChange(form, e.target.value, providerModels))} placeholder="auto"/>}</label>
        {taskPicker?.showEffortPicker && <label>Reasoning effort<select aria-label="Scheduled task reasoning effort" value={form.effort || ''} disabled={taskPicker.effortNeedsModel} onChange={e=>patch({effort:e.target.value})}>
          {taskPicker.effortNeedsModel ? <option value="">Choose a model to set effort</option> : <>
            <option value="">{taskPicker.defaultEffortLabel ? `Provider default (${taskPicker.defaultEffortLabel})` : 'Provider default'}</option>
            {taskPicker.effortUnavailable && <option value={form.effort} disabled>{scheduleEffortText([], form.effort)} (unavailable)</option>}
            {taskPicker.efforts.map(item=><option key={item.id} value={item.id}>{item.label || item.id}</option>)}
          </>}
        </select></label>}
        <label>Repeat<select aria-label="Task repetition" value={form.frequency} onChange={e=>patch({frequency:e.target.value,intervalMinutes:form.intervalMinutes||30,maxRuns:form.maxRuns||12,...(['daily','weekly'].includes(e.target.value)?{}:{catchUp:false})})}><option value="daily">Every day</option><option value="weekly">Every week</option><option value="once">Once</option><option value="interval">At an interval</option></select></label>
        {form.frequency === 'interval' && <ScheduleIntervalFields form={form} patch={patch}/>}
        {!['once','interval'].includes(form.frequency)&&<label>Time<input aria-label="Task time" type="time" required value={form.time} onChange={e=>patch({time:e.target.value})}/></label>}
        {form.frequency==='weekly' && <label>Day<select aria-label="Task day" value={form.day} onChange={e=>patch({day:Number(e.target.value)})}>{scheduleDays.map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>}
        {form.frequency==='once' && <label>Date and time<input aria-label="Task date" type="datetime-local" required value={form.onceAt ? new Date(new Date(form.onceAt).getTime()-new Date(form.onceAt).getTimezoneOffset()*60000).toISOString().slice(0,16):''} onChange={e=>patch({onceAt:e.target.value?new Date(e.target.value).toISOString():''})}/></label>}
        <label>Project<select aria-label="Task project" value={form.projectId} onChange={e=>patch({projectId:e.target.value})}><option value="">No project</option>{form.projectId&&!projects.some(p=>p.id===form.projectId)&&<option value={form.projectId} disabled>Project missing — choose another project</option>}{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Runs in<select aria-label="Task chat" value={form.conversationId||''} onChange={e=>patch({conversationId:e.target.value,...(e.target.value?{delivery:'desktop',recipient:''}:{})})}><option value="">A new chat for each run</option>{form.conversationId&&!conversations.some(c=>c.id===form.conversationId)&&<option value={form.conversationId} disabled>Chat missing — choose another</option>}{conversations.filter(c=>!c.private&&!c.background&&!c.channel&&!c.archived).slice(0,60).map(c=><option key={c.id} value={c.id}>{c.title||'Untitled chat'}</option>)}</select></label>
        {form.conversationId&&<p>Each run posts its prompt into this chat and works there. It never gets more than that chat's permission level, and it waits while the chat is replying.</p>}
        <label>Permission while running<select aria-label="Task permission" value={form.permissionMode||'read-only'} onChange={e=>patch({permissionMode:e.target.value})}><option value="read-only">Read only</option><option value="ask">Ask before acting</option><option value="auto-edit">Auto-accept edits</option><option value="full">Full access</option></select></label>
        {['daily','weekly'].includes(form.frequency)&&<label className="rnd-checkbox" style={{display:"flex",alignItems:"center",gap:10}}><input type="checkbox" aria-label="Catch up a missed run" checked={form.catchUp===true} onChange={e=>patch({catchUp:e.target.checked})}/>Catch up once if Exomina was closed at the scheduled time</label>}
        <label className="rnd-checkbox" style={{display:"flex",alignItems:"center",gap:10}}><input type="checkbox" aria-label="Only report when something is found" checked={form.watch===true} onChange={e=>patch({watch:e.target.checked})}/>Watch: only tell me when it finds something (quiet runs leave no chat, finds send a notification)</label>
        {form.watch===true&&!form.conversationId&&<label>Sites it may read<input aria-label="Sites a watch may read" placeholder="x.com, news.ycombinator.com" value={Array.isArray(form.watchSites)?form.watchSites.join(', '):form.watchSites||''} onChange={e=>patch({watchSites:e.target.value})}/><small>With sites named, a run can only read pages on them in your browser. It cannot click, type, touch files or use other tools. Leave empty for an ordinary task that follows the permission level above.</small></label>}
        {(form.permissionMode||'read-only')!=='read-only'&&<p>Runs happen while you may be away. They never get more than your global permission level, and runs started by a folder trigger stay read only.</p>}
        <label>Send result to<select aria-label="Task delivery" value={form.delivery} disabled={!!form.conversationId} onChange={e=>patch({delivery:e.target.value,recipient:''})}><option value="desktop">Exomina only</option>{['telegram','discord'].filter(c=>messaging[c]?.enabled).map(c=><option value={c} key={c}>{c==='telegram'?'Telegram':'Discord'} and Exomina</option>)}</select></label>
        {form.delivery!=='desktop' && <label>Paired recipient<select aria-label="Task recipient" required value={form.recipient} onChange={e=>patch({recipient:e.target.value})}><option value="">Choose a paired chat</option>{(messaging[form.delivery]?.recipients||[]).map(r=><option key={r.chatKey} value={r.chatKey}>{r.name}</option>)}</select></label>}
      </div>}
      <div className="workbench-actions"><button type="button" className="secondary-button" disabled={busy} onClick={()=>{replaceForm(null);setNotice('');setError('');}}>Cancel</button><button className="primary-button" disabled={busy}>{busy?'Saving…':'Save'}</button></div>
    </form>}
    <div className="workbench-cards" ref={cards}>
      {tab==='projects' && projects.map(p=><section className="workbench-card" key={p.id}><div className="workbench-card-title"><h2>{p.name}</h2><button className="icon-button" aria-label={`Edit ${p.name}`} onClick={()=>edit(p)}><Pencil size={15}/></button><button className="icon-button" aria-label={`Remove project ${p.name}`} disabled={busy} onClick={()=>action(()=>api.invoke('workbench.remove',{kind:'projects',id:p.id}))}><Trash2 size={15}/></button></div><p>{p.instructions||'Add instructions to guide every chat in this project.'}</p><small className="path-text">{p.folder||'Uses your default workspace'}</small>{(p.allowedProviders?.length||p.blockedProviders?.length)?<small>{p.allowedProviders?.length?`Allowed AIs: ${p.allowedProviders.map(id=>catalog.find(c=>c.id===id)?.name||id).join(', ')}`:''}{p.allowedProviders?.length&&p.blockedProviders?.length?' · ':''}{p.blockedProviders?.length?`Blocked AIs: ${p.blockedProviders.map(id=>catalog.find(c=>c.id===id)?.name||id).join(', ')}`:''}</small>:null}<div className="workbench-actions"><button className="secondary-button" disabled={busy} onClick={()=>action(()=>api.invoke('projects.folder',{id:p.id}))}><FolderOpen size={14}/>Choose folder</button><button className="secondary-button" disabled={busy||!p.folder} onClick={()=>action(()=>api.invoke('projects.files',{id:p.id}))}>Add shared files</button><button className="primary-button" onClick={()=>onNew(p.id)}><Plus size={14}/>New project chat</button></div>{p.files?.map(f=><div className="workbench-file" key={f}><span>{f}</span><button aria-label={`Remove shared file ${f}`} className="icon-button" onClick={()=>action(()=>api.invoke('projects.removeFile',{id:p.id,file:f}))}><XIcon/></button></div>)}
        <ProjectSchedules tasks={tasksByProject.get(p.id)} onOpen={id => chooseTab('tasks', id)}/>
        <div className="project-chats">{conversations.filter(c=>c.projectId===p.id&&!c.archived).map(c=><button key={c.id} onClick={()=>onOpen(c)}>{c.title}<ArrowRight size={13}/></button>)}</div></section>)}
      {tab==='prompts' && prompts.map(p=><section className="workbench-card" key={p.id}><div className="workbench-card-title"><h2>{p.name}</h2><code>/{p.shortcut}</code><button className="icon-button" aria-label={`Edit ${p.name}`} onClick={()=>edit(p)}><Pencil size={15}/></button><button className="icon-button" aria-label={`Remove prompt ${p.name}`} disabled={busy} onClick={()=>action(()=>api.invoke('workbench.remove',{kind:'prompts',id:p.id}))}><Trash2 size={15}/></button></div><p>{p.text}</p><button className="secondary-button" onClick={()=>onPrompt(p.text)}>Use this prompt<ArrowRight size={14}/></button></section>)}
      {tab==='tasks' && tasks.map(t=><section className="workbench-card" key={t.id}>
        <div className="workbench-card-title"><h2 tabIndex={-1} data-schedule-heading={t.id}>{t.name}</h2><span className="tag">{t.projectMissing?'Blocked: project missing':t.enabled?'Active':'Paused'}</span><button className="icon-button" aria-label={`Edit ${t.name}`} disabled={busy||taskBlocked(t.id)} onClick={()=>edit(t)}><Pencil size={15}/></button></div>
        <p>{t.prompt}</p><small>{scheduleCadence(t)} · {t.timezone} · {catalog.find(p=>p.id===t.provider)?.name||t.provider}</small>
        <small>Project: {projects.find(p=>p.id===t.projectId)?.name||(t.projectId?'Missing project':'No project')} · {({'read-only':'Read only',ask:'Ask before acting','auto-edit':'Auto-accept edits',full:'Full access'})[t.permissionMode||'read-only']}{scheduleCardModelText(t, providerModels)}{t.catchUp?' · Catches up missed runs':''}{t.watch?' · Watch: reports only finds':''}{t.watchSites?.length?' · Reads only '+t.watchSites.join(', '):''}{t.conversationId?' · Runs in '+(conversations.find(c=>c.id===t.conversationId)?.title||'a missing chat'):''}{t.fallbackProvider?' · Falls back to '+(catalog.find(p=>p.id===t.fallbackProvider)?.name||t.fallbackProvider)+' when out of usage':''}</small>
        {t.projectMissing&&<p role="status">The assigned project no longer exists. Edit this task to choose another project or No project.{taskBlocked(t.id)?' Review its unfinished workflow or recovered history first.':''} {t.enabled?'Saved schedule setting: enabled.':'Saved schedule setting: paused.'}</p>}
        {t.enabled && !t.projectMissing && <small>Next: {new Date(t.nextRun).toLocaleString()}</small>}
        {t.last && <div className="task-result" role="status">{reportDestinations?.has(t.id) && <span>Latest run</span>}<strong>{t.last.status}</strong>{t.last.error&&<span>{t.last.error}</span>}{t.last.deliveryError&&<span>Delivery: {t.last.deliveryError}. Inspect the workflow before continuing.</span>}{t.last.conversationId&&conversations.some(c=>c.id===t.last.conversationId)&&<button className="text-button" onClick={()=>onOpen(conversations.find(c=>c.id===t.last.conversationId))}>Open result<ArrowRight size={13}/></button>}{t.last.workflowId&&<button className="text-button" onClick={()=>chooseTab('workflows')}>Inspect workflow<ArrowRight size={13}/></button>}</div>}
        {reportDestinations?.has(t.id) && <WatchReportDestination destination={reportDestinations.get(t.id)} onOpen={onOpen}/>}
        {t.recoveryRequired&&<form className="workflow-reconciliation" onSubmit={event=>{event.preventDefault();action(async()=>{await api.invoke('workflows.reviewRecovery',{taskId:t.id,evidence:(recoveryEvidence[t.id]||'').trim()});setRecoveryEvidence(previous=>({...previous,[t.id]:''}));});}}><p role="alert">{t.frequency==='interval'?'Recovered history may omit earlier loop runs. Check the request history and run limit before resuming.':'Recovered history may omit earlier deliveries. Check this destination before running again.'}</p><small>Destination: {t.delivery} · {t.recipient||'Exomina only'}</small><label>What did you check?<textarea aria-label={`Recovery review evidence for ${t.name}`} value={recoveryEvidence[t.id]||''} required minLength={8} maxLength={2000} rows={3} placeholder={t.frequency==='interval'?'Record the request count, history and any destination you checked.':'Record the destination and earlier deliveries you checked.'} onChange={event=>setRecoveryEvidence(previous=>({...previous,[t.id]:event.target.value}))}/></label><small>Use at least 8 characters. Reviewing keeps the schedule paused. You can choose Run now or Resume afterward.</small><div className="workbench-actions"><button className="secondary-button" disabled={busy||(recoveryEvidence[t.id]||'').trim().length<8}>Record recovery review</button></div></form>}
        {!t.recoveryRequired&&taskBlocked(t.id)&&<small>Resolve or cancel the unfinished workflow before starting another run.</small>}
        <div className="workbench-actions"><button className="secondary-button" disabled={busy||t.projectMissing||t.last?.status==='running'||taskBlocked(t.id)} onClick={()=>action(()=>api.invoke('schedules.run',{id:t.id}))}><Play size={14}/>Run now</button><button className="secondary-button" disabled={busy||t.recoveryRequired||t.projectMissing&&!t.enabled} onClick={()=>action(()=>api.invoke('schedules.toggle',{id:t.id,enabled:!t.enabled}))}>{t.enabled?<Pause size={14}/>:<Play size={14}/>} {t.enabled?'Pause':'Resume'}</button><button className="icon-button" aria-label={`Remove task ${t.name}`} disabled={busy||t.last?.status==='running'||taskBlocked(t.id)} onClick={()=>action(()=>api.invoke('workbench.remove',{kind:'schedules',id:t.id}))}><Trash2 size={15}/></button></div>
      </section>)}
    </div>
    {tab==='tasks'&&removed.length>0&&<section className="workbench-removed" aria-label="Recently removed"><h2>Recently removed</h2><div className="workbench-cards">{removed.map(item=><section className="workbench-card" key={item.kind+item.id}>
      <div className="workbench-card-title"><h2>{item.name}</h2><span className="tag">{item.kind==='triggers'?'Folder trigger':'Scheduled task'}</span></div>
      <small>Removed {new Date(item.archivedAt).toLocaleString()}, kept until {new Date(item.expiresAt).toLocaleString()}</small>
      <div className="workbench-actions"><button className="secondary-button" aria-label={`Restore ${item.name}`} disabled={busy} onClick={()=>restoreRemoved(item)}>Restore</button><button className="danger-button" aria-label={`Delete ${item.name} permanently`} disabled={busy} onClick={()=>forgetRemoved(item)}>Delete permanently</button></div>
    </section>)}</div></section>}
    {!items.length&&!form&&<div className="workbench-empty"><FolderOpen size={28} strokeWidth={1.3}/><h2>{tab==='projects'?'Give your next project a home':tab==='prompts'?'Keep your best prompts close':'Put recurring work on a schedule'}</h2><p>{tab==='projects'?'Keep its chats, files and instructions together.':tab==='prompts'?'Save the instructions you use again and again.':'Daily briefings, weekly summaries or a one-time task.'}</p></div>}
    </>}
  </div>;
}
const workflowLabel = run => {
  const delivery=run.delivery?.status;
  if(delivery==='unknown')return 'Delivery outcome unknown';
  if(delivery==='sending')return 'Sending';
  if(delivery==='confirmed')return 'Delivery confirmed by you';
  if(delivery==='sent')return 'Connector acknowledged delivery';
  if(delivery==='blocked')return 'Delivery blocked';
  if(delivery==='cancelled'||run.status==='cancelled')return 'Cancelled';
  if(run.status==='ready')return 'Ready for review';
  if(run.status==='complete')return 'Complete';
  if(run.status==='interrupted')return 'Generation interrupted';
  if(run.status==='failed')return 'Generation failed';
  return 'Generating';
};
function WorkflowRuns({runs,busy,action,onOpen,conversations}) {
  return <div className="workflow-runs">
    <div className="workbench-intro"><p>Inspect saved reports and delivery history. Resuming uses the saved report and asks for approval of the exact destination and content. Saved reports and history remain here if you delete their result chat.</p></div>
    {!runs.length?<div className="workbench-empty"><FolderOpen size={28}/><h2>No workflow runs yet</h2><p>Run a scheduled task to create its report and recovery record.</p></div>:<div className="workbench-cards">{[...runs].reverse().map(run=><WorkflowRun key={run.id} run={run} busy={busy} action={action} onOpen={onOpen} conversations={conversations}/>)}</div>}
  </div>;
}
function WorkflowRun({run,busy,action,onOpen,conversations}) {
  const [evidence,setEvidence]=useState('');
  const delivery=run.delivery||{},unknown=delivery.status==='unknown';
  const canResume=run.status==='ready'&&['pending','blocked'].includes(delivery.status);
  const canCancel=!['unknown','sending'].includes(delivery.status)&&(run.status==='interrupted'||canResume);
  const resolve=resolution=>action(async()=>{await api.invoke('workflows.resolve',{id:run.id,resolution,evidence:evidence.trim()});setEvidence('');});
  return <section className="workbench-card workflow-run" aria-label={`Workflow ${run.name}`}>
    <div className="workbench-card-title"><h2>{run.name}</h2><span className="tag" role="status">{workflowLabel(run)}</span></div>
    <small>Started: {run.startedAt?new Date(run.startedAt).toLocaleString():'Unknown'}{run.finishedAt?` · Finished: ${new Date(run.finishedAt).toLocaleString()}`:''}</small>
    <small>Destination: {delivery.channel==='desktop'?'Exomina only':`${delivery.channel||'Unknown'} · ${delivery.recipient||'No recipient recorded'}`}</small>
    {run.error&&<p className="inline-error" role="alert">{run.error}</p>}
    {delivery.error&&<p className="inline-error" role="alert">{delivery.error}</p>}
    <DeliveryReceipts delivery={delivery}/>
    {run.artifact&&<details className="workflow-artifact"><summary>Saved report · {Number(run.artifact.bytes||0).toLocaleString()} bytes</summary><pre>{run.artifact.text}</pre><small>SHA-256: <code>{run.artifact.sha256}</code></small><small>The hash checks saved content integrity. Review the report for accuracy before delivery.</small></details>}
    {unknown&&<div className="workflow-reconciliation"><p>The connector may have sent this report before the interruption. Inspect the destination before continuing. Exomina will not send it again while the outcome is unknown.</p><label>What did you check?<textarea aria-label={`Reconciliation evidence for ${run.name}`} value={evidence} minLength={8} maxLength={2000} rows={3} placeholder="Record a message reference or how you established the delivery result." onChange={event=>setEvidence(event.target.value)}/></label><small>This records your assessment separately from a connector receipt. Use at least 8 characters. Confirming it was not sent only enables a new, explicitly approved delivery. A new delivery sends the whole report, so any earlier messages left at the destination could be duplicated. Check every recorded part before choosing.</small><div className="workbench-actions"><button className="secondary-button" disabled={busy||evidence.trim().length<8} onClick={()=>resolve('delivered')}>I confirmed it was delivered</button><button className="secondary-button" disabled={busy||evidence.trim().length<8} onClick={()=>resolve('not_sent')}>I confirmed it was not sent</button></div></div>}
    {delivery.status==='confirmed'&&<small>Human confirmation: {delivery.receipt?.evidence||delivery.receipt?.reference||'Recorded in history'}</small>}
    {run.status==='interrupted'&&<p>Open the original result chat before deciding whether to start again. Generation is never automatically replayed.</p>}
    <div className="workbench-actions">
      {run.conversationId&&(conversations.some(chat=>chat.id===run.conversationId)?<button className="secondary-button" onClick={()=>onOpen(conversations.find(chat=>chat.id===run.conversationId))}>Open result<ArrowRight size={13}/></button>:<small>Result chat is no longer in the library</small>)}
      {canResume&&<button className="primary-button" disabled={busy} onClick={()=>action(()=>api.invoke('workflows.resume',{id:run.id}))}>Review and send saved report</button>}
      {canCancel&&<button className="secondary-button" disabled={busy} onClick={()=>action(()=>api.invoke('workflows.cancel',{id:run.id}))}>Cancel workflow</button>}
    </div>
    <details className="workflow-history"><summary>Run history</summary><ol>{(run.events||[]).map((event,index)=><li key={index}><time dateTime={event.at}>{event.at?new Date(event.at).toLocaleString():'Time unavailable'}</time><span>{event.type}</span>{event.detail&&<span>{typeof event.detail==='string'?event.detail:JSON.stringify(event.detail)}</span>}</li>)}</ol></details>
  </section>;
}
function DeliveryReceipts({delivery}) {
  if(delivery.channel==='desktop')return null;
  const attempts=Array.isArray(delivery.attempts)?delivery.attempts:[];
  if(!attempts.length)return ['sent','unknown','sending','confirmed'].includes(delivery.status)?<small>Per-message receipts were not recorded for this earlier run.</small>:null;
  const current=attempts.find(attempt=>attempt.id===delivery.attemptId)||attempts.at(-1);
  const count=attempt=>{
    const parts=Array.isArray(attempt.parts)?attempt.parts:[],acknowledged=parts.filter(part=>part.status==='acknowledged').length;
    const total=Math.max(parts.length,...parts.map(part=>Number.isSafeInteger(part.total)?part.total:0));
    return {parts,total,acknowledged,pending:parts.length-acknowledged,remaining:Math.max(0,total-parts.length)};
  };
  const latest=count(current);
  return <div className="workflow-delivery-receipts" aria-label="Delivery message receipts">
    <small role="status">{latest.acknowledged} of {latest.total||'unknown number of'} messages acknowledged by {current.channel||delivery.channel} in the latest attempt{latest.pending?` · ${latest.pending} ${delivery.status==='sending'?'awaiting acknowledgement':'with outcome unknown'}`:''}{latest.remaining?` · ${latest.remaining} not dispatched`:''}.</small>
    <small>A provider acknowledgement records acceptance of a message. It does not establish that the recipient read it.</small>
    <details className="workflow-history"><summary>Delivery attempts ({attempts.length})</summary>
      {[...attempts].reverse().map((attempt,reverseIndex)=>{
        const progress=count(attempt),number=attempts.length-reverseIndex;
        return <section key={attempt.id||number} aria-label={`Delivery attempt ${number}`}>
          <h3>Attempt {number}{attempt.id===current.id?' · latest':''}</h3>
          <small>{attempt.startedAt?new Date(attempt.startedAt).toLocaleString():'Time unavailable'} · {attempt.channel||delivery.channel} · {progress.acknowledged} of {progress.total||'unknown number of'} messages acknowledged</small>
          {attempt.contract?.automaticReplay===false&&<small>Automatic replay is disabled. An uncertain result requires destination review.</small>}
          {!progress.parts.length?<small>No message dispatch was recorded.</small>:<ol>{progress.parts.map((part,index)=><li key={part.index??index}>
            <strong>Message {(Number.isSafeInteger(part.index)?part.index:index)+1} of {part.total||progress.total||'?'} · {part.status==='acknowledged'?'Provider acknowledged':'Outcome unknown until acknowledged'}</strong>
            {part.messageId&&<small>Provider message ID: <code>{part.messageId}</code></small>}
            <small>{Number(part.bytes||0).toLocaleString()} bytes · SHA-256: <code>{part.sha256||'Not recorded'}</code></small>
            {part.at&&<small><time dateTime={part.at}>{new Date(part.at).toLocaleString()}</time></small>}
          </li>)}</ol>}
        </section>;
      })}
    </details>
  </div>;
}
function XIcon(){return <span aria-hidden="true">×</span>;}
export function PromptSuggestions({ draft, prompts = [], onPick, commands=false }) {
  if (!/^\/[\w-]*$/.test(draft.trim())) return null;
  const query=draft.trim().slice(1).toLowerCase(), matches=prompts.filter(p=>p.shortcut.startsWith(query));
  const builtins=commands?composerCommandMatches(draft,prompts):[];
  return <div className="prompt-suggestions" aria-label="Saved prompt and command suggestions">{matches.slice(0,8).map(p=><button key={p.id} type="button" onClick={()=>onPick(p.text)}><code>/{p.shortcut}</code><span>{p.name}</span></button>)}{builtins.map(command=><button key={command.name} type="button" onClick={()=>onPick('/'+command.name)}><code>{command.usage}</code><span>{command.description}</span></button>)}{!matches.length&&!builtins.length&&<p>No saved prompt matches. Add one in Library → Saved prompts.</p>}</div>;
}
