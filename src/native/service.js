'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Store = require('../db/store');
const BrowserLauncher = require('../engine/browserLauncher');
const {safeWebUrl} = require('../engine/launchArgs');
const {nativeBrowserSpec, resolveNativeEngineType} = require('../engine/EngineFactory');
const {assertProfileId, isolatedPaths, rejectSymlinks} = require('../privacy/isolation');
const {LicenseManager, verifyLicense} = require('../licensing/manager');
const {LicensePolicy} = require('../licensing/enforcement');
const {NativeProfileBackups} = require('./profileBackups');
const {createNativeActivity} = require('./activity');

const editions = {
  qa: {id:'com.lhmcrm.browser.native.qa', name:'LHM Browser Native QA'},
  commercial: {id:'com.lhmcrm.browser.native', name:'LHM Browser Native'}
};
const PREVIEW_ISSUER_SPKI = '4d7706893b134e4cb2cfe266eebed30ed9bf5ea4c17a4317d18744b00fdf9117';
const browsers = ['chrome','edge','firefox'];
const {profileProxy} = require('./proxyCheck');
const {adsBinding,assertUniqueProfile,checkAdsLaunch,createCustomerVault} = require('./adsProfiles');
const saveKeys = ['adsCustomerId','proxy','id','name','startUrl','nativeBrowser','blockSitePermissions','group','notes'];
const sqliteFiles = name => ['', '-journal', '-wal', '-shm'].map(suffix => name + suffix);
const storageChecks = {
  chromium: {
    files: ['Local State','Default/Preferences','Default/Secure Preferences','Default/Network/Cookies',
      ...['Cookies','History','Login Data','Web Data'].flatMap(name => sqliteFiles('Default/' + name))],
    directories: ['Default','Default/Cache'],
    sessions: ['Network','Local Storage','Session Storage','IndexedDB','Service Worker','WebStorage',
      'Storage','File System','Sessions','Local Extension Settings'].map(name => 'Default/' + name)
  },
  firefox: {
    files: ['user.js','prefs.js','sessionstore.jsonlz4','logins.json',
      ...['cookies.sqlite','places.sqlite','webappsstore.sqlite','storage.sqlite','permissions.sqlite',
        'key4.db','cert9.db'].flatMap(sqliteFiles)],
    directories: ['storage/default','storage/permanent','cache2'],
    sessions: ['storage','sessionstore-backups']
  }
};

// Expiry must not remove a live directory through a differently cased name on
// Windows. Include IDs already queued for permanent cleanup in the same check.
function duplicateStorageIds(data) {
  const seen = new Set(), duplicates = new Set();
  function visit(id) {
    const key = assertProfileId(id).toLowerCase();
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  for (const profile of data.profiles) visit(profile.id);
  for (const item of data.trash || []) visit(item.profile.id);
  for (const id of data.cleanupQueue || []) visit(id);
  return duplicates;
}

function storageEntry(root, file, directory) {
  rejectSymlinks(root,file);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
    throw Error('Dữ liệu hồ sơ không nằm trong tệp hoặc thư mục riêng.');
  }
  return true;
}

// Limit synchronous work to session storage. Check metadata only and never
// follow a directory junction. An incomplete check must not report success.
function inspectSessionStorage(profileDir, checks) {
  let remaining = 32768;
  function walk(folder, depth) {
    if (depth > 32) throw Error('Thư mục dữ liệu hồ sơ quá sâu.');
    const dir = fs.opendirSync(folder);
    try {
      for (let item; (item = dir.readSync()) !== null;) {
        if (--remaining < 0) throw Error('Quá nhiều tệp để kiểm tra dữ liệu hồ sơ.');
        const file = path.join(folder,item.name);
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw Error('Phát hiện liên kết trong dữ liệu hồ sơ.');
        if (stat.isDirectory()) walk(file,depth+1);
        else if (!stat.isFile() || stat.nlink !== 1) throw Error('Tệp dữ liệu hồ sơ không riêng biệt.');
      }
    } finally { dir.closeSync(); }
  }
  for (const relative of checks.directories) storageEntry(profileDir,path.join(profileDir,relative),true);
  for (const relative of checks.files) storageEntry(profileDir,path.join(profileDir,relative),false);
  for (const relative of checks.sessions) {
    const folder = path.join(profileDir,relative);
    if (storageEntry(profileDir,folder,true)) walk(folder,0);
  }
}

