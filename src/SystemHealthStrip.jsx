import React from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { buildReleasePipeline } from '../desktop/system-health.mjs';
import './system-health.css';

export default function SystemHealthStrip({ updateStatus, issues = [], onNavigate, onSettings }) {
  const pipeline = buildReleasePipeline(updateStatus);
  const go = destination => {
    if (!destination) return;
    if (destination.startsWith('settings:')) onSettings?.(destination.slice('settings:'.length));
    else onNavigate?.(destination);
  };

  return (
    <section className="health-release-strip" aria-label="System health and release pipeline">
      <div className="health-release-head">
        <strong>Release pipeline</strong>
        <span className="health-release-meta">
          {pipeline.installedVersion ? `Running v${pipeline.installedVersion}` : 'Development copy'}
          {pipeline.rollbackAvailable ? ' · Rollback preserved' : ''}
          {!issues.length ? ' · All configured integrations healthy' : ` · ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}`}
        </span>
      </div>
      <ol className="release-pipeline" aria-label="Update stages">
        {pipeline.stages.map(stage => (
          <li key={stage.id} className={`release-stage ${stage.status}`}>
            <span className="release-stage-label">
              <span className="release-stage-dot" aria-hidden="true" />
              {stage.label}
            </span>
            <small title={stage.detail}>{stage.detail}</small>
          </li>
        ))}
      </ol>
      {issues.length > 0 && (
        <div className="health-issues-bar" role="status" aria-label="Integration health notices">
          {issues.map(issue => (
            <button
              key={issue.id}
              type="button"
              className={`health-issue-chip ${issue.severity === 'error' ? 'error' : ''}`}
              title={issue.detail}
              onClick={() => go(issue.destination)}
            >
              <span className="health-dot" aria-hidden="true" />
              <span>{issue.label}</span>
              <ArrowRight size={12} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function HealthQuietPill({ issues = [], onNavigate, onSettings }) {
  if (!issues.length) return null;
  const first = issues[0];
  const hasError = issues.some(item => item.severity === 'error');
  const open = () => {
    if (first.destination.startsWith('settings:')) onSettings?.(first.destination.slice('settings:'.length));
    else onNavigate?.(first.destination);
  };
  return (
    <button
      type="button"
      className={`topbar-health-pill ${hasError ? 'error' : ''}`}
      title={issues.map(item => `${item.label}: ${item.detail}`).join('\n')}
      onClick={open}
    >
      <ShieldCheck size={13} aria-hidden="true" />
      <span>{issues.length === 1 ? first.label : `${issues.length} health notices`}</span>
    </button>
  );
}
