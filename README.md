# NOVASVAULT

A local desktop vault for private files and notes. No account or network connection is required. Start in the **Vault** tab, not the developer tools.

## Get started without a terminal

No public installer is available yet. Check [GitHub Releases](https://github.com/ItsNotAILABS/NOVASVAULT/releases) for future signed desktop builds.

If you already have the **Windows x64 preview ZIP**:

1. Choose **Extract All** and keep the extracted files together.
2. Open `NOVASVAULT.exe` from the extracted folder. You don’t need Node.js or an account.
3. Choose **Create vault** and try protecting a sample file. Use **Save encrypted backup** to test recovery before storing anything important.

The preview is unsigned, and native Windows launch and file dialogs have not been verified. Use sample files only; don’t bypass an operating-system security warning. macOS and Linux are build targets, not certified downloads.

## Protect something

1. Open NOVASVAULT and choose **Create vault**. Pick a unique passphrase, ideally four or more unrelated words, and keep it somewhere safe. NOVASVAULT cannot reset it.
2. Choose **Protect a file**, then select a document or photo (up to **16 MiB per file**). NOVASVAULT makes an encrypted copy. It does not move, delete or encrypt the original in place. You can also use **Write a note**.
3. Choose **Lock vault** to hide the item list and lock the vault. The app also locks after five minutes without vault activity, on screen lock or suspend where the OS reports it, and when the window closes.
4. To recover a file, unlock the vault and use **Save a copy**. Choose a new filename in the native file picker. This is an **unencrypted** copy, so keep it somewhere appropriate. Existing files are never overwritten.

## Back up and restore

While unlocked, choose **Save encrypted backup** and save the `.novavault` file on another drive. The same passphrase is required. Backups are limited to 96 MiB including encryption overhead (and 2,048 records). To verify a backup, open NOVASVAULT on a device with **no vault data**, select **Restore a backup**, enter the original passphrase and choose the file. The app authenticates the complete inventory and verifies each record before installing it. It never replaces existing vault data. Once imported, unlock and save a copy of a test item.

Existing NOVASVAUL installs keep their vault directory, encrypted record format and passphrase. Legacy notes appear alongside new items. The older exit JSON and CAPSULA export are not `.novavault` restore files. If you still have your original vault, open it and save a new encrypted backup. The **Advanced tools** panel retains CAPSULA export.

## Installers and testing

The desktop build targets a Windows installer (NSIS), a macOS disk image, and a Linux AppImage. An unsigned preview is for testing only; before public distribution sign the Windows installer, sign and notarize the macOS build, and run an install-and-restore smoke test on each target. A web page cannot unlock this vault and there is no iOS or Android build here.

For contributors, use Node.js 24 and run:

```sh
npm ci
npm test
npm start
npm run test:desktop # requires a desktop session (xvfb-run on headless Linux)
npm run package:preview
npm run package:windows-preview # private unsigned Windows x64 QA zip
# On the target operating system:
npm run package:desktop
```

The desktop runtime is isolated from the separate developer-only token forge in this repository. The build command never publishes by itself.

## Security boundaries

The app derives a key with scrypt and uses AES-256-GCM for file data and metadata. The key stays in the desktop main process while unlocked; the renderer receives only unlocked item names/metadata and the text of notes the user opens. The original file and exported plaintext copies are outside the protection boundary. There is no cloud sync, forgotten-passphrase recovery, secure deletion or protection from malware already controlling your OS account. This change is not an independent security audit. See [Electron’s security guidance](https://www.electronjs.org/docs/latest/tutorial/security) for the desktop runtime controls.
