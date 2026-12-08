// State
let allProfiles = [];
let activeBrowserMap = new Map(); // profileId -> info
let currentGeneratedFP = null;
let apiEnabled = false;
let cdpEnabled = false;
let behaviorAlertsSeen = new Set();
let behaviorInitialized = false;
const selectedProfileIds = new Set();
// Table pagination bounds DOM work, not the metadata search or bulk selection.
let profilePage = 1;
let profilePageSize = window.LHMProfilePagination.DEFAULT_SIZE;
let profileStatusPoller = null;
let profileLoadSequence = 0;
window.LHMProfileContextData = () => ({profiles:allProfiles,activeIds:[...activeBrowserMap.keys()]});
window.LHMProfileSelection = {
  getSelected: () => [...selectedProfileIds],
  clear: () => { selectedProfileIds.clear(); renderProfiles(); },
  refresh: () => renderProfiles()
};

// Elements
const profileListBody = document.getElementById('profile-list-body');
const emptyState = document.getElementById('empty-state');
const statTotal = document.getElementById('stat-total');
const statActive = document.getElementById('stat-active');
const searchInput = document.getElementById('search-input');
const filterGroup = document.getElementById('filter-group');
const filterTag = document.getElementById('filter-tag');
const filterEngine = document.getElementById('filter-engine');
const filterProxy = document.getElementById('filter-proxy');
const filterStatus = document.getElementById('filter-status');
const btnRefresh = document.getElementById('btn-refresh');
const pageControls = document.getElementById('profile-page-controls');
const pageStatus = document.getElementById('profile-page-status');
const pageSizeControl = document.getElementById('profile-page-size');
const pagePrev = document.getElementById('profile-page-prev');
const pageNext = document.getElementById('profile-page-next');

// Modals
const modalProfile = document.getElementById('modal-profile');
const modalRPA = document.getElementById('modal-rpa');
const btnCreateProfile = document.getElementById('btn-create-profile');
const btnOpenRPA = document.getElementById('btn-open-rpa');
const btnCloseModal = document.getElementById('btn-close-modal');
const btnCancelModal = document.getElementById('btn-cancel-modal');
const btnCloseRPA = document.getElementById('btn-close-rpa');
const btnSaveProfile = document.getElementById('btn-save-profile');

// Form Elements
const fieldId = document.getElementById('field-id');
const fieldBrowserEngine = document.getElementById('field-browser-engine');
const fieldGeckoPath = document.getElementById('field-gecko-path');
const geckoPathControl = document.getElementById('gecko-path-control');
const fieldBlockSitePermissions = document.getElementById('field-block-site-permissions');
const sitePermissionsHelp = document.getElementById('site-permissions-help');
const sitePermissionsUnavailable = document.getElementById('site-permissions-unavailable');
let profileSitePermissionsManaged = false;
const fieldName = document.getElementById('field-name');
const fieldGroup = document.getElementById('field-group');
const fieldStartUrl = document.getElementById('field-starturl');
const fieldTags = document.getElementById('field-tags');
const fieldNotes = document.getElementById('field-notes');
const fieldProxyType = document.getElementById('field-proxy-type');
const proxyFields = document.getElementById('proxy-fields');
const fieldProxyHost = document.getElementById('field-proxy-host');
const fieldProxyPort = document.getElementById('field-proxy-port');
const fieldProxyUser = document.getElementById('field-proxy-user');
const fieldProxyPass = document.getElementById('field-proxy-pass');
const fieldAdStatus = document.getElementById('field-ad-status');
const modalAdsHub = document.getElementById('modal-ads-hub');
const btnAdsHub = document.getElementById('btn-ads-hub');
const btnCloseAdsHub = document.getElementById('btn-close-ads-hub');
const btnDoneAdsHub = document.getElementById('btn-done-ads-hub');
const btnAdsHubOpenGuard = document.getElementById('btn-ads-hub-open-guard');
const btnTestProxy = document.getElementById('btn-test-proxy');
const proxyTestResult = document.getElementById('proxy-test-result');

// Fingerprint fields
const btnRandomFP = document.getElementById('btn-random-fp');
const fieldFpOs = document.getElementById('field-fp-os');
const fieldFpScreen = document.getElementById('field-fp-screen');
const fieldFpCores = document.getElementById('field-fp-cores');
const fieldFpMemory = document.getElementById('field-fp-memory');
const fieldFpGpu = document.getElementById('field-fp-gpu');
const fieldFpUa = document.getElementById('field-fp-ua');
const fieldFpMode = document.getElementById('field-fp-mode');
const fpCustomFields = document.getElementById('fingerprint-custom-fields');
const fpAuditResults = document.getElementById('fp-audit-results');
const fieldFpCanvas = document.getElementById('field-fp-canvas');
const fieldFpAudio = document.getElementById('field-fp-audio');
const fieldFpWebrtc = document.getElementById('field-fp-webrtc');
// Form preview uses only locally saved configuration, never a fabricated runtime measurement.
let profileCoverageOriginalEngine = null;
function renderProfileSignalCoverage() {
  const engine = fieldBrowserEngine.value || 'chromium';
  const fp = engine === 'camoufox' && profileCoverageOriginalEngine === 'camoufox'
    ? (currentGeneratedFP || { mode: 'native' }) : selectedFingerprintConfig();
  window.LHMProfileSignalCoverage?.render(document, {
    engine, fingerprint: fp,
    proxy: { type: fieldProxyType.value, host: fieldProxyHost.value, port: fieldProxyPort.value }
  });
}

