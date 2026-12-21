'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {parseArgs} = require('node:util');
const {COMMERCIAL,QA,matchesReleaseIssuer} = require('../src/native/issuerRoles');

const ELECTRON_VERSION = '44.10.2';
const BUILDER_VERSION = '26.18.0';
const EDITION_FILE = 'src/native/edition.json';
const PRODUCT = {
  qa: {productId: 'com.lhmcrm.browser.native.qa', productName: 'LHM Browser Native QA', name: 'lhm-browser-native-qa'},
  commercial: {productId: 'com.lhmcrm.browser.native', productName: 'LHM Browser Native', name: 'lhm-browser-native'},
};
const PREVIEW_FINGERPRINTS = new Set([
  '4d7706893b134e4cb2cfe266eebed30ed9bf5ea4c17a4317d18744b00fdf9117',
  '725db6213590c11a4d5677830d9095edefadf1fde5de94e74b815ebd539cdff0',
]);
const PUBLISHER_FINGERPRINTS = new Set([
  '38f6fa46737e0aac141c05c62597def7fb016bcac332c0cd7fdf0ea13456f228', // application update
  'bec427c07429ce294944b040f0bb3f0b5686fa7137cdd60cad80cbb814f2f4e4', // engine distributor
]);

// This is a payload allowlist. Keep callers for the native paths covered when
// changing shared modules. Do not copy directory trees from the Preview app.
const NATIVE_FILES = [
  'src/native/main.js',
  'src/native/preload.js',
  'src/native/service.js',
  'src/native/issuerRoles.js',
  'src/native/activity.js',
  'src/native/adsProfiles.js',
  'src/native/profileBackups.js',
  'src/native/proxyCheck.js',
  'src/native/sessionIsolation.js',
  'src/native/isolationWorker.js',
  'src/native/isolationProbe.js',
  'src/native/ui/index.html',
  'src/native/ui/renderer.js',
  'src/native/ui/style.css',
  'src/native/ui/assets/profile-workspace.png',
  'src/native/ui/assets/camoufox.png',
  'src/native/ui/assets/camoufox-NOTICE.txt',
  'src/native/ui/fonts/BeVietnamPro-Regular.ttf',
  'src/native/ui/fonts/BeVietnamPro-Medium.ttf',
  'src/native/ui/fonts/BeVietnamPro-SemiBold.ttf',
  'src/native/ui/fonts/BeVietnamPro-Bold.ttf',
  'src/native/ui/fonts/OFL.txt',
];
const UNPACKED_FILES = [
  'src/engine/jobSupervisorBridge.js',
  'src/engine/windowsJobSupervisor.ps1',
  'tools/extract-signed-engine.ps1',
];
const SHARED_FILES = [
  'src/db/store.js',
  'src/engine/EngineFactory.js',
  'src/engine/adapters/ChromiumAdapter.js',
  'src/engine/adapters/FirefoxAdapter.js',
  'src/engine/browserDiagnostics.js',
  'src/engine/browserLauncher.js',
  'src/engine/bundledEngineManager.js',
  'src/engine/camoufox-pinned-manifest.json',
  'src/engine/camoufoxPinnedInstall.js',
  'src/engine/camoufoxPinnedManager.js',
  'src/engine/camoufoxPinnedTree.js',
  'src/engine/camoufoxPinnedWorker.js',
  'src/engine/camoufoxPinnedZip.js',
  'src/engine/downloadDirectory.js',
  'src/engine/geckoProxy.js',
  'src/engine/jobCompletionEvidence.js',
  'src/engine/jobSupervisor.js',
  'src/engine/launchArgs.js',
  'src/engine/processStopper.js',
  'src/engine/profileProcessLock.js',
  'src/engine/proxyLaunchPreflight.js',
  'src/engine/runtimeRegistry.js',
  'src/engine/sitePermissionDefaults.js',
  'src/health/proxyValidation.js',
  'src/licensing/enforcement.js',
  'src/licensing/manager.js',
  'src/ops/sessionSnapshots.js',
  'src/privacy/isolation.js',
  ...UNPACKED_FILES,
];
const ELECTRON_FILES = [
  'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll',
  'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll', 'icudtl.dat', 'libEGL.dll',
  'libGLESv2.dll', 'LICENSE', 'LICENSE.electron.txt', 'LICENSES.chromium.html',
  'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'version',
  'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll',
];
const LOCALE_FILE = /^locales\/[A-Za-z0-9-]+\.pak$/;
const FINGERPRINT = /^[a-f0-9]{64}$/;
const PUBLIC_PEM = /^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----(?:\r?\n)?$/;

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function spkiSha256(key) {
  return sha256(key.export({type: 'spki', format: 'der'}));
}

