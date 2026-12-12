// Runs actual DiskSpaceSettings hooks/cleanup and disk dispatch with controlled hooks.
// This is not React rendering, Electron IPC, a native dialog or host maintenance.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source=readFileSync(process.env.EXOMINA_DISK_SETTINGS_SOURCE || new URL('../../src/DiskSpaceSettings.jsx',import.meta.url),'utf8');
const main=readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const start=main.indexOf("  if(method.startsWith('disk.')){"),end=main.indexOf("  if(method.startsWith('security.')){",start);
assert.ok(start>=0&&end>start,'actual main disk dispatch');
const dispatch=main.slice(start,end);
const boundary=source.indexOf('  return <div className="settings-row disk-space-row">');
assert.ok(boundary>0,'actual pre-JSX component');
const markup=source.slice(boundary);
assert.match(markup,/\{result && <p role="status">\{result\}<\/p>\}/,'actual cleanup result is announced as status');
assert.match(markup,/onClick=\{cleanup\}/,'actual cleanup button invokes the handler');
const script=source.slice(0,boundary).replace(/^import .*;\r?\n/gm,'').replace('export default function','function').replace(/export function /g,'function ')+
 '\nreturn {status,usage,archive,pending,error,result,cleanup,measure,reviewArchive};}\nglobalThis.Component=DiskSpaceSettings;';
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
export function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

export async function diskSettingsFixture({guard,invoke}={}){
 const slots=[],effects=[],calls=[],writes=[];
 let cursor=0,view;
 const dispatchContext=vm.createContext({diskGuard:guard});
 vm.runInContext('globalThis.dispatch=async function(method){'+dispatch+"throw Error('Unexpected disk method: '+method);};",dispatchContext);
 const context={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;writes.push(i);}];},
  useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];},
  useEffect(run,deps){const i=cursor++;if(!(i in slots)){slots[i]={deps};effects.push(()=>{slots[i].cleanup=run();});}},
  api:{invoke(method){calls.push(method);return invoke?invoke(method):dispatchContext.dispatch(method);}}
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-DiskSpaceSettings.js'});
 function render(){cursor=0;view=context.Component();while(effects.length)effects.shift()();return view;}
 render();await turn();render();
 return {calls,writes,render,view:()=>view,async cleanup(){const pending=view.cleanup();render();await pending;return render();},
  async measure(){await view.measure();return render();},
  unmount(){for(const slot of slots)slot?.cleanup?.();},statusRole:'status'};
}
