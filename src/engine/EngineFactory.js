'use strict';
// A profile's selected engine is explicit and immutable while running.
// Existing store records without engine_type keep their old provider setting.
const ChromiumAdapter=require('./adapters/ChromiumAdapter');
const FirefoxAdapter=require('./adapters/FirefoxAdapter');
const SUPPORTED=Object.freeze(['chromium','firefox','camoufox']);
const NATIVE_BROWSERS=Object.freeze({
 chrome:Object.freeze({engine:'chromium',engineType:'chromium',executable:'chrome.exe',name:'Google Chrome'}),
 edge:Object.freeze({engine:'chromium',engineType:'chromium',executable:'msedge.exe',name:'Microsoft Edge'}),
 firefox:Object.freeze({engine:'gecko',engineType:'firefox',executable:'firefox.exe',name:'Mozilla Firefox'}),
 camoufox:Object.freeze({engine:'gecko',engineType:'camoufox',executable:'camoufox.exe',name:'Camoufox'})
});
function nativeBrowserSpec(browser){
 if(typeof browser!=='string'||!Object.hasOwn(NATIVE_BROWSERS,browser))
  throw Error('Select a supported browser.');
 return NATIVE_BROWSERS[browser];
}
function resolveNativeEngineType(profile){
 const spec=nativeBrowserSpec(profile?.nativeBrowser);
 if(profile.engine!==spec.engine||profile.engine_type!==spec.engineType)
  throw Error('Profile browser and engine do not match.');
 return spec.engineType;
}
function resolveEngineType(profile,settings={}){
 if(!profile||typeof profile!=='object'||Array.isArray(profile))
  throw Error('Invalid browser profile');
 if(profile.engine_type!==undefined&&profile.engine_type!==null){
  if(!SUPPORTED.includes(profile.engine_type))
   throw Error('Unsupported profile engine_type');
  if(profile.engine!==undefined &&
     profile.engine!==(profile.engine_type==='chromium'?'chromium':'gecko'))
   throw Error('Profile engine_type conflicts with browser family');
  return profile.engine_type;
 }
 if(profile.engine==='gecko')
  return settings.geckoProvider==='camoufox'?'camoufox':'firefox';
 if(profile.engine===undefined||profile.engine==='chromium')return 'chromium';
 throw Error('Unsupported legacy browser family');
}
class EngineFactory{
 constructor(launcher,{nativeOnly=false}={}){
  if(!launcher||typeof launcher._launchInstalled!=='function')
   throw Error('EngineFactory needs a BrowserLauncher');
  this.nativeOnly=nativeOnly===true;
  this.adapters={
   chromium:new ChromiumAdapter(launcher),
   firefox:new FirefoxAdapter(launcher)
  };
  if(this.nativeOnly){
   this.adapters.camoufox=this.adapters.firefox;
  }else{
   const CamoufoxAdapter=require('./adapters/CamoufoxAdapter');
   this.adapters.camoufox=new CamoufoxAdapter(launcher);
  }
 }
 select(profile,settings={}){
  const type=this.nativeOnly?resolveNativeEngineType(profile):resolveEngineType(profile,settings);
  return {engineType:type,adapter:this.adapters[type]};
 }
 async launchProfile(profile,{customUrl}={}){
  const {engineType,adapter}=this.select(profile,
   this.adapters.chromium.launcher.store.getSettings());
  if(engineType==='camoufox'&&!this.nativeOnly){
   if(profile.blockSitePermissions===true)
    throw Error('Camoufox chưa hỗ trợ chặn mặc định quyền website. Chọn Chromium hoặc Firefox để mở với tùy chọn này.');
   const launcher=this.adapters.camoufox.launcher;
   const approvedProxyTypes=launcher.camoufoxPlaywrightController?.enabled===true
     ?launcher.camoufoxPlaywrightController.labApproved===true?['http','socks5']:[]
     :launcher.camoufoxAdapter?.approvedProxyTypes?.()||[];
   const NetworkSafetyCheck=require('./NetworkSafetyCheck');
   const report=NetworkSafetyCheck.evaluate(profile,{
    approvedProxyTypes,store:launcher.store,proxyVault:launcher.proxyVault
   });
   if(!report.safeToLaunch){
    const error=new Error('NETWORK_BLOCKED: '+report.reason);
    error.code='NETWORK_BLOCKED';
    throw error;
   }
  }
  const result=await adapter.launch(profile,{customUrl});
  if(result.engineType&&result.engineType!==engineType)
   throw Error('Engine provider response mismatch');
  return {...result,engineType};
 }
}
module.exports={EngineFactory,resolveEngineType,resolveNativeEngineType,nativeBrowserSpec,SUPPORTED};
