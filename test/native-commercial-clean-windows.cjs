'use strict';

const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const product = 'LHM Browser Native';
const productId = 'com.lhmcrm.browser.native';
const playwrightVersion = '1.62.0';
const baselineVersion = '5.9.1';
const baselineSha256 = 'beade5689ff302d900e17a1cfe5517568b8a6d4aaee9d7520df526ef615fd113';
const candidateVersion = '5.9.5';
const licensePattern = /^lhmlic1\.[\w-]+\.[\w-]+$/;
const installationIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const browserCases = new Map([['chrome', 'chrome'], ['edge', 'edge'], ['firefox', 'firefox'], ['chrome-control', 'chrome']]);

class AcceptanceFailure extends Error {}

function check(condition, message) {
  if (!condition) throw new AcceptanceFailure(message);
}

async function waitFor(probe, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(150);
  } while (Date.now() < deadline);
  throw new AcceptanceFailure('Timed out waiting for ' + description);
}

function isBelow(parent, child) {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function fileIsRegular(file) {
  return fs.lstatSync(file, {throwIfNoEntry: false})?.isFile() === true;
}

function appEnvironment() {
  const windowsVariables = /^(APPDATA|COMMONPROGRAMFILES(?:\(X86\))?|COMPUTERNAME|COMSPEC|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|NUMBER_OF_PROCESSORS|OS|PATH|PATHEXT|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => windowsVariables.test(key)));
}

async function sha256(file) {
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function runNsis(executable, args, timeoutMs = 150000) {
  // NSIS takes /D and _?= as the unquoted remainder, even for paths with spaces.
  const startedAt = performance.now();
  const child = spawn(executable, args, {
    argv0: '"' + executable + '"', windowsVerbatimArguments: true, windowsHide: true,
    cwd: path.dirname(executable), env: appEnvironment(), stdio: 'ignore'
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [code] = await once(child, 'exit').catch(() => {
      throw new AcceptanceFailure('The silent NSIS process could not be started');
    });
    const elapsedSeconds = Math.round((performance.now() - startedAt) / 1000);
    check(!timedOut, 'The silent NSIS process timed out after ' + elapsedSeconds + ' seconds');
    check(code === 0, Number.isInteger(code) ? 'The silent NSIS process exited with code ' + code :
      'The silent NSIS process ended without an exit code');
    return elapsedSeconds;
  } finally {
    clearTimeout(timeout);
  }
}

async function uninstallNsis(uninstaller, installRoot) {
  const installDir = path.join(installRoot, 'installed');
  check(path.relative(installRoot, fs.realpathSync(installRoot)) === '' &&
    path.relative(installDir, fs.realpathSync(installDir)) === '' &&
    path.relative(uninstaller, path.join(installDir, 'Uninstall ' + product + '.exe')) === '' &&
    fileIsRegular(uninstaller), 'The uninstall target does not match the owned installation');

  // The normal NSIS stub exits after launching a temporary copy. Launch our own
  // copy outside the install directory so we await the actual uninstall exit.
  const copyDir = fs.mkdtempSync(path.join(installRoot, 'uninstall-'));
  const copy = path.join(copyDir, 'uninstaller.exe');
  try {
    fs.copyFileSync(uninstaller, copy, fs.constants.COPYFILE_EXCL);
    await runNsis(copy, ['/S', '/currentuser', '_?=' + installDir]);
  } finally {
    fs.rmSync(copy, {force: true});
    fs.rmdirSync(copyDir);
  }
}

function observedBrowser(agent = '') {
  if (/\bEdg\//.test(agent)) return 'edge';
  if (/\bFirefox\//.test(agent)) return 'firefox';
  if (/\bChrome\//.test(agent)) return 'chrome';
  return 'unknown';
}

function makeFixture() {
  const observations = new Map();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const browserCase = url.searchParams.get('case');
    const observation = observations.get(browserCase);
    if (!observation) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === 'GET' && url.pathname === '/fixture') {
      const inheritedCookie = (request.headers.cookie || '').split(/;\s*/).find(value => value.startsWith('qa_mark='));
      observation.firstRequest ??= {browser: observedBrowser(request.headers['user-agent']), cookie: inheritedCookie ?? null};
      response.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': `qa_mark=${observation.nextMarker}; Max-Age=86400; Path=/; SameSite=Lax; HttpOnly`
      }).end(`<!doctype html><title>LHM local test fixture</title><script>
        (async () => {
          const result = {};
          for (const name of ['geolocation', 'camera', 'microphone']) {
            try { result[name] = (await navigator.permissions.query({name})).state; }
            catch { result[name] = 'unavailable'; }
          }
          const marker = ${JSON.stringify(observation.nextMarker)};
          const localStorageValue = localStorage.getItem('qa-mark');
          localStorage.setItem('qa-mark', marker);
          const database = await new Promise((resolve, reject) => {
            const opened = indexedDB.open('lhm-acceptance', 1);
            opened.onupgradeneeded = () => opened.result.createObjectStore('markers');
            opened.onsuccess = () => resolve(opened.result);
            opened.onerror = () => reject(opened.error);
          });
          const indexedDbValue = await new Promise((resolve, reject) => {
            const transaction = database.transaction('markers', 'readwrite');
            const store = transaction.objectStore('markers');
            const previous = store.get('qa-mark');
            previous.onsuccess = () => store.put(marker, 'qa-mark');
            transaction.oncomplete = () => resolve(previous.result ?? null);
            transaction.onabort = () => reject(transaction.error);
          });
          database.close();
          await fetch('/evidence' + location.search, {
            method:'POST', body:JSON.stringify({permissions:result, localStorageValue, indexedDbValue})
          });
        })();</script>`);
    } else if (request.method === 'POST' && url.pathname === '/evidence') {
      observation.permissionsPostReceived = true;
      let body = '';
      request.setEncoding('utf8');
      request.on('data', chunk => {
        body += chunk;
        if (body.length > 1024) request.destroy();
      });
      request.on('end', () => {
        try { observation.storage = JSON.parse(body); }
        catch { response.writeHead(400).end(); return; }
        response.writeHead(204).end();
      });
    } else {
      response.writeHead(404).end();
    }
  });
  return {server, observations};
}

