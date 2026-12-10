'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Store = require('../src/db/store');
const {isolatedPaths} = require('../src/privacy/isolation');
const {SessionSnapshots} = require('../src/ops/sessionSnapshots');

const temp = fs.realpathSync(os.tmpdir());
const prefix = 'lhm-restore-interruption-';
const engine = 'camoufox';
const markerFile = 'synthetic-profile-marker';
const password = 'synthetic-restore-test-password';
const interruptedExit = 79;

function assertFixtureRoot(root) {
  assert.equal(fs.realpathSync(root), root);
  assert.equal(path.dirname(root), temp);
  assert.ok(path.basename(root).startsWith(prefix));
}

function interruptRestore(root, id, snapshot, checkpoint, lockOwner) {
  assertFixtureRoot(root);
  const store = new Store(root);
  const snapshots = new SessionSnapshots(store, {isBusy: () => false});
  const live = isolatedPaths(root, id, engine).profileDir;
  const transaction = path.join(snapshots.folder(id), 'restore-' + engine);
  const committed = path.join(transaction, 'committed');
  // Journal-only cases keep the real profile lock in the waiting parent.
  if (lockOwner === 'parent') store.mutationLocks = new Set([id.toLowerCase()]);

  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    if (checkpoint === 'committed' && from === transaction && fs.existsSync(committed)) process.exit(interruptedExit);
    const result = rename.apply(fs, arguments);
    if ((checkpoint === 'old-moved' && from === live) ||
        (checkpoint === 'new-moved' && to === live) ||
        (checkpoint === 'committed' && to === committed)) process.exit(interruptedExit);
    return result;
  };
  const remove = fs.rmSync;
  fs.rmSync = function (file) {
    if (checkpoint === 'committed' && file === transaction && fs.existsSync(committed)) process.exit(interruptedExit);
    return remove.apply(fs, arguments);
  };
  snapshots.restore(id, snapshot, password, 'KHOI PHUC');
  throw Error('Restore finished before the requested interruption point');
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(temp, prefix));
  t.after(() => {
    assertFixtureRoot(root);
    fs.rmSync(root, {recursive: true, force: true});
  });

  const store = new Store(root);
  const createProfile = name => store.saveProfile({name, engine:'gecko', engine_type:engine,
    fingerprint:{mode:'native'}, proxy:{type:'direct'}, startUrl:'http://127.0.0.1:9/'});
  const profile = createProfile('Synthetic profile A');
  const other = createProfile('Synthetic profile B');
  const marker = (id, provider) => path.join(isolatedPaths(root, id, provider).profileDir, markerFile);
  const live = marker(profile.id, engine);
  const separate = marker(other.id, engine);
  const gecko = marker(profile.id, 'gecko');
  for (const [file, contents] of [[live, 'snapshot contents'], [separate, 'separate profile'], [gecko, 'separate engine']]) {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, contents);
  }

  const snapshots = new SessionSnapshots(store, {isBusy: () => false});
  const snapshot = snapshots.create(profile.id, password);
  fs.writeFileSync(live, 'original before restore');
  const transaction = path.join(snapshots.folder(profile.id), 'restore-' + engine);
  function interrupt(checkpoint, lockOwner = 'parent') {
    const child = spawnSync(process.execPath, [__filename, '--interrupt', root, profile.id, snapshot.id, checkpoint, lockOwner],
      {encoding:'utf8', timeout:15000, windowsHide:true});
    assert.ifError(child.error);
    assert.equal(child.status, interruptedExit, child.stderr || 'Worker must stop inside the restore');
  }
  function assertIsolated() {
    assert.equal(fs.readFileSync(separate,'utf8'),'separate profile');
    assert.equal(fs.readFileSync(gecko,'utf8'),'separate engine');
  }
  return {root, store, profile, live, transaction, snapshots, snapshot, interrupt, assertIsolated};
}

