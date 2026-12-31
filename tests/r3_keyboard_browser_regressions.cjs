'use strict';

// 从仓库根运行。只使用隔离页面的静态资源和本机合成内容。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const playwright=require(process.env.MOYU_PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.MOYU_BROWSER_ENGINE||'chromium';
const root=path.resolve(__dirname,'../frontend');
const base='http://127.0.0.1:41275';
const errors=[],cases=[];
async function check(browser,width){
 const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',isMobile:engine!=='firefox'&&width<700,hasTouch:width<1000});
 try{
  await ctx.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base){errors.push({width,outside:url.origin});return route.abort()}
   if(url.pathname.startsWith('/api/'))return route.fulfill({status:503,json:{error:'离线测试'}});
   const file=path.resolve(root,url.pathname==='/'?'index.html':url.pathname.slice(1));
   if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){errors.push({width,missing:url.pathname});return route.abort()}
   return route.fulfill({path:file});
  });
  await ctx.addInitScript(()=>{
   sessionStorage.setItem('moyu.studio.enteredProject','pane-check');
   localStorage.setItem('mo-yu-novel-v1:current-project','pane-check');
  });
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push({width,error:e.message}));
  p.setDefaultTimeout(5000);
  await p.goto(base);
  const body=p.locator('#chapterBody'),chat=p.locator('#agentChatInput');
  const title=p.locator('#chapterTitle');
  const checkMode=async mode=>{
   const state=await p.evaluate(mode=>{
    const forbidden=[];
    if(mode==='results')forbidden.push('#agentChat');
    if(innerWidth<700&&mode!=='collapsed')forbidden.push('.workbench-library','.workbench-manuscript');
    if(mode==='collapsed')forbidden.push('#agentChat','#workbenchResults');
    const reachable=[];
    for(const selector of forbidden)for(const n of document.querySelectorAll(selector+' :is(button,input,select,textarea,summary,[tabindex])')){
     if(n.disabled||n.tabIndex<0)continue;
     n.focus({preventScroll:true});
     if(document.activeElement===n)reachable.push(n.id||n.title||n.className||n.tagName);
    }
    return reachable;
   },mode);
   cases.push({name:width+' 像素 '+mode,width,mode,passed:!state.length,reachable:state});
   if(state.length)errors.push({width,mode,reachable:state});
  };
  await body.waitFor();
  const value=await title.inputValue();
  const theme=await p.locator('#themeToggleBtn').evaluate(n=>({inside:n.scrollWidth<=n.clientWidth+1,hasName:!!n.getAttribute('aria-label')}));
  if(!theme.inside||!theme.hasName)errors.push({width,theme});
  const readTheme=page=>page.locator('#themeToggleBtn').evaluate(btn=>({
   active:document.documentElement.dataset.theme||'light',button:btn.dataset.theme,
   saved:localStorage.getItem('moyu.ui.theme')
  }));
  const cycle=async page=>{
   await page.locator('#themeToggleBtn').click();
   return readTheme(page);
  };
  const checkTheme=(name,mode,states,expected)=>{
   const passed=states.every(({active,button,saved},i)=>active===button&&active===expected[i][0]&&saved===expected[i][1]);
   cases.push({name,width,mode,passed,states});
   if(!passed)errors.push({width,mode,states});
  };
  if(width===390){
   await p.evaluate(()=>{
    const save=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(this===localStorage&&key==='moyu.ui.theme')throw new DOMException('无法保存主题','QuotaExceededError');
     return save.call(this,key,value);
    };
   });
   checkTheme('无法保存主题时，当前窗口仍可连续切换宣纸、暗夜和浅白','theme-local',
    [await cycle(p),await cycle(p),await cycle(p)],[['paper',null],['dark',null],['light',null]]);
  }
  if(width===1440){
   const other=await ctx.newPage();
   other.on('pageerror',e=>errors.push({width,error:e.message}));
   other.setDefaultTimeout(5000);
   try{
    await other.goto(base);
    await other.locator('#chapterBody').waitFor();
    const states=[await cycle(p),await cycle(other),await cycle(p),await readTheme(other)];
    await other.reload();
    await other.locator('#chapterBody').waitFor();
    states.push(await readTheme(other));
    checkTheme('两窗按各自可见主题切换，重新打开后采用最后保存的选择','theme-windows',states,
     [['paper','paper'],['paper','paper'],['dark','dark'],['paper','dark'],['dark','dark']]);
   }finally{await other.close()}
  }
  const archive='#agentChat [data-right-pane-tab="results"]';
  const back='#workbenchResults [data-workbench-results-close]';
  const reopen='[data-right-pane-reopen]';
  const press=async (from,to)=>{
   await p.locator(from).first().focus();
   await p.keyboard.press('Enter');
   const focused=await p.evaluate(()=>document.activeElement?.outerHTML.slice(0,160));
   assert.ok(await p.locator(to).first().evaluate(el=>document.activeElement===el),
    width+' 像素，从 '+from+' 打开后应聚焦 '+to+'，实际为 '+focused);
  };
  if(width<1040)await press(reopen,archive);
  await chat.fill('未发送的草稿');
  await press(archive,back);
  await p.locator('#workbenchResults').waitFor();
  await checkMode('results');
  await press(back,archive);
  await chat.waitFor();
  await checkMode('chat');
  assert.equal(await chat.inputValue(),'未发送的草稿');
  await press('#agentChat [data-right-pane-collapse]',reopen);
  await checkMode('collapsed');
  await press(reopen,archive);
  assert.equal(await chat.inputValue(),'未发送的草稿');
  await p.locator(archive).click();
  await p.locator(back).click();
  await p.locator('#agentChat [data-right-pane-collapse]').click();
  await p.locator(reopen).first().click();
  assert.equal(await chat.inputValue(),'未发送的草稿');
  await p.locator('#agentChat [data-right-pane-collapse]').click();
  await body.click();
  assert.ok(await body.evaluate(el=>el===document.activeElement));
  assert.equal(await title.inputValue(),value);
  await title.fill('第一章 返回后可编辑');
  assert.equal(await p.evaluate(()=>chapter().title),'第一章 返回后可编辑');
 }finally{await ctx.close()}
}
(async()=>{
 const browser=await playwright[engine].launch({headless:true});
 try{for(const width of [390,699,700,768,1440])await check(browser,width)}
 finally{await browser.close()}
 const passed=errors.length===0&&cases.length===17;
 console.log(JSON.stringify({engine,passed,cases,errors}));
 if(!passed)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
