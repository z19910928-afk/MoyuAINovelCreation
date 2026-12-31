# 写作工作台维护指南

编辑某一功能时先按下表找文件。`frontend/author-workspace.js` 负责装配、渲染、全局事件、启动和退出检查。具体业务在 `frontend/workspace/`，保留普通脚本，以便同一套文件支持网页、本机服务与桌面端。

## 从启动到保存

1. `frontend/index.html` 确定顺序。`workspace/boot.js` 保护首屏，在入口未准备好时提供重试。`app.js` 定义通用状态、服务调用和所需操作。`workspace/window-drafts.js` 分配窗口身份，读取正文前要等它就绪。
2. `connectApplication` 只在装配时调用一次。书架、编辑区、队列和候选比较各提供一组经检查的操作。新增页面和命令用 `registerWorkspaceView` 与 `registerWorkspaceAction`。公共对话对象一次发布，进度由 `trace-hub.js` 管理。共享数据由所属文件修改。
3. 书架和选章经导航切换。涉及异步请求时同时核对作品、分支、章节、当前页面或当前任务。旧请求完成只说明当时的操作有结果，不能据此把焦点移回旧页面。保存时还要核对服务器版本、原字段值和发送时的草稿。
4. `editor-sync.js` 负责三方合并。冲突没有解决时，保留分歧前的字段值。`ai-queue.js` 维护生成队列，`candidate-review.js` 提供两稿核对，`agent-chat.js` 负责对话。`workspaceCloseReasons` 汇集仍需处理的输入、写入和冲突。桌面端由 `desktop/main.cjs` 发起退出，`desktop/runtime.cjs` 等待本机服务停止。
5. `workspace/reading.js` 的阅读位置使用当前窗口缓存，另存一份本机最近位置供新窗口读取。`workspace/selection.js` 在切换正文时清理独立附着的划词浮窗。`workspace/requests.js` 记录离页事件，旧请求收到中断后不能继续查询。已取消退出时，新操作仍能正常读取。
6. 启动时检查的 40 个操作分属书架、编辑区、队列和候选比较。文件层面按加载顺序引用。执行时，前面的脚本可以通过这些操作通知后面的组件，仍需检查调用顺序、回复归属和当前作品。
7. 需要关闭提醒的编辑器用 `registerWorkspaceExitCheck` 注册一次。立项向导退出去设置时保留草稿检查，重开同一向导后接续。建书成功或主动关闭向导时撤销相应检查。

## 后台回读、按钮和重复提交

- `app.js` 的 `authorBeginControlPress` 只登记受刷新影响的区域。章节目标和评分角标把点击交给外层按钮。按下期间的刷新必须保留同一个对象，切换了作品、任务、候选或操作就让原来的点击失效。触屏在松开之后可能才收到点击，不能把它交给换行后的另一条记录。鼠标移开、触屏取消和失焦不会补发操作。
- `agent-chat.js` 按同一条分段回复识别首次补发的会话号。停止和发送各自核对，删除历史对话同时核对对应会话。`workspace/batch.js` 在本章结果保存后等待暂停操作结束，再判断是否开始下一章。`workspace/multi-agent.js` 保留同一窗口、作品、分支和章节里已提交的任务，页面重建后只查询状态。离页、换章或接力依据变化后不能自动提交下一步。
- `workspace/planning.js` 为生成、重做和停止发送 `expected_stage`、`expected_version`、`attempt_id`、`expected_attempt_status`。`backend/moyu_planning.py` 在同一次写入中核对任务，允许同一轮从排队进入运行。已变化时返回冲突，页面重读，不代替用户重发指令。仅发送阶段和版本的老版生成请求，以及空对象的停止请求，保留旧行为，无法识别同阶段的多次重做。
- `workspace/model-settings.js` 的写作表单随修改提交 `expected_writing_revision`。`backend/moyu_settings.py` 取得写入权后核对作品和表单所涉的设置，不把密钥、探测结果或旧版空连接写法算成写作修改。单项操作的回复不能代替整份表单确认。收到不同版本时保留本窗改过的栏，显示同栏差异，明确选择后还要另行保存。旧调用方省略版本时仍按原方式处理。联调时请同步更新前后端并重新打开旧窗口。
- 写作设置的提交、作品回读和手动重读各有 30 秒时限，三者不共享。只有收到完整的新设置及版本后，慢回读才允许继续填文字。保存按钮保留锁定直到回读结束，避免旧回执覆盖新输入。严格审稿改用轻量快审前还要核对任务种类、执行结果、停止标记和计费状态，错误提示里的关键词不再单独决定是否发出第二次请求。

## 启动、书架与导航

| 文件 | 职责 |
| --- | --- |
| [boot.js](../frontend/workspace/boot.js) | 首次加载保护和失败重试 |
| [platform.js](../frontend/workspace/platform.js) | 通用表单、下载与文本工具 |
| [requests.js](../frontend/workspace/requests.js) | 服务请求、私有生成流与页面加载有效期 |
| [updater.js](../frontend/workspace/updater.js) | 版本更新 |
| [shelf.js](../frontend/workspace/shelf.js) | 书架与进入状态 |
| [shelf-session.js](../frontend/workspace/shelf-session.js) | 窗口的书架、选书和菜单状态 |
| [navigation.js](../frontend/workspace/navigation.js) | 切换作品、激活与失败回退 |
| [page-loader.js](../frontend/workspace/page-loader.js) | 页面切换与数据装载 |
| [book-profile.js](../frontend/workspace/book-profile.js) | 作品档案 |
| [dashboard.js](../frontend/workspace/dashboard.js) | 仪表盘与写作记录 |

## 开书与立项

| 文件 | 职责 |
| --- | --- |
| [wizard.js](../frontend/workspace/wizard.js) | 开书步骤的交互、微调与撤回 |
| [wizard-create.js](../frontend/workspace/wizard-create.js) | 向导落库与续接 |
| [wizard-model.js](../frontend/workspace/wizard-model.js) | 立项规则与存储 |
| [wizard-catalog.js](../frontend/workspace/wizard-catalog.js) | 题材库与局部优化 |
| [wizard-view.js](../frontend/workspace/wizard-view.js) | 开书向导各步骤的界面 |
| [wizard-runs.js](../frontend/workspace/wizard-runs.js) | 开书内部任务识别与记录 |
| [planning.js](../frontend/workspace/planning.js) | 立项提示词、套装与分阶段规划任务 |

## 规划、分卷与目录

