'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {withProfileMutationLock} = require('../engine/profileProcessLock');
const {assertProfileId, rejectSymlinks} = require('../privacy/isolation');

const LIMIT = 120;
const MAX_BYTES = 256 * 1024;
const ACTIONS = new Set([
  'profile-created', 'profile-updated', 'profile-opened', 'profile-close-requested',
  'profile-trashed', 'profile-restored', 'backup-created', 'backup-restored', 'backup-removed',
]);

function activityEntry(value) {
  if (!value || !ACTIONS.has(value.action) || typeof value.at !== 'string' ||
      !Number.isFinite(Date.parse(value.at)) || new Date(value.at).toISOString() !== value.at ||
      typeof value.profileName !== 'string' || !value.profileName.trim() || value.profileName.length > 160) {
    throw Error('Invalid Native activity entry');
  }
  return {action:value.action, at:value.at, profileId:assertProfileId(value.profileId), profileName:value.profileName};
}

function loadActivity(root, file) {
  rejectSymlinks(root, file);
  let expected;
  try { expected = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (!expected.isFile() || expected.nlink !== 1 || expected.size > MAX_BYTES)
    throw Error('Invalid Native activity file');

  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let content;
  try {
    const current = fs.fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.dev !== expected.dev ||
        current.ino !== expected.ino || current.size !== expected.size) throw Error('Native activity file changed');
    const data = Buffer.alloc(current.size + 1);
    let read = 0;
    while (read < data.length) {
      const count = fs.readSync(fd, data, read, data.length - read, read);
      if (count === 0) break;
      read += count;
    }
    if (read !== current.size) throw Error('Native activity file changed during read');
    content = JSON.parse(data.toString('utf8', 0, read));
  } finally { fs.closeSync(fd); }

  if (content?.version !== 1 || !Array.isArray(content.entries) || content.entries.length > LIMIT)
    throw Error('Invalid Native activity format');
  return content.entries.map(activityEntry);
}

function replaceActivity(file, entries) {
  const temporary = file + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
  let created = false;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, JSON.stringify({version:1, entries}), 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    created = false;
  } finally {
    if (created) {
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
}

function createNativeActivity(storageDir, clock) {
  const root = path.resolve(storageDir);
  const file = path.join(root, 'native-activity.json');
  let entries = [];
  let available = true;
  try { entries = loadActivity(root, file); }
  catch { available = false; }

  function recordMany(action, profiles) {
    if (!profiles.length) return;
    try {
      const at = new Date(clock()).toISOString();
      const additions = profiles.slice(-LIMIT).reverse().map(profile => activityEntry({
        action, at, profileId:profile.id, profileName:profile.name,
      }));
      entries = withProfileMutationLock(root, '__lhm_native_activity__', () => {
        const next = [...additions, ...loadActivity(root, file)].slice(0, LIMIT);
        replaceActivity(file, next);
        return next;
      }, {storeLock:true});
      available = true;
    } catch {
      // An unavailable journal cannot turn a completed operation into a reported failure.
      available = false;
    }
  }

  return {
    view() {
      return {activity:entries.map(entry => ({...entry})), activityAvailable:available};
    },
    record: (action, profile) => recordMany(action,[profile]),
    recordMany,
  };
}

module.exports = {createNativeActivity};
