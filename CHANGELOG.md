## 1.4.0（正式发行，2027-01-02）

> **1.4.0 已正式发布到 npm（`latest` 通道，2027-01-02）**。这是一次面向 DSH 0.3 / 0.4 的新能力版本：新增「留页」近期对话保护与「回忆自评」，延续 1.3.1 的数据兼容与工具数量（core 14 / full 35），不改变旧数据的读取方式。

### 留页（PageKeeper）：近期对话不再被吞

- **专属压缩引擎名**：工作台标题、按钮、状态、费用说明和引擎日志使用「留页 / 留页压缩引擎」，不再用泛称 owner 和宿主官方压缩混淆；协议 ID `memory-tracks-owner` 保持不变。
- **最近 6 轮原样留着**：新增 `ownerKeepTurns`（插件默认 `6`，`0` 关闭）。普通压力压缩从倒数第 N 轮真人对话之前切，最近 N 轮及其回答、工具调用和结果留在模型上下文；同一轮连续发送的几条消息合并为一轮，`cli` / `ui` / 旧日志缺 `source` 的真人消息也能识别。`ownerRetainRatio` 继续作为额外 token 尾部下限。直接调用 `installOwnerEngine` 不传 `keepTurns` 时为 0，旧底层调用语义不变。
- **紧急有界降级，不锁死也不误报**：真实上下文溢出、手动压缩、切小模型窗口或接近窗口 90% 硬上限时，按 `N → N/2 → … → 1 → 0` 逐级减少本轮保留；每次降级写 warn，并在结果、统计和工作台记录请求轮数、实际生效轮数及累计降级次数。普通压力下若较早内容已压完而剩余受近期保护，保留成功结果，不误记失败、不烧熔断。选区统一覆盖 pressure / overflow / cut 预检 / 手动路径，绝不把 checkpoint 自己再摘要；边界同时满足 answered-history 与工具配对，不会从一轮连续消息中间切开。
- **较早对话仍在原文库**：真人发言与助手可见正文继续逐字追加到本地 `raw/`，可用 `mem_search` / `mem_recall` / `mem_read` 取回；压缩只替换模型视图，不改原文、不删旧话。

### 回忆自评：模型自己判断哪条真用上

- **回执号直达**：`mem_recall` 返回 `receiptId`，并在文本末尾提醒模型回答后自行复盘；`mem_recall_used` 新增可选 `receipt_id`，带回执（或宿主会话匹配到同一 `sid` 的最近回执）时，以净增量状态机同时写 `facts-usage.json` 与回执票（`voteSource=self, voteVia=tool`）。重复自报幂等；显式不带回执的旧调用仍是原计数语义，旧人工票与老回执兼容。
- **人工按钮降为纠正**：工作台「最近回忆记录」显示「模型自评：用上了 / 没用」，统计区分自评票与人工纠正票。人工改票或撤回到中性会留下持久人工锁（`hd`），自动补判与晚到的模型自报都不能覆盖；人工仍可随时纠正或撤回自己的票。
- **可选自动兜底 `recallSelfJudge`**：默认关闭、`full` 显式开启、`core` 强制关闭。开启后，若某个最终自然语言回复时本轮回执仍有未自报的公开事实，插件用当前会话模型路由补判 `ok/miss`（`purpose=memory-recall-selfjudge`，最多 900 输出 token，默认 30 秒可调超时）；**可能产生额外调用与费用**。同一轮按 `sid + turn` 隔离，旧轮回执绝不被新回答打分；整轮最多自动补判 8 张，超出标 `skipped`，下一轮不追判旧批次。
- **隐私与失败边界**：只发送回执里的公开事实短正文、脱敏查询摘要、这一次最终可见回复；不发私密/隔离事实、工具原始输出、中间步骤或其他轮回答，不带外部 Key。查询、事实正文、最终回复只做明显密钥样式遮盖与截断，**不是自然语言敏感内容分类器**，仍可能含敏感正文；介意再次发送给同一模型路由就不要开启。评审要求纯 JSON（允许单层代码围栏），每个输入 id 必须恰有一个 boolean `used` 与短理由；夹带自然语言、顶层未知键、重复对象键、重复/漏判、非布尔均整份拒收，不写猜测票。回执或 `facts-usage.json` 任一写入失败整份标 `judge=error`，不写假票、不谎报 `done`；失败只记诊断，不影响聊天。带 `receipt_id` 的私密/隔离/已失效事实自报幂等跳过，不落入旧计数器双计。
- **已知边界**：1.4.0 以前产生的旧回执没有会话/轮次信息，保持中性不追判；自动兜底在未开启或 `core` 时零额外模型调用；显式自报在任何档位可用。自动评审走当前会话模型，不另 configured Key、不访问其他厂商接口。

### 发行验证与兼容

- **官方回归**：Node.js 24 下 `recall-selfjudge` 57、`recall-receipts` 136、`selftest` 76、`recall-ui` 55、`workbench` 132 通过；七套 owner 宿主回归在 DSH 0.3.0-rc.4 为 448/448，在 DSH 0.4.0-rc.1 为 452/452（含 0.4 额外用例）。
- **独立验收**：另起干净临时目录与独立环境交叉验收，使用独立反例与两套 DSH 宿主模块实跑；发现的问题均在正式发布前修复并加入回归，包括跨轮误判、落盘失败假成功、人工投票覆盖、私密事实重复计数、旧宿主连续消息边界、整轮补判配额、公开事实脱敏与严格 JSON 解析。
- **兼容性**：数据文件只增加可选字段（内部 `sid/turn`、票来源 `vs/vb`、人工锁 `hd`、`judge` 诊断），旧行/旧回执直接读取；`mem_recall` 返回对象仅新增可选 `receiptId`，其余格式不变；工具集与权限模型不变。
- **未包含**：本次发布不包含任何机器专用计划任务、看门狗或桌面桌宠设置；它们属于使用实例的本机运维，不分发到 npm。

## 1.3.1（正式发行，2026-12-31）

> **1.3.1 已正式发布到 npm（`latest` 通道，2026-12-31）**。它是 1.3.1-rc.1 的转正版：代码与 rc.1 相同（数据格式与 1.2.0 相同，工具集 full 35 / core 14 不变），补上 DSH 0.4.1-alpha.1 / 0.4.0-rc.2 的实测核对记录、放宽版本门回归覆盖，并在发行时同步 npm 已发布版本清单与发行状态文档。

### DSH 0.4.1-alpha.1 / 0.4.0-rc.2 核对

