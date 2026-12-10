const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { VaultStore } = require('../lib/vault-store.cjs');
const { suggestedName, protectFile, saveFileCopy, saveNewFile, makeBackup, importBackup, saveNewNote, readBounded } = require('../lib/desktop-vault.cjs');

const key = 'eight horses carry twelve tulips';
const setup = async (t, init = true) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'nova-desktop-'));
  t.after(() => fs.rm(d, { force: true, recursive: true }));
  const source = new VaultStore(d);
  if (init) await source.initialize(key);
  const other = path.join(d, 'other');
  await fs.mkdir(other);
  const dest = new VaultStore(other);
  return { d, source, dest };
};
const absent = (p) => assert.rejects(fs.stat(p), { code: 'ENOENT' });

test('binary file survives encrypt, reopen, and save without changing original', async (t) => {
  const { d, source } = await setup(t);
  const input = path.join(d, 'resumé sample.bin');
  const output = path.join(d, 'copy.bin');
  const bytes = Buffer.from([0xff, 0xe0, 0, 13, 10, 0xc1, 0x80, 43]);
  await fs.writeFile(input, bytes);
  const record = await protectFile(source, input);
  assert.equal(record.name, 'resumé sample.bin');
  const encrypted = await fs.readFile(path.join(source.recordsDirectory, (await fs.readdir(source.recordsDirectory))[0]), 'utf8');
  assert.ok(!encrypted.includes(record.name));
  assert.ok(!encrypted.includes(bytes.toString('base64')));
  source.lock();
  await assert.rejects(saveFileCopy(source, record.id, output), /locked/);
  await absent(output);
  const reopened = new VaultStore(d);
  await reopened.unlock(key);
  assert.equal((await reopened.list())[0].name, record.name);
  await saveFileCopy(reopened, record.id, output);
  assert.deepEqual(await fs.readFile(output), bytes);
  assert.deepEqual(await fs.readFile(input), bytes);
  reopened.lock();
});

test('passphrase-protected snapshot round-trips files and legacy notes on a fresh device', async (t) => {
  const { d, source, dest } = await setup(t);
  await source.write('legacy', 'preexisting record', { kind: 'text/plain' });
  const note = await saveNewNote(source, 'Locker combination', 'a private sample phrase');
  const p = path.join(d, 'thing.dat');
  await fs.writeFile(p, 'independent sample');
  const protectedFile = await protectFile(source, p);
  const saved = path.join(d, 'archive.novavault');
  const bytes = await makeBackup(source);
  assert.doesNotMatch(bytes.toString('utf8'), /Locker combination|a private sample phrase|thing\.dat|independent sample/);
  await saveNewFile(saved, bytes);
  const restored = await importBackup(dest, saved, key);
  assert.equal(restored.records, 3);
  assert.equal((await dest.status()).unlocked, false);
  await assert.rejects(dest.unlock('incorrect passphrase'), /Unable to unlock/);
  await dest.unlock(key);
  assert.equal((await dest.read(note.id)).data.toString('utf8'), 'a private sample phrase');
  assert.equal((await dest.read('legacy')).data.toString('utf8'), 'preexisting record');
  assert.equal((await dest.read(protectedFile.id)).data.toString('utf8'), 'independent sample');
  await assert.rejects(importBackup(dest, saved, key), /already on this device/);
  assert.equal((await dest.read('legacy')).data.toString('utf8'), 'preexisting record');
});

test('incorrect password leaves no destination vault or staged data', async (t) => {
  const { d, source, dest } = await setup(t);
  const file = path.join(d, 'archive.novavault');
  await saveNewFile(file, await makeBackup(source));
  await assert.rejects(importBackup(dest, file, 'the wrong passphrase'), /Unable to unlock/);
  await absent(dest.root);
  assert.deepEqual(await fs.readdir(path.dirname(dest.root)), []);
});

test('backup inventory cannot be changed even with a new public checksum', async (t) => {
  const { d, source, dest } = await setup(t);
  await saveNewNote(source, 'A note', 'Something private');
  const value = JSON.parse(await makeBackup(source));
  value.vault.records.pop();
  value.vault.chain = createHash('sha256').update('').digest('hex');
  const file = path.join(d, 'archive.novavault');
  await fs.writeFile(file, JSON.stringify(value));
  await assert.rejects(importBackup(dest, file, key), /integrity/);
  await absent(dest.root);
});

test('no overwrite on saving copies and no cleartext temp after a collision', async (t) => {
  const { d } = await setup(t, false);
  const f = path.join(d, 'keep.txt');
  await fs.writeFile(f, 'original');
  await assert.rejects(saveNewFile(f, Buffer.from('new')), /already exists/);
  assert.equal(await fs.readFile(f, 'utf8'), 'original');
  assert.deepEqual((await fs.readdir(d)).sort(), ['keep.txt', 'other']);
});

test('input is size-limited and must be an actual regular file', async (t) => {
  const { d } = await setup(t, false);
  const file = path.join(d, 'normal.txt');
  await fs.writeFile(file, '12345');
  assert.deepEqual(await readBounded(file, 5), Buffer.from('12345'));
  await assert.rejects(readBounded(file, 4), /smaller/);
  await assert.rejects(readBounded(d, 10), /regular file/);
});

test('restoring never replaces incomplete legacy data', async (t) => {
  const { d, source, dest } = await setup(t);
  await dest.ensureDirectories();
  const saved = path.join(d, 'archive.novavault');
  await saveNewFile(saved, await makeBackup(source));
  await assert.rejects(importBackup(dest, saved, key), /already on this device/);
  assert.deepEqual(await fs.readdir(dest.root), ['records']);
});

test('suggested filenames cannot escape their chosen folder', () => {
  assert.equal(suggestedName('../folder\\name.txt'), '_folder_name.txt');
  assert.equal(suggestedName('NUL.txt'), '_NUL.txt');
  assert.equal(suggestedName('...'), 'recovered-file');
  assert.equal(suggestedName('normal.jpeg'), 'normal.jpeg');
});
