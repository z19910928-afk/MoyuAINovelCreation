'use strict';

// 目录选择状态与折叠记录。

let authorSelectedVolumeId=null;

function authorClearVolumeSelection(){authorSelectedVolumeId=null}

function authorSelectVolume(id){authorSelectedVolumeId=id}

let authorOutlineMeta={scope:'',volume_guides:{},stages_by_volume:{},chapter_plan_exts:{}};

let authorOutlineMetaPromise=null;

let authorOutlineMetaPromiseScope='';

function authorResetOutline(){
 authorSelectedVolumeId=null;
 authorOutlineMeta={scope:'',volume_guides:{},stages_by_volume:{},chapter_plan_exts:{}};
 authorOutlineMetaPromise=null;
 authorOutlineMetaPromiseScope='';
}

function authorExpireOutlineRequest(){authorOutlineMetaPromise=null;authorOutlineMetaPromiseScope=''}
function authorExpireOutline(){authorOutlineMeta.scope=''}
function authorAcceptStages(volume,stages){authorOutlineMeta.stages_by_volume[volume]=stages}
function authorAcceptChapterExt(plan,ext){authorOutlineMeta.chapter_plan_exts[plan]=ext}
function authorAcceptVolumeGuide(volume,guide){authorOutlineMeta.volume_guides[volume]=guide}

async function authorEnsureOutlineMetaReady({force=false}={}){
 const scope=authorOutlineScopeKey();
 const opPid=requestedProject,opBid=state.branch_id||'main';
 if(!backendOnline||!opPid)return authorOutlineMeta;
 if(authorOutlineMetaPromise&&!force&&authorOutlineMetaPromiseScope===scope)return authorOutlineMetaPromise;
 if(!force&&authorOutlineMeta.scope===scope)return authorOutlineMeta;
 const reqPromise=(async()=>{
  try{
   const data=await authorJSON('/api/studio/outline/meta',{headers:{'X-Moyu-Project':opPid,'X-Moyu-Branch':opBid}});
   if(authorOutlineMetaPromise!==reqPromise||authorOutlineScopeKey()!==scope)return authorOutlineMeta;
   const {volume_guides,stages_by_volume,chapter_plan_exts}=data||{};
   if(![volume_guides,stages_by_volume,chapter_plan_exts].every(value=>
     value&&typeof value==='object'&&!Array.isArray(value)))throw new Error('目录资料不完整');
   authorOutlineMeta={scope,volume_guides,stages_by_volume,chapter_plan_exts};
  }catch{
   if(authorOutlineMetaPromise===reqPromise&&authorOutlineScopeKey()===scope)authorExpireOutline();
  }
  finally{
   if(authorOutlineMetaPromise===reqPromise){authorOutlineMetaPromise=null;authorOutlineMetaPromiseScope=''}
  }
  return authorOutlineMeta;
 })();
 authorOutlineMetaPromise=reqPromise;
 authorOutlineMetaPromiseScope=scope;
 return reqPromise;
}

function authorVolumePlanSubtreeOpen(volId){
 return authorReadTreeCollapsedSet().has('volplan_open:'+volId);
}

function authorToggleVolumePlanSubtree(volId){
 const set=authorReadTreeCollapsedSet();
 const k='volplan_open:'+volId;
 if(set.has(k))set.delete(k);else set.add(k);
 authorWriteTreeCollapsedSet(set);
 return set.has(k);
}

function authorTreeCollapseKey(){
 const pid=(typeof requestedProject==='string'&&requestedProject)||state?.project?.id||'default';
 return `moyu.studio.treeCollapsed.${pid}`;
}

function authorReadTreeCollapsedSet(){
 try{
  const parsed=JSON.parse(localStorage.getItem(authorTreeCollapseKey())||'[]');
  return new Set(Array.isArray(parsed)?parsed.map(String):[]);
 }catch{return new Set()}
}

function authorWriteTreeCollapsedSet(set){
 try{localStorage.setItem(authorTreeCollapseKey(),JSON.stringify([...set]))}catch{}
}

function authorIsTreeCollapsed(key){
 return authorReadTreeCollapsedSet().has(String(key));
}

const authorTreeUserToggled=new Set();

function authorRecordTreeToggle(key){if(key)authorTreeUserToggled.add(key)}

function authorToggleTreeCollapsed(key,forceCollapsed){
 const set=authorReadTreeCollapsedSet();
 const k=String(key);
 authorTreeUserToggled.add(k);
 const next=typeof forceCollapsed==='boolean'?forceCollapsed:!set.has(k);
 if(next)set.add(k);else set.delete(k);
 authorWriteTreeCollapsedSet(set);
 return next;
}
