'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {assertProfileId, isolatedPaths, rejectSymlinks, ensureIsolatedDirectory} = require('../privacy/isolation');
const {safePath, decode, envelopeFor} = require('../ops/sessionSnapshots');

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 1200;
const MAX_ARCHIVE_BYTES = 80 * 1024 * 1024;
const MAX_BACKUPS = 10;
const HEADER_BYTES = 1024;
const SCHEMA = 'LHM-NATIVE-BACKUP-1';
const backupIdPattern = /^snap_[0-9a-f]{24}$/;
const installationPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sqliteFiles = name => ['', '-wal', '-shm', '-journal'].map(suffix => [name + suffix, false]);
const chromiumSlots = [
  ['Local State', false], ...sqliteFiles('Default/Cookies'), ...sqliteFiles('Default/Network/Cookies'),
  ['Default/Local Storage', true], ['Default/Session Storage', true], ['Default/IndexedDB', true],
  ['Default/Service Worker', true],
];
const firefoxSlots = [
  ...sqliteFiles('cookies.sqlite'), ...sqliteFiles('webappsstore.sqlite'), ...sqliteFiles('storage.sqlite'),
  ...sqliteFiles('storage/ls-archive.sqlite'), ['storage/default', true], ['storage/permanent', true],
];
const slotsByBrowser = {chrome: chromiumSlots, edge: chromiumSlots, firefox: firefoxSlots};

function regularStat(file, allowArchiveLinks = false) {
  let info;
  try { info = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1 && !allowArchiveLinks)) {
    throw Error('Phát hiện tệp hoặc thư mục liên kết trong dữ liệu hồ sơ.');
  }
  if (!info.isDirectory() && !info.isFile()) throw Error('Dữ liệu hồ sơ chứa loại tệp không được hỗ trợ.');
  return info;
}

function entry(root, relative, directory) {
  const file = safePath(root, relative);
  rejectSymlinks(root, file);
  const info = regularStat(file);
  if (info && info.isDirectory() !== directory) throw Error('Loại đường dẫn lưu trữ hồ sơ không hợp lệ.');
  return {file, info};
}

function readRegular(file, expected, maxBytes, prefixOnly = false) {
  if (!expected?.isFile() || expected.size > maxBytes) throw Error('Tệp bản sao lưu không hợp lệ hoặc quá lớn.');
  const fd = fs.openSync(file,'r');
  try {
    const actual = fs.fstatSync(fd);
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== expected.dev ||
        actual.ino !== expected.ino || actual.size !== expected.size) {
      throw Error('Tệp dữ liệu đã thay đổi trong lúc đọc.');
    }
    const buffer = Buffer.alloc(prefixOnly ? Math.min(HEADER_BYTES,actual.size) : actual.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = fs.readSync(fd,buffer,count,buffer.length-count,count);
      if (!read) break;
      count += read;
    }
    if (!prefixOnly && count !== expected.size) throw Error('Kích thước tệp dữ liệu đã thay đổi.');
    return buffer.subarray(0,count);
  } finally { fs.closeSync(fd); }
}

