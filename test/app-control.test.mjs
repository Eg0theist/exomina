import test from 'node:test';
import assert from 'node:assert/strict';
import {AppControl,APP_CONTROL_TOOL} from '../desktop/app-control.mjs';
import {prepareAppOperation} from '../desktop/app-control-contract.mjs';
import {PermissionPolicy,hostAction} from '../desktop/permissions.mjs';
import {validateAppearance} from '../desktop/themes.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {Rnd} from '../desktop/rnd.mjs';
import path from 'node:path';

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(){
  const state={settings:{permissionMode:'full',appearance:validateAppearance({},{}),sounds:{enabled:true,volume:.5},quickAccess:false},conversations:[{id:'chat'},{id:'other'},{id:'private',private:true}],projects:[],prompts:[]};
  const scope={active:true},navigation={conversationId:'chat',page:'chat',settingsSection:'general'},calls=[],checks=[];
  let time=1000,approval=async()=>true;
  const policy=new PermissionPolicy({getSettings:()=>state.settings});
  const store={state,save:async()=>calls.push('saved')},workbench=new Workbench({store});
  const service=new AppControl({getState:()=>state,getScope:()=>scope,getNavigation:()=>navigation,check:(action,id)=>{checks.push(action);const verdict=policy.evaluate(action,id);if(verdict.decision==='deny')throw Error(verdict.reason);},authorize:request=>approval(request),execute:async(method,payload)=>{
    calls.push({method,payload});
    if(method==='settings.save'){for(const [key,value]of Object.entries(payload))state.settings[key]=key==='appearance'?validateAppearance(value,state.settings.appearance):value;return state.settings;}
    if(method==='prompts.save')return workbench.savePrompt(payload);
    if(method==='projects.save')return workbench.saveProject(payload);
    if(method==='projects.setFolder'){const project=state.projects.find(item=>item.id===payload.id);if(!project)throw Error('Project not found.');project.folder=payload.folder||'';project.files=[];return project;}
    if(method==='conversations.configure'){const chat=state.conversations.find(item=>item.id===payload.id);if(!chat)throw Error('Chat not found.');if('projectId'in payload){if(payload.projectId)chat.projectId=payload.projectId;else delete chat.projectId;}if('council'in payload){if(payload.council)chat.council=true;else delete chat.council;}if('councilSeats'in payload){if(payload.councilSeats===null)delete chat.councilSeats;else chat.councilSeats=payload.councilSeats;}return chat;}
    throw Error('Unknown route');
  },navigate:async(payload,id)=>{calls.push({navigation:payload,conversationId:id});return {confirmed:true,destination:payload.destination};},now:()=>time});
  return {state,scope,navigation,calls,checks,service,setTime:value=>time=value,setApproval:fn=>approval=fn};
}
const preview=(f,operation,input)=>f.service.call({action:'preview',operation,input},'chat');
const apply=(f,previewId)=>f.service.call({action:'apply',previewId},'chat');

test('the reviewed schedule includes the reasoning effort in its preview and execution payload', () => {
  const state = fixture().state;
  const input = {name:'Scout', prompt:'Read the reports.', frequency:'daily', time:'09:00', provider:'codex', model:'gpt-6.2-astra', effort:'max'};
  const first = prepareAppOperation('schedule.save', input, state);
  assert.equal(first.after.effort, 'max');
  assert.equal(first.payload.effort, 'max');
  state.schedules = [{id:'scout', ...first.payload}];
  const clear = prepareAppOperation('schedule.save', {...input, id:'scout', effort:''}, state);
  assert.equal(clear.before.effort, 'max');
  assert.equal(clear.after.effort, '');
});

