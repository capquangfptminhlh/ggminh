'use strict';

const api = window.lhm;
const byId = id => document.getElementById(id);
const browserNames = Object.freeze({
  chrome: 'Google Chrome', edge: 'Microsoft Edge', firefox: 'Mozilla Firefox', camoufox: 'Camoufox'
});
const camoufoxOption = document.querySelector('#profileBrowser option[value="camoufox"]');
const camoufoxState = byId('camoufoxState');
const camoufoxInstall = byId('camoufoxInstall');
const importCamoufox = byId('importCamoufox');
let importingCamoufox = false;
const dateFormatter = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium' });
const list = byId('profileList');
const selectAllProfiles = byId('selectAllProfiles');
const bulkToolbar = byId('bulkToolbar');
const bulkGroupDialog = byId('bulkGroupDialog');
const bulkGroupForm = byId('bulkGroupForm');
const bulkGroupName = byId('bulkGroupName');
const bulkGroupFeedback = byId('bulkGroupFeedback');
const selectedProfiles = new Set();
let selectableProfiles = new Set();
let bulkApplying = new Set();
let bulkGroupTargets = [];
const search = byId('searchProfiles');
const groupFilter = byId('groupFilter');
const browserFilter = byId('browserFilter');
const profileSort = byId('profileSort');
const profileOrder = new Intl.Collator('vi-VN', {numeric:true, sensitivity:'base'});
const activityList = byId('activityList');
const activityFilter = byId('activityFilter');
const activityDate = new Intl.DateTimeFormat('vi-VN', {dateStyle:'short', timeStyle:'short'});
const activityPageSize = 12;
const profileDialog = byId('profileDialog');
const profileName = byId('profileName');
const profileBrowser = byId('profileBrowser');
const profileRoute = byId('profileRoute');
function showProfileNetwork() {
  const enabled = profileBrowser.value === 'camoufox';
  byId('profileNetwork').hidden = !enabled;
  const active = enabled && profileRoute.value !== 'direct';
  byId('profileEndpoint').hidden = !active;
  for (const id of ['profileHost','profilePort']) {
    byId(id).disabled = !active;
    byId(id).required = active;
  }
}
profileBrowser.addEventListener('change',showProfileNetwork);
profileRoute.addEventListener('change',showProfileNetwork);
const profileUrl = byId('profileUrl');
const adsCustomerId = byId('adsCustomerId');
const adsLaunchDialog = byId('adsLaunchDialog');
const adsOverview = 'https://ads.google.com/aw/overview';
const profileGroup = byId('profileGroup');
const profileNotes = byId('profileNotes');
const profileBlock = byId('profileBlock');
const profileFeedback = byId('profileFormFeedback');
const workspaceFeedback = byId('workspaceFeedback');
const licenseFeedback = byId('licenseFeedback');
const licenseToken = byId('licenseToken');
const backupDialog = byId('backupDialog');
const backupPassword = byId('backupPassword');
const backupSelect = byId('backupSelect');
const backupFeedback = byId('backupFeedback');
const formatBackupDate = new Intl.DateTimeFormat('vi-VN', {dateStyle:'short', timeStyle:'medium'});
const formatBackupNumber = new Intl.NumberFormat('vi-VN', {maximumFractionDigits:1});
const pending = new Set();
const profileNotices = new Map();

let snapshot = null;
let snapshotRequest = null;
let lastList = '';
let lastGroupChoices = '';
let lastActivity = '';
let activityLimit = activityPageSize;
let profileFilter = 'all';
let lastTrash = '';
let editing = null;
let activating = false;
let backupContext = null;

function text(tag, value, className = '') {
  const element = document.createElement(tag);
  element.textContent = value;
  element.className = className;
  return element;
}

function feedback(element, message, isError = false) {
  if (element.textContent !== message) element.textContent = message;
  const errorState = String(isError);
  if (element.dataset.error !== errorState) element.dataset.error = errorState;
}

function renderProfileNotice(element, notice) {
  element.hidden = !notice;
  feedback(element, notice?.message || '', notice?.isError);
}

function showProfileNotice(id, message, isError = false) {
  const notice = message ? {message, isError} : null;
  if (notice) profileNotices.set(id, notice);
  else profileNotices.delete(id);
  const element = byId('profile-notice-' + id);
  if (element) {
    renderProfileNotice(element, notice);
    if (notice && element.parentElement.matches(':focus-within')) {
      element.scrollIntoView({block:'nearest', inline:'nearest'});
    }
  }
  return notice;
}

function errorMessage(error, fallback) {
  return error?.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '—' : dateFormatter.format(date);
}

const rowIcons = {
  edit:'M4 16 16.5 3.5a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1zM14.5 5.5l4 4',
  inspect:'m12 2 8 3v6c0 5-3.8 8.7-8 11-4.2-2.3-8-6-8-11V5l8-3Zm-3 10 2 2 4-5',
  backup:'M3 4h18v5H3zM5 9v11h14V9M9 13h6',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6'
};
function makeButton(label, action, profile, callback, { disabled = false, danger = false } = {}) {
  const button = text('button', label, danger ? 'button danger' : 'button');
  button.type = 'button';
  button.dataset.profileId = profile.id;
  button.dataset.action = action;
  button.disabled = disabled;
  button.setAttribute('aria-label', label + ' · ' + profile.name);
  if (rowIcons[action]) {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns,'svg');
    const path = document.createElementNS(ns,'path');
    path.setAttribute('d',rowIcons[action]);
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    icon.append(path);
    button.dataset.hint = action === 'inspect' ? 'Kiểm tra lưu trữ' : label;
    button.classList.add('icon-action');
    button.replaceChildren(icon,text('span',label,'visually-hidden'));
  }
  button.addEventListener('click', callback);
  return button;
}

function displayState(session) {
  if (!session) return ['Đã đóng', ''];
  if (session.waitingForDialog) return ['Cần kiểm tra cửa sổ', 'closing'];
  if (session.stopping) return [session.slowClosing ? 'Đang đóng chậm' : 'Đang đóng', 'closing'];
  return ['Đang mở', 'open'];
}

function groupName(profile) {
  const group = profile.group?.trim();
  return !group || group === 'Default' ? '' : group;
}

function groupKey(name) {
  return name ? 'group:' + name.normalize('NFC').toLocaleLowerCase('vi-VN') : 'unassigned';
}

function searchKey(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLocaleLowerCase('vi-VN').trim();
}