| 文件 | 职责 |
| --- | --- |
| [blueprint.js](../frontend/workspace/blueprint.js) | 整书规划、对照合并与保存 |
| [detail-drafts.js](../frontend/workspace/detail-drafts.js) | 卷纲、章纲、阶段和设定卡的本机改动与冲突处理 |
| [outline-actions.js](../frontend/workspace/outline-actions.js) | 中栏规划交互 |
| [outline-state.js](../frontend/workspace/outline-state.js) | 目录选择状态与折叠记录 |
| [outline-views.js](../frontend/workspace/outline-views.js) | 中栏规划视图 |
| [outline-focus.js](../frontend/workspace/outline-focus.js) | 目录与中栏定位 |
| [rolling-outline.js](../frontend/workspace/rolling-outline.js) | 分卷续写与滚动大纲 |
| [chapter-order.js](../frontend/workspace/chapter-order.js) | 章序与建章 |
| [chapter-numbering.js](../frontend/workspace/chapter-numbering.js) | 标题、自然章号与待建章号 |
| [library.js](../frontend/workspace/library.js) | 目录、设定树与知识链接 |
| [library-state.js](../frontend/workspace/library-state.js) | 目录面板与选择状态 |

## 工作台、布局与编辑

| 文件 | 职责 |
| --- | --- |
| [workbench.js](../frontend/workspace/workbench.js) | 写作工作区 |
| [editor.js](../frontend/workspace/editor.js) | 正文编辑工具 |
| [editor-history.js](../frontend/workspace/editor-history.js) | 按作品和章节保留的撤销历史 |
| [window-drafts.js](../frontend/workspace/window-drafts.js) | 窗口标识、草稿隔离与关闭后的接续 |
| [selection.js](../frontend/workspace/selection.js) | 选区改写与专注模式 |
| [replace.js](../frontend/workspace/replace.js) | 全书替换与联动改名 |
| [reading.js](../frontend/workspace/reading.js) | 阅读偏好与位置 |
| [focus-mode.js](../frontend/workspace/focus-mode.js) | 专注与禅模式 |
| [layout.js](../frontend/workspace/layout.js) | 三栏布局、助手和档案切换时的键盘焦点 |
| [pane-geometry.js](../frontend/workspace/pane-geometry.js) | 左右栏偏好、宽度与空间分配 |
| [theme.js](../frontend/workspace/theme.js) | 主题与顶栏 |

## 候选、写作与助手

| 文件 | 职责 |
| --- | --- |
| [writing-session.js](../frontend/workspace/writing-session.js) | 候选与生成控制 |
| [comparison.js](../frontend/workspace/comparison.js) | 候选双稿比较 |
| [prose-review.js](../frontend/workspace/prose-review.js) | 正文逐条审阅 |
| [assistant.js](../frontend/workspace/assistant.js) | 写作搭档与会话 |
| [assistant-scope.js](../frontend/workspace/assistant-scope.js) | 当前助手面板、会话与待办焦点 |
| [context.js](../frontend/workspace/context.js) | 侧栏上下文的有效期与占位内容 |
| [prompt-tools.js](../frontend/workspace/prompt-tools.js) | 引用与快捷指令 |
| [live-stream.js](../frontend/workspace/live-stream.js) | 生成流状态 |
| [live-draft.js](../frontend/workspace/live-draft.js) | 正文预览、审阅意见与滚动同步 |
| [trace-hub.js](../frontend/workspace/trace-hub.js) | 进度订阅、计时和跟踪记录 |
| [tracing.js](../frontend/workspace/tracing.js) | 写作任务过程面板 |
| [batch.js](../frontend/workspace/batch.js) | 多章连写与资料抽取 |
| [multi-agent.js](../frontend/workspace/multi-agent.js) | 多角色写作 |

## 人物与叙事

| 文件 | 职责 |
| --- | --- |
| [world.js](../frontend/workspace/world.js) | 人物与设定 |
| [voice.js](../frontend/workspace/voice.js) | 文风与样本 |
| [plots.js](../frontend/workspace/plots.js) | 伏笔看板 |
| [story-review.js](../frontend/workspace/story-review.js) | 章节分析与一致性复核 |
| [story-graph.js](../frontend/workspace/story-graph.js) | 人物关系画布 |
| [story-analytics.js](../frontend/workspace/story-analytics.js) | 叙事分析 |
| [story-evidence.js](../frontend/workspace/story-evidence.js) | 原文定位、重复原句的上下文选择、字符位置换算和跳转 |

## 完章、审校与记忆

| 文件 | 职责 |
| --- | --- |
| [chapter-finish.js](../frontend/workspace/chapter-finish.js) | 完章与版本 |
| [editorial.js](../frontend/workspace/editorial.js) | 审校结果与打回重写 |
| [editorial-engine.js](../frontend/workspace/editorial-engine.js) | 审校规则与评分缓存 |
| [memory.js](../frontend/workspace/memory.js) | 记忆中枢与详情 |
| [memory-map.js](../frontend/workspace/memory-map.js) | 记忆关系图 |
| [memory-draw.js](../frontend/workspace/memory-draw.js) | 记忆关系图的绘制 |

## 模型、备份与工具

| 文件 | 职责 |
| --- | --- |
| [model-capabilities.js](../frontend/workspace/model-capabilities.js) | 模型能力、连接状态与题材缓存 |
| [model-settings.js](../frontend/workspace/model-settings.js) | 模型连接 |
| [backup.js](../frontend/workspace/backup.js) | 单书备份与恢复 |
| [imports.js](../frontend/workspace/imports.js) | 稿件包、旧书导入与参考库 |
| [publishing.js](../frontend/workspace/publishing.js) | 导出与排版 |
| [craft.js](../frontend/workspace/craft.js) | 写作工具箱及回收站 |

## 目录资料与分步保存

- `backend/moyu_studio_outline.py` 的 `volume_start_chapter` 统一计算开书导入、阶段生成及手动新增的默认起章。逐卷取计划章数和全部阶段所及末章的较大边界。导入时已有显式卷首则沿用。向导先写入目录和章节，再单独提交补充资料。后者在同一个写入事务内检查已保存的目标卷、章纲归属和阶段选择。读卷失败时不再从第一章重排，拒绝整批补充资料，保留之前已建的章节。内部调用兼容在目录落库前指定卷首的旧方式。生成结束后，在写入前重新核对全书大纲版本、卷内指南、阶段、章纲关联和前卷进度所决定的起点。
- `outline-actions.js` 的新增按钮在提交时锁定，向 `backend/moyu_post_partner.py` 传递 `append_default`、目录版本和原有阶段。书库一次性核对与写入，只有返回的阶段确属该卷且原有顺序无误才进入新阶段。旧版的明确指定范围和整卷替换请求仍按原规则处理。`outline-views.js` 以实际排列位置显示进度。回归见 `tests/r2_outline_fixtures.py` 和 `tests/r3_blueprint_refresh_browser_regressions.cjs`。