if (process.argv[2] === '--interrupt') {
  interruptRestore(...process.argv.slice(3));
} else {
  for (const [checkpoint, expected] of [
    ['old-moved', 'original before restore'],
    ['new-moved', 'original before restore'],
    ['committed', 'snapshot contents'],
  ]) {
    test('profile recovery after restore was interrupted at ' + checkpoint, t => {
      const {root, store, profile, live, transaction, interrupt, assertIsolated} = fixture(t);
      store.withProfileMutation(profile.id, () => {
        interrupt(checkpoint);
        assert.ok(fs.existsSync(path.join(transaction,'original',markerFile)),
          'Interrupted restore must keep the original in its per-profile transaction');
        const {hasPendingProfileRestore, recoverProfileRestore} = require('../src/ops/profileRestoreTransaction');
        assert.equal(hasPendingProfileRestore(root, profile.id, engine), true);
        recoverProfileRestore(root, profile.id, engine);
        assert.equal(fs.readFileSync(live,'utf8'),expected);
        assert.equal(hasPendingProfileRestore(root, profile.id, engine), false);
        recoverProfileRestore(root, profile.id, engine);
        assert.equal(fs.readFileSync(live,'utf8'),expected, 'A repeated recovery must not change settled data');
        assertIsolated();
      });
    });
  }

  test('an interrupted transaction with no journal preserves its original data', t => {
    const {root, store, profile, live, transaction, interrupt, assertIsolated} = fixture(t);
    store.withProfileMutation(profile.id, () => {
      interrupt('old-moved');
      fs.unlinkSync(path.join(transaction,'journal'));
      const {hasPendingProfileRestore, recoverProfileRestore} = require('../src/ops/profileRestoreTransaction');
      assert.throws(() => recoverProfileRestore(root, profile.id, engine));
      assert.equal(hasPendingProfileRestore(root, profile.id, engine), true);
      assert.equal(fs.existsSync(path.dirname(live)), false);
      assert.equal(fs.readFileSync(path.join(transaction,'original',markerFile),'utf8'),'original before restore');
      assertIsolated();
    });
  });

  test('interruption before committing a restored empty profile leaves the profile uninitialized', t => {
    const {root, store, profile, live, interrupt, assertIsolated} = fixture(t);
    fs.unlinkSync(live);
    fs.rmdirSync(path.dirname(live));
    store.withProfileMutation(profile.id, () => {
      interrupt('new-moved');
      assert.equal(fs.readFileSync(live,'utf8'),'snapshot contents');
      const {hasPendingProfileRestore, recoverProfileRestore} = require('../src/ops/profileRestoreTransaction');
      recoverProfileRestore(root, profile.id, engine);
      assert.equal(fs.existsSync(path.dirname(live)), false);
      assert.equal(hasPendingProfileRestore(root, profile.id, engine), false);
      assertIsolated();
    });
  });

  test('failed rollback keeps the original for a later recovery attempt', t => {
    const {root, store, profile, live, transaction, interrupt, assertIsolated} = fixture(t);
    store.withProfileMutation(profile.id, () => {
      interrupt('new-moved');
      const {hasPendingProfileRestore, recoverProfileRestore} = require('../src/ops/profileRestoreTransaction');
      const original = path.join(transaction,'original');
      const rename = fs.renameSync;
      try {
        fs.renameSync = (from, to) => {
          if (from === original && to === path.dirname(live)) throw Error('Synthetic rename failure');
          return rename(from, to);
        };
        assert.throws(() => recoverProfileRestore(root, profile.id, engine), /Synthetic rename failure/);
      } finally { fs.renameSync = rename; }
      assert.equal(fs.readFileSync(path.join(original,markerFile),'utf8'),'original before restore');
      assert.equal(hasPendingProfileRestore(root, profile.id, engine), true);
      recoverProfileRestore(root, profile.id, engine);
      assert.equal(fs.readFileSync(live,'utf8'),'original before restore');
      assertIsolated();
    });
  });

  test('committed restoration succeeds when cleanup needs to be retried', t => {
    const {root, store, profile, live, transaction, snapshots, snapshot, assertIsolated} = fixture(t);
    const rename = fs.renameSync;
    let blocked = false;
    try {
      fs.renameSync = (from, to) => {
        if (from === transaction && !blocked) {
          blocked = true;
          const error = Error('Synthetic sharing violation');
          error.code = 'EBUSY';
          throw error;
        }
        return rename(from, to);
      };
      assert.equal(snapshots.restore(profile.id, snapshot.id, password, 'KHOI PHUC').restored, true);
    } finally { fs.renameSync = rename; }
    assert.equal(blocked, true);
    assert.equal(fs.readFileSync(live,'utf8'),'snapshot contents');
    const {hasPendingProfileRestore, recoverProfileRestore} = require('../src/ops/profileRestoreTransaction');
    store.withProfileMutation(profile.id, () => recoverProfileRestore(root, profile.id, engine));
    assert.equal(hasPendingProfileRestore(root, profile.id, engine), false);
    assert.equal(fs.existsSync(transaction), false);
    assert.equal(fs.readFileSync(live,'utf8'),'snapshot contents');
    assertIsolated();
  });

  test('normal Camoufox profile open recovers the original before the adapter starts', async t => {
    const {root, store, profile, live, interrupt, assertIsolated} = fixture(t);
    const {hasProfileLock} = require('../src/engine/profileProcessLock');
    if (process.platform === 'win32') {
      interrupt('old-moved', 'worker');
      assert.equal(hasProfileLock(root, profile.id), true);
    } else {
      store.withProfileMutation(profile.id, () => interrupt('old-moved'));
    }
    const BrowserLauncher = require('../src/engine/browserLauncher');
    const launcher = new BrowserLauncher(store);
    let launches = 0;
    launcher.camoufoxAdapter = {launchProfile: async opened => {
      assert.equal(opened.id, profile.id);
      assert.equal(fs.readFileSync(live,'utf8'),'original before restore');
      launches += 1;
      return {provider:engine};
    }};
    await launcher.start(profile.id);
    assert.equal(launches, 1);
    const {hasPendingProfileRestore} = require('../src/ops/profileRestoreTransaction');
    assert.equal(hasPendingProfileRestore(root, profile.id, engine), false);
    assert.equal(hasProfileLock(root, profile.id), false);
    assertIsolated();
  });
}
