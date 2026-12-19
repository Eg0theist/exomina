import { parseChatLink, normalizeLocalFileLink } from '../desktop/chat-links.mjs';
import { toolActivityTitle } from '../desktop/activity-visibility.mjs';
import { parseThoughtBeats } from './cot-stream.js';

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:$|[?#])/i;
const NOTABLE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|mp4|webm|mov|wav|mp3|html?|pdf|svg|md|json|csv|exe|cmd)$/i;
const MD_LINK_RE = /(!?)\[([^\]\n]{1,140})\]\(([^)\n]{2,1200})\)/g;
const BARE_PATH_RE = /(?:^|[\s(`"'[])((?:[A-Za-z]:[\\/][^\s`"'<>()[\]]+|\.\/[^\s`"'<>()[\]]+))/g;

export function isImagePath(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const cleaned = value.trim().replace(/^<(.*)>$/, '$1');
  if (/^https?:\/\//i.test(cleaned)) return false;
  return IMAGE_EXT_RE.test(cleaned);
}

export function basenameOf(value) {
  const cleaned = String(value || '').replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts.at(-1) || cleaned;
}

function normalizeRefKey(value) {
  return String(value || '')
    .trim()
    .replace(/^file:\/{2,3}/i, '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .toLowerCase();
}

function firstLine(text, max = 180) {
  const line = String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(part => part.trim())
    .find(Boolean) || '';
  const plain = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, '') + '…';
}

/** Extract markdown images, file links and bare local media/artifact paths from prose. */
export function extractVisualReferences(text, { stepId = null, at = null } = {}) {
  const source = String(text || '');
  if (!source) return [];
  const items = [];
  const seen = new Set();

  const pushRef = ({ rawTarget, label, isImage, excerpt }) => {
    const cleaned = String(rawTarget || '').trim().replace(/^<(.*)>$/, '').replace(/[),.;:!?]+$/, '');
    if (!cleaned) return;
    const link = parseChatLink(cleaned);
    if (!link) return;
    const key = link.kind === 'file' ? 'file:' + normalizeRefKey(link.path) : 'url:' + link.url.toLowerCase();
    if (seen.has(key)) return;
    const image = isImage || (link.kind === 'file' && isImagePath(link.path));
    if (!image && link.kind === 'file' && !NOTABLE_FILE_EXT_RE.test(link.path)) return;
    if (!image && link.kind !== 'file') return;
    seen.add(key);
    items.push({
      id: `auto:${stepId || 'reply'}:${items.length}`,
      kind: image ? 'preview' : 'artifact',
      title: label?.trim() || basenameOf(link.path || cleaned),
      detail: excerpt || '',
      path: link.kind === 'file' ? cleaned : '',
      url: link.kind === 'web' ? link.url : '',
      auto: true,
      attention: image,
      stepId,
      updatedAt: at || null,
    });
  };

  const excerpt = firstLine(source, 160);
  MD_LINK_RE.lastIndex = 0;
  let match;
  while ((match = MD_LINK_RE.exec(source))) {
    pushRef({ rawTarget: match[3], label: match[2], isImage: match[1] === '!', excerpt });
  }
  BARE_PATH_RE.lastIndex = 0;
  while ((match = BARE_PATH_RE.exec(source))) {
    pushRef({ rawTarget: match[1], label: '', isImage: false, excerpt });
  }
  return items;
}

function normalizeNativePlan(steps = []) {
  const latest = steps.findLast(step => step?.kind === 'native' && step.native?.kind === 'plan' && !step.native.omitted);
  if (!latest?.native?.steps?.length) return [];
  return latest.native.steps
    .map((entry, index) => ({
      id: `plan-${index}`,
      label: String(entry?.text || entry?.step || '').trim(),
      status: entry?.status === 'completed' ? 'done'
        : entry?.status === 'inProgress' || entry?.status === 'in_progress' ? 'active'
        : entry?.status === 'blocked' ? 'blocked' : 'pending',
    }))
    .filter(item => item.label);
}

/** Combine explicit task_brief updates with auto-extracted plans, previews, notes,
 * follow-ups, questions and Chain-of-Thought beats for the sticky strip and Task Board. */
export function deriveTaskBoard(message, { running = false, now = Date.now() } = {}) {
  if (!message || message.role !== 'assistant') {
    return {
      hasContent: false,
      running: false,
      phase: '',
      summary: '',
      liveGist: '',
      steps: [],
      stepCounts: { done: 0, total: 0, active: 0 },
      highlights: [],
      attentionHighlights: [],
      followups: [],
      openFollowupsCount: 0,
      blockedFollowupsCount: 0,
      openQuestions: [],
      notes: [],
      beats: [],
      elapsedMs: null,
      updatedAt: null,
    };
  }

  const activity = Array.isArray(message.activity) ? message.activity : [];
  const brief = message.taskBrief && typeof message.taskBrief === 'object' ? message.taskBrief : null;
  const { beats } = parseThoughtBeats(activity, { now });

  const notes = activity
    .filter(step => step?.kind === 'note' && String(step.text || '').trim())
    .map(step => {
      const text = String(step.text || '').trim();
      const refs = extractVisualReferences(text, { stepId: step.id, at: step.endedAt || step.startedAt || null });
      return {
        id: step.id,
        text,
        excerpt: firstLine(text, 180),
        at: step.endedAt || step.startedAt || null,
        refs,
      };
    });

  // Steps: prefer explicit task_brief steps; fall back to native provider plan.
  const steps = Array.isArray(brief?.steps) && brief.steps.length
    ? brief.steps.map(item => ({ ...item }))
    : normalizeNativePlan(activity);
  const stepCounts = {
    done: steps.filter(item => item.status === 'done').length,
    active: steps.filter(item => item.status === 'active').length,
    total: steps.length,
  };

  // Highlights: explicit task_brief items first, followed by deduplicated auto-surfaced previews/files.
  const highlights = [];
  const seenKeys = new Set();
  const markSeen = item => {
    if (item.assetId) seenKeys.add('asset:' + item.assetId);
    if (item.path) seenKeys.add('file:' + normalizeRefKey(item.path));
    if (item.url) seenKeys.add('url:' + item.url.toLowerCase());
  };
  const isSeen = item => (item.assetId && seenKeys.has('asset:' + item.assetId))
    || (item.path && seenKeys.has('file:' + normalizeRefKey(item.path)))
    || (item.url && seenKeys.has('url:' + item.url.toLowerCase()));

  for (const item of brief?.highlights || []) {
    if (!item?.id || !item?.title) continue;
    const normalizedPath = item.path ? (normalizeLocalFileLink(item.path) || item.path) : '';
    const hasBriefStep = activity.some(step => step?.kind === 'brief' && step.highlightId === item.id);
    const entry = {
      ...item,
      ...(normalizedPath ? { path: normalizedPath } : {}),
      auto: false,
      isImage: Boolean(item.assetId || isImagePath(normalizedPath || item.path)),
      stepId: hasBriefStep || item.attention ? 'brief:' + item.id : null,
    };
    highlights.push(entry);
    markSeen(entry);
  }

  for (const [index, attachment] of (message.attachments || []).entries()) {
    if (!attachment?.id || !['image', 'video'].includes(attachment.kind)) continue;
    const entry = {
      id: `auto:asset:${attachment.id}`,
      kind: 'preview',
      title: attachment.name || `${attachment.kind === 'video' ? 'Generated video' : 'Image'} ${index + 1}`,
      detail: '',
      assetId: attachment.id,
      attachment,
      auto: true,
      attention: attachment.kind === 'image',
      isImage: attachment.kind === 'image',
      updatedAt: message.finishedAt || message.startedAt || null,
    };
    if (!isSeen(entry)) {
      highlights.push(entry);
      markSeen(entry);
    }
  }

  for (let i = notes.length - 1; i >= 0; i--) {
    for (const ref of notes[i].refs) {
      if (isSeen(ref)) continue;
      const entry = { ...ref, isImage: isImagePath(ref.path) };
      highlights.push(entry);
      markSeen(entry);
    }
  }
  if (message.content) {
    for (const ref of extractVisualReferences(message.content, { stepId: null, at: message.finishedAt || null })) {
      if (isSeen(ref)) continue;
      const entry = { ...ref, isImage: isImagePath(ref.path) };
      highlights.push(entry);
      markSeen(entry);
    }
  }

  // Sort highlights so explicit attention items and latest visual previews rise to the top.
  const orderedHighlights = [...highlights].sort((a, b) => {
    const score = item => (item.auto ? 0 : 4) + (item.attention ? 2 : 0) + (item.isImage ? 1 : 0);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0);
  });
  const attentionHighlights = orderedHighlights.filter(item => item.attention || item.isImage);

  const followups = (Array.isArray(message.followups) ? message.followups : []).map(item => {
    const taskStatus = item.taskStatus || 'pending';
    const isOpen = !['handled', 'blocked', 'cancelled'].includes(taskStatus);
    const isBlocked = taskStatus === 'blocked';
    return {
      id: item.id,
      text: String(item.text || 'Attached files').trim(),
      excerpt: firstLine(item.text || 'Attached files', 120),
      status: item.status || 'sending',
      taskStatus,
      summary: item.summary || '',
      answer: item.answer || '',
      createdAt: item.createdAt || item.deliveredAt || null,
      isOpen,
      isBlocked,
    };
  });
  const openFollowupsCount = followups.filter(item => item.isOpen).length;
  const blockedFollowupsCount = followups.filter(item => item.isBlocked).length;

  const openQuestions = (Array.isArray(message.questions) ? message.questions : [])
    .filter(group => ['waiting', 'open'].includes(group?.status))
    .map(group => ({
      id: group.id,
      header: group.questions?.[0]?.header || 'Question',
      question: firstLine(group.questions?.[0]?.question || 'Needs your input', 120),
      requireAnswer: group.requireAnswer === true,
    }));

  const latestBeat = beats.at(-1);
  const liveGist = latestBeat?.heading
    ? firstLine(latestBeat.heading, 110)
    : latestBeat?.body
      ? firstLine(latestBeat.body.split(/\n{2,}/).at(-1) || latestBeat.body, 110)
      : '';

  const activeStep = steps.find(item => item.status === 'active');
  const runningTool = running ? activity.findLast(step => step?.kind === 'tool' && step.status === 'running') : null;
  const phase = brief?.phase
    || activeStep?.label
    || (running && liveGist)
    || (runningTool ? toolActivityTitle(runningTool) : '')
    || (running ? 'Working on your task' : '');
  const summary = brief?.summary || notes.at(-1)?.excerpt || '';

  const startMs = Date.parse(message.startedAt || '');
  const endMs = running ? now : Date.parse(message.finishedAt || '');
  const elapsedMs = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs ? endMs - startMs : null;

  const hasContent = Boolean(
    running
    || brief?.phase
    || brief?.summary
    || steps.length > 0
    || orderedHighlights.length > 0
    || followups.length > 0
    || openQuestions.length > 0
    || notes.length >= 2
    || beats.length >= 2
  );

  return {
    hasContent,
    running,
    phase,
    summary,
    liveGist,
    steps,
    stepCounts,
    highlights: orderedHighlights,
    attentionHighlights,
    followups,
    openFollowupsCount,
    blockedFollowupsCount,
    openQuestions,
    notes,
    beats,
    elapsedMs,
    updatedAt: brief?.updatedAt || notes.at(-1)?.at || latestBeat?.at || message.finishedAt || message.startedAt || null,
  };
}