function validateEdition(config) {
  const expected = Object.hasOwn(editions,config?.mode) ? editions[config.mode] : null;
  if (!expected || config.schema !== 'lhm.native-edition.v1' || config.productId !== expected.id ||
      config.productName !== expected.name || !/^[a-f0-9]{64}$/.test(config.licenseIssuerSpkiSha256)) {
    throw Error('Cấu hình bộ cài không hợp lệ.');
  }
  const pem = config.licenseIssuerPublicKeyPem;
  if (typeof pem !== 'string' || !/^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n?$/.test(pem)) {
    throw Error('Thiếu khóa công khai cấp phép của bộ cài.');
  }
  const publicKey = crypto.createPublicKey(pem);
  const spki = crypto.createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex');
  if (publicKey.asymmetricKeyType !== 'ed25519' || spki !== config.licenseIssuerSpkiSha256 ||
      (config.mode === 'commercial' && spki === PREVIEW_ISSUER_SPKI)) {
    throw Error('Khóa công khai không khớp với bản phát hành.');
  }
  return publicKey;
}

class OfflineLicensePolicy extends LicensePolicy {
  status() {
    const status = super.status();
    if (status.enforcementMode === 'owner_sweep') {
      return {...status, access:'blocked', allowed:false, reason:'offline_only'};
    }
    return status;
  }

  require(feature) {
    if (feature !== 'profiles') throw Error('Tác vụ này không có trong LHM Browser Native.');
    const status = this.status();
    if (!status.allowed || !status.features.includes(feature)) {
      const expired = ['expired','trial_expired'].includes(status.reason);
      throw Error(expired
        ? 'Giấy phép hoặc thời gian dùng thử đã hết hạn. Hãy kích hoạt hoặc gia hạn để tiếp tục.'
        : 'Giấy phép hiện tại chưa cho phép thao tác này. Hãy kiểm tra trạng thái trong mục Giấy phép.');
    }
    return status;
  }
}

function profileView(profile) {
  const {id,name,startUrl,nativeBrowser,blockSitePermissions,group,notes,updatedAt} = profile;
  const date = typeof updatedAt === 'string' ? Date.parse(updatedAt) : NaN;
  return {id,name,startUrl,nativeBrowser,
    ...(profile.adsCustomerId ? {adsCustomerId:profile.adsCustomerId} : {}),
    ...(profile.adsLocked ? {adsLocked:true} : {}),
    ...(nativeBrowser === 'camoufox' && profile.proxy && profile.proxy.type !== 'direct'
      ? {proxy:profileProxy(profile.proxy)} : {}),
    group:typeof group === 'string' && group.trim() ? group : 'Default',
    notes:typeof notes === 'string' ? notes : '',
    ...(Number.isFinite(date) ? {updatedAt:new Date(date).toISOString()} : {}),
    ...(typeof blockSitePermissions === 'boolean' ? {blockSitePermissions} : {})};
}

function normalizedGroup(group) {
  if (typeof group !== 'string' || group.trim().length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(group))
    throw Error('Nhóm phải là văn bản một dòng, tối đa 100 ký tự.');
  return group.trim() || 'Default';
}

function profileOrganization(input) {
  const fields = {};
  if (input.group !== undefined) fields.group = normalizedGroup(input.group);
  if (input.notes !== undefined) {
    if (typeof input.notes !== 'string' || input.notes.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(input.notes))
      throw Error('Ghi chú phải là văn bản tối đa 2.000 ký tự.');
    fields.notes = input.notes;
  }
  return fields;
}