- `outline-focus.js` 使用同一个入口打开卷纲、阶段和章纲。请求中发生界面更新时，`outline-views.js` 只挂载读取状态、返回和重试按钮。切换目标、作品或章节后，旧回复不能重绘当前表单。
- `outline-state.js` 要求指南、阶段和章纲扩展三类资料均为对象。读取不完整时保留当前数据，使旧缓存失效。重新进入前要重新读取。已有写作指南只在对应卷的回执确认后更新。
- `detail-drafts.js` 把提交中的原值和提交值按资料条目分开记录。旧页面等待回执期间，新页面不能用尚未确认的界面文字清掉作者草稿。作者继续输入时，保留最后一次输入。
- `blueprint.js` 与 `outline-actions.js` 将两次提交的结果分开处理。保存规划的第一步只报告失败。指南或扩展未确认时不宣告整页成功，也不会在切书后继续提交第二步。若第二步断线，可核对当前草稿后再保存。
- 在 `tests/r3_blueprint_refresh_browser_regressions.cjs` 复验迟到的目录、缺失资料、读取错误与返回操作。在 `tests/r3_detail_browser_regressions.cjs` 用 K34、K35 对照保存期间的重绘与版本拒绝，用 S06、S07 对照提交中断与手动补存。
- 绑定表单时记录规划版本。冲突后按新版重绘，未提交的详情继续由本窗口保管，不随总纲提交。阶段编号在原作品、分支和分卷内核对，自动分配用 `authorPlanOrder` 的编号。K36 至 K41 覆盖双窗重试、后台换版、手工放弃、章序与阶段失效。
- 阶段拆解提交用户见到的阶段、关联和指南，生成前在同一写入事务中核对。等待生成时释放写锁，返回后复查规划版本及原有内容，再执行替换。执行后重读阶段和指南，全程保留等待期间的输入。

## 恢复与版本检查

- `backup.js` 中每张本机历史恢复确认表生成一个固定编号。`backend/server.py` 核对来源、备份及编号，与新副本在同一事务中记录结果。回复丢失时查原回执。主动重新打开确认窗代表新的恢复。未带编号的旧客户端保持原行为。
- `updater.js` 为读取和主动检查区分先后，检查失败后可重试。`backend/moyu_studio_ext.py` 只在短暂读写检查结果时加锁，不在等待网络时占锁。含错误的回复不判断是否最新。检查时如已知新的完整信息，旧缓存的「未变化」回复不能让它回退。

## 后台刷新时保留当前操作

- [live-draft.js](../frontend/workspace/live-draft.js) 接收正文或章后分析更新时，先检查文末是否有正在按下的工具按钮或展开的菜单。稿件接收不暂停，等松开或收起菜单后再核对工作区、当前候选，最后调整稿纸高度。对照 `tests/analysis_guidance_browser_regressions.cjs` 和 `tests/r3_candidate_display_browser_regressions.cjs`。
- 书架、章节目录和开书向导与故事结构共用 [app.js](../frontend/app.js) 的按键及鼠标状态。只在目标仍有效时推迟刷新。松开或取消后重新核对操作对象，不补发点击。文章已删除或已经切书时，应立即刷新列表。
- [wizard.js](../frontend/workspace/wizard.js) 等待输入法结束选字再绘制题材信息。共享题材库由 [model-capabilities.js](../frontend/workspace/model-capabilities.js) 管理。较晚发出的读取优先更新缓存。切书或保存提示词后，早先请求不能再填回过期缓存。
- 先运行 `node tests/r3_control_press_browser_regressions.cjs`。用例在按下和松开之间放行读取结果，并验证点击次数、移开取消、空格键、拼音选字、默认提示词和题材库乱序返回。`tests/planning_browser_regressions.cjs` 还会在恢复草稿过程中按住规划采用按钮。等待超时时应保留失败步骤、请求及按钮状态。

## 章名、正文和候选的中文输入

- `editor.js` 与 `app.js` 在更新正文、章名或细纲前，用输入控件显示的换行格式比较原文。选中原字再键入相同内容时保留原始换行、修改时间、版本和审稿结果。撤销与重做仍按原始字符串处理。单处替换与全部替换按命中的实际原文判断，未变时不触发输入事件。回归见 `tests/r3_manuscript_browser_regressions.cjs`。

- 在 `app.js` 中，`bindEditorInputSync` 和 `bindCandidateOutput` 把选字期间的文字留在原输入框。确认后才进入稿件、候选缓存和历史记录。不能靠字母形状判断是否确认，主动提交的 `qiu` 也是用户的文字。
- 取消替换有两种顺序。原选区可能在结束通知之前消失，也可能在下一次输入时才消失。只在没有明确删除、去掉选区后两侧文字与原文完全一致时还原。不把真实退格、向前删除或已确认的新字回填为旧字。
- 浏览器在点击之前就可能因失去焦点而确认当前拼音。`protectComposingEditor` 在按钮按下时保留焦点，等真正点击时再提示。新增离开当前稿件的入口时，检查它是否在顶栏、创作目录或已有保护范围中。跳转、建章和打开卷纲时，在首次改动当前状态前检查 `editorCompositionBlocksNavigation`。
- 确实需要刷新界面时，等选字结束后再执行。不要把选字中的刷新直接丢弃。复查时还要确认已保存的英文、选字后紧接着的下一个字、明确删除、另一窗口改稿、候选采纳和撤销。
- `writing-inbox.js` 在已有作品时保留零项待办入口。`editor-preferences.css` 为数量和统计预留宽度。改顶栏时需从按下前量到松开后，检查加载中、数据为空、99+、读取异常和恢复。
- `tests/r3_control_press_browser_regressions.cjs` 核对输入框、书库、光标和操作目标。`tests/r3_candidate_display_browser_regressions.cjs` 另查候选副本和采纳。配合系统输入法手动复查时，可选中两个字，输入拼音，先按 Esc 再确认原选区，然后重试并确认一个汉字。

## 从生成任务回看候选

- `ai-queue.js` 的 `takeCandidatePane` 只消费一次主动打开请求，并核对当前工作区、章节和任务。`workbench.js` 随后切换到候选所在的页签。一般返回与后台刷新沿用原有选择。
- `live-draft.js` 只为主动选择的已处理任务记住当前导航和任务编号。`editorial.js` 仅在二者仍匹配时显示只读正文。日常采纳与拒绝不重开历史记录。关闭历史稿、关闭失败片段和折叠文字各有独立含义。
- `pane-geometry.js` 只对本次阅读暂时收起窄屏助手。用户手动重新展开后以用户选择为准。目录拖动条对齐网格分栏边界，检查小屏、拖动和键盘调整时文字区仍可操作。
- 回归检查在 `tests/r3_candidate_display_browser_regressions.cjs` 中。检查实际可见、首行未被工具条盖住、支持鼠标命中与只读控制。`tests/frontend_browser_regressions.cjs` 另用没有缓存的新窗口打开真实的已采纳任务。

