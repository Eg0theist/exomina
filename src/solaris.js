// Pure layout, spatial emitter choreography, and task-constellation state for Solaris.
// Keeps the visual ocean open and balances reading comfort across 32:9, 21:9, 16:9, and narrow windows.
import { LANE_TURNS, duration, laneIndex, taskStrip } from './scene-feed.js';
import { extractMindTimeline, thoughtGist } from './cot-stream.js';
import { helioLaneColor } from './heliograph.js';

export const HOUR = 3600000;

/** 1-hour activity cadence histogram (normalized 0..1 bins) for the Sanctuary pool reflection. */
export function solarisCadence(rows = [], now = Date.now(), bins = 28) {
  const counts = new Array(bins).fill(0);
  const step = HOUR / bins;
  let total = 0;
  for (const row of rows) {
    const at = Date.parse(row?.at || row?.endedAt || row?.startedAt || '');
    if (!Number.isFinite(at)) continue;
    const age = now - at;
    if (age < 0 || age > HOUR) continue;
    const index = Math.min(bins - 1, Math.max(0, bins - 1 - Math.floor(age / step)));
    const weight = row.kind === 'done' ? 1.6 : (row.kind === 'thinking' || row.kind === 'note') ? 1.35 : 0.75;
    counts[index] += weight;
    total++;
  }
  const peak = Math.max(1.6, ...counts);
  return {
    bins: counts.map(value => (value > 0 ? Math.min(1, Math.sqrt(value / peak)) : 0)),
    total,
  };
}

/** Deterministic orbital track descriptors for parallel tasks circling the Celestial Orrery. */
export function solarisOrbits(constellation = []) {
  const list = constellation.slice(0, 6);
  const count = list.length;
  return list.map((task, idx) => {
    const ring = idx % 3;
    const radiusX = 0.178 + ring * 0.048 + (idx >= 3 ? 0.024 : 0);
    const radiusY = radiusX * (0.31 + ring * 0.05);
    const tilt = (idx % 2 === 0 ? -1 : 1) * (0.10 + ring * 0.07);
    const speed = task.status === 'waiting'
      ? 0.28
      : task.status === 'active'
        ? 0.22 - ring * 0.032
        : 0.045;
    const phase = (idx / Math.max(1, count)) * Math.PI * 2 + 0.55;
    return {
      id: task.id,
      title: task.title,
      gist: task.gist || '',
      elapsed: task.elapsed || '',
      status: task.status,
      isResearch: !!task.isResearch,
      color: task.color,
      radiusX,
      radiusY,
      tilt,
      speed,
      phase,
    };
  });
}

/** Responsive spatial tier for Solaris:
 * - ultrawide (32:9 / >=2.35 aspect and >=1600px): constellation left, grand open ocean center, Mind right-center.
 * - wide (16:9 / 21:9, >=1080px): open ocean & tucked constellation left, Mind right.
 * - narrow (<1080px): compact top ribbon, centered Mind over full ocean. */
export function solarisLayout(width = 1920, height = 1080, { hasTasks = false } = {}) {
  const w = Math.max(320, Number(width) || 1920);
  const h = Math.max(320, Number(height) || 1080);
  const aspect = w / h;
  if (w >= 1700 && aspect >= 2.25) {
    return {
      tier: 'ultrawide',
      // Normalized [0..1] WebGL UV coordinates (origin bottom-left in GL, converted from screen space).
      oceanFocus: { x: 0.41, y: 0.52, spreadX: 0.16, spreadY: 0.24 },
      // Soft dark reading sanctuary where the Mind prose sits (screen fraction x, y, half-width, half-height).
      calmRect: { x: 0.77, y: 0.50, rx: 0.21, ry: 0.46 },
    };
  }
  if (w >= 1080) {
    return {
      tier: 'wide',
      oceanFocus: { x: hasTasks ? 0.28 : 0.26, y: 0.54, spreadX: 0.13, spreadY: 0.22 },
      calmRect: { x: 0.72, y: 0.50, rx: 0.27, ry: 0.47 },
    };
  }
  return {
    tier: 'narrow',
    oceanFocus: { x: 0.50, y: 0.22, spreadX: 0.26, spreadY: 0.11 },
    calmRect: { x: 0.50, y: 0.56, rx: 0.47, ry: 0.40 },
  };
}

