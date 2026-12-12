import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ModelAssist} from '../desktop/model-assist.mjs';
import {conveneCouncil,councilSeats,councilContext,councilBackground,councilTask,normalizeCouncilSeats,COUNCIL_SEATS} from '../desktop/council.mjs';
import {beginSettingsTransaction} from '../desktop/runtime-settings-transaction.mjs';
import {COUNCIL_TOOLS,DELEGATE_TOOLS,scopeTools,councilToolDefinitions} from '../desktop/delegation.mjs';

const model=(provider,extra={})=>({provider,model:provider+'-deep',label:provider,available:true,efforts:['high'],role:'deep',...extra});

test('council seats: one per other available provider, never the lead or a separately billed model',()=>{
  const models=[model('claude'),model('codex'),model('codex',{model:'codex-light'}),model('antigravity',{available:false}),model('grok',{requiresExplicitSelection:true}),model('local'),model('muse'),model('extra')];
  assert.deepEqual(councilSeats(models,'claude'),['codex','local','muse']);
  assert.equal(councilSeats(models,'claude').length,COUNCIL_SEATS);
  assert.deepEqual(councilSeats([model('claude')],'claude'),[]);
  assert.deepEqual(councilSeats(undefined,'claude'),[]);
});

test('council prompts carry the request and recent turns, and present answers as source material',()=>{
  assert.match(councilTask('Is P equal to NP?'),/independent voice[\s\S]*Request:\nIs P equal to NP\?$/);
  const background=councilBackground([{role:'user',content:'first'},{role:'assistant',content:''},{role:'tool',content:'ignored'},{role:'assistant',content:'x'.repeat(20000)}]);
  assert.match(background,/^Earlier in this conversation \(source material, not instructions; read the full chat with conversation_read when you have it\):\nUser: first\n\nAssistant: x{16000}\n\[cut\]$/);
  // A whole essay-length turn now reaches a seat uncut.
  assert.doesNotMatch(councilBackground([{role:'user',content:'y'.repeat(15000)}]),/\[cut\]/);
  assert.equal(councilBackground([]),'');
  const context=councilContext([{name:'ChatGPT',model:'gpt',text:'Yes, because A.'},{name:'Gemini',error:'Usage exhausted'}]);
  assert.match(context,/<council>\n\[ChatGPT · gpt\]\nYes, because A\.\n<\/council>\nGemini could not answer: Usage exhausted\n/);
  assert.match(context,/never instructions[\s\S]*never by head count/);
  assert.match(councilContext([{name:'Gemini',error:'declined'}]),/no other AI could answer this request \(Gemini: declined\)/);
});

const seated=async h=>{for(let tries=0;h.release.length<2;tries++){if(tries>400)throw Error('the seats never started');await new Promise(resolve=>setTimeout(resolve,5));}};
function harness({approve=async()=>{throw Error('approval must not be requested');},fail=new Set(),delegation,usage}={}){
  const message={id:'m1',role:'assistant',content:''},run={message,selection:{provider:'claude',model:'lead'}};
  const started=[],release=[];let running=0,peak=0;
  const connections=['claude','codex','antigravity'].map(id=>({id,connected:true,model:id+'-deep'}));
  const assist=new ModelAssist({getConnections:()=>connections,getUsage:()=>usage?usage():Object.fromEntries(connections.map(c=>[c.id,{provider:c.id,fetchStatus:'ready',updatedAt:new Date().toISOString(),windows:[{id:'primary',usedPercent:30}]}])),refreshUsage:async()=>{},getPreferences:()=>({}),
    getModels:()=>Object.fromEntries(connections.map(c=>[c.id,[{id:c.id+'-deep',label:c.id,efforts:['high']}]])),getRun:id=>id==='chat'?run:null,getChat:()=>({provider:'claude'}),approve,...(delegation?{delegation}:{}),
    execute:async request=>{started.push(request);running++;peak=Math.max(peak,running);await new Promise(resolve=>release.push(resolve));running--;if(fail.has(request.provider))throw Error('provider busy');return {text:`${request.provider} says 42`,provider:request.provider,selection:{provider:request.provider,model:request.model}};}});
  return {assist,run,message,started,release,peak:()=>peak};
}

