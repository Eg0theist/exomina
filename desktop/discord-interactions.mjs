// Discord Gateway interaction helpers: slash command registration, command
// parsing, and signed-ticket Approve/Decline button components.

export const DISCORD_SLASH_COMMANDS = [
  {
    name: 'approve',
    description: 'Approve the waiting Exomina request (ID optional when only one is waiting)',
    dm_permission: true,
    options: [
      { type: 3, name: 'id', description: 'Specific approval ID when several are waiting', required: false },
    ],
  },
  {
    name: 'deny',
    description: 'Decline the waiting Exomina request (ID optional when only one is waiting)',
    dm_permission: true,
    options: [
      { type: 3, name: 'id', description: 'Specific approval ID when several are waiting', required: false },
    ],
  },
  { name: 'status', description: 'Show current Exomina task progress and pending approvals', dm_permission: true },
  { name: 'approvals', description: 'Resend pending approvals for this Discord task', dm_permission: true },
  {
    name: 'desktop',
    description: 'Resend or answer forwarded desktop approvals and questions',
    dm_permission: true,
    options: [
      {
        type: 3,
        name: 'action',
        description: 'Action to take on a forwarded desktop request',
        required: false,
        choices: [
          { name: 'approve', value: 'approve' },
          { name: 'deny', value: 'deny' },
          { name: 'answer', value: 'answer' },
        ],
      },
      { type: 3, name: 'id', description: 'Desktop request ID', required: false },
      { type: 3, name: 'answer', description: 'Answer text (when action is answer)', required: false },
    ],
  },
  { name: 'questions', description: 'Resend pending questions for this task', dm_permission: true },
  {
    name: 'answer',
    description: 'Answer a pending Exomina question',
    dm_permission: true,
    options: [
      { type: 3, name: 'id', description: 'Question ID', required: true },
      { type: 3, name: 'response', description: 'Your answer (number or text)', required: true },
    ],
  },
  { name: 'stop', description: 'Stop the active task and clear queued messages', dm_permission: true },
  { name: 'new', description: 'Start a fresh Exomina chat', dm_permission: true },
  { name: 'usage', description: 'Show remaining subscription usage', dm_permission: true },
  {
    name: 'permissions',
    description: 'View or change Discord task permission level',
    dm_permission: true,
    options: [
      {
        type: 3,
        name: 'level',
        description: 'Access level for your Discord tasks',
        required: false,
        choices: [
          { name: 'ask', value: 'ask' },
          { name: 'auto-edit', value: 'auto-edit' },
          { name: 'full', value: 'full' },
          { name: 'read-only', value: 'read-only' },
        ],
      },
    ],
  },
  {
    name: 'project',
    description: 'List or choose a saved project folder for Discord tasks',
    dm_permission: true,
    options: [
      { type: 3, name: 'id', description: 'Project ID or "default"', required: false },
    ],
  },
  {
    name: 'ai',
    description: 'Choose which AI family replies in Discord',
    dm_permission: true,
    options: [
      {
        type: 3,
        name: 'name',
        description: 'AI family',
        required: true,
        choices: [
          { name: 'astra', value: 'astra' },
          { name: 'opus', value: 'opus' },
          { name: 'sol', value: 'sol' },
        ],
      },
    ],
  },
  { name: 'help', description: 'Show Exomina Discord commands', dm_permission: true },
];

const OPTION_ORDER = {
  approve: ['id'],
  deny: ['id'],
  desktop: ['action', 'id', 'answer'],
  answer: ['id', 'response'],
  permissions: ['level'],
  project: ['id'],
  ai: ['name'],
};

const SUPPORTED_SLASH_NAMES = new Set([
  'approve', 'deny', 'status', 'approvals', 'desktop', 'questions',
  'answer', 'stop', 'new', 'usage', 'permissions', 'project', 'ai', 'help', 'start',
]);

/** Converts a Discord APPLICATION_COMMAND payload into canonical slash command text. */
export function interactionToCommand(data) {
  const name = typeof data?.name === 'string' ? data.name.trim().toLowerCase() : '';
  if (!name || !SUPPORTED_SLASH_NAMES.has(name)) return null;
  const rawOptions = Array.isArray(data?.options) ? data.options : [];
  const byName = new Map();
  for (const option of rawOptions) {
    if (!option || typeof option.name !== 'string') continue;
    const value = option.value == null ? '' : String(option.value).trim();
    if (value) byName.set(option.name.toLowerCase(), value);
  }
  const order = OPTION_ORDER[name];
  const args = order
    ? order.map(key => byName.get(key)).filter(Boolean)
    : rawOptions.map(option => (option?.value == null ? '' : String(option.value).trim())).filter(Boolean);
  return args.length ? `/${name} ${args.join(' ')}` : `/${name}`;
}

/** Builds interactive Approve / Decline buttons for an approval message. */
export function approvalButtons(scope, id, { desktopOnly = false } = {}) {
  if (!['task', 'desktop'].includes(scope) || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,70}$/.test(id)) return [];
  const buttons = [];
  if (!desktopOnly) {
    buttons.push({
      type: 2,
      style: 3, // Success (green)
      label: 'Approve once',
      custom_id: `exomina:${scope}:approve:${id}`,
    });
  }
  buttons.push({
    type: 2,
    style: 4, // Danger (red)
    label: 'Decline',
    custom_id: `exomina:${scope}:deny:${id}`,
  });
  return [{ type: 1, components: buttons }];
}

/** Replaces live approval buttons with a single disabled outcome pill. */
export function resolvedApprovalButtons(scope, id, label, { approved = false } = {}) {
  const safeId = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,70}$/.test(id) ? id : 'resolved';
  return [{
    type: 1,
    components: [{
      type: 2,
      style: approved ? 3 : 2,
      label: String(label || 'Resolved').slice(0, 80),
      custom_id: `exomina:${scope}:done:${safeId}`,
      disabled: true,
    }],
  }];
}

const BUTTON_ID_RE = /^exomina:(task|desktop):(approve|deny):([a-zA-Z0-9_-]{1,70})$/;

/** Parses and validates an Exomina approval button custom_id. */
export function parseApprovalButtonId(customId) {
  if (typeof customId !== 'string') return null;
  const match = BUTTON_ID_RE.exec(customId);
  if (!match) return null;
  return { scope: match[1], action: match[2], id: match[3] };
}