function snapshot(page) {
  return page.evaluate(() => window.lhm.snapshot());
}

async function selectWorkspace(page, heading) {
  const link = page.locator('.rail-nav a[href="#' + heading + '"]');
  await link.click();
  await page.locator('#' + heading).waitFor();
  const current = page.locator('.rail-nav a[aria-current]:not([aria-current="false"])');
  check(await current.count() === 1 && await current.getAttribute('href') === '#' + heading,
    'Workspace navigation did not indicate the current section');
  // The real IPC bridge only accepts registered workspace fragments.
  check((await snapshot(page)).edition === 'commercial', 'Workspace navigation lost access to local settings');
}

async function verifyLocalCheck(page, profile, expectedState) {
  const expectedText = {
    uninitialized: 'Chưa có thư mục dữ liệu trình duyệt.',
    separate: 'Thư mục và các đường dẫn dữ liệu chính đã kiểm tra đều riêng.'
  };
  await profileAction(page, profile, 'inspect').click();
  const notice = profileNotice(page, profile);
  await notice.filter({hasText: expectedText[expectedState]}).waitFor();
  const outcome = await page.evaluate(id => window.lhm.inspectProfile(id), profile.id);
  check(outcome?.state === expectedState, 'The local storage inspection returned an unexpected state');
  check(Number.isFinite(Date.parse(outcome.checkedAt)), 'The local storage inspection did not report its check time');
  check(Array.isArray(outcome.checks) && outcome.checks.length > 0 && outcome.checks.every(
    entry => typeof entry.id === 'string' && typeof entry.ok === 'boolean'), 'The local storage inspection omitted check outcomes');
  if (expectedState === 'separate') {
    check(outcome.checks.every(entry => entry.ok), 'The initialized profile did not pass each local storage check');
  }
}

function profileRow(page, profile, list = '#profileList') {
  // The two versions nest the title differently. Both retain the same profile ID on their actions.
  check(/^[a-zA-Z0-9_-]+$/.test(profile.id), 'Invalid synthetic profile identifier');
  return page.locator(list + ' > .profile-row').filter({has: page.locator(`button[data-profile-id="${profile.id}"]`)});
}

function profileAction(page, profile, action, list) {
  return profileRow(page, profile, list).locator(`button[data-action="${action}"]`);
}

function profileNotice(page, profile) {
  return profileRow(page, profile).locator('.profile-feedback[role="status"]');
}

async function verifyScrolledProfileNotice(page, width) {
  const originalViewport = page.viewportSize() || await page.evaluate(() => ({width: innerWidth, height: innerHeight}));
  try {
    await page.setViewportSize({width, height: 384});
    const row = page.locator('#profileList > .profile-row').last();
    const action = row.locator('button[data-action="inspect"]');
    await action.scrollIntoViewIfNeeded();
    await action.click();
    const notice = row.locator('.profile-feedback[role="status"]');
    await notice.filter({hasText: 'Thư mục và các đường dẫn dữ liệu chính đã kiểm tra đều riêng.'}).waitFor();
    await waitFor(() => notice.evaluate(element => {
      const row = element.closest('.profile-row');
      const label = row.querySelector('.profile-name');
      const name = label.getBoundingClientRect();
      const actions = row.querySelector('.row-actions').getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      const visible = y => element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, y));
      return bounds.height > 2 && visible(bounds.top + 1) && visible(bounds.bottom - 1) &&
        label.clientWidth > 0 && label.scrollHeight <= label.clientHeight + 1 &&
        (actions.top >= name.bottom || actions.left >= name.right) &&
        actions.left >= 0 && actions.right <= innerWidth + 1 &&
        document.documentElement.scrollWidth <= innerWidth + 1;
    }), 'visible row feedback and actions in the compact workspace at ' + width + 'px', 5000);
  } finally {
    await page.setViewportSize(originalViewport);
  }
}

