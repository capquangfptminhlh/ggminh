'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright-core');

// The renderer sees a synthetic local IPC bridge. No real profile or Ads page is opened.
test('Native workspace checks the local Google Ads account before launch', {
  skip: process.platform !== 'win32' && 'Uses system Edge on Windows'
}, async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:620, height:520}, reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    const profiles = [
      {id:'plain', name:'Hồ sơ chung', nativeBrowser:'edge', startUrl:'https://example.com/'},
      {id:'legacy', name:'Hồ sơ cũ', nativeBrowser:'edge', startUrl:'https://ads.google.com/aw?old=1'}
    ];
    window.calls = [];
    window.profiles = profiles;
    window.lhm = {
      snapshot:() => structuredClone({profiles, engines:[{id:'edge', available:true}], active:[],
        edition:'qa', license:{state:'trial', plan:'trial'}, trash:[]}),
      saveProfile:input => profiles.push({...input, id:'client'}),
      startProfile:(...args) => window.calls.push(args)
    };
  });
  const html = pathToFileURL(path.resolve(__dirname,'../src/native/ui/index.html'));
  await page.goto(html.href);
  const open = id => page.click('[data-action="start"][data-profile-id="' + id + '"]');
  const calls = () => page.evaluate(() => window.calls);
  await open('plain');
  assert.deepEqual(await calls(), [['plain']]);
  await open('legacy');
  assert.match(await page.innerText('#profile-notice-legacy'), /Sửa/);
  assert.equal((await calls()).length, 1);
  await page.click('#newProfile');
  assert(await page.isHidden('#adsFields'));
  await page.fill('#profileName', 'Khách hàng A');
  await page.fill('#profileUrl','https://ads.google.com/aw/overview?x=1');
  assert(await page.isVisible('#adsUrlWarning'));
  await page.fill('#adsCustomerId','0123456789');
  await page.click('#saveProfile');
  assert(await page.isVisible('#profileDialog'));
  await page.click('#googleAdsPreset');
  assert.equal(await page.inputValue('#profileUrl'), 'https://ads.google.com/aw/overview');
  assert(await page.isChecked('#profileBlock'));
  await page.uncheck('#profileBlock');
  await page.fill('#adsCustomerId','123-45-67890');
  await page.click('#saveProfile');
  assert.match(await page.innerText('#profileFormFeedback'), /10 chữ số/);
  await page.fill('#adsCustomerId',' 012-345-6789 ');
  await page.click('#saveProfile');
  await page.waitForSelector('#profileDialog', {state:'hidden'});
  const saved = await page.evaluate(() => window.profiles.at(-1));
  assert.equal(saved.adsCustomerId, '0123456789');
  assert.equal(saved.startUrl, 'https://ads.google.com/aw/overview');
  assert(!saved.blockSitePermissions);
  await page.fill('#searchProfiles','0123456789');
  assert.equal(await page.locator('#profileList li').count(), 1);
  await page.click('[data-action="edit"][data-profile-id="client"]');
  assert(await page.locator('#adsCustomerId').evaluate(el => el.readOnly));
  await page.click('#cancelProfile');
  await open('client');
  assert.equal(await page.innerText('#adsLaunchCustomer'), '012-345-6789');
  assert.equal(await page.innerText('#adsLaunchName'), 'Khách hàng A');
  await page.keyboard.press('Escape');
  assert.deepEqual(await calls(), [['plain']]);
  await open('client');
  await page.click('#confirmAdsLaunch');
  await page.waitForFunction(() => window.calls.length === 2);
  assert.deepEqual(await calls(), [['plain'], ['client', '0123456789']]);
  await page.setViewportSize({width:1120, height:760});
  await open('client');
  await page.evaluate(() => { window.profiles.at(-1).name = 'Thay đổi'; });
  await page.click('#confirmAdsLaunch');
  await page.waitForFunction(() => document.querySelector('#profile-notice-client')?.textContent.includes('đã thay đổi'));
  assert.equal((await calls()).length, 2);
});
