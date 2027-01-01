# 更新记录

## v0.1.19（2027-01-01）
- [更新说明](releases/v0.1.19.md)，修复 Windows 1024×768 小屏窗口超出可见区问题。

## 2026-12-27 · 墨屿 v0.1.16 桌面安装包发布（修复桌面端自动更新 302 跳转中断）

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.16`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.16 发布说明](releases/v0.1.16.md)，同步更新 `README.md` 与 `docs/desktop-packaging.md`（修正历史条目升级指向并提醒旧版需手动覆盖安装一次）。
- **根治桌面端自动更新下载失败（`b0a2c98`）**：此前 `desktop/main.cjs` 传入 `net.fetch.bind(net)`，在 Electron 中调用 `net.fetch(url, { redirect: 'manual' })` 遇到 GitHub 下载资源的 `302` 跳转会直接抛出 `TypeError: Redirect was cancelled`，导致界面能查到新版本却立刻报“未能完成与 GitHub 的更新通信”。现改为在 `desktop/updater.cjs` 实现并导出 `createElectronFetch(netModule)`（基于 `net.request`，设 `useSessionCookies: false` 并继续继承系统代理），完整支持手动处理 `302` 跳转并逐跳交由白名单校验、`redirect: 'error'` 返回 `UPDATE_UNEXPECTED_REDIRECT`、`304` 无正文响应、流式背压与 `AbortSignal` 取消清理。
- **补齐下载超时、瞬时重试与清晰报错**：检查版本接口超时放宽至 `15s`；校验清单增加 `20s` 超时，安装包流式下载增加 `45s` 空闲超时（防止半途卡死挂起）；可重试的网络/流超时错误自动重试 1 次（退避 `1200ms`）；按 HTTP 状态、超时、跳转与安全错误码细分中文提示。
- **设置页下载失败直出「重试下载」按钮**：在 `frontend/author-workspace.js` 更新卡片中，当已发现新版本（`latest_tag` 非空）但下载或校验失败时，主按钮直接切换为 `🔄 重试下载 <版本>`；静态资源缓存号升至 `?v=20261227-studio-v103`。
- 严格未修改 22 个核心清单锁定文件的当前字节，新增 Electron 真实 `302` 跳转与非可信跳转拦截端到端测试；`npm run test:desktop` 15/15 通过、`npm run test:desktop-smoke` 10/10 通过、真实 Electron 直连 GitHub `v0.1.15/SHA256SUMS-macos-arm64.txt` 校验成功。

## 2026-12-26 · 墨屿 v0.1.15 桌面安装包发布（CI 33/33 全绿、两轮三路红队复审全部归零收口）

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.15`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.15 发布说明](releases/v0.1.15.md)，同步更新 `README.md` 与 `docs/desktop-packaging.md`（修正历史条目升级指向）。
- **修复全部 4 项原失败 CI 浏览器回归与前端交互缺陷**：阅读设置弹窗改用视口动态固定定位并支持靠顶/矮屏翻转避让与主内容区滚动重算；恢复光标位置前先同步三栏宽度与选区胶囊，同步更新划词悬浮工具条字数与摘录并在点击「原位改这段」时重算位置；清理失效选择器；`authorDuplicateProject` 兜底读取书架缓存与当前作品标题防止退化为「作品 · 副本」；自动闭环返修增加 `audit.ai_powered === true` 门禁防止离线启发式审稿后台偷发重写。
- **收紧模型协议安全与真库配置口径全仓统一**：`ft:` 及网关前缀 `openrouter:ft:...`（含 `/`、`@`）在斜杠和 `@` 逻辑前早返保真；强化多段斜杠尾部元信息判定（涵盖 `v2.0-beta`、`20250101-preview`）与网关冒号剥离拦截（涵盖 `openrouter:chat-v2`、`bedrock:base-v1`、`openrouter:model-v2`、`ark:r1-0528`）；将 `prover`、`coder` 纳入专用档位词表并支持字母数字连写分词；严格校验空尾帧 `usage` / `moderation` 字典类型，统一覆盖 Anthropic 非流式及流式全部事件与嵌套 `model` 字段；在 `moyu_studio_ext.py`、`moyu_studio_partner.py`、`moyu_studio_outline.py` 全仓 16 处检查统一改为直查 `app_model_settings` 表（`_has_saved_db_model_settings`），`list_partner_models` 对纯合成测试环境跳过默认对话模型注入并与 `partner/chat`/`finalize` 同口径。
- **加固流式并发、任务点击竞态与空书架/伏笔边界**：超长终态流满 `2000` 条继续排空后再发 `done`；历史任务点击监听在早退分支前即递增序号且成功/失败提示均校验仍在 `tasks` 视图且作用域未变；非紧凑路径校验失败不再残留打开候选标记；提取共用 `authorParsePrivateSSEBlock` 统一 4 处私有流兼容 `\r\n\r\n` 与尾缓冲冲洗；活动卡片首次渲染写入 `data-trace-step-sig`；空书架备份恢复保留 HTTP `409`；`sync-to-project` 提前拦截已删目标且仅在至少成功同步 1 部新书时清理僵尸旧记录；`chapter-auto-digest` 拦截幻觉 `plot_id`+空文本及超 80 字长伏笔截断重复。
- 静态资源缓存号升至 `?v=20261226-studio-v102`；严格未修改 22 个核心清单锁定文件的当前字节，GitHub Actions「墨屿检查」33/33 绿灯通过，两轮三路独立只读红队复审全部归零（`P0: 0, P1: 0, P2: 0`）。

## 2026-12-26 · 墨屿 v0.1.14 桌面安装包发布（三轮独立复审加固、内存防爆深化、伏笔证据链与空书架恢复修复）

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.14`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.14 发布说明](releases/v0.1.14.md)，同步更新 `README.md` 与 `docs/desktop-packaging.md`（修正旧历史条目中的升级指向）。
- **发版说明非空硬门禁**：在 `.github/workflows/desktop.yml` 的 `Check release version` 增加 `test -s "docs/releases/${RELEASE_TAG}.md"`，并将发布步骤的 `[ -f ]` 改为 `[ -s ]`，避免缺少或空更新说明仍发出占位文案。
- **收紧模型协议与网关安全校验（`backend/moyu_provider.py`）**：拆分网关与品牌冒号前缀避免跨厂商撞名（如 `qwen:72b` 与 `deepseek:72b`）；单跳通用路由限定 `deepseek` 族且严防推理/非推理互换（含 `deepseek-r-1` 压紧识别）与高端档位降级；保留 `:thinking`/`:extended` 与量化精度标记，不再剥除 `/v1`/`/v2` 斜杠版本；微调 `ft:` 保护前移并禁止字母数字连字符压紧；统一空 `usage: {}`/`moderation: {}` 首尾帧判定且尾帧别名不污染 `observed_models`；补齐 Anthropic 顶层 `data["model"]` 校验及 `ark-ep-` 日期防折叠、移除裸 4 位数字日期误剥；将增量 SHA-256 哈希改为 O(1) 并严格保持 SSE 1:1 chunk 序列。
- **深化 Windows 16G 桌面端内存防爆与流式并发（`backend/moyu_trace.py`、`backend/moyu_studio_ext.py`、`frontend/agent-chat.js`、`frontend/author-workspace.js`、`frontend/editor-preferences.css`、`desktop/main.cjs`）**：
  - 新增 `GET /api/ai/queue?compact=1` 精简历史已决策任务正文（保留 `billing_state`、同步已有缓存 `decision`、点击历史记录时捕获按需 `GET /api/ai/jobs/<id>`）；
  - 新增实时 SSE 保活与限流（5s `: keepalive`、自适应退避、`15s` socket 超时、`LIMIT 2000` 与作用域过滤）；
  - 4 条私有 SSE 流按 `event:` 严格只在 `delta` 追加正文（杜绝 `done` 事件二次拼接全文倍增内存），`finally` 释放 reader 且补齐作用域守卫；
  - `startRunStream` 解耦 `renderTimer` 与持久化节流并加 `!current()` 退出；
  - `agent-chat.js` 补首段思考/工具过程回退完整渲染、活动卡 `stepSig` 移除 `s.detail` 避免每 250ms 重建 DOM、`paintTimer` 补 `current(captured)`、`lastChatTraceSig` 隔离 studio 推送、`closeStream` 清理 `tickTimer`；
  - `editor-preferences.css` 移除基础与工作区前段 `.topbar` 模糊，并在最终段显式声明 `backdrop-filter: none !important`；
  - `desktop/main.cjs` 排空 `backend.stdout` 防 Windows 管道写阻塞，补齐 `releaseReader()`、`cleanupSignal()` 与客户端中止返回 `499`。
- **修复多章连写伏笔重复报错、空书架备份恢复 500 与交互细节**：
  - `chapter-auto-digest` 彻底移除离线规则词法猜测推进伏笔（杜绝第 2/4 章误插无证据 `fl_*` 污染作者证据链），AI 路径补按 `plot_id` 与归一化 `plot_text` 同章防重；前端 `authorSyncFreshLedgerFromServer` 增加跨 stage 伏笔去重，根治 `PUT /api/state 400 duplicate plot id`；
  - 空书架下 `POST /api/backups/import/{preview,apply,cancel,status}` 无锁接管不再触发 `500 project not found`；修复 `_delete_unused_project_credential_files` 误查 `payload_json`（改为 `settings_json`）；`sync-to-project` 在 `sync_all` 迁移后也清空 purged `default-project` 僵尸模型；`DELETE` 克隆异常时保护源书模型；白名单补齐 `/api/import/` 与 `/api/studio/app-update/`；
  - 大厅 `#studioRoleDefault` 与后端 `POST /api/studio/role-routing` 协同保留既有未重验默认/角色连接（已删自愈清空、新选未验证仍严拦），保存派发加防重入守卫；大厅模型连接变更采用 `overwrite: true` 同步；
  - 修复划词悬浮工具条 `#studioSelectionMenu` 改稿后滞留、误命中底部工具栏及水平越界盖住左侧章节按钮的问题；静态资源缓存号升至 `?v=20261226-studio-v101`。
- 严格未修改 22 个核心清单锁定文件的当前字节，完成三轮独立只读复审签收（`P0: 0, P1: 0`）。

## 2026-12-17 · 墨屿 v0.1.13 桌面安装包发布（流式模型名兼容、Windows 内存防爆修复与空书架模型分工）

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.13`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.13 发布说明](releases/v0.1.13.md)，并同步更新 `README.md` 与 `docs/desktop-packaging.md` 的三平台下载入口。
- **修复聚合网关流式生成中途误报“同一回复中的模型名称发生改变”**：在 `backend/moyu_provider.py` 中新增等价模型名归一化匹配（`_canonical_model_id`、`_models_compatible`），兼容厂商前缀、大小写与连接符差异、快照/免费标签、与 `requested_model` 同源的路由回显切换，以及流式末尾 `choices: []` 带 `usage`/`moderation` 的统计审核尾帧，同时继续严格拦截真正的跨模型串台；同步更新 `Responses` 与 Chat 兼容测试。
- **根治 Windows 桌面端生成正文时内存飙升与窗口意外关闭**：
  - 后端 `backend/moyu_trace.py` 将思考流发射间隔设为 `0.25s`、订阅队列上限压至 `32` 并在队列内合并同任务的运行中中间帧，正文生成阶段标记 `thinking_text_unchanged` 不再重复广播最长 24,000 字思考原文；
  - 前端 `frontend/agent-chat.js` 在收到 `thinking_text_unchanged` 时保留本地已有思考内容，活动条采用 `renderActivityStripFromState()` 与 `patchExpandedActivityCardsInPlace()` 原地增量刷新；
  - 前端 `frontend/author-workspace.js` 对流式输出、自动增高、私密 SSE 与本地存盘做节流和容量限制，修复 `authorExecuteEditorialRewrite` 返修任务 ID (`activeRewriteJobId`) 作用域清理问题，确保任务结束或异常时一定从 `authorActivePrivateStreamJobs` 清除；
  - 样式与桌面壳 `frontend/editor-preferences.css`、`frontend/index.html`、`desktop/main.cjs` 增加 `scrollbar-gutter: stable` 防止 Windows 17px 经典滚动条反复出现/消失引发全页重排、禁用高耗常驻脉冲与模糊叠加、静态资源缓存号升至 `?v=20261217-studio-v100`，并在 Electron `moyu://` 协议代理中为 `text/event-stream` 接入 `ReadableStream.cancel()` 与 `AbortController`，断连即刻终止上游拉取。
- **完整纳入 `v0.1.12` 之后的全链路重构与实用体验**：涵盖三刀全链路提示词与大纲/审稿重构（含 `moyu_studio_partner_tools.py`、`moyu_studio_style.py`）、三主题界面全面适配、全部写作项目支持删除，以及空书架时直接在模型连接页配置默认/主笔/大纲/编辑/总编与灵感助手模型并在新书创建时自动继承。
- 严格未修改 22 个核心清单锁定文件的当前字节，保持单人本机技术预览范围不变，`Q1` 续写基准仍为 `7/9 = 77.8%`。

