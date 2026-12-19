import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Mic, MicOff, Headphones, Square, Volume2, ChevronDown, Video, VideoOff, MonitorUp, MonitorOff } from 'lucide-react';
import { VoiceSession } from './voice-session.js';
import { RealtimeVoiceSession } from './realtime-voice-session.js';
import { VoicePreviewSession } from './voice-preview-session.js';
import { VOICE_PREVIEW_CLIPS } from './voice-preview-clips.js';
import { normalizeVoice, ANTIGRAVITY_VOICES, ANTIGRAVITY_VOICE_SPEEDS } from '../desktop/voice-settings.mjs';
import { GPT_LIVE_VOICES } from '../desktop/openai-live-voice.mjs';
import { GEMINI_LIVE_MODELS, GEMINI_LIVE_VOICES, GEMINI_LIVE_LANGUAGES, normalizeGeminiLiveThinkingLevel } from '../desktop/gemini-live-voice.mjs';
import { dictationTerms } from '../desktop/dictation.mjs';
import { DISTRIBUTION_PROFILE } from '../desktop/distribution.mjs';
import {chooseDeviceSpeech} from './companion-voice.js';
import DeviceVoiceChoice from './DeviceVoiceChoice.jsx';
import useDismiss from './useDismiss.js';
import './voice.css';

const RECORDED_PREVIEWS_INCLUDED = DISTRIBUTION_PROFILE === 'personal';

export function useVoice(config) {
  const [state, update] = useState({ phase: 'idle', mode: '', transcript: '' });
  const [previewState, updatePreview] = useState({ phase: 'idle', mode: '' });
  const current = useRef(config); current.current = config;
  const preferenceChoice=useRef(0);
  const session = useRef(null);
  if (!session.current) session.current = new VoiceSession({ invoke: (method, payload) => current.current.api.invoke(method, payload), current: () => current.current, update, draft: text => current.current.onDraft(text), recoverDraft: (receipt, original) => { if(!current.current.onRecoverDraft)throw Error('Original recognition is available below.');return current.current.onRecoverDraft(receipt, original); }, send: text => current.current.onSend(text) });
  const realtime = useRef(null);
  if (!realtime.current) realtime.current = new RealtimeVoiceSession({ invoke:(method,payload)=>current.current.api.invoke(method,payload),current:()=>current.current,update,onConversation:id=>current.current.onConversation(id) });
  const preview = useRef(null);
  if(!preview.current)preview.current=new VoicePreviewSession({invoke:(method,payload)=>current.current.api.invoke(method,payload),current:()=>current.current,update:updatePreview});
  const stopPreview=useCallback(()=>preview.current.stop(),[]);
  const playPreview=useCallback(async (id,options={})=>{if(session.current.mode||realtime.current.mode){updatePreview({phase:'error',mode:'',voiceId:id,error:'Stop voice before previewing another voice.'});return;}await preview.current.start({previewVoice:id,remotePreview:options?.remotePreview===true});},[]);
  const stop=async()=>{preferenceChoice.current++;await stopPreview();if(realtime.current.mode)await realtime.current.stop();if(session.current.mode)await session.current.stop();};
  const useDeviceSpeech=async allowed=>{await stop();const generation=preferenceChoice.current;try{await chooseDeviceSpeech({invoke:(method,payload)=>current.current.api.invoke(method,payload),current:()=>current.current,allowed:()=>generation===preferenceChoice.current&&!document.hidden&&(!allowed||allowed()),start:mode=>session.current.start(mode)});}catch(error){if(generation===preferenceChoice.current)update({mode:'',phase:'error',error:error.message});}};
  useEffect(() => config.api?.onEvent(event => {session.current.receive(event);realtime.current.receive(event);preview.current.receive(event);}), [config.api]);
  useEffect(() => { session.current.scopeChanged(config.conversationId || '', config.page, config.projectId || '');realtime.current.scopeChanged(config.conversationId||'',config.page,config.provider);preview.current.scopeChanged(config.conversationId||'',config.page,config.provider); }, [config.conversationId, config.page,config.provider,config.projectId]);
  useEffect(() => { session.current.reply(config.reply, config.running); }, [config.reply, config.running]);
  useEffect(() => {
    const hide = () => { if (document.hidden) {if(session.current.mode)session.current.stop({clear:true});if(realtime.current.mode)realtime.current.stop();if(preview.current.mode)preview.current.stop();} };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); if (session.current.mode) session.current.stop();if(realtime.current.mode)realtime.current.stop();if(preview.current.mode)preview.current.stop(); };
  }, []);
  // Every closure below reads refs or stable setters, so the object only changes with voice state.
  return useMemo(() => ({ ...state, active: !!state.mode, finishDictation:()=>session.current.finishDictation(),recoverOriginal:()=>session.current.recoverOriginal(), dismissDictation:()=>session.current.dismissDictation(), chooseDeviceSpeech:useDeviceSpeech,preview:{...previewState,active:!!previewState.mode,play:playPreview,stop:stopPreview}, start: async mode => {await stop();if(mode==='realtime')await realtime.current.start();else if(mode==='antigravity-voice')await realtime.current.start({antigravityVoice:true});else if(mode==='live')await realtime.current.start({liveApi:true});else if(mode==='gemini-live')await realtime.current.start({geminiLive:true});else await session.current.start(mode);}, stop, speak:async text=>{await stop();await session.current.speak(text);}, submit: () => session.current.submit(),mute:()=>realtime.current.toggleMute(),interrupt:()=>realtime.current.interrupt(),toggleCamera:()=>realtime.current.toggleCamera(),shareScreen:(sourceId,label)=>realtime.current.shareScreen(sourceId,label),stopVideo:()=>realtime.current.stopVideo(),listVideoSources:()=>realtime.current.listVideoSources() }), [state, previewState]);
}