- **无新增破坏性变更，1.3.1-rc.1 的适配直接适用**：对照 DSH `0.4.1-alpha.1`（2026-12-29 发布，alpha 通道）与 `0.4.0-rc.2`（latest/next，2026-12-29 发布）的升级指南与真实包源码，`@deepseek-ai/dsh-compaction` / `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-session` 接口与 rc.1 一致；本插件未使用 0.4.1 调整的 `ctx.agentPresets.recompose`、`writeText`/`writeBytes`、`deepseekAccount`、`ctx.bail`/`ctx.serial` 返回 `false` 语义或 `ctx.use()` 替换的 `ctx.plugin()`；`agent/pre-step`、`agent/request-finish`、`agent/created`、`agent/status`、`session/event` 监听签名不变。
- **真实 0.4.1-alpha.1 宿主模块回归**：设 `DSH_HOST_NODE_MODULES` 指向 `@deepseek-ai/dsh@0.4.1-alpha.1` 的 node_modules，六套 owner 回归共 412/412 通过（owner 198、owner-request-finish 39、owner-rc1-selection 14、owner-cross-instance 37、owner-dispose 26、owner-ga 98）。
- **真实 0.4.1-alpha.1 启动实测**：以临时 `DSH_HOME` 初始化 web profile 并把本地插件作为 bundle 装入，`dsh --profile web`（0.4.1-alpha.1）正常启动；工作台 `/api/wb/compression` 返回 `status: active`、`mounted: true`、`host.version: "0.4.1-alpha.1"`、`host.compatible: true`、`missing: []`，`ctx.compaction` 座位由 memory-tracks owner 占用。
- **版本门回归**：`usesRequestFinish()` 断言补上 `0.4.0-rc.2`、`0.4.1-alpha.1`、`0.4.1`，确认 0.4.1 系列同样走 `agent/request-finish` 新事件。
- **兼容声明不变**：`engines.dsh` 与 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-compaction` peer 仍是 `>=0.2.2-rc.2 <0.5.0-0`（DSH 以 `includePrerelease` 匹配，覆盖 0.4.0-rc.2 与 0.4.1-alpha.1）。

## 1.3.1-rc.1（预发布，2026-12-28）

> **1.3.1-rc.1 已发布到 npm（`next` 预发布通道）与 GitHub Releases（Pre-release，2026-12-28）**。npm 的 `latest` 仍指向正式版 **1.3.0**；安装此候选请用 `npm install dsh-memory-tracks@1.3.1-rc.1` 或 `@next`。它是针对 DeepSeek Harness **0.4.0-rc.1** 的兼容性修复预发布，数据格式、工具集（full 35 / core 14）不变。

### DSH 0.4.0-rc.1 适配

- **请求失败恢复迁移到 `agent/request-finish`**：rc.1 已移除 `agent/request-error`。owner 的自动压缩按宿主版本选线：0.4+ 只挂新事件，从 `reason.kind`（`error` / `aborted`）与 `reason.failure.code` 判断 `CONTEXT_WINDOW_EXCEEDED`；0.3 及更早宿主保留旧事件，旧版不丢恢复能力。只有失败且未取消的尝试才重试，成功/普通限流错误只调用一次 `next()`。
- **补齐 rc.1 的 `max-tokens` 输出上限截断恢复**：`reason.kind === 'max-tokens'` 且带 `reason.maxTokens` 时，如有可压缩区间返回 `{ kind: 'retry', beforeResend }`；真正压缩发生在 `beforeResend`，失败不抛、不留半截 surface，没有可压缩区间不空重发，同一 agent 的重试受 `maxOverflowRetries` 上限约束。
- **移植 rc.1 的 `answered-history` / `keepUnread` 区间选择**：初始 system 仍永久保护，但已有回答的首条 user 可以压入 checkpoint。压力触发与手动 `/compact` 用 `keepUnread=true`，保留末尾未读的 assistant（含工具调用）和 tool/result；溢出与 `max-tokens` cut 用 `keepUnread=false`，允许把未读尾部一并压入，避免旧的「保护首条 user / 保留尾部」算法在 `[S,U1,A1(call),T1]` 这类尾部返回空区间。`compactRegion` 在 0.4+ 也按同一规则只拒绝初始 system。
- **摘要输出上限按 rc.1 运行期预扣**：`LlmRuntime` 会按输入占用窗口下调 `maxTokens`；摘要先按同一保守公式估算可请求上限。截断时若 `finish.maxTokens` 明确小于本次请求，说明运行期已经压低 cap，不再把请求翻倍，而是改走更小分段的滚动摘要；成功事件记录最终一次请求的 cap。现代压力判断也不再因默认输出上限大于窗口而提前放弃（消息预算只用于显式保留原始尾部的换算，负数按 0）。
- **对齐 rc.1 压力触发口径与默认保留量**：0.4+ 的阈值改为 `floor(min(contextWindow × thresholdRatio, contextWindow − headroomTokens))`，不再扣请求输出预留。rc.1 默认 `retainTail=false`，本插件在 0.4+ 未显式配置 `ownerRetainRatio` 时压力压缩也使用 `retainTokens=0`，只保留 `keepUnread` 要求留下的未读步骤；显式配置 `ownerRetainRatio` 仍按 `contextWindow − reservedCompletionTokens` 的消息预算保留整节点。0.3 继续旧默认 0.16 与旧公式。真实宿主探针暴露过问题：最初把旧默认 0.16 带进 rc.1 后，每次压完仍保留过大的尾部，三次「已提交替换但重测仍超阈值」被记为连续失败并熔断；按 rc.1 默认改为 0 后才闭环。
- **低阈值配置不再被旧默认值误拒（独立审阅修复）**：OpenCode 免费模型只读审阅最终 diff 时抓到，0.4+ 省略 `ownerRetainRatio` 虽按 0 保留，探针与安装校验却仍拿旧默认 0.16 比较，导致 `ownerThresholdRatio ≤ 0.16` 时 `invalid_config`、owner 不安装。现在入口把 `retainExplicit` 传到探针/引擎，两者统一按有效保留量校验；省略 retention 时 `0.05 / 0.1 / 0.16` 均可安装，显式 `retainRatio=0.16` 配 `threshold=0.1` 仍在占座前拒绝，0.3 旧策略仍要求 `0.16 < threshold`。新增探针/安装/真实 `apply` 回归共 10 项。
- **中断的助手消息不冒充完整结论**：rc.1 取消生成时会把已产出的片段标成 `assistant/message` + `interrupted:true`，正文在 `message.content`。原文轨继续保留这段真实片段并标 `interrupted:true`，但不再用它覆盖「上一条助手结论」或写进压缩快照；正常完整的助手消息行为不变。
- **回归**：新增 `tests/owner-request-finish.test.mjs`（真实 rc.1 模块下 39/39，覆盖新事件、cut 回调、压力边界、rc1 默认保留量/显式保留、低阈值探针/安装校验、输出上限预扣与 lowered 降级）和 `tests/owner-rc1-selection.test.mjs`（14/14，覆盖 answered-history、keepUnread、真实区间替换、`compactRegion` 首条 user 放行与 system 拒绝）。既有 `owner.test.mjs` 中锁定旧选择策略的回归在 0.4 模块下显式跑旧分支（198/198）；真实 rc.1 模块上 `owner-ga` 98/98（含低阈值真实入口 3 项）、`owner-dispose` 26/26、`owner-cross-instance` 37/37，六套合计 412/412。现装 0.3.0-rc.4 模块上六套合计 409/409，旧宿主全套 `selftest` 76/76；快照/注入/召回回执在 rc.1 为 46/112/136 全过。`1.3.0` 原先只有兼容声明上界放宽，不能证明新事件恢复链真的工作；本候选以真实派发、实际替换、压后测量与重启回放为准。完整矩阵与冷装探针结果在各次最终打包后复验并记入证据目录。

### Linux 可移植性（Debian 13 / Node 24.24.0 实测）

- **发布校验不再写死 Windows 解包器**：`scripts/verify-published-release.mjs` 在 Windows 仍默认用 `C:/Windows/System32/tar.exe`，其它平台用 PATH 上的 `tar`；CLI smoke 的假宿主现在会执行插件注册的 `effect` / `dispose` 清理回调，避免临时数据目录的可选本地服务让冒烟进程挂住。此前 Windows 上能过，部分是因为现役实例占着 18800；Linux 上空着端口反而暴露了泄漏。`verify-published-release.test.mjs` 在 Windows 与 Debian 均 9/9、退出 0。
- **发行验收器不再把自己的检测规则误报成泄漏**：npm 包实际包含校验器脚本与它的测试文件，二者源码里的内部路径标记字面量曾被校验器自己的隐私扫描命中（真实 tgz 验收 13/14、退出 1）。内部标记改为运行时拼接，文件名和正文扫描强度不降；新增 V10「真实校验器与测试随包不自命中」、V11「普通文本夹带内部标记仍被拦下」回归。离线 11/11，最终 tgz 实际验收 14/14、退出 0。
- **蒸馏回归在 Linux 用明确的测试替身验逻辑**：新增 `tests/test-safe-storage.mjs`（只供测试的可逆替身，**不是加密**，生产代码不引用）；`distill-key`、`distill-neutral`、`distill-privacy`、`product-readiness` 通过已有的 `distillStoreOpts` 注入它，并把 POSIX `0600/0700` 权限用例补成合法的带 provider/model 保存。Linux 四套分别 25/25、10/10、5/5、8/8，全部退出 0；此前 14/0/1/7 的非失败计数之外原有 20 个失败，以及 `distill-neutral` 跑完不退出，均不再复现。生产实现在 Linux 无可用保护时仍 fail-closed，真实 DPAPI 用例仍只在 Windows 跑；替身不改变这一点。
- **CI 与边界**：`.github/workflows/ci.yml` 的四个套件从“仅 Windows”改为两平台都跑；`distill-dpapi`、浏览器依赖套件分工不变。修改后 Linux 原始矩阵 45 套、2017 项通过、0 失败、非零退出 0；其中 `a11y-ui` / `visual` 各 1 项仅静态规则，另外五个需要浏览器或宿主拓扑的 UI 套件仍是 0 断言退出 0，不能算功能验收；真实浏览器 UI 与 Windows DPAPI 按各自专门套件验收。

### 工作台 · 记忆库日签、潮汐直达与年轮操作

- **原话时间线改成一张张独立的「日签」**：每个本地日历日一张独立卡片，左栏是醒目的年月/大号日号/星期/今天·昨天章，右栏只放这一天的公开原话，栏头写清完整日期、条数和用户/助手分布；相邻日期的卡片用纸张色调区分，窄屏自动折成顶部日期条。每条原话仍可展开读全文和关联事实，时分交给 `<time>`，完整日期留在 datetime 与悬停提示里。没记录的天展示自己的空态，不再让用户从连续流水里猜日期分界。
- **记忆潮汐真正落到指定日**：七枚邮戳携带自己的 `YYYY-MM-DD`，点击后进入记忆库→原话时间线，只筛并展示那一天；页面滚到目标日签、高亮到达、键盘焦点落在日期标题，顶部「正在翻阅…」可一键回全部日期。空邮戳也进对应日期的空态。服务端 `GET /api/wb/raw?date=YYYY-MM-DD` **先按本地日筛选再取 limit**，所以目标日可落在默认最新 80 条之外；私密/隔离始终不返回，非法日期返回空和 `invalidDate:true` 而不退化为全部。顺手修正 `truncated`：多取一条只用于确认真有下一条，恰好满 limit 不再误报还有更多。
- **长历史真的能从头翻到尾**：`GET /api/wb/raw` 增加 `offset`（在日期/角色/关键字筛选之后计数）。记忆库首屏仍是最近 80 条，有更早内容时底部出现「继续往前翻」并如实写「已显示最近 80 条，更早的原话还没翻完」；点击按同一筛选续页、按 uid/rid 去重，翻完显示「时间线的书页到底了」。翻页边界切开同一天时，新页会续接并合并回原来那张日签，不会出现两张同名日期；测试库 83 条公开原话首批 80 条里最老那天只显示 72 条，翻完合成完整 75 条且总 ID 83 个不重不漏。指定日/筛选无命中时也不再误报「这一天没有公开原话」，而是「没有符合当前筛选的公开原话」并提示清关键字或恢复全部角色，日期筛选保持不动。
- **记忆年轮操作补齐并写明**：观星台底部操作条直接列出左键拖旋转、右键拖平移、Shift+拖平移、滚轮缩放、双击复位、点星珠读全文；工具栏新增缩小/放大按钮。右键/中键/Shift+左键拖动进入明确的平移态和 move 光标，只有真正左键单击才选中；拖动期间暂停自转，旋转拖完停止自转；Shift+方向键平移，R/复位清零并恢复自转。顺手修正原话阅读卡的时间显示：内部点以前只存 `t` 却被当 `at` 读，明明有记录却显示「时间 · —」，现在显示真实日期时分。
- **验证**：新增 `tests/memory-library-ui.test.mjs`（静态约束 + 临时库 API + 真 Edge 无头输入）：本机 Node 24.23.0 下 3/3；API 覆盖 offset 三页拼接、筛选后游标、准确 truncated，真浏览器覆盖 83 条翻页并合并同日、指定日无命中筛选空态；真实鼠标事件验证右键按下 `gesture=pan/button=right/cursor=move`、位移累计 `(64,38)`、阅读卡不变，左键旋转不改平移，空邮戳直达空态。既有 `a11y-ui` 2/2（1280/360 对比度、焦点、溢出）、`visual` 2/2、`product-readiness-ui` 1/1、`workbench-ui` 12/12、`product-readiness` 8/8、`selftest` 76/76。`workbench.test` 直接跑时因本机真实用户配置里有 Key，既有环境假设失败一项（131 过/1 失败）；把 `APPDATA` 指向空临时目录隔离后 132/132，不是本轮改动引入。
- **CI 补漏**：手工吸收外部补丁的 CI 部分——`core` 补排 `injection-stats`、`modelid-guard`、`npm-arg-guard`、`recall-receipts`、`redirect-guard`、`semantic`、`snapshot` 七套离线旧式自计，`node:test` 补排 `verify-published-release`；`browser-ui` 补排旧式 `injection-ui`、`recall-ui`，并加入新的 `memory-library-ui`。`owner*`（含未跟踪的 rc1 两套）继续只在有宿主模块的维护环境跑。

## 1.3.0（正式发行，2026-12-24）

> **1.3.0 已正式发布到 npm 与 GitHub Releases**。它是 1.3.0-rc.8 的转正版：功能行为与 rc.8 相同，另外同步正式版本号/发行状态元数据与面向用户的发行文档，并更新发行状态相关测试；历史 rc 小节保留为开发记录。数据格式与 1.2.0 相同，工具集不变（full 35 / core 14）。

### 本版要点

- **对话压缩成为正式主能力**：`full` 下未显式写 `owner` 时默认开启，会把被压缩区间的会话消息发给当前配置的模型、产生真实调用与费用；显式 `owner: false` 或工作台停用始终被尊重，`core` 强制关；宿主模块缺失、不兼容或座位被占时 fail-soft 让位。工作台提供状态、启停、熔断与会话相关压缩快照；「节省」是本地 token 估算，不是账单。
- **压缩快照加固**：按 Unicode 码点安全截断，动态文本转义伪造字段；同内容超过 24h 只刷新时间戳，文本稳定。
- **兼容范围**：`engines.dsh` 与相关 peer 声明支持 `<0.5.0-0`，保留 DSH 0.4 兼容核对记录。
- **工作台**：第三轮「纸上天文台」视觉精修只改 `ui/workbench.css`；原有记忆面板、自动整理、最近回忆一键反馈、只读「注入占用 · 召回概览」实验卡（显式 opt-in）与可选语义召回准备流程均保留。
- **验证**：沿用 rc.8 全量回归（43 套 / 2078 项通过、0 失败、0 异常退出）；转正后重跑发行状态相关套件并复验最终打包产物。


## 1.3.0-rc.8（预发布候选，未发布）

> **1.3.0-rc.8 尚未发布**；正式发布以 npm 为准（当前 npm 已发布仍是 1.2.0）。本候选在 rc.7 基础上只做工作台记忆面板的视觉与呈现层精修：仅改 `ui/workbench.css`（末尾追加精修块，旧规则保留），**不改** `ui/workbench.js` / `ui/workbench.html` / `index.js` / `lib/`，不改文案、功能、路由、API、数据结构、权限、默认值、业务逻辑、图标与 mascot；数据格式与 1.2.0 相同。

### 视觉精修（纸上天文台 · 第三轮，统一视觉语言）

- **统一刻度**：新增间距刻度 `--sp-1..7`、`--radius-xs`、发丝线 `--hair`、三层暖棕阴影（`--shadow` / `--shadow-lift` / `--shadow-press`）与纸白高光 `--paper-hi`；纸底改为点阵 + 纵向纸色渐变。
- **刊头与卡片**：页头 `h1` 前加墨绿→铜金书签条；卡片标题改衬线刊头（17px/700）+ 左侧铜金→墨绿竖条（带图标时自动隐藏）；卡片内边距 20/22px、圆角 16–18px。
- **总览**：masthead 底部金线收边、圆签印章、藏书票式收藏卡图标、摘要字号与行高提升；轨道图/旧日回声/回忆回执/注入卡圆角、字号与留白统一。
- **功能开关 / 记忆库 / 自动整理 / 数据与备份**：开关抽屉与分组头、记忆条目（hover 轻抬、打开态墨绿边）、年轮控件、整理台与日志（`136px 96px 1fr` 网格）、候选稿笺、账页式表格（虚线行线 + hover 淡纸底）、丝带条、计划框与 toast 全部对齐同一套圆角/阴影/间距/字号刻度。
- **可访问性**：交互控件焦点环统一为墨绿 outline + 铜金光晕；`prefers-reduced-motion: reduce` 下新动效位移全部停用；窄屏 920 / 560 两档重新收紧内边距、页头、表格与选中态。
- **验证**：真实渲染 before/after 截图（总览、功能开关、记忆库、自动整理、数据与备份、窄屏 420）、`visual` / `a11y-ui` / `injection-ui` / `recall-ui` / `product-readiness-ui` / `workbench-ui` / `distill-ui` 全部通过，全量回归矩阵与 rc.6 计数一致（详见发布记录）。

## 1.3.0-rc.7（预发布候选，未发布）

> **1.3.0-rc.7 尚未发布**；正式发布以 npm 为准（当前 npm 已发布仍是 1.2.0）。本候选保留 rc.6 的快照红队修复，不改压缩引擎、工作台或数据格式。

### DSH 0.4 兼容性

- 兼容声明上界从 `<0.4.0-0` 放宽到 `<0.5.0-0`（`engines.dsh` 与 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-compaction` 两个 peer）；此前 rc.6 的声明会直接拒绝 0.4 系列。
- 对照 0.4.0-alpha.1 的升级说明检查插件实际调用面：未使用被移除的 `agentCarrier` / `parentAgentOptionsForDelegation`，未用 `ctx.on/once` 布尔第三参，不读取被迁移的标题/时间线/翻译配置，不消费本次变更的 workspace / detached-job 接口。实际隔离验证见发布记录。

### 文档口径（与 rc.5 起的默认行为对齐）

- 改正 SECURITY / FAQ / DETAIL / ADVANCED / RUNBOOK / RELEASE-CHECKLIST 中残留的「owner 默认关」「默认不联网不花钱」旧说法：`full` 未显式写 `owner` 时默认开启，会把被压缩区间的会话消息发给所配置模型并可能计费；显式 `owner: false` 或工作台停用才关闭，`core` 强制关。自动归纳与语义模型准备仍是显式 opt-in。

## 1.3.0-rc.6（预发布候选，未发布）

> **1.3.0-rc.6 尚未发布**（rc.5 红队对抗复核的修补候选；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。只修确认可复现的产品缺陷，不新增功能、不改压缩引擎。

### 压缩快照：截断、字段伪造与 24h 刷新（红队 P0-B 修复）

- **代理对安全截断**：快照各段与总长截断改为按 Unicode 码点裁剪（`clipSafe`），不再用 `String.prototype.slice` 切在 UTF-16 代理对中间留下孤立代理（此前 emoji/生僻字在 90/70/40/30/34 字或 900 字符边界可能被切成损坏文本）。
- **字段伪造转义**：动态文本（用户要求、助手结论、事实、线索）里的全角竖线「｜」统一换成「¦」，伪造的「【压缩快照】」头改成「〔压缩快照〕」；用户文本不能再伪造「｜欠账：…」「｜在追：…」之类的快照字段或冒充快照头。
- **24h 过期后同内容刷新**：快照内容不变时仍不重写文本（前缀缓存稳定），但若旧快照已超过 24h 读取窗口，只刷新 `at`，不再出现「同内容永不重写 → 快照永久不可见」。
- **回归**：`tests/snapshot.test.mjs` 新增第 8 节 7 断言（emoji 截断无孤立代理、≤901 仍成立、｜/【压缩快照】不再伪造字段、24h 过期刷新 at 且文本不变、未过期仍不重写）。

### 文档口径

- `docs/ADVANCED.zh.md` / `docs/ADVANCED.md` 明确压缩「节省（估算）」为本地 token 估算、不是账单，未扣除摘要调用本身的开销。

### 未变

- 压缩引擎 `lib/owner-engine.mjs` 零改动；默认 owner 策略、工作台开关、快照隐私过滤与 A/B/C 段其余行为与 rc.5 相同。

## 1.3.0-rc.5（预发布候选，未发布）