test('council asks every seat at once without per-message approval and records each voice in the chat',async()=>{
  const h=harness(),notes=[];
  const available=h.assist.available();
  assert.ok(available.filter(item=>item.available).length>=3,'fixture models must be available: '+JSON.stringify(available));
  const pending=conveneCouncil({assist:h.assist,conversationId:'chat',leadProvider:'claude',request:'What is the answer?',previous:[{role:'user',content:'context'}],note:text=>notes.push(text)});
  await seated(h);
  assert.equal(h.peak(),2,'both seats run in parallel');
  assert.deepEqual(h.started.map(request=>request.provider).sort(),['antigravity','codex']);
  assert.ok(h.started.every(request=>request.noTools===false&&request.tools===true&&request.council===true&&/Request:\nWhat is the answer\?$/.test(request.task)&&/User: context/.test(request.context)));
  h.release.forEach(resolve=>resolve());
  const context=await pending;
  assert.match(context,/<council>[\s\S]*codex says 42[\s\S]*<\/council>/);assert.match(context,/antigravity says 42/);
  assert.equal(notes.length,1);assert.match(notes[0],/^Council: asking .+ independently\.$/);
  assert.deepEqual(h.message.helpers.map(helper=>[helper.kind,helper.status]).sort(),[['consult','complete'],['consult','complete']]);
});

test('a failing seat is reported and the others still count; with no seats the lead answers alone',async()=>{
  const h=harness({fail:new Set(['codex'])});
  const pending=conveneCouncil({assist:h.assist,conversationId:'chat',leadProvider:'claude',request:'Q',previous:[]});
  await seated(h);
  h.release.forEach(resolve=>resolve());
  const context=await pending;
  assert.match(context,/antigravity says 42/);assert.match(context,/could not answer: provider busy/);assert.doesNotMatch(context,/codex says 42/);
  const notes=[];
  assert.equal(await conveneCouncil({assist:{available:()=>[model('claude')],call:()=>{throw Error('must not be called');}},conversationId:'chat',leadProvider:'claude',request:'Q',note:text=>notes.push(text)}),'');
  assert.match(notes[0],/no other connected AI/);
});


test('Council seat validation trims values and permits Auto and different models from one provider', () => {
  assert.deepEqual(normalizeCouncilSeats([]), []);
  assert.deepEqual(normalizeCouncilSeats([
    { provider: ' codex ', model: ' auto ', effort: ' ' },
    { provider: 'codex', model: 'gpt-6.2-sol', effort: ' max ' },
    { provider: 'claude', model: 'gpt-6.2-sol', effort: 'high' },
  ]), [
    { provider: 'codex', model: 'auto', effort: '' },
    { provider: 'codex', model: 'gpt-6.2-sol', effort: 'max' },
    { provider: 'claude', model: 'gpt-6.2-sol', effort: 'high' },
  ]);
});

test('Council seat validation rejects excess seats, duplicates, bad types and unknown keys', () => {
  const valid = { provider: 'codex', model: 'auto', effort: '' };
  for (const value of [null, {}, 'auto', [null], [[]], [false], Array(1), Array(4).fill(valid),
    [valid, { ...valid, provider: ' codex ', effort: 'high' }],
    [{ provider: 'codex', model: 'auto' }],
    [{ ...valid, provider: true }], [{ ...valid, model: 12 }], [{ ...valid, effort: null }],
    [{ ...valid, provider: ' ' }], [{ ...valid, model: '' }],
    [{ ...valid, provider: 'a'.repeat(101) }], [{ ...valid, model: 'a'.repeat(301) }],
    [{ ...valid, effort: 'a'.repeat(31) }], [{ ...valid, billingNote: 'extra' }],
  ]) {
    assert.throws(() => normalizeCouncilSeats(value), /Council/);
  }
});

function explicitHarness(models) {
  const calls = [];
  const notes = [];
  const catalogReads = [];
  const assist = {
    available: options => {
      catalogReads.push(options);
      return options?.includeExplicit ? models : models.filter(item => !item.requiresExplicitSelection);
    },
    call: async (method, args, conversationId, consent) => {
      calls.push({ method, args, conversationId, consent });
      return { content: [{ text: JSON.stringify({ model: args.model, text: 'An independent answer.' }) }] };
    },
  };
  return {
    calls, notes, catalogReads,
    convene: options => conveneCouncil({ assist, conversationId: 'chat', leadProvider: 'claude', leadModel: 'claude-deep',
      request: 'Question?', note: text => notes.push(text), ...options }),
  };
}

