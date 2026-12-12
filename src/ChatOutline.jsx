import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ChevronRight, Ellipsis, Pencil, Pin, PinOff, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react';
import { api } from './transport.js';
import { dayLabel, findOutlineMatches, layoutSections, requestRows, spanLabel } from './chat-outline.js';
import { isComposingKey } from './keyboard-input.js';
import './chat-outline.css';

const AUTO_KEY = 'exomina.outline.auto';
const readAuto = () => { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; } };
const time = value => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
};
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Find the last navigation entry starting above a line a quarter down the chat. */
function readingSection(root, entries) {
  if (!entries.length) return -1;
  if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) return entries.length - 1;
  const first = root.querySelector('[data-message-index]');
  const firstIndex = Number(first?.dataset.messageIndex ?? 0);
  const line = root.getBoundingClientRect().top + root.clientHeight * 0.25;
  let low = 0, high = entries.length - 1, found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const index = entries[middle].index;
    const article = root.querySelector(`[data-message-index="${index}"]`);
    // Very old anchors can be outside the chat's rendered message window.
    if (index < firstIndex || (article && article.getBoundingClientRect().top <= line)) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

function InlineInput({ value, label, onSave, onCancel }) {
  const [text, setText] = useState(value);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return <input ref={ref} className="chat-outline-input" aria-label={label} value={text} maxLength={60}
    onChange={event => setText(event.target.value)}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (text.trim()) onSave(text.trim()); } else if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}
    onBlur={() => { if (text.trim() && text.trim() !== value) onSave(text.trim()); else onCancel(); }} />;
}