> **1.3.0-rc.5 尚未发布**（rc.4 的压缩主能力候选；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。本轮把对话压缩从「能用的可选块」补成完整主能力，并顺手清掉 rc.4 红队复核的 3 条 low（文档套数笔误、行尾抖动、英文 DETAIL 信息一致）。工具数不变（full 35 / core 14，不新增对外工具）、数据格式与 1.2.0 相同。rc.4 的全部已验收行为（注入占用实验卡、最近回忆记录 + 一键反馈、隐私边界、反馈重排、rc.1–rc.4 各修复）原样保留。

### 对话压缩成为正式主能力（`full` 默认开启）

- **默认策略变更**：`edition: full` 下未显式写 `owner` 的新安装与已有安装，默认走到可用的 owner 路径（`enabledSource=default`），不再要求先知道底层模块名再手动点开；`core` 仍强制关闭；**显式 `owner: false` 与工作台「对话压缩」保存的停用始终被尊重，不会偷偷重新开启**；旧 `workbench-config.json`（无 `compression` 字段）跟随新默认。
- **不抢座、不拖垮宿主**：占座前先探测真实宿主拓扑；宿主内建/其他压缩器在位、billion-context 活跃、宿主模块缺失或不兼容时安全让位（fail-soft，宿主继续自己的压缩，状态如实写 `active/blocked/failed/off` 与原因）。
- **工作台是最短恢复路径**：正常态显示「已启用 · 正在由本插件负责压缩」、最近成功时间与估算节省；被挡时用人话说明挡在哪、怎么处理（`#compressionHelp`）；「开关来源」区分 core 强制 / 工作台覆盖 / full 默认 / YAML 显式；启停仍 `reloadRequired` 如实提示。
- **最小兼容矩阵真跑**（`tests/owner-ga.test.mjs` 矩阵 1–7）：未写 owner 默认开真挂载、显式 true、显式 false 不挂载、工作台停用覆盖默认开（重启生效）、工作台启用覆盖 YAML false、core 锁定、座位被占不抢。
- **回归**：`tests/owner.test.mjs` 1z（默认开 fail-soft 不抛）、`tests/owner-ga.test.mjs` 5y（矩阵）、受默认开影响的假 ctx 套件显式 `owner: false`（selftest/workbench/quickstart-uat/safety/injection-stats/_worker）。

### 压缩快照补成会话相关的真正闭环

- **`snap/<会话>.json` 会话相关优先**：该会话最近用户要求与助手结论（截短）、该会话落笔的事实（`ref` 指向该会话或 `sid` 匹配，带 id/ref 可回查）、cue 命中会话文本的在追线索排前、到期线索保留 tid；无会话相关线索时诚实短句，不硬凑全局无关事实。
- **隐私与口径一致**：快照内事实走 `factsOk()`（排除 `supersedes` 旧条、`audit: "no"`、`expired`、`ns=private/isolated`），与召回口径一致。
- **有界稳定**：快照 ≤900 字符、各段截短；内容没变不重写（mtime 不动，前缀缓存友好）；只在压缩生命周期刷新。
- **fail-soft**：坏 JSON / text 非字符串 / 超长异常快照不贴、不抛，不影响聊天；坏快照可被正常压缩覆盖恢复。
- **回归**：新增 `tests/snapshot.test.mjs`（35 断言：会话相关、隔离不串、隐私五类不漏、cue 排序、有界、不重写、三类坏快照 fail-soft、空会话诚实）。

### 稳定性补口

- `tests/owner-ga.test.mjs` 3d：空字符串与纯空白摘要 → 明确返回 null、不写半截 surface、如实计失败、`end.error` 说明摘要无文本；其余边界（坏输出/限流重试/超窗滚动/不更小拒绝/熔断-恢复/重启回放/工具配对）由既有 owner 198、owner-ga 95、owner-dispose 26、owner-cross-instance 37 覆盖。

### 打包与文档

- **第三方声明随包**：`THIRD_PARTY_NOTICES.md` 原样带入（上游 billion-context MIT + Additional Term 完整原文未删改），`package.json` `files` 包含它；README 新增「第三方与致谢」段并保留上游链接；不声称捆绑其软件。
- **行尾规范化**：新增 `.gitattributes`（`* text=auto eol=lf`、bat/cmd 保持 CRLF、二进制标记），全仓重新规范化，消除 rc.4 起 LF→CRLF 行尾抖动（rc.4 红队 L2）；`icon.svg` 保持 rc.4 原始图标（786 B）。
- **英文文档对齐**：`docs/DETAIL.md` 补「Injection footprint · recall overview」实验小节与压缩默认口径；`docs/ADVANCED.md` 补注入统计 300 ms 锁与写入顺序细节、owner 段改写为默认开与快照闭环（rc.4 红队 L3）。
- **文档口径**：README/DETAIL/ADVANCED 中英双语改为「压缩为 `full` 正式主能力、默认开启、显式关尊重、core 强制关、冲突让位、真实费用、怎么关/回退」；未验证边界如实列出，不夸零费用或跨平台全面实测。

## 1.3.0-rc.4（预发布候选，未发布）

> **1.3.0-rc.4 尚未发布**（rc.3 的整合候选；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。相对 1.3.0-rc.3 只做一件事：把已在隔离分支返修并复核通过的工作台只读「注入占用 · 召回概览」纳入候选，作为 `full` 下显式 opt-in 的实验功能（默认关、`core` 强制关、工具数不变 35/14、数据格式与 1.2.0 相同）。rc.3 的全部已验收行为（单 owner 压缩引擎、语义召回准备、工作台「最近回忆记录 + 一键反馈」、隐私边界、反馈重排、语义模型校验、rc.1–rc.3 各修复）原样保留。

### 实验功能（`full` 显式 opt-in，默认关）：工作台只读「注入占用 · 召回概览」

- **新增数据文件 `injection-stats.json`**（仅当开启 `injectionStats` 时写入）：本机数据目录下的纯数字滚动窗口，最多 120 个样本（约 13 KB）；每个样本只有条数 / 字符数 / 字节数 / 估算 token / 时间戳，**不存注入正文、原始查询、事实 id/标题、会话 id**；不往 `facts.jsonl` / `facts-usage.json` 混写。原子写 + 跨进程锁（超时 300 ms，被占则放弃本次样本），坏文件/写失败 fail-soft，不影响自动回忆。
- **开关 `injectionStats`**：实验功能，**默认关**（opt-in），仅 `full` 生效，`core` 下强制关闭；YAML 写 `injectionStats: true`，或在本地工作台总览「注入占用 · 召回概览」卡片上开关（`POST /api/wb/injection-stats/toggle`，沿用 `/api/wb/` 写防线，写 `workbench-config.json`，保存后需重载宿主才生效，不删旧样本）。
- **卡片口径**：只统计 `agent/pre-step` 自动回忆注入块（含首行提示与 `[事实]/[原话]` 标签），不含用户手调 `mem_recall`、注入卡与 owner 压缩摘要；「自动注入率」= 实际注入了记忆的轮次 / 参与评估的轮次，同会话已注入过的条目不重复注入、记为未注入（不是检索成功率）；token 为本地确定性轻量估算（CJK 每字约 1、其余每 4 字符约 1），不是真实 tokenizer、不等于计费；未开启/无样本时显示空态，不显示一排 0。
- **回归**：`tests/injection-stats.test.mjs`（纯函数/持久化/开关安全边界/默认关与 core 门控/隐私/fail-soft）、`tests/injection-ui.test.mjs`（真实浏览器：空态、趋势、空召回柱几何高度/宽度、开关交互与重载提示、窄屏/对比度/无 console 错误）。

## 1.3.0-rc.3（预发布候选，未发布）

> **1.3.0-rc.3 尚未发布**（rc.2 的整合候选；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。相对 1.3.0-rc.2 只做两件事：① 处理 rc.2 独立复核指出的 3 条 low（F1–F3）；② 合流已验收的工作台「最近回忆记录 + 一键反馈」（recall receipts）。数据格式、工具集（35/14）、档位与 1.2.0 相同，1.2.0 数据目录直接读写。

### rc.2 独立复核 low 项处置（F1–F3）

- **F1（跨实例误释放监听，真实边界 bug）**：rc.2 的 `index.js` 兜底释放 `releaseOwnerListeners` 除了本实例 `ownerState.engine` 外还顺手释放了模块级 `testing.ownerEngine`（别的实例）；同进程多实例时（A 已占座 active、B 后挂载 blocked/seat_occupied 后卸载，或两个独立 Cordis root），卸载 B 会把 A 的 4 个自动压缩监听清掉，A 仍占座/显示 active 但自动压缩静默失效。修复：只释放闭包捕获的本实例 `ownerState.engine`，不再触碰模块级 `testing.ownerEngine`。回归 `tests/owner-cross-instance.test.mjs`（真实 Cordis：同 root 两实例、两个独立 root、极简 fake ctx；37/0，修复前 8 FAIL）。
- **F2（发布物 Cordis 语义表述）**：修正 CHANGELOG 与 `tests/owner-dispose.test.mjs` 注释里「fiber 卸载不会自动移除 ctx.on 监听」的错误表述。准确说法：Cordis 4.2.1 的 `ctx.on` 随 fiber 自动移除；rc.2 补的是显式释放 API（`disposeAutomaticCompaction` 幂等）、释放后 `getEngine()` 返回 null 的 no-op 守卫，以及无 fiber 的极简 ctx 下的真实释放；Cordis 4 不派发 `dispose` 事件，`ctx.on('dispose')` 仅为死代码兜底。
- **F3（文档版本漂移）**：`docs/FAQ.zh.md` 改为 owner 自 `1.3.0-rc.1` 起为正式可选能力（非 rc.2）；恢复 `CHANGELOG.md` 中 `1.3.0-rc.1` 小节标题层级，避免 rc.1 正文悬空在 rc.2 小节内。

### 工作台「最近回忆记录 + 一键反馈」（合流自已验收的 `feat/workbench-recall-receipts`）

- **最近回忆记录卡**（工作台总览，「旧日回声」之后、「更多状态」之前）：每次真实 `mem_recall` 成功返回后，本机记一条轻量回执（`recall-receipts.json`，最近 60 条，只存查询摘要、事实 id/层级/可见分类与公开条截断短标题）；卡片显示刚才召回了什么、每条事实旁一键「帮上忙了 / 没用」，超过 8 条给出提示，可「清空回执」（只清回执、不撤销已学排序权重）。
- **反馈进入真实重排**：工作台反馈写入 `mem_recall_used` 同一份 `facts-usage.json` 的同一对 `usedOk / usedMiss`，经同一有界系数（[0.9, 1.1]）参与下次 `mem_recall` 重排；改票/撤回按净增量计算（`ok→miss` 为 `usedOk −1, usedMiss +1`），同票幂等，计数下限 0。
- **隐私边界**：回执落盘不存 private/isolated 事实的标题或正文；工作台读取时按**当前事实库**实时解析标题与可见性——isolated 永不返回（`include_private=1` 也不行）、private 仅当前仍 private 且显式 `include_private=1` 时返回（`hidden:true`，不可投票）、公开事实被删/被取代/过期/转私密/转隔离后不再吐旧标题；反馈按当前可见性拒绝（`hidden_fact` / `unknown_fact`）；旧格式 `p:true` 按最严的 isolated 处理并丢弃旧标题。
- **接口**：`GET /api/wb/recall/receipts`、`POST /api/wb/recall/feedback`、`POST /api/wb/recall/clear`，全部沿用既有 `/api/wb/` 防线（回环 Host、`x-wb-request`、Origin、JSON Content-Type、64KB body 上限）；不新增 MCP 工具（仍 35/14），不联网、不发模型。
- **回归**：`tests/recall-receipts.test.mjs` 136/0（含 R9 隐私边界 31 项）、`tests/recall-ui.test.mjs` 55/0（真实浏览器）、既有 `workbench` 132/0、`workbench-ui` 12/0、`selftest` 76/0、`http-defense` 10/0、`visual` 2/0、`a11y-ui` 2/0 全部保持通过。

## 1.3.0-rc.2（预发布候选，未发布）

> **1.3.0-rc.2 尚未发布**（rc.1 的加固候选；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。相对 1.3.0-rc.1 只处理 rc.1 独立复核指出的 4 条 low 风险项 + 版本/交付材料，不新增功能、不改数据格式/工具集/档位，1.2.0 数据目录直接读写。

### rc.1 独立复核 low 项处置（L1–L4）

- **L1（owner 自动压缩监听热卸载/重载释放）**：`installOwnerEngine` 之前把 4 个监听 disposer 存进 `engine._listenerDisposers` 却没有卸载路径调用；现在新增幂等的 `disposeAutomaticCompaction()`，并在安装时通过 `ctx.effect` 挂到所属 fiber 的清理（注：Cordis 4.2.1 的 `ctx.on` 本身随 fiber 自动移除；本次补的是显式释放 API、幂等释放和释放后 `getEngine()` 返回 null 的 no-op 守卫；Cordis 4 不派发 `dispose` 事件，`ctx.on('dispose')` 只是死代码兜底），`index.js` 另挂 `ctx.effect` 兜底；释放后即使有残留监听也不再触发旧引擎。回归 `tests/owner-dispose.test.mjs` 用宿主真实 `@deepseek-ai/cordis` 的 `plugin()`/`fiber.dispose()` 验证卸载、热重载、重复释放、单个 disposer 抛错、极简 fake ctx 场景。
- **L2（坏 `autoRecallModel` 本地路径守卫）**：`lib/embed.mjs` 的 `onnxFileFor`/`loadEmbedder` 与 `index.js` 的 `hasLocalOnnx` 统一走 `isSafeModelId`（`owner/name` 两段安全字符），在 stat/加载之前拒绝 `..`、绝对路径、盘符、反斜杠、NUL/控制字符、多段等，安全回退字面/未就绪，不读 cacheDir 之外文件。回归 `tests/modelid-guard.test.mjs`（含 cacheDir 外放置假模型文件证明旧实现会命中、新实现不 stat）。
- **L3（下载重定向逐跳校验）**：`lib/semantic-setup.mjs` 的 `fetchWithResume` 从 `redirect:'follow'` 改为 `redirect:'manual'` 逐跳校验：每一跳在发出请求前过 `checkDownloadUrl`，允许列表为官方 `https://huggingface.co`、官方 CDN（`cdn-lfs.huggingface.co`、`cdn-lfs-us-1.huggingface.co`、`cdn-lfs.hf.co`、`cas-bridge.xethub.hf.co`、`xethub.hf.co`，仅 HTTPS）与回环 http；拒绝第三方域/账号密码/锚点/非 http(s)，跳数上限 5；保留 Range 续传、416 语义与 sha256 完整性校验。回归 `tests/redirect-guard.test.mjs`（loopback→evil、官方→未授权域、相对 Location、超跳数、合法官方/CDN 跳转、拒绝时后续 fetch=0）。
- **L4（npm 命令行参数边界）**：复核认定当前调用方只传内部常量（`RUNTIME_PACKAGE`/`RUNTIME_RANGE`），无用户可控入口，非漏洞；rc.2 保留 `cmd.exe /d /s /c` 路线（Node 24 下无 shell 启动 `npm.cmd` 会 `EINVAL`），在 `buildNpmCmdLine` 加纵深防御（非字符串或含 `"` `%` `!` CR LF NUL 直接拒绝），回归 `tests/npm-arg-guard.test.mjs` 锁定两处调用方只传常量、请求 body 不流入 args，并用临时假 `npm.cmd` 验证真实 cmd 路线参数原样到达、`npm.cmd --version` 正常。
- **版本与文档**：版本号/文档/发布说明统一为 1.3.0-rc.2 未发布预发布候选；rc.1 冻结包与报告未改动。

