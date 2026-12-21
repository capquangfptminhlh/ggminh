'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createEdition, stageNativeApp, stageElectronRuntime, parseArguments,
  NATIVE_FILES, SHARED_FILES, UNPACKED_FILES, ELECTRON_VERSION, PLAYWRIGHT_FILES,
} = require('../tools/build-native-windows');
const {PUBLIC_KEY: PREVIEW_PUBLIC_KEY} = require('../src/licensing/manager');
const {validateEdition} = require('../src/native/service');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lhm-native-package-'));
function put(base, file, data) {
  const destination = path.join(base, file);
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.writeFileSync(destination, data);
}
function publicEvidence(publicKey) {
  const key = crypto.createPublicKey(publicKey);
  const pem = key.export({type: 'spki', format: 'pem'});
  const der = key.export({type: 'spki', format: 'der'});
  return {pem, sha256: crypto.createHash('sha256').update(der).digest('hex')};
}

try {
  const publicKey = crypto.generateKeyPairSync('ed25519').publicKey;
  const {pem, sha256} = publicEvidence(publicKey.export({type: 'spki', format: 'pem'}));
  const qa = createEdition('qa', pem, sha256);
  const commercial = createEdition('commercial', pem, sha256);
  assert.equal(qa.schema, 'lhm.native-edition.v1');
  assert.equal(qa.licenseIssuerPublicKeyPem, pem);
  assert.equal(qa.licenseIssuerSpkiSha256, sha256);
  assert.notEqual(qa.productId, commercial.productId);
  assert.notEqual(qa.productName, commercial.productName);
  const released = publicEvidence('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAsr6lWSmIvhGU8TkLorjv/EtkdvQguztM2M8gAb79xkg=\n-----END PUBLIC KEY-----\n');
  const testing = publicEvidence('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEABPCVUyCRxZjDFzLYemeK0mOWrF5o63m7aGEyafwf7Ng=\n-----END PUBLIC KEY-----\n');
  assert.throws(() => createEdition('commercial',testing.pem,testing.sha256),/exchange/);
  assert.throws(() => createEdition('qa',released.pem,released.sha256),/exchange/);
  assert.throws(() => stageNativeApp(root,path.join(root,'unexpected'),commercial),/release issuer/);
  assert.throws(() => validateEdition(commercial),/không khớp/);
  assert.doesNotThrow(() => validateEdition(createEdition('commercial',released.pem,released.sha256)));
  assert.doesNotThrow(() => validateEdition(createEdition('qa',testing.pem,testing.sha256)));
  assert.throws(() => createEdition('commercial', pem, '0'.repeat(64)), /fingerprint/i);
  const preview = publicEvidence(PREVIEW_PUBLIC_KEY);
  assert.throws(() => createEdition('commercial', preview.pem, preview.sha256), /preview/i);
  assert.throws(() => createEdition('qa', '-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----', sha256), /public.*PEM/i);
  const nonEd25519 = publicEvidence(crypto.generateKeyPairSync('ec', {namedCurve: 'prime256v1'}).publicKey.export({type: 'spki', format: 'pem'}));
  assert.throws(() => createEdition('qa', nonEd25519.pem, nonEd25519.sha256), /Ed25519/);

  const repository = path.join(root, 'repo');
  put(repository, 'package.json', '{"version":"5.8.0","dependencies":{"camoufox":"fixture"}}');
  for (const file of [...NATIVE_FILES, ...SHARED_FILES]) put(repository, file, 'fixture\n');
  put(repository, 'src/licensing/manager.js', "const PUBLIC_KEY='" + PREVIEW_PUBLIC_KEY.replace(/\n/g, '\\n') + "';\n");
  for (const file of [
    'main.js','preload.js','src/ui/index.html','src/automation/studio.js',
    'resources/camoufox-engine/release.json','node_modules/camoufox/index.js',
    'src/native/ui/extra.js','src/native/private.pem','src/native/edition.json',
  ]) put(repository, file, 'Excluded fixture\n');

  for(const name of PLAYWRIGHT_FILES) {
    const bytes = fs.readFileSync(path.resolve(__dirname,'../node_modules/playwright-core',name));
    put(repository,'node_modules/playwright-core/'+name,bytes);
  }
  put(repository,'node_modules/playwright-core/cli.js','excluded');
  const stage = path.join(root, 'stage');
  const expected = stageNativeApp(repository, stage, qa);
  for (const file of [...NATIVE_FILES, ...SHARED_FILES]) {
    assert(fs.existsSync(path.join(stage, file)), file);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stage, 'src/native/edition.json'), 'utf8')), qa);
  const stagedPackage = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  assert.equal(stagedPackage.main, 'src/native/main.js');
  assert.equal(stagedPackage.dependencies, undefined);
  const manager = fs.readFileSync(path.join(stage, 'src/licensing/manager.js'), 'utf8');
  assert.match(manager, /require\('\.\.\/native\/edition\.json'\)\.licenseIssuerPublicKeyPem/);
  assert(!manager.includes(PREVIEW_PUBLIC_KEY.split('\n')[1]));
  for (const file of ['main.js','preload.js','src/ui/index.html','node_modules','resources',
    'src/native/ui/extra.js','src/native/private.pem']) {
    assert(!fs.existsSync(path.join(stage, file)), file);
  }
  assert.deepEqual(expected.unpacked, UNPACKED_FILES);
  assert(!fs.existsSync(path.join(stage,'vendor/playwright-core/cli.js')));
  for(const name of PLAYWRIGHT_FILES) {
    assert(expected.files.includes('vendor/playwright-core/'+name));
    assert.deepEqual(fs.readFileSync(path.join(stage,'vendor/playwright-core',name)),
      fs.readFileSync(path.join(repository,'node_modules/playwright-core',name)));
  }
  put(repository,'node_modules/playwright-core/index.js','modified');
  assert.throws(() => stageNativeApp(repository,path.join(root,'modified-stage'),qa), /Playwright/);
  assert(expected.unpacked.includes('tools/extract-signed-engine.ps1'));
  for (const module of [
    'camoufoxPinnedManager.js', 'camoufoxPinnedTree.js', 'camoufoxPinnedInstall.js',
    'camoufoxPinnedZip.js', 'camoufoxPinnedWorker.js',
    'camoufox-pinned-manifest.json', 'bundledEngineManager.js', 'runtimeRegistry.js',
  ]) {
    assert(expected.files.includes('src/engine/' + module), module);
  }
  assert(!expected.files.includes('src/engine/adapters/CamoufoxAdapter.js'));

  const runtimeInput = path.join(root, 'previous-preview');
  put(runtimeInput, 'version', ELECTRON_VERSION + '\n');
  put(runtimeInput, 'LHM Ads Browser.exe', 'synthetic runtime executable');
  put(runtimeInput, 'LICENSE.electron.txt', 'electron license');
  put(runtimeInput, 'LICENSES.chromium.html', 'chromium license');
  put(runtimeInput, 'locales/en-US.pak', 'locale');
  put(runtimeInput, 'resources/app.asar', 'legacy application');
  put(runtimeInput, 'resources/lhm-camoufox/release.json', 'legacy browser resources');
  const runtime = path.join(root, 'electron-clean');
  stageElectronRuntime(runtimeInput, runtime);
  assert(fs.existsSync(path.join(runtime, 'electron.exe')));
  assert(fs.existsSync(path.join(runtime, 'locales/en-US.pak')));
  assert(!fs.existsSync(path.join(runtime, 'resources/app.asar')));
  assert(!fs.existsSync(path.join(runtime, 'resources/lhm-camoufox')));
  assert(!fs.existsSync(path.join(runtime, 'LHM Ads Browser.exe')));

  const baseArgs = ['--issuer-spki-sha256', sha256, '--output', path.join(root, 'cli-output')];
  const pubFile = path.join(root, 'issuer.pub');
  assert.throws(() => parseArguments(['--mode', 'qa', '--issuer-public-key', pubFile, ...baseArgs]), /qa-public-key/);
  assert.throws(() => parseArguments(['--mode','commercial','--issuer-public-key',pubFile, ...baseArgs,
    '--qa-runtime-from-preview', runtimeInput]), /QA mode/i);
  assert.equal(parseArguments(['--mode','qa','--qa-public-key',pubFile,...baseArgs,'--stage-only']).stageOnly, true);
  console.log('Native Windows package staging: edition pins, process separation, allowlist and clean runtime passed');
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}