## 2026-12-06 · 墨屿 v0.1.12 桌面安装包发布（紧急稳定性修复）

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.12`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.12 发布说明](releases/v0.1.12.md)，并同步更新 `README.md` 与 `docs/desktop-packaging.md` 的三平台下载入口。
- 修复右侧「AI 助手」灵感搭档流式对话报错 `no such column: reply_text`（将 `backend/moyu_studio_partner.py` 幂等防重查询的错误列名 `reply_text` 修正为实际列名 `reply`），同步修复 `app_story_review` 章节审稿读取查询误写 `status, result_json` 导致无法载入历史审稿的问题（修正为 `payload_json`）。
- 修复 `frontend/author-workspace.js` 分阶段规划空态按钮复用 `data-action="beginPlanning"` 引起的浏览器严格选择器冲突（改为 `data-planning-empty-start`），使云端全量浏览器回归稳定通过。
- 在 `tests/studio_ext_fixtures.py` 永久新增两项防漏门禁：`test_v84_partner_stream_turn_idempotent_replay_and_full_lifecycle`（真 HTTP SSE 对话、重复 `request_id` 幂等回放、真 AI 工具提案、确认写入、定稿与会话删除）及 `test_v84_all_backend_sql_queries_explain_cleanly`（全仓 38 个后端文件 780 条静态 SQL 逐条 `EXPLAIN` 校验零拼写错误）。
- 严格未修改 22 个核心清单锁定文件的当前字节，保持单人本机技术预览范围不变。

## 2026-12-06 · 墨屿 v0.1.11 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.11`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.11 发布说明](releases/v0.1.11.md)，并同步更新 `README.md` 与 `docs/desktop-packaging.md` 的三平台下载入口。
- 本次桌面发布完整纳入 **创作工作台全链路融合升级（`v54–v83`）与上线前五路智能体全维度体检整改**：
  - **主区大纲/角色工作台与统一右侧「AI 助手」**：新增 `backend/moyu_studio_outline.py`、`backend/moyu_studio_partner.py` 与 `backend/moyu_trace.py`；左栏清晰划分为「章节 / 大纲 / 角色 / 综合设定」，单卷章数不受限，角色与综合设定直接在中间主区整页编辑并展示非空优先关联证据；右侧合并原灵感对话与 AI 编辑部为统一「AI 助手」，支持实时思考链、工具调用、逐条改稿提案与无弹窗内嵌式运行实况；记忆中枢星图严格分离人物、物品、事件三张关系网。
  - **后端安全、备份迁移闭环与多书隔离**：补齐灵感搭档对话/提案/偏好与章纲扩展的 ZIP 备份脱敏与跨书恢复重映射、只读副本写保护、`BEGIN IMMEDIATE` 事务锁、幂等防重、跨书阶段编号唯一化、思考链跨分片密钥脱敏与 SSE 心跳保活。
  - **前端防串稿加固与桌面跨平台稳定性**：修复 XSS 悬浮提示转义与发布页外链域名校验、切书/切会话中止在途 SSE 流、划词原位替换版本与原文一致性校验、超长章节非展开式安全合并、待办弹窗与提示词工坊状态防护；加固 Windows UTF-8 编码与 SQLite 只读备份 URI、优雅退出清理与 macOS 提权安全重启回滚。
  - **全站三套主题与九大子页面商业级精修**：消除宣纸主题纯白泄露、优化暗夜对比度与右栏红按钮视觉压迫，全面打磨项目大厅、1280 笔记本视口呼吸感、设定库 2 列宽卡与站内搜索、创作规划字段卡片化、模型设置去重与占位引导、接力工作间头部减负、一致性 4+3 均衡统计与准确计数、提示词工坊次按钮降噪、项目管理 3+2 网格、伏笔冷静归档与备份中心 ZIP/JSON 双卡分流。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`，严格未修改 22 个核心清单锁定文件的当前字节。

## 2026-12-04 · 墨屿 v0.1.10 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.10`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.10 发布说明](releases/v0.1.10.md)，并同步更新 `README.md` 与 `docs/desktop-packaging.md` 的三平台下载入口。
- 本次桌面发布完整纳入 `v52–v53` 全项目 AI 真实调用透明化与全链路深度修复（P0 + P1 + P2）：
  - **去机械前缀、提示词去重与微调防伪装（`v52`）**：彻底移除「严格围绕『...』展开：」「【锁定流派：...】」等硬拼接前缀，消除系统提示词人设重复与未选分身/聊天群范例污染，新增逻辑自洽与原著考据硬规则；重写局部微调提示词将作者本轮意见置顶，并向页面透传真实模型、耗时与思考 Token 观测。
  - **P0 全局模型共享与新书自动继承（`v53`）**：新增 `GET /api/studio/model-connections/shared-summary` 与 `POST /api/studio/model-connections/sync-to-project`，新建作品（手动/立项工坊）自动继承本机已连模型、五角色分工与写作总管配置并签发目标作品独立 `0o600` 私钥文件；项目大厅新增「🌐 同步已连模型到全部作品」，未连模型的立项工坊/滚动章纲/设置页均提供「⚡ 一键复用本机已连模型」。
  - **P0 严禁静默离线伪装 AI 与全接口 `ai_run` 统一入账（`v53`）**：方向/地基/总纲/章纲/微调在连线模式下收到残缺 JSON 直接报错中止，严禁静默返回离线样板标 `source="ai"`；编辑部三审升级流式输出并明示单模型/多模型三审或降级原因；拦截未连模型时的离线多章批量连写与自动返修；全部扩展 AI 接口统一写入 `ai_run` 并新增 `GET /api/studio/ai-activity` 实时调用明细抽屉与配额联动，新建连接默认勾选流式用量统计。
  - **P1 章节记忆沉淀与多章抽卡真走 AI + 协议参数兼容（`v53`）**：章节完成与记忆沉淀默认调用真实在线 AI 并显式暴露降级原因；新增 `POST /api/studio/batch-extract-cards` 支持最多 5 章正文真 AI 结构化提炼人物/地点/物品/势力/规则卡；统一绿色已连状态与规划模型在线判定、滚动章纲打开自动刷新并展示耗时；修复保存角色分工意外重置写作总管配置的问题；跨 `Responses` / `Anthropic` / 思考模型自动清洗不兼容采样参数并尊重用户自定义温度。
  - **P2 自定义默认提示词打通与全书活账本保护（`v53`）**：立项工坊「💾 存为我的默认」持久提示词跨新书与四站/滚动章纲/微调自动生效，修复前缀追加被误判旧模板的问题并将大纲附加指令上限提升至 2,000 字；全书活账本（`story_bible_snapshot`）扩展至续写、润色、大纲、场景与灵感 5 类任务，窄预算启用紧凑保护并在系统指令中明确要求模型严格遵从。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`，严格未修改 22 个核心清单锁定文件的当前字节。

## 2026-12-03 · 墨屿 v0.1.9 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.9`（同步 `backend/moyu_studio_ext.py` 与 `frontend/author-workspace.js` 默认版本回退值），新增 [v0.1.9 发布说明](releases/v0.1.9.md)，并同步更新 `README.md` 与 `docs/desktop-packaging.md` 的三平台下载入口。
- 本次桌面发布完整纳入 `v44–v51` 全部核心创作与体验升级：
  - **男女频物理隔离与 28 大全品类风口排榜（`v44–v46`）**：拆清男频 16 大题材 + 女频 12 大题材，建立「热度分 × 推荐分」综合降序榜单与各分类实时风口刷新；彻底解绑「诸天无限」与主神空间单一套路，新增诸天长生慢穿、影视/历史/武侠无限穿梭等切口与金手指分类百宝箱；每个题材自动定制专属「世界观四柱地基」并写入记忆中枢单书立项宪章，彻底杜绝男频串出女频“心声”等跑偏套路。
  - **五大平台真实读者场景漏斗与四站死锁（`v47–v48`）**：按番茄小说、起点中文网、晋江文学城、七猫免费、飞卢脑洞的真实阅读场景与追读习惯重写总纲、首卷、黄金章纲与滚动章纲提示词，并建立四站防跑偏死锁机制，让 AI 严格沿作者敲定的方向推进；未连接在线模型时在启动立项与滚动章纲处给出醒目效果差异提醒并引导连接在线模型。
  - **全工位轻量原位微调与按手改重修（`v49–v50`）**：为立项工坊全部可写字段及方向区接入「✦ 微调」原位意见微调器与一键「↩ 撤回」按钮，支持「↻ 按改动重修」以作者手改文字和意见为最高依据联动刷新整站内容，并彻底精修微调按钮视觉布局与清除全部重复按钮。
  - **作品大厅 404 自愈与全新库锁竞争修复（`v51`）**：修复清理默认示例项目后重开页面或残留浏览器缓存触发全站 404 死循环的问题，后端无头请求与作品大厅/更新状态接口安全豁免并自动回落至首部真实作品，前端同步自愈失效缓存；同步将扩展只读路径改为纯只读查询，消除全新数据库首次请求提示词预览时的 SQLite 写锁阻塞。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`，严格未修改 22 个核心清单锁定文件的当前字节。

## 2026-12-02 · 墨屿 v0.1.8 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.8`，正式将 GitHub 仓库更名为 `MoyuAINovelCreation` 并同步自动更新与文档地址，新增 [v0.1.8 发布说明](releases/v0.1.8.md)，全面焕新 GitHub 首页 `README.md` 与 4 张新版 2x 高清实拍截图（`readme-memory-hub-graph.png`、`readme-workspace.png`、`readme-prompt-workshop.png`、`readme-book-wizard.png`），并同步更新 `docs/desktop-packaging.md`。
- 本次桌面发布完整纳入 `v0.1.7` 之后的全部旗舰级升级：**🕸 记忆中枢（60fps 物理力导向关系星图、双链 Markdown 笔记、常驻红线、2-Hop 记忆注入、章后一键沉淀与沙盒死人复活预检）**、**🍅 五大网文平台爆款立项工坊**、**⚡ 8 套墨屿原创大师提示词与 12 枚去 AI 味技法积木**、**主写作区宽敞流式成稿体验**、**全站原生品牌统一**，以及 **🔄 桌面端 GitHub 自动检查、SHA-256 安全校验与一键原地替换重启更新系统**（含 macOS iCloud 扩展属性打包防误伤修复）。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`，严格未修改 22 个核心清单锁定文件的当前字节。

## 2026-12-01 · 墨屿 v0.1.7 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.7`，新增 [v0.1.7 发布说明](releases/v0.1.7.md)，并更新 `README.md` 与 `docs/desktop-packaging.md` 的安装入口；同时补齐 `1100×760` 窄窗顶栏自适应与章节树悬浮工具防溢出样式（静态资源版本升至 `v9`）。
- 本次桌面发布完整纳入 `v0.1.6` 之后的全部核心升级：**毒舌主编思考模型快审与截断自动降级兼容**、**纯本机 0 费用全书节奏曲线诊断与人物出场热力矩阵及 5 步原位连写流水线**，以及**三阶段旗舰级全量升级**（一键中文小说排版与禅模式、划词浮动 AI 精修、回收站与废书清理、免门禁快速导出 TXT/DOCX/分章 ZIP、敏感词/听书/起名百宝箱、个人文风样本与 24 条去 AI 味黑名单、双版本 A/B PK、编辑部单轮流式吐字、额度统计与深度思考 `16,000` 一键调优、原生 Anthropic `/v1/messages` 协议、2–5 章受控连写队列、章节批量抽卡、分卷滚动摘要与全书跨章原子替换/角色改名）。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`（未达 80% 线），未修改 22 个核心清单文件的当前字节。

## 2026-11-30 · 三阶段旗舰级全量升级（码字手感、回收站与投稿百宝箱、文风仿写与双版 PK、Anthropic 原生协议与百章长篇工具）

- **后端零表结构扩展与原生 Anthropic 协议兼容**：新增 `backend/moyu_studio_ext.py`（通过根目录 `server.py` 与 `desktop/service_entry.py` 挂载，并纳入 `desktop/backend.spec` 隐藏导入，严格零新增 SQLite 表、零改动 22 个核心锁定文件），提供回收站聚合（`GET /api/studio/recycle-bin`）、章节目录调序（`POST /api/studio/chapters/reorder`）、标准 OOXML Word `.docx` 与分章纯享 TXT 压缩包导出（`POST /api/studio/export/{docx,txt-zip}`）、跨章原子查找替换（`POST /api/studio/replace-across-book`）以及遵循不可变账本契约的已归档废书彻底清理（`DELETE /api/studio/projects/{id}`，配合 `backend/moyu_workspace.py` 过滤 `project.purged` 事件）。同步升级 `backend/moyu_provider.py`、`backend/moyu_settings.py`、`backend/moyu_model_connections.py`、`frontend/model-picker.js` 与 `frontend/agent-settings.js` 支持原生 `anthropic_messages` 协议（含 `/v1/messages` JSON/SSE、`thinking` 块隔离及冻结请求往返一致）并将默认空闲/总超时放宽至 `90s / 300s` 以兼容深度思考模型。
- **第一阶段（码字手感、回收站管书与连载投稿百宝箱）**：在 `frontend/author-workspace.js`、`frontend/editor-preferences.css` 与 `frontend/index.html`（静态版本升至 `v8`）新增 `MoyuStudioTypesetter`（一键中文小说排版段首两格缩进与弯引号规整、回车自动缩进、真全屏专注禅模式 + `Esc` 退出、打字机居中滚动、单章目标字数进度胶囊）、正文划词浮动 AI 菜单 `#studioSelectionMenu`（五感扩写/精简/强冲突/潜台词/去 AI 味/双版 PK/送总管，流式改写后直入红绿 Diff 采纳）、正文目录排序与软删除 + 统一回收站一键恢复章节/设定卡、书架筛选与已归档清理、顶栏与编辑器「快速导出」（免终稿门禁直接导出 `.txt` / `.docx` / 分章 `.zip`，内置后端+纯前端双保险）、「📋 投稿复制」以及「🛠 码字百宝箱」（敏感词预检定位、浏览器 TTS 听书校对、六大题材灵感起名器一键入库设定卡）。
- **第二阶段（文风仿写、去 AI 味、双版 PK、流式吐字与首屏减负）**：新增 `MoyuStudioVoiceProfile`（支持粘贴至多 3,000 字代表作常驻文风样本并自动分析句长/段长/对话率，内置 24 条网文去 AI 味套话黑名单与套话扫描，自动注入执笔作家、大纲推进与划词润色）、`authorOpenABCompareModal` 同段/同章 A/B 双版本抽卡 PK、多智能体编辑部单轮实时流式吐字与长章轮次进度条、`#studioQuotaCard` 额度与 Token 统计 + 深度思考模型 `16,000` 一键调优按钮、总览页统一三步新手引导卡与左侧可折叠导航分组。
- **第三阶段（百章长篇进阶工具）**：新增受控多章连写队列 `MoyuStudioBatchRunner`（2–5 章连续草稿生成、暂停/续跑/重试与逐章红绿采纳）、旧书/章节批量提炼人物/地点/物品设定卡 `MoyuStudioBatchExtract`（支持 0 费用本机极速提炼与 AI 深度提炼）、分卷前情滚动摘要 `MoyuStudioVolumeRecap` 以及全书跨章安全查找替换与人物设定卡联动改名 `MoyuStudioGlobalReplace`。
- **全量自动化与真实浏览器验收**：新增 `tests/studio_ext_fixtures.py`（5/5）并扩展 `tests/studio_diff_fixtures.cjs` 至 42 项单元测试（42/42）；全部协议/模型设置/删章/布局/静态缓存/自动备份/桌面后端/导入归档生命周期回归测试全部通过，隔离环境真实 Chromium 在 `1440×900` 与 `1280×900`（`.topbar` 精确 `64px`、零横向溢出、`0` 控制台报错）及三套主题下完成三阶段全部 18 项端到端实测；22 个核心清单锁定文件零字节变动（`verify_manifest.py` 与 `current_bytes_fixtures.py` 通过）。

