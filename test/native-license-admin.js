'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createEdition} = require('../tools/build-native-windows');
const {commands: legacyCommands} = require('../tools/license-admin');
const {commands} = require('../tools/native-license-admin');
const {readLedger} = require('../src/licensing/customerLedger');
const {verifyLicense} = require('../src/licensing/manager');

const root = fs.mkdtempSync(path.join(os.tmpdir(),'lhm-native-license-admin-'));
const env = {LHM_ISSUER_PASSPHRASE:'synthetic-issuer-test-passphrase'};
let now = Date.parse('2026-12-08T09:00:00Z');
const options = {env, now:() => now};
const day = 86400000;

function fixture(relative, mode, keys = crypto.generateKeyPairSync('ed25519')) {
  const directory = path.join(root,relative);
  fs.mkdirSync(directory);
  const publicPem = keys.publicKey.export({format:'pem',type:'spki'});
  const fingerprint = crypto.createHash('sha256')
    .update(keys.publicKey.export({format:'der',type:'spki'})).digest('hex');
  const edition = createEdition(mode,publicPem,fingerprint);
  const file = path.join(directory,'edition.json');
  const privateFile = path.join(directory,'issuer.pem');
  fs.writeFileSync(file,JSON.stringify(edition));
  fs.writeFileSync(privateFile,keys.privateKey.export({format:'pem',type:'pkcs8',cipher:'aes-256-cbc',
    passphrase:env.LHM_ISSUER_PASSPHRASE}),{mode:0o600});
  return {edition,file,privateFile,keys};
}

try {
  const qa = fixture('qa','qa');
  const commercial = fixture('commercial','commercial',qa.keys);
  const otherIssuer = fixture('other','qa');
  const ledger = path.join(root,'native-qa-ledger.json');
  const installationId = crypto.randomUUID();

  assert.throws(() => commands(['edition.json','report',ledger],options), /absolute/i);
  assert.throws(() => commands([qa.file,'revoke',ledger],options), /Commands/);
  fs.writeFileSync(qa.file,JSON.stringify({...qa.edition,productId:commercial.edition.productId}));
  assert.throws(() => commands([qa.file,'report',ledger],options), /metadata/i);
  fs.writeFileSync(qa.file,JSON.stringify({...qa.edition,licenseIssuerSpkiSha256:'f'.repeat(64)}));
  assert.throws(() => commands([qa.file,'report',ledger],options), /fingerprint mismatch/i);
  fs.writeFileSync(qa.file,JSON.stringify(qa.edition));

  assert.throws(() => commands([qa.file,'add',ledger,'Fixture','bad-installation-id'],options), /invalid/i);
  const customer = commands([qa.file,'add',ledger,'Fixture',installationId],options);
  const args = ['issue',ledger,customer.id,'starter','--days','30','20'];
  assert.throws(() => commands([qa.file,...args,otherIssuer.privateFile],options), /signature/i);
  assert.equal(readLedger(ledger).licenses.length,0);
  assert.throws(() => commands([commercial.file,...args,qa.privateFile],options), /edition|role/i);
  assert.throws(() => commands([otherIssuer.file,...args,qa.privateFile],options), /issuer|fingerprint/i);
  assert.throws(() => commands([qa.file,...args,qa.privateFile,'owner-sweep'],options), /strict/i);
  assert.throws(() => commands([qa.file,'issue',ledger,customer.id,'pro','1','20',qa.privateFile],options), /starter/i);

  const initial = commands([qa.file,...args,qa.privateFile],options);
  const issued = verifyLicense(initial.token,qa.keys.publicKey);
  assert.equal(issued.installationId,installationId);
  assert.equal(issued.plan,'starter');
  assert.equal(issued.enforcementMode,'strict');
  assert.deepEqual(issued.features,['profiles']);
  assert.equal(Date.parse(issued.expiresAt)-now,30*day);

  const legacy = path.join(root,'legacy-ledger.json');
  legacyCommands(['add',legacy,'Old fixture',crypto.randomUUID()],options);
  assert.throws(() => commands([qa.file,'report',legacy],options), /binding|unbound/i);

  const legacyPlan = legacyCommands(['issue',ledger,customer.id,'pro','1','20',qa.privateFile,'strict'],
    {...options,publicKey:qa.keys.publicKey,authorityEnabled:false});
  assert.throws(() => commands([qa.file,'renew',ledger,legacyPlan.record.licenseId,'1',qa.privateFile],options),
    /starter.*strict/i);
  const legacyMode = legacyCommands(['issue',ledger,customer.id,'starter','1','20',qa.privateFile,'owner-sweep'],
    {...options,publicKey:qa.keys.publicKey,authorityEnabled:true});
  assert.throws(() => commands([qa.file,'renew',ledger,legacyMode.record.licenseId,'1',qa.privateFile],options),
    /starter.*strict/i);

  now += 25*day;
  assert(commands([qa.file,'due',ledger,'14'],options).some(row => row.licenseId===issued.licenseId));
  const renewal = commands([qa.file,'renew',ledger,issued.licenseId,'--days','15',qa.privateFile],options);
  const renewed = verifyLicense(renewal.token,qa.keys.publicKey);
  assert.equal(renewed.installationId,installationId);
  assert.equal(renewed.plan,'starter');
  assert.equal(renewed.enforcementMode,'strict');
  assert.equal(renewed.maxProfiles,issued.maxProfiles);
  assert.equal(Date.parse(renewed.expiresAt)-Date.parse(issued.expiresAt),15*day);
  assert.equal(renewal.record.renewalOf,issued.licenseId);
  assert.equal(commands([qa.file,'report',ledger],options).issued,4);
  const ledgerContents = fs.readFileSync(ledger,'utf8');
  assert(!ledgerContents.includes(initial.token));
  assert(!ledgerContents.includes(renewal.token));
  console.log('Native license admin: edition, issuer, strict Starter issue and renewal verified');
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
