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

async function verifyCamoufoxService(options) {
  const storageDir = path.join(options.storageDir,'optional-camoufox');
  let verified = false;
  let launchAllowed = true;
  let verificationCount = 0;
  let launched = 0;
  const camoufox = {
    status: () => ({available:verified,valid:verified}),
    async refreshAsync() {
      verificationCount += 1;
      verified = launchAllowed;
      return this.status();
    }
  };
  const service = createNativeService({...options,storageDir,camoufox,
    launcherFactory(store, launchOptions) {
      assert.equal(launchOptions.nativeCamoufox,camoufox);
      return {...options.launcherFactory(store,launchOptions),start(id) {
        launched += 1;
        assert.equal(store.getProfile(id).engine_type,'camoufox');
        return {profileId:id,alreadyRunning:false};
      }};
    }
  });
  const input = {name:'Camoufox test',nativeBrowser:'camoufox',startUrl:'http://127.0.0.1:8123/'};
  assert.deepEqual(service.snapshot().engines.at(-1),{id:'camoufox',available:false});
  assert.throws(() => service.saveProfile(input),/nhập engine/i);
  await camoufox.refreshAsync();
  const profile = service.saveProfile(input);
  const proxy = {type:'http',host:'127.0.0.1',port:8118};
  const update = {...input,id:profile.id};
  assert.throws(() => service.saveProfile({...update,proxy:{...proxy,pass:'x'}}),/proxy/);
  assert.throws(() => service.saveProfile({...update,proxy:{...proxy,port:0}}),/proxy/);
  assert.deepEqual(service.saveProfile({...update,proxy}).proxy,proxy);
  assert.deepEqual(service.saveProfile(update).proxy,proxy);
  assert.equal(service.saveProfile({...update,proxy:{type:'direct'}}).proxy,undefined);
  assert.deepEqual(service.snapshot().engines.at(-1),{id:'camoufox',available:true});
  assert.equal(service.inspectProfile(profile.id).state,'uninitialized');
  const pending = service.startProfile(profile.id);
  assert.equal(service.canChangeCamoufox(),false);
  await pending;
  assert.equal(launched,1);
  assert.equal(verificationCount,2);
  assert.equal(service.canChangeCamoufox(),true);
  launchAllowed = false;
  await assert.rejects(service.startProfile(profile.id),/Camoufox chưa sẵn sàng/i);
  assert.equal(launched,1);
  assert.equal(service.snapshot().engines.at(-1).available,false);
  assert.equal(service.saveProfile({...input,id:profile.id,name:'Renamed'}).name,'Renamed');
}

