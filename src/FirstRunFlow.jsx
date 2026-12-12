import React from 'react';
import { ArrowRight, Check, FolderOpen, KeyRound, Layers3, Sparkles } from 'lucide-react';
import { firstRunSteps } from '../desktop/first-run.mjs';
import './first-run.css';

export { firstRunSteps };

const STARTER_TASKS = [
  { label: 'Organise my project folder', prompt: 'Inspect my chosen folder and give me a short overview of what is inside and how we could organise it.' },
  { label: 'Draft or polish text', prompt: 'Help me tighten and clarify a piece of writing. Ask me to paste the draft first.' },
  { label: 'Plan a weekly workflow', prompt: 'Help me set up one simple recurring checklist or project workflow in Exomina.' },
];

export default function FirstRunFlow({
  connections = [],
  workspace = '',
  conversations = [],
  dismissed = false,
  onConnections,
  onChooseFolder,
  onIdea,
  onOpenLibrary,
  onDismiss,
}) {
  const state = firstRunSteps({ connections, workspace, conversations, dismissed });
  if (!state.shouldShow) return null;

  return (
    <section className="first-run-flow" aria-label="60-second setup">
      <div className="first-run-head">
        <div>
          <h2>Get going in 60 seconds</h2>
          <p>Four quick steps: connect one AI, pick one folder, finish one real task, and see where your work lives.</p>
        </div>
        <span className="first-run-progress">{state.completedCount} of {state.total} ready</span>
      </div>

      <ol className="first-run-steps">
        {state.steps.map(step => (
          <li key={step.id} className={`first-run-step ${step.done ? 'done' : ''} ${state.activeStep === step.id ? 'active' : ''}`}>
            <div className="first-run-step-top">
              <span className="first-run-step-badge" aria-hidden="true">
                {step.done ? <Check size={12} /> : step.number}
              </span>
              <span>{step.title}</span>
            </div>
            <p>{step.detail}</p>
            <div className="first-run-step-actions">
              {step.id === 'connect' && !step.done && onConnections && (
                <button type="button" className="primary-button small" onClick={onConnections}>
                  <KeyRound size={13} />Connect AI
                </button>
              )}
              {step.id === 'folder' && onChooseFolder && (
                <button type="button" className={step.done ? 'text-button' : 'secondary-button small'} onClick={onChooseFolder}>
                  <FolderOpen size={13} />{step.done ? 'Change folder' : 'Choose folder'}
                </button>
              )}
              {step.id === 'task' && !step.done && onIdea && STARTER_TASKS.slice(0, 2).map(starter => (
                <button key={starter.label} type="button" className="secondary-button small" onClick={() => onIdea(starter.prompt)}>
                  <Sparkles size={12} />{starter.label}
                </button>
              ))}
              {step.id === 'tomorrow' && (
                <>
                  {onOpenLibrary && (
                    <button type="button" className="text-button" onClick={onOpenLibrary}>
                      <Layers3 size={13} />Open Library<ArrowRight size={12} />
                    </button>
                  )}
                  {onDismiss && (
                    <button type="button" className="text-button" onClick={onDismiss}>
                      Hide checklist
                    </button>
                  )}
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
