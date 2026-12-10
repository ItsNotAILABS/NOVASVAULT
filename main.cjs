const { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, protocol, shell } = require('electron');
const fs = require('node:fs/promises');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { VaultStore, USER_FILE_KIND, USER_NOTE_KIND } = require('./lib/vault-store.cjs');
const { protectFile, saveFileCopy, saveNewFile, suggestedName, makeBackup, importBackup, saveNewNote } = require('./lib/desktop-vault.cjs');

const START = 'novaapp://local/index.html';
const SRC = path.join(__dirname, 'src');
const ASSETS = new Set(['/index.html', '/styles.css', '/renderer.js', '/mark.svg']);
protocol.registerSchemesAsPrivileged([{ scheme: 'novaapp', privileges: { standard: true, secure: true } }]);

// Keep the legacy desktop data directory even when the app gets a friendly install name.
const override = app.isPackaged ? path.join(app.getPath('appData'), 'novasvaul') : process.env.NOVASVAUL_PROFILE_DIR;
if (override && path.isAbsolute(override)) {
  mkdirSync(override, { recursive: true, mode: 0o700 });
  app.setPath('userData', override);
}
const profile = app.getPath('userData');
const vaultRoot = path.join(profile, 'vault');
const store = new VaultStore(vaultRoot);
const roots = new Set();
let home;
let mainWindow;
let queue = Promise.resolve();
let generation = 0;
let lockTimer;
const canceled = Object.freeze({ canceled: true });
const IDLE = 5 * 60_000;
const INTERNAL = 'application/vnd.novasvaul.runtime+json';

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function notPrivate(target) {
  let privatePath = profile;
  try { privatePath = await fs.realpath(profile); } catch {}
  if (inside(privatePath, target) || inside(profile, target)) throw new Error('Choose a location outside the vault’s private storage.');
  return target;
}

async function browsePath(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Choose a folder first.');
  const candidate = await notPrivate(await fs.realpath(input));
  if (![...roots].some((root) => inside(root, candidate))) throw new Error('Choose that folder in the file picker first.');
  return candidate;
}

function serialize(task) {
  const current = queue.then(task, task);
  queue = current.catch(() => {});
  return current;
}

function lock() {
  ++generation;
  clearTimeout(lockTimer);
  store.lock();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nova:locked');
}

function touch() {
  clearTimeout(lockTimer);
  if (store.key) lockTimer = setTimeout(lock, IDLE);
}

const checkSession = (epoch) => {
  if (generation !== epoch || !store.key) throw new Error('The vault locked. Unlock it and try again.');
};

function bind(name, fn, queued = true) {
  ipcMain.handle('nova:' + name, (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url !== START) {
      throw new Error('This window cannot access the vault.');
    }
    const task = () => fn(...args);
    return queued ? serialize(task) : task();
  });
}

function safeMetadata(records) {
  return records.filter((r) => r.corrupt || (r.id !== 'runtime-state' && r.kind !== INTERNAL))
    .map((r) => r.corrupt ? { corrupt: true } : {
      id: r.id, type: r.kind === USER_FILE_KIND ? 'file' : 'note',
      title: r.name || r.id, size: r.size, updatedAt: r.updatedAt
    });
}

async function issuedPath(candidate) {
  // Keep the original final path component for the regular-file and no-overwrite checks.
  const parent = await fs.realpath(path.dirname(candidate));
  return notPrivate(path.join(parent, path.basename(candidate)));
}

