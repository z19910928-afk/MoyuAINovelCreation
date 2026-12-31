'use strict';

// 完章提炼和摘要写入使用真实临时书库，拦住迟到的回执。
const assert=require('node:assert/strict');
require('./_workspace_cases.cjs')(async ({
  api, read, test, saved, seed, waitEditor, chatReady,
})=>{
    await test('I1 第一章提炼期间切换到第二章，迟到的旧提炼不能再写入',async({page,book,pause,setHook})=>{
      const gate=pause(), requested=[];
      setHook((route,location,req)=>{
        if(location==='/api/studio/chapter-auto-digest')return gate.intercept(route);
        if(location==='/api/state'&&req.method()==='PUT')requested.push(req.method()+' '+location);
      });
      await page.evaluate(()=>{window.finishingTest=actions.finishChapter()});
      await gate.ready();
      const baseline=await read(book);
      await page.evaluate(id=>{openWorkspaceChapter(id);render()},book.second);
      gate.release();
      const result=await page.evaluate(()=>window.finishingTest);
      const data=await read(book);
      const main=await page.evaluate(()=>({activeChapter,toast:document.querySelector('#toast')?.textContent}));
      assert.equal(data.chapters[0].chapter_goal,baseline.chapters[0].chapter_goal);
      assert.notEqual(data.chapters[1].status,'完成');
    });
    await test('I2 写入记忆的回执不能覆盖后来输入的摘要',async({page,book,pause,setHook})=>{
      const gate=pause();
      setHook((route,location,req)=>location==='/api/studio/world-ledger/commit'&&gate.intercept(route));
      await page.evaluate(async()=>{
        await authorRunWorldLedgerDigestInChat({chapterId:activeChapter,prefetched:{digest:{recap:'旧摘要',hook:'旧悬念',next_brief:'承接'},ledger_updates:{}}});
        document.querySelector('[data-activity-act="studio-world-digest:0"]').click();
      });
      const {status}=await gate.ready();
      assert.equal(status,200);
      const text='作者在保存中输入的新摘要';
      await page.evaluate(text=>{
        const e=document.getElementById('chapterRecap');
        e.value=text;e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
      },text);
      gate.release();
      await page.waitForTimeout(420);
      await saved(page);
      const data=await read(book);
      const screen=await page.evaluate(()=>({visible:document.getElementById('chapterRecap').value,local:chapter().recap,confirmed:confirmedState.chapters[0].recap,dirty:isDirty()}));
      assert.equal(screen.visible,text);assert.equal(data.chapters[0].recap,text);
    });
    await test('I3 提炼后首次手动提交 361 个汉字不能静默丢失末字',async({page,book,pause,setHook})=>{
      const text='章节'.repeat(180)+'终';
      await page.evaluate(async text=>{
        await authorRunWorldLedgerDigestInChat({chapterId:activeChapter,prefetched:{digest:{recap:text,hook:'旧悬念',next_brief:'承接'},ledger_updates:{}}});
        document.querySelector('[data-activity-act="studio-world-digest:0"]').click();
      },text);
      await page.waitForTimeout(380);
      const screen=await page.evaluate(()=>({visible:document.getElementById('chapterRecap').value.length,local:chapter().recap.length,confirmed:confirmedState.chapters[0].recap.length,dirty:isDirty(),msg:document.querySelector('#toast').textContent}));
      const data=await read(book);
      const feedback=await page.evaluate(()=>({retained:document.querySelector('[data-fd-recap]')?.value.length,advice:document.body.innerText.includes('360 字')}));
      assert.equal(screen.visible,data.chapters[0].recap.length);
      if(screen.visible!==361){assert.equal(feedback.retained,361);assert.ok(feedback.advice)}
    });
    await test('I4 章末提炼期间修改正文，不应携带旧提炼继续归档新稿',async({page,book,pause,setHook})=>{
      const gate=pause(), requested=[];
      setHook((route,location,req)=>{
        if(location==='/api/studio/chapter-auto-digest')return gate.intercept(route);
        if(location.includes('/api/chapters/')&&location.endsWith('/commit'))requested.push({location,stage:req.postDataJSON()?.stage});
      });
      await page.evaluate(()=>{window.finishingTest=actions.finishChapter()});
      const initial=await gate.ready();
      await page.locator('#chapterBody').fill('后来又写了全新的正文，不希望自动归档。'.repeat(17));
      gate.release();
      const result=await page.evaluate(()=>window.finishingTest);
      await saved(page);
      const data=await read(book);
      assert.equal(data.chapters[0].body,'后来又写了全新的正文，不希望自动归档。'.repeat(17));
      assert.deepEqual(requested,[]);
      assert.notEqual(data.chapters[0].status,'完成');
    });

    // 归档本身、后台提炼、账本写入是三个独立结果。从真实回执注入延迟、错章和指定错误。
    const digestPath='/api/studio/chapter-auto-digest',commitPath='/api/studio/world-ledger/commit';
    const archived='本章已归档，已切到下一章';
    const filledHook='试验章尾仍有一条旧船绳。';
    const readEvents=async book=>(await api(book.id,'/api/timeline')).timeline.filter(e=>e.chapter_id===book.first);
    const plans=[
      ['I5 归档后等实际写入回执再报新增，独立读回本章时间线','added'],
      ['I6 归档后台五类均无新增，清除进度且不报告入库','empty'],
      ['I7 归档后仅补齐交接摘要，读回章末悬念且没有新增记忆','hook'],
      ['I8 归档后台提炼 503，能在助手里核对原章且不调用模型','failed'],
      ['I9 归档后台返回其他章的提炼结果，不提交并能在原章核对','wrongChapter'],
      ['I10 账本实已写入但回执不完整，不报成功且核对时不重复写','missingReceipt'],
      ['I11 归档之后换书，旧书提炼结果迟到不写入也不显示在新书','lateSuccess'],
      ['I12 归档之后换书，旧书提炼错误迟到不在新书提示','lateFailure'],
      ['I13 时间线已存在，写入回执为零新增时保持归档提示','duplicate'],
    ];
    for(const [name,mode] of plans)await test(name,async({page,book,pause,setHook})=>{
      const late=mode==='lateSuccess'||mode==='lateFailure';
      const other=late?await seed('下一部合成作品'):null;
      const initialOther=other&&await read(other);
      const chapter=await read(book);
      const body='雨水顺着石阶滑落。桥面上的脚印逐渐模糊。'.repeat(['empty','hook'].includes(mode)?4:8);
      Object.assign(chapter.chapters[0],{
        body,chapter_goal:'去桥边',scene_plan:'桥边散步',pov:'第三人称',
        hook:mode==='hook'?'':'桥底有雾',recap:'桥上有雨',next_brief:'雨后回家'
      });
      await api(book.id,'/api/state',chapter,'PUT');
      if(mode==='duplicate'){
        const generated=await api(book.id,digestPath,{chapter_id:book.first,body,use_ai:false});
        const seeded=await api(book.id,commitPath,{chapter_id:book.first,timeline_events:generated.ledger_updates.timeline_events});
        assert.equal(seeded.committed.timeline_events,1);
      }
      await page.reload();await waitEditor(page);await chatReady(page);
      await page.waitForFunction(text=>document.querySelector('#chapterBody')?.value===text,body);
      const digest=pause(),commit=pause(),digestOverride={},commitOverride={};
      const reads=[],writes=[];
      setHook((route,path,req)=>{
        if(path===digestPath){
          const payload=req.postDataJSON();
          reads.push({book:req.headers()['x-moyu-project'],id:payload.chapter_id,local:payload.use_ai===false,original:payload.body===body});
          if(reads.length===1)return digest.intercept(route,digestOverride);
        }
        if(path===commitPath){
          writes.push(req.postDataJSON().chapter_id);
          return commit.intercept(route,commitOverride);
        }
        return false;
      });
      const toast=page.locator('#toast');
      const toggle=page.locator('[data-activity-strip-toggle]');
      const expectedRead={book:book.id,id:book.first,local:true,original:true};
      const checkSaved=async()=>{
        const end=await read(book);
        assert.equal(end.chapters[0].body,body);
        assert.equal(end.chapters[0].status,'完成');
        assert.equal(end.chapters[1].body,chapter.chapters[1].body);
        assert.equal(end.chapters[1].status,chapter.chapters[1].status);
        return end;
      };
      // 先验证归档和切章，服务尚未把后台提炼结果交给界面。
      await page.locator('[data-action="finishChapter"]:visible').first().click();
      const {data,status}=await digest.ready();
      assert.equal(status,200);assert.equal(data.ok,true);assert.equal(data.chapter_id,book.first);
      const keys=['character_states','relationships','timeline_events','foreshadow_updates','new_entities'];
      assert.deepEqual(keys.map(k=>data.ledger_updates[k].length),[0,0,['empty','hook'].includes(mode)?0:1,0,0]);
      assert.deepEqual(reads,[expectedRead]);
      await page.waitForFunction(id=>authorFinishing===null&&activeChapter===id,book.second);
      assert.equal(await page.locator('#chapterBody').inputValue(),chapter.chapters[1].body);
      assert.equal(await toast.textContent(),archived);
      assert.match(await toggle.locator('.partner-activity-title').textContent(),/自动提炼记忆/);
      assert.deepEqual(writes,[]);
      await checkSaved();
      if(mode==='hook')digestOverride.json={...data,digest:{...data.digest,hook:filledHook}};
      if(mode==='wrongChapter')digestOverride.json={...data,chapter_id:book.second};
      if(mode==='failed'||mode==='lateFailure')Object.assign(digestOverride,{status:503,json:{error:'暂时无法提炼'}});
      if(late){
        await page.locator('#topBackHubBtn').click();
        await page.locator('[data-project-open="'+other.id+'"]').click();
        await waitEditor(page);await chatReady(page);
        assert.equal(await page.evaluate(()=>requestedProject),other.id);
      }
      const received=page.waitForResponse(r=>new URL(r.url()).pathname===digestPath);
      digest.release();
      const response=await received;
      assert.equal(response.status(),digestOverride.status||200);
      await response.finished();
      if(late){
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        await saved(page);
        assert.deepEqual(writes,[]);
        assert.deepEqual(await read(other),initialOther);
        assert.deepEqual(await readEvents(book),[]);
        assert.equal(await page.locator('#chapterBody').inputValue(),initialOther.chapters[0].body);
        assert.equal(await page.locator('.partner-activity-bar').count(),0);
        assert.doesNotMatch(await toast.textContent(),/记忆同步未确认|已自动写入|已自动补齐|提炼记忆入库/);
        await checkSaved();return;
      }
      const needsCommit=['added','hook','missingReceipt','duplicate'].includes(mode);
      if(needsCommit){
        const receipt=await commit.ready();
        assert.equal(receipt.status,200);assert.equal(receipt.data.ok,true);
        const counts=receipt.data.committed;
        assert.equal(counts.timeline_events,['added','missingReceipt'].includes(mode)?1:0);
        assert.equal(counts.digest_saved,mode==='hook');
        assert.equal(await toast.textContent(),archived);
        if(mode==='missingReceipt')commitOverride.json={...receipt.data,committed:{}};
        commit.release();
      }
      await page.locator('.partner-activity-bar.is-running').waitFor({state:'detached'});
      assert.deepEqual(writes,needsCommit?[book.first]:[]);
      if(mode==='empty'||mode==='duplicate'){
        assert.equal(await page.locator('.partner-activity-bar').count(),0);
        assert.equal(await toast.textContent(),archived);
      }else if(mode==='added'){
        assert.match(await toast.textContent(),/已自动写入记忆中枢，事件 \+1/);
        assert.match(await toggle.textContent(),/完章记忆已自动入库/);
      }else if(mode==='hook'){
        assert.match(await toast.textContent(),/已自动补齐本章交接摘要/);
        assert.match(await toggle.textContent(),/交接摘要已补齐/);
        assert.equal((await read(book)).chapters[0].hook,filledHook);
      }else{
        assert.match(await toast.textContent(),/记忆同步未确认/);
        assert.match(await toggle.textContent(),/记忆同步未确认/);
        if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
        const review=page.locator('[data-activity-act]').filter({hasText:'补提炼 / 核对'});
        const [reviewReply]=await Promise.all([
          page.waitForResponse(r=>new URL(r.url()).pathname===digestPath),
          review.click()
        ]);
        assert.equal(reviewReply.status(),200);
        assert.deepEqual(reads,[expectedRead,expectedRead]);
        const recap=page.locator('[data-studio-activity="studio-world-digest"] [data-fd-recap]');
        await recap.waitFor({state:'visible'});
        assert.equal(await recap.inputValue(),chapter.chapters[0].recap);
        assert.deepEqual(writes,needsCommit?[book.first]:[]);
      }
      assert.equal((await readEvents(book)).length,['added','missingReceipt','duplicate'].includes(mode)?1:0);
      await checkSaved();
    });

    // 先标为完成，再写入归档快照。两次写入可分开中断，核对历史不能触发重送。
    const interruptions=[
      ['I14 归档快照送达前中断，标完成后只读核对且不重送','before'],
      ['I15 归档快照已保存但回执丢失，核对实存记录且不重送','after'],
      ['I16 旧章已标完成，提交前审查回执丢失不推定本次归档成功','prior'],
      ['I17 快照回执已确认但书库回读中断，保留已保存提示并暂停后续操作','read'],
    ];
    for(const [name,mode] of interruptions)await test(name,async({page,book,pause,setHook})=>{
      const target='/api/chapters/'+book.first+'/commit',stages=['prewrite','precommit','postcommit'];
      const draft=await read(book),body='雨水顺着石阶滑落。桥面上的脚印逐渐模糊。'.repeat(8);
      Object.assign(draft.chapters[0],{body,status:mode==='prior'?'完成':'进行中',chapter_goal:'去桥边',
        scene_plan:'桥边散步',pov:'第三人称',hook:'桥底有雾',recap:'桥上有雨',next_brief:'雨后回家'});
      await api(book.id,'/api/state',draft,'PUT');
      // 同一正文的旧快照仍在，不能用它替本次归档作证。
      const old=[];
      if(mode==='prior')for(const stage of stages)old.push((await api(book.id,target,{stage})).id);
      await page.reload();await waitEditor(page);await chatReady(page);await saved(page);
      await page.waitForFunction(text=>document.querySelector('#chapterBody')?.value===text,body);
      const initial=await read(book),seen=[],extra=[],reads=[],gate=pause();
      let reply=null,stopRead=false,lost=0;
      setHook(async(route,path,req)=>{
        if(path===target&&req.method()==='POST'){
          const stage=req.postDataJSON().stage;
          seen.push(stage);
          if(stage!==(mode==='prior'?'precommit':'postcommit'))return false;
          if(mode!=='before'){
            const response=await route.fetch();
            reply=await response.json();
            if(mode==='read'){
              stopRead=true;await route.fulfill({response});return true;
            }
          }
          lost++;await route.abort('failed');return true;
        }
        if(stopRead&&path==='/api/state'&&req.method()==='GET'){
          stopRead=false;lost++;await route.abort('failed');return true;
        }
        if(path===target+'s'){
          reads.push([req.method(),req.headers()['x-moyu-project'],req.headers()['x-moyu-branch']]);
          return gate.intercept(route);
        }
        if(path===digestPath||path===commitPath||path.endsWith('/commit')||
           (path==='/api/state'&&req.method()==='PUT'))extra.push(path);
        return false;
      });
      await page.locator('[data-action="finishChapter"]:visible').first().click();
      await page.waitForFunction(()=>authorFinishing===null&&document.querySelector('#toast')?.textContent.includes('核对归档记录'));
      const message=await page.locator('#toast').textContent();
      assert.match(message,/本章修改历史/);assert.doesNotMatch(message,/归档未完成|已切到下一章/);
      if(mode==='read')assert.match(message,/归档快照已保存。书库回读中断/);
      else if(mode==='prior')assert.match(message,/本章已标完成，提交前审查的结果尚未确认。尚未提交归档快照/);
      else assert.match(message,/本章已标完成，归档快照的结果尚未确认/);
      assert.equal(lost,1);assert.deepEqual(reads,[]);assert.deepEqual(extra,[]);
      const sent=mode==='prior'?stages.slice(0,2):stages;
      const stored=mode==='before'?sent.slice(0,2):sent;
      assert.deepEqual(seen,sent);
      const state=await read(book),records=(await api(book.id,target+'s')).commits.reverse();
      assert.equal(state.chapters.length,2);
      assert.equal(state.chapters[0].body,body);assert.equal(state.chapters[0].status,'完成');
      assert.equal(state.chapters[0].revision_id,initial.chapters[0].revision_id);
      assert.equal(state.chapters[1].body,initial.chapters[1].body);
      assert.equal(state.chapters[1].status,initial.chapters[1].status);
      assert.deepEqual(records.slice(0,old.length).map(r=>r.id),old);
      assert.deepEqual(records.slice(old.length).map(r=>r.stage),stored);
      assert.ok(records.every(r=>r.status==='passed'&&r.revision_id===state.chapters[0].revision_id));
      if(mode!=='before')assert.equal(reply.id,records.at(-1).id);
      assert.equal(await page.evaluate(()=>activeChapter),book.first);
      assert.equal(await page.locator('#chapterBody').inputValue(),body);
      await page.locator('.studio-toolbar-more > summary').click();
      await page.locator('[data-action="revisionHistory"]:visible').first().click();
      const check=page.locator('[data-check-commits]'),output=page.locator('[data-commit-result]');
      await check.click();
      const receipt=await gate.ready();
      assert.equal(receipt.status,200);assert.equal(receipt.data.chapter_id,book.first);
      assert.ok(await check.isDisabled());await check.evaluate(button=>button.click());
      gate.release();
      await output.filter({hasText:'最新在前'}).waitFor({state:'visible'});
      const result=await output.textContent();
      const labels={prewrite:'写前检查',precommit:'提交前审查',postcommit:'归档快照'};
      assert.deepEqual(result.split('\n').slice(1).map(row=>row.split(' · ').slice(1)),
        records.map(r=>[labels[r.stage],'通过']).reverse());
      if(mode==='prior')assert.match(result,/旧快照不能证明本次归档成功/);
      assert.deepEqual(reads,[['GET',book.id,book.branch||'main']]);
      assert.deepEqual(seen,sent);assert.deepEqual(extra,[]);
      assert.deepEqual(await read(book),state);
      assert.deepEqual((await api(book.id,target+'s')).commits.reverse(),records);
      if(mode==='after'){
        // 作者核对后再次手动提交。真实写前检查通过，只有返回的章节编号被调换。
        await page.locator('.modal-backdrop').filter({has:check}).locator('[data-close]').click();
        // 回执丢失时本页的书库版本仍是旧值。先重新打开，确认没有自动补交。
        await page.reload();await waitEditor(page);await chatReady(page);await saved(page);
        assert.deepEqual(await page.evaluate(()=>[activeChapter,chapter()?.revision_id,chapter()?.status]),
          [book.first,state.chapters[0].revision_id,'完成']);
        assert.deepEqual(seen,sent);assert.deepEqual(extra,[]);
        const manual=[];
        setHook(async(route,path,req)=>{
          if(path===target&&req.method()==='POST'){
            const stage=req.postDataJSON().stage;
            manual.push(stage);
            if(stage==='prewrite'){
              const response=await route.fetch(),data=await response.json();
              await route.fulfill({status:200,json:{...data,chapter_id:book.second}});
              return true;
            }
          }
          if(path===digestPath||path===commitPath)extra.push(path);
          return false;
        });
        await page.locator('[data-action="finishChapter"]:visible').first().click();
        await page.waitForFunction(()=>authorFinishing===null&&document.querySelector('#toast')?.textContent.includes('写前检查的结果尚未确认'));
        assert.deepEqual(manual,['prewrite']);assert.deepEqual(extra,[]);
        const again=(await api(book.id,target+'s')).commits;
        assert.equal(again[0].stage,'prewrite');assert.equal(again[0].status,'passed');
        assert.deepEqual(again.slice(1).reverse(),records);
        assert.equal(await page.evaluate(()=>activeChapter),book.first);
        assert.equal((await read(book)).chapters[0].body,body);
      }
    });

},{longChapters:true});
