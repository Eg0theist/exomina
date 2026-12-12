import React from 'react';
import { ArrowRight, CheckCircle2, Clock, Folder, Sparkles } from 'lucide-react';
import './morning-strip.css';

function relativeTime(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.round(diff / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export default function MorningStrip({ strip, onOpenChat, onNavigate, onSettings, onLibraryTab, onReviewApproval }) {
  if (!strip) return null;
  const changed = strip.verifiedChanged || [];
  const waiting = strip.waitingOnYou || [];
  const resume = strip.resume || [];
  if (!changed.length && !waiting.length && !resume.length) return null;

  const trigger = action => {
    if (!action) return;
    if (action.type === 'chat' && action.conversationId) onOpenChat?.({ id: action.conversationId });
    else if (action.type === 'approval') onReviewApproval?.(action.approvalId);
    else if (action.type === 'settings') onSettings?.(action.section || 'general');
    else if (action.type === 'library') onLibraryTab?.(action.tab || 'projects');
    else if (action.type === 'navigate') onNavigate?.(action.page || 'chat');
  };

  const columns = [
    changed.length > 0 && 'changed',
    waiting.length > 0 && 'waiting',
    resume.length > 0 && 'resume',
  ].filter(Boolean);

  const gridClass = columns.length === 1 ? 'morning-strip single-col' : columns.length === 2 ? 'morning-strip compact-grid' : 'morning-strip';

  return (
    <section className={gridClass} aria-label="Morning strip">
      {changed.length > 0 && (
        <div className="morning-column" aria-label="Verified and changed">
          <div className="morning-column-head">
            <span><CheckCircle2 size={12} style={{ verticalAlign: '-1px', marginRight: 5 }} aria-hidden="true" />Verified &amp; changed</span>
            <span className="morning-count">{changed.length}</span>
          </div>
          <ul className="morning-list">
            {changed.slice(0, 4).map(item => (
              <li key={item.id}>
                <button type="button" className="morning-item" onClick={() => trigger(item.action)}>
                  <span className="morning-item-body">
                    <strong>{item.title}</strong>
                    <small>{item.detail}{item.at ? ` · ${relativeTime(item.at)}` : ''}</small>
                  </span>
                  <span className="morning-item-action">{item.action?.label || 'Open'}<ArrowRight size={12} aria-hidden="true" /></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {waiting.length > 0 && (
        <div className="morning-column" aria-label="Waiting on you">
          <div className="morning-column-head">
            <span><Clock size={12} style={{ verticalAlign: '-1px', marginRight: 5 }} aria-hidden="true" />Waiting on you</span>
            <span className="morning-count">{waiting.length}</span>
          </div>
          <ul className="morning-list">
            {waiting.slice(0, 4).map(item => (
              <li key={item.id}>
                <button type="button" className={`morning-item ${item.severity || ''}`} onClick={() => trigger(item.action)}>
                  <span className="morning-item-body">
                    <strong>{item.title}</strong>
                    <small>{item.detail}</small>
                  </span>
                  <span className="morning-item-action">{item.action?.label || 'Review'}<ArrowRight size={12} aria-hidden="true" /></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {resume.length > 0 && (
        <div className="morning-column" aria-label="Resume work">
          <div className="morning-column-head">
            <span><Sparkles size={12} style={{ verticalAlign: '-1px', marginRight: 5 }} aria-hidden="true" />Resume</span>
            <span className="morning-count">{resume.length}</span>
          </div>
          <ul className="morning-list">
            {resume.slice(0, 4).map(chat => (
              <li key={chat.id}>
                <button type="button" className="morning-item" onClick={() => onOpenChat?.({ id: chat.id })}>
                  <span className="morning-item-body">
                    <strong>{chat.title}</strong>
                    <small>
                      {chat.status === 'working' ? 'Working now' : chat.status === 'waiting' ? 'Needs your input' : relativeTime(chat.updatedAt) || 'Saved chat'}
                      {chat.projectName ? ` · ${chat.projectName}` : ''}
                      {chat.folder ? <> · <Folder size={10} style={{ verticalAlign: '-1px' }} aria-hidden="true" /> {chat.folder}</> : ''}
                    </small>
                  </span>
                  <span className="morning-item-action">Resume<ArrowRight size={12} aria-hidden="true" /></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
