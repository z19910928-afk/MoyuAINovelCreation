'use strict';

// 开书内部任务识别与记录。

const AUTHOR_WIZARD_RUN_KEY='moyu.studio.wizruns';

function authorLoadWizardRunIds(){
 try{
  const list=JSON.parse(localStorage.getItem(AUTHOR_WIZARD_RUN_KEY)||'[]');
  return new Set(Array.isArray(list)?list.slice(-80):[]);
 }catch{return new Set()}
}

function authorRegisterWizardRunId(runId){
 if(!runId)return;
 const set=authorLoadWizardRunIds();
 set.add(runId);
 try{localStorage.setItem(AUTHOR_WIZARD_RUN_KEY,JSON.stringify([...set].slice(-80)))}catch{}
}

function authorIsWizardInternalBrainstorm(candidate){
 if(!candidate||candidate.task!=='brainstorm')return false;
 const runIds=authorLoadWizardRunIds();
 if(candidate.ai_run_id&&runIds.has(candidate.ai_run_id))return true;
 const instr=String(candidate.instruction||'');
 if(instr.includes('【开书立项构思】')||instr.includes('正在立项一部名为《')||instr.includes('想写一部名为《'))return true;
 const text=String(candidate.text||candidate.result?.text||'');
 if(candidate.response_format==='json'||/"directions"\s*:\s*\[/.test(text)){
  if(candidate.source?.mode==='structure'||text.includes('"foreshadowing"')||text.includes('方向一'))return true;
 }
 return false;
}
