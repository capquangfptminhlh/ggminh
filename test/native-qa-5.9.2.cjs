'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {setTimeout: sleep} = require('node:timers/promises');

const product = 'LHM Browser Native QA';
const installerHash = '61bde0e9e9504e6cf4c17d7099ad47887abedd1458f70a5b422367cbe919ff27';
const asarHash = '06c880a539de54653c3a65183646d4049b8f1d5a2c134c0b72d6e6599d323402';
let stage = 'runner and input checks';

function regular(file) {
  assert(fs.lstatSync(file).isFile() && !path.relative(file, fs.realpathSync(file)));
}
function verify(file, expected) {
  regular(file);
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), expected);
  console.log('PASS SHA-256', expected);
}
function nsis(file, destination, env) {
  // NSIS expects /D= and _?= as the unquoted remainder of the command line.
  const result = spawnSync(file, ['/S', '/currentuser', destination], {
    argv0: '"' + file + '"', windowsVerbatimArguments: true, windowsHide: true,
    timeout: 150000, stdio: 'ignore', cwd: path.dirname(file), env
  });
  assert.equal(result.status, 0);
}
async function main() {
  const e = process.env;
  assert(process.platform === 'win32' && e.GITHUB_ACTIONS === 'true' &&
    e.LHM_RUNNER_ENVIRONMENT === 'github-hosted' && e.RUNNER_OS === 'Windows' &&
    e.GITHUB_REPOSITORY === 'capquangfptminhlh/ggminh');
  assert(path.isAbsolute(e.RUNNER_TEMP) && path.isAbsolute(e.LHM_QA_INSTALLER));
  regular(e.LHM_QA_INSTALLER);
  delete e.DEBUG;
  delete e.PWDEBUG;
  const {_electron} = require('playwright-core');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(e.RUNNER_TEMP), 'lhm-native-qa-'));
  const setup = path.join(root, 'setup.exe');
  fs.copyFileSync(e.LHM_QA_INSTALLER, setup, fs.constants.COPYFILE_EXCL);
  verify(setup, installerHash);
  const dir = path.join(root, 'installed');
  const exe = path.join(dir, product + '.exe');
  const uninstall = path.join(dir, 'Uninstall ' + product + '.exe');
  const data = path.join(root, 'lhm-native-qa-data');
  const env = Object.fromEntries(Object.entries(e).filter(([key]) =>
    /^(APPDATA|COMMONPROGRAMFILES(?:\(X86\))?|COMPUTERNAME|COMSPEC|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|NUMBER_OF_PROCESSORS|OS|PATH|PATHEXT|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i.test(key)));
  stage = 'silent per-user installation';
  assert(!fs.existsSync(dir) && !fs.existsSync(data));
  nsis(setup, '/D=' + dir, env);
  regular(uninstall);
  let passed = false;
  try {
    stage = 'installed payload';
    regular(exe);
    verify(path.join(dir, 'resources', 'app.asar'), asarHash);
    assert(!fs.existsSync(data));
    let saved;
    for (const restart of [false, true]) {
      stage = restart ? 'restart and persistence' : 'fresh trial';
      const app = await _electron.launch({executablePath: exe, cwd: dir, timeout: 30000,
        env: {...env, LHM_NATIVE_QA_DATA_DIR: data}});
      const child = app.process();
      try {
        const page = await app.firstWindow({timeout: 30000});
        await page.locator('#newProfile:enabled').waitFor({timeout: 30000});
        const runtime = await app.evaluate(({app}) => [app.getPath('exe'), app.getPath('userData'), app.getVersion()]);
        assert(!path.relative(exe, runtime[0]) && !path.relative(data, runtime[1]) && runtime[2] === '5.9.2');
        const state = await page.evaluate(() => window.lhm.snapshot());
        assert(state.edition === 'qa' && state.license.state === 'trial' && state.license.maxProfiles === 10);
        assert(!state.active.length && !state.trash.length);
        if (!restart) {
          assert.equal(state.profiles.length, 0);
          saved = await page.evaluate(() => window.lhm.saveProfile({
            name: 'QA persistence', nativeBrowser: 'edge', startUrl: 'http://127.0.0.1:8123/'
          }));
          assert(saved.id && saved.name === 'QA persistence');
        } else {
          assert.equal(state.profiles.length, 1);
          assert.equal(state.profiles[0].id, saved.id);
          assert.equal(state.profiles[0].name, saved.name);
          await page.locator('#profileList').getByText(saved.name, {exact:true}).waitFor({timeout: 15000});
        }
      } finally {
        const timer = setTimeout(() => child.kill(), 15000);
        try { await app.close(); } finally { clearTimeout(timer); }
        assert.equal(child.exitCode, 0);
      }
      console.log('PASS', stage);
    }
    passed = true;
  } finally {
    const previous = stage;
    stage = 'owned installation cleanup';
    assert(!path.relative(root, fs.realpathSync(root)) && !path.relative(dir, fs.realpathSync(dir)));
    regular(uninstall);
    const copy = path.join(root, 'uninstaller.exe');
    fs.copyFileSync(uninstall, copy, fs.constants.COPYFILE_EXCL);
    nsis(copy, '_?=' + dir, env);
    for (let i = 0; i < 60 && fs.existsSync(exe); i++) await sleep(250);
    assert(!fs.existsSync(exe));
    console.log('PASS uninstall');
    if (!passed) stage = previous;
  }
}
main().catch(() => {
  console.error('FAIL Native QA 5.9.2 at', stage);
  process.exitCode = 1;
});
