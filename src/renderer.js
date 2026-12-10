'use strict';
const $ = (id) => document.getElementById(id);
const api = window.nova;
let status = { initialized: false, unlocked: false };
let mode = 'create';
let busy = false;
let lockEpoch = 0;
let browseState;
let browseGeneration = 0;
let view = 'vault';

function show(id, visible) { $(id).hidden = !visible; }
function text(id, value) { $(id).textContent = value; }
function message(content, error = false) {
  text('banner', content);
  $('banner').toggleAttribute('data-error', error);
  show('banner', Boolean(content));
}
function userError(error) {
  const msg = String(error?.message ?? '').replace(/^Error invoking remote method '[^']+': (?:Error|TypeError|RangeError): /, '');
  if (/ENOENT/.test(msg)) return 'That file or folder is no longer available.';
  if (/EACCES|EPERM/.test(msg)) return 'This folder does not allow that action. Try another folder.';
  if (/Unable to unlock vault/.test(msg)) return 'The passphrase didn’t unlock this vault. Check it and try again.';
  if (/not initialized/.test(msg)) return 'Create a vault first.';
  if (/^[A-Z][A-Z_]+:/.test(msg)) return 'The action could not be completed on this device.';
  return msg || 'Something went wrong. Please try again.';
}

function setBusy(value) {
  busy = value;
  for (const button of document.querySelectorAll('button:not(#tab-vault):not(#tab-browse):not(#lock)')) button.disabled = value;
  if (!busy && !browseState?.parent) $('browse-up').disabled = true;
}
async function action(task, errorId) {
  if (busy) return;
  setBusy(true);
  message('');
  if (errorId) show(errorId, false);
  try { await task(); }
  catch (error) {
    if (errorId && !$(errorId).parentElement.closest('[hidden]')) { text(errorId, userError(error)); show(errorId, true); }
    else message(userError(error), true);
  } finally { setBusy(false); }
}
function applyState() {
  show('loading', false);
  show('gate-panel', !status.unlocked);
  show('collection', status.unlocked);
  show('backup-panel', status.unlocked);
  show('advanced', status.unlocked);
  $('badge').dataset.open = String(status.unlocked);
  text('badge-text', status.unlocked ? 'Unlocked' : status.initialized ? 'Locked' : 'On this device');
  $('hero').classList.toggle('compact', status.initialized);
  text('vault-heading', status.unlocked ? 'Your vault.' : status.initialized ? 'Private by design.' : 'Keep it to yourself.');
  text('hero-sub', status.unlocked ? 'Encrypted here on this device. Original files stay where they are.' :
    'Protect copies of important files and notes with a passphrase. No account, no upload.');
  if (status.unlocked) return;
  $('vault-items').replaceChildren();
  if (status.initialized) mode = 'unlock';
  else if (mode !== 'restore') mode = 'create';
  const isCreate = mode === 'create';
  const isRestore = mode === 'restore';
  text('gate-title', isCreate ? 'Create your vault' : isRestore ? 'Restore an encrypted backup' : 'Unlock your vault');
  text('gate-help', isCreate ? 'Choose a passphrase you can remember. Try four unrelated words or a password manager.' :
    isRestore ? 'Enter the original passphrase, then choose your .novavault backup file. Existing vaults are never replaced.' :
    'Enter your passphrase to see your protected files and notes.');
  text('pass-label', isRestore ? 'Original passphrase' : 'Passphrase');
  text('pass-hint', isCreate ? 'At least 12 characters. A lost passphrase cannot be reset.' :
    'There’s no passphrase reset. Keep your passphrase somewhere safe.');
  text('gate-submit', isCreate ? 'Create vault' : isRestore ? 'Choose backup file' : 'Unlock vault');
  show('confirm-wrap', isCreate);
  $('confirm').required = isCreate;
  $('passphrase').autocomplete = isCreate ? 'new-password' : 'current-password';
  show('restore-mode', !status.initialized);
  text('restore-mode', isRestore ? 'Back to setup' : 'Restore a backup');
}
function clearNote() {
  if ($('note-dialog').open) $('note-dialog').close();
  $('note-form').reset();
  text('note-reader', '');
  show('note-error', false);
}
function clearPrivateSurface() {
  ++lockEpoch;
  clearNote();
  $('gate-form').reset();
  $('vault-items').replaceChildren();
  status.unlocked = false;
  applyState();
}

