'use strict';

function evaluateIsolationChecks({steps,simultaneous,concurrentA,concurrentB,
 concurrentExitCodes,concurrentStopped,restoreExcludesSessions}){
 const byLabel=label=>steps.find(step=>step.step===label);
 const empty=r=>!!r&&!r.err&&!r.cookie&&!r.cookieHeader&&r.localStorage===null&&r.indexedDB===null&&r.cacheStorage===null;
 const onlyA=r=>!!r&&!r.err&&/lhm_js=A/.test(r.cookie)&&!/=B/.test(r.cookie)&&/lhm_http=A/.test(r.cookieHeader)&&
  !/=B/.test(r.cookieHeader)&&r.localStorage==='A'&&r.indexedDB==='A'&&r.cacheStorage==='A';
 const onlyB=r=>!!r&&!r.err&&/lhm_js=B/.test(r.cookie)&&!/=A/.test(r.cookie)&&/lhm_http=B/.test(r.cookieHeader)&&
  !/=A/.test(r.cookieHeader)&&r.localStorage==='B'&&r.indexedDB==='B'&&r.cacheStorage==='B';
 const aWrite=byLabel('A writes'),bRead=byLabel('B reads (must be empty)'),
  aRestart=byLabel('A reads after restart (must be A)'),bWrite=byLabel('B writes'),
  aAfterB=byLabel('A reads after B wrote (must be A only)');
 const requiredLabels=['A writes','B reads (must be empty)','A reads after restart (must be A)',
  'B writes','A reads after B wrote (must be A only)','A after concurrent stop','B after concurrent stop',
  'restored A starts without session','restored B starts without session'];
 const completeSteps=steps.length===requiredLabels.length&&
  requiredLabels.every(label=>steps.filter(step=>step.step===label).length===1);
 const sw=(r,expected)=>!!r&&!r.err&&r.serviceWorker?.supported===true&&r.serviceWorker.registration===expected;
 return {
  profileBSeesNothingOfA:empty(bRead),
  profileAPersistsAcrossRestart:onlyA(aRestart),
  profileANotPollutedByB:onlyA(aAfterB),
  profileBWroteOwnValues:!!bWrite&&bWrite.localStorage==='B',
  concurrentProcessesActive:!!simultaneous,
  concurrentASeesOnlyA:onlyA(concurrentA),
  concurrentBSeesOnlyB:onlyB(concurrentB),
  concurrentProcessesStopped:!!concurrentStopped,
  concurrentProcessesExitedCleanly:concurrentExitCodes.A===0&&concurrentExitCodes.B===0,
  concurrentDataPersistsAfterRestart:onlyA(byLabel('A after concurrent stop'))&&onlyB(byLabel('B after concurrent stop')),
  restoredProfilesHaveNoSession:restoreExcludesSessions===true&&empty(byLabel('restored A starts without session'))&&
   empty(byLabel('restored B starts without session')),
  serviceWorkerIsolation:completeSteps&&sw(aWrite,'A')&&sw(bRead,null)&&sw(aRestart,'A')&&sw(bWrite,'B')&&
   sw(aAfterB,'A')&&sw(concurrentA,'A')&&sw(concurrentB,'B')&&
   sw(byLabel('A after concurrent stop'),'A')&&sw(byLabel('B after concurrent stop'),'B')&&
   sw(byLabel('restored A starts without session'),null)&&sw(byLabel('restored B starts without session'),null),
  httpCacheNotSharedWithB:aWrite?.err===null&&bRead?.err===null&&
   aWrite.httpCacheNetworkFetches===1&&bRead.httpCacheNetworkFetches===1,
  httpCachePersistsForA:aRestart?.err===null&&aRestart.httpCacheNetworkFetches===0,
  stopIsGraceful:completeSteps&&steps.every(s=>s.exit?.code===0&&!s.exit.signal&&
   Number.isFinite(s.stopToExitMs)&&s.stopToExitMs>=0&&s.stopToExitMs<8000&&
   s.diagnostics?.closeSummary?.forced!==true)
 };
}
function processDiagnostics(launcher,id){
 const proc=launcher.activeProcesses.get(id)?.process;
 return {tracked:!!proc,busy:launcher.isBusy(id),
  dialogBlocked:typeof proc?.dialogBlocked==='boolean'?proc.dialogBlocked:null,
  jobComplete:typeof proc?.jobComplete==='boolean'?proc.jobComplete:null,
  exitCode:Number.isInteger(proc?.exitCode)?proc.exitCode:null,signaled:!!proc?.signalCode};
}
function observeBrowserExit(proc,now=()=>performance.now()){
 const startedAt=now();
 let result=null,listener;
 const completed=proc?.exitCode===null?new Promise(resolve=>{
  listener=(code,signal)=>{
   result={exit:{code,signal},stopToExitMs:Math.round(now()-startedAt)};
   resolve('observed');
  };
  proc.once('exit',listener);
 }):Promise.resolve('unavailable');
 return {
  async wait(timeoutMs){
   let timer;
   try{
    return await Promise.race([completed,new Promise(resolve=>{timer=setTimeout(()=>resolve('timed-out'),timeoutMs)})]);
   }finally{clearTimeout(timer)}
  },
  result:()=>result,
  dispose(){if(listener)proc.removeListener('exit',listener)}
 };
}
function observeStopCancelled(proc){
 if(!proc||typeof proc.on!=='function'||typeof proc.removeListener!=='function')
  return {count:()=>null,dispose:()=>{}};
 let events=0;const onCancelled=()=>{events++};
 proc.on('stop-cancelled',onCancelled);
 return {count:()=>events,dispose:()=>proc.removeListener('stop-cancelled',onCancelled)};
}
function windowStateSummary(proc){
 const states=['unknown','dialog','clear'];
 if(!proc||!['unobserved',...states].includes(proc.windowState)||
    !proc.windowStateCounts||states.some(key=>!Number.isSafeInteger(proc.windowStateCounts[key])||proc.windowStateCounts[key]<0))return null;
 return {state:proc.windowState,counts:Object.fromEntries(states.map(key=>[key,proc.windowStateCounts[key]]))};
}
function closeSummary(proc){
 const s=proc?.closeSummary;
 if(!s||!['attempts','sent','notSent','errors'].every(key=>Number.isSafeInteger(s[key])&&s[key]>=0&&s[key]<=1000000)||
    s.attempts!==s.sent+s.notSent+s.errors||typeof s.forced!=='boolean')return null;
 return {attempts:s.attempts,sent:s.sent,notSent:s.notSent,errors:s.errors,forced:s.forced};
}
module.exports={evaluateIsolationChecks,processDiagnostics,observeBrowserExit,observeStopCancelled,windowStateSummary,closeSummary};