function registerIpc() {
  bind('status', async () => {
    const v = await store.status();
    return { initialized: v.initialized, unlocked: v.unlocked };
  });
  bind('initialize', async (a, b) => {
    if (a !== b) throw new Error('The passphrases don’t match.');
    if ((await store.status()).initialized) throw new Error('A vault is already on this device.');
    const epoch = generation;
    await store.initialize(a);
    if (epoch !== generation) { store.lock(); throw new Error('The vault locked. Unlock it to continue.'); }
    touch();
  });
  bind('unlock', async (pass) => {
    const epoch = generation;
    await store.unlock(pass);
    if (epoch !== generation) { store.lock(); throw new Error('The vault locked. Try unlocking again.'); }
    touch();
  });
  bind('lock', lock, false);
  bind('items', async () => {
    const epoch = generation;
    const items = safeMetadata(await store.list());
    checkSession(epoch);
    touch();
    return items;
  });
  bind('protect', async () => {
    const epoch = generation;
    checkSession(epoch);
    const picked = await dialog.showOpenDialog(mainWindow, { title: 'Choose a file to protect', properties: ['openFile'] });
    if (picked.canceled || !picked.filePaths[0]) return canceled;
    const file = await issuedPath(picked.filePaths[0]);
    checkSession(epoch);
    const result = await protectFile(store, file);
    touch();
    return { title: result.name, size: result.size };
  });
  bind('save-copy', async (id) => {
    const epoch = generation;
    checkSession(epoch);
    const item = safeMetadata(await store.list()).find((r) => r.id === id && r.type === 'file');
    if (!item) throw new Error('This protected file isn’t available.');
    const destination = await dialog.showSaveDialog(mainWindow, {
      title: 'Save an unencrypted copy', defaultPath: suggestedName(item.title)
    });
    if (destination.canceled || !destination.filePath) return canceled;
    const file = await issuedPath(destination.filePath);
    checkSession(epoch);
    const result = await saveFileCopy(store, id, file);
    touch();
    return result;
  });
  bind('create-note', async (title, text) => {
    const result = await saveNewNote(store, title, text);
    touch();
    return { title: result.name };
  });
  bind('read-note', async (id) => {
    const epoch = generation;
    const record = await store.read(id);
    try {
      checkSession(epoch);
      if (!record || record.id === 'runtime-state' || record.kind === INTERNAL || record.kind === USER_FILE_KIND) throw new Error('This note isn’t available.');
      touch();
      return { title: record.name || record.id, text: record.data.toString('utf8') };
    } finally { record?.data.fill(0); }
  });
  bind('backup', async () => {
    const epoch = generation;
    checkSession(epoch);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save your encrypted backup',
      defaultPath: 'NOVASVAULT-' + new Date().toISOString().slice(0, 10) + '.novavault',
      filters: [{ name: 'NOVASVAULT backup', extensions: ['novavault'] }]
    });
    if (result.canceled || !result.filePath) return canceled;
    const file = await issuedPath(result.filePath);
    checkSession(epoch);
    const data = await makeBackup(store);
    checkSession(epoch);
    await saveNewFile(file, data);
    touch();
    return { ok: true };
  });
  bind('restore', async (pass) => {
    if ((await store.status()).initialized) throw new Error('A vault already exists. Nothing was replaced.');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open a NOVASVAULT backup', properties: ['openFile'],
      filters: [{ name: 'NOVASVAULT backup', extensions: ['novavault'] }]
    });
    if (result.canceled || !result.filePaths[0]) return canceled;
    const data = await importBackup(store, await issuedPath(result.filePaths[0]), pass);
    return { ok: true, records: data.records };
  });
  bind('capsula', async () => {
    const epoch = generation;
    checkSession(epoch);
    const dest = await dialog.showSaveDialog(mainWindow, {
      title: 'Export to CAPSULA', defaultPath: 'novasvaul-capsule.json',
      filters: [{ name: 'CAPSULA JSON', extensions: ['json'] }]
    });
    if (dest.canceled || !dest.filePath) return canceled;
    const file = await issuedPath(dest.filePath);
    checkSession(epoch);
    const capsule = await store.exportCapsule();
    checkSession(epoch);
    await saveNewFile(file, JSON.stringify(capsule, null, 2) + '\n');
    touch();
    return { ok: true };
  });
  bind('home', () => home, false);
  bind('pick-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Browse a folder', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const chosen = await notPrivate(await fs.realpath(result.filePaths[0]));
    roots.add(chosen);
    return chosen;
  });
  bind('browse', async (requested) => {
    const directory = await browsePath(requested);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const visible = entries.filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isFile()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const parent = path.dirname(directory);
    const allowedParent = directory !== parent && [...roots].some((root) => inside(root, parent));
    return {
      directory, name: path.basename(directory) || directory,
      parent: allowedParent ? parent : null,
      entries: visible.slice(0, 1000).map((e) => ({ name: e.name, folder: e.isDirectory(), path: path.join(directory, e.name) })),
      capped: visible.length > 1000
    };
  }, false);
  bind('show-file', async (input) => {
    const target = await browsePath(input);
    if (!(await fs.stat(target)).isFile()) throw new Error('This file is no longer available.');
    shell.showItemInFolder(target);
    return { ok: true };
  }, false);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1150, height: 810, minWidth: 420, minHeight: 580,
    backgroundColor: '#0c1010', title: 'NOVASVAULT', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  mainWindow.on('closed', () => { mainWindow = null; lock(); });
  mainWindow.loadURL(START);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    protocol.handle('novaapp', (request) => {
      const u = new URL(request.url);
      if (u.hostname !== 'local' || u.search || !ASSETS.has(u.pathname) || request.method !== 'GET') return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(path.join(SRC, u.pathname.slice(1))).href);
    });
    home = await fs.realpath(app.getPath('home'));
    roots.add(home);
    await fs.mkdir(vaultRoot, { recursive: true, mode: 0o700 });
    registerIpc();
    powerMonitor.on('lock-screen', lock);
    powerMonitor.on('suspend', lock);
    createWindow();
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', lock);
}