### 任务记录与当前章报告

- `ai-queue.js` 补取任务详情时和 `app.js` 读取现有候选时，都要将原任务交给 `story-review.js`。`assistant.js` 的任务入口也要带上本次执行对应的报告。普通本章入口保留查看当前报告的行为。
- 匹配时先核对作品、分支、章节和有效的页面导航。优先用报告编号。早期任务缺号时，仅接受能唯一对应这次运行的报告。继续核对原稿版本和摘要。只读恢复件、已移除或无法核对的报告均不得借用同章首条记录。
- 在 `tests/r3_candidate_display_browser_regressions.cjs` 中验证同章多次分析、补取旧任务、原报告移除和身份信息缺失。既核对报告内容，也检查保存决定和生成修订的权限。

### 设置区等待期间

- `model-settings.js` 在更新主连接与分工区域之前记录下方操作区的位置。更新后只修正浏览器没有自动补偿的位移。`page-loader.js` 的主连接失败提示采用相同处理。保持真实点击与原有焦点，不补发鼠标事件。
- `tests/r3_settings_browser_regressions.cjs` 包含正常回执、读取失败、未滚动的高屏、按下后移出、光标和未保存选项检查。`tests/model_connections_browser_regressions.cjs` 另查原有的连接验证和保存。

- 在 `backend/moyu_analysis.py` 中，若作者在同稿复审之后明确接受一项旧报告意见，仅该项继续进入出稿检查。以 `accepted_after_review_id` 核对作者确认时已存在的新报告。改稿后仍需核实，待新稿重审后按新结果处理。见 `tests/story_review_publication_http_fixtures.py`。

- `moyu_analysis.py` 按内容区分同稿的不同提取结果。章节资料中的回顾或任务有别处修改时，确认前先核对，避免旧内容覆盖。`tests/chapter_analysis_workflow_fixtures.py` 检查内容复用和旧任务决定。
- `backend/moyu_backups.py` 备份时保留分析与审稿的写入顺序。旧备份若按最后处理时间排列，恢复时按同一作品、分支与章节明确记录的替代关系调整，只映射报告编号和对应的作者决定。报告相互替代时中止恢复，避免把未处理的问题排除在外。

### 分工读取、保存和冲突处理

- `backend/moyu_studio_ext.py` 在同一份书库快照里读取分工和连接版本。`backend/moyu_post_editorial.py` 保留写入锁，统一核对 `expected_values` 和 `expected_connection_revisions`，回执准备完成后由请求入口提交。只同步本次明确修改的岗位所对应的任务。带原值的重复提交不覆盖其他窗口后来单选的润色等模型。
- `backend/moyu_agent_settings.py` 在服务支持 `supports_agent_preconditions` 时校验助手之前的模式、连接编号和新选连接版本。同一编号更新后必须重新选择。输入错误返回 400，过期冲突返回 409。旧版请求仍可省略比较值，不享有同等冲突检查。角色分工和助手设置分两次提交，界面需明确提示未完整确认的情况。
- `model-settings.js` 在保存后按送出的快照和当前选择合并回读值。`frontend/agent-settings.js` 在详情页保留手动编辑，回读失败可重试。`editorial.js` 的顶部返修轮数也核对原值。见 `tests/studio_routes_fixtures.py` 与 `tests/r3_settings_browser_regressions.cjs` 的重复提交、并发修改、迟到回执、回读失败及重新选择检查。

### 本机设置如何读写

- `platform.js` 的 `authorWithLocalSettingsLock` 统一处理同一项设置的写入权。多个窗口即使按顺序进入回调，也可能读到上一轮的值。在 HTTP 和 HTTPS 页面，`authorCommitSettings` 先用 IndexedDB（浏览器内置数据库）的一次读写事务预约编号，等上一编号在本机存储可见后才允许下一次保存。整个站点只留一条最新的随机编号和时间，10 秒后允许过期，避免清空部分缓存或意外退出造成长期阻塞。一次预约只调用一次保存。末尾通知失败时提醒核对，不自动重做已经提交的业务操作。
- 在没有 Web Locks（浏览器为不同窗口排队的机制）的网页中，只要能使用 IndexedDB，同一项设置也要核对上次写入进度。两种协调都缺失时，只保留本窗口的读回核对。桌面入口只启用一个编辑窗口。`platform.js` 的 `authorFormHasEdits` 在离开和退出前比较原值。`shelf.js` 将手动建书表单纳入检查，收到创建回执即撤销未提交标记。
- `model-settings.js` 只在当前窗口记录风格、用途参数和分工尚未提交的字段。按页面、原书、分支和设置区域区分，连接和密钥不写入这些草稿。见 `tests/r3_settings_browser_regressions.cjs`。
- 书架收到完整的删除结果、且允许清除该书本机草稿时，由 `navigation.js` 中的 `authorClearProjectLocalDraft` 调用 `windowDrafts.forgetProject`。`model-settings.js` 接收同一窗口的 `onForget` 通知，按完整作品编号移除设置稿，保留其他作品。检查 `tests/r3_shelf_startup_browser_regressions.cjs` 中的多分支、迟到回复和关窗保护。
- `app.js` 在送出时按章登记正文、章名、章节状态和七项细纲的变化。缓存只附加章号、栏目与送出后是否再次编辑的标记。正常收到成功回复后以送出稿合并后续修改。收到拒绝或无法确认结果时，`editor-sync.js` 让重新编辑过、书库也有变化且双方不同的栏目进入核对，保留其他栏目和其他章节的变化。章节状态只允许从已有的两份结果中选取。见 `tests/r3_manuscript_browser_regressions.cjs`。
- `multi-agent.js` 将角色要求按作品排队。等待时合并同窗后续输入，记录每格最初的值和流派。获取写入权后逐项核对并沿用其他窗口修改过的无关字段。一格有冲突就保留这一批本窗输入。写入使用捕获的原书标识，移出作品时撤销在途记录。`desk-note` 既检查组字也检查待存角色要求。启动前还要核对屏幕中保留焦点的旧框。切换流派只修改流派字段。核查官附加提醒仅在组装执笔指示时加入，不能写入可编辑的核查便签。`batch.js` 在创建或恢复进度前读取本书配置。相关测试见 `tests/r3_chat_browser_regressions.cjs`、`tests/r3_exit_browser_regressions.cjs`。
- `world.js` 为模板和指令提供共享弹窗逻辑，`prompt-tools.js` 单向调用。读取异常、尚未写入和写出但回读失败分别处理。弹窗刷新只替换列表，保留未提交的控件。`template-draft` 纳入关闭检查。见 `tests/r3_manuscript_browser_regressions.cjs`。
- `publishing.js` 的 `authorWithWritingToolLock` 让向导与手动目标共用同一项的写入保护。`wizard-model.js`、`wizard-create.js`、`wizard.js` 分开核对开书规格、单章目标和作品创建结果。`selection.js`、`dashboard.js`、`craft.js` 在保存单章目标、每日目标和自定义词时，核对原作品、表单、输入和打开时的旧值。`editor.js` 区分新增与撤销重做。统计不阻塞正文，排队中的同书、同日增量会合并，写入前重读目标与已有字数。等待期间显示本页的增量且保留关窗提醒。读写失败时提示本次可能漏记。见 `tests/r3_windows_browser_regressions.cjs`、`tests/r3_wizard_browser_regressions.cjs`。