test('catalog is bounded, searchable, and excludes arbitrary code/account/security mutation',async()=>{
  const f=fixture(),catalog=await f.service.call({action:'catalog',query:'reusable prompt'},'chat');
  assert.deepEqual(catalog.operations.map(item=>item.id),['prompt.save']);
  assert.ok(JSON.stringify(catalog).length<12000);assert.equal(APP_CONTROL_TOOL.inputSchema.additionalProperties,false);
  assert.equal(hostAction('app_control',{action:'apply'}).kind,'write');assert.equal(hostAction('app_control',{action:'preview'}).kind,'read');
  for(const input of [{permissionMode:'full'},{externalMcpServers:[]},{appearance:{customCSS:'body{}'}},{appearance:{companionArtwork:{id:'x'}}},{voice:{apiKey:'secret'}},{__proto__:null}])assert.throws(()=>prepareAppOperation('settings.patch',input,f.state),/Unsupported|object/);
  // A theme that is not available is refused, never reported as "no change".
  assert.throws(()=>prepareAppOperation('settings.patch',{appearance:{theme:'live-not-installed'}},f.state),/turned off or not installed/);
  assert.throws(()=>prepareAppOperation('settings.patch',{appearance:{theme:'no-such-theme'}},f.state),/Choose an installed theme/);
});

test('live settings preview is inert, applies only allowed fields, verifies value and replays without another write',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{appearance:{textSize:'large',motion:'reduced'},quickAccess:true});
  assert.equal(f.calls.length,0);assert.equal(f.state.settings.appearance.textSize,'default');
  const result=await apply(f,p.previewId);assert.equal(result.status,'applied');assert.equal(result.restartRequired,false);assert.equal(result.observed.appearance.textSize,'large');
  const count=f.calls.length,replay=await apply(f,p.previewId);assert.equal(replay.replayed,true);assert.equal(f.calls.length,count);
  assert.equal((await f.service.call({action:'receipt',previewId:p.previewId},'chat')).status,'applied');
  assert.equal(f.state.settings.permissionMode,'full');
});

test('previews and receipts cannot cross chat scope, private/scoped/stopped callers are refused',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{quickAccess:true});
  await assert.rejects(f.service.call({action:'apply',previewId:p.previewId},'other'),/another chat/);
  await assert.rejects(f.service.call({action:'catalog'},'private'),/saved chat/);
  for(const key of ['noteWork','discovery','followup']){f.scope[key]=true;await assert.rejects(apply(f,p.previewId),/scoped/);delete f.scope[key];}
  f.scope.cancelled=true;await assert.rejects(apply(f,p.previewId),/stopped/);assert.equal(f.calls.length,0);
});

test('read-only, explicit action denials and app inspection denials are enforced',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{quickAccess:true});f.state.settings.permissionMode='read-only';
  await assert.rejects(apply(f,p.previewId),/Read only/);
  f.state.settings.permissionMode='full';f.state.settings.permissionRules=[{effect:'deny',tool:'app_control',match:'settings.patch'}];
  await assert.rejects(apply(f,p.previewId),/Blocked by your rule/);
  f.state.settings.permissionRules=[{effect:'deny',tool:'app_inspect',match:'settings'}];
  await assert.rejects(preview(f,'settings.patch',{quickAccess:true}),/Blocked by your rule/);assert.equal(f.calls.length,0);
});

test('approval refusal and permission revocation during approval never mutate settings',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{quickAccess:true});f.setApproval(async()=>false);
  await assert.rejects(apply(f,p.previewId),/declined/);assert.equal(f.calls.length,0);
  f.setApproval(async()=>{f.state.settings.permissionMode='read-only';return true;});
  await assert.rejects(apply(f,p.previewId),/Read only/);assert.equal(f.calls.length,0);
});

test('concurrent duplicate applies share one approval and one commit',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{quickAccess:true}),gate=deferred();let approvals=0;f.setApproval(async()=>{approvals++;await gate.promise;return true;});
  const first=apply(f,p.previewId),second=apply(f,p.previewId);gate.resolve();
  assert.deepEqual(await first,await second);assert.equal(approvals,1);assert.equal(f.calls.filter(item=>item.method).length,1);
});