async function createProfile(page, server, browserCase, browser) {
  const name = 'Synthetic QA ' + browserCase;
  await page.locator('#newProfile').click();
  await page.locator('#profileName').fill(name);
  await page.locator('#profileBrowser').selectOption(browser);
  await page.locator('#profileUrl').fill(`http://127.0.0.1:${server.address().port}/fixture?case=${browserCase}`);
  await page.locator('#profileBlock').check();
  await page.locator('#saveProfile').click();
  await page.locator('#profileDialog').waitFor({state:'hidden'});
  const profile = await waitFor(async () => (await snapshot(page)).profiles.find(item => item.name === name), 'the synthetic profile to save');
  check(profile.nativeBrowser === browser && profile.blockSitePermissions === true, 'The saved profile did not retain its browser and permission settings');
  return profile;
}

// Only exercise the local profile editor and review dialog. Never approve an Ads launch.
async function verifyAdsProfile(page, userData) {
  const name = 'Synthetic Ads profile';
  const id = '0123456789';
  const formatted = '012-345-6789';
  const url = 'https://ads.google.com/aw/overview';
  const before = await snapshot(page);
  async function save(label, browser, customer) {
    await page.locator('#newProfile').click();
    await page.locator('#profileName').fill(label);
    await page.locator('#profileBrowser').selectOption(browser);
    await page.locator('#googleAdsPreset').click();
    check(await page.locator('#profileUrl').inputValue() === url && await page.locator('#profileBlock').isChecked(),
      'The Ads preset did not select the expected URL and permission defaults');
    await page.locator('#adsCustomerId').fill(customer);
    await page.locator('#saveProfile').click();
  }
  await save(name, 'edge', formatted);
  await page.locator('#profileDialog').waitFor({state:'hidden'});
  const profile = (await snapshot(page)).profiles.find(item => item.name === name);
  check(profile?.adsCustomerId === id && profile.startUrl === url && profile.nativeBrowser === 'edge' &&
    profile.blockSitePermissions && !profile.adsCustomerToken, 'The local Ads binding did not match its synthetic input');
  await save('Synthetic Ads duplicate', 'chrome', id);
  await page.locator('#profileFormFeedback[data-error="true"]').filter({hasText:'Mã khách hàng Google Ads đã có hồ sơ.'}).waitFor();
  await page.locator('#cancelProfile').click();
  const review = profileAction(page, profile, 'start');
  check(await review.getAttribute('aria-haspopup') === 'dialog', 'The Ads profile has no pre-launch review');
  await review.click();
  await page.locator('#adsLaunchDialog[open]').waitFor();
  check(await page.locator('#adsLaunchName').innerText() === name &&
    await page.locator('#adsLaunchCustomer').innerText() === formatted, 'The Ads review dialog showed the wrong customer');
  await page.locator('#cancelAdsLaunch').click();
  await page.locator('#adsLaunchDialog').waitFor({state:'hidden'});
  const after = await snapshot(page);
  check(!after.active.length && after.profiles.length === before.profiles.length + 1,
    'The Ads test unexpectedly opened a profile or saved a duplicate');
  const read = file => fs.readFileSync(path.join(userData, 'storage', file), 'utf8');
  const database = read('db.json');
  const record = JSON.parse(database).profiles.find(item => item.id === profile.id);
  check(typeof record?.adsCustomerToken === 'string' && record.adsCustomerToken.length > 30 &&
    ![database, read('native-activity.json')].some(text => text.includes(id) || text.includes(formatted)),
    'The local database or journal did not protect the synthetic customer ID');
  return profile;
}

function launchFailureCategory(message) {
  const categories = [
    [/supervisor aborted before the browser could run/i, 'Windows job setup aborted before the browser could run'],
    [/supervisor timed out while resuming/i, 'Windows job resume timed out'],
    [/supervisor timed out/i, 'Windows job setup timed out'],
    [/supervisor (failed|input failed|returned invalid state|ended before job completion)/i, 'Windows job supervisor communication failed'],
    [/Trình duyệt (đã thoát ngay sau|thoát trước khi) khởi động/i, 'The browser exited during startup'],
    [/\bPROFILE_LOCKED\b/i, 'The profile could not acquire its exclusive lock'],
    [/\bSTORE_CONFLICT\b/i, 'The stored profile changed during startup'],
    [/Kiểm tra lưu trữ chưa đạt/i, 'The local storage check blocked the launch'],
    [/\b(EACCES|EPERM)\b/i, 'Windows denied access during the launch']
  ];
  return categories.find(([pattern]) => pattern.test(message))?.[1] ?? 'Workspace reported a launch error';
}

