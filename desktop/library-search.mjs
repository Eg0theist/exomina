import {searchChatsCooperatively} from './library-search-scan.mjs';
import {SearchReadSet} from './search-read-set.mjs';
import {conversationSummary} from './library-view.mjs';
import {setImmediate as nextTurn} from 'node:timers/promises';

const empty=extra=>({results:[],truncated:false,...extra});
const requestId=value=>{
  if(typeof value!=='string'||!value||value.length>100)throw Error('Choose a valid search request.');
  return value;
};

/** One active request per actual caller, with no persisted index or retries.
 * Store reads must be ordinary single-threaded, side-effect-free data reads.
 * A successful result is consistent at the final synchronous read-set barrier.
 * The barrier checks visited properties without regex rescans. Engine string
 * comparisons and large structures can still block; no hard pause bound is
 * promised. Do not replace it with a yielding validation pass.
 */
export class LibrarySearch {
  constructor({getConversations,scheduling={}}){this.getConversations=getConversations;this.scheduling=scheduling;this.active=new Map();}
  invoke(caller,method,payload){
    if(method==='conversations.search')return this.search(caller,payload);
    if(method==='conversations.search.cancel')return this.cancel(caller,payload);
    throw Error('Unknown library search action.');
  }
  cancel(caller,{requestId:id}={}){
    const entry=this.active.get(caller);
    if(entry&&entry.id===id){entry.controller.abort();this.active.delete(caller);return {cancelled:true};}
    return {cancelled:false};
  }
  async search(caller,payload={}){
    if(!caller||caller.isDestroyed?.())throw Error('Search requires an active app window.');
    const id=requestId(payload.requestId),query=String(payload.query||'');
    this.active.get(caller)?.controller.abort();
    const entry={id,controller:new AbortController()},signal=entry.controller.signal;
    this.active.set(caller,entry);
    const stop=()=>entry.controller.abort();
    const invalidated=Symbol('invalidated search');
    const navigate=(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace)stop();};
    caller.on?.('destroyed',stop);caller.on?.('render-process-gone',stop);caller.on?.('did-start-navigation',navigate);
    try{
      const original=this.getConversations(),reads=new SearchReadSet({onChange:()=>{throw invalidated;}});
      const yieldTurn=async()=>{
        await (this.scheduling.yieldTurn||nextTurn)();
        signal.throwIfAborted();
        if(this.getConversations()!==original)throw invalidated;
      };
      const hits=await searchChatsCooperatively(reads.view(original),{query,scope:'all',limit:100,savedOnly:true},{...this.scheduling,signal,yieldTurn});
      if(signal.aborted||this.active.get(caller)!==entry)return empty({cancelled:true});
      // No callbacks or awaits between validation and producing the return value.
      if(this.getConversations()!==original||!reads.validate())return empty({invalidated:true});
      return {results:hits.map(hit=>({...hit,chat:conversationSummary(reads.original(hit.chat))})),truncated:hits.truncated};
    }catch(error){
      if(signal.aborted)return empty({cancelled:true});
      if(error===invalidated)return empty({invalidated:true});
      throw error;
    }finally{
      caller.removeListener?.('destroyed',stop);caller.removeListener?.('render-process-gone',stop);caller.removeListener?.('did-start-navigation',navigate);
      if(this.active.get(caller)===entry)this.active.delete(caller);
    }
  }
}
