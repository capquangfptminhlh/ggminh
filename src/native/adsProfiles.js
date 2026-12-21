'use strict';

// Client labels are local reminders. They are never appended to launch URLs.
function comparableName(name) {
  return name.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim().toLocaleLowerCase('vi-VN');
}

function profileNameKey(name,restoring) {
  if (typeof name !== 'string') throw Error('Tên hồ sơ không hợp lệ.');
  const key = comparableName(name);
  // Names saved by older versions can only be edited after restoring the
  // original record. Its comparison key and customer binding still apply.
  if (!restoring && (!key || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)))
    throw Error('Tên hồ sơ phải hiển thị rõ trên một dòng. Chọn Sửa để đổi tên hồ sơ.');
  return key;
}

function customerId(value) {
  if (typeof value !== 'string' || value.length > 32 ||
      !/^(?:\d{10}|\d{3}-\d{3}-\d{4})$/.test(value.trim()))
    throw Error('Hãy nhập mã khách hàng Google Ads gồm 10 chữ số.');
  return value.trim().replaceAll('-','');
}

function adsBinding(startUrl, value, previous) {
  const url = new URL(startUrl);
  if (url.hostname.replace(/\.$/,'') !== 'ads.google.com') {
    if (previous || (value !== undefined && value !== ''))
      throw Error('Hồ sơ đã gắn mã Google Ads chỉ mở tại https://ads.google.com/.');
    return undefined;
  }
  if (url.origin !== 'https://ads.google.com' || url.username || url.password ||
      /[?#]/.test(url.href) || !['/','/aw','/aw/','/aw/overview','/aw/overview/'].includes(url.pathname))
    throw Error('Chọn mẫu Google Ads để dùng đường dẫn HTTPS không chứa dữ liệu tài khoản.');
  const id = customerId(value === undefined ? previous : value);
  if (previous && previous !== id) throw Error('Không đổi mã khách hàng trên hồ sơ đã lưu. Hãy tạo hồ sơ riêng.');
  return id;
}

function assertUniqueProfile(profile, active, trash, {restoring=false}={}) {
  const key = profileNameKey(profile.name,restoring);
  for (const entries of [active,trash]) {
    for (const other of entries) {
      if (other.id === profile.id) continue;
      if (profile.adsCustomerId && other.adsLocked)
        throw Error('Có mã Google Ads chưa giải mã được. Hãy mở bằng tài khoản Windows đã tạo hồ sơ.');
      const hint = entries === trash ? ' Hãy khôi phục hồ sơ từ thùng rác.' : '';
      if (profile.adsCustomerId && other.adsCustomerId &&
          customerId(other.adsCustomerId) === profile.adsCustomerId)
        throw Error('Mã khách hàng Google Ads đã có hồ sơ.' + hint);
      // Older versions allowed invisible and directional marks. Compare those
      // names too, but only require the current profile to pass validation.
      if (typeof other.name === 'string' && comparableName(other.name) === key)
        throw Error('Tên hồ sơ đã tồn tại.' + hint);
    }
  }
}

function checkAdsLaunch(profile, confirmedId) {
  const id = adsBinding(profile.startUrl,profile.adsCustomerId);
  const urls = profile.startUrls;
  if (urls !== undefined && (!Array.isArray(urls) || urls.length !== 1 || urls[0] !== profile.startUrl))
    throw Error('Danh sách trang mở không khớp với hồ sơ. Hãy sửa và lưu lại.');
  if (id !== confirmedId || (id && id !== profile.adsCustomerId))
    throw Error('Hãy xác nhận đúng mã Google Ads trước khi mở hồ sơ.');
}
// Keep clear customer IDs out of db.json and the activity journal. Only
// Electron's main process can seal a new label. Bind each label to its
// original profile so a copied record cannot be shown under a different ID.
function createCustomerVault(safeStorage) {
  const labels = new Map();
  const failure = 'Không đọc được mã Google Ads trên tài khoản Windows này. Hãy mở bằng tài khoản đã tạo hồ sơ.';
  function remember(profileId,token,id) {
    labels.set(token,{profileId,id});
  }
  return {
    async load(profiles) {
      for (const profile of profiles) {
        const token = profile.adsCustomerToken;
        if (token === undefined) continue;
        try {
          if (typeof token !== 'string' || token.length > 8192) continue;
          const {result} = await safeStorage.decryptStringAsync(Buffer.from(token,'base64'));
          const [schema,owner,id] = JSON.parse(result);
          if (schema === 'ads-v1' && owner === profile.id && customerId(id) === id)
            remember(owner,token,id);
        } catch { /* Unreadable labels stay locked. Never silently reassign them. */ }
      }
    },
    resolve(profile) {
      if (profile.adsCustomerToken === undefined) return undefined;
      const label = labels.get(profile.adsCustomerToken);
      if (!label || label.profileId !== profile.id) throw Error(failure);
      return label.id;
    },
    async seal(profileId,id) {
      try {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error();
        const sealed = await safeStorage.encryptStringAsync(JSON.stringify(['ads-v1',profileId,customerId(id)]));
        if (!Buffer.isBuffer(sealed) || !sealed.length) throw Error();
        const token = sealed.toString('base64');
        remember(profileId,token,id);
        return token;
      } catch {
        throw Error('Windows chưa thể bảo vệ mã khách hàng. Chưa lưu hồ sơ Google Ads.');
      }
    }
  };
}
module.exports = {adsBinding, assertUniqueProfile, checkAdsLaunch, createCustomerVault};
