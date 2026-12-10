'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {PUBLIC_KEY, signLicense} = require('../src/licensing/manager');
const {createNativeService, validateEdition} = require('../src/native/service');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lhm-native-service-'));
const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
const fingerprint = key => crypto.createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex');
const edition = {
  schema:'lhm.native-edition.v1', mode:'qa', productId:'com.lhmcrm.browser.native.qa',
  productName:'LHM Browser Native QA', licenseIssuerPublicKeyPem:publicKey.export({format:'pem',type:'spki'}),
  licenseIssuerSpkiSha256:fingerprint(publicKey)
};

async function run() {
  assert.throws(() => validateEdition({...edition, licenseIssuerSpkiSha256:'0'.repeat(64)}));
  assert.throws(() => validateEdition({...edition, mode:'commercial', productId:'com.lhmcrm.browser.native',
    productName:'LHM Browser Native', licenseIssuerPublicKeyPem:PUBLIC_KEY,
    licenseIssuerSpkiSha256:fingerprint(crypto.createPublicKey(PUBLIC_KEY))}));

  let now = Date.parse('2026-12-07T06:00:00Z');
  const calls = [];
  let failStart = false;
  const launcherFactory = (store, options) => {
    assert.equal(options.nativeOnly, true);
    return {
      listActive:() => [],
      start:id => { if (failStart) throw Error('Không tìm thấy trình duyệt.'); calls.push(store.getProfile(id)); return {profileId:id}; },
      stop:id => ({success:true, id}),
      isBusy:() => false,
      findNativeBrowserBinary:() => 'installed'
    };
  };
  const options = {storageDir:root, edition, clock:() => now, launcherFactory};
  const service = createNativeService(options);
  const initial = service.snapshot();
  assert.equal(initial.edition,'qa');
  assert.equal(initial.license.state,'trial');
  assert.equal(initial.license.maxProfiles,10);
  assert.deepEqual(initial.engines.map(engine => engine.id),['chrome','edge','firefox']);

  const requests = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHYQAAAAASUVORK5CYII=', 'base64');
  let chromeBinary = path.join(root,'chrome.exe');
  const edgeBinary = path.join(root,'msedge.exe');
  const withIcons = createNativeService({
    ...options,
    launcherFactory: (store, launcherOptions) => ({
      ...launcherFactory(store,launcherOptions),
      findNativeBrowserBinary(id) {
        if (id === 'chrome') return chromeBinary;
        if (id === 'edge') return edgeBinary;
        throw Error('Synthetic Firefox unavailable');
      }
    }),
    async readBrowserIcon(executable) {
      requests.push(executable);
      if (executable === edgeBinary) throw Error('Synthetic icon failure');
      return png;
    }
  });
  const [iconState, duplicate] = await Promise.all([withIcons.snapshotWithIcons(), withIcons.snapshotWithIcons()]);
  const expectedIcon = 'data:image/png;base64,' + png.toString('base64');
  assert.deepEqual(iconState.engines,[{id:'chrome',available:true,icon:expectedIcon},
    {id:'edge',available:true},{id:'firefox',available:false}]);
  assert.deepEqual(duplicate.engines,iconState.engines);
  assert.equal(requests.filter(request => request === chromeBinary).length,1);
  assert.equal(requests.length,2);
  assert(!JSON.stringify(iconState.engines).includes('.exe'));
  chromeBinary = path.join(root,'updated','chrome.exe');
  assert.equal((await withIcons.snapshotWithIcons()).engines[0].icon,expectedIcon);
  assert(requests.includes(chromeBinary),'Changing the discovered executable must invalidate the icon cache');

  const input = {name:'Fixture', startUrl:'http://127.0.0.1:8123/', nativeBrowser:'firefox', blockSitePermissions:true};
  assert.throws(() => service.saveProfile({...input, fingerprint:{mode:'custom'}}), /hồ sơ/i);
  assert.throws(() => service.saveProfile({...input, nativeBrowser:'camoufox'}), /trình duyệt/i);
  assert.throws(() => service.saveProfile({...input, startUrl:'file:///C:/Windows/win.ini'}), /HTTP/i);
  const created = service.saveProfile(input);
  assert.equal(created.nativeBrowser,'firefox');
  assert.equal(created.blockSitePermissions,true);
  const empty = service.inspectProfile(created.id);
  assert.equal(empty.state,'uninitialized');
  assert(empty.checks.every(check => check.ok));
  const geckoRoot = path.join(root,'gecko-profiles',created.id);
  assert(!fs.existsSync(geckoRoot),'Inspection must not create a browser profile');
  fs.mkdirSync(geckoRoot,{recursive:true});
  const marker = path.join(geckoRoot,'cookies.sqlite');
  fs.writeFileSync(marker,'Synthetic fixture');
  assert.equal(service.inspectProfile(created.id).state,'separate');
  const shared = path.join(root,'synthetic-shared.sqlite');
  fs.linkSync(marker,shared);
  assert.equal(service.inspectProfile(created.id).state,'blocked');
  await assert.rejects(service.startProfile(created.id), /Kiểm tra/i);
  assert.equal(calls.length,0,'Detected shared storage must block launch');
  fs.unlinkSync(shared);
  assert.deepEqual(service.listProfileBackups(created.id), []);
  const backupPassword = 'synthetic-backup-password';
  const backup = service.createProfileBackup(created.id, backupPassword);
  assert.equal(backup.files, 1);
  assert.equal(service.listProfileBackups(created.id)[0].id, backup.id);
  fs.writeFileSync(marker, 'Later synthetic fixture');
  assert.throws(() => service.restoreProfileBackup(created.id, backup.id, 'wrong-password-long-enough'));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'Later synthetic fixture');
  assert.equal(service.restoreProfileBackup(created.id, backup.id, backupPassword).restored, true);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'Synthetic fixture');
  assert.throws(() => service.saveProfile({...input,id:created.id,nativeBrowser:'edge'}), /hồ sơ mới/i);
  await service.startProfile(created.id);
  assert.equal(calls[0].engine_type,'firefox');
  assert.deepEqual(calls[0].fingerprint,{mode:'native'});
  assert.deepEqual(calls[0].proxy,{type:'direct'});
  failStart=true;
  const openFailure=error => /Không tìm thấy trình duyệt/.test(error.message) && !/3 lần/.test(error.message);
  await assert.rejects(service.startProfile(created.id),openFailure);
  await assert.rejects(service.startProfile(created.id),openFailure);
  await assert.rejects(service.startProfile(created.id), /3 lần.*kiểm tra/i);
  now+=61000;
  await assert.rejects(service.startProfile(created.id),openFailure);
  failStart=false;
  assert.equal(service.trashProfile(created.id),true);
  assert.equal(service.snapshot().profiles.length,0);
  assert.equal(service.snapshot().trash[0].id,created.id);
  assert.equal(service.restoreProfile(created.id).id,created.id);
  assert.equal(service.listProfileBackups(created.id)[0].id, backup.id);

  const claims = {version:2,licenseId:'lic_'+'a'.repeat(24),installationId:initial.license.installationId,
    customer:'Fixture',plan:'starter',maxProfiles:20,features:['profiles'],issuedAt:new Date(now).toISOString(),
    expiresAt:new Date(now+30*86400000).toISOString(),enforcementMode:'strict'};
  assert.throws(() => service.activateLicense(signLicense({...claims,enforcementMode:'owner_sweep'},privateKey)), /ngoại tuyến/i);
  assert.equal(service.activateLicense(signLicense(claims,privateKey)).state,'licensed');
  const restarted = createNativeService(options);
  assert.equal(restarted.snapshot().license.state,'licensed');
  assert.equal(restarted.snapshot().profiles[0].blockSitePermissions,true);
  const expiredTrash = restarted.saveProfile({...input,name:'Older fixture'});
  restarted.trashProfile(expiredTrash.id);
  now+=5*86400000;
  restarted.trashProfile(created.id);
  now+=26*86400000;
  assert.throws(() => restarted.restoreProfile(created.id), error =>
    /hết hạn/i.test(error.message) && /kích hoạt hoặc gia hạn/i.test(error.message) && !/máy chủ|sao lưu/i.test(error.message));
  assert.deepEqual(restarted.snapshot().trash.map(item => item.id),[created.id]);
  assert.throws(() => restarted.restoreProfile(expiredTrash.id), /quá hạn khôi phục/i);
  assert.throws(() => restarted.saveProfile(input), /hết hạn/i);
}

run().then(() => console.log('Native profile service: edition, profile lifecycle and offline licensing PASS'))
  .catch(error => {console.error(error);process.exitCode=1;})
  .finally(() => fs.rmSync(root,{recursive:true,force:true}));