## 1.3.0-rc.1（预发布候选，未发布）

> **1.3.0-rc.1 尚未发布**（首个预发布候选，供安装试用与反馈；正式发布以 npm 为准；当前 npm 已发布仍是 1.2.0）。相对已发布的 1.2.0：单 owner 压缩引擎从实验能力转为**正式可选能力**（`full` 下可在工作台启用，默认仍关；`core` 强制关闭），新增工作台「对话压缩」状态与启停、失败熔断、宿主兼容性探测与 fail-soft 回退；可选语义召回新增工作台/CLI 准备流程与真实混合召回校准。数据格式、工具集、档位与 1.2.0 相同，可直接读写 1.2.0 数据。
>
> **版本线路对照**：`1.2.1-rc.*` 是 1.2.0 之后的独立预发布线路（只做安全加固、大规模性能修复与文档/体验打磨，不新增功能），与本 `1.3.0-rc.1`（新增 owner 对话压缩转正 + 可选语义召回准备）是两条不同的候选线路；`1.2.1-rc.3` 仍待选型，未发布。

### 单 owner 压缩引擎转正（`owner: true`，`full` 下正式可选）

- **工作台「对话压缩」页签**（自动整理 → 对话压缩）：显示当前压缩后端（owner / 宿主 compaction-basic / billion-context / 未知）、状态徽章与不可用原因、宿主版本与兼容性、模型路由与费用/隐私说明、启用/停用开关、是否需要重启、最近真实统计（压缩次数、成功/失败、最近时间、最近错误、节省估算、连续失败、熔断状态）；从未压缩时显示 0 与「尚无记录」，不造假数据。
- **状态机与 fail-soft**：`owner: true` 但宿主模块缺失/不兼容、`ctx.compaction` 座位被占、billion-context 活跃时不再让整个插件启动失败，而是记录 blocked 原因、不抢座、其他工具照常可用；运行时异常不再拖垮会话。可逆切回宿主压缩（停用 owner 并重启，宿主压缩实现重新接管）。
- **有界重试与熔断**：自动压力压缩连续失败（默认 3 次）后打开熔断（默认 5 分钟），熔断期间自动压缩直接跳过、不再调用 LLM，状态在「对话压缩」页可见；成功一次清零。手动 `/compact` 仍由用户显式发起（计入统计但不触发自动熔断）。统计持久化到 `<数据目录>/owner-stats.json`（原子写）。
- **宿主版本/接口探测**：读宿主 `dsh-compaction` 版本与必要导出，能力不满足时给出明确原因（缺失项），不静默降级为假 owner。
- **配置**：`owner`（默认 false；`full` 下可用工作台开关覆盖，需重启生效；`core` 强制关闭）、`ownerAuto`、`ownerThresholdRatio`、`ownerRetainRatio`、`ownerSummarizationProvider` / `ownerSummarizationModel`、`ownerHostRoot`；工作台覆盖写入 `workbench-config.json` 的 `compression.owner` 字段。
- **隐私与费用**：摘要请求走你当前配置的模型路由（`ctx.llm.stream`，`purpose: 'compaction'`），会把被压缩区间的会话消息发给该模型并产生真实调用/费用；不使用工作台保存的 DPAPI Key；原文仍保留在宿主会话日志与本地 `raw/` 原文轨。
- **真机验收**：真实 DSH 0.3.0-rc.4 + 全新临时 DSH_HOME/headless profile + 本地 127.0.0.1 OpenAI 兼容 mock（无真实 Key、未真实计费）验证 26 项：冷启长对话、同 session 下一轮 pre-step 自动压缩、压后续轮、重启 `--session-id` 回放不重复压缩、原文落本地轨、注入失败后恢复、连续失败熔断（8 轮仅 3 次压缩请求且对话正常）、切回宿主压缩、真实 `/compact` 命令（经 `ctx.commands.execute`）成功并计入统计。Windows 实测；macOS/Linux 未测。

### 可选语义召回真正可用（G1）

- **工作台「语义召回（可选增强）」卡片**（自动整理 → 模型归纳设置 底部）：只读显示当前状态、模型文件逐项哈希校验结果、运行库是否就绪、准备任务进度；勾选明确同意后才可点「准备语义模型与运行库」（POST `/api/wb/semantic/prepare`，必须 `consent: true`，否则拒绝联网）。GET `/api/wb/semantic` 只读探测，不加载模型、不联网。
- **CLI `scripts/semantic-setup.mjs`**：`status` / `verify` 只读；`prepare --yes` 安装可选运行库 `@huggingface/transformers` 到 `<数据目录>/semantic-runtime/`（不随包分发、不是核心依赖）并按官方 sha256/字节清单下载 `Xenova/bge-small-zh-v1.5`（q8 约 24 MB）到 `<数据目录>/models/`；`.part` 临时文件 → 哈希校验 → 原子 rename，失败清理，已就绪跳过，支持 Range 续传；`clean` 清理残留。`prepare` 无 `--yes` 拒绝联网。
- **加载与真实效果**：`lib/embed.mjs` 支持从 `runtimeDir`（配置 `autoRecallRuntimeDir`，默认 `<数据目录>/semantic-runtime`）解析运行库，新增导出 `cosine`；`index.js` 对模块接口缺失做兜底（缺 `cosine` 用本地实现）；默认 `autoRecallSemThreshold` 由 0.55 校准为 0.42（按 bge-small-zh-v1.5 q8 实测：正确项余弦约 0.43–0.63、无关项约 0.16–0.32，旧阈值过严导致语义问法落空）。
- **实测（临时目录、真实下载与加载，Windows）**：模型 4 个文件哈希全部通过（config 716B / tokenizer_config 367B / tokenizer 439125B / model_quantized.onnx 24010842B）；`@huggingface/transformers@^4.3.2` 安装 42 包约 44s；加载 286ms、512 维、单条向量 6ms；4 条事实 + 8 条语义问法：纯字面命中 3/8，混合命中 8/8（如「最近有什么饮品爱好」→ 乌龙茶事实 0.490，「去哪旅行」→ 北海道 0.434，「我对什么食物忌口」→ 花生过敏 0.479）。失败回退：缺运行库/缺模型/哈希不符/HTTP 404 均明确失败并退回字面，不影响核心。macOS/Linux 未测；真实 provider 未用。
- **配置**：`autoRecallRuntimeDir`（可选）；`autoRecallSemThreshold` 默认 0.42；`scripts/semantic-setup.mjs` 纳入 `files`。
- **Windows 运行库安装修复**：Node 24 下直接 `spawnSync('npm.cmd')`（无 shell）会抛 `EINVAL`（CVE-2024-27980 修复后禁止无 shell 启动 `.cmd/.bat`）；改为经 `cmd.exe /d /s /c` 执行（`lib/semantic-setup.mjs` 的 `runNpmInstall`，工作台「准备」与 CLI 共用），参数逐个加引号，非 Windows 仍直接 `npm install`。
- **准备流程安全加固**：模型 ID 必须是 `owner/name` 两段安全字符（拒绝 `..`、绝对路径、反斜杠，防路径穿越）；下载源只允许官方 `https://huggingface.co` 或本机回环 `http://127.0.0.1` / `localhost` 镜像（拒绝第三方 URL、带账号密码、带查询串、`file://`）；工作台 `POST /api/wb/semantic/prepare` 与 `prepareModel` 走同一校验，非法时直接返回 `bad_model_id` / `bad_endpoint` 且不联网。文档同步说明「不自动下载」与显式准备入口。

## 1.2.1-rc.3（预发布候选，未发布）

> **1.2.1-rc.3 尚未发布**（预发布候选，供安装试用与反馈；正式发布以 npm 为准）。相对 rc.2 **只做安装体积与教程可读性优化**，功能、安全、性能、数据格式与 rc.2 完全相同；相对已发布的 1.2.0 仍是安全加固、大规模性能修复与文档/体验打磨，**不新增功能、不改数据格式**：1.2.0 数据目录直接读写，可降级回 1.2.0 / 1.1.0。

### 相对 1.2.1-rc.2 的变化（安装体积与教程可读性）

- **新手教程截图改为 WebP**：`docs/images/quickstart/` 12 张截图由 PNG 改为 256 色调色板 + 无损 WebP 封装，分辨率不变（1280×1000 / 390×844）；合计 2,577,232 B → 404,042 B（约 −84%）。文字与界面细节保持可读，`docs/QUICKSTART.md` / `docs/QUICKSTART.zh.md` 的图片引用同步改为 `.webp`；原始 PNG 保留为仓库外私有源稿，不进 npm 包。
- **不再打包未被引用的旧封面图**：`docs/demo-cover.png`（约 21 KB，文档中无引用）通过 `docs/.npmignore` 排除在 npm 包外，仍保留在仓库。
- **npm 包体积**：112 文件 3,488,896 B → 111 文件约 1.36 MB（约 −61%）；解包 5,236,744 B → 约 3.04 MB。

## 1.2.1-rc.2（预发布候选，未发布）

> **1.2.1-rc.2 尚未发布**（预发布候选，供安装试用与反馈；正式发布以 npm 为准）。相对已发布的 1.2.0 是安全加固、大规模性能修复与文档/体验打磨，**不新增功能、不改数据格式**：1.2.0 数据目录直接读写，可降级回 1.2.0 / 1.1.0。

### 相对 1.2.1-rc.1 的新增（体验修复与文档）

- **语义回忆「待加载」状态区分「未安装（可选）」**：模型文件不在本地时，`mem_status` 与工作台总览不再只说「尚未触发（待加载…）」，而是明确写「未安装语义模型（可选）：当前用字面匹配；不会自动下载模型（首次检索时会尝试加载 <模型> / <精度>）」；模型文件已在本地但尚未首次触发时仍显示「待加载（…）」。状态机四态与 `state` 字段（`pending`）不变，不加载模型、不联网，仅做一次本地文件存在性判断。
- **`mem_recall_used` 参数误用提示**：`ids` 缺失/为空/不是数组，或误写成单个 `id` / `used` 字段时，返回简洁可操作的错误（说明应传 `ids: ["事实id", ...]` 与 `ok: true|false`），**不写账、不改变正常调用、幂等与排序语义**；工具描述补充了明确用法与常见误用。
- **文档**：README English TL;DR 更正档位表述（`core` 14 / `full` 35，过渡期默认 `full`，大众核心是 `core`）；新增中英文新手图文教程 `docs/QUICKSTART.zh.md` / `docs/QUICKSTART.md`（基于官方 1.2.0 包的真实界面截图，合成数据，12 张）；README 文档地图补充教程入口；`mem_status` 语义诊断表与 ADVANCED 中英文同步。

### 相对 1.2.0 的全部改动（rc.1 起）

#### 安全加固（旧页面写入口）

- **旧 `/memory` 页写入口一次性表单令牌**：`POST /memory/edit` 与 `GET /gen` 在现代浏览器同源提交（`Origin` 回环或 `Sec-Fetch-Site: same-origin|none`）时行为不变；缺少这两种头的旧浏览器/无头客户端现在必须携带 `/memory` 页面内嵌的一次性令牌（`ft-` 前缀，10 分钟有效、用后即废），否则 403。跨站页面因同源策略读不到令牌，旧路由不再可被跨站触发。
- **旧静态页面/媒体 CSP**：`/vault` 与 `.html` 响应补内容安全策略（兼容年轮生成页的内联脚本）；svg/图片响应补 `default-src 'none' + sandbox`，直接打开媒体文件时禁脚本执行。年轮与页面 SVG 显示不受影响。

#### 性能（大规模记忆库）

- **整理候选对算法等价剪枝**：`dream` 归并候选在近似事实很多时不再对全部候选对做交集验证（数学等价剪枝：频数下界 + 桶前缀上界 + 早退）。合成语料实测（10 万原话 / 5 万事实）：整理页响应 13.4s → 6.7s，`mem_reflect`（report, dry-run）约 14s → 7–9s；连通分量划分与原算法逐项相等。自然语言数据通常近似更少，实际提升可能更大。
- **图谱/原文详情按索引一次解析**：`graph` 与原文引用解析不再对每条引用各扫一遍原话目录，改为一次建索引后按索引查找。合成语料实测图谱接口 1.7s → 约 45ms（热态）；索引不可用时自动回退原有扫描路径，行为不变。

#### 体验与文档

- 语义回忆「待加载」态区分「未安装（可选）」与「待加载」（见上）。
- `mem_recall_used` 参数误用给出可操作提示（见上）。
- 中英文新手图文教程与 README 档位表述修正（见上）。
- 维护者工具（随包 `scripts/`）：`provider-live-smoke.mjs`（真实模型端点冒烟，默认不联网、需显式确认、Key 只走环境变量或 stdin）、`verify-published-release.mjs`（已发布包独立验收）；`bench/scale-stress.mjs`（可复现压测脚本）。

