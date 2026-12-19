import {VOICE_PREVIEW_CLIPS,VOICE_CLEAR_PREVIEW_CLIPS} from './voice-preview-clips.js';

const VALID_VOICE_ID=/^[a-z0-9_-]{1,40}$/;
const RESERVED_VOICE_IDS=new Set(['__proto__','constructor','prototype']);
const cleanError=error=>String(error?.message||error||'The voice preview recording could not be loaded.').replace(/^Error invoking remote method '[^']+': Error: /,'');

/** Immediate local playback when bundled, with safe host-fetched blob playback for official ChatGPT previews. */
export class VoicePreviewSession {
  constructor({invoke,current,update,clips=VOICE_PREVIEW_CLIPS,clearClips=VOICE_CLEAR_PREVIEW_CLIPS,createAudio=()=>new Audio(),createObjectURL=blob=>URL.createObjectURL(blob),revokeObjectURL=url=>URL.revokeObjectURL(url),schedule=(fn,ms)=>setTimeout(fn,ms),unschedule=id=>clearTimeout(id)}){
    Object.assign(this,{invoke,current,update,clips,clearClips,createAudio,createObjectURL,revokeObjectURL,schedule,unschedule});this.generation=0;this.mode='';this.audio=null;this.objectUrl='';
  }
  state(phase,{error='',hint=''}={}){this.phase=phase;this.update({mode:this.mode,voiceId:this.voice||'',phase,error,hint});}
  releaseObjectUrl(){
    const url=this.objectUrl;this.objectUrl='';
    if(url){try{this.revokeObjectURL(url);}catch{}}
  }
  async stop({error='',hint='Voice stopped.'}={}){
    this.generation++;this.mode='';this.unschedule(this.timer);this.timer=null;
    const audio=this.audio;this.audio=null;
    if(audio){audio.onended=null;audio.onerror=null;audio.onplaying=null;audio.pause();audio.removeAttribute?.('src');audio.src='';audio.load?.();audio.remove?.();}
    this.releaseObjectUrl();
    this.state(error?'error':'idle',{error,hint});
  }
  async start({previewVoice,remotePreview=false}={}){
    const stopped=this.stop(),generation=this.generation;await stopped;if(generation!==this.generation)return;
    const voice=previewVoice||'cove';
    const hasLocal=Object.hasOwn(this.clips,voice);
    const canRemote=!hasLocal&&remotePreview===true&&typeof this.invoke==='function'&&VALID_VOICE_ID.test(voice)&&!RESERVED_VOICE_IDS.has(voice);
    if(!hasLocal&&!canRemote){this.state('error',{error:'No preview recording is available for this voice.'});return;}
    this.voice=voice;this.mode='preview';this.scope=this.current().conversationId||'';this.scopePage=this.current().page;
    const clear=hasLocal&&this.current().settings?.previewTone!=='original'&&Object.hasOwn(this.clearClips,voice);
    this.state('starting',{hint:canRemote?'Loading official ChatGPT voice preview. Microphone off.':'Starting voice preview. Microphone off.'});
    const current=()=>generation===this.generation;
    let src='';
    if(hasLocal){
      src=clear?this.clearClips[voice]:this.clips[voice];
    }else{
      try {
        const loaded=await this.invoke('voice.realtime.preview.audio',{voice});
        if(!current())return;
        const bytes=loaded?.bytes;
        const mimeType=typeof loaded?.mimeType==='string'&&loaded.mimeType.startsWith('audio/')?loaded.mimeType:'audio/mpeg';
        if(!bytes||!(bytes instanceof Uint8Array||bytes instanceof ArrayBuffer||ArrayBuffer.isView(bytes))||bytes.byteLength===0){
          await this.stop({error:'No preview recording is available for this voice.'});return;
        }
        const url=this.createObjectURL(new Blob([bytes],{type:mimeType}));
        if(!current()){try{this.revokeObjectURL(url);}catch{}return;}
        this.objectUrl=url;
        src=url;
      }catch(failure){
        if(current())await this.stop({error:cleanError(failure)});
        return;
      }
    }
    try {
      const audio=this.createAudio();this.audio=audio;audio.preload='auto';audio.src=src;
      const playing=()=>{if(!current())return;this.unschedule(this.timer);this.state('playing',{hint:canRemote?'Playing official ChatGPT preview. Microphone off.':'Playing voice preview. Microphone off.'});this.timer=this.schedule(()=>{if(current())this.stop({error:'The voice preview did not finish. Try again.'});},30000);};
      audio.onplaying=playing;
      audio.onended=()=>{if(current())this.stop({hint:'Voice sample finished.'});};
      audio.onerror=()=>{if(current())this.stop({error:'The voice preview recording could not be played. Try again.'});};
      this.timer=this.schedule(()=>{if(current())this.stop({error:'The voice preview could not start. Try again.'});},5000);
      await audio.play();if(current())playing();
    }catch{if(current())await this.stop({error:'Voice preview playback was blocked. Start the preview again.'});}
  }
  receive(event){if(event.type==='voice.reset'&&this.mode)return this.stop();}
  scopeChanged(conversationId,page){if(this.mode&&(page!==this.scopePage||(conversationId||'')!==this.scope))return this.stop();}
}