test('conflicting previews and user edits during approval fail without overwriting the later value',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{appearance:{textSize:'large'}}),other=await preview(f,'settings.patch',{appearance:{textSize:'xl'}});
  await apply(f,p.previewId);await assert.rejects(apply(f,other.previewId),/changed after preview/);
  const next=await preview(f,'settings.patch',{appearance:{textSize:'small'}});f.setApproval(async()=>{f.state.settings.appearance.textSize='default';return true;});
  await assert.rejects(apply(f,next.previewId),/changed after preview/);assert.equal(f.state.settings.appearance.textSize,'default');
});

test('unrelated appearance edits survive an allowed patch and same-value settings avoid writes',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{appearance:{textSize:'large'}});f.state.settings.appearance.companionLabel='User choice';await apply(f,p.previewId);
  assert.equal(f.state.settings.appearance.companionLabel,'User choice');
  const unchanged=await preview(f,'settings.patch',{appearance:{textSize:'large'}}),count=f.calls.length;assert.equal((await apply(f,unchanged.previewId)).status,'unchanged');assert.equal(f.calls.length,count);
});

test('sound patches preserve other sound events and reject out-of-range volume',async()=>{
  const f=fixture();f.state.settings.sounds={enabled:true,volume:.2,onlyWhenAway:true,events:{done:'bell',attention:'chime',error:'hum',followup:'none'}};
  const p=await preview(f,'settings.patch',{sounds:{volume:.75,events:{done:'glass'}}});await apply(f,p.previewId);
  assert.equal(f.state.settings.sounds.events.attention,'chime');assert.equal(f.state.settings.sounds.onlyWhenAway,true);
  for(const volume of [-1,2,'0.5',NaN])await assert.rejects(preview(f,'settings.patch',{sounds:{volume}}),/volume/);
});

test('prompt and project operations use existing Workbench validation and preserve file scope',async()=>{
  const f=fixture(),approvals=[];f.setApproval(async request=>{approvals.push(request);return true;});f.state.projects=[{id:'project',name:'Before',instructions:'Old',folder:'C:/approved',files:['existing']}];
  const p=await preview(f,'project.save',{id:'project',name:'After',instructions:'New'}),result=await apply(f,p.previewId);
  assert.equal(result.observed.name,'After');assert.equal(f.state.projects[0].folder,'C:/approved');assert.deepEqual(f.state.projects[0].files,['existing']);
  const q=await preview(f,'prompt.save',{name:'Rewrite',shortcut:'/rewrite',text:'Review this.'});await apply(f,q.previewId);assert.equal(f.state.prompts.length,1);
  assert.ok(approvals.every(request=>request.requireConfirmation===true));assert.equal(JSON.parse(approvals[0].detail).after.instructions,'New');
  await assert.rejects(preview(f,'prompt.save',{name:'Duplicate',shortcut:'rewrite',text:'Another'}),/already in use/);
  await assert.rejects(preview(f,'project.save',{id:'missing',name:'New',instructions:''}),/no longer exists/);
});

test('an uncertain commit is not automatically executed again and records uncertainty',async()=>{
  const f=fixture(),p=await preview(f,'settings.patch',{quickAccess:true});let calls=0;
  f.service.execute=async()=>{calls++;f.state.settings.quickAccess=true;throw Error('save failed after mutation');};
  await assert.rejects(apply(f,p.previewId),/save failed/);
  const receipt=await apply(f,p.previewId);assert.equal(receipt.status,'unverified');assert.equal(calls,1);assert.match(receipt.error,/save failed/);
});

test('persistent edits exceeding the complete approval display limit fail closed before approval or mutation',async()=>{
 const f=fixture();let approvals=0;f.setApproval(async()=>{approvals++;return true;});
 const p=await preview(f,'prompt.save',{name:'Large ordinary prompt',shortcut:'large',text:'x'.repeat(25000)});
 await assert.rejects(apply(f,p.previewId),/complete before\/after change exceeds the approval display limit/);
 assert.equal(approvals,0);assert.equal(f.calls.length,0);assert.equal(f.state.prompts.length,0);
});

