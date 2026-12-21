const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { createLaunchArgs, safeWebUrls } = require('./launchArgs');
const { isolatedPaths, ensureIsolatedDirectory } = require('../privacy/isolation');
const { updateGeckoProxy, applyGeckoIdentityPrefs, writeManagedUserJsBlock } = require('./geckoProxy');
const { stopBrowserProcess } = require('./processStopper');
const { applyChromiumDownloadDir, applyGeckoDownloadDir } = require('./downloadDirectory');
const { applyGeckoSitePermissionDefaults } = require('./sitePermissionDefaults');
const { optionsFor, msixFirefoxPath, isWindowsAppsPath, MSIX_FIREFOX_MESSAGE } = require('./browserDiagnostics');
const {EngineFactory,resolveEngineType,resolveNativeEngineType,nativeBrowserSpec}=require('./EngineFactory');
const {acquireProfileLock,hasProfileLock}=require('./profileProcessLock');
const {spawnJobSupervisor,isJobSupervisor}=require('./jobSupervisor');

function startupUrls(profile,customUrl,nativeOnly=false){
 const defaultUrl=nativeOnly?'https://example.com/':'https://ads.google.com/';
 return safeWebUrls(customUrl?[customUrl]:
  (Array.isArray(profile.startUrls)&&profile.startUrls.length?profile.startUrls:[profile.startUrl||defaultUrl]));
}

function validateNativeLaunch(profile){
 const engineType=resolveNativeEngineType(profile);
 const fingerprint=profile.fingerprint;
 if(fingerprint!==undefined&&(!fingerprint||fingerprint.mode!=='native'||Object.keys(fingerprint).length!==1))
  throw Error('Native browser profiles use the browser’s default identity settings.');
 const proxy=profile.proxy;
 if(engineType==='camoufox' && proxy !== undefined && !profile.requiresProxySetup){
  require('../native/proxyCheck').profileProxy(proxy);
 } else if(profile.requiresProxySetup===true||
    proxy!==undefined&&(!proxy||Object.keys(proxy).some(key=>key!=='type')||
      proxy.type!==undefined&&proxy.type!=='direct'))
  throw Error('Native browser profiles require a direct connection without a proxy.');
 if(profile.blockSitePermissions!==undefined&&typeof profile.blockSitePermissions!=='boolean')
  throw Error('Invalid site permission setting.');
 return engineType;
}

class BrowserLauncher {
  constructor(store, { spawnProcess = spawn, proxyVault = null, extensionManager = null,
    stopProcess = stopBrowserProcess, downloadsRoot = null, peerGuardFactory,
    resourceGuard = null, proxyProbe, profileLockOptions = {}, nativeOnly = false, nativeCamoufox = null,
    nativeStorageGuard = null,
    completionVerifier = proc => isJobSupervisor(proc) && proc.jobComplete === true } = {}) {
    this.store = store;
    this.nativeOnly = nativeOnly === true;
    this.nativeCamoufox = nativeCamoufox;
    this.nativeStorageGuard = nativeStorageGuard;
    this.proxyVault = proxyVault;
    this.extensionManager = extensionManager;
    this.spawnProcess = spawnProcess===spawn && process.platform==='win32' ? spawnJobSupervisor : spawnProcess;
    this.stopProcess = stopProcess;
    // Only processes we really spawned have PIDs we can vouch for; a custom
    // spawner (tests, embedding) must pass its own guard factory.
    this.peerGuardFactory = this.nativeOnly ? null : peerGuardFactory !== undefined ? peerGuardFactory
      : (spawnProcess === spawn ? require('../security/loopbackPeerGuard').createPeerGuard : null);
    this.pendingStarts = new Map();
    this.activeProcesses = new Map(); // profileId -> { process, port, wsEndpoint, startedAt }
    this.uncertainProfiles = new Set();
    this.baseDataDir = store.baseDir;
    // Each profile downloads into <downloadsRoot>/<profileId>, never the
    // shared OS Downloads folder. main.js points this at the user's
    // Downloads/LHM Ads Browser; the default keeps files under app data.
    this.customDownloadsRoot = downloadsRoot;
    this.resourceGuard = resourceGuard;
    this.proxyProbe = proxyProbe === undefined && !this.nativeOnly
      ? require('./proxyLaunchPreflight').probeProxy
      : proxyProbe;
    this.profileLockOptions = profileLockOptions;
    this.completionVerifier = completionVerifier;
    this.lastResourceAssessment = null;
    this.engineFactory=new EngineFactory(this,{nativeOnly:this.nativeOnly});
  }

