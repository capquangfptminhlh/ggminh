'use strict';

const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('lhm', {
  snapshot: () => ipcRenderer.invoke('native:snapshot'),
  saveProfile: profile => ipcRenderer.invoke('native:save-profile', profile),
  startProfile: id => ipcRenderer.invoke('native:start-profile', id),
  stopProfile: id => ipcRenderer.invoke('native:stop-profile', id),
  trashProfile: id => ipcRenderer.invoke('native:trash-profile', id),
  restoreProfile: id => ipcRenderer.invoke('native:restore-profile', id),
  activateLicense: token => ipcRenderer.invoke('native:activate-license', token),
  copyInstallationId: () => ipcRenderer.invoke('native:copy-installation-id')
});