// First-run guidance for Camoufox identity provisioning. The main process
// records the provisioning outcome on the saved profile
// (fingerprint.identityProvisioning); these helpers turn that stored
// status into an explanation plus a concrete next step, instead of the
// save dialog closing silently (the pre-existing behaviour).
function provisioningReasonText(reason) {
  switch (reason) {
    case 'engine-not-installed-or-unverified':
      return 'engine Camoufox chưa được cài đặt hoặc chưa qua kiểm chứng trên máy này';
    case 'generator-package-missing':
      return 'thành phần sinh danh tính chưa sẵn sàng trong bản cài đặt này';
    case 'no-verified-engine-resolver':
      return 'ứng dụng chưa sẵn sàng kiểm chứng engine Camoufox';
    case 'generator-failed':
      return 'quá trình sinh danh tính gặp lỗi';
    case 'generated-identity-failed-validation':
      return 'bộ danh tính sinh ra không qua được kiểm chứng nội bộ';
    case 'generated-identity-contradicts-profile':
      return 'bộ danh tính sinh ra mâu thuẫn với cấu hình của hồ sơ';
    default:
      return 'máy này chưa đủ điều kiện để cấp danh tính';
  }
}
function provisioningSaveNotice(saved) {
  if (!saved || saved.engine_type !== 'camoufox') return null;
  const status = saved.fingerprint?.identityProvisioning;
  if (status === 'provisioned') return 'Đã tạo hồ sơ Camoufox "' + saved.name + '" và cấp danh tính đã ghim: ' +
    'một bộ thông số nhất quán (User-Agent, nền tảng, ngôn ngữ, múi giờ, màn hình) sinh bằng cơ chế ' +
    'chính thức của Camoufox. Hồ sơ sẽ dùng đúng bộ danh tính này ở các lần mở sau.';
  if (status === 'unavailable') return 'Đã tạo hồ sơ Camoufox "' + saved.name + '" nhưng chưa cấp được ' +
    'danh tính đã ghim: ' + provisioningReasonText(saved.fingerprint?.identityProvisioningReason) + '. ' +
    'Hồ sơ chưa thể mở cho đến khi cấp được danh tính đã ghim.\n' +
    'Việc bạn có thể làm: mở hộp thoại "Engine" trên thanh công cụ để cài và kiểm chứng Camoufox, ' +
    'sau đó bấm "Cấp danh tính" ngay tại hàng của hồ sơ này trong bảng hồ sơ. Nếu đã cài engine mà vẫn ' +
    'chưa cấp được, hãy liên hệ bên bán để kiểm tra tình trạng engine.';
  if (status === 'invalid') return 'Đã tạo hồ sơ Camoufox "' + saved.name + '" nhưng bộ danh tính vừa sinh ' +
    'không qua được kiểm chứng (' + provisioningReasonText(saved.fingerprint?.identityProvisioningReason) + ') ' +
    'nên ứng dụng không gắn vào hồ sơ; hồ sơ chưa thể mở.\n' +
    'Việc bạn có thể làm: bấm "Cấp danh tính" tại hàng của hồ sơ để thử lại. Nếu tình trạng lặp lại, ' +
    'hãy liên hệ bên bán kèm theo thông báo này.';
  return null;
}
function provisioningActionMessage(profile, result) {
  const status = result?.status;
  if (status === 'provisioned') return 'Đã cấp và ghim danh tính cho hồ sơ "' + profile.name + '". ' +
    'Các lần mở sau sẽ dùng đúng bộ danh tính này.';
  if (status === 'already-present') return 'Hồ sơ "' + profile.name + '" đã có danh tính đã ghim.';
  if (status === 'invalid') return 'Không cấp được danh tính cho hồ sơ "' + profile.name + '": bộ danh tính ' +
    'sinh ra không qua được kiểm chứng nên không được gắn.\n' +
    'Hãy thử lại sau; nếu tình trạng lặp lại, hãy liên hệ bên bán kèm theo thông báo này.';
  return 'Không cấp được danh tính cho hồ sơ "' + profile.name + '": ' +
    provisioningReasonText(result?.reason) + '.\n' +
    'Mở hộp thoại "Engine" trên thanh công cụ để cài và kiểm chứng Camoufox, rồi bấm "Cấp danh tính" thử lại.';
}
function identityMetaText(profile) {
  const fp = profile.fingerprint || {};
  if (profile.engine_type === 'camoufox') {
    if (fp.identity) return 'Danh tính đã ghim';
    if (fp.identityProvisioning === 'invalid') return 'Danh tính sinh ra không hợp lệ — chưa gắn' +
      (fp.identityProvisioningReason ? ' (' + provisioningReasonText(fp.identityProvisioningReason) + ')' : '');
    return 'Chưa cấp danh tính đã ghim';
  }
  return fp.mode === 'native' || profile.engine === 'gecko' ? 'Thông số trình duyệt gốc' : 'Cấu hình tùy chỉnh';
}
window.LHMFirstRunGuide = { provisioningSaveNotice, provisioningActionMessage, provisioningReasonText, identityMetaText };

function supportsSitePermissions() {
  return ['chromium', 'gecko'].includes(fieldBrowserEngine.value);
}

function updateSitePermissionsControl() {
  const supported = supportsSitePermissions();
  fieldBlockSitePermissions.disabled = !supported && !fieldBlockSitePermissions.checked;
  sitePermissionsHelp.hidden = !supported;
  sitePermissionsUnavailable.hidden = supported;
  fieldBlockSitePermissions.setAttribute('aria-describedby',
    supported ? sitePermissionsHelp.id : sitePermissionsUnavailable.id);
}

// Live Camoufox readiness hint inside the profile form. The static note
// under the engine select cannot say whether THIS machine already has a
// verified engine; this hint fills that gap when Camoufox is selected.
// The element itself is static markup in index.html (#camoufox-form-hint,
// Agent 16 proposal 2a, applied by Agent R18); this function only fills it.
let camoufoxHintEl = null;
async function updateCamoufoxFormHint() {
  if (!fieldBrowserEngine) return;
  if (!camoufoxHintEl) camoufoxHintEl = document.getElementById('camoufox-form-hint');
  if (!camoufoxHintEl) return;
  if (fieldBrowserEngine.value !== 'camoufox') { camoufoxHintEl.hidden = true; return; }
  camoufoxHintEl.hidden = false;
  camoufoxHintEl.textContent = 'Đang kiểm tra tình trạng engine Camoufox trên máy này…';
  try {
    const availability = await window.api.camoufoxInstallStatus();
    if (fieldBrowserEngine.value !== 'camoufox') return; // selection changed meanwhile
    camoufoxHintEl.textContent = availability.alreadyInstalled
      ? 'Engine Camoufox đã cài và xác minh trên máy này: khi lưu hồ sơ, ứng dụng sẽ thử cấp một danh tính đã ghim cho hồ sơ.'
      : availability.available
        ? 'Máy này chưa cài Camoufox nhưng đã có bản được LHM ký để cài. Bạn vẫn tạo hồ sơ được ngay (chưa có danh tính đã ghim), hoặc mở hộp thoại "Engine" để cài trước rồi tạo hồ sơ sau.'
        : availability.runtime?.manualReady
          ? 'Engine Camoufox đã được xác minh; ứng dụng sẽ thử cấp danh tính khi lưu hồ sơ.'
          : 'Máy này chưa có engine Camoufox đã kiểm chứng: hồ sơ có thể tạo nhưng chưa thể mở khi chưa cấp được danh tính. Mở hộp thoại "Engine" để kiểm tra.';
  } catch (_) {
    camoufoxHintEl.textContent = 'Không kiểm tra được tình trạng engine Camoufox. Hồ sơ vẫn tạo được; kết quả cấp danh tính sẽ được thông báo sau khi lưu.';
  }
}

// Init
window.addEventListener('DOMContentLoaded', async () => {
  setupTabs();
  setupEventListeners();
  await loadProfiles();
  await refreshApiStatus();
  await refreshBehaviorAlerts();
  startStatusPoller();
  setInterval(() => refreshBehaviorAlerts().catch(console.error), 5000);
});

function setupTabs() {
  document.querySelectorAll('.tabs').forEach(tabContainer => {
    const btns = tabContainer.querySelectorAll('.tab-btn');
    btns.forEach(btn => {
      btn.addEventListener('click', () => {
        btns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const parent = tabContainer.parentElement;
        const targetId = btn.getAttribute('data-tab');
        parent.querySelectorAll('.tab-content').forEach(content => {
          content.classList.toggle('active', content.id === targetId);
        });
      });
    });
  });
}

async function refreshApiStatus() {
  const state = await window.api.getApiStatus();
  apiEnabled = state.enabled;
  document.getElementById('stat-api').textContent = state.enabled ? '127.0.0.1:' + state.port : 'Đang tắt';
  document.getElementById('btn-api-toggle').textContent = state.enabled ? 'API: Bật' : 'API: Tắt';
  document.getElementById('btn-api-copy').style.display = state.enabled ? '' : 'none';
  cdpEnabled = state.cdpEnabled === true;
  const cdpButton = document.getElementById('btn-cdp-toggle');
  cdpButton.style.display = state.enabled ? '' : 'none';
  cdpButton.textContent = cdpEnabled ? 'Tự động hoá (CDP): Bật' : 'Tự động hoá (CDP): Tắt';
}