### 工作间签收与旧报告

工作间保存当次任务的审稿依据。签收时只接受匹配的报告，归档受阻时按此次回执中的报告编号与版本定位，多份由作者选择。不能从手写便签或报错文本推断报告。`backend/moyu_backups.py` 在恢复副本时重排资料与报告的引用。`backend/moyu_analysis.py` 对缺少重新采纳标记的原版备份及已恢复的早期副本核对原稿、先后、资料和决定。旧副本在来源不唯一时不能凭猜测放行。补充用例见 `tests/r3_candidate_display_browser_regressions.cjs`、`tests/story_review_publication_http_fixtures.py`。

### 连写与旧入口

- `batch.js` 对新连写在渲染和开始时两次检查 2 至 5 章相邻、目录次序和编号。首次使用和作者主动清空分开处理。读取失败或记录异常时暂停操作，避免改写旧记录或重复提交。旧队列恢复时保留已完成和已派发的记录。见 `tests/r3_exit_browser_regressions.cjs`。
- `studioAutopilotBar` 是旧版预留的挂载位置。当前页面未创建这个元素。复验单列对应的预留操作与实际可用的工作间、章后记忆、建章入口。

## 候选与备份的迟到回复

- [ai-queue.js](../frontend/ai-queue.js) 持有未完成的候选写入状态。应用拿到新候选时通过 `taskQueue.markPending()` 登记。切书、回到书架、正常关窗与最终离页共用 `flushPendingCandidates()`。只在有新候选、未写入的手改、排队中的片段或先前写入失败时补存。取消退出或重复刷新之后，只给未变动的原输入框补同步。输入法选字时保留当前输入。
- [app.js](../frontend/app.js) 保存手改前，先用 [window-drafts.js](../frontend/workspace/window-drafts.js) 给当前窗口保存一份文字。共享记录带已接收的修改编号。两页从同一份原稿同时动笔时，保留未被接收的一份，阻止直接采纳和拒绝。只读核对窗可下载当前展示的两份文字。放弃本页改稿前再次核对作品、候选、原稿和另一页的文字。历史记录没有修改编号时仍可打开。
- 窗口启动先看本页原有位置或最近使用的空闲位置。当两页同时登记导致名单缺项时，新窗口会补查本机仍存在的草稿。取得使用权后才可读取。没有窗口锁时依赖明确的交还记录，异常退出可能无法接管。
- [shelf-session.js](../frontend/workspace/shelf-session.js) 收到新建或恢复作品的回执时生成一份新列表。[navigation.js](../frontend/workspace/navigation.js) 与 [page-loader.js](../frontend/workspace/page-loader.js) 读取完成后核对发起时的列表。发生更新时保留已经确认的新作品和分支。`tests/r3_reconnect_browser_regressions.cjs` 包含旧列表、请求失败、备用读取和补查。

- [app.js](../frontend/app.js) 与 [ai-queue.js](../frontend/ai-queue.js) 处理同一个写作任务。收到提交回复时，先核对任务、生成编号和原稿身份。若任务列表已经读到首段，保留原对象，仍由原来的读者接收后续片段。用 `tests/frontend_browser_regressions.cjs` 复查先显示首段、后收到提交回复、停止并刷新。
- 交付结果与显示候选分开处理。候选打开、开始手改和输入法选字会保护当前选择。使用 `currentRevisionView` 核对页面、候选和选择次数。整理请求排队期间仍能取消，在实际发出时更新按钮文案。对照 `tests/r3_candidate_revision_browser_regressions.cjs` 与 `tests/r3_candidate_display_browser_regressions.cjs`。
- 在 HTML 字符串中生成多行输入框时用 `escTextarea(value)` 生成内容。浏览器会忽略起始标签后的第一个换行，这个函数会补足并转义。直接给元素的 `.value` 赋值时使用原文。对照 `tests/r3_multiline_browser_regressions.cjs` 和 `tests/editor_draft_browser_regressions.cjs`，检验首空行、特殊字符、手动合并和混合换行原稿的拆章位置。
- 候选评分返回时检查当前内容与按键状态。用户正在按住采纳或拒绝时，不移动操作区。换章、切书或更换候选后不能再显示过期评分。
- [imports.js](../frontend/workspace/imports.js) 将稿件 JSON 的独立导入与同书替换分开。建立新书使用 `POST /api/import/manuscript`。`backend/moyu_workspace.py` 按章节、设定、记忆、伏笔分别重建编号。`backend/server.py` 在一次写入中创建作品、验证引文和登记回执。已发出的导入请求若未获确认，必须沿用原编号。替换只在作者明确选中且原书版本仍一致时使用，先验证备份，再按原版本保存。
- [live-draft.js](../frontend/workspace/live-draft.js) 在标题或正文有焦点、指针停留或正文列正在按下时延后首次展开分析。恢复时核对当前视图、书号、分支、章节和最新结果。`tests/r3_candidate_display_browser_regressions.cjs` 用实际坐标、插字、撤销和临时书库读回核对。普通续写和打开菜单的行为另测。
- [app.js](../frontend/app.js) 在切书时重置模型状态。状态查询会同时核对作品和读取次序，10 秒上限覆盖回复正文。模型读取失败时由审校栏提供重试。设置页接管未完成的读取时也保留恢复入口。
- [model-settings.js](../frontend/workspace/model-settings.js) 按当前表单登记复用回调，用原页面更新连接和未编辑字段。正在输入的风格、任务参数和选区留在原控件。用 [r3_settings_browser_regressions.cjs](../tests/r3_settings_browser_regressions.cjs) 检查切书、重试、复用、任务栏和未提交的设置。
- [moyu_settings.py](../backend/moyu_settings.py) 保存作者明确指定的限额，公开设置只提供是否可自动调整上限的判断。复用连接时按目标作品合并设置。便携备份沿用原格式，恢复时只依据清洗过的字段保留上限。可对照 [studio_ext_fixtures.py](../tests/studio_ext_fixtures.py) 和 [portable_backup_http_fixtures.py](../tests/portable_backup_http_fixtures.py) 的断言。
- [server.py](../backend/server.py) 的 begin_workspace_read 让已初始化作品的正文、大纲、队列、模型状态和写作任务列表在各自的请求中读取一致的已保存版本。模型状态复用当前连接，单条任务查询仍按原规则限定作品和分支。简版队列同样在回复前结束读取。缺记录时仍按原规则初始化。写入流程及冲突校验不变，相关用例见 [r2_server_fixtures.py](../tests/r2_server_fixtures.py)。
- [assistant.js](../frontend/workspace/assistant.js) 以面板区分请求，按任务身份和完整内容复用行。检查点是后台记录的当前步骤，即使按钮文字没变，也不能用旧步骤授权。旧请求不能清除后来安排的定时刷新。
- [library.js](../frontend/workspace/library.js) 在同作品、同分支内保留未变的目录分区和搜索框。需要延期显示时，通过 [app.js](../frontend/app.js) 核对正在按下的按钮，保留移开取消的行为，不能人工补发点击。
- [ai-queue.js](../frontend/ai-queue.js) 任务列表单次读取限时 10 秒，涵盖接收正文。超时仅撤销该次读取，沿用原轮询计划。原有任务和正在进行的生成不受影响。
- [agent-chat.js](../frontend/agent-chat.js) 批量操作核对当前会话、操作版本和提案读取序号。按批次标识、状态、数量与标题决定是否更新撤销入口。
- [agent-chat.js](../frontend/agent-chat.js) 发送时先等服务确认会话，再清空本轮文字。删除问答前核对会话与未发草稿。删除回执按原书、分支和对话处理。后台只在当前会话没有回复任务时允许删除。`backend/moyu_backups.py` 只在导出副本中移除已无对应对话的任务关联。源库、任务用量和已保存正文不变。导入仍严格核对任务和对话的对应关系。
- [backup.js](../frontend/workspace/backup.js) 按作品、版本和请求编号核对恢复结果。空书架首次恢复时直接采用新作品的编号。原书被移除后，旧编号只用于查验上次结果或取消旧预览。已恢复的副本也被移除时，保留查验入口并提示重新选择。用 `tests/portable_backup_browser_regressions.cjs` 复查双窗口、刷新、回执丢失和首次恢复。

