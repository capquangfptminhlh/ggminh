'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {_electron}=require('playwright-core');
const asar=require('@electron/asar');
const host=require('electron');
const {verifyAdsProfile,verifyLocalCheck,selectWorkspace}=require('./native-commercial-clean-windows.cjs');
const root=fs.realpathSync(process.argv[2]);
const report=JSON.parse(fs.readFileSync(path.join(root,'candidate','out','native-package-evidence.json')));
const work=fs.mkdtempSync(path.join(root,'isolated-'));
const identity=fs.lstatSync(work,{bigint:true});
const baseline=path.join(root,'baseline','app','resources','app.asar');
const candidate=path.join(root,'extracted','resources','app.asar');
const product='com.lhmcrm.browser.native';
const checked=(a,...file)=>JSON.parse(asar.extractFile(a,path.join(...file)));
const issuer=a=>checked(a,'src','native','edition.json');
const tmp=path.join(work,'temp');
const local=path.join(work,'local');
const profile={name:'Phòng thử',nativeBrowser:'edge',blockSitePermissions:true,startUrl:'https://example.invalid/'};
const ad={...profile,name:'Khách mẫu',startUrl:'https://ads.google.com/'};
const sample='0123456789';
const migration=path.join(work,'upgrade');
const clean=path.join(work,'clean');
for(const folder of [tmp,local,migration,clean]) fs.mkdirSync(folder);
async function runApp(a,roaming,fn){
 const pkg=checked(a,'package.json');
 const wrapper=fs.mkdtempSync(path.join(work,'host-'));
 const data=path.join(roaming,product);
 // Load the unmodified app archive in a test host. Redirect appData BEFORE its main script executes.
 fs.writeFileSync(path.join(wrapper,'package.json'),JSON.stringify({name:pkg.name,version:pkg.version,main:'launch.cjs'}));
 fs.writeFileSync(path.join(wrapper,'launch.cjs'),[
  "const {app}=require('electron');",
  "app.setPath('appData',"+JSON.stringify(roaming)+");",
  "app.setPath('userData',"+JSON.stringify(wrapper)+");",
  "require("+JSON.stringify(path.join(a,pkg.main))+");"
 ].join('\n'));
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  /^(COMPUTERNAME|COMSPEC|HOMEDRIVE|HOMEPATH|NUMBER_OF_PROCESSORS|OS|PATH|PATHEXT|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i.test(key)));
 Object.assign(env,{APPDATA:roaming,LOCALAPPDATA:local,TEMP:tmp,TMP:tmp});
 const app=await _electron.launch({executablePath:host,args:[wrapper],env,timeout:28000});
 try {
  const p=await app.firstWindow({timeout:25000});
  const errors=[]; p.on('pageerror',e=>errors.push(e.name));
  await p.waitForSelector('#newProfile:enabled',{timeout:22000});
  const info=await app.evaluate(({app})=>[app.getPath('userData'),app.getVersion()]);
  assert.equal(path.relative(data,info[0]),'');
  assert.equal(info[1],pkg.version);
  const snapshot=()=>p.evaluate(()=>window.lhm.snapshot());
  const v=await snapshot();
  assert.equal(v.edition,'commercial');
  assert.equal(v.license.state,'trial');
  assert.equal(v.license.maxProfiles,10);
  assert.equal(v.active.length,0);
  const save=fields=>p.evaluate(fields=>window.lhm.saveProfile(fields),fields);
  await fn({v,p,save,snapshot,data});
  assert.deepEqual(errors,[]);
 } finally {await app.close()}
}
(async()=>{
 const fromRC=process.argv[3]==='--from-local-rc';
 const previous=fromRC?'5.9.4':'5.9.1';
 assert.equal(checked(baseline,'package.json').version,previous);
 assert.equal(checked(candidate,'package.json').version,'5.9.5');
 assert.equal(createHash('sha256').update(fs.readFileSync(candidate)).digest('hex'),report.asarSha256);
 assert.deepEqual(issuer(baseline),issuer(candidate));
 assert.equal(issuer(candidate).productId,product);
 console.log('PASS installer archives '+previous+' and 5.9.5 use the same commercial issuer and product ID');
 let legacy,regular,hidden,id;
 await runApp(baseline,migration,async({v,p,save})=>{
  assert.equal(v.profiles.length,0);
  id=v.license.installationId;
  assert(id);
  regular=await save(profile);
  await verifyLocalCheck(p,regular,'uninitialized');
  legacy=await save(fromRC ? {...ad,adsCustomerId:sample} : ad);
  hidden=await save({...profile,name:fromRC?'Hồ sơ lưu trữ':'\u200b'});
  await p.evaluate(id=>window.lhm.trashProfile(id),hidden.id);
  console.log('PASS '+previous+' fresh trial, two active profiles and one profile in trash');
 });
 await runApp(candidate,migration,async({v,p,save,snapshot,data})=>{
  assert.equal(v.license.installationId,id);
  assert.equal(v.profiles.length,2);assert.equal(v.trash.length,1);
  for(const rec of [regular,legacy]) {
   const after=v.profiles.find(item=>item.id===rec.id);
   for(const k of ['name','startUrl','nativeBrowser','blockSitePermissions'])assert.equal(after[k],rec[k]);
  }
  assert.equal(v.trash[0].id,hidden.id);
  if(fromRC) assert.equal(v.profiles.find(rec=>rec.id===legacy.id).adsCustomerId,sample);
  assert.equal(await p.innerText('#edition'),'Bản thương mại');
  console.log('PASS 5.9.5 kept trial installation identity, profile IDs, settings and trash');
  await save({...profile,id:regular.id,name:'Hồ sơ kiểm tra'});
  await p.evaluate(id=>window.lhm.restoreProfile(id),hidden.id);
  await save({...profile,id:hidden.id,name:'Đã sửa tên'});
  console.log('PASS edit existing profile, restore and rename from trash');
  const linked=await save({...ad,id:legacy.id,adsCustomerId:sample});
  assert.equal(linked.adsCustomerId,sample);
  await assert.rejects(save({...ad,name:'Khách trùng',nativeBrowser:'chrome',adsCustomerId:sample}),/đã có hồ sơ/);
  for (const file of ['db.json','native-activity.json']) assert(!fs.readFileSync(path.join(data,'storage',file),'utf8').includes(sample));
  assert.equal((await snapshot()).active.length,0);
  console.log('PASS bound existing Ads profile, rejected duplicate across browsers, sample ID absent from plain DB and logs');
 });
 await runApp(candidate,migration,async({v})=>{
  assert.equal(v.license.installationId,id);
  assert.equal(v.profiles.length,3);
  assert.equal(v.profiles.find(p=>p.id===legacy.id).adsCustomerId,sample);
  console.log('PASS app restart retained profiles, recovered protected customer ID');
 });
 await runApp(candidate,clean,async({v,p,snapshot,data})=>{
  assert.notEqual(v.license.installationId,id);assert.equal(v.profiles.length+v.trash.length,0);
  await selectWorkspace(p,'licenseHeading');
  assert.equal(await p.inputValue('#installationId'),v.license.installationId);
  assert(await p.isHidden('#profileHeading'));
  await selectWorkspace(p,'engineHeading');
  assert(await p.isHidden('#licenseToken'));
  await p.waitForSelector('#runIsolation');
  assert(await p.isDisabled('#runIsolation'));
  await p.evaluate(()=>window.lhm.runIsolation());
  await p.waitForTimeout(1800);
  assert.equal((await p.evaluate(()=>window.lhm.isolationStatus())).status,'error');
  assert.equal((await snapshot()).active.length,0);
  await selectWorkspace(p,'profileHeading');
  assert(await p.isHidden('#runIsolation'));
  await verifyAdsProfile(p,data);
  console.log('PASS commercial Ads user interface, duplicate rejection and pre-launch cancellation');
  console.log('PASS fresh 5.9.5 trial, working section navigation, storage test unavailable without imported Camoufox');
 });
 console.log('Scope: original installer ASARs in an isolated Electron host. No NSIS install, paid activation or live account.');
})().finally(()=>{
 const current=fs.lstatSync(work,{bigint:true});
 assert(current.isDirectory() && !current.isSymbolicLink() && current.dev===identity.dev && current.ino===identity.ino);
 assert.equal(path.dirname(work),root);
 assert.equal(path.relative(work,fs.realpathSync(work)),'');
 fs.rmSync(work,{recursive:true,force:false,maxRetries:4,retryDelay:200});
}).catch(e=>{console.error(e);process.exitCode=1});
