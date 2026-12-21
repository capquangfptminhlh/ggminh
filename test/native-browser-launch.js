'use strict';
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Store = require('../src/db/store');
const BrowserLauncher = require('../src/engine/browserLauncher');
const {createLaunchArgs} = require('../src/engine/launchArgs');

async function run() {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'lhm-native-launch-'));
  try {
    const store = new Store(root);
    const control = {name:'Native fixture', startUrl:'http://127.0.0.1:42345/'};
    const edge = store.saveProfile({...control, nativeBrowser:'edge', blockSitePermissions:true});
    assert.equal(new Store(root).getProfile(edge.id).nativeBrowser, 'edge');
    assert.equal(store.saveProfile({id:edge.id, name:'Renamed'}).nativeBrowser, 'edge');
    assert.throws(() => store.saveProfile({id:edge.id, name:'Renamed', nativeBrowser:'chrome'}), /browser/i);
    assert.throws(() => store.saveProfile({...control, nativeBrowser:'camoufox'}), /browser/i);
    assert.throws(() => store.saveProfile({...control, nativeBrowser:'firefox', engine:'chromium'}), /browser|engine/i);
    const firefox = store.saveProfile({...control, nativeBrowser:'firefox', blockSitePermissions:true});
    assert.equal(firefox.engine, 'gecko');
    assert.equal(firefox.engine_type, 'firefox');

    const calls = [];
    const launcher = new BrowserLauncher(store, {
      nativeOnly:true,
      extensionManager:{getEnabledPaths(){ throw Error('Native launch consulted legacy extensions'); }},
      spawnProcess(file, args, options) {
        const proc = new EventEmitter();
        proc.pid = 12345;
        proc.exitCode = null;
        calls.push({file, args, options});
        queueMicrotask(() => proc.emit('spawn'));
        return proc;
      },
      stopProcess(proc) { proc.exitCode = 0; proc.emit('exit',0); return true; },
      completionVerifier: () => true
    });
    const customChrome = path.join(root,'chrome.exe');
    const customFirefox = path.join(root,'firefox.exe');
    fs.writeFileSync(customChrome,'not an installed browser');
    fs.writeFileSync(customFirefox,'not an installed browser');
    store.updateSettings({chromePath:customChrome,geckoPath:customFirefox});
    assert.throws(() => launcher.findNativeBrowserBinary('other'), /browser/i);
    for (const [browser, name, override] of [
      ['chrome','chrome.exe',customChrome],
      ['edge','msedge.exe',null],
      ['firefox','firefox.exe',customFirefox]
    ]) {
      let detected;
      try { detected = launcher.findNativeBrowserBinary(browser); }
      catch (error) { assert.match(error.message,/Cannot find|Microsoft Store/); }
      if (detected) {
        assert.equal(path.basename(detected).toLowerCase(),name);
        assert.notEqual(detected,override);
      }
    }
    launcher.findAvailablePort = () => { throw Error('Native launch allocated CDP'); };
    const binaries = {chrome:'chrome.exe', edge:'msedge.exe', firefox:'firefox.exe'};
    launcher.findNativeBrowserBinary = browser => path.join(root, binaries[browser]);
    const edgeLaunch = await launcher.start(edge.id);
    assert.equal(edgeLaunch.nativeBrowser, 'edge');
    assert.equal(edgeLaunch.port, null);
    const edgeFolder = path.join(root,'profiles',edge.id);
    assert.deepEqual(calls[0].args, [
      '--edge-skip-compat-layer-relaunch', '--disable-features=msEdgeStartupBoost',
      '--user-data-dir=' + edgeFolder, '--no-first-run', '--no-default-browser-check',
      '--disable-sync', '--no-proxy-server', control.startUrl
    ]);
    assert.equal(calls[0].options.env, undefined);
    const prefs = JSON.parse(fs.readFileSync(path.join(edgeFolder,'Default','Preferences'),'utf8'));
    assert.equal(prefs.profile.default_content_setting_values.media_stream_camera,2);
    assert.equal(launcher.stop(edge.id).success, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(launcher.isBusy(edge.id), false);

    const firefoxLaunch = await launcher.start(firefox.id);
    assert.equal(firefoxLaunch.nativeBrowser, 'firefox');
    const geckoFolder = path.join(root,'gecko-profiles',firefox.id);
    assert(calls[1].args.includes(geckoFolder));
    const userJs = fs.readFileSync(path.join(geckoFolder,'user.js'),'utf8');
    assert(!userJs.includes('LHM_MANAGED_IDENTITY'));
    assert(userJs.includes('user_pref("network.proxy.type", 0)'));
    assert(userJs.includes('user_pref("permissions.default.geo", 2)'));
    assert(!userJs.includes('network.predictor.enabled'));
    assert.equal(launcher.stop(firefox.id).success, true);

    const chrome = store.saveProfile({...control,nativeBrowser:'chrome'});
    assert.equal((await launcher.start(chrome.id)).nativeBrowser, 'chrome');
    assert.equal(calls[2].file, customChrome);
    assert(!calls[2].args.some(arg => arg.includes('msEdge')));
    assert.equal(launcher.stop(chrome.id).success, true);

    const legacy = store.saveProfile({...control, engine:'chromium'});
    await assert.rejects(launcher.start(legacy.id), /browser/i);
    fs.mkdirSync(path.join(root,'profiles',legacy.id),{recursive:true});
    assert.throws(() => store.saveProfile({...control,id:legacy.id,nativeBrowser:'chrome'}), /existing browser data/i);
    const inconsistent = store.saveProfile({...control,nativeBrowser:'chrome',fingerprint:{mode:'custom'}});
    await assert.rejects(launcher.start(inconsistent.id), /native|gốc/i);
    const proxied = store.saveProfile({...control,nativeBrowser:'chrome',proxy:{type:'http',host:'127.0.0.1',port:1234}});
    await assert.rejects(launcher.start(proxied.id), /direct|proxy/i);
    assert.equal(calls.length,3);
    assert.throws(() => createLaunchArgs({engine:'chromium', profileDir:root, url:control.startUrl,
      nativeOnly:true, port:9222}), /CDP/i);
    assert(!createLaunchArgs({engine:'chromium', profileDir:root, url:control.startUrl,
      nativeOnly:true}).some(value => value.includes('AutomationControlled')));

    const camoufoxStore = new Store(root,{nativeCamoufox:true});
    const camoufox = camoufoxStore.saveProfile({...control,nativeBrowser:'camoufox',blockSitePermissions:true});
    const camoufoxBinary = path.join(root,'camoufox.exe');
    fs.writeFileSync(camoufoxBinary,'verified fixture');
    let verified = false;
    const camoufoxLauncher = new BrowserLauncher(camoufoxStore,{
      nativeOnly:true,
      nativeCamoufox:{
        resolve(engine) {
          assert.equal(engine,'camoufox');
          if (!verified) throw Error('Camoufox chưa được kiểm tra');
          return camoufoxBinary;
        }
      },
      spawnProcess:launcher.spawnProcess,
      stopProcess:launcher.stopProcess,
      completionVerifier:() => true
    });
    await assert.rejects(camoufoxLauncher.start(camoufox.id),/kiểm tra/);
    assert.equal(calls.length,3);
    verified = true;
    const launchEnvKeys = ['CAMOU_CONFIG','CAMOU_CONFIG_1','CAMOU_PREFS_1','PW_PIPE_READ','PW_PIPE_WRITE'];
    const oldEnvironment = new Map(launchEnvKeys.map(key=>[key,process.env[key]]));
    let camoufoxLaunch;
    try {
      for (const key of launchEnvKeys) process.env[key] = 'fixture';
      camoufoxLaunch = await camoufoxLauncher.start(camoufox.id);
    } finally {
      for (const [key,value] of oldEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.equal(camoufoxLaunch.nativeBrowser,'camoufox');
    assert.equal(camoufoxLaunch.engineType,'camoufox');
    assert.equal(camoufoxLaunch.port,null);
    assert.equal(camoufoxLauncher.listActive()[0].provider,'camoufox');
    const camoufoxFolder = path.join(root,'camoufox-profiles',camoufox.id);
    assert.equal(calls[3].file,camoufoxBinary);
    assert.deepEqual(calls[3].args,
      ['-no-remote','-wait-for-browser','-profile',camoufoxFolder,'-url',new URL(control.startUrl).href]);
    for (const key of launchEnvKeys) assert.equal(calls[3].options.env[key],undefined);
    const camoufoxPrefs = fs.readFileSync(path.join(camoufoxFolder,'user.js'),'utf8');
    assert.match(camoufoxPrefs,/user_pref\("network.proxy.type", 0\)/);
    assert.match(camoufoxPrefs,/user_pref\("permissions.default.geo", 2\)/);
    assert.match(camoufoxPrefs,/user_pref\("gfx\.webrender\.software", true\)/);
    assert.match(camoufoxPrefs,/user_pref\("layers\.gpu-process\.enabled", false\)/);
    assert(!camoufoxPrefs.includes('LHM_MANAGED_IDENTITY'));
    assert.equal(camoufoxLauncher.stop(camoufox.id).success,true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(camoufoxLauncher.isBusy(camoufox.id),false);
    assert(!fs.existsSync(path.join(root,'gecko-profiles',camoufox.id)));

    const update = proxy => camoufoxStore.saveProfile({...control,id:camoufox.id,nativeBrowser:'camoufox',proxy});
    for (const type of ['http','socks5']) {
      const proxy = {type,host:'127.0.0.1',port:8888};
      update(proxy);
      const count = calls.length;
      camoufoxLauncher.proxyProbe = async () => false;
      await assert.rejects(camoufoxLauncher.start(camoufox.id),/proxy/);
      assert.equal(calls.length,count);
      camoufoxLauncher.proxyProbe = async endpoint => {assert.deepEqual(endpoint,proxy);return true};
      await camoufoxLauncher.start(camoufox.id);
      const prefs = fs.readFileSync(path.join(camoufoxFolder,'user.js'),'utf8');
      assert(prefs.includes('user_pref("network.proxy.type", 1)'));
      assert(prefs.includes('user_pref("network.proxy.'+(type==='http'?'http':'socks')+'_port", 8888)'));
      camoufoxLauncher.stop(camoufox.id);
      await new Promise(resolve => setImmediate(resolve));
    }
    update({type:'direct'});
    await camoufoxLauncher.start(camoufox.id);
    assert(!fs.readFileSync(path.join(camoufoxFolder,'user.js'),'utf8').includes('8888'));
    camoufoxLauncher.stop(camoufox.id);
    await new Promise(resolve => setImmediate(resolve));
    assert(!require.cache[require.resolve('../src/engine/extensionGenerator')]);
    assert(!require.cache[require.resolve('../src/engine/adapters/CamoufoxAdapter')]);
    assert(!require.cache[require.resolve('../src/engine/NetworkSafetyCheck')]);
    console.log('Native browser selection, launch isolation, permission defaults and stop: PASS');
  } finally {
    assert.equal(path.dirname(fs.realpathSync(root)),temp);
    fs.rmSync(root,{recursive:true,force:true});
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