function adsDestination(value) {
  try {
    const url = new URL(value);
    if (url.hostname.replace(/\.$/, '') !== 'ads.google.com') return null;
    return {valid:url.origin === 'https://ads.google.com' && !url.username && !url.password &&
      ['/', '/aw', '/aw/', '/aw/overview', '/aw/overview/'].includes(url.pathname) && !/[?#]/.test(value)};
  } catch {
    return null;
  }
}

function formatAdsId(value) {
  return /^\d{10}$/.test(value || '') ? value.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3') : '';
}

function isAdsProfile(profile) {
  return !!(profile.adsLocked || profile.adsCustomerId || adsDestination(profile.startUrl));
}

function adsLabel(profile) {
  if (profile.adsLocked) return 'Google Ads · Mã đang khóa trên Windows';
  return 'Google Ads · ' + (formatAdsId(profile.adsCustomerId) || 'Cần bổ sung mã');
}

function renderGroupChoices(profiles) {
  const groups = new Map();
  for (const profile of profiles) {
    const name = groupName(profile);
    const key = groupKey(name);
    if (!groups.has(key)) groups.set(key, name);
  }
  const choices = [...groups].sort((a, b) => profileOrder.compare(a[1], b[1]));
  const view = JSON.stringify(choices);
  if (view === lastGroupChoices) return;
  lastGroupChoices = view;

  const previous = groupFilter.value;
  const all = text('option', 'Tất cả nhóm');
  all.value = '';
  groupFilter.replaceChildren(all, ...choices.map(([key, name]) => {
    const option = text('option', name || 'Chưa phân nhóm');
    option.value = key;
    return option;
  }));
  groupFilter.value = groups.has(previous) ? previous : '';
  byId('profileGroupChoices').replaceChildren(...choices.filter(([, name]) => name).map(([, name]) => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
}

function syncBulkSelection() {
  const applying = bulkApplying.size > 0;
  const count = selectedProfiles.size;
  selectAllProfiles.disabled = applying || !selectableProfiles.size;
  selectAllProfiles.checked = count > 0 && count === selectableProfiles.size;
  selectAllProfiles.indeterminate = count > 0 && count < selectableProfiles.size;
  for (const input of list.querySelectorAll('input[data-select-profile]')) {
    input.checked = selectedProfiles.has(input.dataset.selectProfile);
    input.disabled = applying || !selectableProfiles.has(input.dataset.selectProfile);
  }
  bulkToolbar.hidden = count === 0;
  const selectionCount = byId('selectionCount');
  const label = 'Đã chọn ' + count + ' hồ sơ';
  if (selectionCount.textContent !== label) selectionCount.textContent = label;
  for (const id of ['bulkGroup','bulkTrash','clearSelection','applyBulkGroup','cancelBulkGroup']) byId(id).disabled = applying;
  bulkGroupName.disabled = applying;
  bulkGroupForm.setAttribute('aria-busy',String(applying));
}

function renderProfiles() {
  if (!snapshot) return;
  renderGroupChoices(snapshot.profiles);
  const term = searchKey(search.value);
  const group = groupFilter.value;
  const browser = browserFilter.value;
  const sort = profileSort.value;
  const sessions = new Map(snapshot.active.map(session => [session.profileId, session]));
  const profiles = snapshot.profiles.filter(profile => {
    if (profileFilter !== 'all' && sessions.has(profile.id) !== (profileFilter === 'active')) return false;
    const name = groupName(profile);
    if (group && groupKey(name) !== group || browser && profile.nativeBrowser !== browser) return false;
    if (!term) return true;
    const fields = [profile.name, name || 'Chưa phân nhóm', profile.notes ?? ''];
    if (isAdsProfile(profile)) fields.push(adsLabel(profile), profile.adsCustomerId || '');
    return searchKey(fields.join(' ')).includes(term);
  });
  profiles.sort((a, b) => {
    const recent = sort === 'recent' ? (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) : 0;
    return recent || profileOrder.compare(a.name, b.name);
  });
  const engines = new Map(snapshot.engines.map(engine => [engine.id, engine]));
  const view = JSON.stringify([profiles, snapshot.profiles.length, snapshot.active, snapshot.engines,
    [...pending], [...bulkApplying], term, profileFilter, group, browser, sort]);
  if (lastList === view) return;
  lastList = view;
  selectableProfiles = new Set(profiles.filter(profile => !sessions.has(profile.id) && !pending.has(profile.id))
    .map(profile => profile.id));
  for (const id of selectedProfiles) {
    if (!selectableProfiles.has(id)) selectedProfiles.delete(id);
  }

  const previousFocus = document.activeElement?.dataset;
  let nextFocus;
  list.replaceChildren(...profiles.map(profile => {
    const session = sessions.get(profile.id);
    const busy = pending.has(profile.id) || bulkApplying.has(profile.id);
    const engine = engines.get(profile.nativeBrowser);
    const unavailable = !engine?.available;
    const row = text('li', '', 'profile-row');
    if (busy) row.setAttribute('aria-busy', 'true');
    const identity = text('div', '', 'profile-identity');
    const ads = isAdsProfile(profile);
    const url = ads ? text('p', adsLabel(profile), 'profile-ads') : text('p', profile.startUrl, 'profile-url');
    url.title = url.textContent;
    const identityText = text('div', '', 'profile-identity-text');
    const name = text('p', profile.name, 'profile-name');
    name.title = profile.name;
    const details = text('p', '', 'profile-meta');
    const engineName = browserNames[profile.nativeBrowser];
    details.append(text('span', engineName, 'inline-browser'));
    const group = groupName(profile);
    if (group) {
      const badge = text('span', group, 'profile-group');
      badge.title = group;
      details.append(badge);
    }
    identityText.append(name,url,details);
    if (profile.notes?.trim()) {
      const note = text('p', profile.notes.trim(), 'profile-note');
      note.title = profile.notes;
      identityText.append(note);
    }
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'profile-selection';
    checkbox.dataset.selectProfile = profile.id;
    checkbox.setAttribute('aria-label', 'Chọn hồ sơ ' + profile.name);
    checkbox.checked = selectedProfiles.has(profile.id);
    checkbox.disabled = bulkApplying.size > 0 || !selectableProfiles.has(profile.id);
    identity.append(checkbox,identityText);
    const engineCell = text('div','','row-browser');
    engineCell.append(browserMark(profile.nativeBrowser,engine?.icon),
      text('span',engineName.replace(/^(Google|Microsoft|Mozilla) /,'')));
    row.append(identity,engineCell);
    const [status, tone] = displayState(session);
    const stateLabel = !session && unavailable ? 'Chưa cài trình duyệt' : status;
    const state = text('span', busy ? 'Đang xử lý' : stateLabel, 'profile-state');
    state.dataset.tone = tone;
    row.append(state);
    const controls = text('div', '', 'row-actions');
    const runAction = session ? 'stop' : 'start';
    const runLabel = session ? (session.waitingForDialog ? 'Thử đóng lại' : 'Đóng') : 'Mở';
    const run = makeButton(runLabel, runAction, profile, () => runProfileAction(profile, runAction),
      {disabled: busy || (!session && unavailable) || !!(session?.stopping && !session.waitingForDialog)});
    run.classList.add('profile-run');
    if (ads && !session) run.setAttribute('aria-haspopup', 'dialog');
    const edit = makeButton('Sửa', 'edit', profile, () => openEditor(profile), {disabled: busy || !!session || !!profile.adsLocked});
    const inspect = makeButton('Kiểm tra', 'inspect', profile, () => checkProfileStorage(profile));
    const backup = makeButton('Sao lưu', 'backup', profile, () => openBackups(profile), {disabled: busy || !!session});
    backup.setAttribute('aria-haspopup', 'dialog');
    const trash = makeButton('Bỏ vào thùng rác', 'trash', profile, () => runProfileAction(profile, 'trash'),
      {disabled: busy || !!session, danger: true});
    controls.append(run, edit, inspect, backup, trash);
    row.append(controls);
    const notice = text('p', '', 'profile-feedback feedback');
    notice.id = 'profile-notice-' + profile.id;
    notice.setAttribute('role', 'status');
    renderProfileNotice(notice, profileNotices.get(profile.id));
    row.append(notice);
    if (previousFocus?.selectProfile === profile.id && !checkbox.disabled) nextFocus = checkbox;
    if (previousFocus?.profileId === profile.id) {
      nextFocus = [run, edit, inspect, backup, trash].find(button => !button.disabled &&
        (button.dataset.action === previousFocus.action || (button === run && ['start', 'stop'].includes(previousFocus.action))));
    }
    return row;
  }));
  syncBulkSelection();
  nextFocus?.focus();
  const total = snapshot.profiles.length;
  const resultCount = byId('profileCount');
  const isFiltered = Boolean(term || group || browser) || profileFilter !== 'all';
  resultCount.textContent = isFiltered ? profiles.length + ' / ' + total + ' hồ sơ' : total + ' hồ sơ';
  resultCount.hidden = !isFiltered;
  resultCount.parentElement.hidden = !isFiltered;
  byId('totalProfileCount').textContent = total;
  const openCount = snapshot.profiles.filter(profile => sessions.has(profile.id)).length;
  byId('activeCount').textContent = openCount;
  byId('closedCount').textContent = total - openCount;
  const empty = byId('emptyProfiles');
  const emptyMessages = {
    all: 'Tạo hồ sơ đầu tiên của bạn',
    active: 'Không có hồ sơ đang mở.',
    closed: 'Không có hồ sơ đã đóng.',
  };
  byId('emptyPanel').hidden = empty.hidden = profiles.length > 0;
  byId('emptyHelp').hidden = byId('firstAds').hidden = isFiltered || total !== 0;
  document.querySelector('.profile-columns').hidden = !profiles.length;
  empty.textContent = term || group || browser ? 'Không tìm thấy hồ sơ khớp.' : emptyMessages[profileFilter];
}

function renderTrash() {
  const trash = snapshot.trash || [];
  const view = JSON.stringify([trash, [...pending]]);
  if (view === lastTrash) return;
  lastTrash = view;
  byId('trashCount').textContent = trash.length ? '(' + trash.length + ')' : '';
  byId('trashMetric').textContent = trash.length;
  byId('emptyTrash').hidden = trash.length > 0;
  byId('trashList').replaceChildren(...trash.map(profile => {
    const row = text('li', '', 'profile-row');
    const identity = document.createElement('div');
    identity.append(text('p', profile.name, 'profile-name'), text('p',
      browserNames[profile.nativeBrowser] + (profile.expiresAt ? ' · Hạn khôi phục ' + formatDate(profile.expiresAt) : ''), 'profile-meta'));
    if (isAdsProfile(profile)) identity.append(text('p', adsLabel(profile), 'profile-ads'));
    row.append(identity, makeButton('Khôi phục', 'restore', profile, () => runProfileAction(profile, 'restore'),
      { disabled: pending.has(profile.id) }));
    return row;
  }));
}

const activityActions = Object.freeze({
  'profile-created': ['profiles','Đã tạo hồ sơ'],
  'profile-updated': ['profiles','Đã cập nhật hồ sơ'],
  'profile-opened': ['sessions','Đã mở hồ sơ'],
  'profile-close-requested': ['sessions','Đã yêu cầu đóng hồ sơ'],
  'profile-trashed': ['profiles','Đã chuyển hồ sơ vào thùng rác'],
  'profile-restored': ['profiles','Đã khôi phục hồ sơ từ thùng rác'],
  'backup-created': ['backups','Đã tạo bản sao lưu'],
  'backup-restored': ['backups','Đã khôi phục bản sao lưu'],
  'backup-removed': ['backups','Đã xóa bản sao lưu'],
});

function renderActivity() {
  if (!snapshot) return;
  const entries = (snapshot.activity ?? []).filter(entry => Object.hasOwn(activityActions, entry.action));
  const category = activityFilter.value;
  const available = snapshot.activityAvailable !== false;
  const matching = category === 'all' ? entries : entries.filter(entry => activityActions[entry.action][0] === category);
  const visible = matching.slice(0, activityLimit);
  const view = JSON.stringify([visible, matching.length, category, available]);
  if (view === lastActivity) return;
  lastActivity = view;

  activityList.replaceChildren(...visible.map(entry => {
    const [category, label] = activityActions[entry.action];
    const row = text('li', '', 'activity-row');
    row.dataset.activityAction = entry.action;
    row.dataset.category = category;
    const description = text('div', '', 'activity-description');
    description.append(text('p',label,'activity-action'), text('p',entry.profileName,'muted'));
    const timestamp = new Date(entry.at);
    const time = text('time', Number.isNaN(timestamp.valueOf()) ? '—' : activityDate.format(timestamp), 'activity-time');
    if (!Number.isNaN(timestamp.valueOf())) time.dateTime = timestamp.toISOString();
    row.append(description,time);
    return row;
  }));
  const notice = byId('activityNotice');
  notice.hidden = available;
  notice.textContent = 'Tạm thời chưa ghi được nhật ký thao tác.';
  const empty = byId('activityEmpty');
  empty.hidden = matching.length > 0 || !available;
  empty.textContent = category === 'all' ? 'Chưa có thao tác hồ sơ nào.' : 'Chưa có thao tác thuộc loại đã chọn.';
  byId('activityPagination').hidden = matching.length <= visible.length;
}

function renderLicense() {
  const {license, edition} = snapshot;
  const trial = license.trialDaysLeft;
  const labels = {
    trial: Number.isFinite(trial) ? 'Dùng thử · còn ' + trial + ' ngày' : 'Đang dùng thử',
    active: 'Đã kích hoạt',
    licensed: 'Đã kích hoạt',
    blocked: 'Cần kích hoạt giấy phép',
    expired: 'Giấy phép đã hết hạn',
    invalid: 'Giấy phép không hợp lệ',
    unlicensed: 'Chưa kích hoạt'
  };
  const plans = {starter: 'Starter', pro: 'Pro', business: 'Business', trial: 'Dùng thử'};
  const blockedReasons = {
    trial_expired: 'Đã hết thời gian dùng thử',
    expired: 'Giấy phép đã hết hạn',
    invalid: 'Giấy phép không hợp lệ',
    offline_only: 'Cần giấy phép ngoại tuyến',
    clock_error: 'Kiểm tra ngày giờ trên máy'
  };
  const editionLabel = byId('edition');
  editionLabel.textContent = edition === 'qa' ? 'Bản kiểm thử' : 'Bản thương mại';
  editionLabel.hidden = false;
  const blockedReason = license.state === 'blocked' ? blockedReasons[license.reason] : null;
  const licenseState = byId('licenseState');
  licenseState.textContent = blockedReason || labels[license.state] || 'Chưa kích hoạt';
  licenseState.dataset.attention = String(!['trial', 'active', 'licensed'].includes(license.state));
  const quota = byId('quotaBar');
  const used = snapshot.profiles.length;
  const limited = Number.isFinite(license.maxProfiles) && license.maxProfiles > 0;
  byId('quotaPlan').textContent = license.state === 'licensed' || license.state === 'active'
    ? (plans[license.plan] || licenseState.textContent) : licenseState.textContent;
  byId('quotaPlan').dataset.attention = licenseState.dataset.attention;
  byId('quotaValue').textContent = limited ? used + ' / ' + license.maxProfiles : String(used);
  quota.hidden = !limited;
  if (limited) {
    quota.max = license.maxProfiles;
    quota.value = used;
  }
  byId('licensePlan').textContent = plans[license.plan] || license.plan || '—';
  byId('licenseExpires').textContent = formatDate(license.expiresAt);
  byId('licenseLimit').textContent = Number.isFinite(license.maxProfiles) ? String(license.maxProfiles) : '—';
  const installation = byId('installationId');
  if (installation.value !== (license.installationId || '')) installation.value = license.installationId || '';
  byId('copyInstallationId').disabled = !license.installationId;
  byId('activateLicense').disabled = activating;
}

function browserMark(id, icon) {
  const mark = text('span', '', 'browser-mark');
  mark.dataset.browser = id;
  mark.setAttribute('aria-hidden', 'true');
  if (id === 'camoufox') icon = 'assets/camoufox.png';
  if (icon) {
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('error', () => {
      image.remove();
      mark.classList.remove('has-icon');
    }, {once:true});
    mark.classList.add('has-icon');
    image.src = icon;
    mark.append(image);
  }
  return mark;
}

const runIsolation = byId('runIsolation');
const cancelIsolation = byId('cancelIsolation');
const isolationProgress = byId('isolationProgress');
const isolationResult = byId('isolationResult');
const isolationSteps = {
  verify:'Đang xác minh Camoufox…', start:'Đang mở hai hồ sơ tạm…',
  check:'Đang so sánh dữ liệu…', restart:'Đang mở lại hai hồ sơ tạm…',
  cleanup:'Đang dọn dữ liệu thử…', done:'Đang tổng hợp kết quả…'
};
const isolationChecks = {
  domCookie:'cookie của trang', httpCookie:'cookie HTTP',
  localStorage:'localStorage', indexedDB:'IndexedDB'
};
const isolationAvailable = ['isolationStatus','runIsolation','cancelIsolation'].every(name => typeof api[name] === 'function');
let isolationState = {status:'idle'};
let isolationPending = '';
let isolationTimer;
let isolationRequest = 0;

function renderIsolation() {
  const state = isolationState;
  const complete = state.completed === 7 && state.valuesChecked === 56 && !state.failedCheck;
  const status = state.status === 'passed' && !complete ? 'error' : state.status;
  const running = status === 'running';
  const available = camoufoxState.dataset.ready === 'true';
  const cancelling = state.cancelling || isolationPending === 'cancelIsolation';
  const completed = Number.isInteger(state.completed) && state.completed >= 0 && state.completed <= 7 ? state.completed : 0;
  const checked = Number.isInteger(state.valuesChecked) && state.valuesChecked >= 0 && state.valuesChecked <= 56 ? state.valuesChecked : 0;
  const date = Date.parse(state.finishedAt);
  const check = Object.hasOwn(isolationChecks,state.failedCheck) ? isolationChecks[state.failedCheck] : '';
  const reason = typeof state.reason === 'string' ? state.reason : '';
  const messages = {
    idle:available ? '' : 'Nhập gói Camoufox để bắt đầu.',
    running:cancelling ? 'Đang hủy và dọn dữ liệu thử…' : isolationSteps[state.stage] || 'Đang kiểm tra…',
    passed:'Đạt · Dữ liệu của hai hồ sơ thử tách biệt.',
    failed:(check ? 'Dữ liệu không khớp ở ' + check + '.' : 'Dữ liệu thử không khớp.') + ' Hãy kiểm tra lại trước khi dùng hồ sơ thật.',
    error:state.status === 'passed' ? 'Thiếu kết quả. Hãy kiểm tra lại.' : reason || 'Không thể hoàn tất kiểm tra. Hãy thử lại.',
    cancelled:'Đã hủy kiểm tra. Chưa có kết luận.'
  };
  let message = messages[status] || '';
  if (!isolationAvailable) message = 'Tính năng kiểm tra chưa có trong bản này.';
  else if (isolationPending === 'runIsolation') message = 'Đang bắt đầu…';
  else if (running && reason) message = reason;
  const summary = [];
  if (status !== 'idle' && !isolationPending) {
    if (running || completed || checked) summary.push(completed + '/7 bước',checked + '/56 giá trị đã so sánh');
    if (!running && Number.isFinite(date)) summary.push(activityDate.format(date));
  }
  runIsolation.disabled = !isolationAvailable || !available || importingCamoufox || running || !!isolationPending;
  cancelIsolation.hidden = !running;
  cancelIsolation.disabled = !!cancelling || !running;
  importCamoufox.disabled = importingCamoufox || available || running || !!isolationPending;
  isolationProgress.hidden = !running;
  if (running) isolationProgress.value = completed;
  isolationResult.dataset.status = status;
  for (const [id,value] of [['isolationMessage',message],['isolationSummary',summary.join(' · ')]]) {
    if (byId(id).textContent !== value) byId(id).textContent = value;
  }
}

async function requestIsolation(method) {
  // A status request already in flight must not undo a later cancellation.
  const request = ++isolationRequest;
  clearTimeout(isolationTimer);
  if (method !== 'isolationStatus') isolationPending = method;
  renderIsolation();
  try {
    const state = await api[method]();
    if (request !== isolationRequest) return;
    if (!state || !['idle','running','passed','failed','error','cancelled'].includes(state.status)) throw Error();
    isolationState = state;
  } catch {
    if (request !== isolationRequest) return;
    isolationState = isolationState.status === 'running'
      ? {...isolationState,reason:'Chưa nhận được trạng thái. Đang kiểm tra lại…'}
      : {status:'error',reason:'Không nhận được trạng thái kiểm tra. Hãy thử lại.'};
  } finally {
    if (request === isolationRequest) {
      isolationPending = '';
      renderIsolation();
      if (isolationState.status === 'running') {
        isolationTimer = setTimeout(() => void requestIsolation('isolationStatus'), 650);
      }
    }
  }
}

runIsolation.addEventListener('click', () => void requestIsolation('runIsolation'));
cancelIsolation.addEventListener('click', () => void requestIsolation('cancelIsolation'));

function renderEngines() {
  const engines = new Map(snapshot.engines.map(engine => [engine.id, engine]));
  const ids = [...engines.keys()];
  const count = ids.filter(id => engines.get(id)?.available).length;
  byId('browserCount').textContent = count + ' / ' + ids.length;
  byId('engineStatus').replaceChildren(...Object.entries(browserNames).filter(([id]) => id !== 'camoufox').map(([id, name]) => {
    const engine = document.createElement('li');
    const details = engines.get(id);
    const installed = details?.available === true;
    const status = text('span', installed ? 'Có sẵn' : 'Chưa cài', 'engine-availability');
    status.dataset.ready = String(installed);
    const label = text('span', '', 'engine-label');
    label.append(browserMark(id, details?.icon), text('span', name));
    engine.append(label, status);
    return engine;
  }));
  const camoufox = engines.get('camoufox');
  const available = camoufox?.available === true;
  camoufoxState.textContent = available ? 'Có sẵn' : camoufox ? 'Chưa nhập gói' : 'Chưa hỗ trợ';
  camoufoxState.dataset.ready = String(available);
  camoufoxOption.disabled = !available;
  camoufoxInstall.hidden = !camoufox;
  renderIsolation();
}

importCamoufox.addEventListener('click', async () => {
  if (importingCamoufox) return;
  const resultFeedback = byId('camoufoxFeedback');
  importingCamoufox = true;
  renderIsolation();
  camoufoxInstall.setAttribute('aria-busy', 'true');
  feedback(resultFeedback, 'Chọn gói ZIP Camoufox đã xác minh.');
  try {
    const result = await api.importCamoufox();
    feedback(resultFeedback, result.installed ? 'Đã nhập Camoufox ' + result.version + '.' : '');
    if (result.installed) await refreshAfterAction();
  } catch (error) {
    feedback(resultFeedback, errorMessage(error, 'Không thể nhập gói Camoufox.'), true);
  } finally {
    importingCamoufox = false;
    camoufoxInstall.removeAttribute('aria-busy');
    if (snapshot) renderEngines();
  }
});

function refreshSnapshot() {
  if (snapshotRequest) return snapshotRequest;
  snapshotRequest = Promise.resolve().then(() => api.snapshot()).then(value => {
    snapshot = value;
    renderProfiles();
    renderTrash();
    renderActivity();
    renderLicense();
    renderEngines();
    renderBackupControls();
    byId('newProfile').disabled = false;
    feedback(byId('connectionStatus'), 'Dữ liệu lưu trên máy');
  }).catch(error => {
    feedback(byId('connectionStatus'), errorMessage(error, 'Không thể tải hồ sơ. Đang thử lại…'), true);
  }).finally(() => {
    snapshotRequest = null;
  });
  return snapshotRequest;
}

async function refreshAfterAction() {
  await snapshotRequest;
  await refreshSnapshot();
}

byId('cancelAdsLaunch').addEventListener('click', () => adsLaunchDialog.close());
byId('confirmAdsLaunch').addEventListener('click', () => adsLaunchDialog.close('open'));

async function confirmAdsProfile(profile) {
  if (adsLaunchDialog.open) return false;
  if (profile.adsLocked) {
    showProfileNotice(profile.id, 'Hãy mở lại bằng tài khoản Windows đã lưu mã Google Ads.', true);
    return false;
  }
  const customer = formatAdsId(profile.adsCustomerId);
  if (!customer || !adsDestination(profile.startUrl)?.valid) {
    showProfileNotice(profile.id, 'Chọn Sửa để đặt trang Google Ads và bổ sung mã khách hàng trước khi mở.', true);
    return false;
  }
  byId('adsLaunchName').textContent = profile.name;
  byId('adsLaunchContext').textContent = [browserNames[profile.nativeBrowser], groupName(profile)].filter(Boolean).join(' · ');
  byId('adsLaunchCustomer').textContent = customer;
  adsLaunchDialog.returnValue = '';
  const closed = new Promise(resolve => adsLaunchDialog.addEventListener('close', resolve, {once:true}));
  adsLaunchDialog.showModal();
  await closed;
  return adsLaunchDialog.returnValue === 'open';
}

async function startReviewedProfile(id, profile) {
  if (!isAdsProfile(profile)) return api.startProfile(id);
  // The profile list may have refreshed while the user was reviewing the account.
  const fresh = await api.snapshot();
  const current = fresh.profiles.find(item => item.id === id);
  const context = ['name', 'nativeBrowser', 'group', 'startUrl', 'adsCustomerId', 'updatedAt'];
  if (!current || context.some(key => current[key] !== profile[key]) ||
      fresh.active.some(session => session.profileId === id)) {
    throw Error('Hồ sơ đã thay đổi. Hãy kiểm tra lại trước khi mở Google Ads.');
  }
  return api.startProfile(id, profile.adsCustomerId);
}

const profileActions = {
  start: { run: startReviewedProfile, done: 'Đã yêu cầu mở hồ sơ.', failed: 'Không thể mở hồ sơ.' },
  stop: { run: id => api.stopProfile(id), done: 'Đã yêu cầu đóng hồ sơ.', failed: 'Không thể đóng hồ sơ.' },
  trash: { run: id => api.trashProfile(id), done: 'Đã chuyển hồ sơ vào thùng rác.', failed: 'Không thể chuyển hồ sơ vào thùng rác.' },
  restore: { run: id => api.restoreProfile(id), done: 'Đã khôi phục hồ sơ.', failed: 'Không thể khôi phục hồ sơ.' }
};

async function checkProfileStorage(profile) {
  const request = showProfileNotice(profile.id, 'Đang kiểm tra dữ liệu hồ sơ…');
  try {
    const report = await api.inspectProfile(profile.id);
    const detail = {
      uninitialized:'Chưa có thư mục dữ liệu trình duyệt.',
      separate:'Thư mục và các đường dẫn dữ liệu chính đã kiểm tra đều riêng.',
      blocked:'Phát hiện vấn đề ở đường dẫn dữ liệu. Hãy giữ hồ sơ đóng.'
    }[report.state];
    if (profileNotices.get(profile.id) === request) {
      showProfileNotice(profile.id,detail,report.state==='blocked');
    }
  } catch (error) {
    if (profileNotices.get(profile.id) === request) {
      showProfileNotice(profile.id,errorMessage(error,'Không kiểm tra được dữ liệu hồ sơ.'),true);
    }
  }
}

async function runProfileAction(profile, action) {
  if (pending.has(profile.id)) return;
  if (action === 'start' && isAdsProfile(profile) && !await confirmAdsProfile(profile)) return;
  const command = profileActions[action];
  const hasActiveRow = action !== 'restore';
  pending.add(profile.id);
  renderProfiles();
  renderTrash();
  feedback(workspaceFeedback, '');
  if (hasActiveRow) showProfileNotice(profile.id, '');
  try {
    await command.run(profile.id, profile);
    if (action === 'start' || action === 'stop') showProfileNotice(profile.id, command.done);
    else feedback(workspaceFeedback, command.done);
    await refreshAfterAction();
  } catch (error) {
    const message = errorMessage(error, command.failed);
    if (hasActiveRow) showProfileNotice(profile.id, message, true);
    else feedback(workspaceFeedback, message, true);
  } finally {
    pending.delete(profile.id);
    renderProfiles();
    renderTrash();
  }
}

function isClosedProfile(id) {
  return snapshot?.profiles.some(profile => profile.id === id) &&
    !snapshot.active.some(session => session.profileId === id) && !pending.has(id);
}

function renderBackupControls() {
  if (!backupContext) return;
  const {id, busy, loading, backups} = backupContext;
  const closed = isClosedProfile(id);
  const disabled = !closed || busy || loading;
  byId('backupForm').setAttribute('aria-busy', String(busy || loading));
  byId('backupUnavailable').hidden = closed;
  byId('createBackup').disabled = disabled;
  backupPassword.disabled = !closed || busy;
  backupSelect.disabled = disabled || !backups.length;
  byId('restoreBackup').disabled = backupSelect.disabled;
  byId('removeBackup').disabled = backupSelect.disabled;
  byId('closeBackup').disabled = busy;
}

function renderBackupList(context, preferred = '') {
  backupSelect.replaceChildren(...context.backups.map(backup => {
    const date = new Date(backup.createdAt);
    const when = Number.isNaN(date.valueOf()) ? 'Không rõ thời điểm' : formatBackupDate.format(date);
    const meta = formatBackupNumber.format(backup.files) + ' tệp, ' +
      formatBackupNumber.format(backup.bytes / 1024) + ' KiB';
    const option = text('option', when + ' · ' + meta);
    option.value = backup.id;
    return option;
  }));
  if (!context.backups.length) backupSelect.append(text('option', 'Chưa có bản sao lưu.'));
  if (context.backups.some(backup => backup.id === preferred)) backupSelect.value = preferred;
  renderBackupControls();
}

async function openBackups(profile) {
  if (!isClosedProfile(profile.id) || backupDialog.open) return;
  const context = {id:profile.id, loading:true, busy:false, backups:[]};
  backupContext = context;
  byId('backupProfileName').textContent = profile.name + ' · ' + browserNames[profile.nativeBrowser];
  backupPassword.value = '';
  renderBackupList(context);
  feedback(backupFeedback, 'Đang tải danh sách bản sao lưu…');
  backupDialog.showModal();
  try {
    const backups = await api.listProfileBackups(profile.id);
    if (backupContext !== context) return;
    context.backups = backups;
    feedback(backupFeedback, '');
  } catch (error) {
    if (backupContext !== context) return;
    feedback(backupFeedback, errorMessage(error, 'Không thể tải danh sách bản sao lưu.'), true);
  } finally {
    if (backupContext === context) {
      context.loading = false;
      renderBackupList(context);
    }
  }
}

const backupActions = {
  create: {
    password:true, progress:'Đang tạo bản sao lưu…', done:'Đã tạo bản sao lưu.', failed:'Không thể sao lưu hồ sơ.',
    execute:(id, selection, password) => api.createProfileBackup(id, password),
    update:(context, result) => {
      context.backups.unshift(result);
      renderBackupList(context, result.id);
    }
  },
  restore: {
    selection:true, password:true, progress:'Đang khôi phục dữ liệu…',
    done:'Đã khôi phục dữ liệu hồ sơ.', failed:'Không thể khôi phục bản sao lưu.', canceled:'Đã hủy khôi phục.',
    execute:(id, selection, password) => api.restoreProfileBackup(id, selection, password)
  },
  remove: {
    selection:true, progress:'Đang xóa bản sao lưu…',
    done:'Đã xóa bản sao lưu.', failed:'Không thể xóa bản sao lưu.', canceled:'Đã hủy xóa bản sao lưu.',
    execute:(id, selection) => api.removeProfileBackup(id, selection),
    update:(context, result, selection) => {
      context.backups = context.backups.filter(backup => backup.id !== selection);
      renderBackupList(context);
    }
  }
};

async function runBackupAction(name) {
  const context = backupContext;
  if (!context || context.loading || context.busy || !isClosedProfile(context.id)) return;
  const action = backupActions[name];
  const selection = backupSelect.value;
  if (action.selection && !context.backups.some(backup => backup.id === selection)) return;
  const password = action.password ? backupPassword.value : '';
  if (action.password && (password.length < 12 || password.length > 256)) {
    feedback(backupFeedback, 'Nhập mật khẩu từ 12 đến 256 ký tự.', true);
    backupPassword.focus();
    return;
  }

  const previousFocus = document.activeElement;
  backupPassword.value = '';
  context.busy = true;
  renderBackupControls();
  feedback(backupFeedback, action.progress);
  try {
    const result = await action.execute(context.id, selection, password);
    if (backupContext !== context) return;
    if (!result) throw Error(action.failed);
    if (result.canceled) {
      feedback(backupFeedback, action.canceled);
    } else {
      action.update?.(context, result, selection);
      feedback(backupFeedback, action.done);
      void refreshAfterAction();
    }
  } catch (error) {
    if (backupContext === context) {
      feedback(backupFeedback, errorMessage(error, action.failed), true);
    }
  } finally {
    context.busy = false;
    if (backupContext === context) {
      renderBackupControls();
      const focus = previousFocus instanceof HTMLElement && !previousFocus.matches(':disabled')
        ? previousFocus : byId('closeBackup');
      focus.focus();
    }
  }
}

byId('backupForm').addEventListener('submit', event => {
  event.preventDefault();
  void runBackupAction('create');
});
byId('restoreBackup').addEventListener('click', () => runBackupAction('restore'));
byId('removeBackup').addEventListener('click', () => runBackupAction('remove'));
byId('closeBackup').addEventListener('click', () => backupDialog.close());
backupDialog.addEventListener('cancel', event => {
  if (backupContext?.busy) event.preventDefault();
});
backupDialog.addEventListener('close', () => {
  if (!backupDialog.open) {
    backupContext = null;
    backupPassword.value = '';
  }
});

function showAdsFields() {
  const locked = !!formatAdsId(editing?.adsCustomerId);
  const destination = adsDestination(profileUrl.value.trim());
  const enabled = locked || !!destination;
  byId('adsUrlWarning').hidden = !enabled || !!destination?.valid;
  byId('adsFields').hidden = !enabled;
  adsCustomerId.disabled = !enabled;
  adsCustomerId.readOnly = locked;
  adsCustomerId.required = enabled && !locked;
  byId('adsCustomerHelp').textContent = locked
    ? 'Mã này gắn với hồ sơ đã lưu. Hãy tạo hồ sơ mới cho khách hàng khác.'
    : 'Nhập 10 chữ số để đối chiếu trên máy. Mỗi mã dùng cho một hồ sơ và không thể đổi sau khi lưu.';
}

byId('googleAdsPreset').addEventListener('click', () => {
  profileUrl.value = adsOverview;
  if (!editing) profileBlock.checked = true;
  showAdsFields();
  feedback(profileFeedback, '');
  adsCustomerId.focus();
});
profileUrl.addEventListener('input', showAdsFields);

function openEditor(profile = null) {
  editing = profile;
  byId('formTitle').textContent = profile ? 'Sửa hồ sơ' : 'Tạo hồ sơ';
  profileName.value = profile?.name || '';
  profileBrowser.value = profile?.nativeBrowser || snapshot.engines.find(engine => engine.available)?.id || 'chrome';
  profileBrowser.disabled = !!profile;
  profileRoute.value = profile?.proxy?.type || 'direct';
  byId('profileHost').value = profile?.proxy?.host || '';
  byId('profilePort').value = profile?.proxy?.port || '';
  showProfileNetwork();
  byId('browserHelp').textContent = profile ? 'Để đổi trình duyệt, tạo hồ sơ mới.' :
    'Chọn một trình duyệt đã cài trên máy.';
  profileUrl.value = profile?.startUrl || '';
  adsCustomerId.value = formatAdsId(profile?.adsCustomerId);
  showAdsFields();
  profileGroup.value = profile ? groupName(profile) : '';
  profileNotes.value = profile?.notes || '';
  byId('notesDetails').open = !!profileNotes.value;
  profileBlock.checked = profile?.blockSitePermissions === true;
  feedback(profileFeedback, '');
  profileDialog.showModal();
  profileName.focus();
}

let saving = false;
byId('profileForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const name = profileName.value.trim();
  const startUrl = profileUrl.value.trim();
  if (!name) {
    feedback(profileFeedback, 'Nhập tên hồ sơ.', true);
    profileName.focus();
    return;
  }
  try {
    const url = new URL(startUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error();
  } catch {
    feedback(profileFeedback, 'Nhập địa chỉ HTTP hoặc HTTPS đầy đủ, không kèm thông tin đăng nhập.', true);
    profileUrl.focus();
    return;
  }

  const profile = {name,nativeBrowser:profileBrowser.value,startUrl,group:profileGroup.value.trim(),notes:profileNotes.value};
  if (editing) profile.id = editing.id;
  const destination = adsDestination(startUrl);
  if (destination || editing?.adsCustomerId) {
    if (!destination?.valid) {
      feedback(profileFeedback, byId('adsUrlWarning').textContent, true);
      profileUrl.focus();
      return;
    }
    const customer = adsCustomerId.value.trim();
    if (!/^(?:\d{10}|\d{3}-\d{3}-\d{4})$/.test(customer)) {
      feedback(profileFeedback, 'Nhập mã khách hàng gồm 10 chữ số, ví dụ 123-456-7890.', true);
      adsCustomerId.focus();
      return;
    }
    profile.adsCustomerId = customer.replace(/-/g, '');
  }
  if (profile.nativeBrowser === 'camoufox') {
    profile.proxy = profileRoute.value === 'direct' ? {type:'direct'} :
      {type:profileRoute.value,host:byId('profileHost').value.trim(),port:Number(byId('profilePort').value)};
  }
  if (profileBlock.checked || typeof editing?.blockSitePermissions === 'boolean') {
    profile.blockSitePermissions = profileBlock.checked;
  }

  saving = true;
  byId('profileForm').setAttribute('aria-busy', 'true');
  byId('saveProfile').disabled = true;
  byId('cancelProfile').disabled = true;
  feedback(profileFeedback, 'Đang lưu hồ sơ…');
  try {
    await api.saveProfile(profile);
    profileDialog.close();
    feedback(workspaceFeedback, 'Đã lưu hồ sơ.');
    await refreshAfterAction();
  } catch (error) {
    feedback(profileFeedback, errorMessage(error, 'Không thể lưu hồ sơ.'), true);
  } finally {
    saving = false;
    byId('profileForm').removeAttribute('aria-busy');
    byId('saveProfile').disabled = false;
    byId('cancelProfile').disabled = false;
  }
});

byId('cancelProfile').addEventListener('click', () => profileDialog.close());
profileDialog.addEventListener('cancel', event => {
  if (saving) event.preventDefault();
});
byId('newProfile').addEventListener('click', () => openEditor());
byId('firstAds').addEventListener('click', () => {
  openEditor();
  byId('googleAdsPreset').click();
  profileName.focus();
});
byId('skipLink').addEventListener('click', event => {
  event.preventDefault();
  byId('workspace').focus();
});
search.addEventListener('input', renderProfiles);
list.addEventListener('change', event => {
  const id = event.target.dataset.selectProfile;
  if (bulkApplying.size || !selectableProfiles.has(id)) return;
  if (event.target.checked) selectedProfiles.add(id);
  else selectedProfiles.delete(id);
  syncBulkSelection();
});
selectAllProfiles.addEventListener('change', () => {
  if (bulkApplying.size) return;
  selectedProfiles.clear();
  if (selectAllProfiles.checked) {
    for (const id of selectableProfiles) selectedProfiles.add(id);
  }
  syncBulkSelection();
});
byId('clearSelection').addEventListener('click', () => {
  selectedProfiles.clear();
  syncBulkSelection();
  selectAllProfiles.focus();
});

function bulkResultMessage(mode, result) {
  const verb = mode === 'group' ? 'đổi nhóm cho' : 'chuyển vào thùng rác';
  const details = [{reason:'busy', label:'đang mở hoặc đang xử lý'},
    {reason:'missing', label:'không còn trong danh sách'}, {reason:'unchanged', label:'đã ở nhóm này'}];
  const parts = ['Đã ' + verb + ' ' + result.changed.length + ' hồ sơ.'];
  for (const {reason,label} of details) {
    const count = result.skipped.filter(item => item.reason === reason).length;
    if (count) parts.push('Bỏ qua ' + count + ' hồ sơ ' + label + '.');
  }
  return parts.join(' ');
}

async function applyBulk(mode, ids) {
  if (bulkApplying.size || !ids.length) return;
  const move = mode === 'group';
  bulkApplying = new Set(ids);
  renderProfiles();
  const message = move ? bulkGroupFeedback : workspaceFeedback;
  feedback(workspaceFeedback,'');
  feedback(message,move ? 'Đang đổi nhóm…' : '');
  let completed = false;
  let canceled = false;
  try {
    const result = move ? await api.moveSelectedProfiles(ids,bulkGroupName.value.trim()) :
      await api.trashSelectedProfiles(ids);
    if (result.canceled) {
      canceled = true;
      return;
    }
    for (const id of result.changed) selectedProfiles.delete(id);
    for (const item of result.skipped) {
      if (item.reason === 'unchanged') selectedProfiles.delete(item.id);
    }
    completed = true;
    if (move) bulkGroupDialog.close();
    await refreshAfterAction();
    feedback(workspaceFeedback,bulkResultMessage(mode,result),
      result.changed.length === 0 && result.skipped.some(item => item.reason !== 'unchanged'));
  } catch (error) {
    feedback(message,errorMessage(error,'Không thể hoàn tất thao tác đã chọn.'),true);
  } finally {
    bulkApplying.clear();
    renderProfiles();
    if (completed && bulkToolbar.hidden) (selectAllProfiles.disabled ? groupFilter : selectAllProfiles).focus();
    if (canceled && !bulkToolbar.hidden) byId('bulkTrash').focus();
  }
}

byId('bulkGroup').addEventListener('click', () => {
  if (bulkApplying.size || !selectedProfiles.size || bulkGroupDialog.open) return;
  bulkGroupTargets = [...selectedProfiles];
  byId('bulkGroupSelection').textContent = bulkGroupTargets.length + ' hồ sơ đã chọn.';
  bulkGroupName.value = '';
  feedback(bulkGroupFeedback,'');
  bulkGroupDialog.showModal();
});
bulkGroupForm.addEventListener('submit', event => {
  event.preventDefault();
  void applyBulk('group',bulkGroupTargets);
});
bulkGroupDialog.addEventListener('cancel', event => {
  if (bulkApplying.size) event.preventDefault();
});
byId('cancelBulkGroup').addEventListener('click', () => bulkGroupDialog.close());
byId('bulkTrash').addEventListener('click', () => { void applyBulk('trash',[...selectedProfiles]); });
for (const filter of [groupFilter,browserFilter,profileSort]) filter.addEventListener('change', renderProfiles);
activityFilter.addEventListener('change', () => {
  activityLimit = activityPageSize;
  renderActivity();
});
byId('activityMore').addEventListener('click', () => {
  activityLimit += activityPageSize;
  renderActivity();
  if (byId('activityPagination').hidden) activityFilter.focus({preventScroll:true});
});
const trashDetails = byId('trashDetails');
const viewTrash = byId('viewTrash');
viewTrash.addEventListener('click', () => {
  trashDetails.open = !trashDetails.open;
  if (trashDetails.open) trashDetails.querySelector('summary').focus();
});
trashDetails.addEventListener('toggle', () => viewTrash.setAttribute('aria-expanded', String(trashDetails.open)));
const railLinks = [...document.querySelectorAll('.rail-nav a')];
let focusSearch = false;
function renderRailLocation(event) {
  const current = railLinks.find(link => link.hash === window.location.hash) || railLinks[0];
  for (const link of railLinks) {
    byId(link.hash.slice(1)).closest('section').hidden = link !== current;
    if (link === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  if (event) {
    window.scrollTo(0,0);
    if (focusSearch && current === railLinks[0]) search.focus();
    else byId(current.hash.slice(1)).focus({preventScroll:true});
    focusSearch = false;
  }
}
window.addEventListener('hashchange', renderRailLocation);
renderRailLocation();
document.addEventListener('keydown',event => {
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k' ||
      document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (byId('profileHeading').closest('section').hidden) {
    focusSearch = true;
    window.location.hash = railLinks[0].hash;
  } else {
    search.focus();
    search.select();
  }
});

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
let profileListMotion;
motionPreference.addEventListener('change', () => {
  if (motionPreference.matches) profileListMotion?.cancel();
});
const profileFilterButtons = [...document.querySelectorAll('[data-profile-filter]')];
byId('resetFilters').addEventListener('click', () => {
  search.value = groupFilter.value = browserFilter.value = '';
  profileFilter = 'all';
  for (const button of profileFilterButtons)
    button.setAttribute('aria-pressed',String(button.dataset.profileFilter === profileFilter));
  renderProfiles();
  search.focus();
});
for (const button of profileFilterButtons) {
  button.addEventListener('click', () => {
    const next = button.dataset.profileFilter;
    if (next === profileFilter) return;
    profileFilter = next;
    for (const filter of profileFilterButtons) filter.setAttribute('aria-pressed', String(filter === button));
    renderProfiles();

    profileListMotion?.cancel();
    if (!motionPreference.matches && snapshot) {
      const results = list.childElementCount ? list : byId('emptyProfiles');
      profileListMotion = results.animate(
        [{opacity: .45, transform:'translateY(7px)'}, {opacity: 1, transform:'none'}],
        {duration:210, easing:'cubic-bezier(.2,.7,.25,1)'}
      );
      profileListMotion.id = 'profile-list-change';
    }
  });
}

byId('copyInstallationId').addEventListener('click', async () => {
  try {
    await api.copyInstallationId();
    feedback(licenseFeedback, 'Đã sao chép mã cài đặt.');
  } catch (error) {
    feedback(licenseFeedback, errorMessage(error, 'Không thể sao chép mã cài đặt.'), true);
  }
});

byId('licenseForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (activating || !licenseToken.value.trim()) return;
  activating = true;
  byId('licenseForm').setAttribute('aria-busy', 'true');
  byId('activateLicense').disabled = true;
  feedback(licenseFeedback, 'Đang kiểm tra mã kích hoạt…');
  try {
    await api.activateLicense(licenseToken.value.trim());
    licenseToken.value = '';
    feedback(licenseFeedback, 'Đã kích hoạt giấy phép.');
    await refreshAfterAction();
  } catch (error) {
    feedback(licenseFeedback, errorMessage(error, 'Không thể kích hoạt giấy phép.'), true);
  } finally {
    activating = false;
    byId('licenseForm').removeAttribute('aria-busy');
    byId('activateLicense').disabled = false;
  }
});

const proxyForm = byId('proxyForm');
const proxyFeedback = byId('proxyFeedback');
const proxyPassword = byId('proxyPassword');
const proxyCheckButton = byId('checkProxyButton');
const proxyStatus = {
  invalid: 'Nhập máy chủ, cổng hợp lệ và cả hai trường xác thực nếu dùng.',
  auth: 'Proxy từ chối xác thực. Kiểm tra tên đăng nhập và mật khẩu.',
  unreachable: 'Không kết nối được tới máy chủ proxy.',
  timeout: 'Hết thời gian chờ phản hồi từ proxy.',
  protocol: 'Proxy trả lời sai giao thức đã chọn.',
  refused: 'Proxy từ chối mở đường hầm tới địa chỉ kiểm tra.',
  busy: 'Một lượt kiểm tra proxy đang chạy.'
};

function showProxyResult(status, message, isError = false) {
  proxyFeedback.dataset.status = status;
  feedback(proxyFeedback, message, isError);
}

proxyForm.addEventListener('input', () => {
  if (!proxyForm.hasAttribute('aria-busy')) showProxyResult('', '');
});

proxyForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (proxyForm.hasAttribute('aria-busy')) return;

  const fields = byId('proxyFields');
  const returnFocus = fields.contains(document.activeElement);
  const input = {
    type: byId('proxyType').value,
    host: byId('proxyHost').value.trim(),
    port: byId('proxyPort').value.trim(),
    user: byId('proxyUser').value,
    pass: proxyPassword.value
  };
  proxyPassword.value = '';
  fields.disabled = true;
  proxyForm.setAttribute('aria-busy', 'true');
  showProxyResult('checking', 'Đang thử kết nối…');
  try {
    const result = await api.checkProxy(input);
    if (result.status === 'ok') {
      const latency = Number.isFinite(result.durationMs) ? ' · ' + result.durationMs + ' ms' : '';
      showProxyResult('ok', 'Proxy chấp nhận kết nối thử' + latency + '.');
    } else {
      const message = result.status === 'invalid' && result.message ?
        result.message : proxyStatus[result.status] || 'Không thể kiểm tra proxy.';
      showProxyResult(result.status, message, true);
    }
  } catch {
    showProxyResult('error', 'Không thể kiểm tra proxy.', true);
  } finally {
    input.pass = '';
    fields.disabled = false;
    proxyForm.removeAttribute('aria-busy');
    if (returnFocus && document.activeElement === document.body) proxyCheckButton.focus();
  }
});

if (isolationAvailable) void requestIsolation('isolationStatus');
void refreshSnapshot();
setInterval(() => { void refreshSnapshot(); }, 2000);
