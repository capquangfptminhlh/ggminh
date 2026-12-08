'use strict';

const crypto = require('node:crypto');
const Store = require('../db/store');
const BrowserLauncher = require('../engine/browserLauncher');
const {safeWebUrl} = require('../engine/launchArgs');
const {LicenseManager, verifyLicense} = require('../licensing/manager');
const {LicensePolicy} = require('../licensing/enforcement');

const editions = {
  qa: {id:'com.lhmcrm.browser.native.qa', name:'LHM Browser Native QA'},
  commercial: {id:'com.lhmcrm.browser.native', name:'LHM Browser Native'}
};
const PREVIEW_ISSUER_SPKI = '4d7706893b134e4cb2cfe266eebed30ed9bf5ea4c17a4317d18744b00fdf9117';
const browsers = ['chrome','edge','firefox'];
const saveKeys = ['id','name','startUrl','nativeBrowser','blockSitePermissions'];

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
  const {id,name,startUrl,nativeBrowser,blockSitePermissions} = profile;
  return {id,name,startUrl,nativeBrowser,
    ...(typeof blockSitePermissions === 'boolean' ? {blockSitePermissions} : {})};
}

function createNativeService({storageDir, edition, clock = Date.now,
  launcherFactory = (store, options) => new BrowserLauncher(store, options)} = {}) {
  const publicKey = validateEdition(edition);
  const manager = new LicenseManager(storageDir, {publicKey,clock});
  const policy = new OfflineLicensePolicy(storageDir, manager, {clock});
  const store = new Store(storageDir);
  store.purgeExpiredTrashedProfiles(clock());
  const launcher = launcherFactory(store, {nativeOnly:true});
  store.licensePolicy = policy;
  launcher.licensePolicy = policy;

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

  return {
    snapshot() {
      return {edition:edition.mode, profiles:store.getProfiles().map(profileView),
        trash:recoverableProfiles(clock()).map(profile => ({...profileView(profile), expiresAt:profile.expiresAt})),
        active:launcher.listActive().map(({profileId,stopping,slowClosing,waitingForDialog}) =>
          ({profileId,stopping,slowClosing,waitingForDialog})),
        engines:browsers.map(id => {
          try { return {id,available:!!launcher.findNativeBrowserBinary(id)}; }
          catch { return {id,available:false}; }
        }),
        license:licenseView()};
    },
    saveProfile(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !saveKeys.includes(key)) ||
          typeof input.name !== 'string' || !input.name.trim() || input.name.length > 160) {
        throw Error('Thông tin hồ sơ không hợp lệ.');
      }
      if (!browsers.includes(input.nativeBrowser)) throw Error('Chọn trình duyệt Chrome, Edge hoặc Firefox.');
      const firefox = input.nativeBrowser === 'firefox';
      if (input.id !== undefined && existingProfile(input.id).nativeBrowser !== input.nativeBrowser) {
        throw Error('Hãy tạo hồ sơ mới để đổi trình duyệt.');
      }
      let startUrl;
      try { startUrl = safeWebUrl(input.startUrl); }
      catch { throw Error('Trang khởi động phải là địa chỉ HTTP hoặc HTTPS hợp lệ.'); }
      return profileView(store.saveProfile({...input,startUrl,
        engine:firefox?'gecko':'chromium', engine_type:firefox?'firefox':'chromium',
        fingerprint:{mode:'native'}, proxy:{type:'direct'}}));
    },
    async startProfile(id) {
      existingProfile(id);
      policy.require('profiles');
      const started = await launcher.start(id);
      return {profileId:started.profileId,alreadyRunning:!!started.alreadyRunning};
    },
    stopProfile(id) {
      existingProfile(id);
      const result = launcher.stop(id);
      if (!result.success) throw Error('Hồ sơ đã dừng hoặc đang xử lý yêu cầu đóng.');
      return {success:true,pendingExit:!!result.pendingExit};
    },
    trashProfile(id) {
      existingProfile(id);
      if (launcher.isBusy(id)) throw Error('Hãy đóng hồ sơ trước khi chuyển vào thùng rác.');
      return store.trashProfile(id, clock());
    },
    restoreProfile(id) {
      const now = clock();
      if (!recoverableProfiles(now).some(profile => profile.id === id)) {
        throw Error('Hồ sơ không còn trong thùng rác hoặc đã quá hạn khôi phục.');
      }
      policy.assertCapacity(store.getProfiles().length, 1);
      return profileView(store.restoreTrashedProfile(id, now));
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
    canClose() { return launcher.listActive().length === 0 && !launcher.pendingStarts?.size; }
  };
}

module.exports = {createNativeService,validateEdition};
