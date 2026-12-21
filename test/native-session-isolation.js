'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {createSessionIsolation} = require('../src/native/sessionIsolation');

const success = {status:'passed',completed:7,valuesChecked:56};
const manager = {
  refreshAsync:async () => ({valid:true,available:true}),
  resolve:name => { assert.equal(name,'camoufox'); return process.execPath; }
};
async function fixture(t,execute,options={}) {
  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(),'lhm-coordinator-'));
  t.after(() => fs.rm(tempParent,{recursive:true,force:true}));
  await fs.writeFile(path.join(tempParent,'existing'),'keep');
  const check = createSessionIsolation({manager,execute,tempParent,...options});
  return {check,tempParent};
}

test('only one run, fixed input and no driver data in snapshots, cleanup before pass',async t => {
  let calls = 0;
  const {check,tempParent} = await fixture(t,async ({tempRoot,executablePath,onProgress}) => {
    calls++;
    assert.equal(executablePath,process.execPath);
    assert.equal(path.dirname(tempRoot),await fs.realpath(tempParent));
    assert.deepEqual(await fs.readdir(tempRoot),[]);
    await fs.writeFile(path.join(tempRoot,'example'),'secret');
    onProgress({stage:'check',completed:2,valuesChecked:16,reason:'secret'});
    assert.deepEqual(check.status(),{status:'running',stage:'check',completed:2,valuesChecked:16});
    return {...success,reason:'secret',cookie:'secret',tempRoot};
  });
  assert.equal(check.status().status,'idle');
  const first = check.run({tempRoot:tempParent,executablePath:'attacker.exe'});
  assert.equal(first.status,'running');
  assert.deepEqual(check.run(),first);
  first.status = 'passed';
  assert.equal(check.status().status,'running');
  const result = await check.finished();
  assert.equal(result.status,'passed');
  assert.equal(calls,1);
  assert(!JSON.stringify(result).includes('secret'));
  assert.deepEqual(await fs.readdir(tempParent),['existing']);
  assert.equal(check.busy(),false);
});

test('an unavailable, importing or unverified engine cannot start a test',async t => {
  let ran = false;
  for (const options of [{manager:null},{importing:()=>true},{manager:{...manager,running:true}},
    {manager:{...manager,refreshAsync:async () => ({valid:false,available:true})}},
    {manager:{...manager,refreshAsync:async () => { throw Error('secret'); }}}]) {
    const {check} = await fixture(t,async () => { ran = true; return success; },options);
    check.run();
    const result = await check.finished();
    assert.equal(result.status,'error');
    assert(!JSON.stringify(result).includes('secret'));
  }
  assert.equal(ran,false);
});

test('cancel during verification or after a launch waits for cleanup and allows a new run',async t => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  let calls = 0;
  const {check,tempParent} = await fixture(t,async ({signal}) => {
    if (++calls === 1) {
      started();
      await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
    }
    return success;
  });
  check.run();
  check.cancel();
  assert.equal((await check.finished()).status,'cancelled');
  assert.equal(calls,0);
  check.run();
  await ready;
  assert.equal(check.cancel().cancelling,true);
  assert.equal(check.busy(),true);
  assert.equal((await check.finished()).status,'cancelled');
  assert.deepEqual(await fs.readdir(tempParent),['existing']);
  check.run();
  assert.equal((await check.finished()).status,'passed');
});

test('rejects incomplete results, redacts failures and handles worker errors',async t => {
  for (const report of [{...success,valuesChecked:55},{...success,failedCheck:'secret'},
    {status:'failed',failedCheck:'secret'},null,{status:'failed',failedCheck:'httpCookie',reason:'secret'}]) {
    const {check,tempParent} = await fixture(t,async () => {
      if (!report) throw Error('secret');
      return report;
    });
    check.run();
    const result = await check.finished();
    assert.equal(result.status,report?.failedCheck === 'httpCookie' ? 'failed' : 'error');
    assert(!JSON.stringify(result).includes('secret'));
    assert.deepEqual(await fs.readdir(tempParent),['existing']);
  }
});

test('replacing the scratch directory prevents deletion and overrides pass',async t => {
  let replacement;
  const {check} = await fixture(t,async ({tempRoot}) => {
    await fs.rename(tempRoot,tempRoot+'-old');
    await fs.mkdir(tempRoot);
    replacement = path.join(tempRoot,'unrelated');
    await fs.writeFile(replacement,'keep');
    return success;
  });
  check.run();
  const result = await check.finished();
  assert.equal(result.status,'error');
  assert.equal(result.cleanupFailed,true);
  assert.equal(await fs.readFile(replacement,'utf8'),'keep');
});

test('cancellation cannot hide a browser shutdown failure',async t => {
  const {check} = await fixture(t,async () => {
    check.cancel();
    return {status:'error',cleanupFailed:true,reason:'secret'};
  });
  check.run();
  const result = await check.finished();
  assert.equal(result.status,'error');
  assert.equal(result.cleanupFailed,true);
  assert(!result.reason.includes('secret'));
});