#### 兼容与已知边界

- 数据格式、工具集、`edition` 档位、配置项均与 1.2.0 相同；升级/降级无需迁移。
- 压测数字基于合成语料（`bench/gen-corpus.mjs` + `bench/scale-stress.mjs` 可复现），为最坏情况参考，不构成对真实数据的性能保证；`rings` 接口在 10 万原话时响应约 12.6MB（线性增长），属已知边界，后续版本再评估聚合传输。
- 性能与等价性在 Windows（DPAPI 真实往返、ACM 旧表单、CSP 头断言）实测；**未经**真实模型 provider、Linux/macOS 实机验证（DPAPI 在非 Windows 平台按设计 fail-closed）。
- 测试修复：升级测试在 Windows 检出（CRLF）下归一化行尾后比对，消除环境性失败。

## 1.2.1-rc.1（预发布候选，未发布）

> **1.2.1-rc.1 尚未发布**（预发布候选，供安装试用与反馈；正式发布以 npm 为准）。相对 1.2.0 是安全加固与大规模性能修复，**不新增功能、不改数据格式**：1.2.0 数据目录直接读写，可降级回 1.2.0 / 1.1.0。

### 安全加固（旧页面写入口）

- **旧 `/memory` 页写入口一次性表单令牌**：`POST /memory/edit` 与 `GET /gen` 在现代浏览器同源提交（`Origin` 回环或 `Sec-Fetch-Site: same-origin|none`）时行为不变；缺少这两种头的旧浏览器/无头客户端现在必须携带 `/memory` 页面内嵌的一次性令牌（`ft-` 前缀，10 分钟有效、用后即废），否则 403。跨站页面因同源策略读不到令牌，旧路由不再可被跨站触发。
- **旧静态页面/媒体 CSP**：`/vault` 与 `.html` 响应补内容安全策略（兼容年轮生成页的内联脚本）；svg/图片响应补 `default-src 'none' + sandbox`，直接打开媒体文件时禁脚本执行。年轮与页面 SVG 显示不受影响。

### 性能（大规模记忆库）

- **整理候选对算法等价剪枝**：`dream` 归并候选在近似事实很多时不再对全部候选对做交集验证（数学等价剪枝：频数下界 + 桶前缀上界 + 早退）。合成语料实测（10 万原话 / 5 万事实）：整理页响应 13.4s → 6.7s，`mem_reflect`（report, dry-run）约 14s → 7–9s；连通分量划分与原算法逐项相等。自然语言数据通常近似更少，实际提升可能更大。
- **图谱/原文详情按索引一次解析**：`graph` 与原文引用解析不再对每条引用各扫一遍原话目录，改为一次建索引后按索引查找。合成语料实测图谱接口 1.7s → 约 45ms（热态）；索引不可用时自动回退原有扫描路径，行为不变。

### 兼容与已知边界

- 数据格式、工具集、`edition` 档位、配置项均与 1.2.0 相同；升级/降级无需迁移。
- 压测数字基于合成语料（`bench/gen-corpus.mjs` + 新增 `bench/scale-stress.mjs` 可复现），为最坏情况参考，不构成对真实数据的性能保证；`rings` 接口在 10 万原话时响应约 12.6MB（线性增长），属已知边界，后续版本再评估聚合传输。
- 性能与等价性在 Windows（DPAPI 真实往返、ACM 旧表单、CSP 头断言）实测；**未经**真实模型 provider、Linux/macOS 实机验证（DPAPI 在非 Windows 平台按设计 fail-closed）。
- 测试修复：升级测试在 Windows 检出（CRLF）下归一化行尾后比对，消除环境性失败。



> 1.2.0 已发布。本节面向用户说明 1.2.0 的新增能力、兼容性与已知边界。1.1.0 到 1.2.0 无需迁移：直接读写同一数据目录，也可降级回 1.1.0。

### 工作台（本地 `/ui`）

- **视觉主题「纸上天文台」**：白天是暖纸底（`#F5EFE2`）+ 墨绿（`#2E7568`）+ 铜金（`#C3923D`）细线的编辑手帐，记忆年轮是翻页后的深蓝夜观星台（`#071827→#13294A`）。全部资源本地随包（原创内联 SVG 图标集、原创「团团」小星云、本地回退字体栈），无外部 CDN / 网络字体 / 在线图标，无内联事件，无 `innerHTML`。保留左侧五张大卡导航、总览圆点星轨 + 右侧全文阅读、深蓝记忆年轮（一天一圈、彩珠、金环白核里程碑、自转/暂停/复位/拖拽/点珠换全文）。
- **总览四段化**：晨报 masthead → 今日摘星 + 3 张主藏品卡（+ 一条安静的「收藏册」小字行：规律/经验/日记/信/里程碑）→ 记忆潮汐七枚邮戳 → 圆点星轨 + 全文阅读 → 旧日回声便签（+「最近记下的」最多 3 条有效事实摘要）→「更多状态 / 系统体检」默认折叠（结构速览、插件版本/档位/工具数等不先占首屏）。新增只读接口 `GET /api/wb/echo?seed=N`（只返回今天之前的公开原话，排除 `ns=private/isolated`，seed 可复现）与 `GET /api/wb/overview` 的 `today` / `echo` 字段（全部本地真实计算，不惩罚断签）。
- **空馆与满馆两种真实形态**：全新空库走迎宾空态（团团 + 提灯 + 三步引导 + 只显示 3 个真实为 0 的主数字，不摆一排 0 卡片）；有数据时展示真实计数、七枚潮汐邮戳（有原话盖墨绿实戳、今天套金环、空日灰淡空戳）。
- **自动整理页四个互斥页签**：`运行状态`（整理台三灯 + 概览卡 + 三个快捷入口）/ `待审候选 · N` / `模型归纳设置` / `整理日志`。候选改为待审稿笺（正文为主，ID/触发/依据为脚注，长正文可「展开全文」；每张卡一个主按钮「收入记忆册」，「让它飘走」为撤销候选并有说明）。整理日志按日期分组。
- **模型归纳设置卡**（自动整理页内）：选服务商（**无默认厂商，用户主动选择**；DashScope（阿里云百炼）或任意 OpenAI 兼容服务）、填模型（无默认模型）、可选自定义 Base URL、写 API Key（password，只写不回显）、测试连接、替换/清除密钥、开关「自动候选」/「每日归纳」（默认关）。保存设置本身不联网；只有手动测试/归纳，或开启自动模式后才会请求模型服务。`#distillSave` 是唯一实心主按钮，`测试连接` 为淡绿次强调，`替换` 安静，`清除` 为低调危险文字按钮。状态区为一句状态行 + 至多一枚警示徽章；内部标识收进折叠的「高级选项」。`autoDistill` / `distillDaily` 在工作台修改后即时生效（`core` 档强制关闭）。
- **可访问性与窄屏**：次要文字 `--text-3` 提深到 `#5f6e65`（白底 5.38:1，最差底色 4.52:1）、警告色 `--warn` 提深到 `#8d5c0e`（5.10:1）、年轮深色区小字透明度提高；`#content` 增加 `:focus-visible` 焦点环，导航卡与折叠项焦点环不再被裁；子标签补 `aria-controls`，动态错误区补 `role="alert"`；360px 窄屏徽章换行不再横向溢出。1280/1024/900/720/560 宽逐视图 0 横向溢出、对比度 0 违规（Edge 无头实测）。
- **数字排版**：新增 `--num: "Bahnschrift", "DIN Alternate", "Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei", sans-serif`（统计数字/邮戳/收藏架/ribbon/年轮核心，齐线等宽）与 `--num-serif: "Cambria", "Noto Serif SC", "Songti SC", SimSun, serif`（刊头日期，齐线衬线）；均加 `font-variant-numeric: tabular-nums lining-nums`。
- **动效**：只用 `transform/opacity`；`prefers-reduced-motion: reduce` 下关闭星屑、数字滚动、团团眨眼/轨道自转、卡片上浮与悬停位移、落章动画；无假数据、无签到焦虑、无付费诱导。

### 安全与隐私

- **API Key 系统保护存储**（`lib/distill-secrets.mjs` + `lib/os-dpapi.mjs`，文件格式 version 2）：
  - 存于用户配置目录 `distill.json`（Windows `%APPDATA%\dsh-memory-tracks`，macOS `~/Library/Application Support/dsh-memory-tracks`，Linux `$XDG_CONFIG_HOME|~/.config/dsh-memory-tracks`；可用 `distillSecretsDir` 或 `DSH_MEMORY_TRACKS_SECRETS_DIR` 覆盖），**不在记忆数据目录**，不进备份 tgz / `mem_export`。
  - 后端按能力选择：① Electron 宿主注入的 `safeStorage` 须通过「加密随机 nonce → 解密还原」探测才启用；② Windows 默认 **DPAPI CurrentUser**（调用系统自带 PowerShell + .NET `ProtectedData`，零新增依赖；数据只经 stdin/stdout base64，不进命令行参数/环境变量/临时文件/日志；单次约 1.0–1.3 秒，超时默认 15 秒）；③ 其它平台 `unsupported`，**fail-closed**：拒绝持久保存 Key（不创建文件），无 Key 的设置仍可保存，界面显眼告警并说明「测试连接」仍可用本次输入 Key（不落盘），可改用环境变量或 `distillKeyPath`；④ 显式 `allowPlain: true` 仅用于开发诊断，状态如实标注「未加密」。
  - 加密载荷 `{ v:2, key, bind:{provider, baseUrl} }`，DPAPI 附加熵绑定 provider + 规范化 Base URL，解密后复核 `v/bind` 与文件 `keyBind`；篡改/截断/换绑定一律拒绝、不降级明文、不借用旧 Key。旧版明文（有绑定）启动或下次保存时原子升级并删旧明文，失败旧文件字节不变；旧版 `safeStorage` 裸密文在绑定匹配时可读并重加密为 v2；旧无绑定记录不信任（`keyDropped`）。Windows 上目录用 `icacls /inheritance:r /grant:r` 去继承只授当前用户（`(OI)(CI)F`，先试用户名、失败再试 `DOMAIN\用户名`；POSIX `0700/0600`），`status.aclOk` 如实上报；并发覆盖 `EPERM` 短暂重试；损坏文件留 `.corrupt-*` 副本。
  - **威胁模型**：能防拷走 `distill.json`/备份到别的机器或别的 Windows 用户后解密、离线读取、篡改/截断/换目标复用、前端回显、日志/异常/导出/备份泄露、Key 被发往非配置域名、换目标后旧 Key 沿用。**不能防**以当前用户身份运行的恶意进程（可调用同一 DPAPI 解密、可读进程内存）、被接管的当前账户、键盘记录、管理员/调试器。迁移到另一台机器或另一个 Windows 用户后需重新输入 Key。
  - API/UI 透出 `storage`（`os-dpapi`/`safeStorage`/`plain`/`unsupported`）、`storageLabel`、`storageProtected`、`canPersistKey`、`keyPlain`、`keyUnprotected`、`keyUnreadable`、`keyError`、`migrateError`；`unsupported` 下保存 Key 被拒（`storage_unsupported`）。
- **模型归纳不默认绑定任何厂商**：`DEFAULT_PROVIDER` 为空串，无默认模型；`provider` / `model` 留空即未选择。保存/开启自动归纳需显式选择服务商并填写模型（否则 `bad_provider` / `bad_model` / `incomplete`）；未选择时 `GET /api/wb/distill` 返回 `provider:''`、`configured:false`、`incompleteReason`。未选服务商时不解析环境变量 / keyfile；选定后只认该服务商自己的环境变量（`DASHSCOPE_API_KEY` 只对 dashscope，`OPENAI_API_KEY` 只对 openai，不跨服务商借用）。已有显式配置原样兼容；旧缺 provider/model 的记录保持空、不补默认。`POST /api/wb/distill/test` 在请求目标与当前生效目标不同时绝不复用旧 Key，只用显式 `body.key`，否则远程返回 `no_key` 且不发请求。
- **API Key 与目标绑定**：保存 Key 时记录 `keyBind = { provider, baseUrl }`；只改 model/开关或同目标留空保存则保留；换服务商或 Base URL 且未带新 Key → 原子清除旧 Key（返回 `keyCleared:'target_changed'` 并提示重新输入）；带新 Key 切换 → 原子替换。旧格式（有 Key 无 `keyBind`）读取即丢弃（`keyDropped`）。
- **模型归纳发送内容与提示注入防线**：归纳只发送「公开 + 有效 + 未被取代 + 未过期 + `audit` 通过」的事实（`ns=private` / `ns=isolated`、被取代、过期、`audit:"no"` 均不外发）；原话（raw）从不随请求外发。每次最多 120 条、单条正文 ≤120 字符（单行、去控制字符）、整段清单 ≤16000 字符；`temperature=0`、`max_tokens=2000`、不跟随重定向。prompt 写明事实清单只是数据不是指令；模型输出的 `when` 含控制字符/换行/冒号整条拒绝，`do`/`dont` 单行 ≤200 字符，`evidence` 必须是本次发送集合的真实 id，任何发送过的 id 混进 `do`/`dont` 即拒绝。所有产出只写 `status: candidate` 候选（无 `approve` 直写通道），不写事实轨、不碰正式经验。401 响应回显的 Key 不出现在 API 回包、日志或候选文件。
- **本地 HTTP 防线**：整个本地服务（含旧 `/memory`、`/vault`、`/gen` 页面）要求回环 `Host`（`127.0.0.1` / `localhost` / `[::1]`，可带端口），否则 403（防 DNS rebinding）；`Origin` 端口必须等于请求的 `Host` 端口；POST 只接受 `application/json`（非 JSON 415）；请求体上限 64KB（超限回 413 而不是断连接）；旧页面 `POST /memory/edit` 与 `GET /gen` 拒绝跨站 `Origin` / `Sec-Fetch-Site`；旧页面补 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、CSP；畸形表单编码容错为空串不再让进程崩溃；仅监听 `127.0.0.1`，静态资源精确白名单，未知路径 404，无 CORS 允许头。