## 2026-11-30 · 全书节奏曲线诊断仪、人物出场热力矩阵与编辑部原位连写流水线

- **全书节奏曲线诊断仪（纯本机 0 费用）**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css`（并在 `frontend/index.html` 同步静态资源版本至 `v7`）新增纯本机规则引擎 `MoyuStudioStoryAnalytics` 并在「故事结构」视图嵌入 `#studioStoryAnalytics` 诊断面板；基于章节字数、段数、中英文引号对话占比及动作/冲突词与短句节奏张力，实时绘制全书字数柱状与冲突张力双轨 SVG 图表，自动检出明显过短断档章、连续低张力平淡段、对话占比偏高及纯叙述偏高四类节奏预警，支持一键跳回原章或把改稿建议填入右侧写作总管草稿区（全程纯本机 0 费用诊断，绝不自动发送付费请求）。
- **人物出场热力矩阵与防写忘预警**：自动过滤地点/物品等非人物设定卡，合并主名与别名（支持数组与中英文分隔符字符串）按出场频次降序展示最多 12 位核心角色的 0–4 档热力矩阵，点击格子可直达原章并定位角色；仅按已写章节计算掉线章数（空章不计入掉线），自动召回全书累计出场 ≥2 次且连续 ≥3 个已写章节未露面的核心角色，支持一键生成自然回归切入提示填入写作总管（同样不自动触发付费调用）。
- **多智能体编辑部原位连写流水线**：为 `MoyuStudioMultiAgent` 新增 `computePipelineSteps` 5 步连写进度轨（设定核红线 → 总编出施工图 → 执笔成文/待采纳成稿 → 毒舌审稿 → 归档下一章/本章已归档）及本轮连写章数与累计采纳字数统计，支持本页逐条红绿审阅采纳成稿，并新增「⚡ 归档并留本台连写」按钮实现归档后直接切至下一章原位续写。
- **自动化单元测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 28 项单元测试（新增 Cases 23–28，覆盖章节指标与全书均值、四类节奏预警与均衡样本、人物出场热力矩阵与别名/空章处理、核心掉线人物召回与回归提示、5 步连写进度轨状态流转及全局导出完整性）；严格未触碰 22 个核心清单锁定文件。

## 2026-11-30 · 多智能体毒舌主编思考模型快审与截断自动降级兼容

- **思考模型快审开关与自动降级**：针对 DeepSeek / GLM / Qwen / MiniMax 等强思考模型在 `semantic_review` 全章逐字引证 JSON 审稿中容易因深度思考耗尽 `max_tokens` 或触发响应体上限的问题，在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 为毒舌主编新增 **「⚡ 思考模型快审（防深度思考截断）」** 按作品记忆开关（直走轻量 `check` 扁平数组协议），并在默认严格审稿遇到截断/超限/格式校验失败时**自动无缝降级为轻量快审**，同时按实际审稿模式智能控制「📋 签收审稿意见」与「✦ 送写作总管精修」按钮及归档前检查逻辑。
- **自动化单元测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 22 项单元测试（新增 Cases 21–22，覆盖降级错误分类器、快审/严审指令构建、扁平 `check` 审稿结构格式化、`criticFast` 持久化及双模式模型路由优先级）；严格不触碰 22 个核心清单锁定文件。

## 2026-11-30 · 墨屿 v0.1.6 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.6`，新增 [v0.1.6 发布说明](releases/v0.1.6.md)，并更新 `README.md` 与 `docs/desktop-packaging.md` 的安装入口。
- 本次桌面发布完整纳入 `v0.1.5` 之后的两大核心创作流水线升级：**只填书名 · AI 一键开书向导与正文单按钮全书推进条**，以及**墨屿 · 多智能体写作编辑部（设定管家 / 策划总编 / 执笔作家 / 毒舌主编 4 角色协同接力、4 套流派预设、多模型分工、审稿签收与归档跳下一章闭环）**。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`（未达 80% 线），未修改 22 个核心清单文件的当前字节。

## 2026-11-30 · 多智能体写作编辑部（4 角色协同接力与多模型分工）

- **4 角色协同接力流程与多模型分工**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 新增 `MoyuStudioMultiAgent` 引擎及编辑部协作台，由 4 位分工专家依次接力写章：**设定管家（确定性核查，0 费用自动汇总人物/设定红线、知识边界、未回收伏笔、已确认记忆与高危一致性预警）→ 策划总编（`scene` 任务产出分场施工图并可一键写入本章任务卡）→ 执笔作家（`continue` 任务承接施工图与铁律成文，可选约 3,000 字长章预算并进入逐条采纳审阅）→ 毒舌主编（`semantic_review` / `check` 别名独立审稿并可一键送写作总管精修）**；支持复用既有「按用途选择模型」配置为不同角色绑定专用模型，未配置模型时自动提供离线演练提示，且各角色交接便签均支持人工修改后再传给下一棒。
- **4 套流派预设与角色专属微调**：内置「爽文强节奏编辑部」「悬疑烧脑推理组」「细腻质感文学组」「古风权谋群像组」4 套团队预设，并支持按作品本机持久化保存每位角色的自定义要求与长章开关。
- **双入口无缝协同**：在「写作总管」视图内嵌 `#studioMultiAgentDesk` 多智能体编辑部总控台，同时在正文创作工作台推进条接入「多智能体编辑部」弹窗入口（关闭窗口不丢失正文、光标位置与各角色交接便签）。
- **自动化回归测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 20 项单元测试（新增 Cases 16–20，覆盖 4 角色与 4 套流派预设及配置覆盖回退、多模型分工与别名路由、策划施工图格式化与文本兜底、设定红线与执笔指令字数上限校验、毒舌主编审稿结构化解析与精修提示拼装）；严格不触碰 22 个核心清单锁定文件。

## 2026-11-30 · 只填书名 AI 一条龙开书向导与正文单按钮全书推进条

- **只填书名 · AI 一键开书向导**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 新增 `MoyuStudioBookWizard` 与全流程开书弹窗（入口覆盖创作概览、作品书架与创作规划）：作者只需填书名并点选题材与规模（默认 1 卷 10 章，支持 5/10/20/30 章档位），即可一路点选「生成 3 个故事方向 → 选定方向 → 四阶段大纲确认（总纲/分卷/章节/场景）→ 自动采用并建章 → 自动提炼主角与地点设定卡入库 → 自动清理未改动的默认占位假章与假设定 → 直达第 1 章正文页」；未配置模型时自动提供离线骨架体验与一键前往模型设置提示。
- **正文页全书单按钮推进条**：在创作工作台编辑区顶部新增 `#studioAutopilotBar`，按当前章节状态动态切换唯一高亮主按钮，串起整本小说的无断层闭环：**按大纲写本章（可选约 3,000 字长章多轮续写）→ 审阅并采纳正文 → 确认本章记忆 → 归档并自动跳下一章（空白必填任务卡自动补齐保底不卡死）→ 写完最后一章自动引导终稿体检、导出电子书或续规划下一卷**。每一步仍由作者手动点击触发，不自动消耗模型额度。
- **自动化回归测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 15 项单元测试，覆盖书名多格式方向解析、离线卷章骨架与设定卡自动提取、安全占位检测及全书推进状态机全部 7 个状态；严格不修改 22 个核心清单锁定文件。

## 2026-11-30 · 墨屿 v0.1.5 桌面安装包发布

- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.5`，新增 [v0.1.5 发布说明](releases/v0.1.5.md)，并更新 `README.md` 与 `docs/desktop-packaging.md` 的安装入口。
- 本次桌面发布完整纳入 `v0.1.4` 之后的全部能力升级：本机滚动自动备份与桌面帮助菜单检查更新、三套旗舰主题与逐条红绿改稿审校及 `@` 引用、自定义题材设定卡模板、可拖拽缩放人物关系画布、一致性问题一键送写作总管改稿、每日码字目标与近 12 周写作热力图、伏笔三栏拖拽看板与大纲拖拽排布、以及多题材 AI 快捷指令库。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`（未达 80% 线），未修改 22 个核心清单文件的当前字节。

## 2026-11-30 · 写作热力图、伏笔与大纲拖拽排布及 AI 快捷指令库（第三步升级）

- **每日码字目标与近 12 周写作热力图**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 新增 `MoyuStudioWritingLog` 引擎并升级创作概览（`views.dashboard`），在编辑器每次新增字数时自动按作品累计当日码字量，支持自定义每日目标（内置 1000/2000/3000/5000 字快捷档位）、连续写作天数（连更打卡）、近 7 天字数汇总及 12 周×7 天主题自适应写作热力图，并提供一键回到上次写作章节的快捷入口。
- **伏笔三栏拖拽看板与大纲卷章拖拽排布**：新增 `MoyuStudioReorder` 排布引擎；升级「情节与伏笔」看板支持关键词实时筛选、跨栏拖拽切换阶段（埋下线索 / 推进中 / 已回收）、一键 `← / →` 推进退回、软归档以及「✦ 构思」一键送入写作总管讨论（在线时全部经由后端事务接口持久化）；在「创作规划」中为分卷与章节新增拖拽排序与跨卷拖动能力，继续严格遵守规划锁定与保存校验。
- **多题材 AI 快捷写作指令模板库**：新增 `MoyuStudioPromptPresets` 引擎，内置 4 大分类 12 条长篇网文高频手法指令（慢镜头加压、章尾强钩子、潜台词对峙、五感沉浸扩写、打斗动作细化、伏笔回收构思等）并支持作者按作品收藏/删除个人常用指令；同时接入创作工作台「正文候选」补充要求下方快捷条与右侧写作总管「⚡ 指令」按钮，填入后由作者审阅再决定是否生成，绝不自动消耗模型额度。
- **自动化回归测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 11 项单元测试，覆盖写作目标热力图指标与连更计算、伏笔阶段流转与大纲跨卷移动、快捷指令筛选与自定义增删；严格不修改 22 个核心清单锁定文件。

