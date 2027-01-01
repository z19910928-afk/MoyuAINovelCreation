'use strict';

// Keep a real install, network access and application settings out of these
// races. Run the desktop entry's handlers with a deferred, inert installer.
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

function fixture({cancel=false, stopped=true, startup=false, unapplied=false, disabled='',
    profile, preview=false, enabled='', session=profile, filesystem=fs, platform='darwin',
    locked=true, versions={electron:'44.9.0',chrome:'152.0.7977.167'}}={}) {
  const directory = path.resolve(__dirname,'../desktop');
  const source = fs.readFileSync(path.join(directory,'main.cjs'),'utf8');
  const calls = [];
  const ready = Promise.withResolvers();
  const service = Promise.withResolvers();
  const done = Promise.withResolvers();
  const navigation = Promise.withResolvers();
  const editor = Promise.withResolvers();
  const updater = {
    takeUnappliedUpdate(){calls.push('check previous install');return unapplied;},
    startAutoSchedule(){calls.push('schedule');},
    prepareInstall:()=>ready.promise,
    stopAutoSchedule(){},
    getStatus:()=>({state:'downloaded'}),
  };
  const app = Object.assign(new EventEmitter(), {
    commandLine:{
      getSwitchValue:key=>{if (key==='enable-features') return enabled; assert.equal(key,'disable-features');return disabled;},
      appendSwitch:(key,value)=>{assert.equal(key,'disable-features');disabled=value;},
    },
    getVersion:()=>'0.1.7',getPath:key=>(key==='sessionData'? session : profile)||directory, setPath(){}, setName(){}, requestSingleInstanceLock:()=>locked,
    whenReady:()=>new Promise(()=>{}), exit:code=>done.resolve(code),
    quit(){this.emit('before-quit',{preventDefault(){}});},
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      if (platform === 'win32') assert.deepEqual([options.width, options.height, options.minWidth, options.minHeight], [1024, 720, 1024, 720]);
      this.webContents = Object.assign(new EventEmitter(), {setWindowOpenHandler(){}});
    }
    loadURL(){
      this.webContents.executeJavaScript=()=>{calls.push('probe');return editor.promise;};
      return startup ? navigation.promise : Promise.resolve();
    }
    show(){calls.push('show');}
    destroy(){calls.push('destroy');this.emit('closed');app.emit('window-all-closed');}
    isDestroyed(){return false;}
    close(){
      calls.push('close');
      if (cancel) {
        this.webContents.emit('will-prevent-unload',{preventDefault(){throw Error('cancel ignored');}});
        return;
      }
      this.emit('closed');
      app.emit('window-all-closed');
    }
  }
  const runtime = {...require('../desktop/runtime.cjs'),stopLocalService:()=>service.promise};
  const electron = {app,BrowserWindow,screen:platform === 'win32' ? {getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1024,height:720}})} : undefined,protocol:{registerSchemesAsPrivileged(){}},
    dialog:{showMessageBoxSync:()=>0,showErrorBox:()=>calls.push('warning'),
      showMessageBox:async()=>{calls.push('unapplied');}}};
  const modules = {'electron':electron,'node:path':path,'node:fs':filesystem,'node:child_process':{},
    './runtime.cjs':runtime,'./updater.cjs':{},'../package.json':{moyuLocalPreview:preview}};
  const context = vm.createContext({__dirname:directory,process:{argv:[],platform,versions},installStub:updater,
    require:id=>{assert(Object.hasOwn(modules,id));return modules[id];},
    setTimeout:(fn,delay)=>{
      if (delay===45000) context.deadline=fn;
      else {assert.equal(delay,80);context.prompt=fn;}
      return fn;
    },
    clearTimeout:fn=>{if (context.deadline===fn) context.deadline=null;}});
  const started = vm.runInContext(source+'\nupdater=installStub;'+
    (startup ? 'startEditor();' : 'startupComplete=true;createWindow();'),context);
  return {
    disabled,navigation,editor,started,deadline:()=>context.deadline,
    calls,quit:()=>app.quit(),begin:()=>vm.runInContext('beginPreparedInstall()',context),
    trigger:()=>context.prompt?.(),
    prepared:()=>ready.resolve({status:{state:'installing'},launch:()=>calls.push('launch'),rollback:()=>calls.push('rollback')}),
    finish:()=>{service.resolve({clean:stopped,confirmed:stopped});return done.promise;},
  };
}

