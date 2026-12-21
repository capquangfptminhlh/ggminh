'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const BrowserLauncher = require('../src/engine/browserLauncher');
const {createNativeService} = require('../src/native/service');

const {publicKey} = crypto.generateKeyPairSync('ed25519');
const edition = {
  schema:'lhm.native-edition.v1', mode:'qa', productId:'com.lhmcrm.browser.native.qa',
  productName:'LHM Browser Native QA',
  licenseIssuerPublicKeyPem:publicKey.export({format:'pem',type:'spki'}),
  licenseIssuerSpkiSha256:crypto.createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex')
};

function fixture(t, factory) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lhm-storage-test-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const engineFile = path.join(root,'camoufox.exe');
  fs.writeFileSync(engineFile,'fixture');
  const camoufox = {
    status:() => ({available:true,valid:true}), refreshAsync: async () => ({valid:true}), resolve:() => engineFile
  };
  const options = {storageDir:root,edition,camoufox,launcherFactory:factory || (() => ({
    start:() => assert.fail('Unsafe storage reached launch'), isBusy:() => false,
    listActive:() => [], findNativeBrowserBinary:() => null
  }))};
  const service = createNativeService(options);
  const create = (name,nativeBrowser,extra={}) =>
    service.saveProfile({name,nativeBrowser,startUrl:'http://127.0.0.1:8123/',...extra});
  return {root,options,service,create};
}

function write(file) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'synthetic session data');
}

test('session files stay separate across Chrome, Edge, Firefox and Camoufox', async t => {
  const {service,root,create} = fixture(t);
  const files = [
    ['chrome','profiles','Default/Local Storage/leveldb/000003.log'],
    ['edge','profiles','Default/IndexedDB/example.test/000001.ldb'],
    ['firefox','gecko-profiles','cookies.sqlite-wal'],
    ['camoufox','camoufox-profiles','storage/default/example.test/ls/data.sqlite']
  ];
  const paths = files.map(([browser,dir,relative]) => {
    const {id} = create(browser,browser);
    const file = path.join(root,dir,id,relative);
    write(file);
    assert.equal(service.inspectProfile(id).state,'separate');
    return {id,file};
  });
  for (const {id,file} of paths) {
    const shared = path.join(root,'duplicate');
    fs.linkSync(file,shared);
    assert.equal(service.inspectProfile(id).state,'blocked');
    await assert.rejects(service.startProfile(id), /Kiểm tra lưu trữ/);
    fs.unlinkSync(shared);
    assert.equal(service.inspectProfile(id).state,'separate');
  }
});

test('rejects nested directory junctions and a redirected downloads root', async t => {
  const {root,service,create} = fixture(t);
  const first = create('First','camoufox'), other = create('Other','camoufox');
  const target = path.join(root,'camoufox-profiles',other.id,'storage','default','example.test');
  const parent = path.join(root,'camoufox-profiles',first.id,'storage','default');
  fs.mkdirSync(parent,{recursive:true});
  fs.mkdirSync(target,{recursive:true});
  fs.symlinkSync(target,path.join(parent,'redirected'),'junction');
  assert.equal(service.inspectProfile(first.id).state,'blocked');
  assert.equal(service.inspectProfile(other.id).state,'separate');
  fs.symlinkSync(target,path.join(root,'downloads'),'junction');
  assert.equal(service.inspectProfile(other.id).state,'blocked');
  await assert.rejects(service.startProfile(other.id), /Kiểm tra lưu trữ/);
});

test('rejects stale case-folded cleanup reservations before automatic purge', async t => {
  const {root,options,create} = fixture(t);
  const {id} = create('Reserved','edge');
  const marker = path.join(root,'profiles',id,'Default','Network','Cookies');
  write(marker);
  const file = path.join(root,'db.json');
  const database = JSON.parse(fs.readFileSync(file));
  database.cleanupQueue = [id.toUpperCase()];
  fs.writeFileSync(file,JSON.stringify(database));
  const restarted = createNativeService(options);
  assert.equal(restarted.inspectProfile(id).state,'blocked');
  await assert.rejects(restarted.startProfile(id),/Kiểm tra lưu trữ/);
  assert.equal(fs.readFileSync(marker,'utf8'),'synthetic session data');
});

test('checks storage after asynchronous startup work and releases the profile lock on refusal', async t => {
  let launcher,marker,shared;
  const {root,service,create} = fixture(t,(store,options) => {
    launcher = new BrowserLauncher(store,{
      ...options,
      proxyProbe:async () => { fs.linkSync(marker,shared); return true; },
      spawnProcess:() => assert.fail('Profile must stay closed')
    });
    return launcher;
  });
  const {id} = create('Late link','camoufox',{proxy:{type:'http',host:'127.0.0.1',port:8080}});
  marker = path.join(root,'camoufox-profiles',id,'storage','default','example.test','idb','data.sqlite');
  shared = path.join(root,'late-duplicate');
  write(marker);
  assert.equal(service.inspectProfile(id).state,'separate');
  await assert.rejects(service.startProfile(id), /Kiểm tra lưu trữ/);
  assert.equal(launcher.isBusy(id),false);
  assert(!fs.existsSync(path.join(root,'camoufox-profiles',id,'user.js')));
  assert.equal(fs.readFileSync(shared,'utf8'),'synthetic session data');
});