async function run() {
  assert.throws(() => validateEdition({...edition, licenseIssuerSpkiSha256:'0'.repeat(64)}));
  assert.throws(() => validateEdition({...edition, mode:'commercial', productId:'com.lhmcrm.browser.native',
    productName:'LHM Browser Native', licenseIssuerPublicKeyPem:PUBLIC_KEY,
    licenseIssuerSpkiSha256:fingerprint(crypto.createPublicKey(PUBLIC_KEY))}));

  let now = Date.parse('2026-12-07T06:00:00Z');
  const calls = [];
  let failStart = false;
  let alreadyRunning = false;
  const launcherFactory = (store, options) => {
    assert.equal(options.nativeOnly, true);
    return {
      listActive:() => [],
      start:id => { if (failStart) throw Error('Không tìm thấy trình duyệt.'); calls.push(store.getProfile(id)); return {profileId:id,alreadyRunning}; },
      stop:id => ({success:true, id}),
      isBusy:() => false,
      findNativeBrowserBinary:() => 'installed'
    };
  };
  const options = {storageDir:root, edition, clock:() => now, launcherFactory};
  await verifyCamoufoxService(options);
  const service = createNativeService(options);
  const initial = service.snapshot();
  assert.equal(initial.edition,'qa');
  assert.equal(initial.license.state,'trial');
  assert.equal(initial.license.maxProfiles,10);
  assert.deepEqual(initial.engines.map(engine => engine.id),['chrome','edge','firefox']);

  assert.deepEqual(initial.activity,[]);
  assert.equal(initial.activityAvailable,true);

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
  const created = service.saveProfile({...input,group:'  Công việc  ',notes:'Ghi chú riêng\nDòng thứ hai'});
  assert.equal(created.group,'Công việc');
  assert.equal(created.notes,'Ghi chú riêng\nDòng thứ hai');
  assert.equal(new Date(created.updatedAt).toISOString(),created.updatedAt);
  assert.deepEqual(service.snapshot().activity,[{
    action:'profile-created',at:new Date(now).toISOString(),profileId:created.id,profileName:created.name
  }]);
  assert.throws(() => service.saveProfile({...input,id:created.id,group:7}), /nhóm/i);
  assert.throws(() => service.saveProfile({...input,id:created.id,group:'a'.repeat(101)}), /nhóm/i);
  assert.throws(() => service.saveProfile({...input,id:created.id,group:'a\u0000b'}), /nhóm/i);
  assert.throws(() => service.saveProfile({...input,id:created.id,notes:{}}), /ghi chú/i);
  assert.throws(() => service.saveProfile({...input,id:created.id,notes:'a'.repeat(2001)}), /ghi chú/i);
  assert.throws(() => service.saveProfile({...input,id:created.id,notes:'a\u0000b'}), /ghi chú/i);
  const preserved = service.saveProfile({...input,id:created.id});
  assert.equal(preserved.group,'Công việc');
  assert.equal(preserved.notes,created.notes);
  assert.equal(service.snapshot().activity.length,1,'Failed and unchanged saves should not be logged');
  const cleared = service.saveProfile({...input,id:created.id,group:' ',notes:''});
  assert.equal(cleared.group,'Default');
  assert.equal(cleared.notes,'');
  assert.equal(service.snapshot().activity[0].action,'profile-updated');
  service.saveProfile({...input,id:created.id,group:'Công việc',notes:created.notes});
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
  const temporaryBackup = service.createProfileBackup(created.id,backupPassword);
  assert.equal(service.removeProfileBackup(created.id,temporaryBackup.id),true);
  const afterRemoval = service.snapshot().activity;
  assert.equal(afterRemoval[0].action,'backup-removed');
  assert.equal(service.removeProfileBackup(created.id,temporaryBackup.id),false);
  assert.deepEqual(service.snapshot().activity,afterRemoval);
  assert.throws(() => service.saveProfile({...input,id:created.id,nativeBrowser:'edge'}), /hồ sơ mới/i);
  await service.startProfile(created.id);
  assert.equal(calls[0].engine_type,'firefox');
  assert.deepEqual(calls[0].fingerprint,{mode:'native'});
  assert.deepEqual(calls[0].proxy,{type:'direct'});
  alreadyRunning = true;
  const afterOpening = service.snapshot().activity;
  assert.equal((await service.startProfile(created.id)).alreadyRunning,true);
  assert.deepEqual(service.snapshot().activity,afterOpening);
  alreadyRunning = false;
  service.stopProfile(created.id);
  const afterClose = service.snapshot().activity;
  assert.equal(afterClose[0].action,'profile-close-requested');
  failStart=true;
  const openFailure=error => /Không tìm thấy trình duyệt/.test(error.message) && !/3 lần/.test(error.message);
  await assert.rejects(service.startProfile(created.id),openFailure);
  await assert.rejects(service.startProfile(created.id),openFailure);
  await assert.rejects(service.startProfile(created.id), /3 lần.*kiểm tra/i);
  now+=61000;
  await assert.rejects(service.startProfile(created.id),openFailure);
  failStart=false;
  assert.deepEqual(service.snapshot().activity,afterClose,'Failed starts should not be logged');
  assert.equal(service.trashProfile(created.id),true);
  assert.equal(service.snapshot().profiles.length,0);
  assert.equal(service.snapshot().trash[0].id,created.id);
  assert.equal(service.restoreProfile(created.id).id,created.id);
  assert.equal(service.listProfileBackups(created.id)[0].id, backup.id);

  const activity = service.snapshot().activity;
  assert.deepEqual(activity.map(event => event.action),[
    'profile-restored','profile-trashed','profile-close-requested','profile-opened',
    'backup-removed','backup-created','backup-restored','backup-created',
    'profile-updated','profile-updated','profile-created'
  ]);
  assert(activity.every(event => event.profileId === created.id && event.profileName === created.name));
  assert(!/127\.0\.0\.1|Ghi chú riêng|synthetic-backup-password/.test(JSON.stringify(activity)));
  assert.deepEqual((await service.snapshotWithIcons()).activity,activity);

  const claims = {version:2,licenseId:'lic_'+'a'.repeat(24),installationId:initial.license.installationId,
    customer:'Fixture',plan:'starter',maxProfiles:20,features:['profiles'],issuedAt:new Date(now).toISOString(),
    expiresAt:new Date(now+30*86400000).toISOString(),enforcementMode:'strict'};
  assert.throws(() => service.activateLicense(signLicense({...claims,enforcementMode:'owner_sweep'},privateKey)), /ngoại tuyến/i);
  assert.equal(service.activateLicense(signLicense(claims,privateKey)).state,'licensed');
  const restarted = createNativeService(options);
  assert.equal(restarted.snapshot().license.state,'licensed');
  assert.equal(restarted.snapshot().profiles[0].blockSitePermissions,true);
  assert.equal(restarted.snapshot().profiles[0].group,'Công việc');
  assert.equal(restarted.snapshot().profiles[0].notes,created.notes);
  assert.deepEqual(restarted.snapshot().activity,activity);
  const historyFile = path.join(root,'native-activity.json');
  const savedHistory = fs.readFileSync(historyFile,'utf8');
  const historyData = JSON.parse(savedHistory);
  fs.writeFileSync(historyFile, JSON.stringify({...historyData,entries:Array(120).fill(activity.at(-1))}));
  const atCapacity = createNativeService(options);
  atCapacity.stopProfile(created.id);
  assert.equal(atCapacity.snapshot().activity.length,120);
  assert.equal(atCapacity.snapshot().activity[0].action,'profile-close-requested');
  fs.writeFileSync(historyFile,'invalid fixture');
  const fallback = createNativeService(options);
  assert.equal(fallback.snapshot().activityAvailable,false);
  assert.deepEqual(fallback.snapshot().activity,[]);
  assert.equal(fallback.stopProfile(created.id).success,true);
  assert.equal(fs.readFileSync(historyFile,'utf8'),'invalid fixture');
  fs.writeFileSync(historyFile,savedHistory);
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

function runBatch() {
  const storageDir = path.join(root,'batch');
  let now = Date.parse('2026-12-07T06:00:00Z');
  let store;
  const busy = new Set();
  const options = {storageDir,edition,clock:() => now,launcherFactory:currentStore => {
    store = currentStore;
    return {listActive:() => [],isBusy:id => busy.has(id),findNativeBrowserBinary:() => null};
  }};
  const service = createNativeService(options);
  const fixture = {startUrl:'https://example.test/',group:'Cũ',notes:'Thông tin riêng tư'};
  const first = service.saveProfile({...fixture,name:'One',nativeBrowser:'firefox'});
  const second = service.saveProfile({...fixture,name:'Two',nativeBrowser:'edge'});
  const running = service.saveProfile({...fixture,name:'In use',nativeBrowser:'chrome'});
  const unchanged = service.saveProfile({...fixture,name:'Same group',nativeBrowser:'chrome',group:'Mới'});
  const legacy = store.saveProfile({name:'Legacy fixture',startUrl:fixture.startUrl,engine:'chromium'});
  busy.add(running.id);

  const readStore = () => fs.readFileSync(store.dbFile,'utf8');
  const readActivity = () => fs.readFileSync(path.join(storageDir,'native-activity.json'),'utf8');
  const save = store.saveData.bind(store);
  let writes = 0;
  let fail = false;
  store.saveData = (next) => {
    writes++;
    if (fail) throw Error('simulated storage failure');
    return save(next);
  };

  now += 1000;
  assert.deepEqual(service.moveSelectedProfiles(
    [first.id,running.id,first.id,'missing',legacy.id,unchanged.id,second.id],'  Mới  '
  ),{
    changed:[first.id,second.id],
    skipped:[
      {id:running.id,reason:'busy'},{id:'missing',reason:'missing'},
      {id:legacy.id,reason:'missing'},{id:unchanged.id,reason:'unchanged'}
    ]
  });
  assert.equal(writes,1,'Move should write the store once');
  assert.equal(store.getProfile(first.id).group,'Mới');
  assert.equal(store.getProfile(second.id).group,'Mới');
  assert.equal(store.getProfile(running.id).group,'Cũ');
  assert.equal(store.getProfile(first.id).notes,fixture.notes);
  assert.deepEqual(service.snapshot().activity.slice(0,2).map(event => [event.action,event.profileId]),[
    ['profile-updated',second.id],['profile-updated',first.id]
  ]);

  const dataBeforeFailure = readStore();
  const logBeforeFailure = readActivity();
  fail = true;
  assert.throws(() => service.moveSelectedProfiles([first.id,second.id],'Hỏng'), /storage failure/);
  assert.throws(() => service.trashSelectedProfiles([first.id,second.id]), /storage failure/);
  assert.equal(writes,3);
  assert.equal(readStore(),dataBeforeFailure);
  assert.equal(readActivity(),logBeforeFailure);
  assert.equal(store.getProfile(first.id).group,'Mới');
  assert.equal(store.getProfile(second.id).group,'Mới');
  assert.deepEqual(store.getTrashedProfiles(),[]);
  fail = false;

  assert.throws(() => service.moveSelectedProfiles(first.id,'Vắng'), /hồ sơ/i);
  assert.throws(() => service.trashSelectedProfiles([]), /hồ sơ/i);
  assert.throws(() => service.trashSelectedProfiles([first.id,'../unsafe']), /hồ sơ/i);
  assert.throws(() => service.moveSelectedProfiles([first.id]), /nhóm/i);
  assert.throws(() => service.moveSelectedProfiles([first.id],'invalid\nname'), /nhóm/i);
  assert.equal(writes,3);
  assert.deepEqual(service.moveSelectedProfiles([unchanged.id,running.id],'Mới'),{
    changed:[],skipped:[{id:unchanged.id,reason:'unchanged'},{id:running.id,reason:'busy'}]
  });
  assert.equal(writes,3,'A batch with no changed profiles should not write');
  assert.equal(readActivity(),logBeforeFailure);
  assert.deepEqual(service.moveSelectedProfiles([unchanged.id],' '),{changed:[unchanged.id],skipped:[]});
  assert.equal(store.getProfile(unchanged.id).group,'Default');

  const profileDir = path.join(storageDir,'gecko-profiles',first.id);
  const marker = path.join(profileDir,'cookies.sqlite');
  fs.mkdirSync(profileDir,{recursive:true});
  fs.writeFileSync(marker,'saved browser data');
  assert.deepEqual(service.trashSelectedProfiles([running.id,first.id,'missing',second.id,first.id]),{
    changed:[first.id,second.id],
    skipped:[{id:running.id,reason:'busy'},{id:'missing',reason:'missing'}]
  });
  assert.equal(writes,5,'Trash should write the store once');
  assert(!readActivity().includes(fixture.notes));
  assert(!readActivity().includes(fixture.startUrl));
  assert.deepEqual(service.snapshot().activity.slice(0,2).map(event => [event.action,event.profileId]),[
    ['profile-trashed',second.id],['profile-trashed',first.id]
  ]);

  const restarted = createNativeService(options);
  const trash = restarted.snapshot().trash;
  assert.deepEqual(trash.map(profile => profile.id),[first.id,second.id]);
  assert.equal(trash[0].expiresAt,new Date(now+30*86400000).toISOString());
  assert.equal(restarted.restoreProfile(first.id).group,'Mới');
  assert.equal(fs.readFileSync(marker,'utf8'),'saved browser data');
  assert.deepEqual(restarted.trashSelectedProfiles([second.id]),{
    changed:[],skipped:[{id:second.id,reason:'missing'}]
  });
}

run().then(runBatch).then(() => console.log('Native profile service: edition, lifecycle, offline licensing and batch operations PASS'))
  .catch(error => {console.error(error);process.exitCode=1;})
  .finally(() => fs.rmSync(root,{recursive:true,force:true}));