function createEdition(mode, publicKeyPem, expectedSha256) {
  if (!Object.hasOwn(PRODUCT, mode)) throw Error('Specify --mode qa or commercial');
  if (typeof publicKeyPem !== 'string' || !PUBLIC_PEM.test(publicKeyPem))
    throw Error('Issuer input must be a single public SPKI PEM');
  if (!FINGERPRINT.test(expectedSha256 || ''))
    throw Error('Specify the expected SPKI SHA-256 fingerprint (64 lowercase hex characters)');
  let key;
  try {
    key = crypto.createPublicKey(publicKeyPem);
  } catch {
    throw Error('Invalid issuer public SPKI PEM');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Issuer must be an Ed25519 public key');
  const licenseIssuerSpkiSha256 = spkiSha256(key);
  if (licenseIssuerSpkiSha256 !== expectedSha256) throw Error('Issuer SPKI fingerprint mismatch');
  if (PREVIEW_FINGERPRINTS.has(licenseIssuerSpkiSha256)) throw Error('Preview issuer cannot be packaged for this edition');
  if (PUBLISHER_FINGERPRINTS.has(licenseIssuerSpkiSha256)) throw Error('Publisher key cannot be reused as a license issuer');
  if ((mode === 'commercial' && licenseIssuerSpkiSha256 === QA) ||
      (mode === 'qa' && licenseIssuerSpkiSha256 === COMMERCIAL))
    throw Error('Cannot exchange QA and commercial license issuers');
  const {productId, productName} = PRODUCT[mode];
  return {
    schema: 'lhm.native-edition.v1', mode, productId, productName,
    licenseIssuerPublicKeyPem: key.export({type: 'spki', format: 'pem'}),
    licenseIssuerSpkiSha256,
  };
}

function parseArguments(args) {
  const {values} = parseArgs({
    args,
    options: {
      mode: {type: 'string'},
      'qa-public-key': {type: 'string'},
      'issuer-public-key': {type: 'string'},
      'issuer-spki-sha256': {type: 'string'},
      output: {type: 'string'},
      'tool-node-modules': {type: 'string'},
      'qa-runtime-from-preview': {type: 'string'},
      'stage-only': {type: 'boolean'},
    },
  });
  const mode = values.mode;
  if (!Object.hasOwn(PRODUCT, mode)) throw Error('Specify --mode qa or commercial');
  const neededIssuerOption = mode === 'qa' ? 'qa-public-key' : 'issuer-public-key';
  const otherIssuerOption = mode === 'qa' ? 'issuer-public-key' : 'qa-public-key';
  if (!values[neededIssuerOption] || values[otherIssuerOption])
    throw Error('Specify only --' + neededIssuerOption + ' for ' + mode + ' mode');
  if (mode !== 'qa' && values['qa-runtime-from-preview'])
    throw Error('--qa-runtime-from-preview is available only in QA mode');
  for (const option of [neededIssuerOption, 'output', 'tool-node-modules', 'qa-runtime-from-preview']) {
    if ((values[option] !== undefined || option === 'output') && !path.isAbsolute(values[option] || ''))
      throw Error('--' + option + ' must be an absolute path');
  }
  if (!FINGERPRINT.test(values['issuer-spki-sha256'] || ''))
    throw Error('Specify --issuer-spki-sha256 with the expected lowercase fingerprint');
  return {
    mode,
    publicKeyPath: values[neededIssuerOption],
    expectedSha256: values['issuer-spki-sha256'],
    output: values.output,
    toolNodeModules: values['tool-node-modules'],
    qaRuntime: values['qa-runtime-from-preview'],
    stageOnly: values['stage-only'] === true,
  };
}

function requireRegularFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected regular file: ' + file);
  return stat;
}

function writeNew(destination, contents) {
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.writeFileSync(destination, contents, {flag: 'wx'});
}

