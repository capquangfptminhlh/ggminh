'use strict';

const {spawnSync} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const REQUEST_SCHEMA = 'lhm.native-acceptance.request.v1';
const RESPONSE_SCHEMA = 'lhm.native-acceptance.sealed.v1';
const MAX_REQUEST_BYTES = 2048;
const MAX_RESPONSE_BYTES = 12288;
const COORDINATE_FIELDS = ['repository', 'tag', 'releaseId', 'runId', 'runAttempt'];
const REQUEST_FIELDS = ['schema', ...COORDINATE_FIELDS, 'installationId', 'challenge', 'publicKey'];
const RESPONSE_FIELDS = ['schema', 'requestHash', 'encryptedKey', 'iv', 'tag', 'ciphertext'];
const TOKEN_KEYS = ['initial', 'renewal', 'expired'];
const RUN_NUMBER = /^[1-9][0-9]{0,15}$/;

function exactFields(value, fields) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field)));
}

function matches(value, pattern) {
  return typeof value === 'string' && value === value.trim() && pattern.test(value);
}

function validateCoordinates(value) {
  if (!matches(value?.repository, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/) ||
      !matches(value.tag, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) ||
      !matches(value.releaseId, RUN_NUMBER) ||
      !matches(value.runId, RUN_NUMBER) || !matches(value.runAttempt, RUN_NUMBER)) {
    throw Error('Invalid GitHub draft release or run coordinates');
  }
  return Object.fromEntries(COORDINATE_FIELDS.map((field) => [field, value[field]]));
}

function validateInstallation(installationId) {
  if (!matches(installationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)) {
    throw Error('Expected a random installation UUID for the synthetic run');
  }
}

function decode(value, minBytes, maxBytes = minBytes) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3) ||
      !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw Error('Invalid acceptance exchange encoding');
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length < minBytes || bytes.length > maxBytes || bytes.toString('base64url') !== value) {
    throw Error('Invalid acceptance exchange encoding');
  }
  return bytes;
}

function validateRequest(request, expected = {}) {
  if (!exactFields(request, REQUEST_FIELDS) || request.schema !== REQUEST_SCHEMA) {
    throw Error('Invalid acceptance request fields');
  }
  validateCoordinates(request);
  validateInstallation(request.installationId);
  for (const field of COORDINATE_FIELDS) {
    if (expected[field] !== undefined && request[field] !== expected[field]) {
      throw Error('Acceptance challenge does not match the expected draft release or run');
    }
  }
  decode(request.challenge, 32);
  const publicDer = decode(request.publicKey, 294);
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({key: publicDer, format: 'der', type: 'spki'});
  } catch {
    throw Error('Invalid acceptance request public key');
  }
  if (publicKey.asymmetricKeyType !== 'rsa' ||
      publicKey.asymmetricKeyDetails.modulusLength !== 2048 ||
      publicKey.asymmetricKeyDetails.publicExponent !== 65537n ||
      !publicKey.export({format: 'der', type: 'spki'}).equals(publicDer)) {
    throw Error('Invalid acceptance request public key');
  }
  return publicKey;
}

function parseBoundedJson(bytes, maxBytes) {
  if (bytes.length < 2 || bytes.length > maxBytes) {
    throw Error('Acceptance exchange JSON exceeds its size limit');
  }
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Error('Invalid acceptance exchange JSON');
  }
}

function readRequest(file, expected) {
  if (!fs.lstatSync(file).isFile()) throw Error('Expected a regular acceptance request file');
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
    const request = parseBoundedJson(bytes.subarray(0, count), MAX_REQUEST_BYTES);
    validateRequest(request, expected);
    return request;
  } finally {
    fs.closeSync(fd);
  }
}

function createRequest(installationId, coordinates) {
  const context = validateCoordinates(coordinates);
  validateInstallation(installationId);
  const {publicKey, privateKey} = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicExponent: 65537,
  });
  return {
    request: {
      schema: REQUEST_SCHEMA,
      ...context,
      installationId,
      challenge: crypto.randomBytes(32).toString('base64url'),
      publicKey: publicKey.export({format: 'der', type: 'spki'}).toString('base64url'),
    },
    privateKey,
  };
}

function requestDigest(request) {
  return crypto.createHash('sha256').update(JSON.stringify(
    REQUEST_FIELDS.map((field) => request[field]))).digest();
}

function validateLicenses(licenses) {
  const keys = licenses && Object.hasOwn(licenses, 'expired') ? TOKEN_KEYS : TOKEN_KEYS.slice(0, 2);
  if (!exactFields(licenses, keys) || keys.some((key) =>
    typeof licenses[key] !== 'string' || licenses[key].length > 2048 ||
    !matches(licenses[key], /^lhmlic1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/))) {
    throw Error('Invalid acceptance license payload');
  }
}