function RealtimeVoicePicker({api,value,onChange,sampleSound='clear',onSampleSoundChange,preview,disabled=false}) {
  const [voices,setVoices]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [selected,setSelected]=useState(value||'');
  useEffect(()=>setSelected(value||''),[value]);
  const active=preview.active&&!String(preview.voiceId||'').startsWith('claude:');
  const previewError=!String(preview.voiceId||'').startsWith('claude:')?preview.error:'';
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;preview.stop();};},[preview.stop]);
  const load=async()=>{setLoading(true);setError('');try{const result=await api.invoke('voice.realtime.voices');if(mounted.current)setVoices(result);}catch(failure){if(mounted.current)setError(failure.message);}finally{if(mounted.current)setLoading(false);}};
  const availableSelection=voices&&!voices.voices.includes(selected)?'':selected;
  const effectiveVoice=availableSelection||voices?.defaultVoice||'';
  const detailById=useMemo(()=>new Map((voices?.voiceDetails||[]).map(item=>[item.id,item])),[voices]);
  const selectedDetail=detailById.get(effectiveVoice)||null;
  const hasLocalClip=Boolean(effectiveVoice&&Object.hasOwn(VOICE_PREVIEW_CLIPS,effectiveVoice));
  const hasRemotePreview=Boolean(selectedDetail?.hasPreview);
  const canPreviewSelected=Boolean(voices&&effectiveVoice&&(hasLocalClip||hasRemotePreview));
  const englishVoices=useMemo(()=>(voices?.voices||[]).filter(id=>(detailById.get(id)?.language||'English')==='English'),[voices,detailById]);
  const otherVoices=useMemo(()=>(voices?.voices||[]).filter(id=>(detailById.get(id)?.language||'English')!=='English'),[voices,detailById]);
  const voiceLabel=id=>{
    const detail=detailById.get(id);
    if(!detail)return id.charAt(0).toUpperCase()+id.slice(1);
    const qualifier=detail.accent||(detail.language&&detail.language!=='Other'?detail.language:'');
    return qualifier?`${detail.name} (${qualifier})`:detail.name;
  };
  const showPreviewButton=RECORDED_PREVIEWS_INCLUDED||hasRemotePreview;
  const showSampleTone=RECORDED_PREVIEWS_INCLUDED&&(!voices||hasLocalClip);
  const idleNote=selected&&voices&&!availableSelection
    ?'Your previous voice is unavailable. ChatGPT’s default will be used; choose another to update your preference.'
    :voices&&!canPreviewSelected
      ?'No preview recording was provided by ChatGPT for this voice.'
      :hasRemotePreview&&!hasLocalClip
        ?`${selectedDetail?.description?`${selectedDetail.description} · `:''}Official ChatGPT preview · microphone off`
        :!RECORDED_PREVIEWS_INCLUDED
          ?'Voice samples are not included in this beta.'
          :`${selectedDetail?.description?`${selectedDetail.description} · `:''}${sampleSound==='original'?'Original recording · microphone off':'Clear sample · microphone off · live speech unchanged'}`;
  return <div className="realtime-voice-picker">
    <div className="realtime-voice-choices">{voices?<select aria-label="ChatGPT realtime voice" value={availableSelection} disabled={disabled} onChange={event=>{setSelected(event.target.value);if(active)preview.stop();onChange(event.target.value);}}><option value="">ChatGPT default{voices.defaultVoice?` (${voiceLabel(voices.defaultVoice)})`:''}</option>{englishVoices.length>0&&otherVoices.length>0?<><optgroup label="English">{englishVoices.map(id=><option key={id} value={id}>{voiceLabel(id)}</option>)}</optgroup><optgroup label="Other languages">{otherVoices.map(id=><option key={id} value={id}>{voiceLabel(id)}</option>)}</optgroup></>:voices.voices.map(id=><option key={id} value={id}>{voiceLabel(id)}</option>)}</select>:<button type="button" className="secondary-button" aria-label="Load ChatGPT voices" disabled={loading||disabled} onClick={load}>{loading?'Loading…':'Load voices'}</button>}
    {showPreviewButton&&<button type="button" className="secondary-button realtime-preview-button" aria-label={active?'Stop realtime preview':'Preview realtime voice'} disabled={!active&&(disabled||!canPreviewSelected)} onClick={()=>active?preview.stop():preview.play(effectiveVoice,{remotePreview:!hasLocalClip&&hasRemotePreview})}>{active?<Square size={14}/>:<Volume2 size={14}/>}<span>{active?'Stop preview':'Preview'}</span></button>}</div>
    {showSampleTone&&<label className="realtime-preview-tone">Sample sound <select aria-label="ChatGPT sample sound" value={sampleSound==='original'?'original':'clear'} disabled={disabled} onChange={async event=>{const tone=event.target.value;if(active)await preview.stop();onSampleSoundChange?.(tone);}}><option value="clear">Clear</option><option value="original">Original</option></select></label>}
    <p className="realtime-preview-note" role="status">{active?(preview.hint||(preview.phase==='playing'?'Playing preview · microphone off':'Starting preview…')):idleNote}</p>
    {(error||previewError)&&<p className="inline-error" role="alert">{error||previewError}</p>}
  </div>;
}

