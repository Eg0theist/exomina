import {toolActivityState,toolActivityTitle} from '../desktop/activity-visibility.mjs';
const clean=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200):'';
/** Derive a bounded display from public renderer state. Never invent work or progress. */
export function nightshiftState({runtime={},working=false,waiting=false,message,privateChat=false}={}){
  const {running, program = null, completed = 0, sources = 0, files = null,
    recent = [], usage = [], snapshotAt = null} = privateChat ? {} : runtime;
  const activity=message?.role==='assistant'?(message.activity||[]).filter(item=>item.kind==='tool'&&!item.hidden).slice(-3).map(item=>({label:clean(toolActivityTitle(item)),status:toolActivityState(item)})):[];
  const mode=waiting?'waiting':working||running?'working':'idle';
  return {mode, program, completed, sources, files, recent, activity, usage, snapshotAt};
}
