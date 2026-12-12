// The last hour of visible work, for themes that draw it. Rows come from the
// open chat, the R&D work stream and, when the caller passes them, other chats
// replying at the same time; a temporary chat contributes nothing.
// Rows that leave the live snapshots are kept until they are an hour old.
import {useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {helioDay} from './heliograph.js';
import {nightshiftState} from './nightshift-state.js';
import {workSnapshot,workStreamRows} from '../desktop/work-stream.mjs';
import {subscribeResearchStatus, subscribeWorkStream} from './work-stream-subscription.js';
import {watchedChats} from './scene-feed.js';

const HOUR=3600000,DAY_KEY='exomina.heliograph.day';
export const workStamp=row=>Date.parse(row?.at);
const loadDay=()=>{try{const value=JSON.parse(localStorage.getItem(DAY_KEY));return value&&typeof value==='object'?value:null;}catch{return null;}};

export function useWorkHour({working,waiting,message,privateChat,selectedId,selectedTitle='',others,includeThinking=false}){
  const kept=useRef(new Map()),seen=useRef(new Set()),day=useRef(undefined),floor=useRef(0),watch=useRef(new Map());
  const [runtime,setRuntime]=useState({}),[offline,setOffline]=useState(false),[background,setBackground]=useState(null),[side,setSide]=useState({}),[,setTick]=useState(0);
  const redraw=useRef(()=>setTick(value=>value+1)).current;
  if(day.current===undefined){day.current=loadDay();floor.current=Number(day.current?.last)||0;}
  useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden)redraw();},30000);return()=>clearInterval(timer);},[]);
  useEffect(() => {
    if (privateChat) {
      setRuntime({});
      return;
    }
    return subscribeResearchStatus({
      invoke: api.invoke,
      onEvent: api.onEvent,
      publish: next => {
        setRuntime(next);
        setOffline(false);
      },
      unavailable: () => {
        setRuntime({});
        setOffline(true);
      },
    });
  }, [privateChat]);
  const state=nightshiftState({runtime,working:working||(!privateChat&&!!others?.some(chat=>chat?.id&&chat.id!==selectedId)),waiting,message,privateChat}),program=state.program;
  const researchId=!privateChat?program?.conversationId:null;
  useEffect(()=>{
    setBackground(null);if(!researchId||researchId===selectedId)return;
    return subscribeWorkStream({id:researchId,invoke:api.invoke,onEvent:api.onEvent,publish:setBackground,unavailable:()=>setBackground(null),includeThinking});
  },[researchId,selectedId,includeThinking]);

  // Other running chats (never private ones; the caller filters them and the desktop returns nothing for them).
  const now=Date.now();
  if(others&&!privateChat)watch.current=watchedChats(watch.current,others,now,{exclude:[selectedId,researchId]});
  else watch.current=new Map();
  const watchedKey=[...watch.current.keys()].join('|');
  useEffect(()=>{
    if(!watchedKey)return;
    const ids=watchedKey.split('|'),stops=ids.map(id=>subscribeWorkStream({id,invoke:api.invoke,onEvent:api.onEvent,publish:value=>setSide(prev=>({...prev,[id]:value})),unavailable:()=>{},includeThinking}));
    setSide(prev=>Object.fromEntries(Object.entries(prev).filter(([id])=>ids.includes(id))));
    return()=>stops.forEach(stop=>stop());
  },[watchedKey,includeThinking]);
  // Re-evaluate when the next finished chat's settle window closes.
  const nextSettle=Math.min(...[...watch.current.values()].map(chat=>chat.until));
  useEffect(()=>{if(!Number.isFinite(nextSettle))return;const timer=setTimeout(redraw,Math.max(0,nextSettle-Date.now())+50);return()=>clearTimeout(timer);},[nextSettle]);

  const fresh=[];
  if(!privateChat){
    const research=selectedId&&selectedId===researchId;
    const sources=[{id:selectedId||'conversation',label:research?'R&D':'This chat',title:research?'Research':selectedTitle||'This chat',snapshot:workSnapshot({id:selectedId,messages:message?[message]:[]},{running:working,includeThinking})}];
    if(researchId&&researchId!==selectedId&&background?.id===researchId)sources.push({id:researchId,label:'R&D',title:'Research',snapshot:background});
    for(const [id,chat] of watch.current){const snapshot=side[id],title=chat.title||snapshot?.title||'Another chat';if(snapshot?.id===id)sources.push({id,label:title,title,snapshot});}
    fresh.push(...workStreamRows(sources,{limit:includeThinking?120:60}));
  }
  const current=new Set(fresh.map(row=>row.id));
  for(const [id,row] of kept.current){if(!current.has(id)&&row.live)kept.current.set(id,{...row,live:false});if(!(now-workStamp(row)<HOUR))kept.current.delete(id);}
  for(const row of fresh)if(now-workStamp(row)<HOUR)kept.current.set(row.id,row);
  const rows=[...kept.current.values()].sort((a,b)=>workStamp(a)-workStamp(b));
  // Today's 24 hours as counts only, shared by every theme that shows the day.
  useEffect(()=>{
    if(seen.current.size>4000){seen.current.clear();floor.current=Number(day.current?.last)||0;}
    const next=helioDay(day.current,rows,Date.now(),seen.current,floor.current);
    if(next!==day.current){day.current=next;try{localStorage.setItem(DAY_KEY,JSON.stringify(next));}catch{/* The day simply starts empty next time. */}}
  });
  // Every task running now, for views that show them side by side.
  const tasks=[];
  if(!privateChat){
    const research=selectedId&&selectedId===researchId;
    if(working)tasks.push({id:selectedId||'conversation',title:research?'Research':selectedTitle||'This chat',kind:research?'research':'chat',current:true,startedAt:message?.role==='assistant'?message.startedAt||null:null});
    if(program?.status==='running'&&researchId&&researchId!==selectedId)tasks.push({id:researchId,title:'Research',kind:'research'});
    for(const [id,chat] of watch.current)if(chat.until===Infinity)tasks.push({id,title:chat.title||side[id]?.title||'Another chat',kind:'chat',startedAt:chat.startedAt||null});
  }
  return {state,program,rows,tasks,day:day.current,offline,now,redraw};
}
