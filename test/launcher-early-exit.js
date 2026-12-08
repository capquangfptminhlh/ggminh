'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {EventEmitter}=require('events');
const Store=require('../src/db/store');
const BrowserLauncher=require('../src/engine/browserLauncher');
const {profileLockOptions,waitForUnlock}=require('./profile-lock-helpers');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lhm-early-quit-'));
 try{
   const store=new Store(dir);
   const profile=store.saveProfile({name:'Early-exit test',engine:'chromium',
     startUrl:'https://example.org',fingerprint:{mode:'native'}});
   const startupError=new Error('Browser job supervisor timed out');
   for(const kind of ['exit-before-spawn','exit-after-spawn','error-before-spawn']){
     const launcher=new BrowserLauncher(store,{profileLockOptions,completionVerifier:()=>true,spawnProcess:()=>{
       const proc=new EventEmitter();
       proc.pid=3000;
       proc.kill=()=>true;
       process.nextTick(()=>{
         if(kind==='exit-after-spawn')proc.emit('spawn');
         if(kind==='error-before-spawn')proc.emit('error',startupError);
         proc.emit('exit',1);
       });
       return proc;
     }});
     launcher.findBrowserBinary=()=>process.execPath;
     await assert.rejects(()=>launcher.start(profile.id),kind==='error-before-spawn'
       ?error=>error===startupError:/Trình duyệt/);
     assert.strictEqual(launcher.activeProcesses.size,0);
     await waitForUnlock(launcher,profile.id);
     assert.strictEqual(launcher.isBusy(profile.id),false);
   }
   // A healthy startup still records a running process and unlocks at exit.
   let spawned;
   const launcher=new BrowserLauncher(store,{completionVerifier:()=>true,profileLockOptions:{localStorage:async()=>true,browserInstancesExist:async()=>false},spawnProcess:()=>{
     spawned=new EventEmitter();spawned.pid=4444;spawned.kill=()=>true;
     process.nextTick(()=>spawned.emit('spawn'));
     return spawned;
   }});
   launcher.findBrowserBinary=()=>process.execPath;
   const actual=await launcher.start(profile.id);
   assert.strictEqual(actual.pid,4444);
   assert.strictEqual(launcher.isBusy(profile.id),true);
   spawned.emit('exit',0);
   await waitForUnlock(launcher,profile.id);
   assert.strictEqual(launcher.isBusy(profile.id),false);
   console.log('Browser pre-spawn and immediate post-spawn exit handling tests passed');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
