'use strict';
// Bundled into dist/preload.js (sandboxed preloads can't require files).
require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('greenRoom', {
  getConfig: () => ipcRenderer.invoke('green-room:config'),
  saveKey: (key) => ipcRenderer.invoke('green-room:save-key', key),
  saveRecording: (bytes) => ipcRenderer.invoke('green-room:save-recording', bytes),
});
