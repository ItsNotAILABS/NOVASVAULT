const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const read = (p) => fs.readFile(path.resolve(__dirname, '..', p), 'utf8');

test('desktop app has a local UI and a context-isolated bridge', async () => {
  for (const f of ['main.cjs', 'preload.cjs', 'lib/vault-store.cjs', 'lib/desktop-vault.cjs', 'src/index.html', 'src/styles.css', 'src/renderer.js', 'src/mark.svg']) assert.ok((await read(f)).length);
  const main = await read('main.cjs');
  assert.match(main, /contextIsolation: true, nodeIntegration: false, sandbox: true/);
  assert.match(main, /event\.senderFrame\.url !== START/);
  assert.match(main, /app\.requestSingleInstanceLock/);
  assert.match(main, /powerMonitor\.on\('suspend', lock\)/);
  assert.match(main, /contents\.setWindowOpenHandler/);
  assert.match(main, /path.join\(app.getPath\('appData'\), 'novasvaul'\)/);
  assert.match(main, /mkdirSync\(override[\s\S]*app.setPath\('userData', override\)/);
  assert.match(main, /const START = 'novaapp:\/\/local\/index.html'/);
});
test('first-run user can create, lock, protect, back up and restore in the desktop UI', async () => {
  const html = await read('src/index.html');
  for (const label of ['Files on this device', 'Create vault', 'Protect a file', 'Lock vault', 'Restore a backup', 'Save encrypted backup', 'Export to CAPSULA']) assert.ok(html.includes(label), label);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /Passphrase/);
  assert.match(html, /cannot be reset/);
  assert.doesNotMatch(await read('src/renderer.js'), /innerHTML|outerHTML|insertAdjacentHTML/);
});