function LiveScreenPicker({ voice, disabled }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const area = useRef(null);
  useDismiss(area, open, () => setOpen(false));
  const sharingScreen = voice.videoSource === 'screen';
  const toggle = async () => {
    if (sharingScreen) {
      setOpen(false);
      await voice.stopVideo();
      return;
    }
    if (open) { setOpen(false); return; }
    setOpen(true);
    setLoading(true);
    setError('');
    try {
      const list = await voice.listVideoSources();
      setSources(list);
    } catch (failure) {
      setError(failure.message || 'Could not list screens and windows.');
    } finally {
      setLoading(false);
    }
  };
  return <div className="voice-controls" ref={area}>
    <button type="button" className={`composer-chip ${sharingScreen ? 'voice-live' : ''}`} disabled={disabled} aria-label={sharingScreen ? 'Stop sharing screen' : 'Share screen or window'} aria-expanded={open} onClick={toggle}>
      {sharingScreen ? <MonitorOff size={13} /> : <MonitorUp size={13} />}
      <span>{sharingScreen ? 'Stop screen' : 'Share screen'}</span>
    </button>
    {open && <div className="popover live-source-picker" role="dialog" aria-label="Choose a screen or window to share">
      <h3>{voice.mode === 'gemini-live' ? 'Share with Gemini Live' : 'Share with GPT-Live-1.2'}</h3>
      {loading && <p className="voice-menu-note">Loading screens and windows…</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!loading && !error && !sources.length && <p className="voice-menu-note">No screens or windows are available right now.</p>}
      {!loading && sources.length > 0 && <div className="live-source-grid">
        {sources.map(source => <button type="button" key={source.id} className="live-source-card" onClick={() => { setOpen(false); voice.shareScreen(source.id, source.name); }}>
          {source.thumbnail && <img src={source.thumbnail} alt="" />}
          <span><strong>{source.name}</strong><small>{source.kind === 'screen' ? 'Display' : 'Window'}</small></span>
        </button>)}
      </div>}
    </div>}
  </div>;
}

