import test from 'node:test';
import assert from 'node:assert/strict';
import { MessagingHub, DiscordBridge } from '../desktop/messaging.mjs';
import { DiscordTasks } from '../desktop/discord-tasks.mjs';
import { interactionToCommand, approvalButtons, parseApprovalButtonId, DISCORD_SLASH_COMMANDS } from '../desktop/discord-interactions.mjs';
import { canAutoApproveLocalUpdate } from '../desktop/update-auto-approval.mjs';
import { PermissionPolicy } from '../desktop/permissions.mjs';
import { AppControl } from '../desktop/app-control.mjs';

function discordFixture() {
  let settings = {
    messaging: {
      discord: {
        enabled: true,
        paired: [
          { id: 'owner', chatKey: 'dm', name: 'Owner' },
          { id: 'other', chatKey: 'other-dm', name: 'Other' },
        ],
        links: {},
      },
    },
  };
  const chats = new Map(), approvals = new Map(), runs = new Map(), sent = [], responses = [], interactionCalls = [], timers = new Map();
  let clock = Date.now(), seq = 0;
  const tasks = new DiscordTasks({
    getChat: id => chats.get(id),
    listChats: () => [...chats.values()],
    getApproval: id => approvals.get(id),
    listApprovals: () => [...approvals.values()],
    respondApproval: async payload => {
      responses.push(payload);
      approvals.delete(payload.id);
      tasks.event({ type: 'approval.resolved', id: payload.id });
      return { approved: payload.decision === 'once' };
    },
    answerQuestion: async () => ({ status: 'answered', deliveryState: 'delivered' }),
    getRun: id => runs.get(id),
    projects: () => [],
    workspace: () => 'default',
    setMode: async () => {},
    stop: id => runs.delete(id),
    now: () => clock,
  });
  const hub = new MessagingHub({
    dataDir: '.',
    encryption: {},
    getSettings: () => settings,
    saveSettings: async patch => { settings = { ...settings, ...patch }; },
    chat: async () => ({ conversationId: 'discord-chat', text: 'done' }),
    usageText: () => 'Usage OK',
    providerFor: () => null,
    tasks,
  });
  Object.assign(tasks.desktopInbox, {
    now: () => clock,
    setTimer: (fn, delay) => { const t = { id: ++seq, at: clock + delay, fn, unref() {} }; timers.set(t.id, t); return t; },
    clearTimer: t => timers.delete(t.id),
  });
  const bridge = {
    applicationId: 'app-123',
    me: { id: 'app-123', username: 'exomina' },
    send: async (chatKey, text, opts) => { sent.push({ chatKey, text, components: opts?.components }); },
    deferInteraction: async (id, token, opts) => { interactionCalls.push({ kind: 'defer', id, token, opts }); },
    replyInteraction: async (id, token, payload) => { interactionCalls.push({ kind: 'reply', id, token, payload }); },
    editInteractionReply: async (appId, token, payload) => { interactionCalls.push({ kind: 'edit', appId, token, payload }); },
    followupInteraction: async (appId, token, payload) => { interactionCalls.push({ kind: 'followup', appId, token, payload }); },
    typing() {},
    stop() {},
  };
  hub.bridges.set('discord', bridge);
  hub.generations.set('discord', 1);

  const desktopChat = { id: 'desktop', title: 'Setup', messages: [] };
  chats.set('desktop', desktopChat);
  runs.set('desktop', {});

  const discordOrigin = { type: 'discord', userId: 'owner', chatKey: 'dm' };
  const discordChat = { id: 'discord-chat', channel: discordOrigin, permissionMode: 'ask', messages: [] };
  chats.set('discord-chat', discordChat);
  settings.messaging.discord.links.dm = 'discord-chat';
  runs.set('discord-chat', { message: { activity: [] } });

  function addApproval(overrides = {}) {
    const req = {
      id: 'req-1',
      conversationId: 'desktop',
      title: 'Restart Exomina to install the update?',
      tool: 'app_restart_to_update',
      kind: 'restart',
      target: 'build-12345678',
      requireConfirmation: true,
      updateApproval: { schema: 1, mode: 'current-user', buildId: 'build-12345678', version: '0.7.174' },
      detail: 'Restart and install build 0.7.174',
      expiresAt: new Date(clock + 300_000).toISOString(),
      ...overrides,
    };
    approvals.set(req.id, req);
    tasks.event({ type: 'approval', ...req });
    return req;
  }

  async function advance(ms) {
    clock += ms;
    for (const t of [...timers.values()]) {
      if (t.at <= clock) { timers.delete(t.id); await t.fn(); }
    }
  }

  return { hub, tasks, approvals, runs, sent, responses, interactionCalls, addApproval, advance };
}