function createNativeService({storageDir, edition, clock = Date.now, readBrowserIcon, camoufox, safeStorage,
  launcherFactory = (store, options) => new BrowserLauncher(store, options)} = {}) {
  const publicKey = validateEdition(edition);
  const baseStat = fs.lstatSync(storageDir,{throwIfNoEntry:false});
  if (baseStat && !baseStat.isDirectory()) throw Error('Thư mục dữ liệu hồ sơ không hợp lệ.');
  const manager = new LicenseManager(storageDir, {publicKey,clock});
  const policy = new OfflineLicensePolicy(storageDir, manager, {clock});
  const store = new Store(storageDir, {nativeCamoufox: Boolean(camoufox)});
  if (!duplicateStorageIds(store.data).size) store.purgeExpiredTrashedProfiles(clock());
  const customerVault = createCustomerVault(safeStorage);
  store.resolveAdsCustomer = customerVault.resolve;
  const launcher = launcherFactory(store, {
    nativeOnly:true, nativeCamoufox:camoufox, nativeStorageGuard:assertStorageReady
  });
  store.licensePolicy = policy;
  launcher.licensePolicy = policy;
  const backups = new NativeProfileBackups(store, launcher, manager.installationId);
  const activity = createNativeActivity(storageDir,clock);
  const failedStarts = new Map();
  const icons = new Map();
  let camoufoxStarts = 0;

  function camoufoxAvailable() {
    const state = camoufox?.status();
    return state?.available === true && state.valid === true;
  }

  function licenseView() {
    const status = policy.status();
    return {state:status.access, plan:status.plan, expiresAt:status.expiresAt, reason:status.reason,
      trialDaysLeft:status.trialDaysLeft, maxProfiles:status.maxProfiles, installationId:status.installationId};
  }

  function existingProfile(id) {
    const profile = store.getProfile(id);
    if (!profile) throw Error('Hồ sơ không tồn tại.');
    return profile;
  }

  function recoverableProfiles(now) {
    return store.getTrashedProfiles().filter(profile => Date.parse(profile.expiresAt) > now);
  }

  function inspectProfile(id) {
    const profile = existingProfile(id);
    const checks = [];
    let initialized = false;
    try {
      const engine = resolveNativeEngineType(profile);
      const {profileDir} = isolatedPaths(storageDir,id,engine==='firefox'?'gecko':engine);
      if (duplicateStorageIds(store.data).has(id.toLowerCase())) throw Error('Mã hồ sơ trùng trong kho lưu trữ.');
      if (!fs.lstatSync(storageDir).isDirectory()) throw Error('Thư mục lưu trữ không hợp lệ.');
      initialized = storageEntry(storageDir,profileDir,true);
      checks.push({id:'separate-profile-directory',ok:true});
      storageEntry(storageDir,path.join(storageDir,'downloads',id),true);
      if (initialized) inspectSessionStorage(profileDir,storageChecks[engine === 'camoufox' ? 'firefox' : engine]);
      checks.push({id:'storage-paths',ok:true});
    } catch {
      checks.push({id:checks.length ? 'storage-paths' : 'separate-profile-directory',ok:false});
    }
    return {state:checks.some(check => !check.ok)?'blocked':initialized?'separate':'uninitialized',
      checkedAt:new Date(clock()).toISOString(), checks};
  }

  function assertStorageReady(id) {
    if (inspectProfile(id).state === 'blocked')
      throw Error('Kiểm tra lưu trữ chưa đạt. Giữ hồ sơ đóng và kiểm tra thư mục dữ liệu.');
  }

  function detectNativeBrowsers() {
    return browsers.map(id => {
      let executable;
      try { executable = launcher.findNativeBrowserBinary(id); } catch {}
      if (!executable) icons.delete(id);
      return {id,executable};
    });
  }

  function snapshotView(engines) {
    return {edition:edition.mode, profiles:store.getProfiles().map(profileView),
      trash:recoverableProfiles(clock()).map(profile => ({...profileView(profile), expiresAt:profile.expiresAt})),
      active:launcher.listActive().map(({profileId,stopping,slowClosing,waitingForDialog}) =>
        ({profileId,stopping,slowClosing,waitingForDialog})),
      engines:camoufox ? [...engines,{id:'camoufox',available:camoufoxAvailable()}] : engines,
      license:licenseView(), ...activity.view()};
  }

  function getIcon(id, executable) {
    const cached = icons.get(id);
    if (cached?.executable === executable) return cached.icon;
    const icon = Promise.resolve().then(() => readBrowserIcon(executable))
      .then(png => Buffer.isBuffer(png) && png.length > 0 && png.length <= 32768
        ? 'data:image/png;base64,' + png.toString('base64') : null, () => null);
    icons.set(id,{executable,icon});
    return icon;
  }

  function updateSelectedProfiles(ids, group) {
    if (!Array.isArray(ids) || !ids.length) throw Error('Hãy chọn ít nhất một hồ sơ.');
    const selected = new Set();
    for (const id of ids) {
      try { selected.add(assertProfileId(id)); }
      catch { throw Error('Mã hồ sơ không hợp lệ.'); }
    }

    const byId = new Map(store.getProfiles().map(profile => [profile.id,profile]));
    const profiles = [];
    const skipped = [];
    for (const id of selected) {
      const profile = byId.get(id);
      try { resolveNativeEngineType(profile); }
      catch { skipped.push({id,reason:'missing'}); continue; }
      if (launcher.isBusy(id)) skipped.push({id,reason:'busy'});
      else if (group !== undefined && profileView(profile).group === group)
        skipped.push({id,reason:'unchanged'});
      else profiles.push(profile);
    }

    const changed = profiles.map(profile => profile.id);
    if (changed.length) {
      store.applyNativeProfileBatch(changed,{group,now:clock()});
      if (group === undefined) {
        for (const id of changed) failedStarts.delete(id);
        activity.recordMany('profile-trashed',profiles);
      } else {
        activity.recordMany('profile-updated',profiles);
      }
    }
    return {changed,skipped};
  }

  function runBackup(action, id, operation) {
    const profile = existingProfile(id);
    const result = operation();
    if (result) activity.record(action,profile);
    return result;
  }

  return {
    loadCustomerIds: () => customerVault.load([
      ...store.data.profiles, ...(store.data.trash || []).map(entry => entry.profile)
    ]),
    inspectProfile,
    listProfileBackups: id => backups.list(id),
    createProfileBackup: (id, password) =>
      runBackup('backup-created',id,() => backups.create(id,password)),
    restoreProfileBackup: (id, backupId, password) =>
      runBackup('backup-restored',id,() => backups.restore(id,backupId,password)),
    removeProfileBackup: (id, backupId) =>
      runBackup('backup-removed',id,() => backups.remove(id,backupId)),
    snapshot() {
      return snapshotView(detectNativeBrowsers().map(({id,executable}) => ({id,available:!!executable})));
    },
    async snapshotWithIcons() {
      const engines = await Promise.all(detectNativeBrowsers().map(async ({id,executable}) => {
        const engine = {id,available:!!executable};
        if (!executable || !readBrowserIcon) return engine;
        const icon = await getIcon(id,executable);
        return icon ? {...engine,icon} : engine;
      }));
      return snapshotView(engines);
    },
    saveProfile(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !saveKeys.includes(key)) ||
          typeof input.name !== 'string' || !input.name.trim() || input.name.length > 160) {
        throw Error('Thông tin hồ sơ không hợp lệ.');
      }
      const isCamoufox = input.nativeBrowser === 'camoufox';
      if (!browsers.includes(input.nativeBrowser) && !(isCamoufox && camoufox))
        throw Error('Trình duyệt này chưa được hỗ trợ.');
      const fields = profileOrganization(input);
      input = {...input};
      const previous = input.id === undefined ? null : profileView(existingProfile(input.id));
      if (previous && previous.nativeBrowser !== input.nativeBrowser) {
        throw Error('Hãy tạo hồ sơ mới để đổi trình duyệt.');
      }
      if (isCamoufox && !previous && !camoufoxAvailable()) throw Error('Hãy nhập engine Camoufox trước khi tạo hồ sơ.');
      if (!isCamoufox && input.proxy !== undefined) throw Error('Proxy chỉ áp dụng cho Camoufox.');
      const proxy = input.proxy === undefined ? previous?.proxy || {type:'direct'} : profileProxy(input.proxy);
      const spec = nativeBrowserSpec(input.nativeBrowser);
      let startUrl;
      try { startUrl = safeWebUrl(input.startUrl); }
      catch { throw Error('Trang khởi động phải là địa chỉ HTTP hoặc HTTPS hợp lệ.'); }
      if (previous?.adsLocked) throw Error('Mã Google Ads đang khóa. Hãy mở bằng tài khoản Windows đã tạo hồ sơ.');
      const adsCustomerId = adsBinding(startUrl,input.adsCustomerId,previous?.adsCustomerId);
      if (!previous) policy.assertCapacity(store.getProfiles().length,1);
      const id = input.id || 'pb_' + crypto.randomUUID().replace(/-/g, '');
      function commit(adsCustomerToken) {
        // Encryption is asynchronous. Repeat the checks against current data
        // and never overwrite a newer edit, even on concurrent double-submit.
        if (previous && JSON.stringify(profileView(existingProfile(id))) !== JSON.stringify(previous))
          throw Error('Hồ sơ đã thay đổi. Hãy kiểm tra và lưu lại.');
        assertUniqueProfile({id:input.id,name:input.name,adsCustomerId},store.getProfiles(),recoverableProfiles(clock()));
        const saved = profileView(store.saveProfile({name:input.name,...fields,id,startUrl,adsCustomerToken,
          ...(input.blockSitePermissions !== undefined ? {blockSitePermissions:input.blockSitePermissions} : {}),
          nativeBrowser:input.nativeBrowser,
          engine:spec.engine, engine_type:spec.engineType,
          fingerprint:{mode:'native'}, proxy},{generatedId:!previous}));
        if (!previous) activity.record('profile-created',saved);
        else if (Object.keys(saved).some(key => key !== 'updatedAt' && saved[key] !== previous[key]))
          activity.record('profile-updated',saved);
        return saved;
      }
      if (adsCustomerId && !previous?.adsCustomerId)
        return customerVault.seal(id,adsCustomerId).then(commit);
      return commit();
    },
    async startProfile(id, confirmedAdsCustomerId) {
      const profile = existingProfile(id);
      policy.require('profiles');
      if (profile.adsLocked) throw Error('Mã Google Ads đang khóa. Hãy mở bằng tài khoản Windows đã tạo hồ sơ.');
      checkAdsLaunch(profile,confirmedAdsCustomerId);
      assertUniqueProfile(profile,store.getProfiles(),recoverableProfiles(clock()));
      const isCamoufox = profile.nativeBrowser === 'camoufox';
      if (isCamoufox) camoufoxStarts += 1;
      try {
        backups.recover(id);
        if (isCamoufox) {
          const state = camoufox ? await camoufox.refreshAsync().catch(() => null) : null;
          if (state?.valid !== true || !camoufoxAvailable())
            throw Error('Engine Camoufox chưa sẵn sàng. Kiểm tra mục Trình duyệt.');
        }
        // BrowserLauncher checks under the profile lock after all asynchronous
        // engine and proxy checks. Other launchers still need the service check.
        if (launcher.nativeStorageGuard !== assertStorageReady) assertStorageReady(id);
        if (JSON.stringify(existingProfile(id)) !== JSON.stringify(profile))
          throw Error('Hồ sơ vừa thay đổi. Hãy kiểm tra và mở lại.');
        const started = await launcher.start(id);
        failedStarts.delete(id);
        if (!started.alreadyRunning) activity.record('profile-opened',profile);
        return {profileId:started.profileId,alreadyRunning:!!started.alreadyRunning};
      } catch (error) {
        const now = clock();
        const recent = (failedStarts.get(id) || []).filter(time => time <= now && now - time < 60000);
        failedStarts.set(id,[...recent,now].slice(-3));
        if (recent.length < 2) throw error;
        throw Error('Mở hồ sơ thất bại ít nhất 3 lần trong một phút. Hãy kiểm tra lỗi trước khi thử lại. '+error.message);
      } finally {
        if (isCamoufox) camoufoxStarts -= 1;
      }
    },
    stopProfile(id) {
      const profile = existingProfile(id);
      const result = launcher.stop(id);
      if (!result.success) throw Error('Hồ sơ đã dừng hoặc đang xử lý yêu cầu đóng.');
      activity.record('profile-close-requested',profile);
      return {success:true,pendingExit:!!result.pendingExit};
    },
    moveSelectedProfiles(ids, group) {
      return updateSelectedProfiles(ids,normalizedGroup(group));
    },
    trashSelectedProfiles(ids) {
      return updateSelectedProfiles(ids);
    },
    trashProfile(id) {
      const profile = existingProfile(id);
      if (launcher.isBusy(id)) throw Error('Hãy đóng hồ sơ trước khi chuyển vào thùng rác.');
      const moved = store.trashProfile(id, clock());
      if (moved) {
        failedStarts.delete(id);
        activity.record('profile-trashed',profile);
      }
      return moved;
    },
    restoreProfile(id) {
      const now = clock();
      if (!recoverableProfiles(now).some(profile => profile.id === id)) {
        throw Error('Hồ sơ không còn trong thùng rác hoặc đã quá hạn khôi phục.');
      }
      policy.assertCapacity(store.getProfiles().length, 1);
      const restored = recoverableProfiles(now).find(entry => entry.id === id);
      assertUniqueProfile(restored,store.getProfiles(),[]);
      const profile = profileView(store.restoreTrashedProfile(id, now));
      activity.record('profile-restored',profile);
      return profile;
    },
    activateLicense(token) {
      let claims;
      try { claims = verifyLicense(token, publicKey); }
      catch { throw Error('Mã kích hoạt không hợp lệ cho bộ cài này.'); }
      if (claims.enforcementMode === 'owner_sweep' || !claims.features.includes('profiles')) {
        throw Error('Cần giấy phép ngoại tuyến có quyền quản lý hồ sơ.');
      }
      if (claims.installationId !== manager.installationId) throw Error('Mã kích hoạt thuộc bản cài khác.');
      try { manager.activate(token); }
      catch { throw Error('Không thể kích hoạt. Kiểm tra thời hạn giấy phép và ngày giờ trên máy.'); }
      return licenseView();
    },
    canChangeCamoufox() {
      return camoufoxStarts === 0 && !store.getProfiles().some(profile =>
        profile.nativeBrowser === 'camoufox' && launcher.isBusy(profile.id));
    },
    canClose() { return camoufoxStarts === 0 && launcher.listActive().length === 0 && !launcher.pendingStarts?.size; }
  };
}

module.exports = {createNativeService,validateEdition};
