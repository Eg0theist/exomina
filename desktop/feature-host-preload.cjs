// Preload for the hidden feature logic host. Only the trusted host page sees
// this; feature frames are opaque-origin sandboxed iframes without it.
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('featureHost',Object.freeze({
  onCommand:callback=>{ipcRenderer.on('feature-host:command',(_event,value)=>callback(value));},
  call:(token,method,args)=>ipcRenderer.invoke('feature-host:call',token,method,args),
  send:(token,message)=>ipcRenderer.send('feature-host:message',token,message)
}));
