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
