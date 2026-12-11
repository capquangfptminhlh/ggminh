'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Store = require('../src/db/store');
const {NativeProfileBackups} = require('../src/native/profileBackups');

const password = 'synthetic-backup-password';
const installationId = '00000000-0000-4000-8000-000000000003';
const chromeCookie = 'Default/Network/Cookies';

function setup(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp,'lhm-native-backup-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)),temp);
    fs.rmSync(root,{recursive:true,force:true});
  });
  const store = new Store(root,{nativeCamoufox:true});
  const busy = new Set();
  const launcher = {isBusy: id => busy.has(id)};
  const backups = new NativeProfileBackups(store,launcher,installationId);
  const makeProfile = browser => store.saveProfile({name:browser,nativeBrowser:browser}).id;
  const browserDirs = {chrome:'profiles',edge:'profiles',firefox:'gecko-profiles',camoufox:'camoufox-profiles'};
  const browserDir = (id,browser) => path.join(root,browserDirs[browser],id);
  const write = (base,relative,value) => {
    const file = path.join(base,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,value);
    return file;
  };
  const read = (base,relative) => fs.readFileSync(path.join(base,relative),'utf8');
  return {root,store,launcher,backups,busy,makeProfile,browserDir,write,read};
}

test('encrypted backups restore only allowlisted data of the same closed browser profile', t => {
  const f = setup(t);
  for (const browser of ['chrome','edge','firefox','camoufox']) {
    const id = f.makeProfile(browser);
    const otherId = f.makeProfile(browser);
    const root = f.browserDir(id,browser);
    const otherRoot = f.browserDir(otherId,browser);
    const gecko = browser==='firefox'||browser==='camoufox';
    const cookie = gecko?'cookies.sqlite':chromeCookie;
    const siteStorage = gecko?'storage/default/demo/idb/data':'Default/IndexedDB/demo/data';
    const excluded = gecko?'logins.json':'Default/Login Data';
    f.write(root,cookie,'cookie-before');
    f.write(root,siteStorage,'site-before');
    f.write(root,excluded,'keep-credentials');
    f.write(otherRoot,cookie,'other-profile');
    assert.equal(f.backups.recover(id),false);
    f.busy.add(id);
    assert.throws(() => f.backups.create(id,password), /đóng hồ sơ|PROFILE_LOCKED/i);
    f.busy.delete(id);
    const result = f.backups.create(id,password);
    assert.deepEqual(Object.keys(result).sort(),['bytes','createdAt','files','id']);
    assert.equal(result.files,2);
    assert.deepEqual(f.backups.list(id),[result]);
    assert.deepEqual(f.backups.list(otherId),[]);
    const backupDir = path.join(f.root,'session-snapshots',id,'native-backups');
    const file = fs.readdirSync(backupDir).find(name=>name.endsWith('.lhmbackup'));
    const ciphertext = fs.readFileSync(path.join(backupDir,file),'utf8');
    for (const secret of ['cookie-before','site-before','keep-credentials',password]) assert(!ciphertext.includes(secret));
    f.write(root,cookie,'cookie-after');
    f.write(root,siteStorage,'site-after');
    f.write(root,excluded,'current-credentials');
    assert.throws(() => f.backups.restore(id,result.id,'incorrect-synthetic-password'),/Mật khẩu sai/);
    assert.equal(f.read(root,cookie),'cookie-after');
    f.busy.add(id);
    assert.throws(() => f.backups.restore(id,result.id,password),/đóng hồ sơ|PROFILE_LOCKED/i);
    f.busy.delete(id);
    assert.deepEqual(f.backups.restore(id,result.id,password),{...result,restored:true});
    assert.equal(f.read(root,cookie),'cookie-before');
    assert.equal(f.read(root,siteStorage),'site-before');
    assert.equal(f.read(root,excluded),'current-credentials');
    assert.equal(f.read(otherRoot,cookie),'other-profile');
    assert.equal(f.backups.remove(id,result.id),true);
    assert.deepEqual(f.backups.list(id),[]);
  }
});

