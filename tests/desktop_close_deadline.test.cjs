'use strict';
// 仅抽取桌面验收的计时函数。所有时钟、窗口、进程、驱动及标记文件均在内存里模拟。
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const code=fs.readFileSync(path.join(root,'tests/desktop_smoke.cjs'),'utf8');
function section(a,b){
 const start=code.indexOf(a),end=code.indexOf(b,start+1);
 assert(start>=0&&end>start);
 return code.slice(start,end);
}
const source=section('async function bounded(','function failureDetails(')+
 section('async function close()','async function prepareDownloadCapture(');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function fixture(reasons=[]){
 let time=0,marker,service=false,monitor,closing=false;
 const timers=new Map();
 const app=new EventEmitter();
 const page=Object.assign(new EventEmitter(),{evaluate:async()=>vm.runInContext(JSON.stringify(reasons),context)});
 const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,pid:42});
 const driver=Promise.withResolvers();
 const application={
  evaluate:async(fn,file)=>fn({app},file),
  process:()=>child,
  close(){closing=true;return driver.promise},
 };
 const memory={writeFileSync:(_file,data)=>{marker=data},readFileSync:()=>marker};
 const context=vm.createContext({page,application,assert,path,report:{},temporary:'/synthetic',
  fs:memory,process:{getBuiltinModule:name=>{assert.equal(name,'node:fs');return memory}},
  Date:{now:()=>time},performance:{now:()=>time},processAlive:()=>child.exitCode==null,
  ownedService:{},observedStop:()=>service,restoreClipboard:async()=>{},interruptedClose:null,
  setInterval(fn,ms){assert.equal(ms,20);monitor=fn;return fn;},clearInterval(){monitor=null;},
  setTimeout(fn,ms){timers.set(fn,time+ms);return fn},clearTimeout(fn){timers.delete(fn)},
 });
 const result=vm.runInContext(source+'\nclose()',context).then(()=>null,err=>err);
 await tick();
 if(!reasons.length)assert.deepEqual([...timers.values()],[20000]);
 return {
  result,context,closing:()=>closing,
  at(ms){time=ms},
  deadline(){for(const [fn,at] of timers)if(time>=at)fn()},
  finish(stage,exitCode=0){
   switch(stage){
    case 'WINDOW':page.emit('close');break;
    case 'SERVICE':service=true;monitor?.();app.emit('quit',{},exitCode);break;
    case 'PROCESS':child.exitCode=exitCode;child.emit('exit');break;
    case 'PIPES':child.emit('close');break;
    case 'DRIVER':driver.resolve();break;
    default:throw Error('unknown stage');
   }
  },
 };
}
const stages=['WINDOW','SERVICE','PROCESS','PIPES','DRIVER'];
for(const [index,stage] of stages.entries()){
 test('到 20 秒仍未观察到 '+stage+' 时保留首次失败，即使稍后正常结束',async()=>{
  const f=await fixture();
  f.at(100);
  for(const early of stages.slice(0,index))f.finish(early);
  if(stage==='PIPES')f.finish('DRIVER');
  await tick();
  f.at(20000);f.deadline();
  const failure=await f.result;
  assert.equal(failure.message,'CLOSE_STAGE_'+stage+': TIMEOUT_APPLICATION_CLOSE');
  const snapshot=f.context.report.shutdown_timings[0];
  assert.equal(snapshot.observed_ms,20000);
  assert.equal(snapshot.failed_stage,stage);
  if(stage==='PROCESS'){
   assert.equal(snapshot.quit_code,0);
   assert.equal(snapshot.process_alive,true);
   assert.equal(snapshot.quit_wall_ms,100);
  }
  const copy=JSON.stringify(snapshot);
  f.at(20005);
  for(const late of stages.slice(index))f.finish(late);
  const follow=await f.context.interruptedClose();
  assert.equal(follow.exit_code,0);assert.equal(follow.process_alive,false);
  assert.equal(follow.followup_ms,20005);
  assert.equal(JSON.stringify(snapshot),copy);
 });
}
test('驱动提前返回时仍等进程通信关闭，在 19999 毫秒内均结束可通过',async()=>{
 const f=await fixture();
 f.at(30);f.finish('DRIVER');await tick();
 f.at(19999);for(const s of stages.slice(0,-1))f.finish(s);
 assert.equal(await f.result,null);
 const timing=f.context.report.shutdown_timings[0];
 assert.equal(timing.driver_ms,30);assert.equal(timing.pipes_ms,19999);
});
test('非零退出码不可判成功',async()=>{
 const f=await fixture();
 f.at(100);for(const s of stages)f.finish(s,1);
 assert.match((await f.result).message,/CLOSE_STAGE_PROCESS: DESKTOP_EXIT_MUST_BE_CLEAN/);
});
test('有稿件待处理时拒绝直接关窗',async()=>{
 const f=await fixture(['manuscript']);
 assert.match((await f.result).message,/CLOSE_WOULD_REQUIRE_AUTHOR_DECISION/);
 assert.equal(f.closing(),false);
});
for(const late of ['PIPES','DRIVER']){
 test('计时回调迟到，先观测到超过 20000 毫秒的 '+late+' 也必须判超时',async()=>{
  const f=await fixture();
  f.at(80);
  for(const stage of stages)if(stage!==late)f.finish(stage);
  await tick();
  f.at(20001);
  f.finish(late); // 模拟先处理完成通知，定时回调仍在队列中。
  await tick();f.deadline();
  const error=await f.result;
  const timing=f.context.report.shutdown_timings[0];
  assert.equal(timing[late==='PIPES'?'pipes_ms':'driver_ms'],20001);
  assert.equal(error?.message,'CLOSE_STAGE_'+late+': TIMEOUT_APPLICATION_CLOSE',
    '计时回调仍未执行，实际观测已超时 '+JSON.stringify(timing));
 });
}
test('进程退出和通信关闭均迟到时按进程阶段判定，不能被毫秒取整掩盖',async()=>{
 const f=await fixture();
 f.at(10);for(const s of ['WINDOW','SERVICE','DRIVER'])f.finish(s);
 await tick();
 f.at(20000.25);f.finish('PROCESS');f.finish('PIPES');
 await tick();f.deadline();
 assert.equal((await f.result)?.message,'CLOSE_STAGE_PROCESS: TIMEOUT_APPLICATION_CLOSE');
});