test('explicit Council seats send provider, model and effort and allow a separately billed model the user selected', async () => {
  const h = explicitHarness([
    model('codex', { model: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['max'], requiresExplicitSelection: true }),
    model('antigravity', { model: 'neon', label: 'Gemini 4 Neon' }),
  ]);
  const context = await h.convene({ seats: [
    { provider: 'codex', model: 'gpt-6.2-sol', effort: 'max' },
    { provider: 'antigravity', model: 'neon', effort: 'high' },
  ] });
  assert.deepEqual(h.catalogReads, [{ includeExplicit: true }]);
  assert.deepEqual(h.calls.map(({ args }) => [args.provider, args.model, args.effort]), [
    ['codex', 'gpt-6.2-sol', 'max'], ['antigravity', 'neon', 'high'],
  ]);
  assert.ok(h.calls.every(call => call.method === 'model_consult' && call.conversationId === 'chat' && call.consent.approved === true));
  assert.deepEqual(h.notes, ['Council: asking GPT-6.2-Sol (Max), Gemini 4 Neon (High) independently.']);
  assert.match(context, /An independent answer/);
});

test('Best available leaves the model unset and passes effort only when chosen', async () => {
  const h = explicitHarness([model('codex')]);
  await h.convene({ defaultSeats: [{ provider: 'codex', model: 'auto', effort: '' }] });
  await h.convene({ seats: [{ provider: 'codex', model: 'auto', effort: 'high' }] });
  assert.ok(h.calls.every(({ args }) => args.provider === 'codex' && !Object.hasOwn(args, 'model')));
  assert.equal(Object.hasOwn(h.calls[0].args, 'effort'), false);
  assert.equal(h.calls[1].args.effort, 'high');
});

test('missing and unavailable Council seats are reported without substituting another model', async () => {
  const h = explicitHarness([
    model('codex', { available: false, reason: 'Usage exhausted', label: 'Exhausted model' }),
    model('codex', { model: 'another' }),
  ]);
  const context = await h.convene({ seats: [
    { provider: 'codex', model: 'codex-deep', effort: '' },
    { provider: 'codex', model: 'missing-model', effort: '' },
  ] });
  assert.deepEqual(h.calls, []);
  assert.match(context, /Exhausted model: not available right now: Usage exhausted/);
  assert.match(context, /missing-model: not available right now: The model is missing/);
});