test('the editor skips web performance reporting without replacing unrelated launch flags',()=>{
  const name='DeclarativePerformanceObserver';
  assert.equal(fixture().disabled,name);
  assert.equal(fixture({disabled:'ExampleA,ExampleB'}).disabled,'ExampleA,ExampleB,'+name);
  assert.equal(fixture({disabled:name+',ExampleB'}).disabled,name+',ExampleB');
});

test('only a fresh offline Mac preview can skip the redirect database and retains older records', t => {
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'moyu-local-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const run=(options={})=>fixture({profile:dir,preview:true,...options}).disabled.split(',');
  const marker=path.join(dir,'.moyu-local-only-v1');
  const skipped='DIPS', standard='DeclarativePerformanceObserver';
  assert.deepEqual(run({preview:false}),[standard]);
  assert.deepEqual(run({platform:'win32'}),[standard]);
  assert.deepEqual(run({enabled:'DIPS'}),[standard]);
  assert.deepEqual(run({session:path.join(dir,'elsewhere')}),[standard]);
  assert.deepEqual(run({filesystem:{}}),[standard]);
  assert.deepEqual(run({versions:{}}),[standard]);
  assert.deepEqual(run({versions:{electron:'44.9.1',chrome:'152.0.7977.167'}}),[standard]);
  assert.deepEqual(run({versions:{electron:'44.9.0',chrome:'153.0.0.0'}}),[standard]);
  assert.deepEqual(run({locked:false}),['']);
  assert.deepEqual(fs.readdirSync(dir),[]);
  const old=path.join(dir,'moyu.sqlite3');
  fs.writeFileSync(old,'preserve');
  assert.deepEqual(run(),[standard]);
  assert.equal(fs.readFileSync(old,'utf8'),'preserve');
  assert.ok(!fs.existsSync(marker));
  fs.unlinkSync(old);
  fs.writeFileSync(marker,'');
  assert.deepEqual(run(),[standard]);
  fs.writeFileSync(marker,'Moyu-Preview-R3 local editor v0\n');
  assert.deepEqual(run(),[standard]);
  assert.equal(fs.readFileSync(marker,'utf8'),'Moyu-Preview-R3 local editor v0\n');
  fs.unlinkSync(marker);
  fs.writeFileSync(path.join(dir,'SingletonLock'),'locked');
  const raceFile=path.join(dir,'DIPS-journal');
  const racing={...fs,writeFileSync(...args){
    fs.writeFileSync(...args);
    fs.writeFileSync(raceFile,'older copy');
  }};
  assert.deepEqual(run({filesystem:racing}),[standard]);
  assert.equal(fs.readFileSync(raceFile,'utf8'),'older copy');
  fs.unlinkSync(raceFile);
  fs.unlinkSync(marker);
  assert.deepEqual(run({disabled:'ExampleA'}),['ExampleA',standard,skipped]);
  assert.ok(fs.lstatSync(marker).isFile());
  const part=path.join(dir,'Partitions','moyu');
  fs.mkdirSync(part,{recursive:true});
  const drafts=path.join(part,'Local Storage');
  fs.writeFileSync(drafts,'drafts');
  assert.deepEqual(run({disabled:standard}),[standard,skipped]);
  assert.deepEqual(run({disabled:skipped}),[skipped,standard]);
  for (const base of [dir,part]) {
    for (const file of ['DIPS','DIPS-wal','DIPS-shm','DIPS-journal','dips']) {
      const record=path.join(base,file);
      fs.writeFileSync(record,'prior-version');
      assert.deepEqual(run(),[standard]);
      assert.equal(fs.readFileSync(record,'utf8'),'prior-version');
      fs.unlinkSync(record);
    }
  }
  assert.equal(fs.readFileSync(drafts,'utf8'),'drafts');
  fs.renameSync(part,part+'.original');
  fs.writeFileSync(part,'unexpected file');
  assert.deepEqual(run(),[standard]);
  if (process.platform!=='win32') {
    fs.unlinkSync(part);
    fs.symlinkSync(part+'.original',part);
    assert.deepEqual(run(),[standard]);
  }
});

test('a late installer honours both a cancelled close and a quit already in progress',async()=>{
  for (const cancel of [false,true]) {
    const f = fixture({cancel});
    const pending = f.begin();
    f.quit();
    f.prepared();
    assert.equal((await pending).ok,false);
    f.trigger();
    if (!cancel) assert.equal(await f.finish(),0);
    assert.deepEqual(f.calls,['close','rollback']);
  }
});

