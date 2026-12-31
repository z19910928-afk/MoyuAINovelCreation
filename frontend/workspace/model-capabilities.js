'use strict';

// 模型能力、连接状态与题材缓存。

let authorSettings=null;

function authorAcceptSettings(data){authorSettings=data}
function authorAcceptTaskConnections(data){authorSettings.task_connections=data}

/* ========== Studio 专业长篇开书立项向导与全书推进条 ========== */
const MoyuStudioModelCapabilities=(()=>{
 function formatScale(value){
  if(typeof MoyuModelPicker!=='undefined'&&typeof MoyuModelPicker.formatScale==='function')return MoyuModelPicker.formatScale(value);
  const n=Number(value||0);
  if(!Number.isFinite(n)||n<=0)return '';
  if(n>=950000){const m=n/1000000;return Math.abs(m-Math.round(m))<0.08?`${Math.round(m)}M`:`${m.toFixed(1)}M`}
  if(n>=1000){
   if(n===131072||n===128000)return '128K';
   if(n===65536||n===64000)return '64K';
   if(n===32768||n===32000)return '32K';
   if(n===16384||n===16000)return '16K';
   if(n===8192||n===8000)return '8K';
   return `${Math.round(n/1000)}K`;
  }
  return String(Math.round(n));
 }
 function buildRetrievalProfile(contextWindow){
  const ctx=Number(contextWindow||0);
  if(ctx>=500000)return {max_tokens:2400000,chapter_top_k:180,recent_window:60,memory_top_k:1000,record_top_k:500,min_term_coverage:0};
  if(ctx>=190000)return {max_tokens:520000,chapter_top_k:80,recent_window:25,memory_top_k:400,record_top_k:250,min_term_coverage:0};
  if(ctx>=120000)return {max_tokens:300000,chapter_top_k:50,recent_window:15,memory_top_k:250,record_top_k:160,min_term_coverage:0};
  if(ctx>=60000)return {max_tokens:150000,chapter_top_k:30,recent_window:8,memory_top_k:120,record_top_k:80,min_term_coverage:0};
  if(ctx>=28000)return {max_tokens:64000,chapter_top_k:24,recent_window:5,memory_top_k:80,record_top_k:60,min_term_coverage:0};
  return {max_tokens:24000,chapter_top_k:20,recent_window:3,memory_top_k:60,record_top_k:40,min_term_coverage:0};
 }
 function inferLocal(model){
  if(typeof MoyuModelPicker!=='undefined'&&typeof MoyuModelPicker.inferCapabilities==='function')return MoyuModelPicker.inferCapabilities(model);
  const raw=String(model||'').trim().toLowerCase();
  if(!raw)return {known:false,context_window:null,max_output_tokens:null,is_thinking:false,source:'unknown'};
  const name=raw.includes('/')?raw.slice(raw.lastIndexOf('/')+1):raw;
  let suffixCtx=null;
  for(const match of raw.matchAll(/(?:^|[-_:/@])(\d+(?:\.\d+)?)\s*([mk])(?:$|[-_:/@])/gi)){
   const tokens=Math.round(Number(match[1])*(match[2].toLowerCase()==='m'?1000000:1000));
   if(tokens>=8000&&tokens<=10000000)suffixCtx=Math.max(suffixCtx||0,tokens);
  }
  let ctx=null,out=null,thinking=/reasoner|thinking|\br1\b|qwq|glm-z1|deepseek-flash/i.test(name);
  if(/deepseek-flash|deepseek-v4/.test(name)){ctx=1000000;out=64000;thinking=true}
  else if(/deepseek-reasoner|deepseek-r1/.test(name)){ctx=128000;out=64000;thinking=true}
  else if(/deepseek-chat|deepseek-v3/.test(name)){ctx=128000;out=8192}
  else if(/gemini-(?:2\.5|3|1\.5-pro|2\.0-flash|flash)/.test(name)){ctx=1048576;out=65536;if(/2\.5|gemini-3|thinking/.test(name))thinking=true}
  else if(/gpt-5/.test(name)){ctx=1047576;out=64000;thinking=true}
  else if(/gpt-4\.1/.test(name)){ctx=1047576;out=32768}
  else if(/^o[134](?:$|[-_.])/.test(name)){ctx=200000;out=100000;thinking=true}
  else if(/gpt-4o/.test(name)){ctx=128000;out=16384}
  else if(/claude/.test(name)&&/(?:1m|opus-4[-.]6|sonnet-4[-.]6)/.test(name)){ctx=1000000;out=64000;thinking=true}
  else if(/claude/.test(name)&&/(?:opus-4|sonnet-4|3[-.]7|3[-.]5)/.test(name)){ctx=200000;out=64000;if(!/3[-.]5/.test(name))thinking=true}
  else if(/qwen-long|glm-4-long|glm-long/.test(name)||(/qwen/.test(name)&&/1m/.test(name))){ctx=1000000;out=32768}
  else if(/minimax|abab6\.5s/.test(name)){ctx=1000000;out=64000;if(/m1|m2|reason/.test(name))thinking=true}
  else if(/kimi-k2|kimi-latest|moonshot-v1-auto/.test(name)){ctx=256000;out=32768}
  else if(/qwen3|qwq|qwen-max|qwen-plus|qwen-turbo|glm-4|glm-z1|doubao/.test(name)){ctx=131072;out=32768;if(/qwen3|qwq|glm-z1/.test(name))thinking=true}
  if(suffixCtx!==null){ctx=Math.max(ctx||0,suffixCtx);if(out===null)out=ctx>=500000?64000:ctx>=120000?32768:8192}
  const known=!!(ctx||out);
  return {known,context_window:ctx,max_output_tokens:out?Math.min(128000,out):null,is_thinking:thinking,source:known?'model_catalog':'unknown'};
 }
 function resolve(model,baseUrl='',serverCaps=null){
  const srv=serverCaps&&typeof serverCaps==='object'?serverCaps:null;
  const local=inferLocal(model);
  const ctx=Number(srv?.context_window||srv?.contextWindow||local.context_window||0)||null;
  const rawOut=Number(srv?.max_output_tokens||srv?.maxOutputTokens||local.max_output_tokens||0)||null;
  const maxOutputTokens=rawOut?Math.min(128000,Math.round(rawOut)):null;
  const known=Boolean(srv?.known||ctx||maxOutputTokens);
  const profile=srv?.recommended_retrieval_profile&&typeof srv.recommended_retrieval_profile==='object'
   ?{...buildRetrievalProfile(ctx),...srv.recommended_retrieval_profile}
   :buildRetrievalProfile(ctx);
  return {
   known,
   model:String(model||''),
   contextWindow:ctx,
   maxOutputTokens,
   contextLabel:srv?.context_label||formatScale(ctx),
   outputLabel:srv?.output_label||formatScale(maxOutputTokens),
   isThinking:Boolean(srv?.is_thinking??local.is_thinking),
   source:srv?.source||local.source||'unknown',
   retrievalProfile:profile,
   approxChars:ctx?Math.round(profile.max_tokens/3):0,
  };
 }
 let cachedServerCaps=null;
 let cachedServerProject='';
 function setServerCaps(projectId,caps){
  cachedServerProject=String(projectId||'');
  cachedServerCaps=caps&&typeof caps==='object'?caps:null;
 }
 function activeCapabilities(){
  const pid=typeof requestedProject==='string'?requestedProject:'';
  const model=String(authorSettings?.model||(typeof aiStatus!=='undefined'?aiStatus?.model:'')||'');
  const baseUrl=String(authorSettings?.base_url||'');
  const serverCaps=authorSettings?.model_capabilities||(cachedServerProject===pid?cachedServerCaps:null);
  return resolve(model,baseUrl,serverCaps);
 }
 return {formatScale,buildRetrievalProfile,resolve,setServerCaps,activeCapabilities};
})();

