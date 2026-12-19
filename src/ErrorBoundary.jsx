import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import './error-boundary.css';

function errorSummary(error) {
  const message = String(error?.message || error || '').trim();
  if (!message) return '';
  return message.length > 260 ? message.slice(0, 260) + '…' : message;
}

/** Root safety boundary so an unexpected render error never leaves a blank window. */
export class AppErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error: error || new Error('Unexpected display error.') };
  }

  componentDidCatch(error, info) {
    console.error('[Exomina] Unhandled UI render error:', error, info?.componentStack || '');
  }

  retry = () => {
    this.setState({ error: null });
  };

  reload = () => {
    try { window.location.reload(); } catch {}
  };

  render() {
    if (!this.state.error) return this.props.children;
    const detail = errorSummary(this.state.error);
    return (
      <main className="error-boundary-screen" role="alert">
        <section className="error-boundary-card">
          <div className="error-boundary-icon" aria-hidden="true"><AlertTriangle size={22} /></div>
          <h1>Something went wrong displaying Exomina</h1>
          <p>Your chats, memory, and active tasks are still safe. Reload the window to recover.</p>
          {detail && <p className="error-boundary-detail">{detail}</p>}
          <div className="error-boundary-actions">
            <button type="button" className="primary-button" onClick={this.reload}>
              <RefreshCw size={15} /><span>Reload window</span>
            </button>
            <button type="button" className="secondary-button" onClick={this.retry}>
              Try again
            </button>
          </div>
        </section>
      </main>
    );
  }
}

/** Scoped boundary for the active chat pane so one broken message never takes down the sidebar or other chats. */
export class ChatErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error: error || new Error('Could not display this chat.') };
  }

  componentDidCatch(error, info) {
    console.error('[Exomina] Chat view render error:', error, info?.componentStack || '');
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  retry = () => {
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    const detail = errorSummary(this.state.error);
    return (
      <section className="chat-error-boundary" role="alert">
        <div className="error-boundary-card">
          <div className="error-boundary-icon" aria-hidden="true"><AlertTriangle size={20} /></div>
          <h2>This chat ran into a display error</h2>
          <p>Your conversation history is intact. You can retry, switch to another chat in the sidebar, or reload the window.</p>
          {detail && <p className="error-boundary-detail">{detail}</p>}
          <div className="error-boundary-actions">
            <button type="button" className="primary-button" onClick={this.retry}>
              <RefreshCw size={14} /><span>Try again</span>
            </button>
            {this.props.onNewChat && (
              <button type="button" className="secondary-button" onClick={() => { this.setState({ error: null }); this.props.onNewChat(); }}>
                Start new chat
              </button>
            )}
            <button type="button" className="text-button" onClick={() => { try { window.location.reload(); } catch {} }}>
              Reload window
            </button>
          </div>
        </div>
      </section>
    );
  }
}
