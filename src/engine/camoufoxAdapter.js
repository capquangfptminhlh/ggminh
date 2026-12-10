'use strict';
/**
 * Experimental native, manual Camoufox launcher. No Camoufox npm package.
 * Uses only documented Firefox CLI arguments; Camoufox-specific proxy,
 * GeoIP, Juggler/CDP control and config-file injection are NOT assumed.
 * A process PID or stdout text is not a browser-readiness signal.
 */
const path=require('path');
const {spawn,execFile}=require('child_process');
const {assertProfileId,ensureIsolatedDirectory}=require('../privacy/isolation');
const {hasPendingProfileRestore}=require('../ops/profileRestoreTransaction');
const {safeWebUrl}=require('./launchArgs');
const {normalizedProxy,prepareCamoufoxProxy}=require('./camoufoxProxyPlan');
const {identityEnvForProfile,assertIdentityMatchesProfile,hasIdentityCollision}=require('./camoufoxIdentity');
const {applyGeckoDownloadDir}=require('./downloadDirectory');
const {applyCamoufoxDurability}=require('./camoufoxDurability');
const {createPeerGuard}=require('../security/loopbackPeerGuard');

const MIN_STARTUP_MS=1000;
const MAX_STARTUP_MS=45000;
function validateCamoufoxProfile(profile,baseDir,{
 requirePinnedIdentity=false,existingProfiles=null
}={}){
 assertProfileId(profile?.id);
 if(typeof baseDir!=='string'||!path.isAbsolute(baseDir))
  throw Error('Profile storage root must be absolute');
 if(profile.engine!=='gecko')throw Error('Camoufox requires a Gecko profile');
 if(profile.fingerprint?.mode!=='native')
  throw Error('Camoufox native preview requires native profile settings');
 // Reject inline secrets, ambiguous proxy settings and unsupported types
 // before creating an executable process.
 normalizedProxy(profile.proxy);
 if(profile.geoip===true||profile.geoip?.enabled===true||
    profile.geolocation?.mode==='proxy')
  throw Error('Camoufox native preview does not support automatic GeoIP flags');
 // A pinned identity, when present, must be valid and consistent with the
 // profile before any process is created.
 const identity=identityEnvForProfile(profile);
 if(!identity&&(requirePinnedIdentity===true||
    profile.fingerprint?.requirePinnedIdentity===true||
    profile.fingerprint?.identityProvisioning==='unavailable'||
    profile.fingerprint?.identityProvisioning==='invalid'))
  throw Error('CAMOUFOX_IDENTITY_REQUIRED: Camoufox profile requires a verified pinned identity before launch to prevent hardware fingerprint leak');
 if(identity){
  assertIdentityMatchesProfile(profile,identity.expectations);
  if(Array.isArray(existingProfiles)&&
     hasIdentityCollision(profile.fingerprint.identity,existingProfiles,profile.id))
   throw Error('CAMOUFOX_IDENTITY_COLLISION: Profile identity collides with another profile');
 }
 return {profileDir:path.join(baseDir,'camoufox-profiles',profile.id),identity};
}
function nativeArgs(profileDir,url){
 if(!path.isAbsolute(profileDir))throw Error('Camoufox profile path must be absolute');
 // Firefox for Windows normally detaches a launcher process. The documented
 // -wait-for-browser flag keeps that launcher alive through browser shutdown.
 return ['-no-remote','-wait-for-browser','-profile',profileDir,
  '-new-window',safeWebUrl(url)];
}
function powershell(command,timeoutMs=5000){
 return new Promise((resolve,reject)=>{
  execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
   {timeout:timeoutMs,windowsHide:true,encoding:'utf8'},
   (error,stdout)=>error?reject(error):resolve(String(stdout||'').trim()));
 });
}
// Window visibility, not PID alone, is used as a limited *manual UI* health
// indicator. It does NOT prove page navigation, a WebSocket, or automation.
// The Windows launcher is not necessarily the visible browser process.
// Resolve a window *within its child process tree*; never trust a window
// belonging to a different profile or unrelated PID.
async function windowsWindowProbe(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)return false;
 const command=[
  '$root='+pid,
  '$queue=New-Object System.Collections.Generic.Queue[int]',
  '$seen=New-Object System.Collections.Generic.HashSet[int]',
  '$queue.Enqueue($root)',
  '$count=0',
  'while($queue.Count -gt 0 -and $count -lt 60){',
  ' $id=$queue.Dequeue()',
  ' if(-not $seen.Add([int]$id)){continue}',
  ' $count++',
  ' $p=Get-Process -Id $id -ErrorAction SilentlyContinue',
  ' if($p -and $p.MainWindowHandle -ne 0){',
  '   Write-Output ("WINDOW_READY:"+$id);exit 0',
  ' }',
  ' foreach($child in @(Get-CimInstance Win32_Process -Filter ("ParentProcessId = "+$id) -ErrorAction SilentlyContinue)){',
  '   if($child.Name -ieq "camoufox.exe"){',
  '     $queue.Enqueue([int]$child.ProcessId)',
  '   }',
  ' }',
  '}'
 ].join('\n');
 try{
  const output=await powershell(command,6000);
  const match=/^WINDOW_READY:(\d+)$/.exec(output);
  return match?{ready:true,windowPid:Number(match[1])}:false;
 }catch(_){return false;}
}
async function requestWindowClose(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)return false;
 try{
  return await powershell('$p=Get-Process -Id '+pid+
   ' -ErrorAction SilentlyContinue; if($p -and $p.MainWindowHandle -ne 0)'+
   '{if($p.CloseMainWindow()){"CLOSE_REQUESTED"}}')==='CLOSE_REQUESTED';
 }catch(_){return false;}
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
class CamoufoxAdapter{
 constructor(baseDir,{
  bundleVerifier=null,spawnProcess=spawn,windowProbe=windowsWindowProbe,
  closeWindow=requestWindowClose,platform=process.platform,
  startupTimeoutMs=20000,store=null,proxyVault=null,
  prepareProxy=prepareCamoufoxProxy,
  beforeStart=null,
  capabilityResolver=()=>({manual:false,proxyTypes:[],evidence:null,
   reason:'No approved capability policy'}),
  labProxyOverride=false,downloadsRoot=null,peerGuardFactory,
  requirePinnedIdentity=false
 }={}){
  if(typeof spawnProcess!=='function'||typeof windowProbe!=='function'||
     typeof closeWindow!=='function')throw Error('Camoufox process helpers must be functions');
  if(!Number.isInteger(startupTimeoutMs)||startupTimeoutMs<MIN_STARTUP_MS||
     startupTimeoutMs>MAX_STARTUP_MS)throw Error('Invalid Camoufox startup timeout');
  this.baseDir=baseDir;this.bundleVerifier=bundleVerifier;
  if(beforeStart!==null&&typeof beforeStart!=='function')throw Error('Invalid Camoufox preflight');
  this.beforeStart=beforeStart;
  this.spawnProcess=spawnProcess;this.windowProbe=windowProbe;
  // Proxy gateway accepts only this browser's process tree (real spawns only).
  this.peerGuardFactory=peerGuardFactory!==undefined?peerGuardFactory
   :(spawnProcess===spawn?createPeerGuard:null);
  if(typeof prepareProxy!=='function')throw Error('Invalid Camoufox proxy configurator');
  this.closeWindow=closeWindow;this.platform=platform;
  this.store=store;this.proxyVault=proxyVault;this.prepareProxy=prepareProxy;
  if(typeof capabilityResolver!=='function')throw Error('Invalid Camoufox capability resolver');
  this.capabilityResolver=capabilityResolver;
  this.labProxyOverride=labProxyOverride===true;
  this.requirePinnedIdentity=requirePinnedIdentity===true;
  // Per-profile download folder; never the shared OS Downloads folder.
  this.downloadsRoot=downloadsRoot||(path.isAbsolute(String(baseDir||''))?path.join(baseDir,'downloads'):null);
  this.startupTimeoutMs=startupTimeoutMs;
  this.sessions=new Map();this.pending=new Map();
 }
 _releaseState(){
  const signed=this.bundleVerifier?.status?.()||
   {valid:false,reason:'No signed Camoufox executable'};
  if(signed.valid!==true)return {signed,capabilities:{manual:false,
   proxyTypes:[],evidence:null,reason:signed.reason||'Signed Camoufox release unavailable'}};
  if(this.labProxyOverride)return {signed,capabilities:{manual:true,
   proxyTypes:['http','socks5'],evidence:'development-lab-override',reason:null}};
  let capabilities;
  try{capabilities=this.capabilityResolver({engineVersion:signed.version,
   engineSha256:signed.sha256||null});}
  catch(error){capabilities={manual:false,proxyTypes:[],evidence:null,
   reason:String(error.message||error).slice(0,180)}}
  if(!capabilities||capabilities.manual!==true||!Array.isArray(capabilities.proxyTypes))
   capabilities={manual:false,proxyTypes:[],evidence:null,
    reason:capabilities?.reason||'Signed Camoufox version is not approved'};
  return {signed,capabilities};
 }
 approvedProxyTypes(){return [...this._releaseState().capabilities.proxyTypes]}
 status(){
  const {signed,capabilities}=this._releaseState();
  return {installed:signed.valid===true,binaryVerified:signed.valid===true,
   version:signed.version||null,active:this.sessions.size,
   runtimeCompatible:this.platform==='win32',manualOnly:true,
   automationAvailable:false,
   ready:signed.valid===true&&this.platform==='win32'&&capabilities.manual===true,
   approvedProxyTypes:[...capabilities.proxyTypes],evidence:capabilities.evidence||null,
   note:signed.valid&&capabilities.manual?
    'Verified native EXE and version-bound manual capability available.':
    signed.valid?(capabilities.reason||'Signed Camoufox version is not approved for manual release.'):
    'Independent publisher-signed Camoufox EXE is not installed or verified.'};
 }
 isBusy(id){return this.sessions.has(id)||this.pending.has(id);}
 async launchProfile(profile,options={}){return this.start(profile,options);}
 async start(profile,{url,onClosed}={}){
  const id=assertProfileId(profile?.id);
  if(this.isBusy(id))throw Error('Camoufox profile is already running or starting');
  const reservation={};this.pending.set(id,reservation);
  try{
  if(this.beforeStart)await this.beforeStart();
  const {profileDir,identity}=validateCamoufoxProfile(profile,this.baseDir,{
   requirePinnedIdentity:this.requirePinnedIdentity,
   existingProfiles:this.store?.data?.profiles||null
  });
  const release=this._releaseState();
  if(release.signed.valid!==true)
   throw Error('Camoufox requires a trusted, release-signed browser distribution');
  if(release.capabilities.manual!==true)
   throw Error('Signed Camoufox version is not approved for manual release');
  const proxyType=normalizedProxy(profile.proxy).type;
  if(proxyType!=='direct'&&!release.capabilities.proxyTypes.includes(proxyType))
   throw Error('NETWORK_BLOCKED: Camoufox '+proxyType+
    ' proxy is not approved for this signed engine version; no direct fallback');
  const target=safeWebUrl(url||profile.startUrl||'https://example.com/');
  const task=this._startVerified({profile,id,profileDir,target,onClosed,identity,engineSha256:release.signed.sha256,manifestPayloadSha256:release.signed.manifestPayloadSha256});
  this.pending.set(id,task);
  try{return await task;}
  finally{if(this.pending.get(id)===task)this.pending.delete(id);}
  }finally{if(this.pending.get(id)===reservation)this.pending.delete(id)}
 }
 async _startVerified({profile,id,profileDir,target,onClosed,identity=null,engineSha256=null,manifestPayloadSha256=null}){
  if(this.platform!=='win32')
   throw Error('Native Camoufox desktop process is supported only on Windows');
  if(!this.bundleVerifier||typeof this.bundleVerifier.resolve!=='function')
   throw Error('Camoufox requires a trusted, release-signed browser distribution');
  // Verifier must reject absent, modified, extra, symlinked or unsigned files.
  const executable=this.bundleVerifier.resolve('camoufox');
  if(typeof executable!=='string'||!path.isAbsolute(executable)||
     path.basename(executable).toLowerCase()!=='camoufox.exe')
   throw Error('Camoufox verifier did not supply an approved absolute executable');
  if(hasPendingProfileRestore(this.baseDir,id,'camoufox'))
   throw Error('Khôi phục hồ sơ đang chờ hoàn tất. Hãy mở lại từ LHM.');
  ensureIsolatedDirectory(this.baseDir,profileDir);
  const args=nativeArgs(profileDir,target);
  let proxyPlan=null;
  let proxyClosed=false;
  const closeProxy=()=>{
   if(proxyClosed)return;
   proxyClosed=true;
   if(proxyPlan)Promise.resolve(proxyPlan.close()).catch(error=>
    console.warn('[Camoufox] Proxy gateway cleanup failed:',String(error.message).slice(0,180)));
  };
  let child;
  let exited=false;
  let exitCode=null;
  let exitSignal=null;
  let entry=null;
  const finish=()=>{
   // Firefox descendants may inherit the redirected pipe handles. Closing
   // our read ends after process exit prevents abandoned CI/app listeners.
   child?.stdout?.destroy?.();
   child?.stderr?.destroy?.();
   closeProxy();
   if(entry&&this.sessions.get(id)===entry){
    this.sessions.delete(id);
    try{onClosed?.(entry.info);}catch(_){}
   }
  };
  try{
   // A new local gateway gets its own dynamic port; the Firefox profile
   // user.js is refreshed before launch. No --proxy-server CLI is assumed.
   const peerGuard=this.peerGuardFactory?this.peerGuardFactory():null;
   proxyPlan=await this.prepareProxy(profile,profileDir,{
    store:this.store,proxyVault:this.proxyVault,peerGuard
   });
   if(this.downloadsRoot)applyGeckoDownloadDir(profileDir,this.downloadsRoot,id);
   applyCamoufoxDurability(profileDir,engineSha256,manifestPayloadSha256);
   child=this.spawnProcess(executable,args,{
    cwd:path.dirname(executable),windowsHide:false,
    detached:false,stdio:['ignore','pipe','pipe'],
    ...(identity?{env:{...process.env,...identity.env}}:{})
   });
   peerGuard?.setRoot(child?.pid);
   if(!child||typeof child.once!=='function'||typeof child.kill!=='function')
    throw Error('Camoufox spawn did not return a child process');
   child.once('exit',(code,signal)=>{
    exited=true;exitCode=code;exitSignal=signal;
    finish();
   });
   // ChildProcess can emit 'error' after initial spawn (not only ENOENT).
   // Do not let a late process error become an uncaught Electron crash.
   child.on('error',error=>{
    exited=true;exitSignal='process-error';
    finish();
   });
   // Draining output avoids OS pipe back-pressure, but stdout is NEVER parsed
   // as PID/WebSocket/readiness: upstream executable does not promise one.
   child.stdout?.resume?.();
   child.stderr?.resume?.();
   await new Promise((resolve,reject)=>{
    const onSpawn=()=>{child.removeListener('error',onError);resolve();};
    const onError=error=>{child.removeListener('spawn',onSpawn);reject(error);};
    child.once('spawn',onSpawn);
    child.once('error',onError);
   });
   if(!Number.isSafeInteger(child.pid)||child.pid<=0)
    throw Error('Camoufox process spawned without a valid PID');
   const until=Date.now()+this.startupTimeoutMs;
   let windowPid=null;
   while(Date.now()<until){
    if(exited)throw Error('Camoufox exited before window readiness ('+
     String(exitCode??exitSignal??'unknown')+')');
    const evidence=await this.windowProbe(child.pid);
    if(evidence===true||evidence?.ready===true){
     windowPid=evidence?.windowPid||child.pid;break;
    }
    await sleep(250);
   }
   if(!windowPid)throw Error('Camoufox browser window not confirmed before timeout');
   if(exited)throw Error('Camoufox exited immediately after window appeared');
   const info={profileId:id,name:profile.name,engine:'gecko',
    provider:'camoufox',engineType:'camoufox',pid:child.pid,
    windowPid,
    port:null,wsEndpoint:null,debugPort:null,
    proxyMode:proxyPlan.mode,identityApplied:!!identity,manualOnly:true,automationAvailable:false,
    startupEvidence:'native-window',startedAt:new Date().toISOString(),stopping:false};
   entry={child,info,closing:false,forceTimer:null};
   this.sessions.set(id,entry);
   return {...info};
  }catch(error){
   if(child&&!exited){
    try{child.kill('SIGTERM');}catch(_){}
   }
   child?.stdout?.destroy?.();
   child?.stderr?.destroy?.();
   closeProxy();
   throw error;
  }
 }
 stop(id){
  const entry=this.sessions.get(id);
  if(!entry)return {success:false,message:'Camoufox profile is not running'};
  if(entry.closing)return {success:false,message:'Camoufox profile is already closing'};
  entry.closing=true;entry.info.stopping=true;
  // Graceful Windows UI close lets Firefox write its profile database.
  // Avoid terminating immediately; hard kill only on explicit timeout.
  entry.forceTimer=setTimeout(()=>{
   if(this.sessions.get(id)!==entry)return;
   try{entry.child.kill('SIGTERM');}catch(_){}
  },8000);
  entry.forceTimer.unref?.();
  Promise.resolve().then(()=>this.closeWindow(entry.info.windowPid)).then(closed=>{
   if(!closed&&this.sessions.get(id)===entry){
    try{entry.child.kill('SIGTERM');}catch(_){}
   }
  }).catch(()=>{
   if(this.sessions.get(id)===entry)
    try{entry.child.kill('SIGTERM');}catch(_){}
  });
  entry.child.once('exit',()=>clearTimeout(entry.forceTimer));
  return {success:true,pendingExit:true};
 }
 // A Firefox DevTools port cannot be passed to firefox.connectOverCDP().
 // This stays unsupported until a compatible, authenticated Playwright
 // BrowserServer/Juggler transport exists and is independently tested.
 async connectPlaywright(){
  throw Error('Camoufox native browser has no supported Playwright websocket; Firefox DevTools is not CDP');
 }
 getActive(id){return this.sessions.get(id)?.info||null;}
}
module.exports={CamoufoxAdapter,validateCamoufoxProfile,nativeArgs,
 windowsWindowProbe,requestWindowClose};
