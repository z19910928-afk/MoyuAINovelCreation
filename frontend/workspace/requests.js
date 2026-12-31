'use strict';

// 服务请求、私有生成流与页面加载有效期。

let authorLoadToken=0;

// 刷新时，旧页已发出的请求可能先于 pagehide 被取消。不要让它的回调再发起后台查询。
// 作者取消关窗时允许继续使用；从浏览器的往返缓存回来也恢复读取。
// 浏览器前进或后退时会恢复原页面。已离开过的那一轮请求仍然过期。
let authorDepartureEvent=null,authorDepartureGeneration=0;
window.addEventListener('beforeunload',event=>{authorDepartureGeneration++;authorDepartureEvent=event});
window.addEventListener('pagehide',event=>{authorDepartureGeneration++;authorDepartureEvent=event});
window.addEventListener('pageshow',()=>{authorDepartureEvent=null});
function authorBackgroundReadsAllowed(){
 return !authorDepartureEvent||authorDepartureEvent.defaultPrevented;
}

// 用户取消退出后，新的操作可以继续。退出前发出的请求已经被浏览器取消，不能再接着询问下一项。
function authorReadStillCurrent(){
 const started=authorDepartureGeneration;
 return ()=>started===authorDepartureGeneration&&authorBackgroundReadsAllowed();
}

function authorNextPageLoad(){return ++authorLoadToken}

// 只校验正式回复，不校验规划候选、未保存表单、草稿和编辑中的新增内容。
function authorHasBlueprintReply(data){
 const bp=data?.blueprint,seen=new Set();
 const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
 const record=(row,keys)=>!!row&&typeof row==='object'&&!Array.isArray(row)&&keys.every(key=>typeof row[key]==='string');
 const part=(row,keys)=>{
  if(!record(row,keys)||!id(row.id)||seen.has(row.id))return false;
  seen.add(row.id);return true;
 };
 return Number.isSafeInteger(data?.version)&&data.version>=0&&
  record(bp,['premise','genre','audience','tone','contract','outline'])&&
  Array.isArray(bp.volumes)&&bp.volumes.every(v=>part(v,['title','summary'])&&
   Array.isArray(v.chapters)&&v.chapters.every(ch=>part(ch,['title','goal','pov','hook'])&&
    (ch.chapter_id===undefined||id(ch.chapter_id))&&Array.isArray(ch.scenes)&&
    ch.scenes.every(sc=>part(sc,['title','goal','pov','location']))));
}

async function authorJSON(path,options={}){
 const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});
 const value=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(value.error||`请求未完成（${response.status}）`);
 if(path==='/api/blueprint'&&!authorHasBlueprintReply(value))
  throw new Error('未读到完整的创作规划，草稿已保留，请重新读取。');
 return value;
}

const authorPrivateAbortControllers=new Set();

function authorAbortPrivateStreams(){
 for(const ctrl of authorPrivateAbortControllers){try{ctrl.abort()}catch{}}
 authorPrivateAbortControllers.clear();
}

function authorTrackPrivateStream(controller){authorPrivateAbortControllers.add(controller)}
function authorReleasePrivateStream(controller){authorPrivateAbortControllers.delete(controller)}
