'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {setTimeout: sleep} = require('node:timers/promises');
const {runProbe} = require('../src/native/isolationProbe');

// Synthetic driver to deterministically exercise cancellation, cleanup
// and invalid results without launching an external browser in unit tests.
function fixture(t,hooks={}) {
  const parent = fs.realpathSync(os.tmpdir());
  const tempRoot = fs.mkdtempSync(path.join(parent,'lhm-probe-'));
  t.after(() => {
    assert.equal(path.dirname(tempRoot),parent);
    assert.equal(fs.realpathSync(tempRoot),tempRoot);
    fs.rmSync(tempRoot,{recursive:true,force:true});
  });
  const signal = new AbortController();
  const data = new Map(), active = new Set(), progress = [], urls = new Set();
  let opened = 0, closed = 0;
  const firefox = {
    async launchPersistentContext(dir,options) {
      assert.equal(path.dirname(dir),tempRoot);
      assert.equal(options.headless,true);
      assert.equal(options.executablePath,process.execPath);
      assert.equal(path.dirname(options.env.TEMP),tempRoot);
      assert.equal(options.env.CAMOU_CONFIG,undefined);
      assert.equal(options.env.HTTP_PROXY,undefined);
      assert.equal(options.firefoxUserPrefs['network.proxy.http'],'127.0.0.1');
      assert(!active.has(dir));
      await hooks.launch?.(dir,signal);
      opened++;
      active.add(dir);
      let route;
      return {
        async route(pattern,handler) { route=handler; },
        async close() { active.delete(dir); closed++; await hooks.close?.(dir); },
        async newPage() {
          return {
            async goto(url) {
              assert.equal(new URL(url).hostname,'127.0.0.1');
              urls.add(url);
              const allowed = (address,method='GET') => route({
                request:()=>({url:()=>address,method:()=>method}),
                continue:()=>true, abort:()=>false
              });
              assert(allowed(url) && allowed(url+'echo'));
              assert(!allowed(url,'POST') && !allowed('https://example.invalid/'));
              assert(!allowed(url+'unrelated'));
              const response = await fetch(url+'echo',{headers:{cookie:'foreign=private'}});
              assert.equal(response.status,200);
              assert(!(await response.text()).includes('private'));
            },
            async evaluate(_fn,{mode,marker}) {
              if (mode !== 'read') data.set(dir,marker);
              const saved = data.get(dir) ?? null;
              const cookie = saved === null ? '' : 'fixture='+saved;
              const values = [cookie,cookie,saved,saved];
              if (mode === 'read' && hooks.read) return hooks.read(values,signal);
              return values;
            }
          };
        }
      };
    }
  };
  return {
    tempRoot,signal,progress,urls,data,
    run:()=>runProbe({tempRoot,executablePath:process.execPath,firefox,signal:signal.signal,
      onProgress:state=>progress.push(state)}),
    checkCleanup(expected) {
      assert.equal(opened,expected);
      assert.equal(closed,expected);
      assert.equal(active.size,0);
      assert.equal(progress.at(-1).stage,'cleanup');
      assert(!JSON.stringify(progress).includes(tempRoot));
    }
  };
}

test('two temporary contexts persist independently across restart and share one closed loopback server',async t=>{
  const f=fixture(t);
  assert.deepEqual(await f.run(),{status:'passed',completed:7,valuesChecked:56});
  assert.equal(f.urls.size,1);
  assert.equal(f.data.size,2);
  assert.equal(new Set(f.data.values()).size,2);
  assert.deepEqual(f.progress.filter(s=>s.stage==='check').map(s=>s.valuesChecked),[8,16,24,32,40,48,56]);
  assert.equal(f.progress.filter(s=>s.stage==='restart').length,1);
  f.checkCleanup(4);
  await assert.rejects(fetch([...f.urls][0]));
});

test('a mismatched read identifies the category without including the marker or folder', async t=>{
  const f=fixture(t,{read:values=>values.with(2,'private-bad-value')});
  const result=await f.run();
  assert.equal(result.status,'failed');
  assert.equal(result.failedCheck,'localStorage');
  assert.equal(result.completed,0);
  assert(!JSON.stringify(result).includes('private-bad-value'));
  assert(!JSON.stringify(result).includes(f.tempRoot));
  f.checkCleanup(2);
});

test('late opening contexts are closed even if cancellation is requested during launch',async t=>{
  const f=fixture(t,{async launch(dir,signal) {
    await sleep(path.basename(dir)==='a'?1:20);
    signal.abort();
  }});
  assert.equal((await f.run()).status,'cancelled');
  f.checkCleanup(2);
});

test('cancellation interrupts stalled storage access',async t=>{
  const f=fixture(t,{read:(_values,signal)=>{
    signal.abort();
    return new Promise(()=>{});
  }});
  assert.equal((await f.run()).status,'cancelled');
  f.checkCleanup(2);
});

test('launch errors close the other context and conceal driver output',async t=>{
  const f=fixture(t,{launch:dir=>{
    if (path.basename(dir)==='a') throw Error('private '+dir);
  }});
  const result=await f.run();
  assert.equal(result.status,'error');
  assert(!JSON.stringify(result).includes('private'));
  assert(!JSON.stringify(result).includes(f.tempRoot));
  f.checkCleanup(1);
});

test('pre-cancelled or nonempty roots do not open a browser',async t=>{
  const f=fixture(t);
  const existing=path.join(f.tempRoot,'existing');
  fs.writeFileSync(existing,'keep');
  assert.equal((await f.run()).status,'error');
  assert.equal(fs.readFileSync(existing,'utf8'),'keep');
  f.signal.abort();
  assert.equal((await f.run()).status,'cancelled');
  f.checkCleanup(0);
});

test('closing a context unsuccessfully never reports an isolation pass',async t=>{
  const f=fixture(t,{close:()=>{throw Error('private close failure')}});
  const result=await f.run();
  assert.equal(result.status,'error');
  assert(!JSON.stringify(result).includes('private'));
});