function readSource(root, relative) {
  const file = path.join(root, relative);
  requireRegularFile(file);
  const actual = path.relative(root, fs.realpathSync(file));
  if (actual.startsWith('..') || path.isAbsolute(actual))
    throw Error('Source file escapes the worktree: ' + relative);
  return fs.readFileSync(file);
}

// Only the in-process Firefox driver and its notices are required. Keep the
// CLI, browser downloads, optional codecs and package managers out of the app.
const PLAYWRIGHT_FILES = Object.freeze([
  'package.json', 'browsers.json', 'index.js', 'lib/bootstrap.js',
  'lib/coreBundle.js', 'lib/utilsBundle.js', 'lib/utilsBundle.js.LICENSE',
  'lib/webp_codec.LICENSE', 'LICENSE', 'NOTICE', 'ThirdPartyNotices.txt'
].sort());
const PLAYWRIGHT_PIN = 'b215448fb7c7f80cdcfd56ecfffc28244c6feef08be3d2d6247d5735552dd34a';

function stagePlaywright(root,stage) {
  const payload = PLAYWRIGHT_FILES.map(name => [name, readSource(root, 'node_modules/playwright-core/' + name)]);
  const hashes = payload.map(([name,bytes]) => name + '\0' + sha256(bytes) + '\n').join('');
  if (sha256(hashes) !== PLAYWRIGHT_PIN)
    throw Error('Unexpected Playwright Core runtime. Check the pinned 1.62.0 package.');
  return payload.map(([name,bytes]) => {
    const relative = 'vendor/playwright-core/' + name;
    writeNew(path.join(stage,relative),bytes);
    return relative;
  });
}

function stageNativeApp(repositoryRoot, stage, edition) {
  if (!matchesReleaseIssuer(edition.mode,edition.licenseIssuerSpkiSha256))
    throw Error('Unexpected release issuer for the requested edition');
  const root = fs.realpathSync(repositoryRoot);
  const {version} = JSON.parse(readSource(root, 'package.json'));
  const {name} = PRODUCT[edition.mode];
  const metadata = {
    name, version, private: true, productName: edition.productName,
    description: 'Local browser profile management',
    author: 'LHM',
    main: 'src/native/main.js',
  };
  fs.mkdirSync(stage);
  const files = ['package.json', EDITION_FILE, ...NATIVE_FILES, ...SHARED_FILES, ...stagePlaywright(root,stage)].sort();
  for (const relative of [...NATIVE_FILES, ...SHARED_FILES]) {
    let contents = readSource(root, relative);
    if (relative === 'src/licensing/manager.js') {
      const source = contents.toString('utf8');
      const previewPin = /^const PUBLIC_KEY='([^']*)';$/m;
      const pinned = source.match(previewPin);
      if (!pinned) throw Error('Expected the shared license manager public key declaration');
      const key = crypto.createPublicKey(pinned[1].replace(/\\n/g, '\n'));
      if (spkiSha256(key) === edition.licenseIssuerSpkiSha256)
        throw Error('Edition must not reuse the shared Preview issuer');
      contents = source.replace(previewPin,
        "const PUBLIC_KEY=require('../native/edition.json').licenseIssuerPublicKeyPem;");
    }
    writeNew(path.join(stage, relative), contents);
  }
  writeNew(path.join(stage, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
  writeNew(path.join(stage, EDITION_FILE), JSON.stringify(edition, null, 2) + '\n');
  return {metadata, files, unpacked: UNPACKED_FILES};
}

function stageElectronRuntime(input, destination) {
  const root = fs.realpathSync(input);
  const version = readSource(root, 'version').toString('utf8').trim();
  if (version !== ELECTRON_VERSION) throw Error('QA Electron runtime must match ' + ELECTRON_VERSION);
  const executable = fs.existsSync(path.join(root, 'electron.exe')) ? 'electron.exe' : 'LHM Ads Browser.exe';
  fs.mkdirSync(destination);
  writeNew(path.join(destination, 'electron.exe'), readSource(root, executable));
  for (const name of ELECTRON_FILES) {
    if (fs.existsSync(path.join(root, name)))
      writeNew(path.join(destination, name), readSource(root, name));
  }
  requireRegularFile(path.join(destination, 'LICENSES.chromium.html'));
  if (!fs.existsSync(path.join(destination, 'LICENSE')) && !fs.existsSync(path.join(destination, 'LICENSE.electron.txt')))
    throw Error('QA Electron runtime is missing its license');
  for (const file of fs.readdirSync(path.join(root, 'locales')).sort()) {
    const relative = 'locales/' + file;
    if (LOCALE_FILE.test(relative)) writeNew(path.join(destination, relative), readSource(root, relative));
  }
  fs.mkdirSync(path.join(destination, 'resources'));
}

function regularFilesUnder(directory, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const absolute = path.join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory()) files.push(...regularFilesUnder(absolute, relative + '/'));
    else {
      requireRegularFile(absolute);
      files.push(relative);
    }
  }
  return files;
}

