import {mainWindowVisibility} from './window-activity.js';

const STREAM_EVENTS = new Set([
  'chat.started', 'chat.delta', 'chat.segment', 'chat.activity', 'chat.complete', 'chat.error',
]);

export function subscribeWorkStream({id, includeThinking = false, ...options}) {
  const payload = includeThinking ? {id, includeThinking: true} : {id};
  return subscribeSnapshot(options, 'conversations.work', payload, 5000,
    event => event.conversationId === id && STREAM_EVENTS.has(event.type));
}

export function subscribeResearchStatus(options) {
  return subscribeSnapshot(options, 'rnd.view', {scope: 'work'}, 15000,
    event => event.type === 'rnd.changed');
}

/** One read at a time, with an immediate refresh when the window returns. */
function subscribeSnapshot({
  invoke, onEvent, publish, unavailable, visibility = mainWindowVisibility,
  setTimer = setTimeout, clearTimer = clearTimeout,
}, method, payload, pollMs, relevant) {
  let closed = false, pending = false, polling = false;
  let timer, queuedDelay, generation = 0;
  const clear = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };
  const visible = () => !closed && visibility.isVisible();

  function schedule(delay, fallback = false) {
    if (!visible()) {
      return;
    }
    if (pending) {
      queuedDelay = Math.min(queuedDelay ?? delay, delay);
      return;
    }
    // A burst keeps its first refresh deadline. Activity advances a fallback poll.
    if (timer !== undefined && !polling && delay !== 0) {
      return;
    }
    clear();
    polling = fallback;
    timer = setTimer(load, delay);
  }

  async function load() {
    timer = undefined;
    if (!visible()) {
      return;
    }
    pending = true;
    const started = generation;
    const current = () => started === generation && visible();
    try {
      const next = await invoke(method, payload);
      if (current()) {
        publish(next);
      }
    } catch {
      if (current()) {
        unavailable();
      }
    } finally {
      pending = false;
      const delay = queuedDelay;
      queuedDelay = undefined;
      schedule(delay ?? pollMs, delay === undefined);
    }
  }

  const off = onEvent(event => {
    if (event.type === 'transport.reconnected') {
      schedule(0);
    } else if (relevant(event)) {
      schedule(180);
    }
  });
  const unsubscribe = visibility.subscribe(shown => {
    if (shown) {
      schedule(0);
    } else {
      generation++;
      queuedDelay = undefined;
      clear();
    }
  });
  schedule(0);

  return () => {
    closed = true;
    clear();
    off?.();
    unsubscribe();
  };
}