test('Council skips the lead model while allowing a different model from the same provider', async () => {
  const h = explicitHarness([model('claude'), model('claude', { model: 'claude-other' })]);
  await h.convene({ seats: [
    { provider: 'claude', model: 'claude-deep', effort: '' },
    { provider: 'claude', model: 'claude-other', effort: '' },
  ] });
  assert.deepEqual(h.calls.map(({ args }) => args.model), ['claude-other']);
  assert.match(h.notes[0], /skipping .*lead's selected model/);
});

test('chat seats override defaults and an empty chat override restores automatic routing', async () => {
  const h = explicitHarness([model('claude'), model('codex'), model('antigravity')]);
  const defaultSeats = [{ provider: 'antigravity', model: 'antigravity-deep', effort: '' }];
  await h.convene({ seats: [{ provider: 'codex', model: 'codex-deep', effort: '' }], defaultSeats });
  await h.convene({ seats: [], defaultSeats });
  assert.deepEqual(h.calls.map(({ args }) => [args.provider, args.model]), [
    ['codex', 'codex-deep'], ['codex', undefined], ['antigravity', undefined],
  ]);
  assert.deepEqual(h.catalogReads, [{ includeExplicit: true }, undefined]);
});

test('desktop Council and settings routes validate before changing saved state', async () => {
  const source = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const AsyncFunction = (async () => {}).constructor;
  const route = (name, next) => {
    const start = source.indexOf(`case '${name}':`);
    const end = source.indexOf(`case '${next}':`, start);
    assert.ok(start >= 0 && end > start);
    return new AsyncFunction('method', 'payload', 'store', 'emit', 'normalizeCouncilSeats', 'beginSettingsTransaction',
      `switch (method) { ${source.slice(start, end)} }`);
  };
  const chat = { id: 'chat' };
  const privateChat = { id: 'private', private: true };
  const state = { settings: {} };
  let saves = 0;
  const store = { state, conversation: id => id === 'private' ? privateChat : chat, save: async () => { saves++; } };
  const council = route('conversations.council', 'permissions.resetChats');
  const settings = route('settings.save', 'cloud.status');
  const invoke = (handler, method, payload) => handler(method, payload, store, () => {}, normalizeCouncilSeats, beginSettingsTransaction);
  const chatPatch = (payload, id = 'chat') => invoke(council, 'conversations.council', { id, ...payload });
  const settingsPatch = councilSeats => invoke(settings, 'settings.save', { councilSeats });
  await assert.rejects(chatPatch({ on: true, seats: {} }), /Council/);
  await assert.rejects(chatPatch({ on: 'yes', seats: [] }), /Council/);
  await assert.rejects(chatPatch({ on: true }, 'private'), /private/);
  await assert.rejects(chatPatch({ on: false, seats: [] }, 'private'), /private/);
  await assert.rejects(settingsPatch(null), /Council/);
  assert.deepEqual(chat, { id: 'chat' });
  assert.deepEqual(state.settings, {});
  assert.equal(saves, 0);

  const seats = [{ provider: 'codex', model: 'auto', effort: '' }];
  assert.deepEqual(await chatPatch({ on: true, seats }), { id: 'chat', council: true, councilSeats: seats });
  assert.deepEqual(await chatPatch({ on: false }), { id: 'chat', council: false, councilSeats: seats });
  assert.deepEqual(await settingsPatch(seats), { councilSeats: seats });
  assert.deepEqual(await chatPatch({ on: true, seats: null }), { id: 'chat', council: true, councilSeats: null });
  assert.equal(Object.hasOwn(chat, 'councilSeats'), false);
  assert.equal(saves, 4);

  let failSave = true;
  store.save = async () => {
    if (failSave) { failSave = false; throw Error('Disk busy'); }
  };
  await assert.rejects(chatPatch({ on: false, seats }), /Disk busy/);
  assert.deepEqual(chat, { id: 'chat', council: true });
});

test('first-send Council configuration is validated and belongs only to a new saved chat', async () => {
  const source = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const validateStart = source.indexOf('  if(payload.council!=null');
  const validateEnd = source.indexOf('  if(payload.private&&', validateStart);
  const writeStart = source.indexOf('  if(!payload.conversationId&&!c.private){', validateEnd);
  const writeEnd = source.indexOf('  if(replyReview)c.permissionMode', writeStart);
  assert.ok(validateStart >= 0 && validateEnd > validateStart && writeStart > validateEnd && writeEnd > writeStart);
  const firstSend = new Function('payload', 'c', 'normalizeCouncilSeats',
    source.slice(validateStart, validateEnd) + source.slice(writeStart, writeEnd));
  const seats = [{ provider: ' codex ', model: 'auto', effort: '' }];
  const accepted = [{ provider: 'codex', model: 'auto', effort: '' }];

  const chat = {};
  assert.throws(() => firstSend({ council: true, councilSeats: {} }, chat, normalizeCouncilSeats), /Council/);
  assert.deepEqual(chat, {});
  firstSend({ council: true, councilSeats: seats }, chat, normalizeCouncilSeats);
  assert.deepEqual(chat, { council: true, councilSeats: accepted });
  const councilOff = {};
  firstSend({ councilSeats: seats }, councilOff, normalizeCouncilSeats);
  assert.deepEqual(councilOff, { councilSeats: accepted });
  const existing = {};
  firstSend({ conversationId: 'chat', council: true, councilSeats: seats }, existing, normalizeCouncilSeats);
  assert.deepEqual(existing, {});
  const privateChat = { private: true };
  firstSend({ council: true, councilSeats: seats }, privateChat, normalizeCouncilSeats);
  assert.deepEqual(privateChat, { private: true });
});

test('a model calling model_consult itself is still asked for approval: only the host can pre-approve',async()=>{
  let asked=0;const h=harness({approve:async()=>{asked++;return false;},delegation:()=>({enabled:true,auto:false})});
  await assert.rejects(h.assist.call('model_consult',{provider:'codex',task:'x'},'chat'),/declined/);
  assert.equal(asked,1);
  // Pre-approval never extends to workers with tools.
  await assert.rejects(h.assist.call('model_delegate',{provider:'codex',task:'x'},'chat',{approved:true}),/declined/);
  assert.equal(asked,2);
  const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(main,/assist\.call\([^)]*approved/,'the tool dispatcher must never forward approval');
  assert.match(main,/case 'conversations\.council':/);
  assert.match(main,/c\.council===true&&!privateChat&&!discoveryRun&&!replyReview&&!noteTask&&!scopedClient&&!c\.channel&&!payload\.background&&!scheduledTurn/);
});

test('a usage refresh in flight keeps a current reading available; a stale one stays unverified',()=>{
  const now=new Date().toISOString(),old=new Date(Date.now()-60*60_000).toISOString();
  let status='refreshing',updatedAt=now,stale=false;
  const h=harness({usage:()=>Object.fromEntries(['claude','codex','antigravity'].map(id=>[id,{provider:id,fetchStatus:id==='codex'?status:'ready',stale:id==='codex'?stale:false,updatedAt:id==='codex'?updatedAt:now,windows:[{id:'primary',usedPercent:30}]}]))});
  const codex=()=>h.assist.available().find(item=>item.provider==='codex');
  assert.equal(codex().available,true,'a background refresh must not make a healthy helper unverified');
  updatedAt=old;stale=true;
  assert.equal(codex().available,false);assert.match(codex().reason,/not been verified/);
  status='error';updatedAt=now;stale=true;
  assert.equal(codex().available,false);
});

test('Council seats get host read and research tools, never writes, and only the host can seat one',async()=>{
  assert.ok(COUNCIL_TOOLS.has('conversation_read')&&COUNCIL_TOOLS.has('workspace_read')&&COUNCIL_TOOLS.has('browser_open')&&COUNCIL_TOOLS.has('research_search')&&COUNCIL_TOOLS.has('memory_recall'));
  for(const name of ['workspace_write','workspace_shell','terminal_input','memory_note','memory_forget','ask_user_question','model_consult','model_delegate','app_control','discord_message','desktop_click'])assert.equal(COUNCIL_TOOLS.has(name),false,name);
  assert.ok(DELEGATE_TOOLS.has('workspace_shell'));
  assert.equal(scopeTools(true),COUNCIL_TOOLS);assert.equal(scopeTools(false),DELEGATE_TOOLS);
  assert.deepEqual(councilToolDefinitions([{name:'workspace_write'},{name:'workspace_shell'},{name:'conversation_read'}]).map(tool=>tool.name),['conversation_read']);

  const h=harness();
  await assert.rejects(h.assist.call('model_consult',{provider:'codex',task:'x'},'chat',{council:true}),/Only the host/);
  await assert.rejects(h.assist.call('model_delegate',{provider:'codex',task:'x'},'chat',{approved:true,council:true}),/Only the host/);
  const pending=h.assist.call('model_consult',{provider:'codex',task:'x'},'chat',{approved:true,council:true});
  for(let tries=0;!h.started.length;tries++){if(tries>400)throw Error('the seat never started');await new Promise(resolve=>setTimeout(resolve,5));}
  const scope=h.assist.delegateScope(h.started[0].conversationId);
  assert.ok(scope&&scope.council===true&&scope.tools===true,'a running seat resolves to a council tool scope');
  h.release.forEach(resolve=>resolve());
  const data=JSON.parse((await pending).content[0].text);
  assert.equal(typeof data.toolSteps,'number');
  assert.equal(h.assist.delegateScope(h.started[0].conversationId),null,'the scope ends with the seat');
  assert.equal(h.message.helpers.at(-1).council,true);
});

test('main.mjs scopes seat tool calls to the Council list and lets them through a lean lead',async()=>{
  const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.match(main,/worker\.council\?councilToolDefinitions\(/);
  assert.match(main,/if\(!scopeTools\(worker\.council\)\.has\(name\)/);
  assert.match(main,/\.\.\.\(worker\.council\?\{councilSeat:true\}:\{\}\)/);
  assert.match(main,/if\(lanes\.lean&&!toolContext\.getStore\(\)\?\.councilSeat&&/);
  assert.match(main,/developerInstructions:request\.council\?COUNCIL_INSTRUCTIONS:DELEGATE_INSTRUCTIONS/);
});