export default function VoiceControls({ api, voice, settings, onVoiceChange, onSampleSoundChange, canTalk, canDictate, canRealtime, canAntigravityVoice = false, canLiveApi = false, canGeminiLive = false, openSettings, openConnections }) {
  const [open, setOpen] = useState(false), area = useRef(null);
  const [menuSpace,setMenuSpace]=useState({height:400,below:false});
  const placeMenu=()=>{if(!area.current)return;const bounds=area.current.getBoundingClientRect(),header=document.querySelector('.topbar, .window-header')?.getBoundingClientRect().bottom||20,above=Math.max(40,bounds.top-header-24),below=Math.max(40,innerHeight-bounds.bottom-24),down=above<220&&below>above;setMenuSpace({height:down?below:above,below:down});};
  useEffect(()=>{if(!open)return;placeMenu();window.addEventListener('resize',placeMenu);return()=>window.removeEventListener('resize',placeMenu);},[open]);
  useDismiss(area, open, () => setOpen(false));
  const isLive = voice.mode === 'live' || voice.mode === 'gemini-live';
  const isAntigravityVoice = voice.mode === 'antigravity-voice';
  const geminiModelSetting = normalizeVoice(settings).geminiLiveModel;
  const openAiLiveButton = <button type="button" disabled={!canLiveApi} onClick={()=>{setOpen(false);voice.start('live');}}><Video size={17}/><span><strong>Live video &amp; voice (GPT-Live-1.2)</strong><small>Full-duplex audio + screen share or camera · OpenAI API billed per minute</small></span></button>;
  const geminiLiveButton = <button type="button" disabled={!canGeminiLive} onClick={()=>{setOpen(false);voice.start('gemini-live');}}><Video size={17}/><span><strong>Gemini Live video &amp; voice</strong><small>{geminiModelSetting === 'gemini-live-1' ? 'Gemini Live 1 · 70+ languages + 1 FPS screen or camera · Gemini API' : 'Gemini Live Duplex 1 · full-duplex audio + 1 FPS screen or camera · Gemini API'}</small></span></button>;
  if (voice.active) return <div className="voice-toolbar"><button type="button" className="composer-chip voice-live" aria-label={voice.phase==='retry'?'Discard recording':'Stop voice'} onClick={voice.stop}><Square size={12} fill="currentColor" /><span>{voice.phase==='retry'?'Recording kept':voice.captureStopped?'Recording stopped':voice.phase === 'transcribing'?'Transcribing':voice.phase === 'speaking' ? 'Speaking' : voice.phase === 'waiting' ? (voice.mode === 'antigravity-voice' ? 'Thinking' : 'Waiting for reply') : voice.phase === 'starting' ? 'Connecting voice' : voice.mode === 'antigravity-voice' ? 'Gemini voice' : (voice.mode === 'live' || voice.mode === 'gemini-live') ? (voice.mode === 'gemini-live' ? (voice.liveModel === 'gemini-live-1' ? 'Gemini Live 1' : 'Gemini Duplex 1') : 'GPT-Live-1.2') : 'Listening'}</span></button>{voice.mode==='dictation'&&voice.recording&&voice.phase==='listening'&&<button type="button" className="composer-chip" onClick={voice.finishDictation}>Transcribe recording</button>}{voice.mode==='dictation'&&voice.phase==='retry'&&<button type="button" className="composer-chip" onClick={voice.finishDictation}>Retry transcription</button>}{(voice.mode === 'realtime' || isLive || isAntigravityVoice)&&<><button type="button" className="composer-chip" aria-label={voice.muted?'Unmute microphone':'Mute microphone'} onClick={voice.mute}>{voice.muted?<MicOff size={13}/>:<Mic size={13}/>}</button>{voice.mode === 'realtime' && voice.phase==='speaking'&&<button type="button" className="composer-chip" onClick={voice.interrupt}>Interrupt</button>}</>}{isLive && <><LiveScreenPicker voice={voice} disabled={!voice.liveReady || !voice.videoSupported} /><button type="button" className={`composer-chip ${voice.videoSource === 'camera' ? 'voice-live' : ''}`} disabled={!voice.liveReady || !voice.videoSupported} aria-label={voice.videoSource === 'camera' ? 'Turn camera off' : 'Share camera'} onClick={voice.toggleCamera}>{voice.videoSource === 'camera' ? <VideoOff size={13} /> : <Video size={13} />}<span>{voice.videoSource === 'camera' ? 'Stop camera' : 'Camera'}</span></button></>}{voice.mode === 'conversation' && voice.phase === 'listening' && voice.transcript && <button type="button" className="composer-chip" onClick={voice.submit}>Send now</button>}</div>;
  return <div className="voice-controls" ref={area}><button type="button" className="composer-chip" aria-label="Voice options" aria-expanded={open} onClick={() => {if(!open)placeMenu();setOpen(!open);}}><Mic size={14} /><span>Voice</span><ChevronDown size={11} /></button>{open && <div className="popover voice-menu" role="dialog" aria-label="Voice options" style={{maxHeight:menuSpace.height,...(menuSpace.below?{bottom:'auto',top:'calc(100% + 12px)'}:{})}}>
    <h3>Use your voice</h3>
    <button type="button" disabled={!canRealtime} onClick={()=>{setOpen(false);voice.start('realtime');}}><Headphones size={17}/><span><strong>Talk with ChatGPT (Subscription)</strong><small>ChatGPT subscription · GPT-Live-1.2 audio · no API key</small></span></button>
    {!canRealtime&&<p className="voice-menu-note">Needs a connected ChatGPT account and a chat with no unsent draft or active reply.</p>}
    {!canRealtime&&openConnections&&<button type="button" onClick={()=>{setOpen(false);openConnections('codex');}}>ChatGPT connection</button>}
    <button type="button" disabled={!canAntigravityVoice} onClick={()=>{setOpen(false);voice.start('antigravity-voice');}}><Headphones size={17}/><span><strong>Talk with Gemini (Subscription)</strong><small>Google subscription · Gemini Live audio · no API key or AI credits</small></span></button>
    {!canAntigravityVoice&&<p className="voice-menu-note">Needs a signed-in Gemini (Antigravity) account and a chat with no unsent draft or active reply.</p>}
    {!canAntigravityVoice&&openConnections&&<button type="button" onClick={()=>{setOpen(false);openConnections('antigravity');}}>Gemini connection</button>}
    {canLiveApi && openAiLiveButton}
    {canGeminiLive && geminiLiveButton}
    <button type="button" disabled={!canDictate} onClick={() => { setOpen(false); voice.start('dictation'); }}><Mic size={17} /><span><strong>Dictate a message</strong><small>Add speech to the message box, then review and send.</small></span></button>
    <button type="button" disabled={!canTalk} onClick={() => { setOpen(false); voice.start('conversation'); }}><Volume2 size={17} /><span><strong>Talk with device speech</strong><small>Windows audio stays here. Text goes to your AI after a pause.</small></span></button>
    {!canTalk && canRealtime && <p className="voice-menu-note">Device speech needs a chat with no unsent draft or active reply.</p>}
    {(!canLiveApi || !canGeminiLive) && <details className="voice-api-group">
      <summary>Live video &amp; voice (API key)</summary>
      {!canLiveApi && <>
        {openAiLiveButton}
        <p className="voice-menu-note">Needs an OpenAI API key and an idle chat. Never switches automatically from ChatGPT.</p>
        {openConnections&&<button type="button" onClick={()=>{setOpen(false);openConnections('openai-api');}}>OpenAI API connection</button>}
      </>}
      {!canGeminiLive && <>
        {geminiLiveButton}
        <p className="voice-menu-note">Needs a Gemini API key (Free or Paid tier) and an idle chat. Never switches automatically from Gemini subscription.</p>
        {openConnections&&<button type="button" onClick={()=>{setOpen(false);openConnections('gemini');}}>Gemini API connection</button>}
      </>}
    </details>}
    {(!canRealtime||!!voice.error)&&<details className="voice-recovery"><summary>Use device speech as my default</summary><DeviceVoiceChoice api={api} voice={voice} visible canTalk={canTalk}/></details>}
    <button type="button" className="voice-settings-link" onClick={() => { setOpen(false); openSettings('voice'); }}><Volume2 size={16} /><span>Voice settings and previews</span></button>
  </div>}</div>;
}

