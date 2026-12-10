'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const {app, BrowserWindow, clipboard, dialog, ipcMain} = require('electron');
const {createNativeService, validateEdition} = require('./service');
const edition = require('./edition.json');

validateEdition(edition);
app.setName(edition.productName);
const qaData = edition.mode === 'qa' && process.env.LHM_NATIVE_QA_DATA_DIR;
if (qaData && (!path.isAbsolute(qaData) || path.basename(qaData) !== 'lhm-native-qa-data')) {
  throw Error('Invalid QA data directory');
}
const userData = qaData || path.join(app.getPath('appData'), edition.productId);
fs.mkdirSync(userData, {recursive:true});
app.setPath('userData', userData);
const rendererFile = path.join(__dirname,'ui','index.html');
const rendererUrl = pathToFileURL(rendererFile).href;
const rendererLocations = new Set(['', '#profileHeading', '#activityHeading', '#licenseHeading', '#engineHeading']
  .map(fragment => rendererUrl + fragment));
let window;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.whenReady().then(start).catch(() => {
    dialog.showErrorBox('LHM Browser Native','Không mở được dữ liệu hoặc cấu hình cấp phép của bộ cài này.');
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
}

async function start() {
  const service = createNativeService({
    storageDir:path.join(app.getPath('userData'),'storage'),
    edition,
    readBrowserIcon:async executable => {
      const image = await app.getFileIcon(executable,{size:'normal'});
      return image.isEmpty() ? null : image.toPNG();
    }
  });
  window = new BrowserWindow({width:1120,height:760,minWidth:620,minHeight:520,autoHideMenuBar:true,
    backgroundColor:'#f5f7fb', title:edition.productName,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,preload:path.join(__dirname,'preload.js')}});
  window.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((contents, permission, respond) => respond(false));
  window.webContents.session.setPermissionCheckHandler(() => false);

  let closeNotice;
  window.on('close', event => {
    if (service.canClose()) return;
    event.preventDefault();
    closeNotice ??= dialog.showMessageBox(window, {type:'info', message:'Hãy đóng các hồ sơ trước khi thoát LHM.'})
      .finally(() => {closeNotice = null;});
  });
  let backupConfirmationOpen = false;
  async function confirmBackupChange(message, detail, label, change) {
    if (backupConfirmationOpen) return {canceled:true};
    backupConfirmationOpen = true;
    try {
      const {response} = await dialog.showMessageBox(window, {
        type:'warning', message, detail, buttons:['Hủy',label], defaultId:0, cancelId:0, noLink:true
      });
      return response === 1 ? change() : {canceled:true};
    } finally {
      backupConfirmationOpen = false;
    }
  }
  const handlers = {
    snapshot:service.snapshotWithIcons,
    'inspect-profile':service.inspectProfile,
    'list-profile-backups':service.listProfileBackups,
    'create-profile-backup':service.createProfileBackup,
    'restore-profile-backup':(id, backupId, password) => confirmBackupChange(
      'Khôi phục dữ liệu hồ sơ từ bản sao lưu?',
      'Thao tác thay thế dữ liệu trang web được sao lưu trong hồ sơ này. Hãy lưu dữ liệu hiện tại trước nếu cần.',
      'Khôi phục', () => service.restoreProfileBackup(id, backupId, password)),
    'remove-profile-backup':(id, backupId) => confirmBackupChange(
      'Xóa bản sao lưu đã chọn?', 'Bản sao lưu sẽ bị xóa vĩnh viễn.',
      'Xóa bản sao lưu', () => service.removeProfileBackup(id, backupId)),
    'save-profile':service.saveProfile,
    'start-profile':service.startProfile,
    'stop-profile':service.stopProfile,
    'trash-profile':service.trashProfile,
    'restore-profile':service.restoreProfile,
    'activate-license':service.activateLicense,
    'copy-installation-id':() => {
      clipboard.writeText(service.snapshot().license.installationId);
      return true;
    }
  };
  for (const [name,handle] of Object.entries(handlers)) {
    ipcMain.handle('native:'+name, (event,...args) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
          !rendererLocations.has(event.senderFrame.url)) throw Error('Yêu cầu không đến từ cửa sổ LHM.');
      return handle(...args);
    });
  }
  await window.loadFile(rendererFile);
}
