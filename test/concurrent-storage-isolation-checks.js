'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {evaluateIsolationChecks,processDiagnostics,observeBrowserExit,observeStopCancelled,windowStateSummary,closeSummary}=require('../tools/storage-isolation-checks');
const blank={err:null,cookie:'',cookieHeader:'',localStorage:null,indexedDB:null,cacheStorage:null,serviceWorker:{supported:true,registration:null}};
const a={err:null,cookie:'lhm_js=A',cookieHeader:'lhm_http=A',localStorage:'A',indexedDB:'A',cacheStorage:'A',serviceWorker:{supported:true,registration:'A'}};
const b={err:null,cookie:'lhm_js=B',cookieHeader:'lhm_http=B',localStorage:'B',indexedDB:'B',cacheStorage:'B',serviceWorker:{supported:true,registration:'B'}};
const step=(name,data,hits=0)=>({step:name,...data,httpCacheNetworkFetches:hits,exit:{code:0},stopToExitMs:1});
const original=[step('A writes',a,1),step('B reads (must be empty)',blank,1),
 step('A reads after restart (must be A)',a),step('B writes',b),
 step('A reads after B wrote (must be A only)',a)];
const restarts=[step('A after concurrent stop',a),step('B after concurrent stop',b)];
const restored=[step('restored A starts without session',blank),step('restored B starts without session',blank)];
const evaluate=(steps,overrides={})=>evaluateIsolationChecks({steps,simultaneous:true,concurrentA:a,concurrentB:b,
 concurrentExitCodes:{A:0,B:0},concurrentStopped:true,restoreExcludesSessions:true,...overrides});
const checks=evaluate([...original,...restarts,...restored]);
assert(Object.values(checks).every(Boolean));
assert.equal(checks.serviceWorkerIsolation,true);
const noRestartResult=original.map(step=>step.step==='A reads after restart (must be A)'
 ?{step:step.step,err:'no result',httpCacheNetworkFetches:0}:step);
assert.equal(evaluate([...noRestartResult,...restarts,...restored]).httpCachePersistsForA,false,
 'No browser result cannot prove that the asset was read from the HTTP cache');
assert.equal(evaluate([...original,...restarts,...restored],{concurrentB:{...b,serviceWorker:{supported:true,registration:'A'}}}).serviceWorkerIsolation,false);
assert.equal(evaluate([...original,...restarts,restored[0],step('restored B starts without session',{...blank,serviceWorker:{supported:true,registration:'A'}})]).serviceWorkerIsolation,false);
assert.equal(evaluate([...original,...restarts,...restored],{concurrentA:{...a,serviceWorker:{supported:false,registration:null}}}).serviceWorkerIsolation,false);
assert.equal(evaluate([...original,...restarts,...restored],{concurrentA:{...a,serviceWorker:undefined}}).serviceWorkerIsolation,false);
assert.equal(evaluate([...original,...restored],{concurrentStopped:false}).serviceWorkerIsolation,false);
const skipped=evaluate([...original,...restored],{concurrentStopped:false});
assert.equal(skipped.restoredProfilesHaveNoSession,true,'Restore evidence must be found even when restart is skipped');
assert.equal(skipped.concurrentProcessesStopped,false);
assert.equal(skipped.concurrentDataPersistsAfterRestart,false);
assert.equal(skipped.stopIsGraceful,false,'Skipped browser shutdowns must not pass as graceful');
assert(!Object.values(skipped).every(Boolean),'Missing restart remains a failed overall verdict');
assert.equal(evaluate([...original,...restarts,restored[0]]).restoredProfilesHaveNoSession,false);
assert.equal(evaluate([...original,...restarts,restored[0]]).stopIsGraceful,false);
assert.equal(evaluate([]).stopIsGraceful,false);
assert.equal(evaluate([...original,...restarts,...restored,restored[1]]).stopIsGraceful,false,'Duplicate steps cannot substitute evidence');
assert.equal(evaluate([...original,...restarts,restored[0],restored[0]]).stopIsGraceful,false,'Duplicating one restored profile cannot stand in for the other');
assert.equal(evaluate([...original,...restarts,restored[0],step('restored B starts without session',b)]).restoredProfilesHaveNoSession,false);
assert.equal(evaluate([...original,...restarts,...restored],{restoreExcludesSessions:false}).restoredProfilesHaveNoSession,false);
assert.equal(evaluate([...original,...restarts,...restored],{concurrentA:{...a,err:'IndexedDB timeout'}}).concurrentASeesOnlyA,false);
assert.equal(evaluate([...original,...restarts,...restored],{concurrentExitCodes:{A:null,B:0}}).concurrentProcessesExitedCleanly,false);
assert.equal(evaluate([...original,...restarts,restored[0],{...restored[1],stopToExitMs:null}]).stopIsGraceful,false,
 'A clean exit code alone cannot establish the close duration');