## 2026-11-30 · 设定卡模板、可拖拽关系画布与一致性一键改稿（第二步升级）

- **一致性问题一键带进写作总管改稿**：在 `frontend/consistency-panel.js`、`frontend/consistency-panel.css` 与 `frontend/agent-chat.js` 升级问题清单卡片操作栏，每条检查结果均提供「✦ 让写作总管帮我改」按钮（含来源章节时额外提供「定位原章并改稿」），自动整理问题级别、分类、描述、引擎建议与带章节名解析的证据定位并填入右侧写作总管草稿区（绝不自动替作者改正文或自动发起付费调用）。
- **自定义题材设定卡模板与结构化字段编辑**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 新增 `MoyuStudioCardTemplates` 引擎，内置 6 套常用网文题材模板（人物·通用卡、玄幻·修士卡、悬疑·嫌疑人、言情·情感卡、地点·场景卡、物品·法宝/线索）并支持按作品创建/删除自定义模板；在设定库新增按类型筛选条、`🧩 卡片模板` 管理弹窗及结构化键值展示卡片；在新建/编辑设定窗口内可直接点选模板填写结构化字段，实时无损同步为 `【字段】值` 文本写入原生描述字段并自动被 AI 上下文读取。
- **可拖拽缩放交互式人物关系画布**：在 `frontend/author-workspace.js` 与 `frontend/editor-preferences.css` 新增 `MoyuStudioGraph` 几何引擎与故事结构画布升级，支持自由拖拽节点卡片（自动按作品与分支保存在本机）、拖拽空白平移画布、按钮与 `⌘/Ctrl+滚轮` 缩放、一键适配/重置环形排布、点击节点高亮关联连线并在底部信息栏快速进入「编辑设定卡 / 关联与原文」以及双击节点直接编辑。
- **自动化回归测试扩展**：扩展 `tests/studio_diff_fixtures.cjs` 至 8 项单元测试，覆盖模板序列化往返与增删改查、关系画布坐标与曲线边界、以及一致性问题改稿提示词拼装与章节映射；严格不修改 22 个核心清单锁定文件。

## 2026-11-30 · Studio 旗舰视觉与核心写作体验升级（方案 1）

- **现代桌面视觉体系与三套主题**：在 `frontend/index.html` 与 `frontend/editor-preferences.css` 上线现代浅白（默认）、暖雅宣纸与护眼暗夜三套完整主题，顶栏新增一键主题切换按钮并自动记忆偏好；左侧导航升级为 17 个统一风格的 Lucide 精细线性 SVG 图标与 4 个空间分组（核心创作 / 世界与记忆 / 质检与工坊 / 资料与系统），严格保持 64px 顶栏高度与 1280×800/1440×900 零溢出。
- **编辑器专业工具栏**：在 `frontend/author-workspace.js` 保留原生正文编辑器与完整撤销链路的基础上，新增文内查找与替换浮条（支持 `⌘/Ctrl+F`、匹配计数、上下定位、单处替换与全部替换）、章节段落速跳抽屉，以及底部段数/预计阅读时长/本次会话净增字数统计。
- **正文内逐条红绿改稿审校**：新增中文句段级 LCS 差分引擎 `MoyuStudioDiff` 并升级改稿对比弹窗，支持对 AI 建议稿逐条勾选「✓ 接受 / ✕ 保留原文」或「全部接受 / 全部保留原文」，实时合成候选预览并通过既有安全事务接口落盘，同时完整保留 `.candidate-columns` 回归结构；新增 `tests/studio_diff_fixtures.cjs`（5 项单元检查）。
- **`@` 快捷上下文引用**：新增 `MoyuStudioMention` 悬浮选择器，接入写作总管输入框（「@ 引用资料」按钮或键入 `@` 触发）与 AI 续写指令框，可按关键词实时筛选人物/设定卡、伏笔（支持对象分组结构）与章节并生成可移除引用胶囊，仅在附加胶囊时把精简资料摘要随消息一并发送给模型。

## 2026-11-30 · 体验速修：排版自适应、手动检查更新与本地自动滚动备份

- 修复 1440/1280 电脑屏下的两处界面拥挤问题：「一致性检查」七类统计卡改为自适应列宽并完整显示「关系/称谓矛盾」不截字；创作工作台微调资料栏宽度、禁止标签竖排与横向滚动，并新增「收起资料栏 / 展开资料栏」快捷切换（默认展开并记住偏好）。
- 新增本地自动滚动备份模块 `backend/moyu_auto_backup.py`（使用 SQLite Online Backup API 与 `PRAGMA quick_check` 校验，按内容 SHA-256 去重，默认每 12 小时且仅在内容变化时在 `auto-backups/` 保留最近 7 份快照，支持 `MOYU_AUTO_BACKUP=0` 关闭），接入 `server.py`、`desktop/service_entry.py` 及桌面打包隐藏导入清单；新增 `tests/auto_backup_fixtures.py` 单元测试。
- 桌面端「帮助」菜单新增「打开自动备份文件夹」与手动触发的只读「检查更新…」（对比 GitHub 最新 Release 版本并严格校验官方下载链接域名，绝不在启动或冒烟测试时自动联网）；`tests/desktop_runtime.test.cjs` 补齐版本号比较与链接白名单校验测试。
- 补齐 `docs/desktop-packaging.md` 中的 `v0.1.4` 正式构建与发布运行编号（`46091266458` / `46091267159` / `46091943597`），并将活文档中残留的旧仓库网址统一更新为 `ai-creation`（不改动 `docs/audits/` 历史只读审计档案）。

## 2026-11-28 · 墨屿 v0.1.4 桌面安装包发布

- 补齐 `desktop/backend.spec` 与 `tests/desktop_backend_fixtures.py` 中 `v0.1.3` 之后新增的前端资源（`consistency-panel.{js,css}`、`prompt-workshop.{js,css}`）与后端模块（`moyu_consistency`、`moyu_continuation`、`moyu_extract`、`moyu_prompt_templates`），确保三平台打包内含一致。
- 将 `package.json` 与 `package-lock.json` 版本号更新为 `0.1.4`，新增 [v0.1.4 发布说明](releases/v0.1.4.md)，并更新 `README.md` 与 `docs/desktop-packaging.md` 的安装入口。
- 本次发布仍保持单人本机技术预览范围（无账号权限、非公网多租户）；`Q1` 3000 字续写基准仍为 `7/9 = 77.8%`（未达 80% 线），未修改 22 个核心清单文件的当前字节。

## 2026-11-05 · 重验 server / consistency / extract 当前字节

- `tests/server_bind_fixtures.py` 4 tests、`tests/ai_contract_fixtures.py` AI contract、`tests/context_http_fixtures.py` `passed=True`（3 个规模档、workflow 3/3）全部通过；`backend/server.py` 8198 行 / `f74c885f…`。
- `tests/consistency_fixtures.py` OK（`dirty=13.0`、`clean=100.0`），`tests/consistency_http_fixtures.py` 6 tests OK；`backend/moyu_consistency.py` 1222 行 / `b855e910…`。
- `tests/extract_fixtures.py` 67 cases OK；`backend/moyu_extract.py` 1041 行 / `6b5d4313…`。离线 fixtures 不代表真实模型抽取质量。
- 记录见 `docs/verification-families-current-2026-11-05.md`；这是当前族新验收，不把旧 `t18`/`t27`/`t54` 等 verdict 平移，也不关闭 B4/Q1 或发布放行。

## 2026-11-01 · 重验预算族，绑定当前 continuation 引擎 hash

- `tests/budgeted_continuation_fixtures.py` 56 cases、`tests/budgeted_continuation_http_fixtures.py` 23 tests、`tests/q1_capable_fixtures.py` 24 checks、`tests/current_bytes_fixtures.py` 5 checks 全部通过；`benchmarks/budgeted/run.py --compare --repeat 2` verdict PASS（20/20，6 类停止原因，pass→fail 回归 0）。
- `benchmarks/budgeted/results/budgeted-v1.1-baseline.json`、`budgeted-v1.2-baseline.json` 与两份预算文档的 `engine_sha256` 从旧 `61d170e5…` 更新为当前 `4486b783…`；确定性 digest 未变，未修改场景结果或判定。
- 记录见 `docs/verification-budget-current-2026-11-01.md`；只覆盖预算族当前字节，不是 Q1 90–100 达成或发布放行，`t79`/`t88`/`t91`/`t96` 状态不变。

## 2026-10-30 · 新增 Q1 capable-provider arm，并绑定当前字节 manifest

- 新增 `benchmarks/budgeted/capable.py`：provider 服从 `max_characters` / `min_characters`、调用方把首轮额度合入开场提示；外部中断 `budget_limited` / `canceled` 记录但不计入 `q1_engine`。不改样本、评分、provider 或默认值。
- 结果：`q1_engine` 3000 字 **8/8=100.0%**，`q1_capable_all` **8/9=88.9%**（未到 90%），全部目标 **18/20=90.0%**；`sc-15` 4400/4000 PASS、`sc-18` 2700/12 轮 PASS，`sc-19`/`sc-20` 外部中断失败。旧 adversarial **7/9=77.8%、`q1_target_met=false` 原样保留**，B4 不关闭。
- 新增 `tests/q1_capable_fixtures.py`（24 项检查）与产物 `benchmarks/budgeted/results/budgeted-capable.{json,md}`；`docs/verification-q1-capable-2026-10-30.md` 记录口径与字节。
- 新增 `docs/current-bytes-manifest-2026-10-30.json`、`scripts/verify_manifest.py`、`tests/current_bytes_fixtures.py`：历史 content-bound verdict 只有在绑定 sha256 与当前 manifest（22 个关键输入）相同时才可复用，否则按历史证据重跑；不重写旧 verdict、不冒充当前通过。
- 新增 `docs/current-bytes-verdict-ledger-2026-10-31.md`：逐族对齐旧 verdict 与 22 个当前输入；本轮检查的所有旧 verdict 均至少有一个绑定文件漂移，因此没有任何旧 pass 被复用；t79/t88/t91/t96 状态不变。
- 这是能力臂与可复算证据，不是发布放行；Q1 旧口径、t79、sc-15 旧失败、版本 0.1.3/不发布均不变。

## 2026-10-30 · 3000 字续写改为 `±10%` 软目标，超冲在界面明确提示

- 作者接受 `±10%` 软目标：目标 3000 字时 `[2700,3300]` 是期望区间，超出不裁剪正文，但必须明确提示。契约与字段见 `docs/product-contract-soft-target-2026-10-30.md`。
- `frontend/app.js` 新增 `continuationWarning(plan)`：超冲显示“超出目标区间：X 字 > 上限 Y 字，正文未裁剪”，未达显示“未达目标区间：X 字 < 下限 Y 字，正文未裁剪”；`#aiStatus` 设置 `data-ai-warning="true"`，`data-ai-progress` 仍只保留轮数/字数/目标/判定。
- `frontend/styles.css` 对 `[data-ai-warning="true"]` 使用琥珀色加粗；`tests/frontend_browser_regressions.cjs` 增加超冲/未达警告断言。
- `benchmarks/real-model/compare_round_target.py` 不再强制 `MOYU_AI_*`：服务端已用应用内模型设置配置成 `mode=provider` 时即可复算；环境变量只作回显，key 不读取、不打印。新增 `benchmarks/real-model/README.md` 与 `tests/real_model_benchmark_fixtures.py`（5 项纯函数检查）。
- 修复 `summary.overshoot` 只认旧 `target_reached` 的口径：现在同时统计 `target_reached` 与 `overshoot` 中未带内通过的尝试，避免真实超冲在汇总里消失。
- 这是产品契约与复算工具，不是 Q1 验收：Q1 仍 `7/9=77.8%<80%`、`q1_target_met=false`；`round_target_ratio` 默认仍为 `None`，`0.9` 仍被 HTTP 400 拒绝。

## 2026-10-28 · 真实模型 3000 字续写探针：`1.0`/`2.0` 均 2/3，无 3/3 稳定口径

