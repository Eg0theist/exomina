import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowRight, Download, FolderOpen, HardDrive, Layers3, LoaderCircle, Search, X } from 'lucide-react';
import { api } from './transport.js';
import SelectableText from './SelectableText.jsx';

const displayError = error => (error?.message || String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const dateLabel = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
function Spinner({ size = 17 }) { return <LoaderCircle size={size} className="spin" aria-hidden="true" />; }

const PROVIDER_LABELS = { chatgpt: 'ChatGPT', codex: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok', exomina: 'Exomina' };
const EXPORT_HELP = [
  ['ChatGPT', 'Settings → Data controls → Export data. The download link arrives by email.', 'https://chatgpt.com/#settings/DataControls'],
  ['Claude', 'Settings → Privacy → Export data. The download link arrives by email.', 'https://claude.ai/settings/data-privacy-controls'],
  ['Gemini', 'Google Takeout → deselect all → choose “My Activity” and keep only “Gemini Apps”.', 'https://takeout.google.com/'],
  ['Grok', 'Your xAI account → Data → download your data.', 'https://accounts.x.ai/'],
];

export function importSummary(result = {}) {
  if (!result.documents) return 'No chats were found in that file. Choose a supported export, or a text or Markdown file from any AI.';
  const noun = result.conversationCount === result.documents ? (result.added === 1 ? 'chat' : 'chats') : (result.added === 1 ? 'item' : 'items');
  return `Imported ${result.added} ${noun} from ${result.source}${result.duplicates ? ` (${result.duplicates} were already here)` : ''}. Your AIs can now look things up in them.`;
}

export function ImportChatsHelp({ onClose, onImport, busy }) {
  return createPortal(<div className="modal-backdrop"><section className="modal wide" role="dialog" aria-modal="true" aria-labelledby="import-help-title"><button className="modal-close icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button><div className="modal-icon"><Download size={23} /></div><h2 id="import-help-title">Bring your chats from other AIs</h2><p>First download your data from the AI you used. Then choose the downloaded file (usually a ZIP) here, and Exomina does the rest. Nothing is sent to an AI while importing.</p><ul className="import-help-list">{EXPORT_HELP.map(([name, steps, url]) => <li key={name}><strong>{name}</strong><span>{steps}</span><a href={url} target="_blank" rel="noopener noreferrer">Open {name}</a></li>)}</ul><p>Use another AI, whether local, open-source or hosted? Save your conversation as a text or Markdown file and import it here. These files become searchable saved context; other export formats need to be supported by Exomina.</p><p className="import-dedupe">Importing the same file twice is safe: chats that are already here are skipped. Your downloaded file is not changed.</p><div className="modal-actions"><button className="secondary-button" onClick={onClose}>Close</button><button className="primary-button" disabled={busy} onClick={onImport}>{busy ? <Spinner size={15} /> : <FolderOpen size={15} />}Choose downloaded file</button></div></section></div>, document.body);
}

export default function ArchivePanel({ summary = {}, act, refresh, busyAction, onModalChange, onNotice, canImport = true, isWeb = false }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null);
  const [record, setRecord] = useState(null);
  const [recordError, setRecordError] = useState('');
  const [recordPending, setRecordPending] = useState(false);
  const recordSession = useRef(null);
  useEffect(() => () => { recordSession.current = null; }, []);
  const [localError, setLocalError] = useState('');
  useEffect(() => { onModalChange(open || !!record); return () => onModalChange(false); }, [open, record, onModalChange]);
  async function archiveAction(name, callback) { setLocalError(''); return act(name, async () => { try { return await callback(); } catch (error) { setLocalError(displayError(error)); throw error; } }); }
  const [lastImport, setLastImport] = useState(null);
  async function importNow() { await archiveAction('archive-import', async () => { const result = await api.invoke('archive.importNow'); if (!result || result.canceled) return; await refresh(); setOpen(false); setFound(null); setLastImport(result); onNotice(importSummary(result)); }); }
  async function search(event) { event.preventDefault(); await archiveAction('archive-search', async () => { const result = await api.invoke('archive.search', { query }); setFound(result); }); }
  function closeRecord() {
    recordSession.current = null;
    setRecord(null); setRecordError(''); setRecordPending(false);
  }
  async function readPage(session, offset) {
    setRecordPending(true); setRecordError('');
    try {
      const result = await api.invoke('archive.read', { id: session.id, ...(offset === undefined ? {} : { offset }) });
      if (recordSession.current !== session) return;
      const next = offset === undefined ? result : { ...result, text: session.record.text + result.text };
      session.record = next; setRecord(next);
    } catch (error) {
      if (recordSession.current === session) setRecordError(displayError(error));
    } finally {
      session.pending = false;
      if (recordSession.current === session) setRecordPending(false);
    }
  }
  function read(item) {
    const session = { id: item.id, record: null, pending: true };
    recordSession.current = session;
    setRecord({ ...item, text: '', loading: true });
    return readPage(session);
  }
  function readMore() {
    const session = recordSession.current;
    if (!session || session.pending || session.record?.nextOffset == null) return;
    session.pending = true;
    return readPage(session, session.record.nextOffset);
  }
  return <section className="archive-panel"><div className="archive-panel-heading"><div><div className="eyebrow">IMPORTED CHATS</div><h2>Your chats from other AIs</h2><p>Bring over conversations from ChatGPT, Claude, Gemini, Grok or any other AI so every AI here can look things up in them.</p></div>{canImport && <div className="archive-import-actions"><button className="primary-button" disabled={!!busyAction || recordPending} onClick={importNow}>{busyAction === 'archive-import' ? <Spinner size={15} /> : <Download size={15} />}Import chats</button><button type="button" className="text-button" onClick={() => { setOpen(true); setLocalError(''); }}>Where do I get my chats?</button></div>}</div>{localError && !open && <p className="inline-error" role="alert">{localError}</p>}{lastImport?.warnings?.length > 0 && <details className="import-warnings"><summary>Details about the last import</summary><ul>{lastImport.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}{summary.documents > 0 ? <><div className="archive-stats"><span><strong>{summary.conversationCount || 0}</strong> conversations</span><span><strong>{(summary.memoryCount || 0) + (summary.instructionsCount || 0)}</strong> saved context records</span><span><strong>{summary.projectCount || 0}</strong> projects</span><span><strong>{summary.artifactCount || 0}</strong> artifact records</span></div><form className="archive-search" onSubmit={search}><div className="search-field"><Search size={15} /><input aria-label="Search imported context" placeholder="Search imported conversations and context…" value={query} onChange={event => setQuery(event.target.value)} /></div><button className="secondary-button" type="submit" disabled={busyAction === 'archive-search'}>{busyAction === 'archive-search' ? <Spinner size={14} /> : <Search size={14} />}Search archive</button></form>{found && <div className="archive-results"><div className="archive-result-count">{found.total} {found.total === 1 ? 'record' : 'records'} found{found.total > found.results.length ? ` · showing ${found.results.length}` : ''}</div>{found.results.length ? found.results.map(item => <button className="archive-result" key={item.id} onClick={() => read(item)}><span className="archive-result-top"><span className="tag">{PROVIDER_LABELS[item.provider] || 'Imported'}</span><span>{item.kind}</span>{item.updatedAt && <time>{dateLabel(item.updatedAt)}</time>}</span><strong>{item.title}</strong>{query.trim() && <p>{item.excerpt}</p>}<span className="archive-result-open">Open record <ArrowRight size={12} /></span></button>) : <p className="archive-no-results">No matching records. Try another phrase.</p>}</div>}<p className="archive-privacy"><HardDrive size={12} />{isWeb ? 'Imported context is stored on your private server. Relevant search results can be shared with your selected AI.' : 'Conversations, projects, and artifact text stay in the local archive. Relevant search results can be shared with your selected AI.'}</p></> : <div className="archive-empty"><Layers3 size={21} strokeWidth={1.5} /><p>{canImport ? 'No chats imported yet. Click Import chats and choose the file you downloaded from your AI.' : 'No imported context is available on this server yet. Import exports from the desktop app.'}</p></div>}
    {open && <ImportChatsHelp busy={!!busyAction || recordPending} onClose={() => setOpen(false)} onImport={importNow} />}
    {record && createPortal(<div className="modal-backdrop"><section className="modal archive-record-modal" role="dialog" aria-modal="true" aria-labelledby="archive-record-title"><button className="modal-close icon-button" onClick={closeRecord} aria-label="Close archive record"><X size={18} /></button><div className="eyebrow">IMPORTED {String(record.kind || 'RECORD').toUpperCase()}</div><h2 id="archive-record-title">{record.title}</h2><div className="archive-record-source"><span>{PROVIDER_LABELS[record.provider] || 'Imported source'}</span>{record.sourceFile && <span title={record.sourceFile}>{record.sourceFile}</span>}{record.updatedAt && <span>{dateLabel(record.updatedAt)}</span>}</div>{record.loading && !recordError ? <div className="archive-record-loading"><Spinner />Opening record…</div> : <SelectableText className="archive-record-text">{record.text}</SelectableText>}{recordError && <p className="inline-error" role="alert">{recordError}</p>}<div className="archive-record-bottom"><span>{record.text?.length || 0} / {record.totalCharacters || record.text?.length || 0} characters</span>{record.nextOffset !== null && record.nextOffset !== undefined && <button className="secondary-button" disabled={recordPending || !!busyAction} onClick={readMore}>{recordPending ? <Spinner size={13} /> : <ArrowDown size={13} />}Load more</button>}<button className="primary-button" onClick={closeRecord}>Done</button></div></section></div>, document.body)}
  </section>;
}