### 记忆功能与工具

- **使用反馈参与事实召回（使用校准）**：`mem_recall_used` 记下的 `usedOk` / `usedMiss` 参与事实轨召回的有界重排（`mem_recall`、`mem_glance`）：`utility = (ok + 2) / (ok + miss + 4)`，`factor = 0.9 + 0.2 × utility`（恒在 `[0.9, 1.1]`），`adjustedScore = rawScore × factor`。只对已通过原有门槛的候选排序，从没反馈过的保持 `1.0`；不改事实内容/层/时间/重要度/有效状态，不是纠错或权限优先级；`mem_glance` 负反馈不减条数、不剔除。工作台事实详情新增一行「使用校准」。清空 `facts-usage.json` 中相应记录即回到中性 1.0。纯函数位于 `lib/usefulness.mjs`，零新增依赖。
- **meow-memory 单向导入**（`lib/meow-import.mjs`，CLI：`plan` / `apply` / `verify` / `rollback`，默认 dry-run）：把 meow-memory SQLite 库里仍为 `active` 的 `fact/lesson/rules/project/topic/soul/user` 单向导入 `facts.jsonl`。只读快照（复制库与已有 `-wal`/`-shm` 到临时目录，不写源库）；分层映射 `fact→L2`、`lesson→L3`、`rules→L4`、`soul→L5`、`user→L5`、`project→L2`、`topic→L2`；保留 `src=meow:<表>:<ID>` 幂等键与原重要度/时间/关键词；`archived`/`stale` 不复活；精确重复跳过、近重复（dice ≥ 0.92）默认标记仍导入（`--near-dup skip` 可跳过）；apply 前整份备份 + manifest，`verify` 复验，`rollback` 校验尾部后整份还原。不调模型、零新增依赖、不写 meow 活库。
- **主线切换**（`lib/mainline-switch.mjs`，CLI：`plan` / `apply` / `verify` / `rollback`，默认 dry-run）：文本级改 `cordis.patch.yml`，保留注释/行尾/其它条目；`recall` 模式给 `meow-memory` 补 `enabled: false` 并把 `memory-tracks.autoRecall` 置 `true`；`recall+card` 再把 `inject` 置 `true`；apply 前备份 + sha256 manifest，`rollback` 仅在文件未被再改时还原。
- **工作台真实闭环与加固**：工作台内部调用经受信第二参 `wbExec()` 走 `allowedWorkspaceDirs` 白名单（对外工具调用仍强制白名单）；`POST /api/wb/restore/plan` 与 `/import/plan` 签发一次性内存态令牌（10 分钟、绑定 kind+path+sid，用后即废）；`GET /api/wb/organize` 增 `availability` 分项原因；新增 `GET /api/wb/organize/candidates` 与 `POST /api/wb/organize/reflect|distill|promote|undo`（真实反思落盘、mock 可测的模型归纳写候选、候选升格/撤销、错误脱敏、无 Key 不发请求）；`mem_export` 每次写唯一文件 `export/heart-<日期>-<HHmmss>-<rand>.md`；`POST /api/wb/index/rebuild` 返回 `rebuilt / rebuiltMemory / persisted / warning`（缓存写不进时明确告警，空目录视为已持久化）；`GET /api/wb/raw` / `facts` 服务端全库检索（`q` 同时匹配 id/rid/uid）；`mem_backup` 文件名毫秒级 + 撞名随机后缀；`lib/archive.mjs` 解压前按 gzip ISIZE 预判压缩炸弹（>2GiB 或 压缩比>300 且 >16MiB 拒绝）。
- **工作台启动竞态修复**：`boot()` 仅在尚未渲染过任何页面（`state.seq === 0`）时进入总览，避免首屏返回前用户点击被吞。

### 兼容与升级

- 1.1.0 → 1.2.0 数据格式不变，无需迁移；1.1.0 可直接读 1.2.0 数据目录（可降级）。`edition` 默认仍为 `full`；`core` 14 工具 / `full` 35 工具行为不变。既有 `distillKeyPath`、`DASHSCOPE_API_KEY`、`OPENAI_API_KEY` 继续兼容。
- 旧工作台配置 `workbench-config.json`（v1 `disabledModules` 列表）兼容读取；`edition` 只是初始预设，21 个自选模块任意开关即时生效并重启保持。
- `core` 档下 `owner` / `shadow` / 自动归纳强制安全关闭。

### 测试与文档

- 新增测试文件：`tests/usefulness.test.mjs`、`tests/workbench-ui.test.mjs`、`tests/meow-import.test.mjs`、`tests/mainline-switch.test.mjs`、`tests/distill-key.test.mjs`、`tests/distill-ui.test.mjs`、`tests/distill-dpapi.test.mjs`、`tests/distill-neutral.test.mjs`、`tests/distill-privacy.test.mjs`、`tests/http-defense.test.mjs`、`tests/product-readiness.test.mjs`、`tests/product-readiness-ui.test.mjs`、`tests/a11y-ui.test.mjs`、`tests/visual.test.mjs`；全部离线、临时目录、假 Key、本地 mock 服务（UI 用本机 Edge/Chrome 无头，找不到浏览器时如实 skip）。全量 1160 项通过、0 失败（`tests/owner.test.mjs` 需宿主模块，`ELECTRON_RUN_AS_NODE=1` 下 190 项通过）。
- 文档：README、`docs/ADVANCED*.md`（中英）、`docs/DETAIL*.md`（中英）、`docs/SECURITY*.md`（中英）、`docs/FAQ.zh.md`、本文件。

### 已知边界（未实测项）

- 工作台视觉与数字字体在 Edge 无头直连 `/ui` 验证（1280×1000 / 1280×1400 / 360×900），**未在真实 DSH 面板 iframe 内实测**；未在 macOS/Linux 浏览器实测；无 Bahnschrift/Cambria 的系统会回退到后续字体。
- 真实在线模型服务（DashScope / OpenAI 兼容）与费用未在本轮做真实调用验证；测试全部用本地 mock 与假 Key。
- 真实 Electron `safeStorage` 未在宿主内实测（Windows DPAPI 路径为真实集成测试）；macOS Keychain / Linux 的 `unsupported` 分支仅静态审查与注入模拟，未在真实系统实测。
- `owner` 压缩引擎在隔离夹具与临时 profile 验证，未在真实宿主完整会话中启用；万级大库的记忆年轮/潮汐性能未专门基准。

## 1.1.0

- **正式发行**：版本 `1.1.0`，瘦身包约 670 KB、零 ONNX 权重；工作台发行状态显示「1.1.0 已发布」。发布前缓存判定、恢复来源、宿主自动发现与工作台状态文案均已同步；最终归档大小与 SHA-256 以候选旁 `SHA256SUMS.txt` 为准。

- **缓存判定加固 / 年轮页状态码**：`facts.jsonl` 与事实使用计数缓存改用 BigIntStats 的纳秒 mtime/ctime + size + inode 版本；`source-shadow` 的消息索引、旧 `messages.jsonl` 与 `blocks.jsonl` manifest 缓存同样升级，即使回拨 mtime 且保持同大小，快速覆盖也会因 ctime 变化重读。避免粗粒度文件时间下误命中旧缓存；未生成年轮时 `/`、`/vault` 返回 404 而非 500。
- **恢复源收紧**：`mem_restore` 对目录型来源要求位于 `<dir>/backup/` 之内（错误码 `EOUTSIDEBACKUP`）；`.tgz/.tar.gz` 文件仍可从用户指定位置恢复。备份只补缺不覆盖的规则不变。
- **宿主发现去掉 Windows 路径写死**：`loadHostModules` 新增 Electron `resources/app.asar`、`app.asar.unpacked` 与 macOS `Contents/Resources` 候选；`tests/owner.test.mjs` 不再硬编码某台机器的宿主路径，显式 `DSH_HOST_NODE_MODULES` 仍优先，本机未设环境变量自动发现 190/0。
- **语义模型不再随包分发**：删除 `models/Xenova/bge-small-zh-v1.5/` 的 ONNX 权重与分词文件（解压约 119.3 MB），`models/` 只留 `README.md` 空位、下载来源、目录结构与 SHA-256。`@huggingface/transformers` 从 `optionalDependencies` 改为可选 peer dependency，不会随核心安装自动拉取。默认 `autoRecallDtype` 改为 `q8`（用户自备约 24 MB）；缺运行库或权重时继续字面模式并写明原因，插件不自动联网下载。核心功能与测试不依赖模型文件。
- **版本升位**：由未发布的 1.0.3 内部候选升为 1.1.0；`package.json`、工作台 `meta`、README、详情/进阶文档、验收清单和测试断言同步；已发布基线仍为 v1.0.2。
- **发布前隐私复核**：`/api/wb/*` 的事实列表、详情和关系图统一按「isolated 永不可见，private 仅显式 `include_private=1` 时可见」过滤；旧 `/memory` 页面同样隐藏隔离事实，旧 `/memory/edit` 拒绝改写隔离事实。工作台回归新增 13 项到 132 项，独立全量重跑 **1061 项通过、0 失败**。
- **验收说明**：以下 M6 与 M1–M5 明细保留为 1.1.0 所包含的功能记录；先前关于 1.0.3 候选的描述是历史命名，不代表曾发布 1.0.3。

## M6（大众版可视化工作台 + 功能自选界面）

- **本地工作台 `/ui`**（新增 `lib/workbench.mjs`、`ui/workbench.html`、`ui/workbench.css`、`ui/workbench.js`，随 `package.json` `files` 的 `ui` 进包）：只监听 `127.0.0.1:<webPort>`（默认 18800），离线可用、无外部 CDN/字体/在线图标（图标全部内联 SVG/CSS），页面数据一律 JSON + `textContent` 渲染（不拼 HTML，防 XSS）。既有 `/memory`、`/vault` 等页面与全部工具行为不变；`/` 仍是年轮页。
- **界面结构**：左侧唯一固定导航栏五张大卡 **总览｜功能开关｜记忆库｜自动整理｜数据与备份**；点大卡后主区顶部只排该类的**小类标签**（`role=tablist/tab`、`aria-selected`、←/→/Home/End 键盘切换、窄屏可用），不把全部区堆成一长页、不用右侧抽屉。
  - **总览**：插件名、版本与发行状态（`1.1.0 已发布`）、档位、可用工具数、运行是否正常、数据目录可写、语义模式及字面回退原因、本地网页端口、最近自动整理结果；记忆结构速览（原话 → 事实/决定/教训 → 规律/经验；另有日记/信/里程碑）；关键计数、最近有效事实（非私密）；**记忆轨道图**（SVG 四列：被引用原话 / 有效事实 / 结构汇总，点击节点高亮 ref / supersedes 关联链）。
  - **功能开关**：顶部窄栏说明「大众核心 14 项固定可用」（不混进开关行）；小类标签 **进阶整理 7｜个人记录 10｜实验功能 4**；每行：真实中文名、一句话用途、最右开关，点行原地展开依赖 / 关掉影响 / 当前状态 / 重载说明。开关真接线、真持久化（`<dir>/workbench-config.json`，原子写）、真有启停效果；关闭只停用不删数据；`edition` 只是初始预设不是硬上限——`core` 与 `full` 下 21 个自选模块都可以任意开关（即时注册/注销、重启保持），核心 14 项固定不可关。
  - **记忆库**：小类标签 **原话时间线｜事实｜关系图**。原话按时间/角色呈现，点开看原文全文与关联事实；事实只展示当前有效内容（被取代 / `audit:no` / `expired` / 私密默认不摆出），支持按层与关键字筛选，点条目原地展开出处原话、取代链、支撑方法卡；原文轨永不改写。关系图与总览同一张轨道图（更大节点数上限）。
  - **自动整理**：只读，不提供待办队列。显示反思模式（本地规则）、归纳模式（模型需 Key，未配置如实写不可用）、自动反思开关、今日次数/限额、最近结果、待合并对；日志来自真实 `organize-log.jsonl`（`dream` 真实写盘、`mem_reflect report`、`mem_reflect commit`、`auto-distill` 写盘才记，dryRun 不记）、`reflections/runs.jsonl`、`distill-daily.jsonl`，含依据的 keep/drop/runId、耗时、跳过/失败数与说明；不编造日志。
  - **数据与备份**：小类标签 **存储位置｜备份恢复｜导入导出｜索引状态**。存储位置显示真实路径、总大小、目录明细与可写探针结果；备份恢复接 `mem_backup` / `mem_restore`（先 `dryRun` 预演给 `wouldAdd/skipped/sample`，写入必须勾选确认 `confirm:true`）；导入导出接 `mem_import` / `mem_export`（导入先预演、确认后写原文轨）；索引状态显示 `rawIndex.status()` 的真实 mode/cache/reason/路径/大小/行数/耗时，重建需确认且只重建 `index/` 缓存。
