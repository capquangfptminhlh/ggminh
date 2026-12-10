'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {isolatedPaths, rejectSymlinks, ensureIsolatedDirectory} = require('../privacy/isolation');

function transactionPaths(baseDir, profileId, engine) {
  const {profileDir, browserRoot} = isolatedPaths(baseDir, profileId, engine);
  const home = path.join(baseDir, 'session-snapshots', profileId);
  const pending = path.join(home, `restore-${engine}`);
  return {
    home, pending, profileDir, browserRoot,
    cleanup: path.join(home, `restore-${engine}-cleanup`),
    staged: path.join(pending, 'staged'),
    original: path.join(pending, 'original'),
    discarded: path.join(pending, 'discarded'),
    journal: path.join(pending, 'journal'),
    committed: path.join(pending, 'committed'),
  };
}

function existsDirectory(baseDir, directory) {
  rejectSymlinks(baseDir, directory);
  try {
    if (!fs.lstatSync(directory).isDirectory()) throw Error('Đường dẫn khôi phục hồ sơ không hợp lệ.');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function readMarker(baseDir, file, allowed) {
  rejectSymlinks(baseDir, file);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 7) throw Error('Nhật ký khôi phục hồ sơ không hợp lệ.');
    const buffer = Buffer.alloc(8);
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const value = buffer.toString('utf8', 0, count);
    if (!allowed.includes(value)) throw Error('Nhật ký khôi phục hồ sơ không hợp lệ.');
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

function writeMarker(file, value) {
  const temporary = file + '.tmp';
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, value);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, file);
}

function cleanSettledTransaction(baseDir, locations) {
  if (existsDirectory(baseDir, locations.cleanup)) {
    const home = fs.realpathSync(locations.home);
    const cleanup = fs.realpathSync(locations.cleanup);
    if (path.relative(home, cleanup) !== path.basename(locations.cleanup)) {
      throw Error('Thư mục dọn khôi phục nằm ngoài dữ liệu hồ sơ.');
    }
    try { fs.rmSync(cleanup, {recursive:true, force:true}); }
    catch {
      // Cleanup can be retried without changing an already settled profile.
      console.warn('[Snapshots] Cleanup of previous restore deferred');
      return false;
    }
  }
  return true;
}

function settleTransaction(baseDir, locations) {
  if (!cleanSettledTransaction(baseDir, locations)) return;
  // Move the finalized transaction out of the recovery path before recursive
  // cleanup, so a stop during cleanup cannot be mistaken for an unfinished swap.
  try { fs.renameSync(locations.pending, locations.cleanup); }
  catch (error) {
    // Transient Windows sharing violations can delay disposal. The profile has
    // already settled and its transaction remains available for the next retry.
    if (!['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
    console.warn('[Snapshots] Cleanup of settled restore deferred');
    return;
  }
  cleanSettledTransaction(baseDir, locations);
}

function hasPendingProfileRestore(baseDir, profileId, engine) {
  return existsDirectory(baseDir, transactionPaths(baseDir, profileId, engine).pending);
}

// The caller holds the profile mutation lock or the browser's launch lock.
function recoverProfileRestore(baseDir, profileId, engine) {
  const locations = transactionPaths(baseDir, profileId, engine);
  if (!existsDirectory(baseDir, locations.pending)) {
    cleanSettledTransaction(baseDir, locations);
    return false;
  }
  const journal = readMarker(baseDir, locations.journal, ['present','absent']);
  const committed = readMarker(baseDir, locations.committed, ['1']);
  const original = existsDirectory(baseDir, locations.original);
  const staged = existsDirectory(baseDir, locations.staged);
  const discarded = existsDirectory(baseDir, locations.discarded);
  const current = existsDirectory(baseDir, locations.profileDir);
  const invalid = () => Error('Dữ liệu khôi phục chưa nhất quán. Hãy giữ hồ sơ đóng.');

  if (committed) {
    if (!journal || !current || staged || discarded || original !== (journal === 'present')) throw invalid();
  } else if (!journal) {
    if (original || discarded) throw invalid();
  } else if (journal === 'present') {
    if (original) {
      if (current) {
        if (staged || discarded) throw invalid();
        fs.renameSync(locations.profileDir, locations.discarded);
      }
      fs.renameSync(locations.original, locations.profileDir);
    } else if (!current || (!staged && !discarded)) {
      throw invalid();
    }
  } else {
    if (original || (current && (staged || discarded))) throw invalid();
    if (current) fs.renameSync(locations.profileDir, locations.discarded);
  }

  settleTransaction(baseDir, locations);
  return true;
}

function restoreProfileFiles(baseDir, profileId, engine, writeStage, checkClosed) {
  recoverProfileRestore(baseDir, profileId, engine);
  const locations = transactionPaths(baseDir, profileId, engine);
  ensureIsolatedDirectory(baseDir, locations.home);
  ensureIsolatedDirectory(baseDir, locations.browserRoot);
  fs.mkdirSync(locations.pending);
  try {
    fs.mkdirSync(locations.staged);
    writeStage(locations.staged);
    checkClosed();
    const hasOriginal = existsDirectory(baseDir, locations.profileDir);
    writeMarker(locations.journal, hasOriginal ? 'present' : 'absent');
    if (hasOriginal) fs.renameSync(locations.profileDir, locations.original);
    fs.renameSync(locations.staged, locations.profileDir);
    writeMarker(locations.committed, '1');
  } catch (error) {
    try { recoverProfileRestore(baseDir, profileId, engine); }
    catch (rollback) {
      throw Error('Khôi phục bị gián đoạn. Dữ liệu gốc được giữ để thử phục hồi lại.', {cause:rollback});
    }
    throw error;
  }
  settleTransaction(baseDir, locations);
}

module.exports = {hasPendingProfileRestore, recoverProfileRestore, restoreProfileFiles};