test('navigation requires current originating chat, unchanged page and renderer acknowledgment',async()=>{
  const f=fixture(),p=await preview(f,'navigate',{destination:'settings:appearance'});f.navigation.page='tools';
  await assert.rejects(apply(f,p.previewId),/changed after preview/);
  f.navigation.conversationId='other';await assert.rejects(preview(f,'navigate',{destination:'chat'}),/originating/);
  f.navigation.conversationId='chat';const q=await preview(f,'navigate',{destination:'settings:appearance'});assert.equal((await apply(f,q.previewId)).observed.destination,'settings:appearance');
  const next=await preview(f,'navigate',{destination:'chat'});f.service.navigate=async()=>({confirmed:false});await assert.rejects(apply(f,next.previewId),/did not confirm/);
});

test('expired previews are refused; read results redact credential-shaped text',async()=>{
  const f=fixture(),p=await preview(f,'prompt.save',{name:'fixture',shortcut:'fixture',text:'password=do-not-echo'});assert.doesNotMatch(JSON.stringify(p),/do-not-echo/);
  f.setTime(400000);await assert.rejects(apply(f,p.previewId),/expired/);assert.equal(f.calls.length,0);
});

test('headless custom palette is described, reviewed and applied through the same strict settings route',async()=>{
 const f=fixture(),palette={baseTheme:'verdigris',colors:{accent:'#bceacf'}};
 const catalog=await f.service.call({action:'catalog',operation:'settings.patch'},'chat');
 assert.ok(catalog.operations[0].fields.appearance.includes('customPalette'));
 assert.equal(catalog.operations[0].appearanceValues.customPalette.anyOf[1].additionalProperties,false);
 const p=await preview(f,'settings.patch',{appearance:{customPalette:palette}});
 assert.equal(p.before.appearance.customPalette,null);assert.deepEqual(p.after.appearance.customPalette,palette);assert.equal(f.calls.length,0);
 const result=await apply(f,p.previewId);assert.equal(result.status,'applied');assert.deepEqual(result.observed.appearance.customPalette,palette);
 const cleared=await preview(f,'settings.patch',{appearance:{customPalette:null}});await apply(f,cleared.previewId);assert.equal(f.state.settings.appearance.customPalette,null);
});

test('headless custom palette rejects arbitrary fields and bad contrast without mutation',async()=>{
 const f=fixture();
 for(const customPalette of [{baseTheme:'verdigris',colors:{css:'body{}'}},{baseTheme:'verdigris',colors:{accent:'url(https://example.invalid)'}},{baseTheme:'verdigris',colors:{ground:'#ffffff',ink:'#ffffff'}},{baseTheme:'paper',colors:{accent:'#bceacf'}}])await assert.rejects(preview(f,'settings.patch',{appearance:{customPalette}}),/palette|contrast/i);
 assert.equal(f.calls.length,0);
});

test('headless live settings reject restart-required window style changes',async()=>{
 const f=fixture();await assert.rejects(preview(f,'settings.patch',{appearance:{borderless:false}}),/Unsupported appearance field: borderless/);assert.equal(f.calls.length,0);
});

test('headless theme previews show palette clearing and reject a concurrently changed palette',async()=>{
 const f=fixture(),palette={baseTheme:'verdigris',colors:{accent:'#bceacf'}};
 f.state.settings.appearance=validateAppearance({customPalette:palette},f.state.settings.appearance);
 const p=await preview(f,'settings.patch',{appearance:{theme:'paper'}});
 assert.deepEqual(p.before.appearance.customPalette,palette);assert.equal(p.after.appearance.customPalette,null);
 f.state.settings.appearance=validateAppearance({customPalette:{baseTheme:'verdigris',colors:{accent:'#bdebcf'}}},f.state.settings.appearance);
 await assert.rejects(apply(f,p.previewId),/changed after preview/);assert.equal(f.calls.length,0);
 const q=await preview(f,'settings.patch',{appearance:{theme:'paper'}});await apply(f,q.previewId);assert.equal(f.state.settings.appearance.customPalette,null);
});

