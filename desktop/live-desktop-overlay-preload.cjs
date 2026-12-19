const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('liveOverlay', {
  onUpdate(callback) {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('live-desktop-overlay:state', handler);
    return () => ipcRenderer.removeListener('live-desktop-overlay:state', handler);
  },
  setInteractive(interactive) {
    ipcRenderer.send('live-desktop-overlay:interactive', Boolean(interactive));
  },
  sendControl(action) {
    if (action === 'pause' || action === 'resume' || action === 'stop') {
      ipcRenderer.send('live-desktop-overlay:control', action);
    }
  },
});
