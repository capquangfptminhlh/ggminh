#!/usr/bin/env node
'use strict';

// Seller-side only. Send only the resulting sealed response to the GitHub draft.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual, parseArgs} = require('node:util');
const {createEdition} = require('./build-native-windows');
const {issuerKey} = require('./license-admin');
const {commands} = require('./native-license-admin');
const {readLedger} = require('../src/licensing/customerLedger');
const {readRequest, sealLicenses} = require('../test/native-commercial-exchange.cjs');

const DAY = 86400000;
const SYNTHETIC_NAME = /^Synthetic Windows acceptance [1-9][0-9]{0,15}\/[1-9][0-9]{0,15}$/;
const PATH_FLAGS = ['request', 'edition', 'ledger', 'issuer-private', 'response'];
const ALL_FLAGS = [...PATH_FLAGS, 'run-id', 'run-attempt', 'repo', 'tag', 'release-id'];

function readPassphrase() {
  if (process.stdin.isTTY) throw Error('Supply the local issuer passphrase on standard input');
  const bytes = Buffer.alloc(4097);
  try {
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(0, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > 4096) throw Error('Invalid issuer passphrase input');
    const passphrase = bytes.subarray(0, length).toString('utf8').replace(/\r?\n$/, '');
    if (passphrase.length < 12 || /[\u0000\r\n]/.test(passphrase)) {
      throw Error('Invalid issuer passphrase input');
    }
    return passphrase;
  } finally {
    bytes.fill(0);
  }
}

function verifyCommercialIssuer(editionPath, privatePath, env) {
  const stat = fs.lstatSync(editionPath);
  if (path.basename(editionPath) !== 'edition.json' || !stat.isFile() || stat.size > 4096) {
    throw Error('Supply the commercial installer build’s edition.json');
  }
  let metadata;
  try {
    metadata = JSON.parse(fs.readFileSync(editionPath, 'utf8'));
  } catch {
    throw Error('Invalid commercial installer edition manifest');
  }
  const edition = createEdition('commercial', metadata?.licenseIssuerPublicKeyPem,
    metadata?.licenseIssuerSpkiSha256);
  if (!isDeepStrictEqual(metadata, edition)) {
    throw Error('Expected the exact commercial installer edition manifest');
  }
  const key = issuerKey(privatePath, env);
  if (crypto.createPublicKey(key).export({format: 'pem', type: 'spki'}) !== edition.licenseIssuerPublicKeyPem) {
    throw Error('Private issuer key does not match the commercial installer edition');
  }
}

function writeSealedResponse(file, response) {
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(response) + '\n', {flag: 'wx', mode: 0o600});
    fs.linkSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

function assertNewResponse(file) {
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw Error('A response file already exists');
}

function readSyntheticLedger(file) {
  let ledger;
  try {
    ledger = readLedger(file);
  } catch {
    throw Error('Unable to read the dedicated synthetic acceptance ledger');
  }
  if (ledger.customers.some((customer) => !SYNTHETIC_NAME.test(customer.name))) {
    throw Error('Use a dedicated synthetic acceptance ledger');
  }
  return ledger;
}

function answer(files, request, env) {
  verifyCommercialIssuer(files.edition, files['issuer-private'], env);
  fs.accessSync(path.dirname(files.response), fs.constants.W_OK);
  assertNewResponse(files.response);
  fs.mkdirSync(path.dirname(files.ledger), {recursive: true});
  const lockPath = files.ledger + '.acceptance.lock';
  const lock = fs.openSync(lockPath, 'wx', 0o600);
  try {
    const name = 'Synthetic Windows acceptance ' + request.runId + '/' + request.runAttempt;
    const ledger = readSyntheticLedger(files.ledger);
    if (ledger.customers.some((customer) => customer.name === name ||
      customer.installationId.toLowerCase() === request.installationId)) {
      throw Error('This acceptance run or installation was already answered');
    }
    const issuedAt = Date.now();
    const now = () => issuedAt;
    const issuer = files['issuer-private'];
    const customer = commands([files.edition, 'add', files.ledger, name, request.installationId], {env, now});
    const issue = [files.edition, 'issue', files.ledger, customer.id, 'starter', '--days'];
    const initial = commands([...issue, '30', '20', issuer, 'strict'], {env, now});
    const renewal = commands([files.edition, 'renew', files.ledger, initial.record.licenseId,
      '--days', '30', issuer], {env, now});
    const expired = commands([...issue, '1', '20', issuer, 'strict'], {env, now: () => issuedAt - 2 * DAY});
    const sealed = sealLicenses(request, {initial: initial.token, renewal: renewal.token, expired: expired.token});
    writeSealedResponse(files.response, sealed);
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

function main() {
  const {values} = parseArgs({
    options: Object.fromEntries(ALL_FLAGS.map((flag) => [flag, {type: 'string'}])),
  });
  if ([...PATH_FLAGS, 'run-id', 'run-attempt'].some((flag) => !values[flag])) {
    throw Error('Supply --request, --edition, --ledger, --issuer-private, --response, --run-id and --run-attempt');
  }
  const repository = values.repo || process.env.GITHUB_REPOSITORY;
  const tag = values.tag || process.env.LHM_ACCEPTANCE_TAG;
  const releaseId = values['release-id'] || process.env.LHM_ACCEPTANCE_RELEASE_ID || undefined;
  if (!repository || !tag) {
    throw Error('Supply the expected GitHub repository and draft tag with --repo and --tag');
  }
  const files = Object.fromEntries(PATH_FLAGS.map((flag) => [flag, path.resolve(values[flag])]));
  if (new Set(Object.values(files)).size !== PATH_FLAGS.length) {
    throw Error('Acceptance file paths must be distinct');
  }
  const request = readRequest(files.request, {repository, tag, releaseId,
    runId: values['run-id'], runAttempt: values['run-attempt']});
  answer(files, request, {LHM_ISSUER_PASSPHRASE: readPassphrase()});
  console.log('Sealed synthetic acceptance response written.');
}

try {
  main();
} catch (error) {
  console.error('Native acceptance response:', error.message);
  process.exitCode = 1;
}