const rndInput={name:'Improve fixture',objective:'Find and test a useful improvement.',sourceFolder:path.resolve('fixture-source'),provider:'codex',model:'auto'};
function rndFixture(){
 const f=fixture(),controller=new Rnd({store:{state:f.state,save:async()=>{}},execute:async()=>({text:'Fixture checkpoint.'}),refreshUsage:async()=>null,prepare:async()=>({workspace:'C:/fixture-candidate'}),available:()=>false});
 const execute=f.service.execute;f.service.getRnd=()=>controller.view();
 f.service.execute=async(method,payload,id)=>{f.calls.push({method,payload});if(method==='rnd.save')return controller.save(payload);if(method==='rnd.toggle')return controller.toggle(payload.id,payload.enabled);if(method==='rnd.run')return controller.run(payload.id,true);if(method==='rnd.overnight')return controller.overnight(payload.id,payload.hours);return execute(method,payload,id);};
 return {...f,controller};
}
test('R&D configuration saves paused through the real controller and explicit start/pause rechecks the full brief',async()=>{
 const f=rndFixture(),requests=[];f.setApproval(async request=>{requests.push(request);return true;});
 const p=await preview(f,'rnd.save',rndInput);assert.equal(f.state.rndPrograms,undefined);assert.equal(p.after.reservePercent,10);assert.equal(p.after.enabled,false);assert.match(p.authority,/exact source folder/);assert.match(p.authority,/not an operating-system sandbox/);
 const saved=await apply(f,p.previewId),id=saved.observed.id;assert.equal(f.state.rndPrograms.length,1);assert.equal(f.state.rndPrograms[0].enabled,false);
 const start=await preview(f,'rnd.toggle',{id,enabled:true});assert.equal(start.before.objective,rndInput.objective);assert.equal((await apply(f,start.previewId)).observed.enabled,true);
 const stale=await preview(f,'rnd.toggle',{id,enabled:false});f.state.rndPrograms[0].reservePercent=20;await assert.rejects(apply(f,stale.previewId),/changed after preview/);
 const stop=await preview(f,'rnd.toggle',{id,enabled:false});assert.equal((await apply(f,stop.previewId)).observed.status,'paused');
 assert.ok(requests.every(request=>request.requireConfirmation===true));assert.equal(requests.length,3);
});
test('R&D single-step receipt observes its journal without claiming model completion and cannot replay work',async()=>{
 const f=rndFixture(),saved=await apply(f,(await preview(f,'rnd.save',rndInput)).previewId),id=saved.observed.id;
 const p=await preview(f,'rnd.run',{id}),result=await apply(f,p.previewId);assert.equal(result.status,'accepted');assert.ok(result.observed.step.id);assert.match(result.verification.modelCompletion,/not established/);
 const count=f.state.rndPrograms[0].steps.length;await apply(f,p.previewId);assert.equal(f.state.rndPrograms[0].steps.length,count);
});
test('R&D queued single-step and failed/denied mutations remain visible without duplicate dispatch',async()=>{
 const f=rndFixture(),saved=await apply(f,(await preview(f,'rnd.save',rndInput)).previewId),id=saved.observed.id;
 f.service.execute=async(method)=>{assert.equal(method,'rnd.run');f.state.rndPrograms[0].pendingManual=true;f.state.rndPrograms[0].status='waiting';};
 const queued=await apply(f,(await preview(f,'rnd.run',{id})).previewId);assert.equal(queued.status,'queued');assert.equal(queued.observed.pendingManual,true);
 const stop=await preview(f,'rnd.toggle',{id,enabled:false});assert.equal(stop.noChange,false);f.setApproval(async()=>false);await assert.rejects(apply(f,stop.previewId),/declined/);assert.equal(f.state.rndPrograms[0].pendingManual,true);
});
test('R&D controls reject injected execution state, malformed IDs, invalid reserves and scoped self-configuration',async()=>{
 const f=rndFixture();
 for(const extra of [{enabled:true},{workspace:'C:/private'},{steps:[]},{pendingManual:true},{useFinalReserve:'yes'},{reservePercent:4,nearResetReserve:5},{name:'x'.repeat(101)}])await assert.rejects(preview(f,'rnd.save',{...rndInput,...extra}),/Unsupported|boolean|reserve|characters/);
 await assert.rejects(preview(f,'rnd.save',{...rndInput,sourceFolder:'relative-fixture'}),/absolute project source/);
 await assert.rejects(preview(f,'rnd.run',{}),/no longer exists/);await assert.rejects(preview(f,'rnd.toggle',{id:123,enabled:true}),/record ID/);
 f.scope.rnd=true;await assert.rejects(preview(f,'rnd.save',rndInput),/scoped/);assert.equal(f.state.rndPrograms,undefined);
});