function LiveVideoPreview({ stream, label, onStop }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream || null;
    if (stream) el.play?.().catch(() => {});
    return () => { el.srcObject = null; };
  }, [stream]);
  if (!stream) return null;
  return <div className="live-video-preview">
    <video ref={ref} muted playsInline autoPlay aria-label={`Live video preview: ${label || 'Shared video'}`} />
    <div className="live-video-meta">
      <span>Live view · {label || 'Video'}</span>
      <button type="button" className="text-button" onClick={onStop}>Stop sharing</button>
    </div>
  </div>;
}

export function VoiceStatus({ voice }) {
  if (!voice.active && !voice.error && !voice.dictation) return null;
  return <div className={`voice-status ${voice.error ? 'has-error' : ''}`} role={voice.error ? 'alert' : 'status'} aria-live="polite"><span>{voice.error || voice.hint || (voice.phase === 'listening' ? `Microphone on${voice.language ? ' · ' + voice.language : ''}` : voice.phase === 'starting' ? 'Starting Windows speech…' : voice.phase === 'waiting' ? 'Microphone paused while your AI replies.' : voice.phase === 'speaking' ? 'Reading the reply aloud.' : 'Dictation stopped. Review your draft before sending.')}</span>{['live','gemini-live'].includes(voice.mode) && voice.videoStream && <LiveVideoPreview stream={voice.videoStream} label={voice.videoLabel} onStop={voice.stopVideo} />}{['conversation','realtime','live','gemini-live','antigravity-voice'].includes(voice.mode) && voice.transcript && <p>{voice.transcript}</p>}{voice.dictation&&<details className="dictation-original"><summary>Last recognized phrase{voice.dictation.changed?' · cleanup applied':''}</summary><label>Original recognition<textarea readOnly aria-label="Original dictation" value={voice.dictation.original}/></label>{voice.dictation.changed&&<><label>Added to your draft<textarea readOnly aria-label="Prepared dictation" value={voice.dictation.text}/></label><button type="button" className="secondary-button" disabled={voice.dictation.restored} onClick={voice.recoverOriginal}>{voice.dictation.restored?'Original restored':'Restore original in draft'}</button></>}{voice.dictation.error&&<p role="alert">{voice.dictation.error}</p>}<button type="button" className="text-button" onClick={voice.dismissDictation}>Dismiss recognition</button></details>}</div>;
}

/** A local tone through the same Windows output Exomina uses, independent of ChatGPT. */
function SpeakerTest() {
  const [playing,setPlaying]=useState(false);
  const test=async()=>{
    if(playing)return;setPlaying(true);
    try{const context=new AudioContext();await context.resume();const gain=context.createGain();gain.gain.value=0.15;gain.connect(context.destination);
      [523.25,659.25,783.99].forEach((frequency,index)=>{const oscillator=context.createOscillator();oscillator.frequency.value=frequency;oscillator.connect(gain);oscillator.start(context.currentTime+index*0.35);oscillator.stop(context.currentTime+index*0.35+0.3);});
      await new Promise(resolve=>setTimeout(resolve,1200));await context.close();}
    finally{setPlaying(false);}
  };
  return <div className="settings-row"><div><strong>Test speakers</strong><p>Three tones through your default Windows output. No microphone or AI request.</p></div><button type="button" className="secondary-button" disabled={playing} onClick={test}><Volume2 size={14}/><span>{playing?'Playing…':'Play test tone'}</span></button></div>;
}

