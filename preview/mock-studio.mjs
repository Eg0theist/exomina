// Design preview only: a synthetic window.studio so the real renderer can be
// developed in a browser without the vault, accounts or any private data.
import { PROVIDER_CATALOG } from '../desktop/provider-catalog.mjs';
import { normalizeAppearance } from '../desktop/themes.mjs';
import {appendVoiceTranscript} from '../desktop/voice-transcript.mjs';
import {RealtimeTranscriptCollector,sanitizeRealtimeTranscriptEvent} from '../desktop/realtime-transcript.mjs';
import {patchVoice} from '../desktop/voice-settings.mjs';
import {normalizeTaskGuide} from '../desktop/task-guide.mjs';
import {libraryConversations,conversationSummary} from '../desktop/library-view.mjs';
import {searchChats} from '../desktop/chat-search.mjs';
import {researchWorkSnapshot,workSnapshot} from '../desktop/work-stream.mjs';
import {changeSoulFromSettings} from '../desktop/soul-service.mjs';

const library={projects:[],prompts:[],schedules:[]};
const codexCloudPreview={connected:true,plan:'pro',experimental:true,environments:[],submissions:[]};
const listeners = new Set();
window.__exominaPreviewCalls = [];
const uploadAssets = new Map(), uploads = new Map();
const browserPages = new Map(); let browserSelected = null;
const browserState = id => ({conversationId:id,url:'about:blank',title:'Browser',loading:false,canGoBack:false,canGoForward:false,...(browserPages.get(id)||{})});
const emit = event => setTimeout(() => {if(event.type==='voice.realtime.event'&&appendVoiceTranscript(state.conversations.find(chat=>chat.id===event.conversationId),event))listeners.forEach(listener=>listener({type:'state.changed'}));listeners.forEach(listener => listener(event));}, 0);
window.__exominaPreviewEmit = emit;
const now = Date.now();
const iso = offset => new Date(now - offset).toISOString();
const PERMISSION_MODES = [
  { id: 'read-only', label: 'Read only', short: 'Read only', description: 'Agents can read and research. Edits, commands, browser and desktop actions are blocked without asking.' },
  { id: 'ask', label: 'Ask before acting', short: 'Ask', description: 'Reads in your workspace run freely. Every edit, command, browser or desktop action asks first.' },
  { id: 'auto-edit', label: 'Auto-accept edits', short: 'Auto-edit', description: 'File edits in your workspace are applied without asking. Commands, network, browser and desktop actions still ask.' },
  { id: 'full', label: 'Full access', short: 'Full access', description: 'Everything runs without asking, including commands with your Windows account permissions. Deny rules still apply.' },
];
const state = {
  settings: { provider: 'claude', model: 'opus', effort: 'high', closeToTray: true, memoryEnabled: true, memoryCapture: 'automatic', desktopEnabled: false, browserEnabled: true, cuaDriverPath: 'C:\\Program Files\\Exomina\\App\\resources\\app.asar.unpacked\\vendor\\cua-driver\\cua-driver.exe', workspace: 'C:\\Projects\\Example', externalMcpServers: [], permissionMode: 'ask', permissionRules: [{ id: 'r1', effect: 'allow', tool: 'claude.Bash', match: 'npm test', createdAt: iso(86400000) }, { id: 'r2', effect: 'deny', tool: 'workspace_shell', match: 'Remove-Item', createdAt: iso(3600000) }], spellcheck: { enabled: true, languages: ['en-US', 'de-DE'] }, autoTitle: true },
  connections: [
    { id: 'codex', connected: true, checking: false, detail: 'ChatGPT Plus connected.' },
    { id: 'claude', connected: true, checking: false, detail: 'Claude subscription connected.' },
    { id: 'antigravity', connected: false, checking: false, detail: 'Sign in through Antigravity CLI.' },
    { id: 'grok', connected: false, checking: false },
    { id: 'muse-code', connected: false, checking: false },
    { id: 'openai-api', configured: true, connected: true, hasKey: true, model: 'gpt-5.1', detail: 'Configured locally. No live model request has been tested.' },
    { id: 'anthropic-api', configured: false, connected: false, hasKey: false },
  ],
  providerModels: {
    claude: [{ id: 'default', label: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id, label: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) })), speeds: [{ id: 'fast', label: 'Fast', paid: true, description: 'Synthetic extra-cost speed.' }], isDefault: true }, { id: 'opus', label: 'Opus', description: 'Best for everyday, complex tasks', efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id, label: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) })) }, { id: 'sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) })) }, { id: 'haiku', label: 'Haiku', efforts: [] }],
    codex: [{ id: 'gpt-6', label: 'GPT-6', isDefault: true, defaultEffort: 'medium', efforts: ['minimal', 'low', 'medium', 'high'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) })) }, { id: 'gpt-6-mini', label: 'GPT-6 mini', efforts: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }] }],
  },
  conversations: [
    { id: 'c1', title: 'Exomina UI and permissions overhaul', titleSource: 'model', pinned: true, provider: 'claude', updatedAt: iso(120000), messages: [
      { id: 'm1', role: 'user', content: 'Can you review the permission flow in desktop/main.mjs and suggest how to support per-chat grants?' },
      { id: 'm2', role: 'assistant', provider: 'claude', content: '## Current flow\n\nEvery host tool calls `approve()` in **main.mjs**, which emits an `approval` event and waits up to five minutes.\n\n### What I would change\n\n1. Classify each request by *kind* (read, write, execute, network).\n2. Evaluate a global level plus rules before prompting.\n3. Offer **Allow for this chat** and **Always allow** in the dialog.\n\n```js\nconst verdict = policy.evaluate(action, conversationId);\nif (verdict.decision !== \'ask\') return verdict.decision === \'allow\';\n```\n\n> Deny rules should always win, even in Full access.\n\n| Level | Edits | Commands |\n| --- | --- | --- |\n| Ask | Ask | Ask |\n| Auto-edit | Allow | Ask |\n| Full | Allow | Allow |\n\nSee the [Electron docs](https://www.electronjs.org/docs/latest/api/session) for spellchecker APIs.' },
    ] },
    { id: 'c2', title: 'Japan trip itinerary', titleSource: 'model', provider: 'codex', updatedAt: iso(7200000), messages: [{ role: 'user', content: 'Plan a 10 day trip through Japan in spring.' }, { role: 'assistant', provider: 'codex', content: 'Here is a balanced route:\n\n- **Days 1–3:** Tokyo\n- **Days 4–5:** Hakone\n- **Days 6–8:** Kyoto\n- **Days 9–10:** Osaka', nextPrompt: 'Add a rough budget per day' }] },
    { id: 'c3', title: 'Is this working and do you know in which environment you are', provider: 'claude', updatedAt: iso(86400000 * 2), messages: [{ role: 'user', content: 'Is this working and do you know in which environment you are' }, { role: 'assistant', provider: 'claude', content: 'Yes, I am running inside Exomina on Windows.' }] },
    { id: 'c4', title: 'Steuererklärung 2025 Unterlagen', titleSource: 'model', provider: 'claude', updatedAt: iso(86400000 * 6), messages: [{ role: 'user', content: 'Welche Unterlagen brauche ich?' }, { role: 'assistant', provider: 'claude', content: 'Du brauchst vor allem Lohnsteuerbescheinigung, Belege und Kontoauszüge.' }] },
  ],
  memories: [{ id: 'n1', text: 'Prefers concise answers with code examples.', createdAt: iso(86400000), reviewed: true }, { id: 'n2', text: 'Exomina is installed in C:\\Program Files\\Exomina.', createdAt: iso(3600000), reviewed: false }],
};
window.__exominaPreviewReplaceChat=chat=>{state.conversations=state.conversations.map(c=>c.id===chat.id?chat:c);emit({type:'state.changed'});};
window.__exominaPreviewSetChats=chats=>{state.conversations=structuredClone(chats);emit({type:'state.changed'});};
window.__exominaPreviewSetMemories=notes=>{state.memories=structuredClone(notes);emit({type:'state.changed'});};
window.__exominaPreviewSetConnections=connections=>{state.connections=structuredClone(connections);emit({type:'state.changed'});};
const spellcheck = () => ({ ...state.settings.spellcheck, active: state.settings.spellcheck.enabled ? state.settings.spellcheck.languages : [], available: ['de-DE', 'en-AU', 'en-CA', 'en-GB', 'en-US', 'es', 'fr', 'it', 'nl', 'pl', 'pt-BR', 'sv'] });
const titlesPending = new Set();

