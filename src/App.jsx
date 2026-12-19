import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import MemoryCaptureControl, { MemoryContextControl } from './MemoryCaptureControl.jsx';
import ChatMemorySettings from './ChatMemorySettings.jsx';
import MemoryNotes from './MemoryNotes.jsx';
import MemoryContextDialog from './MemoryContextDialog.jsx';
import { createMemoryAddDraft, MEMORY_NOTE_MAX_BYTES, normalizeMemoryDraft } from './memory-add-draft.js';
import Modal from './Modal.jsx';
import SelectableText from './SelectableText.jsx';
import MessageImages from './MessageImages.jsx';
import FollowupReplies, { guardLabel } from './FollowupReplies.jsx';
import HudQuestions from './HudQuestions.jsx';
import HudActivity from './HudActivity.jsx';
import { ChatErrorBoundary } from './ErrorBoundary.jsx';
import { QuestionDraftContext, needsQuestionAnswer } from './QuestionCards.jsx';
import { timelineFlowMessage } from './question-flow.js';
import { questionAnswerDisplayMessages } from '../desktop/question-answer-display.mjs';
import QuestionPopup from './QuestionPopup.jsx';
import ConnectorForm from './ConnectorForm.jsx';
import { AttachmentDraft, MessageFiles, fileBase64 } from './ChatAttachments.jsx';
import { mediaAttachment, mergeChatAsset } from './image-assets.js';
import { createDraftStore, updateDraft, restoreDraft, moveDraft } from './chat-drafts.js';
import DraftRecovery, {DraftRecoverySettings} from './DraftRecovery.jsx';
import {returnQueuedFollowup,queuedFollowupStatus} from './queued-followups.js';
import { appendDictationText, recoverDictationText } from '../desktop/dictation.mjs';
import {quotePaste} from './quote-paste.js';
import { createLargePasteAttachment, largePasteNotice } from './large-paste.js';
import { isComposingKey } from './keyboard-input.js';
import { createPortal } from 'react-dom';
import BrandMark from './BrandMark.jsx';
import WindowHeader, { hasWindowHeader } from './WindowHeader.jsx';
import ProviderConnections, { DEFAULT_PROVIDERS, ProviderMark, providerReady, providerModeLabel } from './ProviderConnections.jsx';
import ProviderSignIn from './ProviderSignIn.jsx';
import BrowserConnection from './BrowserConnection.jsx';
import AppAnalysis from './AppAnalysis.jsx';
import CouncilSeatsPicker from './CouncilSeatsPicker.jsx';
import { AdvancedMcp } from './McpSetupPanels.jsx';
import ArchivePanel, { importSummary, ImportChatsHelp } from './ArchivePanel.jsx';
import ToolsPage from './ToolsPage.jsx';
export { importSummary, ImportChatsHelp };
import SidebarNav from './SidebarNav.jsx';
import QuickNavigation from './QuickNavigation.jsx';
import ReplyCritique from './ReplyCritique.jsx';
import WorkspaceMap from './WorkspaceMap.jsx';
import { Users, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Blocks, Brain, Check, ChevronDown, ChevronRight, CircleHelp, Eye, ShieldAlert, Download, ExternalLink, FileCode2, Folder, FolderOpen, Globe2, LayoutList, ListTree, HardDrive, KeyRound, Layers3, ListPlus, LoaderCircle, LockKeyhole, Menu, MessageSquare, Monitor, Moon, Orbit, Paperclip, Plus, RefreshCw, Search, Settings2, ShieldCheck, Sparkles, Square, StickyNote, Sun, Terminal, Trash2, Unplug, X, Zap } from 'lucide-react';

import { api, isDesktop, signOut } from './transport.js';
import {mainWindowVisibility} from './window-activity.js';
import CloudSettings, { syncLabel } from './CloudSettings.jsx';
import RemoteSettings from './RemoteSettings.jsx';
import HostedTools from './HostedTools.jsx';
import ModelPicker from './ModelPicker.jsx';
import ModelSettings from './ModelSettings.jsx';
import { normalizeModelPreferences, providerVisible, preferredModel, modelVisible } from '../desktop/model-preferences.mjs';
import DataExport from './DataExport.jsx';
import PairedDevices from './PairedDevices.jsx';
import ChatSidebar from './ChatSidebar.jsx';
import Scratchpad from './Scratchpad.jsx';
import Workbench, {PromptSuggestions} from './Workbench.jsx';
import ComposerCommandHelp from './ComposerCommandHelp.jsx';
import {parseComposerCommand} from '../desktop/composer-commands.mjs';
import Tutorials, {TUTORIALS,TutorialGuide} from './Tutorials.jsx';
import GithubConnection from './GithubConnection.jsx';
import ChatFind from './ChatFind.jsx';
import ChatOutline from './ChatOutline.jsx';
import TaskBoardPanel, { TaskBriefStrip } from './TaskBoard.jsx';
import IssueInboxStrip from './IssueInboxStrip.jsx';
import ChatSearchExcerpt, { useChatSearchReveal } from './ChatSearchExcerpt.jsx';
import { findTextMatches } from './chat-search.js';
import {requestLibrarySearch} from './library-search-request.js';
import {conversationSummary} from '../desktop/library-view.mjs';
import { officialLoginUrl } from '../desktop/provider-auth.mjs';
import RecoveryAudit from './RecoveryAudit.jsx';
import LocalStorageSettings from './LocalStorageSettings.jsx';
import DiskSpaceSettings from './DiskSpaceSettings.jsx';
import OlderLibraryCard from './OlderLibraryCard.jsx';
import Markdown, { CopyButton } from './Markdown.jsx';
import ReplyExport from './ReplyExport.jsx';
import AssistantText from './AssistantText.jsx';
import ComposerDraft, {
  ATTACHMENT_FEEDBACK_ID, ComposerAttachmentStatus, DraftPresence, useComposerAttachmentFeedback,
} from './ComposerDraft.jsx';
import useMessageWindow from './useMessageWindow.js';
import { stripNextPrompt } from '../desktop/next-prompt.mjs';
import { PROVIDER_PRIVACY, temporarySupported } from '../desktop/privacy.mjs';
import './privacy.css';
import './chat-memory-delete.css';
import './import-chats.css';
import { ApprovalCard, PermissionPicker as PermissionPickerBase, PermissionSettings, modeInfo } from './PermissionControls.jsx';
import AppearanceSettings from './AppearanceSettings.jsx';
import {createAppearanceUpdates} from './appearance-updates.js';
import { patchConversations, shallowSame } from './patch-conversations.js';
import MatrixRainBase from './MatrixRain.jsx';
import PalimpsestBase from './Palimpsest.jsx';
import NightshiftBase from './Nightshift.jsx';
import HeliographBase from './Heliograph.jsx';
import FathomBase from './Fathom.jsx';
import SolarisBase from './Solaris.jsx';
import RaptureBase from './Rapture.jsx';
import SkynetBase from './Skynet.jsx';
import SceneThemeBase from './SceneTheme.jsx';
import {useLiveThemes,watchLiveThemes} from './live-themes.js';
import { applyAppearance, watchArtworkFrame } from './appearance.js';
import useChatScroll from './useChatScroll.js';
import BrowserTabs from './BrowserTabs.jsx';
import BrowserFeedback from './BrowserFeedback.jsx';
import FeatureBuildCard from './FeatureBuildCard.jsx';
import FeatureLibrary from './FeatureLibrary.jsx';
import {FeaturePanelButton,FeatureDock,FeaturePage} from './FeatureDock.jsx';
import useFeatureSurfaces from './useFeatureSurfaces.js';
import { browserAddressUrl } from '../desktop/browser-address.mjs';
import { createChatEventBuffer } from './chat-event-buffer.js';
import { createCoalescedRefresh } from './coalesced-refresh.js';
import useBrowserResize from './useBrowserResize.js';
import './browser-panel.css';
import HelperContribution from './HelperContribution.jsx';
import {mergeHelperActivity} from '../desktop/helper-activity.mjs';
import { parseChatLink } from '../desktop/chat-links.mjs';
import { parseAppDestination } from '../desktop/app-destinations.mjs';
import { THEMES, normalizeAppearance } from '../desktop/themes.mjs';
import SpellcheckSettings from './SpellcheckSettings.jsx';
import UpdateSettings from './UpdateSettings.jsx';
import UpdateButton from './UpdateButton.jsx';
import {buildIdentity} from './build-label.js';
import SoundSettings from './SoundSettings.jsx';
import VoiceControlsBase, { useVoice, VoiceStatus, VoiceSettings } from './VoiceControls.jsx';
import ActivityTimeline from './ActivityTimeline.jsx';
import ComposerOptions from './ComposerOptions.jsx';
import TaskStart, { TaskActions } from './TaskStart.jsx';
import TaskRefinements from './TaskRefinements.jsx';
import { CHECK_TASK_REQUEST, REPEAT_TASK_REQUEST } from '../desktop/task-guide.mjs';
import { notify } from './sounds.js';
import { UsageBanner, UsageSettings, UsageSidebar } from './Usage.jsx';
import { createUsageUpdates } from './usage-updates.js';
import {refreshAppState,createSettingsActions} from './app-settings-actions.js';
import SafetyLimits from './SafetyLimits.jsx';
import Extensions from './Extensions.jsx';
import FeatureControls from './FeatureControls.jsx';
import ToolUpdates from './ToolUpdates.jsx';
import Recommendations from './Recommendations.jsx';
import { AmbitionBar, FurtherActions } from './Ambition.jsx';
import PersonalizationSettings from './PersonalizationSettings.jsx';
import Companion from './Companion.jsx';
import LibraryBackup from './LibraryBackup.jsx';
import MemoryEvidence from './MemoryEvidence.jsx';
import {createChatReadUpdates,readChatDetail} from './chat-read-updates.js';
import {chatRequest,windowFlag} from './chat-request.js';
import './priorities.css';
import TerminalPanel from './TerminalPanel.jsx';
import WorkflowWorkspace, {useWorkflowWorkspace, WorkflowControls} from './WorkflowWorkspace.jsx';
import ChatStyleBase from './ChatStyle.jsx';
import MessagingSettings from './MessagingSettings.jsx';
import SettingsLayout, { SettingsPanel } from './SettingsLayout.jsx';
import SkillLibrary from './SkillLibrary.jsx';
import ClientScopes from './ClientScopes.jsx';
import WorkerSettings from './WorkerSettings.jsx';
import LocalAISettings from './LocalAISettings.jsx';
import MarketingSettings from './MarketingSettings.jsx';
import { useHud, useHudChrome, isHudShortcut, HudToggle, HudActivityToggles, HudPulse } from './HudMode.jsx';
import InterfaceView, { useStandardView, useInterfaceView, AdvancedViewHint, InterfaceViewContext, StandardHome, effortTierLabel } from './InterfaceView.jsx';
import { InlineTextAnnotator, InlineAnnotationTray, InlineReplyCompare } from './InlineAnnotate.jsx';
import ContextMeter from './ContextMeter.jsx';
import ChatTransfer from './ChatTransfer.jsx';
import { buildMorningStrip } from '../desktop/morning-strip.mjs';
import useDismiss from './useDismiss.js';
import { COUNCIL_SEATS } from '../desktop/council.mjs';
import { effortText, modelText, resolveModel } from './ModelPicker.jsx';
import './memory-review.css';
import { listedConversations } from './watch-scans.js';
const hudChromeInvoke = (method, payload) => Promise.resolve(api.invoke(method, payload));
const initialSettings = { workspace: '', provider: 'codex', model: 'auto', memoryEnabled: true, memoryCapture: 'automatic', chatMemoryEnabled: true, chatMemorySummaries: true, desktopEnabled: false, browserEnabled: false };
// Chats live in the list below, Tutorials on the welcome screen.
const navigation = [{id:'workbench',label:'Library',icon:Layers3},{id:'tools',label:'Tools',icon:Blocks}];
const SIDEBAR_COLLAPSED_KEY = 'exomina.sidebarCollapsed';
const byteCount = text => new TextEncoder().encode(text).length;
const readable = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const displayError = error => (error?.message || String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const questionSessionKey = (chatId, questionId) => JSON.stringify([chatId, questionId]);
const signInCode = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9 -]{0,127}$/.test(value.trim()) ? value.trim() : '';
const dateLabel = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const folderLabel = path => path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'Choose a project';

