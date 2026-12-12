// Structures raw provider thinking into readable thought beats and builds a
// tool-free Mind timeline shared by normal chat and the Solaris no-HUD view.

const AMBIENT_VERBS = {
  read: 'reading files',
  write: 'editing files',
  execute: 'running checks',
  search: 'searching',
  web: 'checking the web',
  browser: 'reading a page',
  desktop: 'inspecting the screen',
  memory: 'recalling context',
  image: 'inspecting visuals',
  agent: 'consulting a helper',
  app: 'updating app state',
  tool: 'checking details',
};

const cleanHeading = value => String(value || '')
  .replace(/^\s*#{1,6}\s+/, '')
  .replace(/^\*\*|\*\*$/g, '')
  .replace(/[:.\s]+$/, '')
  .trim();

const firstClause = (value, max = 110) => {
  const line = String(value || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(part => part.trim())
    .find(Boolean) || '';
  const plain = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.55 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, '') + '…';
};

/** Splits one raw thinking text into structured {heading, body} sections when the
 * model emits bold/markdown subheadings inside a single long thought block. */
export function splitThoughtSections(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const blocks = text.split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
  const sections = [];
  let current = null;
  const headingLine = /^(?:#{1,6}\s+(.+)|\*\*([^*\n]{3,120})\*\*[:.]?)$/;

  for (const block of blocks) {
    const lines = block.split('\n');
    const first = lines[0].trim();
    const match = first.match(headingLine);
    if (match) {
      const heading = cleanHeading(match[1] || match[2]);
      const rest = lines.slice(1).join('\n').trim();
      current = { heading, body: rest ? [rest] : [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { heading: '', body: [block] };
      sections.push(current);
    } else {
      current.body.push(block);
    }
  }
  return sections
    .map(section => ({ heading: section.heading, body: section.body.join('\n\n').trim() }))
    .filter(section => section.heading || section.body);
}

const stepSpan = (step, now) => {
  const start = Date.parse(step?.startedAt || '');
  if (!Number.isFinite(start)) return null;
  if (step.status === 'running') return Math.max(0, now - start);
  const end = Date.parse(step?.endedAt || step?.at || '');
  return Number.isFinite(end) && end >= start ? end - start : null;
};

/** Converts raw activity steps (from a message or work stream) into readable
 * Chain-of-Thought beats, counting silent background tools between beats instead
 * of surfacing raw tool rows. */
export function parseThoughtBeats(steps = [], { now = Date.now() } = {}) {
  const beats = [];
  let pendingTools = 0;

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    if (!step) continue;
    if (step.kind === 'tool') {
      pendingTools++;
      continue;
    }
    if (step.kind !== 'thinking') continue;
    const text = String(step.text || '').trim();
    const live = step.live === true || step.status === 'running';
    if (!text && !live) continue;

    const sections = text ? splitThoughtSections(text) : [{ heading: '', body: '' }];
    const durationMs = stepSpan(step, now);

    sections.forEach((section, subIndex) => {
      const isFirst = subIndex === 0;
      const isLast = subIndex === sections.length - 1;
      beats.push({
        id: sections.length > 1 ? `${step.id || index}:${subIndex}` : String(step.id || `thought-${index}`),
        heading: section.heading,
        body: section.body,
        raw: [section.heading, section.body].filter(Boolean).join('\n\n'),
        live: live && isLast,
        at: step.at || step.endedAt || step.startedAt || null,
        durationMs: isFirst ? durationMs : null,
        toolsBefore: isFirst ? pendingTools : 0,
      });
    });
    pendingTools = 0;
  }
  return { beats, trailingTools: pendingTools };
}

/** Short one-line gist of the newest thinking beat or prose for glanceable cards. */
export function thoughtGist(rows = [], lane = null, max = 96) {
  const own = lane ? rows.filter(row => row.lane === lane) : rows;
  const lastThought = own.findLast(row => row.kind === 'thinking' && row.text?.trim());
  if (lastThought) {
    const sections = splitThoughtSections(lastThought.text);
    const tail = sections.at(-1);
    if (tail?.heading) return firstClause(tail.heading, max);
    if (tail?.body) {
      const paragraphs = tail.body.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
      return firstClause(paragraphs.at(-1) || tail.body, max);
    }
  }
  const lastPlan = own.findLast(row => row.kind === 'plan' && row.label);
  if (lastPlan?.live) return firstClause(lastPlan.label, max);
  const lastNote = own.findLast(row => row.kind === 'note' && row.text?.trim());
  if (lastNote) return firstClause(lastNote.text, max);
  const liveTool = own.findLast(row => row.kind === 'tool' && row.live);
  if (liveTool) return AMBIENT_VERBS[liveTool.category] || 'working through details';
  return '';
}

/** Extracts a calm, tool-free Mind timeline for one task lane in Solaris.
 * Keeps thinking beats, prose updates/answers, plan progress, completion seals,
 * and genuine problems, while folding routine tools into silent ambient rhythm. */
export function extractMindTimeline(rows = [], lane = null, { now = Date.now() } = {}) {
  const own = lane ? rows.filter(row => row.lane === lane) : rows;
  const items = [];
  let silentTools = 0;
  let totalTools = 0;
  let activeVerb = '';
  let latestPlan = null;

  for (let index = 0; index < own.length; index++) {
    const row = own[index];
    if (!row) continue;

    if (row.kind === 'tool') {
      totalTools++;
      const problem = ['error', 'denied', 'stopped'].includes(row.status);
      if (row.live) {
        activeVerb = AMBIENT_VERBS[row.category] || AMBIENT_VERBS.tool;
      }
      if (problem) {
        items.push({
          id: row.id || `prob-${index}`,
          kind: 'problem',
          status: row.status,
          text: row.label || 'An action encountered a problem.',
          at: row.at || null,
          toolsBefore: silentTools,
        });
        silentTools = 0;
      } else {
        silentTools++;
      }
      continue;
    }

    if (row.kind === 'plan') {
      latestPlan = {
        label: row.label || '',
        steps: Array.isArray(row.planSteps) ? row.planSteps : [],
        live: row.live === true,
      };
      continue;
    }

    if (row.kind === 'thinking') {
      const text = String(row.text || '').trim();
      const live = row.live === true || row.status === 'running';
      if (!text && !live) continue;
      const sections = text ? splitThoughtSections(text) : [{ heading: '', body: '' }];
      const durationMs = stepSpan(row, now);
      sections.forEach((section, subIndex) => {
        const isFirst = subIndex === 0;
        const isLast = subIndex === sections.length - 1;
        items.push({
          id: sections.length > 1 ? `${row.id || index}:${subIndex}` : String(row.id || `t-${index}`),
          kind: 'thought',
          heading: section.heading,
          body: section.body,
          live: live && isLast,
          at: row.at || null,
          durationMs: isFirst ? durationMs : null,
          toolsBefore: isFirst ? silentTools : 0,
        });
      });
      silentTools = 0;
      continue;
    }

    if (row.kind === 'note' && row.text?.trim()) {
      const isReply = typeof row.id === 'string' && row.id.endsWith(':text');
      items.push({
        id: row.id || `note-${index}`,
        kind: isReply ? 'reply' : 'update',
        text: row.text.trim(),
        live: row.live === true,
        status: row.status || 'recorded',
        at: row.at || null,
        toolsBefore: silentTools,
      });
      silentTools = 0;
      continue;
    }

    if (row.kind === 'status' && row.text?.trim() && ['error', 'denied', 'stopped', 'running'].includes(row.status)) {
      items.push({
        id: row.id || `status-${index}`,
        kind: row.status === 'running' ? 'update' : 'problem',
        status: row.status,
        text: row.text.trim(),
        at: row.at || null,
        toolsBefore: silentTools,
      });
      silentTools = 0;
      continue;
    }

    if (row.kind === 'done') {
      items.push({
        id: row.id || `done-${index}`,
        kind: 'done',
        status: row.status || 'done',
        title: row.title || row.source || '',
        took: row.took ?? null,
        at: row.at || null,
        toolsBefore: silentTools,
      });
      silentTools = 0;
    }
  }

  return {
    items,
    plan: latestPlan,
    activeVerb,
    totalTools,
    trailingTools: silentTools,
    hasThoughts: items.some(item => item.kind === 'thought' && (item.heading || item.body)),
  };
}