test('R&D reviewed save accepts 30/30 with its disabled final reserve still at 50',async()=>{
 const f=rndFixture();
 const p=await preview(f,'rnd.save',{...rndInput,reservePercent:30,nearResetReserve:30,finalReservePercent:50,useFinalReserve:false});
 const result=await apply(f,p.previewId);
 assert.equal(result.observed.reservePercent,30);assert.equal(result.observed.nearResetReserve,30);assert.equal(result.observed.enabled,false);
});

test('overnight start is an exact confirmed operation, retains normal policy and cannot replay its deadline',async()=>{
 const f=rndFixture(),requests=[];f.setApproval(async request=>{requests.push(request);return true;});
 const saved=await apply(f,(await preview(f,'rnd.save',{...rndInput,effort:'high'})).previewId),id=saved.observed.id;
 f.controller.refreshUsage=async()=>({fetchStatus:'ready',updatedAt:new Date().toISOString(),windows:[{label:'weekly',usedPercent:99,resetsAt:new Date(Date.now()+3600000).toISOString()}]});
 const p=await preview(f,'rnd.overnight',{id,hours:8});assert.equal(p.after.reservePercent,0);assert.equal(p.after.endsNoLaterThanFirstCurrentAllowanceReset,true);
 const result=await apply(f,p.previewId);assert.equal(result.observed.enabled,true);assert.equal(result.observed.overnight.hours,8);assert.equal(f.state.rndPrograms[0].reservePercent,10);assert.equal(f.state.rndPrograms[0].effort,'high');
 const until=result.observed.overnight.until;assert.equal((await apply(f,p.previewId)).replayed,true);assert.equal(f.state.rndPrograms[0].overnight.until,until);assert.ok(requests.every(r=>r.requireConfirmation));
 await assert.rejects(preview(f,'rnd.overnight',{id,hours:24}),/duration/);await assert.rejects(preview(f,'rnd.overnight',{id,enabled:true}),/Unsupported/);
});

test('project.folder previews exact before/after folder changes, requires explicit confirmation, and rejects relative or missing targets',async()=>{
  const f=fixture(),requests=[];f.setApproval(async request=>{requests.push(request);return true;});
  f.state.projects=[{id:'audit',name:'Exomina Audit',instructions:'Read only',folder:'',files:['old.txt']}];
  const target=path.resolve('fixture-source');
  const p=await preview(f,'project.folder',{id:'audit',folder:target});
  assert.equal(p.before.folder,'');assert.equal(p.after.folder,target);assert.deepEqual(p.after.files,[]);assert.match(p.authority,/exact folder/);
  const applied=await apply(f,p.previewId);
  assert.equal(applied.status,'applied');assert.equal(applied.observed.folder,target);assert.equal(f.state.projects[0].folder,target);assert.equal(requests[0].requireConfirmation,true);
  const replay=await apply(f,p.previewId);assert.equal(replay.replayed,true);
  const cleared=await preview(f,'project.folder',{id:'audit',folder:null});
  assert.equal((await apply(f,cleared.previewId)).observed.folder,'');assert.equal(f.state.projects[0].folder,'');
  await assert.rejects(preview(f,'project.folder',{id:'audit',folder:'relative/path'}),/absolute project folder/);
  await assert.rejects(preview(f,'project.folder',{id:'missing',folder:target}),/no longer exists/);
});

