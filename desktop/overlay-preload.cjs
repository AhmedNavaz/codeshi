const { contextBridge, ipcRenderer } = require('electron');
// The alert panel near the top of the screen (#13) and the status pill (#75, #156) can only show what they're sent,
// open it in Codeshi or dismiss it. The pill can also be pressed and dragged: by how far from where the press began,
// and let go there. The main process checks each message comes from its own window and keeps the pill on a display.
contextBridge.exposeInMainWorld('relayOverlay', Object.freeze({
  onAlert: callback => { ipcRenderer.on('overlay:alert', (_event, alert) => callback(alert)); },
  open: () => ipcRenderer.send('overlay:open'),
  dismiss: () => ipcRenderer.send('overlay:dismiss'),
  press: () => ipcRenderer.send('overlay:press'),
  move: (dx, dy) => ipcRenderer.send('overlay:move', Number(dx), Number(dy)),
  place: (dx, dy) => ipcRenderer.send('overlay:place', Number(dx), Number(dy)),
  release: () => ipcRenderer.send('overlay:release'),
}));
