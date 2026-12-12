import {createHash} from 'node:crypto';

export const AUDIO_TIMELINE_LIMITS=Object.freeze({events:100,resultBytes:64*1024});
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
/** Validate before approval, and capture a fresh option value for the whole call. */
export function audioTimelineOptions(timeline,expectedSignalSha256){
 if(timeline===undefined){if(expectedSignalSha256!==undefined)throw Error('expectedSignalSha256 requires timeline.');return null;}
 if(!timeline||typeof timeline!=='object'||Array.isArray(timeline)||Object.keys(timeline).some(key=>!['minQuietSeconds','fromFrame','limit'].includes(key)))throw Error('Supply only minQuietSeconds, fromFrame and limit in timeline.');
 const minQuietSeconds=own(timeline,'minQuietSeconds')?timeline.minQuietSeconds:.25,fromFrame=own(timeline,'fromFrame')?timeline.fromFrame:0,limit=own(timeline,'limit')?timeline.limit:50;
 if(typeof minQuietSeconds!=='number'||!Number.isFinite(minQuietSeconds)||minQuietSeconds<.001||minQuietSeconds>30)throw Error('timeline.minQuietSeconds must be a number from 0.001 to 30.');
 if(!Number.isSafeInteger(fromFrame)||fromFrame<0)throw Error('timeline.fromFrame must be a nonnegative safe integer.');
 if(!Number.isInteger(limit)||limit<1||limit>AUDIO_TIMELINE_LIMITS.events)throw Error('timeline.limit must be an integer from 1 to 100.');
 if(expectedSignalSha256!==undefined&&(typeof expectedSignalSha256!=='string'||!/^[a-f0-9]{64}$/i.test(expectedSignalSha256)))throw Error('expectedSignalSha256 must contain 64 hexadecimal characters.');
 if(fromFrame>0&&expectedSignalSha256===undefined)throw Error('Continuation needs expectedSignalSha256 from the first timeline result.');
 return {minQuietSeconds,fromFrame,limit,expectedSignalSha256:expectedSignalSha256?.toLowerCase()};
}

/** Quiet and full-scale predicates are disjoint: at most one run is active.
 * Retain only a page, count every matching maximal run, and never sort all runs.
 */
export function createAudioTimeline(options,fmt,frames){
 if(options.fromFrame>frames)throw Error('timeline.fromFrame is beyond the audio frame count.');
 const minimumQuietFrames=Math.ceil(options.minQuietSeconds*fmt.sampleRate),events=[];
 // Identity covers interpreted format and EXACT sample bytes consumed by measurement.
 // Container metadata/padding/trailing bytes are deliberately outside this signal identity.
 const hash=createHash('sha256').update('Exomina WAV signal v1\n').update(JSON.stringify([fmt.code,fmt.channels,fmt.sampleRate,fmt.bitsPerSample,frames])+'\n');
 let active=null,start=0,matchingEvents=0,nextFromFrame=null;
 function end(at){
  if(active===null)return;
  if((active!=='quiet'||at-start>=minimumQuietFrames)&&start>=options.fromFrame){
   matchingEvents++;
   if(events.length<options.limit)events.push({kind:active,startFrame:start,endFrame:at,startSeconds:start/fmt.sampleRate,endSeconds:at/fmt.sampleRate});
   else if(nextFromFrame===null)nextFromFrame=start;
  }
 }
 return {
  bytes(buffer){hash.update(buffer);},
  frame(quiet,fullScale,index){const kind=quiet?'quiet':fullScale?'full-scale':null;if(kind!==active){end(index);active=kind;start=index;}},
  finish(){
   end(frames);const signalSha256=hash.digest('hex');
   if(options.expectedSignalSha256!==undefined&&signalSha256!==options.expectedSignalSha256)throw Error('The audio signal differs from expectedSignalSha256; no measurements returned. Start a new inspection.');
   return {signalSha256,identity:'wav-signal-v1: interpreted format/frame count and raw measured sample bytes; excludes RIFF metadata, padding and trailing bytes.',fromFrame:options.fromFrame,minQuietSeconds:options.minQuietSeconds,minimumQuietFrames,limit:options.limit,matchingEvents,returnedEvents:events.length,truncated:nextFromFrame!==null,nextFromFrame,events,coverage:'Whole maximal runs whose startFrame >= fromFrame; endFrame is exclusive. Continue from nextFromFrame with this signalSha256 as expectedSignalSha256 and the same minQuietSeconds; limit may change.',definition:'quiet: every channel abs(sample) <= 0.001 (-60 dBFS); full-scale: any channel reaches an existing format-specific rail. Signal predicates only, not speech, audible clipping or edit recommendations.'};
  }
 };
}
