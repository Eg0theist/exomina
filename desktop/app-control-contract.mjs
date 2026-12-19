import {THEMES,PALETTE_ANCHORS,validateAppearance} from './themes.mjs';
import {normalizeSounds,SOUND_PRESETS,SOUND_EVENTS} from './sound-settings.mjs';
import {rndSpec,RND_DEFAULTS,rndOvernightHours} from './rnd.mjs';
import path from 'node:path';
import {validateSchedule} from './workbench.mjs';
import {APP_DESTINATIONS} from './app-destinations.mjs';
import {normalizeCouncilSeats} from './council.mjs';
import {normalizeModelPreferences,modelId,selectionKey} from './model-preferences.mjs';
import {getProvider,PROVIDER_CATALOG} from './provider-catalog.mjs';
import {rndConnectionIssue,rndProviderMode,rndStepLimited} from './rnd-provider.mjs';
import {pathsEqual} from './path-policy.mjs';

export {APP_DESTINATIONS};
const appearanceKeys=['theme','lightTheme','darkTheme','readingFont','textSize','uiScale','chatWidth','chatLayout','glow','motion','textColor','customPalette','hudShowUpdates','hudShowCot','companionEnabled','companionAvatar','companionColor','companionLabel','companionAnimate','companionExpressive'];
const paletteSchema={anyOf:[{type:'null',description:'Reset to the selected base theme.'},{type:'object',additionalProperties:false,required:['baseTheme','colors'],properties:{baseTheme:{type:'string',enum:THEMES.map(theme=>theme.id),description:'Must match appearance.theme, which cannot be system. Changing the base theme clears the previous custom palette.'},colors:{type:'object',additionalProperties:false,minProperties:1,properties:Object.fromEntries(PALETTE_ANCHORS.map(key=>[key,{type:'string',pattern:'^#[0-9a-f]{6}$'}])),description:'Override only known colour anchors; other anchors stay with the base theme. Mixed text and button contrast checks must pass, including the current textColor override. No CSS, scripts or URLs.'}}}]};
const settingBooleans=['quickAccess','closeToTray','promptSuggestions','attentionNotifications','autoTitle'];
const object=(value,label)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw Error(`Use an object for ${label}.`);return value;};
const only=(value,keys,label)=>{object(value,label);for(const key of Object.keys(value))if(!keys.includes(key))throw Error(`Unsupported ${label} field: ${key}.`);return value;};
const text=(value,max,label,{empty=false}={})=>{if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))throw Error(`Use ${empty?'up to':'1 to'} ${max} characters for ${label}.`);return value.trim();};
const identity=value=>value===undefined?undefined:text(value,100,'record ID');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const rndKeys=['name','objective','sourceFolder','provider','model','effort','allowPaidApi',...Object.keys(RND_DEFAULTS)];
const scheduleKeys=['name','prompt','frequency','time','day','onceAt','intervalMinutes','maxRuns','provider','model','effort','projectId','conversationId','permissionMode','catchUp','watch','watchSites','reportTaskId','fallbackProvider','fallbackModel','fallbackEffort','enabled'];
// An edit names only what it changes. Every setting it leaves out keeps its saved value, so a partial
// save can never quietly reset a task's permission level, watch switch, site limits or report chat.
// A changed AI drops the old model and effort. A watch can reuse its stored limit when the interval changes.
export function keptScheduleFields(previous,input){
  if(!previous)return {};
  const kept=pick(previous,scheduleKeys.filter(key=>input[key]===undefined));
  if(input.provider!==undefined&&input.provider!==previous.provider){delete kept.model;delete kept.effort;}
  if(input.model!==undefined&&(input.model||'auto')!==(previous.model||'auto'))delete kept.effort;
  if(input.fallbackProvider!==undefined&&input.fallbackProvider!==(previous.fallbackProvider||'')){delete kept.fallbackModel;delete kept.fallbackEffort;}
  const merged={...kept,...input};
  if(merged.frequency!=='interval'){delete kept.intervalMinutes;delete kept.maxRuns;}
  return kept;
}
const scheduleView=task=>task?pick({...task,effort:task.effort||'',fallbackProvider:task.fallbackProvider||'',fallbackModel:task.fallbackModel||'',fallbackEffort:task.fallbackEffort||''},['id',...scheduleKeys]):null;
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));

