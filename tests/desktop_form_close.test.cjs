'use strict';

// Run the actual form builders, exit checks and beforeunload listener against
// in-memory controls. No Electron, browser, saved book, disk writes or network.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const vm=require('node:vm');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
function source(file,start,end){
 const code=fs.readFileSync(path.join(root,'frontend',file),'utf8');
 const from=code.indexOf(start),to=code.indexOf(end,from+1);
 assert.ok(from>=0&&to>from,file);
 return code.slice(from,to);
}
function fixture(){
 const live=new Set();
 const controls={};
 const document={
  body:{append(el){live.add(el);el.isConnected=true}},
  createElement(){
   const cancel={},submit={disabled:false},form={},fields=[];
   return {dataset:{},cancel,submit,form,fields,
    set innerHTML(markup){
     for(const [tag,html,id,body] of markup.matchAll(/<(input|textarea)\b[^>]*\bid="([^"]+)"[^>]*>(?:([^<]*)<\/textarea>)?/g)){
      const value=body||tag.match(/value="([^"]*)"/)?.[1]||'';
      fields.push(controls[id]={value,defaultValue:value,tagName:html.toUpperCase(),
       readOnly:tag.includes(' readonly'),focus(){},select(){},dispatchEvent(){}});
     }
    },
    querySelector(q){
     if(q.startsWith('#'))return controls[q.slice(1)];
     if(q==='textarea:not([readonly])'||q==='[data-text-input]')return fields.find(f=>f.tagName==='TEXTAREA'&&!f.readOnly);
     return {'[data-close]':cancel,'[data-text-cancel]':cancel,'[type="submit"]':submit,form}[q];
    },
    querySelectorAll(q){assert.equal(q,'input,textarea,select');return fields;},
    setAttribute(){},addEventListener(){},showModal(){this.open=true},close(){this.open=false},
    remove(){live.delete(this);this.isConnected=false},
   };
  },
  querySelectorAll(q){
   if(q==='.author-form')return [...live];
   return [...live].filter(el=>q.includes('[data-writing-form]')&&'writingForm' in el.dataset);
  },
  querySelector(q){
   if(q==='[data-text-request][open] [data-text-input]'){
    return [...live].find(el=>el.open&&'textRequest' in el.dataset)?.querySelector('[data-text-input]');
   }
   return q.includes('[type="submit"]:disabled')&&this.querySelectorAll(q).find(el=>el.submit.disabled);
  },
 };
 let close;
 const context=vm.createContext({document,window:{addEventListener(name,fn){if(name==='beforeunload')close=fn}},
  crypto,Event,authorBlueprint:{volumes:[{id:'v',chapters:[{id:'c'}]}]},authorBlueprintLocked:()=>false,
  authorBlueprintDirty:false,authorDetailDrafts:{unsaved:()=>false},authorRememberEditorPosition(){},
  authorCacheBlueprint(){},currentWorkspace:()=>({}),requireWorkspace(){},requestedProject:'p',state:{branch_id:'main',plot:{}},
  MoyuSync:{copy:structuredClone},esc:String,escTextarea:String,textRequestCancel:null,
  independentWrite:false,adopting:false,syncInFlight:false,earlierWorkspaceWrites:new Set(),draftTimer:null,
  mergePending:null,isDirty:()=>false,composingEditorBinding:()=>null,composingCandidateBinding:()=>null,
  hasUnstoredCandidateEdits:()=>false,windowDrafts:{flush(){}},watchCandidateAfterClosePrompt(){}});
 const run=code=>vm.runInContext(code,context);
 run(source('app.js','const workspaceExitChecks=',"registerWorkspaceExitCheck('instruction'"));
 run(source('app.js','function requestText(','function modal('));
 run(source('workspace/platform.js','function authorFormHasEdits(','function authorDownloadBlob('));
 run(source('workspace/blueprint.js','function authorVolumeForm(','registerWorkspaceAction("addVolume"'));
 run(source('workspace/library.js','function authorCreateTypedRecord(','function authorWorkbenchLibrary('));
 run(source('author-workspace.js','function workspaceCloseReasons()','MoyuStudioAppUpdater.init()'));
 function blocked(){
  const event={preventDefault(){this.defaultPrevented=true}};
  close(event);
  assert.equal(!!event.defaultPrevented,run("workspaceCloseReasons().includes('editor-forms')"));
  return !!event.defaultPrevented;
 }
 return {run,blocked,controls,get form(){return [...live].at(-1)}};
}
for(const [name,open,field] of [
 ['卷纲','authorVolumeForm({summary:"原有卷纲"})','volumeSummary'],
 ['章纲','authorPlannedChapterForm("v")','planChapterGoal'],
 ['场景','authorSceneForm("v","c")','planSceneGoal'],
 ['快速伏笔','authorQuickPlotModal()','quickPlotText'],
 ['审查理由','requestText("原因","已有文字")',null],
]){
 test(name+'手改才拦截关窗，还原或主动取消后解除',()=>{
  const f=fixture();f.run(open);
  const input=field?f.controls[field]:f.form.querySelector('[data-text-input]');
  const original=input.value;
  assert.equal(f.blocked(),false,'初始值不误报');
  input.value+='新输入';
  assert.equal(f.blocked(),true,'退出前应有提醒');
  assert.equal(input.value,original+'新输入');
  input.value=original;
  assert.equal(f.blocked(),false);
  input.value='另一段';f.form.cancel.onclick();
  assert.equal(f.blocked(),false);
 });
}
test('等待提交回执期间保留退出提醒，成功后解除',async()=>{
 const f=fixture();
 const done=Promise.withResolvers();
 const wrap=f.run('authorForm')('卷纲','<textarea id="volumeSummary"></textarea>',()=>done.promise);
 const pending=wrap.form.onsubmit({preventDefault(){}});
 assert.equal(f.blocked(),true);
 done.resolve();await pending;
 assert.equal(f.blocked(),false);
});

