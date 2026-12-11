const path = require('path');

function safeWebUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid start URL');
  const url = new URL(value);
  if (url.username || url.password) throw new Error('Start URL must not contain credentials');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Start URL must be http(s)');
  return url.toString();
}

function safeWebUrls(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 5)
    throw new Error('Startup URLs must contain 1–5 addresses');
  const urls = values.map(safeWebUrl);
  if (new Set(urls).size !== urls.length) throw new Error('Duplicate startup URLs');
  return urls;
}
function createLaunchArgs({ engine, profileDir, url, urls, fingerprint = {}, proxy = {}, extensionDir = null, extensionDirs = [], port = null, platform = process.platform, nativeOnly = false }) {
  if (!path.isAbsolute(profileDir)) throw new Error('Profile directory must be absolute');
  const startUrls = safeWebUrls(urls === undefined ? [url] : urls);
  if (nativeOnly) {
    if (port !== null) throw Error('Native browser profiles do not support CDP.');
    if (extensionDir || extensionDirs.length) throw Error('Native browser profiles do not accept launch extensions.');
    if (engine === 'chromium') return [
      '--user-data-dir=' + profileDir, '--no-first-run', '--no-default-browser-check',
      '--disable-sync', '--no-proxy-server', ...startUrls
    ];
    // A reopened Camoufox profile could leave a blank window with -new-window.
    if (engine === 'camoufox') return [
      '-no-remote', '-wait-for-browser', '-profile', profileDir,
      ...startUrls.flatMap(address => ['-url', address])
    ];
  }
  if (engine === 'gecko') {
    if (port) throw new Error('Gecko does not support Chromium CDP endpoints');
    // On Windows firefox.exe is a launcher process that starts the real browser
    // and exits at once (measured: exit code 0 within 3 s while the window stays
    // open), so the app lost track of the profile and Stop could not close it.
    // --wait-for-browser keeps the spawned process alive until the browser exits.
    return ['--no-remote', '--profile', profileDir,
      ...(platform === 'win32' ? ['--wait-for-browser'] : []),
      '--new-window', startUrls[0],
      ...startUrls.slice(1).flatMap(item => ['--new-tab', item])];
  }
  if (engine !== 'chromium') throw new Error('Unsupported browser engine');
  const size = fingerprint.screen || {};
  const args = [
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync', // Avoid accidentally syncing Chrome browser data between managed profiles.
    '--disable-background-networking',
    '--disable-domain-reliability',
    '--no-pings',
    '--disable-blink-features=AutomationControlled',
    '--window-size=' + (size.width || 1280) + ',' + (size.height || 800)
  ];
  const extensions=[...(extensionDir?[extensionDir]:[]),...extensionDirs];
  if(extensions.length>9||new Set(extensions).size!==extensions.length ||
     extensions.some(dir=>typeof dir!=='string'||!path.isAbsolute(dir)||dir.includes(',')))
    throw Error('Invalid Chromium extension directory list');
  if(extensions.length)args.push('--load-extension='+extensions.join(','));
  if (port !== null) {
    args.push('--remote-debugging-address=127.0.0.1');
    args.push('--remote-debugging-port=' + port);
  }
  if (fingerprint.mode !== 'native' && fingerprint.userAgent) args.push('--user-agent=' + fingerprint.userAgent);
  if (fingerprint.languages?.[0]) args.push('--lang=' + fingerprint.languages[0]);
  if (proxy.host || proxy.port) {
    // Fail closed for HTTP/3 UDP egress and non-proxied WebRTC UDP in
    // proxied Chromium. Does NOT implement SOCKS5 UDP ASSOCIATE or prove
    // the absence of every OS/browser UDP pathway.
    args.push('--disable-quic');
    args.push('--dns-prefetch-disable');
    args.push('--proxy-bypass-list=<-loopback>');
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    if (!proxy.host || !/^[A-Za-z0-9_.:-]+$/.test(proxy.host)) throw new Error('Invalid proxy hostname');
    const proxyPort = Number(proxy.port);
    if (!Number.isInteger(proxyPort) || proxyPort <= 0 || proxyPort > 65535) throw new Error('Invalid proxy port');
    if (!['http', 'socks5'].includes(proxy.type)) throw new Error('Unsupported proxy protocol');
    args.push('--proxy-server=' + proxy.type + '://' + proxy.host + ':' + proxyPort);
  }
  args.push(...startUrls);
  return args;
}

module.exports = { createLaunchArgs, safeWebUrl, safeWebUrls };
