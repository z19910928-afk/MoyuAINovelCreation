'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {spawn,execFileSync}=require('child_process');
module.exports=async function exercise({page,editor,app,child,identity,tmp,mode,version,profile,check,root,watch}){
 let stage='init',saved,draft,offline,snapshot,expectedBuf;
 const fail=s=>{throw new Error('H_'+s)},need=(c,s)=>{if(!c)fail(s)};
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const traces=()=>watch.trace();
 const completed=()=>traces().filter(e=>e.event==='done'&&e.state==='completed').length;
 const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
 const tmpR=path.resolve(tmp),out=path.join(tmpR,'out'),box=page.locator('#desktopRecovery');
 const holdCase=version==='old'&&profile==='raw'&&((path.basename(tmpR).startsWith('moyu-cell-02-')&&mode==='native')||(path.basename(tmpR).startsWith('moyu-cell-16-')&&mode==='auto'));
 const fAutoTxt=path.join(out,'auto.txt'),fAutoJson=path.join(out,'auto.json');
 const fNativeTxt=path.join(out,'native.txt'),fNativeJson=path.join(out,'native.json');
 const fErr=path.join(out,'error.txt'),fOw=path.join(out,'overwrite.txt');
 const until=async(fn,ms,code)=>{const end=Date.now()+ms;while(Date.now()<end){check();if(await fn())return;await sleep(30)}fail(code)};
 const canon=v=>{if(Array.isArray(v))return '['+v.map(canon).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';return JSON.stringify(v)};
 const logFile=(k,b)=>console.log('H FILE kind='+k+' bytes='+b.length+' sha256='+sha(b)+' ok=1');
 let clickEv=-1;
 const hFiles=()=>{try{return fs.readdirSync(out,{withFileTypes:true}).filter(e=>e.isFile()).map(e=>String(e.name))}catch{return null}};
 const hTmpN=()=>{try{return fs.readdirSync(out,{withFileTypes:true}).filter(e=>e.isFile()&&/\.(crdownload|tmp)$/i.test(e.name)).length}catch{return -1}};
 const hState=()=>{try{
  const all=traces(),ev=clickEv>=0?all.slice(clickEv):[],cnt=n=>ev.filter(e=>e&&e.event===n).length;let latest=null;
  for(let i=ev.length-1;i>=0;i--)if(ev[i]&&ev[i].event==='done'){latest=ev[i];break}
  const st=cnt('done'),comp=ev.filter(e=>e&&e.event==='done'&&e.state==='completed').length;
  const canc=ev.filter(e=>e&&e.event==='done'&&e.state==='cancelled').length,intr=ev.filter(e=>e&&e.event==='done'&&e.state==='interrupted').length;
  const bit=(o,k)=>o&&o[k]===true?1:0,fsn=hFiles(),norm=new Set((fsn||[]).map(n=>String(n).toLowerCase()));
  console.log('H STATE click_marked='+(clickEv>=0?1:0)+' entered='+cnt('entered')+' done='+st+' completed='+comp+' cancelled='+canc+' interrupted='+intr+' latest_done='+(latest?1:0)+' in_out='+bit(latest,'inOut')+' exact_txt='+bit(latest,'exactTxt')+' exact_json='+bit(latest,'exactJson')+' in_tmp='+bit(latest,'inTmp')+' fn_match='+bit(latest,'fnMatch')+' has_path='+bit(latest,'hasPath'));
  console.log('H STATE out_files='+(fsn?fsn.length:-1)+' native_txt='+(fs.existsSync(fNativeTxt)?1:0)+' native_json='+(fs.existsSync(fNativeJson)?1:0)+' dup_txt='+(Array.from(norm).some(n=>/\.txt\.txt$/.test(n))?1:0)+' dup_json='+(Array.from(norm).some(n=>/\.json\.json$/.test(n))?1:0)+' out_crdownload_tmp='+hTmpN());
 }catch{}};
 const chkTxt=(f,exp,k)=>{const b=fs.readFileSync(f);need(Buffer.compare(b,exp)===0,'TXT_BYTES');logFile(k,b)};
 const chkJson=(f,s,k)=>{let b,j;try{b=fs.readFileSync(f)}catch{fail('JSON_READ')}try{j=JSON.parse(b.toString('utf8'))}catch{fail('JSON_PARSE')}
  need(j&&j.project&&typeof j.project==='object'&&!Array.isArray(j.project)&&canon(j.project)===canon(s.project),'JSON_PROJECT');
  need(Array.isArray(j.chapters)&&j.chapters.length===s.chapters.length,'JSON_LEN');
  need(canon(j.chapters)===canon(s.chapters),'JSON_CH');
  logFile(k,b)};
 const isDlg=l=>{if(!/^[A-Za-z0-9_ .:=+-]+$/.test(l)||!/^[A-Z]/.test(l))return false;const m=l.match(/^[A-Z][A-Z0-9_]*/);if(!m)return false;
  return /^(?:ACTION_(?:SAVE|CANCEL|YES|NO|OK)|TIMING_CLOSED|TIMING_ERROR_CLOSED|NEXT_DIALOG|WINDOW_ERROR|EVIDENCE|WINDOW_OVERWRITE|EXIT|FAIL_[A-Z0-9_]+|UNKNOWN_EVIDENCE|CTRL_COUNTS|STAGE_START)$/.test(m[0])};
 const runDialog=(action,full)=>new Promise(resolve=>{
  const realHoldCell=holdCase&&action==='error';
  need(path.dirname(full)===out&&(full.endsWith('.txt')||full.endsWith('.json')),'BAD_PATH');
  const start=Date.now(),MAX=4096;let chunks=[],size=0,truncated=false,procClosed=false,settled=false,timedOut=false,spawnError=false,timer=null,p=null;
  const finish=code=>{if(settled)return;settled=true;if(timer){clearTimeout(timer);timer=null}const at=Date.now();
   const raw=Buffer.concat(chunks).toString('utf8'),m=raw.match(/next_dialog=([01])/i),n=m?Number(m[1]):null;
   const lines=raw.split(/\r?\n/),exitOk=!truncated&&lines.some(l=>/^EXIT(?:[ \t:=]).*?\bresult=0\b/.test(l));
   const ok=!timedOut&&!spawnError&&!truncated&&code===0&&exitOk;
   console.log('H ACTION action='+action+' start='+start+' end='+at+' code='+code+(n===null?'':' next_dialog='+n));
   if(!truncated)for(const l of lines)if(l&&isDlg(l))console.log('H DLG '+l);
   resolve({ok,code,next:n,end:at})};
  const killOwned=()=>{if(!p||procClosed||settled||!p.pid||p.exitCode!==null||p.signalCode!==null)return;try{p.kill('SIGKILL')}catch(e){}};
  try{p=spawn('python',['-u',path.join(__dirname,'dialog.py'),String(identity.mainPid),String(identity.hwnd),action,full],{cwd:tmpR,env:{...process.env,MOYU_REAL_HOLD:realHoldCell?'1':'0'},stdio:['ignore','pipe','pipe']})}
  catch(e){spawnError=true;finish(-2);return}
  p.stdout.on('data',d=>{const b=Buffer.isBuffer(d)?d:Buffer.from(String(d));if(size+b.length>MAX){truncated=true;const room=MAX-size;if(room>0){chunks.push(b.subarray(0,room));size=MAX}}else{chunks.push(b);size+=b.length}});
  p.stderr.on('data',()=>{});
  p.once('error',()=>{spawnError=true;if(!p.pid&&!procClosed&&!settled){procClosed=true;finish(-3)}});
  p.once('close',code=>{procClosed=true;finish(timedOut?-4:spawnError?-3:(code===null?-1:code))});
  timer=setTimeout(()=>{if(procClosed||settled)return;timedOut=true;killOwned()},realHoldCell?90000:27000)});
 const clickSafe=async(loc,action)=>{try{await loc.click({timeout:holdCase&&action==='error'?90000:18000});return null}catch(e){return (e&&e.name)||'Error'}};
 const trigger=async(action,file,loc)=>{clickEv=action==='auto'?-1:traces().length;const dp=runDialog(action,file),clickStart=Date.now(),ce=await clickSafe(loc,action),clickMs=Date.now()-clickStart,d=await dp;
  const clickCompleted=!ce,clickDoneMs=clickCompleted?clickMs:0,clickOver30000=clickCompleted&&clickMs>30000,realHoldCell=holdCase&&action==='error';
  if(realHoldCell)console.log('H STATE hold=1 click_completed='+(clickCompleted?1:0)+' click_done_ms='+clickDoneMs+' click_over_30000='+(clickOver30000?1:0));
  if(ce){const en=(typeof ce==='string'&&/^[A-Za-z][A-Za-z0-9_]*$/.test(ce))?ce:'Error';console.log('H CLICK_FAIL action='+action+' error='+en)}return {d,ce,clickMs,clickCompleted,clickDoneMs,clickOver30000}};
 const closeRecovery=async()=>{if(await page.evaluate(()=>!!document.querySelector('#desktopRecovery[open]')))
  await box.locator('[data-stay]').click({timeout:6000})};
 const openRecovery=async()=>{await closeRecovery();await page.locator('#saveState').click({timeout:6000});
  await until(()=>page.evaluate(()=>!!document.querySelector('#desktopRecovery[open]')),8000,'RECOVERY_OPEN');check()};
 const doAction=async(kind,act,file)=>{await openRecovery();return trigger(act,file,box.locator('[data-save="'+kind+'"]'))};
 const ls=()=>fs.readdirSync(out).sort();
 const isLs=exp=>JSON.stringify(ls())===JSON.stringify(exp.slice().sort());
 try{
  need(mode==='auto'||mode==='native','MODE');need(version==='old'||version==='fixed','VERSION');
  need(profile==='raw'||profile==='known','PROFILE');check();
  need(path.dirname(out)===tmpR,'OUT_DIR');
  if(fs.existsSync(out))need(fs.statSync(out).isDirectory()&&ls().length===0,'OUT_EXISTS');else fs.mkdirSync(out);
  const id=String(child.pid)+'-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
  saved='合成测试已保存段落。['+id+']';stage='baseline';
  await editor.fill(saved);check();
  await page.waitForFunction(()=>confirmedState&&backendOnline&&!syncInFlight&&!isDirty(),null,{timeout:15000});check();
  const api=await page.evaluate(async()=>{const r=await fetch('/api/state');return {s:r.status,j:await r.json()}});
  need(api.s===200&&api.j&&api.j.project&&typeof api.j.project.title==='string'&&Array.isArray(api.j.chapters)&&api.j.chapters.length>0&&api.j.chapters.every(c=>c&&typeof c==='object'&&c.id!==undefined&&typeof c.title==='string'&&typeof c.body==='string')&&api.j.chapters[0].body===saved,'BASELINE_API');
  const base={projectTitle:api.j.project.title,chapters:api.j.chapters.map(c=>({id:c.id,title:c.title,body:c.body}))};
  console.log('H BASELINE ok=1');stage='storage';
  await page.evaluate(()=>{const o=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){if(this===localStorage)throw new DOMException('Simulated storage failure','QuotaExceededError');return o.call(this,k,v)}});
  stage='stop';need(child.exitCode===null&&child.signalCode===null,'CHILD_DEAD');check();
  const ts=Date.now();
  try{execFileSync('python',[path.join(__dirname,'matrix.py'),'--stop',String(identity.mainPid),String(identity.pid),String(identity.port),String(identity.mainExe),String(identity.hwnd)],{stdio:'pipe',timeout:15000})}
  catch(e){
   const so=(e&&e.stdout!==undefined&&e.stdout!==null)?String(e.stdout):'';
   let tag='FAILED';
   for(const l of so.split(/\r?\n/)){const t=l.trim();if(/^STOP_FAIL(?:_[A-Z0-9]+)*$/.test(t)){tag=t;break}}
   if(tag==='FAILED'&&e&&e.code==='ETIMEDOUT')tag='TIMEOUT';
   else if(tag==='FAILED'&&e&&typeof e.status==='number')tag='EXIT_FAIL';
   console.log('H STOP_FAIL='+tag);throw new Error('H_STOP_FAIL');
  }
  console.log('H STOP start='+ts+' end='+Date.now()+' ok=1');check();
  await until(()=>page.evaluate(()=>!!document.querySelector('#desktopRecovery[open]')),10000,'STOP_RECOVERY');
  await until(async()=>{try{return await page.evaluate(async()=>(await fetch('/api/state')).status===503)}catch{return false}},10000,'NO_503');
  await page.locator('[data-stay]').click({timeout:6000});stage='poststop';
  draft=saved+'\n\n　　新增未同步文字 **草稿**\n结尾  ';
  offline=draft+'\n\n停服后新增唯一文字['+id+'B]\n结尾  ';await editor.fill(offline);check();
  need(await page.evaluate(()=>isDirty()&&!cacheDraft()&&backendOnline===false),'POSTSTOP_STATE');
  need(await editor.inputValue()===offline,'POSTSTOP_VALUE');
  await openRecovery();need(/未能写入/.test(await box.locator('[role="alert"]').innerText()),'RECOVERY_ALERT');
  snapshot=await page.evaluate(()=>JSON.parse(JSON.stringify(state)));
  need(snapshot&&snapshot.project&&snapshot.project.title===base.projectTitle,'SNAP_PROJECT');
  need(Array.isArray(snapshot.chapters)&&snapshot.chapters.length===base.chapters.length,'SNAP_LEN');
  for(let i=0;i<base.chapters.length;i++){
   const b=base.chapters[i],a=snapshot.chapters[i];
   need(a&&a.id===b.id,'SNAP_ID');need(a.title===b.title,'SNAP_TITLE');
   need(a.body===(i===0?offline:b.body),(i===0?'SNAP_BODY':'SNAP_OTHER'));
  }
  expectedBuf=Buffer.from([snapshot.project.title,...snapshot.chapters.map(c=>c.title+'\n\n'+c.body)].join('\n\n'),'utf8');
  console.log('H STATE chapters='+snapshot.chapters.length+' ok=1');
  if(version==='old'&&profile==='raw'){
   const realHoldCell=holdCase;
   stage='oldraw';const before=ls(),r=await trigger('error',fErr,box.locator('[data-save="txt"]'));
   need(!r.ce,'ERR_CLICK');need(r.d.ok,'ERR_DIALOG');const next=r.d.next;need(next===0||next===1,'ERR_NEXT');
   let rec=false;const he=Date.now()+4000;
   while(Date.now()<he){check();if(!rec&&traces().some(e=>e.event==='heartbeat'&&e.time>=r.d.end))rec=true;await sleep(25)}
   if(!rec&&traces().some(e=>e.event==='heartbeat'&&e.time>=r.d.end))rec=true;
   const ev=traces().slice(clickEv),u=ev.find(e=>e.event==='uncaught'&&e.download===true&&Number(e.line)>0);
   const entered=ev.some(e=>e.event==='entered');
   const hb=ev.filter(e=>e.event==='heartbeat').map(e=>e.time).sort((a,b)=>a-b);let gap=0;
   for(let i=1;i<hb.length;i++)gap=Math.max(gap,hb[i]-hb[i-1]);
   let firstRecover=null;if(realHoldCell&&u)for(let i=ev.indexOf(u)+1;i<ev.length;i++)if(ev[i].event==='heartbeat'){firstRecover=ev[i].time;break}
   const recoverGap=realHoldCell&&u&&firstRecover!==null?firstRecover-u.time:0;
   if(realHoldCell)console.log('H STATE uncaught_to_heartbeat_ms='+recoverGap+' recover_over_30000='+(recoverGap>30000?1:0));
   console.log('H EVIDENCE uncaught='+(u?1:0)+' download='+(u&&u.download?1:0)+' line='+(u?Number(u.line):-1)+' entered='+(entered?1:0)+' helper='+(r.d.ok?1:0)+' click='+(r.ce?0:1)+' next_dialog='+(next===null?-1:next)+' only_error='+(next===0?1:0)+' max_gap_ms='+gap+' heartbeat_recovered='+(rec?1:0));
   need(u,'ERR_UNCAUGHT');need(!entered,'ERR_ENTERED');need(rec,'ERR_HEARTBEAT');if(realHoldCell)need(recoverGap>30000,'ERR_RECOVER_GAP');need(completed()===0,'ERR_DONE');
   need(!fs.existsSync(fErr)&&JSON.stringify(ls())===JSON.stringify(before),'ERR_FILE');
   need(await editor.inputValue()===offline,'ERR_EDIT');check();
   console.log('H VERIFY kind=oldraw ok=1');return;
  }
  if(mode==='auto'){
   stage='auto_txt';let t=Date.now();await box.locator('[data-save="txt"]').click({timeout:18000});
   await until(()=>completed()>=1&&fs.existsSync(fAutoTxt),15000,'AUTO_TXT_WAIT');
   console.log('H ACTION action=auto_txt start='+t+' end='+Date.now()+' code=0');chkTxt(fAutoTxt,expectedBuf,'auto_txt');await closeRecovery();
   await openRecovery();stage='auto_json';t=Date.now();await box.locator('[data-save="json"]').click({timeout:18000});
   await until(()=>completed()>=2&&fs.existsSync(fAutoJson),15000,'AUTO_JSON_WAIT');
   console.log('H ACTION action=auto_json start='+t+' end='+Date.now()+' code=0');chkJson(fAutoJson,snapshot,'auto_json');await closeRecovery();
   need(completed()===2,'AUTO_DONE_COUNT');need(traces().filter(e=>e.event==='uncaught').length===0,'UNCAUGHT');
   need(await editor.inputValue()===offline,'FINAL_EDIT');
   need(await page.evaluate(()=>isDirty()&&!cacheDraft()&&backendOnline===false),'FINAL_FLAG');
   console.log('H VERIFY final mode=auto completed=2 uncaught=0 ok=1');check();return;
  }
  stage='native_cancel_txt';let c=completed(),r=await doAction('txt','cancel',fNativeTxt);
  need(!r.ce&&r.d.ok,'CANCEL_TXT_DLG');need(await editor.inputValue()===offline,'CANCEL_TXT_EDIT');
  need(!fs.existsSync(fNativeTxt)&&isLs([])&&completed()===c,'CANCEL_TXT_FILE');
  console.log('H VERIFY kind=cancel_txt new=0 ok=1');await closeRecovery();
  stage='native_txt';c=completed();r=await doAction('txt','save',fNativeTxt);need(!r.ce&&r.d.ok,'TXT_DLG');
  await until(()=>completed()>=c+1&&fs.existsSync(fNativeTxt),15000,'TXT_WAIT');chkTxt(fNativeTxt,expectedBuf,'native_txt');await closeRecovery();
  stage='native_cancel_json';c=completed();r=await doAction('json','cancel',fNativeJson);
  need(!r.ce&&r.d.ok,'CANCEL_JSON_DLG');need(await editor.inputValue()===offline,'CANCEL_JSON_EDIT');
  need(!fs.existsSync(fNativeJson)&&isLs([path.basename(fNativeTxt)])&&completed()===c,'CANCEL_JSON_FILE');
  console.log('H VERIFY kind=cancel_json new=0 ok=1');await closeRecovery();
  stage='native_json';c=completed();r=await doAction('json','save',fNativeJson);need(!r.ce&&r.d.ok,'JSON_DLG');
  await until(()=>completed()>=c+1&&fs.existsSync(fNativeJson),15000,'JSON_WAIT');chkJson(fNativeJson,snapshot,'native_json');await closeRecovery();
  let expect=2;
  if(version==='fixed'&&profile==='raw'){
   stage='native_ow_no';const seed=Buffer.from('旧文件-'+id+'\n旧内容','utf8');fs.writeFileSync(fOw,seed,{flag:'wx'});
   const owList=[path.basename(fNativeTxt),path.basename(fNativeJson),path.basename(fOw)];
   c=completed();r=await doAction('txt','overwrite-no',fOw);need(!r.ce&&r.d.ok,'OW_NO_DLG');
   need(await editor.inputValue()===offline,'OW_NO_EDIT');need(Buffer.compare(fs.readFileSync(fOw),seed)===0,'OW_NO_FILE');
   need(isLs(owList)&&completed()===c,'OW_NO_EXTRA');
   console.log('H VERIFY kind=overwrite_no bytes='+seed.length+' sha256='+sha(seed)+' unchanged=1 ok=1');await closeRecovery();
   stage='native_ow_yes';c=completed();r=await doAction('txt','overwrite-yes',fOw);need(!r.ce&&r.d.ok,'OW_YES_DLG');
   await until(()=>completed()>=c+1&&fs.existsSync(fOw),15000,'OW_YES_WAIT');chkTxt(fOw,expectedBuf,'overwrite_txt');await closeRecovery();
   need(isLs(owList),'OW_YES_FILES');expect=3;
  }
  await closeRecovery();need(completed()===expect,'NATIVE_DONE_COUNT');
  need(traces().filter(e=>e.event==='uncaught').length===0,'UNCAUGHT');
  need(await editor.inputValue()===offline,'FINAL_EDIT');
  need(await page.evaluate(()=>isDirty()&&!cacheDraft()&&backendOnline===false),'FINAL_FLAG');
  hState();console.log('H VERIFY final mode=native completed='+expect+' uncaught=0 ok=1');check();
 }catch(e){
  const nm=(e&&e.name)?e.name:'Error';
  const cd=(e&&typeof e.message==='string'&&/^H_[A-Z0-9_]+$/.test(e.message))?e.message:'H_ERROR';
  console.log('H FAIL stage='+stage+' error='+nm+' code='+cd);hState();throw new Error(cd);
 }
};