test('Discord slash command parser converts APPLICATION_COMMAND payloads cleanly', () => {
  assert.equal(interactionToCommand({ name: 'approve' }), '/approve');
  assert.equal(interactionToCommand({ name: 'approve', options: [{ name: 'id', value: 'abc-123' }] }), '/approve abc-123');
  assert.equal(interactionToCommand({ name: 'desktop', options: [{ name: 'action', value: 'approve' }, { name: 'id', value: 'a1' }] }), '/desktop approve a1');
  assert.equal(interactionToCommand({ name: 'status' }), '/status');
  assert.equal(interactionToCommand({ name: 'unknown-cmd' }), null);
  assert.ok(DISCORD_SLASH_COMMANDS.some(c => c.name === 'approve' && c.options[0].required === false));
});

test('Discord slash interaction /approve approves a single forwarded desktop update without needing its ID', async () => {
  const f = discordFixture();
  await f.hub.setDesktopInbox('owner');
  f.addApproval({ id: 'upd-1' });
  await f.advance(60_000);
  // Delivery includes both plain /approve hint and Approve/Decline buttons
  const finalMsg = f.sent.at(-1);
  assert.match(finalMsg.text, /Type \/approve/);
  assert.equal(finalMsg.components?.[0]?.components?.length, 2);
  assert.equal(finalMsg.components[0].components[0].custom_id, 'exomina:desktop:approve:upd-1');

  await f.hub.receiveInteraction({
    channel: 'discord',
    interactionId: 'int-1',
    interactionToken: 'tok-1',
    applicationId: 'app-123',
    type: 2,
    chatKey: 'dm',
    userId: 'owner',
    data: { name: 'approve' },
  });
  assert.equal(f.responses.length, 1);
  assert.equal(f.responses[0].id, 'upd-1');
  assert.equal(f.responses[0].decision, 'once');
  assert.ok(f.interactionCalls.some(c => c.kind === 'defer'));
  assert.ok(f.interactionCalls.some(c => c.kind === 'edit' && /Approved once/.test(c.payload.content)));
});

test('Discord Approve button approves once, disables buttons, and rejects duplicates or strangers', async () => {
  const f = discordFixture();
  await f.hub.setDesktopInbox('owner');
  f.addApproval({ id: 'btn-1' });
  await f.advance(60_000);

  // Unpaired / wrong user cannot click Approve
  await f.hub.receiveInteraction({
    channel: 'discord',
    interactionId: 'int-stranger',
    interactionToken: 'tok-s',
    applicationId: 'app-123',
    type: 3,
    chatKey: 'stranger-dm',
    userId: 'stranger',
    data: { custom_id: 'exomina:desktop:approve:btn-1' },
  });
  assert.equal(f.responses.length, 0);

  // Paired owner clicks Approve once
  await f.hub.receiveInteraction({
    channel: 'discord',
    interactionId: 'int-btn',
    interactionToken: 'tok-b',
    applicationId: 'app-123',
    type: 3,
    chatKey: 'dm',
    userId: 'owner',
    data: { custom_id: 'exomina:desktop:approve:btn-1' },
    message: { content: 'Desktop approval btn-1' },
  });
  assert.equal(f.responses.length, 1);
  assert.equal(f.responses[0].id, 'btn-1');
  const edit = f.interactionCalls.find(c => c.kind === 'edit' && c.token === 'tok-b');
  assert.ok(edit);
  assert.equal(edit.payload.components[0].components[0].disabled, true);

  // Clicking again fails closed
  await f.hub.receiveInteraction({
    channel: 'discord',
    interactionId: 'int-btn-2',
    interactionToken: 'tok-b2',
    applicationId: 'app-123',
    type: 3,
    chatKey: 'dm',
    userId: 'owner',
    data: { custom_id: 'exomina:desktop:approve:btn-1' },
  });
  assert.equal(f.responses.length, 1);
});

