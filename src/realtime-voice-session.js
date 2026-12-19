/** Audio stays on the WebRTC connection; IPC carries only control and transcripts. */
import {boundedVoiceMs,voiceTimingEvent} from '../desktop/voice-session-timing.mjs';
import {sanitizeRealtimeTranscriptEvent} from '../desktop/realtime-transcript.mjs';
// Silent Opus packets can carry a tiny amount of codec noise.
const PREVIEW_AUDIO_ENERGY_MIN=1e-6;
/** Live sessions need an active input timeline, including silence. No capture device is opened. */
export async function createSilentPreviewInput({createContext=()=>new AudioContext(),signal}={}) {
  signal?.throwIfAborted();
  const context=createContext();let source,destination,closed=false,rejectAbort;
  const close=()=>{if(closed)return;closed=true;signal?.removeEventListener('abort',abort);try{source?.stop();source?.disconnect();}catch{}destination?.stream.getTracks().forEach(track=>track.stop());void context.close().catch(()=>{});};
  const abort=()=>{close();rejectAbort?.(Error('Voice preview stopped.'));};
  signal?.addEventListener('abort',abort,{once:true});
  try {
    source=context.createConstantSource();source.offset.value=0;
    destination=context.createMediaStreamDestination();source.connect(destination);source.start();
    const aborted=new Promise((_resolve,reject)=>{rejectAbort=reject;});
    await Promise.race([context.resume(),aborted]);
    if(context.state!=='running')throw Error('The silent preview stream could not start. Try the preview again.');
    return {stream:destination.stream,close};
  }catch(error){close();throw error;}
}
const audioStats=stats=>{const value={energy:0,bytes:0,known:false,sentBytes:0,sentPackets:0};stats?.forEach(report=>{
  if(report.kind!=='audio')return;
  if(report.type==='inbound-rtp'){value.known=true;value.energy+=report.totalAudioEnergy||0;value.bytes+=report.bytesReceived||0;}
  else if(report.type==='outbound-rtp'){value.sentBytes+=report.bytesSent||0;value.sentPackets+=report.packetsSent||0;}
});return value;};
const audioTrace=value=>`rtp:in=${value.bytes},energy=${value.energy.toPrecision(5)},out=${value.sentBytes},packets=${value.sentPackets}`;
export function realtimeVoiceError(error) {
  if(error?.name==='NotAllowedError')return 'Microphone access was denied. Allow microphone access for Exomina in your device settings, then choose Talk again.';
  if(error?.name==='NotFoundError')return 'No microphone was found. Connect one, then choose Talk again.';
  if(error?.name==='NotReadableError')return 'The microphone could not be opened. Check whether another app is using it, then choose Talk again.';
  const message=String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,'');
  if(/method not found|unknown (?:method|request)|unsupported.*realtime|does not provide realtime/i.test(message))return 'AI voice is unavailable in this ChatGPT runtime. Check your ChatGPT connection and Exomina updates, or explicitly choose this PC’s speech if offered.';
  return message;
}
async function boundedStats(stats) {
  if(!stats)return null;let timer;
  try{return await Promise.race([Promise.resolve(stats).catch(()=>null),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),750);})]);}
  finally{clearTimeout(timer);}
}
const randomEventId=()=>typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?crypto.randomUUID():`evt_${Date.now()}_${Math.random().toString(36).slice(2,10)}`;
async function waitForIceGathering(peer,timeoutMs=10000) {
  if(!peer||peer.iceGatheringState==='complete')return;
  await new Promise(resolve=>{
    let done=false;
    const finish=()=>{if(done)return;done=true;clearTimeout(timer);peer.removeEventListener?.('icegatheringstatechange',onState);resolve();};
    const onState=()=>{if(peer.iceGatheringState==='complete')finish();};
    const timer=setTimeout(finish,timeoutMs);
    peer.addEventListener?.('icegatheringstatechange',onState);
    onState();
  });
}
export class RealtimeVoiceSession {
  constructor({invoke,current,update,onConversation,createPeer=()=>new RTCPeerConnection(),getMedia=constraints=>navigator.mediaDevices.getUserMedia(constraints),getDisplayMedia=constraints=>navigator.mediaDevices.getDisplayMedia(constraints),createAudio=()=>new Audio(),createPreviewInput=createSilentPreviewInput,now=()=>Date.now(),schedule=(fn,ms)=>setTimeout(fn,ms),unschedule=id=>clearTimeout(id)}) {
    Object.assign(this,{invoke,current,update,onConversation,createPeer,getMedia,getDisplayMedia,createAudio,createPreviewInput,now,schedule,unschedule});
    this.generation=0;this.mode='';this.scope='';this.sessionId='';this.peer=null;this.stream=null;this.audio=null;this.channel=null;this.muted=false;
    this.videoTransceiver=null;this.videoStream=null;this.videoTrack=null;this.videoSource='';this.videoLabel='';this.videoSupported=false;this.liveReady=false;this.liveSessionId='';this.liveModel='';this.liveCloseResolve=null;this.liveFlushTimers={};this.geminiTranscripts=new Map();this.reconnecting=false;this.videoFrameTimer=null;this.videoFrameEl=null;this.videoCanvas=null;
  }
  isLiveMode() {return this.mode==='live'||this.mode==='gemini-live';}
  isGeminiLive() {return this.mode==='gemini-live';}
  isAntigravityVoice() {return this.mode==='antigravity-voice';}
  livePrefix() {return this.isGeminiLive()?'voice.geminiLive':'voice.live';}
  liveDisplayName() {return this.isGeminiLive()?(this.liveModel==='gemini-live-1'?'Gemini Live 1':'Gemini Duplex 1'):'GPT-Live-1.2';}
  state(phase,extra={}) {this.phase=phase;if('hint'in extra)this.hint=extra.hint;this.update({mode:this.mode,liveModel:this.liveModel||'',voiceId:this.previewVoice||'',phase,transcript:this.caption||'',muted:this.muted,hint:this.hint,videoSupported:this.videoSupported,videoSource:this.videoSource,videoLabel:this.videoLabel,videoStream:this.videoStream,liveReady:this.liveReady,...extra,...(this.muted&&(this.mode==='realtime'||this.isLiveMode()||this.isAntigravityVoice())?{hint:'Microphone muted.'}:{})});}
  stopGeminiVideoFrames() {
    if(this.videoFrameTimer){this.unschedule(this.videoFrameTimer);this.videoFrameTimer=null;}
    if(this.videoFrameEl){try{this.videoFrameEl.pause?.();this.videoFrameEl.srcObject=null;}catch{}this.videoFrameEl=null;}
    this.videoCanvas=null;
  }
  startGeminiVideoFrames(stream,{maxWidth=640,maxHeight=360}={}) {
    this.stopGeminiVideoFrames();
    if(typeof document==='undefined'||!stream)return;
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;video.srcObject=stream;
    void video.play?.().catch(()=>{});
    const canvas=document.createElement('canvas');
    this.videoFrameEl=video;this.videoCanvas=canvas;
    const sendFrame=()=>{
      if(this.mode!=='gemini-live'||this.videoStream!==stream||this.channel?.readyState!=='open')return;
      const vw=video.videoWidth,vh=video.videoHeight;
      if(!vw||!vh)return;
      const scale=Math.min(1,maxWidth/vw,maxHeight/vh);
      canvas.width=Math.max(16,Math.round(vw*scale));
      canvas.height=Math.max(16,Math.round(vh*scale));
      const ctx=canvas.getContext?.('2d');
      if(!ctx)return;
      ctx.drawImage(video,0,0,canvas.width,canvas.height);
      const maxPayload=Math.min(56000,Math.max(32000,(this.peer?.sctp?.maxMessageSize||65536)-4096));
      let dataUrl='';
      for(const quality of [0.72,0.52,0.35]){
        dataUrl=canvas.toDataURL('image/jpeg',quality);
        if(dataUrl.length<=maxPayload)break;
      }
      const base64=dataUrl.replace(/^data:image\/jpeg;base64,/,'');
      if(!base64||base64.length>maxPayload)return;
      try{this.channel.send(JSON.stringify({event_type:'input.video.append',mime_type:'image/jpeg',data:base64}));}catch{/* Channel closing. */}
    };
    const loop=()=>{
      if(this.mode!=='gemini-live'||this.videoStream!==stream)return;
      sendFrame();
      this.videoFrameTimer=this.schedule(loop,1000);
    };
    this.videoFrameTimer=this.schedule(loop,250);
  }
  releaseVideoTrack() {
    this.stopGeminiVideoFrames();
    this.videoTrack?.stop?.();this.videoTrack=null;
    this.videoStream?.getTracks?.().forEach(track=>track.stop());this.videoStream=null;
    this.videoSource='';this.videoLabel='';
  }
  clearLiveFlushTimers() {
    for(const key of Object.keys(this.liveFlushTimers||{})){this.unschedule(this.liveFlushTimers[key]);delete this.liveFlushTimers[key];}
  }
  cleanup() {
    for(const key of ['timer','startupTimer','finishTimer','monitorTimer','liveCloseTimer']){this.unschedule(this[key]);this[key]=null;}
    this.clearLiveFlushTimers();
    this.geminiTranscripts?.clear?.();this.reconnecting=false;
    this.liveCloseResolve=null;this.liveReady=false;this.liveSessionId='';this.liveModel='';this.videoSupported=false;this.videoTransceiver=null;
    this.releaseVideoTrack();
    this.previewInputAbort?.abort();this.previewInputAbort=null;this.previewInput?.close();this.previewInput=null;this.stream?.getTracks().forEach(track=>track.stop());this.stream=null;if(this.audio){this.audio.pause();this.audio.srcObject=null;this.audio.remove?.();}this.audio=null;this.channel?.close();this.channel=null;const peer=this.peer;this.peer=null;peer?.close();
  }
  async stop({error='',hint='Voice stopped.',remoteClosed=false}={}) {
    const liveMode=this.isLiveMode(),geminiLive=this.isGeminiLive(),antigravityVoice=this.isAntigravityVoice(),stopMethod=antigravityVoice?'voice.antigravityVoice.stop':liveMode?`${this.livePrefix()}.stop`:'voice.realtime.stop';
    if(liveMode&&!remoteClosed&&!this.closingLive&&this.channel?.readyState==='open') {
      this.closingLive=true;
      try {
        this.channel.send(JSON.stringify(geminiLive?{event_type:'interaction.complete'}:{type:'session.close'}));
        await new Promise(resolve=>{
          this.liveCloseResolve=()=>{this.unschedule(this.liveCloseTimer);this.liveCloseTimer=null;resolve();};
          this.liveCloseTimer=this.schedule(()=>{this.liveCloseResolve=null;resolve();},2500);
        });
      } catch {/* Ignore close handshake failure during shutdown. */}
      finally { this.closingLive=false; }
    }
    this.generation++;const sessionId=this.sessionId,preview=this.mode==='preview',live=this.mode==='realtime',voice=this.previewVoice||'',events=[...(this.previewTrace||[])],timings=[...(this.liveTrace||[])];
    let stats;try{stats=preview?this.peer?.getStats?.():null;}catch{}
    this.sessionId='';this.mode='';this.caption='';this.pendingResponseAt=null;this.cleanup();this.state(error?'error':'idle',{error,hint:error?'':hint});
    if(live)void this.invoke('voice.realtime.trace',{result:error?'error':'stopped',events:timings}).catch(()=>{});
    if(antigravityVoice) {
      await this.invoke(stopMethod,sessionId?{sessionId}:{}).catch(()=>{});
    } else if(liveMode) {
      await this.invoke(stopMethod,sessionId?{sessionId}:{}).catch(()=>{});
    } else if(sessionId||live){
      const stopping=this.invoke('voice.realtime.stop',sessionId?{sessionId}:{}).catch(()=>{});
      if(preview){
        const bounded=await boundedStats(stats);
        if(bounded)events.push(audioTrace(audioStats(bounded)));
        await this.invoke('voice.realtime.preview.trace',{voice,result:error||hint,events}).catch(()=>{});
      }
      await stopping;
    }
  }
  attachPeerHandlers(peer,generation,{preview=false,liveApi=false,geminiLive=false}={}) {
    const current=()=>generation===this.generation&&this.peer===peer;
    peer.ontrack=event=>{if(!current())return;const audio=this.audio;if(!audio)return;audio.srcObject=event.streams?.[0]||new MediaStream([event.track]);audio.play().then(()=>{if(current()){this.playbackStarted=true;this.trace('local:playback-started');this.liveTiming('playback-started');}}).catch(()=>{if(current())this.stop({error:'Voice playback was blocked. Start voice again to allow audio.'});});};
    peer.onconnectionstatechange=()=>{
      if(!current())return;
      if(peer.connectionState==='connected'){
        if(!preview){this.unschedule(this.timer);this.timer=null;this.liveTiming('rtc-connected');}
        if(geminiLive&&this.channel?.readyState==='open'&&!this.liveReady){
          this.liveReady=true;this.videoSupported=true;
        }
        if(!(liveApi||geminiLive)||this.liveReady)this.state(preview?'starting':'listening',{hint:geminiLive?`${this.liveDisplayName()} · microphone on. Share screen or camera anytime.`:liveApi?'GPT-Live-1.2 · microphone on. Share screen or camera anytime.':preview?'Preparing voice sample. Microphone off.':'Realtime voice · microphone on. You can interrupt.'});
      }else if(['failed','disconnected','closed'].includes(peer.connectionState)){
        if(this.reconnecting)return;
        this.stop({error:'The voice connection ended. Start voice again when you are ready.',remoteClosed:true});
      }
    };
    peer.oniceconnectionstatechange=()=>{if(current())this.trace('ice:'+peer.iceConnectionState);};
  }
  async start({previewVoice,liveApi=false,geminiLive=false,antigravityVoice=false}={}) {
    const stopped=this.stop(),generation=this.generation;await stopped;if(generation!==this.generation)return;
    const current=()=>generation===this.generation;
    if(antigravityVoice) {
      this.mode='antigravity-voice';this.previewVoice='';this.scope=this.current().conversationId||'';this.scopePage=this.current().page;this.scopeProvider=this.current().provider;this.caption='';this.canonicalCaption=false;this.muted=false;this.videoSupported=false;this.videoSource='';this.videoLabel='';this.videoStream=null;this.videoTrack=null;this.liveReady=false;this.liveSessionId='';this.liveModel='antigravity-voice';this.reconnecting=false;
      this.state('starting',{error:'',hint:'Starting Gemini voice (subscription)…'});
      try {
        const settings=this.current().settings||{};
        const result=await this.invoke('voice.antigravityVoice.start',{
          conversationId:this.scope||undefined,
          projectId:this.current().projectId||undefined,
          voice:settings.antigravityVoice,
          fullDuplex:settings.antigravityVoiceDuplex,
          playbackSpeed:settings.antigravityVoiceSpeed,
        });
        if(result?.cancelled){if(current())await this.stop({hint:'Gemini voice was not started. Microphone stayed off.'});return;}
        if(!current()){await this.invoke('voice.antigravityVoice.stop',{sessionId:result?.sessionId}).catch(()=>{});return;}
        this.sessionId=result.sessionId;
        this.scope=result.conversationId;
        this.onConversation?.(result.conversationId);
        this.state(result.phase||'starting',{hint:result.hint||'Connecting Gemini voice (subscription)…'});
      } catch(error) {
        if(current())await this.stop({error:realtimeVoiceError(error)});
      }
      return;
    }
    const liveMode=liveApi||geminiLive;
    const preview=!liveMode&&typeof previewVoice==='string';
    this.mode=geminiLive?'gemini-live':liveApi?'live':preview?'preview':'realtime';this.previewVoice=preview?previewVoice:'';this.scope=this.current().conversationId||'';this.scopePage=this.current().page;this.scopeProvider=this.current().provider;this.caption='';this.canonicalCaption=false;this.muted=false;this.hasPreviewAudio=false;this.playbackStarted=false;this.lastAudioAt=0;this.lastMeasuredEnergy=0;this.previewEvents=[];this.previewTrace=[];this.videoSupported=false;this.videoSource='';this.videoLabel='';this.videoStream=null;this.videoTrack=null;this.liveReady=false;this.liveSessionId='';this.liveModel=geminiLive?(this.current().settings?.geminiLiveModel||'gemini-live-duplex-1'):'';this.geminiTranscripts=new Map();this.reconnecting=false;
    const prefix=liveMode?this.livePrefix():'voice.realtime';
    this.state('starting',{error:'',hint:geminiLive?`Connecting ${this.liveDisplayName()}…`:liveApi?'Connecting GPT-Live-1.2…':preview?'Connecting voice preview…':'Connecting ChatGPT realtime voice…'});
    this.liveStartedAt=this.now();this.liveTrace=[];this.pendingResponseAt=null;this.liveTiming('session-start');
    if(preview)this.startupTimer=this.schedule(()=>{if(current())this.stop({error:'The voice preview could not finish connecting. Try again.'});},45000);
    let prepared;
    try {
      prepared=await this.invoke(liveMode?`${prefix}.prepare`:preview?'voice.realtime.preview.prepare':'voice.realtime.prepare',preview?{}:{conversationId:this.scope||undefined});
      if(prepared?.cancelled){if(current())await this.stop({hint:geminiLive?'Gemini Live was not started. Microphone and video stayed off.':liveApi?'GPT-Live-1.2 was not started. Microphone and video stayed off.':'AI voice was not started. Microphone stayed off.'});return;}
      if(!current()){await this.invoke(liveMode?`${prefix}.stop`:'voice.realtime.stop',{sessionId:prepared.sessionId});return;}
      this.sessionId=prepared.sessionId;
      this.liveTiming('prepare-complete');
      if(preview)this.state('starting',{hint:'Connecting voice service. Microphone off.'});
      const settings=this.current().settings||{};
      const requestedVoice=geminiLive?(settings.geminiLiveVoice||prepared.defaultVoice||'Fola'):liveApi?(settings.liveApiVoice||prepared.defaultVoice||'marin'):preview?previewVoice:settings.realtimeVoice||'';
      const voice=liveMode?requestedVoice:(prepared.voices.includes(requestedVoice)?requestedVoice:prepared.defaultVoice);
      const speechEagerness=liveApi?(settings.liveSpeechEagerness||'medium'):undefined;
      const geminiModel=geminiLive?(settings.geminiLiveModel||prepared.defaultModel||'gemini-live-duplex-1'):undefined;
      const geminiThinking=geminiLive?(settings.geminiLiveThinking||''):undefined;
      const geminiLanguage=geminiLive?(settings.geminiLiveLanguage||''):undefined;
      if(geminiModel)this.liveModel=geminiModel;
      if(preview)this.previewInputAbort=new AbortController();
      const previewInput=preview?await this.createPreviewInput({signal:this.previewInputAbort.signal}):null;
      if(!current()){previewInput?.close();return;}
      this.previewInput=previewInput;
      const stream=preview?previewInput.stream:await this.getMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      if(!current()){stream?.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;this.liveTiming('microphone-ready');const peer=this.createPeer();this.peer=peer;
      const audio=this.createAudio();this.audio=audio;audio.autoplay=true;
      this.attachPeerHandlers(peer,generation,{preview,liveApi,geminiLive});
      stream.getAudioTracks().forEach(track=>{peer.addTrack(track,stream);track.onended=()=>{if(current())this.stop({error:preview?'The voice preview audio stream ended. Try again.':'The microphone was disconnected.'});};});
      if(liveMode&&typeof peer.addTransceiver==='function'){
        // Negotiate video sendonly slot upfront without opening camera or screen yet.
        this.videoTransceiver=peer.addTransceiver('video',{direction:'sendonly'});
      }
      if(preview)this.trace('local:silent-input-running');
      const channel=peer.createDataChannel(geminiLive?'events':'oai-events');this.channel=channel;
      channel.onmessage=message=>{if(!current())return;try{this.dataEvent(JSON.parse(message.data));}catch{/* Ignore unknown or malformed protocol events. */}};
      if(geminiLive){
        channel.onopen=()=>{if(current()&&this.peer===peer&&!this.liveReady&&peer.connectionState==='connected'){this.liveReady=true;this.videoSupported=true;this.unschedule(this.timer);this.timer=null;this.state('listening',{hint:`${this.liveDisplayName()} connected · microphone on. Share screen or camera anytime.`});}};
      }
      const offer=await peer.createOffer();if(!current())return;await peer.setLocalDescription(offer);if(!current())return;
      if(liveMode){await waitForIceGathering(peer,10000);if(!current())return;}
      this.timer=this.schedule(()=>{if(!current())return;if(preview)return this.finishPreview({timeout:true});return this.stop({error:geminiLive?'Gemini Live did not connect. Check your Gemini API key and connection, then try again.':liveApi?'GPT-Live-1.2 did not connect. Check your OpenAI API key and connection, then try again.':'ChatGPT voice did not connect. Check your connection and try again.'});},preview?30000:40000);
      const startPayload=geminiLive
        ?{sessionId:this.sessionId,sdp:peer.localDescription.sdp,model:geminiModel,voice,thinkingLevel:geminiThinking,language:geminiLanguage,conversationId:this.scope||undefined,projectId:this.current().projectId||undefined}
        :{sessionId:this.sessionId,sdp:peer.localDescription.sdp,voice,...(liveApi?{speechEagerness,conversationId:this.scope||undefined,projectId:this.current().projectId||undefined}:preview?{}:{conversationId:this.scope||undefined,projectId:this.current().projectId||undefined})};
      const result=await this.invoke(liveMode?`${prefix}.start`:preview?'voice.realtime.preview.start':'voice.realtime.start',startPayload);
      if(!current())return;
      if(preview){
        let requested=false;
        const sample=()=>{
          if(!current()||requested||channel.readyState!=='open')return;
          requested=true;
          this.unschedule(this.startupTimer);this.startupTimer=null;
          this.state('starting',{hint:'Preparing voice sample. Microphone off.'});
          this.monitorTimer=this.schedule(()=>this.monitorPreview(generation),500);
          const failed=error=>{if(current())this.stop({error:String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,'')});};
          // The native runtime forwards the sample reply as spoken commentary.
          this.trace('sent:codexHandoff:commentary');
          this.invoke('voice.realtime.preview.sample',{sessionId:this.sessionId}).then(sent=>{
            if(!current()||sent?.requested===false)return;
            this.trace('native:sample-accepted');
          }).catch(failed);
        };
        channel.onopen=sample;if(channel.readyState==='open')sample();
      }else{
        if(liveApi&&result?.liveSessionId)this.liveSessionId=result.liveSessionId;
        if(geminiLive){if(result?.interactionId)this.liveSessionId=result.interactionId;if(result?.model)this.liveModel=result.model;}
        this.scope=result.conversationId;this.onConversation?.(result.conversationId);
      }
    } catch(error) {if(current())await this.stop({error:realtimeVoiceError(error)});}
  }
  async reconnectGeminiLive() {
    if(this.mode!=='gemini-live'||this.reconnecting||!this.sessionId||!this.stream)return;
    const generation=this.generation;
    const current=()=>generation===this.generation&&this.mode==='gemini-live';
    this.reconnecting=true;
    this.state('starting',{hint:`Reconnecting ${this.liveDisplayName()}…`});
    try {
      const oldChannel=this.channel,oldPeer=this.peer;
      this.channel=null;this.peer=null;this.videoTransceiver=null;
      if(oldChannel?.readyState==='open'){
        try{oldChannel.send(JSON.stringify({event_type:'interaction.disconnect'}));}catch{}
        // Let the SCTP detach packet flush (or let the server close the DataChannel) before closing the old peer.
        await new Promise(resolve=>{
          let done=false,timer=null;
          const finish=()=>{if(done)return;done=true;if(timer)this.unschedule(timer);resolve();};
          const prevClose=oldChannel.onclose;
          oldChannel.onclose=()=>{try{prevClose?.();}catch{}finish();};
          timer=this.schedule(finish,200);
        });
      }
      oldChannel?.close?.();oldPeer?.close?.();
      if(!current())return;
      const peer=this.createPeer();this.peer=peer;
      this.attachPeerHandlers(peer,generation,{geminiLive:true});
      this.stream.getAudioTracks().forEach(track=>peer.addTrack(track,this.stream));
      if(typeof peer.addTransceiver==='function'){
        this.videoTransceiver=peer.addTransceiver('video',{direction:'sendonly'});
      }
      const channel=peer.createDataChannel('events');this.channel=channel;
      channel.onmessage=message=>{if(!current())return;try{this.dataEvent(JSON.parse(message.data));}catch{}};
      const offer=await peer.createOffer();if(!current())return;
      await peer.setLocalDescription(offer);if(!current())return;
      await waitForIceGathering(peer,10000);if(!current())return;
      await this.invoke('voice.geminiLive.reconnect',{sessionId:this.sessionId,sdp:peer.localDescription.sdp});
    } catch(error) {
      if(current())await this.stop({error:'Gemini Live could not reconnect: '+realtimeVoiceError(error),remoteClosed:true});
    } finally {
      if(generation===this.generation)this.reconnecting=false;
    }
  }
  async receive(value) {
    if(value.type==='voice.reset'&&this.mode){await this.stop();return;}
    if(value.type!=='voice.realtime.event'||value.sessionId!==this.sessionId||!this.mode)return;
    const event=value.event;
    if(event.type==='timing'){this.liveTiming(event.name,event);return;}
    if(event.type==='trace'){this.trace('native:'+event.name);return;}
    if(event.type==='sdp') {
      const generation=this.generation;
      try{
        await this.peer.setRemoteDescription({type:'answer',sdp:event.sdp});
        if(generation===this.generation){
          this.reconnecting=false;
          if(this.isGeminiLive()&&this.videoTrack&&this.videoTransceiver?.currentDirection==='sendonly'){
            await this.videoTransceiver.sender?.replaceTrack?.(this.videoTrack).catch(()=>{});
          }
          this.state(this.peer.connectionState==='connected'&&this.mode!=='preview'?'listening':'starting',{hint:this.mode==='preview'?'Preparing voice sample. Microphone off.':this.isGeminiLive()?`Connecting ${this.liveDisplayName()} audio & video…`:this.mode==='live'?'Connecting GPT-Live-1.2 audio & video…':'Connecting realtime audio…'});
        }
      }
      catch(error){if(generation===this.generation)this.stop({error:`${this.isGeminiLive()?'Gemini':'ChatGPT'} returned an invalid voice connection. `+error.message,remoteClosed:true});}
    } else if(event.type==='phase') {
      if(typeof event.muted==='boolean')this.muted=event.muted;
      this.state(event.phase||this.phase,{...(event.hint?{hint:event.hint}:{})});
    } else if(event.type==='error')await this.stop({error:event.message,remoteClosed:true});
    else if(event.type==='stopped'||event.type==='closed')await this.stop({remoteClosed:true});
    else if(event.type==='caption'&&!this.canonicalCaption) {if(this.captionRole!==event.role){this.caption='';this.captionRole=event.role;}this.caption=(this.caption+String(event.text||'')).slice(-3000);this.state(this.phase);}
    else if(event.type==='transcript') {this.canonicalCaption=true;this.caption=event.text||'';this.state(this.phase);}
  }
  trace(name) {if(this.mode!=='preview'||!this.previewTrace)return;name=String(name).slice(0,120);if(this.previewTrace.at(-1)!==name&&this.previewTrace.length<80)this.previewTrace.push(name);if(!this.previewEvents.includes(name)&&this.previewEvents.length<15&&!name.startsWith('rtp:'))this.previewEvents.push(name);}
  liveTiming(name,fields={}) {if(this.mode!=='realtime'||!this.liveTrace||this.liveTrace.length>=120)return;const value=voiceTimingEvent({...fields,name,atMs:boundedVoiceMs(this.now()-this.liveStartedAt)});if(value)this.liveTrace.push(value);}
  async inboundAudio() {const generation=this.generation;let stats;try{stats=await boundedStats(this.peer?.getStats?.());}catch{/* Diagnostics are best effort. */}const value=audioStats(stats);if(generation===this.generation)this.trace(audioTrace(value));return value;}
  async inboundEnergy() {return (await this.inboundAudio()).energy;}
  async monitorPreview(generation) {
    if(generation!==this.generation||this.mode!=='preview')return;
    const {energy}=await this.inboundAudio();if(generation!==this.generation)return;
    if(energy>PREVIEW_AUDIO_ENERGY_MIN){
      if(energy-this.lastMeasuredEnergy>1e-8){this.lastAudioAt=this.now();this.lastMeasuredEnergy=energy;}
      if(!this.hasPreviewAudio){this.hasPreviewAudio=true;this.state('playing',{hint:'Playing voice preview. Microphone off.'});}
      if(this.now()-this.lastAudioAt>=2000){await this.finishPreview();return;}
    }
    this.monitorTimer=this.schedule(()=>this.monitorPreview(generation),500);
  }
  previewSummary() {return 'Events received: '+(this.previewEvents?.length?this.previewEvents.join(', '):'none')+'.';}
  /** Report what reached this PC so silence can be told apart from a wrong Windows output device. */
  async finishPreview({timeout=false}={}) {
    const generation=this.generation,{bytes,energy,known}=await this.inboundAudio();
    if(generation!==this.generation)return;
    if(energy>PREVIEW_AUDIO_ENERGY_MIN&&this.playbackStarted)await this.stop({hint:'Voice sample finished.'});
    else if(energy>PREVIEW_AUDIO_ENERGY_MIN)await this.stop({error:'Exomina received sample audio, but local playback did not start.'});
    else if(bytes>0)await this.stop({error:'ChatGPT sent only silence for this sample. Try again or choose another voice.'});
    else await this.stop({error:(timeout?'The voice preview timed out without audio. ':known?'No audio reached Exomina from ChatGPT. ':'The preview ended without verified audio. ')+this.previewSummary()});
  }
  dataEvent(event) {
    if(this.mode==='preview'&&typeof event.type==='string')this.trace(event.type.slice(0,60));
    if(event.type==='error'){if(event.error?.code==='response_cancel_not_active')return;this.stop({error:String(event.error?.message||'ChatGPT realtime voice failed.'),remoteClosed:true});return;}
    if(this.mode==='preview') {
      if(['output_audio_buffer.started','response.audio.delta','response.output_audio.delta','session.output_audio.delta'].includes(event.type)){this.hasPreviewAudio=true;this.state('playing',{hint:'Playing voice preview. Microphone off.'});}
      else if(['output_audio_buffer.stopped','output_audio_buffer.cleared'].includes(event.type)&&this.hasPreviewAudio)this.finishPreview();
      else if(event.type==='response.done'&&['failed','cancelled','incomplete'].includes(event.response?.status))this.stop({error:event.response?.status_details?.error?.message||'The voice sample could not be completed. Try again.'});
      else if(event.type==='response.done'&&!this.hasPreviewAudio) {
        // v3 may stream audio without buffer events, so check the WebRTC track before calling it silent.
        const generation=this.generation;
        this.inboundEnergy().then(energy=>{
          if(generation!==this.generation||this.hasPreviewAudio)return;
          if(energy>PREVIEW_AUDIO_ENERGY_MIN){this.hasPreviewAudio=true;this.unschedule(this.finishTimer);this.finishTimer=this.schedule(()=>{if(generation===this.generation)this.finishPreview();},10000);}
          else this.stop({error:'ChatGPT finished the sample without sending audio. '+this.previewSummary()});
        });
      }
      return;
    }
    if(this.mode==='gemini-live') {
      const eventType=event.event_type||event.type;
      if(eventType==='error'){
        this.stop({error:String(event.error?.message||`${this.liveDisplayName()} failed.`),remoteClosed:true});
        return;
      }
      if(eventType==='interaction.connected') {
        this.unschedule(this.timer);this.timer=null;
        this.liveReady=true;
        this.videoSupported=true;
        if(this.videoTrack&&this.videoTransceiver?.currentDirection==='sendonly'){
          void this.videoTransceiver.sender?.replaceTrack?.(this.videoTrack).catch(()=>{});
        }else if(this.videoStream&&!this.videoFrameTimer){
          this.startGeminiVideoFrames(this.videoStream,this.videoSource==='screen'?{maxWidth:1024,maxHeight:576}:{maxWidth:640,maxHeight:360});
        }
        this.state('listening',{hint:`${this.liveDisplayName()} connected · microphone on. Share screen or camera anytime.`});
        return;
      }
      if(eventType==='interaction.completed'||eventType==='interaction.cancelled') {
        if(this.liveCloseResolve){const done=this.liveCloseResolve;this.liveCloseResolve=null;done();}
        else void this.stop({hint:`${this.liveDisplayName()} session ended.`,remoteClosed:true});
        return;
      }
      if(eventType==='interaction.requires_reconnection') {
        void this.reconnectGeminiLive();
        return;
      }
      if(eventType==='interaction.status_update') {
        if(event.status==='idle'){
          this.state('listening',{hint:this.videoSource?`Listening · sharing ${this.videoLabel}.`:`${this.liveDisplayName()} · microphone on.`});
        }else if(event.status==='failed'){
          this.stop({error:String(event.error?.message||`${this.liveDisplayName()} session failed.`),remoteClosed:true});
        }else if(event.status==='completed'||event.status==='cancelled'){
          if(this.liveCloseResolve){const done=this.liveCloseResolve;this.liveCloseResolve=null;done();}
          else void this.stop({hint:`${this.liveDisplayName()} session ended.`,remoteClosed:true});
        }
        return;
      }
      if(eventType==='output.interrupted') {
        this.state('listening',{hint:this.videoSource?`Listening · sharing ${this.videoLabel}.`:`${this.liveDisplayName()} · microphone on.`});
        return;
      }
      if(eventType==='output.transcript.start') {
        const id=typeof event.transcript_id==='string'?event.transcript_id:'';
        const role=event.source==='user'?'user':'assistant';
        if(id)this.geminiTranscripts.set(id,{role,text:''});
        const transcript=sanitizeRealtimeTranscriptEvent(event);
        if(transcript&&this.sessionId){
          const generation=this.generation;
          this.invoke('voice.geminiLive.transcript',{sessionId:this.sessionId,event:transcript}).catch(error=>{
            if(generation===this.generation)this.stop({error:'The voice transcript could not be saved. '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,''),remoteClosed:true});
          });
        }
        return;
      }
      if(eventType==='output.transcript.delta') {
        const id=typeof event.transcript_id==='string'?event.transcript_id:'';
        const tracked=id?this.geminiTranscripts.get(id):null;
        const role=tracked?.role||(event.source==='user'?'user':'assistant');
        if(event.transcription_type==='interim') {
          if(typeof event.text==='string'&&event.text.trim()){
            this.caption=event.text.slice(-3000);
            this.state(role==='assistant'?'speaking':'listening');
          }
          return;
        }
        const transcript=sanitizeRealtimeTranscriptEvent(event);
        if(transcript&&this.sessionId){
          if(tracked&&typeof event.text==='string')tracked.text=(tracked.text+event.text).slice(-3000);
          const generation=this.generation;
          this.invoke('voice.geminiLive.transcript',{sessionId:this.sessionId,event:transcript}).catch(error=>{
            if(generation===this.generation)this.stop({error:'The voice transcript could not be saved. '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,''),remoteClosed:true});
          });
          if(tracked?.text)this.caption=tracked.text;
          if(role==='assistant')this.state('speaking',{hint:this.videoSource?`${this.liveDisplayName()} speaking · sharing ${this.videoLabel}.`:`${this.liveDisplayName()} speaking. You can interrupt.`});
          else this.state('listening',{hint:this.videoSource?`Listening · sharing ${this.videoLabel}.`:'Listening · microphone on.'});
        }
        return;
      }
      if(eventType==='output.transcript.stop') {
        const id=typeof event.transcript_id==='string'?event.transcript_id:'';
        if(id)this.geminiTranscripts.delete(id);
        const transcript=sanitizeRealtimeTranscriptEvent(event);
        if(transcript&&this.sessionId){
          const generation=this.generation;
          this.invoke('voice.geminiLive.transcript',{sessionId:this.sessionId,event:transcript}).catch(error=>{
            if(generation===this.generation)this.stop({error:'The voice transcript could not be saved. '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,''),remoteClosed:true});
          });
        }
        return;
      }
      // Safely ignore step.*, usage_update, and other non-model informational events per Live Interactions docs.
      return;
    }
    if(this.mode==='live') {
      if(event.type==='session.started') {
        this.unschedule(this.timer);this.timer=null;
        this.liveReady=true;
        if(event.session?.id)this.liveSessionId=event.session.id;
        this.videoSupported=this.videoTransceiver?.currentDirection==='sendonly';
        this.state('listening',{hint:this.videoSupported?'GPT-Live-1.2 connected · microphone on. Share screen or camera anytime.':'GPT-Live-1.2 connected · microphone on (video unavailable on this connection).'});
        return;
      }
      if(event.type==='session.closed') {
        if(this.liveCloseResolve){const done=this.liveCloseResolve;this.liveCloseResolve=null;done();}
        else void this.stop({hint:'GPT-Live-1.2 session ended.',remoteClosed:true});
        return;
      }
      const transcript=sanitizeRealtimeTranscriptEvent(event);
      if(transcript&&this.sessionId) {
        const generation=this.generation;
        const role=transcript.role;
        this.invoke('voice.live.transcript',{sessionId:this.sessionId,event:transcript}).catch(error=>{
          if(generation===this.generation)this.stop({error:'The voice transcript could not be saved. '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,''),remoteClosed:true});
        });
        if(role&&!transcript.done) {
          this.unschedule(this.liveFlushTimers[role]);
          this.liveFlushTimers[role]=this.schedule(()=>{
            delete this.liveFlushTimers[role];
            if(generation===this.generation&&this.sessionId&&this.mode==='live') {
              void this.invoke('voice.live.transcript',{sessionId:this.sessionId,event:{type:'transcript',role,text:'',done:true}}).catch(()=>{});
            }
          },1800);
        }
        if(role==='assistant')this.state('speaking',{hint:this.videoSource?`GPT-Live-1.2 speaking · sharing ${this.videoLabel}.`:'GPT-Live-1.2 speaking. You can interrupt.'});
        else if(role==='user')this.state('listening',{hint:this.videoSource?`Listening · sharing ${this.videoLabel}.`:'Listening · microphone on.'});
      }
      return;
    }
    const transcript=sanitizeRealtimeTranscriptEvent(event);
    if(transcript&&this.sessionId) {
      const generation=this.generation;
      this.invoke('voice.realtime.transcript',{sessionId:this.sessionId,event:transcript}).catch(error=>{
        if(generation===this.generation)this.stop({error:'The voice transcript could not be saved. '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,'')});
      });
    }
    if(event.type==='input_audio_buffer.speech_started') {if(this.phase==='speaking'&&this.channel?.readyState==='open')this.channel.send(JSON.stringify({type:'output_audio_buffer.clear'}));this.pendingResponseAt=null;this.liveTiming('speech-started');this.caption='';this.state('listening',{hint:'Listening · microphone on.'});}
    else if(event.type==='input_audio_buffer.speech_stopped') {if(this.pendingResponseAt===null){this.pendingResponseAt=this.now();this.liveTiming('speech-stopped');}this.state('waiting',{hint:'Preparing a reply. Microphone on; you can interrupt.'});}
    else if(['output_audio_buffer.started','response.audio.delta','response.output_audio.delta','session.output_audio.delta'].includes(event.type)){
      if(this.pendingResponseAt!==null){this.liveTiming('response-output',{responseDelayMs:this.now()-this.pendingResponseAt});this.pendingResponseAt=null;}
      this.state('speaking',{hint:'ChatGPT is speaking. You can interrupt.'});
    }
    else if(['output_audio_buffer.stopped','output_audio_buffer.cleared'].includes(event.type)){
      this.liveTiming('output-stopped');
      // An interrupted reply can acknowledge its clear after the next utterance ends.
      if(this.pendingResponseAt===null)this.state('listening',{hint:'Realtime voice · microphone on. You can interrupt.'});
    }
  }
  sendLiveContext(thinkingText,instructionText) {
    if(this.mode!=='live'||this.channel?.readyState!=='open')return;
    if(thinkingText)this.channel.send(JSON.stringify({type:'session.thinking.append',event_id:randomEventId(),delegation_id:null,content:thinkingText}));
    if(instructionText)this.channel.send(JSON.stringify({type:'session.instructions.append',event_id:randomEventId(),delegation_id:null,content:instructionText}));
  }
  async listVideoSources() {
    if(!this.isLiveMode()||!this.sessionId)return [];
    const result=await this.invoke(`${this.livePrefix()}.sources`,{sessionId:this.sessionId});
    return Array.isArray(result?.sources)?result.sources:[];
  }
  async stopVideo({silent=false}={}) {
    if(!this.isLiveMode())return;
    const hadVideo=Boolean(this.videoTrack||this.videoSource);
    const transceiver=this.videoTransceiver;
    this.releaseVideoTrack();
    try{await transceiver?.sender?.replaceTrack?.(null);}catch{/* Peer may already be closing. */}
    if(this.sessionId)await this.invoke(`${this.livePrefix()}.video`,{sessionId:this.sessionId,enabled:false}).catch(()=>{});
    if(hadVideo&&!silent){
      if(this.mode==='live')this.sendLiveContext('The caller stopped sharing video. The last view may be out of date.','Video sharing is off. Treat earlier images as history. If asked what is visible now, say you have no live view. Do not announce this change.');
      this.state(this.phase,{hint:'Video sharing stopped. Microphone still on.'});
    } else {
      this.state(this.phase);
    }
  }
  async toggleCamera() {
    if(!this.isLiveMode()||!this.liveReady||(!this.videoTransceiver&&!this.isGeminiLive()))return;
    if(this.videoSource==='camera'){await this.stopVideo();return;}
    const generation=this.generation,transceiver=this.videoTransceiver,gemini=this.isGeminiLive();
    await this.stopVideo({silent:true});
    if(generation!==this.generation)return;
    try {
      await this.invoke(`${this.livePrefix()}.video`,{sessionId:this.sessionId,mode:'camera',enabled:true});
      const stream=await this.getMedia({video:gemini?{width:{ideal:640},height:{ideal:360},frameRate:{ideal:1,max:5}}:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:10,max:15}},audio:false});
      const [track]=stream.getVideoTracks();
      if(!track){stream.getTracks().forEach(t=>t.stop());throw Error('No camera video track was available.');}
      if(generation!==this.generation||transceiver!==this.videoTransceiver){track.stop();return;}
      this.videoStream=stream;this.videoTrack=track;this.videoSource='camera';this.videoLabel='Camera';
      if(transceiver?.currentDirection==='sendonly'&&transceiver?.sender?.replaceTrack){
        await transceiver.sender.replaceTrack(track);
      }else if(gemini){
        this.startGeminiVideoFrames(stream,{maxWidth:640,maxHeight:360});
      }
      if(generation!==this.generation||transceiver!==this.videoTransceiver){await this.stopVideo({silent:true});return;}
      track.addEventListener?.('ended',()=>{if(this.videoTrack===track)void this.stopVideo();});
      if(!gemini)this.sendLiveContext('The caller is sharing their camera.','Camera sharing is active. Use new frames to describe what is visible. Do not announce this change.');
      this.state(this.phase,{hint:`Sharing camera with ${this.liveDisplayName()}.`});
    } catch(error) {
      await this.stopVideo({silent:true});
      if(generation===this.generation)this.state(this.phase,{hint:'Could not share camera: '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,'')});
    }
  }
  async shareScreen(sourceId,label='Screen') {
    if(!this.isLiveMode()||!this.liveReady||(!this.videoTransceiver&&!this.isGeminiLive())||!sourceId)return;
    const generation=this.generation,transceiver=this.videoTransceiver,gemini=this.isGeminiLive();
    await this.stopVideo({silent:true});
    if(generation!==this.generation)return;
    try {
      const armed=await this.invoke(`${this.livePrefix()}.video`,{sessionId:this.sessionId,mode:'screen',sourceId});
      const stream=await this.getDisplayMedia({video:gemini?{width:{max:1280},height:{max:720},frameRate:{ideal:1,max:5}}:{width:{max:1280},height:{max:720},frameRate:{ideal:5,max:10}},audio:false});
      const [track]=stream.getVideoTracks();
      if(!track){stream.getTracks().forEach(t=>t.stop());throw Error('No screen video track was returned.');}
      if(generation!==this.generation||transceiver!==this.videoTransceiver){track.stop();return;}
      this.videoStream=stream;this.videoTrack=track;this.videoSource='screen';this.videoLabel=armed?.name||label||'Screen';
      if(transceiver?.currentDirection==='sendonly'&&transceiver?.sender?.replaceTrack){
        await transceiver.sender.replaceTrack(track);
      }else if(gemini){
        this.startGeminiVideoFrames(stream,{maxWidth:1024,maxHeight:576});
      }
      if(generation!==this.generation||transceiver!==this.videoTransceiver){await this.stopVideo({silent:true});return;}
      track.addEventListener?.('ended',()=>{if(this.videoTrack===track)void this.stopVideo();});
      if(!gemini)this.sendLiveContext(`The caller is sharing their screen (${this.videoLabel}).`,'Screen sharing is active. Use new frames to describe what is visible on screen. Do not announce this change.');
      this.state(this.phase,{hint:`Sharing ${this.videoLabel} with ${this.liveDisplayName()}.`});
    } catch(error) {
      await this.stopVideo({silent:true});
      if(generation===this.generation)this.state(this.phase,{hint:'Could not share screen: '+String(error?.message||error).replace(/^Error invoking remote method '[^']+': Error: /,'')});
    }
  }
  toggleMute() {
    if(this.isAntigravityVoice()) {
      if(!this.sessionId)return;
      this.muted=!this.muted;
      this.state(this.phase,{hint:this.muted?'Microphone muted.':'Gemini voice (subscription) · microphone on.'});
      void this.invoke('voice.antigravityVoice.mute',{sessionId:this.sessionId,muted:this.muted}).catch(()=>{});
      return;
    }
    if(!this.mode||!this.stream)return;this.muted=!this.muted;this.liveTiming(this.muted?'microphone-muted':'microphone-unmuted');this.stream.getAudioTracks().forEach(track=>{track.enabled=!this.muted;});if(this.mode==='live'&&this.channel?.readyState==='open')this.channel.send(JSON.stringify({type:this.muted?'session.input_audio.mute':'session.input_audio.unmute',event_id:randomEventId()}));this.state(this.phase,{hint:this.muted?'Microphone muted.':'Microphone on. You can interrupt.'});
  }
  interrupt() {if(!this.channel||this.channel.readyState!=='open'||this.isLiveMode())return;this.channel.send(JSON.stringify({type:'response.cancel'}));this.channel.send(JSON.stringify({type:'output_audio_buffer.clear'}));this.pendingResponseAt=null;this.liveTiming('interrupted');this.caption='';this.state('listening',{hint:'Reply interrupted. Microphone on.'});}
  // Text-model selection is independent of this fixed ChatGPT audio connection.
  scopeChanged(conversationId,page,_provider) {if(this.mode&&(this.mode==='preview'?(page!==this.scopePage||(conversationId||'')!==this.scope):(page!=='chat'||(conversationId||'')!==this.scope)))this.stop();}
}