const behaviorActions = {
  profile_open: 'Mở hồ sơ',
  profile_close: 'Đóng hồ sơ',
  profile_save: 'Lưu hồ sơ',
  profile_delete: 'Xóa hồ sơ'
};
function behaviorDate(at) {
  return new Date(at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function renderBehaviorRows(containerId, data, builder) {
  const container = document.getElementById(containerId);
  container.replaceChildren();
  if (!data.length) {
    const empty = document.createElement('p');
    empty.className = 'behavior-empty';
    empty.textContent = containerId === 'behavior-alert-list' ? 'Chưa phát hiện thao tác lặp vượt ngưỡng.' : 'Chưa ghi nhận hoạt động.';
    container.appendChild(empty);
    return;
  }
  for (const item of data) container.appendChild(builder(item));
}
function makeBehaviorAlert(alertItem) {
  const row = document.createElement('div');
  row.className = 'behavior-alert-item ' + (alertItem.level === 'high' ? 'is-high' : 'is-medium');
  const title = document.createElement('strong');
  title.textContent = (alertItem.level === 'high' ? 'Cần kiểm tra' : 'Chú ý') +
    ' · ' + alertItem.count + ' lần / 10 phút';
  const detail = document.createElement('p');
  detail.textContent = alertItem.message;
  const meta = document.createElement('small');
  meta.textContent = (alertItem.profileId || 'Tất cả hồ sơ') + ' · ' + behaviorDate(alertItem.latestAt);
  row.append(title, detail, meta);
  return row;
}
function makeBehaviorEvent(event) {
  const row = document.createElement('div');
  row.className = 'behavior-event-item';
  const action = document.createElement('span');
  action.textContent = behaviorActions[event.action] || 'Thao tác';
  const meta = document.createElement('small');
  meta.textContent = event.profileId + ' · ' + (event.source === 'api' ? 'Local API' : 'Thủ công') + ' · ' + behaviorDate(event.at);
  row.append(action, meta);
  return row;
}
async function refreshBehaviorAlerts() {
  const report = await window.api.getBehaviorReport();
  const trigger = document.getElementById('btn-behavior-alert');
  const counter = document.getElementById('behavior-alert-count');
  counter.textContent = String(report.alertCount);
  counter.hidden = report.alertCount === 0;
  trigger.classList.toggle('has-warning', report.alertCount > 0);
  document.getElementById('behavior-level').textContent =
    report.level === 'high' ? 'Cần kiểm tra' : report.level === 'medium' ? 'Chú ý' : 'Chưa vượt ngưỡng';
  document.getElementById('behavior-activities').textContent = String(report.activities10m);
  document.getElementById('behavior-profiles').textContent = String(report.profileCount10m);
  renderBehaviorRows('behavior-alert-list', report.alerts, makeBehaviorAlert);
  renderBehaviorRows('behavior-event-list', report.recentEvents.slice(0, 20), makeBehaviorEvent);

  const current = new Set(report.alerts.map(a => a.code + ':' + a.profileId + ':' + a.latestAt));
  if (behaviorInitialized && report.alertCount > 0 &&
      report.alerts.some(a => !behaviorAlertsSeen.has(a.code + ':' + a.profileId + ':' + a.latestAt))) {
    const notice = document.getElementById('behavior-inline-notice');
    notice.textContent = 'Có thao tác lặp lại bất thường trong phần mềm. Mở “Cảnh báo hành vi” để kiểm tra.';
    notice.hidden = false;
  }
  behaviorInitialized = true;
  behaviorAlertsSeen = current;
}

function setupEventListeners() {
  fieldFpMode.addEventListener('change', () => {
    const native = fieldFpMode.value === 'native';
    fpCustomFields.hidden = false;
    if (native) {
      currentGeneratedFP = { mode: 'native' };
    } else {
      window.api.generateFingerprint({ os: fieldFpOs.value }).then(applyFingerprintToForm).catch(console.error);
    }
    fpAuditResults.textContent = 'Cấu hình đã thay đổi. Nhấn Kiểm tra cấu hình để xem cảnh báo.';
    renderProfileSignalCoverage();
  });
  document.getElementById('btn-fp-inspect').addEventListener('click', async () => {
    fpAuditResults.textContent = 'Đang chẩn đoán...';
    try {
      const audit = await window.api.inspectFingerprint({
        engine:fieldBrowserEngine.value==='chromium'?'chromium':'gecko',
        fingerprint:selectedFingerprintConfig()
      });
      fpAuditResults.replaceChildren();
      const title = document.createElement('div');
      title.className = 'fp-audit-summary';
      title.textContent = audit.mode === 'native'
        ? 'Thông số gốc — không cần giả lập UA/Canvas'
        : 'Tùy chỉnh thử nghiệm — ' + audit.warningCount + ' cảnh báo';
      fpAuditResults.append(title);
      for (const issue of audit.issues) {
        const row = document.createElement('div');
        row.className = 'fp-audit-item ' + issue.level;
        row.textContent = (issue.level === 'warning' ? '' : '') + issue.message;
        fpAuditResults.append(row);
      }
      const footer = document.createElement('p');
      footer.textContent = audit.explanation;
      fpAuditResults.append(footer);
    } catch (error) { fpAuditResults.textContent = 'Kiểm tra thất bại: ' + error.message; }
  });
  fieldBrowserEngine.addEventListener('change', () => {
    const gecko = fieldBrowserEngine.value !== 'chromium';
    geckoPathControl.hidden = fieldBrowserEngine.value !== 'gecko';
    fpCustomFields.hidden = false;
    updateSitePermissionsControl();
    updateCamoufoxFormHint();
    renderProfileSignalCoverage();
  });
  fieldBlockSitePermissions.addEventListener('change', updateSitePermissionsControl);
  for (const control of [fieldProxyType, fieldProxyHost, fieldProxyPort]) {
    control.addEventListener('change', renderProfileSignalCoverage);
  }
  document.getElementById('btn-behavior-alert').addEventListener('click', async () => {
    await refreshBehaviorAlerts();
    document.getElementById('behavior-inline-notice').hidden = true;
    openModal(document.getElementById('modal-behavior'));
  });
  document.getElementById('btn-close-behavior').addEventListener('click', () =>
    closeModal(document.getElementById('modal-behavior')));
  document.getElementById('btn-behavior-done').addEventListener('click', () =>
    closeModal(document.getElementById('modal-behavior')));
  document.getElementById('btn-refresh-behavior').addEventListener('click', refreshBehaviorAlerts);

  document.getElementById('btn-api-toggle').addEventListener('click', async () => {
    try {
      await window.api.setApiEnabled(!apiEnabled);
      await refreshApiStatus();
      alert(apiEnabled ? 'Đã bật API chỉ trên máy này. Dùng nút Sao chép API Key để kết nối.' : 'Local API đã tắt.');
    } catch (error) { alert('Không thể thay đổi API: ' + error.message); }
  });
  document.getElementById('btn-cdp-toggle').addEventListener('click', async () => {
    if (!cdpEnabled && !confirm('Bật cổng tự động hoá (CDP) cho Puppeteer/Selenium/Playwright?\n\n' +
      'Cổng này KHÔNG có mật khẩu: trong lúc hồ sơ Chromium đang mở, mọi chương trình trên máy ' +
      '(kể cả tài khoản Windows khác trên cùng máy RDP/VPS) đọc được cookie và đăng nhập của hồ sơ đó.\n\n' +
      'Chỉ bật trên máy riêng của bạn và tắt khi không dùng.')) return;
    try {
      await window.api.setCdpEnabled(!cdpEnabled);
      await refreshApiStatus();
      alert(cdpEnabled ? 'Đã bật Tự động hoá (CDP). Áp dụng cho hồ sơ mở từ bây giờ.' :
        'Đã tắt Tự động hoá (CDP). Hồ sơ đang mở vẫn giữ cổng cho tới khi đóng lại.');
    } catch (error) { alert('Không thể thay đổi Tự động hoá (CDP): ' + error.message); }
  });
  document.getElementById('btn-api-copy').addEventListener('click', async () => {
    try { await window.api.copyApiKey(); alert('Đã sao chép API Key vào clipboard. Không chia sẻ với người khác.'); }
    catch (error) { alert('Không sao chép được API Key: ' + error.message + '\nKiểm tra Local API đang bật rồi thử lại.'); }
  });
  // Proxy Type Toggle
  fieldProxyType.addEventListener('change', () => {
    proxyFields.style.display = fieldProxyType.value === 'direct' ? 'none' : 'block';
  });

  // Modal Open / Close
  btnCreateProfile.addEventListener('click', () => openProfileModal());
  document.getElementById('empty-state-create')?.addEventListener('click', () => btnCreateProfile.click());
  const bulkModal = document.getElementById('modal-bulk-create');
  const bulkButton = document.getElementById('btn-bulk-create');
  const bulkSubmit = document.getElementById('bulk-create-submit');
  bulkButton.addEventListener('click', () => openModal(bulkModal));
  for (const id of ['bulk-create-close','bulk-create-cancel'])
    document.getElementById(id).addEventListener('click', () => closeModal(bulkModal));
  bulkSubmit.addEventListener('click', async () => {
    bulkSubmit.disabled = true;
    try {
      const response = await window.api.bulkCreateProfiles({
        namePrefix: document.getElementById('bulk-create-prefix').value,
        count: Number(document.getElementById('bulk-create-count').value),
        group: document.getElementById('bulk-create-group').value,
        engine: document.getElementById('bulk-create-engine').value,
        startUrls: parseStartupUrls(document.getElementById('bulk-create-urls').value),
        tags: parseTags(document.getElementById('bulk-create-tags').value)
      });
      closeModal(bulkModal);
      await loadProfiles();
      alert('Đã tạo ' + response.count + ' hồ sơ mới, có phiên độc lập.');
    } catch (error) { alert('Không thể tạo nhanh: ' + error.message); }
    finally { bulkSubmit.disabled = false; }
  });
  btnCloseModal.addEventListener('click', () => closeModal(modalProfile));
  btnCancelModal.addEventListener('click', () => closeModal(modalProfile));

  btnOpenRPA.addEventListener('click', () => openModal(modalRPA));
  btnCloseRPA.addEventListener('click', () => closeModal(modalRPA));

  // Randomize Fingerprint
  btnRandomFP.addEventListener('click', async () => {
    const os = fieldFpOs.value || 'Windows';
    try {
      const fp = await window.api.generateFingerprint({ os });
      applyFingerprintToForm(fp);
      const titleEl = document.getElementById('fp-readiness-title');
      if (titleEl) {
        titleEl.textContent = 'Đã tạo bộ thông số';
        setTimeout(() => {
          if (titleEl) titleEl.textContent = 'Cấu hình trình duyệt';
        }, 2500);
      }
    } catch (err) { console.error('Lỗi tạo vân tay:', err); }
  });

  // Test Proxy
  btnTestProxy.addEventListener('click', async () => {
    proxyTestResult.textContent = 'Đang kiểm tra kết nối & độ sạch IP...';
    proxyTestResult.className = 'test-result';
    const proxyConfig = {
      type: fieldProxyType.value,
      host: fieldProxyHost.value.trim(),
      port: fieldProxyPort.value.trim(),
      user: fieldProxyUser.value.trim(),
      pass: fieldProxyPass.value.trim()
    };
    const res = await window.api.checkProxy(proxyConfig);
    let collisionNote = '';
    if (res.verified && res.ip && window.api.checkIpCollision) {
      try {
        const col = await window.api.checkIpCollision({ ip: res.ip, profileId: fieldId.value });
        if (col && col.collision) {
          collisionNote = `\n🚨 CẢNH BÁO TRÙNG IP CŨ: IP thoát (${res.ip}) ĐÃ TỪNG ĐƯỢC DÙNG bởi hồ sơ: "${col.names.join(', ')}"! Dùng lại IP cũ này có rủi ro liên kết tài khoản giữa các hồ sơ. Khuyến nghị dùng IP riêng biệt!\n`;
        }
      } catch (_) {}
    }
    const dupProfile = allProfiles.find(p => p.id !== fieldId.value && p.proxy &&
      p.proxy.host === proxyConfig.host && Number(p.proxy.port) === Number(proxyConfig.port));
    if (dupProfile) {
      collisionNote += `\n⚠️ CẢNH BÁO TRÙNG PROXY: Host & Port này đang trùng với hồ sơ "${dupProfile.name}". Dùng chung proxy sẽ làm lộ liên kết giữa các tài khoản!\n`;
    }
    if (['success', 'verified', 'warning'].includes(res.status)) {
      proxyTestResult.className = res.status === 'warning' ? 'test-result error' : 'test-result success';
      let qInfo = '';
      if (res.quality) {
        const qBadge = res.quality.riskLevel === 'clean' ? '🟢 SẠCH' : res.quality.riskLevel === 'warning' ? '🟡 CẢNH BÁO' : '🔴 RỦI RO CAO';
        qInfo = `\n[Độ sạch IP: ${qBadge} (${res.quality.score}/100)] Loại: ${res.quality.category} · Nhà mạng: ${res.quality.isp || 'N/A'} (${res.quality.country || ''}) · Múi giờ: ${res.quality.timezone || 'N/A'}\nĐánh giá: ${res.quality.message}`;
        if (res.quality.timezone && fieldNotes && !fieldNotes.value.includes('Múi giờ IP:')) {
          const sep = fieldNotes.value ? '\n' : '';
          fieldNotes.value = fieldNotes.value + `${sep}[IP Info] Quốc gia: ${res.quality.country || ''} | Múi giờ IP: ${res.quality.timezone} | Loại: ${res.quality.category}`;
        }
      }
      proxyTestResult.textContent = collisionNote + (res.status === 'warning' ? `${res.message} IP: ${res.ip}` : res.status === 'verified' ? `${res.message} Proxy IP: ${res.ip}${res.directIp ? ' | IP máy: ' + res.directIp : ''} (${res.latency}ms)` : `IP trực tiếp: ${res.ip} (${res.latency}ms)`) + qInfo;
    } else {
      proxyTestResult.className = 'test-result error';
      proxyTestResult.textContent = `Lỗi: ${res.message}`;
    }
  });

  // Ads Presets 1-Click
  const ADS_PRESETS = {
    'google-ads': {
      prefix: 'Google Ads',
      group: 'Google Ads',
      tags: 'Google Ads, Search, PMax',
      startUrls: ['https://ads.google.com/', 'https://mail.google.com/', 'https://myaccount.google.com/'],
      engine: 'gecko',
      adStatus: 'active'
    },
    'facebook-ads': {
      prefix: 'Facebook Ads',
      group: 'Facebook Ads',
      tags: 'Facebook Ads, BM, Via',
      startUrls: ['https://www.facebook.com/', 'https://adsmanager.facebook.com/', 'https://business.facebook.com/select', 'https://www.facebook.com/accountquality'],
      engine: 'gecko',
      adStatus: 'warming'
    },
    'google-mcc': {
      prefix: 'Google MCC',
      group: 'Google MCC',
      tags: 'Google MCC, Agency, GA4',
      startUrls: ['https://ads.google.com/aw/overview', 'https://analytics.google.com/', 'https://tagmanager.google.com/'],
      engine: 'gecko',
      adStatus: 'active'
    },
    'google-gmc': {
      prefix: 'GMC Shopping',
      group: 'Google Shopping',
      tags: 'GMC, Shopping',
      startUrls: ['https://merchants.google.com/', 'https://ads.google.com/'],
      engine: 'gecko',
      adStatus: 'active'
    },
    'meta-pixel': {
      prefix: 'Meta Pixel',
      group: 'Meta Pixel',
      tags: 'Meta Pixel, CAPI',
      startUrls: ['https://business.facebook.com/events_manager2', 'https://adsmanager.facebook.com/'],
      engine: 'gecko',
      adStatus: 'active'
    }
  };

  document.querySelectorAll('.lhm-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = ADS_PRESETS[btn.dataset.preset];
      if (!p) return;
      if (!fieldId.value || /^Profile_\d+$/.test(fieldName.value.trim())) {
        fieldName.value = `${p.prefix}_${allProfiles.length + 1}`;
      }
      fieldGroup.value = p.group;
      fieldTags.value = p.tags;
      fieldStartUrl.value = p.startUrls.join('\n');
      fieldBrowserEngine.value = p.engine;
      fieldBrowserEngine.dispatchEvent(new Event('change'));
      if (fieldAdStatus) fieldAdStatus.value = p.adStatus;
      document.querySelectorAll('.lhm-preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  if (btnAdsHub && modalAdsHub) {
    btnAdsHub.addEventListener('click', () => openModal(modalAdsHub));
    btnCloseAdsHub?.addEventListener('click', () => closeModal(modalAdsHub));
    btnDoneAdsHub?.addEventListener('click', () => closeModal(modalAdsHub));
    btnAdsHubOpenGuard?.addEventListener('click', () => {
      closeModal(modalAdsHub);
      document.getElementById('btn-ads-launch-guard')?.click();
    });
  }

  // Save Profile
  btnSaveProfile.addEventListener('click', async () => {
    const name = fieldName.value.trim();
    if (!name) {
      alert('Vui lòng nhập tên Profile');
      return;
    }
    if (!supportsSitePermissions() && fieldBlockSitePermissions.checked) {
      alert('Camoufox chưa hỗ trợ tùy chọn này. Bỏ dấu chọn ở tab Thông tin hoặc đổi trình duyệt trước khi lưu.');
      return;
    }

    const [scrW, scrH] = fieldFpScreen.value.split('x').map(Number);
    const profile = {
      id: fieldId.value || undefined,
      name,
      engine:fieldBrowserEngine.value==='chromium'?'chromium':'gecko',
      engine_type:fieldBrowserEngine.value==='gecko'?'firefox':fieldBrowserEngine.value,
      group: fieldGroup.value.trim() || 'Default',
      adStatus: fieldAdStatus ? fieldAdStatus.value : 'active',
      startUrls: parseStartupUrls(fieldStartUrl.value),
      tags: parseTags(fieldTags.value),
      notes: fieldNotes.value.trim(),
      proxy: {
        type: fieldProxyType.value,
        host: fieldProxyHost.value.trim(),
        port: fieldProxyPort.value.trim(),
        user: fieldProxyUser.value.trim(),
        pass: fieldProxyPass.value.trim()
      },
      // Keep a verified, pinned Camoufox identity on ordinary metadata edits.
      // Never copy that identity when changing engines or creating a profile.
      fingerprint: fieldBrowserEngine.value === 'camoufox' && fieldFpMode.value === 'native'
        ? (profileCoverageOriginalEngine === 'camoufox' && currentGeneratedFP?.mode === 'native'
          ? currentGeneratedFP : {mode:'native'})
        : selectedFingerprintConfig()
    };
    if (fieldBlockSitePermissions.checked || profileSitePermissionsManaged) {
      profile.blockSitePermissions = fieldBlockSitePermissions.checked;
    }

    const original = allProfiles.find(item => item.id === profile.id);
    if (original?.requiresProxySetup && profile.proxy.type === 'direct') {
      if (!confirm('Hồ sơ này cần kiểm tra kết nối sau khi khôi phục. Dùng kết nối trực tiếp sẽ gửi lưu lượng qua mạng hiện tại, không qua proxy. Bạn có muốn dùng kết nối trực tiếp không?')) return;
      profile.requiresProxySetup = false;
    }

    if (profile.proxy && profile.proxy.type !== 'direct' && profile.proxy.host) {
      const dup = allProfiles.find(p => p.id !== profile.id && p.proxy &&
        p.proxy.host === profile.proxy.host && Number(p.proxy.port) === Number(profile.proxy.port));
      if (dup) {
        if (!confirm('CẢNH BÁO: Proxy này (' + profile.proxy.host + ':' + profile.proxy.port + ') đang được dùng bởi hồ sơ "' + dup.name + '".\n\nDùng chung IP proxy sẽ khiến Google/Meta liên kết các tài khoản quảng cáo với nhau.\n\nBạn có chắc chắn muốn lưu cấu hình này không?')) {
          return;
        }
      }
    }
    const isCreate = !fieldId.value;
    let savedProfile = null;
    try {
      if (fieldBrowserEngine.value === 'gecko' && fieldGeckoPath.value.trim()) {
        await window.api.saveSettings({ geckoPath: fieldGeckoPath.value.trim() });
      }
      savedProfile = await window.api.saveProfile(profile);
    }
    catch (error) { alert('Không lưu được hồ sơ: ' + error.message); return; }
    closeModal(modalProfile);
    await loadProfiles();
    await refreshBehaviorAlerts();
    // A new Camoufox profile always gets a provisioning verdict; surface
    // it instead of closing silently (see LHMFirstRunGuide above).
    if (isCreate) {
      const notice = provisioningSaveNotice(savedProfile);
      if (notice) alert(notice);
    }
  });

  // Select only rendered profiles on the CURRENT PAGE (never hidden pages).
  document.getElementById('select-all').addEventListener('change', event => {
    const boxes = [...profileListBody.querySelectorAll('input[type="checkbox"][data-id]')];
    for (const input of boxes) {
      if (event.target.checked) selectedProfileIds.add(input.dataset.id);
      else selectedProfileIds.delete(input.dataset.id);
      input.checked = event.target.checked;
    }
    window.LHMControlTower?.updateSelection();
  });

  // Search & Filter
  // A changed query or facet starts at page 1; ordinary status refresh keeps
  // the user's current page and clamps it if records have been removed.
  const searchFromFirstPage = () => { profilePage = 1; renderProfiles(); };
  searchInput.addEventListener('input', searchFromFirstPage);
  filterGroup.addEventListener('change', searchFromFirstPage);
  filterTag.addEventListener('change', searchFromFirstPage);
  filterEngine.addEventListener('change', searchFromFirstPage);
  filterProxy.addEventListener('change', searchFromFirstPage);
  filterStatus.addEventListener('change', searchFromFirstPage);
  pageSizeControl.addEventListener('change', () => {
    const size = Number(pageSizeControl.value);
    if (!window.LHMProfilePagination.SIZE_OPTIONS.includes(size)) return;
    profilePageSize = size;
    profilePage = 1;
    renderProfiles();
  });
  pagePrev.addEventListener('click', () => {
    profilePage = Math.max(1, profilePage - 1);
    renderProfiles();
  });
  pageNext.addEventListener('click', () => {
    profilePage += 1;
    renderProfiles();
  });
  btnRefresh.addEventListener('click', loadProfiles);
}

function openModal(modal) {
  modal.classList.add('open');
}

function closeModal(modal) {
  modal.classList.remove('open');
}

async function openProfileModal(existingProfile = null) {
  proxyTestResult.textContent = '';
  const settings = await window.api.getSettings();
  fieldGeckoPath.value = settings.geckoPath || '';
  profileSitePermissionsManaged = typeof existingProfile?.blockSitePermissions === 'boolean';
  fieldBlockSitePermissions.checked = existingProfile?.blockSitePermissions === true;
  profileCoverageOriginalEngine = existingProfile
    ? (existingProfile.engine_type === 'camoufox' ? 'camoufox' : existingProfile.engine === 'gecko' ? 'gecko' : 'chromium') : null;
  if (existingProfile) {
    document.getElementById('modal-title').textContent = 'Sửa hồ sơ';
    fieldId.value = existingProfile.id;
    fieldBrowserEngine.value=(existingProfile.engine_type==='camoufox'||
      !existingProfile.engine_type&&existingProfile.engine==='gecko'&&
      settings.geckoProvider==='camoufox')?
      'camoufox':existingProfile.engine==='gecko'?'gecko':'chromium';
    fieldName.value = existingProfile.name;
    fieldGroup.value = existingProfile.group || 'Default';
    fieldStartUrl.value = (existingProfile.startUrls || [existingProfile.startUrl || 'https://ads.google.com/']).join('\n');
    fieldTags.value = (existingProfile.tags || []).join(', ');
    if (fieldAdStatus) fieldAdStatus.value = existingProfile.adStatus || 'active';
    fieldNotes.value = existingProfile.notes || '';

    const pxy = existingProfile.proxy || {};
    fieldProxyType.value = pxy.type || 'direct';
    fieldProxyHost.value = pxy.host || '';
    fieldProxyPort.value = pxy.port || '';
    fieldProxyUser.value = pxy.user || '';
    fieldProxyPass.value = pxy.pass || '';
    proxyFields.style.display = fieldProxyType.value === 'direct' ? 'none' : 'block';

    currentGeneratedFP = existingProfile.fingerprint || { mode: 'native' };
    if (currentGeneratedFP.mode !== 'native') applyFingerprintToForm(currentGeneratedFP);
    setFingerprintMode(currentGeneratedFP.mode === 'native' ? 'native' : 'experimental');
  } else {
    document.getElementById('modal-title').textContent = 'Tạo hồ sơ mới';
    fieldId.value = '';
    fieldBrowserEngine.value = 'gecko';
    fieldName.value = `Profile_${allProfiles.length + 1}`;
    fieldGroup.value = 'Google Ads';
    fieldStartUrl.value = 'https://ads.google.com/';
    fieldTags.value = 'Google Ads';
    if (fieldAdStatus) fieldAdStatus.value = 'active';
    document.querySelectorAll('.lhm-preset-btn').forEach(b => b.classList.remove('active'));
    fieldNotes.value = '';
    fieldProxyType.value = 'direct';
    proxyFields.style.display = 'none';

    currentGeneratedFP = { mode: 'native' };
    setFingerprintMode('native');
    window.api.generateFingerprint({ os: 'Windows' }).then(fp => {
      applyFingerprintToForm(fp);
    }).catch(() => {
      fieldFpOs.value = 'Windows';
      fieldFpScreen.value = '1920x1080';
      fieldFpCores.value = '8';
      fieldFpMemory.value = '8';
      fieldFpGpu.value = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)';
      fieldFpCanvas.checked = true;
      fieldFpAudio.checked = true;
      fieldFpWebrtc.checked = true;
    });
  }
  geckoPathControl.hidden = fieldBrowserEngine.value !== 'gecko';
  updateSitePermissionsControl();
  fieldFpMode.disabled = false;
  fpCustomFields.hidden = false;
  await window.LHMProxyCenter?.refreshPresets(existingProfile?.proxy || null);
  updateCamoufoxFormHint();
  renderProfileSignalCoverage();
  // Always start on the first tab with the name ready to type; the dialog
  // used to reopen on whichever tab was left open last time.
  modalProfile.querySelector('.tab-btn[data-tab="tab-general"]')?.click();
  openModal(modalProfile);
  requestAnimationFrame(() => { fieldName.focus(); if (!existingProfile) fieldName.select(); });
}

function parseStartupUrls(value) {
  return value.split(/\r?\n/).map(url => url.trim()).filter(Boolean);
}
function parseTags(value) {
  return value.split(',').map(tag => tag.trim()).filter(Boolean);
}
function selectedFingerprintConfig() {
  const [width,height] = (fieldFpScreen.value || '1920x1080').split('x').map(Number);
  const isExp = fieldFpMode.value === 'experimental';
  return {
    ...(currentGeneratedFP || {}),
    mode: isExp ? 'experimental' : 'native',
    os: fieldFpOs.value || 'Windows',
    userAgent: fieldFpUa.value.trim(),
    hardwareConcurrency: Number(fieldFpCores.value || 8),
    deviceMemory: Number(fieldFpMemory.value || 8),
    screen: { width: width || 1920, height: height || 1080, availWidth: width || 1920, availHeight: (height || 1080) - 40, colorDepth: 24 },
    webgl: currentGeneratedFP?.webgl || {
      vendor: 'Google Inc. (NVIDIA)',
      renderer: fieldFpGpu.value || 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
    },
    canvasNoiseSeed: fieldFpCanvas.checked ? (Number(currentGeneratedFP?.canvasNoiseSeed) || 1) : 0,
    audioNoiseSeed: fieldFpAudio.checked ? (Number(currentGeneratedFP?.audioNoiseSeed) || 1) : 0,
    webrtc: fieldFpWebrtc.checked ? 'spoof' : 'real'
  };
}
function setFingerprintMode(mode) {
  fieldFpMode.value = mode === 'native' ? 'native' : 'experimental';
  fpCustomFields.hidden = false;
  fpAuditResults.textContent = 'Nhấn Kiểm tra cấu hình để xem phân tích.';
  renderProfileSignalCoverage();
}

function applyFingerprintToForm(fp) {
  currentGeneratedFP = fp;
  fieldFpOs.value = fp.os || 'Windows';
  fieldFpUa.value = fp.userAgent || '';
  fieldFpGpu.value = `${fp.webgl?.renderer || 'Intel/NVIDIA GPU'}`;
  fieldFpCores.value = String(fp.hardwareConcurrency || 8);
  fieldFpMemory.value = String(fp.deviceMemory || 8);

  const scr = fp.screen || {};
  const resStr = `${scr.width || 1920}x${scr.height || 1080}`;
  if (['1920x1080', '2560x1440', '1536x864', '1440x900'].includes(resStr)) {
    fieldFpScreen.value = resStr;
  } else {
    fieldFpScreen.value = '1920x1080';
  }

  fieldFpCanvas.checked = (fp.canvasNoiseSeed !== 0);
  fieldFpAudio.checked = (fp.audioNoiseSeed !== 0);
  fieldFpWebrtc.checked = (fp.webrtc !== 'real');
  renderProfileSignalCoverage();
}

async function loadProfiles() {
  // Capture a complete snapshot; never leave profiles updated while active
  // state is stale. Older concurrent loads cannot replace newer results.
  const sequence = ++profileLoadSequence;
  profileStatusPoller?.invalidate();
  let profiles, activeList;
  try {
    [profiles, activeList] = await Promise.all([
      window.api.getProfiles(), window.api.getActiveBrowsers()
    ]);
    window.LHMProfileStatusPoller.parseActiveList(activeList);
  } catch (error) {
    if (profileStatusPoller) profileStatusPoller.markSnapshotFailed();
    else reportProfileSyncStatus('error');
    // Preserve last rendered data and selection if IPC is temporarily down.
    return false;
  }
  if (sequence !== profileLoadSequence) return false;
  allProfiles = profiles;
  const freshIds = new Set(allProfiles.map(p => p.id));
  for (const id of selectedProfileIds) if (!freshIds.has(id)) selectedProfileIds.delete(id);
  activeBrowserMap.clear();
  activeList.forEach(item => activeBrowserMap.set(item.profileId, item));

  // Populate Groups
  const groups = new Set(allProfiles.map(p => p.group || 'Default'));
  const priorGroup = filterGroup.value;
  filterGroup.innerHTML = '<option value="all">Tất cả Nhóm</option>';
  groups.forEach(g => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g;
    filterGroup.appendChild(opt);
  });

  if (groups.has(priorGroup)) filterGroup.value = priorGroup;
  const tags = new Set(allProfiles.flatMap(p => p.tags || []));
  const previousTag = filterTag.value;
  filterTag.replaceChildren(new Option('Tất cả Tag','all'));
  [...tags].sort((a,b)=>a.localeCompare(b,'vi')).forEach(tag =>
    filterTag.add(new Option(tag,tag)));
  if (tags.has(previousTag)) filterTag.value = previousTag;
  renderProfiles();
  updateStats();
  if (profileStatusPoller) profileStatusPoller.markSnapshotLoaded();
  else reportProfileSyncStatus('healthy');
  return true;
}

function updateStats() {
  statTotal.textContent = allProfiles.length;
  window.LHMProfilePanel?.refresh();
  window.LHMPremiumWorkspace?.refreshFromProfiles(allProfiles,activeBrowserMap.size);
  statActive.textContent = activeBrowserMap.size;
  document.getElementById('lhm-profiles-total').textContent = allProfiles.length;
  document.getElementById('lhm-profiles-running').textContent = activeBrowserMap.size;
}

function updateProfilePageControls(pageInfo) {
  pageControls.hidden = pageInfo.total === 0;
  pagePrev.disabled = !pageInfo.hasPrevious;
  pageNext.disabled = !pageInfo.hasNext;
  pageSizeControl.value = String(pageInfo.size);
  // Counts, not IDs/names: this status is safe for accessibility and screenshots.
  pageStatus.textContent = pageInfo.total === 0
    ? 'Không có hồ sơ khớp'
    : `Hiển thị ${pageInfo.from}–${pageInfo.to} trong ${pageInfo.total} hồ sơ · Trang ${pageInfo.page}/${pageInfo.pageCount}. Chọn tất cả chỉ áp dụng trang này.`;
}

function renderProfiles() {
  const query = searchInput.value.toLowerCase().trim();
  const selectedGroup = filterGroup.value;
  const selectedTag = filterTag.value;
  const selectedEngine = filterEngine.value;
  const selectedProxy = filterProxy.value;
  const selectedStatus = filterStatus.value;

  const filtered = allProfiles.filter(p => {
    const matchQuery = !query ||
      p.name.toLowerCase().includes(query) ||
      p.id.toLowerCase().includes(query) ||
      (p.group && p.group.toLowerCase().includes(query)) ||
      (p.tags || []).some(tag => tag.toLowerCase().includes(query)) ||
      (p.proxy?.host && p.proxy.host.toLowerCase().includes(query));

    const matchGroup = selectedGroup === 'all' || (p.group || 'Default') === selectedGroup;
    const isRunning = activeBrowserMap.has(p.id);
    const matchStatus = selectedStatus === 'all' ||
      (selectedStatus === 'running' && isRunning) ||
      (selectedStatus === 'stopped' && !isRunning) ||
      (selectedStatus === 'google-ads' && (
        (p.group && /google/i.test(p.group)) ||
        (p.tags || []).some(t => /google|gmc|mcc/i.test(t)) ||
        (p.startUrls || []).some(u => /google\.com/i.test(u))
      )) ||
      (selectedStatus === 'facebook-ads' && (
        (p.group && /facebook|meta/i.test(p.group)) ||
        (p.tags || []).some(t => /facebook|meta|via|bm/i.test(t)) ||
        (p.startUrls || []).some(u => /facebook\.com|fb\.com/i.test(u))
      ));

    const matchEngine = selectedEngine === 'all' ||
      (p.engine || 'chromium') === selectedEngine;
    const matchProxy = selectedProxy === 'all' ||
      (selectedProxy === 'direct' && (!p.proxy || p.proxy.type === 'direct')) ||
      (selectedProxy === 'proxy' && p.proxy?.type !== 'direct' && !!p.proxy?.type);
    return matchQuery && matchGroup && matchStatus && matchEngine && matchProxy &&
      (selectedTag === 'all' || (p.tags || []).includes(selectedTag));
  });

  const pageInfo = window.LHMProfilePagination.paginate(filtered, profilePage, profilePageSize);
  profilePage = pageInfo.page; // Clamp after delete, filter and background refresh.
  updateProfilePageControls(pageInfo);
  profileListBody.innerHTML = '';

  if (filtered.length === 0) {
    emptyState.style.display = 'block';
    // The static markup text describes a fresh install; when profiles
    // exist but the search/filters hide all of them, say that instead.
    const emptyTitle = emptyState.querySelector('h3');
    const emptyCopy = emptyState.querySelector('p');
    // The in-place create button (Agent 16 proposal 2b) only fits the
    // fresh-install state; in the filter-no-match state the copy already
    // tells the user to clear the search/filters instead.
    const emptyCreateBtn = document.getElementById('empty-state-create');
    if (emptyCreateBtn) emptyCreateBtn.hidden = allProfiles.length !== 0;
    if (allProfiles.length === 0) {
      if (emptyTitle) emptyTitle.textContent = 'Chưa có hồ sơ';
      if (emptyCopy) emptyCopy.textContent = 'Bấm "Tạo hồ sơ" trên thanh công cụ để tạo hồ sơ đầu tiên. ' +
        'Nếu định dùng Camoufox, hãy mở hộp thoại "Engine" trước để cài và kiểm chứng engine trên máy này.';
    } else {
      if (emptyTitle) emptyTitle.textContent = 'Không có hồ sơ nào khớp';
      if (emptyCopy) emptyCopy.textContent = 'Không có hồ sơ nào khớp từ khóa hoặc bộ lọc hiện tại. ' +
        'Thử xóa từ khóa tìm kiếm hoặc đặt các bộ lọc về "Tất cả".';
    }
    document.getElementById('select-all').checked = false;
    document.getElementById('select-all').indeterminate = false;
    window.LHMControlTower?.updateSelection();
    return;
  }
  emptyState.style.display = 'none';

  pageInfo.items.forEach(profile => {
    const isRunning = activeBrowserMap.has(profile.id);
    const activeInfo = activeBrowserMap.get(profile.id);
    const statusInfo = window.LHMProfileStatusPoller.profileStatus(activeInfo,isRunning);
    const stopPending = activeInfo?.stopping && !activeInfo.waitingForDialog;
    const fp = profile.fingerprint || {};

    const tr = document.createElement('tr');
    tr.dataset.profileId=profile.id;
    const adStatus = profile.adStatus || 'active';
    const adBadge = adStatus === 'warming' ? '<span class="lhm-ad-pill is-warming" title="Nhãn quản lý hồ sơ">Nhãn: Chuẩn bị</span>' :
      adStatus === 'billing' ? '<span class="lhm-ad-pill is-billing" title="Nhãn quản lý hồ sơ">Nhãn: Chờ thanh toán</span>' :
      adStatus === 'appeal' ? '<span class="lhm-ad-pill is-appeal" title="Nhãn quản lý hồ sơ">Nhãn: Kháng nghị</span>' :
      adStatus === 'ready' ? '<span class="lhm-ad-pill is-ready" title="Nhãn quản lý hồ sơ">Nhãn: Dự phòng</span>' :
      '<span class="lhm-ad-pill is-active" title="Nhãn quản lý hồ sơ">Nhãn: Vận hành</span>';
    tr.innerHTML = `
      <td><input type="checkbox" aria-label="Chọn hồ sơ" data-id="${escapeHtml(profile.id)}" ${selectedProfileIds.has(profile.id) ? 'checked' : ''}></td>
      <td data-table-col="id"><code class="profile-id">${escapeHtml(profile.id)}</code></td>
      <td><div class="profile-name-box"><span class="p-name">${escapeHtml(profile.name)}</span> ${adBadge}<span class="p-group">${escapeHtml(profile.group || 'Default')}</span><span class="lhm-profile-tags">${(profile.tags || []).map(tag => '<span class="lhm-profile-tag">' + escapeHtml(tag) + '</span>').join('')}</span></div></td>
      <td data-table-col="proxy"><div class="proxy-badge"><span class="proxy-primary">${profile.proxy?.type === 'direct' || !profile.proxy?.host ? 'Trực tiếp' : escapeHtml(String(profile.proxy.type || '').toUpperCase())}</span><span class="proxy-address">${profile.proxy?.type === 'direct' || !profile.proxy?.host ? 'Không sử dụng proxy' : escapeHtml(String(profile.proxy.host || '')) + ':' + escapeHtml(String(profile.proxy.port || ''))}</span></div></td>
      <td data-table-col="engine"><div class="browser-info"><span class="browser-engine">${profile.engine_type==='camoufox'?'Camoufox / Gecko':profile.engine==='gecko'?'Firefox / Gecko':'Chromium'}</span><span class="browser-meta">${escapeHtml(identityMetaText(profile))}</span></div></td>
      <td data-table-col="status"><span class="status-pill ${isRunning ? 'running' : 'stopped'}">${escapeHtml(statusInfo.label)}</span><div class="lhm-status-subtext">${escapeHtml(statusInfo.detail)}</div></td>
      <td><div class="actions-cell">
        <button type="button" class="btn btn-sm ${isRunning ? 'btn-secondary' : 'btn-primary'} btn-toggle-run" data-id="${escapeHtml(profile.id)}" ${stopPending ? 'disabled' : ''}><span data-lhm-icon="${isRunning ? 'square' : 'play'}"></span>${isRunning ? 'Dừng' : 'Mở'}</button>
        <button type="button" class="btn btn-sm btn-secondary btn-edit" data-id="${escapeHtml(profile.id)}" title="Sửa hồ sơ"><span data-lhm-icon="edit"></span>Sửa</button>
        <details class="lhm-row-more">
          <summary class="btn btn-sm btn-secondary" title="Thêm thao tác" aria-label="Thêm thao tác cho ${escapeHtml(profile.name)}">⋯</summary>
          <div class="lhm-row-menu">
            <button type="button" class="btn btn-sm btn-secondary btn-health" data-id="${escapeHtml(profile.id)}"><span data-lhm-icon="shield-check"></span>Kiểm tra cấu hình</button>
            ${profile.engine_type === 'camoufox' && !fp.identity ? '<button type="button" class="btn btn-sm btn-secondary btn-provision" data-id="' + escapeHtml(profile.id) + '" title="Cấp danh tính đã ghim cho hồ sơ Camoufox này">Cấp danh tính</button>' : ''}
            <button type="button" class="btn btn-sm btn-secondary btn-copy-rpa" data-id="${escapeHtml(profile.id)}"><span data-lhm-icon="terminal"></span>Tùy chọn RPA</button>
            <button type="button" class="btn btn-sm btn-secondary btn-delete" data-id="${escapeHtml(profile.id)}"><span data-lhm-icon="trash"></span>Xóa hồ sơ</button>
          </div>
        </details>
      </div></td>
    `;
    window.LHMIcons?.decorate(tr);

    // Selection remains stable during live status polling and filtering.
    tr.querySelector('input[type="checkbox"][data-id]').addEventListener('change', event => {
      if (event.target.checked) selectedProfileIds.add(profile.id);
      else selectedProfileIds.delete(profile.id);
      window.LHMControlTower?.updateSelection();
    });
    // Row Actions
    const btnToggle = tr.querySelector('.btn-toggle-run');
    btnToggle.addEventListener('click', async () => {
      btnToggle.disabled = true;
      const originalHtml = btnToggle.innerHTML;
      btnToggle.textContent = isRunning ? 'Đang dừng...' : '⏳ Đang mở...';
      try {
        if (isRunning) {
          const stopped = await window.api.stopBrowser(profile.id);
          if (stopped?.success && stopped.pendingExit && activeBrowserMap.get(profile.id) === activeInfo) {
            profileStatusPoller?.invalidate();
            activeBrowserMap.set(profile.id, {...activeInfo,stopping:true});
            renderProfiles();
          }
        } else {
          const licensed=await window.LHMLicenseCenter.ensureProfilesAllowed();
          if(licensed){
            const confirmed = await window.LHMLaunchReadiness.confirm(profile.id);
            if (confirmed) {
              const resourceApproval=await window.LHMResourceGuard.confirmLaunch(profile);
              if(resourceApproval.approved)await window.api.startBrowser(profile.id,{
                allowResourceReview:resourceApproval.allowResourceReview===true
              });
            }
          }
        }
      } catch (error) {
        const handled=await window.LHMLicenseCenter.handleOperationError(error);
        if(!handled)alert('Không thể mở/đóng hồ sơ: ' + error.message);
      }
      finally {
        await loadProfiles();
        btnToggle.disabled = false;
        btnToggle.innerHTML = originalHtml;
      }
      await refreshBehaviorAlerts();
    });

    tr.querySelector('.btn-health').addEventListener('click', () => window.LHMMaintenance.showHealth(profile.id));
    const btnProvision = tr.querySelector('.btn-provision');
    if (btnProvision) btnProvision.addEventListener('click', async () => {
      btnProvision.disabled = true;
      try {
        const result = await window.api.provisionCamoufoxIdentity(profile.id);
        alert(provisioningActionMessage(profile, result));
      } catch (error) {
        alert('Không cấp được danh tính cho hồ sơ "' + profile.name + '": ' + error.message + '\n' +
          'Mở hộp thoại "Engine" trên thanh công cụ để kiểm tra engine Camoufox, rồi thử lại.');
      }
      await loadProfiles();
    });
    const btnRpa = tr.querySelector('.btn-copy-rpa');
    if (profile.engine === 'gecko') {
      btnRpa.disabled = true;
      btnRpa.title = 'RPA qua Chromium CDP chưa hỗ trợ với Gecko';
    }
    btnRpa.addEventListener('click', () => {
      openModal(modalRPA);
      // Update code examples with this profile's ID
      document.querySelectorAll('#modal-rpa code').forEach(codeElem => {
        codeElem.textContent = codeElem.textContent.replace(/pb_[a-z0-9]+/g, profile.id);
      });
    });

    const btnEdit = tr.querySelector('.btn-edit');
    btnEdit.addEventListener('click', () => openProfileModal(profile));

    const btnDelete = tr.querySelector('.btn-delete');
    btnDelete.addEventListener('click', async () => {
      if (confirm(`Chuyển hồ sơ "${profile.name}" vào thùng rác 30 ngày? Bạn có thể khôi phục trong mục Thùng rác.`)) {
        await window.api.deleteProfile(profile.id);
        await loadProfiles();
        await refreshBehaviorAlerts();
      }
    });

    profileListBody.appendChild(tr);
  });
  const visible = [...profileListBody.querySelectorAll('input[type="checkbox"][data-id]')];
  const selectAll = document.getElementById('select-all');
  selectAll.checked = visible.length > 0 && visible.every(x => x.checked);
  selectAll.indeterminate = visible.some(x => x.checked) && !selectAll.checked;
  window.LHMControlTower?.updateSelection();
  window.LHMTablePreferences?.apply();
}

function reportProfileSyncStatus(state) {
  const status = document.getElementById('lhm-profile-sync-status');
  if (!status || status.dataset.state === state) return;
  status.dataset.state = state;
  status.textContent = state === 'healthy'
    ? 'Trạng thái đã đồng bộ'
    : state === 'error'
      ? 'Mất kết nối trạng thái · Làm mới để thử lại'
      : 'Đang kết nối trạng thái…';
}

function startStatusPoller() {
  if (profileStatusPoller) return;
  profileStatusPoller = window.LHMProfileStatusPoller.create({
    readActive: () => window.api.getActiveBrowsers(),
    getCurrentIds: () => [...activeBrowserMap.values()],
    onUpdate: (activeList) => {
      activeBrowserMap.clear();
      activeList.forEach(item => activeBrowserMap.set(item.profileId, item));
      renderProfiles();
      updateStats();
    },
    onStatus: reportProfileSyncStatus,
    intervalMs: 2000
  });
  profileStatusPoller.start();
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