function checkSameFiles(actual, expected, label) {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const extras = actual.filter(file => !expectedSet.has(file));
  const missing = expected.filter(file => !actualSet.has(file));
  if (extras.length || missing.length) throw Error(label + ' mismatch; extra: ' + extras.join(', ') + '; missing: ' + missing.join(', '));
}

function auditPackagedApp(asar, appOutDir, stage, staged, edition) {
  const resources = path.join(appOutDir, 'resources');
  const archive = path.join(resources, 'app.asar');
  requireRegularFile(archive);
  const files = [];
  const expected = new Set(staged.files);
  for (const listed of asar.listPackage(archive)) {
    const relative = listed.replace(/\\/g, '/').replace(/^\/+/, '');
    const archived = path.normalize(relative);
    const stat = asar.statFile(archive, archived, false);
    if (stat.files) continue;
    if (stat.link) throw Error('Unexpected archive link: ' + relative);
    if (!expected.has(relative)) throw Error('Unexpected ASAR file: ' + relative);
    files.push(relative);
    if (Boolean(stat.unpacked) !== UNPACKED_FILES.includes(relative))
      throw Error('Incorrect ASAR unpack rule: ' + relative);
    const payload = asar.extractFile(archive, archived);
    if (relative === 'package.json') {
      const metadata = JSON.parse(payload);
      const {name, version, main, productName} = staged.metadata;
      if (metadata.name !== name || metadata.version !== version || metadata.main !== main ||
          metadata.productName !== productName || Object.keys(metadata.dependencies || {}).length)
        throw Error('Unexpected packaged application metadata');
    } else if (!payload.equals(fs.readFileSync(path.join(stage, relative)))) {
      throw Error('Packaged source differs from staging: ' + relative);
    }
  }
  checkSameFiles(files, staged.files, 'ASAR files');
  checkSameFiles(regularFilesUnder(path.join(resources, 'app.asar.unpacked')), UNPACKED_FILES, 'ASAR unpacked files');
  const expectedExe = edition.productName + '.exe';
  const resourceFiles = new Set(['resources/app.asar', 'resources/elevate.exe',
    ...UNPACKED_FILES.map(file => 'resources/app.asar.unpacked/' + file)]);
  for (const relative of regularFilesUnder(appOutDir)) {
    if (relative !== expectedExe && !ELECTRON_FILES.includes(relative) &&
        !LOCALE_FILE.test(relative) && !resourceFiles.has(relative))
      throw Error('Unexpected Windows package file: ' + relative);
  }
  requireRegularFile(path.join(appOutDir, expectedExe));
  requireRegularFile(path.join(appOutDir, 'LICENSE.electron.txt'));
  requireRegularFile(path.join(appOutDir, 'LICENSES.chromium.html'));
  return {asarSha256: sha256(fs.readFileSync(archive)), files: staged.files};
}

function checkStagedDependencies(stage) {
  // The native service must load without the rest of this repository or its
  // dependencies. The GUI and browser processes are never started here.
  const script = [
    "const path = require('node:path');",
    "const root = require('node:fs').realpathSync(process.cwd());",
    "require('./src/native/service.js');",
    "require('./src/engine/camoufoxPinnedManager.js');",
    "require('./src/native/sessionIsolation.js');",
    "require('./src/native/isolationProbe.js');",
    "const driver = require('./vendor/playwright-core/index.js');",
    "if(typeof driver.firefox.launchPersistentContext !== 'function') throw Error('Missing Firefox driver');",
    "for (const file of Object.keys(require.cache)) {",
    "  const relative = path.relative(root, file);",
    "  if (relative.startsWith('..') || path.isAbsolute(relative))",
    "    throw Error('Native service dependency was loaded from outside staging');",
    "}",
  ].join('\n');
  execFileSync(process.execPath, ['--no-global-search-paths', '-e', script], {
    cwd: stage, stdio: 'inherit',
  });
}

