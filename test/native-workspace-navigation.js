'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright-core');

const workspace = pathToFileURL(path.resolve(__dirname,'../src/native/ui/index.html'));
const sections = ['profileHeading','activityHeading','engineHeading','proxyHeading','licenseHeading'];

function mockWorkspace() {
  const browsers = ['edge','chrome','firefox','camoufox'];
  const long = 'ĐốiTác'.repeat(21);
  const profiles = Array.from({length:16}, (_,i) => ({
    id:'profile-'+i,
    name:i === 0 ? long : 'Cửa hàng '+i,
    group:i === 0 ? long.slice(0,90) : i % 2 ? 'Đà Nẵng' : 'Hà Nội',
    notes:i === 0 ? long.repeat(3) : '',
    startUrl:'https://example.invalid/'+long,
    nativeBrowser:browsers[i % browsers.length]
  }));
  const view = {
    profiles, active:[{profileId:'profile-1'},{profileId:'profile-2'}],
    engines:browsers.map(id => ({id,available:id !== 'camoufox'})),
    edition:'commercial',
    license:{state:'licensed',plan:'starter',maxProfiles:25,installationId:'00000000-0000-0000-0000-000000000000'},
    trash:[{...profiles[0],id:'deleted',name:'Đã xóa '+long}],
    activity:profiles.map(profile => ({action:'profile-created',profileName:profile.name,at:'2026-11-21T12:00:00Z'}))
  };
  window.lhm = {snapshot:() => structuredClone(view)};
}

test('Native navigation keeps one panel visible, preserves filters and resets empty results', {
  skip:process.platform !== 'win32' && 'Uses system Edge on Windows'
}, async t => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.route(/^https?:/,route => route.abort());
  await page.addInitScript(mockWorkspace);

  const rows = page.locator('#profileList > .profile-row');
  const filter = status => page.locator('[data-profile-filter="'+status+'"]');
  const link = id => page.locator('.rail-nav a[href="#'+id+'"]');
  async function fits(label) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 1,label + ' overflows by ' + overflow + 'px');
  }
  async function checkSection(id) {
    await page.locator('#'+id).waitFor({state:'visible'});
    for (const other of sections) {
      assert.equal(await page.isVisible('#'+other),other === id,'Visible heading when navigating to '+id+' · '+other);
    }
    const current = page.locator('.rail-nav a[aria-current]:not([aria-current="false"])');
    assert.equal(await current.count(),1);
    assert.equal(await current.getAttribute('href'),'#'+id);
    await fits(id);
  }

  for (const viewport of [{width:1240,height:800},{width:620,height:520}]) {
    await page.setViewportSize(viewport);
    await page.goto(workspace.href);
    await page.waitForSelector('#newProfile:enabled');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await checkSection('profileHeading');
    assert.equal(await rows.count(),16);
    await filter('active').click();
    assert.equal(await rows.count(),2);
    await page.selectOption('#groupFilter',{label:'Đà Nẵng'});
    await page.selectOption('#browserFilter','chrome');
    await page.keyboard.press('Control+k');
    assert.equal(await page.evaluate(() => document.activeElement.id),'searchProfiles');
    await page.keyboard.type('cua hang');
    assert.equal(await rows.count(),1);
    assert.equal(await rows.locator('.profile-name').innerText(),'Cửa hàng 1');

    for (const id of sections.slice(1)) {
      await link(id).click();
      await checkSection(id);
    }
    await page.keyboard.press('Control+k');
    await checkSection('profileHeading');
    assert.equal(await page.evaluate(() => document.activeElement.id),'searchProfiles');
    assert.equal(await page.inputValue('#searchProfiles'),'cua hang');
    assert.equal(await rows.count(),1);
    await page.fill('#searchProfiles','khong-co-ket-qua');
    assert.equal(await rows.count(),0);
    assert(await page.isHidden('#firstAds'));
    await page.click('#resetFilters');
    assert.equal(await filter('all').getAttribute('aria-pressed'),'true');
    for (const field of ['searchProfiles','browserFilter','groupFilter']) {
      assert.equal(await page.inputValue('#'+field),'');
    }
    assert.equal(await rows.count(),16);
    await page.click('#viewTrash');
    await page.waitForSelector('#trashDetails[open] [data-action="restore"]');
    await page.waitForSelector('#viewTrash[aria-expanded="true"]');
    await fits('Trash');
    await page.click('#viewTrash');
    await page.waitForSelector('#viewTrash[aria-expanded="false"]');
    await page.click('#newProfile');
    await page.waitForSelector('#profileDialog[open]');
    await fits('New profile');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#profileDialog',{state:'hidden'});
  }
  // A fresh workspace offers the Ads preset, unlike a filtered list with no matches.
  await page.evaluate(() => {
    const view = window.lhm.snapshot();
    window.lhm.snapshot = () => ({...view,profiles:[],active:[],activity:[],trash:[]});
  });
  await page.click('#firstAds');
  assert(await page.isVisible('#adsFields'));
  assert.equal(await page.inputValue('#profileUrl'),'https://ads.google.com/aw/overview');
  assert(await page.isChecked('#profileBlock'));
  assert.equal(await page.evaluate(() => document.activeElement.id),'profileName');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors,[]);
});
