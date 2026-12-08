'use strict';
const assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const {spawnJobSupervisor}=require('../src/engine/jobSupervisor');
if(process.platform!=='win32'){console.log('SKIP Windows only');process.exit(0)}
(async()=>{
 let helper;
 const proc=spawnJobSupervisor(process.execPath,['-e',''],{
  startupTimeoutMs:300,
  supervisorSpawner:()=>{helper=spawn(process.execPath,['-e','setTimeout(()=>{},5000)'],{windowsHide:true,stdio:['pipe','pipe','pipe']});return helper}
 });
 const message=await Promise.race([
  new Promise(resolve=>proc.once('error',error=>resolve(error.message))),
  new Promise((_,reject)=>setTimeout(()=>reject(Error('Supervisor did not time out')),2000))
 ]);
 assert.match(message,/timed out/i);
 assert.equal(proc.jobComplete,false,'An unacknowledged timeout must keep the browser job unverified');
 const until=Date.now()+5000;while(helper.exitCode===null&&helper.signalCode===null&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50));
 assert(helper.exitCode!==null||helper.signalCode!==null,'Silent helper must stop');
 let second;
 const awaitingResume=spawnJobSupervisor(process.execPath,['-e',''],{
  startupTimeoutMs:300,
  supervisorSpawner:()=>{second=spawn(process.execPath,['-e',
   'console.log(JSON.stringify({event:"started",pid:12345}));setTimeout(()=>{},5000)'],{windowsHide:true,stdio:['pipe','pipe','pipe']});return second}
 });
 awaitingResume.on('error',()=>{});
 await new Promise((resolve,reject)=>{awaitingResume.once('spawn',resolve);awaitingResume.once('error',reject)});
 await assert.rejects(Promise.race([
  awaitingResume.resume(),
  new Promise((_,reject)=>setTimeout(()=>reject(Error('Resume acknowledgement did not time out')),2000))
 ]),/timed out/i);
 let wasKilled=false,wasStarted=false;
 const lateHelper=new EventEmitter();
 lateHelper.stdin=new PassThrough();lateHelper.stdout=new PassThrough();lateHelper.stderr=new PassThrough();
 lateHelper.kill=()=>{wasKilled=true;return true};
 lateHelper.stdin.once('finish',()=>{
  lateHelper.stdin.emit('error',Object.assign(new Error('Synthetic closed pipe'),{code:'EPIPE'}));
  lateHelper.stdout.write('{"event":"creating"}\n{"event":"started","pid":12345}\n');
  lateHelper.stdout.end('{"event":"aborted"}\n');
 });
 const cancelled=spawnJobSupervisor(process.execPath,['-e',''],{
  startupTimeoutMs:100,supervisorSpawner:()=>lateHelper
 });
 cancelled.on('spawn',()=>{wasStarted=true});
 const lateError=await new Promise(resolve=>cancelled.once('error',resolve));
 assert.match(lateError.message,/timed out/i);
 assert.equal(cancelled.startAborted,true,'An attested pre-resume abort must allow the lock to be released');
 assert.equal(cancelled.jobComplete,true);
 assert.equal(wasStarted,false,'A late start event must not authorize browser resume');
 assert.equal(wasKilled,false,'Keep the helper alive long enough to receive its abort confirmation');
 console.log('Silent job supervisor times out and fails closed PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
