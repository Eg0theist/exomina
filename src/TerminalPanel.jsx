import React, {useCallback, useEffect, useRef, useState} from 'react';
import {LoaderCircle, Play, RefreshCw, Square, Terminal, X} from 'lucide-react';
import {api} from './transport.js';
import {agentCommandRows} from '../desktop/agent-commands.mjs';
import './terminal-panel.css';
import TerminalScreen from './TerminalScreen.jsx';
import TaskWorkspace from './TaskWorkspace.jsx';
import useTerminalPanelSize from './useTerminalPanelSize.js';
// Floating panels copy the owner's styles before a terminal engine may load.
// Keep this small sheet eager so first-open-in-float has the same cascade.
import '@xterm/xterm/css/xterm.css';

const live=new Set(['authorizing','running','stopping']);
const labels={authorizing:'Checking permission',running:'Running',stopping:'Stopping',stopped:'Stopped',complete:'Completed',error:'Failed',denied:'Not allowed','timed-out':'Timed out','output-limited':'Output limit reached',unconfirmed:'Result not confirmed',unknown:'Result not confirmed',recorded:'Recorded',done:'Completed'};
const message=error=>String(error?.message||error||'The terminal could not complete this request.').replace(/^Error invoking remote method ['"]studio:invoke['"]: (?:Error: )?/,'');

// Each effect setup owns a different ticket, including StrictMode replay.
// A completed action keeps its original ticket; it never borrows a later visit.
function useTerminalLifetime(){
  const current=useRef(null);
  useEffect(()=>{const ticket={};current.current=ticket;return()=>{current.current=null;};},[]);
  return current;
}

function InteractiveSessions({conversationId,sessions=[],owner,focus='',onShow,onRefresh,onError}){
  const [selected,setSelected]=useState(focus),[opening,setOpening]=useState(false);
  const lifetime=useTerminalLifetime();
  const visible=sessions.filter(session=>session.owner===owner),session=visible.find(item=>item.id===selected)||visible.findLast(item=>item.status==='running')||visible.at(-1);
  // A reopened shell is always the user's, so reopening an AI session puts the
  // new shell under Interactive sessions. Show it there instead of leaving the
  // old stopped session (and its button) in view as if nothing happened.
  const reopened=session&&sessions.findLast(item=>item.restoredFrom===session.id&&live.has(item.status));
  const open=async(startIn,restore)=>{
    const ticket=lifetime.current;if(!ticket)return;
    setOpening(true);
    try{
      const value=await api.invoke('terminal.open',{conversationId,...(startIn?{startIn}:{}),...(restore?{restore}:{})});
      if(lifetime.current!==ticket)return;
      await onRefresh();
      if(lifetime.current!==ticket)return;
      if(value.owner&&value.owner!==owner)onShow?.(value.id);else setSelected(value.id);
    }catch(error){if(lifetime.current===ticket)onError(message(error));}
    finally{if(lifetime.current===ticket)setOpening(false);}
  };
  const action=async(method,extra={})=>{
    const ticket=lifetime.current;if(!ticket)return;
    try{await api.invoke(method,{conversationId,id:session.id,...extra});if(lifetime.current===ticket)await onRefresh();}
    catch(error){if(lifetime.current===ticket)onError(message(error));}
  };
  return <div className="terminal-live-sessions">
    <div className="terminal-live-toolbar">{owner==='user'&&<><button type="button" className="secondary-button" disabled={opening} onClick={()=>open()} title="Start PowerShell in your Windows user folder">{opening?<LoaderCircle size={13} className="spin"/>:<Play size={13}/>}New interactive session</button><button type="button" className="text-button" disabled={opening} onClick={()=>open('workspace')}>Open in workspace</button></>}{!!visible.length&&<label>Session<select aria-label={`${owner==='agent'?'Agent':'Your'} terminal session`} value={session?.id||''} onChange={event=>setSelected(event.target.value)}>{visible.map(item=><option key={item.id} value={item.id}>{item.title} · {item.status}</option>)}</select></label>}{session&&<><span className="terminal-session-owner">{owner==='agent'?'Shared with AI':'Your session'} · {session.backend||session.status}</span><button type="button" className="text-button" disabled={session.status!=='running'} onClick={()=>action('terminal.input',{text:'\u0003'})}>Ctrl+C</button><button type="button" className="text-button" disabled={!live.has(session.status)} onClick={()=>action('terminal.close')}><Square size={12}/>Close session</button></>}</div>
    {session?<>{session.error&&<p className="inline-error">{session.error}</p>}<TerminalScreen key={session.id} conversationId={conversationId} session={session} onError={onError}/></>:<p className="terminal-empty">{owner==='agent'?'No shared AI terminal sessions yet. For interactive work, the AI can open one with terminal_open; it appears here for you to view and control.':'New sessions start in your Windows user folder. Choose Open in workspace to start in this chat’s project folder. Working folder, environment and interactive programs persist within each session.'}</p>}
    {session&&!live.has(session.status)&&session.cwd&&<p className="terminal-context">Last folder: <strong>{session.cwd}</strong> {reopened?<button type="button" className="text-button" onClick={()=>reopened.owner===owner?setSelected(reopened.id):onShow?.(reopened.id)}>Reopened · show new session</button>:<button type="button" className="text-button" disabled={opening} onClick={()=>open(undefined,session.id)} title="Start a new PowerShell in the folder this session was last in. Programs, history and variables do not carry over.">{opening?<LoaderCircle size={12} className="spin"/>:<RefreshCw size={12}/>}Reopen here</button>}</p>}
    <details className="terminal-session-details"><summary>Session details{session?` · ${session.status}`:''}</summary>
    {session&&<p className="terminal-context">Started in <strong>{session.startDirectory||session.workspace}</strong> · {session.status}{Number.isInteger(session.exitCode)?` · exit ${session.exitCode}`:''}{session.editor?' · '+session.editor:''}</p>}
    {session?.status==='running'&&<label className="terminal-context"><input type="checkbox" aria-label="Keep terminal running after Exomina closes" checked={!!session.keepAlive} onChange={event=>action('terminal.keep',{enabled:event.target.checked})}/>Keep running after Exomina closes</label>}
    {session?.storageWarning&&<p className="inline-error" role="status">Execution metadata could not be saved: {session.storageWarning}</p>}
    <p className="terminal-context">{owner==='agent'?'You and the AI type into the same approved session.':'The initial approval covers all input in this session.'} Closing this panel keeps it running. Close session ends the process tree. Kept sessions reconnect after an app restart and recheck input permissions. On Windows, updates keep running sessions open. A crash or computer restart ends the shells; their recent output stays readable and Reopen here starts a new shell in the last folder.</p>
    </details>
  </div>;
}

function NativeTerminals({conversationId,onError}){
  const [value,setValue]=useState({entries:[],detail:''}),lifetime=useTerminalLifetime(),request=useRef(0);
  const refresh=useCallback(async()=>{
    const ticket=lifetime.current;if(!ticket)return;
    const serial=++request.current;
    try{const next=await api.invoke('terminal.native.list',{conversationId});if(lifetime.current===ticket&&request.current===serial)setValue(next);}
    catch(error){if(lifetime.current===ticket&&request.current===serial)onError(message(error));}
  },[conversationId,onError]);
  useEffect(()=>{const ticket=lifetime.current;const read=()=>{if(lifetime.current===ticket)refresh();};read();const timer=setInterval(read,5000);return()=>clearInterval(timer);},[refresh]);
  const stop=async id=>{
    const ticket=lifetime.current;if(!ticket)return;
    try{await api.invoke('terminal.native.stop',{conversationId,id});if(lifetime.current===ticket)await refresh();}
    catch(error){if(lifetime.current===ticket)onError(message(error));}
  };
  return <div className="terminal-native"><div className="terminal-live-toolbar"><strong>Native provider terminals</strong><button type="button" className="text-button" onClick={refresh}><RefreshCw size={12}/>Refresh native terminals</button></div><p className="terminal-context">{value.detail}</p>{value.entries.map(entry=><article className="terminal-entry terminal-native-entry" key={entry.id}><pre>{entry.command}<br/>{entry.workspace}</pre><button type="button" className="text-button" onClick={()=>stop(entry.id)}><Square size={12}/>Stop native terminal</button></article>)}{value.truncated&&<p className="terminal-context">Showing the first 50 native terminals.</p>}</div>;
}

function CommandOutput({entry,direct=false,onStop}){
  const statusLabel=direct?(entry.status==='complete'?'Process exited':entry.status==='error'?(Number.isInteger(entry.exitCode)?'Process exited':'Command failed'):labels[entry.status]):labels[entry.status];
  return <article className={`terminal-entry status-${entry.status}`} data-terminal-id={entry.id}>
    <div className="terminal-entry-head"><strong>{direct?'Your command':entry.provider}</strong><span role="status">{live.has(entry.status)&&<LoaderCircle size={12} className="spin"/>}{statusLabel||entry.status}{Number.isInteger(entry.exitCode)?` · exit ${entry.exitCode}`:''}</span>{direct&&live.has(entry.status)&&<button type="button" className="text-button" disabled={entry.status==='stopping'} onClick={()=>onStop(entry.id)}><Square size={12}/>Stop command</button>}</div>
    {entry.command?<pre className="terminal-command" aria-label="Command"><code>{entry.command}</code></pre>:<p className="terminal-context">The runtime did not include the command in this receipt.</p>}
    {direct&&<p className="terminal-context" title={entry.workspace}>{entry.workspace}</p>}
    {entry.output&&<pre className="terminal-output" tabIndex={0} aria-label="Command output">{entry.output}</pre>}
    {entry.outputTruncated&&<p className="terminal-context">Output shown here was shortened to keep this panel bounded.</p>}
    {entry.error&&<p className="inline-error">{entry.error}</p>}
    {!direct&&entry.permission&&<p className="terminal-context">{entry.permission}</p>}
    {!direct&&entry.detail&&<p className="terminal-context">{entry.detail}</p>}
    {!entry.output&&!entry.error&&<p className="terminal-context">{entry.status==='authorizing'?'Follow the current permission controls to authorize this command.':entry.status==='running'?'Waiting for output…':'No output was reported.'}</p>}
  </article>;
}

export default function TerminalPanel({conversationId,messages=[],running=false,onStopAgent,onClose,onDraft,fill=false}){
  const [tab,setTab]=useState('interactive'),[timeout,setTimeoutSeconds]=useState(60),sizing=useTerminalPanelSize(fill,tab,conversationId);
  const agentRows=agentCommandRows(messages,{running}),input=useRef(null);
  useEffect(()=>{if(tab==='direct')input.current?.focus({preventScroll:true});},[tab]);
  return <section ref={sizing.ref} className={`terminal-panel${fill?' is-fill':''}`} style={sizing.style} aria-label="Terminal">
    {!fill&&<div className="terminal-panel-resizer" {...sizing.handleProps}/>}
    <div className="terminal-panel-head"><strong><Terminal size={16}/>Terminal</strong><span>Advanced</span><button type="button" className="icon-button" aria-label="Close terminal" onClick={onClose}><X size={16}/></button></div>
    <div role="tablist" aria-label="Terminal views" className="terminal-tabs"><button type="button" role="tab" id="terminal-interactive-tab" aria-controls="terminal-interactive" aria-selected={tab==='interactive'} onClick={()=>setTab('interactive')}>Interactive sessions</button><button type="button" role="tab" id="terminal-direct-tab" aria-controls="terminal-direct" aria-selected={tab==='direct'} onClick={()=>setTab('direct')}>Direct commands</button><button type="button" role="tab" id="terminal-agent-tab" aria-controls="terminal-agent" aria-selected={tab==='agent'} onClick={()=>setTab('agent')}>Agent commands{agentRows.length?` (${agentRows.length})`:''}</button></div>
    <TerminalConversation key={conversationId} conversationId={conversationId} agentRows={agentRows} input={input} timeout={timeout} onTimeout={setTimeoutSeconds} running={running} onStopAgent={onStopAgent} onDraft={onDraft} tab={tab} onTab={setTab}/>
  </section>;
}

function TerminalConversation({conversationId,agentRows,input,timeout,onTimeout,running,onStopAgent,onDraft,tab,onTab}){
  const [state,setState]=useState({workspace:'',entries:[],sessions:[]}),[command,setCommand]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[stoppingAgent,setStoppingAgent]=useState(false);
  // Editing away and back to the same text still creates a newer unsent draft.
  const lifetime=useTerminalLifetime(),request=useRef(0),commandRevision=useRef(0),starting=useRef(false);
  const refresh=useCallback(async()=>{
    const ticket=lifetime.current;if(!ticket)return;
    const serial=++request.current;
    try{const value=await api.invoke('terminal.list',{conversationId});if(lifetime.current===ticket&&serial===request.current){setState(value);setError('');}}
    catch(failure){if(lifetime.current===ticket&&serial===request.current)setError(message(failure));}
  },[conversationId]);
  useEffect(()=>{
    const ticket=lifetime.current;refresh();
    return api.onEvent(event=>{if(lifetime.current===ticket&&event.type==='terminal.changed'&&(event.conversationId||null)===(conversationId||null))refresh();});
  },[conversationId,refresh]);
  const run=async event=>{
    event.preventDefault();if(starting.current||!command.trim())return;
    const ticket=lifetime.current;if(!ticket)return;
    const revision=commandRevision.current;
    // Acquire before React commits busy, so repeated submit events share one start.
    starting.current=true;
    setBusy(true);setError('');
    try{await api.invoke('terminal.start',{conversationId,command,timeoutSeconds:timeout});if(lifetime.current===ticket){if(commandRevision.current===revision)setCommand('');await refresh();}}
    catch(failure){if(lifetime.current===ticket)setError(message(failure));}
    finally{if(lifetime.current===ticket){starting.current=false;setBusy(false);}}
  };
  const stop=async id=>{
    const ticket=lifetime.current;if(!ticket)return;
    try{await api.invoke('terminal.stop',{conversationId,id});if(lifetime.current===ticket)await refresh();}
    catch(failure){if(lifetime.current===ticket)setError(message(failure));}
  };
  const stopAgent=async()=>{
    const ticket=lifetime.current;if(!ticket||!onStopAgent)return;
    setStoppingAgent(true);
    try{await onStopAgent();}
    catch(failure){if(lifetime.current===ticket)setError(message(failure));}
    finally{if(lifetime.current===ticket)setStoppingAgent(false);}
  };
  const reportError=useCallback(error=>{if(lifetime.current)setError(error);},[]);
  const [focus,setFocus]=useState(''),show=id=>{if(lifetime.current){setFocus(id);onTab('interactive');}};
  return <>
    {error&&<p className="inline-error" role="alert">{error}</p>}
    <div className="terminal-panel-body">
    {tab==='interactive'?<div role="tabpanel" id="terminal-interactive" className="terminal-tabpanel" aria-labelledby="terminal-interactive-tab"><InteractiveSessions key={focus} conversationId={conversationId} sessions={state.sessions} owner="user" focus={focus} onShow={show} onRefresh={refresh} onError={reportError}/></div>:tab==='direct'?<div role="tabpanel" id="terminal-direct" aria-labelledby="terminal-direct-tab">
      <p className="terminal-context">Run a bounded PowerShell command using this chat’s permission level and rules. Each direct command starts a fresh process. Use Interactive sessions for persistent shells and interactive programs.</p>
      <p className="terminal-workspace"><strong>Working folder</strong><code>{state.workspace||'No workspace available'}</code></p>
      <form className="terminal-command-form" onSubmit={run}><label htmlFor="terminal-command">PowerShell command</label><textarea id="terminal-command" ref={input} value={command} maxLength={16000} rows={3} spellCheck={false} placeholder="Get-ChildItem" onChange={event=>{commandRevision.current++;setCommand(event.target.value);}} onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();event.currentTarget.form.requestSubmit();}}}/><div><label>Time limit <select aria-label="Command time limit" value={timeout} onChange={event=>onTimeout(Number(event.target.value))}><option value={30}>30 seconds</option><option value={60}>60 seconds</option><option value={120}>2 minutes</option></select></label><button type="button" className="text-button" onClick={refresh}><RefreshCw size={13}/>Refresh</button><button type="submit" className="secondary-button" disabled={busy||!command.trim()||!state.workspace}>{busy?<LoaderCircle size={13} className="spin"/>:<Play size={13}/>}Run command</button></div></form>
      <p className="terminal-context">Commands run with your Windows account’s permissions. Up to 20 recent transcripts across all chats stay in memory until Exomina closes; copy output into chat when you want the AI to use it. A zero exit code reports process completion, without verifying its effects. Closing this panel keeps running commands active until they finish or reach their time limit.</p>
      <div className="terminal-history" aria-label="Direct command history">{state.entries.length?state.entries.slice().reverse().map(entry=><CommandOutput key={entry.id} entry={entry} direct onStop={stop}/>):<p className="terminal-empty">No direct commands in this chat yet.</p>}</div>
    </div>:<div role="tabpanel" id="terminal-agent" className="terminal-tabpanel" aria-labelledby="terminal-agent-tab">
      <InteractiveSessions conversationId={conversationId} sessions={state.sessions} owner="agent" onShow={show} onRefresh={refresh} onError={reportError}/>
      <NativeTerminals conversationId={conversationId} onError={reportError}/>
      <div className="terminal-agent-intro"><p className="terminal-context">Command receipts below are reported by the provider and can be shortened. Internal provider terminals are separate from the shared sessions above; their input is not exposed by the provider protocol.</p>{running&&onStopAgent&&<button type="button" className="secondary-button" disabled={stoppingAgent} onClick={stopAgent}><Square size={13}/>{stoppingAgent?'Stopping task…':'Stop agent task'}</button>}</div>
      {running&&<p className="terminal-context">Stop agent task ends this chat’s active task and shared AI sessions. Supported native terminals can be stopped individually above; providers that supply command receipts only use whole-task Stop.</p>}
      <div className="terminal-history" aria-label="Agent command history">{agentRows.length?agentRows.slice().reverse().map(entry=><CommandOutput key={entry.id} entry={entry}/>):<p className="terminal-empty">No agent command activity was reported in this chat.</p>}</div>
    </div>}
    <TaskWorkspace key={conversationId} conversationId={conversationId} running={running} onDraft={onDraft}/>
    </div>
  </>;
}
