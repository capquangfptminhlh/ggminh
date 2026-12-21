'use strict';

const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('lhm', {
  snapshot: () => ipcRenderer.invoke('native:snapshot'),
  inspectProfile: id => ipcRenderer.invoke('native:inspect-profile', id),
  importCamoufox: () => ipcRenderer.invoke('native:import-camoufox'),
  checkProxy: input => ipcRenderer.invoke('native:check-proxy', input),
  runIsolation: () => ipcRenderer.invoke('native:run-isolation'),
  cancelIsolation: () => ipcRenderer.invoke('native:cancel-isolation'),
  isolationStatus: () => ipcRenderer.invoke('native:isolation-status'),
  listProfileBackups: id => ipcRenderer.invoke('native:list-profile-backups', id),
  createProfileBackup: (id, password) => ipcRenderer.invoke('native:create-profile-backup', id, password),
  restoreProfileBackup: (id, backupId, password) => ipcRenderer.invoke('native:restore-profile-backup', id, backupId, password),
  removeProfileBackup: (id, backupId) => ipcRenderer.invoke('native:remove-profile-backup', id, backupId),
  saveProfile: profile => ipcRenderer.invoke('native:save-profile', profile),
  startProfile: (id,confirmedAdsCustomerId) => ipcRenderer.invoke('native:start-profile', id,confirmedAdsCustomerId),
  stopProfile: id => ipcRenderer.invoke('native:stop-profile', id),
  trashProfile: id => ipcRenderer.invoke('native:trash-profile', id),
  moveSelectedProfiles: (ids, group) => ipcRenderer.invoke('native:move-selected-profiles', ids, group),
  trashSelectedProfiles: ids => ipcRenderer.invoke('native:trash-selected-profiles', ids),
  restoreProfile: id => ipcRenderer.invoke('native:restore-profile', id),
  activateLicense: token => ipcRenderer.invoke('native:activate-license', token),
  copyInstallationId: () => ipcRenderer.invoke('native:copy-installation-id')
});