test('backup checks hard links and binds data to installation, original ID and native browser', t => {
  const f = setup(t);
  const a = f.makeProfile('chrome');
  const b = f.makeProfile('edge');
  const aRoot = f.browserDir(a,'chrome');
  const outside = f.write(f.browserDir(b,'edge'),chromeCookie,'synthetic-control');
  const fakeCookie = path.join(aRoot,chromeCookie);
  fs.mkdirSync(path.dirname(fakeCookie),{recursive:true});
  fs.linkSync(outside,fakeCookie);
  assert.throws(() => f.backups.create(a,password),/liên kết/i);
  fs.unlinkSync(fakeCookie);
  f.write(aRoot,chromeCookie,'synthetic-original');
  const backup = f.backups.create(a,password);
  const backupFolder = id => path.join(f.root,'session-snapshots',id,'native-backups');
  const filename = backup.id+'.lhmbackup';
  fs.mkdirSync(backupFolder(b),{recursive:true});
  fs.copyFileSync(path.join(backupFolder(a),filename),path.join(backupFolder(b),filename));
  assert.throws(() => f.backups.restore(b,backup.id,password),/không thuộc/i);
  const differentInstallation = new NativeProfileBackups(f.store,f.launcher,'00000000-0000-4000-8000-000000000004');
  assert.throws(() => differentInstallation.restore(a,backup.id,password),/không thuộc/i);
  const getProfile = f.store.getProfile.bind(f.store);
  f.store.getProfile = id => id === a ? {...getProfile(id),nativeBrowser:'edge'} : getProfile(id);
  assert.throws(() => f.backups.restore(a,backup.id,password),/không thuộc/i);
  assert.equal(fs.readFileSync(outside,'utf8'),'synthetic-control');
});

test('interrupted restore recovers the original after a later restart', t => {
  const f = setup(t);
  const id = f.makeProfile('chrome');
  const directory = f.browserDir(id,'chrome');
  const target = f.write(directory,chromeCookie,'backup-cookie');
  const backup = f.backups.create(id,password);
  f.write(directory,chromeCookie,'current-cookie');
  const rename = fs.renameSync;
  try {
    fs.renameSync = function (from,to) {
      if (to===target && from!==target) throw Error('synthetic interrupted swap');
      return rename.apply(this,arguments);
    };
    assert.throws(() => f.backups.restore(id,backup.id,password),/khôi phục|hoàn tác/i);
    assert.equal(fs.existsSync(target),false);
  } finally { fs.renameSync = rename; }
  const restarted = new NativeProfileBackups(new Store(f.root),f.launcher,installationId);
  f.busy.add(id);
  assert.throws(() => restarted.recover(id),/đóng hồ sơ|PROFILE_LOCKED/i);
  f.busy.delete(id);
  assert.equal(restarted.recover(id),true);
  assert.equal(f.read(directory,chromeCookie),'current-cookie');
  assert.equal(restarted.recover(id),false);
  assert.deepEqual(restarted.restore(id,backup.id,password),{...backup,restored:true});
  assert.equal(f.read(directory,chromeCookie),'backup-cookie');
});

test('reopening repairs an interrupted two-link publication without touching a different link', t => {
  const f = setup(t);
  const id = f.makeProfile('chrome');
  f.write(f.browserDir(id,'chrome'),chromeCookie,'backup-cookie');
  const backup = f.backups.create(id,password);
  const archive = path.join(f.root,'session-snapshots',id,'native-backups',backup.id+'.lhmbackup');
  const temp = archive+'.tmp';
  fs.linkSync(archive,temp);
  const restarted = new NativeProfileBackups(new Store(f.root),f.launcher,installationId);
  assert.deepEqual(restarted.list(id),[backup]);
  assert.equal(fs.existsSync(temp),false);
  assert.equal(fs.lstatSync(archive).nlink,1);
  const otherPath = f.write(f.root,'unrelated-artifact','synthetic unrelated data');
  fs.linkSync(otherPath,temp);
  assert.throws(() => restarted.list(id),/liên kết/i);
  assert.equal(fs.readFileSync(otherPath,'utf8'),'synthetic unrelated data');
  assert.equal(fs.existsSync(temp),true);
});