function GeminiLiveVoicePicker({ api, value, onChange, disabled = false }) {
  const [voices, setVoices] = useState(GEMINI_LIVE_VOICES);
  const [loading, setLoading] = useState(false);
  const [loadedLive, setLoadedLive] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const loadLibrary = async () => {
    setLoading(true); setError('');
    try {
      const result = await api.invoke('voice.geminiLive.voices', { live: true });
      if (mounted.current && Array.isArray(result?.voiceDetails) && result.voiceDetails.length) {
        setVoices(result.voiceDetails);
        setLoadedLive(Boolean(result.loadedLive));
        if (!result.loadedLive) setError('Connect your Gemini API key in Connections to load the extended prebuilt library.');
      }
    } catch (failure) {
      if (mounted.current) setError(failure.message || 'Could not load Gemini Live voices.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  };
  const hasCurrent = voices.some(item => item.id === value);
  return <div className="realtime-voice-picker">
    <div className="realtime-voice-choices">
      <select aria-label="Gemini Live voice" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {!hasCurrent && value && <option value={value}>{value}</option>}
        {voices.map(item => <option key={item.id} value={item.id}>{item.label}{item.style ? ` · ${item.style}` : ''}</option>)}
      </select>
      <button type="button" className="secondary-button" disabled={loading || disabled} onClick={loadLibrary}>{loading ? 'Loading…' : loadedLive ? 'Reload library' : 'Load library'}</button>
    </div>
    {loadedLive && <p className="realtime-preview-note" role="status">Loaded {voices.length} prebuilt Gemini Live voices.</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}

export function VoiceSettings({ api, settings, onChange, voice,openConnections,projectId='',projectName='' }) {
  const [status, setStatus] = useState(null), [error, setError] = useState('');
  useEffect(() => { let active = true; api.invoke('voice.status').then(value => { if (active) setStatus(value); }).catch(failure => { if (active) setError(failure.message); }); return () => { active = false; }; }, [api]);
  const value = normalizeVoice(settings), save = patch => onChange(patch);
  const geminiThinkingValue = normalizeGeminiLiveThinkingLevel(value.geminiLiveModel, value.geminiLiveThinking);
  const isGeminiDuplex = value.geminiLiveModel === 'gemini-live-duplex-1';
  return <section className="settings-section" id="settings-voice"><div className="section-title"><h2>Voice</h2><span>Choose how to talk and how replies sound.</span></div>
    <div className="settings-row"><div><strong>Companion Talk voice</strong><p>Used by Talk beside your companion. Never switches automatically.</p></div><select aria-label="Companion Talk voice" value={value.companionMode} disabled={voice.active} onChange={event=>save({companionMode:event.target.value})}><option value="realtime">ChatGPT AI voice</option><option value="device">Windows device speech</option></select></div>
    <div className="settings-row realtime-voice-row"><div><strong>AI speaking voice</strong><p>ChatGPT realtime audio (GPT-Live-1.2), independent of your text model.</p></div><RealtimeVoicePicker api={api} value={value.realtimeVoice} onChange={realtimeVoice=>save({realtimeVoice})} sampleSound={value.previewTone} onSampleSoundChange={previewTone=>save({previewTone})} preview={voice.preview} disabled={voice.active}/></div>
    {openConnections&&<button type="button" className="secondary-button" onClick={()=>openConnections('codex')}>ChatGPT connection</button>}
    <details className="voice-privacy"><summary>Audio sharing and availability</summary><p className="voice-description">ChatGPT AI voice uses your connected subscription. Audio and chat context go to OpenAI; completed transcripts stay in this chat and Exomina does not save audio. The first conversation asks for your acknowledgment before microphone access. Your account determines availability and limits. Use a typed or dictated message for actions that need tools.</p></details>
    <div className="settings-row"><div><strong>GPT-Live-1.2 API voice</strong><p>Used when you explicitly start Live video &amp; voice with your OpenAI API key.</p></div><select aria-label="GPT-Live-1.2 API voice" value={value.liveApiVoice} disabled={voice.active} onChange={event=>save({liveApiVoice:event.target.value})}>{GPT_LIVE_VOICES.map(item=><option key={item.id} value={item.id}>{item.label} · {item.language}{item.region&&item.region!==item.language?` (${item.region})`:''}</option>)}</select></div>
    <div className="settings-row"><div><strong>Reply timing (speech eagerness)</strong><p>Controls how quickly GPT-Live-1.2 jumps in during pauses.</p></div><select aria-label="GPT-Live-1.2 speech eagerness" value={value.liveSpeechEagerness} disabled={voice.active} onChange={event=>save({liveSpeechEagerness:event.target.value})}><option value="low">Low · more room to pause</option><option value="medium">Medium · balanced (default)</option><option value="high">High · faster back-and-forth</option></select></div>
    {openConnections&&<button type="button" className="secondary-button" onClick={()=>openConnections('openai-api')}>OpenAI API connection</button>}
    <details className="voice-privacy"><summary>GPT-Live-1.2 API pricing and live video</summary><p className="voice-description">Live video &amp; voice connects directly to OpenAI’s GPT-Live-1.2 API using your separate OpenAI API key (about $0.05/min audio-only, $0.07/min while camera or screen sharing is active, $0.02/min standby). Exomina never switches from your ChatGPT subscription to paid API billing automatically. Camera and screen sharing start off until you choose what to share.</p></details>
    <div className="settings-row"><div><strong>Gemini voice (subscription)</strong><p>Speaking voice for Talk with Gemini using your Google/Antigravity subscription.</p></div><select aria-label="Gemini subscription voice" value={value.antigravityVoice} disabled={voice.active} onChange={event=>save({antigravityVoice:event.target.value})}>{ANTIGRAVITY_VOICES.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></div>
    <div className="settings-row"><div><strong>Gemini subscription full-duplex</strong><p>Listen continuously while Gemini speaks so you can interrupt naturally.</p></div><select aria-label="Gemini subscription full-duplex" value={value.antigravityVoiceDuplex?'on':'off'} disabled={voice.active} onChange={event=>save({antigravityVoiceDuplex:event.target.value==='on'})}><option value="on">On · full-duplex (default)</option><option value="off">Off · turn-based</option></select></div>
    <div className="settings-row"><div><strong>Gemini subscription playback speed</strong><p>Adjust how fast Gemini speaks during subscription voice calls.</p></div><select aria-label="Gemini subscription playback speed" value={String(value.antigravityVoiceSpeed)} disabled={voice.active} onChange={event=>save({antigravityVoiceSpeed:Number(event.target.value)})}>{ANTIGRAVITY_VOICE_SPEEDS.map(speed=><option key={speed} value={String(speed)}>{speed===1?'1× · Normal':`${speed}×`}</option>)}</select></div>
    {openConnections&&<button type="button" className="secondary-button" onClick={()=>openConnections('antigravity')}>Gemini connection</button>}
    <details className="voice-privacy"><summary>Gemini subscription voice and limits</summary><p className="voice-description">Talk with Gemini (Subscription) runs Google’s Antigravity CLI (/voice live) under your signed-in Google subscription with Google AI credits disabled (useG1Credits: false). No Gemini API key is required. Native CLI file, shell, and URL tools stay strictly blocked during voice calls. Audio goes directly between your default Windows microphone/speakers and Google; completed turns are saved in this chat. For live 1 FPS camera or screen sharing, use Gemini Live (API) below.</p></details>
    <div className="settings-row"><div><strong>Gemini Live model</strong><p>Choose full-duplex Duplex 1 or multilingual Gemini Live 1 (GA).</p></div><select aria-label="Gemini Live model" value={value.geminiLiveModel} disabled={voice.active} onChange={event=>save({geminiLiveModel:event.target.value})}>{GEMINI_LIVE_MODELS.map(item=><option key={item.id} value={item.id}>{item.label} · {item.mode === 'duplex' ? 'full-duplex audio & 1 FPS video' : 'turn-based, 70+ languages'}</option>)}</select></div>
    <div className="settings-row realtime-voice-row"><div><strong>Gemini Live voice</strong><p>Preset studio voice for Gemini Live sessions, or load Google’s extended library.</p></div><GeminiLiveVoicePicker api={api} value={value.geminiLiveVoice} onChange={geminiLiveVoice=>save({geminiLiveVoice})} disabled={voice.active}/></div>
    <div className="settings-row"><div><strong>Gemini Live thinking depth</strong><p>{isGeminiDuplex ? 'Background reasoning depth during Duplex 1 calls (minimal is unavailable on Duplex 1).' : 'Minimal gives fastest turn latency; low–high enable background reasoning.'}</p></div><select aria-label="Gemini Live thinking depth" value={geminiThinkingValue} disabled={voice.active} onChange={event=>save({geminiLiveThinking:event.target.value})}>{!isGeminiDuplex && <option value="minimal">Minimal · lowest latency</option>}<option value="low">Low · fast background reasoning</option><option value="medium">Medium · balanced (default)</option><option value="high">High · deeper reasoning</option></select></div>
    <div className="settings-row"><div><strong>Gemini Live language</strong><p>{isGeminiDuplex ? 'Duplex 1 is optimized for English; switch to Gemini Live 1 for 70+ languages.' : 'Accent and language conditioning for Gemini Live 1.'}</p></div><select aria-label="Gemini Live language" value={value.geminiLiveLanguage} disabled={voice.active} onChange={event=>save({geminiLiveLanguage:event.target.value})}>{GEMINI_LIVE_LANGUAGES.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></div>
    {openConnections&&<button type="button" className="secondary-button" onClick={()=>openConnections('gemini')}>Gemini API connection</button>}
    <details className="voice-privacy"><summary>Gemini Live tiers, pricing, and live video</summary><p className="voice-description">Gemini Live connects directly to Google’s Live Interactions API over WebRTC using your Gemini API key. Both Gemini Live Duplex 1 and Gemini Live 1 work on Google AI Studio’s Free tier (rate-limited; subject to Google’s free-tier product-improvement terms) and Paid tier (Duplex 1: $0.09/min audio, $0.105/min audio + 1 FPS video billed per second plus thinking tokens; Gemini Live 1: token-billed). Exomina never switches automatically from your Google/Antigravity subscription. Camera and screen sharing start off until you choose what to share.</p></details>
    <details className="device-speech-settings" open={value.companionMode==='device'||undefined}><summary><span>Device speech</span><small>Windows voices, dictation and pause length</small></summary>
    <p className="voice-description">Audio stays on this PC. Recognized text goes to your selected AI after a pause; Windows reads the completed reply.</p>
    <LocalDictationSetup api={api} value={value} save={save} voice={voice} initial={status?.localDictation}/>
    <div className="settings-row"><div><strong>Dictation text</strong><p>Raw recognition is the default. Minimal cleanup changes repeated spaces and your preferred casing; paths, flags and quoted text stay raw. Messages remain editable before sending.</p></div><select aria-label="Dictation text" value={value.dictationMode} onChange={event=>save({dictationMode:event.target.value})}><option value="raw">Raw recognition</option><option value="minimal">Minimal cleanup</option></select></div>
    <DictationVocabulary key={projectId} projectId={projectId} projectName={projectName} settings={value} save={save}/>
    {!status && !error && <p>Checking installed speech languages…</p>}{error && <p className="inline-error" role="alert">{error}</p>}{status && !status.available && <p className="inline-error">{status.error||'No speech recognizer is installed. Add Speech for your language in Windows Settings → Time & language → Language & region, then restart Exomina.'}</p>}
    <div className="settings-row"><div><strong>Speech language</strong><p>Choose the language you will speak.</p></div><select aria-label="Speech language" value={value.language} onChange={event => save({ language: event.target.value })}><option value="">Windows default</option>{status?.recognizers?.map(item => <option key={item.id} value={item.language}>{item.name} ({item.language})</option>)}</select></div>
    <div className="settings-row"><div><strong>Windows speaking voice</strong><p>Used only for device speech and reading replies aloud.</p></div><select aria-label="Speaking voice" value={value.voice} onChange={event => save({ voice: event.target.value })}><option value="">Windows default</option>{status?.voices?.map(item => <option key={item.id} value={item.id}>{item.name} · {item.language}</option>)}</select></div>
    <div className="settings-row"><div><strong>Speaking speed</strong></div><label className="voice-rate"><input type="range" min="-5" max="5" step="1" value={value.rate} aria-label="Speaking speed" onChange={event => save({ rate: Number(event.target.value) })} /><span>{value.rate === 0 ? 'Normal' : value.rate > 0 ? 'Faster' : 'Slower'}</span></label></div>
    <div className="settings-row"><div><strong>Pause before sending</strong><p>Windows spoken replies wait this long after a recognized phrase.</p></div><select aria-label="Pause before sending" value={value.silenceMs} onChange={event => save({ silenceMs: Number(event.target.value) })}><option value={900}>Short · 0.9 seconds</option><option value={1400}>Medium · 1.4 seconds</option><option value={2200}>Long · 2.2 seconds</option></select></div>
    <button type="button" className="secondary-button" disabled={!status?.voices?.length} onClick={() => voice.active ? voice.stop() : voice.speak('This is your Windows device voice. AI voice is selected separately in Exomina.')}>{voice.active ? <Square size={14} /> : <Volume2 size={14} />}{voice.active ? 'Stop preview' : 'Preview Windows voice'}</button>
    </details><SpeakerTest/>
  </section>;
}

function LocalDictationSetup({api,value,save,voice,initial}) {
  const [status,setStatus]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{if(initial)setStatus(initial);},[initial]);
  useEffect(()=>{if(!busy&&!status?.download?.running)return;let live=true;const timer=setInterval(()=>api.invoke('voice.status').then(result=>{if(live)setStatus(result.localDictation);}).catch(()=>{}),1000);return()=>{live=false;clearInterval(timer);};},[api,busy,status?.download?.running]);
  const action=async method=>{setBusy(true);setError('');try{setStatus(await api.invoke(method));}catch(failure){setError(failure.message);}finally{setBusy(false);}};
  const downloading=busy||status?.download?.running;
  return <div className="local-dictation-setup">
    <div className="settings-row"><div><strong>Dictation recognizer</strong><p>Used only by Dictate a message. Talking with device speech keeps the Windows recognizer.</p></div><select aria-label="Dictation recognizer" value={value.dictationEngine||'windows'} disabled={voice.active||downloading} onChange={event=>save({dictationEngine:event.target.value})}><option value="windows">Windows speech</option><option value="whisper" disabled={!status?.installed}>Local Whisper · experimental</option></select></div>
    <details><summary>Local recognition · English and German</summary><p>Optional Windows x64 download: 157 MB. Record up to two minutes, then choose Transcribe recording. Stop discards the recording. Transcription uses up to four CPU threads and about 400 MB of memory, then unloads. Audio stays on this PC; a temporary WAV is deleted after recognition. Review names, numbers and commands before sending.</p>
      <p>In ten synthetic speech samples, word error fell from 45% with Windows speech to 12% with this recognizer. Human speech and microphone quality have not been evaluated.</p>
      {!status?.supported?<p>Local recognition is currently available on Windows x64.</p>:<div className="workbench-actions">
        {status?.installed?<button type="button" className="secondary-button" disabled={voice.active||downloading} onClick={()=>action('voice.local.remove')}>Remove local recognizer</button>:<button type="button" className="secondary-button" disabled={voice.active||downloading} onClick={()=>action('voice.local.install')}>{downloading?'Downloading…':'Download local recognizer · 157 MB'}</button>}
        {downloading&&<button type="button" className="secondary-button" onClick={()=>api.invoke('voice.local.cancel').catch(failure=>setError(failure.message))}>Cancel download</button>}
      </div>}
      {status?.download&&<p role="status">{status.download.running?`${Math.round(status.download.done/1000000)} / 157 MB downloaded`:status.download.error||(status.installed?'Local recognition is installed. Choose it above to use it.':'')}</p>}
      <small>MIT licenses: <a href="https://github.com/ggml-org/whisper.cpp" target="_blank" rel="noreferrer">whisper.cpp</a> and <a href="https://huggingface.co/ggerganov/whisper.cpp" target="_blank" rel="noreferrer">Whisper base weights</a>.</small>
    </details>{(error||status?.cleanupWarning)&&<p className="inline-error" role="alert">{error||status.cleanupWarning}</p>}
  </div>;
}

function DictationVocabulary({projectId,projectName,settings,save}) {
  const terms=settings.dictationVocabularies?.find(item=>item.projectId===projectId)?.terms||[];
  const [text,setText]=useState(terms.join('\n')),[error,setError]=useState(''),[saved,setSaved]=useState(false),[saving,setSaving]=useState(false);
  useEffect(()=>{setText(terms.join('\n'));},[terms.join('\n')]);
  const submit=async()=>{const entered=text.split(/\r?\n/).map(term=>term.trim()).filter(Boolean),valid=dictationTerms(entered);if(entered.length>40||valid.length!==new Set(entered.map(term=>term.toLocaleLowerCase('en-US'))).size){setError('Use up to 40 distinct single words, 3–64 letters each. Numbers, command syntax and negations cannot be dictionary entries.');return;}setSaving(true);setError('');try{await save({dictationVocabulary:{projectId,terms:valid}});setSaved(true);}catch(failure){setError(failure.message);}finally{setSaving(false);}};
  return <div className="settings-row dictation-vocabulary"><div><strong>Preferred spelling{projectName?` · ${projectName}`:''}</strong><p>{projectId?'One word per line. Applies only to this project, only in minimal cleanup. Changes capitalization of exact matches; does not guess missing words.':'Select a project in chat to set its dictation vocabulary.'}</p></div><div><textarea disabled={!projectId||saving} aria-label="Project dictation vocabulary" value={text} maxLength={2600} onChange={event=>{setText(event.target.value);setSaved(false);}} rows={3}/><button type="button" className="secondary-button" disabled={!projectId||saving} onClick={submit}>{saving?'Saving…':'Save preferred spelling'}</button>{saved&&<p role="status">Preferred spelling saved.</p>}{error&&<p className="inline-error" role="alert">{error}</p>}</div></div>;
}
