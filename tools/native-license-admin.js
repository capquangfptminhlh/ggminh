#!/usr/bin/env node
'use strict';

// Seller-only tool. Use the edition manifest from the exact installer build.
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {createEdition} = require('./build-native-windows');
const {commands: legacyCommands} = require('./license-admin');
const {readLedger} = require('../src/licensing/customerLedger');

const supportedCommands = ['add','issue','renew','due','report'];

function readMetadata(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 4096) throw Error('Expected a small regular metadata file');
  try { return JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { throw Error('Invalid JSON in metadata file'); }
}

function readEdition(file) {
  if (!file || !path.isAbsolute(file) || path.basename(file) !== 'edition.json') {
    throw Error('Supply the absolute path to the installer build’s edition.json');
  }
  const metadata = readMetadata(file);
  const edition = createEdition(metadata?.mode,metadata?.licenseIssuerPublicKeyPem,metadata?.licenseIssuerSpkiSha256);
  if (!isDeepStrictEqual(metadata,edition)) throw Error('Installer edition metadata does not match its role');
  return edition;
}

function requireLedgerBinding(ledger, edition, command) {
  const file = ledger + '.native-edition.json';
  const expected = {
    schema:'lhm.native-license-ledger.v1',
    mode:edition.mode,
    productId:edition.productId,
    licenseIssuerSpkiSha256:edition.licenseIssuerSpkiSha256
  };

  let binding;
  try { binding = readMetadata(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (command !== 'add' || fs.existsSync(ledger)) {
      throw Error('Native edition binding missing. Use add with a new dedicated Native ledger.');
    }
    fs.mkdirSync(path.dirname(ledger),{recursive:true});
    try {
      fs.writeFileSync(file,JSON.stringify(expected,null,2) + '\n',{flag:'wx',mode:0o600});
    } catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
    }
    binding = readMetadata(file);
  }
  if (!isDeepStrictEqual(binding,expected)) throw Error('Ledger edition or issuer fingerprint does not match the installer');
}

function commands(argv = process.argv.slice(2), {env = process.env, now = Date.now} = {}) {
  const [editionFile,...args] = argv;
  const [command,ledger] = args;
  if (!supportedCommands.includes(command)) throw Error('Commands: add, issue, renew, due, report');
  if (!ledger || !path.isAbsolute(ledger)) throw Error('Supply an absolute private ledger path');
  const edition = readEdition(editionFile);
  requireLedgerBinding(ledger,edition,command);

  if (command === 'issue') {
    const enforcementMode = args[args[4] === '--days' ? 8 : 7];
    if (args[3] !== 'starter' || (enforcementMode !== undefined && enforcementMode !== 'strict')) {
      throw Error('Native issuance requires starter and strict offline enforcement');
    }
  }
  if (command === 'renew') {
    const prior = readLedger(ledger).licenses.find(record => record.licenseId === args[2]);
    if (!prior) throw Error('Prior license not found in this Native ledger');
    if (prior.plan !== 'starter' || prior.enforcementMode !== 'strict') {
      throw Error('Native renewal requires a prior starter license with strict offline enforcement');
    }
  }
  return legacyCommands(args,{env,now,publicKey:edition.licenseIssuerPublicKeyPem,authorityEnabled:false});
}

if (require.main === module) {
  try {
    // The terminal returns a new activation token once. The ledger only holds metadata.
    console.log(JSON.stringify(commands(),null,2));
  } catch (error) {
    console.error('Native license admin:',error.message);
    process.exitCode = 1;
  }
}

module.exports = {commands};
