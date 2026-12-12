// Trusted host page in the hidden feature window. It creates one sandboxed
// frame per running feature and relays that frame's port to the desktop host,
// which attributes every request to the frame's mount token.
'use strict';
(()=>{
const frames=new Map();
// Oversized messages stop here instead of crossing into Exomina's own processes.
const size=value=>{try{return JSON.stringify(value===undefined?null:value).length;}catch{return Infinity;}};
const errorText=error=>String(error&&error.message||error||'Failed.').replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,2000);
function stop(token){const entry=frames.get(token);if(!entry)return;frames.delete(token);try{entry.port&&entry.port.close();}catch{}entry.frame.remove();}
function connect(token,entry,info){
  const channel=new MessageChannel(),port=channel.port1;
  try{entry.port&&entry.port.close();}catch{}
  entry.port=port;
  port.onmessage=async event=>{
    const m=event.data;if(!m||typeof m!=='object'||frames.get(token)!==entry)return;
    if(m.t==='call'){
      let reply;
      if(size(m.args)>2.2*1024*1024){port.postMessage({t:'reply',id:m.id,ok:false,error:'This request is too large.'});return;}
      try{reply={t:'reply',id:m.id,ok:true,value:await window.featureHost.call(token,String(m.method),m.args)};}
      catch(error){reply={t:'reply',id:m.id,ok:false,error:errorText(error)};}
      if(frames.get(token)===entry&&entry.port===port)port.postMessage(reply);
    }else if(m.t==='done'||m.t==='loaded'){
      if(m.t==='done'&&m.ok&&size(m.value)>256*1024){window.featureHost.send(token,{t:'done',id:typeof m.id==='string'?m.id:undefined,ok:false,error:'The result is larger than 256 KB.'});return;}
      window.featureHost.send(token,{t:m.t,id:typeof m.id==='string'?m.id:undefined,ok:!!m.ok,value:m.value,error:m.error==null?undefined:String(m.error).slice(0,2000)});
    }
  };
  entry.frame.contentWindow.postMessage({t:'exomina-init',info},'*',[channel.port2]);
}
window.featureHost.onCommand(command=>{
  if(!command||typeof command!=='object')return;
  if(command.op==='start'){
    stop(command.token);
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('referrerpolicy','no-referrer');frame.setAttribute('allow','');
    const entry={frame,port:null};frames.set(command.token,entry);
    frame.addEventListener('load',()=>{if(frames.get(command.token)===entry)connect(command.token,entry,command.info);});
    frame.src=command.url;document.body.append(frame);
  }else if(command.op==='stop')stop(command.token);
  else if(command.op==='post'){const entry=frames.get(command.token);if(entry&&entry.port)entry.port.postMessage(command.message);}
});
})();