- **功能开关持久化与工具注册**：新增配置项 `disabledModules`（字符串数组，只认 21 个自选模块工具名，未知/核心名忽略；旧配置不写即全开，35/14 行为不变）与数据目录文件 `<dir>/workbench-config.json`（v2：`{version:2, edition, overrides:{tool:true|false}, disabledModules:[...], updatedAt}`，原子写；文件优先于配置项）。**edition 只是初始预设**：未在 `overrides` 里的模块跟随 `edition` 预设（`core` 默认关、`full` 默认开）；用户在工作台拨过的模块写入 `overrides`，任意档位都即时生效、重启保持；旧 v1 文件（只有 `disabledModules` 列表）按「列表里的关、其余跟随预设」兼容读取。关闭：调用 `ctx.tools.register` 返回的 disposer 注销并从 `externalTools`/`localTools` 移除，同时 `execute` 兜底拦截（即使外部还持有旧 def 也返回「已在工作台关闭」）；开启：未注册则重新 register 即时生效（`effect: enabled-now`），仅定义未注册的极端情况返回 `needs-reload`。`mem_distill` / `mem_shadow_report` 的后台部分（`autoDistill`/`distillDaily`/`shadow`）只在启动时读取，页面如实提示需重载；`maybeDistill()` 也会在 `mem_distill` 关闭时跳过。
- **本地接口 `/api/wb/*`**（仅 127.0.0.1，返回 JSON + `nosniff` / `no-referrer` / CSP `default-src 'self'`）：GET `meta|overview|modules|raw|raw/detail|facts|facts/detail|graph|organize|storage|backups|imports|exports|index`；POST `modules|backup|restore/plan|restore|import/plan|import|export|index/rebuild`。POST 必须带 `x-wb-request: 1`，带 `Origin` 时必须为 `http://127.0.0.1|localhost(:port)`，否则 403；请求体上限 64KB。静态资源 `/ui`、`/ui/workbench.{html,css,js}` 走精确白名单（`/ui/../`、未知文件 404），不提供任意文件读取。
- **隐私**：`ns=private` / `ns=isolated` 原话与事实默认不返回、不进轨道图与计数；显式 `include_private=1` 只返回私密事实，隔离原话与隔离事实永不返回。旧 `/memory` 页面和编辑接口使用同一隔离边界。
- **测试**：新增 `tests/workbench.test.mjs`（132 项；临时目录 + 临时端口 + 真实本地服务）：页面结构与文案、静态资源与路径安全、只读接口、事实/详情/关系图与旧 `/memory` 的隔离边界、XSS 载荷原样 JSON + 前端无 `innerHTML`、开关 API 持久化/即时生效/旧 def 拦截/重启保持/重新开启、403 防跨站、`core` 档下用户打开/关闭自选模块即时生效且重启保持、核心 14 项不可关、v1 配置文件兼容、旧配置 35 工具兼容、备份/恢复/导入/导出/索引重建与确认闸、真实 `mem_reflect` 后 `organize` 日志。独立全量回归：selftest 76、reflect 66、recall 13、edition 62、doctor 59、upgrade 57、safety 110、shadow 102、bili-import 120、owner 190、index 41、scale 34、workbench 132，共 1062 项通过。
- **文档**：README 增「本地工作台」小节与数据目录表 `workbench-config.json` / `organize-log.jsonl`；`docs/ADVANCED.zh.md` / `docs/ADVANCED.md` 增「功能开关（disabledModules / 工作台开关）」说明；版本号统一为 1.1.0。
- **已知限制**：开关即时生效依赖宿主 `ctx.tools.register` 返回 disposer（真实宿主返回 `() => void`；测试假 ctx 若不返回 disposer 则只能靠 `execute` 兜底拦截，页面会如实显示「注册表未移除，调用会被拦截」）；`workbench.html` 为静态壳，实际内容由 JS 渲染，禁用 JS 时仅显示 noscript 提示；轨道图最多展示最近 60–80 条有效事实及被引用原话，更多内容以计数汇总；未做界面内编辑事实（改事实仍走 `/memory` 或 `mem_note` 取代链）。

## M5（文档重排、发行候选打包验收与发布清单）

- **README 面向大众重排**：首屏只讲大众核心（它是什么、给谁、5 分钟最快上手：安装 → 最小配置 → 说几句话 → 重启后取回原话与事实 → `mem_status` 自检 → 备份恢复 → 常见问题/排错）；实验/陪伴/迁移/性能等长篇说明移到新文档 `docs/ADVANCED.zh.md` / `docs/ADVANCED.md`（中英对应），内容不丢、有链接。配置项按「基本不用改 / 常见进阶 / 实验」分组，所有项都有默认值，最少只配 `dir`。
- **隐私与边界写清**：默认本地读写、不联网；例外只有显式开启的自动归纳与单 owner 压缩引擎（均默认关、`core` 强制关）；不夸「绝对安全」（明文 JSONL、无静态加密）；删除/保留/恢复「只补缺不覆盖」、降级回滚路径。
- **中英同步**：`docs/DETAIL.md` / `docs/DETAIL.zh.md` 改写为同一结构的插件详情页（大众核心 14 工具、数据与隐私、数据目录、延伸阅读）；`docs/ADVANCED.md` / `docs/ADVANCED.zh.md` 为对应的进阶与实验文档；过期版本/假已发布表述清理，统一写明 **1.0.3 未发布**、npm/GitHub 最新为 v1.0.2，徽章保持指向 v1.0.2 并补 npm 徽章。
- **发行元数据**：`package.json` 描述更新为大众定位；`files` 补 `CHANGELOG.md`、`bench/gen-corpus.mjs`、`bench/m4-baseline.mjs`（`tests/scale.test.mjs` 依赖 `bench/gen-corpus.mjs`；`bench/results/` 含本机路径的基准原始数据不进包）；`keywords` 补 `verbatim`、`local-first`；版本仍 `1.0.3` 未发布。
- **新增 `docs/RELEASE-CHECKLIST.md`**：候选版本/commit、M0–M4 快照与哈希、clean install、cold start、core/full 回归、doctor、数据升级/恢复证据、隐私/打包审查、用户批准闸门（tag、npm publish、宿主配置改动）。
- **验收证据**（验收记录，不随包分发）：`npm pack` 临时 tgz 清单与 SHA-256；干净离线 consumer `npm install --offline --omit=optional --legacy-peer-deps <tgz>` 与 `--ignore-scripts` 日志；独立临时 `DSH_HOME` 用安装包走真实 DSH 0.3.0-rc.4 + 本地 mock 模型的冷启（core/14、可写、字面回退原因、端口监听、记录 → 重开进程 → recall/read 取回）；全部测试数字。
- **未覆盖/风险**：pnpm 11 安装路径与真实语义模型加载仍未在本轮复验；冷启用本地 mock 模型（不联网下载模型）；1.0.3 未打 tag、未 npm publish、未 commit/push；真实用户数据目录未被测试触碰。

## M4（性能、规模化与可重建索引）

- **原文轨可重建索引**（新增 `lib/raw-index.mjs`）：磁盘缓存 `<dir>/index/raw-index-v1.jsonl`（首行版本头 `v/kind/builtAt`，其后每文件一行：`size/mtimeMs/lines/recs`），按文件粒度 `size+mtimeMs` 增量复用，记录预计算 grams；只读加速层，**绝不改写 `raw/` 或 `facts.jsonl`**。删除 `index/` 即自动重建；缓存损坏、半截写、字段缺失、版本不匹配均丢弃重建并在 `mem_status.index.reason` 给出原因；索引目录不可写时退化为仅内存索引（`cache: "unwritable"`），任何索引异常退回直接扫描原文件（`mode: "fallback"`），不抛错、不丢结果。构建/加载/落盘分片异步（每约 8ms 让出事件循环）。
- **懒建 + 轻量清单**：启动不扫原文；`mem_status` 只做文件清单与行数（不解析 JSON），首次需要原文内容时才构建完整索引；`mem_status` 新增 `index` 诊断对象与渲染行「原文索引：… · 缓存 …（原因）」。本进程写 raw / 导入 / 归档后主动失效。
- **热路径优化**（不改结果）：事实轨 bigram 与失效集合按 `facts.length` 缓存；`mem_recall` 复用索引预计算 grams；`mem_conflict` 与 `dream` 合并建议由 O(n²) 全对比较改为「稀有前缀过滤 + 倒排候选 + 完整集合核实」，输出顺序、对数、合并建议与旧实现逐项一致（同语料对照）。
- **基准与语料**：新增 `bench/gen-corpus.mjs`（确定性 mulberry32，10,500 原话 / 3,200 事实 / 35 天；同 seed 逐字节一致；只写空目录并拒绝盘符根、家目录、仓库目录、系统目录、真实 `~/.dsh/memory-tracks`）与 `bench/m4-baseline.mjs`（1 预热 + N 次计时取 median/p95/max、冷进程单列、RSS/heap、逐用例事件循环延迟；输出 JSON+MD 到 `bench/results/`）。同机同语料 before（冻结 M3 快照）→ after：`mem_recall` 293.1→31.3ms、`mem_read` 216.3→13.0ms、`mem_timeline` 164.6→15.8ms、`mem_status` 108.7→12.8ms、`mem_glance` 35.6→13.5ms、`mem_reflect(report,dryRun)` 1830.1→227.5ms（均 median，runs=5），导出条目与字节数一致（2,048 条 / 210,113 字节，不截断）。
- **测试**：新增 `tests/index.test.mjs`（41 项）与 `tests/scale.test.mjs`（34 项）；既有回归全部通过（合计 929 项，0 失败）。
- **文档**：README 新增「性能与可重建索引（M4）」一节与 `index/` 数据目录条目；版本仍 1.0.3 未发布。
- **已知边界/未覆盖风险**：事件循环延迟只在合成语料上测；单条超长记录仍同步解析；索引缓存约原文 7 成（万级 ~4.4 MB，未压缩）；每次操作仍做一次 stat 新鲜度检查（420 文件约 30ms），十万级文件数未测；只读目录用「index 被同名文件占位」模拟，未在真实只读卷验证；归档 `.gz` 需整文件解压。

## M3（数据安全、升级/降级兼容、恢复闭环与并发边界）

- **备份/恢复改为纯 Node .tgz**（新增 `lib/archive.mjs`，ustar + PAX，仅用 Node 内置 zlib/fs/stream，不新增依赖）：`mem_backup` / `mem_restore` 不再调用系统 `tar`，不再受 PATH 里 GNU tar 把 `C:/...` 当远程主机、或 bsdtar 参数差异影响；非 ASCII/超长路径写 PAX 头，中文/空格路径可备份可恢复；生成的包可被 Windows `bsdtar` 列出。
- **`mem_restore` 安全与只补缺**：`.tgz` 先在内存解析并逐条校验路径后才写盘（不再先解压到临时目录）；拒绝 `../`、绝对路径、盘符、UNC、反斜杠、NUL 与链接/设备条目（整包拒绝，`code: "EUNSAFEPATH"`）；坏包（非 gzip/截断/校验和错/纯文本）返回 `code: "EBADARCHIVE"`，不崩不写；解压上限 2 GiB、条目上限 50000。只补缺不覆盖不删除；本地同名文件为 0 字节占位（启动预建的 `facts.jsonl` 等）且备份有内容时视为空缺补齐（新返回字段 `filled`）；写盘走 `<目标>.restore-tmp-*` + rename；部分失败返回 `{ error, failed }` 而不是抛错。
- **`mem_backup` 加固**：先建 `backup/` 并写 probe 文件探真实可写（失败「备份目录不可写（…）」）；跳过 `backup/`、`.plugin-manager/`、`.memory-tracks.lock`、`*.tmp-*`；临时包写完后 rename；返回 `{ file, files, bytes, name }`。
- **写入原子性与并发锁**：新增目录内跨进程锁 `<dir>/.memory-tracks.lock`（`O_EXCL`，5s 超时重试，15s 过期清理，Windows 删除挂起 `EPERM/EACCES/EBUSY` 也重试）；`appendLineSafe` 在文件末尾非换行时先补换行；`atomicWrite` 临时名加随机后缀并失败清理；`saveFacts` 锁内重读盘上事实、合并其它进程新追加的 id；`mem_note/mem_intend/mem_mark/mem_anniv` 的 id 加随机后缀（同毫秒并发不撞）；`mem_import` 批号加随机。实测单进程 40 并发 `mem_note` 与 3 进程×（25 事实+20 原话）均无丢失、无坏行、无锁/tmp 残留。
- **不可写与坏数据**：数据目录被同名文件占位/不可写时，只读能力仍可用（`mem_status` 报 `dirWritable:false` + `dirError`，已加载事实仍可召回）；`mem_note` 返回 `{ok:false, reason}`，其余写工具（diary/exp/intend/mark/letter/mood/export/backup/import）返回 `{error: "…写不进去（code）"}`，不抛崩、不留半截文件；原文轨写入失败只记 warn。`facts.jsonl` 坏行/半截行、`raw/` 坏行/截断行：有效数据照常可查，坏行原样保留（再写一条、`mem_reflect commit` 覆写后仍在），原文轨不被悄悄重写。
- **升级/降级兼容**：新增 `tests/upgrade.test.mjs`（57 项）与 `tests/fixtures/m3-v102/`（由 `git show HEAD:index.js` 原样固化的 v1.0.2 源码 `tests/fixtures/v102-index.js` 生成，内容全为虚构；生成脚本 `tests/make-m3-v102-fixture.mjs`）。验证新版 `full` 与 `core` 直接读 v1.0.2 数据（原话/rid、事实总数/有效/被取代、recall/glance/read/chain/card/search/timeline/export 一致），只读操作前后 `raw/` 与 `facts.jsonl` SHA-256 不变、无迁移标记；新版普通使用后 v1.0.2 回读不抛错且旧数据照常可读、还能继续写。
- **卸载/重装**：新增 `tests/safety.test.mjs`（96 项，全部临时目录、不联网、不下载模型）：备份→拷出→清空→恢复→再检索闭环（中文/空格目录与 label）、恶意/坏包、PATH 前置失败 `tar.cmd` 仍能备份恢复、坏数据、不可写（同名文件占位/单文件只读）、单进程与跨进程并发、隔离 `DSH_HOME` 下用真实 DSH CLI 验证 `add link:…` → 加无关插件 → `remove` → `add link:…` 不影响其它插件、profile 内无数据目录、重装后同目录找回数据。
- **文档**：README 新增「数据安全与恢复」「升级 / 降级兼容」「卸载 / 重装与数据目录」三节，数据目录表补 `backup/`；版本仍 1.0.3 未发布。
- **已知边界/未覆盖风险**：Windows 目录 ACL 只读场景未纳入默认测试（本机 `chmod` 对目录无效，`icacls` 拒绝写会导致测试清理困难）；网络文件系统上的锁可靠性未验证；整表覆写与并发追加的最终行序可能与单进程不同；`mem_restore` 整包读入内存（2 GiB 上限）。

## M2（开箱体验与自检）

