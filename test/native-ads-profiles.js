'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const Store=require('../src/db/store');
const {createNativeService}=require('../src/native/service');
const {publicKey}=crypto.generateKeyPairSync('ed25519');
const edition={
  schema:'lhm.native-edition.v1',mode:'qa',productId:'com.lhmcrm.browser.native.qa',
  productName:'LHM Browser Native QA',licenseIssuerPublicKeyPem:publicKey.export({format:'pem',type:'spki'}),
  licenseIssuerSpkiSha256:crypto.createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex')
};
function fixture(t) {
  const storageDir=fs.mkdtempSync(path.join(os.tmpdir(),'native-ads-'));
  t.after(()=>fs.rmSync(storageDir,{recursive:true,force:true}));
  const memory = new Map();
  // A test double. The packaged run separately exercises Electron safeStorage.
  const safeStorage={
    isAsyncEncryptionAvailable:async()=>true,
    async encryptStringAsync(input) {
      const token=crypto.randomBytes(32);
      memory.set(token.toString('base64'),input);
      return token;
    },
    async decryptStringAsync(token) {
      const value=memory.get(token.toString('base64'));
      assert(value);
      return {result:value};
    }
  };
  const launched=[];
  const options={storageDir,edition,safeStorage,launcherFactory:store=>({
    isBusy:()=>false, listActive:()=>[],findNativeBrowserBinary:()=>'fixture',
    start:id=>{launched.push(store.getProfile(id).startUrl);return {profileId:id}}
  })};
  return {storageDir,options,service:createNativeService(options),launched};
}
const ads={name:'Cửa hàng A', nativeBrowser:'edge',startUrl:'https://ads.google.com/aw/overview',adsCustomerId:'012-345-6789'};
const normal={name:'Cửa hàng B',nativeBrowser:'edge',startUrl:'http://127.0.0.1:8123/'};
test('legacy invisible names do not block unrelated profiles or prevent renaming each other',async t=>{
  const {options,storageDir,launched}=fixture(t);
  const legacy=new Store(storageDir);
  const invisible=legacy.saveProfile({...normal,name:'\u200b'});
  const directional=legacy.saveProfile({...normal,name:'CỬA\u202e  HÀNG Ｃ'});
  const service=createNativeService(options);
  const clean=service.saveProfile(normal);
  await service.startProfile(clean.id);
  assert.deepEqual(launched,[normal.startUrl]);
  for (const profile of [invisible,directional]) {
    await assert.rejects(service.startProfile(profile.id),/hiển thị rõ/);
    assert.throws(()=>service.saveProfile({...normal,name:profile.name}),/hiển thị rõ/);
  }
  assert.throws(()=>service.saveProfile({...normal,name:'Cửa hàng C'}),/đã tồn tại/);
  service.saveProfile({...normal,id:invisible.id,name:'Đã sửa'});
  service.saveProfile({...normal,id:directional.id,name:'Cửa hàng C'});
  await service.startProfile(directional.id);
  assert.equal(launched.length,2);
});
test('a legacy trash entry still reserves its normalized name and Ads ID',async t=>{
  const {options,storageDir,service}=fixture(t);
  const profile=await service.saveProfile(ads);
  service.trashProfile(profile.id);
  const db=path.join(storageDir,'db.json');
  const data=JSON.parse(fs.readFileSync(db,'utf8'));
  data.trash[0].profile.name='CỬA\u202e HÀNG Ａ';
  fs.writeFileSync(db,JSON.stringify(data));
  const upgraded=createNativeService(options);
  await upgraded.loadCustomerIds();
  upgraded.saveProfile(normal);
  assert.throws(()=>upgraded.saveProfile({...normal,name:ads.name}),/Tên hồ sơ đã tồn tại.*thùng rác/);
  await assert.rejects(upgraded.saveProfile({...ads,name:'Khác'}),/Google Ads đã có hồ sơ.*thùng rác/);
  const restored=upgraded.restoreProfile(profile.id);
  assert.equal(restored.adsCustomerId,profile.adsCustomerId);
  const saved=JSON.parse(fs.readFileSync(db,'utf8')).profiles.find(item=>item.id===profile.id);
  assert.deepEqual(saved,data.trash[0].profile);
  await assert.rejects(upgraded.startProfile(restored.id,restored.adsCustomerId),/Sửa.*đổi tên/);
  assert.throws(()=>upgraded.saveProfile({...ads,id:profile.id,name:restored.name}),/hiển thị rõ/);
  const renamed=upgraded.saveProfile({...ads,id:profile.id});
  await upgraded.startProfile(renamed.id,renamed.adsCustomerId);
});
test('restore keeps legacy names intact and checks collisions before moving records out of trash',async t=>{
  const {options,storageDir,service}=fixture(t);
  const active=await service.saveProfile(ads);
  const legacy=new Store(storageDir);
  const invisible=legacy.saveProfile({...normal,name:'\u200b'});
  const valid=legacy.saveProfile({...normal,name:'CỬA HÀNG Ａ'});
  const directional=legacy.saveProfile({...normal,name:'Cử\u202ea hàng A'});
  const token=await options.safeStorage.encryptStringAsync(JSON.stringify(['ads-v1',invisible.id,active.adsCustomerId]));
  const duplicate=legacy.saveProfile({...normal,id:invisible.id,startUrl:ads.startUrl,adsCustomerToken:token.toString('base64')});
  for (const item of [valid,directional,duplicate]) legacy.trashProfile(item.id);
  const upgraded=createNativeService(options);
  await upgraded.loadCustomerIds();
  const before=upgraded.snapshot();
  for (const item of [valid,directional])
    assert.throws(()=>upgraded.restoreProfile(item.id),/Tên hồ sơ đã tồn tại/);
  assert.throws(()=>upgraded.restoreProfile(duplicate.id),/Google Ads đã có hồ sơ/);
  assert.deepEqual(upgraded.snapshot().trash,before.trash);
  assert.deepEqual(upgraded.snapshot().profiles,before.profiles);
});
test('a name made only of invisible characters can be restored for editing',async t=>{
  const {options,storageDir}=fixture(t);
  const legacy=new Store(storageDir);
  const item=legacy.saveProfile({...normal,name:'\u200b'});
  legacy.trashProfile(item.id);
  const upgraded=createNativeService(options);
  assert.equal(upgraded.restoreProfile(item.id).name,item.name);
  await assert.rejects(upgraded.startProfile(item.id),/Sửa.*đổi tên/);
  upgraded.saveProfile({...normal,id:item.id});
  await upgraded.startProfile(item.id);
});
test('one normalized Ads ID and profile name per customer, including trash and restart', async t=>{
  const {service,storageDir,options,launched}=fixture(t);
  const first=await service.saveProfile(ads);
  assert.equal(first.adsCustomerId,'0123456789');
  assert.match(first.id,/^pb_[a-f0-9]{32}$/);
  assert(!Object.hasOwn(first,'adsCustomerToken'));
  for (const name of ['  cửa   hàng a ', 'CỬA HÀNG Ａ', 'Cửa h\u200bàng A','Cửa hàng A'])
    assert.throws(()=>service.saveProfile({...normal,name}),/Tên hồ sơ/);
  await assert.rejects(service.saveProfile({...ads,nativeBrowser:'firefox',name:'Other',adsCustomerId:first.adsCustomerId}),/đã có/);
  assert.throws(()=>service.saveProfile({...ads,id:first.id,adsCustomerId:'9876543210'}),/Không đổi/);
  assert.throws(()=>service.saveProfile({...normal,id:first.id}),/chỉ mở/);
  const edited=service.saveProfile({...ads,id:first.id,name:'Đã đổi tên'});
  assert.equal(edited.adsCustomerId,first.adsCustomerId);
  assert.equal(service.trashProfile(first.id),true);
  await assert.rejects(service.saveProfile({...ads,name:'Other'}),/thùng rác/);
  for(const f of ['db.json','native-activity.json'])assert(!/012-?345-?6789/.test(fs.readFileSync(path.join(storageDir,f),'utf8')));
  const again=createNativeService(options);
  await again.loadCustomerIds();
  assert.equal(again.restoreProfile(first.id).adsCustomerId,first.adsCustomerId);
  await assert.rejects(again.startProfile(first.id),/xác nhận/);
  await assert.rejects(again.startProfile(first.id,'9999999999'),/xác nhận/);
  assert.equal(launched.length,0);
  await again.startProfile(first.id,first.adsCustomerId);
  assert.deepEqual(launched,[ads.startUrl]);
});
test('reject invalid ID, unsafe destination or URL containing account context', t=>{
  const {service}=fixture(t);
  for (const id of ['1-234567890',null,'012345678',undefined,1234567890,'0123456789 a'])
    assert.throws(()=>service.saveProfile({...ads,adsCustomerId:id}),/10 chữ số/);
  for(const url of ['http://ads.google.com','https://ads.google.com.evil.invalid','https://ads.google.com:8100',
    'https://ads.google.com/?id=1','https://ads.google.com/aw#x','https://ads.google.com/0123456789','https://user:pw@ads.google.com'])
    assert.throws(()=>service.saveProfile({...ads,startUrl:url}));
  assert.equal(service.snapshot().profiles.length,0);
});
test('concurrent duplicate saves commit only once and Windows protection failure does not save plaintext',async t=>{
  const {service,options}=fixture(t);
  const results=await Promise.allSettled([service.saveProfile(ads),service.saveProfile({...ads,name:'Second'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(service.snapshot().profiles.length,1);
  options.safeStorage.isAsyncEncryptionAvailable=async()=>false;
  await assert.rejects(service.saveProfile({...ads,name:'Second',adsCustomerId:'8888888888'}),/Windows/);
  assert.equal(service.snapshot().profiles.length,1);
  const locked=createNativeService({...options,safeStorage:undefined});
  await locked.loadCustomerIds();
  const p=locked.snapshot().profiles[0];
  assert.equal(p.adsLocked,true);
  await assert.rejects(locked.startProfile(p.id,'0123456789'),/khóa/);
  assert.throws(()=>locked.saveProfile({...normal,id:p.id}),/khóa/);
});
test('generated ID collision never overwrites existing profile',t=>{
  const {service}=fixture(t);
  const deterministic='12345678-0000-4000-8000-111111111111';
  t.mock.method(crypto,'randomUUID',()=>deterministic);
  const one=service.saveProfile(normal);
  assert.throws(()=>service.saveProfile({...normal,name:'different'}),/Trùng mã/);
  assert.equal(service.snapshot().profiles[0].id,one.id);
  assert.equal(service.snapshot().profiles[0].name,normal.name);
});
test('old Ads URLs require review and extra launch URLs are refused',async t=>{
  const {options,storageDir}=fixture(t);
  const store=new Store(storageDir);
  const p=store.saveProfile({...normal,startUrl:ads.startUrl});
  const old=createNativeService(options);
  await assert.rejects(old.startProfile(p.id),/10 chữ số/);
  await old.saveProfile({...ads,id:p.id});
  const db=path.join(storageDir,'db.json');
  const data=JSON.parse(fs.readFileSync(db,'utf8'));
  data.profiles[0].startUrls.push('https://example.invalid/');
  fs.writeFileSync(db,JSON.stringify(data));
  const edited=createNativeService(options);
  await edited.loadCustomerIds();
  await assert.rejects(edited.startProfile(p.id,'0123456789'),/không khớp/);
});