test('预设类型和已确认的联动改名不误报，原有描述手改仍提醒',()=>{
 const f=fixture();
 const html='<input id="recordType" value="人物"><input id="recordName" value="甲">'+
  '<input id="recordAliases" value=""><textarea id="recordDesc">原稿</textarea>';
 f.run('function editRecord(){authorForm("设定",'+JSON.stringify(html)+',()=>{})}');
 f.run('authorCreateTypedRecord("地点")');
 assert.equal(f.controls.recordType.value,'地点');
 assert.equal(f.blocked(),false);
 const update=source('workspace/world.js','onRenamed:updated=>{','}});');
 const renamed=f.run('(nameInput,aliasesInput)=>({'+update+'}}).onRenamed')(f.controls.recordName,f.controls.recordAliases);
 renamed({name:'乙',aliases:['曾用名']});
 assert.equal(f.blocked(),false);
 f.controls.recordDesc.value='改过描述';
 renamed({name:'丙',aliases:['曾用名']});
 assert.equal(f.blocked(),true);
 f.controls.recordDesc.value='原稿';
 assert.equal(f.blocked(),false);
});

test('保留已有的提交失败输入，关闭只读确认框不误报',async()=>{
 const f=fixture();
 const wrap=f.run('authorForm')('交接','<textarea id="previous" readonly>旧章</textarea><textarea id="goal">本章</textarea>',async()=>{throw Error('合成失败')});
 f.controls.goal.value='继续追查';
 const error={};
 const query=wrap.querySelector.bind(wrap);
 wrap.querySelector=q=>q==='.form-error'?error:query(q);
 await wrap.form.onsubmit({preventDefault(){}});
 assert.equal(error.textContent,'合成失败');
 assert.equal(wrap.submit.disabled,false);
 assert.equal(f.controls.goal.value,'继续追查');
 assert.equal(f.blocked(),true);
 wrap.cancel.onclick();
 const info=f.run('authorForm')('核对','<textarea id="preview" readonly>提示</textarea>',()=>{});
 info.submit.disabled=true;
 assert.equal(f.blocked(),false);
});