export const APP_CONTROL_OPERATIONS=[
  {id:'settings.patch',label:'Change appearance or notifications',description:'Apply a validated theme, custom colour palette, reading size, companion appearance, sound or simple app preference immediately. No restart.',fields:{appearance:appearanceKeys,sounds:['enabled','volume','onlyWhenAway','events'],...Object.fromEntries(settingBooleans.map(key=>[key,'boolean']))},appearanceValues:{customPalette:paletteSchema},restartRequired:false},
  {id:'prompt.save',label:'Create or update a reusable prompt',description:'Save a named slash shortcut and prompt text. Saving does not send the prompt or run an AI.',fields:{id:'existing ID for updates; omit to create',name:'1–80 characters',shortcut:'lowercase letters, digits, hyphens or underscores; starts with a letter',text:'1–100000 characters'},restartRequired:false},
  {id:'project.save',label:'Create or update a project',description:'Save a project name, instructions and optional AI provider rules. Existing folder and file access are preserved. Does not grant new file access or change existing chat assignment.',fields:{id:'existing ID for updates; omit to create',name:'1–80 characters',instructions:'0–30000 characters',allowedProviders:'optional array of allowed provider IDs (empty allows all unless blocked)',blockedProviders:'optional array of blocked provider IDs'},restartRequired:false},
  {id:'project.folder',label:'Set or clear a project folder',description:'Assign an absolute local folder to an existing project, or pass null/empty string to return to the default workspace. Excludes private app data and account stores. Always requires approval.',fields:{id:'existing project ID from app_inspect section projects',folder:'absolute directory path, or null/empty to clear'},restartRequired:false},
  {id:'chat.configure',label:'Configure this chat’s project or Council',description:'Attach or detach the current saved chat from a project, toggle Council, or choose its Council seats. Applies only to this chat and never changes permissions. Project changes take effect on the next message. Always requires approval.',fields:{projectId:'existing project ID, or null/empty for no project',council:'boolean; turn Council on or off for this chat',councilSeats:'null (follow default), [] (auto), or up to 3 {provider, model, effort} seats'},restartRequired:false},
  {id:'settings.models',label:'Configure model fallback and default Council seats',description:'Update automatic usage fallback order/mode, default Council seats for new chats, or provider picker visibility. Always requires approval.',fields:{fallback:'{enabled?: boolean, mode?: "available"|"ordered", targets?: [{provider, model, effort?}]}',councilSeats:'up to 3 {provider, model, effort} seats; [] means auto',hiddenProviders:'array of provider IDs to hide from pickers',connectedOnly:'boolean; show only connected providers'},restartRequired:false},
  {id:'rnd.save',label:'Save a paused R&D brief',description:'Create or update a standing R&D brief with an exact source folder, connected tool-capable AI and usage limits. API briefs use the exact configured endpoint and model. Always saves paused. Starting work is a separate reviewed operation.',fields:{id:'existing R&D ID for updates; omit to create',name:'1–100 characters',objective:'1–6000 characters',sourceFolder:'absolute project source folder; exact folder access is reviewed on apply',provider:PROVIDER_CATALOG.filter(p=>rndProviderMode(p.id)).map(p=>p.id),model:'model ID or auto. APIs use their configured model',allowPaidApi:'true to explicitly accept background hosted API costs and data sharing. Review the endpoint before approving',reservePercent:'0–99; default 10',nearResetReserve:'0–99; default 5',nearResetMinutes:'1–1440; default 60',useFinalReserve:'boolean; default false',finalReservePercent:'0–99; default 0',finalResetMinutes:'1–1440; default 15',continuous:'boolean; default true. Continue immediately alongside chats within the applicable reserves or daily cap. Safety and recovery gates still apply.',intervalMinutes:'1–1440; default 30; applies only when continuous is false',stepMinutes:'5–180 minutes between save points; default 45 (overnight at least 45). A task continues across save points.',scale:'projects or fixes; default projects. Projects span several steps toward one measurable result; fixes are one small improvement per task. Neither limits allowance per task.',maxCyclesPerDay:'integer 1–100. Grok and API connections default to 1 in every mode. Others default to 6 for scheduled work'},restartRequired:false},
  {id:'rnd.toggle',label:'Start or pause recurring R&D',description:'Explicitly enable or pause one saved brief. Enabling permits recurring model requests and candidate development under its reviewed objective, source folder and reserves. Does not install, publish or change permissions.',fields:{id:'exact R&D ID from app_inspect section rnd',enabled:'boolean'},restartRequired:false},
  {id:'rnd.run',label:'Run one R&D step',description:'Request one bounded development step using a saved brief. Uses the selected connection and approved candidate tools. Hosted API requests may incur charges. Admission, usage and foreground checks still apply; the receipt reports acceptance, not completion.',fields:{id:'exact R&D ID from app_inspect section rnd'},restartRequired:false},
  {id:'rnd.overnight',label:'Run R&D overnight using remaining allowance',description:'Start a finite 1–12 hour session, default 8 hours. Grok and APIs retain their daily step limit. Metered subscriptions temporarily use 0% reserves with no daily cap. Continuous work advances immediately; scheduled work uses a one-minute gap. Checks every allowance before inference; unavailable usage waits, uncertain tasks are parked, and continuous transient failures back off. Restores normal policy at the session deadline. Keeps the computer awake while enabled. Does not promise every token is consumed.',fields:{id:'exact R&D ID from app_inspect section rnd',hours:'number 1–12; default 8'},restartRequired:false},
  {id:'schedule.save',label:'Create or update a scheduled task',description:'Save a task that sends its prompt to a new background chat on a schedule, or into an existing chat when conversationId is set, with results shown on this desktop. Runs default to read-only. A higher permissionMode lets unattended runs edit files or run commands without asking, never above the global permission level; a run in an existing chat also never exceeds that chat\'s own level. Anything that would need an approval card is refused while unattended. Runs started by a folder trigger always use a new read-only chat. With watch set, the owner hears from the task only when it finds something: a run that finds nothing stays silent and its own new chat is removed, a find raises a desktop notification, and the task carries short notes between runs so nothing is reported twice. For interval watches at 60 minutes or more, new starts do not count. A previously reached limit still blocks Run now and Resume.',fields:{id:'existing task ID from app_inspect section schedules; omit to create',name:'1–80 characters',prompt:'1–100000 characters',frequency:['daily','weekly','once','interval'],time:'HH:MM for daily, weekly and once',day:'0–6 (Sunday 0) for weekly',onceAt:'future ISO date for once',intervalMinutes:'5–1440 for interval',maxRuns:'1–100 for interval. Omitted edits keep an existing limit.',provider:'connected subscription AI ID',model:'model ID or auto',effort:'reasoning effort ID reported for the selected model; empty string uses the default',fallbackProvider:'optional connected subscription AI ID, different from provider. It runs the task when the task AI is disconnected or out of usage, and takes over a run whose AI runs out partway. Empty string removes it; omitted edits keep it.',fallbackModel:'model ID or auto for the fallback AI',fallbackEffort:'reasoning effort ID for the fallback model; empty string uses the default',projectId:'existing project ID or empty',conversationId:'existing saved chat ID to run in, or empty for a new background chat each run',permissionMode:['read-only','ask','auto-edit','full'],catchUp:'boolean; daily or weekly only. Run once when Exomina is next available after a missed time instead of skipping it.',watch:'boolean; report only when something is found',watchSites:'for a watch without conversationId: up to 8 site names, comma-separated (for example x.com). The run may then only read https pages on those sites in the shared browser, signed in as the owner. It gets no clicks, typing, files, commands, memory or other tools, whatever permissionMode says.',reportTaskId:'for a watch without conversationId: ID of another watch in the same project whose report chat this watch shares, so related watches collect their finds in one chat; empty keeps its own report chat. Scans still run in their own temporary chats.',enabled:'boolean; default true'},restartRequired:false},
  {id:'schedule.toggle',label:'Turn a scheduled task on or off',description:'Enable or pause one saved scheduled task.',fields:{id:'exact task ID from app_inspect section schedules',enabled:'boolean'},restartRequired:false},
  {id:'navigate',label:'Show a page or settings section',description:'Open a known destination in the originating chat’s active desktop window, preserving drafts. Conflicting navigation or a different active chat cancels the request.',fields:{destination:APP_DESTINATIONS},restartRequired:false},
];