- 本机生产 HTTP 探针（复制应用库到临时库、重建临时凭据引用）：`zzniu` / `deepseek-v4.1-flash`，目标 3000、目标区间 `[2700,3300]`；三臂（默认 / `1.35` / `1.0`）各跑 1 次，`1.0` 另重复 3 次。
- 默认 `round_target_ratio=None`：3635 字 / `overshoot` / `within_tolerance=false` / 3 轮；`1.35`：3571 字 / `overshoot` / `false` / 2 轮；`1.0`：3176 字 / `target_reached` / `true` / 2 轮。
- `1.0` 重复 3 次：2856 / 3134 / 3714 字，`target_reached` / `target_reached` / `overshoot`，`within_tolerance` = `true` / `true` / `false`；**2/3 = 66.7% 带内**。
- `0.9` 三次均被 HTTP 400 拒绝：`每轮额度系数必须在 1 到 10 之间。`；`1.0` 是下限，没有 `0.9` job 或字数结果。
- `2.0` 三次：2721 / 907（job `failed`，提供方中途报错，`usage=null`）/ 2778 字；两次成功 job 均 `target_reached`、`within_tolerance=true`。**按全部尝试 2/3 成功且带内**，不能只报成功 job 的 2/2。
- `1.0` 组三个 job 均 `success`、`completion_state=complete`、`output_validation.protocol_complete=true`、`semantic_verified=false`；`2.0` 的第 2 次明确 `failed`。两者都不构成语义/文风/事实质量通过。默认值未改，既有行为与预算用例不变。
- 这是小样本探针，不是 Q1 fake-provider 的 7/9=77.8%<80%，不关闭 B4、不发布；`1.0` 与 `2.0` 都没有 3/3 稳定口径，不能写成稳定默认。详见 `docs/verification-real-continuation-2026-10-28.md` 与 `docs/release-readiness-2026-10-25.md` §5.3.1。

## 2026-10-27 · 真实模型复跑：链路可用，确定性未通过

- 在应用数据库 `default-project` 写入 `zzniu` / `deepseek-v4.1-flash` 连接；`moyu_settings.probe_settings()` 返回 `success=true`、`returned_model=deepseek-v4.1-flash`、`finish_reason=stop`、`configuration_stale=false`。key 只存在 `~/.moyu/credentials`（0700），不打印、不提交。
- 生产 CLI `benchmarks/real_corpus/extract.py --mode openai --limit 5 --repeat 2`：5 章 / 33 120 字 / 43 条断言 / 4 条 rejected（1 `empty_value`、3 `quote_mismatch`）/ 0 `provider_error`；默认每章 audit 3 条，43 条中 10 条逐字证据可见；`determinism.identical=false`，digest 前缀 `9c09f616…`。引擎 1041 行 / `6b5d4313…`，产物 291 行 / `ddc05a21…`。
- 边界：真实请求链路已证明，但非确定性、未做语义/召回审计；2026-10-25 旧轮 23 条 / 11 条可见仍是历史证据，两轮不可合并。Q1 仍为 7/9=77.8%、`q1_target_met=false`；不关闭 B4、不发布。详见 `docs/verification-real-model-2026-10-27.md`。

## 2026-10-26 · 修复 sc-15 超冲停止原因：新增 `overshoot`

- `backend/moyu_continuation.py` 新增第 6 个停止原因 `OVERSHOOT`：seed 与循环两处均在累计字数超过目标上限时返回 `overshoot`，不再报 `target_reached`；正文仍不裁剪，`within_tolerance=false` 不变。
- `tests/budgeted_continuation_fixtures.py` 56 个用例、HTTP 续写 23 个用例通过；预算基准 20/20、6 类停止原因全部出现，`sc-15` 记录为 `overshoot`。
- `docs/release-readiness-2026-10-25.md` §4.2/§6.2/§7 已记录修复与未闭合边界；预算 fake-provider 的 3000 字结果为 7/9=77.8%（v1.0 为 6/9=66.7%），`q1_target_met=false`，未达 80%。这不是对真实模型的续写质量验收。

## 2026-10-26 · 发布决定：保持 0.1.3，不打 v0.1.4-rc.1 tag

决策时 HEAD `bc4709e` 的 CI（run `40278484458`）已 success。因 B3 独立复核缺位（t89 为 captain 接管、独立性降级）与 B4 Q1 3000 字 **7/9 = 77.8% < 80%** 未解，本轮**不 bump、不打 tag、不发布**；发布边界与未来措辞见 `docs/release-readiness-2026-10-25.md` §6、§7。未改产品代码。

## 2026-10-25 · 审计复核修复：F1–F6 文档与证据补齐

复核结论为 `needs_revision`（`docs/audit-review-team-2026-10-25.md`），本轮只做文档与 `--help` 修复，**未改任何产品逻辑、未跑真实模型**。

- **F1 真实模型拒绝率与可用性进文档**：`docs/real-corpus-extract-2026-10-24.md` 新增 §6.5——5 章轮拒绝 **5/28 = 17.9%**、2 章轮拒绝 **14/31 = 45.2%**，两个分母不同源、**不可合并**；单章均值 **34.4 s（5 章，`per_chapter_ms.mean=34437.66`）/ 51.3 s（2 章，`51337.99`）**；360 章单线程 **≈3.4 h 仅为按 34.4 s/章外推的粗估、非实测**。同项状态写入 `docs/audit-response-2026-10-25.md` §7 第 7 条，并注明仍受 `repeat=1` 限制。
- **F2 `sc-15` 超冲缺陷归属澄清（不声明已修）**：`docs/consistency-budget-v1.2-2026-10-23.md` 新增 §6.1.1，`docs/audit-response-2026-10-25.md` §7 新增第 8 条。写清 `characters=4661` / `target=4000` / `range=3600–4400` / `stop_reason=target_reached` / `target_reached=true` / `within_tolerance=false` / `overshoot=261` 是**三个不同口径**：`target_reached` 只判下限（`backend/moyu_continuation.py:872`、循环侧 `:794-796` = `if` → `stop_reason=TARGET_REACHED` → `break`），`within_tolerance` 才判带宽（`:873`），故 `target_reached` 不等于带内达标。该「溢出不可回收」显式失败语义**由 continuation-80 / 引擎 owner 承接**，本轮不覆盖；`sc-15` 仍计入 4000 子集（4/6=66.7%），Q1 仍 7/9=77.8%。
- **F3 §6.4 标题数修正**：`四档` → `五档`，并注明表内后 3 行是同一条真实模型链路分 3 次运行拆出，不是三套能力。
- **F4 `--audit-limit` 负数语义写入 `--help`**：明确负数按 `max(0, N)` 处理、等同 `0` 即导出全部证据、不报错；`docs/real-corpus-extract-2026-10-24.md` §7 同步实测矩阵（缺省 `(5,3)(4,3)`、`0` 与 `-5` 均 `(5,5)(4,4)`、`1.5` → `exit 2`）。
- **F5 时间口径修正**：`docs/audit-response-2026-10-25.md` §2.1 第三行 `16:04` → **`16:50:48`（mtime）**，并把另两行补齐为 `16:56:21` / `16:52:53`，表头标注「文件 mtime，非 `generated_at`」。
- **F6 `generated_at` 证据链修正**：原引用的 `/private/tmp/audit-full-test.json`（mtime `17:46:44`，早于提交 `17:52:38`，`generated_at` 仍为旧硬编码）不再充当修复证据；新增 §5.1 说明该错位，并改用修复后重跑的 `/private/tmp/audit-full-test-postfix.json`（`generated_at=2026-10-25T18:27:09+08:00`，与 mtime 逐秒吻合，9/9 可见）。

## 2026-10-25 · 安全加固：HTTP 非回环绑定需显式 opt-in

- `backend/server.py` 新增 `resolve_host()`：默认只允许 `127.0.0.1`、`localhost`、`::1`；设置 `MOYU_HOST=0.0.0.0` 等非回环地址时必须同时显式设置 `MOYU_ALLOW_REMOTE=1`，否则启动即拒绝，避免无认证本地 API 被误暴露到局域网。
- `tests/server_bind_fixtures.py` 4 条回归覆盖默认、空值、拒绝、显式放行；报告与残余风险见 `docs/security-audit-current-2026-10-25.md`。显式远程仍无认证，公网/多人部署不放行。

## 2026-10-25 · 审计修复：真实模型证据、Q1 口径与 F1 边界

- `benchmarks/real_corpus/extract.py` 新增 `--audit-limit`（默认每章 3 条，`0`=全部）和 `audit_total` 字段；`generated_at` 从硬编码旧日期改为运行时刻，避免 JSON 时间戳误导。实测 `--mode dry-run --limit 2 --audit-limit 0` 的 `audit` 条数与 `totals.assertions` 一致（9/9）。
- 授权服务真实复跑已进入模型：5 章 33 120 字、23 条断言、5 条 `empty_value`、0 条 `provider_error`（172.19s，`/private/tmp/moyu-real-current-5.json`）；2 章 12 463 字、17 条断言、14 条拒绝（6 `empty_value`、8 `quote_mismatch`），0 条 `provider_error`。两次都是 `repeat=1`，且 5 章 JSON 只有 11 条逐字证据可见，不能写成真实模型质量通过。
- Q1 口径保持 **7/9 = 77.8%，`q1_target_met=false`**；3000 字 9 场景不含 `sc-20`，`sc-15` 是 4000 字场景。另列明确标注的诊断指标 7/8=87.5%（剔除 `sc-19` 外部预算中断），不替代 Q1；4000 字仍为 4/6=66.7%。
- F1 边界写死：抽取器只验逐字证据，不验 subject/value 语义；真实样本 `封肃 → real_name=封` 可通过，只有补上竞争值后才由一致性引擎报 high 冲突。11 条可见真实断言在每章单 revision 下为 100 A、0 findings，但不能外推为 23 条全量或生产零误报。详见 `docs/audit-response-2026-10-25.md`。

## 2026-10-25 · 检索相关性下限：min_relevance + 词面覆盖率（默认 0，opt-in）

### 改了什么

- `search_materials()` 增加 `min_relevance`（非负 BM25 下限，默认 `0.0`）和 `min_term_coverage`（0–1，默认 `0.0`），并接受 `coverage_query`：在排序后、取 `limit` 前同时过滤；每条结果写入 `term_coverage`，返回体写入 `filtered_count`（只计被阈值/覆盖率拒绝的候选，不含权限排除）。
- `assemble_context()` 同样暴露 `min_relevance` / `min_term_coverage`，把阈值传给历史检索，不改变预算或其他检索策略。
- `assemble_context()` 用 `instruction` 作为覆盖率聚焦文本（为空才退到章节元数据；两者都为空才退回完整 query，这是唯一会包含当前正文末尾 700 字的退化路径）。
- HTTP `retrieval_profile` 与工作台上下文设置均暴露该字段；越界返回 400，旧客户端不传字段仍保持旧行为。
- 真实基准新增 `--coverage-thresholds` 和 `term_coverage_sweep`。

### 实测

- 三本公版长篇各 120 回，共 360 回 / 2,343,664 字；每书 5/6/7 条 24 字逐字针，R@1 全 1.0。
- 一致性注入补跑（2026-10-25）：三书 360 回 / 2,344,024 字；按事实池容量分配 3/48/49，注入 100 / 检出 100（recall 全 1.0）；干净库 main/book2/book3 均 100.0/A、0 findings。命令与明细见 `docs/real-corpus-acceptance-2026-10-24.md` §9。
- absent 句在阈值 0.0 时三书均返回 20 条；0.1 时全部降为 0，平均返回条数分别为 16.6 / 16.1667 / 12.7143；0.25 时降至 6.0 / 2.1667 / 1.7143；0.5 与 0.75 只剩 1.0 条/查询。
- **关键反例**：把同一条 24 字针包进约 100 字续写指令后，红楼梦第 16/31/46 回相关章节的覆盖率只有 0.345455 / 0.287129 / 0.314286；若默认 0.5，会把这些真实证据全部过滤。因此默认仍为 0.0，0.5 只适合短精确查询，不能读成“语义相关性”。
- 回归：`tests/context_pipeline_fixtures.py` 18 个测试通过；`tests/ai_contract_fixtures.py` 通过（0.5 回显、1.5 返回 400）；`tests/context_http_fixtures.py` 通过；`tests/context_scope_intersection_fixtures.py` 通过；`tests/reference_passages_http_fixtures.py` 36 个测试通过；`tests/real_corpus_fixtures.py` 通过；`node --check` 通过。
- 浏览器：`tests/reference_passages_browser_regressions.cjs` 16/16 通过（含 `min_term_coverage` 0.05 步进保存、0.5 回显、1.5 提示）；26 个 CJS 全量 25/26，唯一失败是 `desktop_smoke.cjs` 的 `clipboard-write-from-user-gesture` 在无 GUI 会话中无法取得原生窗口焦点（`TIMEOUT_NATIVE_WINDOW_FOCUS`），其余 25 个 rc=0；不是页面断言失败，但真实桌面焦点仍需在有窗口的会话复验。

### 边界（别读成“语义召回已解决”）

