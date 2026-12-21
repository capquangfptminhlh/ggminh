'use strict';
// Node 22+, playwright-core 1.62.0. node check-session.cjs [verified camoufox.exe] [profile count 2..6]
// Only randomly generated local test profiles are opened. No site data or file paths enter the JSON report.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {createHash, randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {setTimeout: sleep} = require('node:timers/promises');
const rootDir = fs.realpathSync(__dirname);
const binary = path.resolve(process.argv[2] || path.join(rootDir,'../engine/runtime/camoufox.exe'));
const count = Number(process.argv[3] || 2);
const pinned = 'c4a8adb899ecd80ffe4b1e55ebd9f4d54fd200dea4065965b02561beaf11e50e';
let stage = 'preflight';
const report = {
  test:'Synthetic same-origin storage separation in headless Camoufox 156.0.1',
  scope:'Engine only, one loopback HTTP origin, temporary persistent profiles, graceful restart.',
  profiles:count, executableSHA256:pinned, driver:'playwright-core.firefox',
  checks:['document.cookie','HTTP cookie','localStorage','IndexedDB'], completed:[],
  limitations:['Does not run the installed application','No Google Ads accounts or external traffic tests','No fingerprint or network isolation assessment']
};
const requireThat = (ok, description) => { if (!ok) throw Error(description); };
const deadline = async promise => {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject) => {
      timer=setTimeout(()=>reject(Error('Operation timed out')),30000);
    })]);
  } finally { clearTimeout(timer); }
};

async function storage({mode, marker}) {
  const db = await new Promise((resolve,reject) => {
    const open = indexedDB.open('test-store',1);
    open.onupgradeneeded = () => open.result.createObjectStore('values');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    if (mode==='set') {
      document.cookie='fixture='+marker+'; Path=/; Max-Age=3600; SameSite=Strict';
      localStorage.setItem('fixture',marker);
    }
    if (mode==='clear') {
      document.cookie='fixture=; Path=/; Max-Age=0; SameSite=Strict';
      localStorage.removeItem('fixture');
    }
    const idbValue = await new Promise((resolve,reject)=>{
      const transaction=db.transaction('values',mode==='read'?'readonly':'readwrite');
      const store=transaction.objectStore('values');
      if(mode==='set') store.put(marker,'fixture');
      if(mode==='clear') store.delete('fixture');
      const request=store.get('fixture');
      transaction.oncomplete=()=>resolve(request.result ?? null);
      transaction.onabort=()=>reject(transaction.error);
    });
    const echo = await fetch('/echo',{cache:'no-store',credentials:'same-origin'});
    if (!echo.ok) throw Error('Echo request failed');
    return [document.cookie,await echo.text(),localStorage.getItem('fixture'),idbValue];
  } finally { db.close(); }
}

async function main() {
  requireThat(Number.isInteger(count) && count>=2 && count<=6,'Expected 2–6 profiles');
  requireThat(fs.lstatSync(binary).isFile() &&
    createHash('sha256').update(fs.readFileSync(binary)).digest('hex')===pinned,'Wrong executable');
  const lookup = {paths:[rootDir,process.cwd(),path.join(rootDir,'../native')]};
  const {firefox}=require(require.resolve('playwright-core',lookup));
  report.driverVersion=require(require.resolve('playwright-core/package.json',lookup)).version;
  const temp=fs.mkdtempSync(path.join(rootDir,'fixture-'));
  const dirs=Array.from({length:count},(_,i)=>path.join(temp,'context-'+i));
  const values=dirs.map(()=>null);
  const contexts=new Map();
  const server=http.createServer((req,res)=>{
    if(req.headers.host!=='127.0.0.1:'+server.address().port || req.method!=='GET'){
      res.writeHead(403).end();return;
    }
    res.setHeader('Cache-Control','no-store');
    if(req.url==='/echo'){res.setHeader('Content-Type','text/plain');res.end(req.headers.cookie || '');return;}
    if(req.url!=='/'){res.writeHead(404).end();return;}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'");
    res.end('<!doctype html><title>Session QA</title>');
  });
  const closeAll = async () => {
    const closed=await Promise.allSettled([...contexts.values()].map(context=>deadline(context.close())));
    requireThat(closed.every(r=>r.status==='fulfilled'),'Graceful close failed');
    contexts.clear();
  };
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    async function openAll() {
      const results=await Promise.allSettled(dirs.map(async(dir,i)=>{
        const context=await firefox.launchPersistentContext(dir,{
          executablePath:binary,headless:true,timeout:45000,
          firefoxUserPrefs:{'network.captive-portal-service.enabled':false,'network.connectivity-service.enabled':false,
            'network.dns.disablePrefetch':true,'network.prefetch-next':false,'network.proxy.type':1,
            'network.proxy.no_proxies_on':'127.0.0.1, localhost','network.proxy.http':'127.0.0.1',
            'network.proxy.http_port':1,'network.proxy.ssl':'127.0.0.1','network.proxy.ssl_port':1}
        });
        contexts.set(i,context);
        await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
        const page=await context.newPage();
        await page.goto(origin+'/',{timeout:20000});
        return page;
      }));
      const error=results.find(r=>r.status==='rejected');
      if(error) throw error.reason;
      return results.map(r=>r.value);
    }
    let pages;
    const change=async(i,mode)=>{
      values[i]=mode==='set'?randomUUID():null;
      await deadline(pages[i].evaluate(storage,{mode,marker:values[i]}));
    };
    async function check(name) {
      stage=name;
      const reads=await Promise.all(pages.map(p=>deadline(p.evaluate(storage,{mode:'read'}))));
      for(let i=0;i<count;i++){
        const marker=values[i], cookie=marker===null?'':'fixture='+marker;
        const expected=[cookie,cookie,marker,marker];
        for(let key=0;key<4;key++){
          if(reads[i][key]!==expected[key]) {
            report.failedCheck={profile:i+1,storage:report.checks[key]};
            throw Error('Storage mismatch');
          }
        }
      }
      report.completed.push(name);console.error('PASS',name);
    }
    stage='concurrent launch';pages=await openAll();
    await check('empty profiles');
    stage='write first profile';await change(0,'set');
    await check('only the first profile has data');
    stage='parallel writes';await Promise.all(pages.map((_,i)=>change(i,'set')));
    await check('parallel distinct writes on identical keys');
    stage='remove first profile data';await change(0,'clear');
    await check('deleting from first profile preserves others');
    stage='restore first marker';await change(0,'set');
    await check('distinct markers before close');
    stage='graceful close';await closeAll();
    await sleep(250);
    stage='concurrent reopen';pages=await openAll();
    await check('each profile retained only its own markers after restart');
    stage='rotate last marker';await change(count-1,'set');
    await check('updating last profile after restart preserves others');
    stage='final close';
  } finally {
    server.closeAllConnections();server.close();
    await closeAll();
    requireThat(path.dirname(fs.realpathSync(temp))===rootDir && fs.realpathSync(temp)===temp &&
      path.basename(temp).startsWith('fixture-'),'Unexpected fixture path');
    fs.rmSync(temp,{recursive:true,maxRetries:5,retryDelay:250});
  }
  report.result='PASS';report.valuesChecked=report.completed.length*count*report.checks.length;
}
main().catch(error=>{
  report.result='FAIL';report.failedAt=stage;
  console.error('Failed at',stage,String(error.message).split('\n')[0]);process.exitCode=1;
}).finally(()=>console.log(JSON.stringify(report,null,2)));