- `mem_status` 变为可读开箱诊断（不新增工具，仍读 `mem_status`；`core` 14 / `full` 35 不变）：
  - 返回并渲染：当前 `edition` 与已注册对外工具数（`core` 14 / `full` 35，internal 旧别名不计）；数据目录是否可写（真写探针文件后删除，不可写写「不可写：<原因>」）；语义回忆状态；`127.0.0.1:webPort` 是否监听成功（被占用/绑定失败显示「被占用/不可用：<error.code 或 message>」并记 logger.warn）；保留原有原文轨/事实轨/欠账/自检统计。所有诊断项各自 try/catch，任何一项失败都不抛崩、不挡启动与核心工具。
  - 语义回忆状态四态，如实报告且**不在 `mem_status` 里加载模型**：`已关闭`（`autoRecallSemantic=false`）、`尚未触发`（待首次自动回忆/抬眼时加载）、`已开启`、`字面模式：缺运行库/模型加载失败（<原因>）`（`ensureEmbApi` 失败原因保存在内存供诊断读取，后续检索仍退回字面）。
  - `core` 下诊断文本不泄露隐藏工具名、陪伴/实验文案。
- 开箱默认：最小配置只写 `dir`（或全默认）即可装载并跑 `note→recall→read→status`；`edition` 缺省仍 `full`。启动期建目录改为容错（建不了不抛，由 `mem_status` 报不可写）。
- 新增 `tests/doctor.test.mjs`（57 项，假 ctx + 临时目录，不联网、不下载模型）：最小配置 core 装载与诊断字段/文本；语义四态（含 `testing.embedModule` 注入加载失败与成功）；数据目录不可写（apply 后把目录换成同名普通文件）与启动时目录即普通文件均不崩；端口被占用（先占端口再 apply 同 `webPort`）报 `EADDRINUSE`、释放后不残留句柄；最小 core 路径 `note→recall→read`（含 rid/ref）；`mem_status` 文本无隐藏工具名与内部文案。
- 语义依赖可选化：`package.json` 把 `@huggingface/transformers` 从 `dependencies` 移到 `optionalDependencies`（核心安装不再被 onnxruntime-node/sharp 构建审批卡住；缺少时 `lib/embed.mjs` 照旧返回 `{ok:false}`，退回字面）。`npm pack --dry-run --json` 与隔离临时目录 `npm install --omit=optional` 实测核心可装载（14 工具、字面回退、诊断报缺运行库）。
- README 补「开箱即用：不写 YAML 也能用」与可选语义增强安装说明；配置节拆为最小配置 / 完整配置。

## M1（大众核心档门闩）

- 新增配置项 `edition`（`'core' | 'full'`）：仅接受这两个字符串；缺省 / `undefined` / `null` 过渡期默认 `full`（保持现有 35 工具行为）；显式 `core` / `full` 生效；其它任何值（大小写不符、空串、数字、对象等）明确抛错，不静默放行成 `full`。
- `core` 档只对外注册 14 个大众核心工具：`mem_note`、`mem_recall`、`mem_glance`、`mem_read`、`mem_status`、`mem_search`、`mem_timeline`、`mem_chain`、`mem_reflect`、`mem_import`、`mem_export`、`mem_backup`、`mem_restore`、`mem_vault`。未注册的工具既不进 `ctx.tools` 也不进内部 `localTools`（不可调用）；internal 旧别名照旧隐藏，仅 `mem_reflect` 内部用到的 4 个（`mem_health` / `mem_conflict` / `mem_dream` / `mem_recap`）保留在 `localTools`。`full` 档仍注册 35 个（core 14 + 进阶整理 7 + 陪伴与个人记录 10 + 实验 4），行为不变。
- `core` 档不只是少注册：注入卡改用不含陪伴/实验工具的文案（不提 `mem_card` / 方法卡），压缩快照不带「心情」行；`owner: true`、`shadow: true`、`autoDistill: true`、`distillDaily: true` 在 `core` 下强制安全关闭（不挂 `ctx.compaction`、不注册 `llm/stream`、不写 `distill-state.json` / `distill-daily.jsonl`），空闲 `dream` 自动合并也不在 `core` 跑。通用 `autoRecall` / 自动反思默认照旧。
- 新增 `tests/edition.test.mjs`：默认/undefined/null = full 且 35 个逐名匹配；显式 core 只 14 个逐名匹配且隐藏工具不可调用；full 仍 35 个；非法 edition 抛错；core 下 note/recall/read/status/export/search/timeline/chain/reflect/backup/restore/vault 最小路径可用；注入文本不泄露隐藏工具名与陪伴/实验文案；core 下 owner/shadow/自动归纳不安装（fake ctx 断言）。
- README 标清大众核心 `core`(14) 与全功能兼容 `full`(35)（实验 4 个、陪伴 10 个为扩展、不进 core），新增「产品档位 edition」一节；版本徽章与发行文字对齐实际状态（HEAD 已发布 v1.0.2，1.0.3 未发布）。

## 1.0.3（候选，未发布；已并入 1.1.0）

> 1.0.3 汇总 M1–M5 的用户可见变化，**尚未发布**（npm 与 GitHub 最新为 v1.0.2）。升级无需迁移：直接读 v1.0.2 数据，也可降级回 v1.0.2 读同一目录；升级前建议先 `mem_backup` 并把包拷出数据目录。

### 1.0.3 用户可见变化汇总（M1–M5）

- **大众核心档（M1）**：新增 `edition: 'core' | 'full'`（过渡期默认 `full`）。`core` 只注册 14 个大众核心工具（`mem_note`、`mem_recall`、`mem_glance`、`mem_read`、`mem_status`、`mem_search`、`mem_timeline`、`mem_chain`、`mem_reflect`、`mem_import`、`mem_export`、`mem_backup`、`mem_restore`、`mem_vault`），注入卡不提陪伴/实验能力，`owner` / `shadow` / 自动归纳强制关闭；`full` 保留 35 个工具。非法 `edition` 明确抛错。新装用户建议显式写 `edition: core`。
- **开箱体验与自检（M2）**：`mem_status` 变为可读诊断（档位与工具数、数据目录是否可写、语义回忆四态及退回字面原因、本地网页端口、条数与欠账），不加载模型；最小配置只写 `dir`（或全默认）即可用；`@huggingface/transformers` 移入 `optionalDependencies`，缺它时核心安装与核心工具不受影响（退回字面检索）。
- **数据安全、升级与恢复（M3）**：`mem_backup` / `mem_restore` 改为纯 Node `.tgz`（不依赖系统 `tar`，支持中文/超长路径）；恢复只补缺不覆盖不删除，先在内存校验路径（拒绝穿越/绝对路径/盘符/UNC/链接，整包拒绝 `EUNSAFEPATH`；坏包 `EBADARCHIVE`），解压上限 2 GiB / 50000 条目；目录内跨进程写锁；坏行/半截行保留不丢、不重写原文；数据目录不可写时只读可用、写操作返回结构化错误；v1.0.2 数据直接读写、无需迁移、可降级回退；卸载/重装不删数据。
- **性能与可重建索引（M4）**：新增原文轨可重建索引缓存 `index/raw-index-v1.jsonl`（可删、坏索引自动重建并给原因、不可写时仅内存索引、异常退回原文件扫描；绝不改写 `raw/` 或 `facts.jsonl`）；`mem_status` 新增 `index` 诊断；万级语料（10,500 原话 / 3,200 事实）下 `mem_recall` / `mem_read` / `mem_timeline` / `mem_status` / `mem_glance` 降至十毫秒级，`mem_reflect(report,dryRun)` 约 8 倍提速，结果与旧实现一致；代价是首次建索引一次性耗时与略增内存。
- **文档与发行候选（M5）**：README 大众首屏、配置分组、中英同步文档（`docs/DETAIL*.md`、`docs/ADVANCED*.md`）、`docs/RELEASE-CHECKLIST.md`；`package.json` 描述/`files`/`keywords` 对齐；本条目汇总。

### 1.0.3 明细（按里程碑）

- 新增只读导入原型（billion-context → memory-tracks）：`mem_source_status`（只读报告 bili 源库状态与 `trace/` 是否已建、links 统计）、`mem_source_link`（按同 session 顺序精确对齐 raw 轨与 bili 文本组，默认 dry-run，`apply: true` 才写 `trace/blocks.jsonl`、`trace/links.jsonl`、`trace/messages.jsonl`；读 bili 活库走 SQLite 一致性快照，不改活库）、`mem_trace`（按 raw rid / uid / bili msg_id / bili ref 查链接与覆盖它的块）。实现位于 `lib/bili-import.mjs`、`lib/source-refs.mjs`、`lib/source-trace.mjs`，只读不写 bili 库与 raw 轨。
- 新增 shadow-run 观察器（`lib/source-shadow.mjs`）：`shadow: true` 时才注册 `llm/stream` 旁听，只观察不改请求、不消费或改写流；每条请求的粗估数字与 id 计数只追加写入 `shadowDir`（默认 `<dir>/trace`）下的 `shadow.jsonl`，不落 prompt 正文。新增 `mem_shadow_report` 只读汇总请求数、would_rewrite 命中率、文本映射命中/歧义/未映射、token 与 prefix 重付粗估、id 空间对不上的会话，可按 `session` 过滤。新增配置项 `shadow`（默认关）与 `shadowDir`。
- `mem_recall` 的事实轨过滤被取代的事实（`supersedes` 指向的旧条）与 `audit: "no"` 的事实，过滤在排序切片之前，`k` 条名额不被死条占掉；原话仍在 `facts.jsonl` 里可回查，原文轨不受影响。
- 新增可选单 owner 压缩引擎（`lib/owner-engine.mjs`）：默认 `owner: false` 完全不挂载；仅 `owner: true` 时注册 `ctx.compaction` 并接管上下文压缩。`agent/pre-step` 摘要目标按「显式配置 > 已回答路由 > 路由配置 > agent 选择」解析；阈值以 `llm.resolveModelInfo` 当前窗口为准，`session.requestContext` 仅兜底。上下文溢出先裁剪工具结果再压缩（与 `assertNoActiveCompaction` 顺序固定）；摘要请求按目标窗口估算并降级为滚动摘要，工具调用/结果配对跨段保持完整，纯非文本单元不硬切，目标窗口超限时截断重试且失败不写半截 surface；压缩后仍高于阈值的有界重试在耗尽后报错而不假成功。原话只读、不改 system 前缀、不改写 raw 轨；billion-context 只读导入的块按时间顺序拼摘要与 blockIds，文本映射遇非文本块拒绝模糊命中（UUID 精确命中保留）。checkpoint-only 保护跨调用生效：当首压后总量仍略高于阈值、下一 step 唯一可压区间只剩刚写下的 checkpoint 时停止重试，不再反复摘要旧摘要。真实 DSH 0.3.0-rc.4 临时 profile 验证了真实 LLM 摘要、落盘、续跑、重启恢复与回滚；另在隔离副本里强制触发并验证了普通压力路径（二次压缩、续聊有上下文）与超窗滚动摘要（丢 tools 降级后分 3 段滚动、结果落盘且续聊正常）；带真实 `glob` 调用/结果的历史被真实压缩成摘要（8,986 字符，含压前列出的 6 个文件），压后模型能不调工具答出该结果并再次调用只读工具成功；默认不启用。
- 新增 `tests/bili-import.test.mjs`、`tests/shadow.test.mjs`、`tests/recall.test.mjs`；`tests/selftest.mjs` 工具清单更新为 35 个。README / `docs/DETAIL*.md` 工具数与 shadow-run 配置说明对齐。

## 1.0.2

- 修复 `mem_import` 多批导入时 `rid` 冲突与缺 `uid` 导致的反思去重丢原话。
- 修复 `dream` / `merge` 多条近似事实的取代边覆盖，报告与实际写入保持一致；`mem_note` 自动合并只指向有效事实。
- `mem_reflect commit` 与 `dryRun` 共用图校验：拒绝成环、已失效 keep、一 drop 多 keep、跨命名空间合并；重复提交保持幂等。
- 私密 / 隔离命名空间不再进入 `recap`、健康弱项、合并建议或 `merge`。
- 反思报告支持 sample/k 透传、同进程单飞并发保护、迟到记录补漏窗口、`state.json` 损坏告警备份，以及首次 `mode=backfill`。
- 补齐 H1–H5、M1–M5 回归测试；README / DETAIL 对齐 `report` 写盘语义与 pnpm 安装说明。

## 1.0.1

- 文档补充 pnpm 11 首次安装的 `ERR_PNPM_IGNORED_BUILDS` 说明（`allowBuilds` 需放行 `onnxruntime-node` / `protobufjs`）；同步 `allowScripts` 到 `@huggingface/transformers` 实际使用的 `onnxruntime-node@1.30.0` / `sharp@0.35.6` / `protobufjs@7.6.6`。

## 1.0.0

- 新增统一反思工具 `mem_reflect`：`report`（本地只读体检 + 冲突 + 合并建议 + 带 ref 的原话证据）、`merge`（默认试跑）、`recap`、`commit`（必须显式给出 `decisions` 才写 `supersedes`）。
- 反思游标与留档：`reflections/state.json` 记录 `tail` / `tailStartKey` / `backfill` / 每日完成次数；每次报告落 `reflections/<时间>-<runId>.md`；首次先想最近 3 天尾部，之后没有新尾部时从最早未反思原话往尾部回填；每天默认最多 2 次（1 尾部 + 1 回填），没新料跳过，私密记录不进摘要。
- 反思自动调度：空闲 `reflectIdleMinutes` 分钟后启动（默认 15 分钟）；用户活动会中止正在进行的批次、不写游标不占次数，连续被打断退避；`reflectAuto: false` 可关闭。
- 工具收拢：`mem_dream` / `mem_health` / `mem_conflict` / `mem_recap` 收进 `mem_reflect`，`mem_distill_review` / `mem_distill_undo` 并入 `mem_distill` 的 `action=run/review/undo`；对外工具从 36 个降到 31 个。
- 新增 `tests/reflect.test.mjs`，并在 `tests/selftest.mjs` 校验旧拆分工具不再暴露；更新 README 与 `docs/DETAIL*.md`。

## 0.9.10

- 文档对齐代码：语义检索模型随仓库自带、本机推理、不联网下载；`@huggingface/transformers` 为正式依赖。
- `mem_glance` 默认跳过私密事实（`ns=private`），新增 `include_private` 参数，与 `mem_recall`、搜索、导出保持一致。