- `term_coverage` 是词面覆盖率，不是语义相似度；同义改写、指代、跨章节因果仍不覆盖。
- 只有一条 absent 句/书，没有人工标注的“应返回空”查询集；0.1/0.25 是实验值，不是产品定值。
- 24 字逐字针的 R@1=1.0 只是词面下限；长指令探针只有 3 条，0.25 的普遍安全性未证。
- 一致性“30 万字 × 3 部”已在 2026-10-25 补跑规则抽取链路：360 回 / 2,344,024 字，注入 100 条检出 100 条、基线 0 误报（见 `docs/real-corpus-acceptance-2026-10-24.md` §9）。但抽取器不是 AI，真实模型链路仍未验证；Q1 的 3000 字 77.8%（7/9）<80% 仍未达成。
- **3000 字目标复验（未改口径）**：`q1_target_met=false`，3000 子集 7/9；失败场景不是调参能修——sc-18 的 FakeProvider 每轮固定输出 46 字、12 轮上限仍只有约 360 字（<2700），sc-19 在第 3 轮前被外部预算耗尽，二者都不能在不改评分/样本/外部中断语义的前提下通过。详见 `docs/consistency-budget-v1.2-2026-10-23.md` §6 与 `benchmarks/budgeted/run.py:244-245`。
- 浏览器自动化已跑：参考片段 16/16；26 个 CJS 中 25 个通过，`desktop_smoke.cjs` 只差原生窗口焦点一项（无 GUI 会话限制），其余页面/导出/桌面用例通过。该失败不能算产品通过，也不能算代码断言失败。
- 细节与复算命令见 [`docs/retrieval-relevance-threshold-2026-10-25.md`](retrieval-relevance-threshold-2026-10-25.md)。

## 2026-10-24 · 收口：同值去重 + 离线抽取器（仍未达成项照旧）

> 历史口径：本节记录 2026-10-24 当时状态；30 万字 × 3 部已在 2026-10-25 补跑规则抽取链路 100/100，见顶部与 `docs/real-corpus-acceptance-2026-10-24.md` §9；AI 抽取链路仍未验证。

本轮交付两件事：同槽位同值事实不再两两配对、真实稿件的离线抽取器与证据闸门。**两项都不改变 Q1 的未达成记录**——预算续写的 3000 字章一次通过率仍是 77.8%（7/9），未达 ≥80%；「30 万字 × 3 部真实作品」一致性验收仍未执行（见「2026-10-23 · Q1 阶段交付（含未达成项）」）。

### 去重：同值副本不再配对，异值最坏仍是 C(n,2)

- **改了什么**：`_detect_fact()` 先用 `_canonical(取值)` 把同槽位事实分桶，只在跨桶之间枚举配对，canonical 文本相同的副本不再进入 `_classify_object_conflict()`。
- **配对次数实测**（来源：`docs/verification-dedup-final-2026-10-24.md` §三，探针在执行期替换 `_classify_object_conflict()` 直接计数，非静态估算）：同值 10 / 20 / 40 条 → **0 次配对**、0 findings、100.0/A（旧实现 C(n,2) 分别为 45 / 190 / 780）；互不相同 10 / 20 / 40 条 → 45 / 190 / 780 次、全部 high，n 翻倍 ×4.22 / ×4.11，**最坏仍是 O(n²)，不能宣称所有输入近似线性**；两桶 20/20 → 400、三桶 20/15/5 → 475，等于跨桶大小之积（20×15 + 20×5 + 15×5）。
- **判定语义没变**（同报告 §四）：同槽位两个不同取值仍 1 条 high/92.0/B；`located_in` 冲突、名字漂移仍各 1 条 high；`1` 与 `1.0` 因 `_canonical`（文本键）与 `_same_value()`（语义等价）层次不同，落在不同桶、多比较 1 次但 0 findings（不误报）；dict 键序不同同桶；`True` 与 `1` 仍判 high。
- **边界**：`_canonical()` 的输出是分桶键与展示文本，不是「是否矛盾」的依据（t56 只在 docstring 写清这件事，可执行逻辑零变更）；重复密集场景 7.31 s → 0.186 s 是该输入形态的实测结果，不可外推到取值互不相同的库。

### 抽取器：离线规则模式 + 只保证「可逐字定位」的证据闸门

- **交付**：`backend/moyu_extract.py`（抽取与校验）、`benchmarks/real_corpus/extract.py`（CLI）、`tests/extract_fixtures.py`、说明文档 `docs/real-corpus-extract-2026-10-24.md`；接口是 `python -m benchmarks.real_corpus.extract --mode rule|openai`，输出严格 JSON 与 `sha256:` digest。
- **证据闸门**（`verify_evidence()`）：`char_start >= 0`、`char_end > char_start`、`char_end - char_start == len(evidence_quote)`、`text[char_start:char_end] == evidence_quote`，多一个字、少一个字、整体偏移一个字都拒（`bad_range` / `quote_mismatch`）；字符下标是 Python code point，与生产端口径一致。
- **严格 JSON 与非法数值**：`validate_assertion()` 用 `math.isfinite()` 拦 `NaN` / `Infinity` / `-Infinity`（原因码 `non_finite`，Python 直传与 JSON 字面量两条路径都拦），`strict_json()`（`digest()` 与去重键同走）用 `allow_nan=False`，不再产出「Python 读得回、浏览器 `JSON.parse` 读不了」的字面量。
- **确定性**：`--limit 20` 两次 digest 均为 `241b76bb…`、`identical=True`（20 章 / 124,534 字 / 10 条断言 / 0 rejected）；`--limit 400` 全语料 360 章 / 2,353,378 字 / 360 条断言，digest `d4b2d0b5…`（来源：`docs/real-corpus-extract-2026-10-24.md` §5 / §6）。
- **真实模型传输**：默认走 curl 子进程（请求头经 `--config -` 从 stdin 进、请求体走临时文件、`--max-time` 为超时 + 15 秒余量）；`curl_available()` 为假才回落 urllib；超时 `DEFAULT_TIMEOUT = 180.0`，可用 `MOYU_EXTRACT_TIMEOUT` 覆盖；非 2xx 一律 `provider_error`（实测 403 与 error code 1010 可见），全程不重试，密钥只进 stdin。
- **落盘脱敏**：要写进报告/异常文本的内容走 `_mask_credentials()`，按**形状**识别而不是按已知 key——Authorization 整段、Digest 参数值、裸 scheme 令牌（`Bearer`/`Token`/`Digest`）、`api_key=`/`token:` 一类键值对、`sk-`/`ghp_`/`AKIA`/`ASIA` 等前缀、≥32 位高熵串，一律换成 `***`；HTTP 状态码、`error code 1010`、`bad_gateway` 这类短标识保留，别把诊断信息一起抹了。
- **回归**：`tests/extract_fixtures.py` 67 个用例（`grep -c '^def test_'` 实测；`tests/*_fixtures.py` 共 94 个文件），含 urllib 403 → curl 200 优先级、curl 失败与超时、失败只发生 1 次（不重试）、密钥不泄露、非有限数值拒绝。

### 未达成与已知局限（别读成「做完了」）

- **真实模型外部复验未完成**：本机无 `MOYU_EXTRACT_*` 凭据，`--mode openai` 缺变量时 `exit 2`（那是「没跑」不是「通过」）；captain 另用已授权服务跑了当前生产 CLI 2 章，**进程 `rc=0` 但两章业务结果均为 `provider_error`**，失败发生在网络层、请求没有进入模型：captain 那次复跑当时，无凭据直连、代理、HTTP/1.1 与 IPv4 四条路径均报 `Could not resolve host`（**当时的观察，不代表此后仍不可达**），即那一轮 DNS / endpoint 未建立真实请求，需要可解析且可达的 base URL 才能复跑；同一轮诊断里另观察到 `192.168.8.50` TCP 连接被拒、`CONNECT 200` 之后的 `SSL_ERROR_SYSCALL`、DoH 返回 `Status=3`（NXDOMAIN），同为**先前观察记录**。**本次未进入模型质量判定，不能据此评价模型**。两种情形都读作**未复验**，不得写成「真实模型已通过」。已覆盖的只有协议、解析、降级、传输与确定性，**真实召回率与语义幻觉率未验收**；默认可用的规则模式是 dry-run 级（只覆盖六类开场套式，心理、因果、关系类事实抽不到）。
- **证据闸门不验语义**：`subject` 指的是不是引文里那个人、`value` / `attribute` 与引文语义是否相符，闸门一律放行（不做实体链接、指代消解、别名合并）；`tests/extract_fixtures.py::test_quote_gate_does_not_verify_semantics` 用「引文对、主语错」的样本把这个缺口钉成可执行断言。语义正确性靠服务端断言复用比较与 `backend/moyu_consistency.py` 的一致性检查兜底。
- **残余边界（均 low，不阻塞）**：已关闭——t63 复审的 F1（curl 失败详情先截断再脱敏）由 t64 关闭；t74 复审的「全角分隔符 / 裸 `Basic` 未被识别」与「为脱敏把诊断信息一并吞掉」由 t75/t76 关闭（改为按形状识别 + 保留状态码与错误码）。仍按边界记录——t76 两条 low：中文 token 值会被过度抹除（属诊断信息损失，不是漏抹）、URL / 百分号编码里的凭据形态未覆盖；t60 两条 low：`tests/extract_fixtures.py` 里 `digest(x) == digest(x)` 是自比、对确定性零约束，`strict_json()` 的 `default=str` 会把不可序列化对象静默字符串化（当前 schema 不可达）；Windows 与外部网关行为未复验。
- **仍未达成的 Q1 项**：预算续写 3000 字子集 77.8%（7/9），未达 ≥80%（差距原因见 `docs/consistency-budget-v1.2-2026-10-23.md` §6 的指标口径缺陷）；「30 万字 × 3 部真实作品」的规则抽取链路已在 2026-10-25 补跑（100/100），但 AI 抽取链路仍未验证，不能算正式 Q1 通过。

## 2026-10-23 · Q1 阶段交付（含未达成项）

Q1 阶段交付记录；每条的细节见对应专项文档。

**状态**：五项交付已落库，但有两项未达成，别把本节读成「Q1 全做完了」——①预算续写的 3000 字章一次通过率 77.8%（7/9），未达 ≥80%（差距原因见本节第 5 条与[预算续写引擎 v1.2 复测](consistency-budget-v1.2-2026-10-23.md) §6）；②一致性引擎的「30 万字 × 3 部真实作品」验收尚未执行，现有数字来自单部合成库自测（局限见[一致性引擎 v1 · LongFormBench 基线](consistency-baseline-2026-10-23.md)）。

- **一致性引擎 v1**：新增只读检测模块 `backend/moyu_consistency.py`（七类检测器，0–100 分与 A/B/C/D 等级），入口是 `GET /api/consistency`、`python -m backend.moyu_consistency` CLI 与工作台「一致性检查」面板。
- **LongFormBench**：新增 `benchmarks/longform/run.py` 合成基准与基线报告，40 章、105,182 汉字、35 条注入矛盾，召回 100.0%（35/35），干净库 0 条 finding、脏库 0 分 D（来源：`docs/consistency-baseline-2026-10-23.md` 的「汉字数」「注入矛盾数」「召回率」「干净基线」「脏库」字段）。
- **提示词工坊**：`backend/moyu_prompt_templates.py` 随库种入 22 个内置模板，覆盖 `server.AI_TASK_IDS` 的 10 个 AI 任务；内置本体只读（`update_template()` / `delete_template()` 对 `is_builtin` 抛 `PromptTemplateConflict`），作者克隆成自定义模板后可改正文、版本号自增，也可用 `reset_template()` 恢复出厂正文。
- **生成门禁**：`export_finalization_issues()` 末尾追加一致性门禁，`fact` / `knowledge` / `evidence` 三类的 `blocker` 与 `high` 阻断 EPUB / Markdown 导出，作者以不少于 8 个字符的 `X-Moyu-Export-Override` 理由放行。
- **预算续写引擎 v1.2 + 生产接线**：`backend/moyu_continuation.py` 升到 v1.2，新增两项默认开启的生成前干预——`overshoot_guard` 把「本轮最多还能写多少」(`max_characters`) 与超额提示注入下一轮上下文，`stall_strategy` 让每次停滞重试换一种展开方式并给出「本次至少写 N 字」；两项只影响提示，不裁剪正文，超冲仍如实记 `within_tolerance=false`。基准复测：全部 20 场景一次通过率 70.0% → 80.0%（14/20 → 16/20），**3000 字子集 66.7% → 77.8%（6/9 → 7/9），Q1 的 ≥80% 尚未达成**；平均轮数 3.20 → 3.85，`body_invariance` 20/20、`candidate_only` 20/20，引擎 digest `sha256:9a6a72f079fe2b9c49a7619dd09cbec6bd77863c6773b94b6827dfc84e6b98ac`（来源：`benchmarks/budgeted/results/budgeted-v1.2-baseline.json` 的 `summary` 与 `engine` 字段，该文件同时记 `q1_target_met: false`）。`POST /api/ai/queue` 接受可选对象 `budgeted_continuation`（`target_characters` / `max_rounds` / `min_round_gain` / `max_stall_retries` / `hard_max_rounds`，默认值与取值范围以 `moyu_continuation.DEFAULT_*` 与 `*_LIMITS` 为准），仅 `continue` 任务可用；第 1 轮沿用冻结请求，第 2 轮起清 `_frozen_request` 并注入已写与还差的进度键，合并正文只在 `finish_ai_job()` 落一次 chunk，逐轮进度记 `ai_run.round` 事件。额度按 run 预留 1 次而真实调用 N 次，轮数与派发次数写进 `consent_json.budgeted_continuation_report` 供核对；复测报告见[预算续写引擎 v1.2 复测](consistency-budget-v1.2-2026-10-23.md)，其中 §6 说明「≥80%」这个指标缺少模型服从度假设、属口径缺陷；接线说明见[多轮字数预算续写的生产链路](continuation-production.md)。