## 伏笔、章节归属和检索

- `backend/server.py` 的 `story_chapter_id` 统一核对创建和修改时的作品、分支、章节类型与回收站状态。空字符串和空值都按未绑定处理。已归档卡片不参与检索和新写入。旧错链只隐藏失效来源，读取不改原记录。无法确认归属的引文只提供校验值，供旧表单比对。
- `_search_plot_rows` 为索引与结果列表共用同一份有效卡片查询。`_search_key` 在内部加上链接编号，返回结果中的 `id` 仍是卡片编号，`link_id` 是来源编号。旧搜索缓存会在首次检索时重建。显示的来源章节以当前有效章节列表为准。涉及书稿版本或来源变化的跳转要重新核对最新链接和正文。
- `expected_story` 和 `expected_plot` 分别比较记录原值、目标卡片的编号、文字和阶段。核对与写入在同一事务内进行。旧程序不提供原值时，仍按旧调用规则处理，无法保证同样的并发保护。回归用例见 `tests/r2_server_fixtures.py`。
- 脚本只向先载入的文件取用声明。运行中，页面之间会经已登记操作互相通知，编辑器也会修改当前作品的共享章节对象。静态检查能找出跨文件直接赋值和反向引用，协作时序和共享对象内容还需通过多窗口测试核对。
- `invalidate_chapter_dependencies` 只在同章同分支的上一版可核验、原来源有效、当前引文仍唯一时移动来源。更新已有的版本、校验值、字符起止位置和 UTF-8 字节位置。上版内容不符、引文重复、删除后恢复或确认状态已失效时，都不能自动恢复认可。整章分析仍按正文变化要求重审。已保存的来源片段正确、旧链接只残留错误字节位置时，在读取时由片段恢复这两个派生值，保留原始记录。
- `tests/analysis_character_identity_http_fixtures.py` 检查人物状态、事实断言、续写上下文和资料可用性。`tests/r3_plot_browser_regressions.cjs` 用独立样书检查伏笔跳转、文字选择和双窗口提交。顶栏打开时，`editor-preferences.css` 让悬浮划词工具暂时让出点击区域。

### 分卷、书架读取和记忆写入

- `outline-focus.js` 的 `authorVolumeIndex` 按编号和唯一卷名核对旧稿。目录、正文归属菜单与调卷选项共用标签。`authorRefreshVolumeSelector` 在规划晚于正文到达时只补归卷行。`batch.js` 的 `buildVolumeDigest` 不依赖章名推断归属。修改时运行 `tests/r3_blueprint_refresh_browser_regressions.cjs` 和 `tests/studio_diff_fixtures.cjs`。
- `navigation.js` 的 `authorBeginShelfRead` 协调书架页和后台列表读取。写操作的返回顺序可能不同于提交顺序。删除时在同一写入期间核对剩余作品、应用原有的连接保留规则，并在失败时回滚。复核 `tests/r3_shelf_startup_browser_regressions.cjs` 和 `tests/studio_ext_fixtures.py`，包括书架变空后新建、两扇窗口以及转存配置失败。
- `memory.js` 和 `backend/server.py` 使用 `expected_memory` 核对修改前记录。有来源版本时还用 `expected_revision_id` 核对正文。只有符合原始标记、类型和唯一名称的未绑定候选允许显式补关联。`story-evidence.js` 处理重复引文，`editor-sync.js` 在旧稿换行和编辑框位置之间换算。复核 `tests/r3_memory_browser_regressions.cjs`、`tests/workbench_scope_browser_regressions.cjs` 和 `tests/analysis_character_identity_http_fixtures.py`。

### 双链笔记、常驻与重试

- 顶栏记忆中枢由 `memory.js` 打开。列表筛选只替换左侧节点，笔记编辑器保留当前输入。写入等待和手改都注册到 `workspaceCloseReasons`。切换作品或版本后，旧编辑器只允许复制。
- `backend/moyu_post_memory.py` 接收 `expected_note_revision`，在同一次写入中复核笔记与关联设定。新建独立笔记使用 `client_note_id`，同一表单重试沿用原编号。旧客户端没有发送版本时，服务无法判断其打开表单后发生的所有变化。更新已有笔记和关联说明时，缺失正文字段会拒绝保存。只有明确提交空字符串才能清空正文。`pin_only` 只改常驻。主动修改关联笔记正文时，和设定说明一起保存。`tests/studio_memory_fixtures.py` 和 `tests/r3_wiki_browser_regressions.cjs` 覆盖多窗、失败重试和窄屏。
- 归卷操作由 `backend/moyu_post_workspace.py` 核对目标卷和 `expected_volume_ids`。创建并归卷的请求分两步，`outline-actions.js` 在同一表单复用卷编号。改动后核对卷已存而归卷失败、回复丢失、重试、切书和完章建章。
- `theme.js` 根据当前窗口按钮的显示模式切换主题，持久化失败时仍可继续切换。对应检查在 `tests/r3_keyboard_browser_regressions.cjs`。