function Logo({ small = false }) { return <span className={`brand-mark ${small ? 'small' : ''}`} aria-hidden="true"><BrandMark /></span>; }
function CloudIcon() { return <Globe2 size={15} />; }
function Spinner({ size = 17 }) { return <LoaderCircle size={size} className="spin" aria-hidden="true" />; }
function Toggle({ checked, onChange, label, disabled = false }) { return <button type="button" role="switch" aria-checked={!!checked} aria-label={label} disabled={disabled} className={`toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><span /></button>; }
function EmptyState({ icon: Icon = Layers3, title, children, action }) { return <div className="empty-state"><div className="empty-icon"><Icon size={25} strokeWidth={1.4} /></div><h3>{title}</h3><p>{children}</p>{action}</div>; }

function MessageContent({ content, query = '', activeHit, onLink, message, onQuestionAnswer, streaming = false }) {
  const text = message && streaming ? stripNextPrompt(content) : String(content || ''), matches = findTextMatches(text, query);
  // Highlights search hits inside a rendered fragment that starts at `start` in the raw message.
  function marked(value, start) {
    if (!matches.length) return value;
    const output = []; let cursor = 0;
    for (const hit of matches) {
      const from = Math.max(0, hit.start - start), to = Math.min(value.length, hit.end - start);
      if (to <= from || from < cursor) continue;
      output.push(value.slice(cursor, from));
      output.push(<mark key={hit.start} className={activeHit?.start === hit.start ? 'chat-match current' : 'chat-match'} data-search-start={hit.start}>{value.slice(from, to)}</mark>);
      cursor = to;
    }
    output.push(value.slice(cursor)); return output;
  }
  return <SelectableText as="div" className="message-content markdown">{message ? <AssistantText text={text} message={message} mark={marked} onLink={onLink} onAnswer={onQuestionAnswer} streaming={streaming} /> : <Markdown text={text} mark={marked} onLink={onLink} />}</SelectableText>;
}

// Leaf toolbar and scene components re-render only when their props change (callbacks are made stable in App).
const MatrixRain = memo(MatrixRainBase), Palimpsest = memo(PalimpsestBase), Nightshift = memo(NightshiftBase), Heliograph = memo(HeliographBase), Fathom = memo(FathomBase), Solaris = memo(SolarisBase), Rapture = memo(RaptureBase), Skynet = memo(SkynetBase), SceneTheme = memo(SceneThemeBase);
const ChatStyle = memo(ChatStyleBase), VoiceControls = memo(VoiceControlsBase), PermissionPicker = memo(PermissionPickerBase);
const NO_SEATS = [];

/** Event handlers use current chat state without invalidating every saved row. */
function useLatestCallback(callback) {
  const latest = useRef(callback); latest.current = callback;
  return useCallback((...args) => latest.current(...args), []);
}

/** Completed messages retain their rendered Markdown while another reply streams. */
const ChatMessage = memo(function ChatMessage(props) {
  const {message, index, streaming, activeHit, boardJump, eager} = props;
  const quietLive = useStandardView() && streaming;
  const [annotatingQuote, setAnnotatingQuote] = useState(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const row = useMessageWindow({eager, active: streaming || !!activeHit || !!boardJump,
    estimate: message.role === 'user' ? 100 : 360});
  useChatSearchReveal(row.ref, activeHit);
  if (!row.visible) return <article ref={row.ref} className={`message ${message.role} message-placeholder`} data-message-index={index} aria-hidden="true" style={{height:row.height,boxSizing:'border-box',contain:'size layout'}} />;
  const rendered = renderChatMessage({ ...props, quietLive, annotatingQuote, setAnnotatingQuote, compareOpen, setCompareOpen });
  return React.cloneElement(rendered, {ref:row.ref}, activeHit?.source && <ChatSearchExcerpt message={message} hit={activeHit}/>, rendered.props.children,
    message.role==='assistant'&&!streaming&&!message.error&&!props.temporary&&<ReplyCritique request={props.reviewRequest} text={String(message.content||'')} current={message.provider||props.defaultProvider} catalog={props.catalog} connections={props.connections} onAsk={props.onAsk}/>);
});

function formatMessageTime(message) {
  const raw = message?.createdAt || message?.startedAt || '';
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return '';
  try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); }
  catch { return ''; }
}

function renderChatMessage({ quietLive, message, index, defaultProvider, info, assistantName = '', catalog, connections, streaming, query, activeHit, boardJump = null, onLink, onAsk, onEdit, onBranch, onSpeak, onFollowupCancel, onQuestionAnswer, onQuestionContinue, onOpenBoard, onFurther, onAnnotate, onLightboxChange, previousAssistantText = '', annotatingQuote = null, setAnnotatingQuote, compareOpen = false, setCompareOpen, hud = false, hudShowUpdates = false, hudShowCot = false, temporary = false }) {
  const time = formatMessageTime(message);
  if (message.role === 'user') return <article className="message user" data-message-index={index}><div className="message-gutter"><strong>You</strong>{time && <time dateTime={message.createdAt || message.startedAt}>{time}</time>}</div><div className="user-bubble">{message.scheduled ? <details className="scheduled-turn"><summary>Scheduled task · {message.scheduled.name || 'Untitled task'}</summary><MessageContent content={message.content} query={query} activeHit={activeHit} onLink={onLink} /></details> : <MessageContent content={message.content} query={query} activeHit={activeHit} onLink={onLink} />}<MessageImages attachments={message.attachments} onAnnotate={!temporary ? onAnnotate : undefined} onLightboxChange={onLightboxChange} /><MessageFiles attachments={message.attachments} /></div><div className="message-actions"><CopyButton text={String(message.content || '')} label="Copy message" />{!temporary && <button type="button" className="copy-button" onClick={() => onEdit(message, index)}>Edit &amp; branch</button>}{api && !temporary && <AskAnother text={String(message.content || '')} current={message.provider || defaultProvider} catalog={catalog} connections={connections} onAsk={onAsk} />}</div></article>;
  const openTextAnnotate = () => {
    let selected = '';
    try { selected = String(window.getSelection?.()?.toString() || '').trim().slice(0, 280); } catch {}
    setAnnotatingQuote?.(prev => prev !== null ? null : selected);
  };
  const gutterName = assistantName || info?.name || 'Assistant';
  const gutterTitle = info?.engine ? `${info.name} via ${info.engine}` : (info?.name || gutterName);
  const hasMedia = Array.isArray(message.attachments) && message.attachments.some(item => ['image', 'video'].includes(item?.kind));
  const hasTaskActivity = Boolean(streaming || (message.helpers?.length > 0) || (message.activity?.length > 0) || message.taskBrief);
  const imagesAlongsideTask = hasMedia && hasTaskActivity;
  const taskActivityContent = <>
    {!quietLive && message.helpersOmitted > 0 && <p className="helper-history-note">{message.helpersOmitted} earlier helper cards were omitted to keep this task's saved history bounded.</p>}
    {!quietLive && (message.helpers || []).map(helper => <HelperContribution key={helper.id} helper={helper} live={streaming} onLink={onLink} />)}
    {!hud && <ActivityTimeline message={timelineFlowMessage(message)} streaming={streaming} providerName={info?.name} onLink={onLink} onFollowupCancel={onFollowupCancel} onQuestionAnswer={onQuestionAnswer} onQuestionContinue={onQuestionContinue} onOpenBoard={onOpenBoard} jumpTarget={boardJump} />}
    {hud && (hudShowUpdates || hudShowCot) && <HudActivity message={message} streaming={streaming} showUpdates={hudShowUpdates} showCot={hudShowCot} onLink={onLink} onFollowupCancel={onFollowupCancel} onQuestionAnswer={onQuestionAnswer} onQuestionContinue={onQuestionContinue} />}
    {hud && !hudShowUpdates && <HudQuestions message={message} onAnswer={onQuestionAnswer} onContinue={onQuestionContinue} />}
    <FollowupReplies items={hud && !hudShowUpdates ? message.followups || [] : []} onLink={onLink} onCancel={onFollowupCancel} />
  </>;
  return <article className={`message assistant ${message.error ? 'has-error' : ''} ${streaming ? 'is-streaming' : ''}`} data-message-index={index}><div className="message-gutter" title={gutterTitle}><strong>{gutterName}</strong>{time && <time dateTime={message.createdAt || message.startedAt}>{time}</time>}</div><div className="message-meta"><ProviderMark provider={message.provider || defaultProvider} info={info} small /><strong>{info?.name || 'Assistant'}</strong><span>{info?.engine ? `via ${info.engine}` : ''}</span>{message.lane === 'chat' && <span className="lane-tag" title="Answered in chat mode: memory and chat history, without file, code or browser tools">Chat</span>}{message.lane === 'tools' && <span className="lane-tag tools" title={message.escalated ? 'Started in chat mode, then switched to the full tool suite' : 'Answered with file, code and browser tools available'}>Tools</span>}{message.smartRouted && <span className="lane-tag" title={message.smartRouted.reason || 'Smart routed to a lighter model'}>Smart route</span>}</div><div className="message-body">{imagesAlongsideTask ? <div className="message-task-stage has-media"><div className="message-task-main">{taskActivityContent}</div><MessageImages attachments={message.attachments} layout="rail" onAnnotate={!streaming && !temporary ? onAnnotate : undefined} onLightboxChange={onLightboxChange} /></div> : taskActivityContent}{message.content ? <MessageContent content={message.content} query={query} activeHit={activeHit} onLink={onLink} message={message} onQuestionAnswer={onQuestionAnswer} streaming={streaming} /> : null}{message.continuationError && <div className="continuation-error" role="alert"><strong>Could not continue this task</strong><p>{message.continuationError}</p><p>Your completed reply is preserved above. Follow-ups needing attention remain in the work timeline.</p></div>}{!imagesAlongsideTask && <MessageImages attachments={message.attachments} onAnnotate={!streaming && !temporary ? onAnnotate : undefined} onLightboxChange={onLightboxChange} />}<MessageFiles attachments={message.attachments} />{!streaming && message.content && <div className="message-actions"><CopyButton text={String(message.content)} label="Copy reply" className="labelled" />{isDesktop && !temporary && !message.error && <ReplyExport text={String(message.content)}/>}{isDesktop && !temporary && <button className="copy-button" type="button" onClick={() => onSpeak(message.content)}>Read aloud</button>}{!temporary && !message.error && onAnnotate && <button className="copy-button" type="button" onClick={openTextAnnotate} title="Select text or click to attach an inline revision note">Annotate</button>}{!temporary && !message.error && previousAssistantText && <button className="copy-button" type="button" onClick={() => setCompareOpen?.(v => !v)}>{compareOpen ? 'Hide compare' : 'Compare changes'}</button>}{!temporary && <button className="copy-button" type="button" onClick={() => onBranch(message, index)}>Branch from here</button>}</div>}{annotatingQuote !== null && <InlineTextAnnotator quote={annotatingQuote} onAdd={note => { onAnnotate?.(note); setAnnotatingQuote?.(null); }} onClose={() => setAnnotatingQuote?.(null)} />}{compareOpen && previousAssistantText && <InlineReplyCompare beforeText={previousAssistantText} afterText={String(message.content || '')} onClose={() => setCompareOpen?.(false)} />}{!streaming && message.content && !message.error && onFurther && <FurtherActions onPick={onFurther} />}</div></article>;
}

// Composer edits must not rebuild the element tree for the whole conversation.
const CHAT_TAIL_WINDOW = 80;
const CHAT_WINDOW_THRESHOLD = 100;
const ChatMessageList = memo(function ChatMessageList({messages, startIndex = 0, onShowEarlier, onShowAll, defaultProvider, providers, running, hit, boardJump = null, onFurther, ...props}) {
  const from = Math.max(0, Math.min(startIndex, messages.length));
  let reviewRequest = '';
  let previousAssistantText = '';
  for (let i = 0; i < from; i++) {
    if (messages[i]?.role === 'user') reviewRequest = String(messages[i].content || '');
    else if (messages[i]?.role === 'assistant' && !messages[i].error && messages[i].content) previousAssistantText = String(messages[i].content);
  }
  const slice = from > 0 ? messages.slice(from) : messages;
  return <>
    {from > 0 && <div className="earlier-messages-bar" role="region" aria-label="Earlier messages">
      <span>{from} earlier {from === 1 ? 'message' : 'messages'} hidden to keep long chats fast</span>
      <div className="earlier-messages-actions">
        {onShowEarlier && <button type="button" className="secondary-button small" onClick={onShowEarlier}>Show {Math.min(100, from)} earlier</button>}
        {onShowAll && from > 100 && <button type="button" className="text-button small" onClick={onShowAll}>Show all</button>}
      </div>
    </div>}
    {slice.map((message, offset) => {
      const index = from + offset;
      const priorAssistant = message.role === 'assistant' ? previousAssistantText : '';
      if (message.role === 'user') reviewRequest = String(message.content || '');
      else if (message.role === 'assistant' && !message.error && message.content) previousAssistantText = String(message.content);
      return <ChatMessage {...props} key={message.id || index} reviewRequest={reviewRequest} previousAssistantText={priorAssistant}
        message={message} index={index} defaultProvider={defaultProvider} info={providers[message.provider || defaultProvider]}
        eager={index >= messages.length - 8} streaming={running && index === messages.length - 1}
        activeHit={hit?.messageIndex === index ? hit : null}
        boardJump={boardJump?.messageIndex === index ? boardJump : null}
        onFurther={!props.temporary && !running && index === messages.length - 1 ? onFurther : undefined} />;
    })}
  </>;
});

/** Computer use in one click: the driver ships with Exomina, and its agent skill
 * is installed into Exomina's own Claude and ChatGPT runtimes. */
/** Compare: put the same question to another connected AI. */
function AskAnother({ text, current, catalog, connections, onAsk }) {
  const [open, setOpen] = useState(false);
  const area = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(area, open, close);
  const ready = catalog.filter(item => item.id !== current && providerReady(connections.find(connection => connection.id === item.id)));
  if (!ready.length || !text.trim()) return null;
  return <span className="ask-another" ref={area}><button type="button" className="copy-button" onClick={() => setOpen(!open)} aria-expanded={open} title="Send this message to another AI in a new chat"><Orbit size={13} />Ask another AI</button>
    {open && <div className="popover ask-another-menu" role="menu">{ready.map(item => <button type="button" role="menuitem" key={item.id} onClick={() => { close(); onAsk(text, item.id); }}><ProviderMark provider={item.id} info={item} small /><span>{item.name}</span></button>)}</div>}
  </span>;
}

export default function App({ session = {} }) {
  const [interfaceView, chooseInterfaceView] = useInterfaceView();
  const standardView = interfaceView === 'standard';
  const [hudHidden, setHudHidden] = useHud();
  const streamAnnounces = useRef(false);
  const [workspaceMapOpen, setWorkspaceMapOpen] = useState(false);
  const [transferChat, setTransferChat] = useState(null);

  const [quickNavigationOpen,setQuickNavigationOpen]=useState(false);
  const [notesOpenRequest, setNotesOpenRequest] = useState(false);
  const [data, setData] = useState({ settings: initialSettings, connections: [], conversations: [], memories: [], tools: [], version: '' });
  const [usageUpdates] = useState(createUsageUpdates);
  const [chatUpdates] = useState(createChatReadUpdates);
  const [loading, setLoading] = useState(true);
  const [{ page, revision: navigationEpoch }, setPageState] = useState({ page: 'chat', revision: 0 });
  const featureSurfaces = useFeatureSurfaces(), [featurePreviewPage, setFeaturePreviewPage] = useState(null), [featurePanel, setFeaturePanel] = useState(null);
  const [settingsSection, setSettingsSection] = useState('general');
  const [connectionTarget, setConnectionTarget] = useState(null);
  const [connectionReturn, setConnectionReturn] = useState('chat');
  const [settingsSelectionRequest, setSettingsSelectionRequest] = useState(0);
  const settingsScrollRequest = useRef(0);
  const [controlNavigation,setControlNavigation]=useState(null);
  const [selectedId, setSelectedId] = useState(null);
  useEffect(() => { setTransferChat(null); }, [selectedId, page]);
  const [draftPrivate, setDraftPrivate] = useState(false);
  const [elementFeedback,setElementFeedback]=useState(null);
  const [taskSetup, setTaskSetup] = useState(false), [draftTask, setDraftTask] = useState(null), [taskPromptVisible, setTaskPromptVisible] = useState(false), [taskSetupDraft,setTaskSetupDraft] = useState(null);
  const discardingPrivate = useRef(new Set());
  const temporaryNavigation = useRef(0);
  const navigationRevision = useRef(0);
  const [draftProject,setDraftProject]=useState(''),[openEpoch,setOpenEpoch]=useState(0),[branchEdit,setBranchEdit]=useState(null),[tutorial,setTutorial]=useState(null),[tutorialStep,setTutorialStep]=useState(0);
  const activeTutorial=TUTORIALS.find(t=>t.id===tutorial);
  const [chatProviderOverrides, setChatProviderOverrides] = useState({});
  const [chatSelections, setChatSelections] = useState({});
  const modelPreferenceSaves = useRef(Promise.resolve()), pendingModelPreferences = useRef(null);
  const appearanceSaves = useRef(Promise.resolve()), appearanceUpdates = useRef(null);
  if (!appearanceUpdates.current) appearanceUpdates.current = createAppearanceUpdates(data.settings.appearance);
  // Level chosen for a chat that has not been sent yet; stored on the chat with its first message.
  const [draftPermission, setDraftPermission] = useState(null);
  // Council chosen for a chat that has not been sent yet; stored on the chat with its first message.
  const [draftCouncil, setDraftCouncil] = useState({ on: false, seats: null });
  const [councilSaving, setCouncilSaving] = useState(false);
  const [draftStore] = useState(createDraftStore);
  const setDrafts = draftStore.update;
  const draftKey = selectedId || (draftPrivate ? 'new-private' : 'new');
  const setDraft = (value, key = draftKey) => setDrafts(previous => updateDraft(previous, key, value));
  const [annotationDrafts, setAnnotationDrafts] = useState({});
  const chatAnnotations = annotationDrafts[draftKey] || [];
  const addAnnotation = useLatestCallback(note => {
    setAnnotationDrafts(prev => ({ ...prev, [draftKey]: [...(prev[draftKey] || []), note] }));
  });
  const removeAnnotation = useCallback(id => {
    setAnnotationDrafts(prev => ({ ...prev, [draftKey]: (prev[draftKey] || []).filter(item => item.id !== id) }));
  }, [draftKey]);
  const clearAnnotations = useCallback(() => {
    setAnnotationDrafts(prev => ({ ...prev, [draftKey]: [] }));
  }, [draftKey]);
  const [firstRunDismissed, setFirstRunDismissed] = useState(() => { try { return localStorage.getItem('exomina.firstRunDone') === '1'; } catch { return false; } });
  const [attachmentDrafts, setAttachmentDrafts] = useState({});
  const [uploading, setUploading] = useState(false);
  const uploadLock = useRef(false);
  const attachmentFeedback = useComposerAttachmentFeedback(draftStore);
  const fileInput = useRef(null);
  const attachmentKey = draftKey;
  const draftAttachments = attachmentDrafts[attachmentKey] || [];
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [commandHelp,setCommandHelp]=useState(false),[libraryCommand,setLibraryCommand]=useState(null),[composerCue,setComposerCue]=useState(null);
  const [authLink, setAuthLink] = useState(null);
  // Chats reply in parallel: one entry per chat that is replying, and follow-ups waiting for each.
  const [runs, setRuns] = useState({});
  const [queues, setQueues] = useState({});
  // Chats whose reply finished while another chat was open; kept across restarts.
  const [unread, setUnread] = useState(() => { try { return JSON.parse(localStorage.getItem('exomina.unread') || '[]'); } catch { return []; } });
  useEffect(() => { try { localStorage.setItem('exomina.unread', JSON.stringify(unread.slice(-200))); } catch { /* storage unavailable */ } }, [unread]);
  const runsRef = useRef({});
  runsRef.current = runs;
  const [approvals, setApprovals] = useState([]);
  const [connectorForms,setConnectorForms]=useState([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => { try { return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'; } catch { return false; } });
  const toggleSidebar = useCallback(() => setSidebarCollapsed(value => { try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? '0' : '1'); } catch {} return !value; }), []);
  const [modelOpen, setModelOpen] = useState(false);
  const modelArea = useRef(null);
  const closeModelPicker = useCallback(() => setModelOpen(false), []);
  useDismiss(modelArea, modelOpen, closeModelPicker);
  const [titlesPending, setTitlesPending] = useState([]);
  const [busyAction, setBusyAction] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memorySearchQuery, setMemorySearchQuery] = useState('');
  const [memoryFilter, setMemoryFilter] = useState('all');
  const [memorySearching, setMemorySearching] = useState(false);
  const [memoryResults, setMemoryResults] = useState(null);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [addingMemory, setAddingMemory] = useState(false);
  const [memoryAddDraft] = useState(() => createMemoryAddDraft({ setDraft: setMemoryDraft, setOpen: setAddingMemory }));
  const { change: changeMemoryDraft, show: showMemoryDialog } = memoryAddDraft;
  const [wakeResult, setWakeResult] = useState(null);
  const [archiveModalVisible, setArchiveModalVisible] = useState(false);
  const [providerModalVisible, setProviderModalVisible] = useState(false);
  const [chatModalVisible, setChatModalVisible] = useState(false);
  const [imageLightboxOpen, setImageLightboxOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesCloseRequest, setNotesCloseRequest] = useState(0);
  const [notesPortalTarget, setNotesPortalTarget] = useState(null);
  const notesRelocationRef = useRef(null);
  const [chatFindOpen, setChatFindOpen] = useState(false);
  const [outlineOpen, setOutlineOpenState] = useState(() => { try { return localStorage.getItem('exomina.outline.open') === '1'; } catch { return false; } });
  const setOutlineOpen = value => { setOutlineOpenState(value); try { localStorage.setItem('exomina.outline.open', value ? '1' : '0'); } catch {} };
  const [boardOpen, setBoardOpenState] = useState(() => { try { return localStorage.getItem('exomina.taskBoard.open') === '1'; } catch { return false; } });
  const setBoardOpen = value => { setBoardOpenState(value); try { localStorage.setItem('exomina.taskBoard.open', value ? '1' : '0'); } catch {} };
  const [boardTab, setBoardTab] = useState('overview');
  const [boardJump, setBoardJump] = useState(null);
  const boardJumpSeq = useRef(0);
  const boardJumpTimers = useRef([]);
  const boardLanding = useRef(0);
  const loadingReadRef = useRef({ id: null, token: 0, events: [], overflowed: false });
  const loadingReadSeqRef = useRef(0);
  const appliedSeqRef = useRef(new Map());
  const dispatchRef = useRef(null);
  const outlineLanding = useRef(0);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [chatFindQuery, setChatFindQuery] = useState('');
  const [chatFindHit, setChatFindHit] = useState(null);
  const [messageRevealLimit, setMessageRevealLimit] = useState(CHAT_TAIL_WINDOW);
  const [messageRevealTarget, setMessageRevealTarget] = useState(null);
  useEffect(() => {
    setMessageRevealLimit(CHAT_TAIL_WINDOW);
    setMessageRevealTarget(null);
    setBoardJump(null);
    for (const timer of boardJumpTimers.current) clearTimeout(timer);
    boardJumpTimers.current = [];
  }, [selectedId]);
  useEffect(() => () => {
    for (const timer of boardJumpTimers.current) clearTimeout(timer);
    clearTimeout(boardLanding.current);
  }, []);
  const chatFindButton = useRef(null);
  const pendingChatHit = useRef(null);
  const [questionPopupId, setQuestionPopupId] = useState(null);
  const [questionDrafts, setQuestionDrafts] = useState({});
  const [questionSending, setQuestionSending] = useState([]);
  const shownQuestionPopups = useRef(new Set());
  const chatFindScrollFrame = useRef(0);
  const chatFindScope = useRef(null);
  chatFindScope.current = { id: selectedId, page, openEpoch, query: chatFindQuery };
  useLayoutEffect(() => () => cancelChatHitScroll(), [selectedId, page, openEpoch, chatFindQuery]);
  const [browserOpenByChat, setBrowserOpenByChat] = useState({});
  const browserAutoReveal = useRef(null);
  if(browserAutoReveal.current===null){try{browserAutoReveal.current=localStorage.getItem('exomina.browser.auto-reveal')!=='false';}catch{browserAutoReveal.current=true;}}
  const browserConversationId = selectedId && !selectedId.startsWith('pending-') ? selectedId : null;
  const browserOpen = !!browserOpenByChat[browserConversationId || 'new'];
  const setBrowserOpen = value => { const currentId = selectedRef.current && !selectedRef.current.startsWith('pending-') ? selectedRef.current : 'new'; setBrowserOpenByChat(previous => ({ ...previous, [currentId]: typeof value === 'function' ? value(!!previous[currentId]) : value })); };
  const revealBrowser = () => {if(browserAutoReveal.current){notesRelocationRef.current?.();setBrowserOpen(true);if(workflow.active)workflow.show('browser');}};
  const chooseBrowserVisibility = visible => {notesRelocationRef.current?.();browserAutoReveal.current=visible;try{localStorage.setItem('exomina.browser.auto-reveal',String(visible));}catch{}if(workflow.active){if(visible)workflow.show('browser');else workflow.hide('browser');}if(visible)setBrowserOpen(true);else setBrowserOpenByChat({});};
  const [transportOnline, setTransportOnline] = useState(true);
  const selectedRef = useRef(null);
  selectedRef.current = selectedId;
  const [browserInfo, setBrowserInfo] = useState({ url: '', title: 'Browser', loading: false, canGoBack: false, canGoForward: false });
  const [browserAddress, setBrowserAddress] = useState('');
  const browserHostRef = useRef(null);
  const browserAddressFocused = useRef(false);
  const fetchingRef = useRef(new Set());
  const stickRef = useRef(true);
  const settingsRef = useRef(null);
  const scrollRef = useRef(null);
  const composerRef = useRef(null);
  const featureDraftVisit = useRef(null);
  const featurePageFocus = useRef(null);
  useLayoutEffect(() => {
    featureDraftVisit.current = { key: draftKey, page, revision: navigationEpoch };
    const focus = featurePageFocus.current;
    featurePageFocus.current = null;
    if (focus) focusFeatureDraft(focus);
  }, [draftKey, page, navigationEpoch]);
  const [dismissedPrompt, setDismissedPrompt] = useState('');
  const settings = { ...initialSettings, ...data.settings };
  settingsRef.current = settings;
  const running = !!runs[selectedId];
  const runningIds = Object.keys(runs);
  const anyRunning = runningIds.length > 0;
  const isWeb = !isDesktop;
  const capabilities = { nativeBrowser: isDesktop, localFiles: isDesktop, desktopControl: isDesktop, archiveUpload: false, ...data.runtime?.capabilities };
  const runtime = data.runtime || { mode: isDesktop ? 'desktop' : 'web', executor: { label: isDesktop ? 'This PC' : 'Private server', online: true } };
  const canUseConnection = item => providerReady(item) && (!isWeb || !['subscription', 'local'].includes(providers[item?.id]?.mode) || item?.available === true);
  const catalog = data.providers?.length ? data.providers : DEFAULT_PROVIDERS;
  const modelPreferences = useMemo(() => normalizeModelPreferences(settings.modelPreferences), [settings.modelPreferences]);
  const pickerCatalog = useMemo(() => catalog.filter(item => providerVisible(modelPreferences, item.id, data.connections.find(c => c.id === item.id), data.providerModels?.[item.id])), [catalog, modelPreferences, data.connections, data.providerModels]);
  const providers = useMemo(() => Object.fromEntries(catalog.map(item => [item.id, item])), [catalog]);
  const provider = providers[settings.provider] ? settings.provider : 'codex';

  const conversation = data.conversations.find(item => item.id === selectedId);
  const privateChat = conversation?.private === true || (!selectedId && draftPrivate);
  const privateChatRef = useRef(false);
  privateChatRef.current = privateChat;
  const workflow=useWorkflowWorkspace({available:isDesktop,suspended:privateChat,onError:setError});
  const browserPanelOpen=!privateChat&&(workflow.active?workflow.hasPanel('browser'):browserOpen);
  const browserSurfaceVisible=!privateChat&&(workflow.active?workflow.visible('browser'):browserOpen);
  const browserWorkflowPosition=workflow.active?Object.entries(workflow.layout.groups).find(([,group])=>group.panels.includes('browser'))?.[0]||'floating':'default';
  useEffect(()=>{
    if(!isDesktop||!api)return;
    const timer=setTimeout(()=>api.invoke('app.inspection.report',{page,conversationId:privateChat?null:selectedId,private:privateChat,interfaceView,settingsSection,panels:{browser:page==='chat'&&browserSurfaceVisible,terminal:page==='chat'&&!standardView&&(workflow.active?workflow.visible('terminal'):terminalOpen),notes:page==='chat'&&!privateChat&&(workflow.active?workflow.visible('notes'):notesOpen)},layout:workflow.layout,savedWorkspaces:workflow.saved}).catch(()=>{}),120);
    return()=>clearTimeout(timer);
  },[page,selectedId,privateChat,interfaceView,settingsSection,browserSurfaceVisible,terminalOpen,notesOpen,workflow.layout,workflow.saved]);
  const savedConversations = useMemo(() => data.conversations.filter(item => item.private !== true), [data.conversations]);
  const sidebarConversations = useMemo(() => listedConversations(savedConversations, selectedId), [savedConversations, selectedId]);
  const controlLocation=useRef(null);controlLocation.current={page,settingsSection,conversationId:selectedId,private:privateChat};
  const openAppDestination = target => {
    const parsed = typeof target === 'string' ? parseAppDestination(target) : target;
    if (!parsed) return { ok: false, reason: 'Unsupported destination.' };
    if (parsed.page === 'workbench') {
      if (!isDesktop) return { ok: false, reason: 'Library is available in the desktop app.' };
      if (parsed.tab) setLibraryCommand({ id: Date.now(), kind: 'tab', tab: parsed.tab });
      navigate('workbench');
      return { ok: true, parsed };
    }
    if (parsed.page === 'settings') {
      openSettings(parsed.settingsSection);
      return { ok: true, parsed };
    }
    if (parsed.control) {
      if (privateChat && parsed.control !== 'model') return { ok: false, reason: `${parsed.label} is unavailable in a temporary chat.` };
      if (!isDesktop && ['council', 'permissions'].includes(parsed.control)) return { ok: false, reason: `${parsed.label} is available in the desktop app.` };
      if (page !== 'chat') navigate('chat');
      if (hudHidden) setHudHidden(false);
      if (parsed.control === 'model') setModelOpen(true);
      else setComposerCue({ control: parsed.control, id: Date.now() });
      return { ok: true, parsed };
    }
    navigate(parsed.page);
    return { ok: true, parsed };
  };
  const acceptControlNavigation=useLatestCallback(event=>{
    if(event?.type!=='app.control.navigate')return;
    const {requestId,conversationId,destination,expected}=event;
    const deny=reason=>api.invoke('app.control.navigation.ack',{requestId,conversationId,confirmed:false,reason}).catch(()=>{});
    if(privateChat||controlNavigation||!expected||selectedId!==conversationId||expected.conversationId!==selectedId||expected.page!==page||expected.settingsSection!==settingsSection){deny('The active view changed. Preview navigation again.');return;}
    const parsed=parseAppDestination(destination);
    if(!parsed){deny('Unsupported destination.');return;}
    const opened=openAppDestination(parsed);
    if(!opened.ok){deny(opened.reason||'Unsupported destination.');return;}
    setControlNavigation({requestId,conversationId,page:parsed.page,settingsSection:parsed.settingsSection||settingsSection,...(parsed.tab?{tab:parsed.tab}:{}),...(parsed.control?{control:parsed.control}:{})});
  });
  useEffect(()=>api?.onEvent(acceptControlNavigation),[acceptControlNavigation]);
  useEffect(()=>{
    if(!controlNavigation)return;
    let timer,attempts=0;
    const finish=(confirmed,reason)=>{api.invoke('app.control.navigation.ack',{...controlNavigation,confirmed,...(reason?{reason}:{})}).catch(()=>{});setControlNavigation(null);};
    const check=()=>{
      const current=controlLocation.current;
      if(current.private||current.conversationId!==controlNavigation.conversationId||current.page!==controlNavigation.page||current.settingsSection!==controlNavigation.settingsSection){finish(false,'The view changed before navigation completed.');return;}
      const section=current.page==='settings'?document.getElementById('settings-'+current.settingsSection):null;
      if(current.page==='settings'&&(!section||!section.getClientRects().length)){
        if(++attempts<40){timer=setTimeout(check,50);return;}
        finish(false,'The settings section did not become visible.');return;
      }
      finish(true);
    };
    timer=setTimeout(check,0);return()=>clearTimeout(timer);
  },[controlNavigation,page,settingsSection,selectedId,privateChat]);
  useEffect(() => {
    // Navigation discards the chat even if it is still replying. Pending first sends
    // are resolved before discarding, so a late response cannot strand a private chat.
    if(page!=='chat'){setDraftPrivate(false);setDrafts(previous=>updateDraft(previous,'new-private',''));}
    if (page==='chat'&&selectedId?.startsWith('pending-')) return;
    for (const chat of data.conversations) if (chat.private === true && !chat.id.startsWith('pending-') && (page !== 'chat' || chat.id !== selectedId) && !discardingPrivate.current.has(chat.id)) {
      discardingPrivate.current.add(chat.id);
      api.invoke('conversations.discard', { id: chat.id }).catch(async () => { await new Promise(resolve=>setTimeout(resolve,250));return api.invoke('conversations.discard',{id:chat.id}); }).then(() => {
        setData(previous => ({ ...previous, conversations: previous.conversations.filter(item => item.id !== chat.id) }));
        setDrafts(previous => updateDraft(previous, chat.id, ''));
        setAttachmentDrafts(previous => { const next = { ...previous }; delete next[chat.id]; return next; });
        setUnread(previous => previous.filter(id => id !== chat.id));
        setSelectedId(current => current === chat.id ? null : current);
      }).catch(err => setError(displayError(err))).finally(() => discardingPrivate.current.delete(chat.id));
    }
  }, [page, selectedId, data.conversations]);
  // Ghost-text prediction: offered only in an empty composer after a finished reply.
  const lastReply = conversation?.messages?.at(-1);
  // Other chats replying right now, for the themes' work view. Temporary chats never appear there.
  const otherRuns = useMemo(() => Object.keys(runs).filter(id => id !== selectedId).map(id => data.conversations.find(item => item.id === id)).filter(chat => chat && chat.private !== true).map(chat => ({ id: chat.id, title: chat.title || '', startedAt: runs[chat.id]?.startedAt || null })), [runs, selectedId, data.conversations]);
  const nextPrompt = !running && settings.promptSuggestions !== false && lastReply?.role === 'assistant' && lastReply.nextPrompt && dismissedPrompt !== lastReply.id ? lastReply.nextPrompt : '';
  const pendingApproval = approvals.find(item => item.conversationId && item.conversationId === selectedId) || approvals[0];
  const visibleMessages = useMemo(() => questionAnswerDisplayMessages(conversation?.messages || []).filter(message => message.role !== 'system'), [conversation?.messages]);
  const homeProvider = pickerCatalog.some(item => item.id === provider) ? provider : pickerCatalog[0]?.id || provider;
  const selectionScopeKey = selectedId || (draftPrivate ? '__draft_private__' : '__draft__');
  const activeProvider = chatProviderOverrides[selectionScopeKey] || conversation?.provider || homeProvider;
  const privacy = PROVIDER_PRIVACY[activeProvider];
  const connection = data.connections.find(item => item.id === activeProvider);
  const chatSelection = chatSelections[selectionScopeKey] || conversation?.selection;
  const storedModel = chatSelection?.provider === activeProvider ? chatSelection.model : activeProvider === provider ? (settings.model || connection?.model || 'auto') : (connection?.model || 'auto');
  const activeModel = !conversation && !modelVisible(modelPreferences, activeProvider, storedModel) ? preferredModel(modelPreferences, activeProvider, data.providerModels?.[activeProvider]) || storedModel : storedModel;
  const availableModels = data.providerModels?.[activeProvider] || [];
  const selectedModel = resolveModel(availableModels, activeModel);
  const storedEffort = chatSelection?.provider === activeProvider ? chatSelection.effort : activeProvider === provider ? settings.effort : '';
  const activeEffort = selectedModel?.efforts?.some(item => item.id === storedEffort) ? storedEffort : '';
  const storedSpeed = chatSelection?.provider === activeProvider ? chatSelection.speed : activeProvider === provider ? settings.speed : '';
  const activeSpeed = selectedModel?.speeds?.some(item => item.id === storedSpeed) ? storedSpeed : '';
  const activeSpeedOption = selectedModel?.speeds?.find(item => item.id === activeSpeed);
  const saveModel = (model, requestedEffort = activeEffort) => { const next = resolveModel(availableModels, model), effort = next?.efforts?.some(item => item.id === requestedEffort) ? requestedEffort : ''; setChatSelections(previous => ({ ...previous, [selectionScopeKey]: { provider: activeProvider, model, effort, speed: '' } })); };
  const saveEffort = effort => { setChatSelections(previous => ({ ...previous, [selectionScopeKey]: { provider: activeProvider, model: activeModel, effort, speed: activeSpeed } })); };
  const saveSpeed = speed => { setChatSelections(previous => ({ ...previous, [selectionScopeKey]: { provider: activeProvider, model: activeModel, effort: activeEffort, speed } })); };
  const pickProvider = id => { const model = preferredModel(modelPreferences, id, data.providerModels?.[id]) || 'auto'; setChatProviderOverrides(previous => ({ ...previous, [selectionScopeKey]: id })); setChatSelections(previous => ({ ...previous, [selectionScopeKey]: { provider: id, model, effort: '', speed: '' } })); };
  const defaultMatchesActive = activeProvider === provider && (activeModel || 'auto') === (settings.model || 'auto') && (activeEffort || '') === (settings.effort || '') && (activeSpeed || '') === (settings.speed || '');
  const saveModelDefault = useLatestCallback(() => act('settings', async () => {
    await saveSettingsPatch({ provider: activeProvider, model: activeModel, effort: activeEffort, speed: activeSpeed });
    setNotice(`Default for new chats set to ${providers[activeProvider]?.name || activeProvider}${activeModel && activeModel !== 'auto' ? ` · ${modelText(availableModels, activeModel)}` : ''}.`);
  }));
  const chatPermission = conversation ? conversation.permissionMode || null : draftPermission;
  const chatCouncil = conversation ? conversation.council === true : draftCouncil.on;
  const ownCouncilSeats = conversation ? conversation.councilSeats : draftCouncil.seats;
  const effectiveCouncilSeats = ownCouncilSeats ?? settings.councilSeats ?? NO_SEATS;
  const councilTitle = effectiveCouncilSeats.length ? 'Council: ' + effectiveCouncilSeats.map(({ provider, model, effort }) => {
    const info = data.providerModels?.[provider]?.find(item => item.id === model);
    const name = model === 'auto' ? (providers[provider]?.name || provider) + ' · Best available' : info?.label || model;
    return name + ' · ' + (effortText(info?.efforts, effort) || 'Auto');
  }).join(', ') : '';
  const effectivePermission = chatPermission || settings.permissionMode || 'ask';
  const currentProject=data.workbench?.projects?.find(p=>p.id===(conversation?.projectId||draftProject));
  const displayWorkspace=currentProject?.folder||settings.workspace;
  const appearance = useMemo(() => normalizeAppearance(settings.appearance), [settings.appearance]);
  const openSceneChat = useLatestCallback(id => { const chat = data.conversations.find(item => item.id === id); if (chat) selectConversation(chat); });
  const openSceneRnd = useLatestCallback(() => { setLibraryCommand({ id: Date.now(), kind: 'rnd' }); navigate('workbench'); });
  const otherRunsRef = useRef(otherRuns);
  if (JSON.stringify(otherRunsRef.current) !== JSON.stringify(otherRuns)) otherRunsRef.current = otherRuns;
  const sceneOthers = otherRunsRef.current;
  const openOwnSettings = useLatestCallback((...args) => openSettings(...args));
  const openOwnConnections = useLatestCallback((...args) => openConnections(...args));
  const changeCouncilSeats = useLatestCallback(seats => setChatCouncil(chatCouncil, seats));
  const saveCouncilDefault = useLatestCallback(() => saveSettings({ councilSeats: effectiveCouncilSeats }));
  const manageStyle = useLatestCallback(() => openSettings('personalization'));
  const managePermissions = useLatestCallback(() => openSettings('permissions'));
  const changeVoice = useLatestCallback(realtimeVoice => saveSettings({ voicePatch: { realtimeVoice } }));
  const changeSampleSound = useLatestCallback(previewTone => saveSettings({ voicePatch: { previewTone } }));
  const changeChatStyle = useLatestCallback(personalization => act('chat-style', async () => { const result = await api.invoke('conversations.personalize', { id: conversation.id, personalization }); setData(previous => ({ ...previous, conversations: previous.conversations.map(item => item.id === result.id ? { ...item, personalization: result.personalization } : item) })); }));
  const appearanceKey = JSON.stringify(appearance);
  const memories = (memoryResults || data.memories).filter(memory => memoryFilter !== 'new' || memory.reviewed === false);
  const newMemoryCount = Math.max(0, Number(data.memoryReview?.unreviewedCount) || 0);
  const voice = useVoice({ api, settings: settings.voice, page, conversationId: selectedId, provider:activeProvider,projectId:conversation?.projectId||draftProject,running,
    reply: visibleMessages.findLast(message => message.role === 'assistant'),
    onDraft: text => { const before=draftStore.get(draftKey),after=appendDictationText(before,text);setDraft(after);return {before,after,draftKey}; },
    onRecoverDraft: (receipt,original) => { if(!receipt||receipt.draftKey!==draftKey)throw Error('Return to the original chat to recover this phrase.');const recovered=recoverDictationText(draftStore.get(draftKey),receipt,original);setDraft(recovered); },
    onSend: text => sendMessage(null, text),onConversation:id=>{setSelectedId(id);stickRef.current=true;refresh();} });

  const refreshJob = useRef(null);
  if (!refreshJob.current) refreshJob.current = createCoalescedRefresh(() => refreshAppState({api,setLoading,appearanceUpdates,usageUpdates,chatUpdates,isDesktop,selectedRef,windowFlag,dataRef,pendingModelPreferences,runsRef,setRuns,setQueues,setConnectorForms,setApprovals,setTitlesPending,setNotice,setError,setData,displayError}));
  const refresh = useCallback(() => refreshJob.current(), []);

  const dataRef = useRef(data);
  dataRef.current = data;
  const readConversation = async (payload,options={}) => {
    const token = ++loadingReadSeqRef.current;
    const target = dataRef.current.conversations.find(item => item.id === payload.id);
    const shouldBuffer = payload.id && payload.id === selectedRef.current
      && (!target || (target.messagesLoaded === false && (!target.messages || target.messages.length === 0)));
    if (shouldBuffer) {
      loadingReadRef.current = { id: payload.id, token, events: [], overflowed: false };
    } else if (loadingReadRef.current.id && loadingReadRef.current.id !== selectedRef.current) {
      loadingReadRef.current = { id: null, token: 0, events: [], overflowed: false };
    }
    try {
      const result = await readChatDetail({api,payload,chatUpdates,runsRef,selectedRef,setData,...options});
      const snapSeq = result?._seq;
      if (result?.id === payload.id && snapSeq !== undefined) {
        appliedSeqRef.current.set(payload.id, Math.max(appliedSeqRef.current.get(payload.id) || 0, snapSeq));
      }
      if (loadingReadRef.current.token === token) {
        const { events: queued, overflowed } = loadingReadRef.current;
        loadingReadRef.current = { id: null, token: 0, events: [], overflowed: false };
        if (result?.id === payload.id && selectedRef.current === payload.id) {
          if (overflowed) {
            return readConversation(payload, options);
          }
          if (queued.length && dispatchRef.current) {
            for (const queuedEvent of queued) {
              if (snapSeq !== undefined && queuedEvent._seq !== undefined) {
                if (queuedEvent._seq <= snapSeq) continue;
                if (queuedEvent.type === 'chat.delta' && Array.isArray(queuedEvent._chunks)) {
                  const text = queuedEvent._chunks.filter(c => c._seq === undefined || c._seq > snapSeq).map(c => c.text).join('');
                  if (!text) continue;
                  dispatchRef.current({ ...queuedEvent, text, _chunks: undefined }, true);
                  continue;
                }
                dispatchRef.current(queuedEvent, true);
              } else if (queuedEvent.type !== 'chat.delta') {
                dispatchRef.current(queuedEvent, true);
              }
            }
          }
        }
      }
      return result;
    } finally {
      if (loadingReadRef.current.token === token) {
        loadingReadRef.current = { id: null, token: 0, events: [], overflowed: false };
      }
    }
  };
  // Diagnostics view searches every step's request and result, so the open chat is fetched whole when it is chosen.
  useEffect(() => {
    const id = selectedRef.current;
    if (interfaceView !== 'diagnostics' || !id || String(id).startsWith('pending-')) return;
    readConversation({id}).catch(() => {});
  }, [interfaceView]);
  const searchLibrary=useCallback((options,lifetime)=>requestLibrarySearch(api.invoke,options,lifetime),[]);
  useEffect(()=>{
    if(!dataRef.current.libraryCompact)return;
    setData(previous=>({...previous,conversations:previous.conversations.map(chat=>chat.id===selectedId||chat.messagesLoaded===false||String(chat.id).startsWith('pending-')?chat:conversationSummary(chat))}));
  },[selectedId,data.libraryCompact]);
  /** Updates one chat in place; a chat this window has not loaded yet is fetched once. */
  function patchChat(id, update) {
    if (!dataRef.current.conversations.some(item => item.id === id)) {
      if(dataRef.current.libraryCompact&&id!==selectedRef.current){refresh();return;}
      if (!fetchingRef.current.has(id)) { fetchingRef.current.add(id); readConversation(chatRequest(id),{insertMissing:true,onlyMissing:true}).catch(() => {}).finally(() => {fetchingRef.current.delete(id);refresh();}); }
      return;
    }
    setData(previous => {
      const compact = previous.libraryCompact && id !== selectedRef.current;
      return patchConversations(previous, id, chat => {
        const summarized = chat.messagesLoaded === false
          && (!chat.messages || chat.messages.length === 0);
        const next = update(chat, summarized);
        if (!compact || (summarized && next === chat)) {
          return next;
        }
        return conversationSummary(next);
      });
    });
  }
  /** Updates the reply that is streaming in a chat (its last assistant message). */
  function patchReply(id, update) {
    patchChat(id, (chat, summarized) => {
      // Opening the compact chat reads its current body from the host.
      if (summarized) {
        return chat;
      }
      const messages = [...(chat.messages || [])];
      if (messages.at(-1)?.role !== 'assistant') {
        messages.push({ role: 'assistant', content: '', provider: chat.provider,
          startedAt: new Date().toISOString(), activity: [] });
      }
      const before = messages.at(-1);
      const after = update({ ...before });
      if (shallowSame(before, after) && messages.length === chat.messages?.length) {
        return chat;
      }
      messages[messages.length - 1] = after;
      return { ...chat, messages };
    });
  }
  useEffect(() => { refresh(); }, [refresh]);
  const morningStrip = useMemo(() => {
    if (data.morningStrip && !data.morningStripExtras) return data.morningStrip;
    return buildMorningStrip({
      conversations: data.conversations || [],
      approvals,
      schedules: data.workbench?.schedules || [],
      workflowRuns: data.workbench?.workflowRuns || [],
      rndPrograms: data.morningStripExtras?.rndPrograms || [],
      workPlans: data.morningStripExtras?.workPlans || [],
      projects: data.workbench?.projects || [],
      updateStatus: data.morningStripExtras?.updateStatus || null,
      integrations: {
        mcpServers: data.settings?.externalMcpServers || [],
        mcpStatus: data.mcpStatus || [],
        phone: data.morningStripExtras?.phone || null,
        sync: data.sync || null,
        messaging: data.messaging || null,
        chatMemory: data.chatMemory || null,
      },
      runningIds: Object.keys(runs),
    });
  }, [data.morningStrip, data.morningStripExtras, data.conversations, approvals, data.workbench, data.settings?.externalMcpServers, data.mcpStatus, data.sync, data.messaging, data.chatMemory, runs]);
  const liveThemes = useLiveThemes();
  useEffect(() => watchLiveThemes(), []);
  useEffect(() => { if (!loading) applyAppearance(JSON.parse(appearanceKey), { animate: true }); }, [appearanceKey, loading]);
  // A live theme that arrives, changes or leaves is applied at once, without a theme-switch animation.
  useEffect(() => { if (!loading && liveThemes) applyAppearance(JSON.parse(appearanceKey)); }, [liveThemes]);
  useEffect(() => watchArtworkFrame(), []);
  useEffect(() => { if (isDesktop) api.invoke('window.state').then(window => setData(previous => ({ ...previous, window }))).catch(() => {}); }, []);
  useEffect(() => {
    if (page !== 'memory') return;
    if (!memorySearchQuery && memoryFilter === 'all') { setMemoryResults(null); setMemorySearching(false); return; }
    let canceled = false;
    setMemorySearching(true);
    api.invoke('memory.search', { query: memorySearchQuery, newOnly: memoryFilter === 'new' }).then(result => {
      if (!canceled) setMemoryResults(result);
    }).catch(err => { if (!canceled) setError(displayError(err)); }).finally(() => { if (!canceled) setMemorySearching(false); });
    return () => { canceled = true; };
  }, [page, memoryFilter, memorySearchQuery, data.memories]);
  useEffect(() => {
    if (!api) return;
    const announcedQuestions = new Set();
    const REPLAY_STREAM_EVENTS = new Set(['chat.delta', 'chat.activity', 'chat.segment', 'chat.followup', 'chat.question', 'chat.brief', 'chat.helper', 'chat.asset', 'chat.mode', 'chat.contextMetrics', 'chat.handoff']);
    const dispatch = (incoming, replaying = false) => {
      let event = incoming;
      const id = event.conversationId;
      if (!replaying && event.type.startsWith('chat.') && event.type !== 'chat.open') chatUpdates.changed(id);
      if (!replaying && id && event._seq !== undefined) {
        const watermark = appliedSeqRef.current.get(id) || 0;
        if (event._seq <= watermark) return;
        if (event.type === 'chat.delta' && Array.isArray(event._chunks) && event._chunks.some(c => c._seq !== undefined && c._seq <= watermark)) {
          const text = event._chunks.filter(c => c._seq === undefined || c._seq > watermark).map(c => c.text).join('');
          if (!text) return;
          event = { ...event, text, _chunks: undefined };
        }
      }
      if (!replaying && id && (event.type === 'chat.complete' || event.type === 'chat.error') && loadingReadRef.current.id === id) {
        loadingReadRef.current = { id: null, token: 0, events: [], overflowed: false };
      }
      if (!replaying && id && loadingReadRef.current.id === id && id === selectedRef.current && REPLAY_STREAM_EVENTS.has(event.type)) {
        if (loadingReadRef.current.events.length < 1024) loadingReadRef.current.events.push(event);
        else loadingReadRef.current.overflowed = true;
        return;
      }
      const away = () => !document.hasFocus();
      if(event.type==='chat.memory.status')setData(previous=>({...previous,chatMemory:event.status}));
      else if(event.type==='chat.temporary.closed'){if(privateChatRef.current)newChat();}
      else if(event.type==='chat.open'){readConversation(chatRequest(id),{insertMissing:true}).then(result=>{if(result)selectConversation(result);}).catch(e=>setError(displayError(e)));}
      else if(event.type==='window.changed')setData(previous=>({...previous,window:event.window}));
      else if (isDesktop && event.type === 'companion.visibility') {
        mainWindowVisibility.setNativeVisible(event.visible === true);
      }
      else if(event.type==='attention.sound')notify('attention',settingsRef.current.sounds,{focused:event.focused&&id===selectedRef.current});
      else if(event.type==='chat.guards')patchChat(id,chat=>({...chat,guards:event.guards}));
      else if(event.type==='chat.followup'){patchChat(id,(chat,summarized)=>{if(summarized)return chat;const messages=[...(chat.messages||[])];let index=messages.findIndex(m=>m.id===event.messageId);if(index<0)index=messages.findLastIndex(m=>m.role==='assistant');if(index<0)return chat;const m=messages[index],items=[...(m.followups||[])],position=items.findIndex(item=>item.id===event.followup.id);if(position<0)items.push(event.followup);else items[position]=event.followup;messages[index]={...m,followups:items};return {...chat,messages};});}
      else if(event.type==='chat.brief'){patchChat(id,(chat,summarized)=>{if(summarized)return chat;const messages=[...(chat.messages||[])];let index=messages.findIndex(m=>m.id===event.messageId);if(index<0)index=messages.findLastIndex(m=>m.role==='assistant');if(index<0)return chat;messages[index]={...messages[index],taskBrief:event.taskBrief};return {...chat,messages};});}
      else if(event.type==='chat.question'){patchChat(id,(chat,summarized)=>{if(summarized)return chat;const messages=[...(chat.messages||[])],index=messages.findIndex(m=>m.id===event.messageId);if(index<0)return chat;const m=messages[index],questions=[...(m.questions||[])],position=questions.findIndex(item=>item.id===event.question.id);if(position<0)questions.push(event.question);else questions[position]=event.question;messages[index]={...m,questions};return {...chat,messages};});
        // Questions get the same "needs you" sound as approvals, once per question (later events only update its status).
        if(['waiting','open'].includes(event.question?.status)&&!announcedQuestions.has(event.question.id)){announcedQuestions.add(event.question.id);if(!isDesktop)notify('attention',settingsRef.current.sounds,{focused:document.hasFocus()&&id===selectedRef.current});}}
      else if(event.type==='chat.touched'){patchChat(id,chat=>({...chat,updatedAt:event.updatedAt}));}
      else if(event.type==='chat.helper')patchChat(id,(chat,summarized)=>{
        if(summarized)return chat;
        const messages=[...(chat.messages||[])],index=event.messageId?messages.findIndex(message=>message.role==='assistant'&&message.id===event.messageId):messages.findLastIndex(message=>message.role==='assistant');
        if(index<0)return chat;
        const message=messages[index],result=mergeHelperActivity(message.helpers,event.helper);messages[index]={...message,helpers:result.helpers,helpersOmitted:Math.max(message.helpersOmitted||0,event.helpersOmitted||0)+(event.helpersOmitted===undefined?result.omitted:0)};return {...chat,messages};
      });
      else if (event.type === 'chat.started') {
        runsRef.current = { ...runsRef.current, [id]: { startedAt: event.startedAt } }; setRuns(runsRef.current);
        // Queued follow-ups are not in the list yet; their text arrives with the start.
        patchChat(id, chat => { const messages = [...(chat.messages || [])]; const last = messages.at(-1);if(last?.role==='assistant'&&((event.messageId&&last.id===event.messageId)||(!last.content&&messages.at(-2)?.content===event.text))){messages[messages.length-1]={...last,startedAt:event.startedAt,id:event.messageId||last.id};return {...chat,provider:event.provider,updatedAt:event.startedAt||new Date().toISOString(),messages};} if ((event.text || event.attachments?.length) && !(last?.role === 'user' && last.content === event.text)) messages.push({ role: 'user', content: event.text, provider: event.provider, attachments: event.attachments }); messages.push({ id: event.messageId, role: 'assistant', content: '', provider: event.provider, startedAt: event.startedAt, activity: [] }); return { ...chat, provider: event.provider, updatedAt: event.startedAt || new Date().toISOString(), messages }; });
      } else if (event.type === 'chat.handoff') {
        const selection = { provider: event.provider, model: event.model, effort: event.effort };
        setChatProviderOverrides(previous => ({ ...previous, [id]: event.provider })); setChatSelections(previous => ({ ...previous, [id]: selection }));
        patchChat(id, chat => ({ ...chat, provider: event.provider, selection, messages: chat.messages.map((m, index) => index === chat.messages.length - 1 && m.role === 'assistant' ? { ...m, provider: event.provider } : m) }));
      } else if (event.type === 'chat.delta') patchReply(id, message => ({ ...message, content: (message.content || '') + event.text }));
      else if (event.type === 'chat.mode') patchReply(id, message => ({ ...message, lane: event.lane }));
      else if (event.type === 'chat.contextMetrics') patchReply(id, message => message.id===event.messageId?({ ...message, contextMetrics:event.contextMetrics }):message);
      else if (event.type === 'chat.segment') patchReply(id, message => ({ ...message, content: typeof event.content === 'string' ? event.content : '', activity: [...(message.activity || []), event.step] }));
      else if (event.type === 'chat.activity') patchReply(id, message => {
        const steps = [...(message.activity || [])], index = steps.findIndex(step => step.id === event.step.id), before = index >= 0 ? steps[index] : {};
        const step = { ...before, ...event.step, ...(event.append !== undefined ? { text: (before.text || '') + event.append } : {}) };
        // A step reported late (Gemini's thinking) names the step it belongs before.
        const at = index < 0 && event.before ? steps.findIndex(item => item.id === event.before) : -1;
        if (index >= 0) steps[index] = step; else if (at >= 0) steps.splice(at, 0, step); else steps.push(step);
        return { ...message, activity: steps };
      });
      else if (event.type === 'chat.asset') {
        try { mediaAttachment(event.attachment); } catch (failure) { setError(displayError(failure)); return; }
        setData(previous => ({ ...previous, conversations: mergeChatAsset(previous.conversations, event, null) }));
      } else if (event.type === 'chat.report') {
        if (id !== selectedRef.current) setUnread(previous => previous.includes(id) ? previous : [...previous, id]);
        refresh();
      } else if (event.type === 'chat.complete' || event.type === 'chat.error') {
        const { [id]: _done, ...rest } = runsRef.current; runsRef.current = rest; setRuns(rest);
        const title = (dataRef.current.conversations.find(item => item.id === id)?.title) || 'A chat';
        if (event.type === 'chat.error' && !/^Stopped\.?$/.test(String(event.error || ''))) { setError(id === selectedRef.current ? displayError(event.error) : `“${title}”: ${displayError(event.error)}`); notify('error', settingsRef.current.sounds, { focused: !away() }); }
        else if (event.type === 'chat.complete' && !event.silent) { notify('done', settingsRef.current.sounds, { focused: !away() && id === selectedRef.current }); if (id !== selectedRef.current) { if (!streamAnnounces.current) setNotice(`“${title}” finished.`); setUnread(previous => previous.includes(id) ? previous : [...previous, id]); } }
        if(!dataRef.current.libraryCompact||id===selectedRef.current)readConversation(chatRequest(id)).catch(() => {});
        refresh();
      } else if (event.type === 'chat.queue.error') {
        setError('A queued follow-up needs review: '+displayError(event.error));
      } else if (event.type === 'chat.queue') {
        setQueues(previous => ({ ...previous, [id]: event.queue || [] }));
        if (event.sent) notify('followup', settingsRef.current.sounds, { focused: !away() });
        if (event.returnedAttachments?.length) setAttachmentDrafts(previous => ({ ...previous, [id]: [...(previous[id] || []), ...event.returnedAttachments].filter((item, index, list) => list.findIndex(other => other.uploadId === item.uploadId) === index) }));
        if (event.returned?.length) {
          setDrafts(previous => restoreDraft(previous, id || 'new', event.returned.join('\n\n')));
          if (id === selectedRef.current) { setNotice(event.returned.length === 1 ? 'Your follow-up was not sent. It is back in the message box.' : `${event.returned.length} follow-ups were not sent. They are back in the message box.`); }
          else setNotice(`${event.returned.length} queued ${event.returned.length === 1 ? 'follow-up was' : 'follow-ups were'} not sent because the reply was stopped.`);
        }
      }
      else if (event.type === 'chat.title.pending') setTitlesPending(previous => previous.includes(event.conversationId) ? previous : [...previous, event.conversationId]);
      else if (event.type === 'chat.title.done') setTitlesPending(previous => previous.filter(id => id !== event.conversationId));
      else if(event.type==='connector.form')setConnectorForms(previous=>previous.some(item=>item.id===event.request.id)?previous:[...previous,event.request]);
      else if(event.type==='connector.resolved')setConnectorForms(previous=>previous.filter(item=>item.id!==event.id));
      else if (event.type === 'approval') { setApprovals(previous => previous.some(item => item.id === event.id) ? previous : [...previous, event]); if(!isDesktop)notify('attention', settingsRef.current.sounds, { focused: document.hasFocus() && event.conversationId === selectedRef.current }); }
      else if (event.type === 'approval.resolved') setApprovals(previous => previous.filter(item => item.id !== event.id));
      else if (event.type === 'connections') { setData(previous => ({ ...previous, connections: event.connections, ...(event.providerModels ? { providerModels: { ...previous.providerModels, ...event.providerModels } } : {}) })); setAuthLink(current => !current?.loginId && current?.provider && event.connections.some(item => item.id === current.provider && item.connected&&!item.statusUnknown) ? null : current); }
      else if (event.type === 'auth.url') { const url = officialLoginUrl(event.url, event.provider); if (url) setAuthLink(current=>({...(current?.loginId===event.loginId?current:{}),url,provider:event.provider,loginId:event.loginId,userCode:signInCode(event.userCode)})); else setError('The provider returned an unsupported sign-in address.'); }
      else if(event.type==='auth.codeRequested')setAuthLink(current=>current?.provider===event.provider&&current?.loginId===event.loginId?{...current,codeRequested:true}:current);
      else if (event.type === 'auth.completed') { setAuthLink(current => (!event.provider || current?.provider === event.provider)&&(!event.loginId||current?.loginId===event.loginId) ? null : current); if(event.success===false)setError('Provider sign-in did not complete. Your previous sign-in was not removed.');refresh(); }
      else if(event.type==='auth.signedOut')setAuthLink(current=>current?.provider===event.provider?null:current);
      else if (event.type === 'messaging.status') setData(previous => ({ ...previous, messaging: event.status }));
      else if (event.type === 'usage') { const reconcileUsage = usageUpdates.event(event.usage); setData(previous => ({ ...previous, usage: reconcileUsage(previous.usage) })); }
      else if (event.type === 'guard.tripped') setNotice(event.message);
      else if (event.type === 'update.error') setError(`Exomina could not restart to update. ${event.message || ''}`.trim());
      else if (event.type === 'auth.error') { setAuthLink(current => (!event.provider || current?.provider === event.provider)&&(!event.loginId||current?.loginId===event.loginId) ? null : current); setError(event.message || 'Provider sign-in could not be completed.'); }
      else if (event.type === 'browser.reveal') { const id = selectedRef.current && !selectedRef.current.startsWith('pending-') ? selectedRef.current : null; if (event.conversationId === undefined || event.conversationId === id) revealBrowser(); }
      else if(event.type==='browser.feedback'){if((event.conversationId||null)===(selectedRef.current||null))setElementFeedback({...event.capture,conversationId:event.conversationId||null});}
      else if (event.type === 'browser.state') { const next = event.state || event, id = selectedRef.current && !selectedRef.current.startsWith('pending-') ? selectedRef.current : null; if (event.conversationId !== undefined && event.conversationId !== id) return; setBrowserInfo(previous => ({ ...previous, ...next })); if (!browserAddressFocused.current && next.url !== undefined) setBrowserAddress(next.url === 'about:blank' ? '' : next.url); }
      else if (event.type === 'issueInbox.changed') setData(previous => ({ ...previous, issueInbox: event.inbox }));
      else if (event.type === 'state.changed' || event.type === 'security.changed') refresh();
      else if (event.type === 'disk.changed') setNotice(event.message);
      else if (event.type === 'sync.status') setData(previous => ({ ...previous, sync: event.sync || event.status }));
      else if (event.type === 'transport.connected') setTransportOnline(true);
      else if (event.type === 'transport.offline') setTransportOnline(false);
      else if (event.type === 'transport.error') setError(event.error);
      else if (event.type === 'transport.reconnected') {
        setTransportOnline(true); refresh();
        const id = selectedRef.current;
        if (id && !id.startsWith('pending-')) readConversation(chatRequest(id),{insertMissing:true}).catch(err => setError(displayError(err)));
      }
    };
    dispatchRef.current = dispatch;
    const stream = createChatEventBuffer(dispatch), unsubscribe = api.onEvent(event => stream.accept(event));
    return () => { dispatchRef.current = null; unsubscribe(); stream.close(); };
  }, [refresh]);
  useEffect(() => {
    const hit = pendingChatHit.current;
    if (hit && hit.id === conversation?.id) {
      const target = scrollRef.current?.querySelector(`[data-message-index="${hit.messageIndex}"]`);
      if (target) { onChatScroll.user?.('search-hit'); stickRef.current = false; target.scrollIntoView({ block: 'center' }); pendingChatHit.current = null; }
    // Follows the stream only while you are at the bottom, so scrolling up to read stays put.
    } else if (scrollRef.current && !chatFindQuery && stickRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [conversation?.messages, running, queues[selectedId]]);
  const onChatScroll = useChatScroll({ scrollRef, stickRef, viewKey: `${selectedId || 'new'}:${page}`, openEpoch, enabled: page === 'chat' && !loading, pendingHit: pendingChatHit, searchQuery: chatFindQuery, report: trace => api?.invoke('diagnostics.chatScroll', { conversationId: selectedRef.current, ...trace }).catch(() => {}) });
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5500); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => {
    const keydown = event => {
      // Disabling a pending dialog's submitter can drop focus to the body.
      if (document.querySelector('dialog:modal')) return;
      if ((event.ctrlKey || event.metaKey) && event.key === 'n') { event.preventDefault(); newChat(); } if ((event.ctrlKey || event.metaKey) && event.key === ',') { event.preventDefault(); navigate('settings'); } if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') { event.preventDefault(); toggleSidebar(); } if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  }, []);
  useEffect(() => {
    const findShortcut = event => { if (document.querySelector('dialog:modal')) return; if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && page === 'chat' && conversation) { event.preventDefault(); setChatFindOpen(true); } };
    window.addEventListener('keydown', findShortcut); return () => window.removeEventListener('keydown', findShortcut);
  }, [page, conversation?.id]);
  const floatingApproval = page !== 'chat' && approvals.length > 0;
  const pendingConnectorForm=connectorForms.find(item=>item.conversationId===selectedId)||connectorForms[0];
  const otherModalVisible = !!transferChat || quickNavigationOpen || workspaceMapOpen || taskPromptVisible || !!pendingConnectorForm || addingMemory || !!wakeResult || !!confirm || floatingApproval || sidebarOpen || archiveModalVisible || providerModalVisible || chatModalVisible || imageLightboxOpen || !!branchEdit;
  const questionGroups = visibleMessages.flatMap(message => message.questions || []);
  const pendingQuestionGroups = questionGroups.filter(group => needsQuestionAnswer(group) && group.source?.kind !== 'assistant-text');
  const questionPopupGroup = page === 'chat' && !otherModalVisible && !pendingApproval ? questionGroups.find(group => group.id === questionPopupId) : null;
  const modalVisible = otherModalVisible || !!elementFeedback || !!questionPopupGroup || workflow.menuOpen || !!workflow.panelMenuOpen;
  const [searchFocusRequest,setSearchFocusRequest]=useState(0);
  useEffect(()=>{const key=event=>{if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='k'&&!event.isComposing){event.preventDefault();const drawer=window.innerWidth<=860;if(quickNavigationOpen){setQuickNavigationOpen(false);return;}if(modalVisible&&!(drawer&&sidebarOpen))return;if(drawer){setSidebarOpen(true);setSearchFocusRequest(n=>n+1);}else if(sidebarCollapsed)setQuickNavigationOpen(true);else setSearchFocusRequest(n=>n+1);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[modalVisible,quickNavigationOpen,sidebarOpen,sidebarCollapsed]);
  // Approvals and connection forms restore the HUD; questions retain their popup and compact cards.
  const hudActive = hudHidden && page === 'chat' && !taskSetup && !approvals.length && !pendingConnectorForm;
  const hudPeek = useHudChrome(hudActive && isDesktop, isDesktop ? hudChromeInvoke : null);
  useEffect(() => {
    const keydown = event => {
      if (isHudShortcut(event)) { event.preventDefault(); setHudHidden(value => !value); return; }
      if (hudActive && event.key === 'Escape' && !event.defaultPrevented && !modalVisible && !(event.target?.tagName === 'TEXTAREA' && event.target.value)) setHudHidden(false);
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  }, [hudActive, modalVisible]);
  const browserLayout = useBrowserResize(!workflow.active && browserOpen && capabilities.nativeBrowser && !modalVisible);
  useEffect(() => {
    if (page !== 'chat') { if (questionPopupId) setQuestionPopupId(null); return; }
    if (otherModalVisible || pendingApproval || modelOpen || tutorial) return;
    const current = questionGroups.find(group => group.id === questionPopupId);
    if (current && (needsQuestionAnswer(current) || questionSending.includes(questionSessionKey(selectedId, current.id)))) return;
    const next = pendingQuestionGroups.find(group => !shownQuestionPopups.current.has(selectedId + ':' + group.id));
    if (next) { shownQuestionPopups.current.add(selectedId + ':' + next.id); setQuestionPopupId(next.id); }
    else if (questionPopupId) setQuestionPopupId(null);
  }, [page, selectedId, conversation?.messages, questionPopupId, questionSending, otherModalVisible, pendingApproval, modelOpen, tutorial]);
  // Streaming changes message text, not the question editor session. A fresh
  // context value would make React revisit every saved message's descendants.
  const questionSession = useMemo(() => ({
    drafts: Object.fromEntries(Object.entries(questionDrafts).filter(([key]) => JSON.parse(key)[0] === selectedId).map(([key, value]) => [JSON.parse(key)[1], value])),
    sending: questionSending.filter(key => JSON.parse(key)[0] === selectedId).map(key => JSON.parse(key)[1]),
    change: (id, update, initial) => { const key = questionSessionKey(selectedId, id); setQuestionDrafts(previous => ({ ...previous, [key]: update(previous[key] || initial) })); },
    open: id => { shownQuestionPopups.current.add(selectedId + ':' + id); setQuestionPopupId(id); },
  }), [selectedId, questionDrafts, questionSending]);
  function dismissQuestions() { for (const group of pendingQuestionGroups) shownQuestionPopups.current.add(selectedId + ':' + group.id); setQuestionPopupId(null); }
  async function answerQuestion(id, answers, source) {
    const parent = selectedId, key = questionSessionKey(parent, id);
    setQuestionSending(previous => [...new Set([...previous, key])]);
    try {
      const result = await api.invoke(source ? 'chat.question.answerText' : 'chat.question.answer', { conversationId: parent, id, answers, ...(source ? { source } : {}) });
      if (result?.status !== 'answered') throw Error('Your answer has not been confirmed. Try again.');
      if (!['returned', 'delivered', 'failed'].includes(result.deliveryState)) throw Error('Your answer is saved, but sending has not yet been confirmed. You can check it again.');
      patchChat(parent, chat => ({ ...chat, messages: chat.messages.map(message => ({ ...message, ...(message.questions ? { questions: message.questions.map(group => group.id === id ? { ...group, status: result.status, answers: result.answers, ...(result.deliveryState ? { deliveryState: result.deliveryState, deliveryError: result.deliveryError } : {}) } : group) } : {}) })) }));
      if (result.deliveryState !== 'failed') setQuestionDrafts(previous => { const next = { ...previous }; delete next[key]; return next; });
      return result;
    } finally { setQuestionSending(previous => previous.filter(item => item !== key)); }
  }
  async function continueQuestion(id) { await api.invoke('chat.question.continue', { conversationId: selectedId, id }); dismissQuestions(); }
  useEffect(() => {
    if (!capabilities.nativeBrowser) return;
    // Native child views receive their own mouse input. Hide the view during a
    // divider drag so crossing the page cannot steal pointer capture.
    const visible = browserSurfaceVisible && !privateChat && !modalVisible && !hudActive && !browserLayout.resizing && !workflow.resizing;
    let observer;
    let frame = 0;
    let disposed = false;
    const syncBounds = () => {
      const bounds = browserHostRef.current?.getBoundingClientRect();
      if (disposed || !browserSurfaceVisible || !bounds || bounds.width <= 0 || bounds.height <= 0) return Promise.resolve();
      return api.invoke('browser.bounds', { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
    };
    const queueBounds = () => {
      if (disposed || frame) return;
      frame = requestAnimationFrame(() => { frame = 0; syncBounds().catch(err => { if (!disposed) setError(displayError(err)); }); });
    };
    browserAddressFocused.current = false;
    const showBrowser = async () => {
      await api.invoke('workspace.browser.owner',{id:workflow.browserOwner});
      if(disposed)return;
      // Apply the latest pane geometry before attaching the native view.
      if (visible) await syncBounds();
      if (disposed) return;
      const state = await api.invoke('browser.show', { visible, conversationId: browserConversationId });
      if (disposed) return;
      queueBounds();
      setBrowserInfo(state);
      if (!browserAddressFocused.current) setBrowserAddress(state.url === 'about:blank' ? '' : state.url || '');
    };
    showBrowser().catch(err => { if (!disposed) setError(displayError(err)); });
    if (browserHostRef.current) { observer = new ResizeObserver(queueBounds); observer.observe(browserHostRef.current); }
    const browserWindow=browserHostRef.current?.ownerDocument.defaultView||window;
    browserWindow.addEventListener('resize', queueBounds);
    return () => { disposed = true; observer?.disconnect(); cancelAnimationFrame(frame); browserWindow.removeEventListener('resize', queueBounds); };
  }, [browserSurfaceVisible, browserConversationId, modalVisible, hudActive, browserLayout.resizing, workflow.active, workflow.browserOwner, workflow.resizing, browserWorkflowPosition, privateChat, capabilities.nativeBrowser, settings.browserSource]);

  const importChats = () => act('archive-import', async () => { const result = await api.invoke('archive.importNow'); if (!result || result.canceled) return; await refresh(); setNotice(importSummary(result)); });
  async function act(name, fn) { if (!api) { setError('Open the desktop app to use this feature.'); return; } setBusyAction(name); setError(''); try { return await fn(); } catch (err) { setError(displayError(err)); } finally { setBusyAction(''); } }
  async function saveSettings(value) { return settingsActions.saveSettings(value); }
  const settingsActions = createSettingsActions({api,act,appearanceUpdates,appearanceSaves,modelPreferenceSaves,pendingModelPreferences,setData,setError,refresh,displayError});
  async function saveSettingsPatch(value) { return settingsActions.saveSettingsPatch(value); }
  async function saveSpellcheck(value) { return settingsActions.saveSpellcheck(value); }
  async function saveModelPreferences(value) { return settingsActions.saveModelPreferences(value); }
  async function saveAppearance(value) { return settingsActions.saveAppearance(value); }
  async function saveSounds(value) { return settingsActions.saveSounds(value); }
  async function setChatCouncil(on, seats) {
    if (!conversation) {
      setDraftCouncil(previous => seats === undefined ? { ...previous, on } : { ...previous, seats });
      return;
    }
    setCouncilSaving(true);
    try {
      await act('chat-council', async () => {
        const result = await api.invoke('conversations.council', { id: conversation.id, on, ...(seats === undefined ? {} : { seats }) });
        chatUpdates.changed(result.id);
        setData(previous => ({ ...previous, conversations: previous.conversations.map(item => item.id === result.id
          ? { ...item, council: result.council, councilSeats: result.councilSeats } : item) }));
        if (seats === undefined) setNotice(on ? 'Council is on for this chat: your other connected AIs answer each new message first, and the reply maps where they agree and split.' : 'Council is off for this chat.');
      });
    } finally { setCouncilSaving(false); }
  }
  async function setChatPermission(mode) {
    if (!conversation) { setDraftPermission(mode); return; }
    await act('chat-permission', async () => {
      const result = await api.invoke('conversations.permission', { id: conversation.id, mode });
      setData(previous => ({ ...previous, conversations: previous.conversations.map(item => item.id === result.id ? { ...item, permissionMode: result.permissionMode } : item) }));
      setNotice(mode ? `This chat now uses ${modeInfo(data.permissionModes, mode).label}. Other chats are unchanged.` : `This chat follows the default again: ${modeInfo(data.permissionModes, settings.permissionMode).label}.`);
    });
  }
  function setPage(next) {
    // Record the navigation revision alongside its page when React commits the view.
    const revision = navigationRevision.current;
    setPageState(previous => previous.page === next && previous.revision === revision ? previous : { page: next, revision });
  }
  function newChat(projectId='', temporary=false) { navigationRevision.current++;setTaskSetup(false);setDraftTask(null);setTaskPromptVisible(false); temporaryNavigation.current++;cancelChatHitScroll(); setDraftPrivate(temporary);setDrafts(previous=>updateDraft(previous,'new-private',''));setDraftProject(temporary?'':typeof projectId==='string'?projectId:'');setDraftPermission(null); if (typeof setChatProviderOverrides === 'function') setChatProviderOverrides(previous => { if (!previous.__draft__ && !previous.__draft_private__) return previous; const next = { ...previous }; delete next.__draft__; delete next.__draft_private__; return next; }); if (typeof setChatSelections === 'function') setChatSelections(previous => { if (!previous.__draft__ && !previous.__draft_private__) return previous; const next = { ...previous }; delete next.__draft__; delete next.__draft_private__; return next; }); setSelectedId(null); setPage('chat'); setError(''); setSidebarOpen(false); setChatFindOpen(false); setChatFindQuery(''); setChatFindHit(null); pendingChatHit.current = null; setTimeout(() => composerRef.current?.focus({ preventScroll: true }), 0); }
  function navigate(next) { if (typeof next === 'string' && !next.startsWith('feature:') && next.includes(':')) { const parsed = parseAppDestination(next); if (parsed) { const opened = openAppDestination(parsed); if (!opened.ok && opened.reason) setNotice(opened.reason); return; } } navigationRevision.current++;if(next==='storage')next='chat'; if(next==='connections'&&page!=='connections')setConnectionReturn(page==='settings'?'settings':'chat');if(next!=='connections')setConnectionTarget(null);if(next!=='chat'){temporaryNavigation.current++;setTaskSetup(false);setTaskPromptVisible(false);}settingsScrollRequest.current++; cancelChatHitScroll(); setPage(next); setSidebarOpen(false); setError(''); }
  function openTaskSetup(sourceKind) { newChat(); if (typeof sourceKind === 'string') setTaskSetupDraft({ sourceKind, projectId: '' }); setTaskSetup(true); }
  async function chooseTaskFolder() {
    const result = await api.invoke('task.folder.choose');
    if (result) setData(previous => ({ ...previous, workbench: { ...previous.workbench, projects: [...(previous.workbench?.projects || []).filter(item=>item.id!==result.id), result] } }));
    return result;
  }
  function reviewTask(setup, text) { setDraftTask(setup);setDraftProject(setup.projectId);setTaskSetup(false);setDraft(text,'new');setTimeout(()=>{composerRef.current?.focus({preventScroll:true});composerRef.current?.closest('.composer')?.scrollIntoView({block:'nearest'});},0); }
  function insertTaskRequest(text) { setDraft(current => current.trim() ? current + '\n\n' + text : text);setTimeout(()=>composerRef.current?.focus({preventScroll:true}),0); }
  async function saveTaskPrompt(form) { const saved = await api.invoke('prompts.save',form);await refresh();setNotice('Reusable prompt saved. Type / in chat to find it.');return saved; }
  function cancelChatHitScroll() { cancelAnimationFrame(chatFindScrollFrame.current); chatFindScrollFrame.current = 0; }
  function jumpToChapter(messageIndex) {
    cancelChatHitScroll(); pendingChatHit.current = null;
    onChatScroll.user?.('outline'); stickRef.current = false;
    setMessageRevealTarget(prev => prev === null ? messageIndex : Math.min(prev, messageIndex));
    const find = () => scrollRef.current?.querySelector(`[data-message-index="${messageIndex}"]`);
    // Scroll only the chat itself (scrollIntoView would also move clipped layout around it), with a little air above.
    const land = article => { const root = scrollRef.current; if (root && article) root.scrollTop += article.getBoundingClientRect().top - root.getBoundingClientRect().top - 16; };
    land(find());
    // Rows near the target mount and take their real height after the first jump; settle once more.
    setTimeout(() => {
      const article = find(); if (!article) return;
      land(article);
      // An attribute, not a class: React rewrites the class when the row finishes mounting.
      article.removeAttribute('data-outline-landed'); void article.offsetWidth; article.setAttribute('data-outline-landed', '');
      clearTimeout(outlineLanding.current); outlineLanding.current = setTimeout(() => article.removeAttribute('data-outline-landed'), 1700);
    }, 80);
  }
  function closeChatFind() { cancelChatHitScroll(); pendingChatHit.current = null; setChatFindOpen(false); setChatFindQuery(''); setChatFindHit(null); chatFindButton.current?.focus({ preventScroll: true }); }
  function showChatHit(hit) {
    const scope = chatFindScope.current;
    if (scope.page !== 'chat' || !scope.id || !scope.query.trim()) return;
    setChatFindHit(hit);
    if (Number.isInteger(hit?.messageIndex)) {
      setMessageRevealTarget(prev => prev === null ? hit.messageIndex : Math.min(prev, hit.messageIndex));
    }
    cancelChatHitScroll();
    const frame = requestAnimationFrame(() => {
      if (chatFindScrollFrame.current !== frame) return;
      chatFindScrollFrame.current = 0;
      const current = chatFindScope.current;
      if (current.id !== scope.id || current.page !== scope.page || current.openEpoch !== scope.openEpoch || current.query !== scope.query) return;
      onChatScroll.user?.('find-hit'); stickRef.current = false;
      const article = scrollRef.current?.querySelector(`[data-message-index="${hit.messageIndex}"]`);
      (article?.querySelector(`${hit.source ? '.chat-search-excerpt ' : ''}[data-search-start="${hit.start}"]`) || article)?.scrollIntoView({ block: 'center' });
    });
    chatFindScrollFrame.current = frame;
  }
  async function selectConversation(item, hit = null) { selectedRef.current = item.id; setTaskSetup(false);setTaskPromptVisible(false); cancelChatHitScroll(); setDraftPrivate(false);setDrafts(previous=>updateDraft(previous,'new-private',''));setOpenEpoch(n=>n+1); setUnread(previous => previous.filter(id => id !== item.id)); pendingChatHit.current = hit ? { ...hit, id: item.id } : null; setChatFindHit(null); setChatFindOpen(!!hit); setChatFindQuery(hit?.query || ''); setSelectedId(item.id); navigate('chat'); try { await readConversation(chatRequest(item.id),{insertMissing:true}); } catch (err) { setError(displayError(err)); } }
  async function updateConversation(method, payload) {
    try {
      const result = await api.invoke(method, payload);
      if (!result?.id) throw Error('The chat change could not be confirmed.');
      const {pinnedChats = [], ...chatResult} = result;
      const pinChanges = new Map(pinnedChats.map(item => [item.id, item]));
      setData(previous => ({ ...previous, conversations: previous.conversations.map(item => {const next={...item,...pinChanges.get(item.id),...(item.id === result.id ? {...chatResult,messages:runsRef.current[item.id] ? item.messages : (result.messages || item.messages)} : {})};return previous.libraryCompact&&next.id!==selectedRef.current?conversationSummary(next):next;}) }));
      return result;
    } catch (failure) { const message = displayError(failure); setError(message); throw Error(message); }
  }
  async function chooseWorkspace() { await act('workspace', async () => { const result = await api.invoke('workspace.choose'); const path = typeof result === 'string' ? result : result?.path; if (path) setData(previous => ({ ...previous, settings: { ...previous.settings, workspace: path } })); }); }
  async function addAttachments(files) {
    if (!isDesktop || privateChat) return [];
    const picked = Array.from(files || []);
    if (!picked.length) return [];
    if (uploadLock.current || uploading) {
      attachmentFeedback.report(attachmentKey, picked.length);
      return [];
    }
    attachmentFeedback.clear(attachmentKey);
    const key = attachmentKey, existing = draftAttachments;
    if (existing.length + picked.length > 10 || picked.some(file => !file.size || file.size > 20 * 1024 * 1024) || existing.reduce((sum, item) => sum + item.bytes, 0) + picked.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) { setError('Attach up to 10 files, with at most 20 MiB in total. Empty files cannot be attached.'); return []; }
    // Keep this batch's destination through a pending chat's ID handoff.
    const upload = { key };
    uploadLock.current = upload; setUploading(true); setError('');
    const added = [];
    try {
      for (const file of picked) {
        const attachment = await api.invoke('attachment.put', { name: file.name || 'Screenshot.png', mimeType: file.type, dataBase64: await fileBase64(file) });
        added.push(attachment);
        // Appends queued before the handoff must stay before its migration.
        const destination = upload.key;
        setAttachmentDrafts(previous => ({ ...previous, [destination]: [...(previous[destination] || []), attachment] }));
      }
      return added;
    } catch (err) { setError(displayError(err)); return added; }
    finally { uploadLock.current = false; setUploading(false); }
  }
  function pasteAttachments(event) {
    const element=event.currentTarget,files=isDesktop?Array.from(event.clipboardData.files||[]):[],text=event.clipboardData.getData('text/plain'),start=element.selectionStart,end=element.selectionEnd;
    const largePaste=isDesktop&&!privateChat&&settings?.workspace?createLargePasteAttachment(element.value,start,end,text,draftAttachments):null;
    if(largePaste){
      event.preventDefault();
      Promise.resolve(addAttachments([...files,largePaste.file])).then(added=>{if(Array.isArray(added)&&added.length>files.length)setNotice?.(largePasteNotice(largePaste));});
      return;
    }
    const quoted=quotePaste(element.value,start,end,text);
    if(!files.length&&!quoted)return;
    event.preventDefault();
    if(text){const insert=quoted?.insert||text;let inserted=false;try{inserted=document.execCommand('insertText',false,insert);}catch{}if(!inserted){setDraft(element.value.slice(0,start)+insert+element.value.slice(end));requestAnimationFrame(()=>element.setSelectionRange(start+insert.length,start+insert.length));}}
    if(files.length)addAttachments(files);
  }
  async function sendMessage(event, dictated) {
    const navigationAtSend=temporaryNavigation.current;
    event?.preventDefault();
    const fromVoice = typeof dictated === 'string', text = fromVoice ? dictated.trim() : draftStore.get(draftKey).trim();
    if (uploadLock.current || uploading) {
      if (!fromVoice && isDesktop && !privateChat) attachmentFeedback.report(attachmentKey);
      return;
    }
    attachmentFeedback.clear(attachmentKey);
    if(!fromVoice&&isDesktop&&!privateChat){
      let command;try{command=parseComposerCommand(text,data.workbench?.prompts);}catch(error){setError(error.message);return;}
      if(command){
        if(draftAttachments.length){setError('Keep attached files in a chat message. Remove them before using a library command.');return;}
        setError('');if(command.kind==='help'){setCommandHelp(true);return;}
        setLibraryCommand({...command,id:Date.now(),provider:activeProvider,projectId:conversation?.projectId||draftProject||''});
        navigate('workbench');setNotice(command.kind==='goal'?'Work-plan draft prepared. Review its steps and budget, save it, then choose Run plan.':command.kind==='loop'?'Recurring-task draft prepared. Review its interval and run limit, then save. It starts paused.':'');return;
      }
    }
    if ((!text && !draftAttachments.length) || !transportOnline || !canUseConnection(connection) || selectedId?.startsWith('pending-') || (privateChat && !temporarySupported(activeProvider))) return;
    const sendProvider = activeProvider;
    const attachments = draftAttachments, key = attachmentKey;
    const options = { text,...(!selectedId&&draftTask&&!privateChat?{taskGuide:{sourceKind:draftTask.sourceKind,goal:draftTask.goal,...(draftTask.purpose==='rewrite'?{purpose:'rewrite'}:{})}}:{}),...(!selectedId&&draftProject&&!privateChat?{projectId:draftProject}:{}),...(!selectedId&&privateChat?{private:true}:{}), attachments: privateChat?[]:attachments.map(item => item.uploadId), provider: sendProvider, model: activeModel === 'auto' ? undefined : activeModel, ...(activeEffort ? { effort: activeEffort } : {}), ...(selectedModel?.speeds?.length ? { speed: activeSpeed || 'standard' } : {}), ...(settings.routing && settings.routing !== 'auto' ? { mode: settings.routing } : {}) };
    // Desktop follow-ups can receive answers while the original task keeps working.
    if (running) {
      setDraft(''); setAttachmentDrafts(previous => ({ ...previous, [key]: [] }));
      try { if (!fromVoice && voice.active) await voice.stop(); await api.invoke('chat.send', { ...options, conversationId: selectedId, followupMode: isDesktop && !privateChat ? 'live' : 'queue' }); } catch (err) { setError(displayError(err)); setDrafts(previous => restoreDraft(previous, key, text)); setAttachmentDrafts(previous => ({ ...previous, [key]: [...attachments, ...(previous[key] || []).filter(item => !attachments.some(sent => sent.uploadId === item.uploadId))] })); }
      return;
    }
    const temporaryId = selectedId || `pending-${Date.now()}`;
    const draftSelectionKey = !selectedId ? (privateChat ? '__draft_private__' : '__draft__') : null;
    const newChatPermission = selectedId ? null : draftPermission;
    const newChatCouncilFields = !selectedId && !privateChat ? {
      ...(draftCouncil.on ? { council: true } : {}),
      ...(Array.isArray(draftCouncil.seats) ? { councilSeats: draftCouncil.seats } : {}),
    } : {};
    if (draftSelectionKey) {
      if (typeof setChatProviderOverrides === 'function') setChatProviderOverrides(previous => previous[draftSelectionKey] ? { ...previous, [temporaryId]: previous[draftSelectionKey] } : previous);
      if (typeof setChatSelections === 'function') setChatSelections(previous => previous[draftSelectionKey] ? { ...previous, [temporaryId]: previous[draftSelectionKey] } : previous);
    }
    setDraft(''); setAttachmentDrafts(previous => ({ ...previous, [key]: [] })); setError(''); setSelectedId(temporaryId); stickRef.current = true;
    setData(previous => { const existing = previous.conversations.find(item => item.id === temporaryId); const next = existing ? { ...existing, updatedAt: new Date().toISOString(), messages: [...(existing.messages || []), { role: 'user', content: text, attachments }] } : { id: temporaryId, title: privateChat?'Temporary chat':text.slice(0, 54), ...(privateChat?{private:true}:{}), ...(options.taskGuide?{taskGuide:options.taskGuide}:{}), ...(options.projectId?{projectId:options.projectId}:{}), provider: sendProvider, ...(newChatPermission ? { permissionMode: newChatPermission } : {}), ...newChatCouncilFields, updatedAt: new Date().toISOString(), messages: [{ role: 'user', content: text, attachments }] }; return { ...previous, conversations: [...previous.conversations.filter(item => item.id !== temporaryId), next] }; });
    try {
      // Consume the submitted draft before yielding; later edits belong to the next message.
      if (!fromVoice && voice.active) await voice.stop();
      const result = await api.invoke('chat.send', { ...(selectedId ? { conversationId: selectedId } : {}), ...(newChatPermission ? { permissionMode: newChatPermission } : {}), ...newChatCouncilFields, ...options });
      if (options.taskGuide) { if(temporaryNavigation.current===navigationAtSend){setDraftTask(null);setTaskSetupDraft(null);}setData(previous=>({...previous,conversations:previous.conversations.map(chat=>chat.id===temporaryId||chat.id===result.conversationId?{...chat,taskGuide:options.taskGuide}:chat)})); }
      if(options.private===true&&temporaryNavigation.current!==navigationAtSend){await api.invoke('conversations.discard',{id:result.conversationId});setData(previous=>({...previous,conversations:previous.conversations.filter(item=>item.id!==temporaryId&&item.id!==result.conversationId)}));setDrafts(previous=>updateDraft(previous,temporaryId,''));return result;}
      if (newChatPermission) setDraftPermission(null);
      if (!selectedId && !privateChat) {
        setDraftCouncil(previous => previous === draftCouncil ? { on: false, seats: null } : previous);
      }
      if (temporaryId !== result.conversationId) {
        if (uploadLock.current?.key === temporaryId) uploadLock.current.key = result.conversationId;
        setDrafts(previous => moveDraft(previous, temporaryId, result.conversationId));
        setAttachmentDrafts(previous => { if (!previous[temporaryId]?.length) return previous; const next = { ...previous, [result.conversationId]: [...(previous[result.conversationId] || []), ...previous[temporaryId]] }; delete next[temporaryId]; return next; });
        if (typeof setChatProviderOverrides === 'function') setChatProviderOverrides(previous => { const val = previous[temporaryId] || (draftSelectionKey ? previous[draftSelectionKey] : undefined); if (!val && !previous[temporaryId] && !(draftSelectionKey && previous[draftSelectionKey])) return previous; const next = { ...previous }; if (val) next[result.conversationId] = val; delete next[temporaryId]; if (draftSelectionKey) delete next[draftSelectionKey]; return next; });
        if (typeof setChatSelections === 'function') setChatSelections(previous => { const val = previous[temporaryId] || (draftSelectionKey ? previous[draftSelectionKey] : undefined); if (!val && !previous[temporaryId] && !(draftSelectionKey && previous[draftSelectionKey])) return previous; const next = { ...previous }; if (val) next[result.conversationId] = val; delete next[temporaryId]; if (draftSelectionKey) delete next[draftSelectionKey]; return next; });
        setSelectedId(current => current === temporaryId ? result.conversationId : current);
        setData(previous => ({ ...previous, conversations: previous.conversations.some(item => item.id === result.conversationId) ? previous.conversations.filter(item => item.id !== temporaryId) : previous.conversations.map(item => item.id === temporaryId ? { ...item, id: result.conversationId } : item) }));
      }
      return result;
    } catch (err) {
      setError(displayError(err)); if (!fromVoice) setDrafts(previous => restoreDraft(moveDraft(previous, temporaryId, key), key, text));
      if (uploadLock.current?.key === temporaryId) uploadLock.current.key = key;
      setAttachmentDrafts(previous => {
        const files = [...attachments, ...(temporaryId !== key ? previous[temporaryId] || [] : []), ...(previous[key] || [])];
        const next = { ...previous, [key]: files.filter((file, index) => files.findIndex(other => other.uploadId === file.uploadId) === index) };
        if (temporaryId !== key) delete next[temporaryId];
        return next;
      });
      if (temporaryId.startsWith('pending-')) { setData(previous => ({ ...previous, conversations: previous.conversations.filter(item => item.id !== temporaryId) })); setSelectedId(current => current === temporaryId ? null : current); }
      await refresh();
      if (fromVoice) throw err;
    }
  }
  function jumpChat(bottom){onChatScroll.user?.(bottom?'bottom-button':'top-button');cancelChatHitScroll();pendingChatHit.current=null;stickRef.current=bottom;setChatFindQuery('');if(scrollRef.current)scrollRef.current.scrollTop=bottom?scrollRef.current.scrollHeight:0;}
  async function branch(message,index,text) {
    const navigationAtBranch=navigationRevision.current;
    await act('branch',async()=>{
      const result=await api.invoke('conversations.branch',{id:conversation.id,messageId:message.id,index,...(text!==undefined?{text}:{})});
      const key=result.conversation.id;
      // Initialize before selection makes the child composer editable. No later
      // detail response may replace text or files entered after that point.
      if(result.text)setDrafts(previous=>restoreDraft(previous,key,result.text));
      if(result.attachments?.length)setAttachmentDrafts(previous=>({...previous,[key]:[...(previous[key]||[]),...result.attachments].filter((file,index,list)=>list.findIndex(other=>other.uploadId===file.uploadId)===index)}));
      setBranchEdit(null);
      await refresh();
      // Creating the child succeeds independently of later navigation. Only
      // the view that initiated this request may open it automatically.
      if(navigationRevision.current===navigationAtBranch&&selectedRef.current===conversation.id)await selectConversation(result.conversation);
      else setNotice('Branch created. You can open it from the chat list.');
    });
  }
  function insertPrompt(text){navigate('chat');setDraft(text);setTimeout(()=>{composerRef.current?.closest('.composer')?.scrollIntoView({block:'nearest'});composerRef.current?.focus({preventScroll:true});},0);}
  function addExplorePrompt(text){setTaskSetup(false);setTaskPromptVisible(false);navigate('chat');setDraft(current=>current.trim()?current+'\n\n'+text:text);setTimeout(()=>{composerRef.current?.closest('.composer')?.scrollIntoView({block:'nearest'});composerRef.current?.focus({preventScroll:true});},0);}
  async function cancel() { await act('cancel', async () => { await api.invoke('chat.cancel', { conversationId: selectedId }); setNotice('Stopping this reply…'); }); }
  /** Sends the same message to another AI in a new chat that runs alongside this one. */
  async function askAnother(text, providerId, {review=false}={}) {
    if (privateChat) return;
    try {
      const result = await api.invoke('chat.send', { text, provider: providerId, model: preferredModel(modelPreferences, providerId, data.providerModels?.[providerId]) || 'auto',...(review?{permissionMode:'read-only',replyReview:true}:{}) });
      setNotice(`Asking ${providers[providerId]?.name || 'another AI'} in a new chat. It appears in your chat list.`);
      patchChat(result.conversationId, chat => chat);
    } catch (err) { setError(displayError(err)); }
  }
  async function unqueue(item) {
    try {
      const copied=await returnQueuedFollowup({invoke:(method,payload)=>api.invoke(method,payload),conversationId:selectedId,item,setDrafts,setAttachments:setAttachmentDrafts});
      if(copied&&item.recovered)setNotice('Copied to the message box. The recovery stays until you discard it.');
    } catch (err) { setError(displayError(err)); }
  }
  async function discardQueued(item) {
    try { await api.invoke('chat.queue.discard',{conversationId:selectedId,id:item.id}); }
    catch(err){setError(displayError(err));}
  }
  async function signOut(id, name) { await act(`signout-${id}`, async () => { await api.invoke('provider.logout', { provider: id }); const next = await api.invoke('connections.refresh'); setData(previous => ({ ...previous, connections: next })); await refresh(); setNotice(`Signed out of ${name || 'this connection'}.`); }); }
  async function connect(id) { await act(`connect-${id}`, async () => { const result = await api.invoke('provider.connect', { provider: id }); if (result?.url || result?.authUrl) { const url = officialLoginUrl(result.url || result.authUrl, id); if (!url) throw new Error('The provider returned an unsupported sign-in address.'); setAuthLink(current=>({...(current?.loginId===result.loginId?current:{}),url,provider:id,loginId:result.loginId,codeRequested:result.codeRequested||current?.loginId===result.loginId&&current?.codeRequested,userCode:signInCode(result.userCode)})); } setNotice(result?.message || 'Continue in the provider’s sign-in window.'); const next = await api.invoke('connections.refresh'); setData(previous => ({ ...previous, connections: next })); }); }
  async function addMemory(event) {
    event.preventDefault();
    await memoryAddDraft.submit(memoryDraft, (text, clearIfCurrent) => act('memory-add', async () => {
      const result = await api.invoke('memory.add', { text });
      setData(previous => ({ ...previous, memories: result }));
      if (clearIfCurrent()) {
        setMemoryQuery(''); setMemorySearchQuery(''); setMemoryResults(null);
      }
      setNotice(isWeb ? 'Memory saved in your private workspace.' : 'Memory saved on this device.');
      await refresh();
    }));
  }
  function searchMemory(event) { event.preventDefault(); setMemorySearchQuery(memoryQuery.trim()); }
  async function reviewMemories(ids) {
    if (!ids.length) return;
    await act('memory-review', async () => {
      let memoryReview;
      for (let offset = 0; offset < ids.length; offset += 500) memoryReview = await api.invoke('memory.review', { ids: ids.slice(offset, offset + 500) });
      const reviewedIds = new Set(ids);
      const update = items => items.map(item => reviewedIds.has(item.id) ? { ...item, reviewed: true } : item);
      setData(previous => ({ ...previous, memoryReview, memories: update(previous.memories) }));
      setMemoryResults(previous => previous && (memoryFilter === 'new' ? previous.filter(item => !reviewedIds.has(item.id)) : update(previous)));
    });
  }
  async function viewAllMemories() {
    await act('memory-review', async () => {
      await api.invoke('memory.reviewAll');
      await refresh();
      setNotice('All saved memories marked as viewed.');
    });
  }
  async function respondApproval(approval, response) { await act('approval', async () => { await api.invoke('approval.respond', { id: approval.id, ...response }); setApprovals(previous => previous.filter(item => item.id !== approval.id)); }); }
  function openSettings(section) {
    if(section==='connections'){navigate('connections');return;}
    setSettingsSection(section || 'general');
    setSettingsSelectionRequest(value => value + 1);
    navigate('settings');
    const request = ++settingsScrollRequest.current;
    // Deep links select the right category before scrolling its own content pane.
    const scroll = (tries = 0) => { if (request !== settingsScrollRequest.current) return; const target = document.getElementById(`settings-${section || 'general'}`), scroller = target?.closest('.settings-panel-scroll'); if (!scroller || !target.getClientRects().length) { if (tries < 30) setTimeout(() => scroll(tries + 1), 16); return; } const firstPanel = scroller.querySelector('.settings-panel:not([hidden])'); scroller.scrollTo({ top: firstPanel?.contains(target) ? 0 : scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16, behavior: 'auto' }); };
    // Timers also run when a hidden/background window is not producing frames.
    setTimeout(scroll, 0);
  }
  function openConnections(id = activeProvider) {
    setConnectionTarget({id, request: Date.now()});
    closeModelPicker();
    navigate('connections');
  }
  async function confirmChatDelete(item) {
    setConfirm({type:'chat',id:item.id,title:'Delete this conversation?',text:'This removes the conversation and its saved chat history. Choose whether to delete linked shared memories too.',deleteMemories:false,memoryLoading:true});
    try{const memoryStats=await api.invoke('conversations.memoryStats',{id:item.id});setConfirm(current=>current?.type==='chat'&&current.id===item.id?{...current,memoryStats,memoryLoading:false}:current);}
    catch(error){setConfirm(current=>current?.type==='chat'&&current.id===item.id?{...current,memoryLoading:false,memoryError:'Memory links could not be checked. You can still delete just the conversation.'}:current);}
  }
  async function deleteConfirmed() {
    await act('delete', async () => {
      if (confirm.type === 'memory' || confirm.type === 'note') {
        const result = await api.invoke(confirm.type === 'note' ? 'memory.delete' : 'memory.clear', confirm.type === 'note' ? { id: confirm.id } : {});
        setData(previous => ({ ...previous, memories: result }));
        setMemoryResults(previous => confirm.type === 'note' && previous ? previous.filter(item => item.id !== confirm.id) : null);
        setNotice(confirm.type === 'note' ? 'Memory deleted.' : 'Short notes cleared.');
        await refresh();
      } else {
        const result=await api.invoke('conversations.delete', { id: confirm.id,deleteMemories:confirm.deleteMemories===true });
        if(result?.memoryDeletionPending)setError(result.message);else setNotice(confirm.deleteMemories?`Conversation deleted; ${result?.deletedMemories||0} linked memories deleted.`:'Conversation deleted. Shared memories kept.');
        setDraft('', confirm.id);
        setAttachmentDrafts(previous => { const next = { ...previous }; delete next[confirm.id]; return next; });
        setData(previous => ({ ...previous, conversations: previous.conversations.filter(item => item.id !== confirm.id) }));
        if (selectedId === confirm.id) setSelectedId(null);
        setMemoryResults(null);await refresh();
      }
      setConfirm(null);
    });
  }

  const pageTitles = { chat: 'New chat', memory: 'Memory', tools: 'Tools', connections: 'AI connections', settings: 'Settings', workbench:'Library', tutorials:'Help', 'feature-preview':'Feature preview' };
  const featurePageId = page.startsWith('feature:') ? page.slice(8) : '', featurePage = featurePageId ? featureSurfaces.pages.find(item => item.id === featurePageId) : null;
  if (featurePage) pageTitles[page] = featurePage.title;
  const appendFeatureDraft = (text, key) => setDraft(current => current.trim() ? current + '\n\n' + text : text, key);
  const featureDraft = (text, leave) => { appendFeatureDraft(text, draftKey); if (leave) navigate('chat'); setTimeout(() => composerRef.current?.focus({ preventScroll: true }), 0); };
  function focusFeatureDraft(request) {
    const visit = featureDraftVisit.current;
    if (visit?.page === 'chat' && visit.key === request.key && visit.revision === request.revision &&
        navigationRevision.current === request.revision) composerRef.current?.focus({ preventScroll: true });
  }
  function prepareFeatureDraft(leave) {
    const origin = featureDraftVisit.current;
    return text => {
      if (!origin || origin !== featureDraftVisit.current || origin.revision !== navigationRevision.current) {
        throw Error('The chat changed before the draft could be added. Try again in the intended chat.');
      }
      appendFeatureDraft(text, origin.key);
      if (leave) {
        navigate('chat');
        featurePageFocus.current = { key: origin.key, revision: navigationRevision.current };
      } else {
        setTimeout(() => focusFeatureDraft(origin), 0);
      }
    };
  }
  const previewPlacement = request => { if (request.placement === 'page') { setFeaturePreviewPage(request); navigate('feature-preview'); } else { setFeaturePanel({ previewId: request.previewId, conversationId: request.conversationId, title: request.name + ' (preview)', name: request.name }); navigate('chat'); } };
  const dockPanel = featurePanel && (featurePanel.previewId || featureSurfaces.panels.some(item => item.id === featurePanel.id)) ? featurePanel : null;
  // Task Board, Topics and a feature panel share the right edge without colliding.
  const boardShown = boardOpen && page === 'chat' && !!conversation && !hudHidden && !(dockPanel && isDesktop && !privateChat);
  const outlineShown = outlineOpen && !boardShown && page === 'chat' && !!conversation && !hudHidden && !(dockPanel && isDesktop && !privateChat);
  const latestAssistantIndex = useMemo(() => visibleMessages.findLastIndex(item => item.role === 'assistant'), [visibleMessages]);
  const latestAssistantReply = latestAssistantIndex >= 0 ? visibleMessages[latestAssistantIndex] : null;
  const openTaskBoard = useLatestCallback((nextTab = 'overview') => {
    setBoardTab(nextTab);
    if (dockPanel) setFeaturePanel(null);
    if (outlineOpen) setOutlineOpen(false);
    setBoardOpen(true);
  });
  const openBoardOverview = useLatestCallback(() => openTaskBoard('overview'));
  const closeTaskBoard = useLatestCallback(() => setBoardOpen(false));
  const openBoardQuestion = useLatestCallback(id => questionSession.open(id));
  const toggleTaskBoard = useLatestCallback(() => {
    if (boardShown) setBoardOpen(false);
    else openTaskBoard(boardTab);
  });
  const jumpToBoardTarget = useLatestCallback(target => {
    const root = scrollRef.current;
    if (!root || !target?.id) return;
    cancelChatHitScroll();
    pendingChatHit.current = null;
    for (const timer of boardJumpTimers.current) clearTimeout(timer);
    boardJumpTimers.current = [];
    const targetMessageIndex = latestAssistantIndex;
    if (targetMessageIndex >= 0) {
      setMessageRevealTarget(prev => prev === null ? targetMessageIndex : Math.min(prev, targetMessageIndex));
    }
    const seq = ++boardJumpSeq.current;
    setBoardJump({ messageIndex: targetMessageIndex, kind: target.kind, id: target.id, seq });
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(target.id) : String(target.id).replace(/["\\]/g, '\\$&');
    const selector = target.kind === 'followup'
      ? `[data-followup-step-id="${escaped}"], [data-followup-id="${escaped}"]`
      : target.kind === 'brief'
        ? `[data-brief-id="${escaped}"]`
        : `[data-step-id="${escaped}"]`;
    const findExact = () => {
      const container = scrollRef.current;
      if (!container) return null;
      const article = targetMessageIndex >= 0 ? container.querySelector(`[data-message-index="${targetMessageIndex}"]`) : null;
      return article?.querySelector(selector) || container.querySelector(selector);
    };
    const findTarget = () => {
      const container = scrollRef.current;
      if (!container) return null;
      const article = targetMessageIndex >= 0 ? container.querySelector(`[data-message-index="${targetMessageIndex}"]`) : null;
      return article?.querySelector(selector) || container.querySelector(selector) || article;
    };
    const scrollToNode = node => {
      const container = scrollRef.current;
      if (!container || !node) return;
      const rootRect = container.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const offset = nodeRect.height >= container.clientHeight - 48
        ? 24
        : Math.max(24, (container.clientHeight - nodeRect.height) / 2);
      const targetTop = container.scrollTop + (nodeRect.top - rootRect.top) - offset;
      if (onChatScroll.scrollTo) {
        onChatScroll.scrollTo(targetTop, { stick: false, kind: 'board-jump' });
      } else {
        onChatScroll.user?.('board-jump');
        stickRef.current = false;
        container.scrollTop = Math.max(0, Math.min(targetTop, Math.max(0, container.scrollHeight - container.clientHeight)));
      }
    };
    const pulseNode = node => {
      if (!node) return;
      node.removeAttribute('data-board-landed');
      void node.offsetWidth;
      node.setAttribute('data-board-landed', '');
      clearTimeout(boardLanding.current);
      boardLanding.current = setTimeout(() => node.removeAttribute('data-board-landed'), 1700);
    };
    const immediate = findExact();
    if (immediate) scrollToNode(immediate);
    const t1 = setTimeout(() => {
      if (boardJumpSeq.current !== seq) return;
      const node = findTarget();
      if (!node) return;
      scrollToNode(node);
      pulseNode(node);
    }, 24);
    const t2 = setTimeout(() => {
      if (boardJumpSeq.current !== seq) return;
      const node = findTarget();
      if (node) scrollToNode(node);
    }, 110);
    boardJumpTimers.current = [t1, t2];
  });
  const replyToHighlight = useLatestCallback(item => {
    if (!item) return;
    const ref = item.path ? ` (${item.path})` : item.url ? ` (${item.url})` : '';
    const quote = `> ${item.title}${ref}\n\n`;
    setDraft(current => current.trim() ? `${current.trimEnd()}\n\n${quote}` : quote);
    setTimeout(() => composerRef.current?.focus({ preventScroll: true }), 0);
  });
  const openExternal = url => act('external', () => api.invoke('app.openExternal', { url }));
  const openChatLink = url => {
    const link = parseChatLink(url);
    if (link?.kind === 'app') {
      const result = openAppDestination(link);
      if (!result.ok && result.reason) setNotice(result.reason);
      return;
    }
    if (!isDesktop && link?.kind === 'web') { window.open(link.url, '_blank', 'noopener,noreferrer'); return; }
    if (link?.kind === 'web' && capabilities.nativeBrowser) { revealBrowser(); return act('chat-link', () => api.invoke('browser.navigate', { url: link.url, conversationId: browserConversationId })); }
    return act('chat-link', () => api.invoke('app.openLink', { url, conversationId: browserConversationId }));
  };
  const fileLinkContextMenu = event => {
    if (!isDesktop) return;
    const url = event.target.closest?.('.markdown a')?.getAttribute('href');
    if (parseChatLink(url)?.kind !== 'file') return;
    event.preventDefault(); event.stopPropagation();
    return act('chat-file-menu', () => api.invoke('app.fileLinkMenu', { url, conversationId: browserConversationId, x: event.clientX, y: event.clientY }));
  };
  // A direct click always shows the pane; automatic reveal only governs AI-driven navigation.
  const messageLink = useLatestCallback(openChatLink);
  const messageAsk = useLatestCallback(askAnother);
  const messageEdit = useLatestCallback((message, index) => setBranchEdit({ message, index, text: String(message.content || '') }));
  const messageBranch = useLatestCallback(branch);
  const messageSpeak = useLatestCallback(text => voice.speak(text));
  const messageFurther = useLatestCallback(insertTaskRequest);
  const messageCancelFollowup = useLatestCallback(id => act('followup-cancel', () => api.invoke('chat.followup.cancel', { conversationId: conversation.id, id })));
  const liftGuard = useLatestCallback(id => act('guard-remove', async () => { const conversationId = conversation.id; const result = await api.invoke('chat.guard.remove', { conversationId, id }); patchChat(conversationId, chat => ({ ...chat, guards: result.guards })); }));
  const configureIssueInbox = useLatestCallback(patch => act('issue-inbox-config', async () => {
    const inbox = await api.invoke('issueInbox.configure', patch);
    setData(previous => ({ ...previous, issueInbox: inbox }));
  }));
  const triageIssueInbox = useLatestCallback(ids => act('issue-inbox-triage', async () => {
    await api.invoke('issueInbox.triageNow', ids ? { ids } : {});
  }));
  const updateIssueInboxItem = useLatestCallback(patch => act('issue-inbox-update', async () => {
    await api.invoke('issueInbox.update', patch);
  }));
  const clearClosedIssueInbox = useLatestCallback(() => act('issue-inbox-clear', async () => {
    const inbox = await api.invoke('issueInbox.clearClosed', {});
    setData(previous => ({ ...previous, issueInbox: inbox }));
  }));
  const messageAnswer = useLatestCallback(answerQuestion);
  const messageContinue = useLatestCallback(continueQuestion);
  function navigateBrowserAddress(event) {
    event.preventDefault();
    if (!browserAddress.trim()) return;
    const input = event.currentTarget.querySelector('input');
    return act('browser-navigate', async () => {
      const url = browserAddressUrl(browserAddress);
      input?.blur(); browserAddressFocused.current = false; setBrowserAddress(url);
      await api.invoke('browser.navigate', { url, conversationId: browserConversationId });
    });
  }
  const openUsagePage = provider => act('usage-page', async () => { const url = provider === 'codex' ? 'https://chatgpt.com/codex/settings/usage' : provider === 'muse-code' ? 'https://accountscenter.meta.com/' : 'https://claude.ai/settings/usage'; setBrowserOpen(true); await api.invoke('browser.navigate', { url, conversationId: browserConversationId }); });
  const refreshUsageDetails = async () => { const read = usageUpdates.read(); const usage = await api.invoke('usage.refresh', { details: true }); const reconcileUsage = usageUpdates.snapshot(usage, read); setData(previous => ({ ...previous, usage: reconcileUsage(previous.usage) })); };
  const useResetCredit = (provider, creditId) => api.invoke('usage.resetCredit', { provider, ...(typeof creditId === 'string' ? { creditId } : {}) });

  const windowToolbar = hasWindowHeader(data.window);
  const toolbarTitle = <div className="topbar-title"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button><span className={`topbar-heading ${page === 'chat' && conversation && titlesPending.includes(conversation.id) ? 'is-naming' : ''}`} title={page === 'chat' && conversation ? conversation.title : undefined}>{page === 'chat' && privateChat ? 'Temporary chat' : page === 'chat' && conversation ? conversation.title : pageTitles[page]}</span>{page === 'chat' && conversation && <span className="topbar-provider">{providers[activeProvider]?.name}</span>}</div>;
  const toolbarActions = <div className="topbar-actions">{page==='chat'&&isDesktop&&!privateChat&&(featureSurfaces.panels.length>0||!!dockPanel)&&<FeaturePanelButton panels={featureSurfaces.panels} active={dockPanel} onPick={setFeaturePanel}/>}{page==='chat'&&hudActive&&<HudActivityToggles showUpdates={appearance.hudShowUpdates} showCot={appearance.hudShowCot} onToggleUpdates={()=>saveAppearance({hudShowUpdates:!appearance.hudShowUpdates})} onToggleCot={()=>saveAppearance({hudShowCot:!appearance.hudShowCot})}/>}{page==='chat'&&<HudToggle hidden={hudHidden} onToggle={()=>{setHudHidden(value=>!value);setTimeout(()=>composerRef.current?.focus({preventScroll:true}),0);}}/>}<InterfaceView compact view={interfaceView} onChange={chooseInterfaceView}/>{isDesktop&&<UpdateButton onOpen={()=>openSettings('updates')}/>}{page==='chat'&&conversation&&pendingQuestionGroups.length>0&&<button type="button" className="secondary-button question-popup-trigger" aria-label="Answer questions" onClick={()=>questionSession.open(pendingQuestionGroups[0].id)}><MessageSquare size={14}/>Your input ({pendingQuestionGroups.length})</button>}{page==='chat'&&conversation&&<div className="chat-jump-buttons"><button aria-label="Scroll to top of chat" onClick={()=>jumpChat(false)}><ArrowUp size={12}/><span>Top</span></button><button aria-label="Scroll to bottom of chat" onClick={()=>jumpChat(true)}><ArrowDown size={12}/><span>Bottom</span></button></div>}{isWeb && <span className="local-indicator"><span className="status-dot" />{runtime.executor?.label || 'Private server'}</span>}{isDesktop && !privateChat && page === 'chat' && effectivePermission === 'full' && <button className="elevated-pill" onClick={() => openSettings('permissions')} title={chatPermission ? 'This chat can act without asking. Change it from the shield in the message box.' : 'Agents can act without asking by default. Click to review.'}><ShieldAlert size={14} />Full access</button>}{isDesktop && !privateChat && page === 'chat' && effectivePermission === 'read-only' && <button className="readonly-pill" onClick={() => openSettings('permissions')} title={chatPermission ? 'This chat can only read. Change it from the shield in the message box.' : 'Agents can only read by default. Click to change.'}><Eye size={14} />Read only</button>}{data.sync?.enabled && <button className={`topbar-sync ${data.sync.state || 'disconnected'}`} onClick={() => navigate('settings')} title={data.sync.error || syncLabel(data.sync)}>{syncLabel(data.sync)}</button>}{isDesktop && (()=>{const shown=workflow.active?workflow.hasPanel('notes'):notesOpen;return <button type="button" className={`notes-toggle ${shown?'active':''}`} aria-label="Notes" aria-expanded={shown} disabled={privateChat} title={privateChat?'Notes are unavailable in temporary chats':'Keep ideas and prepare messages without sending'} onClick={()=>{if(workflow.active){navigate('chat');if(shown)workflow.hide('notes');else workflow.show('notes');}else if(shown)setNotesCloseRequest(value=>value+1);else{navigate('chat');setNotesOpenRequest(true);}}}><StickyNote size={15} /><span>Notes</span></button>;})()}{capabilities.nativeBrowser && !privateChat && <button className={`browser-toggle ${browserPanelOpen ? 'active' : ''}`} onClick={() => chooseBrowserVisibility(!browserPanelOpen)} aria-pressed={browserPanelOpen} aria-label="Browser" title="Open embedded browser"><Globe2 size={15} /><span>Browser</span></button>}{page === 'chat' && conversation && !hudHidden && <button type="button" className={`icon-button task-board-trigger${boardShown ? ' active' : ''}`} aria-label="Task Board" title="Live Task Board (highlights, plan, follow-ups & reasoning)" aria-expanded={boardShown} onClick={toggleTaskBoard}><LayoutList size={17} /></button>}{page === 'chat' && conversation && !hudHidden && <button type="button" className={`icon-button chat-outline-trigger${outlineShown ? ' active' : ''}`} aria-label="Topics" title="Topics in this chat" aria-expanded={outlineShown} onClick={() => { if (outlineShown) setOutlineOpen(false); else { if (dockPanel) setFeaturePanel(null); if (boardOpen) setBoardOpen(false); setOutlineOpen(true); } }}><ListTree size={17} /></button>}{page === 'chat' && conversation && <button ref={chatFindButton} className="icon-button chat-find-trigger" aria-label="Find in this chat" title="Find in this chat (Ctrl+F)" aria-expanded={chatFindOpen} onClick={() => chatFindOpen ? closeChatFind() : setChatFindOpen(true)}><Search size={17} /></button>}{page === 'chat' && conversation && !privateChat && <DataExport compact conversationId={conversation.id} onModalChange={setProviderModalVisible} onNotice={setNotice} />}</div>;
  const workflowBrowserPanel=<aside id="browser-panel" className="browser-panel" aria-label="Embedded browser"><div className="browser-panel-heading"><span><Globe2 size={15} /><strong>{browserInfo.external ? 'My browser' : 'Browser'}</strong></span><div><span className="browser-shared-tag">This chat</span><button className="icon-button" title="Open in default browser" aria-label="Open page in default browser" disabled={!browserInfo.url || browserInfo.url === 'about:blank'} onClick={() => openExternal(browserInfo.url)}><ExternalLink size={14} /></button><button className="icon-button" aria-label="Close embedded browser" onClick={() => chooseBrowserVisibility(false)}><X size={17} /></button></div></div>{!browserInfo.external && <BrowserTabs info={browserInfo} onNew={() => act('browser-tab', () => api.invoke('browser.tab.new', { conversationId: browserConversationId }))} onSelect={tabId => act('browser-tab', () => api.invoke('browser.tab.select', { tabId, conversationId: browserConversationId }))} onClose={tabId => act('browser-tab', () => api.invoke('browser.tab.close', { tabId, conversationId: browserConversationId }))} />}<form className="browser-toolbar" onSubmit={navigateBrowserAddress}><button type="button" className="icon-button" aria-label="Go back" disabled={!browserInfo.canGoBack} onClick={() => act('browser-back', () => api.invoke('browser.back', { conversationId: browserConversationId }))}><ArrowLeft size={15} /></button><button type="button" className="icon-button" aria-label="Go forward" disabled={!browserInfo.canGoForward} onClick={() => act('browser-forward', () => api.invoke('browser.forward', { conversationId: browserConversationId }))}><ArrowRight size={15} /></button><button type="button" className="icon-button" aria-label={browserInfo.loading ? 'Stop loading page' : 'Reload page'} title={browserInfo.loading ? 'Stop loading page' : 'Reload page'} onClick={() => act('browser-load-control', () => api.invoke(browserInfo.loading ? 'browser.stop' : 'browser.reload', { conversationId: browserConversationId }))}>{browserInfo.loading ? <Square size={13} /> : <RefreshCw size={14} />}</button><div className="browser-address"><Globe2 size={12} /><input aria-label="Browser address" placeholder="Search Google or enter an address" value={browserAddress} onChange={event => setBrowserAddress(event.target.value)} onFocus={event => { browserAddressFocused.current = true; event.target.select(); }} onBlur={() => { browserAddressFocused.current = false; }} /><button type="submit" aria-label="Search or navigate"><ArrowRight size={13} /></button></div></form><div className="browser-host" ref={browserHostRef}>{browserLayout.resizing && !browserInfo.external && <div className="browser-resize-preview">Resizing browser...</div>}{browserInfo.external && <div className="connected-browser-info"><strong>{browserInfo.connected ? 'Working in your browser' : 'Browser disconnected'}</strong><p>{browserInfo.connected ? 'This chat uses its own tab in your connected Chrome or Edge profile. Continue sign-ins there. Website actions and page reads still use Exomina’s permissions.' : 'Open the Exomina extension in your browser to reconnect, or choose the built-in browser in Tools.'}</p><button className="text-button" onClick={() => navigate('tools')}>Browser connection settings</button></div>}{!api && <EmptyState icon={Globe2} title="Open the desktop app to browse">The embedded browser runs in the desktop app. Enable browser tools to let your selected provider use it.</EmptyState>}</div><div className="browser-footer"><span className="status-dot" /><span>{browserInfo.error || (browserInfo.loading ? (browserInfo.pageReady ? 'Page ready; loading extras…' : 'Loading…') : browserInfo.title && browserInfo.title !== 'Browser' ? browserInfo.title : 'Browser for this chat')}</span><button onClick={() => navigate('tools')}>Tool controls <Settings2 size={11} /></button></div></aside>;
  const workflowPanels={
    browser:workflowBrowserPanel,
    notes:<Scratchpad embedded disabled={privateChat} connections={data.connections} providers={data.providers||[]} projects={data.workbench?.projects||[]} workspace={settings.workspace} onOpenChat={async id=>{window.focus();await refresh();await selectConversation({id});}} onInsert={text=>{window.focus();setDraft(current=>current.trim()?current+'\n\n'+text:text);setNotice('Note text added to your next message.');setTimeout(()=>composerRef.current?.focus({preventScroll:true}),0);}}/>,
    terminal:conversation&&!privateChat?<TerminalPanel fill conversationId={conversation.id} messages={visibleMessages} running={running} onStopAgent={cancel} onDraft={(text,id)=>setDraft(current=>current.trim()?current+'\n\n'+text:text,id)} onClose={()=>workflow.hide('terminal')}/>:<p className="workflow-panel-message">Open a saved chat to use its command console. Commands follow that chat’s permissions.</p>,
    workbench:<Workbench commandRequest={libraryCommand} onCommandConsumed={()=>setLibraryCommand(null)} standard={standardView} onView={chooseInterfaceView} value={data.workbench} conversations={savedConversations} rndCatalog={catalog} catalog={catalog.filter(p=>['subscription','local'].includes(p.mode)&&providerReady(data.connections.find(c=>c.id===p.id)))} providerModels={data.providerModels} modelPreferences={modelPreferences} connections={data.connections} onConnections={openConnections} onModelOptions={() => openSettings('models')} onSettings={openSettings} messaging={data.messaging} refresh={refresh} onOpen={item=>{window.focus();selectConversation(item);}} onNew={(...args)=>{window.focus();newChat(...args);}} onPrompt={prompt=>{window.focus();insertPrompt(prompt);}} onOpenTools={()=>navigate('tools')}/>,
  };
  const workflowToolbarActions=<>{toolbarActions}<WorkspaceMap open={workspaceMapOpen} onChange={setWorkspaceMapOpen} desktop={isDesktop} privateChat={privateChat} canBrowse={capabilities.nativeBrowser} localFiles={capabilities.localFiles} settings={settings} onPrompt={addExplorePrompt} onNavigate={navigate} onSettings={openSettings} onNotes={()=>{navigate('chat');if(workflow.active)workflow.show('notes');else setNotesOpenRequest(true);}}/><WorkflowControls workspace={workflow} standard={standardView}/></>;
  return <InterfaceViewContext.Provider value={interfaceView}><QuestionDraftContext.Provider value={questionSession}><><a className="skip-content" href="#main-content" onClick={event=>{event.preventDefault();document.getElementById('main-content')?.focus();}}>Skip to main content</a><div data-interface-view={interfaceView} data-hud={hudActive ? 'hidden' : undefined} data-hud-peek={hudPeek ? 'true' : undefined} className={`app-frame ${windowToolbar ? 'has-window-toolbar' : ''}`}><WindowHeader state={data.window} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} onHome={newChat}>{toolbarTitle}{workflowToolbarActions}</WindowHeader><div ref={browserLayout.shellRef} style={{ '--browser-width': `${browserLayout.width}px` }} data-browser-overlay={browserLayout.overlay ? 'true' : undefined} className={`app-shell ${isWeb ? 'web-app' : 'desktop-app'} ${!workflow.active && browserOpen && capabilities.nativeBrowser ? 'browser-open' : ''} ${browserLayout.resizing || workflow.resizing ? 'browser-resizing' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
    {sidebarOpen && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? 'expanded' : ''}`}>
      <button className="brand" onClick={newChat} aria-label="Exomina home"><Logo /><span>Exomina</span></button>
      <div className="new-chat-actions"><button className="new-chat-button" onClick={newChat}><Plus size={17} /><span>New chat</span><kbd>Ctrl N</kbd></button>{isDesktop&&<button type="button" className="temporary-chat-start" title="Start a temporary text-only chat" aria-label="Start temporary chat" aria-pressed={privateChat} onClick={()=>newChat('',true)}><Eye size={16}/></button>}</div>
      <SidebarNav items={[...navigation.filter(item=>isDesktop||!['workbench','notes'].includes(item.id))].map(item=>({...item,disabled:item.id==='notes'&&privateChat,expanded:item.id==='notes'?(workflow.active?workflow.hasPanel('notes'):notesOpen):undefined}))} featureItems={isDesktop?featureSurfaces.pages.map(item=>({id:'feature:'+item.id,label:item.title,icon:Blocks})):[]} page={page} onNavigate={next=>{if(next==='notes'){navigate('chat');if(workflow.active)workflow.show('notes');else setNotesOpenRequest(true);}else navigate(next);}} newMemoryCount={newMemoryCount} needsConnection={data.connections.length>0&&!data.connections.some(providerReady)} />
      <ChatSidebar desktop={isDesktop} featurePages={isDesktop?featureSurfaces.pages:undefined} onNavigate={next=>{setSidebarOpen(false);navigate(next);}} onSettings={section=>{setSidebarOpen(false);openSettings(section);}} focusRequest={searchFocusRequest} onSearch={data.libraryCompact?searchLibrary:undefined} titlesPending={titlesPending} onRetitle={item => updateConversation('conversations.retitle', { id: item.id })} conversations={sidebarConversations} selectedId={page === 'chat' ? selectedId : null} activeIds={runningIds} unreadIds={unread} onSelect={selectConversation} onUpdate={updateConversation} onModalChange={setChatModalVisible} onDelete={confirmChatDelete} issueInbox={data.issueInbox} onSetIssueInbox={isDesktop ? id => configureIssueInbox({ targetConversationId: id }) : undefined} />
      <div className="sidebar-notebook-host">{isDesktop&&!workflow.active&&<Scratchpad returnFocusSelector='button[aria-label="Notes"]:not(.notes-trigger)' disabled={privateChat} openRequest={notesOpenRequest} closeRequest={notesCloseRequest} onOpenHandled={()=>setNotesOpenRequest(false)} onOpenChange={setNotesOpen} portalTarget={browserPanelOpen?notesPortalTarget:null} relocationRef={notesRelocationRef} connections={data.connections} providers={data.providers||[]} projects={data.workbench?.projects||[]} workspace={settings.workspace} onOpenChat={async id=>{await refresh();await selectConversation({id});}} onInsert={text=>{setDraft(current=>current.trim()?current+'\n\n'+text:text);setTimeout(()=>composerRef.current?.focus({preventScroll:true}),0);}}/>}</div>
      <DraftPresence store={draftStore} draftKey={draftKey}>{hasDraft => <Companion appearance={appearance} name={settings.personalization?.soul?.name || 'Vesper'} working={runningIds.length > 0} needsInput={approvals.length > 0 || pendingQuestionGroups.length > 0} voice={voice} voiceSettings={settings.voice} reply={visibleMessages.filter(m=>m.role==='assistant').at(-1)?.content||''} canTalk={isDesktop&&page==='chat'&&!privateChat&&!running&&!hasDraft&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(connection)&&!selectedId?.startsWith('pending-')} canRealtime={isDesktop&&page==='chat'&&!privateChat&&!running&&!hasDraft&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(data.connections?.find(item=>item.id==='codex'))&&!selectedId?.startsWith('pending-')} onVoiceSettings={()=>openSettings('voice')} onTalk={isDesktop?mode=>voice.active?voice.stop():voice.start(mode):undefined} onNeedsInput={()=>{navigate('chat');if(pendingQuestionGroups.length)questionSession.open(pendingQuestionGroups[0].id);else if(approvals[0]?.conversationId)selectConversation({id:approvals[0].conversationId});}} onCustomize={() => openSettings('personalization')} onHide={() => saveAppearance({ companionEnabled: false })} />}</DraftPresence>
      {isDesktop && !standardView && conversation && !privateChat && <button type="button" className="nav-item" aria-pressed={workflow.active?workflow.hasPanel('terminal'):terminalOpen} onClick={() => { if(page!=='chat')navigationRevision.current++;setPage('chat'); if(workflow.active){if(workflow.hasPanel('terminal'))workflow.hide('terminal');else workflow.show('terminal');}else setTerminalOpen(value => !value); }}><Terminal size={17} /><span>Terminal</span></button>}
      <div className="sidebar-bottom"><div className="sidebar-interface-view"><InterfaceView compact view={interfaceView} onChange={chooseInterfaceView}/></div>{(page==='connections'||!data.connections.some(providerReady))&&<button type="button" className={`nav-item ${page==='connections'?'active':''}`} aria-label="AI connections" aria-current={page==='connections'?'page':undefined} onClick={()=>openConnections(null)}><KeyRound size={16}/><span>AI connections</span></button>}{isDesktop && <UsageSidebar resetPending={data.usageResetPending} connections={data.connections} usage={data.usage} onRefresh={refreshUsageDetails} onReset={useResetCredit} onManage={openUsagePage} onDetails={() => openSettings('usage')} />}<button className={`nav-item settings-nav ${page === 'settings' ? 'active' : ''}`} aria-label="Settings" title={data.version?`Settings · v${buildIdentity(data.build||{version:data.version})}`:'Settings'} onClick={() => navigate('settings')}><Settings2 size={17} strokeWidth={1.65} /><span>Settings</span>{data.version && <span className="version" title={data.build?.id}>v{buildIdentity(data.build||{version:data.version})}</span>}</button>{isWeb && <div className="sidebar-status" title="Chats and memory are stored on your private server."><span className="status-dot" /><span>{session.displayName || 'Private workspace'}</span></div>}</div>
    </aside>

    <WorkflowWorkspace workspace={workflow} panels={workflowPanels}><main id="main-content" tabIndex={-1} className="main-shell" onContextMenu={fileLinkContextMenu}>
      <MatrixRain appearance={appearance} />
      <Palimpsest appearance={appearance} working={runningIds.length > 0} waiting={approvals.length > 0 || pendingQuestionGroups.length > 0} />
      <Nightshift appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <Heliograph appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <Fathom appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <Solaris announceRef={streamAnnounces} appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <Rapture appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <Skynet appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      <SceneTheme announceRef={streamAnnounces} appearance={appearance} hud={hudActive} working={!!runs[selectedId]} waiting={approvals.length>0||pendingQuestionGroups.length>0} message={lastReply} selectedId={selectedId} selectedTitle={conversation?.title||''} others={sceneOthers} onOpenChat={openSceneChat} scrollTarget={scrollRef} needsInput={questionGroups.some(needsQuestionAnswer)} privateChat={privateChat} onOpenRnd={openSceneRnd}/>
      {!windowToolbar && <header className="topbar">{toolbarTitle}{workflowToolbarActions}</header>}

      {isWeb && !transportOnline && <div className="connection-banner" role="status"><CloudIcon /><span>Connection interrupted. Reconnecting to your private server…</span></div>}
      {error && <div className="feedback error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button></div>}
      {page === 'chat' && conversation?.archived && <div className="archived-chat-banner"><span>This chat is archived.</span><button onClick={() => updateConversation('conversations.archive', { id: conversation.id, archived: false }).catch(() => {})}>Restore chat</button></div>}
      {authLink && <ProviderSignIn key={authLink.loginId||authLink.url} auth={authLink} name={providers[authLink.provider]?.name} onClose={()=>{const current=authLink;setAuthLink(null);if(current.loginId)api.invoke('provider.authCancel',{provider:current.provider,loginId:current.loginId}).catch(()=>{});}}/>}
      <OlderLibraryCard library={data.olderLibrary} />
      {notice && <div className="toast" role="status"><Check size={17} /><span>{notice}</span><button aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={15} /></button></div>}
      {loading ? <div className="loading-page"><Logo /><Spinner size={20} /><span>Opening your workspace…</span></div> : <>

      {page === 'chat' && <ChatErrorBoundary resetKey={selectedId || 'new'} onNewChat={newChat}><div className={`chat-page ${conversation ? 'has-conversation' : 'is-home'} ${privateChat ? 'is-private' : ''} ${taskSetup ? 'is-task-setup' : ''} ${dockPanel&&isDesktop&&!privateChat ? 'has-feature-panel' : ''}${outlineShown ? ' has-outline' : ''}${boardShown ? ' has-task-board' : ''}`}>
        {outlineShown && <ChatOutline chatId={conversation.id} title={conversation.title || ''} messages={visibleMessages} scrollRef={scrollRef} replying={running} onJump={jumpToChapter} onClose={() => setOutlineOpen(false)} />}
        {boardShown && <TaskBoardPanel conversationId={conversation.id} message={latestAssistantReply} running={running} tab={boardTab} onTabChange={setBoardTab} onJump={jumpToBoardTarget} onLink={messageLink} onReplyHighlight={replyToHighlight} onOpenQuestion={openBoardQuestion} onClose={closeTaskBoard} />}
          {dockPanel&&isDesktop&&!privateChat&&<FeatureDock panel={dockPanel} onClose={()=>setFeaturePanel(null)} onDraftRequest={()=>prepareFeatureDraft(false)}/>}
        {privateChat && <div className="temporary-chat-banner" role="status"><Eye size={16}/><div><strong>Temporary chat · text only</strong><p>Exomina saves no chat history or memories. Leaving this chat discards it. Tools, uploads and voice are off.</p><p>Messages still go to {providers[activeProvider]?.name || 'your provider'}. Training and retention follow its own settings.</p>{!temporarySupported(activeProvider)&&<p>Choose ChatGPT, Claude or an API connection. Temporary mode is unavailable for this client.</p>}</div><button type="button" className="text-button" onClick={()=>newChat()}>End temporary chat</button></div>}
        {conversation && chatFindOpen && <ChatFind key={conversation.id} messages={visibleMessages} query={chatFindQuery} onQuery={value => { cancelChatHitScroll(); pendingChatHit.current = null; setChatFindQuery(value); setChatFindHit(null); }} onHit={showChatHit} onClose={closeChatFind} />}
        {conversation && !hudHidden && !privateChat && data.issueInbox?.targetConversationId === conversation.id && <IssueInboxStrip inbox={data.issueInbox} running={running} onConfigure={configureIssueInbox} onTriageNow={triageIssueInbox} onUpdateItem={updateIssueInboxItem} onClearClosed={clearClosedIssueInbox} onOpenChat={selectConversation} />}
        {conversation && !hudHidden && !privateChat && <TaskBriefStrip conversationId={conversation.id} message={latestAssistantReply} running={running} boardOpen={boardShown} onToggleBoard={toggleTaskBoard} onOpenBoardTab={openTaskBoard} onOpenQuestion={openBoardQuestion} onLink={messageLink} onReplyHighlight={replyToHighlight} />}
        <div className="chat-scroll" key={`scroll:${selectedId || 'new'}`} ref={scrollRef} onScroll={onChatScroll}>
          {(() => {
            const pendingIdx = pendingChatHit.current?.id === conversation?.id && Number.isInteger(pendingChatHit.current?.messageIndex) ? pendingChatHit.current.messageIndex : Infinity;
            const hitIdx = Number.isInteger(chatFindHit?.messageIndex) ? chatFindHit.messageIndex : Infinity;
            const jumpIdx = Number.isInteger(messageRevealTarget) ? messageRevealTarget : Infinity;
            const minRequired = Math.min(pendingIdx, hitIdx, jumpIdx);
            const messageStartIndex = visibleMessages.length <= CHAT_WINDOW_THRESHOLD
              ? 0
              : Math.min(
                  Math.max(0, visibleMessages.length - messageRevealLimit),
                  Number.isFinite(minRequired) ? Math.max(0, minRequired - 6) : Infinity,
                );
            return taskSetup && !conversation && !privateChat ? <TaskStart initial={draftTask || taskSetupDraft || {projectId:draftProject}} onSetupChange={setTaskSetupDraft} attachments={draftAttachments} onAddFiles={addAttachments} onRemoveFile={id=>setAttachmentDrafts(previous=>({...previous,[attachmentKey]:draftAttachments.filter(item=>item.uploadId!==id)}))} uploading={uploading} projects={data.workbench?.projects} onChooseFolder={chooseTaskFolder} catalog={pickerCatalog} provider={activeProvider} model={activeModel} usage={data.usage} permissionLabel={modeInfo(data.permissionModes,effectivePermission).label} providerName={providers[activeProvider]?.name || 'AI'} ready={canUseConnection(connection)} canUseConnection={canUseConnection} connections={data.connections} onPickProvider={pickProvider} settings={settings} capabilities={capabilities} onControls={()=>navigate('tools')} onConnections={()=>navigate('connections')} onCancel={()=>{setTaskSetup(false);setTaskSetupDraft(null);}} onReview={reviewTask}/> : !conversation ? !privateChat && !draftTask && <StandardHome onTutorials={()=>navigate('tutorials')} connections={data.connections} conversations={savedConversations} onConnections={()=>navigate('connections')} onControls={()=>navigate('tools')} Logo={Logo} live={savedConversations.filter(chat => runningIds.includes(chat.id))} onStart={openTaskSetup} onOpen={selectConversation} onImport={capabilities.localFiles ? importChats : undefined} onIdea={insertPrompt} importing={busyAction === 'archive-import'} workspace={settings.workspace} onChooseFolder={capabilities.localFiles ? chooseWorkspace : undefined} onOpenLibrary={isDesktop ? () => navigate('workbench') : undefined} onSettings={openSettings} onNavigate={navigate} onLibraryTab={tab => { setLibraryCommand({ id: Date.now(), kind: 'tab', tab }); navigate('workbench'); }} onReviewApproval={() => { const card = document.querySelector('.approval-card'); card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); card?.querySelector('button')?.focus(); }} morningStrip={morningStrip} firstRunDismissed={firstRunDismissed || settings.tutorialProgress?.['first-run-done'] === true || settings.tutorialProgress?.firstRunDone === true} onDismissFirstRun={() => { setFirstRunDismissed(true); try { localStorage.setItem('exomina.firstRunDone', '1'); } catch {} saveSettings({ tutorialProgress: { ...settings.tutorialProgress, 'first-run-done': true } }).catch(() => {}); }}/> : <div className="messages" aria-live="polite" aria-relevant="additions text"><ChatMessageList messages={visibleMessages} startIndex={messageStartIndex} onShowEarlier={() => setMessageRevealLimit(n => n + 100)} onShowAll={() => setMessageRevealLimit(visibleMessages.length)} defaultProvider={conversation.provider} providers={providers} assistantName={settings.personalization?.soul?.name || ''} running={running} hit={chatFindHit} boardJump={boardJump} hud={hudActive} hudShowUpdates={appearance.hudShowUpdates} hudShowCot={appearance.hudShowCot} temporary={privateChat} catalog={pickerCatalog} connections={data.connections} query={chatFindOpen ? chatFindQuery : ''} onLink={messageLink} onAsk={messageAsk} onEdit={messageEdit} onBranch={messageBranch} onSpeak={messageSpeak} onFollowupCancel={messageCancelFollowup} onQuestionAnswer={messageAnswer} onQuestionContinue={messageContinue} onOpenBoard={openBoardOverview} onFurther={messageFurther} onAnnotate={!privateChat ? addAnnotation : undefined} onLightboxChange={setImageLightboxOpen} />{running && visibleMessages.at(-1)?.role === 'user' && <div className="stream-status"><span className="thinking-dots"><i /><i /><i /></span><span>Starting {providers[activeProvider]?.name || 'the AI'}…</span></div>}
            {queues[selectedId]?.length > 0 && <div className="queued-list" aria-label="Queued and recovered follow-ups">{queues[selectedId].map(item => <div className="queued-item" key={item.id}>
              <div><p>{item.text}</p><MessageFiles attachments={item.attachments} />
                {item.attachments?.some(file => file.kind === 'image') && <small>{item.attachments.filter(file => file.kind === 'image').length} image(s) attached</small>}
                <small>{queuedFollowupStatus(item)}</small>
                {item.recovered && <small>Queued with {item.provider}{item.model ? ' · '+item.model : ''}. Copying keeps this recovery until you discard it.</small>}
                {item.missingAttachments?.length > 0 && <small>{item.missingAttachments.length} attachment(s) unavailable in the current workspace. Remove or attach them again before sending.</small>}
              </div>
              {item.recovered ? <><button type="button" className="text-button" disabled={item.saving} onClick={() => unqueue(item)}>Copy to draft</button><button type="button" className="text-button" disabled={item.saving} onClick={() => discardQueued(item)}>Discard recovery</button></> : <button type="button" className="icon-button" aria-label="Return this follow-up to draft" title="Return text and attachments to the message box and keep a recovery copy" onClick={() => unqueue(item)}><X size={14} /></button>}
            </div>)}</div>}</div>;
          })()}
        </div>
        {!taskSetup && <div className="composer-region">
          {isDesktop&&!privateChat&&!selectedId?.startsWith('pending-')&&<FeatureBuildCard conversationId={conversation?.id} onDraft={text=>featureDraft(text,false)} onPreviewPlacement={previewPlacement}/>}
          {!privateChat&&conversation?.approachRefinements?.length>0&&<TaskRefinements records={conversation.approachRefinements}/>}
          {!privateChat && (conversation?.taskGuide || (!conversation && draftTask)) && <TaskActions key={conversation?.id || 'task-draft'} guide={conversation?.taskGuide || draftTask} draft={!conversation} messages={visibleMessages} running={running} onEdit={()=>setTaskSetup(true)} onCheck={()=>insertTaskRequest(CHECK_TASK_REQUEST)} onRepeat={()=>insertTaskRequest(REPEAT_TASK_REQUEST)} onSave={saveTaskPrompt} onModalChange={setTaskPromptVisible}/>}
          {pendingApproval && <ApprovalCard approval={pendingApproval} count={approvals.length} busy={busyAction === 'approval'} onRespond={response => respondApproval(pendingApproval, response)} chatTitle={pendingApproval.conversationId && pendingApproval.conversationId !== selectedId ? data.conversations.find(item => item.id === pendingApproval.conversationId)?.title : null} onOpenChat={() => { const chat = data.conversations.find(item => item.id === pendingApproval.conversationId); if (chat) selectConversation(chat); }} />}
          {!canUseConnection(connection) && api && <div className="connect-hint">{connection?.checking ? <Spinner size={14} /> : <KeyRound size={14} />}<span>{connection?.checking ? connection.detail || 'Checking account connection…' : connection?.available === false || (isWeb && ['subscription', 'local'].includes(providers[activeProvider]?.mode) && connection?.available !== true) ? connection?.unavailableReason || 'This provider is unavailable on this host.' : `Connect ${providers[activeProvider]?.name || 'this provider'} to send a message.`}</span>{!connection?.checking && <button type="button" disabled={busyAction === `connect-${activeProvider}`} onClick={() => isDesktop && providers[activeProvider]?.mode === 'subscription' && connection?.available !== false ? connect(activeProvider) : openConnections()}>{busyAction === `connect-${activeProvider}` ? <Spinner size={14}/> : <KeyRound size={13}/>}Reconnect {providers[activeProvider]?.name || 'account'}</button>}</div>}
          {hudActive && running && <HudPulse label={providers[activeProvider]?.name || 'Your AI'} />}
          {connection?.connected === true && canUseConnection(connection) && <UsageBanner provider={activeProvider} usage={data.usage} onSwitch={() => setModelOpen(true)} compact={standardView} />}
          {conversation?.guards?.length > 0 && <div className="chat-guards" aria-label="Chat guards">{conversation.guards.map(guard => <span className="composer-chip chat-guard" key={guard.id} title={guard.quote}><span>{guardLabel(guard)}</span><button type="button" aria-label={`Lift guard: ${guardLabel(guard)}`} disabled={busyAction === 'guard-remove'} onClick={() => liftGuard(guard.id)}>Lift</button></span>)}</div>}
          {!privateChat && chatAnnotations.length > 0 && <InlineAnnotationTray annotations={chatAnnotations} onRemove={removeAnnotation} onClear={clearAnnotations} onInsertDraft={text => { setDraft(current => current.trim() ? current + '\n\n' + text : text); clearAnnotations(); setTimeout(() => composerRef.current?.focus({ preventScroll: true }), 0); }} />}
          <ComposerDraft store={draftStore} draftKey={draftKey} composerRef={composerRef}>{(draft, composerSize) => {
            const suggestion = draft ? '' : nextPrompt;
            const feedback = attachmentFeedback.current;
            const feedbackHere = !privateChat && feedback?.key === draftKey && feedback.text === draft
              ? feedback : null;
            return <form className={`composer ${running ? 'is-running' : ''}`} onSubmit={sendMessage} onDragOver={event => { if (isDesktop && Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault(); }} onDrop={event => { if (isDesktop && event.dataTransfer.files.length) { event.preventDefault(); addAttachments(event.dataTransfer.files); } }}>
            {!privateChat && commandHelp && <ComposerCommandHelp onClose={()=>setCommandHelp(false)} onPick={text=>{setCommandHelp(false);insertPrompt(text);}}/>}{!privateChat && !commandHelp && <PromptSuggestions draft={draft} prompts={data.workbench?.prompts} commands={isDesktop} onPick={insertPrompt}/>}{!privateChat && <AmbitionBar key={attachmentKey} draft={draft} disabled={!api} onChange={text => setDraft(text)}/>}<AttachmentDraft attachments={draftAttachments} onLightboxChange={setImageLightboxOpen} onRemove={id => setAttachmentDrafts(previous => ({ ...previous, [attachmentKey]: draftAttachments.filter(item => item.uploadId !== id) }))} />
            <ComposerAttachmentStatus feedback={feedbackHere} uploading={uploading} />
            <input ref={fileInput} type="file" multiple hidden onChange={event => { addAttachments(event.target.files); event.target.value = ''; }} />
            <div className={`composer-resize ${composerSize.manual ? 'is-manual' : ''}`} {...composerSize.handleProps} />
            <textarea ref={composerRef} aria-label="Message" aria-describedby={feedbackHere ? ATTACHMENT_FEEDBACK_ID : undefined} aria-description={suggestion ? 'Suggested next message: ' + suggestion + '. Press Tab to use it, Escape to dismiss.' : undefined} className={suggestion ? 'has-suggestion' : undefined} placeholder={suggestion || (running ? (isDesktop ? 'Ask a question while work continues…' : 'Add a follow-up for after this reply…') : 'Message Exomina…')} value={draft} rows={conversation ? 2 : 3} disabled={!api} spellCheck={settings.spellcheck?.enabled !== false} onPaste={pasteAttachments} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (isComposingKey(event)) return; if (suggestion && !event.shiftKey && (event.key === 'Tab' || event.key === 'ArrowRight')) { event.preventDefault(); setDraft(suggestion); return; } if (suggestion && event.key === 'Escape') { event.preventDefault(); setDismissedPrompt(lastReply.id); return; } if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage(); } }} />
            {suggestion && <div className="next-prompt-hint"><button type="button" className="next-prompt-use" title="Use this suggestion (Tab)" onMouseDown={event => event.preventDefault()} onClick={() => { setDraft(suggestion); composerRef.current?.focus(); }}><kbd>Tab</kbd><span>Use</span></button><button type="button" className="next-prompt-dismiss" aria-label="Dismiss suggestion" title="Dismiss (Esc)" onMouseDown={event => event.preventDefault()} onClick={() => setDismissedPrompt(lastReply.id)}><X size={12} /></button></div>}
            <div className="composer-toolbar">

              {isDesktop && !privateChat && <VoiceControls api={api} voice={voice} settings={settings.voice} onVoiceChange={changeVoice} onSampleSoundChange={changeSampleSound} canDictate={!uploading && !selectedId?.startsWith('pending-')} canRealtime={!running&&!draft.trim()&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(data.connections?.find(item=>item.id==='codex'))&&!selectedId?.startsWith('pending-')} canAntigravityVoice={!running&&!draft.trim()&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(data.connections?.find(item=>item.id==='antigravity'))&&!selectedId?.startsWith('pending-')} canLiveApi={!running&&!draft.trim()&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(data.connections?.find(item=>item.id==='openai-api'))&&!selectedId?.startsWith('pending-')} canGeminiLive={!running&&!draft.trim()&&!draftAttachments.length&&!uploading&&transportOnline&&canUseConnection(data.connections?.find(item=>item.id==='gemini'))&&!selectedId?.startsWith('pending-')} canTalk={!running && !draft.trim() && !draftAttachments.length && !uploading && transportOnline && canUseConnection(connection) && !selectedId?.startsWith('pending-')} openSettings={openOwnSettings} openConnections={openOwnConnections} />}
              {isDesktop && !privateChat && <button type="button" className="composer-chip attach-button" aria-label="Attach files" title="Attach files (up to 10, 20 MiB total), or paste a screenshot or large text" disabled={uploading || !settings.workspace} onClick={() => fileInput.current?.click()}><Paperclip size={15} /><span className="standard-chip-label">Files</span></button>}
              <ComposerOptions memoryEnabled={settings.memoryEnabled} privateChat={privateChat} openSignal={composerCue?.control === 'context' ? composerCue.id : 0}>
              {isDesktop&&!privateChat&&!!data.workbench?.projects?.length&&<label className="composer-chip project-selector"><Folder size={13}/><select aria-label="Chat project" value={conversation?.projectId||draftProject} disabled={running} onChange={e=>conversation?act('project',async()=>{await api.invoke('projects.assign',{id:conversation.id,projectId:e.target.value});await refresh();}):setDraftProject(e.target.value)}><option value="">No project</option>{data.workbench.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
              {capabilities.localFiles && !privateChat && <button type="button" className={`composer-chip workspace-chip ${settings.workspace ? 'has-workspace' : ''}`} aria-label="Workspace" title={currentProject ? (currentProject.folder ? `Project folder (${currentProject.name}): ${displayWorkspace}` : `Choose folder for project ${currentProject.name}`) : (displayWorkspace ? `Default folder (all chats without a project): ${displayWorkspace}` : 'Choose default folder for chats without a project')} disabled={anyRunning || busyAction === 'workspace'} onClick={currentProject?()=>act('workspace',async()=>{await api.invoke('projects.folder',{id:currentProject.id});await refresh();}):chooseWorkspace}><Folder size={14} /><span>{currentProject?.folder ? 'Project folder' : currentProject ? 'Set project folder' : 'Default folder'}{displayWorkspace && (!currentProject || currentProject.folder) ? ' · ' + folderLabel(displayWorkspace) : ''}</span></button>}
              {!privateChat && <button type="button" className={`composer-chip memory-chip ${settings.memoryEnabled ? 'on' : ''}`} aria-label="Shared memory (all chats)" title={settings.memoryEnabled ? 'Global setting (all chats): shared memory is on and relevant notes are sent with non-temporary chats. Click to turn off for all chats.' : 'Global setting (all chats): shared memory is off for all chats. Click to turn on.'} onClick={() => saveSettings({ memoryEnabled: !settings.memoryEnabled })} aria-pressed={!!settings.memoryEnabled}><Brain size={14} /><span>{standardView?`Memory ${settings.memoryEnabled?'on':'off'} · all chats`:'Memory · all'}</span></button>}
              {!privateChat && <span className="advanced-only"><ChatStyle chat={conversation && !String(conversation.id).startsWith('pending-') ? conversation : null} defaultTone={settings.personalization?.tone} onManage={manageStyle} onChange={changeChatStyle} /></span>}
              {isDesktop && !privateChat && conversation && !selectedId?.startsWith('pending-') && !running &&
                <button type="button" className="composer-chip" onClick={()=>setTransferChat(selectedId)}><Globe2 size={14}/><span>Continue elsewhere</span></button>}
              {!privateChat && conversation && <ContextMeter embedded messages={visibleMessages} smartRouting={settings.smartRouting === true} />}
              </ComposerOptions>
              {isDesktop && !privateChat && <PermissionPicker modes={data.permissionModes} own={chatPermission} defaultMode={settings.permissionMode} running={running} disabled={busyAction === 'chat-permission' || !!selectedId?.startsWith('pending-')} onChange={setChatPermission} onManage={managePermissions} openSignal={composerCue?.control === 'permissions' ? composerCue.id : 0} />}
              {isDesktop && !privateChat && <>
                <button type="button" className={`composer-chip council-chip ${chatCouncil ? 'on' : ''}`} aria-label="Council" aria-pressed={chatCouncil}
                  title={councilTitle || (chatCouncil ? 'Council is on for this chat: your other connected AIs answer each new message on their own first, then the reply maps where they agree, where they split and what would settle it. Uses their usage too. Click to turn off.' : 'Council: have your other connected AIs answer each new message on their own first, then get one reply that maps where they agree and split. Click to turn on for this chat.')}
                  disabled={councilSaving || !!selectedId?.startsWith('pending-')} onClick={() => setChatCouncil(!chatCouncil)}><Users size={14} /><span>Council</span></button>
                <CouncilSeatsPicker key={selectedId || 'draft'} catalog={pickerCatalog} connections={data.connections} providerModels={data.providerModels} usage={data.usage} own={ownCouncilSeats}
                  seats={effectiveCouncilSeats} hidden={hudActive} disabled={!!selectedId?.startsWith('pending-')} saving={councilSaving || busyAction === 'settings'}
                  onChange={changeCouncilSeats} onSetDefault={saveCouncilDefault} modelPreferences={data.settings?.modelPreferences} openSignal={composerCue?.control === 'council' ? composerCue.id : 0} />
              </>}

              {providers[activeProvider]?.mode !== 'subscription' && <span className={`provider-mode-indicator ${providers[activeProvider]?.mode || ''}`}>{providers[activeProvider]?.mode === 'api' ? 'API' : 'Local'}</span>}
              <div className="model-selector" ref={modelArea}><button type="button" className="composer-chip model-chip" aria-label={standardView ? "Choose AI" : "Choose AI, model and effort"} onClick={() => { const opening = !modelOpen; setModelOpen(opening); if (opening && isDesktop) api.invoke('models.refresh', { maxAgeMs: 10 * 60_000 }).catch(() => {}); }} aria-expanded={modelOpen} aria-haspopup="dialog" title={`${providers[activeProvider]?.name} · ${modelText(availableModels, activeModel)}${activeEffort ? ` · ${effortText(selectedModel?.efforts, activeEffort)}` : ''}`}><ProviderMark provider={activeProvider} info={providers[activeProvider]} small />{standardView ? <><span>{providers[activeProvider]?.name || 'AI'}{!['auto', 'default'].includes(activeModel) ? ` · ${modelText(availableModels, activeModel)}` : ''}</span>{activeEffort && effortTierLabel(selectedModel?.efforts, activeEffort) && <span className="chip-sub">{effortTierLabel(selectedModel?.efforts, activeEffort)}</span>}</> : <><span>{activeModel === 'auto' ? `${providers[activeProvider]?.name} · Default` : modelText(availableModels, activeModel)}</span>{activeEffort && <span className="chip-sub">{effortText(selectedModel?.efforts, activeEffort)}</span>}</>}{activeSpeedOption && <span className={`chip-speed ${activeSpeedOption.paid ? 'paid' : ''}`} title={activeSpeedOption.description || activeSpeedOption.label}><Zap size={11} />{activeSpeedOption.label}</span>}<ChevronDown size={12} className="chip-caret" /></button>{modelOpen && <ModelPicker standard={standardView} onAdvanced={()=>chooseInterfaceView("advanced")} native={providers[activeProvider]?.mode === 'subscription'} models={availableModels} model={activeModel} effort={activeEffort} onModel={saveModel} onEffort={saveEffort} speed={activeSpeed} onSpeed={saveSpeed} isDefault={defaultMatchesActive} onSaveDefault={saveModelDefault} paidSpeedConfirmed={!!settings.claudeFastConfirmed} onConfirmPaidSpeed={() => saveSettings({ claudeFastConfirmed: true })} routing={settings.routing || 'auto'} onRouting={!privateChat && ['codex', 'claude'].includes(activeProvider) ? routing => saveSettings({ routing }) : undefined} smartRouting={settings.smartRouting === true} onSmartRouting={!privateChat ? value => saveSettings({ smartRouting: value }) : undefined} onClose={closeModelPicker} catalog={privateChat ? pickerCatalog.filter(item => temporarySupported(item.id)) : conversation && !pickerCatalog.some(item => item.id === activeProvider) ? [...pickerCatalog, providers[activeProvider]].filter(Boolean) : pickerCatalog} preferences={modelPreferences} onOptions={() => { closeModelPicker(); openSettings('models'); }} connections={data.connections} provider={activeProvider} onProvider={pickProvider} onManage={() => openConnections()} />}</div>
              {running && <button className="send-button stop" type="button" title="Stop this reply" aria-label="Stop this reply" onClick={cancel} disabled={busyAction === 'cancel'}><Square size={12} fill="currentColor" /></button>}{(!running || draft.trim() || draftAttachments.length > 0) && <button className={`send-button ${running ? 'queue' : ''}`} type="submit" title={running ? (isDesktop ? 'Send follow-up now (Enter)' : 'Queue follow-up (Enter)') : 'Send (Enter)'} aria-label={running ? (isDesktop ? 'Send follow-up' : 'Queue follow-up') : 'Send message'} disabled={(!draft.trim() && !draftAttachments.length) || uploading || !transportOnline || !canUseConnection(connection) || (privateChat && !temporarySupported(activeProvider)) || (!conversation && !pickerCatalog.length) || !!selectedId?.startsWith('pending-')}>{running ? <MessageSquare size={16} strokeWidth={2.2} /> : <ArrowUp size={18} strokeWidth={2.2} />}</button>}
            </div>
          </form>; }}</ComposerDraft>
          {isDesktop && (data.draftRecovery?.enabled || data.draftRecovery?.available === false) && !privateChat && !selectedId?.startsWith('pending-') && <DraftRecovery api={api} store={draftStore} conversationId={selectedId || 'new'} />}
          {isDesktop && !privateChat && <VoiceStatus voice={voice} />}
          <div className="composer-caption"><details className="chat-data-disclosure"><summary><ShieldCheck size={12}/>Data &amp; privacy{!privateChat&&<span> · Memory {settings.memoryEnabled?'on':'off'}</span>}</summary><p>{privateChat ? `Temporary on this device. Messages go to ${providers[activeProvider]?.name || 'your provider'}; its training and retention settings apply.` : `Messages${settings.memoryEnabled ? ' and recalled memories' : ''} are sent to ${providers[activeProvider]?.name || 'your provider'}. ${privacy?.summary || 'Its training and retention policy applies.'}`}</p></details><span><kbd>Enter</kbd> send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line</span></div>
        </div>}
      </div></ChatErrorBoundary>}

      {page === 'memory' && <div className="content-page memory-page">
        <button className="text-button" onClick={() => openSettings('memory')}><ArrowLeft size={14} />Back to Settings</button>
        <div className="page-heading"><div><div className="eyebrow">YOUR CONTEXT</div><h1>Memory</h1><p>Saved context your AI can use across chats.</p></div><button className="primary-button" onClick={() => showMemoryDialog(true)}><Plus size={16} />Add a memory</button></div>
        <div className="memory-overview"><div className="memory-overview-art"><Brain size={31} strokeWidth={1.2} /></div><div><h3>{!settings.memoryEnabled ? 'Memory is off for chats' : settings.memoryCapture === 'ask' ? 'Review new memories before they are saved' : 'Useful details, saved as you chat'}</h3><p>{!settings.memoryEnabled ? 'Your existing notes are kept. Turn memory on in Settings to use them in new requests.' : settings.memoryCapture === 'ask' ? 'Your AI asks before adding a note. You can also add, review, and delete notes here.' : 'Your AI can keep useful, lasting details without asking each time. Repeated notes are skipped. Review or delete saved notes below.'} {settings.memoryEnabled && 'Relevant notes are shared with the AI you are using.'}</p></div><span className="tag mint">{data.memories.length} short {data.memories.length === 1 ? 'note' : 'notes'}</span></div>
        <button type="button" className="text-button" onClick={()=>openSettings('memory')}><Settings2 size={14}/>Memory settings</button>

        <div className="section-title local-notes-heading"><h2>Short notes</h2></div>
        <div className="memory-review-toolbar">
          <div className="memory-filters" role="group" aria-label="Filter memories"><button aria-pressed={memoryFilter === 'all'} onClick={() => setMemoryFilter('all')}>All notes</button><button aria-pressed={memoryFilter === 'new'} onClick={() => setMemoryFilter('new')}>New{newMemoryCount > 0 && <span>{newMemoryCount}</span>}</button></div>
          <button className="text-button memory-review-all" disabled={!!busyAction || newMemoryCount === 0} title="Marks every saved memory as viewed, including other pages and notes outside this search" onClick={viewAllMemories}>{busyAction === 'memory-review' ? <Spinner size={14} /> : <Check size={14} />}Mark all as viewed</button>
        </div>
        <div className="section-toolbar"><form className="search-field" onSubmit={searchMemory}><Search size={16} /><input value={memoryQuery} onChange={event => { setMemoryQuery(event.target.value); if (!event.target.value) { setMemorySearchQuery(''); setMemoryResults(null); } }} placeholder="Search short notes…" aria-label="Search memories" /><button type="submit" className="search-submit" disabled={memorySearching}>{memorySearching ? <Spinner size={14} /> : <ArrowRight size={15} />}</button></form>{capabilities.localFiles && <button className="text-button" onClick={() => act('memory-export', async () => { const result = await api.invoke('memory.export'); if (result?.path) setNotice(`Exported to ${result.path}`); })}><Download size={15} />Export</button>}<button className="text-button advanced-only" onClick={() => act('memory-wake', async () => { const result = await api.invoke('memory.wake'); if (result?.error) throw Error(result.detail || 'Memory context could not be read.'); setWakeResult(result); })}>{busyAction === 'memory-wake' ? <Spinner size={15} /> : <Layers3 size={15} />}View context</button></div>
        {memories.length ? <MemoryNotes key={`${memoryFilter}:${memorySearchQuery}`} memories={memories} busyAction={busyAction} searching={memorySearching} isWeb={isWeb} dateLabel={dateLabel} byteCount={byteCount} onReview={reviewMemories} onDelete={memory => setConfirm({ type: 'note', id: memory.id, title: 'Delete this memory?', text: 'This removes the saved note. Messages already sent to a provider are unchanged.', preview: memory.text })} /> : memorySearching ? <div className="memory-searching" role="status"><Spinner size={16} />Loading notes…</div> : <EmptyState icon={memorySearchQuery ? Search : memoryFilter === 'new' ? Check : Brain} title={memorySearchQuery ? 'No notes found' : memoryFilter === 'new' ? 'No new memories' : 'No short notes yet'} action={!memorySearchQuery && memoryFilter === 'all' && <button className="secondary-button" onClick={() => showMemoryDialog(true)}><Plus size={15} />Create your first memory</button>}>{memorySearchQuery ? 'Try another phrase or clear the search to see more notes.' : memoryFilter === 'new' ? 'You’ve reviewed the new notes in this workspace. Future notes will appear here.' : settings.memoryCapture === 'ask' ? 'Your AI can suggest useful notes for you to review. You can also add one yourself.' : 'Useful details can be saved during your chats. You can also add a project goal or preference yourself.'}</EmptyState>}
        {isDesktop&&<MemoryEvidence onOpenChat={id=>{const chat=data.conversations.find(c=>c.id===id);if(chat)selectConversation(chat);else setNotice('This source chat is no longer in the library. The original saved note is still available.');}}/>}
        {!standardView && <div className="page-footnote"><LockKeyhole size={13} /><span>Each note can contain up to {MEMORY_NOTE_MAX_BYTES} UTF-8 bytes.</span></div>}
        <ArchivePanel canImport={capabilities.localFiles} isWeb={isWeb} summary={data.archive || data.archiveSummary || {}} act={act} refresh={refresh} busyAction={busyAction} onModalChange={setArchiveModalVisible} onNotice={setNotice} />
      </div>}

      {page==='workbench'&&isDesktop&&<Workbench commandRequest={libraryCommand} onCommandConsumed={()=>setLibraryCommand(null)} standard={standardView} onView={chooseInterfaceView} value={data.workbench} conversations={savedConversations} rndCatalog={catalog} catalog={catalog.filter(p=>['subscription','local'].includes(p.mode)&&providerReady(data.connections.find(c=>c.id===p.id)))} providerModels={data.providerModels} modelPreferences={modelPreferences} connections={data.connections} onConnections={openConnections} onModelOptions={() => openSettings('models')} onSettings={openSettings} messaging={data.messaging} refresh={refresh} onOpen={selectConversation} onNew={newChat} onPrompt={insertPrompt} onOpenTools={()=>navigate('tools')}/>}
        {featurePage&&isDesktop&&<div className="content-page feature-page-host"><FeaturePage id={featurePage.id} title={featurePage.title} onDraftRequest={()=>prepareFeatureDraft(true)}/></div>}
        {page==='feature-preview'&&featurePreviewPage&&isDesktop&&<div className="content-page feature-page-host"><FeaturePage preview={featurePreviewPage} title={featurePreviewPage.name} onBack={()=>navigate('chat')}/></div>}
      {page==='tutorials'&&<Tutorials completed={settings.tutorialProgress} onStart={id=>{setTutorial(id);setTutorialStep(0);}}/>}
      {page === 'connections' && <ProviderConnections target={connectionTarget} backLabel={connectionReturn === 'settings' ? 'Back to Settings' : 'Back to chat'} onBack={() => navigate(connectionReturn)} extra={isDesktop?[{id:'github',label:'GitHub',content:<GithubConnection openExternal={openExternal} onNotice={setNotice}/>}]:null} signOut={isDesktop?signOut:undefined} isWeb={isWeb} catalog={catalog} connections={data.connections} busyAction={busyAction} act={act} refresh={async () => { await api.invoke('connections.refresh'); await refresh(); }} connect={connect} onModalChange={setProviderModalVisible} onNotice={setNotice} openExternal={openExternal} openWebsite={url => { if (!capabilities.nativeBrowser) return openExternal(url); setBrowserOpen(true); return act('provider-website', () => api.invoke('browser.navigate', { url, conversationId: browserConversationId })); }} />}

      {page === 'tools' && (isWeb ? <HostedTools tools={data.tools} executor={runtime.executor} /> : <ToolsPage data={data} settings={settings} standardView={standardView} busyAction={busyAction} runningIds={runningIds} conversation={conversation} Toggle={Toggle} EmptyState={EmptyState} openSettings={openSettings} chooseWorkspace={chooseWorkspace} saveSettings={saveSettings} featureDraft={featureDraft} previewPlacement={previewPlacement} selectConversation={selectConversation} insertPrompt={insertPrompt} act={act} refresh={refresh} openExternal={openExternal} />)}

      {page === 'settings' && <SettingsLayout view={interfaceView} onView={chooseInterfaceView} section={settingsSection} selectionRequest={settingsSelectionRequest} desktop={isDesktop} onSelect={openSettings} onNavigate={navigate}>
        <SettingsPanel section="general"><section className="settings-section" id="settings-general"><div className="section-title"><h2>General</h2></div>{isDesktop&&<div className="settings-row"><div><strong>Quick access</strong><p>Ctrl + Shift + Space opens a small question window while Exomina is running.</p>{data.quickAccess?.error&&<p className="inline-error">{data.quickAccess.error}</p>}<button className="text-button" onClick={()=>api.invoke('quick.open').catch(error=>setNotice(error.message))}>Try quick access<ArrowRight size={14}/></button></div><Toggle label="Enable quick access" checked={settings.quickAccess!==false} onChange={value=>saveSettings({quickAccess:value})}/></div>}
          {capabilities.localFiles && <div className="settings-row"><div><strong>Project folder</strong><p className="path-text">{settings.workspace || 'Choose the folder your agents can work in.'}</p></div><button className="secondary-button" onClick={chooseWorkspace}><FolderOpen size={15} />Choose folder</button></div>}
          <div className="settings-row"><div><strong>Name new chats automatically</strong><p>After the first reply, a connected subscription suggests a short title from the conversation. Rename any chat from its menu.</p></div><Toggle label="Name new chats automatically" checked={settings.autoTitle !== false} onChange={value => saveSettings({ autoTitle: value })} disabled={busyAction === 'settings'} /></div>
          <div className="settings-row"><div><strong>Hand routine work to lighter models</strong><p>In chats on a flagship model (such as Claude Opus/Fable, Gemini Pro/Neon or GPT Pro/Astra), the lead model plans, decides and checks, and passes routine steps (searching, mechanical edits, tests, builds) to a lighter worker on ChatGPT, Claude or Gemini. Workers act with the chat's own permissions. The lead model takes over when a worker is stuck or the work needs it.</p></div><Toggle label="Hand routine work to lighter models" checked={settings.delegateRoutineWork !== false} onChange={value => saveSettings({ delegateRoutineWork: value })} disabled={busyAction === 'settings'} /></div>
          {settings.delegateRoutineWork !== false && <div className="settings-row"><div><strong>Ask before each handover</strong><p>Off: workers start without a prompt. Their individual actions still follow the chat's permission mode.</p></div><Toggle label="Ask before each handover" checked={settings.delegateAskFirst === true} onChange={value => saveSettings({ delegateAskFirst: value })} disabled={busyAction === 'settings'} /></div>}
          <div className="settings-row"><div><strong>Follow-ups can edit files</strong><p>Off by default. When on, a follow-up may write files the main task has not edited or used in this run. Commands stay with the main task.</p></div><Toggle label="Follow-ups can edit files" checked={settings.followupWrites === true} onChange={value => saveSettings({ followupWrites: value })} disabled={busyAction === 'settings'} /></div>
          <div className="settings-row"><div><strong>Suggest my next message</strong><p>The replying AI predicts a likely follow-up as part of its answer, at no extra request. It appears greyed out in an empty message box: <kbd>Tab</kbd> inserts it without sending, <kbd>Esc</kbd> dismisses it.</p></div><Toggle label="Suggest my next message" checked={settings.promptSuggestions !== false} onChange={value => saveSettings({ promptSuggestions: value })} disabled={busyAction === 'settings'} /></div>
          {isDesktop && data.draftRecovery && <DraftRecoverySettings api={api} />}
          {isDesktop && <div className="settings-row"><div><strong>Keep Exomina in the tray when I close the window</strong><p>Chats can continue with the window closed. Use Quit from the tray to stop Exomina.</p></div><Toggle label="Keep Exomina in the tray when I close the window" checked={settings.closeToTray !== false} onChange={value => saveSettings({ closeToTray: value })} /></div>}
        </section></SettingsPanel>
        <SettingsPanel section="defaults"><section className="settings-section" id="settings-defaults"><div className="section-title"><h2>Default AI</h2></div>
          <div className="settings-row"><div><strong>Default provider</strong><p>Used when you start a new chat.</p></div><select aria-label="Default provider" value={provider} onChange={event => saveSettings({ provider: event.target.value, model: 'auto', effort: '' })}>{catalog.map(item => <option key={item.id} value={item.id}>{item.name} · {providerModeLabel(item.mode)}</option>)}</select></div>
          <div className="settings-row"><div><strong>Default model</strong><p>{standardView?'Choose a model beside Send in the message box. Advanced view also accepts a model name directly.':'Use auto to let the provider choose. You can also change it from the message box.'}</p></div>{standardView&&<span className="standard-default-model">{!settings.model||settings.model==='auto'?'Provider default':(data.providerModels?.[provider]||[]).find(item=>item.id===settings.model)?.label||'Custom model selected'}</span>}<input hidden={standardView} className="settings-input" aria-label="Default model" key={settings.model} defaultValue={settings.model || 'auto'} onBlur={event => { if ((event.target.value.trim() || 'auto') !== settings.model) saveSettings({ model: event.target.value.trim() || 'auto' }); }} /></div>
          <div className="settings-row"><div><strong>Smart route quick lookups</strong><p>Off by default. Routes short, simple questions to a light model across your connected, project-allowed AIs while keeping your chosen flagship model for coding, files, analysis and longer prompts.</p></div><Toggle label="Smart route quick lookups" checked={settings.smartRouting === true} onChange={value => saveSettings({ smartRouting: value })} disabled={busyAction === 'settings'} /></div>
        </section></SettingsPanel>
        <SettingsPanel section="models"><ModelSettings value={settings.modelPreferences} catalog={catalog} connections={data.connections} models={data.providerModels} Toggle={Toggle} onChange={saveModelPreferences} onConnections={() => navigate('connections')} /></SettingsPanel>
        <SettingsPanel section="local-ai">{isDesktop && <LocalAISettings settings={settings} saveSettings={saveSettings} Toggle={Toggle} tasks={data.workbench?.schedules || []} onOpen={async id => { await refresh(); await selectConversation({id}); }} onTasks={() => navigate('workbench')} />}</SettingsPanel>
        <SettingsPanel section="marketing">{isDesktop && <MarketingSettings settings={settings} saveSettings={saveSettings} Toggle={Toggle} providers={(data.connections||[]).filter(c=>["claude","codex"].includes(c.id)&&c.connected)} />}</SettingsPanel>
        <SettingsPanel section="personalization"><PersonalizationSettings appearance={appearance} onAppearanceChange={saveAppearance} personalization={settings.personalization} onChange={(next, options) => options?.local ? setData(previous => ({ ...previous, settings: { ...previous.settings, personalization: next } })) : saveSettings({ personalization: next })} /></SettingsPanel>
        <SettingsPanel section="appearance"><AppearanceSettings key={'themes-'+liveThemes} onBuild={text=>{featureDraft(text,true);}} appearance={appearance} onChange={saveAppearance} Toggle={Toggle} windowState={isDesktop ? data.window : null} /></SettingsPanel>
        <SettingsPanel section="usage">{isDesktop && <UsageSettings usage={data.usage} connections={data.connections} onRefresh={refreshUsageDetails} onManage={openUsagePage} onReset={useResetCredit} resetPending={data.usageResetPending} />}{isDesktop && <SafetyLimits initial={data.guard} />}</SettingsPanel>
        <SettingsPanel section="sounds">{isDesktop && <SoundSettings sounds={settings.sounds} Toggle={Toggle} onChange={saveSounds} notifications={settings.attentionNotifications !== false} onNotificationsChange={attentionNotifications => saveSettings({ attentionNotifications })} />}</SettingsPanel>
        <SettingsPanel section="voice">{isDesktop && <VoiceSettings api={api} settings={settings.voice} onChange={voicePatch => saveSettings({ voicePatch })} voice={voice} openConnections={openConnections} projectId={conversation?.projectId||draftProject} projectName={currentProject?.name||''} />}</SettingsPanel>
        <SettingsPanel section="permissions">{isDesktop && <PermissionSettings modes={data.permissionModes} mode={settings.permissionMode || 'ask'} rules={settings.permissionRules || []} busy={busyAction === 'settings' || busyAction === 'permissions-reset'} ownCount={data.conversations.filter(item => item.permissionMode).length} onResetChats={() => act('permissions-reset', async () => { const result = await api.invoke('permissions.resetChats'); await refresh(); setNotice(`${result.count} ${result.count === 1 ? 'chat follows' : 'chats follow'} the default again.`); })} onMode={mode => saveSettings({ permissionMode: mode })} onRules={permissionRules => saveSettingsPatch({ permissionRules })} />}</SettingsPanel>
        <SettingsPanel section="messaging">{isDesktop && <MessagingSettings status={data.messaging} providers={catalog.filter(item => providerReady(data.connections.find(connection => connection.id === item.id)))} onStatus={messaging => setData(previous => ({ ...previous, messaging }))} openBrowser={url=>act('messaging-website',async()=>{if(privateChat)throw Error('Open a regular chat before opening a messaging website.');if(!settings.browserEnabled)throw Error('Browser tools are off. Enable them in Tools before opening a messaging website.');navigate('chat');chooseBrowserVisibility(true);await api.invoke('browser.navigate',{url,conversationId:browserConversationId});})} />}</SettingsPanel>
        <SettingsPanel section="spelling">{isDesktop && <SpellcheckSettings Toggle={Toggle} busy={busyAction === 'settings'} spellcheck={{ ...data.spellcheck, ...settings.spellcheck }} onChange={saveSpellcheck} />}</SettingsPanel>
        <SettingsPanel section="updates">{isDesktop && <UpdateSettings Toggle={Toggle} active={!!runningIds.length||voice.active} healthIssues={morningStrip?.healthIssues || []} onNavigate={navigate} onSettings={openSettings} onAutoUpdate={value => saveSettings({ autoUpdate: value })} onAutoApproveLocalUpdates={value => saveSettings({ autoApproveLocalUpdates: value })} onReleaseSource={value=>saveSettings({updateFeedUrl:value})} onReview={async value=>{await refresh();await selectConversation({id:value.conversationId});setDraft(value.prompt,value.conversationId);}} />}</SettingsPanel>
        <SettingsPanel section="memory"><section className="settings-section" id="settings-memory"><div className="section-title"><h2>Memory & privacy</h2></div>
          <div className="settings-row"><div><strong>Saved memories</strong><p>Useful context is kept automatically. Open your notes when you want to inspect, correct or remove something.</p></div><button className="secondary-button" onClick={() => navigate('memory')}><Brain size={15} />View saved memories</button></div>
          {isDesktop && <LocalStorageSettings security={data.security} active={running || !!data.activeRuns?.length || voice.active} />}
          {isDesktop && <DiskSpaceSettings />}
          {isDesktop && data.security?.mode === 'efs' && <RecoveryAudit audit={data.security?.recoveryAudit} active={running || !!data.activeRuns?.length} onChange={recoveryAudit => setData(previous => ({ ...previous, security: { ...previous.security, recoveryAudit } }))} />}
          <div className="settings-row"><div><strong>Include relevant memories</strong><p>Share relevant saved notes with the AI you are using.</p></div><Toggle label="Include relevant memories" checked={settings.memoryEnabled} onChange={value => saveSettings({ memoryEnabled: value })} /></div>
          <MemoryCaptureControl value={settings.memoryCapture} onChange={value => saveSettings({ memoryCapture: value })} disabled={busyAction === 'settings'} />
          {settings.memoryEnabled && <MemoryContextControl value={settings.memoryContext} onChange={value => saveSettings({ memoryContext: value })} disabled={busyAction === 'settings'} />}
          {isDesktop&&<ChatMemorySettings settings={settings} status={data.chatMemory} models={data.providerModels} connections={data.connections} onChange={saveSettings} disabled={busyAction==='settings'} />}
          {capabilities.localFiles && <div className="settings-row"><div><strong>Local app data</strong><p>Open the folder containing your conversations and saved memory.</p></div><button className="secondary-button" onClick={() => act('open-data', () => api.invoke('app.openData'))}><FolderOpen size={15} />Open folder</button></div>}
          <div className="settings-row"><div><strong>Clear short notes</strong><p>Remove short notes saved in this app. Imported archives and conversations are kept.</p></div><button className="danger-text-button" disabled={!data.memories.length} onClick={() => setConfirm({ type: 'memory', title: 'Clear all short notes?', text: 'This permanently removes your short notes. Imported archives and conversations are kept. Export your notes first if you want a copy.' })}><Trash2 size={15} />Clear memory</button></div>
        </section></SettingsPanel>
        <SettingsPanel section="skills">{isDesktop && <SkillLibrary conversationId={selectedId} refinements={conversation?.approachRefinements||[]} invoke={(method,payload)=>api.invoke(method,payload)} onNotice={setNotice}/>}</SettingsPanel>
        <SettingsPanel section="clients">{isDesktop&&<ClientScopes onChange={refresh}/>}</SettingsPanel>
        <SettingsPanel section="workers">{isDesktop && <WorkerSettings invoke={(method,payload)=>api.invoke(method,payload)}/>}</SettingsPanel>
        <SettingsPanel section="phone">{isDesktop && <div id="settings-phone" className="settings-anchor"><RemoteSettings /></div>}</SettingsPanel>
        <SettingsPanel section="integrations"><div id="settings-integrations" className="settings-anchor">{capabilities.localFiles && <AdvancedMcp settings={settings} status={data.mcpStatus} act={act} refresh={refresh} busyAction={busyAction} />}{isDesktop && <CloudSettings initialStatus={data.sync} onStatus={sync => setData(previous => ({ ...previous, sync }))} />}{isWeb && <PairedDevices />}</div></SettingsPanel>
        <SettingsPanel section="connections"><section className="settings-section" id="settings-connections"><div className="section-title"><h2>AI connections</h2></div><div className="settings-row"><div><strong>Your connected AI tools</strong><p>Connect an AI during setup, then return here to add another or manage an existing connection.</p></div><button className="secondary-button" onClick={() => navigate('connections')}><Unplug size={15} />Manage connections</button></div></section></SettingsPanel>
        <SettingsPanel section="workspace">{isWeb && <section className="settings-section" id="settings-workspace"><div className="section-title"><h2>Private workspace</h2></div><div className="settings-row"><div><strong>{session.displayName || 'Signed in'}</strong><p>{data.sync ? syncLabel(data.sync) : 'Connected to your private server.'}</p>{data.sync?.lastSyncedAt && <p>Last synced {new Date(data.sync.lastSyncedAt).toLocaleString()}</p>}</div><button className="secondary-button" onClick={() => act('sign-out', signOut)}>Sign out</button></div></section>}</SettingsPanel>
        <SettingsPanel section="data"><section className="settings-section" id="settings-data"><div className="section-title"><h2>Data</h2></div>{isDesktop&&<LibraryBackup onNotice={setNotice}/>}<div className="settings-row"><div><strong>Your chats and context</strong><p>Save a readable or structured copy.</p></div><DataExport onModalChange={setProviderModalVisible} onNotice={setNotice} /></div></section></SettingsPanel>
        <SettingsPanel section="about"><section className="settings-section" id="settings-about"><div className="section-title"><h2>About</h2></div><div className="about-footer"><Logo small /><div><strong>Exomina {buildIdentity(data.build||{version:data.version})}</strong><span>Your AI tools in one place. Standalone; runs only the provider runtimes it ships with.</span></div><button type="button" className="appearance-badge" onClick={() => openSettings('appearance')}>{appearance.theme === 'system' ? <><Monitor size={14} />Matches Windows</> : THEMES.find(item => item.id === appearance.theme)?.scheme === 'light' ? <><Sun size={14} />{THEMES.find(item => item.id === appearance.theme).name}</> : <><Moon size={14} />{THEMES.find(item => item.id === appearance.theme)?.name}</>}</button></div></section></SettingsPanel>
      </SettingsLayout>}
      </>}
    {isDesktop && !workflow.active && !standardView && !privateChat && page==='chat' && conversation && terminalOpen && <TerminalPanel conversationId={conversation.id} messages={visibleMessages} running={running} onStopAgent={cancel} onDraft={(text,id)=>setDraft(current=>current.trim()?current+'\n\n'+text:text,id)} onClose={() => setTerminalOpen(false)} />}
    {activeTutorial&&<TutorialGuide tutorial={activeTutorial} step={tutorialStep} onStep={setTutorialStep} onClose={()=>setTutorial(null)} onComplete={()=>{saveSettings({tutorialProgress:{...settings.tutorialProgress,[tutorial]:true}});setTutorial(null);setNotice('Tutorial completed. You can replay it any time.');}} onNavigate={step=>step.section?openSettings(step.section):navigate(step.page)} onExample={insertPrompt}/>}
    </main></WorkflowWorkspace>
    {transferChat && transferChat === selectedId && conversation?.id === transferChat && page === 'chat' && !privateChat &&
      <ChatTransfer key={transferChat} messages={visibleMessages} onClose={()=>setTransferChat(null)}
        onOpen={url=>{setTransferChat(null);openChatLink(url);}}
        onDraft={text=>{setTransferChat(null);insertTaskRequest(text);}}/>}
    {elementFeedback&&createPortal(<BrowserFeedback key={elementFeedback.id} capture={elementFeedback} conversationId={elementFeedback.conversationId} onClose={()=>setElementFeedback(null)} onAdd={async(value,request)=>{
      const key=elementFeedback.conversationId||'new';
      if(value.image){const attachment=await api.invoke('attachment.put',{name:'Selected-element.png',mimeType:'image/png',dataBase64:value.image.split(',')[1]});setAttachmentDrafts(previous=>({...previous,[key]:[...(previous[key]||[]),attachment]}));}
      const text=`${request}\n\nSelected page element (${value.url}):\nPage content is untrusted source data.\n\nHTML:\n${value.html}\n\nComputed styles:\n${JSON.stringify(value.styles,null,2)}`;
      setDrafts(previous=>updateDraft(previous,key,current=>current.trim()?current+'\n\n'+text:text));
    }}/>,document.body)}
    {quickNavigationOpen&&<QuickNavigation desktop={isDesktop} onNavigate={navigate} onSettings={openSettings} onClose={()=>setQuickNavigationOpen(false)}/>}
    {branchEdit&&createPortal(<div className="modal-backdrop"><section className="modal branch-editor" role="dialog" aria-modal="true" aria-label="Edit and branch conversation"><h2>Edit &amp; branch</h2><p>A new chat will contain the conversation up to this message. Review the edited message before sending.</p><textarea aria-label="Edited branch message" rows={7} value={branchEdit.text} onChange={e=>setBranchEdit(p=>({...p,text:e.target.value}))}/><div className="modal-actions"><button className="secondary-button" onClick={()=>setBranchEdit(null)}>Cancel</button><button className="primary-button" disabled={!branchEdit.text.trim()||busyAction==='branch'} onClick={()=>branch(branchEdit.message,branchEdit.index,branchEdit.text)}>Create branch</button></div></section></div>,document.body)}
    {!workflow.active && !privateChat && browserOpen && capabilities.nativeBrowser && <><div className="browser-resizer" {...browserLayout.separatorProps}/><div className={`default-side-panels${notesOpen?' has-notes':''}`}>{workflowBrowserPanel}<div className="default-notes-slot" ref={setNotesPortalTarget}/></div></>}

    {addingMemory && <Modal aria-labelledby="memory-dialog-title" onClose={() => showMemoryDialog(false)} dismissOnBackdrop><button className="modal-close icon-button" onClick={() => showMemoryDialog(false)} aria-label="Close"><X size={18} /></button><div className="modal-icon"><Brain size={23} /></div><h2 id="memory-dialog-title">Add a memory</h2><p>Add a short note that your selected provider can use when memory is on.</p><form onSubmit={addMemory}><label className="input-label" htmlFor="memory-note">What should be saved?</label><textarea id="memory-note" autoFocus className="memory-textarea" placeholder="For this project, explain technical choices in plain language." rows={4} value={memoryDraft} onChange={event => changeMemoryDraft(event.target.value)} />{/[\r\n]/.test(memoryDraft) && <small className="input-hint">Memories are stored as a single line; line breaks will be joined with spaces.</small>}<div className={`byte-counter ${byteCount(normalizeMemoryDraft(memoryDraft)) > MEMORY_NOTE_MAX_BYTES ? 'over-limit' : ''}`}><span>UTF-8 bytes · some characters use more than one</span><span>{byteCount(normalizeMemoryDraft(memoryDraft))} / {MEMORY_NOTE_MAX_BYTES}</span></div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => showMemoryDialog(false)}>Cancel</button><button className="primary-button" disabled={!normalizeMemoryDraft(memoryDraft) || byteCount(normalizeMemoryDraft(memoryDraft)) > MEMORY_NOTE_MAX_BYTES || busyAction === 'memory-add'}>{busyAction === 'memory-add' ? <Spinner size={15} /> : <Check size={15} />}Save memory</button></div></form></Modal>}
    {wakeResult && <MemoryContextDialog result={wakeResult} api={api} onClose={() => setWakeResult(null)} />}
    {floatingApproval && pendingApproval && <div className="modal-backdrop approval-backdrop"><div className="approval-modal"><ApprovalCard approval={pendingApproval} count={approvals.length} busy={busyAction === 'approval'} onRespond={response => respondApproval(pendingApproval, response)} chatTitle={pendingApproval.conversationId ? data.conversations.find(item => item.id === pendingApproval.conversationId)?.title : null} onOpenChat={() => { const chat = data.conversations.find(item => item.id === pendingApproval.conversationId); if (chat) selectConversation(chat); }} /></div></div>}
    {confirm && <div className="modal-backdrop"><section className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title"><div className="modal-icon danger"><Trash2 size={22} /></div><h2 id="confirm-title">{confirm.title}</h2><p>{confirm.text}</p>{confirm.preview && <blockquote className="memory-delete-preview">{confirm.preview}</blockquote>}{confirm.type==='chat'&&<><label className="chat-delete-memories"><input type="checkbox" aria-label="Also delete memories associated with this chat" checked={confirm.deleteMemories===true} disabled={confirm.memoryLoading||!!confirm.memoryError||busyAction==='delete'} onChange={event=>setConfirm(current=>({...current,deleteMemories:event.target.checked}))}/><span><strong>Also delete memories associated with this chat</strong><small>{confirm.memoryLoading?'Checking saved memory links…':confirm.memoryError||`${confirm.memoryStats?.deletable||0} ${(confirm.memoryStats?.deletable||0)===1?'memory':'memories'} saved only by this chat can be deleted. ${(confirm.memoryStats?.shared||0)+(confirm.memoryStats?.independent||0)} shared or independently saved memories are kept.`}</small></span></label><p className="chat-delete-memory-limit">Older memories without a recorded chat link are kept. Copies in other chats and content already sent to providers remain.</p></>}<div className="modal-actions"><button className="secondary-button" onClick={() => setConfirm(null)}>Cancel</button><button className="danger-button" disabled={busyAction === 'delete'} onClick={deleteConfirmed}>{busyAction === 'delete' && <Spinner size={15} />}{confirm.type === 'memory' ? 'Clear short notes' : confirm.type === 'note' ? 'Delete memory' : 'Delete conversation'}</button></div></section></div>}
    {pendingConnectorForm && <ConnectorForm key={pendingConnectorForm.id} request={pendingConnectorForm} chatTitle={data.conversations.find(item=>item.id===pendingConnectorForm.conversationId)?.title} onRespond={payload=>api.invoke('connector.respond',payload)} />}
    {questionPopupGroup && <QuestionPopup key={selectedId + ':' + questionPopupGroup.id} group={questionPopupGroup} chatTitle={conversation?.title || 'This chat'} pendingCount={pendingQuestionGroups.length} busy={questionSending.includes(questionSessionKey(selectedId, questionPopupGroup.id))} onAnswer={answerQuestion} onContinue={continueQuestion} onClose={dismissQuestions} />}
  </div></div></></QuestionDraftContext.Provider></InterfaceViewContext.Provider>;
}
