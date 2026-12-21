'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {setTimeout: sleep} = require('node:timers/promises');

const checks = ['domCookie','httpCookie','localStorage','indexedDB'];

// Keep site data within two short-lived, disposable profiles. Expose only
// counts and the affected storage category to the application.
function freshProfile(root, suffix) {
  const profile = path.join(root, suffix);
  const home = path.join(root, 'home-' + suffix);
  fs.mkdirSync(profile, {mode:0o700});
  fs.mkdirSync(home, {mode:0o700});
  const osKeys = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES(?:\(X86\))?|NUMBER_OF_PROCESSORS|OS)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => osKeys.test(k)));
  Object.assign(env, {TEMP:home,TMP:home,TMPDIR:home,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home});
  return {profile,env};
}

function fixtureServer(base) {
  return http.createServer((request,response) => {
    if (request.method !== 'GET' || request.headers.host !== '127.0.0.1:' + request.socket.localPort)
      return response.writeHead(403).end();
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; frame-ancestors 'none'");
    if (request.url === base) {
      response.setHeader('Content-Type','text/html; charset=utf-8');
      return response.end('<!doctype html><title>Local session check</title>');
    }
    if (request.url === base + 'echo') {
      const cookie = request.headers.cookie || '';
      response.setHeader('Content-Type','text/plain');
      // Do not reflect arbitrary cookie headers from other local clients.
      return response.end(!cookie || /^fixture=[0-9a-f-]{36}$/.test(cookie) ? cookie : 'unexpected');
    }
    response.writeHead(404).end();
  });
}