function loadBuildTools(toolNodeModules) {
  const search = toolNodeModules || path.resolve(__dirname, '../node_modules');
  const resolve = name => require.resolve(name, {paths: [path.dirname(search), search]});
  const electron = require(resolve('electron/package.json'));
  const builder = require(resolve('electron-builder/package.json'));
  if (electron.version !== ELECTRON_VERSION || builder.version !== BUILDER_VERSION)
    throw Error('Expected Electron ' + ELECTRON_VERSION + ' and electron-builder ' + BUILDER_VERSION);
  return {builder: require(resolve('electron-builder')), asar: require(resolve('@electron/asar'))};
}

function unsignedBuildEnvironment() {
  // Build tooling must ignore ambient signing config. Publishing is also
  // disabled at the electron-builder call site.
  for (const key of Object.keys(process.env)) {
    if (/^(?:WIN_)?CSC_|^SIGNTOOL_/i.test(key)) delete process.env[key];
  }
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
}

async function main(args) {
  const options = parseArguments(args);
  const root = path.resolve(__dirname, '..');
  const stat = requireRegularFile(options.publicKeyPath);
  if (stat.size > 4096) throw Error('Issuer input must be a single public SPKI PEM');
  const edition = createEdition(options.mode, fs.readFileSync(options.publicKeyPath, 'utf8'), options.expectedSha256);
  const stage = path.join(options.output, 'stage');
  const out = path.join(options.output, 'out');
  fs.mkdirSync(options.output);
  const staged = stageNativeApp(root, stage, edition);
  checkStagedDependencies(stage);
  console.log('Staged ' + edition.productName + ', issuer SPKI SHA-256 ' + edition.licenseIssuerSpkiSha256);
  if (options.stageOnly) return;

  const {builder, asar} = loadBuildTools(options.toolNodeModules);
  const runtime = options.qaRuntime ? path.join(options.output, 'electron-runtime') : null;
  if (runtime) stageElectronRuntime(options.qaRuntime, runtime);
  unsignedBuildEnvironment();
  const artifactName = edition.productName.replace(/ /g, '-') + '-' + staged.metadata.version + '-Setup-x64.exe';
  const audit = ({appOutDir}) => auditPackagedApp(asar, appOutDir, stage, staged, edition);
  await builder.build({
    projectDir: stage,
    targets: builder.Platform.WINDOWS.createTarget(['nsis'], builder.Arch.x64),
    publish: 'never',
    config: {
      appId: edition.productId,
      productName: edition.productName,
      electronVersion: ELECTRON_VERSION,
      ...(runtime ? {electronDist: runtime} : {}),
      directories: {output: out},
      npmRebuild: false,
      // electron-builder normalizes its file list in place.
      files: [...staged.files],
      asar: true,
      asarUnpack: [...UNPACKED_FILES],
      win: {
        target: [{target: 'nsis', arch: ['x64']}],
        forceCodeSigning: false,
        icon: path.join(root, 'build', 'icon.ico'),
      },
      nsis: {
        artifactName, oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true, deleteAppDataOnUninstall: false,
      },
      afterPack: audit,
    },
  });
  const payload = audit({appOutDir: path.join(out, 'win-unpacked')});
  const installer = path.join(out, artifactName);
  requireRegularFile(installer);
  const build = {
    mode: edition.mode,
    version: staged.metadata.version,
    productId: edition.productId,
    licenseIssuerSpkiSha256: edition.licenseIssuerSpkiSha256,
    installer: artifactName,
    installerSha256: sha256(fs.readFileSync(installer)),
    ...payload,
  };
  writeNew(path.join(out, 'native-package-evidence.json'), JSON.stringify(build, null, 2) + '\n');
  console.log('Installer: ' + installer);
  console.log('Installer SHA-256: ' + build.installerSha256);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  fs.writeSync(2, String(error?.message || error) + '\n');
  process.exit(1);
});

module.exports = {
  ELECTRON_VERSION, NATIVE_FILES, SHARED_FILES, UNPACKED_FILES, PLAYWRIGHT_FILES, createEdition,
  stageNativeApp, stageElectronRuntime, parseArguments, auditPackagedApp, checkStagedDependencies,
};
