/** Carry cancellation over IPC without putting an AbortSignal in the payload.
 * Each visit gets a fresh token. Cancellation contains no query or chat text.
 */
export async function requestLibrarySearch(invoke,options={}, {signal}={}){
  if(signal?.aborted)return {results:[],truncated:false,cancelled:true};
  const requestId=crypto.randomUUID();
  let cancelSent=false;
  const cancel=()=>{
    if(cancelSent)return;cancelSent=true;
    // Dispatch after the search send, including a synchronous abort in invoke.
    Promise.resolve().then(()=>invoke('conversations.search.cancel',{requestId})).catch(()=>{});
  };
  signal?.addEventListener('abort',cancel,{once:true});
  try{return await invoke('conversations.search',{...options,requestId});}
  finally{signal?.removeEventListener('abort',cancel);}
}

/** A sidebar search visit owns its debounce, callbacks and cancellation. Plain
 * JavaScript keeps the real lifecycle testable without evaluating JSX source.
 */
export function startLibrarySearchVisit(onSearch,options,onState,{schedule=setTimeout,unschedule=clearTimeout}={}){
  const controller=new AbortController(),captured={...options};let current=true;
  const state=(status,extra={})=>{if(current)onState({status,results:[],truncated:false,...extra});};
  state('searching');
  const timer=schedule(()=>{
    Promise.resolve().then(()=>current?onSearch(captured,{signal:controller.signal}):null).then(result=>{
      if(!current)return;
      if(result?.invalidated){state('failed',{error:'Chats changed during search. Search again for current results.'});return;}
      if(result?.cancelled){state('failed',{error:'Search was interrupted. Search again.'});return;}
      if(!Array.isArray(result?.results))throw Error('Search results could not be read.');
      state('complete',result);
    }).catch(failure=>state('failed',{error:failure?.message||String(failure)}));
  },160);
  return ()=>{if(!current)return;current=false;unschedule(timer);controller.abort();};
}