// Executed inside the blank local page. Do not close over Node values.
async function storage({mode,marker}) {
  const db = await new Promise((resolve,reject) => {
    const open = indexedDB.open('test-store',1);
    open.onupgradeneeded = () => open.result.createObjectStore('values');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    if (mode === 'set') {
      document.cookie = 'fixture=' + marker + '; Path=/; Max-Age=3600; SameSite=Strict';
      localStorage.setItem('fixture',marker);
    } else if (mode === 'clear') {
      document.cookie = 'fixture=; Path=/; Max-Age=0; SameSite=Strict';
      localStorage.removeItem('fixture');
    }
    const value = await new Promise((resolve,reject) => {
      const tx = db.transaction('values',mode === 'read' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('values');
      if (mode === 'set') store.put(marker,'fixture');
      if (mode === 'clear') store.delete('fixture');
      const result = store.get('fixture');
      tx.oncomplete = () => resolve(result.result ?? null);
      tx.onabort = () => reject(tx.error);
    });
    const echo = await fetch('./echo',{cache:'no-store',credentials:'same-origin'});
    if (!echo.ok) throw Error('Local check failed');
    return [document.cookie,await echo.text(),localStorage.getItem('fixture'),value];
  } finally { db.close(); }
}

async function bounded(work,signal,ms = 25000) {
  signal?.throwIfAborted();
  let timer, abort;
  const limit = new Promise((_,reject) => {
    abort = () => reject(Error('Interrupted'));
    signal?.addEventListener('abort',abort,{once:true});
    timer = setTimeout(abort,ms);
  });
  try { return await Promise.race([limit,work()]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}

// The caller verifies the complete engine, supplies a fresh empty directory
// and removes it only after the browser contexts have been closed.
async function runProbe({executablePath,tempRoot,firefox,signal,onProgress}) {
  const timeout = AbortSignal.timeout(150000);
  const stop = signal ? AbortSignal.any([signal,timeout]) : timeout;
  const result = {status:'error',completed:0,valuesChecked:0};
  const contexts = new Set();
  const base = '/' + randomUUID() + '/';
  const server = fixtureServer(base);
  function progress(stage) {
    const {completed,valuesChecked} = result;
    try { onProgress?.({stage,completed,valuesChecked}); } catch { /* UI may have closed. */ }
  }
  async function closeAll() {
    const closed = await Promise.allSettled([...contexts].map(async context => {
      // Give Playwright its 30-second graceful shutdown and process cleanup window.
      await bounded(() => context.close(),undefined,40000);
      contexts.delete(context);
    }));
    if (closed.some(item => item.status === 'rejected')) throw Error('Close failed');
  }
  try {
    stop.throwIfAborted();
    if (!path.isAbsolute(executablePath) || !fs.lstatSync(executablePath).isFile() ||
        !path.isAbsolute(tempRoot) || !fs.lstatSync(tempRoot).isDirectory() ||
        path.relative(tempRoot,fs.realpathSync(tempRoot)) || fs.readdirSync(tempRoot).length)
      throw Error('Invalid check directory');
    const profiles = ['a','b'].map(suffix => freshProfile(tempRoot,suffix));
    progress('start');
    server.listen(0,'127.0.0.1');
    await once(server,'listening',{signal:stop});
    const port = server.address().port;
    const url = 'http://127.0.0.1:' + port + base;
    async function openAll() {
      // Launch has its own Playwright deadline. Keep ownership of both
      // launches until settled, even if cancelled before one returns.
      const opened = await Promise.allSettled(profiles.map(async ({profile,env}) => {
        stop.throwIfAborted();
        const context = await firefox.launchPersistentContext(profile,{
          executablePath,env,headless:true,timeout:40000,serviceWorkers:'block',
          firefoxUserPrefs:{
            'network.captive-portal-service.enabled':false,'network.connectivity-service.enabled':false,
            'network.dns.disablePrefetch':true,'network.prefetch-next':false,
            // Non-loopback requests are sent only to the local rejecting fixture.
            'network.proxy.type':1,'network.proxy.no_proxies_on':'127.0.0.1, localhost',
            'network.proxy.http':'127.0.0.1','network.proxy.http_port':port,
            'network.proxy.ssl':'127.0.0.1','network.proxy.ssl_port':port
          }
        });
        contexts.add(context);
        return bounded(async () => {
          await context.route('**/*',route => {
            const request = route.request();
            return request.method() === 'GET' && [url,url+'echo'].includes(request.url())
              ? route.continue() : route.abort();
          });
          const page = await context.newPage();
          await page.goto(url,{timeout:20000});
          return page;
        },stop);
      }));
      if (opened.some(item => item.status === 'rejected')) throw Error('Launch failed');
      return opened.map(item => item.value);
    }
    let pages = await openAll();
    const values = [null,null];
    async function change(i,mode) {
      values[i] = mode === 'set' ? randomUUID() : null;
      await bounded(() => pages[i].evaluate(storage,{mode,marker:values[i]}),stop);
    }
    async function check() {
      const reads = await bounded(() => Promise.all(pages.map(p => p.evaluate(storage,{mode:'read'}))),stop);
      for (const [i,actual] of reads.entries()) {
        if (!Array.isArray(actual) || actual.length !== checks.length) throw Error('Invalid read');
        const marker = values[i], cookie = marker === null ? '' : 'fixture=' + marker;
        const expected = [cookie,cookie,marker,marker];
        for (let k=0;k<checks.length;k++) {
          if (actual[k] !== expected[k]) {
            result.failedCheck = checks[k];
            throw Error('Storage mismatch');
          }
        }
      }
      result.completed++;
      result.valuesChecked += reads.length * checks.length;
      progress('check');
      stop.throwIfAborted();
    }
    await check();
    await change(0,'set');
    await check();
    await Promise.all([change(0,'set'),change(1,'set')]);
    await check();
    await change(0,'clear');
    await check();
    await change(0,'set');
    await check();
    progress('restart');
    await closeAll();
    await sleep(250,undefined,{signal:stop});
    pages = await openAll();
    await check();
    await change(1,'set');
    await check();
    result.status = 'passed';
  } catch {
    if (result.failedCheck) {
      result.status = 'failed';
      result.reason = 'Dữ liệu đọc lại không khớp với giá trị thử của hồ sơ.';
    } else if (signal?.aborted) result.status = 'cancelled';
    else result.reason = 'Kiểm tra chưa hoàn tất. Hãy kiểm tra Camoufox và thử lại.';
  } finally {
    progress('cleanup');
    if (server.listening) {
      server.close();
      server.closeAllConnections();
    }
    try { await closeAll(); }
    catch {
      result.status = 'error';
      result.cleanupFailed = true;
      result.reason = 'Không đóng được hết các phiên thử. Hãy kiểm tra lại trước khi chạy tiếp.';
    }
  }
  return result;
}

module.exports = {runProbe};
