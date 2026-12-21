const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateProxy } = require('../health/proxyValidation');
const { safeWebUrls } = require('../engine/launchArgs');
const {resolveEngineType,resolveNativeEngineType,nativeBrowserSpec,SUPPORTED}=require('../engine/EngineFactory');
const {rejectSymlinks}=require('../privacy/isolation');
const {withProfileMutationLock,acquireProfileMutationLock}=require('../engine/profileProcessLock');
function cleanTags(input) {
  if (!Array.isArray(input) || input.length > 8) throw Error('Maximum 8 profile tags');
  const seen = new Set(), tags = [];
  for (const value of input) {
    if (typeof value !== 'string') throw Error('Invalid tag');
    const tag = value.trim();
    if (!tag || tag.length > 32 || /[\u0000-\u001f\u007f]/.test(tag))
      throw Error('Tags must contain 1–32 printable characters');
    const key = tag.toLocaleLowerCase('vi-VN');
    if (!seen.has(key)) {seen.add(key);tags.push(tag);}
  }
  return tags;
}
// Every per-profile directory the app writes under the storage root:
// Chromium sessions, Gecko sessions, Camoufox sessions, and the
// per-profile extension copies materialised at launch. Permanent
// deletion must remove ALL of them; a root missing here leaves a
// profile's session data on disk forever after purge.
const PROFILE_DATA_ROOTS = ['profiles', 'gecko-profiles', 'camoufox-profiles', 'extensions'];
// Artifact roots removed ONLY when deletion becomes permanent (purge
// or direct delete), never while a profile sits in trash: user-created
// encrypted session snapshots (src/ops/sessionSnapshots.js stores them
// under session-snapshots/<profileId>/). A snapshot is an encrypted
// copy of the very session data being purged, so leaving it behind
// would keep the profile's cookies/storage on disk indefinitely after
// "permanent" deletion (finding F3). Trash keeps snapshots on purpose:
// a trashed profile is restorable, snapshots included.
const PROFILE_PURGE_ONLY_ROOTS = ['session-snapshots'];
const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;
function assertId(id) {
  if (typeof id !== 'string' || !VALID_ID.test(id)) throw new Error('Invalid profile ID');
  return id;
}
function changedProfileIds(before,after){
  function collect(data){
    const result=new Map();
    const add=(id,value)=>{
      assertId(id);const key=id.toLowerCase(),items=result.get(key)||[];
      items.push(value);result.set(key,items);
    };
    for(const profile of data?.profiles||[])add(profile.id,['profile',profile]);
    for(const entry of data?.trash||[])add(entry?.profile?.id,['trash',entry]);
    for(const id of data?.cleanupQueue||[])add(id,['cleanup',id]);
    return result;
  }
  const previous=collect(before),next=collect(after);
  return [...new Set([...previous.keys(),...next.keys()])].filter(id=>
    JSON.stringify(previous.get(id)||[])!==JSON.stringify(next.get(id)||[])).sort();
}
class Store {
  withStoreMutation(action){
    if(this.storeMutationActive)return action();
    return withProfileMutationLock(this.baseDir,'__lhm_store_database__',()=>{
      this.storeMutationActive=true;
      try{this.assertCurrent();return action()}finally{this.storeMutationActive=false}
    },{storeLock:true});
  }
  withProfileMutation(id,action){
    this.mutationLocks ||= new Set();
    const key=id.toLowerCase();
    if(this.mutationLocks.has(key))return action();
    return withProfileMutationLock(this.baseDir,id,()=>{
      this.mutationLocks.add(key);
      try{return action()}finally{this.mutationLocks.delete(key)}
    });
  }
  constructor(baseDir, {nativeCamoufox = false} = {}) {
    this.baseDir = baseDir || path.resolve(__dirname, '../../data');
    this.nativeCamoufox = nativeCamoufox === true;
    this.dbFile = path.join(this.baseDir, 'db.json');
    fs.mkdirSync(path.join(this.baseDir, 'profiles'), { recursive: true });
    // Optional companion hook, wired by main.js (the Store itself owns
    // no companion stores): called with a profile id AFTER that
    // profile's folders have been permanently removed, so companions
    // keyed by profile id (automation workflows, finding F4) can sweep
    // their references. Contract: the hook is called synchronously; a
    // throw inside cleanupTrashedFolders defers the id for retry,
    // exactly like a failed folder removal.
    this.onProfilePurged = null;
    this.dbDigest=null;
    this.data = this.load();
  }
  assertDatabaseFile() {
    const stat = fs.lstatSync(this.dbFile,{throwIfNoEntry:false});
    if (stat && (!stat.isFile() || stat.nlink !== 1))
      throw Error('Tệp dữ liệu hồ sơ phải là tệp riêng, không dùng liên kết.');
  }
  load() {
    this.assertDatabaseFile();
    if (fs.existsSync(this.dbFile)) {
      // Never silently overwrite damaged customer profiles.
      const content=fs.readFileSync(this.dbFile, 'utf8');
      const parsed = JSON.parse(content);
      if (!Array.isArray(parsed.profiles)) throw new Error('Invalid profile database');
      this.dbDigest=crypto.createHash('sha256').update(content).digest('hex');
      return parsed;
    }
    const initial = {
      settings: {
        chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        apiPort: 50325, apiEnabled: false, defaultGroup: 'Default', theme: 'dark'
      }, proxies: [], profiles: []
    };
    this.saveData(initial);
    return initial;
  }
  saveData(data = this.data) {
    return this.withStoreMutation(()=>{
    const previous=fs.existsSync(this.dbFile)?JSON.parse(fs.readFileSync(this.dbFile,'utf8')):null;
    const changed=changedProfileIds(previous,data);
    const write=()=>{
    const tempFile = this.dbFile + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
    const content=JSON.stringify(data, null, 2);
    let fd,created=false,committed=false;
    try{
      // Never open a pre-existing temp path: it may be a hardlink or leftover.
      fd=fs.openSync(tempFile,'wx',0o600);created=true;
      fs.writeFileSync(fd,content,'utf8');
      try{fs.fchmodSync(fd,0o600)}catch(_){/* best effort */}
      fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      for(let attempt=0;;attempt++){
        try{fs.renameSync(tempFile,this.dbFile);break}
        catch(error){
          if(process.platform!=='win32'||attempt>=2||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
        }
      }
      committed=true;
      this.dbDigest=crypto.createHash('sha256').update(content).digest('hex');
    }finally{
      if(fd!==undefined){try{fs.closeSync(fd)}catch(_){}}
      if(created&&!committed){try{fs.unlinkSync(tempFile)}catch(_){}}
    }
    };
    this.mutationLocks ||= new Set();
    const acquired=[];
    try{
      for(const id of changed){
        if(this.mutationLocks.has(id))continue;
        const lock=acquireProfileMutationLock(this.baseDir,id);
        acquired.push({id,lock});this.mutationLocks.add(id);
      }
      return write();
    }finally{
      for(const {id,lock} of acquired.reverse()){
        this.mutationLocks.delete(id);lock.release();
      }
    }
    });
  }
  assertCurrent(){
    this.assertDatabaseFile();
    let current=null;
    try{current=crypto.createHash('sha256').update(fs.readFileSync(this.dbFile)).digest('hex')}
    catch(error){if(error.code!=='ENOENT')throw error}
    if(current!==this.dbDigest){
      const error=Error('STORE_CONFLICT: Dữ liệu đã thay đổi từ tiến trình khác; hãy khởi động lại ứng dụng.');
      error.code='STORE_CONFLICT';throw error;
    }
  }
  publicProfile(profile) {
    const result = { ...profile, proxy: { ...(profile.proxy || {}) } };
    if (this.resolveAdsCustomer && Object.hasOwn(profile,'adsCustomerId')) {
      delete result.adsCustomerId;
      result.adsLocked = true;
    }
    if (this.resolveAdsCustomer && profile.adsCustomerToken !== undefined) {
      try { result.adsCustomerId = this.resolveAdsCustomer(profile); }
      catch { result.adsLocked = true; }
      delete result.adsCustomerToken;
    }
    delete result.proxy.pass;
    delete result.proxy.password;
    delete result.proxy.user;
    return result;
  }
  getProfiles() { return this.data.profiles.map(p => this.publicProfile(p)); }
  getProfile(id) {
    assertId(id);
    const found = this.data.profiles.find(p => p.id === id);
    return found ? this.publicProfile(found) : undefined;
  }
  saveProfile(input,options={}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid profile');
    // A generated ID must never turn a create into an edit of an existing session.
    const id = input.id ? assertId(input.id) :
      'pb_' + crypto.randomUUID().replace(/-/g, '').slice(0, input.nativeBrowser ? 32 : 12);
    if(!this.mutationLocks?.has(id.toLowerCase()))
      return this.withProfileMutation(id,()=>this.saveProfile({...input,id},
        input.id ? options : {...options,generatedId:true}));
    const hasSitePermissionsPreference = Object.hasOwn(input, 'blockSitePermissions');
    if (hasSitePermissionsPreference && typeof input.blockSitePermissions !== 'boolean')
      throw new Error('blockSitePermissions must be a boolean');
    const name = String(input.name || '').trim();
    if (!name || name.length > 160) throw new Error('Profile name must be 1–160 characters');
    const existingIndex = this.data.profiles.findIndex(p => p.id === id);
    if (existingIndex >= 0 && (!input.id || options.generatedId))
      throw Error('Trùng mã hồ sơ tự sinh. Vui lòng tạo lại.');
    const foldedId=id.toLowerCase();
    if(this.data.profiles.some((p,index)=>index!==existingIndex &&
       typeof p?.id==='string' && p.id.toLowerCase()===foldedId))
      throw Error('Profile ID collides with an existing profile directory');
    if(existingIndex<0 && ((this.data.trash||[]).some(t=>
        typeof t?.profile?.id==='string' && t.profile.id.toLowerCase()===foldedId) ||
        (this.data.cleanupQueue||[]).some(entry=>
         typeof entry==='string' && entry.toLowerCase()===foldedId)))
      throw Error('Profile ID collides with a reserved profile directory');
    if(existingIndex<0){
      for(const folder of PROFILE_DATA_ROOTS){
        const candidate=path.join(path.resolve(this.baseDir),folder,id);
        rejectSymlinks(path.resolve(this.baseDir),candidate);
        try{
          fs.lstatSync(candidate);
          throw Error('Existing profile data found; refusing to reuse directory');
        }catch(error){
          if(error.code!=='ENOENT')throw error;
        }
      }
    }
    if (existingIndex < 0 && ((this.data.trash || []).some(t => t.profile?.id === id) ||
        (this.data.cleanupQueue || []).includes(id)))
      throw Error('Profile ID is reserved in trash or pending cleanup');
    if(existingIndex<0 && this.licensePolicy && options.recovery!==true)
      this.licensePolicy.assertCapacity(this.data.profiles.length,1);
    const old = existingIndex >= 0 ? this.data.profiles[existingIndex] : {};
    const nativeBrowser=input.nativeBrowser===undefined?old.nativeBrowser:input.nativeBrowser;
    if(nativeBrowser==='camoufox'&&!this.nativeCamoufox&&old.nativeBrowser!=='camoufox')
      throw Error('This browser is unavailable in the current edition.');
    const nativeSpec=nativeBrowser===undefined?null:nativeBrowserSpec(nativeBrowser);
    if(old.nativeBrowser!==undefined&&nativeBrowser!==old.nativeBrowser)
      throw Error('Create a new profile to use a different browser.');
    if(nativeSpec&&existingIndex>=0&&old.nativeBrowser===undefined){
      // A legacy Chromium directory does not identify which vendor wrote it.
      for(const folder of PROFILE_DATA_ROOTS){
        const directory=path.join(this.baseDir,folder,id);
        try{
          fs.lstatSync(directory);
          throw Error('Create a new profile to choose a browser for existing browser data.');
        }catch(error){
          if(error.code!=='ENOENT')throw error;
        }
      }
    }
    const engineFamily=input.engine===undefined
      ? input.engine_type!==undefined
        ? input.engine_type==='chromium'?'chromium':'gecko'
        : nativeSpec?.engine??(old.engine==='gecko'?'gecko':'chromium')
      : input.engine;
    if(!['chromium','gecko'].includes(engineFamily))
      throw Error('Invalid browser engine family');
    const type=input.engine_type===undefined ? (nativeSpec?.engineType??(
      existingIndex<0
        ? resolveEngineType({engine:engineFamily},this.data.settings||{})
        : input.engine!==undefined&&input.engine!==old.engine
          ? engineFamily==='gecko'?'firefox':'chromium'
          : old.engine_type||resolveEngineType({
              engine:engineFamily
            },this.data.settings||{})
    )) : input.engine_type;
    if(nativeSpec&&(nativeSpec.engine!==engineFamily||nativeSpec.engineType!==type))
      throw Error('Profile browser and engine do not match.');
    if(!SUPPORTED.includes(type))throw Error('Invalid engine_type');
    if((type==='chromium'?'chromium':'gecko')!==engineFamily)
      throw Error('Browser engine family and engine_type disagree');
    if(existingIndex>=0&&resolveEngineType(old,this.data.settings||{})!==type&&
       !options.allowEngineChange)
      throw Error('Changing browser provider needs explicit confirmation');

    const incomingProxy = input.proxy || old.proxy || { type: 'direct' };
    if (typeof incomingProxy !== 'object' || Array.isArray(incomingProxy)) throw new Error('Invalid proxy configuration');
    const forbidden = ['user','username','pass','password','credentials','token','secret','authorization','apiKey','proxyAuthorization'];
    if (forbidden.some(key => incomingProxy[key])) {
      throw new Error('Proxy authentication is not supported yet; credentials were not saved');
    }
    const parsedProxy = validateProxy(incomingProxy);
    if (!parsedProxy.ok) throw new Error(parsedProxy.message || 'Invalid proxy configuration');
    // Only persist the explicit network fields; never serialize unknown secret keys.
    // Preserve a credential reference if a user edits only the profile name,
    // fingerprint or notes. Never silently downgrade to an unauthenticated proxy.
    const preserveAuth = old.proxy?.authProxyId &&
      old.proxy.type === parsedProxy.type &&
      old.proxy.host === parsedProxy.host &&
      old.proxy.port === parsedProxy.port;
    const authProxyId = incomingProxy.authProxyId ||
      (preserveAuth ? old.proxy.authProxyId : null);
    const proxy = parsedProxy.type === 'direct'
      ? { type: 'direct' }
      : { type: parsedProxy.type, host: parsedProxy.host, port: parsedProxy.port,
          ...(authProxyId && /^px_[0-9a-f]{16}$/.test(authProxyId)
            ? { authProxyId } : {}) };
    const chosenUrls = input.startUrls !== undefined ? input.startUrls :
      input.startUrl !== undefined ? [input.startUrl] :
      old.startUrls?.length ? old.startUrls : [old.startUrl || (nativeSpec?'https://example.com/':'https://ads.google.com/')];
    const startUrls = safeWebUrls(chosenUrls);
    const tags = cleanTags(input.tags === undefined ? (old.tags || []) : input.tags);
    const now = new Date().toISOString();
    const result = {
      ...old, id, name,
      ...(hasSitePermissionsPreference ? { blockSitePermissions: input.blockSitePermissions } : {}),
      ...(nativeSpec ? {nativeBrowser} : {}),
      ...(nativeSpec && input.adsCustomerToken !== undefined ? {adsCustomerToken:input.adsCustomerToken} : {}),
      // A partial edit must preserve the selected engine, especially
      // when clients POST only {id, name} through the Local API.
      engine:engineFamily,engine_type:type,
      group: String(input.group || old.group || 'Default').slice(0, 100),
      startUrl: startUrls[0], startUrls, tags,
      // An explicit empty string clears notes; omitted notes preserve the old value.
      notes: String(input.notes !== undefined ? input.notes : (old.notes || '')).slice(0, 2000),
      adStatus: typeof input.adStatus === 'string' ? input.adStatus : (old.adStatus || 'active'),
      proxy,
      requiresProxySetup: proxy.type==='direct' &&
        (input.requiresProxySetup === true ||
          (input.requiresProxySetup !== false && old.requiresProxySetup === true)),
      // New/API/duplicated profiles default to native device properties.
      // Preserve explicitly customized fingerprints on pre-existing profiles.
      fingerprint: (() => {
        const selected = input.fingerprint ?? old.fingerprint ?? { mode: 'native' };
        if (!selected || typeof selected !== 'object' || Array.isArray(selected)) throw new Error('Invalid fingerprint configuration');
        const fp = Object.keys(selected).length ? { ...selected } : { mode: 'native' };
        // Identity provenance gate (R13 security audit; Constitution
        // s.8/D1: a pinned Camoufox identity may only ever be drawn by
        // the official generator). A plain save can PRESERVE the blob
        // already stored for THIS profile byte-for-byte (the normal
        // edit round-trip), but it can never create one or swap in a
        // different one: a hand-crafted or cross-profile-copied
        // CAMOU_CONFIG blob arriving via the renderer payload, the
        // Local API, CSV or any other saveProfile caller is refused
        // here, at the single persistence choke point. Callers that
        // legitimately attach a freshly provisioned identity pass
        // options.allowIdentity === true (the provisioning flow in
        // main.js; ConfigBackup import of the user's own encrypted
        // backup — see INTEGRATION-NOTES for the required call-site
        // changes).
        if (fp.identity !== undefined && options.allowIdentity !== true) {
          const storedIdentity = old.fingerprint && old.fingerprint.identity;
          if (storedIdentity !== undefined &&
              JSON.stringify(fp.identity) === JSON.stringify(storedIdentity)) {
            // Unchanged round-trip: keep the stored pin as-is.
          } else if (storedIdentity !== undefined) {
            fp.identity = storedIdentity; // a save can never replace the pin
          } else {
            delete fp.identity; // a save can never create a pin
          }
        } else if (fp.identity !== undefined && options.allowIdentity === true && options.recovery !== true) {
          const {hasIdentityCollision}=require('../engine/camoufoxIdentity');
          if (hasIdentityCollision(fp.identity, this.data.profiles, id)) {
            throw new Error('CAMOUFOX_IDENTITY_COLLISION: Refusing to reuse an existing profile identity on another profile');
          }
        }
        // Editing an existing Camoufox profile must NOT discard its
        // generated identity when the form submits only { mode:'native' }.
        // This is not permission to import/swap identity: only the immutable
        // existing pin for this same profile and same engine is kept.
        if (type === 'camoufox' && old.engine_type === 'camoufox' &&
            old.fingerprint?.identity && options.allowIdentity !== true) {
          fp.identity = old.fingerprint.identity;
          if (old.fingerprint.identityProvisioning !== undefined)
            fp.identityProvisioning = old.fingerprint.identityProvisioning;
          else delete fp.identityProvisioning;
          if (old.fingerprint.identityProvisioningReason !== undefined)
            fp.identityProvisioningReason = old.fingerprint.identityProvisioningReason;
          else delete fp.identityProvisioningReason;
        }
        if (type === 'chromium' && fp.mode !== 'native') {
          if (Number.isInteger(fp.canvasNoiseSeed) && fp.canvasNoiseSeed > 0) {
            while (this.data.profiles.some(p => p.id !== id && p.fingerprint?.canvasNoiseSeed === fp.canvasNoiseSeed)) {
              fp.canvasNoiseSeed = ((fp.canvasNoiseSeed + 104729) % 0xfffffffe) + 1;
            }
          }
          if (Number.isInteger(fp.audioNoiseSeed) && fp.audioNoiseSeed > 0) {
            while (this.data.profiles.some(p => p.id !== id && p.fingerprint?.audioNoiseSeed === fp.audioNoiseSeed)) {
              fp.audioNoiseSeed = ((fp.audioNoiseSeed + 104729) % 0xfffffffe) + 1;
            }
          }
        }
        return fp;
      })(),
      createdAt: old.createdAt || now, updatedAt: now
    };
    if (existingIndex >= 0) this.data.profiles[existingIndex] = result;
    else this.data.profiles.push(result);
    try { this.saveData(); }
    catch(error){
      if(existingIndex >= 0) this.data.profiles[existingIndex] = old;
      else this.data.profiles = this.data.profiles.filter(p=>p.id!==id);
      throw error;
    }
    return this.publicProfile(result);
  }
  // Create all new profiles in memory, then commit with one durable write.
  // Every new profile starts with an empty browser session and native settings.
  createProfilesBulk(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw Error('Invalid Quick Create request');
    const count = Number(options.count);
    const prefix = options.namePrefix, group = options.group ?? 'Default';
    if (!Number.isInteger(count) || count < 1 || count > 50)
      throw Error('Quick Create supports 1–50 profiles');
    if (typeof prefix !== 'string' || !prefix.trim() || prefix.trim().length > 145 ||
        /[\u0000-\u001f]/.test(prefix)) throw Error('Invalid profile name prefix');
    if (typeof group !== 'string' || !group.trim() || group.trim().length > 100 ||
        /[\u0000-\u001f]/.test(group)) throw Error('Invalid group');
    this.licensePolicy?.assertCapacity(this.data.profiles.length,count);
    const engine = options.engine || 'chromium';
    if (!['chromium','gecko'].includes(engine)) throw Error('Invalid browser engine');
    const urls = safeWebUrls(options.startUrls ?? ['https://ads.google.com/']);
    const tags = cleanTags(options.tags ?? []);
    const staged = Object.create(Store.prototype);
    staged.baseDir = this.baseDir;
    staged.data = structuredClone(this.data);
    staged.saveData = () => {};
    const created = [];
    for (let i = 1; i <= count; i++) {
      created.push(staged.saveProfile({
        name: prefix.trim() + ' ' + String(i).padStart(2,'0'),
        group: group.trim(), engine, startUrls: urls, tags,
        proxy: {type:'direct'}, fingerprint:{mode:'native'}
      }));
    }
    const previous = this.data;
    this.data = staged.data;
    try { this.saveData(); }
    catch (error) { this.data = previous; throw error; }
    return created;
  }
  // v3.6 recycle bin: do not touch session folders until permanent deletion.
  // The live-profile / automation guards are enforced by Electron IPC and Local API.
  getTrashedProfiles() {
    return (this.data.trash || []).map(item => ({
      ...this.publicProfile(item.profile),
      deletedAt: item.deletedAt,
      expiresAt: new Date(Date.parse(item.deletedAt) + 30 * 86400000).toISOString()
    }));
  }
  trashProfile(id, now = Date.now()) {
    assertId(id);
    if(!this.mutationLocks?.has(id.toLowerCase()))return this.withProfileMutation(id,()=>this.trashProfile(id,now));
    if (!Number.isFinite(now)) throw Error('Invalid deletion time');
    const existing = this.data.profiles.find(p => p.id === id);
    if (!existing) return false;
    const previous = this.data;
    this.data = {
      ...previous,
      profiles: previous.profiles.filter(p => p.id !== id),
      trash: [...(previous.trash || []),
        {profile: structuredClone(existing), deletedAt: new Date(now).toISOString()}]
    };
    try { this.saveData(); }
    catch(error) { this.data = previous; throw error; }
    return true;
  }
  applyNativeProfileBatch(ids, {group, now}) {
    const selected = new Set(ids.map(assertId));
    if (!selected.size) return;
    const previous = this.data;
    const profiles = previous.profiles.filter(profile => selected.has(profile.id));
    if (profiles.length !== selected.size) throw Error('Hồ sơ không tồn tại.');
    for (const profile of profiles) resolveNativeEngineType(profile);

    const at = new Date(now).toISOString();
    const next = group === undefined ? {
      ...previous,
      profiles: previous.profiles.filter(profile => !selected.has(profile.id)),
      trash: [...(previous.trash || []), ...profiles.map(profile => ({
        profile: structuredClone(profile), deletedAt: at
      }))]
    } : {
      ...previous,
      profiles: previous.profiles.map(profile => selected.has(profile.id) ?
        {...profile, group, updatedAt: at} : profile)
    };
    this.saveData(next);
    this.data = next;
  }
  restoreTrashedProfile(id, now = Date.now()) {
    assertId(id);
    if(!this.mutationLocks?.has(id.toLowerCase()))return this.withProfileMutation(id,()=>this.restoreTrashedProfile(id,now));
    const item = (this.data.trash || []).find(x => x.profile?.id === id);
    if (!item) throw Error('Profile was not found in trash');
    if (Number.isNaN(Date.parse(item.deletedAt)) ||
        now >= Date.parse(item.deletedAt) + 30 * 86400000)
      throw Error('Trash retention has expired after 30 days');
    if (this.data.profiles.some(p => p.id === id) ||
        (this.data.cleanupQueue || []).includes(id))
      throw Error('Cannot restore: profile ID already exists or is pending cleanup');
    const previous=this.data;
    this.data={
      ...previous,
      profiles:[...previous.profiles, structuredClone(item.profile)],
      trash:previous.trash.filter(x => x !== item)
    };
    try { this.saveData(); }
    catch(error) { this.data=previous; throw error; }
    return this.publicProfile(item.profile);
  }
  // Remove every on-disk artifact class of a permanently deleted
  // profile: the session roots, the purge-only roots (session
  // snapshots), then the companion hook. Used by every permanent
  // deletion path so none of them can drift apart again.
  removeProfileArtifacts(id) {
    assertId(id);
    if(!this.mutationLocks?.has(id.toLowerCase()))return this.withProfileMutation(id,()=>this.removeProfileArtifacts(id));
    const targets=[...PROFILE_DATA_ROOTS,...PROFILE_PURGE_ONLY_ROOTS].map(part=>path.join(this.baseDir,part,id));
    // Check all roots before deleting any, including dangling links.
    for(const target of targets)rejectSymlinks(this.baseDir,target);
    for(const target of targets){
      rejectSymlinks(this.baseDir,target);
      fs.rmSync(target,{recursive:true,force:true});
    }
    if (typeof this.onProfilePurged === 'function') this.onProfilePurged(id);
  }
  // Keep a cleanup queue in the database until profile files are deleted,
  // so a failed filesystem cleanup can be retried on the next startup.
  cleanupTrashedFolders() {
    if(!this.storeMutationActive)return this.withStoreMutation(()=>this.cleanupTrashedFolders());
    const queue=this.data.cleanupQueue || [];
    const failed=[];
    for (const id of queue) {
      try {
        if (this.data.profiles.some(p=>p.id===id) ||
            (this.data.trash || []).some(x=>x.profile?.id===id))
          throw Error('ID is still referenced by a profile');
        this.removeProfileArtifacts(id);
      } catch(error) {
        failed.push(id);
        console.warn('[ProfileTrash] cleanup deferred for',id,error.message);
      }
    }
    if (failed.length !== queue.length) {
      const old=this.data;
      this.data={...old,cleanupQueue:failed};
      try{this.saveData();}
      catch(error){this.data=old;throw error;}
    }
    return {pending:failed.length};
  }
  purgeTrashedProfile(id) {
    assertId(id);
    if(!this.mutationLocks?.has(id.toLowerCase()))return this.withProfileMutation(id,()=>this.purgeTrashedProfile(id));
    if (!(this.data.trash || []).some(x=>x.profile?.id===id)) return false;
    const old=this.data;
    this.data={
      ...old,trash:old.trash.filter(x=>x.profile?.id!==id),
      cleanupQueue:[...new Set([...(old.cleanupQueue||[]),id])]
    };
    try { this.saveData(); }
    catch(error){this.data=old;throw error;}
    this.cleanupTrashedFolders();
    return true;
  }
  purgeExpiredTrashedProfiles(now = Date.now()) {
    if (!Number.isFinite(now))throw Error('Invalid retention time');
    const old=this.data,expired=[],still=[];
    for(const item of old.trash || []){
      const expiry=Date.parse(item.deletedAt)+30*86400000;
      if(!Number.isFinite(expiry)||now>=expiry)expired.push(item.profile.id);
      else still.push(item);
    }
    if(expired.length){
      this.data={
        ...old,trash:still,
        cleanupQueue:[...new Set([...(old.cleanupQueue||[]),...expired])]
      };
      try{this.saveData();}
      catch(error){this.data=old;throw error;}
    }
    const result=this.cleanupTrashedFolders();
    return {purged:expired.length,pending:result.pending};
  }
  deleteProfile(id) {
    assertId(id);
    if(!this.mutationLocks?.has(id.toLowerCase()))return this.withProfileMutation(id,()=>this.deleteProfile(id));
    const old=this.data;
    const profiles=old.profiles.filter(p=>p.id!==id);
    if(profiles.length===old.profiles.length)return false;
    this.data={...old,profiles,cleanupQueue:[...new Set([...(old.cleanupQueue||[]),id])]};
    try{this.saveData();}
    catch(error){this.data=old;throw error;}
    try{this.cleanupTrashedFolders()}
    catch(error){console.warn('[ProfileTrash] cleanup deferred for',id,error.message)}
    return true;
  }
  getSettings() { return { ...(this.data.settings || {}) }; }
  updateSettings(settings) {
    const previous=this.data.settings;
    this.data.settings = { ...previous, ...settings };
    try{this.saveData();}
    catch(error){this.data.settings=previous;throw error;}
    return this.getSettings();
  }
}
module.exports = Store;
module.exports.cleanTags = cleanTags;
