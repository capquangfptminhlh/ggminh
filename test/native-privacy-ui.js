'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright-core');

test('Native isolation UI handles missing engine, cancellation, failures and verified completion', {
  skip: process.platform !== 'win32' && 'Uses system Edge on Windows'
}, async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:620,height:520}, reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    window.calls = [];
    window.result = {status:'idle'};
    let available = false;
    window.lhm = {
      snapshot:() => ({
        profiles:[], engines:[{id:'camoufox', available}], active:[], edition:'qa',
        license:{state:'trial',plan:'trial'}, trash:[]
      }),
      importCamoufox:() => { available = true; return {installed:true,version:'test'}; },
      isolationStatus:() => ({...window.result}),
      runIsolation:(...args) => {
        window.calls.push(['run', ...args]);
        return window.result = {status:'running', stage:'verify', completed:0, valuesChecked:0};
      },
      cancelIsolation:(...args) => {
        window.calls.push(['cancel', ...args]);
        return window.result = {...window.result, cancelling:true};
      }
    };
  });
  const url = pathToFileURL(path.resolve(__dirname,'../src/native/ui/index.html'));
  await page.goto(url.href);
  const openEngines = () => page.click('.rail-nav a[href="#engineHeading"]');
  await openEngines();
  await page.waitForSelector('#runIsolation');
  assert(await page.isHidden('#profileHeading'));
  const status = value => page.waitForFunction(expected =>
    document.querySelector('#isolationResult').dataset.status === expected, value);
  const setResult = state => page.evaluate(value => { window.result = value; }, state);
  const run = page.locator('#runIsolation');
  const cancel = page.locator('#cancelIsolation');
  const message = () => page.innerText('#isolationMessage');
  const summary = () => page.innerText('#isolationSummary');
  await status('idle');
  assert(await run.isDisabled());
  assert.match(await message(), /Nhập gói/);
  await page.click('#importCamoufox');
  await run.click();
  await status('running');
  assert(await run.isDisabled());
  assert(await cancel.isEnabled());
  assert.match(await message(), /xác minh/);
  await page.click('.rail-nav a[href="#profileHeading"]');
  await page.waitForSelector('#profileHeading');
  assert(await run.isHidden());
  await setResult({status:'running',stage:'restart',completed:5,valuesChecked:40});
  await openEngines();
  await cancel.waitFor();
  await page.waitForFunction(() => document.querySelector('#isolationProgress').value === 5);
  assert.match(await summary(),/40\/56/);
  assert.match(await message(),/mở lại/);
  await cancel.click();
  assert(await cancel.isDisabled());
  assert.match(await message(),/Đang hủy/);
  await setResult({status:'cancelled',completed:5,valuesChecked:40});
  await status('cancelled');
  assert(await cancel.isHidden());
  assert(await run.isEnabled());
  assert.deepEqual(await page.evaluate(() => window.calls),[['run'],['cancel']]);
  await run.click();
  await status('running');
  await setResult({status:'failed',failedCheck:'httpCookie',completed:2,valuesChecked:17});
  await status('failed');
  assert.match(await message(),/cookie HTTP/);
  assert(await page.locator('.isolation-panel').evaluate(el => el.scrollWidth <= el.clientWidth));
  await run.click();
  await status('running');
  await setResult({status:'passed',completed:6,valuesChecked:48});
  await status('error');
  assert.match(await message(),/Thiếu/);
  await run.click();
  await status('running');
  await setResult({status:'error',reason:'Không thể hoàn tất.'});
  await status('error');
  assert.equal(await message(),'Không thể hoàn tất.');
  await page.setViewportSize({width:1120,height:760});
  await run.click();
  await status('running');
  await setResult({status:'passed',completed:7,valuesChecked:56,finishedAt:new Date().toISOString()});
  await status('passed');
  assert.match(await summary(),/7\/7 bước · 56\/56/);
  assert(await run.isEnabled());
  assert(await cancel.isHidden());
  assert.deepEqual(errors,[]);
});