function node(tag, value, cls) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (cls) item.className = cls;
  return item;
}
function btn(label, fn, className = 'secondary') {
  const item = node('button', label, className);
  item.type = 'button';
  item.disabled = busy;
  item.onclick = fn;
  return item;
}
function size(n) {
  if (n < 1024) return n + ' B';
  return (n < 1048576 ? n / 1024 : n / 1048576).toFixed(1) + (n < 1048576 ? ' KB' : ' MB');
}
function renderItems(items, epoch) {
  if (epoch !== lockEpoch || !status.unlocked) return;
  const list = $('vault-items');
  list.replaceChildren();
  show('empty', items.length === 0);
  for (const item of items) {
    const entry = node('li');
    const description = node('div', undefined, 'item-main');
    if (item.corrupt) {
      description.append(node('strong', 'A protected item could not be read.'));
      description.append(node('small', 'It was not changed.'));
    } else {
      description.append(node('strong', item.title));
      description.append(node('small', (item.type === 'file' ? 'File' : 'Note') + ' · ' + size(item.size)));
      if (item.type === 'file') {
        const save = btn('Save a copy', () => action(async () => {
          const result = await api.saveCopy(item.id);
          if (!result.canceled) message('Saved an unencrypted copy to the location you chose. The protected copy remains in your vault.');
        }));
        save.setAttribute('aria-label', 'Save a copy of ' + item.title);
        entry.append(description, save);
      } else {
        const open = btn('Read note', () => action(async () => {
          const captured = lockEpoch;
          const note = await api.readNote(item.id);
          if (captured !== lockEpoch || !status.unlocked) return;
          clearNote();
          text('note-heading', note.title);
          text('note-reader', note.text);
          show('note-reader', true);
          show('note-editor', false);
          show('note-save', false);
          $('note-dialog').showModal();
          $('note-close').focus();
        }));
        open.setAttribute('aria-label', 'Read note ' + item.title);
        entry.append(description, open);
      }
    }
    if (!entry.firstChild) entry.append(description);
    list.append(entry);
  }
}
async function refresh() {
  const epoch = lockEpoch;
  const next = await api.status();
  if (epoch !== lockEpoch) return;
  status = next;
  applyState();
  if (next.unlocked) renderItems(await api.items(), epoch);
}