const MOCK_USAGE = { claude: { provider: 'claude', status: 'allowed_warning', windows: [{ id: 'five_hour', label: '5-hour session', usedPercent: 92, resetsAt: new Date(Date.now() + 5400000).toISOString() }, { id: 'seven_day', label: 'Weekly', usedPercent: 41, resetsAt: new Date(Date.now() + 3 * 86400000).toISOString() }], updatedAt: new Date().toISOString() }, codex: { provider: 'codex', plan: 'plus', ordinaryUsageAllowed: true, resetCredits: { availableCount: 2, detailsPartial: false, credits: [{ id: 'fixture-bonus', status: 'available', resetType: 'codexRateLimits', usable: true, expiryKnown: true, unavailableReason: null, title: 'Bonus reset', description: null, grantedAt: new Date(Date.now() - 86400000).toISOString(), expiresAt: new Date(Date.now() + 2 * 86400000).toISOString() }, { id: 'fixture-nonexpiring', status: 'available', resetType: 'codexRateLimits', usable: true, expiryKnown: true, unavailableReason: null, title: 'Permanent reset', description: null, grantedAt: new Date(Date.now() - 86400000).toISOString(), expiresAt: null }] }, windows: [{ id: 'primary', label: '5-hour session', usedPercent: 18, resetsAt: new Date(Date.now() + 9000000).toISOString() }, { id: 'secondary', label: 'Weekly', usedPercent: 63, resetsAt: new Date(Date.now() + 4 * 86400000).toISOString() }], updatedAt: new Date().toISOString() } };
let previewUsageResetPending = false;
window.__exominaPreviewUsage = () => structuredClone(MOCK_USAGE);
window.__exominaPreviewSetUsage = (value, options = {}) => {
  for (const key of Object.keys(MOCK_USAGE)) delete MOCK_USAGE[key];
  Object.assign(MOCK_USAGE, structuredClone(value));
  if ('resetPending' in options) previewUsageResetPending = options.resetPending === true;
  emit({ type: 'usage', usage: structuredClone(MOCK_USAGE) }); emit({ type: 'state.changed' });
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const running = new Map(), queues = new Map();
window.__exominaPreviewSetRun=(id,startedAt)=>startedAt?running.set(id,startedAt):running.delete(id);
window.__exominaWindowQa?.onEvent(event => emit(event));
/** Synthetic run in the real event protocol: start, thinking, narration, tool steps, answer. */
async function stream(id, text, approval, userText) {
  const chat = state.conversations.find(item => item.id === id);
  const message = chat.messages[chat.messages.length - 1];
  const stamp = () => new Date().toISOString();
  message.id ??= crypto.randomUUID(); message.startedAt = stamp(); message.activity = []; running.set(id, message.startedAt);
  emit({ type: 'chat.started', conversationId: id, messageId: message.id, provider: chat.provider, startedAt: message.startedAt, text: userText });
  const step = (value, append) => { const index = message.activity.findIndex(item => item.id === value.id); const next = { ...(message.activity[index] || {}), ...value, ...(append ? { text: ((message.activity[index] || {}).text || '') + append } : {}) }; if (index >= 0) message.activity[index] = next; else message.activity.push(next); emit({ type: 'chat.activity', conversationId: id, step: value, ...(append ? { append } : {}) }); };
  await wait(150);
  step({ id: 'th1', kind: 'thinking', text: '', status: 'running', startedAt: stamp() });
  for (const part of ['The user wants the build checked. ', 'I should look at the scripts in package.json first, ', 'then run the production build and read its warnings.']) { await wait(260); step({ id: 'th1', kind: 'thinking', status: 'running' }, part); }
  await wait(200); step({ id: 'th1', kind: 'thinking', status: 'done', endedAt: stamp() });
  for (const word of 'Let me check how the build is set up first.'.split(/(?<= )/)) { await wait(20); emit({ type: 'chat.delta', conversationId: id, text: word }); }
  const note = { id: 'n1', kind: 'note', text: 'Let me check how the build is set up first.', status: 'done', startedAt: stamp(), endedAt: stamp() };
  message.activity.push(note); emit({ type: 'chat.segment', conversationId: id, step: note });
  step({ id: 't1', kind: 'tool', name: 'Read', category: 'read', title: 'Reading a file', doneTitle: 'Read a file', target: 'package.json', input: '{\n  "file_path": "package.json"\n}', status: 'running', startedAt: stamp() });
  await wait(400); step({ id: 't1', kind: 'tool', status: 'done', endedAt: stamp(), output: '"build": "vite build"' });
  step({ id: 't2', kind: 'tool', name: 'Bash', category: 'execute', title: 'Running a command', doneTitle: 'Ran a command', target: 'npm run build -- --mode production', input: '{\n  "command": "npm run build -- --mode production",\n  "description": "Build the app for production"\n}', status: 'running', startedAt: stamp() });
  if (approval) {
    emit({ type: 'approval', id: 'a' + Date.now(), conversationId: id, title: 'Allow Claude to use Bash?', detail: '{\n  "command": "npm run build -- --mode production",\n  "description": "Build the app for production"\n}', kind: 'execute', tool: 'claude.Bash', target: 'npm run build -- --mode production', suggestion: { tool: 'claude.Bash', match: 'npm run', label: 'npm run commands' }, mode: state.settings.permissionMode,
      explain: { headline: 'Claude wants to run a command on your computer', action: 'Running a command', target: 'npm run build -- --mode production', reason: 'Build the app for production', why: 'Commands run with your Windows account’s rights. They can change or delete files, install software or reach the internet. Allow it if it matches what you asked for.', risk: 'high', riskLabel: 'Can change your computer' } });
    await new Promise(resolve => { pendingApproval = resolve; });
    step({ id: 't2', kind: 'tool', permission: 'You allowed this.' });
  }
  await wait(900); step({ id: 't2', kind: 'tool', status: 'done', endedAt: stamp(), output: 'vite v8.3.2 building for production...\n✓ 1609 modules transformed.\n✓ built in 2.41s' });
  for (const word of text.split(/(?<= )/)) { await wait(18); emit({ type: 'chat.delta', conversationId: id, text: word }); }
  for (const item of message.followups || []) if (item.taskStatus === 'pending') {
    item.taskStatus='working';item.activityId='followup:'+item.id;
    step({id:item.activityId,kind:'followup',followupId:item.id,status:'running',startedAt:stamp()});
    emit({type:'chat.followup',conversationId:id,messageId:message.id,followup:structuredClone(item)});
    await wait(180);
    item.taskStatus='handled';item.summary='The follow-up was included in the synthetic task result.';
    step({id:item.activityId,kind:'followup',followupId:item.id,status:'done',endedAt:stamp()});
    emit({type:'chat.followup',conversationId:id,messageId:message.id,followup:structuredClone(item)});
  }
  message.content = text; message.finishedAt = stamp(); running.delete(id);
  emit({ type: 'chat.complete', conversationId: id });
  const next = queues.get(id)?.shift();
  if (next) { emit({ type: 'chat.queue', conversationId: id, queue: queues.get(id), sent: next.id }); chat.messages.push({ role: 'user', content: next.text }, { role: 'assistant', provider: chat.provider, content: '' }); stream(id, 'Done: the warning is only about bundle size, nothing is broken.', false, next.text); }
  if (chat.titleSource === 'pending') {
    titlesPending.add(id); emit({ type: 'chat.title.pending', conversationId: id });
    setTimeout(() => { chat.title = 'Build pipeline check'; chat.titleSource = 'model'; titlesPending.delete(id); emit({ type: 'chat.title.done', conversationId: id }); emit({ type: 'state.changed' }); }, 1600);
  }
}
let pendingApproval = null;
if (new URLSearchParams(location.search).has('usage-pending')) delete MOCK_USAGE.claude;

window.studio = Object.freeze({
  onEvent: callback => { listeners.add(callback); return () => listeners.delete(callback); },
  invoke: async (method, payload = {}) => {
    window.__exominaPreviewCalls.push({ method, payload });
    if (typeof window.__exominaFeatureQa === 'function') {
      const result = await window.__exominaFeatureQa(method, payload);
      if (result !== undefined) {
        return method === 'rnd.view' && payload?.scope === 'work'
          ? researchWorkSnapshot(result)
          : result;
      }
    }
    if(method.startsWith('codexCloud.')&&window.__exominaCloudQa)return window.__exominaCloudQa(method,payload);
    await new Promise(resolve => setTimeout(resolve, 40));
    switch (method) {
      case 'codexCloud.info':return structuredClone(codexCloudPreview);
      case 'codexCloud.list':return {...structuredClone(codexCloudPreview),tasks:[],cursor:null};
      case 'codexCloud.configure':codexCloudPreview.environments=codexCloudPreview.environments.filter(e=>e.id!==payload.id);if(!payload.remove)codexCloudPreview.environments.push({id:payload.id,name:payload.name});return structuredClone(codexCloudPreview);
      case 'codexCloud.submit':codexCloudPreview.submissions.push({requestId:payload.requestId,title:payload.prompt,status:'submitted'});return {status:'submitted'};
      case 'ghidra.status':return {version:'2.0.0',state:'stopped',target:null,editing:false};
      case 'window.state':return window.__exominaWindowQa ? window.__exominaWindowQa.invoke('state') : {borderless:true,nativeControls:true,platform:'win32',maximized:false,fullscreen:false,focused:true};
      case 'window.hud':return {hud:payload.mode||null};
      case 'window.action':return window.__exominaWindowQa ? window.__exominaWindowQa.invoke('action',payload) : {borderless:true,nativeControls:true,platform:'win32',maximized:payload.action==='maximize',fullscreen:false,focused:true};
      case 'security.status': return { protected: true, supported: true, needsRecovery: false, recoveryAudit: { status: 'verified', checkedAt: iso(86400000) } };
      case 'attachment.put': {
        const bytes = Uint8Array.from(atob(payload.dataBase64), char => char.charCodeAt(0)), digest = await crypto.subtle.digest('SHA-256', bytes);
        const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), kind = /^image\/(png|jpeg|webp)$/.test(payload.mimeType || '') ? 'image' : 'file';
        const attachment = { id, sha256: id, uploadId: crypto.randomUUID(), bytes: bytes.length, mimeType: kind === 'image' ? payload.mimeType : 'application/octet-stream', name: payload.name, kind, relativePath: '.exomina-attachments/' + id + '/' + payload.name };
        uploadAssets.set(id, { ...attachment, dataBase64: payload.dataBase64 }); uploads.set(attachment.uploadId, attachment); return attachment;
      }
      case 'asset.read': if(window.__exominaPreviewAssetDelay)await wait(window.__exominaPreviewAssetDelay);return uploadAssets.get(payload.id);
      case 'bootstrap': return {workbench:structuredClone(library),quickAccess:{registered:true}, permissionModes: PERMISSION_MODES, spellcheck: spellcheck(), titlesPending: [...titlesPending], security: { recoveryAudit: { status: 'verified', checkedAt: iso(86400000) } }, usage: MOCK_USAGE, usageResetPending: previewUsageResetPending, messaging: { telegram: { enabled: true, state: 'connected', name: '@example_preview_bot', paired: [{ id: '42', name: 'Alex', pairedAt: new Date().toISOString() }], provider: '', chats: 2, code: null }, discord: { enabled: false, state: 'off', paired: [] } }, activeRuns: [...running].map(([conversationId, startedAt]) => ({ conversationId, startedAt })), queues: Object.fromEntries(queues), approvals: [], sync: { enabled: false }, settings: state.settings, providers: PROVIDER_CATALOG, connections: state.connections, providerModels: state.providerModels, libraryCompact:payload.compact===true,conversations: structuredClone(libraryConversations(state.conversations,payload)), memories: state.memories, memoryReview: { unreviewedCount: 1 }, archive: { documents: 0 }, mcpStatus: [], tools: [{ name: 'workspace_shell', description: 'Run a PowerShell command from the workspace.', category: 'workspace', enabled: true }, { name: 'browser_open', description: 'Navigate the embedded browser.', category: 'browser', enabled: true }, { name: 'memory_note', description: 'Save a durable note.', category: 'memory', enabled: true }], version: '0.4.0' };
      case 'soul.models': return Object.entries(state.providerModels).filter(([provider])=>['codex','claude'].includes(provider)).flatMap(([provider,models])=>models.map(model=>({provider,model:model.id,label:model.label,available:true})));
      case 'council.models': return Object.entries(state.providerModels).filter(([provider])=>state.connections.some(c=>c.id===provider&&c.connected)).flatMap(([provider,models])=>models.map(model=>{const efforts=(model.efforts||[]).map(e=>typeof e==='string'?e:e.id);return {provider,model:model.id,label:model.label,available:true,efforts,defaultEffort:efforts.includes(model.defaultEffort)?model.defaultEffort:'',reason:'Available'};}));
      case 'conversations.council': {const chat=state.conversations.find(item=>item.id===payload.id);if(payload.on)chat.council=true;else delete chat.council;if(payload.seats===null)delete chat.councilSeats;else if(payload.seats!==undefined)chat.councilSeats=structuredClone(payload.seats);emit({type:'state.changed'});return {id:chat.id,council:chat.council===true,councilSeats:chat.councilSeats??null};}
      case 'soul.change': state.settings.personalization=changeSoulFromSettings(state.settings.personalization,payload);emit({type:'state.changed'});return structuredClone(state.settings.personalization);
      case 'settings.save': {
        const appearance = payload.appearance ? normalizeAppearance({ ...state.settings.appearance, ...payload.appearance }) : state.settings.appearance;
        const {voicePatch,...next}=payload;
        Object.assign(state.settings, next, { appearance });
        if(voicePatch!==undefined)state.settings.voice=patchVoice(state.settings.voice,voicePatch);
        if (payload.appearance && window.__exominaWindowQa) await window.__exominaWindowQa.invoke('theme',appearance);
        if (payload.spellcheck) state.settings.spellcheck = { ...state.settings.spellcheck, ...payload.spellcheck };
        emit({ type: 'state.changed' }); return state.settings;
      }
      // Synthetic voice for renderer QA. This preview never accesses a microphone.
      case 'voice.status': return { available: true, recognizers: [{ id: 'en', language: 'en-US', name: 'English' }, { id: 'de', language: 'de-DE', name: 'German' }], voices: [{ id: 'Preview voice', language: 'en-US', name: 'Preview voice' }],localDictation:{supported:true,installed:window.__exominaPreviewLocalDictation===true} };
      case 'voice.local.install':window.__exominaPreviewLocalDictation=true;return {supported:true,installed:true};
      case 'voice.local.remove':window.__exominaPreviewLocalDictation=false;return {supported:true,installed:false};
      case 'voice.local.cancel':return {cancelled:true};
      case 'voice.listen': case 'voice.speak': {
        const sessionId = crypto.randomUUID(); window.__exominaPreviewVoice = { sessionId, method,payload };
        return { sessionId, language: payload.language || 'en-US',...(payload.engine==='whisper'&&window.__qaFiniteCapture?{capture:true}:{}) };
      }
      case 'voice.local.transcribe':return {text:'Complete finite recording.'};
      case 'voice.stop': { const current = window.__exominaPreviewVoice; if (current && (!payload.sessionId || payload.sessionId === current.sessionId)) { emit({ type: 'voice.event', sessionId: current.sessionId, event: { type: 'stopped' } }); window.__exominaPreviewVoice = null; } return { stopped: true }; }
      case 'voice.realtime.voices': return {voices:['juniper','cove'],defaultVoice:'juniper'};
      case 'voice.realtime.preview.prepare': case 'voice.realtime.prepare': {if(method.includes('.preview.')&&window.__exominaVoicePreviewError)throw Error(window.__exominaVoicePreviewError);const sessionId=crypto.randomUUID();window.__exominaPreviewRealtime={sessionId,preview:method.includes('.preview.'),transcripts:new RealtimeTranscriptCollector()};return {sessionId,voices:['juniper','cove'],defaultVoice:'juniper'};}
      case 'voice.realtime.preview.start': case 'voice.realtime.start': {
        const session=window.__exominaPreviewRealtime;if(!session||session.sessionId!==payload.sessionId)throw Error('Start voice again.');
        let chat=state.conversations.find(item=>item.id===payload.conversationId);if(!session.preview&&!chat){chat={id:crypto.randomUUID(),title:'Voice conversation',titleSource:'auto',provider:'codex',messages:[],sessions:{},updatedAt:new Date().toISOString()};state.conversations.unshift(chat);}
        session.conversationId=session.preview?'':chat.id;session.voice=payload.voice;const peer=new RTCPeerConnection();session.peer=peer;
        peer.ondatachannel=event=>{session.channel=event.channel;event.channel.onmessage=message=>{session.controls??=[];const control=JSON.parse(message.data);session.controls.push(control);if('response'in control)event.channel.send(JSON.stringify({type:'error',error:{message:"Unknown parameter: 'response'."}}));};};
        peer.ontrack=event=>{
          session.receivedAudio=event.track.readyState==='live';
          if(session.preview){
            const input=session.context.createMediaStreamSource(event.streams?.[0]||new MediaStream([event.track])),analyser=session.context.createAnalyser(),gain=session.context.createGain();
            gain.gain.value=0;input.connect(analyser);analyser.connect(gain);gain.connect(session.context.destination);session.silentInputAnalyser=analyser;
            const audio=new Audio();audio.srcObject=event.streams?.[0]||new MediaStream([event.track]);session.inputAudio=audio;audio.play().catch(error=>{session.clockError=error.message;});
          }
        };
        const context=new AudioContext(),oscillator=context.createOscillator(),destination=context.createMediaStreamDestination();oscillator.frequency.value=330;oscillator.connect(destination);session.context=context;session.oscillator=oscillator;session.toneStarted=false;
        // Preview transport is silent until the client requests its one sample.
        if(!session.preview){oscillator.start();session.toneStarted=true;}
        destination.stream.getTracks().forEach(track=>peer.addTrack(track,destination.stream));session.output=destination.stream;
        await peer.setRemoteDescription({type:'offer',sdp:payload.sdp});await peer.setLocalDescription(await peer.createAnswer());
        if(peer.iceGatheringState!=='complete')await new Promise(resolve=>{const timer=setTimeout(resolve,2000);peer.onicegatheringstatechange=()=>{if(peer.iceGatheringState==='complete'){clearTimeout(timer);resolve();}};});
        emit({type:'voice.realtime.event',sessionId:session.sessionId,conversationId:session.conversationId,preview:session.preview,event:{type:'sdp',sdp:peer.localDescription.sdp}});
        return {sessionId:session.sessionId,conversationId:session.conversationId};
      }
      case 'voice.realtime.transcript': {
        const session=window.__exominaPreviewRealtime;
        if(!session||session.sessionId!==payload.sessionId||session.preview||session.stopped)return {accepted:false};
        const event=sanitizeRealtimeTranscriptEvent(payload.event);if(!event)return {accepted:false};
        for(const transcript of session.transcripts.consume(event,{source:'webrtc'}))emit({type:'voice.realtime.event',sessionId:session.sessionId,conversationId:session.conversationId,preview:false,event:transcript});
        return {accepted:true};
      }
      case 'voice.realtime.preview.trace':return {saved:true};
      case 'voice.realtime.preview.sample': {
        const session=window.__exominaPreviewRealtime;
        if(!session||session.sessionId!==payload.sessionId||!session.preview||session.stopped||session.channel?.readyState!=='open')throw Error('Start a voice preview again before requesting its sample.');
        if(window.__voiceQaHoldSample){window.__voiceQaSamplePending=true;await new Promise(resolve=>window.__voiceQaReleaseSample=resolve);if(session.stopped||session!==window.__exominaPreviewRealtime)return {requested:false};}
        if(session.sampleRequests?.length)return {requested:false};
        // Model the service's input clock: accept a sample only while silent uplink packets keep arriving.
        const deadline=Date.now()+3000;let first,last;
        while(Date.now()<deadline&&!session.stopped&&session===window.__exominaPreviewRealtime){
          const incoming=[...(await session.peer.getStats()).values()].filter(stat=>stat.type==='inbound-rtp'&&stat.kind==='audio');
          last={packets:incoming.reduce((sum,stat)=>sum+(stat.packetsReceived||0),0),bytes:incoming.reduce((sum,stat)=>sum+(stat.bytesReceived||0),0),energy:incoming.reduce((sum,stat)=>sum+(stat.totalAudioEnergy||0),0),duration:incoming.reduce((sum,stat)=>sum+(stat.totalSamplesDuration||0),0)};
          if(!first&&last.packets>0)first=last;
          if(first&&last.packets>=first.packets+5&&last.bytes>first.bytes&&last.duration>0)break;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        if(session.stopped||session!==window.__exominaPreviewRealtime)return {requested:false};
        const meanSquare=last?.duration>0?last.energy/last.duration:Infinity;
        if(!first||last.packets<first.packets+5||meanSquare>=1e-8)throw Error('Synthetic preview requires a continuous silent audio input clock.');
        session.silentClock={firstPackets:first.packets,lastPackets:last.packets,receivedBytes:last.bytes,meanSquare};
        session.sampleRequests=[{sessionId:payload.sessionId}];
        session.oscillator.start();session.toneStarted=true;
        session.audioEvents=!window.__voiceQaSuppressAudioEvents;
        if(session.audioEvents)session.channel.send(JSON.stringify({type:'output_audio_buffer.started'}));
        session.sampleTimer=setTimeout(()=>{session.oscillator.stop();if(session.audioEvents&&session.channel.readyState==='open')session.channel.send(JSON.stringify({type:'output_audio_buffer.stopped'}));},8000);
        return {requested:true};
      }
      case 'voice.realtime.stop': {const session=window.__exominaPreviewRealtime;if(session&&(!payload.sessionId||session.sessionId===payload.sessionId)){clearTimeout(session.sampleTimer);if(session.inputAudio){session.inputAudio.pause();session.inputAudio.srcObject=null;session.inputAudio.remove();}session.output?.getTracks().forEach(track=>track.stop());session.context?.close();session.peer?.close();session.channel?.close();session.stopped=true;emit({type:'voice.realtime.event',sessionId:session.sessionId,conversationId:session.conversationId,preview:session.preview,event:{type:'stopped'}});}return {stopped:true};}
      case 'conversations.search':{const results=searchChats(state.conversations.filter(chat=>chat.private!==true),{...payload,scope:'all',limit:100});return structuredClone({results:results.map(hit=>({...hit,chat:conversationSummary(hit.chat)})),truncated:results.truncated});}
      case 'conversations.get': return structuredClone(state.conversations.find(item => item.id === payload.id));
      case 'conversations.work': return workSnapshot(state.conversations.find(item=>item.id===payload.id));
      case 'conversations.rename': case 'conversations.pin': case 'conversations.archive': {
        const chat = state.conversations.find(item => item.id === payload.id);
        if (method.endsWith('rename')) { chat.title = payload.title; chat.titleSource = 'manual'; }
        if (method.endsWith('pin')) chat.pinned = payload.pinned;
        if (method.endsWith('archive')) chat.archived = payload.archived;
        emit({ type: 'state.changed' }); return structuredClone(chat);
      }
      case 'conversations.retitle': { const chat = state.conversations.find(item => item.id === payload.id); titlesPending.add(chat.id); emit({ type: 'chat.title.pending', conversationId: chat.id }); await new Promise(resolve => setTimeout(resolve, 1200)); chat.title = 'Environment check'; chat.titleSource = 'model'; titlesPending.delete(chat.id); emit({ type: 'chat.title.done', conversationId: chat.id }); emit({ type: 'state.changed' }); return structuredClone(chat); }
      case 'conversations.permission': { const chat = state.conversations.find(item => item.id === payload.id); if (payload.mode) chat.permissionMode = payload.mode; else delete chat.permissionMode; emit({ type: 'state.changed' }); return structuredClone(chat); }
      case 'conversations.personalize': { const chat = state.conversations.find(item => item.id === payload.id); if (payload.personalization) chat.personalization = payload.personalization; else delete chat.personalization; emit({ type: 'state.changed' }); return structuredClone(chat); }
      case 'permissions.resetChats': { let count = 0; for (const chat of state.conversations) if (chat.permissionMode) { delete chat.permissionMode; count++; } emit({ type: 'state.changed' }); return { count }; }
      case 'conversations.memoryStats':{const linked=state.memories.filter(note=>note.sourceChatIds?.includes(payload.id));return {linked:linked.length,deletable:linked.filter(note=>note.chatOwned&&note.sourceChatIds.length===1).length,shared:linked.filter(note=>note.sourceChatIds.length>1).length,independent:linked.filter(note=>!note.chatOwned&&note.sourceChatIds.length===1).length};}
      case 'conversations.delete':{const before=state.memories.length;if(payload.deleteMemories){state.memories=state.memories.filter(note=>!(note.chatOwned&&note.sourceChatIds?.length===1&&note.sourceChatIds[0]===payload.id)).map(note=>note.sourceChatIds?.includes(payload.id)?{...note,sourceChatIds:note.sourceChatIds.filter(id=>id!==payload.id)}:note);}state.conversations=state.conversations.filter(item=>item.id!==payload.id);emit({type:'state.changed'});return {deleted:true,deletedMemories:before-state.memories.length};}
      case 'projects.save':case 'prompts.save':case 'schedules.save':{const key=method==='projects.save'?'projects':method==='prompts.save'?'prompts':'schedules';const item={...payload,id:payload.id||'item-'+Date.now(),...(key==='schedules'?{nextRun:new Date(Date.now()+86400000).toISOString(),timezone:'Europe/Berlin'}:{})};library[key]=[...library[key].filter(p=>p.id!==item.id),item];emit({type:'state.changed'});return structuredClone(item);}
      case 'workbench.get':return structuredClone(library);
      case 'features.view':return {packages:[],previews:[],warning:null};
      case 'workbench.remove':library[payload.kind]=library[payload.kind].filter(p=>p.id!==payload.id);emit({type:'state.changed'});return library;
      case 'projects.assign':{const c=state.conversations.find(c=>c.id===payload.id);c.projectId=payload.projectId;emit({type:'state.changed'});return c;}
      case 'task.folder.choose':{if(window.__exominaPreviewFolderCancelled)return null;const item={id:'task-folder-'+Date.now(),name:'Prospect material',instructions:'',folder:'C:\\Synthetic\\Prospect',files:[]};library.projects.push(item);emit({type:'state.changed'});return structuredClone(item);}
      case 'schedules.toggle':{const t=library.schedules.find(t=>t.id===payload.id);t.enabled=payload.enabled;emit({type:'state.changed'});return {};}
      case 'conversations.discard':{running.delete(payload.id);queues.delete(payload.id);state.conversations=state.conversations.filter(c=>c.id!==payload.id);emit({type:'state.changed'});return {};}
      case 'conversations.branch':{const source=state.conversations.find(c=>c.id===payload.id);const c={...structuredClone(source),id:'branch-'+Date.now(),title:source.title+' · branch',sessions:{},messages:structuredClone(source.messages.slice(0,payload.index+(payload.text===undefined?1:0)))};state.conversations.unshift(c);emit({type:'state.changed'});return {conversation:c,text:payload.text||''};}
      case 'local.status':return {running:true,installed:true,version:'synthetic',models:[],memoryGB:32};
      case 'local.search':return [{id:'synthetic/Tiny-GGUF',downloads:100}];
      case 'local.details':return {id:payload.repo,license:'apache-2.0',files:[{name:'Tiny-Q4_K_M.gguf',size:200000000}]};
      case 'local.pull':emit({type:'local.progress',progress:{kind:'model',status:'success',done:true}});return {};
      case 'chat.send': {
        if(window.__exominaPreviewSendDelay)await wait(window.__exominaPreviewSendDelay);
        let chat = payload.conversationId && state.conversations.find(item => item.id === payload.conversationId);
        if (!chat) { chat = { id: 'c' + Date.now(), title: payload.private?'Temporary chat':'New chat', titleSource: payload.private?'manual':'pending', ...(payload.private?{private:true}:{}), provider: payload.provider, ...(payload.permissionMode ? { permissionMode: payload.permissionMode } : {}), updatedAt: new Date().toISOString(), messages: [] }; state.conversations.unshift(chat); }
        if(!payload.conversationId&&payload.taskGuide)chat.taskGuide=normalizeTaskGuide(payload.taskGuide);
        if(!payload.conversationId&&payload.projectId)chat.projectId=payload.projectId;
        if (running.has(chat.id) && payload.followupMode !== 'queue') {
          const message = chat.messages.at(-1); message.id ??= crypto.randomUUID();
          const followup = { id: crypto.randomUUID(), text: payload.text, provider: payload.provider, model: payload.model || 'auto', createdAt: new Date().toISOString(), mode: 'parallel', status: 'answering', taskStatus:'pending' };
          message.followups ??= []; message.followups.push(followup);
          emit({ type: 'chat.followup', conversationId: chat.id, messageId: message.id, followup: structuredClone(followup) });
          setTimeout(() => { if(followup.status==='failed')return;followup.status = 'answered'; followup.answer = 'The warning concerns bundle size. The original build task is still running; this answer did not stop it.'; followup.finishedAt = new Date().toISOString(); emit({ type: 'chat.followup', conversationId: chat.id, messageId: message.id, followup: structuredClone(followup) }); }, window.__exominaPreviewFollowupDelay || 500);
          return { conversationId: chat.id, followup: followup.id };
        }
        if (running.has(chat.id)) { const list = queues.get(chat.id) || []; list.push({ id: 'q' + Date.now(), text: payload.text, provider: payload.provider, queuedAt: new Date().toISOString() }); queues.set(chat.id, list); emit({ type: 'chat.queue', conversationId: chat.id, queue: list }); return { conversationId: chat.id, queued: true }; }
        chat.messages.push({ role: 'user', content: payload.text, attachments: (payload.attachments || []).map(id => uploads.get(id)) }, { role: 'assistant', provider: payload.provider, content: '' });
        stream(chat.id, 'I ran the build. **All 3 bundles compiled** in 2.4 s.\n\n```text\ndist/assets/index.js   812 kB\n```\n\nNext I would check the bundle size warning.', /build|run/i.test(payload.text), payload.text);
        return { conversationId: chat.id };
      }
      case 'approval.respond': { emit({ type: 'approval.resolved', id: payload.id }); pendingApproval?.(); pendingApproval = null; return {}; }
      case 'chat.followup.cancel':{const chat=state.conversations.find(c=>c.id===payload.conversationId),message=chat?.messages.find(m=>m.followups?.some(f=>f.id===payload.id)),followup=message?.followups.find(f=>f.id===payload.id);if(followup?.status!=='answering')return {stopped:false};followup.status='failed';followup.taskStatus='cancelled';followup.error='Stopped.';emit({type:'chat.followup',conversationId:chat.id,messageId:message.id,followup:structuredClone(followup)});return {stopped:true};}
      case 'connections.refresh': return state.connections;
      case 'github.status': return { connected: false, error: '', signInAvailable: window.__exominaPreviewGithubClient !== false, clientId: 'Ov23liqVSk9uKGOTP2hm', appUrl: 'https://github.com/settings/applications/new', signIn: window.__exominaPreviewGithubCode ? { state: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: iso(-900000), message: '' } : null };
      case 'guard.view': return { limits: { enabled: true, reply: { hour: 120, day: 600 }, background: { hour: 30, day: 150 }, tokens: { hour: 1000000, day: 5000000 } }, defaults: { enabled: true, reply: { hour: 120, day: 600 }, background: { hour: 30, day: 150 }, tokens: { hour: 1000000, day: 5000000 } }, used: { codex: { reply: { hour: 4, day: 31 } } }, tokens: { 'openai-api': { hour: 18200, day: 96400 } } };
      case 'toolUpdates.view':case 'toolUpdates.check': return {checkedAt:new Date().toISOString(),tools:[{id:'cua',name:'Computer control',installed:'0.33.4',latest:'0.33.4',live:true,reason:'Only the driver reconnects. Exomina stays open.'}],busy:false};
      case 'taskWorkspace.status': return null;
      case 'taskWorkspace.create': throw Error('Coding workspaces require the desktop app.');
      case 'mcp.refresh': return {};
      case 'usage.refresh': return MOCK_USAGE;
      case 'usage.resetCredit': {
        // Renderer-only fixture: no native redemption is reachable here.
        if (window.__exominaPreviewResetBecomesPending) { previewUsageResetPending = true; emit({ type: 'state.changed' }); }
        if (window.__exominaPreviewResetError) throw Error(window.__exominaPreviewResetError);
        return window.__exominaPreviewResetResponse || { outcome: 'cancelled' };
      }
      case 'chat.unqueue': { const list = (queues.get(payload.conversationId) || []).filter(item => item.id !== payload.id); queues.set(payload.conversationId, list); emit({ type: 'chat.queue', conversationId: payload.conversationId, queue: list }); return { queue: list }; }
      case 'computer.status': return { bundled: true, usingBundled: true, skill: { bundled: '0.33.4', installed: false, current: false } };
      case 'update.status':
      case 'update.check': return { supported: true, installed: { id: 'a', version: '0.4.0', builtAt: iso(3600000) }, available: false, autoUpdate: state.settings.autoUpdate!==false, remote:{configured:false,feedUrl:''} };
      case 'memory.search': return state.memories.filter(memory => !payload.newOnly || memory.reviewed === false);
      case 'memory.reviewAll': for(const note of state.memories)note.reviewed=true;return {unreviewedCount:0};
      case 'decision.status': return {settings:{enabled:true,makeWay:true},status:null,models:[],download:null,agent:{triggers:[],inbox:[],runsToday:0}};
      case 'browser.state': return browserState(payload.conversationId===undefined?browserSelected:payload.conversationId);
      case 'browser.show':case 'browser.select':browserSelected=payload.conversationId||null;return browserState(browserSelected);
      case 'browser.navigate':{const id=payload.conversationId===undefined?browserSelected:payload.conversationId;browserPages.set(id,{url:payload.url,title:'Synthetic preview page'});emit({type:'browser.state',...browserState(id)});return browserState(id);}
      case 'cloud.status': return { enabled: false, state: 'disconnected' };
      case 'remote.status': return { configured: false, enabled: false, phones: [], pending: [] };
      case 'spending.view':return {policy:{enabled:false,currency:'EUR',totalLimit:0,monthlyLimit:0,perPurchaseLimit:0,reviewAbove:0,allowedMerchants:[],allowedCategories:[],region:'DE',provider:'link'},trials:[],liveProviderConnected:false};
      case 'workers.list':return {workers:[],running:[],notice:'Synthetic preview; no worker connection.'};
      case 'conversations.step': return window.__exominaPreviewStep ? window.__exominaPreviewStep(payload) : null;
      default: return {};
    }
  },
});