async function waitForProfileLaunch(page, profile) {
  const feedback = profileNotice(page, profile);
  // Setup and resume each have a separate product supervisor deadline.
  await waitFor(async () => {
    const {message, failed} = await feedback.evaluate(node => ({message: node.textContent || '', failed: node.dataset.error === 'true'}));
    if (failed) throw new AcceptanceFailure(launchFailureCategory(message));
    return message === 'Đã yêu cầu mở hồ sơ.';
  }, 'the workspace to acknowledge browser launch', 70000);
}

async function waitForLoopbackEvidence(page, profile, observation) {
  try {
    await waitFor(() => observation.firstRequest, 'the browser to request the loopback fixture');
    await waitFor(() => observation.storage, 'the fixture to report browser permissions and stored markers');
  } catch (error) {
    if (!(error instanceof AcceptanceFailure)) throw error;
    const state = await snapshot(page).catch(() => null);
    const browserState = !state ? 'Workspace state unavailable' : state.active.some(session => session.profileId === profile.id)
      ? 'Workspace still reports the profile as active' : 'Workspace reports the profile as closed';
    const postState = observation.permissionsPostReceived ? ' A permissions POST reached the fixture.' : '';
    throw new AcceptanceFailure(error.message + '. ' + browserState + '.' + postState);
  }
}

async function visitProfile(page, fixture, profile, browserCase, expectedMarker = null, nextMarker = browserCase) {
  const observation = {nextMarker};
  fixture.observations.set(browserCase, observation);
  await profileAction(page, profile, 'start').click();
  await waitForProfileLaunch(page, profile);
  await waitForLoopbackEvidence(page, profile, observation);
  check(observation.firstRequest.browser === browserCases.get(browserCase), 'The loopback request came from an unexpected browser');
  const expectedCookie = expectedMarker === null ? null : `qa_mark=${expectedMarker}`;
  check(observation.firstRequest.cookie === expectedCookie, 'The loopback origin received an unexpected profile cookie');
  const {permissions, localStorageValue, indexedDbValue} = observation.storage;
  check(localStorageValue === expectedMarker && indexedDbValue === expectedMarker,
    'The loopback origin observed unexpected localStorage or IndexedDB profile markers');
  check(['geolocation', 'camera', 'microphone'].every(name => permissions[name] === 'denied'),
    'The browser did not report all three permissions denied');
  await profileAction(page, profile, 'stop').click();
  // The local Firefox run observed a supervised process draining more than 30 seconds after session data was flushed.
  const closeTimeout = browserCase === 'firefox' ? 60000 : 30000;
  await waitFor(async () => !(await snapshot(page)).active.some(item => item.profileId === profile.id), 'the browser profile to close', closeTimeout);
}

async function chooseRestoreConfirmation(app, choice) {
  // Script the operator's decision only inside this isolated acceptance process.
  await app.evaluate(({dialog}, response) => {
    const show = dialog.showMessageBox;
    dialog.showMessageBox = function (...args) {
      const options = args.at(-1);
      if (options?.message !== 'Khôi phục dữ liệu hồ sơ từ bản sao lưu?') return show.apply(this, args);
      dialog.showMessageBox = show;
      if (options.defaultId !== 0 || options.cancelId !== 0 || options.buttons?.length !== 2) {
        throw Error('Invalid restore confirmation buttons');
      }
      return Promise.resolve({response});
    };
  }, choice);
}

async function verifyProfileBackup(app, page, fixture, profile, browserCase, verifyRejections) {
  const password = 'Synthetic acceptance backup passphrase';
  const changed = browserCase + '-backup-test-change';
  const notice = page.locator('#backupFeedback');
  const backupList = page.locator('#backupSelect');
  const close = async () => {
    await page.locator('#closeBackup').click();
    await page.locator('#backupDialog').waitFor({state:'hidden'});
  };
  const open = async () => {
    await profileAction(page, profile, 'backup').click();
    await page.locator('#backupDialog[open]').waitFor();
  };
  const restore = async (candidatePassword, choice) => {
    await chooseRestoreConfirmation(app, choice);
    await page.locator('#backupPassword').fill(candidatePassword);
    await page.locator('#restoreBackup').click();
  };

  await open();
  await page.locator('#backupPassword').fill(password);
  await page.locator('#createBackup').click();
  await notice.filter({hasText:'Đã tạo bản sao lưu.'}).waitFor();
  const id = await backupList.inputValue();
  check(id.length > 0 && !(await page.locator('#backupPassword').inputValue()),
    'The new profile backup was not selected or the password was retained');
  await close();
  await visitProfile(page, fixture, profile, browserCase, browserCase, changed);

  if (verifyRejections) {
    await open();
    await backupList.selectOption(id);
    await restore(password, 0);
    await notice.filter({hasText:'Đã hủy khôi phục.'}).waitFor();
    await restore('Wrong synthetic acceptance passphrase', 1);
    await page.locator('#backupFeedback[data-error="true"]').waitFor();
    await close();
    await visitProfile(page, fixture, profile, browserCase, changed, changed);
  }

  await open();
  await backupList.selectOption(id);
  await restore(password, 1);
  await notice.filter({hasText:'Đã khôi phục dữ liệu hồ sơ.'}).waitFor();
  check(!(await page.locator('#backupPassword').inputValue()), 'The restore operation retained the password');
  await close();
  await visitProfile(page, fixture, profile, browserCase, browserCase);
}