test('Case-insensitive /Approve, /approve <desktop-id>, and desktopOnly clutter skipping work cleanly', async () => {
  const f = discordFixture();
  await f.hub.setDesktopInbox('owner');
  f.addApproval({ id: 'desk-1' });
  // Add a desktop-only security approval alongside it
  f.addApproval({ id: 'sec-1', tool: 'provider.connect', kind: 'account', title: 'Connect provider', updateApproval: undefined });
  await f.advance(60_000);

  // Bare /Approve (capitalized, plain text) resolves the single approvable desktop update
  await f.hub.receive({ channel: 'discord', chatKey: 'dm', userId: 'owner', name: 'Owner', text: '/Approve' });
  assert.equal(f.responses.length, 1);
  assert.equal(f.responses[0].id, 'desk-1');

  // /approve <desktop-id> also resolves desktop approvals directly without requiring /desktop prefix
  f.addApproval({ id: 'desk-2' });
  await f.advance(60_000);
  await f.hub.receive({ channel: 'discord', chatKey: 'dm', userId: 'owner', name: 'Owner', text: '/approve desk-2' });
  assert.equal(f.responses.length, 2);
  assert.equal(f.responses[1].id, 'desk-2');

  // parseApprovalButtonId rejects malformed IDs
  assert.equal(parseApprovalButtonId('exomina:desktop:approve:valid_1-2')?.id, 'valid_1-2');
  assert.equal(parseApprovalButtonId('exomina:other:approve:id'), null);
  assert.equal(approvalButtons('desktop', 'sec-1', { desktopOnly: true })[0].components.length, 1);
});

test('DiscordBridge syncs slash commands and warns if interactions_endpoint_url is set', async () => {
  const calls = [];
  const statuses = [];
  const bridge = new DiscordBridge({
    token: 'test-token',
    onMessage: () => {},
    onInteraction: () => {},
    onStatus: s => statuses.push(s),
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/applications/@me')) {
        return { ok: true, status: 200, json: async () => ({ id: 'app-9', interactions_endpoint_url: 'https://old.example/interactions' }) };
      }
      return { ok: true, status: 200, json: async () => ([]) };
    },
  });
  bridge.running = true;
  bridge.me = { id: 'app-9', username: 'Exomina' };
  bridge.applicationId = 'app-9';
  await bridge.syncApplicationCommands();
  assert.equal(bridge.commandsSynced, true);
  assert.ok(calls.some(c => c.method === 'PUT' && c.url.endsWith('/applications/app-9/commands')));
  assert.ok(statuses.some(s => /Interactions Endpoint URL/.test(s.interactionsWarning || '')));
});

test('canAutoApproveLocalUpdate enforces strict local, current-user, interactive, Full-access safety boundaries', () => {
  const settings = { permissionMode: 'full', autoApproveLocalUpdates: true, permissionRules: [] };
  const convs = new Map([['chat-1', { id: 'chat-1' }]]);
  const policy = new PermissionPolicy({ getSettings: () => settings, getChatMode: id => convs.get(id)?.permissionMode });
  const base = {
    settings,
    update: { supported: true, available: true, source: 'local', installation: { mode: 'current-user' }, staged: { id: 'build-12345678' }, merge: { required: false } },
    conversationId: 'chat-1',
    policy,
    activeRun: { cancelled: false },
    conversation: convs.get('chat-1'),
  };

  assert.equal(canAutoApproveLocalUpdate(base).allowed, true);
  assert.equal(canAutoApproveLocalUpdate({ ...base, settings: { ...settings, autoApproveLocalUpdates: false } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, update: { ...base.update, source: 'public' } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, update: { ...base.update, installation: { mode: 'protected' } } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, update: { ...base.update, merge: { required: true } } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, activeRun: { cancelled: false, rnd: {} } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, activeRun: { cancelled: false, scheduled: {} } }).allowed, false);
  assert.equal(canAutoApproveLocalUpdate({ ...base, conversation: { id: 'chat-1', background: true } }).allowed, false);

  // Lower chat permission mode blocks auto-approve
  convs.set('chat-ask', { id: 'chat-ask', permissionMode: 'ask' });
  assert.equal(canAutoApproveLocalUpdate({ ...base, conversationId: 'chat-ask', conversation: convs.get('chat-ask') }).allowed, false);

  // Explicit deny rule blocks auto-approve
  settings.permissionRules = [{ id: 'r1', effect: 'deny', tool: 'app_restart_to_update', match: '' }];
  assert.equal(canAutoApproveLocalUpdate(base).allowed, false);
});

test('app_control cannot enable autoApproveLocalUpdates', async () => {
  const state = { settings: { autoApproveLocalUpdates: false }, conversations: [{ id: 'chat-1' }], projects: [], prompts: [] };
  const control = new AppControl({
    getState: () => state,
    check: () => {},
    execute: async () => ({}),
    authorize: async () => true,
  });
  await assert.rejects(
    control.call({ action: 'preview', operation: 'settings.patch', input: { autoApproveLocalUpdates: true } }, 'chat-1'),
    /Unsupported|Unknown|not allowed|Invalid|field/i,
  );
  assert.equal(state.settings.autoApproveLocalUpdates, false);
});