/** Stable screen-normalized emitter positions (0..1, top-down) for active tasks in the open ocean. */
export function solarisEmitters(tasks = [], layout = solarisLayout()) {
  const { oceanFocus } = layout;
  const list = tasks.slice(0, 6);
  if (!list.length) {
    return [{ id: 'ambient', x: oceanFocus.x, y: oceanFocus.y, kind: 'idle', live: false, hueIndex: 0 }];
  }
  const n = list.length;
  return list.map((task, idx) => {
    const angle = n === 1 ? 0 : (idx / n) * Math.PI * 2 - Math.PI * 0.35;
    const radius = n === 1 ? 0 : 0.72;
    return {
      id: task.id,
      x: Math.min(0.88, Math.max(0.10, oceanFocus.x + Math.cos(angle) * oceanFocus.spreadX * radius)),
      y: Math.min(0.86, Math.max(0.14, oceanFocus.y + Math.sin(angle) * oceanFocus.spreadY * radius)),
      kind: task.kind || 'chat',
      live: task.state === 'running',
      waiting: task.status === 'waiting',
      failed: task.state === 'failed',
      hueIndex: task.laneIndex ?? idx,
    };
  });
}

/** Builds the complete, glanceable Solaris model from live work-hour data. */
export function buildSolarisModel({
  rows = [],
  tasks = [],
  research = null,
  waiting = false,
  selectedId = null,
  focusedId = null,
  colors = {},
  now = Date.now(),
  laneMemory = new Map(),
} = {}) {
  const strip = taskStrip(tasks, rows, now, { recent: HOUR });
  const lanes = laneIndex(strip, rows, laneMemory);
  const accent = colors.accent || '#8ad8f0';
  const laneColors = new Map(
    [...lanes].map(([id, idx]) => [id, helioLaneColor(accent, LANE_TURNS[idx % LANE_TURNS.length])]),
  );

  const constellation = strip.slice(0, 6).map(task => {
    const isResearch = task.kind === 'research' || (research?.conversationId && task.id === research.conversationId);
    const title = isResearch && task.state === 'running'
      ? (research?.task || research?.name || task.title)
      : task.title;
    const isWaiting = waiting && task.id === selectedId;
    const status = isWaiting ? 'waiting' : task.state === 'running' ? 'active' : task.state === 'failed' ? 'failed' : 'done';
    const started = Date.parse(task.startedAt || '');
    const elapsed = task.state === 'running'
      ? (Number.isFinite(started) ? duration(now - started) : 'live')
      : (task.took != null ? duration(task.took) : '');
    const gist = thoughtGist(rows, task.id, 92);
    return {
      ...task,
      title,
      isResearch,
      status,
      elapsed,
      gist,
      laneIndex: lanes.get(task.id) || 0,
      color: laneColors.get(task.id) || accent,
    };
  });

  const focusedTask = constellation.find(item => item.id === focusedId)
    || constellation.find(item => item.status === 'waiting')
    || constellation.find(item => item.id === selectedId && item.status === 'active')
    || constellation.find(item => item.status === 'active')
    || constellation.find(item => item.id === selectedId)
    || constellation[0]
    || null;

  const focusLane = focusedTask?.id || selectedId || rows.at(-1)?.lane || null;
  const mind = extractMindTimeline(rows, focusLane, { now });
  const activeCount = constellation.filter(item => item.state === 'running').length;
  const cadence = solarisCadence(rows, now, 28);
  const orbits = solarisOrbits(constellation);

  return {
    lanes,
    laneColors,
    constellation,
    focusedTask,
    focusLane,
    mind,
    activeCount,
    cadence,
    orbits,
  };
}