globalThis.MoyuStudioModelCapabilities=MoyuStudioModelCapabilities;

function authorAIModelConfigured(){
 return Boolean(aiStatus?.configured||aiStatus?.mode==='provider');
}

function authorConceptionModelReady(cat=null){
 return Boolean(
  authorAIModelConfigured()
  ||cat?.planner_model?.configured
  ||authorConceptionCatalogCache?.planner_model?.configured
 );
}

let authorConceptionCatalogCache=null;

let authorConceptionCatalogPlatform='';

// 请求可能乱序返回。较早的请求可供原调用方读取，不能覆盖后选的平台。
// 切书、保存提示词或手动刷新题材库后，旧数据对所有调用方均已失效。
let authorCatalogGeneration=0;
let authorCatalogRequest=0;
function authorStartCatalogRead(){
 return {generation:authorCatalogGeneration,request:++authorCatalogRequest};
}
function authorInvalidateCatalog(){
 authorCatalogGeneration++;
 authorConceptionCatalogCache=null;authorConceptionCatalogPlatform='';
}

function authorCacheConceptionCatalog(data,platform,read){
 if(read){
  if(read.generation!==authorCatalogGeneration)return false;
  if(read.request!==authorCatalogRequest)return true;
 }else authorCatalogGeneration++;
 authorConceptionCatalogCache=data;authorConceptionCatalogPlatform=platform;
 return true;
}
