'use strict';

// 进度订阅、计时和跟踪记录。

const traceHub=(()=>{
  let supported=null,es=null,retryTimer=null,tickTimer=null,notifyTimer=null,retryDelay=1500;
  // 切书再切回时，旧请求仍属于上一次连接。
  let generation=0,connecting=false,resumeController=null;
  let scopePid='',scopeBid='',traces=[],dockExpanded=false,historyExpanded=false;
  const openThoughts=new Map(),userToggled=new Set(),listeners=new Set();
  const fmtSec=ms=>{
   const sec=Math.max(0,Number(ms||0))/1000;
   return sec>=60?`${Math.floor(sec/60)}分${(sec%60).toFixed(0)}秒`:`${sec.toFixed(1)}s`;
  };
  const fmtTok=t=>{
   const parts=[];
   if(t.prompt_tokens>0)parts.push(`输入 ${t.prompt_tokens.toLocaleString()}`);
   if(t.reasoning_tokens>0)parts.push(`思考 ${t.reasoning_tokens.toLocaleString()}`);
   if(t.completion_tokens>0)parts.push(`输出 ${t.completion_tokens.toLocaleString()}`);
   return parts.length?`${parts.join(' · ')} tok`:'';
  };
  const liveElapsed=t=>{
   if(t.status==='running'&&typeof t._clientSeenMono==='number'){
    return Math.max(Number(t.elapsed_ms||0),Number(t._baseElapsed||0)+(performance.now()-t._clientSeenMono));
   }
   return Number(t.elapsed_ms||0);
  };
  const hydrateTrace=raw=>{
   if(!raw||typeof raw!=='object'||!raw.id)return null;
   return {...raw,_baseElapsed:Number(raw.elapsed_ms||0),_clientSeenMono:performance.now()};
  };
  const notifyListeners=(immediate=false)=>{
   if(immediate){
    if(notifyTimer){clearTimeout(notifyTimer);notifyTimer=null}
    for(const fn of [...listeners]){try{fn(traces)}catch{}}
    syncTicker();
    return;
   }
   if(notifyTimer)return;
   notifyTimer=setTimeout(()=>{
    notifyTimer=null;
    const flush=()=>{
     for(const fn of [...listeners]){try{fn(traces)}catch{}}
     syncTicker();
    };
    if(typeof requestAnimationFrame==='function'&&!document.hidden)requestAnimationFrame(flush);
    else flush();
   },180);
  };
  const syncTicker=()=>{
   const hasRunning=traces.some(item=>item.status==='running');
   if(hasRunning&&!tickTimer){
    tickTimer=setInterval(()=>{
     if(!traces.some(item=>item.status==='running')){clearInterval(tickTimer);tickTimer=null;return}
     updateLiveTimers();
    },250);
   }else if(!hasRunning&&tickTimer){
    clearInterval(tickTimer);tickTimer=null;
   }
  };
  const updateLiveTimers=()=>{
   document.querySelectorAll('[data-trace-elapsed]').forEach(el=>{
    const item=traces.find(t=>t.id===el.dataset.traceElapsed);
    if(item)el.textContent=fmtSec(liveElapsed(item));
   });
  };
  const upsertTrace=raw=>{
   const item=hydrateTrace(raw);if(!item)return;
   if(item.project_id&&scopePid&&item.project_id!==scopePid)return;
   if(item.branch_id&&scopeBid&&item.branch_id!==scopeBid)return;
   let immediate=item.status!=='running';
   const idx=traces.findIndex(row=>row.id===item.id);
   if(idx>=0){
    const prev=traces[idx];
    if(item.thinking_text_unchanged&&!item.thinking_text&&prev.thinking_text){
     item.thinking_text=prev.thinking_text;
     if(item.thinking_truncated===undefined)item.thinking_truncated=prev.thinking_truncated;
    }
    if(prev.status==='running'&&item.status!=='running'&&!userToggled.has(item.id)){
     // 运行结束自动收拢思考框，保持界面清爽；若用户手动点开过则尊重用户选择
     openThoughts.set(item.id,false);
     if(!traces.some((r,i)=>i!==idx&&r.status==='running'))dockExpanded=false;
    }
    traces[idx]=item;
   }else{
    immediate=true;
    traces.unshift(item);
    if(traces.length>30)traces.length=30;
    if(item.status==='running'){
     if(!userToggled.has(item.id))openThoughts.set(item.id,true);
    }
   }
   notifyListeners(immediate);
  };
  const replaceSnapshot=list=>{
   const fresh=(Array.isArray(list)?list:[]).map(hydrateTrace).filter(Boolean).slice(0,30);
   traces=fresh;
   notifyListeners(true);
  };
  const closeStream=()=>{
   generation++;connecting=false;
   if(resumeController){resumeController.abort();resumeController=null}
   if(notifyTimer){clearTimeout(notifyTimer);notifyTimer=null}
   if(retryTimer){clearTimeout(retryTimer);retryTimer=null}
   if(tickTimer){clearInterval(tickTimer);tickTimer=null}
   if(es){const old=es;es=null;try{old.close()}catch{}}
  };
  const canOpen=()=>authorBackgroundReadsAllowed()&&!document.hidden&&backendOnline&&scopePid&&
   supported!==false&&typeof EventSource!=='undefined'&&location.protocol!=='file:';
  const scheduleReconnect=()=>{
   if(!canOpen()||retryTimer)return;
   const version=generation;
   retryTimer=setTimeout(()=>{
    if(version!==generation)return;
    retryTimer=null;openStream();
   },retryDelay);
   retryDelay=Math.min(10000,Math.round(retryDelay*1.7));
  };
  const openStream=()=>{
   if(!canOpen())return;
   closeStream();
   const url=`/api/studio/ai-trace/stream?project_id=${encodeURIComponent(scopePid)}&branch_id=${encodeURIComponent(scopeBid)}`;
   const source=new EventSource(url);
   es=source;
   const listen=(name,handle)=>source.addEventListener(name,event=>{
    if(es===source&&authorBackgroundReadsAllowed())handle(event);
   });
   listen('snapshot',ev=>{
    retryDelay=1500;
    try{const data=JSON.parse(ev.data||'{}');replaceSnapshot(data.traces)}catch{}
   });
   listen('trace',ev=>{
    retryDelay=1500;
    try{upsertTrace(JSON.parse(ev.data||'{}'))}catch{}
   });
   listen('cleared',()=>{
    traces=traces.filter(item=>item.status==='running');
    historyExpanded=false;
    notifyListeners(true);
   });
   listen('reconnect',()=>{
    closeStream();
    retryDelay=800;
    scheduleReconnect();
   });
   source.onerror=()=>{
    if(es===source){closeStream();scheduleReconnect()}
   };
  };
  const onVisible=()=>{if(!es&&!connecting)openStream()};
  // WebKit 会稍后才发起刚创建的订阅。旧页计时器和近况回调也可能先于 pagehide 运行。
  window.addEventListener('beforeunload',event=>{
   if(!connecting&&!retryTimer&&es?.readyState!==0)return;
   closeStream();
   const controller=resumeController=new AbortController();
   const options={capture:true,passive:true,signal:controller.signal};
   const resume=()=>{
    if(controller.signal.aborted||!event.defaultPrevented)return;
    controller.abort();
    resumeController=null;
    scheduleReconnect();
   };
   // 原生离页提示被拦下只代表出现弹窗。确认离开时，旧页仍可能计时和绘制。
   // 脚本发出的可取消通知不涉及系统弹窗，派发结束就已知道结果。
   if(!event.isTrusted){queueMicrotask(resume);return}
   for(const type of ['pointerdown','keydown','input'])window.addEventListener(type,resume,options);
   window.navigation?.addEventListener('navigateerror',resume,options);
  });
  window.addEventListener('pageshow',onVisible);
  async function connect(pid,bid){
   if(!authorBackgroundReadsAllowed())return;
   const nextPid=String(pid||'default-project'),nextBid=String(bid||'main');
   if(nextPid===scopePid&&nextBid===scopeBid&&(es||connecting||supported===false))return;
   scopePid=nextPid;scopeBid=nextBid;
   closeStream();
   traces=[];dockExpanded=false;historyExpanded=false;openThoughts.clear();userToggled.clear();
   notifyListeners(true);
   if(!backendOnline||supported===false||location.protocol==='file:')return;
   const version=generation,stillHere=authorReadStillCurrent();
   const current=()=>version===generation&&backendOnline&&stillHere();
   connecting=true;
   try{
    const resp=await fetch(`/api/studio/ai-trace/recent?project_id=${encodeURIComponent(scopePid)}&branch_id=${encodeURIComponent(scopeBid)}&limit=20`,{
     headers:{'X-Moyu-Project':scopePid,'X-Moyu-Branch':scopeBid}
    });
    if(!current())return;
    if(resp.status===404){supported=false;return}
    if(!resp.ok){if(resp.status>=500)scheduleReconnect();return}
    const data=await resp.json();
    if(!current())return;
    supported=true;
    replaceSnapshot(data.traces);
    if(current())openStream();
   }catch{
    if(current())scheduleReconnect();
   }finally{
    if(version===generation){
     connecting=false;
     // 作者取消退出时补回中断的订阅。正式离开会在 pagehide 清除重试。
     if(!stillHere())scheduleReconnect();
    }
   }
  }
  async function clearFinished(){
   if(!scopePid||!backendOnline||supported===false)return;
   traces=traces.filter(item=>item.status==='running');
   dockExpanded=false;historyExpanded=false;
   notifyListeners(true);
   try{
    await fetch('/api/studio/ai-trace/clear',{
     method:'POST',
     headers:{'Content-Type':'application/json','X-Moyu-Project':scopePid,'X-Moyu-Branch':scopeBid},
     body:'{}'
    });
   }catch{}
  }
  const thoughtOpenFor=trace=>{
   if(openThoughts.has(trace.id))return openThoughts.get(trace.id);
   return trace.status==='running'&&trace.thinking_chars>0;
  };
  function renderThoughtBlock(trace,{compact=false}={}){
   if(!trace)return '';
   const isRun=trace.status==='running';
   const hasThought=trace.thinking_chars>0&&typeof trace.thinking_text==='string'&&trace.thinking_text.length>0;
   const isOpen=thoughtOpenFor(trace);
   const secStr=trace.thinking_ms>0?fmtSec(trace.thinking_ms):fmtSec(liveElapsed(trace));
   if(hasThought){
    const label=isRun&&trace.stage==='thinking'
     ?`🧠 深度思考中（${secStr} · ${trace.thinking_chars} 字）`
     :`🧠 ${isRun?'已完成思考':'思考过程'}（${secStr} · ${trace.thinking_chars} 字）`;
    return `<details class="agent-chat-thought-box ${isRun&&trace.stage==='thinking'?'is-live':''} ${compact?'is-compact':''}" data-trace-thought="${esc(trace.id)}" ${isOpen?'open':''}>
     <summary><span>${esc(label)}</span><span class="agent-chat-thought-chevron" aria-hidden="true">▾</span></summary>
     <div class="agent-chat-thought-body" data-trace-scroll="${esc(trace.id)}">${esc(trace.thinking_text)}${trace.thinking_truncated?'\n\n…（思考内容较长，已展示前 24,000 字）':''}</div>
    </details>`;
   }
   if(trace.thinking_mode==='hidden_tokens'&&trace.reasoning_tokens>0){
    return `<div class="agent-chat-thought-note">🧠 模型已完成内部推理（约 ${trace.reasoning_tokens.toLocaleString()} token；该接口未公开思考原文）</div>`;
   }
   if(trace.thinking_mode==='direct'){
    return `<div class="agent-chat-thought-note">⚡ 当前模型为直出模式（未返回思考过程）${trace.output_chars>0?` · 已输出 ${trace.output_chars} 字`:''}</div>`;
   }
   if(trace.thinking_mode==='disabled'){
    return `<div class="agent-chat-thought-note">⚡ 已按模型设置关闭思考，直接生成输出${trace.output_chars>0?` · 已输出 ${trace.output_chars} 字`:''}</div>`;
   }
   if(isRun){
    return `<div class="agent-chat-thought-note is-live">⏳ 已发送至 ${esc(trace.returned_model||trace.model||'当前模型')}，等待首个思考或正文分片…</div>`;
   }
   return '';
  }
  function cleanTraceTitle(trace){
   const raw=String(trace?.title||trace?.role_label||'AI 运行');
   return raw
    .replace(/\s*[（(]\s*editorial_audit\s*[)）]/gi,' · 审校')
    .replace(/\s*[（(]\s*[a-z0-9_.-]+\s*[)）]/gi,'')
    .trim()||'AI 运行';
  }
  function renderTraceCard(trace,{compact=false,hideHeader=false}={}){
   if(!trace)return '';
   const isRun=trace.status==='running';
   const modelName=trace.returned_model||trace.model||'本机模型';
   const tokStr=fmtTok(trace);
   const stepsHtml=(Array.isArray(trace.steps)?trace.steps:[]).map(step=>{
    const ico=step.status==='done'?'✓':step.status==='running'?'●':step.status==='error'?'✕':'○';
    return `<span class="agent-chat-trace-step" data-step-status="${esc(step.status)}" title="${esc(step.detail||step.label)}"><i>${ico}</i><span>${esc(step.label)}</span></span>`;
   }).join('');
   const ctxChips=(Array.isArray(trace.context_summary)?trace.context_summary:[]).map(item=>`<span>${esc(item)}</span>`).join('');
   const outputNote=isRun&&trace.output_chars>0
    ?`<div class="agent-chat-trace-output-bar">✍️ 正在实时输出 · 已收到 <strong>${trace.output_chars}</strong> 字</div>`:'';
   const errNote=trace.error?`<p class="agent-chat-trace-error">${esc(trace.error)}</p>`:'';
   return `<div class="agent-chat-trace-card is-${esc(trace.status)} ${compact?'is-compact':''}" data-trace-card="${esc(trace.id)}">
    ${hideHeader?'':`<div class="agent-chat-trace-card-head">
     <div class="agent-chat-trace-title"><span class="agent-chat-trace-dot" aria-hidden="true"></span><strong>${esc(cleanTraceTitle(trace))}</strong><span class="agent-chat-trace-model" title="实际调用模型">${esc(modelName)}</span></div>
     <span class="agent-chat-trace-time" data-trace-elapsed="${esc(trace.id)}">${esc(fmtSec(liveElapsed(trace)))}</span>
    </div>`}
    <div class="agent-chat-trace-steps" aria-label="AI 运行步骤">${stepsHtml}</div>
    ${ctxChips?`<div class="agent-chat-trace-ctx" aria-label="本轮带入资料">${ctxChips}</div>`:''}
    ${renderThoughtBlock(trace,{compact})}
    ${outputNote}
    ${errNote}
    ${!isRun&&(tokStr||trace.output_chars>0)?`<div class="agent-chat-trace-meta">${trace.output_chars>0?`<span>产出 ${trace.output_chars} 字</span>`:''}${tokStr?`<span>${esc(tokStr)}</span>`:''}</div>`:''}
   </div>`;
  }
  function bindThoughtToggles(container){
   if(!container)return;
   container.querySelectorAll('details[data-trace-thought]').forEach(node=>{
    const id=node.dataset.traceThought;
    const summary=node.querySelector('summary');
    if(summary){
     summary.addEventListener('click',()=>{
      userToggled.add(id);
      openThoughts.set(id,!node.open);
     });
    }
    const body=node.querySelector('[data-trace-scroll]');
    if(body&&node.open){
     const item=traces.find(t=>t.id===id);
     if(item&&item.status==='running')body.scrollTop=body.scrollHeight;
    }
   });
  }
  return {
   connect,
   clearFinished,
   closeStream,
   onVisible,
   getTraces:()=>traces,
   getRunningChat:()=>traces.find(t=>t.channel==='chat'&&t.status==='running')||null,
   getChatTraces:()=>traces.filter(t=>t.channel==='chat'),
   isDockExpanded:()=>dockExpanded,
   setDockExpanded:v=>{dockExpanded=Boolean(v);notifyListeners(true)},
   isHistoryExpanded:()=>historyExpanded,
   setHistoryExpanded:v=>{historyExpanded=Boolean(v);notifyListeners(true)},
   renderThoughtBlock,
   renderTraceCard,
   bindThoughtToggles,
   fmtSec,
   liveElapsed,
   subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn)}
  };
 })();
 globalThis.MoyuStudioAITrace=traceHub;