  get downloadsRoot() {
    return this.customDownloadsRoot || path.join(this.baseDataDir, 'downloads');
  }

  findBrowserBinary(engine = 'chromium') {
    // Explicit user selection; never silently fallback to a system browser.
    if(engine==='chromium'&&this.store.getSettings().engineSource==='bundled'){
      if(!this.bundledEngine)throw Error('Bundled browser verifier is unavailable');
      return this.bundledEngine.resolve('chromium');
    }
    // Explicitly pinned browser takes priority. Modified or missing binaries
    // fail closed instead of silently falling back to an unpinned version.
    const pinned=this.runtimeRegistry?.binaryFor(engine);
    if(pinned)return pinned;
    const settings = this.store.getSettings();
    const detected = optionsFor(settings);
    const candidates = engine === 'gecko'
      ? detected.find(x => x.id === 'firefox').candidates
      : [...detected.find(x => x.id === 'chrome').candidates,
         ...detected.find(x => x.id === 'edge').candidates];

    for (const bin of candidates) {
      if (bin && !isWindowsAppsPath(bin) && fs.existsSync(bin)) {
        return bin;
      }
    }
    if (engine === 'gecko' && msixFirefoxPath(settings)) throw new Error(MSIX_FIREFOX_MESSAGE);
    throw new Error(engine === 'gecko'
      ? 'Cannot find Firefox/Gecko. Install Firefox or configure Gecko executable in settings.'
      : 'Cannot find Chromium/Chrome/Edge. Configure Chrome path in settings.');
  }

  findNativeBrowserBinary(browser) {
    const spec = nativeBrowserSpec(browser);
    if (browser === 'camoufox') {
      if (!this.nativeOnly || !this.nativeCamoufox) throw Error('Camoufox chưa sẵn sàng.');
      const executable = this.nativeCamoufox.resolve(browser);
      if (typeof executable !== 'string' || !path.isAbsolute(executable) ||
          path.basename(executable).toLowerCase() !== spec.executable ||
          !fs.lstatSync(executable).isFile()) throw Error('Tệp chạy Camoufox không hợp lệ.');
      return executable;
    }
    const {candidates} = optionsFor().find(option => option.id === browser);
    for (const candidate of candidates) {
      if(!candidate||!path.isAbsolute(candidate)||isWindowsAppsPath(candidate)||
          path.basename(candidate).toLowerCase()!==spec.executable) continue;
      try {
        if(fs.lstatSync(candidate).isFile()) return candidate;
      } catch(error) {
        if(error.code!=='ENOENT'&&error.code!=='ENOTDIR') throw error;
      }
    }
    if(browser==='firefox'&&msixFirefoxPath())throw Error(MSIX_FIREFOX_MESSAGE);
    throw Error('Cannot find '+spec.name+' in its standard installation folders.');
  }

