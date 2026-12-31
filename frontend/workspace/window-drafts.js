'use strict';

// 多窗口的草稿、会话和重启恢复。

// 一个同时打开的窗口只写自己占用的位置。正常刷新沿用原位，重启优先恢复最近的空闲位置。
// 浏览器进程终止也会释放 Web Locks，避免仅靠离页回调判断草稿归属。
const KEY='mo-yu-novel-v1';
const storage={
 get(key){try{return localStorage.getItem(key)}catch{return null}},
 set(key,value){try{localStorage.setItem(key,value);return true}catch{return false}},
 remove(key){try{localStorage.removeItem(key)}catch{}}
};
// 刷新沿用当前窗口的作品。只有新窗口才回退到共享的最近作品。
function readWindowValue(key){
 try{return sessionStorage.getItem(key)}catch{return null}
}

const windowDrafts=(()=>{
 const windowKey=KEY+':draft-window';
 const recentKey=KEY+':draft-windows';
 // 正文缓存保留旧版主键和离线恢复格式。活动标记把该页写入者和窗口锁对应起来。
 const writerPrefix=KEY+':draft-writer:';
 // 禁用窗口锁的页面只能接手明确交还的位置。临时标记仅含随机编号。
 const fallbackPrefix=windowKey+':fallback:';
 const writer=crypto.randomUUID();
 let locks;
 try{locks=navigator.locks}catch{}
 const forgotten=new Set();
 const forgetListeners=new Set();
 function onForget(listener){forgetListeners.add(listener)}
 const buffered=new Map();
 let slot=crypto.randomUUID();
 let release;
 const valid=id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id);
 // 无锁窗口在关闭时可能已不能写本机缓存。只接受同源窗口转交的明确离页通知。
 // 回执单独记录旧写入者，晚到或重复的通知不能覆盖已接手的窗口。
 function fallbackOwner(id){
  const key=fallbackPrefix+id,owner=storage.get(key);
  return valid(owner)&&storage.get(key+':released')===owner?'closed':owner;
 }
 function heldByFallback(id){return valid(fallbackOwner(id))}
 function reserveFallback(id){
  const key=fallbackPrefix+id,owner=fallbackOwner(id);
  if(id===slot?owner!==null:owner!=='closed')return false;
  if(!storage.set(key,writer)||storage.get(key)!==writer)return false;
  if(owner==='closed')storage.remove(key+':released');
  return true;
 }
 function listenForClose(){
  try{
   const channel=new BroadcastChannel(fallbackPrefix+'release');
   channel.onmessage=({data})=>{
    if(!valid(data?.slot)||!valid(data?.writer)||data.writer===writer)return;
    const key=fallbackPrefix+data.slot;
    if(storage.get(key)!==data.writer)return;
    storage.set(key+':released',data.writer);
    if(storage.get(writerPrefix+data.writer)===data.slot)storage.remove(writerPrefix+data.writer);
   };
   return channel;
  }catch{return null}
 }
 function recent(){
  try{
   const ids=JSON.parse(storage.get(recentKey)||'[]');
   return Array.isArray(ids)?ids.filter(valid):[];
  }catch{return []}
 }
 async function reserve(id){
  if(heldByFallback(id))return false;
  const acquired=new Promise(resolve=>{
   locks.request(windowKey+':'+id,{ifAvailable:true},lock=>{
    if(!lock||heldByFallback(id)){resolve(false);return}
    storage.remove(fallbackPrefix+id);
    storage.remove(fallbackPrefix+id+':released');
    resolve(true);
    return new Promise(done=>{release=done});
   }).catch(()=>resolve(false));
  });
  return acquired.catch(()=>false);
 }
 function liveWriter(id){
  return valid(id)&&id!==writer&&!!storage.get(writerPrefix+id);
 }
 function markWriter(){
  if(!ownsSlot())return false;
  return storage.get(writerPrefix+writer)===slot||storage.set(writerPrefix+writer,slot);
 }
 async function clearAbandonedWriters(projectId){
  try{
   const ids=[],active=new Set(),root=projectId&&KEY+':'+projectId;
   for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(key?.startsWith(writerPrefix)&&key!==writerPrefix+writer)ids.push(key);
    if(!root||!key?.endsWith(':dirty')||storage.get(key)!=='1')continue;
    if(key!==root+':dirty'&&!key.startsWith(root+':draft:'))continue;
    const id=storage.get(key.slice(0,-6)+':writer');
    if(liveWriter(id))active.add(writerPrefix+id);
   }
   // WebKit 的窗口已关闭时，旧页的离开通知可能仍在路上。只等目标作品的离线稿。
   // 超时后仍按真实锁和写入标记判断，不因等待时间到了就接管其他窗口的稿件。
   if(active.size)await new Promise(resolve=>{
    const finish=()=>{clearTimeout(timer);window.removeEventListener('storage',changed);resolve()};
    const changed=event=>{if(event.newValue===null&&active.has(event.key))finish()};
    const timer=setTimeout(finish,160);
    window.addEventListener('storage',changed);
   });
   if(!release||!locks?.query||!ids.length)return;
   const {held}=await locks.query();
   const heldNames=new Set(held.map(item=>item.name));
   for(const key of ids){
    const owner=storage.get(key);
    if(owner&&!heldByFallback(owner)&&(owner===slot||!heldNames.has(windowKey+':'+owner)))storage.remove(key);
   }
  }catch{}
 }
 // 两页首次同时暂存时都可能从空目录起步，最后一笔目录写入会漏掉另一页。
 // 先尝试最近位置，均不可用时才从本应用仍在的草稿补查，后续仍须正常取得窗口锁。
 function storedSlots(){
  const ids=new Set();
  try{
   for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(!key?.startsWith(KEY+':'))continue;
    const match=/:window:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(key);
    if(match&&!removed(key))ids.add(match[1]);
   }
  }catch{}
  return ids;
 }
 function* choices(saved){
  if(valid(saved))yield saved;
  else{
   const listed=new Set(recent());
   yield* listed;
   for(const id of storedSlots())if(!listed.has(id))yield id;
  }
  yield slot;
 }
 async function initialize(){
  const saved=readWindowValue(windowKey);
  if(locks?.request){
   for(const id of choices(saved)){
    if(await reserve(id)){slot=id;break}
   }
  }
  if(!release){
   for(const id of choices(saved)){
    if(reserveFallback(id)){slot=id;break}
   }
  }
  await clearAbandonedWriters();
  try{sessionStorage.setItem(windowKey,slot)}catch{}
  let channel=null;
  if(!release){
   channel=listenForClose();
   window.addEventListener('pageshow',event=>{if(event.persisted)channel=listenForClose()});
  }
  window.addEventListener('pagehide',event=>{
   if(event.persisted){channel?.close();return}
   try{channel?.postMessage({slot,writer});channel?.close()}catch{}
   storage.remove(writerPrefix+writer);
   if(release)release();
   else if(ownsFallback()){
    if(recent().includes(slot)||storedSlots().has(slot))storage.set(fallbackPrefix+slot,'closed');
    else storage.remove(fallbackPrefix+slot);
   }
  });
 }
 function ownsFallback(){return storage.get(fallbackPrefix+slot)===writer}
 function ownsSlot(){return !!release||ownsFallback()||reserveFallback(slot)}
 function member(key){return key+':window:'+slot}
 function removed(key){
  const owner=key.startsWith(KEY+':')?key.slice(KEY.length+1).split(':',1)[0]:'';
  return owner&&(forgotten.has(owner)||storage.get(KEY+':removed-book:'+owner)==='1');
 }
 function remember(){
  const ids=recent();
  return ids[0]===slot||storage.set(recentKey,JSON.stringify([slot,...ids.filter(id=>id!==slot)]));
 }
 function write(key,value){
  if(removed(key)||!ownsSlot())return false;
  return remember()&&storage.set(member(key),value);
 }
 // 暂存失败时，保留未发出的助手消息。切换会话后也能回到本窗口继续编辑。
 function writeBuffered(key,value){
  if(removed(key)){buffered.delete(key);return false}
  if(write(key,value)){buffered.delete(key);return true}
  buffered.set(key,value);
  return false;
 }
 function flush(){
  for(const [key,value] of buffered)writeBuffered(key,value);
 }
 function hasPending(onlyKey){
  if(onlyKey!==undefined)return buffered.has(onlyKey)&&!removed(onlyKey);
  for(const key of buffered.keys())if(!removed(key))return true;
  return false;
 }
 // 新的多字段表单必须区分没有记录与读取失败，失败时禁止用空白表单覆盖旧值。
 function readChecked(key){
  if(removed(key)||!ownsSlot())throw new Error('当前窗口不能读取这份草稿');
  return buffered.has(key)?buffered.get(key):localStorage.getItem(member(key));
 }
 function read(key,formerKey=key){
  if(removed(key))return null;
  if(buffered.has(key))return buffered.get(key);
  if(!ownsSlot())return null;
  const own=storage.get(member(key));
  if(own!==null)return own;
  // 兼容旧版单窗口草稿。新位置写入成功后才移交，保存失败时旧副本仍在原位。
  const legacy=storage.get(formerKey);
  if(legacy!==null&&write(key,legacy)&&storage.get(formerKey)===legacy)storage.remove(formerKey);
  return legacy;
 }
 function discard(key){buffered.delete(key);if(ownsSlot())storage.remove(member(key))}
 function forgetProject(pid){
  forgotten.add(pid);
  for(const key of buffered.keys())if(removed(key))buffered.delete(key);
  storage.set(KEY+':removed-book:'+pid,'1');
  for(const listener of forgetListeners)listener(pid);
 }
 return {ready:initialize(),writer,liveWriter,markWriter,clearAbandonedWriters,member,read,readChecked,write,writeBuffered,flush,hasPending,discard,forgetProject,onForget};
})();