assert.equal(evaluate([...original,...restarts,restored[0],{...restored[1],diagnostics:{closeSummary:{forced:true}}}]).stopIsGraceful,false,
 'A forced job close cannot count as graceful even if the original root exited with code 0');
const running={dialogBlocked:true,jobComplete:false,exitCode:null,signalCode:null};
const fakeLauncher={activeProcesses:new Map([['profile',{process:running}]]),isBusy:()=>true};
assert.deepEqual(processDiagnostics(fakeLauncher,'profile'),{tracked:true,busy:true,dialogBlocked:true,jobComplete:false,exitCode:null,signaled:false});
fakeLauncher.activeProcesses.clear();fakeLauncher.isBusy=()=>false;
assert.deepEqual(processDiagnostics(fakeLauncher,'profile'),{tracked:false,busy:false,dialogBlocked:null,jobComplete:null,exitCode:null,signaled:false});
const proc=new EventEmitter();
const observer=observeStopCancelled(proc);
assert.equal(proc.listenerCount('stop-cancelled'),1);
proc.emit('stop-cancelled');proc.emit('stop-cancelled');
assert.equal(observer.count(),2);
observer.dispose();observer.dispose();
assert.equal(proc.listenerCount('stop-cancelled'),0);
proc.emit('stop-cancelled');assert.equal(observer.count(),2);
const absent=observeStopCancelled(null);
assert.equal(absent.count(),null);absent.dispose();
assert.deepEqual(windowStateSummary({windowState:'unknown',windowStateCounts:{unknown:2,dialog:1,clear:0}}),
 {state:'unknown',counts:{unknown:2,dialog:1,clear:0}});
assert.equal(windowStateSummary({windowState:'secret window text',windowStateCounts:{unknown:2}}),null);
assert.equal(windowStateSummary(null),null);
assert.deepEqual(closeSummary({closeSummary:{attempts:2,sent:1,notSent:1,errors:0,forced:true}}),{attempts:2,sent:1,notSent:1,errors:0,forced:true});
assert.equal(closeSummary({closeSummary:{attempts:1,sent:2,notSent:0,errors:0,forced:true}}),null);
async function testLateBrowserExit(){
 const child=new EventEmitter();child.exitCode=null;
 let now=100;
 const exit=observeBrowserExit(child,()=>now);
 assert.equal(await exit.wait(1),'timed-out');
 assert.equal(exit.result(),null);
 now=23100;
 child.emit('exit',0,null);
 const observed=exit.result();
 assert.deepEqual(observed,{exit:{code:0,signal:null},stopToExitMs:23000});
 assert.equal(evaluate([...original,...restarts,restored[0],{...restored[1],...observed}]).stopIsGraceful,false,
  'Observing an eventual exit must preserve the original timing failure');
 exit.dispose();assert.equal(child.listenerCount('exit'),0);
 const missing=observeBrowserExit(null);
 assert.equal(await missing.wait(1),'unavailable');
 assert.equal(missing.result(),null);missing.dispose();
}
testLateBrowserExit().then(()=>console.log('Concurrent isolation verdict preserves failed and late evidence: PASS'))
 .catch(error=>{console.error(error);process.exitCode=1});