test('a prepared installer runs once, only after a confirmed normal service exit',async()=>{
  for (const stopped of [false,true]) {
    const f = fixture({stopped});
    const pending = f.begin();
    f.prepared();
    assert.equal((await pending).ok,true);
    f.trigger();
    f.quit();
    assert.deepEqual(f.calls,['close']);
    assert.equal(await f.finish(),stopped?0:1);
    assert.deepEqual(f.calls,stopped?['close','launch']:['close','rollback','warning']);
  }
});

test('the startup deadline covers a stalled page and stalled editor initialization',async()=>{
  for (const pageLoaded of [false,true]) {
    const f=fixture({startup:true,unapplied:true});
    assert.equal((await f.begin()).ok,false);
    if (pageLoaded) {
      f.navigation.resolve();
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(f.calls,['probe']);
    }
    f.deadline()();
    await f.started;
    assert.equal(f.deadline(),null);
    assert.equal(await f.finish(),1);
    // A late result must not reopen the window or consume an update notice.
    f.navigation.resolve();
    f.editor.resolve(true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.calls,[...(pageLoaded?['probe']:[]),'warning','destroy']);
  }
});

test('a successful startup clears the deadline before showing the editor and any notice',async()=>{
  for (const unapplied of [false,true]) {
    const f=fixture({startup:true,unapplied,cancel:true});
    f.navigation.resolve();
    f.editor.resolve(true);
    await f.started;
    assert.equal(f.deadline(),null);
    f.quit();
    assert.deepEqual(f.calls,['probe','show','check previous install',...(unapplied?['unapplied']:[]),'schedule','close']);
  }
});

test('an unapplied install is reported once on the original version and leaves staging intact',t=>{
  const {createDesktopUpdater}=require('../desktop/updater.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'moyu-updater-status-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const prefsFile=path.join(dir,'updater-prefs.json');
  const staging=path.join(dir,'updates');
  fs.mkdirSync(staging);
  const previous={pendingAppliedFrom:'0.1.7',pendingAppliedTo:'0.1.8',autoCheckEnabled:false};
  const open=(version,packaged=true)=>createDesktopUpdater({
    currentVersion:version,userDataDir:dir,packaged,platform:'win32',arch:'x64',
  });
  fs.writeFileSync(prefsFile,JSON.stringify(previous));
  assert.equal(open('0.1.7',false).takeUnappliedUpdate(),false);
  assert.equal(open('0.1.6').takeUnappliedUpdate(),false);
  const original=open('0.1.7');
  assert.equal(original.getStatus().just_updated_to,'');
  assert.deepEqual(JSON.parse(fs.readFileSync(prefsFile,'utf8')),previous);
  assert.equal(original.takeUnappliedUpdate(),true);
  assert.equal(original.takeUnappliedUpdate(),false);
  assert.equal(open('0.1.7').takeUnappliedUpdate(),false);
  assert.equal(fs.existsSync(staging),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(prefsFile,'utf8')),{autoCheckEnabled:false,autoDownloadEnabled:true});
  fs.writeFileSync(prefsFile,JSON.stringify(previous));
  const updated=open('0.1.8');
  assert.equal(updated.takeUnappliedUpdate(),false);
  assert.equal(updated.getStatus().just_updated_to,'0.1.8');
});

test('both detached installers report a still-running parent before any replacement',()=>{
  const {MAC_SWAP_SCRIPT,WIN_UPDATE_SCRIPT}=require('../desktop/updater.cjs');
  const macWait=MAC_SWAP_SCRIPT.slice(MAC_SWAP_SCRIPT.indexOf('WAIT_COUNT=0'),MAC_SWAP_SCRIPT.indexOf('rm -rf'));
  const winWait=WIN_UPDATE_SCRIPT.slice(WIN_UPDATE_SCRIPT.indexOf('for ($i'),WIN_UPDATE_SCRIPT.indexOf('Start-Process'));
  assert.match(macWait,/WAIT_COUNT.*-ge 100[\s\S]+exit 2/);
  assert.doesNotMatch(macWait,/exit 0/);
  assert.match(winWait,/Get-Process -Id \$parentPid .*\{ exit 2 \}/);
  assert.doesNotMatch(winWait,/exit 0/);
});