## 跨作品写入与重试

- 表单打开时用 `currentWorkspace()` 记录书号、分支和本次进入的编号。异步读回、原句计算、实际发送、界面回填分别检查。涉及章节或页面的操作还要检查 `currentNavigation()`。进入别的作品后回到原书，旧表单仍需重开。见 `app.js` 的 `storyModal`、`workspace/plots.js`、`workspace/imports.js` 和 `workspace/chapter-finish.js`。
- `durableOperation` 的第 4 个参数在写入排队时、正文保存后各调用一次。第 5 个参数标记服务已接收，第 6 个参数标记即将发送。确认后的读回失败不能当成未发送，确认不明的新增应先查原书。后续切书不代表可以撤回已经发出的请求。
- `workspace/rolling-outline.js` 将助手卡片和独立窗口的提交共用一个流程。先保存规划，再用 `append_volume_id` 和 `append_plan_ids` 只创建本批。`backend/server.py` 核对规划版本、卷号、末尾章纲的顺序。中间卷也可续排，保留已有章节相对顺序。仅传卷号仍按原来续卷操作限定末卷，不传这两个字段仍为全书同步。三个步骤各自提交，重试先核对版本、内容和已绑定章节，再检查补充资料，冲突时停止。`tests/r2_server_fixtures.py` 与 `tests/r3_blueprint_refresh_browser_regressions.cjs` 包含卷内追加、回执丢失和同编号异稿。
- `workspace/memory.js` 区分已归档、已写记忆、无新增内容和未确认四种结果。`workspace/editorial.js` 与 `workspace/live-stream.js` 将审校返修和普通续写分开。`tests/r3_ledger_browser_regressions.cjs`、`tests/r3_candidate_revision_browser_regressions.cjs` 覆盖异常返回。
- `workspace/batch.js` 在打开前情摘要时保留当时的卷纲，依据该版本保存。`prompt-workshop.js` 用读取序号防止旧文件覆盖新输入。`agent-chat.js` 带上已读偏好版本，`backend/moyu_studio_partner.py` 在同一次写入中核对当前版本。旧调用仍可不带版本，不具备同样的多窗口保护。重点对照 `tests/r3_exit_browser_regressions.cjs`、`tests/r3_prompt_concurrency_browser_regressions.cjs` 和 `tests/r3_chat_navigation_browser_regressions.cjs`。
- `scripts/release_output.cjs` 分别拼接两个输出流中被截开的中文字符。验收脚本先核对逐题记录与最终文件，再报告整组通过。`tests/release_output_fixtures.cjs` 覆盖多字节文字跨块、结果损坏与不一致等情况。


## 表单提交与关闭

- `workspace/shelf.js` 先检查输入，按修改字段分别确认基础资料和扩展档案。`workspace/book-profile.js` 对确认过的空值以书库为准。`workspace/wizard.js` 在快速新建时保存主角。对应 `tests/r3_manuscript_browser_regressions.cjs`。
- `workspace/platform.js` 的 `editor-forms` 检查故事结构、作品档案、前情摘要和文风的实际值与原值，保留对在途提交的提醒。`workspace/voice.js` 对只存本机的情况增加读回。对应 `tests/r3_exit_browser_regressions.cjs` 与 `tests/r3_settings_browser_regressions.cjs`。
- 故事页编辑与删除在 `expected_story` 中附原记录，`backend/server.py` 在写入前核对该记录的字段及证据。文风档案使用 `expected_profile`，在 `backend/moyu_post_memory.py` 的同一写事务中检查。并发修改要保留输入并重新读回。旧版调用可以不带这些字段，无法获得相同的冲突检查。对应 `tests/r3_multiline_browser_regressions.cjs`。

## 助手草稿和转交边界

- 用户按下审校卡按钮时，`app.js` 跟踪这次按压。`workspace/editorial-engine.js` 在使用后到的评分前等待原生操作结束，再次检查作品、分支、章节、正文、候选和页面。原生点击仍由浏览器决定，松开、移开取消、失焦和离页都要能结束等待。不要模拟补点，也不要在鼠标按下后直接替换旧报告。`tests/r3_chat_browser_regressions.cjs` 复测按下和松开之间评分返回的六种情形。

- `agent-chat.js` 的 `canStartAssistantDraft` 在重新生成、审校转交和讨论本章前检查输入框、引用、提及、待确认的发送、运行状态和只读状态。填入失败必须停止，禁止使用旧输入继续发送。点击发送时就记录引用、审校和选区，等待正文保存后只提交这次记录的内容。
- `workspace/prompt-tools.js` 负责提及标签。对话草稿通过 `workspace/window-drafts.js` 读写，按窗口、作品、分支、会话分别恢复，旧记录没有提及字段就清空标签。资料片段是选择当时的本机副本，删除标签也要记住修改。临时审校意见在清空输入或切换历史时重置。
- `workspace/editorial-engine.js` 在转交前询问卡片来源。`workspace/editorial.js` 对照原文与当前候选，`workspace/multi-agent.js` 检查实际章节、执笔记录和候选内容。允许作者保留旧报告供阅读，拒绝把失效报告转交给当前对话。
- 复查 `tests/r3_chat_history_browser_regressions.cjs` 的超长问题、重试与保存时的选区，`tests/r3_chat_navigation_browser_regressions.cjs` 的提及隔离，以及 `tests/r3_chat_browser_regressions.cjs` 的审校转交和快捷卡片。四角色工作间的测试使用合成候选和真实页面组件，不启动在线写作。

- 工作间只把手工编辑的五个字段交给 `windowDrafts.writeBuffered`。本机暂存按作品、分支、章节、窗口区分。读回只接受文字，保持角色待命，清空和暂存失败也要验证。删除作品时清理本地便签及内存会话。生成结果不进入这份暂存，不能靠恢复手稿重新获得采纳权限。
- 四角色工作间在模型配置返回时只更新模型标签。刷新评分只替换评分区域，并在使用回复前重新核对原来的审校记录。`authorDeskReviewInputs` 仅在内存中保留这份报告的来源。即使后来把执笔稿和候选一起改成相同的新稿，旧评分也不能用于转交。工作间重新挂载不应重置审校时的原文。
- 修改工作间后运行 `tests/r3_chat_browser_regressions.cjs`。让模型设置在选中文字后返回，再试手动清空、改稿、切章和重新打开。评分在按下时返回，还需复核点击、移开、空格和中途改稿。

