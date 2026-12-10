const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { VaultStore, USER_FILE_KIND, USER_NOTE_KIND } = require('./vault-store.cjs');

const BACKUP = 'novasvaul.desktop.backup.v1';
const MAX_BACKUP_BYTES = 96 * 1024 * 1024;
const HEX = /^[a-f0-9]{64}$/;
const STORAGE = /^[a-f0-9]{64}\.nvault$/;
const digest = (text) => createHash('sha256').update(text).digest('hex');
const fail = (message) => { throw new Error(message); };
const bytesLabel = (n) => Math.round(n / 1048576) + ' MB';

function backupMAC(key, vault) {
  return createHmac('sha256', key).update(BACKUP + '\0')
    .update(JSON.stringify([digest(vault.manifest), vault.records.map((r) => [r.file, r.sha256])]))
    .digest('hex');
}

async function readBounded(file, limit) {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink()) fail('Choose a regular file, not a folder or shortcut.');
  if (before.size > limit) fail('Choose a file smaller than ' + bytesLabel(limit) + '.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || before.ino !== stat.ino || before.dev !== stat.dev) fail('The file changed while opening it.');
    if (stat.size > limit) fail('Choose a file smaller than ' + bytesLabel(limit) + '.');
    const data = Buffer.alloc(stat.size + 1);
    let position = 0;
    while (position < data.length) {
      const { bytesRead } = await handle.read(data, position, data.length - position, position);
      if (!bytesRead) break;
      position += bytesRead;
    }
    const after = await handle.stat();
    if (position !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      data.fill(0);
      fail('The file changed while it was being read. Try again.');
    }
    return data.subarray(0, position);
  } finally { await handle.close(); }
}

async function saveNewFile(destination, data) {
  const temporary = path.join(path.dirname(destination), '.nova-save-' + randomUUID());
  let handle;
  let created = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    created = true;
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.link(temporary, destination);
  } catch (error) {
    if (error.code === 'EEXIST') fail('That file already exists. Choose a different name.');
    if (['EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV'].includes(error.code)) fail('This location does not support safe saving. Choose a folder on this computer.');
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (created) await fs.unlink(temporary).catch(() => {});
  }
}

function suggestedName(name) {
  const clean = String(name || 'recovered-file').replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  const safe = Array.from(clean).slice(0, 160).join('') || 'recovered-file';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe) ? '_' + safe : safe;
}

async function protectFile(store, source) {
  const lockIdentity = store.requireKey();
  const data = await readBounded(source, store.maxRecordBytes);
  try {
    if (store.requireKey() !== lockIdentity) fail('The vault locked. Unlock it and try again.');
    const name = path.basename(source).replace(/[\u0000-\u001f\u007f]/g, '_');
    return await store.write('file-' + randomUUID(), data, { kind: USER_FILE_KIND, name });
  } finally { data.fill(0); }
}

async function saveFileCopy(store, id, destination) {
  const key = store.requireKey();
  const record = await store.read(id);
  try {
    if (!record || record.kind !== USER_FILE_KIND || store.requireKey() !== key) fail('This protected file is not available.');
    await saveNewFile(destination, record.data);
    return { ok: true };
  } finally { record?.data.fill(0); }
}

function validateBackup(value) {
  const v = value?.vault;
  if (value?.format !== BACKUP || !HEX.test(value.mac || '') || v?.product !== 'NOVASVAUL' ||
    typeof v.manifest !== 'string' || v.manifest.length > 8192 || !Array.isArray(v.records) ||
    v.records.length > 2048 || !HEX.test(v.chain || '')) fail('This is not a supported NOVASVAULT backup.');
  let previous = '';
  let size = 0;
  for (const r of v.records) {
    if (!r || typeof r.file !== 'string' || !STORAGE.test(r.file) || r.file <= previous ||
      typeof r.sha256 !== 'string' || !HEX.test(r.sha256) || typeof r.envelope !== 'string') {
      fail('This backup contains invalid or repeated records.');
    }
    previous = r.file;
    size += Buffer.byteLength(r.envelope);
    if (size > MAX_BACKUP_BYTES || digest(r.envelope) !== r.sha256) fail('The backup is damaged or too large.');
  }
  if (digest(v.records.map((r) => r.sha256).join('\n')) !== v.chain) fail('This backup is incomplete.');
  return v;
}

async function makeBackup(store) {
  const key = store.requireKey();
  const listing = await store.list();
  if (listing.some((r) => r.corrupt)) fail('A damaged item needs attention before you can make a verified backup.');
  const seal = await store.seal();
  if (seal.records > 2048 || seal.items.reduce((sum, r) => sum + r.bytes, 0) > MAX_BACKUP_BYTES - 1024 * 1024) {
    fail('This vault is too large for a 96 MB backup in this version.');
  }
  const vault = await store.exportExit();
  if (store.requireKey() !== key) fail('The vault locked before the backup finished.');
  const payload = { format: BACKUP, mac: backupMAC(key, vault), vault };
  validateBackup(payload);
  const data = Buffer.from(JSON.stringify(payload) + '\n');
  if (data.length > MAX_BACKUP_BYTES) fail('This vault is too large for a 96 MB backup in this version.');
  return data;
}

async function ensureEmptyTarget(store) {
  try { await fs.lstat(store.root); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  fail('A vault or vault data is already on this device. Nothing was replaced.');
}

async function importBackup(store, backupPath, passphrase) {
  await ensureEmptyTarget(store);
  const data = await readBounded(backupPath, MAX_BACKUP_BYTES);
  let value;
  try { value = JSON.parse(data.toString('utf8')); }
  catch { fail('This backup could not be read.'); }
  const vault = validateBackup(value);
  const parent = path.dirname(store.root);
  const stage = await fs.mkdtemp(path.join(parent, '.nova-restore-'));
  const candidate = new VaultStore(stage, { maxRecordBytes: store.maxRecordBytes });
  try {
    await candidate.ensureDirectories();
    await fs.writeFile(candidate.manifestPath, vault.manifest, { flag: 'wx', mode: 0o600 });
    await candidate.unlock(passphrase);
    const supplied = Buffer.from(value.mac, 'hex');
    if (!timingSafeEqual(supplied, Buffer.from(backupMAC(candidate.requireKey(), vault), 'hex'))) {
      fail('This backup failed its integrity check. Nothing was restored.');
    }
    for (const record of vault.records) {
      await fs.writeFile(path.join(candidate.recordsDirectory, record.file), record.envelope, { flag: 'wx', mode: 0o600 });
    }
    const listing = await candidate.list();
    if (listing.length !== vault.records.length || listing.some((r) => r.corrupt)) {
      fail('One or more backup items could not be verified.');
    }
    candidate.lock();
    await ensureEmptyTarget(store);
    await fs.rename(candidate.root, store.root);
    return { records: listing.filter((r) => r.id !== 'runtime-state').length };
  } finally {
    candidate.lock();
    await fs.rm(stage, { force: true, recursive: true }).catch(() => {});
  }
}

async function saveNewNote(store, name, text) {
  if (typeof name !== 'string' || typeof text !== 'string' || !name.trim() || !text.trim() || name.length > 160) fail('Enter a title and a note.');
  return store.write('note-' + randomUUID(), text, { kind: USER_NOTE_KIND, name: name.trim() });
}

module.exports = { MAX_BACKUP_BYTES, readBounded, protectFile, saveFileCopy, suggestedName, saveNewFile, makeBackup, importBackup, saveNewNote };