## 2026-10-24 · 一致性引擎 F1 修复（无槽位 `has_attribute` 假阳，双侧）

- **写入端**：`assertion_predicate()` 新增前置判断——模型显式请求 `has_attribute` 但 `assertion_attribute()` 为空时，不再按白名单空放行，回落成 `has_story_fact` 并把原值作为被拒谓词回传；`ensure_memory_assertion()` 据此记 `memory.assertion_predicate_fallback` 事件，`reason` 写作「谓词缺少 attribute 槽位，已回落到结构化默认值」，与「谓词不在白名单内」分开，避免审计把缺槽位误读成模型乱写。
- **引擎端**：`_classify_object_conflict()` 在「两侧都没有 `attribute` 槽位」时按谓词是否带槽位语义分流——`_has_slot_semantics()` 依据 `_SLOT_SEMANTIC_PREDICATES`（目前只有 `has_attribute` 与 `has_story_fact`）判定，命中则跳过配对（只保留名字漂移判断），兜住库里已有的历史行；`located_in` / `age` / `owns_item` 这类不带槽位语义的单值谓词仍按「两个取值即冲突」判 high，未被这次放宽误伤。
- **判据**：事实冲突的判定依据是「数据形状 + 谓词是否带槽位语义」，不是「谓词名 → 严重度」的硬编码表；新增带槽位谓词必须同时同步 `ASSERTION_PREDICATES` 与 `_SLOT_SEMANTIC_PREDICATES`。
- **量化**：同一角色两条互不矛盾的无槽位事实（`{"name":"林昭","note":"左臂有疤"}` 与 `…"note":"惯用右手"`，均 `predicate=has_attribute`）——修复前 1 条 high（score = 100 − 8 = 92.0，等级被 high 封顶为 B）；修复后 0 条 / 100.0 分 / A 级（来源：`SEVERITY_WEIGHTS` 的 `high: 8.0`、`_GRADE_THRESHOLDS`（90/75/60）与 `analyze()` 的等级封顶规则；修复后数值为本机实测，修复前数值为旧逻辑下的算式值 + `tests/consistency_fixtures.py` 的 t42 回归断言 `score == 92.0` / `grade == "B"`）。
- **回归**：`tests/consistency_fixtures.py` 的 t42 用例同时覆盖两件相反的事——三条无槽位 `has_attribute` 事实不产生 finding，而同一项目里一对 `located_in` 冲突仍恰好 1 条 high。

## 2026-10-24 · 真实公版长篇端到端基线（234 万字）

补上「真实稿件端到端链路」的可复算证据，同时**暴露出一个检索缺陷**。本节只报告实测数字，不含任何模型调用（本机无 provider 凭据）。

- **语料与规模**：红楼梦、三国演义、水浒传（公版）共 **360 回 / 2,343,664 字**，导入 **0.128 s**，段落块 10,881 个，库 15,814,656 字节。复算命令见[真实公版长篇端到端基线](real-corpus-baseline-2026-10-24.md)。
- **导入保真度 0 失配**：每回从 `document_revision.canonical_text` 回读比 sha256，360/360 一致。这一步专门用来抓「按 UTF-8 字节切中文」这类不报错的截断。
- **检索只测到下限**：以「全库唯一」的 24 字窗口为针，R@1/R@5/R@20 均为 1.0，延迟 p50 68.68–353.35 ms。**这不是语义召回**——针是逐字存在的窗口，BM25 理应命中，同义改写与跨章因果未测。
- **缺陷：检索没有相关性下限**（`backend/moyu_context.py` 的 `assemble_context()` 消费 `results` 时无阈值，`relevance` 只写入证据记录）。原书不存在的句子在三本书上各返回满额 20 条。该现象依赖语料与查询共享字面，用字不相交的小语料返回 0 条；修复需要先有标注集来定阈值，本轮**未改代码**。
- **一致性引擎只测到耗时**：0.002–0.003 s、100 分 A、0 条 finding——因为库里只有正文、没有一条 `assertion`，是**空库基线**，不得引用为真实水平。
- **回归**：新增 `tests/real_corpus_fixtures.py`（三章合成稿，含脂批、导航行、含「批」的正常叙事句与回目笔误），把 `prepare.py` 的归一化规则与 `run.py` 的端到端契约钉进 CI；`tests/consistency_fixtures.py` 与 `tests/consistency_http_fixtures.py` 仍分别 OK（13.0/100.0）与 6 tests OK。
- **仍未达成**：「30 万字 × 3 部真实作品的一致性验收」依旧未完成——本轮只打通了正文侧，缺「AI 抽取真实稿件 → 采纳 → 引擎」这一段（无模型凭据）。原 Q1 未达成记录不变。

## 2026-10-24 · 一致性引擎 fact 判定改为按属性槽位比较

本轮只改 `fact` 一类的判定口径：从「同一实体、同一谓词就两两比较」改成「同一实体、同一谓词、同一属性槽位才比较」。写入端与引擎端各改一半，缺一半都不成立。

- **写入端：谓词不再一律压成 `has_story_fact`。** `ensure_memory_assertion()` 现在按 `assertion_predicate()` 取谓词，白名单是 `ASSERTION_PREDICATES = {"has_story_fact", "has_attribute"}`：记忆带属性槽位时写 `has_attribute`，否则写 `has_story_fact`。`assertion_object()` 保留原有的 `name` / `type` / `note` 三个键（读取端按旧形状取字段），只在有属性时追加 `attribute` 与 `value`；`value` 原样保留结构，不字符串化。白名单外的谓词不会落库为原值，而是回落到上面两种之一，并在 `ensure_memory_assertion()` 里记一条 `memory.assertion_predicate_fallback` 事件（`ASSERTION_PREDICATE_FALLBACK_EVENT`，带 `requested` / `used` / `reason`）。
- **引擎端：分组键加槽位，删除 `note` 比较。** `_detect_fact()` 的分组键是 `(subject_entity_id, predicate, attribute)`；`attribute` 由 `_attribute_slot()` 从 `object.attribute` 取出去空白后的字符串，非字符串或缺失记为 `""`（「未分类」是真实槽位，坏 JSON 也落这里）。`_classify_object_conflict()` 按固定顺序判定：①两侧 `_same_value` 相同 → 跳过（在 `_detect_fact()` 里）；②任一侧不是 JSON 对象 → high `<predicate> 存在两个不同取值`；③`if left_attribute or right_attribute:` 但槽位不同（含「有槽位 vs 未分类」）→ 跳过；④同槽位任一侧有 `value` 且两侧取值不同 → high `属性「<attribute>」存在两个不同取值`；⑤同槽位取值相同或双方都未记录 `value` → 继续；⑥无槽位且谓词不是 `has_story_fact` → high `<predicate> 存在冲突取值`；⑦两侧 `name` 都非空且不同 → high `同一实体被记成两个名字`。判定依据是**数据形状**（`object` 里有没有 `attribute`）而不是谓词名，所以 `has_attribute`、`has_story_fact` 与将来新增的带槽位谓词走同一套；`note` 不再参与任何 fact 判定。
- **量化：N² 假阳被拆掉。** 同一角色的 10 条互不矛盾事实（无槽位）旧行为是组内两两配对 45 条 low、扣 45 分、score 55.0 → D（历史实测；`tests/consistency_fixtures.py` 的 t24 回归注释同样记录 45 条 low / 扣 45 分；扣分与等级按 `SEVERITY_WEIGHTS` 的 `low=1.0` 与 `_GRADE_THRESHOLDS` 的 90/75/60 可对账——**旧判定代码已删除，今天无法用命令复跑**）；新行为是 0 条 finding、score 100.0 → A（`tests/consistency_fixtures.py` 的 t24 回归直接断言 `analyze()`）。同一实体 5 个不同属性槽位：0 条 / 100.0 / A（同文件 t25 回归断言）。同槽位不同取值：恰好 1 条 high / 92.0 / B（同文件断言；92.0 本应 A，B 来自 `analyze()` 末尾的严重度封顶 `elif counts["high"]: grade = "B" if grade == "A" else grade`）。这条假阳不拆，Q1 的「30 万字 × 3 部真实作品」验收会被自己人堵死：真实稿件里同一角色挂十几条互不相干事实是常态，两两配对会把干净稿打成 D 级。
- **边界：这是「一条误报路径」的修复，不是误报清零。** ①白名单只有 2 个谓词，**任何**白名单外谓词（模型自起的关系/位置类谓词也一样）都会回落，并在 `event_log` 里堆 `memory.assertion_predicate_fallback`，真实稿件跑批要盯这张表的增速；②`attribute` 缺失记为 `""`，未分类断言与任何带槽位断言都不比较——这是设计上的漏报面；③任一侧不是 JSON 对象时槽位判定不参与，直接按 `<predicate> 存在两个不同取值` 报 high；④**只修了 `fact` 类的一条误报路径**，`timeline` / `knowledge` / `attribute` / `relation` / `foreshadow` / `evidence` 六类检测器的误报源都还没处理，不能把本节读成「一致性问题已经解决」。

## 2026-10-23 · 一致性引擎 v1

- 新增只读一致性引擎 `backend/moyu_consistency.py`：七类检测覆盖事实矛盾、时间线矛盾、知识越界、属性漂移、关系/称谓矛盾、伏笔断线与来源失效，输出 0–100 分与 A/B/C/D 等级，等级受最严重问题封顶。
- 新增只读接口 `GET /api/consistency`（支持 `?min_severity=`）与命令行 `python -m backend.moyu_consistency`；工作台左侧新增「一致性检查」面板，展示分数、等级、分类统计与可定位的问题清单。
- 导出 EPUB / Markdown 时，事实、知识、来源三类中的阻断与高危问题进入发表门禁；作者可用不少于 8 个字符的覆盖理由放行。
- 新增 LongFormBench 合成基准：`.venv/bin/python benchmarks/longform/run.py --chapters 40 --seed 20261023` 生成 40 章、105,182 汉字、35 条注入矛盾、七类全覆盖的数据集；召回 100%（35/35），干净基线 0 误报，单次全量分析中位 6.72 ms（5 次重复的中位数，见[一致性引擎 v1 · LongFormBench 基线](consistency-baseline-2026-10-23.md)的「分析耗时（中位数 / 5 次）」字段）。
- 许可证统一为 MIT：修正 `package.json` 中与 `LICENSE` 冲突的 `UNLICENSED` / `private: true`，README 增加许可证说明；新增 `CONTRIBUTING.md` 与[一致性引擎说明](consistency-engine.md)。
- **局限**：上述基准使用合成数据，生成器与引擎同源，注入是规则级矛盾、不测正文抽取器；v1 只把事实、知识、来源三类中的阻断与高危纳入发表门禁，其余类别因误报率未达标不进门禁。本记录不代表文学质量达标，也不代表一致性问题已经解决。

## 2026-10-22 · 维护

- GitHub Actions 产品检查作业超时从 35 分钟调整为 45 分钟：此前一次运行在 35 分钟上限被取消（第 18 步在 31 分钟才开始，重跑 32 分钟通过），属于执行环境变慢，不是测试失败。

## 2026-10-21 · v0.1.3 写作总管任务恢复