function writeNew(file, content, flush = false) {
  const fd = fs.openSync(file,'wx',0o600);
  try {
    fs.writeFileSync(fd,content);
    if (flush) fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function removeOwnedDirectory(base, directory) {
  rejectSymlinks(base,directory);
  if (!regularStat(directory)?.isDirectory() || fs.realpathSync(base) !== path.dirname(fs.realpathSync(directory))) {
    throw Error('Thư mục phục hồi không thuộc dữ liệu hồ sơ.');
  }
  fs.rmSync(directory,{recursive:true,force:true});
}

function walk(root, slot, directory, visit) {
  const item = entry(root,slot,directory);
  if (!item.info) return false;
  if (!directory) {
    visit(slot,item.file,item.info);
    return true;
  }
  let count = 0;
  function recurse(relative, folder) {
    const names = new Set();
    for (const name of fs.readdirSync(folder)) {
      const key = name.toLowerCase();
      if (names.has(key)) throw Error('Tên tệp lưu trữ bị trùng.');
      names.add(key);
      const child = relative + '/' + name;
      const file = safePath(root,child);
      const info = regularStat(file);
      if (!info || ++count > MAX_FILES * 4) throw Error('Thư mục lưu trữ đã thay đổi hoặc có quá nhiều tệp.');
      if (info.isDirectory()) recurse(child,file);
      else visit(child,file,info);
    }
  }
  recurse(slot,item.file);
  return true;
}

function metadata(value, binding, id) {
  if (!value || value.schema !== SCHEMA || value.binding !== binding || value.id !== id) {
    throw Error('Bản sao lưu không thuộc hồ sơ, trình duyệt hoặc bản cài LHM này.');
  }
  const {createdAt,files,bytes} = value;
  const stamp = new Date(createdAt);
  if (typeof createdAt !== 'string' || !Number.isFinite(stamp.valueOf()) || stamp.toISOString() !== createdAt ||
      !Number.isInteger(files) || files < 1 || files > MAX_FILES ||
      !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BYTES) {
    throw Error('Thông tin bản sao lưu không hợp lệ.');
  }
  return {id,createdAt,files,bytes};
}

function parseHeader(buffer, binding, id) {
  const split = buffer.indexOf(10);
  if (split < 0 || split >= HEADER_BYTES) throw Error('Định dạng bản sao lưu không hợp lệ.');
  return {details:metadata(JSON.parse(buffer.subarray(0,split)),binding,id),split};
}

function archiveName(id) {
  if (typeof id !== 'string' || !backupIdPattern.test(id)) throw Error('Mã bản sao lưu không hợp lệ.');
  return id + '.lhmbackup';
}

function cleanArchiveTemp(directory,id) {
  const archive = path.join(directory,archiveName(id));
  const staged = archive + '.tmp';
  const temp = regularStat(staged,true);
  if (!temp) return;
  const target = regularStat(archive,true);
  // Publication links both names to the same file. Only remove the extra link
  // from a verified pair or the lone staged file never published by the app.
  const linked = temp.nlink===2 && target?.isFile() && target.nlink===2 &&
    temp.dev===target.dev && temp.ino===target.ino;
  if (!temp.isFile() || (temp.nlink !== 1 && !linked)) throw Error('Tệp tạm sao lưu có liên kết không hợp lệ.');
  fs.unlinkSync(staged);
}

function cleanArchiveTemps(directory) {
  for (const name of fs.readdirSync(directory)) {
    const id = path.basename(name,'.lhmbackup.tmp');
    if (name.endsWith('.lhmbackup.tmp') && backupIdPattern.test(id)) cleanArchiveTemp(directory,id);
  }
}

function parentPaths(slots) {
  const found = new Set(['']);
  for (const [slot] of slots) {
    let parent = path.posix.dirname(slot);
    while (parent !== '.') {
      found.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  return [...found].sort((a,b) => b.length-a.length);
}

class NativeProfileBackups {
  constructor(store,launcher,installationId) {
    if (typeof installationId !== 'string' || !installationPattern.test(installationId)) {
      throw Error('Mã cài đặt của bản sao lưu không hợp lệ.');
    }
    this.store = store;
    this.launcher = launcher;
    this.installationId = installationId;
  }

  paths(id) {
    assertProfileId(id);
    const home = path.join(this.store.baseDir,'session-snapshots',id);
    const backups = path.join(home,'native-backups');
    const transaction = path.join(home,'restore');
    const completed = path.join(home,'restore-cleanup');
    for (const directory of [backups,transaction,completed]) rejectSymlinks(this.store.baseDir,directory);
    return {home,backups,transaction,completed};
  }

  withClosed(id,action) {
    assertProfileId(id);
    return this.store.withProfileMutation(id,() => {
      if (this.launcher.isBusy(id)) throw Error('Hãy đóng hồ sơ trước khi sao lưu hoặc khôi phục.');
      this.store.assertCurrent();
      const profile = this.store.getProfile(id);
      const browser = profile?.nativeBrowser;
      if (!Object.hasOwn(slotsByBrowser,browser)) throw Error('Hồ sơ trình duyệt không hợp lệ.');
      const sameId = other => other.id.toLowerCase() === id.toLowerCase();
      if (this.store.getProfiles().filter(sameId).length !== 1 || this.store.getTrashedProfiles().some(sameId)) {
        throw Error('Mã hồ sơ trùng trong kho lưu trữ.');
      }
      const engine = browser==='firefox'?'gecko':'chromium';
      const {profileDir} = isolatedPaths(this.store.baseDir,id,engine);
      rejectSymlinks(this.store.baseDir,profileDir);
      return action({...this.paths(id),profileDir,engine,slots:slotsByBrowser[browser],
        binding:['native',this.installationId,browser,id].join(':')});
    });
  }

  list(id) {
    return this.withClosed(id,info => {
      if (!regularStat(info.backups)) return [];
      cleanArchiveTemps(info.backups);
      return fs.readdirSync(info.backups)
        .filter(name => backupIdPattern.test(path.basename(name,'.lhmbackup')) && name.endsWith('.lhmbackup'))
        .map(name => {
          const id = path.basename(name,'.lhmbackup');
          const {file,info: stat} = entry(info.backups,name,false);
          return parseHeader(readRegular(file,stat,MAX_ARCHIVE_BYTES,true),info.binding,id).details;
        }).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  create(id,password) {
    return this.withClosed(id,info => {
      this.recoverLocked(info);
      ensureIsolatedDirectory(this.store.baseDir,info.backups);
      cleanArchiveTemps(info.backups);
      const count = fs.readdirSync(info.backups).filter(name => name.endsWith('.lhmbackup')).length;
      if (count >= MAX_BACKUPS) throw Error('Đã có 10 bản sao lưu. Hãy xóa bản cũ trước khi sao lưu.');
      const entries = [];
      let bytes = 0;
      for (const [slot,directory] of info.slots) {
        walk(info.profileDir,slot,directory,(relative,file,stat) => {
          if (entries.length >= MAX_FILES || bytes + stat.size > MAX_BYTES) {
            throw Error('Dữ liệu sao lưu vượt quá 32 MiB hoặc 1.200 tệp.');
          }
          const data = readRegular(file,stat,MAX_BYTES);
          entries.push({path:relative,data:data.toString('base64')});
          bytes += data.length;
        });
      }
      if (!entries.length) throw Error('Chưa có dữ liệu sao lưu. Hãy mở rồi đóng hồ sơ trước.');
      const backupId = 'snap_' + crypto.randomBytes(12).toString('hex');
      const header = {schema:SCHEMA,binding:info.binding,id:backupId,createdAt:new Date().toISOString(),
        files:entries.length,bytes};
      const sealed = envelopeFor(backupId,info.binding,info.engine,{header,files:entries},password);
      const archive = path.join(info.backups,archiveName(backupId));
      const staged = archive + '.tmp';
      let created = false;
      let committed = false;
      try {
        const fd = fs.openSync(staged,'wx',0o600);
        created = true;
        try {
          fs.writeFileSync(fd,JSON.stringify(header) + '\n' + JSON.stringify(sealed));
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.linkSync(staged,archive);
        committed = true;
      } finally {
        if (created) {
          try { fs.unlinkSync(staged); }
          catch { if (committed) console.warn('[NativeBackup] Archive link cleanup deferred.'); }
        }
      }
      return metadata(header,info.binding,backupId);
    });
  }

  read(info,id,password) {
    cleanArchiveTemp(info.backups,id);
    const {file,info: stat} = entry(info.backups,archiveName(id),false);
    const buffer = readRegular(file,stat,MAX_ARCHIVE_BYTES);
    const {details,split} = parseHeader(buffer,info.binding,id);
    const sealed = JSON.parse(buffer.subarray(split + 1));
    if (sealed?.profileId !== info.binding || sealed?.id !== id || sealed?.engine !== info.engine) {
      throw Error('Bản sao lưu không thuộc hồ sơ hoặc trình duyệt này.');
    }
    const content = decode(sealed,password);
    const authenticated = metadata(content.header,info.binding,id);
    if (JSON.stringify(details) !== JSON.stringify(authenticated) || content.files.length !== details.files) {
      throw Error('Thông tin bản sao lưu đã thay đổi.');
    }
    const distinct = new Set();
    const prefixes = new Map();
    let bytes = 0;
    const files = content.files.map(item => {
      const relative = item?.path;
      safePath(info.profileDir,relative);
      const key = relative.toLowerCase();
      if (!info.slots.some(([slot,directory]) => directory ? relative.startsWith(slot+'/') : relative===slot) ||
          distinct.has(key) || typeof item.data !== 'string') throw Error('Đường dẫn bản sao lưu không hợp lệ.');
      distinct.add(key);
      let prefix = '';
      for (const segment of relative.split('/')) {
        prefix += (prefix ? '/' : '') + segment;
        const normalized = prefix.toLowerCase();
        const seen = prefixes.get(normalized);
        if (seen && seen !== prefix) throw Error('Tên đường dẫn bản sao lưu bị trùng.');
        prefixes.set(normalized,prefix);
      }
      const data = Buffer.from(item.data,'base64');
      if (data.toString('base64') !== item.data) throw Error('Dữ liệu tệp sao lưu không hợp lệ.');
      bytes += data.length;
      return {relative,data};
    });
    if (bytes !== details.bytes) throw Error('Kích thước dữ liệu sao lưu không hợp lệ.');
    return {details,files};
  }

  restore(id,backupId,password) {
    return this.withClosed(id,info => {
      const content = this.read(info,backupId,password);
      this.recoverLocked(info);
      const previous = info.slots.map(([slot,directory]) => walk(info.profileDir,slot,directory,() => {}));
      const absentParents = parentPaths(info.slots).filter(parent => !regularStat(
        parent ? safePath(info.profileDir,parent) : info.profileDir));
      ensureIsolatedDirectory(this.store.baseDir,info.home);
      fs.mkdirSync(info.transaction);
      try {
        const staged = path.join(info.transaction,'staged');
        const original = path.join(info.transaction,'original');
        fs.mkdirSync(staged);
        for (const {relative,data} of content.files) {
          const target = safePath(staged,relative);
          fs.mkdirSync(path.dirname(target),{recursive:true});
          writeNew(target,data);
        }
        const draft = path.join(info.transaction,'journal.tmp');
        writeNew(draft,JSON.stringify({binding:info.binding,previous,absentParents}),true);
        fs.renameSync(draft,path.join(info.transaction,'journal.json'));
        for (const [index,[slot,directory]] of info.slots.entries()) {
          const current = entry(info.profileDir,slot,directory);
          const next = entry(staged,slot,directory);
          if (previous[index] !== !!current.info) throw Error('Đường dẫn hồ sơ đã thay đổi trước khi khôi phục.');
          if (current.info) {
            const saved = safePath(original,slot);
            fs.mkdirSync(path.dirname(saved),{recursive:true});
            fs.renameSync(current.file,saved);
          }
          if (next.info) {
            fs.mkdirSync(path.dirname(current.file),{recursive:true});
            fs.renameSync(next.file,current.file);
          }
        }
        const marker = path.join(info.transaction,'committed.tmp');
        writeNew(marker,'1',true);
        fs.renameSync(marker,path.join(info.transaction,'committed'));
      } catch (error) {
        try { this.recoverLocked(info); }
        catch { throw Error('Khôi phục chưa xong. Dữ liệu cũ được giữ lại để thử hoàn tác khi mở hồ sơ.'); }
        throw error;
      }
      try { this.recoverLocked(info); }
      catch { console.warn('[NativeBackup] Committed restore cleanup deferred.'); }
      return {...content.details,restored:true};
    });
  }

  recover(id) {
    const {transaction,completed} = this.paths(id);
    if (!regularStat(transaction) && !regularStat(completed)) return false;
    return this.withClosed(id,info => this.recoverLocked(info));
  }

  recoverLocked(info) {
    if (regularStat(info.completed)) removeOwnedDirectory(info.home,info.completed);
    if (!regularStat(info.transaction)) return false;
    const journal = entry(info.transaction,'journal.json',false);
    const committed = entry(info.transaction,'committed',false);
    if (journal.info && !committed.info) {
      const state = JSON.parse(readRegular(journal.file,journal.info,HEADER_BYTES));
      const allowedParents = parentPaths(info.slots);
      if (state?.binding !== info.binding || !Array.isArray(state.previous) || state.previous.length !== info.slots.length ||
          state.previous.some(value => typeof value !== 'boolean') || !Array.isArray(state.absentParents) ||
          state.absentParents.some(parent => !allowedParents.includes(parent))) {
        throw Error('Nhật ký khôi phục hồ sơ không hợp lệ.');
      }
      const original = path.join(info.transaction,'original');
      const staged = path.join(info.transaction,'staged');
      const discarded = path.join(info.transaction,'discarded');
      for (const [index,[slot,directory]] of [...info.slots.entries()].reverse()) {
        const before = entry(original,slot,directory);
        const current = entry(info.profileDir,slot,directory);
        const next = entry(staged,slot,directory);
        if (state.previous[index] && !before.info) {
          if (!current.info) throw Error('Không tìm thấy dữ liệu gốc để hoàn tác.');
          continue;
        }
        if (current.info && (before.info || !next.info)) {
          const drop = entry(discarded,slot,directory);
          if (drop.info) throw Error('Không thể xác định trạng thái khôi phục hồ sơ.');
          fs.mkdirSync(path.dirname(drop.file),{recursive:true});
          fs.renameSync(current.file,drop.file);
        } else if (current.info) {
          throw Error('Dữ liệu hồ sơ đã thay đổi trong lúc khôi phục.');
        }
        if (before.info) fs.renameSync(before.file,current.file);
      }
      for (const parent of allowedParents.filter(name => state.absentParents.includes(name))) {
        const directory = parent ? entry(info.profileDir,parent,true).file : info.profileDir;
        try { fs.rmdirSync(directory); }
        catch (error) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code)) throw error; }
      }
    } else if (!journal.info && regularStat(path.join(info.transaction,'original'))) {
      throw Error('Thiếu nhật ký khôi phục. Dữ liệu hồ sơ được giữ lại.');
    }
    fs.renameSync(info.transaction,info.completed);
    removeOwnedDirectory(info.home,info.completed);
    return true;
  }

  remove(id,backupId) {
    return this.withClosed(id,info => {
      cleanArchiveTemp(info.backups,backupId);
      const {file,info: stat} = entry(info.backups,archiveName(backupId),false);
      if (!stat) return false;
      parseHeader(readRegular(file,stat,MAX_ARCHIVE_BYTES,true),info.binding,backupId);
      fs.unlinkSync(file);
      return true;
    });
  }
}

module.exports = {NativeProfileBackups};