## 助手与档案之间的键盘操作

- 右侧面板收起时，原本在面板中的焦点移到展开按钮。重新打开时，焦点回到可见操作。进入档案时焦点落在返回按钮，返回时落在助手中的档案按钮。只有原焦点所在区域即将隐藏时才交接，避免后台操作干扰正在编辑的正文。
- `tests/r3_keyboard_browser_regressions.cjs` 在 390、699、700、768、1440 像素宽度下用回车键和鼠标来回切换，检查隐藏控件不能获得焦点、未发草稿保留、正文与标题仍可编辑。

## 修改后如何复核

- 增减脚本时同步 `index.html`、`backend/moyu_assets.py`。本机服务与 `desktop/backend.spec` 用同一份资源清单。保持相对子目录，不可只复制顶层文件。
- `node tests/javascript_scope_fixtures.cjs` 检查未声明引用及跨文件直接写入。`node tests/javascript_dependencies_fixtures.cjs` 根据实际加载顺序检查声明归属、公开对象、反向引用和循环。两项检查针对可静态识别的代码。动态命令、异步回调、浏览器事件与存储变化仍需实际测试。
- 按 [本机验证与构建](local-review.md#本机验证与构建) 准备依赖。可先运行 `node tests/r3_blueprint_refresh_browser_regressions.cjs` 检查规划冲突，再按对应文件执行其余 `r3_*_browser_regressions.cjs`。用临时书库测试。桌面程序只用隔离的测试目录。
- `scripts/release_verification.cjs` 递归收录前端脚本，在干净目录设置唯一的 `MOYU_VERIFY_TAG`、`MOYU_VERIFY_EVIDENCE`、`MOYU_VERIFY_PYTHON` 后执行。更新本地校验记录时保留历史清单，同一批源文件与检查结果对应。

## 同一轮回复、正文和提案的核对

- `frontend/agent-chat.js` 发送时固定作品、分支、原会话和请求编号。初次建会话时原会话可以为空。新会话号仅用于后续读取。停止操作向 `/api/studio/partner/cancel-turn` 发送原来的四项标识，正文不随停止指令发送。页面只有收到同一轮有效确认，才提示本机收到停止指令。
- `backend/moyu_studio_ext.py` 在发送响应头前登记本轮请求，读取中断时清理登记。新版页面显式启用断开保护。已经关闭的本机连接可以触发停止，空闲连接和有数据可读的连接继续保留。老客户端仍支持原来的请求方式。早于原请求到达的停止标识仅在内存中短暂保留，最多 256 条，30 秒后失效。前端和本机服务应一起更新。
- `backend/moyu_studio_partner.py` 在工具执行前后检查停止标识。当前条目未完成时撤回这一步，前面已完成的条目与撤销记录一起保留。中断回读只保留过滤后的可见片段，结束回执到达后无需等连接关闭。同一轮分批返回卡片时按每张提案编号合并，已回读的状态优先。
- `frontend/workspace/imports.js` 核对表单、书名、章节与导入结果。替换前还要校验最新备份。重复确认需比对原操作及本次提交。打开新预览后旧回执失效。快速导出的请求和成品应核对同一份已保存的稿件版本。
- 在可触摸的页面检查工具栏和卷旁的加号，确认首次触摸能打开对应操作，滑动或取消时不执行。测试移动端布局时同时检查输入法选字、长按、重复键和失焦。浏览器的触控模拟无法验证实体设备的全部系统行为。
- `scripts/release_verification.cjs` 与 `scripts/release_output.cjs` 统一核对测试摘要。按用例统计的入口需要有效成功记录。没有执行用例、全跳过和自相矛盾的汇总须报错。独立调用标准测试工具时，筛选条件没有匹配项仍可能返回成功，需检查实际执行数量。桌面关窗计时使用同一个起点，以取整前的 20 秒限值判定程序通信关闭和测试驱动返回。

## 核对写入范围和回执

| 入口 | 保存前后需要保持的条件 | 回归测试 |
| --- | --- | --- |
| 选区和早期提案 | `moyu_studio_partner.py` 同时核对原对话、原选区和当前改动片段。单卡、批量和精修共用 `selected_prose_edits`。撤销沿用写入时的快照。 | `partner_write_fixtures.py`、`partner_undo_browser_regressions.cjs` |
| 退出与排队 | `desktop/service_entry.py` 在恢复队列前检查父进程通信。`server.py` 确认任务归属、执行次数、取消、用量与已有请求。`moyu_provider.py` 只在真正发出之前检查停止信号。`moyu_quota.py` 区分本次未发送与以前已发送的记录。 | `desktop_queue_stop_fixtures.py`、`budgeted_continuation_http_fixtures.py` |
| 本地暂存与冲突 | `app.js` 的冲突窗口使用原生对话框。先检查当次冲突是否还有效，再核对每个字段。暂缓时只允许在同一冲突内恢复人工输入。 | `r3_manuscript_browser_regressions.cjs` 中 P53 |
| 审稿 | `workspace/editorial-engine.js` 和后台都要核对来源。章节列表只在一次读取中共享原文，不能跨保存复用。 | `r2_candidate_browser_regressions.cjs`、`r2_server_fixtures.py` |
| 分卷阶段 | 手选阶段要能定位。自动选择只在范围唯一时生效。相邻阶段调整、卷目标和审稿期间修改均需核对。 | `r2_outline_fixtures.py`、`r3_blueprint_refresh_browser_regressions.cjs` |
| 本章归档 | `workspace/chapter-finish.js` 每一步提交当前稿次和书库版本。核对章节、步骤、快照与回执编号，确认写入后还要读取最新状态。 | `r3_ledger_browser_regressions.cjs` 中 I14–I17 |
| 记忆和伏笔 | `moyu_records.advance_plot_stage` 只负责自动推进。按章图谱、续写和审稿都按来源章筛选，看板仍可手动编辑。 | `r2_server_fixtures.py`、`studio_memory_fixtures.py` |
| 恢复、替换与外部修订 | 旧恢复件中的只读提案不得重新执行。替换操作需在提交前重新核实实际备份。无法还原的转义保留可见文字。 | `partner_backup_history_fixtures.py`、`import_receipt_fixtures.py`、`publication_assistant_fixtures.py` |

表中前端路径相对 `frontend/`，服务端路径相对 `backend/`，测试文件位于 `tests/`。测试时用临时书库，保留拒绝后的目标正文、版本、修改记录和撤销结果。只核对按钮提示容易漏掉已写入但回执未到的情况。