  async findAvailablePort(startPort = 9222) {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.listen(startPort, () => {
        server.close(() => resolve(startPort));
      });
      server.on('error', () => {
        resolve(this.findAvailablePort(startPort + 1));
      });
    });
  }

  async fetchWebSocketDebuggerUrl(port, maxRetries = 15) {
    for (let i = 0; i < maxRetries; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          const data = await res.json();
          return data.webSocketDebuggerUrl;
        }
      } catch (e) {
        // Wait and retry
      }
      await new Promise(r => setTimeout(r, 400));
    }
    return null;
  }

  isBusy(profileId) {
    return this.pendingStarts.has(profileId) || this.activeProcesses.has(profileId) || this.uncertainProfiles.has(profileId) ||
      (!this.store.mutationLocks?.has(String(profileId).toLowerCase())&&hasProfileLock(this.baseDataDir,profileId));
  }

  async start(profileId, customUrl = null, options = {}) {
    if (this.pendingStarts.has(profileId)) return this.pendingStarts.get(profileId);
    const task = this._startInternal(profileId, customUrl, options);
    this.pendingStarts.set(profileId, task);
    try { return await task; }
    finally {
      if (this.pendingStarts.get(profileId) === task) this.pendingStarts.delete(profileId);
    }
  }

  async _startInternal(profileId, customUrl = null, options = {}) {
    if (this.activeProcesses.get(profileId)?.stopping) throw new Error('Hồ sơ đang đóng, vui lòng đợi tiến trình thoát');
    if (this.activeProcesses.has(profileId)) {
      return {
        success: true,
        alreadyRunning: true,
        ...this.activeProcesses.get(profileId)
      };
    }

    this.licensePolicy?.require('profiles');
    const profile = this.store.getProfile(profileId);
    if(profile && Array.isArray(this.store.data?.profiles) &&
       this.store.data.profiles.some(p=>p && p.id!==profile.id &&
         typeof p.id==='string' && p.id.toLowerCase()===profile.id.toLowerCase()))
      throw Error('Profile ID collides with another profile directory');
    if (!profile) {
      throw new Error(`Profile not found: ${profileId}`);
    }

    if(this.nativeOnly)validateNativeLaunch(profile);
    else this.checkLegacyLaunchReadiness(profile);
    // This assessment must stay ahead of engine resolution, authenticated
    // proxy gateways and process spawn. A missing benchmark is review-only
    // for an explicitly acknowledged manual launch; all other callers fail
    // closed until they opt in for that one launch.
    if(this.resourceGuard?.assess){
      const assessment=await this.resourceGuard.assess({
        profile,active:this.listActive()
      });
      this.lastResourceAssessment=assessment;
      if(!assessment?.allowed||
         (assessment.reviewRequired&&options?.allowResourceReview!==true)){
        const error=Error(assessment?.reason||'Browser resource assessment blocked launch');
        error.code=assessment?.code||'RESOURCE_STATUS_INVALID';
        error.resourceAssessment=assessment||null;
        throw error;
      }
    }
    if(this.nativeOnly){
      if(profile.nativeBrowser==='camoufox' && profile.proxy && profile.proxy.type!=='direct'){
        const endpoint=require('../native/proxyCheck').profileProxy(profile.proxy);
        const before=JSON.stringify(profile);
        const probe=this.proxyProbe || require('./proxyLaunchPreflight').probeProxy;
        const destination=startupUrls(profile,customUrl,true)[0];
        if(await probe(endpoint,{destination})!==true)
          throw Error('Không kết nối được proxy. Hồ sơ vẫn đóng.');
        if(JSON.stringify(this.store.getProfile(profile.id))!==before || JSON.stringify(profile)!==before)
          throw Error('Hồ sơ đã thay đổi khi kiểm tra proxy. Hãy mở lại.');
      }
      return this.engineFactory.launchProfile(profile,{customUrl});
    }
    // Resolve provider using the saved per-profile selection. Never fallback
    // from a missing Camoufox release into a different browser engine.
    const proxy=profile.proxy||{type:'direct'};
    if(resolveEngineType(profile,this.store.getSettings())!=='camoufox'&&
       proxy.type&&proxy.type!=='direct'&&proxy.type!=='none'){
      const proxySnapshot=JSON.stringify(proxy);
      let credentials=null;
      if(proxy.authProxyId){
        const saved=this.store.data?.proxies?.find(item=>item.id===proxy.authProxyId);
        if(!saved||saved.type!==proxy.type||saved.host!==proxy.host||Number(saved.port)!==Number(proxy.port))
          throw Error('PROXY_UNAVAILABLE: Proxy đã thay đổi, hãy gán lại.');
        credentials=this.proxyVault?.get?.(proxy.authProxyId);
        if(!credentials)throw Error('PROXY_UNAVAILABLE: Thiếu thông tin xác thực proxy.');
      }
      let available=false;
      const destination=startupUrls(profile,customUrl)[0];
      const {proxyTarget}=require('./proxyLaunchPreflight');
      const target=proxyTarget(destination);
      try{available=await this.proxyProbe(proxy,{credentials,destination})}catch(_){}
      if(available!==true)throw Error('PROXY_UNAVAILABLE: Proxy không phản hồi hoặc từ chối kết nối tới '+target.authority+
        (target.fallbackReason==='http'?' (đích kiểm tra thay thế cho trang HTTP; chưa kiểm tra trang khởi động).':'.'));
      const current=this.store.getProfile(profile.id);
      if(!current||JSON.stringify(current.proxy||{})!==proxySnapshot)
        throw Error('PROXY_UNAVAILABLE: Cấu hình proxy thay đổi trong lúc kiểm tra.');
      if(!customUrl){
        let currentDestination;
        try{currentDestination=startupUrls(current,customUrl)[0]}catch(_){throw Error('PROXY_UNAVAILABLE: Trang khởi động thay đổi trong lúc kiểm tra.')}
        if(currentDestination!==destination)throw Error('PROXY_UNAVAILABLE: Trang khởi động thay đổi trong lúc kiểm tra.');
      }
    }
    return this.engineFactory.launchProfile(profile,{customUrl});
  }

  checkLegacyLaunchReadiness(profile) {
    const {checkProfileSignalChain}=require('../health/signalChain');
    const {launchReadiness}=require('../health/launchReadiness');
    const preflight=checkProfileSignalChain(profile);
    if(preflight.status==='blocked'){
      const failures=preflight.issues.filter(x=>x.level==='error').map(x=>x.code);
      throw Error('Signal-chain preflight blocked inconsistent profile: '+failures.join(', '));
    }
    if (profile.requiresProxySetup === true)
      throw Error('Hồ sơ nhập từ bản sao lưu cần gán lại proxy trước khi mở.');
    // Mandatory local errors must block EVERY launch route, including batch,
    // scheduled automation, Local API and direct main-process actions.
    // Warning-only findings remain explanatory; remote platform decisions
    // can never be certified before a browser contacts the site.
    const readiness=launchReadiness(profile,{
      proxies:this.store.data?.proxies||[],vault:this.proxyVault,
      allProfiles:typeof this.store?.getProfiles === 'function' ? this.store.getProfiles() : (this.store?.data?.profiles || []),exitIpStore:this.ipObservationStore
    });
    if (!readiness.canLaunch) {
      const codes=readiness.issues.filter(issue=>issue.level==='error')
        .map(issue=>issue.code);
      throw Error('Launch readiness blocked: '+codes.join(', '));
    }
  }

  async _launchInstalled(profile,customUrl,engine){
    if(!['chromium','gecko'].includes(engine))
      throw Error('Installed runtime cannot handle this engine');
    let engineType = engine === 'gecko' ? 'firefox' : 'chromium';
    if(this.nativeOnly){
      engineType = validateNativeLaunch(profile);
      if(profile.engine!==engine)throw Error('Profile browser and engine do not match.');
    }
    const browserBin = this.nativeOnly
      ? this.findNativeBrowserBinary(profile.nativeBrowser)
      : this.findBrowserBinary(engine);
    const profileLock=await acquireProfileLock(this.baseDataDir,profile.id,{...this.profileLockOptions,browserPath:browserBin});
    this.uncertainProfiles.delete(profile.id);
    let proc=null;
    const releaseLock=()=>profileLock.release().catch(error=>{
      console.warn('[BrowserLauncher] Profile lock release failed:',String(error.message).slice(0,160));
    });
    try {
    // The per-profile lock prevents concurrent profile edits while this
    // read verifies the launch configuration against the persisted store.
    this.store.assertCurrent?.();
    if(JSON.stringify(this.store.getProfile(profile.id))!==JSON.stringify(profile)){
      const error=Error('STORE_CONFLICT: Hồ sơ đã thay đổi trong lúc mở.');
      error.code='STORE_CONFLICT';throw error;
    }
    if (this.nativeOnly) this.nativeStorageGuard?.(profile.id);
    // The CDP port is unauthenticated (any local process/user can read the
    // profile's cookies), so it opens only on the explicit automation opt-in.
    const port = !this.nativeOnly && engine === 'chromium' && require('../security/cdpPolicy').cdpAllowed(this.store.getSettings()) ?
      await this.findAvailablePort(9222 + Math.floor(Math.random() * 500)) : null;

    // Gecko and Chromium must never share browser profile files.
    // Preserve the original Chromium location for existing customers.
    const paths = isolatedPaths(this.baseDataDir, profile.id, engineType === 'camoufox' ? engineType : engine);
    const profileDir = ensureIsolatedDirectory(this.baseDataDir, paths.profileDir);

    // Apply Gecko proxy preferences after the credential gateway is ready.

    let gateway=null, peerGuard=null;
    let effectiveProxy=this.nativeOnly && engineType!=='camoufox' ? {type:'direct'} : profile.proxy || {type:'direct'};
    if(effectiveProxy.authProxyId){
      const proxyId=effectiveProxy.authProxyId;
      if(!this.proxyVault)throw Error('Kho mật khẩu proxy chưa được khởi tạo');
      const saved=this.store.data.proxies?.find(p=>p.id===proxyId);
      if(!saved || !['http','socks5'].includes(saved.type) ||
         saved.host!==effectiveProxy.host || saved.port!==Number(effectiveProxy.port)){
        throw Error('Proxy đã thay đổi hoặc bị xóa. Hãy gán lại từ Proxy Center.');
      }
      const credentials=this.proxyVault.get(proxyId);
      if(!credentials)throw Error('Không tìm thấy mật khẩu proxy. Hãy nhập lại trong Proxy Center.');
      // The gateway forwards with the customer's proxy password: accept only
      // this profile's browser, never other local processes or users.
      peerGuard=this.peerGuardFactory?this.peerGuardFactory():null;
      if(peerGuard)await peerGuard.ready();
      const gatewayOptions=peerGuard?{authorizePeer:socket=>peerGuard.authorize(socket)}:{};
      if(saved.type==='socks5') {
        const {createAuthenticatedSocksGateway}=require('./authenticatedSocksGateway');
        gateway=await createAuthenticatedSocksGateway({...saved,...credentials},gatewayOptions);
      }else{
        const {createAuthenticatedHttpGateway}=require('./authenticatedHttpGateway');
        gateway=await createAuthenticatedHttpGateway({...saved,...credentials},gatewayOptions);
      }
      effectiveProxy={type:'http',host:'127.0.0.1',port:gateway.port};
    }
    try {
    let extDir = null;
    if (!this.nativeOnly && engine === 'chromium' && profile.fingerprint?.mode !== 'native') {
      extDir = ensureIsolatedDirectory(this.baseDataDir, paths.extensionDir);
      require('./extensionGenerator').generateExtension(profile, extDir);
    }
    const startUrls = startupUrls(profile,customUrl,this.nativeOnly);
    if (engine === 'gecko') {
      updateGeckoProxy(profileDir, effectiveProxy, {
        nativeOnly:this.nativeOnly, nativeCamoufox:this.nativeOnly && engineType==='camoufox'
      });
      if (!this.nativeOnly) applyGeckoIdentityPrefs(profileDir, profile);
      applyGeckoDownloadDir(profileDir, this.downloadsRoot, profile.id);
      applyGeckoSitePermissionDefaults(profileDir, profile.blockSitePermissions);
      if (engineType === 'camoufox') {
        // This Camoufox build can leave an empty window when D3D11 initialization fails.
        const renderingPrefs = [
          'user_pref("layers.acceleration.disabled", true);',
          'user_pref("layers.gpu-process.enabled", false);',
          'user_pref("gfx.webrender.software", true);',
          'user_pref("gfx.webrender.compositor", false);'
        ];
        writeManagedUserJsBlock(profileDir, '// LHM_MANAGED_CAMOUFOX_RENDER_BEGIN',
          '// LHM_MANAGED_CAMOUFOX_RENDER_END', renderingPrefs.join('\n'), 'Camoufox graphics');
      }
    } else {
      applyChromiumDownloadDir(profileDir, this.downloadsRoot, profile.id, {
        blockSitePermissions: profile.blockSitePermissions
      });
      if (!this.nativeOnly) require('./chromiumWebrtcPolicy').applyChromiumWebrtcPolicy(profileDir, {
        proxied: !!(effectiveProxy.host && effectiveProxy.type !== 'direct')
      });
    }
    const localExtensions=!this.nativeOnly && engine==='chromium' && this.extensionManager
      ? this.extensionManager.getEnabledPaths(profile.id) : [];
    const args = createLaunchArgs({
      engine: engineType === 'camoufox' ? engineType : engine,
      profileDir, urls: startUrls, fingerprint: profile.fingerprint || {},
      proxy: effectiveProxy, extensionDir: extDir, extensionDirs:localExtensions, port,
      nativeOnly:this.nativeOnly
    });
    // Edge on Windows relaunches itself into a new process and the one we
    // spawned exits at once: the app then loses track of a running browser
    // and stop() cannot reach it (15 orphan processes per profile measured).
    if (engine === 'chromium' && path.basename(browserBin).toLowerCase() === 'msedge.exe') {
      // Startup Boost can leave an Edge process in the managed job after the
      // last window closes, keeping the profile locked. Limit this to our launch.
      args.unshift('--edge-skip-compat-layer-relaunch', '--disable-features=msEdgeStartupBoost');
    }

    if (!this.nativeOnly) console.log(`[BrowserLauncher] Launching ${profile.name} (${profile.id}) on port ${port}...`);
    const rawTz = this.nativeOnly ? null : profile.proxy?.timezone || profile.fingerprint?.timezone;
    let validTz = null;
    if (typeof rawTz === 'string' && rawTz.length > 0 && rawTz.length <= 80) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: rawTz }); validTz = rawTz; } catch (_) {}
    }
    const env = engineType === 'camoufox'
      ? Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAMOU_(?:CONFIG|PREFS)(?:_|$)|PW_PIPE_)/i.test(key)))
      : validTz ? {...process.env,TZ:validTz} : undefined;
    proc = this.spawnProcess(browserBin, args, {
      detached: false,
      stdio: 'ignore',
      jobEvidence:{jobName:profileLock.jobName,token:profileLock.token,path:profileLock.evidencePath},
      ...(env ? {env} : {})
    });
    // Attach lifecycle handlers before awaiting spawn. A process can exit
    // between its spawn event and the continuation of an async function.
    let exited=false, spawned=false, settleStart=null;
    const onExited=(code)=>{
      if(exited)return;
      exited=true;
      console.log('[BrowserLauncher] Profile exited (code '+code+')');
      const current=this.activeProcesses.get(profile.id);
      if(current?.process===proc)this.activeProcesses.delete(profile.id);
      if((spawned||proc.startAborted===true)&&this.completionVerifier(proc)===true){
        this.uncertainProfiles.add(profile.id);
        releaseLock().then(()=>this.uncertainProfiles.delete(profile.id));
      }
      else if(!spawned&&!isJobSupervisor(proc))releaseLock();
      else {
        this.uncertainProfiles.add(profile.id);
        (async()=>{
          await profileLock.markExited();
          if(isJobSupervisor(proc))return;
          // Reacquisition performs the conservative process inventory while
          // holding the recovery guard. Never unlock on the root exit alone.
          const checked=await acquireProfileLock(this.baseDataDir,profile.id,
            {...this.profileLockOptions,browserPath:browserBin});
          await checked.release();
          this.uncertainProfiles.delete(profile.id);
        })().catch(error=>{
          if(error.code!=='PROFILE_LOCKED')
            console.warn('[BrowserLauncher] Profile lock update failed:',String(error.message).slice(0,160));
        });
      }
      if(gateway)gateway.close().catch(()=>{});
      if(!spawned&&settleStart)settleStart(Error('Trình duyệt thoát trước khi khởi động hoàn tất'));
    };
    proc.once('exit',onExited);
    proc.on('stop-cancelled',()=>{
      const current=this.activeProcesses.get(profile.id);
      if(current?.process===proc)current.stopping=false;
    });
    proc.on('error',error=>{
      // After spawn an error does not prove the browser has exited.
      if(!spawned&&settleStart)settleStart(error);
      if(!spawned&&!exited)onExited(null);
    });
    const startResult=new Promise((resolve,reject)=>{
      settleStart=error=>error?reject(error):resolve();
      proc.once('spawn',()=>{spawned=true;resolve();});
    });
    // An initialization failure can happen before awaiting spawn. Keep the
    // lifecycle observer installed and avoid an unhandled rejection.
    startResult.catch(()=>{});
    await startResult;
    if(exited)throw Error('Trình duyệt đã thoát ngay sau khi khởi động. Kiểm tra engine hoặc cấu hình hồ sơ.');
    peerGuard?.setRoot(proc.pid);
    if(isJobSupervisor(proc))await proc.resume();
    if(exited)throw Error('Trình duyệt đã thoát ngay sau khi khởi động. Kiểm tra engine hoặc cấu hình hồ sơ.');

    const instanceInfo = {
      profileId: profile.id, engine, name: profile.name,
      engineType,
      ...(this.nativeOnly?{nativeBrowser:profile.nativeBrowser}:{}),
      port, pid: proc.pid, startedAt: new Date().toISOString(), wsEndpoint: null
    };
    this.activeProcesses.set(profile.id, { process: proc, stopping: false, ...instanceInfo });

    // Background fetch ws endpoint for RPA
    if (port) this.fetchWebSocketDebuggerUrl(port).then(ws => {
      if (ws && this.activeProcesses.has(profile.id)) {
        this.activeProcesses.get(profile.id).wsEndpoint = ws;
      }
    });

    return instanceInfo;
    } catch(error) {
      if(gateway)await gateway.close().catch(()=>{});
      throw error;
    }
    } catch(error) {
      if(!proc)await profileLock.release();
      else {
        // Once a child exists, only its exit event may release the lock.
        // An initialization error must not leave an untracked browser open.
        if(isJobSupervisor(proc))proc.abortStart();
        try{this.stopProcess(proc,{closeBrowserChild:engine==='gecko'})}catch(_){}
      }
      throw error;
    }
  }

  stop(profileId) {
    if (this.pendingStarts.has(profileId)) {
      return { success: false, message: 'Browser is still starting' };
    }
    const active = this.activeProcesses.get(profileId);
    if (!active) return { success: false, message: 'Browser is not running' };
    if (active.stopping) return { success: false, message: 'Browser is already stopping' };
    if(active.provider==='camoufox'&&active.protocol==='playwright-internal'){
      const controller=this.camoufoxPlaywrightController;
      if(!controller?.contextFor(profileId))
        return {success:false,message:'No active Playwright session'};
      active.stopping=true;
      Promise.resolve().then(()=>controller.stop(profileId)).catch(error=>{
        console.warn('[Camoufox] Playwright context close failed:',
          String(error.message).slice(0,160));
        // A rejected close does not mean Firefox exited. Do not unlock the
        // profile or drop its active record while a browser may still run.
        const current=this.activeProcesses.get(profileId);
        if(current===active)current.stopping=false;
      });
      return {success:true,pendingExit:true};
    }
    if(active.provider==='camoufox'){
      const outcome=this.camoufoxAdapter.stop(profileId);
      if(outcome.success)active.stopping=true;
      return outcome;
    }
    const proc = active.process;
    try {
      // Graceful close first so the browser flushes cookies/logins to disk;
      // force-terminate the process tree only after the grace period.
      const sent = this.stopProcess(proc, { closeBrowserChild: active.engine === 'gecko' });
      if (sent === false) return { success: false, message: 'Could not stop browser process' };
      active.stopping = true;
      // Keep the profile locked until the child emits 'exit'.
      return { success: true, pendingExit: true };
    } catch (error) {
      console.warn('[BrowserLauncher] Error killing process:', error.message);
      return { success: false, message: error.message };
    }
  }

  getActive(profileId) {
    return this.activeProcesses.get(profileId);
  }

  listActive() {
    const list = [];
    for (const [id, info] of this.activeProcesses.entries()) {
      list.push({
        profileId: id,
        engine: info.engine || 'chromium',
        provider:info.provider||info.engineType||(info.engine==='gecko'?'firefox':'chromium'),
        engineType:info.engineType||resolveEngineType(info,this.store.getSettings()),
        ...(this.nativeOnly?{nativeBrowser:info.nativeBrowser}:{}),
        name: info.name,
        port: info.port,
        pid: info.pid,
        startedAt: info.startedAt,
        stopping: !!info.stopping,
        waitingForDialog: !!info.process?.dialogBlocked,
        slowClosing: !!info.process?.slowClosing,
        windowState: ['dialog','unknown','clear'].includes(info.process?.windowState) ? info.process.windowState : null,
        wsEndpoint: info.wsEndpoint
      });
    }
    return list;
  }
}

module.exports = BrowserLauncher;