export function prepareAppOperation(operation,input,state,runtime={}){
  if(!APP_CONTROL_OPERATIONS.some(item=>item.id===operation))throw Error('Choose an operation from the app_control catalog.');
  const settings=state.settings||{};
  if(operation.startsWith('rnd.')){
    only(input,operation==='rnd.save'?['id',...rndKeys]:operation==='rnd.toggle'?['id','enabled']:operation==='rnd.overnight'?['id','hours']:['id'],'R&D');
    const id=identity(input.id),programs=Array.isArray(state.rndPrograms)?state.rndPrograms:[],previous=id?programs.find(item=>item.id===id):null;
    if((operation!=='rnd.save'||id)&&!previous)throw Error('This R&D brief no longer exists. Read app_inspect section rnd first.');
    const active=runtime.activeProgramId===id&&!!id;
    const before=previous?{...pick(previous,['id',...rndKeys,'enabled','status','reason','nextRunAt','recoveryRequired','invalidConfiguration','workspace','dailyCount','day','pendingManual','overnight']),stepIds:(previous.steps||[]).map(item=>item.id),active}:null;
    const selected = operation==='rnd.save' ? input : previous;
    const api = rndProviderMode(selected.provider) === 'api';
    const pausing = operation==='rnd.toggle' && input.enabled===false;
    const connection = api && !pausing && runtime.connections?.find(item=>item?.id===selected.provider);
    let endpoint = {};
    if (api && !pausing) {
      if (!connection) throw Error('Review the configured API connection first.');
      endpoint = {endpoint:connection.baseUrl,model:connection.model,hosted:!connection.local,roundsPerStep:16};
      if (previous && operation!=='rnd.save') {
        const issue = rndConnectionIssue(previous,connection);
        if (issue) throw Error(issue);
        Object.assign(before,endpoint);
      }
    }
    if(operation==='rnd.save'){
      for(const [key,max] of [['name',100],['objective',6000],['sourceFolder',4096]])text(input[key],max,key);
      if(input.model!==undefined)text(input.model,200,'model');
      if(input.useFinalReserve!==undefined&&typeof input.useFinalReserve!=='boolean')throw Error('Use a boolean for useFinalReserve.');
      const spec=rndSpec(api ? {...input,model:input.model??connection.model,connectionId:connection.rndConnectionId} : input);
      const issue = api && rndConnectionIssue(spec,connection);
      if (issue) throw Error(issue);
      const payload={...(id?{id}:{}),...spec};
      if(!path.isAbsolute(spec.sourceFolder))throw Error('Choose an absolute project source folder.');
      if(active)throw Error('Pause running R&D before editing its brief.');
      if(previous?.workspace&&previous.sourceFolder!==spec.sourceFolder)throw Error('Create a new assignment to use another source folder.');
      if(!id&&programs.length>=30)throw Error('Keep at most 30 R&D assignments.');
      return {operation,section:'rnd',resource:'rnd',method:'rnd.save',payload,before,after:{...payload,...endpoint,enabled:false},noChange:false};
    }
    if(operation==='rnd.toggle'){
      if(typeof input.enabled!=='boolean')throw Error('Use a boolean for enabled.');
      if(input.enabled){rndSpec(previous);if(previous.invalidConfiguration)throw Error('Edit the invalid saved R&D brief before resuming.');if(active)throw Error('This R&D assignment is already active.');}
      const after={id,enabled:input.enabled,...(input.enabled?{recoveryRequired:false}:{status:'paused'})};
      return {operation,section:'rnd',resource:'rnd',method:'rnd.toggle',payload:{id,enabled:input.enabled},before,after,noChange:previous.enabled===input.enabled&&!previous.recoveryRequired&&!previous.pendingManual&&(input.enabled||previous.status==='paused')};
    }
    if(operation==='rnd.overnight'){
      rndSpec(previous);const hours=rndOvernightHours(input.hours),limited=rndStepLimited(previous.provider);
      if(active)throw Error('Pause the active step before starting an overnight session.');
      if(previous.invalidConfiguration||previous.recoveryRequired)throw Error('Review the interrupted or invalid assignment and resume it before starting overnight work.');
      return {operation,section:'rnd',resource:'rnd',method:'rnd.overnight',payload:{id,hours},before,after:{id,hours,enabled:true,...(limited?{}:{reservePercent:0}),intervalMinutes:1,dailyStepLimit:limited?previous.maxCyclesPerDay:'session time and allowance',normalPolicyRetained:true,endsNoLaterThanFirstCurrentAllowanceReset:!limited},noChange:false};
    }
    rndSpec(previous);
    if(runtime.busy)throw Error('An R&D step is already active.');
    if(previous.recoveryRequired)throw Error('Review the interrupted step, then resume this assignment before running again.');
    return {operation,section:'rnd',resource:'rnd',method:'rnd.run',payload:{id},before,after:{id,manual:true,brief:pick(previous,rndKeys)},noChange:false};
  }
  if(operation.startsWith('schedule.')){
    const tasks=Array.isArray(state.schedules)?state.schedules:[];
    if(operation==='schedule.toggle'){
      only(input,['id','enabled'],'scheduled task');const id=identity(input.id),previous=tasks.find(item=>item.id===id);
      if(!previous)throw Error('This scheduled task no longer exists. Read app_inspect section schedules first.');
      if(typeof input.enabled!=='boolean')throw Error('Use a boolean for enabled.');
      return {operation,section:'schedules',resource:'schedule:'+id,method:'schedules.toggle',payload:{id,enabled:input.enabled},before:scheduleView(previous),after:{...scheduleView(previous),enabled:input.enabled},noChange:previous.enabled===input.enabled};
    }
    only(input,['id',...scheduleKeys],'scheduled task');
    const id=identity(input.id),previous=id?tasks.find(item=>item.id===id):null;
    if(id&&!previous)throw Error('This scheduled task no longer exists. Read app_inspect section schedules first.');
    if(!id&&tasks.length>=100)throw Error('Keep at most 100 scheduled tasks.');
    if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw Error('Use a boolean for enabled.');
    if(input.projectId&&!(state.projects||[]).some(item=>item.id===input.projectId))throw Error('Choose an existing project.');
    if(input.conversationId&&!(state.conversations||[]).some(item=>item.id===input.conversationId&&item.private!==true&&!item.background&&!item.channel))throw Error('Choose an existing saved chat to run in.');
    if(input.reportTaskId&&!tasks.some(item=>item.id===input.reportTaskId&&item.id!==id&&item.watch===true&&!item.conversationId&&!item.reportTaskId&&(item.projectId||'')===(input.projectId===undefined?(previous?.projectId||''):input.projectId||'')))throw Error('Choose another watch in the same project that keeps its own report chat.');
    const valid=validateSchedule({...keptScheduleFields(previous,input),...input,delivery:'desktop'},runtime.now?new Date(runtime.now()):new Date(),previous);
    const payload={...(id?{id}:{}),...pick(valid,scheduleKeys),delivery:'desktop',recipient:''};
    const after=pick(payload,['id',...scheduleKeys]);
    return {operation,section:'schedules',resource:'schedule:'+(id||'new'),method:'schedules.save',payload,before:scheduleView(previous),after,noChange:!!previous&&equal(scheduleView(previous),after)};
  }
  if(operation==='settings.patch'){
    only(input,['appearance','sounds',...settingBooleans],'settings');
    if(!Object.keys(input).length)throw Error('Choose at least one setting to change.');
    const patch={},before={},after={};
    if(input.appearance!==undefined){
      only(input.appearance,appearanceKeys,'appearance');
      if(!Object.keys(input.appearance).length)throw Error('Choose an appearance field.');
      // An unknown or switched-off theme is refused out loud; before, it came back as "no change".
      if('theme'in input.appearance&&input.appearance.theme!=='system'&&!THEMES.some(theme=>theme.id===input.appearance.theme))throw Error(String(input.appearance.theme).startsWith('live-')?'That theme package is turned off or not installed. Turn it on under Features first.':'Choose an installed theme.');
      const current=validateAppearance({},settings.appearance),next=validateAppearance(input.appearance,current);
      if(input.appearance.theme==='system'||THEMES.some(theme=>theme.id===next.theme)||!('theme'in input.appearance)){
        const observedKeys=[...Object.keys(input.appearance),...('theme'in input.appearance&&'customPalette'in current?['customPalette']:[])];patch.appearance={...input.appearance};before.appearance=Object.fromEntries(observedKeys.map(key=>[key,current[key]]));after.appearance=Object.fromEntries(observedKeys.map(key=>[key,next[key]]));
      }
    }
    if(input.sounds!==undefined){
      only(input.sounds,['enabled','volume','onlyWhenAway','events'],'sounds');
      if(!Object.keys(input.sounds).length)throw Error('Choose a sound field.');
      for(const key of ['enabled','onlyWhenAway'])if(key in input.sounds&&typeof input.sounds[key]!=='boolean')throw Error(`Use a boolean for sounds.${key}.`);
      if('volume'in input.sounds&&(!Number.isFinite(input.sounds.volume)||input.sounds.volume<0||input.sounds.volume>1))throw Error('Use a sound volume from 0 to 1.');
      if('events'in input.sounds){only(input.sounds.events,SOUND_EVENTS.map(item=>item.id),'sound event');for(const value of Object.values(input.sounds.events))if(!SOUND_PRESETS.some(item=>item.id===value))throw Error('Choose an installed sound preset.');}
      const current=normalizeSounds(settings.sounds),next=normalizeSounds({...current,...input.sounds,events:{...current.events,...input.sounds.events}});
      patch.sounds=next;before.sounds=current;after.sounds=next;
    }
    for(const key of settingBooleans)if(key in input){if(typeof input[key]!=='boolean')throw Error(`Use a boolean for ${key}.`);patch[key]=input[key];before[key]=settings[key]??null;after[key]=input[key];}
    return {operation,section:'settings',resource:'settings',method:'settings.save',payload:patch,before,after,noChange:equal(before,after)};
  }
  if(operation==='navigate'){
    only(input,['destination'],'navigation');
    if(!APP_DESTINATIONS.includes(input.destination))throw Error('Choose a destination from the app_control catalog.');
    return {operation,section:'navigation',resource:'navigation',payload:{destination:input.destination},before:null,after:{destination:input.destination},noChange:false};
  }
  if(operation==='project.folder'){
    only(input,['id','folder'],'project folder');
    const id=identity(input.id),previous=id?(state.projects||[]).find(item=>item.id===id):null;
    if(!previous)throw Error('This project no longer exists. Read app_inspect section projects first.');
    let folder='';
    if(input.folder!==null&&input.folder!==''){
      const raw=text(input.folder,4000,'project folder');
      if(!path.isAbsolute(raw))throw Error('Choose an absolute project folder path.');
      folder=path.resolve(raw);
    }
    const previousFolder=previous.folder||'';
    const same=(!previousFolder&&!folder)||(Boolean(previousFolder&&folder)&&pathsEqual(previousFolder,folder));
    const before={id:previous.id,name:previous.name,folder:previousFolder,files:[...(previous.files||[])]};
    const after={id:previous.id,name:previous.name,folder,files:same?[...(previous.files||[])]:[]};
    return {operation,section:'projects',resource:`project:${id}`,method:'projects.setFolder',payload:{id,folder:folder||null},before,after,noChange:same};
  }
  if(operation==='chat.configure'){
    only(input,['projectId','council','councilSeats'],'chat configuration');
    if(!Object.keys(input).length)throw Error('Choose at least one chat setting to change.');
    const chatId=runtime.conversationId,chat=(state.conversations||[]).find(item=>item.id===chatId);
    if(!chat||chat.private===true)throw Error('Chat configuration requires a saved chat.');
    const before={},after={},payload={id:chat.id};
    if('projectId'in input){
      let nextProjectId='';
      if(input.projectId!==null&&input.projectId!==''){
        nextProjectId=identity(input.projectId);
        if(!(state.projects||[]).some(item=>item.id===nextProjectId))throw Error('Choose an existing project. Read app_inspect section projects first.');
      }
      const prevProjectId=chat.projectId||'';
      const prevName=(state.projects||[]).find(item=>item.id===prevProjectId)?.name||'';
      const nextName=(state.projects||[]).find(item=>item.id===nextProjectId)?.name||'';
      before.projectId=prevProjectId;before.projectName=prevName;
      after.projectId=nextProjectId;after.projectName=nextName;
      payload.projectId=nextProjectId||null;
    }
    if('council'in input){
      if(typeof input.council!=='boolean')throw Error('Use a boolean for council.');
      before.council=chat.council===true;after.council=input.council;payload.council=input.council;
    }
    if('councilSeats'in input){
      const nextSeats=input.councilSeats===null?null:normalizeCouncilSeats(input.councilSeats);
      if(nextSeats)for(const seat of nextSeats)if(!getProvider(seat.provider))throw Error(`Unknown provider for Council seat: ${seat.provider}.`);
      before.councilSeats=chat.councilSeats??null;after.councilSeats=nextSeats;payload.councilSeats=nextSeats;
    }
    return {operation,section:'settings',resource:`chat:${chat.id}`,method:'conversations.configure',payload,before,after,noChange:equal(before,after)};
  }
  if(operation==='settings.models'){
    only(input,['fallback','councilSeats','hiddenProviders','connectedOnly'],'model settings');
    if(!Object.keys(input).length)throw Error('Choose at least one model setting to change.');
    const currentPrefs=normalizeModelPreferences(settings.modelPreferences);
    const nextPrefs=structuredClone(currentPrefs);
    const before={},after={},payload={};
    let prefsChanged=false;
    if('fallback'in input){
      only(input.fallback,['enabled','mode','targets'],'fallback');
      if(!Object.keys(input.fallback).length)throw Error('Choose at least one fallback field.');
      if('enabled'in input.fallback){if(typeof input.fallback.enabled!=='boolean')throw Error('Use a boolean for fallback.enabled.');nextPrefs.fallback.enabled=input.fallback.enabled;}
      if('mode'in input.fallback){if(!['available','ordered'].includes(input.fallback.mode))throw Error('Use "available" or "ordered" for fallback.mode.');nextPrefs.fallback.mode=input.fallback.mode;}
      if('targets'in input.fallback){
        if(!Array.isArray(input.fallback.targets)||input.fallback.targets.length>12)throw Error('Provide up to 12 fallback targets.');
        const targets=[],seen=new Set();
        for(const item of input.fallback.targets){
          only(item,['provider','model','effort'],'fallback target');
          const provider=text(item.provider,100,'fallback provider');
          if(!getProvider(provider))throw Error(`Unknown fallback provider: ${provider}.`);
          const model=item.model===undefined?'auto':modelId(text(item.model,200,'fallback model'));
          const effort=item.effort===undefined?'':text(item.effort,30,'fallback effort',{empty:true});
          const target={provider,model,effort};
          if(seen.has(selectionKey(target)))throw Error('List each fallback provider and model only once.');
          seen.add(selectionKey(target));targets.push(target);
        }
        nextPrefs.fallback.targets=targets;
      }
      before.fallback=currentPrefs.fallback;after.fallback=nextPrefs.fallback;prefsChanged=true;
    }
    if('hiddenProviders'in input){
      if(!Array.isArray(input.hiddenProviders)||input.hiddenProviders.length>30)throw Error('Provide a list of provider IDs for hiddenProviders.');
      const nextHidden=[];
      for(const id of input.hiddenProviders){
        const provider=text(id,100,'hidden provider');
        if(!getProvider(provider))throw Error(`Unknown provider: ${provider}.`);
        if(!nextHidden.includes(provider))nextHidden.push(provider);
      }
      before.hiddenProviders=currentPrefs.hiddenProviders;after.hiddenProviders=nextHidden;nextPrefs.hiddenProviders=nextHidden;prefsChanged=true;
    }
    if('connectedOnly'in input){
      if(typeof input.connectedOnly!=='boolean')throw Error('Use a boolean for connectedOnly.');
      before.connectedOnly=currentPrefs.connectedOnly;after.connectedOnly=input.connectedOnly;nextPrefs.connectedOnly=input.connectedOnly;prefsChanged=true;
    }
    if(prefsChanged)payload.modelPreferences=nextPrefs;
    if('councilSeats'in input){
      const nextSeats=normalizeCouncilSeats(input.councilSeats);
      for(const seat of nextSeats)if(!getProvider(seat.provider))throw Error(`Unknown provider for Council seat: ${seat.provider}.`);
      const currentSeats=Array.isArray(settings.councilSeats)?settings.councilSeats:[];
      before.councilSeats=currentSeats;after.councilSeats=nextSeats;payload.councilSeats=nextSeats;
    }
    return {operation,section:'settings',resource:'settings',method:'settings.save',payload,before,after,noChange:equal(before,after)};
  }
  const project=operation==='project.save',collection=project?'projects':'prompts',keys=project?['id','name','instructions','allowedProviders','blockedProviders']:['id','name','shortcut','text'];
  only(input,keys,project?'project':'prompt');
  const id=identity(input.id),previous=id?(state[collection]||[]).find(item=>item.id===id):null;
  if(id&&!previous)throw Error(`This ${project?'project':'prompt'} no longer exists. Read app_inspect first.`);
  const payload={...(id?{id}:{}),name:text(input.name,80,'name')};
  if(project){
    payload.instructions=text(input.instructions,30000,'project instructions',{empty:true});
    for(const field of ['allowedProviders','blockedProviders']){
      if(field in input){
        if(!Array.isArray(input[field])||input[field].length>30)throw Error(`Provide a list of provider IDs for ${field}.`);
        const list=[];
        for(const raw of input[field]){
          const providerId=text(raw,100,field);
          if(!getProvider(providerId))throw Error(`Unknown provider: ${providerId}.`);
          if(!list.includes(providerId))list.push(providerId);
        }
        payload[field]=list;
      }
    }
    const nextAllowed=payload.allowedProviders??(previous?.allowedProviders||[]);
    const nextBlocked=payload.blockedProviders??(previous?.blockedProviders||[]);
    if(nextAllowed.length&&nextAllowed.every(item=>nextBlocked.includes(item)))throw Error('Project AI rules cannot block every allowed AI.');
  } else {
    payload.shortcut=text(input.shortcut,31,'shortcut').toLowerCase().replace(/^\//,'');
    if(!/^[a-z][a-z0-9_-]{0,29}$/.test(payload.shortcut))throw Error('Use a slash shortcut such as /rewrite.');
    if((state.prompts||[]).some(item=>item.shortcut===payload.shortcut&&item.id!==id))throw Error('That shortcut is already in use.');
    payload.text=text(input.text,100000,'prompt');
  }
  const before=previous?Object.fromEntries(keys.filter(key=>key in payload||(key==='id'&&previous.id)).map(key=>[key,previous[key]??(key.endsWith('Providers')?[]:undefined)])):null;
  return {operation,section:collection,resource:project?`project:${id||'new'}`:`prompt:${id||payload.shortcut}`,method:project?'projects.save':'prompts.save',payload,before,after:payload,noChange:equal(before,payload)};
}
