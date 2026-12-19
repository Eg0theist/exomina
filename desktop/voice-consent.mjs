import {AI_VOICE_ACKNOWLEDGMENT,LIVE_API_ACKNOWLEDGMENT,GEMINI_LIVE_ACKNOWLEDGMENT,ANTIGRAVITY_VOICE_ACKNOWLEDGMENT,normalizeVoice,patchVoice} from './voice-settings.mjs';
import {beginSettingsTransaction} from './runtime-settings-transaction.mjs';

export const AI_VOICE_DISCLOSURE=Object.freeze({
 type:'question',title:'Start AI voice?',message:'Send microphone audio and chat context to ChatGPT?',
 detail:'AI voice sends live microphone audio to OpenAI. It also shares this chat’s recent conversation and instructions, relevant saved or imported memories when enabled, and project instructions. Completed transcripts are kept in this chat; Exomina does not save the audio. OpenAI’s account settings and service limits apply.\n\nThis choice is remembered for this Exomina profile. You can stop voice at any time. The microphone stays off until you agree and ChatGPT voice availability has been checked.',
 buttons:['Not now','Agree and start AI voice'],defaultId:0,cancelId:0,noLink:true,
});

export const LIVE_API_VOICE_DISCLOSURE=Object.freeze({
 type:'question',title:'Start GPT-Live-1.2 API session?',message:'Use your paid OpenAI API key for live audio and optional video?',
 detail:'GPT-Live-1.2 uses your configured OpenAI API key (billed per minute separately from any ChatGPT subscription: about $0.05/min audio-only, $0.07/min while sharing camera or screen video, $0.02/min standby).\n\nLive microphone audio, optional screen/camera frames you explicitly turn on, and this chat’s recent context and instructions go to OpenAI. Completed transcripts are saved in this chat; Exomina does not store raw audio or video. Camera and screen sharing start off until you choose to share.',
 buttons:['Not now','Agree and start GPT-Live-1.2'],defaultId:0,cancelId:0,noLink:true,
});

export const GEMINI_LIVE_VOICE_DISCLOSURE=Object.freeze({
 type:'question',title:'Start Gemini Live session?',message:'Use your Gemini API key for live audio and optional video?',
 detail:'Gemini Live uses your configured Gemini API key (available on Google AI Studio’s Free and Paid tiers; Paid tier bills per second on Duplex 1 or per token on Gemini Live 1, while Free-tier traffic is subject to Google’s free-tier limits and product-improvement terms). Exomina never switches automatically from your Google/Antigravity subscription.\n\nLive microphone audio, optional 1 FPS screen or camera frames you explicitly turn on, and this chat’s recent context and instructions go to Google. Full-duplex audio listens continuously and can capture nearby speech or visuals. Completed transcripts are saved in this chat; Exomina does not store raw audio or video. Camera and screen sharing start off until you choose to share.',
 buttons:['Not now','Agree and start Gemini Live'],defaultId:0,cancelId:0,noLink:true,
});

export const ANTIGRAVITY_VOICE_DISCLOSURE=Object.freeze({
 type:'question',title:'Start Gemini voice (subscription)?',message:'Use your Google/Antigravity subscription for live voice?',
 detail:'Gemini voice uses your signed-in Google subscription through Google’s Antigravity CLI (/voice live). No Gemini API key is required and Google AI credits remain off (useG1Credits: false).\n\nAudio goes directly from your default Windows microphone to Google and plays back through your default speakers. Native CLI file, shell, and URL tools stay strictly blocked during voice calls. Completed turns from the session transcript are saved in this chat; Exomina does not save raw audio. For live camera or screen sharing, use Gemini Live (API) separately.',
 buttons:['Not now','Agree and start Gemini voice'],defaultId:0,cancelId:0,noLink:true,
});

export async function persistAiVoiceAcknowledgment({settings,version,field='aiVoiceAcknowledged',persist,onChange=()=>{}}){
 const voicePatch = {[field]: version};
 const transaction = await beginSettingsTransaction(settings, {voicePatch});
 try {
  settings.voice = patchVoice(settings.voice, voicePatch);
  await persist();
  transaction.commit();
  onChange();
 } catch (error) {
  try {
   await transaction.rollback({persist, onRestore: onChange});
  } catch (rollback) {
   const message = 'Restoring the previous voice acknowledgment also failed:';
   throw Error(`${error.message} ${message} ${rollback.message}`, {cause: error});
  }
  throw error;
 }
}

/** Reject a context prepared across a chat, permission or sharing change. */
export function voiceContextGuard({eligible,policy}){
 eligible();const initial=JSON.stringify(policy());
 return()=>{eligible();if(JSON.stringify(policy())!==initial)throw Error('Voice context settings changed. Start voice again to use the current choices.');return true;};
}

/** One explicit, persisted acknowledgment before the host arms microphone access. */
export class AiVoiceConsent {
 constructor({read,save,confirm,field='aiVoiceAcknowledged',version=AI_VOICE_ACKNOWLEDGMENT,disclosure=AI_VOICE_DISCLOSURE}){Object.assign(this,{read,save,confirm,field,version,disclosure});this.generation=0;this.pending=null;}
 cancel(){this.generation++;}
 async ensure({isCurrent=()=>true}={}){
  if(!isCurrent())return false;
  if(this.pending)return false;
  if(normalizeVoice(this.read())[this.field]===this.version)return true;
  const generation=this.generation,live=()=>generation===this.generation&&isCurrent();
  const task=(async()=>{
   if(!await this.confirm(this.disclosure)||!live())return false;
   await this.save(this.version);
   return live();
  })();this.pending=task;
  try{return await task;}finally{if(this.pending===task)this.pending=null;}
 }
}
export {LIVE_API_ACKNOWLEDGMENT,GEMINI_LIVE_ACKNOWLEDGMENT,ANTIGRAVITY_VOICE_ACKNOWLEDGMENT};