async function enterLicense(page, token, expectedRejection = null) {
  check(typeof token === 'string' && token.length <= 11000 && licensePattern.test(token), 'The license exchange returned an invalid token');
  const input = page.locator('#licenseToken');
  const feedback = page.locator('#licenseFeedback');
  // The public baseline still displays the license form beneath the profile list.
  const switchPage = await input.isHidden();
  if (switchPage) await selectWorkspace(page, 'licenseHeading');
  try {
    await input.fill(token);
    await page.locator('#activateLicense').click();
    if (expectedRejection) {
      await waitFor(async () => (await feedback.getAttribute('data-error')) === 'true', 'the expected license rejection');
      check((await feedback.innerText()).includes(expectedRejection), 'Unexpected license rejection reason');
      return;
    }
    await waitFor(async () => (await input.inputValue()) === '', 'successful activation in the workspace');
    const status = (await snapshot(page)).license;
    check(status.state === 'licensed' && Date.parse(status.expiresAt) > Date.now(), 'The activated license is not current');
    return status;
  } finally {
    await input.clear();
    if (switchPage) await selectWorkspace(page, 'profileHeading');
  }
}

async function main() {
  const report = {
    schema: 'lhm.native-commercial-clean-windows.v1', result: 'FAIL',
    scope: 'Disposable GitHub-hosted Windows runner using a synthetic installation and loopback fixtures',
    installationMode: 'NSIS silent /S, per user /currentuser. Interactive installer pages were not exercised.',
    steps: []
  };
  let stage = 'host and output preflight';
  let output;
  let app;
  let appProcess;
  let page;
  let exe;
  let uninstaller;
  let installRoot;
  let userData;
  let ownsInstallation = false;
  const fixture = makeFixture();
  const pass = step => { report.steps.push(step); console.log('PASS ' + step); };

  async function openApp(electron, expectedVersion) {
    app = await electron.launch({executablePath: exe, cwd: path.dirname(exe), env: appEnvironment(), timeout: 30000});
    appProcess = app.process();
    page = await app.firstWindow({timeout: 30000});
    page.setDefaultTimeout(15000);
    await page.locator('#newProfile:enabled').waitFor();
    const runtime = await app.evaluate(({app}) => ({exe: app.getPath('exe'), userData: app.getPath('userData'), version: app.getVersion()}));
    check(path.relative(exe, runtime.exe) === '' && path.relative(userData, runtime.userData) === '',
      'The workspace did not use the installed executable and its standard fresh data directory');
    check(runtime.version === expectedVersion, 'The installed workspace did not report version ' + expectedVersion);
    return snapshot(page);
  }

  async function closeApp() {
    if (!app) return;
    const instance = app;
    const child = appProcess;
    try {
      if (page && !page.isClosed()) {
        for (const {profileId, stopping} of (await snapshot(page)).active) {
          if (!stopping) await page.evaluate(id => window.lhm.stopProfile(id), profileId).catch(() => {});
        }
        await waitFor(async () => !(await snapshot(page)).active.length, 'any remaining browser profiles to close', 20000);
      }
      const timeout = setTimeout(() => child.kill(), 15000);
      try { await instance.close(); }
      finally { clearTimeout(timeout); }
      check(child.exitCode === 0, 'The installed workspace did not exit cleanly');
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill();
      app = null;
      appProcess = null;
      page = null;
    }
  }

  try {
    check(process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted',
      'This acceptance script requires a disposable GitHub-hosted Windows runner');
    const runnerTemp = fs.realpathSync(process.env.RUNNER_TEMP);
    const outputDirectory = process.env.LHM_ACCEPTANCE_OUT;
    check(outputDirectory && path.isAbsolute(outputDirectory) && isBelow(runnerTemp, outputDirectory),
      'LHM_ACCEPTANCE_OUT must be an absolute directory below RUNNER_TEMP');
    const resolvedOutput = fs.realpathSync(outputDirectory);
    check(isBelow(runnerTemp, resolvedOutput) && fs.statSync(resolvedOutput).isDirectory(),
      'The workflow output directory must resolve below RUNNER_TEMP');
    output = resolvedOutput;

    stage = 'acceptance driver and exact RC SHA-256';
    check(process.env.LHM_ACCEPTANCE_TAG === 'lhm-native-v' + candidateVersion &&
      /^[1-9][0-9]{0,15}$/.test(process.env.LHM_ACCEPTANCE_RELEASE_ID || ''),
    'Supply the expected draft tag and release ID');
    report.draftTag = process.env.LHM_ACCEPTANCE_TAG;
    report.draftReleaseId = process.env.LHM_ACCEPTANCE_RELEASE_ID;
    delete process.env.DEBUG;
    delete process.env.PWDEBUG;
    check(require('playwright-core/package.json').version === playwrightVersion, 'The acceptance driver requires its pinned Playwright version');
    const {_electron} = require('playwright-core');
    const installer = process.env.LHM_ACCEPTANCE_INSTALLER;
    const baselineInstaller = process.env.LHM_ACCEPTANCE_BASELINE_INSTALLER;
    const expectedHash = process.env.LHM_ACCEPTANCE_SHA256?.toLowerCase();
    check(installer && path.isAbsolute(installer) && fileIsRegular(installer) &&
      path.basename(installer) === `LHM-Browser-Native-${candidateVersion}-Setup-x64.exe`,
    'Supply the exact commercial RC as a regular absolute installer path');
    check(/^[a-f0-9]{64}$/.test(expectedHash), 'Supply the exact RC SHA-256 in LHM_ACCEPTANCE_SHA256');
    report.installerSha256 = await sha256(installer);
    check(report.installerSha256 === expectedHash, 'The installer SHA-256 did not match the requested RC');
    pass('The installer bytes match the requested RC SHA-256');
    check(baselineInstaller && path.isAbsolute(baselineInstaller) && fileIsRegular(baselineInstaller) &&
      path.basename(baselineInstaller) === `LHM-Browser-Native-${baselineVersion}-Setup-x64.exe`,
      'Supply the public baseline as a regular absolute installer path');
    report.baselineInstallerSha256 = await sha256(baselineInstaller);
    check(report.baselineInstallerSha256 === baselineSha256, `The public ${baselineVersion} baseline did not match its pinned SHA-256`);
    pass(`The public ${baselineVersion} baseline matches its pinned SHA-256`);

    stage = 'empty destination and silent per-user installation';
    const appDataRoot = fs.realpathSync(process.env.APPDATA);
    userData = path.join(appDataRoot, productId);
    check(!fs.existsSync(userData), 'The runner already has commercial native user data');
    installRoot = fs.mkdtempSync(path.join(runnerTemp, 'lhm-native-acceptance-'));
    const installDir = path.join(installRoot, 'installed');
    exe = path.join(installDir, product + '.exe');
    uninstaller = path.join(installDir, 'Uninstall ' + product + '.exe');
    const installArgs = ['/S', '/currentuser', '/D=' + installDir];
    ownsInstallation = true;
    await runNsis(baselineInstaller, installArgs);
    check(fileIsRegular(exe) && fileIsRegular(uninstaller), 'The installer did not create the expected application and uninstaller');
    check(!fs.existsSync(userData), 'The installer populated the commercial data directory before first launch');
    pass(`Silent per-user NSIS installation of ${baselineVersion} creates the executable in an empty destination`);

    stage = 'first launch with a fresh trial';
    fixture.server.listen(0, '127.0.0.1');
    await once(fixture.server, 'listening');
    const initial = await openApp(_electron, baselineVersion);
    report.baselineVersion = baselineVersion;
    const installationId = initial.license.installationId;
    check(initial.edition === 'commercial' && initial.license.state === 'trial' && initial.license.maxProfiles === 10 &&
      installationIdPattern.test(installationId) && !initial.profiles.length && !initial.trash.length && !initial.active.length,
    'The installed workspace did not open in the clean commercial trial state');
    check((await page.locator('#installationId').inputValue()) === installationId, 'The workspace did not show its installation ID');
    pass('Installed commercial workspace opens with fresh data and a ten-profile trial');

    stage = 'system Chrome, Edge and Firefox availability';
    for (const browser of ['chrome', 'edge', 'firefox']) {
      check(initial.engines.some(engine => engine.id === browser && engine.available), 'The runner does not have system ' + browser + ' available');
    }
    pass('Workspace detects system Chrome, Edge and Firefox');

    stage = 'license exchange and signed activation';
    const exchange = require('./native-commercial-exchange.cjs');
    const {initial: initialToken, renewal: renewalToken, expired: expiredToken} = await exchange.requestLicenses(installationId);
    await enterLicense(page, expiredToken, 'Kiểm tra thời hạn giấy phép');
    check((await snapshot(page)).license.state === 'trial', 'The expired license changed the current trial');
    pass('Workspace rejects the supplied expired license and preserves the trial');
    const activated = await enterLicense(page, initialToken);
    pass('Workspace accepts the installation-bound signed activation');

    const profiles = new Map();
    for (const [browserCase, browser] of browserCases) {
      stage = browserCase + ' synthetic profile and loopback permission and cookie checks';
      const profile = await createProfile(page, fixture.server, browserCase, browser);
      if (browserCase === 'chrome') {
        await verifyLocalCheck(page, profile, 'uninitialized');
        pass('Local storage check reports a new Chrome profile as uninitialized');
      }
      await visitProfile(page, fixture, profile, browserCase);
      profiles.set(browserCase, profile);
      pass(browserCase + ' opens the loopback fixture with fresh cookie, localStorage and IndexedDB values, denies three permissions, and closes');
      if (browserCase === 'chrome') {
        await verifyLocalCheck(page, profile, 'separate');
        pass('Local storage check reports the closed Chrome profile as separate');
      }
    }

    stage = 'trash and restore through the workspace';
    const edge = profiles.get('edge');
    await profileAction(page, edge, 'trash').click();
    await waitFor(async () => {
      const state = await snapshot(page);
      return state.trash.some(item => item.id === edge.id) && !state.profiles.some(item => item.id === edge.id);
    }, 'the chosen profile to appear in the trash');
    await page.locator('details.trash summary').click();
    await profileAction(page, edge, 'restore', '#trashList').click();
    await waitFor(async () => {
      const state = await snapshot(page);
      return !state.trash.some(item => item.id === edge.id) && state.profiles.some(item => item.id === edge.id);
    }, 'the chosen profile to return from the trash');
    pass('Workspace moves a profile to trash and restores its identity');

    function checkPersistence(state, expiry) {
      check(state.edition === 'commercial' && state.license.installationId === installationId && state.license.state === 'licensed' &&
        state.license.expiresAt === expiry && state.profiles.length === profiles.size &&
        [...profiles.values()].every(profile => state.profiles.some(item =>
          ['id', 'name', 'startUrl', 'nativeBrowser', 'blockSitePermissions', 'adsCustomerId'].every(field => item[field] === profile[field]))),
      'The installation identity, license, profiles or profile settings did not persist');
    }

    stage = 'baseline restart with distinct stored markers on the same origin';
    await closeApp();
    checkPersistence(await openApp(_electron, baselineVersion), activated.expiresAt);
    await visitProfile(page, fixture, profiles.get('chrome'), 'chrome', 'chrome');
    await visitProfile(page, fixture, profiles.get('chrome-control'), 'chrome-control', 'chrome-control');
    pass(`${baselineVersion} restart retains the license, four profiles and distinct cookie, localStorage and IndexedDB values on the same origin`);

    stage = `silent ${baselineVersion} to ${candidateVersion} upgrade and data continuity`;
    await closeApp();
    check(await sha256(installer) === expectedHash, 'The installer bytes changed before the upgrade');
    // electron-builder waits for its old uninstaller before extracting and installing the new payload.
    report.upgradeSeconds = await runNsis(installer, installArgs, 360000);
    checkPersistence(await openApp(_electron, candidateVersion), activated.expiresAt);
    report.candidateVersion = candidateVersion;
    await visitProfile(page, fixture, profiles.get('chrome'), 'chrome', 'chrome');
    await visitProfile(page, fixture, profiles.get('chrome-control'), 'chrome-control', 'chrome-control');
    pass(`Silent upgrade from ${baselineVersion} to ${candidateVersion} retains the activated license, profile settings and distinct stored markers`);

    stage = `${candidateVersion} signed license renewal`;
    const renewed = await enterLicense(page, renewalToken);
    check(Date.parse(renewed.expiresAt) > Date.parse(activated.expiresAt), 'The renewal did not extend the license expiration');
    checkPersistence(await snapshot(page), renewed.expiresAt);
    pass(`${candidateVersion} accepts the signed renewal and extends the expiration`);

    stage = 'row-local storage feedback at compact width while scrolled';
    for (const width of [780, 900]) await verifyScrolledProfileNotice(page, width);
    pass(`${candidateVersion} keeps the profile actions and storage inspection notice readable at 780px and 900px`);

    for (const browserCase of ['chrome', 'edge', 'firefox']) {
      stage = browserCase + ' encrypted backup and restore of synthetic site data';
      await verifyProfileBackup(app, page, fixture, profiles.get(browserCase), browserCase, browserCase === 'chrome');
      pass(browserCase + ' restores its own cookie, localStorage and IndexedDB after an encrypted profile backup');
    }
    stage = 'independent stored markers after backup and restore';
    await visitProfile(page, fixture, profiles.get('chrome-control'), 'chrome-control', 'chrome-control');
    pass('Restoring the first Chrome profile did not change the second profile’s stored markers');

    stage = 'local synthetic Ads customer binding, duplicate protection and cancellation';
    profiles.set('ads', await verifyAdsProfile(page, userData));
    pass('The Ads editor protects a synthetic customer ID, rejects a duplicate across browsers and allows cancellation before launch');
    stage = 'commercial restart after renewal and local Ads profile creation';
    await closeApp();
    checkPersistence(await openApp(_electron, candidateVersion), renewed.expiresAt);
    pass('The upgraded application retains the renewed license, existing profiles and protected synthetic customer binding after restart');

    stage = 'redacted workspace evidence and clean exit';
    const screenshot = await page.screenshot({mask: [page.locator('#installationId'), page.locator('#licenseToken'), page.locator('.profile-ads')]});
    fs.writeFileSync(path.join(output, 'native-commercial-workspace.png'), screenshot, {flag: 'wx'});
    report.workspaceScreenshot = 'native-commercial-workspace.png';
    await closeApp();

    stage = 'silent per-user uninstall and retained synthetic data';
    await uninstallNsis(uninstaller, installRoot);
    await waitFor(() => !fs.existsSync(exe), 'uninstallation to remove the executable');
    const identity = JSON.parse(fs.readFileSync(path.join(userData, 'storage', 'installation-id.json'), 'utf8'));
    check(identity.installationId === installationId, 'Uninstall did not retain the synthetic installation identity');
    pass('Silent uninstall removes the executable and retains the synthetic app data');

    stage = `clean ${candidateVersion} installation and new trial`;
    const retainedRoot = fs.mkdtempSync(path.join(appDataRoot, 'lhm-native-acceptance-retained-'));
    check(isBelow(appDataRoot, retainedRoot) && path.relative(retainedRoot, fs.realpathSync(retainedRoot)) === '' &&
      isBelow(appDataRoot, userData) && path.relative(userData, fs.realpathSync(userData)) === '',
      'The retained synthetic data is outside the disposable app data root');
    fs.renameSync(userData, path.join(retainedRoot, productId));
    check(!fs.existsSync(userData) && !fs.existsSync(exe), 'The clean installation still has previous data or an executable');
    check(await sha256(installer) === expectedHash, 'The installer bytes changed before the clean installation');
    await runNsis(installer, installArgs);
    check(!fs.existsSync(userData) && fileIsRegular(exe) && fileIsRegular(uninstaller),
      `The clean ${candidateVersion} installer did not preserve an unused app data location`);
    const fresh = await openApp(_electron, candidateVersion);
    check(fresh.edition === 'commercial' && fresh.license.state === 'trial' && fresh.license.maxProfiles === 10 &&
      installationIdPattern.test(fresh.license.installationId) && fresh.license.installationId !== installationId &&
      !fresh.profiles.length && !fresh.trash.length && !fresh.active.length,
      `Clean ${candidateVersion} application did not start a separate empty trial`);
    pass(`Clean ${candidateVersion} installation opens an empty workspace with its own ten-profile trial`);
    stage = 'wrong installation license rejection';
    await enterLicense(page, renewalToken, 'Mã kích hoạt thuộc bản cài khác.');
    check((await snapshot(page)).license.state === 'trial', 'A license from a different installation changed the fresh trial');
    pass('The fresh installation rejects the previous installation’s license');
    stage = `uninstalling the fresh ${candidateVersion} installation`;
    await closeApp();
    await uninstallNsis(uninstaller, installRoot);
    await waitFor(() => !fs.existsSync(exe), 'clean installation uninstall to remove the executable');
    report.result = 'PASS';
  } catch (error) {
    // Child output and exception strings can include form input, environment or delegated exchange data.
    report.failure = {stage, reason: error instanceof AcceptanceFailure ? error.message : 'The stage raised an unexpected error'};
  } finally {
    try { await closeApp(); }
    catch { report.cleanupFailure = 'The installed workspace did not close cleanly'; }
    if (ownsInstallation && fileIsRegular(exe) && fileIsRegular(uninstaller)) {
      try {
        await uninstallNsis(uninstaller, installRoot);
        await waitFor(() => !fs.existsSync(exe), 'cleanup uninstall to remove the executable');
      } catch (error) {
        report.cleanupFailure ??= 'The installed workspace could not be removed';
        report.cleanupUninstallFailure = error instanceof AcceptanceFailure ? error.message : 'The uninstall raised an unexpected error';
      }
    }
    fixture.server.closeAllConnections();
    await new Promise(resolve => fixture.server.close(resolve));
    if (report.cleanupFailure) report.result = 'FAIL';
    if (output) fs.writeFileSync(path.join(output, 'native-commercial-clean-windows.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    console.log(JSON.stringify(report, null, 2));
    if (report.result !== 'PASS') process.exitCode = 1;
  }
}

module.exports = {verifyAdsProfile,verifyLocalCheck,selectWorkspace};

if (require.main === module) main().catch(() => {
  console.error('FAIL Native commercial acceptance could not write or finalize its evidence');
  process.exitCode = 1;
});
