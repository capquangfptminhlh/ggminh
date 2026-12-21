'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const {app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage} = require('electron');
const {createNativeService, validateEdition} = require('./service');
const {createNativeProxyCheck} = require('./proxyCheck');
const {createSessionIsolation} = require('./sessionIsolation');
const {PinnedCamoufoxManager} = require('../engine/camoufoxPinnedManager');
const {ensureIsolatedDirectory} = require('../privacy/isolation');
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
const rendererLocations = new Set(['', '#profileHeading', '#activityHeading', '#licenseHeading', '#engineHeading', '#proxyHeading']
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
  const storageDir = path.join(app.getPath('userData'),'storage');
  const localAppData = process.env.LOCALAPPDATA;
  // The tested Camoufox build failed to start its GPU process from the longer
  // Roaming data path on Windows. Keep engine files under a short local path.
  const camoufoxBase = localAppData && path.isAbsolute(localAppData) ?
    path.join(localAppData,'LHM',edition.mode === 'qa' ? 'cf-d902390-qa' : 'cf-d902390') : null;
  const runtimeRoot = app.isPackaged ? path.join(process.resourcesPath,'app.asar.unpacked') :
    path.join(__dirname,'..','..');
  const camoufox = process.platform === 'win32' && process.arch === 'x64' && camoufoxBase ?
    new PinnedCamoufoxManager(camoufoxBase,{scriptPath:path.join(runtimeRoot,'tools','extract-signed-engine.ps1')}) :
    null;
  const service = createNativeService({
    storageDir,
    safeStorage,
    edition,
    camoufox,
    readBrowserIcon:async executable => {
      const image = await app.getFileIcon(executable,{size:'normal'});
      return image.isEmpty() ? null : image.toPNG();
    }
  });
  await service.loadCustomerIds();
  window = new BrowserWindow({width:1120,height:760,minWidth:620,minHeight:520,autoHideMenuBar:true,
    backgroundColor:'#f5f7fb', title:edition.productName,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,preload:path.join(__dirname,'preload.js')}});
  window.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((contents, permission, respond) => respond(false));
  window.webContents.session.setPermissionCheckHandler(() => false);

  let camoufoxPickerOpen = false;
  let closingAfterTest = false;
  const isolation = createSessionIsolation({
    manager:camoufox, packaged:app.isPackaged,
    importing:() => camoufoxPickerOpen || closingAfterTest
  });
  let closeNotice;
  window.on('close', event => {
    if (service.canClose() && !camoufox?.running) {
      if (!isolation.busy()) return;
      event.preventDefault();
      if (!closingAfterTest) {
        closingAfterTest = true;
        isolation.cancel();
        void isolation.finished().then(async result => {
          if (result.cleanupFailed && !window.isDestroyed()) {
            await dialog.showMessageBox(window,{type:'warning',message:result.reason}).catch(() => {});
          }
          closingAfterTest = false;
          if (!window.isDestroyed()) window.close();
        });
      }
      return;
    }
    event.preventDefault();
    const message = camoufox?.running ? 'Hãy chờ Camoufox nhập xong trước khi thoát LHM.' :
      'Hãy đóng các hồ sơ trước khi thoát LHM.';
    closeNotice ??= dialog.showMessageBox(window, {type:'info', message})
      .finally(() => {closeNotice = null;});
  });
  async function importCamoufox() {
    if (isolation.busy() || closingAfterTest) throw Error('Hãy chờ kiểm tra cách ly kết thúc.');
    if (!camoufox) throw Error('Gói Camoufox này hỗ trợ Windows x64.');
    if (camoufoxPickerOpen || camoufox.running) throw Error('Đang nhập Camoufox.');
    if (!service.canChangeCamoufox()) throw Error('Hãy đóng hồ sơ Camoufox và chờ xác minh xong trước khi nhập.');

    camoufoxPickerOpen = true;
    try {
      const selection = await dialog.showOpenDialog(window, {
        title:'Chọn gói Camoufox đã xác minh',
        properties:['openFile'],
        filters:[{name:'Gói Camoufox ZIP', extensions:['zip']}]
      }).catch(() => { throw Error('Không thể mở hộp thoại chọn gói Camoufox.'); });
      if (selection.canceled || selection.filePaths.length !== 1) return {canceled:true};
      if (!service.canChangeCamoufox()) throw Error('Hãy đóng hồ sơ Camoufox và chờ xác minh xong trước khi nhập.');
      let engineExists;
      try {
        ensureIsolatedDirectory(localAppData,camoufoxBase);
        engineExists = camoufox.hasExisting();
      } catch {
        throw Error('Không thể chuẩn bị thư mục cài Camoufox.');
      }
      if (engineExists) throw Error('Đã có thư mục engine Camoufox. LHM giữ nguyên bản đã nhập.');
      try {
        const {version,fileCount} = await camoufox.importZipAsync(selection.filePaths[0]);
        return {installed:true,version,fileCount};
      } catch (error) {
        if (['Invalid ZIP archive size or path','ZIP hash mismatch'].includes(error.message)) {
          throw Error('Gói ZIP Camoufox không khớp bản đã xác minh.');
        }
        if (error.message === 'Không đủ dung lượng để giải nén Camoufox') {
          throw Error('Không đủ dung lượng để giải nén Camoufox.');
        }
        throw Error('Không thể nhập Camoufox. Hãy kiểm tra gói ZIP và quyền lưu trữ rồi thử lại.');
      }
    } finally {
      camoufoxPickerOpen = false;
    }
  }
  let profileConfirmationOpen = false;
  async function confirmProfileChange(message, detail, label, change) {
    if (profileConfirmationOpen) return {canceled:true};
    profileConfirmationOpen = true;
    try {
      const {response} = await dialog.showMessageBox(window, {
        type:'warning', message, detail, buttons:['Hủy',label], defaultId:0, cancelId:0, noLink:true
      });
      return response === 1 ? change() : {canceled:true};
    } finally {
      profileConfirmationOpen = false;
    }
  }
  const handlers = {
    snapshot:service.snapshotWithIcons,
    'inspect-profile':service.inspectProfile,
    'import-camoufox':importCamoufox,
    'check-proxy':createNativeProxyCheck(),
    'run-isolation':isolation.run,
    'cancel-isolation':isolation.cancel,
    'isolation-status':isolation.status,
    'list-profile-backups':service.listProfileBackups,
    'create-profile-backup':service.createProfileBackup,
    'restore-profile-backup':(id, backupId, password) => confirmProfileChange(
      'Khôi phục dữ liệu hồ sơ từ bản sao lưu?',
      'Thao tác thay thế dữ liệu trang web được sao lưu trong hồ sơ này. Hãy lưu dữ liệu hiện tại trước nếu cần.',
      'Khôi phục', () => service.restoreProfileBackup(id, backupId, password)),
    'remove-profile-backup':(id, backupId) => confirmProfileChange(
      'Xóa bản sao lưu đã chọn?', 'Bản sao lưu sẽ bị xóa vĩnh viễn.',
      'Xóa bản sao lưu', () => service.removeProfileBackup(id, backupId)),
    'save-profile':service.saveProfile,
    'start-profile':service.startProfile,
    'stop-profile':service.stopProfile,
    'trash-profile':service.trashProfile,
    'move-selected-profiles':service.moveSelectedProfiles,
    'trash-selected-profiles':ids => confirmProfileChange(
      'Chuyển các hồ sơ đã chọn vào thùng rác?',
      'Bạn có thể khôi phục các hồ sơ trong 30 ngày.',
      'Chuyển vào thùng rác', () => service.trashSelectedProfiles(ids)),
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
  if (camoufox) {
    try {
      if (camoufox.hasExisting()) void camoufox.refreshAsync();
    } catch {
      // Leave Camoufox unavailable if the installation directory is blocked.
    }
  }
  await window.loadFile(rendererFile);
}
