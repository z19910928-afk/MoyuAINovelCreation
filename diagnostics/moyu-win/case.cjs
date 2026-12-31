'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {setTimeout:pause}=require('node:timers/promises');
const {_electron:electron}=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const electronPath=require('electron');
const {openView}=require(path.resolve(__dirname,'../../tests/_studio_ui_helper.cjs'));
const exercise=require('./exercise.cjs');
const HARD=Date.now()+145000,args=process.argv.slice(2);
const appRoot=args[0],tmp=args[1],version=args[2],profile=args[3],mode=args[4];
let stage='init',app,child,identity,port=0,primary=null,primaryStage='',launchPathVerified=false,launchTempVerified=false;
const logs=[],log=(k,v)=>logs.push('G '+k+(v===undefined?'':'='+v));
const PUBLIC_ERROR_NAMES=new Set(['Error','TypeError','TimeoutError','AssertionError','EvidenceError','PageError','PrematureExitError','PortOpenError']);
const publicErrorName=e=>{const n=e&&typeof e.name==='string'?e.name:'';return PUBLIC_ERROR_NAMES.has(n)?n:'Error';};
const fixedCaptureMarker=s=>{
 if(!s||typeof s!=='object')return '';
 if(typeof s.captureError==='string'&&['write','handler','timer','close'].includes(s.captureError))return s.captureError;
 if((Number(s.recordErrors)||0)>0)return 'write';
 if((Number(s.captureErrors)||0)>0)return 'Error';
 return '';
};
const evidenceFail=marker=>{if(typeof marker==='string'&&marker)log('capture-error',['write','handler','timer','close','Error'].includes(marker)?marker:'Error');log('evidence','missing');return named('EvidenceError');};
const named=n=>Object.assign(new Error(),{name:n});
const remain=ms=>{const r=Math.min(ms,HARD-Date.now());if(r<1)throw named('TimeoutError');return r;};
function bounded(p,ms){return new Promise((res,rej)=>{let done=false;const t=setTimeout(()=>{if(!done){done=true;rej(named('TimeoutError'));}},remain(ms));Promise.resolve(p).then(v=>{if(!done){done=true;clearTimeout(t);res(v);}},e=>{if(!done){done=true;clearTimeout(t);rej(e);}});});}
async function until(fn,ms){const end=Math.min(Date.now()+ms,HARD);for(;;){const v=fn();if(v)return v;if(Date.now()>=end)throw named('TimeoutError');await pause(50);}}
function check(){if(Date.now()>=HARD-1000)throw named('TimeoutError');}
function probe(p){return new Promise(res=>{const s=net.connect({host:'127.0.0.1',port:p});let done=false;const f=v=>{if(!done){done=true;s.destroy();res(v);}};s.once('connect',()=>f(false));s.once('error',()=>f(true));s.setTimeout(800,()=>f(false));});}
(async()=>{
 try{
  if(args.length!==5||!['old','fixed'].includes(version)||!['raw','known','folder','desk','docs','normal','paired','bare'].includes(profile)||!['auto','native'].includes(mode)||!path.isAbsolute(appRoot)||!path.isAbsolute(tmp))throw new TypeError();
  fs.mkdirSync(tmp,{recursive:true});
  const smokeRoot=fs.mkdtempSync(path.join(tmp,'moyu-desktop-smoke-'));
  const home=path.join(tmp,'home'),data=path.join(smokeRoot,'data'),downloads=path.join(tmp,'downloads');
  fs.mkdirSync(home,{recursive:true});fs.mkdirSync(data);
  if(['raw','known','folder','docs'].includes(profile))fs.mkdirSync(path.join(home,'Desktop'),{recursive:true});
  if(profile==='known')fs.mkdirSync(downloads,{recursive:true});
  if(profile==='folder')fs.mkdirSync(path.join(home,'Downloads'),{recursive:true});
  if(profile==='desk')fs.mkdirSync(path.join(home,'Desktop'),{recursive:true});
  if(profile==='docs')fs.mkdirSync(path.join(home,'Documents'),{recursive:true});
  if(profile==='normal'){fs.mkdirSync(path.join(home,'Desktop'),{recursive:true});fs.mkdirSync(path.join(home,'Documents'),{recursive:true});fs.mkdirSync(path.join(home,'Downloads'),{recursive:true});}
  if(profile==='paired'){fs.mkdirSync(path.join(home,'Desktop'),{recursive:true});fs.mkdirSync(path.join(home,'Documents'),{recursive:true});}
  {
   const tempReal=fs.realpathSync(tmp),dataReal=fs.realpathSync(data),relative=path.relative(tempReal,dataReal),parts=relative.split(path.sep);
   launchPathVerified=parts.length===2&&/^moyu-desktop-smoke-[A-Za-z0-9_-]+$/.test(parts[0])&&parts[1]==='data'&&fs.statSync(dataReal).isDirectory();
  }
  const env={HOME:home,USERPROFILE:home,PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1',TMPDIR:tmp,TEMP:tmp,TMP:tmp,
   MOYU_DESKTOP_TEST_DATA_DIR:data,MOYU_DB:path.join(data,'moyu.sqlite3'),MOYU_CREDENTIALS_DIR:path.join(data,'credentials'),
   MOYU_BACKUP_DIR:path.join(data,'auto-backups'),MOYU_DESKTOP_PYTHON:process.env.MOYU_TEST_PYTHON||'python'};
  for(const n of ['SYSTEMROOT','SystemRoot','WINDIR','LANG','DISPLAY','XAUTHORITY'])if(process.env[n])env[n]=process.env[n];
  launchTempVerified=env.TMPDIR===tmp&&env.TEMP===tmp&&env.TMP===tmp;
  if(process.platform==='win32'){const a=path.join(home,'AppData','Roaming'),l=path.join(home,'AppData','Local');fs.mkdirSync(a,{recursive:true});fs.mkdirSync(l,{recursive:true});env.APPDATA=a;env.LOCALAPPDATA=l;}
  stage='launch';app=await bounded(electron.launch({executablePath:electronPath,args:[appRoot,'--smoke-test'],cwd:tmp,env,timeout:60000}),60000);child=app.process();
  stage='first_window';const page=await bounded(app.firstWindow({timeout:60000}),60000);page.setDefaultTimeout(30000);let pageErrors=0;page.on('pageerror',()=>{pageErrors++;});
  stage='wait_ready';await bounded(page.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline&&!!globalThis.MoyuAgentChat),45000);
  stage='open_view';await bounded(openView(page,'editor'),45000);const editor=page.locator('#chapterBody');
  stage='editor_wait';await bounded(editor.waitFor({state:'visible'}),15000);
  const tracePath=path.join(tmp,'trace.jsonl');
  stage='main_probe';
  const info=await bounded(app.evaluate(({app,BrowserWindow},a)=>{
   const fs=process.getBuiltinModule('node:fs'),path=process.getBuiltinModule('node:path');
   const g=globalThis.__moyuDiag||(globalThis.__moyuDiag={});
   if(!Number.isInteger(g.seq))g.seq=0;if(!g.counts||typeof g.counts!=='object')g.counts={};if(!Number.isInteger(g.recErrors))g.recErrors=0;if(!Number.isInteger(g.captureErrors))g.captureErrors=0;if(typeof g.captureError!=='string')g.captureError='';
   const mark=k=>{try{g.captureErrors=(Number(g.captureErrors)||0)+1;if(!g.captureError)g.captureError=k;}catch{}};
   const rec=o=>{try{g.seq=(Number(g.seq)||0)+1;const seq=g.seq;if(o&&typeof o.event==='string'){const k=o.event;g.counts[k]=(Number(g.counts[k])||0)+1;}const x=Object.assign({},o,{seq});const s=JSON.stringify(x);if(typeof s!=='string')throw new Error();fs.appendFileSync(a.trace,s+'\n');return true;}catch(e){g.recErrors=(Number(g.recErrors)||0)+1;if(!g.captureError)g.captureError='write';return false;}};
   g.rec=rec;g.mark=mark;
   if(!g.installed){
    g.installed=true;
    const onUncaught=e=>{
     let download=false,line=0;
     try{const msg=e&&typeof e.message==='string'?e.message:'';const s=e&&typeof e.stack==='string'?e.stack:'';download=/^Failed to get ['"]downloads['"] path\.?$/.test(msg);const m=s.match(/desktop[\\/]+main\.cjs:(\d+):\d+/);line=m?Number(m[1]):0;}catch{mark('handler');}
     rec({time:Date.now(),event:'uncaught',download,line});
    };
    g.onUncaught=onUncaught;
    process.on('uncaughtExceptionMonitor',onUncaught);
    rec({time:Date.now(),event:'installed'});
    g.timer=setInterval(()=>rec({time:Date.now(),event:'heartbeat'}),100);
   }
   let originalPath=null,originalError='',originalOk=false;
   try{const p=app.getPath('downloads');if(typeof p!=='string'||!p)throw new Error();originalPath=p;originalOk=true;}catch{originalError='Error';}
   let setOk=false;
   if(a.profile==='known'){app.setPath('downloads',a.downloads);const got=app.getPath('downloads');if(fs.realpathSync(got)!==fs.realpathSync(a.downloads))throw new Error();setOk=true;}
   const effective=a.profile==='bare'?'raw':(['folder','desk','docs','normal','paired'].includes(a.profile)?(originalOk?'known':'raw'):a.profile);
   const wins=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()),win=wins.find(w=>w.isVisible())||wins[0];
   if(!win)throw new Error();win.show();if(!win.isVisible())throw new Error();
   const inside=p=>{try{if(typeof p!=='string'||!p||!path.isAbsolute(p))return false;const rel=path.relative(a.tmp,p);return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}catch{return false;}};
   let userDataPath='',sessionPath='';
   try{userDataPath=app.getPath('userData');}catch{}
   try{sessionPath=win.webContents.session.getStoragePath();}catch{}
   if(!inside(userDataPath)||!inside(sessionPath))throw new Error();
   win.webContents.session.on('will-download',(_e,item,contents)=>{if(contents!==win.webContents)return;rec({time:Date.now(),event:'entered'});if(a.mode==='auto'){const n=item.getFilename().toLowerCase().endsWith('.json')?'auto.json':'auto.txt';item.setSavePath(path.join(a.tmp,'out',n));}item.once('done',(_d,state)=>{let p='',ok=false;try{const v=item.getSavePath();if(typeof v==='string'){p=v;ok=true;}}catch{}let hasPath=false,inTmp=false,inOut=false,exactTxt=false,exactJson=false,fnMatch=false;try{hasPath=ok&&p.length>0;if(hasPath){inTmp=inside(p);const out=path.join(a.tmp,'out');const rel=path.relative(out,p);inOut=rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));const norm=x=>process.platform==='win32'?path.resolve(x).toLowerCase():path.resolve(x);exactTxt=norm(p)===norm(path.join(out,'native.txt'));exactJson=norm(p)===norm(path.join(out,'native.json'));fnMatch=path.basename(p)===item.getFilename();}}catch{}rec({time:Date.now(),event:'done',state:String(state),inOut,exactTxt,exactJson,inTmp,fnMatch,hasPath});});});
   const b=app.__moyuSmokeBackend||{},pid=Number(b.pid);let p=Number(b.port);
   if(!(p>1)){try{p=Number(new URL(String(b.url||b.origin||win.webContents.getURL())).port);}catch{}}
   const raw=win.getNativeWindowHandle(),hwnd=(raw.length>=8?raw.readBigUInt64LE(0):BigInt(raw.readUInt32LE(0))).toString();
   return {originalOk,originalPath,originalError,setOk,effective,pid,port:p,hwnd,mainPid:Number(process.pid)||0,mainExe:typeof process.execPath==='string'?process.execPath:''};
  },{trace:tracePath,tmp,downloads,profile,mode}),30000);
  log('downloads-original',info.originalOk?'ok':'error');if(!info.originalOk)log('downloads-original-error',info.originalError||'Error');if(profile==='known')log('downloads-set',info.setOk?'ok':'failed');log('profile-effective',info.effective);
  let originalPlace='error',originalExists=0;
  if(info.originalOk&&typeof info.originalPath==='string'&&info.originalPath){
   const p=info.originalPath;
   if(path.isAbsolute(p)){
    const norm=x=>{const r=path.resolve(x);return process.platform==='win32'?r.toLowerCase():r;};
    const np=norm(p),same=x=>np===norm(x);
    if(same(path.join(home,'Downloads')))originalPlace='downloads';
    else if(same(path.join(home,'Documents','Downloads')))originalPlace='docs-downloads';
    else if(same(path.join(home,'Documents')))originalPlace='documents';
    else if(same(home))originalPlace='home';
    else originalPlace='other';
    let inside=false;
    try{const rel=path.relative(path.resolve(tmp),path.resolve(p));inside=rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}catch{}
    if(inside){try{fs.statSync(p);originalExists=1;}catch{originalExists=0;}}
   }else originalPlace='other';
  }
  log('original-place',originalPlace);
  log('original-exists',originalExists);
  stage='identity';assert(Number.isInteger(info.pid)&&info.pid>1);assert(Number.isInteger(info.port)&&info.port>1);assert(/^[1-9]\d*$/.test(info.hwnd));assert(Number.isInteger(info.mainPid)&&info.mainPid>1);assert(typeof info.mainExe==='string'&&info.mainExe);
  log('launcher-match',child&&child.pid===info.mainPid?1:0);
  const canonicalExe=p=>{let r=fs.realpathSync.native(p);return process.platform==='win32'?r.toLowerCase():r;};
  let approvedMainExe='';
  try{const a=canonicalExe(electronPath),b=canonicalExe(info.mainExe);if(a!==b)throw new Error();approvedMainExe=info.mainExe;}catch{throw named('EvidenceError');}
  identity={pid:info.pid,port:info.port,hwnd:info.hwnd,mainPid:info.mainPid,mainExe:approvedMainExe};port=info.port;
  function readTrace(){
   let text;
   try{text=fs.readFileSync(tracePath,'utf8');}catch{throw named('EvidenceError');}
   if(!text.endsWith('\n'))throw named('EvidenceError');
   const lines=text.slice(0,-1).split('\n'),out=[];
   for(const l of lines){if(!l)throw named('EvidenceError');let o;try{o=JSON.parse(l);}catch{throw named('EvidenceError');}if(!o||typeof o!=='object'||!Number.isInteger(o.seq)||o.seq!==out.length+1)throw named('EvidenceError');out.push(o);}
   return out;
  }
  const watch={trace(){return readTrace();}};
  stage='exercise';check();await bounded(exercise({page,editor,app,child,identity,tmp,mode,version,profile:info.effective,check,root:appRoot,watch}),120000);
  stage='page_error';if(pageErrors)throw named('PageError');
  stage='evidence';let live;
  try{live=readTrace();}catch{throw evidenceFail();}
  const liveUn=live.filter(e=>e.event==='uncaught'),liveU=liveUn.find(e=>e.download===true);
  if(version==='old'&&info.effective==='raw'&&liveU){
   try{await until(()=>readTrace().find(e=>e.event==='heartbeat'&&e.time>liveU.time),3000);}
   catch(e){if(e&&e.name==='EvidenceError')throw evidenceFail();if(!e||e.name!=='TimeoutError')throw e;}
  }
  stage='trace_close';let traceState;
  try{
   traceState=await bounded(app.evaluate(()=>{
    const g=globalThis.__moyuDiag||{};
    const mark=k=>{try{g.captureErrors=(Number(g.captureErrors)||0)+1;if(!g.captureError)g.captureError=k;}catch{}};
    try{if(g.timer){clearInterval(g.timer);g.timer=null;}}catch{mark('timer');}
    try{if(g.onUncaught){process.removeListener('uncaughtExceptionMonitor',g.onUncaught);g.onUncaught=null;}}catch{mark('handler');}
    let closed=false;
    try{if(typeof g.rec==='function')closed=g.rec({time:Date.now(),event:'closed'})===true;else mark('close');}catch{mark('close');}
    if(closed)g.closed=true;
    return {seq:Number(g.seq)||0,counts:g.counts||{},recordErrors:Number(g.recErrors)||0,captureErrors:Number(g.captureErrors)||0,captureError:typeof g.captureError==='string'?g.captureError:'',closed:g.closed===true,pid:Number(process.pid)||0};
   }),5000);
  }catch{throw evidenceFail('close');}
  let ev;try{ev=readTrace();}catch{throw evidenceFail(fixedCaptureMarker(traceState));}
  let traceOk=traceState&&typeof traceState==='object';
  const sc=traceOk&&traceState.counts&&typeof traceState.counts==='object'?traceState.counts:{};
  const fc=Object.create(null);
  if(traceOk){
   traceOk=Number.isInteger(traceState.seq)&&traceState.seq>0&&traceState.pid===identity.mainPid&&traceState.seq===ev.length&&traceState.closed===true&&Number(traceState.recordErrors)===0&&Number(traceState.captureErrors)===0&&typeof traceState.captureError==='string'&&traceState.captureError==='';
  }
  if(traceOk){
   for(const r of ev){if(typeof r.event!=='string'||!/^[a-z]+$/.test(r.event)||typeof r.time!=='number'||!Number.isFinite(r.time)){traceOk=false;break;}fc[r.event]=(fc[r.event]||0)+1;}
  }
  if(traceOk&&(!ev.length||ev[ev.length-1].event!=='closed'))traceOk=false;
  if(traceOk){
   const keys=new Set([...Object.keys(sc),...Object.keys(fc)]);
   for(const k of keys)if((Number(sc[k])||0)!==(Number(fc[k])||0)){traceOk=false;break;}
  }
  if(!traceOk)throw evidenceFail(fixedCaptureMarker(traceState));
  log('evidence','complete');
  const un=ev.filter(e=>e.event==='uncaught'),entered=ev.filter(e=>e.event==='entered');
  if(version==='old'&&info.effective==='raw'){
   log('uncaught-count',un.length);
   if(un.length===1){
    const u=un[0];log('uncaught-time-ms',u.time);const hb=ev.find(e=>e.event==='heartbeat'&&e.time>u.time);if(hb)log('heartbeat-time-ms',hb.time);else log('heartbeat','missing');
   }
   assert.equal(un.length,1);assert.equal(un[0].download,true);assert.equal(un[0].line,376);assert.equal(entered.length,0);
  }else{assert.equal(un.length,0);assert(entered.length>0);}
 }catch(e){primary=e;primaryStage=stage;if(!primary.name)primary.name='Error';}
 try{
  if(!primary&&child&&child.exitCode!==null)throw named('PrematureExitError');
  if(app&&child&&child.exitCode===null&&child.signalCode===null){
   stage='cleanup_exit';await bounded(app.evaluate(({app})=>{setImmediate(()=>app.exit(0));return true;}),5000);
   await until(()=>child.exitCode!==null||child.signalCode!==null,10000);
  }
  if(child){stage='cleanup_status';assert.equal(child.exitCode,0);}
  if(port){stage='cleanup_port';let closed=false;const end=Math.min(Date.now()+5000,HARD);while(Date.now()<=end){if(await probe(port)){closed=true;break;}await pause(100);}if(!closed)throw named('PortOpenError');}
 }catch(e){if(!primary){primary=e;primaryStage=stage;}else log('cleanup-error',publicErrorName(e));}
 if(primary){
  log('fail-stage',primaryStage||stage);log('error-name',publicErrorName(primary));
  if(primaryStage==='launch'){
   const m=primary&&typeof primary.message==='string'?primary.message:'';
   const pathRejected=/SMOKE_DATA_DIRECTORY_(?:REQUIRED|MUST_BE_TEMPORARY)/.test(m);
   const chromiumFailed=/(?:chromium|zygote|sandbox|gpu process|check failed)/i.test(m);
   const productExit=pathRejected||/(?:exited with (?:code|status)|exit code|application exited|process failed to launch)/i.test(m);
   const cm=m.match(/(?:exited with (?:code|status)|exit code)\s*[:=]?\s*(-?\d{1,3})\b/i);
   const rawCode=cm?Number(cm[1]):(Number.isInteger(primary.code)?primary.code:null);
   log('launch-path-valid',launchPathVerified);
   log('launch-temp-valid',launchTempVerified);
   log('launch-product-started',!!app);
   log('launch-product-exit',productExit);
   log('launch-path-rejected',pathRejected);
   log('launch-chromium-failed',chromiumFailed);
   log('launch-exit-code',Number.isInteger(rawCode)&&rawCode>=-255&&rawCode<=255?rawCode:'unknown');
  }
 }
 const out=logs.join('\n')+'\n'+(primary?'':'CASE_OK\n');
 process.stdout.write(out,()=>process.exit(primary?1:0));
})();