$('gate-form').onsubmit = (event) => {
  event.preventDefault();
  if (busy) return;
  const pass = $('passphrase').value;
  const confirmation = $('confirm').value;
  const operation = mode;
  return action(async () => {
    if (operation === 'create' && pass !== confirmation) throw new Error('The passphrases don’t match.');
    $('gate-form').reset();
    if (operation === 'restore') {
      const result = await api.restore(pass);
      if (result.canceled) return;
      await refresh();
      message('Backup restored. Unlock it with your original passphrase.');
    } else {
      if (operation === 'create') await api.initialize(pass, confirmation);
      else await api.unlock(pass);
      await refresh();
      if (status.unlocked) $('protect').focus();
    }
  }, 'gate-error');
};
$('restore-mode').onclick = () => {
  mode = mode === 'restore' ? 'create' : 'restore';
  $('gate-form').reset();
  message('');
  show('gate-error', false);
  applyState();
  $('passphrase').focus();
};
$('lock').onclick = async () => {
  try { await api.lock(); message('Vault locked.'); }
  catch (error) { message(userError(error), true); }
};
$('protect').onclick = () => action(async () => {
  const result = await api.protect();
  if (result.canceled) return;
  await refresh();
  if (status.unlocked) message('Protected a copy. Your original file was not moved or deleted.');
});
$('backup').onclick = () => action(async () => {
  const result = await api.backup();
  if (!result.canceled) message('Encrypted backup saved. Keep a copy on another drive and keep your passphrase safe.');
});
$('capsula').onclick = () => action(async () => {
  const result = await api.exportCapsula();
  if (!result.canceled) message('CAPSULA export saved.');
});
$('new-note').onclick = () => {
  clearNote();
  text('note-heading', 'Write a private note');
  show('note-reader', false);
  show('note-editor', true);
  show('note-save', true);
  $('note-dialog').showModal();
  $('note-title').focus();
};
$('note-close').onclick = clearNote;
$('note-dialog').addEventListener('close', () => { $('note-form').reset(); text('note-reader', ''); show('note-error', false); });
$('note-form').onsubmit = (event) => {
  event.preventDefault();
  return action(async () => {
    await api.createNote($('note-title').value, $('note-body').value);
    clearNote();
    await refresh();
    message('Encrypted note saved.');
  }, 'note-error');
};

function renderBrowse() {
  if (!browseState) return;
  const filter = $('browse-filter').value.trim().toLocaleLowerCase();
  const items = browseState.entries.filter((entry) => entry.name.toLocaleLowerCase().includes(filter));
  text('browse-name', browseState.name);
  $('browse-up').disabled = !browseState.parent;
  text('browse-info', items.length + (items.length === 1 ? ' item' : ' items') +
    (browseState.capped ? ' shown. This view is limited to the first 1,000 items.' : ''));
  const list = $('browse-items');
  list.replaceChildren();
  for (const item of items) {
    const row = node('li');
    const name = node('div', undefined, 'item-main');
    name.append(node('strong', item.name), node('small', item.folder ? 'Folder' : 'File'));
    const control = btn(item.folder ? 'Open folder' : 'Show in folder', () => {
      if (item.folder) browse(item.path);
      else api.showFile(item.path).catch((error) => message(userError(error), true));
    });
    control.setAttribute('aria-label', (item.folder ? 'Open folder ' : 'Show in folder ') + item.name);
    row.append(name, control);
    list.append(row);
  }
}
async function browse(path) {
  const epoch = ++browseGeneration;
  try {
    const result = await api.browse(path);
    if (epoch !== browseGeneration) return;
    browseState = result;
    $('browse-filter').value = '';
    renderBrowse();
  } catch (error) { if (epoch === browseGeneration) message(userError(error), true); }
}
function select(section) {
  view = section;
  message('');
  show('vault', view === 'vault');
  show('browse-panel', view === 'browse');
  for (const item of ['vault', 'browse']) {
    if (view === item) $('tab-' + item).setAttribute('aria-current', 'page');
    else $('tab-' + item).removeAttribute('aria-current');
  }
  if (view === 'browse' && !browseState) api.home().then((home) => browse(home)).catch((error) => message(userError(error), true));
}
$('tab-vault').onclick = () => select('vault');
$('tab-browse').onclick = () => select('browse');
$('browse-filter').oninput = renderBrowse;
$('browse-up').onclick = () => { if (browseState?.parent) browse(browseState.parent); };
$('browse-pick').onclick = () => action(async () => {
  const folder = await api.pickFolder();
  if (folder) await browse(folder);
});

if (!api) {
  text('loading', 'Open NOVASVAULT as a desktop app to use the local vault.');
  setBusy(true);
  $('tab-browse').disabled = true;
} else {
  api.onLock(() => {
    clearPrivateSurface();
    if (view === 'vault') $('passphrase').focus();
    message('Vault locked.');
  });
  refresh().catch((error) => { show('loading', false); message(userError(error), true); });
}