async function openingService({missingPipes = false} = {}) {
  // Only inert pipes and a stubbed fetch. No Electron, OS process or filesystem writes.
  const {PassThrough} = require('node:stream');
  const directory = path.resolve(__dirname, '../desktop');
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    pid: missingPipes ? undefined : 42, exitCode:missingPipes?-2:null,
    stdin: new EventEmitter(),
    stdout: missingPipes ? null : new PassThrough(),
    stderr: missingPipes ? null : new PassThrough(),
  });
  child.stdin.end = () => {calls.push('end');};
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, setName(){}, setPath(){}, getPath:()=>directory,
    requestSingleInstanceLock:()=>true, whenReady:()=>Promise.resolve(),
    commandLine:{getSwitchValue:()=>'', appendSwitch(){}},
    quit(){this.emit('before-quit',{preventDefault(){}});},
    exit(code){calls.push('exit '+code);},
  });
  const electron = {
    app, protocol:{registerSchemesAsPrivileged(){}},
    Menu:{buildFromTemplate(){},setApplicationMenu(){}},
    dialog:{showErrorBox:()=>calls.push('warning')},
    session:{fromPartition:()=>({fetch(){calls.push('health'); return new Promise(()=>{});}})},
  };
  const modules = {
    'electron':electron, 'node:path':path, 'node:fs':{mkdirSync(){}},
    'node:child_process':{spawn(){calls.push('spawn');return child;}},
    './runtime.cjs':require('../desktop/runtime.cjs'), './updater.cjs':{},
    '../package.json':{moyuLocalPreview:true},
  };
  let deadline;
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'main.cjs'), 'utf8'), {
    __dirname:directory, process:{argv:[],platform:'win32',env:{},resourcesPath:directory},
    require:id=>{assert(Object.hasOwn(modules,id));return modules[id];}, AbortSignal,
    setTimeout(fn,delay){assert.equal(delay,60000);deadline=fn;return fn;},
    clearTimeout(fn){if (fn===deadline) deadline=null;},
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  return {
    child, calls, tick, deadline:()=>deadline, quit:()=>app.quit(),
    ready:()=>child.stdout.write('{"type":"moyu-ready","pid":42,"port":1234}\n'),
    async finish(){child.exitCode=0;child.emit('exit',0,null);await tick();},
  };
}

for (const close of ['end','destroy']) {
  test('a closed startup pipe cancels the 60s readiness deadline ('+close+')',async()=>{
    const f=await openingService();
    f.child.stdout[close]();
    await f.tick();
    const beforeExit=[...f.calls];
    const waiting=Boolean(f.deadline());
    await f.finish();
    assert.equal(waiting,false,'60s startup deadline still pending after '+close);
    assert.deepEqual(beforeExit,['spawn','warning','end'],close);
    assert.deepEqual(f.calls,['spawn','warning','end','exit 1']);
  });
}

for (const stream of ['stdout','stderr','child']) {
  test('startup handles output pipe failures and failed spawns ('+stream+')',async()=>{
    const f=await openingService({missingPipes:stream==='child'});
    const pipe=stream==='child'?f.child:f.child[stream];
    try {
      assert.doesNotThrow(()=>pipe.emit('error',Error('fixture only')));
      await f.tick();
    } finally {
      if (stream!=='child') await f.finish();
    }
    assert.equal(f.deadline(),null);
    assert.deepEqual(f.calls,stream==='child'?['spawn','warning','exit 1']:['spawn','warning','end','exit 1']);
  });
}

test('quitting before readiness must not start a new health request during service teardown',async()=>{
  const f=await openingService();
  f.quit();
  f.ready();
  await f.tick();
  await f.finish();
  assert.equal(f.deadline(),null);
  assert.deepEqual(f.calls,['spawn','end','exit 0']);
});

test('a valid readiness line followed by a closed pipe still starts the health check',async()=>{
  const f=await openingService();
  f.child.stdout.write('{"type":"moyu-ready","pid":41,"port":1234}\n');
  await f.tick();
  assert.deepEqual(f.calls,['spawn']);
  f.ready();
  f.child.stdout.end();
  await f.tick();
  f.quit();
  await f.finish();
  assert.equal(f.deadline(),null);
  assert.deepEqual(f.calls,['spawn','health','end','exit 0']);
});

test('a silent open startup pipe still uses the original 60s deadline',async()=>{
  const f=await openingService();
  assert.deepEqual(f.calls,['spawn']);
  f.deadline()();
  await f.tick();
  await f.finish();
  assert.equal(f.deadline(),null);
  assert.deepEqual(f.calls,['spawn','warning','end','exit 1']);
});