test('chat.configure updates only the originating saved chat, requires confirmation, and refuses permission or invalid-seat mutation',async()=>{
  const f=fixture(),requests=[];f.setApproval(async request=>{requests.push(request);return true;});
  f.state.projects=[{id:'audit',name:'Exomina Audit',instructions:'',folder:path.resolve('fixture-source')}];
  const seats=[{provider:'antigravity',model:'gemini-4-neon',effort:'high'},{provider:'codex',model:'gpt-6.2-astra',effort:'max'}];
  const p=await preview(f,'chat.configure',{projectId:'audit',council:true,councilSeats:seats});
  assert.equal(p.before.projectId,'');assert.equal(p.after.projectId,'audit');assert.equal(p.after.projectName,'Exomina Audit');assert.equal(p.after.council,true);assert.deepEqual(p.after.councilSeats,seats);assert.match(p.authority,/only this saved chat/);
  const result=await apply(f,p.previewId);
  assert.equal(result.status,'applied');assert.equal(f.state.conversations[0].projectId,'audit');assert.equal(f.state.conversations[0].council,true);assert.deepEqual(f.state.conversations[0].councilSeats,seats);
  assert.equal(f.state.conversations[1].projectId,undefined);assert.equal(requests[0].requireConfirmation,true);
  const detach=await preview(f,'chat.configure',{projectId:'',council:false,councilSeats:null});
  await apply(f,detach.previewId);
  assert.equal(f.state.conversations[0].projectId,undefined);assert.equal(f.state.conversations[0].council,undefined);assert.equal(f.state.conversations[0].councilSeats,undefined);
  await assert.rejects(preview(f,'chat.configure',{permissionMode:'full'}),/Unsupported/);
  await assert.rejects(preview(f,'chat.configure',{projectId:'missing'}),/existing project/);
  await assert.rejects(preview(f,'chat.configure',{councilSeats:[{provider:'nope',model:'m',effort:''}]}),/Unknown provider/);
  await assert.rejects(preview(f,'chat.configure',{}),/at least one/);
});

test('settings.models merges fallback changes while preserving model visibility, sets default Council seats, and requires confirmation',async()=>{
  const f=fixture(),requests=[];f.setApproval(async request=>{requests.push(request);return true;});
  f.state.settings.modelPreferences={connectedOnly:true,hiddenProviders:[],models:{codex:['gpt-6.2-astra']},fallback:{enabled:true,mode:'ordered',targets:[{provider:'codex',model:'gpt-6.2-astra',effort:'max'},{provider:'claude',model:'claude-opus-5-5',effort:'high'}]}};
  const p=await preview(f,'settings.models',{
    fallback:{targets:[{provider:'codex',model:'gpt-6.2-astra',effort:'max'},{provider:'antigravity',model:'gemini-4-neon',effort:'high'}]},
    councilSeats:[{provider:'antigravity',model:'gemini-4-neon',effort:'high'},{provider:'codex',model:'gpt-6.2-astra',effort:'max'}],
  });
  assert.equal(p.before.fallback.targets.length,2);assert.equal(p.after.fallback.targets[1].provider,'antigravity');assert.equal(p.after.fallback.mode,'ordered');assert.match(p.authority,/automatic usage fallback/);
  const result=await apply(f,p.previewId);
  assert.equal(result.status,'applied');assert.equal(requests[0].requireConfirmation,true);
  assert.deepEqual(f.state.settings.modelPreferences.models,{codex:['gpt-6.2-astra']});
  assert.equal(f.state.settings.modelPreferences.fallback.targets.some(t=>t.provider==='claude'),false);
  assert.equal(f.state.settings.councilSeats.length,2);
  await assert.rejects(preview(f,'settings.models',{fallback:{mode:'chaos'}}),/available.*ordered/);
  await assert.rejects(preview(f,'settings.models',{fallback:{targets:[{provider:'bogus',model:'x'}]}}),/Unknown fallback provider/);
  await assert.rejects(preview(f,'settings.models',{hiddenProviders:['bogus']}),/Unknown provider/);
  await assert.rejects(preview(f,'settings.models',{permissionMode:'full'}),/Unsupported/);
});