function sealLicenses(request, licenses) {
  const publicKey = validateRequest(request);
  validateLicenses(licenses);
  const requestHash = requestDigest(request);
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const plaintext = Buffer.from(JSON.stringify(licenses));
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv, {authTagLength: 16});
    cipher.setAAD(requestHash);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const encryptedKey = crypto.publicEncrypt({
      key: publicKey,
      oaepHash: 'sha256',
      oaepLabel: requestHash,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    }, aesKey);
    return {
      schema: RESPONSE_SCHEMA,
      requestHash: requestHash.toString('base64url'),
      encryptedKey: encryptedKey.toString('base64url'),
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };
  } finally {
    plaintext.fill(0);
    aesKey.fill(0);
  }
}

function openSealedResponse(response, {request, privateKey}) {
  if (!exactFields(response, RESPONSE_FIELDS) || response.schema !== RESPONSE_SCHEMA) {
    throw Error('Invalid sealed acceptance response fields');
  }
  const requestHash = requestDigest(request);
  if (!requestHash.equals(decode(response.requestHash, 32))) {
    throw Error('Sealed response does not match this acceptance challenge');
  }
  const encryptedKey = decode(response.encryptedKey, 256);
  const iv = decode(response.iv, 12);
  const tag = decode(response.tag, 16);
  const ciphertext = decode(response.ciphertext, 2, 8192);
  let aesKey;
  let plaintext;
  try {
    aesKey = crypto.privateDecrypt({
      key: privateKey,
      oaepHash: 'sha256',
      oaepLabel: requestHash,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    }, encryptedKey);
    if (aesKey.length !== 32) throw Error('Invalid symmetric key');
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv, {authTagLength: 16});
    decipher.setAAD(requestHash);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw Error('Could not authenticate the sealed acceptance response');
  } finally {
    aesKey?.fill(0);
  }

  try {
    const licenses = parseBoundedJson(plaintext, 8192);
    validateLicenses(licenses);
    return licenses;
  } finally {
    plaintext.fill(0);
  }
}

function ghRelease(args, maxBuffer = 1024 * 1024) {
  const env = {...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1'};
  delete env.GH_DEBUG;
  delete env.DEBUG;
  const result = spawnSync('gh', ['release', ...args], {
    env,
    maxBuffer,
    timeout: 30000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw Error('Authenticated GitHub release ' + args[0] + ' failed');
  }
  return result.stdout;
}

function viewDraft({repository, tag, releaseId}) {
  const draft = parseBoundedJson(ghRelease(['view', tag, '--repo', repository, '--json',
    'databaseId,isDraft,tagName,assets']), 1024 * 1024);
  if (draft?.isDraft !== true || draft.tagName !== tag ||
      !Number.isSafeInteger(draft.databaseId) || draft.databaseId <= 0 ||
      (releaseId !== undefined && String(draft.databaseId) !== releaseId) || !Array.isArray(draft.assets)) {
    throw Error('Expected the exact GitHub draft release');
  }
  return draft;
}

async function requestLicenses(installationId) {
  validateInstallation(installationId);
  const coordinates = {
    repository: process.env.GITHUB_REPOSITORY,
    tag: process.env.LHM_ACCEPTANCE_TAG,
    releaseId: process.env.LHM_ACCEPTANCE_RELEASE_ID || undefined,
    runId: process.env.GITHUB_RUN_ID,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
  };
  validateCoordinates({...coordinates, releaseId: coordinates.releaseId ?? '1'});
  const draft = viewDraft(coordinates);
  coordinates.releaseId = String(draft.databaseId);
  const challenge = createRequest(installationId, coordinates);
  const {repository, tag, runId, runAttempt} = coordinates;
  const prefix = 'acceptance-' + runId + '-' + runAttempt;
  const requestName = prefix + '-request.json';
  const responseName = prefix + '-sealed.json';
  if (draft.assets.some((asset) => asset.name === requestName || asset.name === responseName)) {
    throw Error('This GitHub run attempt already has an acceptance exchange');
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lhm-acceptance-request-'));
  try {
    const file = path.join(directory, requestName);
    fs.writeFileSync(file, JSON.stringify(challenge.request) + '\n', {flag: 'wx', mode: 0o600});
    ghRelease(['upload', tag, file, '--repo', repository]);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }

  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    const response = viewDraft(coordinates).assets.find((asset) => asset.name === responseName);
    if (response) {
      if (!Number.isSafeInteger(response.size) || response.size < 2 || response.size > MAX_RESPONSE_BYTES) {
        throw Error('Invalid sealed acceptance response asset size');
      }
      const bytes = ghRelease(['download', tag, '--repo', repository, '--pattern', responseName,
        '--output', '-'], MAX_RESPONSE_BYTES);
      return openSealedResponse(parseBoundedJson(bytes, MAX_RESPONSE_BYTES), challenge);
    }
    await delay(10000);
  }
  throw Error('Timed out awaiting the sealed acceptance response for this run attempt');
}

module.exports = {createRequest, openSealedResponse, readRequest, requestLicenses, sealLicenses};
