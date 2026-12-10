const assert=require('node:assert/strict');
const { _electron }=require('playwright-core');
const {mkdtemp,writeFile,readFile,mkdir,rm}=require('node:fs/promises');
const path=require('node:path');
const repo=path.resolve(__dirname,'..');
const os=require('node:os');
const exe=process.env.NOVA_TEST_BIN || require('electron');
const packaged=Boolean(process.env.NOVA_TEST_BIN);
const pass='four shores keep winter quiet';
const sourceBytes=Buffer.from([0xff,0xc0,0,37,1,17,0x95,0,24]);

async function main(){
  const d=await mkdtemp(path.join(os.tmpdir(),'novavault-qa-'));
  const source=path.join(d,'Vacation & receipts.bin');
  const output=path.join(d,'restored.bin');
  const backup=path.join(d,'test.novavault');
  await writeFile(source,sourceBytes);
  const errors=[];
  const sessions=[];
  async function launch(name){
    const prof=path.join(d,name);
    await mkdir(prof,{recursive:true});
    const app=await _electron.launch({ executablePath:exe, args:[...(packaged?[]:[repo]),...(process.env.NOVA_QA_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),'--disable-dev-shm-usage'], env:{...process.env,NOVASVAUL_PROFILE_DIR:prof,XDG_CONFIG_HOME:prof}, timeout:25000 });
    sessions.push(app);
    const page=await app.firstWindow();
    page.on('pageerror',e=>errors.push(e.message));
    await page.getByLabel('Passphrase',{exact:true}).waitFor({state:'visible'});
    return {app,page};
  }
  async function dialogAnswers(app, payload){
    await app.evaluate(({ dialog },p)=>{
      dialog.showOpenDialog=async()=>p.open?{canceled:false,filePaths:[p.open]}:{canceled:true,filePaths:[]};
      dialog.showSaveDialog=async()=>p.save?{canceled:false,filePath:p.save}:{canceled:true};
    },payload);
  }
  async function secret(page,value){await page.getByLabel('Passphrase',{exact:true}).fill(value);}
  async function waitText(page,value){
    await page.getByText(value,{exact:false}).first().waitFor({state:'visible'});
  }
  try{
    const {app,page}=await launch('origin');
    assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
    const controls=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
    assert.equal(controls.contextIsolation,true);
    assert.equal(controls.sandbox,true);
    if (process.env.NOVA_QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.NOVA_QA_SCREENSHOTS,'NOVASVAULT-first-run.png')});
    await secret(page,pass);
    await page.getByLabel('Repeat passphrase').fill('a mismatched passphrase');
    await page.getByRole('button',{name:'Create vault',exact:true}).click();
    await waitText(page,'The passphrases don’t match.');
    await page.getByLabel('Repeat passphrase').fill(pass);
    await page.getByRole('button',{name:'Create vault',exact:true}).click();
    await page.getByRole('heading',{name:'Your protected items'}).waitFor();
    await dialogAnswers(app,{});
    await page.getByRole('button',{name:'Protect a file'}).click();
    await waitText(page,'Room for what matters.');
    await dialogAnswers(app,{open:source});
    await page.getByRole('button',{name:'Protect a file'}).click();
    await waitText(page,'Your original file was not moved or deleted.');
    await page.getByText(path.basename(source),{exact:true}).waitFor();
    assert.deepEqual(await readFile(source),sourceBytes);
    await page.getByRole('button',{name:'Write a note'}).click();
    await page.getByRole('textbox',{name:'Title',exact:true}).fill('Private travel note');
    await page.getByRole('textbox',{name:'Note',exact:true}).fill('Sample private text for desktop tests');
    await page.getByRole('button',{name:'Save encrypted note'}).click();
    await waitText(page,'Encrypted note saved.');
    await page.getByRole('button',{name:'Read note Private travel note'}).click();
    await waitText(page,'Sample private text for desktop tests');
    await app.evaluate(({powerMonitor})=>powerMonitor.emit('lock-screen'));
    await page.getByRole('heading',{name:'Unlock your vault'}).waitFor();
    assert.equal(await page.getByText('Sample private text for desktop tests').count(),0);
    assert.equal(await page.getByText(path.basename(source),{exact:true}).count(),0);
    await secret(page,'definitely the wrong passphrase');
    await page.getByRole('button',{name:'Unlock vault',exact:true}).click();
    await waitText(page,'The passphrase didn’t unlock this vault.');
    await secret(page,pass);
    await page.getByRole('button',{name:'Unlock vault',exact:true}).click();
    await page.getByRole('heading',{name:'Your protected items'}).waitFor();
    await dialogAnswers(app,{save:backup});
    await page.getByRole('button',{name:'Save encrypted backup'}).click();
    await waitText(page,'Encrypted backup saved.');
    assert.doesNotMatch(await readFile(backup,'utf8'),/Vacation & receipts|Sample private text/);
    if (process.env.NOVA_QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.NOVA_QA_SCREENSHOTS,'NOVASVAULT-protected-items.png')});
    await page.getByRole('button',{name:'Files on this device'}).click();
    await dialogAnswers(app,{open:d});
    await page.getByRole('button',{name:'Choose folder'}).click();
    await page.getByText(path.basename(source),{exact:true}).waitFor();
    await page.getByRole('searchbox',{name:'Filter this folder'}).fill('test.novavault');
    await page.getByText('test.novavault',{exact:true}).waitFor();
    assert.equal(await page.getByText(path.basename(source),{exact:true}).count(),0);
    await app.close();
    const {app:recovered,page:p}=await launch('restored');
    await p.getByRole('button',{name:'Restore a backup'}).click();
    await p.getByLabel('Original passphrase').fill('mistaken words to deny');
    await dialogAnswers(recovered,{open:backup});
    await p.getByRole('button',{name:'Choose backup file'}).click();
    await waitText(p,'The passphrase didn’t unlock this vault.');
    await p.getByLabel('Original passphrase').fill(pass);
    await p.getByRole('button',{name:'Choose backup file'}).click();
    await waitText(p,'Backup restored.');
    await secret(p,pass);
    await p.getByRole('button',{name:'Unlock vault',exact:true}).click();
    await p.getByText(path.basename(source),{exact:true}).waitFor();
    await dialogAnswers(recovered,{save:source});
    await p.getByRole('button',{name:'Save a copy of '+path.basename(source)}).click();
    await waitText(p,'That file already exists.');
    assert.deepEqual(await readFile(source),sourceBytes);
    await dialogAnswers(recovered,{save:output});
    await p.getByRole('button',{name:'Save a copy of '+path.basename(source)}).click();
    await waitText(p,'Saved an unencrypted copy');
    assert.deepEqual(await readFile(output),sourceBytes);
    await p.getByRole('button',{name:'Lock vault',exact:true}).click();
    await p.getByRole('heading',{name:'Unlock your vault'}).waitFor();
    assert.equal(await p.getByText(path.basename(source),{exact:true}).count(),0);
    assert.deepEqual(errors,[]);
    console.log('Desktop E2E passed: real Electron IPC, filesystem, encryption, fresh-profile backup restore, lock purge and no-overwrite. Native dialogs had only their return values supplied by the test.');
  } finally {
    await Promise.all(sessions.map(app=>app.close().catch(()=>{})));
    await rm(d,{recursive:true,force:true}).catch(()=>{});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