/** Rename a section, file it under another or a new topic, or join it with the one before. */
function SectionEditor({ section, topics, canJoin, onSave, onCancel }) {
  const [title, setTitle] = useState(section.title);
  const [topic, setTopic] = useState(section.topic || '');
  const [fresh, setFresh] = useState('');
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const save = () => {
    const changes = [];
    if (title.trim() && title.trim() !== section.title) changes.push({ action: 'renameSection', id: section.id, title: title.trim() });
    if (topic === '__new') { if (fresh.trim()) changes.push({ action: 'newTopicForSection', id: section.id, label: fresh.trim() }); }
    else if (topic !== (section.topic || '')) changes.push({ action: 'setSectionTopic', id: section.id, topic: topic || null });
    if (changes.length) onSave(changes); else onCancel();
  };
  const keys = event => { if (event.key === 'Enter') { event.preventDefault(); save(); } else if (event.key === 'Escape') { event.preventDefault(); onCancel(); } };
  return <div className="chat-outline-edit" onKeyDown={keys}>
    <input ref={ref} className="chat-outline-input" aria-label="Section title" value={title} maxLength={60} onChange={event => setTitle(event.target.value)} />
    <div className="chat-outline-edit-row">
      <select className="chat-outline-select" aria-label="Topic" value={topic} onChange={event => setTopic(event.target.value)}>
        <option value="">No topic</option>
        {topics.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        <option value="__new">New topic…</option>
      </select>
      {topic === '__new' && <input className="chat-outline-input" aria-label="New topic name" placeholder="Topic name" value={fresh} maxLength={32} autoFocus onChange={event => setFresh(event.target.value)} />}
    </div>
    <div className="chat-outline-edit-row end">
      {canJoin && <button type="button" className="chat-outline-mini" title="Join this section with the one before it" onClick={() => onSave([{ action: 'joinPrevious', id: section.id }])}>Join previous</button>}
      <span />
      <button type="button" className="chat-outline-mini" onClick={onCancel}>Cancel</button>
      <button type="button" className="chat-outline-mini primary" onClick={save}>Save</button>
    </div>
  </div>;
}

export default function ChatOutline(props) {
  return <OutlineForChat key={props.chatId} {...props} />;
}

function OutlineForChat({ chatId, messages, scrollRef, replying = false, onJump, onClose }) {
  // During streaming only assistant text changes. Re-index once the reply ends.
  const settled = replying ? null : messages;
  const rows = useMemo(() => requestRows(messages), [settled, messages?.length, messages?.at(-1)?.id]);
  const [recentLimit, setRecentLimit] = useState(60);
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [action, setAction] = useState(null);
  const [auto, setAutoState] = useState(readAuto);
  const [topic, setTopic] = useState('');
  const [query, setQuery] = useState('');
  const [resultLimit, setResultLimit] = useState(60);
  const [managing, setManaging] = useState(false);
  const [editing, setEditing] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const [active, setActive] = useState(-1);
  const searchRef = useRef(null);
  const listRef = useRef(null);
  const mounted = useRef(false);
  const readVersion = useRef(0);
  const progressVersion = useRef(0);
  const attempted = useRef(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    const version = ++readVersion.current;
    const progressAtStart = progressVersion.current;
    try {
      const next = await api.invoke('chat.outline.get', { conversationId: chatId });
      if (!mounted.current || version !== readVersion.current) return;
      setView(next);
      setLoadError('');
      if (progressAtStart === progressVersion.current) setProgress(next?.running || null);
    } catch (cause) {
      if (mounted.current && version === readVersion.current) {
        setLoadError(cause?.message || 'Topics could not load.');
      }
    }
  }, [chatId]);

  useEffect(() => { load(); }, [load, rows.length]);
  useEffect(() => api.onEvent(event => {
    if (!mounted.current || event?.conversationId !== chatId) return;
    if (event.type === 'chat.outline.progress') {
      progressVersion.current++;
      setProgress({ done: event.done, total: event.total });
    } else if (event.type === 'chat.outline.changed') {
      load();
    }
  }), [chatId, load]);

  const working = action === 'generate' || !!progress;
  const generate = useCallback(async (rebuild = false) => {
    setError('');
    setAction('generate');
    try {
      const next = await api.invoke('chat.outline.generate', { conversationId: chatId, rebuild });
      if (mounted.current && next?.incomplete) {
        setError('Some requests could not be titled. Try again later.');
      }
    } catch (cause) {
      if (mounted.current) setError(cause?.message || 'The AI did not answer.');
    } finally {
      if (mounted.current) {
        setProgress(null);
        await load();
        if (mounted.current) setAction(null);
      }
    }
  }, [chatId, load]);

  const outline = view?.outline;
  const sectionCount = outline?.sections.length || 0;
  useEffect(() => {
    if (!auto || !view?.available || loadError || working || action || editing || replying || !view.pending) {
      return;
    }
    if (sectionCount ? view.pending < 4 : view.requests < 2) return;
    // One automatic attempt per request count during this visit.
    if (attempted.current === view.requests) return;
    attempted.current = view.requests;
    generate();
  }, [auto, view, loadError, working, action, editing, replying, sectionCount, generate]);

  const edits = async changes => {
    if (action) return;
    setEditing(null);
    setError('');
    setAction('edit');
    try {
      for (const change of changes) {
        await api.invoke('chat.outline.edit', { conversationId: chatId, edit: change });
        if (mounted.current && change.action === 'mergeTopics') {
          setTopic(current => current === change.from ? change.into : current);
        }
      }
    } catch (cause) {
      if (mounted.current) setError(cause?.message || 'That change was not saved.');
    } finally {
      if (mounted.current) {
        await load();
        if (mounted.current) setAction(null);
      }
    }
  };
  const edit = change => edits([change]);

  const laid = useMemo(() => layoutSections(outline, rows), [outline, rows]);
  const topics = useMemo(() => {
    const counts = new Map();
    for (const section of laid.sections) {
      counts.set(section.topic, (counts.get(section.topic) || 0) + 1);
    }
    return (outline?.topics || [])
      .map((item, index) => ({ ...item, tone: index % 8, count: counts.get(item.id) || 0 }))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.count - a.count);
  }, [outline, laid.sections]);
  const topicInfo = useMemo(() => new Map(topics.map(item => [item.id, item])), [topics]);
  const labels = useMemo(() => new Map(topics.map(item => [item.id, item.label])), [topics]);
  const chosen = topicInfo.get(topic);
  const filter = chosen?.id || '';
  useEffect(() => {
    if (topic && !chosen && !action) setTopic('');
  }, [topic, chosen, action]);

  const searching = !!query.trim();
  useEffect(() => setResultLimit(60), [query, filter]);
  const matches = useMemo(
    () => findOutlineMatches(laid, query, filter, labels), [laid, query, filter, labels],
  );
  const latest = rows.at(-1);
  const entries = useMemo(
    () => laid.pending.length ? [...laid.sections, laid.pending[0]] : laid.sections, [laid],
  );
  useEffect(() => {
    const root = scrollRef?.current;
    if (!root) return undefined;
    // A timer rather than animation frames: frames stop in windows that aren't painted.
    let timer = 0;
    const update = () => {
      timer = 0;
      setActive(readingSection(root, entries));
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(update, 60);
    };
    update();
    root.addEventListener('scroll', schedule, { passive: true });
    return () => {
      root.removeEventListener('scroll', schedule);
      clearTimeout(timer);
    };
  }, [scrollRef, entries]);

  useEffect(() => {
    if (active < 0 || searching) return;
    const box = listRef.current;
    const selector = active === laid.sections.length
      ? '.chat-outline-pending' : `[data-section="${active}"]`;
    const row = box?.querySelector(selector);
    if (!row || box.matches(':hover')) return;
    const rowRect = row.getBoundingClientRect(), boxRect = box.getBoundingClientRect();
    const top = rowRect.top - boxRect.top, bottom = rowRect.bottom - boxRect.top;
    if (top < 0) {
      box.scrollTop += top - 6;
    } else if (bottom > box.clientHeight) {
      // For a group taller than the pane, keep its heading in reach.
      box.scrollTop += Math.min(top, bottom - box.clientHeight + 8);
    }
  }, [active, filter, searching, laid.sections.length]);

  const clearFilters = () => {
    setQuery('');
    setTopic('');
    setEditing(null);
    listRef.current?.scrollTo(0, 0);
    searchRef.current?.focus();
  };
  const setAuto = value => {
    setAutoState(value);
    try { localStorage.setItem(AUTO_KEY, value ? '1' : '0'); } catch {}
  };
  const toggle = id => setOpen(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const status = working
    ? progress?.total > 1
      ? `Titling ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
      : 'Titling…'
    : plural(rows.length, 'request');
  const canTitle = !working && !action && !editing && view?.available && rows.length > 0;
  const pendingCurrent = active === laid.sections.length;
  const recent = laid.pending.slice(-recentLimit);

  const requestList = (list, sectionId) => <ol className="chat-outline-requests">
    {list.map((request, order) => <li key={request.id}>
      <button type="button" className="chat-outline-request" onClick={() => onJump(request.index)}
        title={request.text}>
        <span>{request.text}</span><time>{time(request.at)}</time>
      </button>
      {sectionId && order > 0 && <button type="button" className="chat-outline-mini"
        disabled={!!action} title="Start a new section here"
        aria-label={`Start a new section at: ${request.text}`}
        onClick={() => edit({
          action: 'splitSection', id: sectionId, start: request.id, title: request.text.slice(0, 60),
        })}>Split</button>}
    </li>)}
  </ol>;

  return <aside className="chat-outline" aria-label="Topics in this chat">
    <header className="chat-outline-head">
      <div><strong>Topics</strong><span role="status">{status}</span></div>
      <div className="chat-outline-head-actions">
        {latest && <button type="button" className="chat-outline-mini chat-outline-latest"
          title="Jump to the latest request" onClick={() => onJump(latest.index)}>
          <ArrowDown size={13} aria-hidden="true" /> Latest
        </button>}
        <button type="button" className="icon-button" aria-label="Manage topics"
          title="Manage topics" aria-expanded={managing} onClick={() => {
            setManaging(!managing);
            if (managing && editing?.kind !== 'section') setEditing(null);
          }}><Ellipsis size={17} /></button>
        <button type="button" className="icon-button" aria-label="Close topics" title="Close topics"
          onClick={onClose}><X size={16} /></button>
      </div>
    </header>

    <div className="chat-outline-topics">
      <form className="chat-outline-find" role="search" aria-label="Find in topics"
        onSubmit={event => {
          event.preventDefault();
          if (matches.length) onJump(matches[0].index);
        }}>
        <Search size={15} aria-hidden="true" />
        <input ref={searchRef} className="chat-outline-input" type="search" value={query}
          aria-label="Find sections and requests" placeholder="Find sections and requests…"
          autoComplete="off" spellCheck={false} maxLength={1000}
          onChange={event => {
            setQuery(event.target.value);
            setEditing(null);
            listRef.current?.scrollTo(0, 0);
          }}
          onKeyDown={event => {
            if (isComposingKey(event)) return;
            if (event.key === 'Escape' && (query || topic)) {
              event.preventDefault();
              event.stopPropagation();
              clearFilters();
            }
          }} />
      </form>
      {(topics.length > 0 || !!query) && <div className="chat-outline-filters">
        {topics.length > 0 && <select className="chat-outline-select chat-outline-topic"
          aria-label="Filter by topic" value={filter} onChange={event => {
            setEditing(null);
            setTopic(event.target.value);
            listRef.current?.scrollTo(0, 0);
          }}>
          <option value="">All topics</option>
          {topics.map(item => <option key={item.id} value={item.id}>
            {item.label}{item.pinned ? ' (pinned)' : ''} · {item.count}
          </option>)}
        </select>}
        {(query || filter) && <button type="button" className="chat-outline-mini"
          onClick={clearFilters}>Clear filters</button>}
      </div>}
      {searching && <p className="chat-outline-match-count" role="status">
        {matches.length ? matches.length === 1 ? '1 match' : matches.length + ' matches' : 'No matches'}
      </p>}
    </div>

    {managing && <div className="chat-outline-management">
      <div className="chat-outline-topic-tools">
        <button type="button" className={`chat-outline-auto${auto ? ' on' : ''}`}
          aria-pressed={auto} onClick={() => setAuto(!auto)}>
          <Sparkles size={13} /> Automatic AI titles
        </button>
        <button type="button" aria-label="Retitle with AI"
          title={sectionCount ? 'Retitle the whole chat with AI' : 'Title this chat with AI'}
          disabled={!canTitle} onClick={() => generate(!!sectionCount)}>
          <RefreshCw size={13} /> {sectionCount ? 'Retitle with AI' : 'Title with AI'}
        </button>
        {sectionCount > 0 && laid.pending.length > 0 && <button type="button"
          disabled={!canTitle} onClick={() => generate()}>Title new requests</button>}
      </div>
      {chosen && <div className={`chat-outline-topic-tools tone-${chosen.tone}`}>
        {editing?.kind === 'topic' ? <InlineInput value={chosen.label} label="Topic name"
          onCancel={() => setEditing(null)}
          onSave={label => edit({ action: 'renameTopic', id: chosen.id, label })} />
          : editing?.kind === 'merge' ? <select className="chat-outline-select" autoFocus
            aria-label={`Merge ${chosen.label} into`} defaultValue=""
            onChange={event => {
              if (event.target.value) {
                edit({ action: 'mergeTopics', from: chosen.id, into: event.target.value });
              }
            }} onBlur={() => setEditing(null)}>
            <option value="" disabled>Merge “{chosen.label}” into…</option>
            {topics.filter(item => item.id !== chosen.id).map(item =>
              <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          : <>
            <button type="button" disabled={!!action}
              onClick={() => edit({ action: 'pinTopic', id: chosen.id, pinned: !chosen.pinned })}>
              {chosen.pinned ? <><PinOff size={13} />Unpin</> : <><Pin size={13} />Pin</>}
            </button>
            <button type="button" disabled={!!action}
              onClick={() => setEditing({ kind: 'topic', id: chosen.id })}>
              <Pencil size={13} />Rename
            </button>
            {topics.length > 1 && <button type="button" disabled={!!action}
              onClick={() => setEditing({ kind: 'merge', id: chosen.id })}>Merge into…</button>}
            <button type="button" className="quiet" disabled={!!action}
              aria-label={`Remove topic ${chosen.label}`}
              title="Remove the topic and keep its sections untagged"
              onClick={() => edit({ action: 'removeTopic', id: chosen.id })}><Trash2 size={13} /></button>
          </>}
      </div>}
    </div>}

    {loadError && <p className="chat-outline-error" role="alert">{loadError}
      <button type="button" onClick={load}>Reload topics</button>
    </p>}
    {error && <p className="chat-outline-error" role="alert">{error}</p>}

    <div className="chat-outline-list" ref={listRef}>
      {searching ? <ol className="chat-outline-results">
        {matches.slice(0, resultLimit).map(hit => <li key={`${hit.kind}:${hit.id}`}>
          <button type="button" className={`chat-outline-${hit.kind === 'request' ? 'request' : 'row'} chat-outline-match`}
            onClick={() => onJump(hit.index)} title={hit.text}>
            <span className="chat-outline-title">{hit.text}</span>
            <span className="chat-outline-meta">{hit.context}</span>
          </button>
        </li>)}
        {matches.length > resultLimit && <li><button type="button" className="chat-outline-mini" onClick={()=>setResultLimit(n=>n+60)}>Show more results</button></li>}
      </ol> : <>
        {!rows.length && <p className="chat-outline-empty">No requests yet.</p>}
        {chosen && !chosen.count && <p className="chat-outline-empty">No sections in this topic.</p>}
        {laid.sections.map((section, position) => {
          if (filter && section.topic !== filter) return null;
          const expanded = open.has(section.id);
          const info = topicInfo.get(section.topic);
          const current = position === active;
          const tone = info ? ` tone-${info.tone}` : ' untagged';
          return <section key={section.id} data-section={position}
            className={`chat-outline-section${tone}${current ? ' current' : ''}${expanded ? ' open' : ''}`}>
            {editing?.kind === 'section' && editing.id === section.id
              ? <SectionEditor section={section} topics={topics} canJoin={position > 0}
                onCancel={() => setEditing(null)} onSave={edits} />
              : <div className="chat-outline-row-wrap">
                <button type="button" className="chat-outline-row"
                  aria-current={current ? 'location' : undefined} onClick={() => onJump(section.index)}
                  title={info ? `${section.title} · ${info.label}` : section.title}>
                  <span className="chat-outline-title">{section.title}{section.edited &&
                    <i className="chat-outline-edited" title="Edited by you; AI updates leave it as it is" />}
                  </span>
                  <span className="chat-outline-meta">
                    {current && <strong className="chat-outline-current">Current</strong>}
                    {spanLabel(section.from, section.to)} · {plural(section.requests.length, 'request')}
                    {!filter && info && <b>{info.label}</b>}
                  </span>
                </button>
                <button type="button" className="chat-outline-icon" disabled={!!action}
                  aria-label={`Rename or move ${section.title}`} title="Rename, change topic or join"
                  onClick={() => setEditing({ kind: 'section', id: section.id })}><Pencil size={13} /></button>
                <button type="button" className="chat-outline-icon chevron" aria-expanded={expanded}
                  aria-label={`${expanded ? 'Hide' : 'Show'} requests in ${section.title}`}
                  onClick={() => toggle(section.id)}><ChevronRight size={14} /></button>
              </div>}
            {expanded && requestList(section.requests, section.id)}
          </section>;
        })}
        {recent.length > 0 && !filter && <section className="chat-outline-pending"
          aria-current={pendingCurrent ? 'location' : undefined}>
          <h3>
            {laid.sections.length ? 'Untitled requests'
              : recent[0].day === recent.at(-1).day ? dayLabel(recent[0].day) : 'Recent requests'}
            {pendingCurrent && <strong className="chat-outline-current">Current</strong>}
          </h3>
          {recent.length < laid.pending.length && <p className="chat-outline-recent-note">
            Latest {recent.length} of {plural(laid.pending.length, 'request')} <button type="button" className="chat-outline-mini" onClick={()=>setRecentLimit(n=>n+60)}>Show earlier</button>
          </p>}
          {requestList(recent)}
        </section>}
      </>}
    </div>
  </aside>;
}
