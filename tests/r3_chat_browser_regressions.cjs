'use strict';

// 已有会话、新对话和关闭后重新打开的本机草稿。
const assert=require('node:assert/strict');
const path=require('node:path');
const {openWorkbenchSection,closeWorkbenchResults}=require('./_studio_ui_helper.cjs');
require('./_workspace_cases.cjs')(async ({
  api, seed, test, read, saved, select, switchBook, waitEditor, openSibling, refreshPosition, chat, chatReady,
  prepareTwin, addBranch, branchOpen, browserType, env, serve, base, tmp, errors
})=>{
    const selected=async (p,sid)=>{
      await p.waitForFunction(id=>document.querySelector('.agent-chat-history [data-chat-session="'+id+'"]')?.getAttribute('aria-current')==='true'||document.querySelector('#agentChatTitle')?.textContent==='新对话',sid);
      await chatReady(p);
    };
    const openSession=async(p,sid)=>{
      const res=p.waitForResponse(r=>r.url().endsWith('/api/agent-chat/sessions/'+sid)&&r.request().method()==='GET');
      await p.evaluate(()=>MoyuAgentChat.refresh());
      await p.locator('[data-chat-history]').click();
      const item=p.locator('[data-chat-session="'+sid+'"]');
      await item.waitFor();
      await item.click();
      assert.ok((await res).ok());
      await selected(p,sid);
    };
    const session=async book=>(await api(book.id, '/api/agent-chat/sessions',{request_id:'Hseed_'+book.id})).session;
    const reenter=async(p,b)=>{
      await refreshPosition(p);await chatReady(p);
      assert.equal(await p.evaluate(()=>state.project.id),b.id);
    };
    const storageValues=(p,text)=>p.evaluate(v=>[...Object.entries(localStorage),...Object.entries(sessionStorage)].filter(([k,data])=>data.includes(v)).map(([k])=>k),text);
    const purge=async (page,book)=>{
      await page.evaluate(()=>authorExitToProjectHub());
      await page.locator('[data-project-purge="'+book.id+'"]').waitFor();
      page.on('dialog',d=>d.accept());
      const purged=page.waitForResponse(r=>r.url().endsWith('/api/studio/projects/'+book.id)&&r.request().method()==='DELETE');
      await page.locator('[data-project-purge="'+book.id+'"]').click();
      assert.ok((await purged).ok());
      await page.waitForFunction(id=>requestedProject!==id&&backendOnline&&view==='library'&&!document.querySelector('[data-project-open="'+id+'"]'),book.id);
    };
    await test('H01 两窗按同一顺序离开同书，甲乙各自回到原消息',async({page,book})=>{
      const peer=await prepareTwin(page,book),other=await seed('远方');
      await chat(page).fill('甲的回声');await chat(peer).fill('乙的回声');
      await switchBook(page,other);await switchBook(peer,other);
      await switchBook(page,book);await chatReady(page);
      await switchBook(peer,book);await chatReady(peer);
      assert.deepEqual(await Promise.all([chat(page).inputValue(),chat(peer).inputValue()]),['甲的回声','乙的回声']);
    });
    await test('H02 全新窗口恢复无会话旧版草稿、带入章节开关及换行文本',async({page,book})=>{
      await chatReady(page);
      const old='甲的旧稿\n\n换行与 😄。';
      await page.evaluate(([id,branch,old])=>{
        const prefix=KEY+':'+id;
        localStorage.setItem(prefix+':agent-chat-draft:'+branch+':new',JSON.stringify({content:old,include_chapter:false,references:[],pending:null,session_request_id:'legacy_1'}));
      },[book.id,book.branch,old]);
      const peer=await openSibling(page,book);await chatReady(peer);
      assert.equal(await chat(peer).inputValue(),old);
      assert.equal(await peer.locator('#agentChatIncludeChapter').isChecked(),false);
    });
    await test('H03 新窗恢复最近一条，旧空窗离开不得把最近草稿清空',async({page,book})=>{
      const p=await prepareTwin(page,book),other=await seed('重启');
      await chat(page).fill('独有的未发稿。');
      await page.goto('about:blank');
      await switchBook(p,other);
      const q=await openSibling(p,book);await chatReady(q);
      assert.equal(await chat(q).inputValue(),'独有的未发稿。');
    });
    await test('H04 切换历史会话后返回新对话仍保留待发草稿',async({page,book})=>{
      await chatReady(page);
      await chat(page).fill('新对话待发稿');
      const sid=(await session(book)).id;
      await openSession(page,sid);
      await chat(page).fill('历史会话的待发稿');
      await page.locator('[data-chat-new]').click();
      await chatReady(page);
      assert.equal(await chat(page).inputValue(),'新对话待发稿');
      await openSession(page,sid);
      assert.equal(await chat(page).inputValue(),'历史会话的待发稿');
    });
    await test('H05 两窗最后会话分别为已有对话与新话题，刷新仍各自留在原会话',async({page,book})=>{
      const peer=await prepareTwin(page,book);
      const sid=(await session(book)).id;
      await openSession(page,sid);
      await chat(page).fill('第一窗的历史会话');
      await peer.locator('[data-chat-new]').click();
      await chat(peer).fill('第二窗新话题');
      await reenter(page,book);await page.waitForFunction(()=>document.querySelector("#agentChatInput").value==="第一窗的历史会话",null,{timeout:3000}).catch(()=>{});
      assert.equal(await chat(page).inputValue(),'第一窗的历史会话');
      await reenter(peer,book);
      assert.equal(await chat(peer).inputValue(),'第二窗新话题');
    });
    await test('H06 删除合成样书后，仍打开的旧窗离页也不得写回聊天文本',async({page,book})=>{
      await seed('接续');const peer=await prepareTwin(page,book);
      const value='乙窗单独打开的草稿';await chat(peer).fill(value);
      await purge(page,book);
      await peer.goto('about:blank');
      assert.deepEqual(await storageValues(page,value),[]);
    });
    await test('H07 分支已分开，两个草稿在各自窗切换新书后仍然可采用',async({page,book})=>{
      const peer=await prepareTwin(page,book),other=await seed('双分支切换');
      const branch=addBranch(book,'H07');await branchOpen(peer,book.id,branch);await chatReady(peer);
      await chat(page).fill('甲窗主分支');await chat(peer).fill('乙窗支线');
      await switchBook(peer,other);await switchBook(page,other);
      await switchBook(page,book);await chatReady(page);
      await branchOpen(peer,book.id,branch);await chatReady(peer);
      assert.deepEqual(await Promise.all([chat(page).inputValue(),chat(peer).inputValue()]),['甲窗主分支','乙窗支线']);
    });
    await test('H08 未编辑的消息在离开和刷新时不重写旧聊天键',async({page,book})=>{
      await chatReady(page);
      await page.evaluate(()=>{
        const original=Storage.prototype.setItem;
        window.hDraftWrites=[];
        Storage.prototype.setItem=function(k,v){if(k.includes(':agent-chat-draft:')&&this===localStorage)window.hDraftWrites.push(k);return original.call(this,k,v)};
      });
      await switchBook(page,await seed('检查闲置写'));
      assert.deepEqual(await page.evaluate(()=>window.hDraftWrites),[]);
    });
    await test('H09 初始已有旧会话但仅新草稿可恢复，不能被自动选中空会话覆盖',async({page,book})=>{
      await chatReady(page);
      await session(book);
      await page.evaluate(([id,branch])=>localStorage.setItem(KEY+':'+id+':agent-chat-draft:'+branch+':new',
        JSON.stringify({content:'有一份新草稿',include_chapter:true,references:[]})),[book.id,book.branch]);
      const peer=await openSibling(page,book);await chatReady(peer);
      assert.equal(await chat(peer).inputValue(),'有一份新草稿');
    });


    const inSeparateBrowser=async(book,fn)=>{
      const profile=path.join(tmp, 'browser-'+book.id);
      const isolated=await browserType.launchPersistentContext(profile,{headless:true,env,viewport:{width:1440,height:950},locale:'zh-CN'});
      try{
        await isolated.route('**/*',serve);
        const p=isolated.pages()[0]||await isolated.newPage();
        p.on('pageerror',err=>errors.push(err.message));
        p.setDefaultTimeout(9000);
        await p.goto(base);
        await p.waitForFunction(()=>typeof backendOnline!=='undefined'&&backendOnline);
        if(!await p.evaluate(id=>state.project?.id===id&&view==='editor',book.id))await p.locator('[data-project-open="'+book.id+'"]').click();
        await waitEditor(p);
        await chatReady(p);
        await fn(p);
      }finally{
        await isolated.close();
      }
    };
    await test('H10 关闭整个浏览器再开启，恢复本机未发聊天与带入章节开关',async({book})=>{
      const value='重启恢复测试\n保留每行 🌙';
      await inSeparateBrowser(book,async p=>{
        await chat(p).fill(value);
        await p.locator('#agentChatIncludeChapter').evaluate(el=>{el.checked=false;el.dispatchEvent(new Event('change',{bubbles:true}))});
        assert.ok((await storageValues(p,value.split('\n')[0])).length>0);
      });
      await inSeparateBrowser(book,async p=>{
        assert.equal(await chat(p).inputValue(),value);
        assert.equal(await p.locator('#agentChatIncludeChapter').isChecked(),false);
      });
    });
    await test('H11 关闭整个浏览器再开启，旧版已选中历史会话仍可恢复',async({book})=>{
      const sid=(await session(book)).id;
      const value='历史会话保留待发送文本，不能覆盖新版';
      await inSeparateBrowser(book,async p=>{
        await p.evaluate(({id,branch,sid,value})=>{
          const k=KEY+':'+id+':agent-chat-';
          localStorage.setItem(k+'last:'+branch,sid);
          localStorage.setItem(k+'draft:'+branch+':'+sid,JSON.stringify({content:value,include_chapter:true,references:[],pending:null,session_request_id:null}));
        },{id:book.id,branch:book.branch,sid,value});
      });
      await inSeparateBrowser(book,async p=>{
        await p.waitForFunction(t=>document.querySelector('#agentChatInput').value===t,value,{timeout:3000}).catch(()=>{});
        assert.equal(await chat(p).inputValue(),value);
      });
    });
    await test('H12 刚输入未发送，切到已有会话后编辑再返回，不回写过期版本',async({page,book})=>{
      await chatReady(page);
      const sid=(await session(book)).id;
      await page.locator('[data-chat-new]').click();
      await chat(page).fill('未发送的新话题');
      await openSession(page,sid);
      await chat(page).fill('旧对话草稿一');
      await page.locator('[data-chat-new]').click();
      await chat(page).fill('未发送的更新版话题');
      await openSession(page,sid);assert.equal(await chat(page).inputValue(),'旧对话草稿一');
      await chat(page).fill('旧对话草稿二');
      await page.locator('[data-chat-new]').click();
      assert.equal(await chat(page).inputValue(),'未发送的更新版话题');
      await openSession(page,sid);assert.equal(await chat(page).inputValue(),'旧对话草稿二');
    });
    await test('H13 旧讨论与手改候选混存，重开只清除候选里的讨论副本',async({page,book})=>{
      const {keep,chatCopy,other}=await page.evaluate(()=>{
        const key=cacheKey(':candidates'),other=KEY+':other:candidates';
        const keep={task:'continue',ai_run_id:'keep-writing',author_edited:true,text:'　　自己的稿子。\n第二行',
          originalText:'生成的初稿',source:candidateSource('continue',chapter()),complete:true,decision:'pending'};
        const chatCopy={task:'assistant_chat',ai_run_id:'old-chat',text:'单独的对话'};
        storage.set(key,JSON.stringify([chatCopy,keep]));
        storage.set(cacheKey(':candidate-open'),JSON.stringify({run_id:chatCopy.ai_run_id}));
        storage.set(other,JSON.stringify([chatCopy]));
        return {keep,chatCopy,other};
      });
      await refreshPosition(page);
      assert.equal(await page.evaluate(()=>requestedProject),book.id);
      assert.deepEqual(await page.evaluate(()=>JSON.parse(storage.get(cacheKey(':candidates')))),[keep]);
      assert.equal(await page.evaluate(()=>storage.get(cacheKey(':candidate-open'))),null);
      assert.deepEqual(await page.evaluate(key=>JSON.parse(storage.get(key)),other),[chatCopy]);
      assert.equal(await page.evaluate(()=>candidateStore.get('keep-writing').text),keep.text);
      assert.equal(await page.evaluate(()=>candidateStore.has('old-chat')),false);
    });
    await test('H14 读取候选只读，重开遇到另一页刚保存的文字不得写回旧列表',async({page})=>{
      const result=await page.evaluate(()=>{
        const key=cacheKey(':candidates'),open=cacheKey(':candidate-open');
        const saved={task:'continue',ai_run_id:'own',text:'刚写入的新文字',author_edited:true};
        const older=JSON.stringify([{task:'assistant_chat',ai_run_id:'old-chat'}]);
        const latest=JSON.stringify([saved]);
        storage.set(key,older);storage.set(open,JSON.stringify({run_id:'own'}));
        const read=storage.get,write=storage.set;
        let writes=0,first=true;
        storage.set=(k,v)=>{if(k===key)writes++;return write(k,v)};
        try{
          loadCandidates();
          if(read(key)!==older||writes)throw Error('普通读取写入了候选缓存');
          storage.get=k=>{
            if(k===key&&first){first=false;write(key,latest);return older}
            return read(k);
          };
          const loaded=loadCandidates({cleanLegacyChat:true});
          const after=read(key);
          storage.get=read;
          write(key,older);
          storage.set=()=>false;
          const failed=loadCandidates({cleanLegacyChat:true});
          return {writes,kept:after===latest,current:loaded.get('own')?.text,failed:failed.size,
            original:read(key)===older,selection:JSON.parse(read(open)).run_id};
        }finally{storage.get=read;storage.set=write}
      });
      assert.deepEqual(result,{writes:0,kept:true,current:'刚写入的新文字',failed:0,original:true,selection:'own'});
    });
    // 通过档案中可点击的审校卡进入助手，用实际上下文预览请求核对附带的意见。
    const auditAction='#studioCandidateAuditHost [data-editorial-to-partner]';
    const original='石桥下的台阶露出了水面。昨夜留下的脚印忽然在桥边消失，远处传来了钟声。'.repeat(5);
    async function manuscript(page){
      await page.locator('#chapterBody').fill(original);
      await saved(page);
      await chatReady(page);
    }
    async function transfer(page){
      await openWorkbenchSection(page,'workbenchCandidateSection');
      await page.locator('[data-editorial-audit-current]:visible').first().click();
      await page.locator(auditAction).click();
      await chat(page).waitFor();
    }
    async function preview(page){
      const [res]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname==='/api/studio/partner/context-preview'),
        page.locator('[data-chat-ctx-chip]').click()
      ]);
      assert.ok(res.ok());
      const request=res.request().postDataJSON();
      await page.locator('#partnerCtxPopover [data-close-ctx]').click();
      return request;
    }
    await test('审校转交保留未发内容、空白和咨询模式，不写入设置或发送消息',async({page,book})=>{
      await manuscript(page);
      const [reply]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/partner/prefs')&&r.request().method()==='POST'),
        page.locator('[data-partner-exec-mode="consult"]').click()
      ]);
      assert.ok(reply.ok());
      await page.locator('[data-partner-exec-mode="consult"][aria-pressed="true"]:enabled').waitFor();
      const draft='  窗边的鹿。\n\n  ';
      await chat(page).fill(draft);
      const posted=[];
      page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(r.method()==='POST'&&/^\/api\/(studio\/partner|agent-chat)\//.test(path)&&!path.endsWith('/context-preview'))posted.push(path);
      });
      await transfer(page);
      assert.equal(await chat(page).inputValue(),draft);
      assert.ok(await page.locator('#agentChatNotice').isVisible());
      const data=await preview(page);
      assert.equal(data.execution_mode,'consult');
      assert.equal(data.audit_context,undefined);
      assert.deepEqual(posted,[]);
      await reenter(page,book);
      assert.equal(await chat(page).inputValue(),draft);
    });
    await test('审校转交保留已引用正文，不给空白消息附加意见',async({page,book})=>{
      await manuscript(page);
      await page.locator('#chapterBody').evaluate(input=>{
        input.focus();input.setSelectionRange(0,8);input.dispatchEvent(new Event('select'));
      });
      await page.locator('[data-chat-quote]').click();
      const ref=page.locator('[data-chat-reference]');
      await ref.waitFor();
      await transfer(page);
      assert.equal(await chat(page).inputValue(),'');
      assert.equal(await ref.getAttribute('title'),original.slice(0,8));
      const data=await preview(page);
      assert.equal(data.audit_context,undefined);
      assert.equal(data.references[0].chapter_id,book.first);
    });
    await test('审校转交填入本章意见和标题，重复点击保留手改和原稿',async({page,book})=>{
      await manuscript(page);
      await transfer(page);
      const prompt=await chat(page).inputValue();
      assert.match(prompt,/第一章 石桥/);
      assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
      await chat(page).fill(prompt+'，保留结尾手稿。');
      await transfer(page);
      assert.equal(await chat(page).inputValue(),prompt+'，保留结尾手稿。');
      assert.equal((await read(book)).chapters[0].body,original);
      assert.deepEqual((await api(book.id,'/api/agent-chat/sessions')).sessions,[]);
    });
    await test('清空已转交的审校草稿后，新问题不再携带上一轮审校意见',async({page,book})=>{
      await manuscript(page);
      await transfer(page);
      assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
      await chat(page).fill('');
      await chat(page).fill('只问景色。');
      assert.equal((await preview(page)).audit_context,undefined);
    });
    await test('转交审校意见后另选既有对话，原意见不进入该对话',async({page,book})=>{
      await manuscript(page);
      await transfer(page);
      const prompt=await chat(page).inputValue();
      assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
      const sid=(await session(book)).id;
      await openSession(page,sid);
      const data=await preview(page);
      assert.equal(data.session_id,sid);
      assert.equal(data.audit_context,undefined);
      await page.locator('[data-chat-new]').click();
      assert.equal(await chat(page).inputValue(),prompt);
    });
    await test('转交后换章，上章审校意见不附在新章节的上下文里',async({page,book})=>{
      await manuscript(page);
      await transfer(page);
      assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
      await select(page,book.second);
      await page.waitForFunction(id=>activeChapter===id,book.second);
      await closeWorkbenchResults(page);
      await chatReady(page);
      const data=await preview(page);
      assert.equal(data.chapter_id,book.second);
      assert.equal(data.audit_context,undefined);
    });
    await test('审校文字超出输入限制时不留下看不见的审校意见',async({page})=>{
      await manuscript(page);
      await chat(page).evaluate(el=>{el.maxLength=12});
      await transfer(page);
      assert.equal(await chat(page).inputValue(),'');
      assert.equal((await preview(page)).audit_context,undefined);
    });
    for(const readOnly of [true,false]){
      await test(readOnly?'审校转交不会把只读历史切成新对话或覆盖新草稿':'已有回复在进行时不写入审校提醒',async({page,book,setHook})=>{
        await manuscript(page);
        const local='新对话原本的草稿';
        await chat(page).fill(local);
        const sid=(await session(book)).id;
        const url='/api/agent-chat/sessions/'+sid;
        setHook(async(route,path,request)=>{
          if(path!==url||request.method()!=='GET')return false;
          const response=await route.fetch(),data=await response.json();
          if(readOnly)data.session.restored_read_only=true;
          else data.active_run={status:'running'};
          await route.fulfill({response,json:data});
          return true;
        });
        await page.evaluate(()=>MoyuAgentChat.refresh());
        await page.locator('[data-chat-history]').click();
        await page.locator('[data-chat-session="'+sid+'"]').click();
        await page.locator(readOnly?'#agentChatInput:disabled':'#agentChatSend[data-stopping="true"]').waitFor();
        await transfer(page);
        assert.equal(await chat(page).inputValue(),'');
        assert.equal(await chat(page).isDisabled(),readOnly);
        const data=await preview(page);
        assert.equal(data.session_id,sid);
        assert.equal(data.audit_context,undefined);
        if(readOnly){
          await page.locator('[data-chat-new]').click();
          assert.equal(await chat(page).inputValue(),local);
        }
      });
    }
    await test('审校后原文已修改，同章的旧报告不能把过时原句带给搭档',async({page,book})=>{
      await manuscript(page);
      await openWorkbenchSection(page,'workbenchCandidateSection');
      await page.locator('[data-editorial-audit-current]:visible').first().click();
      const partner=page.locator(auditAction);
      await partner.waitFor();
      await closeWorkbenchResults(page);
      const edited='数年前，客栈被埋在河堤下，谁也没有再来。'.repeat(10);
      await page.locator('#chapterBody').fill(edited);
      await saved(page);
      await openWorkbenchSection(page,'workbenchCandidateSection');
      if(await partner.isVisible()&&await partner.isEnabled())await partner.click();
      await closeWorkbenchResults(page);
      assert.equal(await chat(page).inputValue(),'');
      assert.equal((await preview(page)).audit_context,undefined);
      assert.equal((await read(book)).chapters[0].body,edited);
    });
    // 用合成任务填入真实候选。四角色工作间按组件挂载，不连接模型或启动接力。
    async function checkScorecard({page,book},mode){
      await manuscript(page);
      await page.evaluate(async mode=>{
        const source=candidateSource('continue',chapter());
        source.source_body_hash=await sha256(chapter().body);
        const text='暮色爬上磐石，她的船靠在石阶旁。'.repeat(12);
        const job={id:'sourceJob',ai_run_id:'sourceRun',task:'continue',source,status:'success',
          result:{text,safe_to_apply:true,mode:'provider',completion_state:'complete',finish_reason:'stop',
            output_validation:{eligible:true,protocol_complete:true,characters:Array.from(text).length,issues:[],
              contract:{minimum_characters:null,maximum_characters:null,counting:'characters',source:'test'}}}};
        const draft=receiveCandidateJob(job);
        rememberCandidateView(draft);displayCandidate(draft);
        if(mode==='candidate')return;
        const sess=authorMultiAgentSessionFor(activeChapter);
        sess.roles.writer={state:'done',memo:text,aiRunId:draft.ai_run_id,error:'',chars:text.length};
        sess.editorialAudit=MoyuStudioEditorialAudit.evaluateLocal(text,{task:'continue',chapter:chapter()});
        const host=document.createElement('section');host.id='component-test';
        host.style='position:fixed;inset:0;background:white;overflow:auto;z-index:100000';
        document.body.append(host);
        host.disposeDesk=authorMountMultiAgentDesk(host,{initialChapterId:activeChapter});
      },mode);
      if(mode==='candidate'){
        await openWorkbenchSection(page,'workbenchCandidateSection');
        await page.locator(auditAction).click();
      }else{
        try{
          if(mode==='desk-edited')await page.locator('#component-test [data-ma-memo="writer"]').fill('修改后。');
          await page.locator('#component-test [data-editorial-to-partner]').click();
        }finally{
          await page.locator('#component-test').evaluate(el=>{el.disposeDesk();el.remove()});
        }
      }
      const value=await chat(page).inputValue();
      if(mode==='desk-edited')assert.equal(value,'');
      else {
        assert.match(value,/第一章 石桥/);
        assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
      }
      assert.equal((await read(book)).chapters[0].body,original);
    }
    await test('候选审校卡能将当前章意见交给搭档，原稿不变',ctx=>checkScorecard(ctx,'candidate'));
    await test('四角色工作间组件允许转交仍匹配的审校稿',ctx=>checkScorecard(ctx,'desk'));
    await test('四角色工作间组件拒绝转交执笔人手改前的旧审校意见',ctx=>checkScorecard(ctx,'desk-edited'));

    async function discussionButton(page){
      await page.evaluate(()=>authorOpenMultiAgentModal());
      const toggle=page.locator('[data-activity-strip-toggle]');
      await toggle.waitFor();
      if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
      return page.locator('[data-studio-activity="studio-multi-agent-desk"] [data-activity-act]').filter({hasText:'讨论本章场景'});
    }
    await test('讨论本章场景遇到未发文字时原样保留，清空后可以正常带入',async({page})=>{
      await chatReady(page);
      const message='  暂时不要发送。🌙\n这里还要再想想。  ';
      await chat(page).fill(message);
      const ask=await discussionButton(page);
      await ask.click();
      assert.equal(await chat(page).inputValue(),message);
      await chat(page).fill('');
      await ask.click();
      assert.match(await chat(page).inputValue(),/第一章 石桥/);
    });
    await test('切章以后旧的快捷协作卡不能再带入上一章，重开卡片按新章提问',async({page,book})=>{
      await chatReady(page);
      const ask=await discussionButton(page);
      await ask.waitFor();
      await select(page,book.second);
      await page.waitForFunction(id=>activeChapter===id,book.second);
      if(await ask.isVisible()&&await ask.isEnabled())await ask.click();
      assert.equal(await chat(page).inputValue(),'');
      await (await discussionButton(page)).click();
      assert.match(await chat(page).inputValue(),/第二章 秋雨/);
    });

    // 先让本机评分完成，等按下转交按钮后再放回结果。点击只能使用眼前的那份意见。
    for(const action of ['单击','空格','移开取消','只读历史','已有草稿','按住时改正文']){
      await test('按住审校转交时评分返回，'+action,async({page,book,setHook,pause})=>{
        await manuscript(page);
        const readOnly=action==='只读历史',offlineNote='保留这段尚未发送的手记';
        const sid=readOnly?(await session(book)).id:null;
        const gate=pause(),endpoint='/api/studio/editorial-audit';
        const sent=[];
        setHook(async(route,url,req)=>{
          if(url===endpoint&&req.method()==='POST')return gate.intercept(route);
          if(readOnly&&url==='/api/agent-chat/sessions/'+sid&&req.method()==='GET'){
            const response=await route.fetch(),data=await response.json();
            data.session.restored_read_only=true;
            await route.fulfill({response,json:data});return true;
          }
          if(req.method()==='POST'&&(url.endsWith('/messages')||url.endsWith('/stream-turn')))sent.push(url);
          return false;
        });
        if(readOnly||action==='已有草稿')await chat(page).fill(offlineNote);
        if(readOnly){
          await page.evaluate(()=>MoyuAgentChat.refresh());
          await page.locator('[data-chat-history]').click();
          await page.locator('[data-chat-session="'+sid+'"]').click();
          await page.locator('#agentChatInput:disabled').waitFor();
        }
        await openWorkbenchSection(page,'workbenchCandidateSection');
        await page.locator('[data-editorial-audit-current]:visible').first().click();
        assert.equal((await gate.ready()).status,200);
        const button=page.locator(auditAction);
        const score=await button.evaluate(b=>Number(b.closest('[data-editorial-scorecard]').dataset.score));
        const key=action==='空格';
        if(key)await button.focus();
        else await button.hover();
        const pressed=await button.elementHandle();
        await pressed.evaluate(b=>{
          window.testTransfers=0;
          b.addEventListener('click',()=>{window.testTransfers++});
        });
        if(key)await page.keyboard.down('Space');else await page.mouse.down();
        try{
          const done=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint);
          gate.release();await (await done).finished();
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          assert.ok(await pressed.evaluate(b=>b.isConnected),'按下后原转交按钮被替换');
          if(action==='移开取消')await page.mouse.move(1,1);
          if(action==='按住时改正文'){
            await page.locator('#chapterBody').evaluate(el=>{
              el.value+='作者的即时修改';el.dispatchEvent(new Event('input',{bubbles:true}));
            });
          }
        }finally{
          if(key)await page.keyboard.up('Space');else await page.mouse.up();
        }
        const canceled=action==='移开取消'||action==='按住时改正文';
        if(!canceled)await chat(page).waitFor({timeout:5000});
        if(action!=='按住时改正文'){
          await page.waitForFunction(()=>authorManuscriptAuditTarget?._editorialAudit?.source==='server',null,{timeout:5000});
          assert.equal(await page.evaluate(()=>window.testTransfers),canceled?0:1);
        }
        if(readOnly){
          assert.equal(await chat(page).isDisabled(),true);
          assert.match(await page.locator('#agentChatNotice').innerText(),/只读/);
          assert.equal((await preview(page)).session_id,sid);
          await page.locator('[data-chat-new]').click();
          assert.equal(await chat(page).inputValue(),offlineNote);
        }else if(action==='已有草稿'){
          assert.equal(await chat(page).inputValue(),offlineNote);
          assert.equal((await preview(page)).audit_context,undefined);
        }else if(canceled){
          assert.equal(await chat(page).inputValue(),'');
          if(action==='按住时改正文')assert.equal(await page.locator('#chapterBody').inputValue(),original+'作者的即时修改');
        }else{
          assert.ok((await chat(page).inputValue()).includes('当前 '+score+' 分'));
          const payload=await preview(page);
          assert.equal(payload.audit_context.total_score,score);
          assert.equal(payload.audit_context.chapter_id,book.first);
        }
        assert.deepEqual(sent,[]);
      });
    }
    // 四角色工作间自己向本机读取模型分工。把真实响应留到选中原字之后再放行。
    async function mountWriterDesk({page,pause,setHook}){
      await manuscript(page);
      const gate=pause();
      setHook((route,path,req)=>path==='/api/ai/settings'&&req.method()==='GET'&&
        gate.intercept(route,{json:{settings:{model:'晚到的分工'}}}));
      await page.evaluate(async()=>{
        const source=candidateSource('continue',chapter());
        source.source_body_hash=await sha256(chapter().body);
        const text='暮色爬上磐石，她的船靠在石阶旁。'.repeat(12);
        const job={id:'deskJob',ai_run_id:'deskRun',task:'continue',source,status:'success',
          result:{text,safe_to_apply:true,mode:'offline'}};
        const draft=receiveCandidateJob(job);
        rememberCandidateView(draft);displayCandidate(draft);
        const sess=authorMultiAgentSessionFor(activeChapter);
        sess.roles.writer={state:'done',memo:text,aiRunId:draft.ai_run_id,error:'',chars:text.length};
        sess.editorialAudit=MoyuStudioEditorialAudit.evaluateLocal(text,{task:'continue',chapter:chapter()});
        const host=document.createElement('section');host.id='desk-test';
        host.style='position:fixed;inset:0;background:white;overflow:auto;z-index:100000';
        document.body.append(host);
        host.disposeDesk=authorMountMultiAgentDesk(host,{initialChapterId:activeChapter});
      });
      await gate.ready();
      const desk=page.locator('#desk-test');
      const writer=desk.locator('[data-ma-memo="writer"]');
      const release=async()=>{
        gate.release();
        await desk.locator('[data-role="writer"] .studio-ma-model-tag').filter({hasText:'晚到的分工'}).waitFor();
      };
      return {desk,writer,release};
    }
    for(const [action,name] of [['pending','刚选中文字'],['filled','已改完'],['empty','已清空']]){
      await test('四角色分工迟到时保留'+name+'的执笔稿和输入焦点',async ctx=>{
        const {page,book}=ctx;
        const {desk,writer,release}=await mountWriterDesk(ctx);
        if(action==='pending')await writer.selectText();
        else await writer.fill(action==='filled'?'修改后。':'');
        const old=await writer.elementHandle();
        const preview=await writer.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]);
        await release();
        if(action==='pending')await page.keyboard.insertText('修改后。');
        const same=await writer.evaluate((el,previous)=>el===previous&&document.activeElement===el,old);
        const expected=action==='empty'?'':'修改后。';
        const visible=await writer.inputValue();
        const memo=await page.evaluate(()=>authorMultiAgentSessionFor(activeChapter).roles.writer.memo);
        await desk.locator('[data-editorial-to-partner]').click();
        assert.equal(await chat(page).inputValue(),'');
        assert.equal(same,true);
        assert.equal(visible,expected);
        assert.equal(memo,expected);
        if(action!=='pending')assert.equal(preview[0],expected);
        assert.equal((await read(book)).chapters[0].body,original);
      });
    }
    await test('执笔稿和候选都改成相同新文，切章返回再挂载后旧审校仍不能转交或发起重写',async ctx=>{
      const {page,book}=ctx;
      const {desk,writer,release}=await mountWriterDesk(ctx);
      await release();
      await writer.fill('双方都改成这句新稿。');
      await page.evaluate(()=>{
        aiDraft.text='双方都改成这句新稿。';
        aiDraft.author_edited=true;
      });
      await desk.locator('[data-ma-chapter]').selectOption(book.second);
      await desk.locator('[data-ma-chapter]').selectOption(book.first);
      await desk.evaluate(host=>{
        host.disposeDesk();
        host.disposeDesk=authorMountMultiAgentDesk(host,{initialChapterId:activeChapter});
        host.requests=0;
        authorMultiAgentEnqueueAndWait=async()=>{host.requests+=1;return null};
      });
      await desk.locator('[data-editorial-to-partner]').click();
      const value=await chat(page).inputValue();
      await desk.locator('[data-editorial-rewrite]').click();
      assert.deepEqual([value,await desk.evaluate(host=>host.requests)],['',0]);
      assert.equal(await writer.inputValue(),'双方都改成这句新稿。');
      assert.equal((await read(book)).chapters[0].body,original);
    });
    await test('手改执笔稿不误用旧候选，核对并恢复对应文字后允许查看采纳差异',async ctx=>{
      const {page,book}=ctx;
      const {desk,writer,release}=await mountWriterDesk(ctx);
      await release();
      const initial=await writer.inputValue();
      await desk.evaluate(host=>{
        host.previews=[];
        showCandidateDifference=draft=>host.previews.push(draft.text);
      });
      const adopt=desk.locator('[data-ma-adopt]').first();
      await writer.fill('本轮执笔稿已有修改');
      await adopt.click();
      const before=await desk.evaluate(host=>host.previews.slice());
      await writer.fill(initial);
      await adopt.click();
      assert.deepEqual(before,[]);
      assert.deepEqual(await desk.evaluate(host=>host.previews),[initial]);
      assert.equal((await read(book)).chapters[0].body,original);
    });
    for(const edited of [true,false]){
      await test('四角色工作间迟到评分'+(edited?'不替换手改稿的审校依据':'只更新当前评分，不打断正在输入的交接便签'),async ctx=>{
        const {page,book}=ctx;
        const {desk,writer,release}=await mountWriterDesk(ctx);
        await release();
        await desk.evaluate(host=>{
          // 控制服务返回的顺序，测试中没有模型调用。
          authorMultiAgentEnqueueAndWait=async()=>({
            job:{id:'reviewJob',ai_run_id:'reviewRun',task:'continue',source:aiDraft.source,status:'success',
              result:{text:'桥下的河水带走了脚印。'.repeat(18),mode:'offline',safe_to_apply:true}}
          });
          MoyuStudioEditorialAudit.enrichFromServer=(draft,opts,handler)=>{
            if('previousScore'in opts)host.release=handler;
          };
        });
        await desk.locator('[data-ma-run="writer"]').click();
        await page.waitForFunction(()=>authorMultiAgentSessionFor(activeChapter).roles.writer.aiRunId==='reviewRun');
        const box=edited?writer:desk.locator('[data-ma-memo="planner"]');
        await box.fill('尚未交接的手记');
        const old=await box.elementHandle();
        await desk.evaluate(host=>{
          const sess=authorMultiAgentSessionFor(activeChapter);
          const old=sess.editorialAudit;
          host.release({...old,source:'server',total_score:old.total_score===82?84:82});
          host.changed=sess.editorialAudit!==old;
        });
        assert.equal(await desk.evaluate(host=>host.changed),!edited);
        assert.equal(await box.evaluate((el,previous)=>el===previous&&document.activeElement===el,old),true);
        assert.equal(await box.inputValue(),'尚未交接的手记');
        if(edited){
          await desk.locator('[data-editorial-to-partner]').click();
          assert.equal(await chat(page).inputValue(),'');
        }
        assert.equal((await read(book)).chapters[0].body,original);
      });
    }

    for(const action of ['点击','移开','空格','按下后改稿']){
      await test('四角色评分在按下转交后返回，'+action,async ctx=>{
        const {page,book}=ctx;
        const {desk,writer,release}=await mountWriterDesk(ctx);
        await release();
        await desk.evaluate(host=>{
          // 限定本次合成任务由工作间发起评分。沿用应用的评分请求、等待抬起和渲染过程。
          authorMultiAgentEnqueueAndWait=async()=>({
            job:{id:'pressJob',ai_run_id:'pressRun',task:'continue',source:aiDraft.source,status:'success',
             result:{text:'桥下的河水带走了脚印。'.repeat(18),mode:'offline',safe_to_apply:true}}
          });
          const audit=MoyuStudioEditorialAudit.enrichFromServer;
          MoyuStudioEditorialAudit.enrichFromServer=(draft,opts,handler)=>{
            if(!('previousScore'in opts))return;
            authorRegisterLiveRun(draft.ai_run_id);
            return audit(draft,opts,handler);
          };
          const json=authorJSON;
          authorJSON=(url,opts)=>url==='/api/studio/editorial-audit'?new Promise(resolve=>{
            host.deliver=()=>{
              const old=authorMultiAgentSessionFor(activeChapter).editorialAudit;
              resolve({audit:{...old,total_score:old.total_score===82?84:82}});
            };
          }):json(url,opts);
        });
        await desk.locator('[data-ma-run="writer"]').click();
        await page.waitForFunction(()=>!!document.querySelector('#desk-test').deliver);
        const button=desk.locator('[data-editorial-to-partner]');
        const oldScore=await button.evaluate(el=>Number(el.closest('[data-editorial-scorecard]').dataset.score));
        const key=action==='空格';
        if(key)await button.focus();else await button.hover();
        const old=await button.elementHandle();
        await old.evaluate(el=>{window.transferCount=0;el.addEventListener('click',()=>{window.transferCount++})});
        if(key)await page.keyboard.down('Space');else await page.mouse.down();
        let same;
        try{
          await desk.evaluate(host=>host.deliver());
          await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
          same=await old.evaluate(el=>el.isConnected);
          if(action==='移开')await page.mouse.move(1,1);
          if(action==='按下后改稿')await writer.evaluate(el=>{
            el.value+='手改';el.dispatchEvent(new Event('input',{bubbles:true}));
          });
        }finally{
          if(key)await page.keyboard.up('Space');else await page.mouse.up();
        }
        await desk.evaluate(host=>{host.disposeDesk();host.remove()});
        const shouldTransfer=key||action==='点击';
        const value=await chat(page).inputValue();
        assert.deepEqual([same,await page.evaluate(()=>window.transferCount),!!value],[true,action==='移开'?0:1,shouldTransfer]);
        if(shouldTransfer){
          assert.match(value,new RegExp('当前 '+oldScore+' 分'));
          assert.equal((await preview(page)).audit_context?.chapter_id,book.first);
        }
        assert.equal((await read(book)).chapters[0].body,original);
      });
    }
    // 从资料菜单打开和恢复工作间，检查作者手填的文字与书库、候选分离。
    const noteFields=['[data-ma-extra]',...['planner','lore','writer','critic'].map(role=>'[data-ma-memo="'+role+'"]')];
    const deskFields=p=>p.evaluate(fields=>fields.map(selector=>document.querySelector('#studioMultiAgentDesk '+selector).value),noteFields);
    const enterNotes=async p=>{
      await p.locator('#topModulesBtn').click();
      await p.locator('#topModulesMenu [data-top-view="assistant"]').click();
      await p.locator('#studioMultiAgentDesk [data-ma-memo="writer"]').waitFor();
    };
    const reloadNotes=async(p,book)=>{
      await p.reload();
      await p.waitForFunction(id=>typeof backendOnline!=='undefined'&&backendOnline&&!authorProjectSwitchActive&&
        requestedProject===id&&['editor','assistant'].includes(view),book.id);
      if(await p.evaluate(()=>view==='editor'))await enterNotes(p);
      await p.locator('#studioMultiAgentDesk [data-ma-memo="writer"]').waitFor();
    };
    const fillNotes=async(p,values)=>{
      for(const [i,selector]of noteFields.entries())await p.locator('#studioMultiAgentDesk '+selector).fill(values[i]);
    };
    await test('工作间五份手填内容按章按窗口恢复，允许清空且不改书稿',async({page,book})=>{
      const before=await read(book);
      const empty=noteFields.map(()=>'');
      const mine=['雨夜','策划\n留白','设定〈旧城〉',' 桥下🌧️\n<手写> & “回声” ','审稿未定'];
      const peerText=mine.map(text=>text+'乙');
      await enterNotes(page);await fillNotes(page,mine);
      const choose=id=>page.locator('#studioMultiAgentDesk [data-ma-chapter]').selectOption(id);
      await choose(book.second);assert.deepEqual(await deskFields(page),empty);
      await choose(book.first);assert.deepEqual(await deskFields(page),mine);
      const peer=await openSibling(page,book);
      await enterNotes(peer);assert.deepEqual(await deskFields(peer),empty);
      await fillNotes(peer,peerText);await peer.close();
      const reopened=await openSibling(page,book);
      await enterNotes(reopened);assert.deepEqual(await deskFields(reopened),peerText);
      await fillNotes(reopened,empty);await reloadNotes(reopened,book);
      assert.deepEqual(await deskFields(reopened),empty);
      await reopened.close();
      await reloadNotes(page,book);assert.deepEqual(await deskFields(page),mine);
      const after=await read(book);
      assert.equal(after.version,before.version);assert.deepEqual(after.chapters,before.chapters);
    });
    await test('工作间手写暂存失败可重试，关窗前会提醒，刷新后读回末稿',async({page,book})=>{
      await enterNotes(page);
      await page.evaluate(()=>{
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){
          if(key.includes(':desk-notes:'))throw new DOMException('临时写入失败','QuotaExceededError');
          return set.call(this,key,value);
        };
        window.restoreDeskStorage=()=>{Storage.prototype.setItem=set};
      });
      const input=page.locator('#studioMultiAgentDesk [data-ma-memo="writer"]');
      await input.fill('手改初稿');await input.fill('又改了一句');
      const retry=page.locator('[data-ma-note-retry]');
      await retry.waitFor();
      assert.equal(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
      await retry.click();assert.equal(await retry.isVisible(),true);
      assert.equal(await input.inputValue(),'又改了一句');
      await page.evaluate(()=>window.restoreDeskStorage());await retry.click();
      assert.equal(await retry.isVisible(),false);
      assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),false);
      await reloadNotes(page,book);assert.equal(await input.inputValue(),'又改了一句');
    });
    await test('工作间选字不把拼音写入便签，取消保留选区，主动确认后才暂存',async({page,book})=>{
      await enterNotes(page);
      const field=page.locator('#studioMultiAgentDesk [data-ma-memo="planner"]');
      await field.fill('桥上灯光。');
      const cached=()=>page.evaluate(()=>JSON.parse(windowDrafts.read(authorMultiAgentSessionFor(activeChapter).noteKey)).planner);
      for(const confirmed of [false,true]){
        await field.focus();
        await field.evaluate(el=>{
          el.setSelectionRange(2,4);
          el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'灯光'}));
          el.setRangeText('qiu',2,4,'end');
          el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',isComposing:true,data:'qiu'}));
        });
        assert.equal(await cached(),'桥上灯光。');
        assert.equal(await page.evaluate(()=>shouldBlockWorkspaceClose()),true);
        await field.evaluate((el,done)=>{
          const text=done?'秋':'';
          el.setRangeText(text,2,5,'end');
          el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',isComposing:true,data:text}));
          el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:text}));
        },confirmed);
        assert.equal(await cached(),confirmed?'桥上秋。':'桥上灯光。');
        if(!confirmed)assert.deepEqual(await field.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,4]);
      }
      await reloadNotes(page,book);assert.equal(await field.inputValue(),'桥上秋。');
    });
    await test('工作间的生成结果、任务状态和评分不随手写暂存恢复，清理作品后不残留便签',async({page,book})=>{
      await enterNotes(page);
      const note=page.locator('#studioMultiAgentDesk [data-ma-extra]');
      await page.evaluate(()=>{
        const session=authorMultiAgentSessionFor(activeChapter);
        session.roles.writer={state:'done',memo:'只有生成结果',aiRunId:'generated'};
        session.editorialAudit={total_score:88};
      });
      await note.fill('保留手写总指示');
      await reloadNotes(page,book);
      assert.deepEqual(await deskFields(page),['保留手写总指示','','','','']);
      assert.deepEqual(await page.evaluate(()=>{
        const s=authorMultiAgentSessionFor(activeChapter);
        const states=[s.roles.writer.state,!!s.roles.writer.aiRunId,!!s.editorialAudit];
        authorClearProjectLocalDraft(requestedProject);
        return [...states,windowDrafts.read(s.noteKey),authorMultiAgentSessionFor(activeChapter).extraNote];
      }),['idle',false,false,null,'']);
    });
    await test('旧便签没读到时保持只读，重读后改一栏保留另外四栏',async({page,book})=>{
      const old=['夜航','甲','乙','丙','丁'];
      await enterNotes(page);await fillNotes(page,old);
      await page.addInitScript(()=>{
        const get=Storage.prototype.getItem;
        Storage.prototype.getItem=function(key){
          if(this===localStorage&&key.includes(':desk-notes:'))throw new DOMException('便签读取受阻','SecurityError');
          return get.call(this,key);
        };
        window.allowDeskRead=()=>{Storage.prototype.getItem=get};
      });
      await reloadNotes(page,book);
      const writer=page.locator('#studioMultiAgentDesk [data-ma-memo="writer"]');
      assert.equal(await writer.isEditable(),false);
      const retry=page.locator('[data-ma-note-retry]');
      await retry.click();assert.equal(await writer.isEditable(),false);
      await page.evaluate(()=>window.allowDeskRead());await retry.click();
      assert.equal(await writer.isEditable(),true);assert.deepEqual(await deskFields(page),old);
      await writer.fill('仅这一栏改动');
      assert.deepEqual(await deskFields(page),['夜航','甲','乙','仅这一栏改动','丁']);
      const stored=await page.evaluate(()=>JSON.parse(windowDrafts.readChecked(authorMultiAgentSessionFor(activeChapter).noteKey)));
      assert.deepEqual(stored,{extraNote:'夜航',planner:'甲',lore:'乙',writer:'仅这一栏改动',critic:'丁'});
    });
    await test('工作间保存快捷键先重试手填内容，失败时不报成功也不改正文版本',async({page,book})=>{
      const before=await read(book);
      await enterNotes(page);
      await page.evaluate(()=>{
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(k.includes(':desk-notes:'))throw new DOMException('只拦便签暂存','QuotaExceededError');
          return write.call(this,k,v);
        };
        window.allowDeskWrite=()=>{Storage.prototype.setItem=write};
      });
      await page.locator('[data-ma-extra]').fill('旧码头重逢');
      await page.keyboard.press('Control+s');
      await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('暂存失败'));
      assert.equal(await page.locator('#saveState').getAttribute('data-status'),'error');
      await page.evaluate(()=>window.allowDeskWrite());await page.keyboard.press('Meta+s');
      await page.waitForFunction(()=>!windowDrafts.hasPending()&&document.querySelector('[data-ma-note-retry]').hidden);
      await reloadNotes(page,book);
      assert.equal((await deskFields(page))[0],'旧码头重逢');
      assert.equal((await read(book)).version,before.version);
    });
    await test('选字时设定管家回执和页面刷新不换输入框，暂不切页，确认后能继续输入',async({page,book,pause,setHook})=>{
      const before=await read(book);
      await enterNotes(page);
      const gate=pause();
      setHook((route,path,req)=>path==='/api/context'&&req.method()==='GET'&&gate.intercept(route));
      await page.locator('[data-ma-run="lore"]').click();await gate.ready();
      const writer=page.locator('#studioMultiAgentDesk [data-ma-memo="writer"]');
      await writer.fill('旧稿。');
      await writer.evaluate(el=>{
        window.deskOriginalField=el;el.setSelectionRange(2,2);
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
        el.setRangeText('qiu',2,2,'end');
        el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'qiu',inputType:'insertCompositionText',isComposing:true}));
      });
      gate.release();
      await page.waitForFunction(()=>authorMultiAgentSessionFor(activeChapter).roles.lore.state==='done'&&
        !document.querySelector('[data-ma-run="lore"]').disabled);
      await page.evaluate(()=>render({keepLibraryFilter:true}));
      await page.locator('#topWriteBtn').click();
      assert.deepEqual(await writer.evaluate(el=>[view,el===window.deskOriginalField,el===document.activeElement,el.value,
        JSON.parse(windowDrafts.read(authorMultiAgentSessionFor(activeChapter).noteKey)).writer]),
        ['assistant',true,true,'旧稿qiu。','旧稿。']);
      await writer.evaluate(el=>{
        el.setRangeText('秋',2,5,'end');
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'秋'}));
      });
      await page.keyboard.insertText('潮');
      assert.equal(await writer.inputValue(),'旧稿秋潮。');
      await page.locator('#topWriteBtn').click();await waitEditor(page);await enterNotes(page);
      assert.equal(await writer.inputValue(),'旧稿秋潮。');
      // 重连读回当前作品时不能改选工作间的章节，或吞掉刚按下的“设定管家”。
      const chapterList=page.locator('#studioMultiAgentDesk [data-ma-chapter]');
      await chapterList.selectOption(book.second);
      assert.equal(await page.evaluate(()=>hydrate()),true);
      assert.equal(await chapterList.inputValue(),book.second);
      await chapterList.selectOption(book.first);
      const lore=page.locator('#studioMultiAgentDesk [data-ma-run="lore"]');
      const late=pause();
      setHook((route,path,req)=>path==='/api/context'&&req.method()==='GET'&&late.intercept(route));
      await lore.hover();await page.mouse.down();
      try{assert.equal(await page.evaluate(()=>hydrate()),true)}finally{await page.mouse.up()}
      try{
        await late.ready();
        assert.equal(await page.evaluate(()=>hydrate()),true);
        assert.ok(await lore.isDisabled());
      }finally{late.release()}
      await page.waitForFunction(()=>!document.querySelector('[data-ma-run="lore"]').disabled);
      assert.equal(await writer.inputValue(),'旧稿秋潮。');
      // 只拦本机合成任务。离页再回来时原任务未结束，不能提前解锁或自动派发下一棒。
      let resume;
      const delayed=new Promise(done=>{resume=done});
      const queued=[];
      let reads=0;
      setHook(async(route,path,req)=>{
        if(path==='/api/ai/queue'&&req.method()==='POST'){
          const {task,chapter_id,source}=req.postDataJSON();
          const job={id:'running-desk-job',task,chapter_id,source,status:'queued'};
          queued.push(job);
          await route.fulfill({status:202,json:{job}});
          return true;
        }
        if(path==='/api/ai/jobs/running-desk-job'){
          const first=++reads===1;
          if(first)await delayed;
          await route.fulfill({json:{...queued[0],status:first?'running':'success',result:{text:'只核对状态'}}});
          return true;
        }
        return false;
      });
      const start=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/ai/jobs/running-desk-job');
      const relay=page.locator('#studioMultiAgentDesk [data-ma-relay]');
      try{
        await relay.click();await start;
        assert.equal(await page.evaluate(()=>hydrate()),true);
        assert.ok(await relay.isDisabled());
        await page.locator('#topWriteBtn').click();await waitEditor(page);await enterNotes(page);
        assert.ok(await relay.isDisabled());
      }finally{resume()}
      await page.waitForFunction(()=>!document.querySelector('#studioMultiAgentDesk [data-ma-relay]').disabled);
      assert.equal(reads,2);
      assert.deepEqual(queued.map(job=>[job.task,job.chapter_id]),[['scene',book.first]]);
      assert.equal(await writer.inputValue(),'旧稿秋潮。');

      // 按住分工入口时让新结果抵达。移开应取消，原位松开只打开一次设置。
      const settings=page.locator('#studioMultiAgentDesk [data-ma-model-settings]');
      for(const cancel of [true,false]){
        const reply=pause();
        setHook((route,path,req)=>path==='/api/context'&&req.method()==='GET'&&reply.intercept(route));
        await page.locator('[data-ma-run="lore"]').click();
        await reply.ready();
        await settings.hover();
        const button=await settings.elementHandle();
        await button.evaluate(el=>{
          window.deskSettingsClicks=0;
          el.addEventListener('click',()=>window.deskSettingsClicks++);
        });
        await page.mouse.down();
        try{
          reply.release();
          await page.waitForFunction(()=>authorMultiAgentSessionFor(activeChapter).roles.lore.state==='done');
          assert.equal(await button.evaluate(el=>el.isConnected),true);
          if(cancel)await page.mouse.move(1,1);
        }finally{await page.mouse.up()}
        assert.equal(await page.evaluate(()=>window.deskSettingsClicks),cancel?0:1);
        if(cancel){
          await page.waitForFunction(()=>!document.querySelector('[data-ma-run="lore"]').disabled);
          assert.equal(await writer.inputValue(),'旧稿秋潮。');
        }else await page.locator('#modelSettings').waitFor();
      }
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    // 手写便签按章按窗口暂存，角色要求则是本书所有窗口共用的设置。
    const roleDesk=(p,sel)=>p.locator('#studioMultiAgentDesk '+sel);
    const roleField=async(p,id='writer')=>{
      const field=roleDesk(p,'[data-ma-persona="'+id+'"]');
      if(!await field.isVisible())await roleDesk(p,'[data-role="'+id+'"] .studio-ma-persona summary').click();
      return field;
    };
    // 等已触发的跨窗口保存执行完毕。旧程序在失焦时同步保存，也使用同样的观察顺序。
    const rolesSettled=p=>p.evaluate(async()=>{
      const id=requestedProject;
      if(navigator.locks)await navigator.locks.request('moyu:role-config:'+id,()=>{});
    });
    const roleRaw=async p=>{
      await rolesSettled(p);
      return p.evaluate(()=>localStorage.getItem('moyu.studio.multiAgent:'+requestedProject));
    };
    const savedRoles=async p=>JSON.parse(await roleRaw(p));
    const limitRoles=(p,mode)=>p.evaluate(mode=>{
      if(!window.originalRoleStore){
        const store=Storage.prototype;
        const get=store.getItem,set=store.setItem;
        window.originalRoleStore=true;
        const match=key=>key==='moyu.studio.multiAgent:'+requestedProject;
        store.getItem=function(k){
          if(match(k)&&window.limitRoles==='read')throw new Error('角色设置暂时读取失败');
          return get.call(this,k);
        };
        store.setItem=function(k,v){
          if(match(k)&&window.limitRoles==='write')throw new DOMException('模拟存储不足','QuotaExceededError');
          if(match(k)&&window.limitRoles==='silent')return;
          return set.call(this,k,v);
        };
      }
      window.limitRoles=mode;
    },mode);
    await test('重选当前流派和更换流派均保留手写要求，清空单项后使用新流派默认值',async({page,book})=>{
      const before=await read(book);
      await enterNotes(page);
      const all={planner:'第三人称',lore:'检查失物线',writer:'薄雾里的脚步',critic:'核对视角'};
      for(const [id,value] of Object.entries(all))await (await roleField(page,id)).fill(value);
      await roleDesk(page,'[data-ma-preset][aria-pressed=true]').click();
      assert.deepEqual((await savedRoles(page)).personas,all);
      await roleDesk(page,'[data-ma-preset="literary-depth"]').click();
      assert.deepEqual((await savedRoles(page)).personas,all);
      await (await roleField(page)).fill('');await rolesSettled(page);
      await reloadNotes(page,book);
      const cfg=await savedRoles(page);
      assert.deepEqual(cfg.personas,{...all,writer:''});
      assert.equal(cfg.presetId,'literary-depth');
      assert.equal(await (await roleField(page)).inputValue(),
        await page.evaluate(()=>MoyuStudioMultiAgent.getPreset('literary-depth').personas.writer));
      assert.deepEqual((await read(book)).chapters,before.chapters);
    });
    for(const mode of ['write','silent']){
      await test('角色要求'+(mode==='write'?'写入报错':'写后回读不符')+'时保留原输入、拦截退出和派发，重绘后仍可恢复',async({page,book})=>{
        await enterNotes(page);
        const field=await roleField(page);
        await field.fill('原有要求');await field.blur();
        const old=await roleRaw(page);
        await limitRoles(page,mode);
        await field.fill('等待确认的补充');
        await field.blur();
        assert.equal(await roleRaw(page),old);
        assert.doesNotMatch(await page.locator('#toast').textContent(),/角色专属要求已保存在本机/);
        assert.match(await roleDesk(page,'[data-ma-config-status]').textContent({timeout:1500}),/尚未保存/);
        assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')));
        assert.equal(await roleDesk(page,'[data-ma-run]:enabled,[data-ma-relay]:enabled').count(),0);
        await page.evaluate(()=>render({keepLibraryFilter:true}));
        assert.equal(await field.inputValue(),'等待确认的补充');
        await limitRoles(page,'');
        await roleDesk(page,'[data-ma-config-retry]').click();
        assert.equal((await savedRoles(page)).personas.writer,'等待确认的补充');
        assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')),false);
        await reloadNotes(page,book);
        assert.equal(await (await roleField(page)).inputValue(),'等待确认的补充');
      });
    }
    await test('长章、快审和流派写入失败均回到已保存的选择',async({page})=>{
      await enterNotes(page);
      const old=await roleRaw(page);
      await limitRoles(page,'write');
      const long=roleDesk(page,'[data-ma-long]'),fast=roleDesk(page,'[data-ma-critic-fast]');
      await long.click();await rolesSettled(page);assert.equal(await long.isChecked(),true);
      await fast.click();await rolesSettled(page);assert.equal(await fast.isChecked(),false);
      await roleDesk(page,'[data-ma-preset="court-strategy"]').click();await rolesSettled(page);
      assert.equal(await roleDesk(page,'[data-ma-preset="webnovel-fast"]').getAttribute('aria-pressed'),'true');
      assert.equal(await roleRaw(page),old);
      await limitRoles(page,'');
      await long.click();await fast.click();
      assert.equal((await savedRoles(page)).longChapter,false);
      assert.equal((await savedRoles(page)).criticFast,true);
    });
    for(const mode of ['read','invalid']){
      await test('本书角色设置'+(mode==='read'?'读取失败':'内容异常')+'时保护旧记录，重读恢复前不派单',async({page})=>{
        const original=await page.evaluate(()=>{
          const value=JSON.stringify({...MoyuStudioMultiAgent.defaultConfig(),personas:{planner:'旧安排'}});
          localStorage.setItem('moyu.studio.multiAgent:'+requestedProject,value);
          return value;
        });
        if(mode==='read')await limitRoles(page,mode);
        else await page.evaluate(()=>localStorage.setItem('moyu.studio.multiAgent:'+requestedProject,'{"personas":{"lore":3}}'));
        await enterNotes(page);
        assert.equal(await roleDesk(page,'[data-ma-run]:enabled,[data-ma-relay]:enabled,[data-ma-preset]:enabled,[data-ma-long]:enabled').count(),0);
        assert.ok(await (await roleField(page,'planner')).evaluate(el=>el.readOnly));
        await roleDesk(page,'[data-ma-config-reload]').click();
        if(mode==='read'){
          await limitRoles(page,'');
          assert.equal(await roleRaw(page),original);
        }else{
          assert.equal(await roleRaw(page),'{"personas":{"lore":3}}');
          await page.evaluate(value=>localStorage.setItem('moyu.studio.multiAgent:'+requestedProject,value),original);
        }
        await roleDesk(page,'[data-ma-config-reload]').click();
        assert.equal(await (await roleField(page,'planner')).inputValue(),'旧安排');
        assert.ok(await roleDesk(page,'[data-ma-relay]').isEnabled());
      });
    }
    await test('两窗口更新不同角色分别保留，同一项冲突保留本窗输入且不覆盖他窗',async({page,book})=>{
      await enterNotes(page);
      const peer=await openSibling(page,book);await enterNotes(peer);
      const mine=await roleField(page),other=await roleField(peer);
      await mine.fill('甲的执笔要求');await mine.blur();await rolesSettled(page);
      const plan=await roleField(peer,'planner');await plan.fill('乙的节奏要求');await plan.blur();await rolesSettled(peer);
      assert.deepEqual((await savedRoles(page)).personas,{writer:'甲的执笔要求',planner:'乙的节奏要求'});
      await other.fill('另一个想法');await other.blur();
      assert.equal((await savedRoles(peer)).personas.writer,'甲的执笔要求');
      assert.equal(await other.inputValue(),'另一个想法');
      await roleDesk(peer,'[data-ma-config-retry]').click();
      assert.equal((await savedRoles(peer)).personas.writer,'甲的执笔要求');
      peer.once('dialog',dialog=>dialog.dismiss());
      await roleDesk(peer,'[data-ma-config-reload]').click();
      assert.equal(await other.inputValue(),'另一个想法');
      peer.once('dialog',dialog=>dialog.accept());
      await roleDesk(peer,'[data-ma-config-reload]').click();
      assert.equal(await (await roleField(peer)).inputValue(),'甲的执笔要求');
    });
    await test('角色要求输入拼音遇到重绘时保留原输入框和反向选区，只保存确认文字',async({page})=>{
      await enterNotes(page);
      const field=await roleField(page);
      await field.fill('薄雾测试。');await rolesSettled(page);
      await field.evaluate(el=>{
        el.setSelectionRange(2,4,'backward');window.roleInput=el;
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        el.setRangeText('yu',2,4,'end');
        el.dispatchEvent(new InputEvent('input',{bubbles:true,data:'yu',isComposing:true}));
        render({keepLibraryFilter:true});
      });
      assert.deepEqual(await field.evaluate(el=>[el===window.roleInput,document.activeElement===el,el.value]),[true,true,'薄雾yu。']);
      assert.equal((await savedRoles(page)).personas.writer,'薄雾测试。');
      await field.evaluate(el=>{
        el.setRangeText('雨',2,4,'end');
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'雨'}));
      });
      assert.equal((await savedRoles(page)).personas.writer,'薄雾雨。');
      await page.keyboard.insertText('夜');
      assert.equal((await savedRoles(page)).personas.writer,'薄雾雨夜。');
    });
    await test('切书后原角色控件的迟到事件不能写入新书',async({page,book})=>{
      const other=await seed('另一组要求');
      await enterNotes(page);
      const field=await roleField(page);
      await field.fill('甲书指示');await field.blur();await rolesSettled(page);
      await field.evaluate(el=>{window.formerPersona=el});
      await switchBook(page,other);
      const previous=await roleRaw(page);
      const kept=await page.evaluate(id=>{
        const el=window.formerPersona;
        el.value='旧窗口迟到的文字';
        for(const k of ['input','change'])el.dispatchEvent(new Event(k,{bubbles:true}));
        return JSON.parse(localStorage.getItem('moyu.studio.multiAgent:'+id)).personas.writer;
      },book.id);
      assert.equal(kept,'甲书指示');assert.equal(await roleRaw(page),previous);
    });
    await test('核查官的专属要求标为作者提醒并进入执笔指示，未作为自动检出的冲突',async({page})=>{
      await enterNotes(page);
      await (await roleField(page,'lore')).fill('额外确认煤油灯还在');
      await roleDesk(page,'[data-ma-run="lore"]').click();
      await page.waitForFunction(()=>document.querySelector('[data-role="lore"]')?.dataset.state==='done');
      const memo=await roleDesk(page,'[data-ma-memo="lore"]').inputValue();
      assert.doesNotMatch(memo,/额外确认煤油灯还在/);
      assert.match(await page.evaluate(()=>document.querySelector('[data-ma-lore-reminder]')?.textContent||''),/【作者附加提醒】/);
      await page.evaluate(()=>{
        authorMultiAgentEnqueueAndWait=async(task,ch,prompt)=>{window.capturedRolePrompt=prompt;return null};
      });
      await roleDesk(page,'[data-ma-run="writer"]').click();
      const prompt=await page.evaluate(()=>window.capturedRolePrompt);
      assert.equal(prompt.split('额外确认煤油灯还在').length,2);
      assert.match(prompt,/【作者附加提醒】额外确认煤油灯还在/);
      await (await roleField(page,'lore')).fill('改为检查风向');
      await roleDesk(page,'[data-ma-run="writer"]').click();
      const next=await page.evaluate(()=>window.capturedRolePrompt);
      assert.doesNotMatch(next,/额外确认煤油灯还在/);
      assert.match(next,/【作者附加提醒】改为检查风向/);
    });
    await test('角色要求保存失败后手动改回原值，只保留最后可核实的文字',async({page})=>{
      await enterNotes(page);
      const field=await roleField(page,'critic');
      await field.fill('原本要求');await field.blur();await rolesSettled(page);
      await limitRoles(page,'write');
      await field.fill('尚未写入');await rolesSettled(page);
      assert.ok(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')));
      await field.fill('原本要求');await rolesSettled(page);
      assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')),false);
      assert.equal((await savedRoles(page)).personas.critic,'原本要求');
      assert.equal(await roleDesk(page,'[data-ma-config-retry]').isVisible(),false);
    });
    await test('总编任务卡未收到书库保存确认时，提示留在本窗且不得误报已同步',async({page,book})=>{
      const before=await read(book);
      await page.evaluate(()=>{
        const sess=authorMultiAgentSessionFor(activeChapter);
        sess.roles.planner.state='done';sess.plannerFields={chapter_goal:'等待确认的施工图'};
        const original=syncBackend;
        window.restorePlan=()=>{syncBackend=original};
        syncBackend=async()=>false;
      });
      await enterNotes(page);
      const btn=roleDesk(page,'[data-ma-sync-plan]');
      await btn.click();
      const tip=await page.locator('#toast').textContent();
      assert.match(tip,/书库尚未确认保存/);
      assert.doesNotMatch(tip,/已同步/);
      assert.equal(await page.evaluate(()=>chapter().chapter_goal),'等待确认的施工图');
      assert.deepEqual((await read(book)).chapters,before.chapters);
      await page.evaluate(()=>window.restorePlan());
      await btn.click();
      await saved(page);
      assert.equal((await read(book)).chapters[0].chapter_goal,'等待确认的施工图');
    });

    // 某些环境不能使用网页锁，备用存储的提交仍然是异步的。等实际提交再从本地存储独立读回。
    for(const [label,db] of [['备用数据库完成写入',true],['仅单窗处理',false]]){
      await test('角色要求关闭网页锁后'+label+'，保存失败保留原值和重试输入',async({page,book})=>{
        await page.evaluate(db=>{
          Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});
          if(!db)Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true});
        },db);
        assert.deepEqual(await page.evaluate(()=>[!!navigator.locks,!!window.indexedDB]),[false,db]);
        const stored=async()=>{
          await page.evaluate(async()=>{await MoyuStudioMultiAgent.configView().pending?.done});
          return (await savedRoles(page))?.personas?.writer;
        };
        const before=await read(book);
        await enterNotes(page);
        const field=await roleField(page);
        await field.fill('最初要求：保留海风。');
        assert.equal(await stored(),'最初要求：保留海风。');
        await limitRoles(page,'silent');
        await field.fill('重试时保留晚风。');
        assert.equal(await stored(),'最初要求：保留海风。');
        assert.equal(await field.inputValue(),'重试时保留晚风。');
        assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')),true);
        await limitRoles(page,'');
        const retry=roleDesk(page,'[data-ma-config-retry]');
        await retry.click();
        assert.equal(await stored(),'重试时保留晚风。');
        assert.equal(await retry.isVisible(),false);
        assert.equal(await page.evaluate(()=>workspaceCloseReasons().includes('desk-note')),false);
        await reloadNotes(page,book);
        assert.equal(await (await roleField(page)).inputValue(),'重试时保留晚风。');
        assert.deepEqual((await read(book)).chapters,before.chapters);
      });
    }

});