- 汇总 `v0.1.2` 之后的模型清单恢复、聊天回复兼容、灵感确认保存、任务步骤和成果预览，以及历史规划保护，详见[本版说明](releases/v0.1.3.md)。
- 请求没有送达本机服务时，作者可核对原任务并手动重试原步骤；刷新、轮询和切换聊天不会自动再次发送。
- 重试前核对作品、分支、任务、检查点和规划候选。来源过期、候选变化、历史只读或离开原聊天时停止；并发恢复只提交一次。
- 修复缺失的历史规划被重复读取或切页后误切到最新规划的问题，保留原选择并要求作者明确操作。
- 本轮工程验证使用隔离作品和本机模拟服务；不代表文学质量达到第一梯队。详细范围见[任务中断恢复验收](audits/agent-task-recovery-20261021.md)。
- 0.1.3 已[正式发布](https://github.com/z19910928-afk/MoyuAINovelCreation/releases/tag/v0.1.3)，三平台原生构建与验收全部通过：Mac Apple 芯片、Mac Intel 的包内后台 19/19、真实窗口 10/10、安装后运行 10/10；Windows 为后台 18 通过（1 项 POSIX 专属检查跳过）、窗口 10/10、安装后运行 10/10。本机 Mac Apple 芯片包的构建命令与下载摘要见[本机安装包验收](audits/desktop-v013-local-20261021.md)。

## 2026-10-21 · 任务中断后的手动恢复

- 修复启动、规划确认或完整采用请求未送达时，任务一直停在“操作结果待核对”的问题；新增“核对并重试原步骤”，仅作者手动点击才恢复，刷新、轮询和切聊天不会自动重发。
- 恢复前重新核对作品、分支、任务、原检查点与规划候选；候选变化、来源过期、历史只读或切换聊天时停止恢复。并发同检查点请求只派发一次，完整采用不新增模型调用。
- 修复显式缺失的规划记录在重复读取、切页返回后仍可能退回最新规划的问题；保留原选中，只有作者明确选择才打开当前最新规划。
- 本机使用隔离作品和免费模拟模型验证；旧版本缺少原候选校验的未知记录仍只供核对与回看。源码和桌面开发版验证不代表已更新安装包或文学质量达标，详见[任务中断恢复验收](audits/agent-task-recovery-20261021.md)。

## 2026-10-21 · 写作总管任务卡与历史规划保护

- 写作总管任务卡显示后端真实步骤和正文采纳节点，提供大纲、场景与正文候选的安全折叠预览；聊天重绘和“阶段候选→完整规划”切换后保留作者展开状态与预览滚动位置，卡内衔接启动、阶段确认、完整采用、正文采纳、章后资料确认和精确审稿定位。
- 修复历史只读或缺失规划记录时可能打开另一份规划的问题：聊天结果入口与写作工作台入口都停止跳转并在卡片内说明原因，规划历史不再静默回退到最新规划；不伪造、不补猜原规划内容。
- 本机工程复核：19/19、55/55、23/23、31/31，写作 Agent 24 项通过、1 项按条件跳过；常驻聊天浏览器回归 30/30、写作流程浏览器回归 10/10、写作工作台浏览器回归 19/19，页面错误 0，付费调用 0。使用隔离临时数据库与免费本机模拟模型，不评价文学质量或“第一梯队”。
- 补充回归覆盖规划确认/采用回应丢失后不重复写入、操作前候选变化时放弃确认、场景候选显示所属卷章标题、预览展开/滚动状态跨阶段保持；GitHub Actions 作业超时从 25 分钟调整为 35 分钟（此前一次运行在 25 分钟上限被取消，不是测试失败）。
- 已发布的 Mac、Windows 安装包未包含本轮更新；验收范围与本机证据见[写作总管任务步骤与成果预览复核](audits/agent-chat-task-cards-20261021.md)。

## 2026-10-18 · 项目首页目录整理

- 将页面文件归入 `frontend/`，本机服务与写作模块归入 `backend/`，桌面打包配置归入 `desktop/`，GitHub仓库根目录从58项减少到15项。
- 保留根目录 `server.py` 启动入口、原有页面地址和本机数据位置，同步测试、构建与开发文档中的文件路径。
- 桌面服务入口使用 `desktop/service_entry.py`，避免打包时与 `backend/` 包重名。
- 此次整理不改变已发布的 v0.1.2 安装包；验证范围与结果见[目录整理验收记录](audits/repository-layout-20261018.md)。

## 2026-10-14 · 中断片段回看与冻结字数契约

- 修复失败、取消和中断任务刷新后无法回看已保存片段的问题，任务中心提供只读入口；缺少最终结果时只回读已有分片账本。
- 只读片段不能采纳、整理或再次停止；执行或费用未知不显示重试入口，保留作品、分支和章节身份检查。
- 模型设置与助手状态读完后才显示新表单，等待期间切页或切作品会重新核对身份，防止新模型表单与旧助手状态混用。
- 文学评测两臂统一使用冻结的输出字数契约，私有契约字段不进入故事素材，原上下文和历史请求保持不变；95项离线测试通过。
- 上海时间21:30:46至21:34:21的[完整复验](audits/2026-10-13/evidence/compatibility-python311-node24-interrupted-fragment-contract-final.json)57项和79个电脑浏览器场景通过，70份源码前后相同，20份结果及截图归档；本轮中间失败原件保留。验证使用隔离数据与免费本机模拟模型。
- [v25真实单候选诊断](audits/2026-10-14/literary-pilot-v25-single-candidate/diagnosis.md)完整返回898字，超600至850字硬门，新增1次请求和1592 tokens，没有基线、评审或文学通过结论。累计56/60次共享预留、105621个已知tokens、8条缺完整用量，金额未知；不擅自扩大预算。

## 2026-10-14 · 原候选整理与失败诊断

- 未采纳的续写或润色原候选可确认整理，保留父候选全文并产生独立子候选；沿用冻结模型、参数、输出预算、字数和原稿范围，父子用量分别记录。
- 每个父候选只建立一个子候选，重复请求返回已有任务；只有作者明确比较并采纳才写正文，过期原稿、已采纳或手改父候选拒绝整理。
- 提交失联先只读核对已有任务，执行或费用未知不重发、不自动采纳。备份恢复与作品副本保留历史候选及关联，只供阅读，不能继续采纳、整理、重试或自动收费。
- 公开整理关联只提供 `operation`、`parent_run_id`、`root_run_id`、`parent_characters`，不公开候选全文、整理备注或 `request_id`。
- [真实整理诊断](audits/2026-10-13/literary-revision-v1/diagnosis.md)基线与墨屿均只返回“铁”1字，整理输出合格0/2；两次均为 `glm-5.1`、`stop`、完整协议，未修复第十二轮942/868字失败首稿，未新增独立故事或发送盲评。新增4740和4747、合计9487 tokens，当前累计33条请求预留、59129个可信完整tokens与已知下界，仍有10条缺完整用量，实际金额未知。
- 上海时间02:03:08至02:06:19的[候选整理完整复验](audits/2026-10-13/evidence/compatibility-python311-node24-candidate-revision-final.json)51个执行项、36份Python测试和55个电脑浏览器场景通过；66份源码前后指纹相同，13份附件指纹核验。候选整理19项、正文HTTP15项、20轮连续写作和五章10次专用候选检查均实际执行，提供方为免费本机模拟。
- 文学质量、事实安全、作者效率与第一梯队均未证明。[中间工程失败](audits/2026-10-13/evidence/compatibility-python311-node24-candidate-revision-release.json)因源码变化与浏览器启动失败保留原件，随后独立完整复验通过；提交 `89ab69d` 已上传并通过[GitHub Actions 运行38447803077](audits/2026-10-13/evidence/github-actions-candidate-revision-ci-fix-success.json)。工程检查成功不改变真实文学失败结论。
- 回复模式诊断先执行一次同条件不分段请求，仍得到“铁”1字并观察到非空 `reasoning_content`；按停止条件未发送第二次流式请求。累计更新为34条预留、63876个可信完整tokens，10条缺完整用量，费用未知。[诊断记录](audits/2026-10-13/literary-transport-v1/report.md)不代表文学达标或第一梯队。
- 修正 `ai_contract_fixtures.py` 的服务健康等待：远程运行器现在最多等待10秒，并在服务提前退出时保留启动日志。修复后的[工程快照](audits/2026-10-13/evidence/compatibility-python311-node24-candidate-revision-ci-fix.json)51项、36份Python测试和55个电脑浏览器场景通过；这只修复检查启动竞态，不改变文学失败结论。
- 新增“协议完整但正文只有1字”的正文 HTTP 回归，确认候选仍可回看但页面与后端均阻止采纳，原稿和候选历史保持不变；该场景与真实“铁”1字诊断分开记录。

## 2026-10-14 · 电脑端交付复验与评测范围收口

- 撤销与重做只处理本页改稿，保留另一窗口的新文字；历史按作品、分支和章节隔离。输入法组合输入及冲突时拒绝不安全操作，并保留可重试记录。
- 同起点插入与删除、替换在两个方向均保留冲突双方，由作者选择后保存，避免静默丢字。
- 修正每日额度读取；流式回归直接验证首片已经到达后模型才继续结束，不以机器速度判断通过。
- 文学工具只把双方候选合格、两个不同实际评审模型的双顺序均完成的故事计入对应对照。每个对照仍需30个独立故事；计划数量、任务或题材被篡改的记录不能充数。
- 上海时间00:11:10至00:13:55的[电脑端复验](audits/2026-10-13/evidence/compatibility-python311-node24-desktop-release-final.json)50个执行项、35份Python测试和49个真实浏览器场景全部通过；64份源码前后相同，包含连续20轮写作和五章10次专用候选检查。附件使用真实路径，旧报告与截图保留。
- [第十二轮文学诊断](audits/2026-10-13/literary-pilot-v12/report.md)首对942/868字均超600至850字门，输出合格0/6、有效评审0/12，停止扩题和盲评。仅墨屿系统收束一句变化，不能由单对差异宣称文学改善。含独立诊断累计31条请求预留、49642个可信完整tokens，10条缺完整用量，实际金额未知。
- 工程修复提交 `eaca3586ddd2d8210f1ed62b1d1e22cd2c383886` 已上传分支 `codex/full-function-audit`；GitHub增强自动检查运行 `38434003558` 于上海时间00:52:11至00:56:02真实成功，语法、全部Python契约测试、固定评测、编辑器12项和浏览器37/规划5/五章7场景通过，见[远程记录](audits/2026-10-13/evidence/github-actions-desktop-release-success.json)。
- 本机服务和真实编辑页面已启动验证，电脑入口为 `http://127.0.0.1:4173`；作品保存于忽略上传的 `moyu.sqlite3`，连接凭据保存在本机私有文件。本轮限电脑端，尚未合并 `main`；公网部署、七竞品同条件文学对照、第一梯队结论仍未完成。

## 2026-10-13 · 保存保护、长篇资料与产品修复

- 保存采用原稿与版本检查，迟到回应和并行改稿会保留本页文字；冲突可比较、整理后保存。
- AI 候选绑定作品、章节、原稿版本和选中文字，单次采纳有记录；字数不合要求、明显思考标记和不完整回复会阻止直接采纳。
- 增加多作品、卷章场景蓝图、普通正文的章后记忆、带原句的审稿处理、正文导入、参考阅读、完整备份及独立恢复副本。
- 模型设置按作品保存，密钥存于本机私有文件；任务统一排队和预留每日次数，费用未知的旧请求不会自动再次发送。
- 长篇材料按章节时点、人物知情和有效原句选取；改稿使旧摘要、来源与审稿过期。
- 文学试评保存固定材料、请求、完整候选、失败和费用未知记录。已有工程回归与真实模型诊断分别归档；当前仍未证明文学质量达到第一梯队，远程检查与正式部署另行验收。
- 自动检查使用 Python 3.11 / Node 24，加入编辑器合并和真实浏览器回归。运行版本与验证范围见[审查证据](audits/2026-10-13/evidence/README.md)。

## 2026-10-11 · 任务卡、来源证据与独立审查

- 为章节增加目标、视角、场景计划、伏笔动作、回顾、下一章简报和 hook，写作流程从任务卡开始，并在完成前执行可重复的质量审查。
- 将记忆候选接到章节来源 span 与正典 assertion：保存原文引句、范围和哈希，正文修订后旧来源会标记为 stale。
- 增加有界上下文预览和 AI 运行记录，报告估算 token、检索章节、来源 ID、提示/上下文哈希与延迟；不把有限召回描述成百万上下文。
- 记录 NovelForge、MuMuAINovel、arboris-novel、Ai-Novel、91Writing 和 webnovel-writer 的 clean-room 借鉴边界、许可证注意事项、AI 写作失效模式和剩余 P2/P3 缺口，详见 [`docs/third-party-audit.md`](third-party-audit.md)。

## 2026-10-11 · 全书完成与终稿闭环

- 增加持久化的 `book_status`，支持“标记全书完稿”和“恢复写作”。
- 完稿后首页显示终稿检查入口，并阻止误新建章节或继续归档。
- 修正 Windows 保留设备名作为导出文件名时的处理。

## 2026-10-10 · AI 创作助手预览版

- 新增 `/api/ai/status` 和 `/api/ai`，支持 OpenAI 兼容接口以及完全离线的写作卡。
- 新增续写、场景卡、大纲、发散、润色、总结和连续性检查任务。
- 编辑器加入候选式 AI 面板：结果先预览、可编辑，续写/润色只有明确采纳才进入正文。
- 增加首次创作向导、首页下一步行动和“完成本章，写下一章”推进动作，打通从一句话故事设定到连续章节的基本闭环。
- AI 上下文只发送当前章节工作集、相邻章节片段、设定卡和已确认记忆；未确认候选不会进入“确认记忆”集合。
- 远程 provider 仅接受 HTTPS（本机模型可用回环 HTTP），API key 只从环境变量读取并阻断重定向转发。
- 增加 MIT 许可证、安全边界说明和 `.gitignore`。

这仍是单人本地预览版，不包含公网认证、向量检索、百万 token 上下文、多人协作或自动改正典。
