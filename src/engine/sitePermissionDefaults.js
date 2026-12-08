'use strict';

const {writeManagedUserJsBlock} = require('./geckoProxy');

const CHROMIUM_PERMISSIONS = ['geolocation', 'media_stream_camera', 'media_stream_mic'];
const GECKO_PERMISSIONS = ['geo', 'camera', 'microphone'];
const GECKO_BEGIN = '// LHM_MANAGED_SITE_PERMISSION_DEFAULTS_BEGIN';
const GECKO_END = '// LHM_MANAGED_SITE_PERMISSION_DEFAULTS_END';

function dictionary(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function setChromiumSitePermissionDefaults(prefs, block) {
  if (block === undefined) return false;
  const profile = dictionary(prefs.profile);
  const defaults = dictionary(profile.default_content_setting_values);
  const setting = block ? 2 : 3; // Chromium BLOCK or ASK.
  const location = dictionary(defaults.geolocation_with_options);
  if (CHROMIUM_PERMISSIONS.every(name => defaults[name] === setting) &&
      location.approximate === setting && location.precise === setting) return false;
  for (const name of CHROMIUM_PERMISSIONS) defaults[name] = setting;
  // Keep the defaults consistent after Chromium migrates to per-accuracy location settings.
  defaults.geolocation_with_options = {...location, approximate:setting, precise:setting};
  profile.default_content_setting_values = defaults;
  prefs.profile = profile;
  return true;
}

function applyGeckoSitePermissionDefaults(profileDir, block) {
  if (block === undefined) return;
  // Firefox persists user.js preferences. Explicitly restore ASK on opt-out.
  const setting = block ? 2 : 0;
  const body = GECKO_PERMISSIONS.map(name => `user_pref("permissions.default.${name}", ${setting});`).join('\n');
  writeManagedUserJsBlock(profileDir, GECKO_BEGIN, GECKO_END, body, 'site permission defaults');
}

module.exports = {setChromiumSitePermissionDefaults, applyGeckoSitePermissionDefaults};
