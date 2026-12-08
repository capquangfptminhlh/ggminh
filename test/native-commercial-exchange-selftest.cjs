'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {createEdition} = require('../tools/build-native-windows');
const {readLedger} = require('../src/licensing/customerLedger');
const {verifyLicense} = require('../src/licensing/manager');

const context = {
  repository: 'example/native-candidate',
  tag: 'v1.2.3-commercial',
  releaseId: '842',
  runId: '123456789',
  runAttempt: '2',
};
const day = 86400000;
const passphrase = 'synthetic-test-passphrase-only';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lhm-acceptance-exchange-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const keys = crypto.generateKeyPairSync('ed25519');
  const issuerPrivate = path.join(directory, 'issuer.pem');
  const editionPath = path.join(directory, 'edition.json');
  const publicPem = keys.publicKey.export({format: 'pem', type: 'spki'});
  const fingerprint = crypto.createHash('sha256').update(keys.publicKey.export({
    format: 'der',
    type: 'spki',
  })).digest('hex');
  const edition = createEdition('commercial', publicPem, fingerprint);
  fs.writeFileSync(editionPath, JSON.stringify(edition));
  fs.writeFileSync(issuerPrivate, keys.privateKey.export({
    format: 'pem',
    type: 'pkcs8',
    cipher: 'aes-256-cbc',
    passphrase,
  }));
  return {
    directory,
    editionPath,
    issuerPrivate,
    ledger: path.join(directory, 'synthetic-ledger.json'),
    responsePath: path.join(directory, 'sealed.json'),
    requestPath: path.join(directory, 'request.json'),
    publicKey: keys.publicKey,
  };
}

function runOperator(files, coordinates = context) {
  const script = path.join(__dirname, '..', 'tools', 'answer-native-acceptance.cjs');
  return spawnSync(process.execPath, [
    script,
    '--request', files.requestPath,
    '--edition', files.editionPath,
    '--ledger', files.ledger,
    '--issuer-private', files.issuerPrivate,
    '--response', files.responsePath,
    '--run-id', coordinates.runId,
    '--run-attempt', coordinates.runAttempt,
  ], {
    encoding: 'utf8',
    input: passphrase + '\r\n',
    env: {
      ...process.env,
      GITHUB_REPOSITORY: coordinates.repository,
      LHM_ACCEPTANCE_TAG: coordinates.tag,
      LHM_ACCEPTANCE_RELEASE_ID: coordinates.releaseId,
    },
  });
}

test('answers one challenge with three sealed licenses for the exact synthetic installation', (t) => {
  const {createRequest, openSealedResponse} = require('./native-commercial-exchange.cjs');
  const files = fixture(t);
  const installationId = crypto.randomUUID();
  const challenge = createRequest(installationId, context);
  const requestText = JSON.stringify(challenge.request);
  fs.writeFileSync(files.requestPath, requestText);

  const result = runOperator(files);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const sealedText = fs.readFileSync(files.responsePath, 'utf8');
  const terms = openSealedResponse(JSON.parse(sealedText), challenge);
  assert.deepEqual(Object.keys(terms).sort(), ['expired', 'initial', 'renewal']);
  const [initial, renewal, expired] = [
    verifyLicense(terms.initial, files.publicKey),
    verifyLicense(terms.renewal, files.publicKey),
    verifyLicense(terms.expired, files.publicKey),
  ];
  for (const claims of [initial, renewal, expired]) {
    assert.equal(claims.installationId, installationId);
    assert.equal(claims.plan, 'starter');
    assert.equal(claims.enforcementMode, 'strict');
    assert.equal(claims.maxProfiles, 20);
    assert.deepEqual(claims.features, ['profiles']);
  }
  assert.equal(Date.parse(initial.expiresAt) - Date.parse(initial.issuedAt), 30 * day);
  assert.equal(Date.parse(renewal.expiresAt) - Date.parse(initial.expiresAt), 30 * day);
  assert(Date.parse(expired.expiresAt) < Date.now());

  const ledger = readLedger(files.ledger);
  assert.equal(ledger.customers.length, 1);
  assert.equal(ledger.licenses.length, 3);
  assert.equal(ledger.licenses.find((row) => row.licenseId === renewal.licenseId).renewalOf,
    initial.licenseId);
  for (const bytes of [requestText, sealedText, result.stdout, result.stderr,
    fs.readFileSync(files.ledger, 'utf8')]) {
    assert(!bytes.includes(passphrase));
    assert(!bytes.includes('PRIVATE KEY'));
    assert(!bytes.includes('lhmlic1.'));
  }

  const replacement = createRequest(crypto.randomUUID(), context);
  fs.writeFileSync(files.requestPath, JSON.stringify(replacement.request));
  const replayPath = path.join(files.directory, 'replay-sealed.json');
  const replay = runOperator({...files, responsePath: replayPath});
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /already answered/i);
  assert(!fs.existsSync(replayPath));
  assert.deepEqual(readLedger(files.ledger), ledger);
});

test('rejects run mismatches, malformed requests, forged ciphertext, and a different runner key', (t) => {
  const {createRequest, openSealedResponse, sealLicenses} = require('./native-commercial-exchange.cjs');
  const files = fixture(t);
  const installationId = crypto.randomUUID();
  const challenge = createRequest(installationId, context);
  fs.writeFileSync(files.requestPath, JSON.stringify(challenge.request));
  const mismatched = runOperator(files, {...context, runAttempt: '3'});
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /run|challenge/i);
  assert(!fs.existsSync(files.ledger));

  fs.writeFileSync(files.requestPath, JSON.stringify({...challenge.request, unexpected: true}));
  const malformed = runOperator(files);
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /fields|request/i);
  assert(!fs.existsSync(files.ledger));

  assert.throws(() => createRequest('not-a-uuid', context), /installation/i);
  const sealed = sealLicenses(challenge.request, {
    initial: 'lhmlic1.fixture.token',
    renewal: 'lhmlic1.fixture.renewal',
  });
  const alternate = createRequest(installationId, context);
  assert.throws(() => openSealedResponse(sealed, alternate), /challenge/i);
  assert.throws(() => openSealedResponse(sealed, {...challenge, privateKey: alternate.privateKey}),
    /authenticate/i);
  const ciphertext = Buffer.from(sealed.ciphertext, 'base64url');
  ciphertext[0] ^= 1;
  assert.throws(() => openSealedResponse({...sealed, ciphertext: ciphertext.toString('base64url')},
    challenge), /authenticate/i);
});

test('rejects a mismatched operator signing key before modifying the synthetic ledger', (t) => {
  const {createRequest} = require('./native-commercial-exchange.cjs');
  const files = fixture(t);
  const wrong = fixture(t);
  fs.writeFileSync(files.requestPath, JSON.stringify(
    createRequest(crypto.randomUUID(), context).request));
  const result = runOperator({...files, issuerPrivate: wrong.issuerPrivate});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /issuer|signature/i);
  assert(!fs.existsSync(files.ledger));
  assert(!fs.existsSync(files.responsePath));
});
