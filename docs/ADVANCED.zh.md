# 进阶与实验（dsh-memory-tracks）

> 面向想用 `edition: full` 的进阶用户、自用配置与实验能力。普通用户只需要看 [README](../README.md) 的「5 分钟最快上手」。本文与英文版 [ADVANCED.md](ADVANCED.md) 内容对应。

### 留页压缩引擎与本地对话库

`dsh-memory-tracks` 的专属压缩引擎叫**留页**（PageKeeper）：工作台与日志显示「留页压缩引擎」，不再用容易和宿主官方 `compaction-basic` 混淆的泛称。协议层 `backend.id` 仍是 `memory-tracks-owner`，旧状态文件与 API 兼容；名字变化不等于新增一个压缩器。

- **近期原样留着**：`ownerKeepTurns` 默认 `6`，按「对话轮」计数——同一轮里连发的几条真人消息（中间没有助手回复）合并为一轮，其他渠道 `cli` / `ui` 或旧日志缺 `source` 也照常识别。普通压力压缩只把倒数第 6 轮之前的内容折成 checkpoint；最近 6 轮及其完整回答、工具调用与结果都留在模型上下文。不足 6 轮时普通压力宁可不压，不吞掉仅有的近期对话；设 `0` 关闭按轮保护，回到原 token 比例策略。
- **紧急时如实降级**：真实上下文溢出、模型切到更小窗口或逼近硬上限（窗口 90%）时，不能为了硬保近期把会话锁死：留页按 `N→N/2→…→1→0` 有界减少本轮保留轮数，至少腾出可恢复空间；每次降级写 warn，并在压缩结果与工作台「最近保留近期轮数」里标明实际生效轮数及累计紧急降级次数。只压较早内容的成功结果若因近期保护仍高于阈值，不再误记失败或烧熔断。绝不会把 checkpoint 自己再摘要一遍。普通压力下前端最多重压 2 次；紧急降级仍只调用摘要模型实际压过的那些区间。
- **回忆自评（`recallSelfJudge`，full 显式开启，默认关）**：`mem_recall` 返回 `receiptId`，文本末尾提醒模型自己用 `mem_recall_used({receipt_id, ids, ok, note})` 复盘哪几条真参与了回答。带 `receipt_id`（或宿主自动匹配当前会话最近一条含这些事实的回执）时，与工作台共用同一个净增量票状态机：模型自报落 `voteSource=self, voteVia=tool`，重复自报幂等；工作台按钮改作人工「纠正」，人工票 `voteSource=manual` 可覆盖或撤回，计数不叠加。显式不带回执的旧调用仍只是原计数语义（向后兼容）。开启自动兜底后，若最终自然语言回复时仍有未自报的公开事实，插件按回执所属 `sid + turn` 只匹配这一轮（不拿新回答判旧轮；同一轮最多补判 8 张，余者明确 `skipped`），用当前会话模型路由发独立评审（`purpose=memory-recall-selfjudge`、≤900 输出 token、30 秒可调超时）；只发该回执的公开事实短正文、脱敏查询摘要和**这一次最终可见回复**，不发私密/隔离事实、工具原始输出、中间步骤文本或外部 Key。最终回复与查询摘要仅做明显密钥样式遮盖和截断，**不是自然语言敏感分类器**，可能仍含敏感正文；不想让最终回复再交给模型复核就不要开启。严格 JSON：每条事实必须有 boolean `used` 和 ≤40 字理由，漏判/重复/非 JSON/非布尔整份拒收，不写猜测票；自动票写失败（如事实并行消失/落盘失败）标记 `judge=error`，绝不谎报 `done`，错误不影响聊天。显式自报/人工纠正优先于自动补判；自动票 `voteSource=self, voteVia=auto`，按同一有界系数参与排序。旧回执无 sid/旧轮未判保持中性不追判。该兜底可能额外调用当前模型并计费，默认关闭、`core` 强制关闭；`core` 仍可显式用 `mem_recall_used` 自报。
- **较早进对话库**：插件在会话事件到达时已把每条真人发言与助手可见正文逐字追加到 `<数据目录>/raw/`；这份本地对话库独立于宿主上下文，不因压缩删除或改写。用 `mem_search` / `mem_recall` 找回旧话，用 `mem_read` 按 `rid` 读整条原话。压缩只替换模型视图，不会改写对话库里的原文。
- **费用不变**：留页摘要把较早片段发给你当前配置的模型路由，可能产生真实调用费用；工作台节省数字是本地估算，不是账单。界面归属以插件工作台/日志的「留页」为准；宿主聊天流里的压缩提示仍由宿主统一渲染，`standard` preset 自带的官方手动 `/compact` 并未被本插件替换。

## 产品档位 edition

配置项 `edition` 决定对外注册哪些工具、注入卡说什么、自动 hook 开什么：

| 档位 | 工具数 | 面向 | 说明 |
|---|---|---|---|
| `core` | 14 | 大众核心（推荐给普通用户） | 只注册核心 14 个；注入卡不提陪伴/实验能力；`owner` / `shadow` / 自动归纳等非核心自动行为强制安全关闭（即使配置写了 `true`） |
| `full` | 35 | 全功能兼容（进阶用户/自用） | core 14 + 进阶整理 7 + 陪伴与个人记录 10 + 实验 4；行为与旧版一致；单 owner 压缩引擎为 `full` 下正式主能力（1.3.0-rc.5 起未显式写 `owner` 时默认开启，工作台「对话压缩」启停；显式 `owner: false` 始终被尊重） |

- **过渡期默认 `full`**：不写 `edition`（或 `undefined`）时保持现有行为，老用户升级不会突然少工具。
- **显式值生效**：`edition: core` 或 `edition: full`；其他任何值（大小写不符、空串、数字等）都会**明确抛错**，不会静默当成 `full`。
- **`core` 不只是少注册**：未注册的工具在注册表和内部 `localTools` 里都不存在（不可调用）；注入卡与压缩快照不出现隐藏工具名或陪伴文案；`owner: true`、`shadow: true`、`autoDistill: true`、`distillDaily: true`、`injectionStats: true` 在 `core` 下全部不生效；通用的 `autoRecall` 与自动反思默认照旧。
- **实验 4 个**（`mem_source_status`、`mem_source_link`、`mem_trace`、`mem_shadow_report`）与**陪伴 10 个**只存在于 `full`，不进大众核心。
- 工具分层：**核心 14** = `mem_note`、`mem_recall`、`mem_glance`、`mem_read`、`mem_status`、`mem_search`、`mem_timeline`、`mem_chain`、`mem_reflect`、`mem_import`、`mem_export`、`mem_backup`、`mem_restore`、`mem_vault`；**进阶整理 7** = `mem_card`、`mem_card_used`、`mem_recall_used`、`mem_rule_used`、`mem_intend`、`mem_exp`、`mem_distill`；**陪伴与个人记录 10** = `mem_diary`、`mem_letter`、`mem_poem`、`mem_mood`、`mem_mark`、`mem_days`、`mem_greet`、`mem_night`、`mem_fridge`、`mem_anniv`；**实验 4** = `mem_source_status`、`mem_source_link`、`mem_trace`、`mem_shadow_report`。

## 功能开关（`disabledModules` / 工作台开关，1.1.0 新增）

**`edition` 只是初始预设，不是硬上限**：`core` 下 21 个自选模块默认关闭（只注册核心 14 个），`full` 下默认全开（35 个）。无论哪个档位，都可以在本地工作台 `/ui` 的「功能开关」页把这 21 个自选模块逐个打开/关闭（打开即真实注册工具、关闭即注销并拦截调用，即时生效、重启后保持）；也可以直接在配置里写初始关闭项：

```yaml
    disabledModules: [mem_diary, mem_shadow_report]   # 只认 21 个自选模块的工具名；未知/核心名被忽略；不写即全开
```

- **向后兼容**：新增字段，不覆盖旧字段；旧配置（不写 `disabledModules`、也没有 `workbench-config.json`）行为不变：`full` 仍 35 个工具、`core` 仍 14 个。核心 14 项固定可用，不可通过开关关闭。
- **持久化位置（用户覆盖层）**：工作台里的切换写入数据目录的 `<dir>/workbench-config.json`（v2：`{ version: 2, edition, overrides: { <tool>: true|false }, disabledModules: [...], updatedAt }`，临时文件 + rename 原子写）。`overrides` 只记用户手动拨过的模块；未覆盖的模块跟随当前 `edition` 预设（`core` 关、`full` 开）；`disabledModules` 是当前生效的关闭清单（只读派生，便于人看）。该文件优先于配置项 `disabledModules`，删掉即回到 `edition` 预设。旧 v1 文件（只有 `disabledModules` 列表）按「列表里的关、其余跟随预设」兼容读取。关闭只停用，不删任何数据。
- **即时生效**：工具注册的启停即时生效，任何档位都可用（不返回 `EDITION`、不要求先改 `full`）——关闭时调用宿主 `ctx.tools.register` 返回的 disposer 注销并从可用工具表移除，同时 `execute` 兜底拦截（即使外部还持有旧 def 也返回「已在工作台关闭（tool）」）；开启时若未注册则重新 register。
- **需重载**：写在 YAML 里的 `mem_distill` 后台自动归纳（`autoDistill` / `distillDaily`）与 `mem_shadow_report` 的 `shadow` 旁听只在启动时读取，改这些配置需重载宿主；但 `autoDistill` / `distillDaily` 可在工作台「自动整理 → 模型归纳设置」里改，保存后即时生效。`mem_distill` 被关闭时 `maybeDistill()` 也会跳过。工作台在对应模块行内如实提示。
- **测试**：`tests/workbench.test.mjs` 覆盖开关 API 持久化、重启保持、旧 def 拦截、重新开启、`core` 下用户开启/关闭自选模块即时生效且重启保持、核心 14 项不可关、旧配置与 v1 配置文件兼容与 `/ui` 页面/接口安全。

## 使用校准（`mem_recall_used` → 事实召回，1.2.0）

`mem_recall_used(ids, ok, note)` 写入的 `usedOk` / `usedMiss` 现在参与**事实轨**召回的排序（`mem_recall`、`mem_glance`），纯函数在 `lib/usefulness.mjs`，零新增依赖：

```text
ok      = max(0, usedOk) + max(0, 事实行内旧 usedOk)
miss    = max(0, usedMiss) + max(0, 事实行内旧 usedMiss)
utility = (ok + 2) / (ok + miss + 4)      // 先验 4 次、中性 0.5
factor  = 0.9 + 0.2 * utility             // 永远在 [0.9, 1.1]
adjustedScore = rawScore * factor         // 无反馈恰为 1.0
```

- 只对已通过原有门槛的候选重排：`mem_recall` 的合法性/隐私/时间窗/取代状态/`rawScore > 0.06` 不变，原话轨排序不动，返回格式不变；`mem_glance` 的 `rel/sem` 准入、`slice(0, k)`、0.7 相对门槛先按原始分算，只重排最终 `kept`，负反馈不减条数、不剔除，行内多一个可选 `factor` 解释字段。`mem_search`、`mem_chain`、注入、反思、合并、归档、生命周期、隔离/私密过滤、关系图数据都不受影响；`mem_recall_used` 写入语义不变。
- 负数/非数按 0；`hits` 不参与；重复记账不会突破 `[0.9, 1.1]`；每次召回前按文件版本刷新 `facts-usage.json`。
- 工作台：`/api/wb/facts/detail` 增加只读 `calibration`（`usedOk`/`usedMiss`/`evidenceTotal`/`utility`/`factor`，最多 4 位小数），详情页显示一行「使用校准」，不展示 `usedNote` 原文。
- 清零：清空 `facts-usage.json` 中相应记录（或整文件置 `{}`）即回到中性 `1.0`、恢复原序；不提供删除事实的接口。

## 工具（`edition: full` 35 个）

> 下表为 `edition: full` 的完整 35 个工具。`edition: core` 只注册核心 14 个（见上）。核心 14 个的简表在 [README](../README.md#工具edition-core-14-个)。

| 工具 | 作用 |
|---|---|
| `mem_note` | 记一条事实/决定/教训/原则/偏好；可带 `ref` 与 `supersedes` |
| `mem_recall` | 按字面同时搜原文轨与事实轨，每条带 `rid`；可传 `since`/`before`（`2026-11-20` 或 `7d`/`12h`）；事实轨默认跳过被取代、`audit: "no"` 与 `expired` 的旧条（过滤在取前 k 条之前） |
| `mem_glance` | 按一句话快速找最相关的几条事实，一句话一行 |
| `mem_card` / `mem_card_used` | 按问题找方法卡 / 回报方法卡有没有帮上忙 |
| `mem_recall_used` / `mem_rule_used` | 回报检索结果、规则是否真的有用 |
| `mem_read` | 按 `rid` 取回原话，一个字都不摘要 |
| `mem_chain` | 顺着引用关系在事实、原话、方法卡、规律、原则之间走 |
| `mem_status` | 开箱自检 + 状态：档位与可用工具数、数据目录是否可写、语义回忆状态（已开启/已关闭/未安装语义模型（可选）/待加载/字面模式+原因）、网页端口是否被占用；以及条数、有效/被取代、今天写了多少、欠账 |
| `mem_intend` | 声明 / 关掉一条未结线索，可带到期日 |
| `mem_diary` | 往 `diary/<日期>.md` 追加日记 |
| `mem_exp` | 写带 `when` 关键词的经验；命中才注入 |
| `mem_timeline` | 按天看原文轨：哪天多少条、先说了什么 |
| `mem_import` | 把 JSONL/JSON 历史原话导进原文轨，重复自动跳过 |
| `mem_export` | 事实、线索、日记、经验打成可读 Markdown 包 |
| `mem_letter` | 写信 / 翻信件抽屉（write / list / read） |
| `mem_poem` | 用某天原话拼一首打油诗，只摘不改字，每行带 `rid` |
| `mem_distill` | 统一入口：`action=run` 归纳候选规则（需显式开启外部模型），`action=review` 审核，`action=undo` 撤销 |
| `mem_reflect` | 统一入口：`action=report` 反思报告/体检/矛盾/合并建议（写报告和游标，`dryRun:true` 才完全不落盘），`merge` 去重合并，`recap` 阶段回顾，`commit` 仅在显式 `decisions` 下写入取代关系 |
| `mem_mood` | 八维情绪状态（带半衰期），返回「此刻该怎么说」 |
| `mem_mark` | 钉一个里程碑 |
| `mem_days` | 起始日、天数、原话/事实/里程碑/日记/经验计数 |
| `mem_greet` | 按钟点和心情给一句本地问候 |
| `mem_night` | 从某天原话里挑一句，配一句晚安 |
| `mem_fridge` | 抽一句三天以前的原话 |
| `mem_anniv` | 从里程碑里认 MM-DD 纪念日，算还有几天 |
| `mem_backup` / `mem_restore` | 整目录备份 / 只补不覆盖的恢复 |
| `mem_search` | 一句话搜遍原话、事实、日记、信、经验、里程碑 |
| `mem_vault` | 打开本地只读记忆本页面（默认 `http://127.0.0.1:18800/memory`） |
| `mem_source_status` | 只读报告 billion-context 源库状态（会话/消息/块数）与 `trace/` 是否已建、links 统计；不写任何文件 |
| `mem_source_link` | 把 raw 轨与 billion-context 文本组做只读对齐；默认 dry-run，`apply: true` 才写 `trace/` 下的 blocks/links/messages 与紧凑索引 msg-index.json，不改 bili 活库 |
| `mem_trace` | 按 raw rid / uid / bili msg_id / bili ref 查 `trace/` 里的链接与覆盖它的块；只读。msg_id 直接用原始查询匹配；bili ref（如 `m00003`）是 session 内序号，需带 `session` 参数或 links 能命中，否则返回空并提示 |
| `mem_shadow_report` | 只读汇总 shadow-run 观察记录（`trace/shadow.jsonl`）：请求数、would_rewrite 命中率、token 与 prefix 重付粗估、id 空间对不上的会话；可按 `session` 过滤 |

旧的拆分工具名（`mem_dream`、`mem_health`、`mem_conflict`、`mem_recap`、`mem_distill_review`、`mem_distill_undo`）已不再对外注册，统一收进 `mem_reflect` 和 `mem_distill`。

## 陪伴与个人记录（仅 `full`）

`mem_diary`（日记）、`mem_letter`（信）、`mem_poem`（拼诗）、`mem_mood`（八维情绪）、`mem_mark`（里程碑）、`mem_days`（日子计数）、`mem_greet`（问候）、`mem_night`（晚安曲）、`mem_fridge`（旧话）、`mem_anniv`（纪念日）是私人陪伴类用法，保留能力但**不进大众版默认工具面**；`core` 下不注册、注入卡也不提。它们的数据落在同一数据目录（`diary/`、`letters/`、`mood.json`、`marks.jsonl` 等），不影响核心工具。

## 反思：从尾部拆起，再回填历史

`mem_reflect` 默认只跑本地规则；`report` 会把报告和游标写进 `reflections/`，要完全不落盘请传 `dryRun: true`：

- **第一次**取最近 `reflectRecentDays` 天（默认 3 天）的尾部原话，留下 `tail` 和 `tailStartKey`；之后新原话只从 `tail` 后面增量取。
- **历史回填**在没有新尾部时，从最早还没反思过的原话开始按时间追，追到 `tailStartKey` 为止，不重复已做过的尾部；首次显式传 `mode: "backfill"` 也直接走回填。
- **时间洞补漏**：落在已处理区间里、但当时没被任何窗口覆盖的迟到记录（例如 `mem_import` 导入的历史原话）会在下一轮自动补上，不会重复处理。
- 游标、每日完成次数、上次运行记录存在 `reflections/state.json`；每次报告存到 `reflections/<时间>-<runId>.md`。`dryRun: true` 不写任何反思痕迹。`state.json` 损坏时先改名备份（`state.json.corrupt-*`）并写告警，再重置游标，不静默丢进度。
- 同一进程内同时只允许一次 `report` 在跑（手动与自动共用），并发请求会返回 `status: "busy"`，不会重复计数。
- 私密记录（`ns=private` / `ns=isolated`）不进摘要、不进健康抽检、不进合并建议，也不会被 `merge` / `commit` 跨命名空间合并；健康、冲突、合并建议里的每条都带事实 id，`highlights` 只放用户原话和 `rid`/时间，方便回原文核对。
- 默认每天最多完成 2 次（1 次尾部增量 + 1 次历史回填），每次最多 200 条；没有新料会返回 `status: "nothing"`；到上限返回 `status: "limit"`，不写游标。
- 自动触发只在空闲 `reflectIdleMinutes` 分钟后跑（默认 15 分钟），用户活动会中止当前批次并重排；被中止的一轮不写游标、不占次数，连续被打断会自动退避。`reflectAuto: false` 可关闭。
- `merge` 默认试跑；`commit` 必须由调用方明确给出 `decisions: [{ keep, drop, reason? }]`，才会给保留的旧事实挂 `supersedes` 和 `tidiedBy: "reflect-commit"`，不会为了“整理”自动改事实。

## 数据安全与恢复（M3）

**备份 → 清空 → 恢复 闭环（推荐步骤）**

1. 调 `mem_backup`（可带 `label`，中文/空格会进文件名）。备份落在 `<dir>/backup/memtracks-<时间>[-<label>].tgz`，**包在数据目录里面**。
2. **清空数据目录前，先把包拷到数据目录之外**（例如桌面或 U 盘）——清空会把 `backup/` 一起删掉。
3. 需要时调 `mem_restore({ path: "<拷出去的 .tgz 绝对路径>", dryRun: true })` 先看会补哪些（`wouldAdd` / `skipped` / `sample`），确认后 `dryRun: false` 才写盘。
4. 恢复完 `mem_recall` / `mem_read` / `mem_card` 等即可用；原 `rid`、事实 id、`supersedes`、反链、方法卡、日记、里程碑都按原样回来。

- **纯 Node 读写 .tgz**（`lib/archive.mjs`，ustar + PAX，支持中文/超长路径）：备份/恢复**不再调用系统 `tar`**，不依赖 PATH 里 `C:\Windows\System32` 排在 Git 的 GNU tar 前面（GNU tar 会把 `C:/...` 当远程主机直接失败）。生成的包可被 Windows `bsdtar` 正常列出。
- **只补缺、绝不覆盖、绝不删除**：本地已存在的非空文件一律跳过（`skipped`）；本地改过的 `facts.jsonl` 保留本地版本；本地多出来的文件不动。唯一例外：本地同名文件是 **0 字节占位**（插件启动时预建的 `facts.jsonl` / `alerts.jsonl`，或清空后留下的空壳）且备份里那份有内容时，视为空缺补入（返回 `filled` 计数）。`mem_restore` 返回 `{ dryRun, wouldAdd, skipped, added, filled, sample }`；个别文件写失败时返回 `{ error: "恢复未全部完成（成功 N，失败 M）：…", failed }` 而不是抛异常。
- **路径安全**：`.tgz` 先在内存里解析、逐条校验路径后才写盘（不会先解压到临时目录再检查）。拒绝 `../`、绝对路径 `/x`、盘符 `C:/x`、UNC、反斜杠、NUL，以及符号链接/硬链接/设备条目——整包拒绝，一条都不落盘，返回 `code: "EUNSAFEPATH"`。坏包（不是 gzip、gzip 截断、tar 头校验和不对、数据被截断、纯文本等）返回 `code: "EBADARCHIVE"`，不崩、不写任何文件。解压总量上限 2 GiB、条目数上限 50000（防压缩炸弹）。目录形式的备份也走同样的路径校验，并且来源必须在 `<dir>/backup/` 之内（否则返回 `code: "EOUTSIDEBACKUP"`）；放在其他位置的备份请用 `.tgz` 文件恢复。写盘时先写 `<目标>.restore-tmp-<pid>-<时间>-<随机>` 再 `rename`，不留半截文件。
- **备份本身**：`mem_backup` 先把 `backup/` 建好并真写一个 probe 文件探可写，失败返回「备份目录不可写（…）」；打包时跳过 `backup/`（不套娃）、`.plugin-manager/`、`.memory-tracks.lock` 与 `*.tmp-*`；写临时 `.tgz` 再 rename，失败清理临时文件。返回 `{ file, files, bytes, name }`。

**坏数据 / 半截写 / 不可写**

- `facts.jsonl` 里的坏行/半截行：启动与检索跳过坏行，有效事实照常返回；**坏行原样保留**——再写新事实、`mem_reflect commit` 整表覆写后坏行仍在，原始字节不丢。
- `raw/` 原文 JSONL 里的坏行/截断行：日志/检索/读取不崩，有效原话可查；**不会为了“修好”重写原文轨**。新写入用追加模式，文件末尾若不是换行会先补一个换行，半截行不会和新记录粘成一行。
- 数据目录不可写（只读、被同名文件占位等）：`mem_status` 报 `dirWritable: false` 与 `dirError`；已加载进内存的事实仍可 `mem_recall`，核心只读能力可用。所有写操作（`mem_note` / `mem_diary` / `mem_exp` / `mem_intend` / `mem_mark` / `mem_letter` / `mem_mood` / `mem_export` / `mem_backup` / `mem_import`）返回结构化错误（`{ error: "…写不进去（code）" }` 或 `{ ok: false, reason }`），不抛崩、不留 `.tmp-` 半截文件；原文轨写入失败只记 `logger.warn`，不影响对话。事实写失败时内存计数不变。

**并发写边界**

- 所有写盘走同一个目录内锁 `<dir>/.memory-tracks.lock`（`O_EXCL` 创建；占用时重试到 5 秒超时，超过 15 秒视为崩溃残留自动清理；Windows 删除挂起时的 `EPERM`/`EACCES`/`EBUSY` 也按占用重试）。追加写（`facts.jsonl`、`raw/*.jsonl`、`diary/*.md`、`marks.jsonl` 等）与整表覆写（`atomicWrite`：临时文件 + rename）都在锁内进行。
- `saveFacts` 在锁内先重读盘上事实、合并其它进程新追加的 id 再写回，避免整表覆写把并发追加吃掉。
- **已验证**：单进程 `Promise.all` 40 条 `mem_note` + 20 段 `mem_diary` 全部成功、id 唯一、无残留；3 个独立进程各 25 条事实 + 20 条原话交替写同一目录，75 条事实 / 60 条原话 / 0 坏行 / 无锁与临时文件残留。
- **不支持/未覆盖**：网络文件系统（SMB/NFS）上 `O_EXCL` 锁的可靠性未验证；整表覆写（`mem_reflect commit` / dream）与其它进程同时追加时，合并能保住新 id 但最终行序可能与单进程顺序不同；单条事实/原话超过几 MB 的极端大小未测。

## 升级 / 降级兼容

- **v1.0.2 → 1.1.0 无需迁移**：新版直接读旧数据，不生成迁移标记、不改写旧文件。`tests/upgrade.test.mjs` 用 `tests/fixtures/m3-v102/`（由已发布 v1.0.2 真实源码 `git show HEAD:index.js` 原样固化在 `tests/fixtures/v102-index.js` 后生成，内容全为虚构）验证：`edition: full` 与 `core` 下原话条数/`rid`、事实总数/有效/被取代、`mem_recall` / `mem_glance` / `mem_read` / `mem_chain` / `mem_card` / `mem_search` / `mem_timeline` / `mem_export` 全部一致；只读操作前后 `raw/` 与 `facts.jsonl` 的 SHA-256 完全不变。
- **降级可回退**：新版普通使用（原话/事实/日记/里程碑/情绪/经验/备份）之后，用 v1.0.2 的源码读同一目录：`apply` 不抛错，旧数据照常可读，新版写入的事实与原话也能读（新 `rid` 格式旧版可解析），旧版还能继续写。新版新增的 `facts-usage.json` 等辅助文件不影响旧版。
- 升级前仍建议先 `mem_backup` 并把包拷出数据目录。

## 卸载 / 重装与数据目录

- **数据不在 profile 里**：默认数据目录是 `~/.dsh/memory-tracks/`（或配置的 `dir`），与 DSH 的 profile（`~/.dsh/profiles/<名字>/`）完全分离。插件不读写 profile 目录。
- `dsh plugin --profile <名字> remove dsh-memory-tracks` 只从该 profile 的 `dependencies` 与 `dsh.profile.bundles` 移除本插件，不改其它插件与 `@deepseek-ai/dsh-base`；**不会删数据目录**（在隔离 `DSH_HOME` 的临时 profile 上实测：`add link:…` → 加无关插件 → `remove` → `add link:…`，其它依赖不变，profile 内没有数据目录）。
- 数据目录保留还是删除**由你决定**：想彻底归零就手动删 `~/.dsh/memory-tracks/`；想保留就先别动它。重装（同一 `dir`）后自动找回原数据。
- 换机/重装找回：在旧机 `mem_backup` 并把包拷出数据目录 → 新机装插件（默认同一数据目录）→ `mem_restore({ path: "…tgz", dryRun: true })` 看清单 → `dryRun: false` 恢复。

## 性能与可重建索引（M4）

万级原话（10,500 条）+ 数千条事实（3,200 条）的合成语料下，常见查询保持亚秒级；实测前后对比见 `bench/results/`。

- **原文索引是可丢弃的缓存**（`lib/raw-index.mjs`）：真相永远在 `raw/` 与 `archive/` 的原文件里；索引只是放在 `<dir>/index/raw-index-v1.jsonl` 的加速层，**不改写 `raw/` 或 `facts.jsonl` 的任何一个字节**（只读操作前后 SHA-256 不变，有测试守着）。
- **按需懒建**：启动时不扫描原文；`mem_status` 只做轻量清单（文件 size/mtime + 行数，不解析 JSON），第一次需要原文内容的操作（`mem_recall` / `mem_search` / `mem_read` / `mem_timeline` / 反思报告等）才构建完整索引。构建/加载/落盘都**分片异步**（每约 8ms 让出一次事件循环），不会长时间卡住宿主。
- **增量与复用**：缓存按文件粒度记 `size + mtimeMs`，没变的文件直接复用，变了的只重解析那一个；每条记录预计算 grams（与查询同口径），`mem_recall` 不再重复切词。本进程写入 `raw/`、导入或归档后会主动失效。
- **可重建 / 坏索引自动回退**：
  - 删掉 `index/` → 下次自动重建（幂等）。
  - 缓存损坏、半截写、字段缺失、版本不匹配（`v` 不等于当前 `RAW_INDEX_VERSION`）→ 丢弃并从原文件重建，`mem_status.index.reason` 写明原因（如「索引损坏：头行解析失败」「索引版本不匹配（v=…，需要 v=1）」）。
  - 索引目录不可写（只读、被同名文件占位等）→ 不报错、不挡查询，退化为仅内存索引（`cache: "unwritable"`），查询结果照常正确。
  - 任何索引异常都不抛：`mode: "fallback"` 时退回直接扫描原文件，与旧行为一致。
- **`mem_status` 诊断**：返回新增 `index` 对象 —— `mode`（`unbuilt` / `inventory` / `ready` / `fallback`）、`cache`（`none` / `hit` / `rebuilt` / `corrupt-rebuilt` / `version-rebuilt` / `unwritable`）、`reason`、`files`、`lines`、`records`、`buildMs`、`cachePath`、`cacheBytes`、`cacheWrites`、`persistFails`；渲染行「原文索引：… · 缓存 …（原因）」。
- **热路径优化**：事实轨 bigram 与「被取代/失效」集合按 `facts.length` 缓存；`mem_conflict` 与反思里的 `dream` 合并建议由 O(n²) 全对比较改为「稀有前缀过滤 + 倒排候选 + 完整集合核实」，输出与旧实现逐项一致（顺序、对数、合并建议完全相同）。
- **自测基准**（全部用临时目录与合成语料，不联网、不下载模型）：

```bash
# 1) 生成确定性合成语料（同 seed 逐字节一致；只写空目录，拒绝盘符根/家目录/仓库目录/真实 ~/.dsh/memory-tracks）
node bench/gen-corpus.mjs "%TEMP%/m4corpus" --records 10500 --facts 3200 --days 35 --seed 20261220
# 2) 基准（多次 warm median/p95/max + 冷进程单列 + RSS/heap + 逐用例事件循环延迟；结果写 bench/results/）
node bench/m4-baseline.mjs --label after --dir "%TEMP%/m4corpus" --runs 5
# 对比冻结基线（--module 指向旧版 index.js）
node bench/m4-baseline.mjs --label before --dir "%TEMP%/m4corpus" --runs 5 --module <旧版>/index.js
```

- **未覆盖 / 边界**：事件循环延迟只在合成语料上测过；单条超长记录（万字单行）仍是一次同步解析；索引缓存约为原文体积的七成（万级约 4.4 MB），未压缩；每次操作仍会对原文文件做一次 stat 新鲜度检查（420 个文件约 30ms），十万级文件数未测；归档 `.gz` 的索引需整文件解压；`mem_search` 在 after 略慢于 before（22.5 vs 19.2 ms），仍在阈值内；收益来自缓存换延迟，内存占用略增，不能宣称全面更快或更省内存。

## 完整配置

所有配置项都有默认值，未写的项走默认。按「基本不用改 / 常见进阶 / 实验」分组见 [README](../README.md#配置分组)；下面是完整清单（含实验项）：

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks       # 数据目录
    edition: full                   # 产品档位：core（大众核心 14 个）| full（全功能兼容 35 个）；过渡期默认 full
    inject: true                    # 是否往系统提示注入小卡片（默认开）
    order: 955                      # 注入卡排序
    recentFacts: 4                  # 卡上带几条最近事实（0–10）
    webPort: 18800                  # 只读记忆本 /memory 端口（只监听 127.0.0.1）
    allowedWorkspaceDirs: []        # 可选：只允许这些工作区（含子目录）的会话读写/注入/自动回忆；空=旧行为（所有会话）
    maxRawDays: 40                  # 超过的日期压进 archive/（原文不删）
    mergeAt: 0.6                    # 同主题自动合并门槛（0.5–0.95）
    dreamIdleHours: 3               # 多久没对话算「闲下来」跑一次本地整理
    debtWords: ['记住', '记下', '别忘', '记一下', '记着', '你要记得']  # 命中但没落笔就顶一行欠账
    autoRecall: true                # 自动回忆（默认开，本地检索）
    autoRecallMax: 3                # 自动回忆最多带几条（1–5）
    autoRecallThreshold: 0.55       # 自动回忆门槛
    autoRecallMinChars: 4           # 消息短于此不触发自动回忆（2–20）
    autoRecallSnippet: 80           # 回忆片段字数（40–160）
    autoRecallSemantic: true        # 可选：字面 + 本地语义
    autoRecallModel: Xenova/bge-small-zh-v1.5
    autoRecallDtype: q8             # q8（默认，自备约 24 MB）；或 fp32（约 95 MB）
    autoRecallSemThreshold: 0.55
    autoRecallLitWeight: 0.4
    autoRecallSemWeight: 0.6
    autoRecallModelCache: ''        # 语义模型目录（空则用 <数据目录>/models/）
    autoRecallRuntimeDir: ''        # 可选语义运行库目录（空则用 <数据目录>/semantic-runtime/，由 scripts/semantic-setup.mjs 或工作台准备）
    reflectAuto: true               # 反思空闲自动跑（默认开；只读本地规则）
    reflectIdleMinutes: 15          # 空闲多久后触发一次反思
    reflectMaxPerDay: 2             # 每天最多完成的反思次数（1–5）
    reflectRecentDays: 3            # 第一次反思先看最近几天（1–14）
    reflectBatchSize: 200           # 每次最多处理的原文条数（1–500）
    py: python                      # 可选年轮生成器用的 Python
    genScript: ''                   # 可选年轮生成脚本
    # ---- 仅 full 生效，core 强制关闭；除 owner 压缩外以下默认都关 ----
    autoDistill: false              # 自动归纳候选（需配置 API Key；默认关；工作台可改，保存即生效）
    # 模型归纳不预设厂商：留空 = 未选择（手动归纳与后台自动归纳均不可用；本地规则反思不受影响）
    # distillProvider: dashscope    # 可选：dashscope（阿里云百炼）| openai（OpenAI 兼容服务）
    # distillModel: <所选服务商提供的模型名>   # 必填，没有默认模型
    distillBaseUrl: ''              # 高级：Base URL（选定服务商后空=该服务商默认地址；远程仅 HTTPS，loopback 可 HTTP）
    distillSecretsDir: ''           # 工作台密钥文件目录（空=用户配置目录，不在数据目录）
    distillKeyPath: ''              # 也可用环境变量 DASHSCOPE_API_KEY / DASHSCOPE_API_KEY_FILE
    distillMinNew: 200
    distillMaxPerDay: 2
    distillDaily: false             # 每日自动归纳（默认关）
    distillThemesPerDay: 2
    distillPerTheme: 2
    shadow: false                   # shadow-run 观察器（默认关；true 才注册 llm/stream 旁听）
    shadowDir: ~/.dsh/memory-tracks/trace   # 默认 <dir>/trace；须与 mem_source_link apply 的 trace 目录一致
    biliDbPath: ''                  # billion-context 源库（默认 ~/.local/share/billion-context/sessions/index.db）
    owner: false                    # 示例为显式关闭；full 下未写 owner 时默认开启，显式 false / 工作台停用始终被尊重；core 强制关（1.3.0-rc.5 起）
    ownerMode: engine
    ownerThresholdRatio: 0.75       # 估算 token 达到窗口的比例时触发压缩（0.05–0.99）
    ownerRetainRatio: 0.16          # 可选：强制保留原始尾部的比例（0–0.95）；0.4+ 不写时默认 0（同 rc1 retainTail=false），0.3 旧默认 0.16
    ownerKeepTurns: 6               # 留页：最近 N 轮真人对话连同回答/工具步骤原样留在模型上下文（0–50；0=关闭按轮保护）
    recallSelfJudge: false          # full 可选：最终回复后自动补判未自报的公开回忆（默认关，会额外调用当前会话模型，可能计费）
    ownerHeadroomTokens: 0
    ownerSummaryMaxTokens: 32768    # 摘要请求的输出 token 上限
    ownerMaxOverflowRetries: 1      # 上下文溢出时最多重试压缩次数
    ownerCompactionRetries: 1       # 单次请求内最多压缩次数
    ownerAuto: true                 # 是否在宿主自动维护请求里接管压缩
    ownerSummarizationProvider: ''  # 可选：摘要请求的 provider（空则跟随已配置/已回答路由）
    ownerSummarizationModel: ''     # 可选：摘要请求的 model
    ownerHostRoot: ''               # 可选：宿主模块根（默认自动探测）
    injectionStats: false           # 实验：自动注入占用/召回概览的本地只读统计（默认关，仅 full；工作台总览注入卡可开关，需重载生效）
```

- **shadow-run 观察器（默认关）**：只有 `shadow: true` 时才注册 `llm/stream` 监听，只观察请求、不修改请求也不消费/改写流；每条请求只把粗估数字与 id 计数追加写入 `shadowDir` 下的 `shadow.jsonl`（不落 prompt 正文）。文本映射优先读 `trace/msg-index.json`（`mem_source_link apply` 产出的紧凑索引，几 MB），没有该文件的老 trace 才回退解析 `trace/messages.jsonl`。用 `mem_shadow_report` 汇总；观察器出错或写盘失败一律静默，不影响主请求。
  - **prefix 重付口径**：`repay_est_tokens` 只估「与上一条请求的公共前缀断开处 k 到首个命中 `first_hit_index` 之前」那一段消息的 token（即命中之后尾部追加/变化的部分不计入重付）。未命中时估到消息末尾；同 session 首条请求不报 `prefix_changed`（记 null，repay=0）。
  - **shadowDir 口径**：观察器读 `<shadowDir>/blocks.jsonl` 与 `<shadowDir>/msg-index.json`（或回退 `messages.jsonl`），写 `<shadowDir>/shadow.jsonl`。若单独把 `shadowDir` 指到别处，须确认该目录就是 `mem_source_link apply` 的 `trace/` 目录，否则 manifest 缺失、观察器直接跳过（`manifest_missing`）。
- **billion-context 只读导入（原型）**：`mem_source_status` / `mem_source_link` / `mem_trace` 只读 bili 源库（默认 `~/.local/share/billion-context/sessions/index.db`，可用 `biliDbPath` 或参数 `db` 指定）与 raw 轨，产出只写到本插件自己的 `trace/`（`blocks.jsonl`、`links.jsonl`、`messages.jsonl`、`msg-index.json`）；读活库一律先把 `index.db`（连同已存在的 `-wal`/`-shm`）复制到临时目录再打开副本，不在活库目录创建或触碰任何 sidecar；不改 raw 原文。
- **单 owner 压缩引擎（`full` 下正式主能力，1.3.0-rc.5 起未显式写 `owner` 时默认开启；可在工作台「自动整理 → 对话压缩」查看状态/启停）**：注册 `ctx.compaction` 的来源有三：full 档默认开（配置未显式写 `owner`，`enabledSource=default`）、显式 `owner: true`（`config`）、工作台开关覆盖 `workbench-config.json` 的 `compression.owner`（`workbench`，需重启生效）；**显式 `owner: false` 与工作台保存的停用始终被尊重，不会偷偷重新开启**。占座前先探测真实宿主拓扑：宿主里现有的压缩实现（`compaction-basic` 或 billion-context 压缩）已占座、billion-context 活跃、宿主模块缺失或版本不兼容时 **fail-soft**：不抢座、宿主继续自己的压缩、不让整个插件启动失败，其他工具照常可用，状态与不可用原因（`blocked` / `failed` + 原因代码 + 工作台人话处理指引）在「对话压缩」页可见，可停用并重启切回宿主压缩。单 owner 的语义是这段会话的压缩只由 memory-tracks 负责。它可在 `agent/pre-step`（`ownerAuto: true`）或上下文溢出时触发；摘要请求走当前已配置/已回答的模型路由（可用 `ownerSummarizationProvider` / `ownerSummarizationModel` 固定），会把被压缩区间的会话消息发给该模型，产生真实模型调用/费用；不使用工作台保存的 DPAPI Key；原文仍留在宿主会话日志与本地 `raw/` 原文轨。窗口以当前模型解析值为准，摘要目标窗口不足时按预算降级为滚动摘要；摘要请求内容超窗时截断重试，仍失败就不提交半截 surface（失败只留 `compaction/end` error）；空摘要/纯空白摘要同样明确拒绝并如实计入失败。**有界重试与熔断**：自动压力压缩连续失败（默认 3 次）后打开熔断（默认 5 分钟），熔断期间自动压缩直接跳过、不再调用 LLM；成功一次清零；手动 `/compact` 计入统计但不触发自动熔断。真实统计持久化到 `<数据目录>/owner-stats.json`（原子写：attempts / ok / failed / 最近时间 / 最近错误 / 最近压缩节省估算 / 连续失败 / 熔断截止；只记数字，不含摘要原文）。**「节省（估算）」口径**：被替换节点的估算 token 减摘要消息的估算 token，本地确定性估算（非真实 tokenizer），**不是账单**，也未扣除摘要调用本身的开销与重试成本。rc.5 起每次压缩还会刷新**会话相关快照**（`snap/<会话>.json`，≤900 字符，优先该会话最近要求/结论/落笔事实/在追线索，事实走与召回一致的隐私过滤，坏快照 fail-soft 不污染下一轮；rc.6 起按码点截断不切坏代理对、动态文本里的「｜」与伪造的「【压缩快照】」头会转义、过期后同内容也刷新时间戳），保证压完仍知道在追什么、`mem_recall`/`mem_read` 仍能找回原话。真实 DSH 0.3.0-rc.4 临时环境（全新 DSH_HOME + headless profile + 本地 127.0.0.1 mock，无真实 Key）已验证：冷启长对话、下一轮 pre-step 自动压缩、压后续轮、重启 `--session-id` 回放不重复压缩、原文落本地轨、注入失败后恢复、连续失败熔断、切回宿主压缩、真实 `/compact` 命令成功并计入统计。排障可设环境变量 `DSH_OWNER_DEBUG=<日志文件绝对路径>`，引擎把决策点追加到该文件；不设时零开销。
- **本地语义检索（可选增强）**：`@huggingface/transformers` 是可选 peer dependency，核心不依赖它；权重不再随包分发，`models/` 只保留 `README.md` 空位说明。想用的人自行准备运行库并下载 `Xenova/bge-small-zh-v1.5`，默认要 `q8`（约 24 MB），放到 `<数据目录>/models/Xenova/bge-small-zh-v1.5/` 或 `autoRecallModelCache`；插件不会自动联网下载。缺运行库、模型缺失或加载失败时自动退回字面匹配（不报错、不挡核心工具），`mem_status` 的「语义回忆」会写明是「已开启 / 已关闭 / 未安装语义模型（可选）… / 待加载（…）/ 字面模式（缺运行库/模型加载失败：原因）」；模型文件不在本地时直接写「未安装语义模型（可选）：当前用字面匹配；不会自动下载模型」。**显式准备入口**：工作台「自动整理 → 模型归纳设置」底部「语义召回（可选增强）」卡片（只读状态 + 文件哈希校验 + 勾选同意后「准备」按钮，POST `/api/wb/semantic/prepare` 必须 `consent: true`；GET `/api/wb/semantic` 只读探测）；或 CLI `node scripts/semantic-setup.mjs status|verify|prepare --yes|clean`（`--dir`/`--cache`/`--runtime`/`--dtype`/`--endpoint`；`prepare` 无 `--yes` 拒绝联网）。运行库装到 `<数据目录>/semantic-runtime/`（或 `autoRecallRuntimeDir`），模型按官方 sha256 下载到 `<数据目录>/models/`（`.part` → 校验 → 原子 rename，失败清理，已就绪跳过，支持 Range 续传）。默认阈值 `autoRecallSemThreshold` 0.42（按 bge-small-zh-v1.5 q8 实测校准，可用配置覆盖）；`lib/embed.mjs` 加载运行库时优先 `runtimeDir`，并导出 `cosine`。
- **自动归纳**：只在显式开启并配置 API Key 时调用你选定的模型服务（OpenAI 兼容 `POST {baseUrl}/chat/completions` 协议；DashScope 兼容模式与 OpenAI 兼容服务都走这个协议）；默认关闭，不开启就不联网。**不预设厂商**：全新安装时服务商与模型都为空，必须由你主动选择服务商并填写模型名（没有默认模型）。**发送范围（1.2.0 起）**：只发公开、有效、未被取代、未过期且 `audit` 通过的事实；`ns=private` / `ns=isolated`、被 `supersedes` 指向的旧条、`audit:"no"`、`expired` 一律不发；原话不外发；每次 ≤120 条、单条正文 ≤120 字符、事实清单 ≤16000 字符。模型输出只写成 `experiences/work/auto-*.md` 且带 `status: candidate`（无直写正式经验的通道）；`when` 含控制字符/换行/冒号、`do`/`dont` >200 字符、`evidence` 不是本次发送集合里的真实 id、事实 id 混进 `do`/`dont` 的整条拒绝（`tests/distill-privacy.test.mjs` P1–P6）。
- **注入卡**：每轮固定的小段说明，只保留变化很慢的内容，避免每轮改字导致前缀缓存重算。
- **自动注入占用 / 召回概览（实验，`injectionStats`，默认关，仅 `full`）**：开启后（`injectionStats: true`，或在本地工作台总览「注入占用 · 召回概览」卡上点「开启采样（仅本地数字）」；开关写 `workbench-config.json` 的 `injectionStats`，与 `compression.owner` 同模式，**保存后需重载宿主才生效**，不即时假装生效，也不删旧样本）每次自动回忆（`agent/pre-step` 第一步）在本机数据目录追加一条**纯数字**样本到 `injection-stats.json`（滚动窗口最近 120 条，约 13 KB；只含条数 / 字符数 / 字节数 / 估算 token / 时间戳，**不存注入正文、原始查询、事实 id/标题、会话 id**），工作台总览卡片展示实际自动注入次数、自动注入率、每次注入块大小与估算 token、最近 30 次趋势（空心柱 = 未注入/空召回）。「自动注入率」= 本轮实际注入了记忆的轮次 / 参与评估的轮次；同会话已注入过的条目不重复注入、记为未注入，因此不是「检索成功率」。token 为本地确定性轻量估算（CJK 每字约 1、其余每 4 字符约 1），不是真实 tokenizer、不等于计费。`core` 下强制关闭（即使写 `true` 或工作台保存开启也不采样）；坏文件/写失败 fail-soft，不影响正常自动回忆；不联网、不调模型。样本经跨进程锁 + 原子写追加（锁等待 300 ms，仍被占则放弃本次样本）；滚动窗口保留最近 120 条，**按写入顺序不按时间戳重排**。不提供删除样本的接口，清空 `injection-stats.json` 即回到无样本。

## 数据目录完整列表

默认 `~/.dsh/memory-tracks/`（可用 `dir` 改）：

| 路径 | 内容 |
|---|---|
| `raw/<日期>/<会话>.jsonl` | 原话，一行一条：`{rid, uid, at, sid, who, text, norm, kind}` |
| `archive/<YYYY-MM>.jsonl.gz` | 旧日期归档，压缩成功且校验通过后才移出 `raw/` |
| `facts.jsonl` | 事实 / 决定 / 教训 / 原则 / 偏好，一行一条；带 `ref` 指回原话，`supersedes` 指回被取代的旧条 |
| `diary/<日期>.md` | 第一人称日记 |
| `experiences/` | 带 `when` 关键词的经验（命中才注入） |
| `cards/`、`marks.jsonl`、`mood.json`、`debts.json` | 方法卡、里程碑、情绪、欠账 |
| `letters/`、`threads.jsonl`、`backlinks.json`、`blocks/`、`method/`、`health/`、`snap/`、`traces/`、`reflections/`、`export/` | 信件、线索、反链、块、方法卡与规律、健康抽检、压缩快照、自动留痕、反思报告与游标、导出包 |
| `trace/` | 只读导入与 shadow-run 的产出：`blocks.jsonl`、`links.jsonl`、`messages.jsonl`、`msg-index.json`（`mem_source_link apply`）与 `shadow.jsonl`（`shadow: true` 时逐请求追加） |
| `models/` | 仅 `README.md`：自备本地语义模型的空位、下载与校验说明（不随包分发权重） |
| `backup/` | `mem_backup` 的 `.tgz` 备份包（在数据目录里面：清空数据目录前先把包拷出去） |
| `index/raw-index-v1.jsonl` | 原文轨的可重建索引缓存（M4）。**不是数据**：删掉整个 `index/` 目录即可，下次自动从 `raw/` + `archive/` 重建，结果不变 |
| `alerts.jsonl`、`autocheck.jsonl`、`embeddings.json`、`facts-usage.json`、`sessions-era.json`、`distill-state.json`、`distill-daily.jsonl`、`auto-recall-seen.json`、`vault.html`、`vault-assets/` | 辅助状态文件（告警、自检、向量缓存、使用计数、会话纪元、归纳状态、年轮页面等） |
| `recall-receipts.json` | 工作台「最近回忆记录」回执（最近 60 条；只存查询摘要、事实 id/层级/可见分类与公开条截断短标题；不存正文/原话，私密/隔离标题不落盘） |
| `injection-stats.json` | 实验功能（`injectionStats`，默认关，仅 `full`）的自动注入占用统计：纯数字滚动窗口 ≤120 条，无正文/查询/事实 id；不开启时不创建 |

`rid` 是回读原话的钥匙；`ref` 指向支撑一条事实的那句原话；`supersedes` 指向旧版本。**取代不删**，旧条留在文件里但不再生效。

## meow-memory 单向导入与主线切换（1.2.0，离线、可回滚）

- **`lib/meow-import.mjs`（CLI：`plan` / `apply` / `verify` / `rollback`，默认 dry-run）**：把 meow-memory 的 SQLite 库（`<工作区>/.dsh-meow/memory.db`）里 **仍为 active** 的 `fact/lesson/rules/project/topic/soul/user` 单向导入本插件的 `facts.jsonl`。只读快照：先把库（连同已有 `-wal`/`-shm`）复制到临时目录再打开，不在源库目录新建 sidecar，不写 meow 活库；前后比对源库指纹（大小 + mtime + sha256）。不调模型、零新增依赖。
  - **分层映射**：`fact→L2`、`lesson→L3`、`rules→L4`、`soul→L5`、`user→L5`、`project→L2`、`topic→L2`；`kind` 同名。`archived` / `stale` / 其它状态**不导入、不复活**；空正文跳过。
  - **保留来源**：`src = "meow:<表>:<来源ID>"`（同时是幂等键，重复运行新增 0 条）；`imp` 保留原重要度；`meow` 元数据对象保留来源表、来源 ID、原状态、原重要度、`project/subcategory/goal/keywords/sourceSession/infoFrom/hitCount/createdAt/updatedAt/lastAccessedAt/lastVerifiedAt/corrected`；`at` 取 `created_at`（毫秒）。不写 `supersedes`/`audit`/`expired`/`ns`，导入即有效。
  - **冲突处理**：与自有库规范化后逐字相同 → 跳过并记 `exact-own`；本次内部同文 → 只留第一条并记 `exact-internal`；与自有库 bigram dice ≥ 0.92 → 默认标记 `near-own` 仍导入（`--near-dup skip` 可改为跳过）；0.6–0.92 只记 `similar-own` 供人工复核；冲突记录只给 ID / 哈希 / dice，不含正文。
  - **apply 与回滚**：写前在 `<目标目录>/backup/meow-import-<时间戳>/` 整份备份 `facts.jsonl` 并写 `manifest.json`（改前字节数、追加行数、追加内容 sha256、逐条记录 ID）；`verify` 复验「再跑新增 0」；`rollback <manifest.json>` 校验目标尾部大小与 sha256 后整份还原（之后又被写过则拒绝，`--force` 强制）。目标若以无换行结尾会自动补一个换行，不粘行。
  - **用法**：`node lib/meow-import.mjs plan --meow <memory.db> --target <dataDir>`；确认后把 `plan` 换成 `apply`；`verify` 同上；`rollback <manifest.json>`。`--json` 输出机器可读报告，`--report <file>` 落盘。
- **`lib/mainline-switch.mjs`（CLI：`plan` / `apply` / `verify` / `rollback`，默认 dry-run）**：文本级改 profile 的 `cordis.patch.yml`，不重排、不改注释与行尾风格。`recall` 模式：`meow-memory` 顶层补 `enabled: false`（总开关，注入/反思/工具全停，数据文件完整保留，改回 `true` 即恢复），`memory-tracks.autoRecall: false → true`（自有自动回忆成为主入口）；`recall+card` 模式再把 `memory-tracks.inject: false → true`。`apply` 前把原文件备份到 `../.memory-tracks-backups/before-mainline-switch-<时间戳>/` 并写 `manifest.json`（改前/改后 sha256）；`rollback <manifest.json>` 仅在当前文件仍等于改后 sha256 时还原。只改传入的 `--config` 路径，默认 dry-run。
- **自测**：`tests/meow-import.test.mjs`（92 项）、`tests/mainline-switch.test.mjs`（43 项）。

## 模型归纳设置（工作台，1.2.0）

工作台「自动整理」页内新增「模型归纳设置」卡片（沿用五卡片布局，不另起界面），让不写 YAML/环境变量的用户也能配置模型归纳；**默认关闭自动调用**：只有手动测试/归纳，或你开启自动模式（自动候选/每日归纳）后才会请求模型服务；**保存设置本身不联网**；无 Key 不联网。既有 `distillKeyPath` / `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` 继续兼容。

- **界面**：标题旁提示「默认关闭自动调用；只有手动测试/归纳，或你开启自动模式后，才会请求模型服务（保存设置本身不联网）」；状态区（已配置·来源+尾号 / 未配置；提供商·模型；自动归纳是否开启；core 锁定；配置损坏；keyfile 读取失败；Key 绑定目标不一致 / 旧版 Key 未绑定被忽略）；费用/隐私提示「测试与归纳会把相关记忆片段发给你配置的模型服务」；字段：提供商（下拉首项为禁用占位「请选择模型服务」，可选项 DashScope（阿里云百炼）/ OpenAI 兼容服务——**不预设、不默认选中任何厂商**，必须由你主动选择）、模型（初始为空，placeholder 中性「请先选择服务商，再填写模型名」，**没有默认模型**）、API Key（`type=password`，只写不回显、不预填）、高级项 Base URL；按钮：保存设置、测试连接、替换密钥（清空输入框后填新值）、清除密钥；两个开关：自动归纳候选（`autoDistill`）与每日归纳（`distillDaily`），默认关、说明开启后发消息会后台触发模型调用/可能费用。忙碌时禁用重复提交；成功/失败/清除/换目标清 Key 有中文状态文案（`role=status`、`aria-live=polite`）。本地规则反思始终不调模型，不受影响。
- **同源 API**：
  - `GET /api/wb/distill` → `{ configured, keyConfigured, keySource, keySourceText, allowEmptyKey, keyTail, provider, providerLabel, model, baseUrl, baseUrlIsDefault, baseUrlInvalid, autoDistill, distillDaily, autoDistillDefault, distillDailyDefault, edition, autoLocked, storage, storageLabel, storageProtected, canPersistKey, secretsDir, corrupt, keyfileError, keyBindMismatch, keyDropped, keyPlain, keyUnprotected, keyUnreadable, keyError, providers[], defaultModel, migrateError, runtime:{applyHint} }`。**绝不返回明文或可逆密文**；`keyTail` 仅在 Key 长度 ≥12 时给 `••••` + 后 4 位。`storage` 取值：`os-dpapi`（Windows DPAPI CurrentUser）/ `safeStorage`（Electron safeStorage，需实测可用）/ `plain`（仅显式开发诊断 `allowPlain:true`）/ `unsupported`（无可用保护，fail-closed：`canPersistKey:false`，拒绝保存 Key）。
  - `POST /api/wb/distill/save`（`{provider?, model?, baseUrl?, key?, autoDistill?, distillDaily?}`；同一服务目标下 `key` 留空/省略 = 不改已有 Key；`autoDistill`/`distillDaily` 传 `null` 表示跟随 YAML）→ `{ ok, saved, ...公开状态 }`；非法输入返回 `{ ok:false, code }`（`bad_provider`/`bad_model`/`bad_url`/`bad_toggle`/`bad_key`/`core_locked`/`write_failed`）。**密钥与目标绑定**：工作台保存的 Key 记录保存时的目标 `keyBind = {provider, baseUrl(规范化后完整地址)}`；仅改 model/开关或同目标留空保存保留 Key；改了 provider 或 Base URL（目标不同）且本次没带新 Key → 原子清除旧 Key，响应带 `keyCleared:'target_changed'` 与 `keyClearedText`（界面显示「服务目标变了，旧 Key 已清除，请重新输入新目标的 API Key」）；带新 Key 切换 → 原子替换（旧密文不留在文件里）。
  - `POST /api/wb/distill/test`（可带未保存的 `{provider, model, baseUrl, key}`；`key` 省略则用当前已解析的 Key）→ `{ ok, connected, status, ms, model, provider, keySource, message }` 或 `{ ok:false, connected:false, code, status, ms, error }`。**目标隔离**：请求的 provider/Base URL 与当前已生效目标不同时绝不复用已生效的 Key（无论来源 workbench/env/keyfile），只有本次显式 `body.key` 可用于新目标，否则远程端点返回 `code:'no_key'` 且不发请求。只发一条 `ping`、`max_tokens: 1`、`temperature: 0` 的最小鉴权请求，超时 15s 上限；不写事实/候选/计数；loopback 无 Key 照常测。
  - `POST /api/wb/distill/clear` → `{ ok, cleared, ...公开状态 }`（幂等；只清工作台保存的 Key，保留服务/模型设置，不删 keyfile/env）。
  - 三个 POST 均沿用既有防护：必须带 `x-wb-request: 1`；带 `Origin` 时必须为 `http://127.0.0.1|localhost(:port)`；请求体上限 64KB。
- **Base URL 规则**（`lib/distill-provider.mjs` `normalizeBaseUrl`）：空 = 该提供商官方地址，**仅在你已显式选定提供商后生效**（DashScope `https://dashscope.aliyuncs.com/compatible-mode/v1`；OpenAI 兼容 `https://api.openai.com/v1`）；未选提供商且地址为空 → 拒绝；只允许 `https:` 与 `http:`，`http:` 仅限 `localhost`/`127.0.0.1`/`[::1]`；拒绝带用户名密码（userinfo）、查询串、片段、空白/控制字符、长度 >500；规范化尾斜杠并去掉结尾的 `/chat/completions`；请求 `{baseUrl}/chat/completions`；`fetch` 用 `redirect: 'manual'`，3xx 一律当失败（`code:'redirect'`），不跟随重定向，避免把 Key 带去别的域；不通过 shell 拼接 Key 或 URL。
- **适配**：`callDistillModel` 改走 `chatCompletion()`，按提供商拼 OpenAI 兼容 `POST {baseUrl}/chat/completions`（`Authorization: Bearer <key>`，仅在有 Key 时加；`temperature: 0`、`max_tokens: 2000`、`stream: false`），不再有默认厂商或默认模型（`provider` / `model` 为空直接拒绝，不发请求）、候选/人工闸/只读审计纪律（只读 `audit:ok` 事实、≥3 证据且来自 3 个不同日期、反编造 dice<0.18 丢弃、写 `experiences/work/auto-*.md` + `status: candidate`、不写事实轨）。错误响应体最多读 2MB 且不整段回显，只给中文脱敏提示（401 鉴权失败 / 403 无权限 / 404 接口或模型不存在 / 429 频繁或额度 / 400·422 请求被拒 / 5xx 服务暂不可用 / 超时 / DNS / 连接被拒绝 / 证书 / 网络中断 / 非预期响应）；异常文本里的 Key 一律替换为 `***`。
- **Key 优先级**（读取时实时解析）：**工作台保存 > 显式 `distillKeyPath`（YAML 或 `DASHSCOPE_API_KEY_FILE`）> 环境变量**。工作台保存的 Key 只在 `keyBind` 与当前生效目标（provider + 规范化 Base URL）一致时才使用，否则不用并按新目标回退到 keyfile / 环境变量。环境变量只认当前 provider 自己的变量：`dashscope` 只用 `DASHSCOPE_API_KEY`，`openai` 只用 `OPENAI_API_KEY`——**不跨 provider 借用**（旧厂商的 env Key 不会发给新端点）。**旧格式记录**（有 Key 但没有 `keyBind` 的 `distill.json`）默认不信任：读取时丢弃（`keyDropped:true`，状态显示「旧版 Key 记录未绑定服务目标，已忽略；请重新输入」），不用于任何请求；下一次保存或点「清除密钥」即把旧密文从文件移除——用户需重新输入一次 Key。loopback 端点无 Key 时按无鉴权调用，状态写明「未配置（本机端点按无鉴权调用）」；远程无 Key 视为未配置（不联网）。
- **密钥存储与威胁模型（1.2.0 系统保护存储）**（`lib/distill-secrets.mjs` + `lib/os-dpapi.mjs`）：默认放用户配置目录 `distill.json`（Windows `%APPDATA%\dsh-memory-tracks`，macOS `~/Library/Application Support/dsh-memory-tracks`，Linux `$XDG_CONFIG_HOME|~/.config/dsh-memory-tracks`；可被 `distillSecretsDir` 或 `DSH_MEMORY_TRACKS_SECRETS_DIR` 覆盖），**不在 `memory-tracks` 数据目录**，因此不进备份 tgz、不进 `mem_export`、不随数据同步。**文件格式 version 2**：`key = { enc: 'os-dpapi'|'safeStorage'|'plain', value }`，加密载荷为 `JSON { v:2, key:<明文>, bind:{provider,baseUrl} }`。后端选择（先实测，失败一律降级到下一候选，最后 fail-closed）：① Electron 宿主注入的 `safeStorage` 必须通过「加密随机 nonce → 解密还原」探测才启用（`storage:'safeStorage'`）；② Windows 检测到即默认启用 **DPAPI CurrentUser**（`storage:'os-dpapi'`，不依赖 Electron）：调用系统自带 `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand` + `Add-Type -AssemblyName System.Security` + `ProtectedData::Protect/Unprotect(..., CurrentUser)`，数据只经 stdin/stdout（base64），不进命令行参数/环境变量/临时文件/日志；附加熵 = `sha256('dsh-memory-tracks:distill-key:v2:' + provider + '\n' + baseUrl)` 绑定目标，密文被截断/篡改/换 provider/换 Base URL 都会解密失败；解密后再次复核载荷 `v/bind` 与文件 `keyBind` 一致；单次调用约 1.0–1.3 秒（PowerShell 冷启动），超时默认 15 秒（`timeoutMs` 可配），超时/非 0 退出/空输出一律抛错拒绝保存，不降级明文；③ 其它平台（或 ①② 都不可用）→ `storage:'unsupported'`，**fail-closed**：`save` 带 Key 抛 `storage_unsupported`、不创建文件；无 Key 的 provider/model/开关仍可保存；旧版明文 Key 不信任（`keyUnprotected`）；界面显眼红色告警并说明「测试连接」仍可用本次输入 Key（不落盘），或改用环境变量 / `distillKeyPath`；④ 显式开发诊断 `createDistillStore({ allowPlain:true })`（仅测试/本地调试，默认绝不开）→ `storage:'plain'` 且状态/界面如实标注「未加密」。**旧格式迁移**：v1.2 明文 Key（有 `keyBind`）在可加密平台启动时 `migrate()` 或下次保存时原子升级为当前后端 + v2 载荷并删旧明文，失败抛错且旧文件字节不变（不丢 Key、不留两份、无临时残留）；旧版 v1.2 `safeStorage` 裸密文（加密的是裸 Key 字符串）在绑定匹配时仍可读，保存/迁移时重加密为 v2 载荷；旧无绑定记录继续不信任（`keyDropped`）。原子写：临时文件 0600 + `icacls` 目录去继承只授当前用户 + rename（Windows 并发覆盖 EPERM 短暂重试），失败不破坏旧设置；损坏文件留 `.corrupt-<时间戳>` 副本后回退默认值。**威胁模型**——能防：拷走 `distill.json`/备份/别的机器无法解密（DPAPI 绑定本机当前用户凭据）；其它 Windows 用户与离线读取解不开；篡改/截断密文或把密文换到另一个 provider/Base URL 复用被拒；跨用户读取、前端回显、日志/异常/导出/备份泄露、Key 被发往非配置域名、换目标旧 Key 沿用。**不能防**：以**当前 Windows 用户身份**运行的恶意进程（可调用同一 DPAPI 解密、可读进程内存）、被接管的当前账户、键盘记录、管理员/调试器、同步/漫游该目录的工具（拿到的是密文但同用户可解）。**备份注意**：`distill.json` 不在记忆数据备份里；迁移到另一台机器/另一个 Windows 用户后密文解不开，需要重新输入 Key。**故障处理**：界面显示「已保存的密钥无法解密」→ 清除后重新输入，或改用环境变量/keyfile；绝不静默降级明文。
- **即时生效**：保存后 `distillRuntime()` 每次读 `distill.json`，无需重载；`autoDistill`/`distillDaily` 在工作台改后即时生效，下一次满足条件（每日一次 / 新事实达到 `distillMinNew` 且未超 `distillMaxPerDay`）的用户消息触发 `maybeDistill()`。写在 YAML 里的 `autoDistill`/`distillDaily` 仍只在启动读取（工作台保存的布尔值优先于 YAML）。`core` 档位下两者强制 `false`（工作台文件被手改成 `true` 也不生效，保存接口返回 `core_locked`），但 Key 仍可在 core 下保存。
- **自测**：`tests/distill-key.test.mjs`（25 项 node:test：URL 校验规范化、存储/优先级/损坏回退、测试连接成功与 401/403/404/429/500 脱敏、重定向不跟随/超时/连接拒绝、3MB 错误体不泄露、归纳调用参数、工作台 API 防护与不回显、数据目录/备份/导出/日志无 Key、core/full 与默认关、保存即生效触发 mock 调用、无 Key 不联网不写状态；**H1–H5 密钥与目标绑定**：DashScope→OpenAI 默认、DashScope→自定义域名、自定义域名→另一域、仅改 model 保留、同目标留空保留、带新 Key 切换成功且旧密文不在文件、解析层目标不匹配不用旧 Key、旧格式无绑定记录默认不信任并在保存/清除后移除、`test` 目标不同不复用旧 Key 不发请求、显式新 Key 可用、env Key 不跨 provider 借用；**I1–I8 存储/解析反例**：假 safeStorage 加解密 roundtrip、encrypt 抛错或返回空缓冲一律拒绝且不降级明文、解密失败不借用旧 provider/env、连续部分保存/只开关/只改 model/同目标不同写法保留、显式空 baseUrl 与 `cfg.distillBaseUrl` 回退、clear 幂等与旧无绑定密文迁移、工作台 API 跨目标 test 不带出任何来源的 Key 且响应/文件无明文密文、本机回环无 Key 可测且不带 Authorization）；`tests/distill-ui.test.mjs`（2 项 node:test + 本机 Edge 无头 CDP + 本地 mock 模型服务：七态截图含「换目标旧 Key 已清除」、文案准确性、password 掩码、标签可读、键盘可操作、iframe 内可用、整页 DOM 不含 Key、无 console/CSP 错误；旧格式无绑定 + 非法 Base URL 的 keyDropped / baseUrlInvalid 徽章、保存失败不误报成功、清除提示）；`tests/distill-dpapi.test.mjs`（10 项 node:test，Windows 上为**真实 DPAPI 集成测试**非 mock，其它平台如实 skip：J1 Protect→Unprotect roundtrip + 错误熵/篡改/截断拒绝 + 错误不泄密 + 记录耗时；J2 v2 封装 `enc=os-dpapi` + 落盘扫描无明文/base64/hex + status/public 不泄密；J3 篡改/截断/换绑定拒绝且不降级、按当前 provider 回退 env；J4 旧明文迁移成功/失败回滚（旧文件字节不变、无临时残留）；J5 unsupported 分支仅注入模拟：拒绝保存 Key 不落明文、无 Key 设置可存、旧明文不信任；J6 allowPlain 仅显式诊断；J7 worker_threads 并发保存原子性；J8 旧版 v1.2 safeStorage 裸密文 → v2 载荷重加密；J9 工作台 API storage/label 透出 + unsupported 下 test 可用本次输入 Key 不落盘；J10 目录 ACL 真正收紧：status.aclOk=true、icacls 只剩当前用户无继承 ACE）。全部离线、只用假 Key 与本地 mock。

## 产品就绪：工作台真实闭环与安全加固（1.2.0）

- **受信内部调用（修 P0）**：`reg()` 包装原先对工作台内部 `localTools.get(name).execute(args)` 也做 `allowedWorkspaceDirs` 会话白名单校验；配了白名单后「备份/恢复/导入/导出/索引重建」六个写入口必拒。现在工作台内部调用统一经 `wbExec(tool, args)` 带 `{ __wbTrusted: true }` 标记；**对外工具调用（模型/单参调用、无会话）仍强制白名单**，标记在第二参、模型无法伪造。`index/rebuild` 的写入口同样走 `wbExec`。**内部别名转发**（`mem_distill` 的 `review/undo`、`mem_reflect` 的 `merge/recap`、反思内部调 `mem_health`/`mem_conflict`、工作台升格/撤销）同样带第二参受信标记——它们已先通过外层工具的白名单校验，不重复校验，否则白名单开启时会被误拒（反思报告 health 变 `undefined`）。
- **搜索 `q` 同时匹配 id**：`GET /api/wb/facts?q=` 匹配正文或 `id`；`GET /api/wb/raw?q=` 匹配正文或 `rid`/`uid`（页面「在事实页查看」「在原话时间线定位」填的是 id/ref）。仍是包含匹配。
- **一次性预演令牌**：`POST /api/wb/restore/plan` 与 `POST /api/wb/import/plan` 成功时返回 `{ token, expiresInSec: 600, plan }`；`token` 形如 `pt-…`，内存态、10 分钟有效、**用后即废**、绑定 `kind`（restore/import）+ `path` + `sid`（导入）。`POST /api/wb/restore` 与 `POST /api/wb/import` 必须带 `token` 且与本次 `path`（及 `sid`）一致，否则返回 `{ ok:false, code }`：`plan_missing`（未预演/已用过/不存在）、`plan_expired`（过期）、`plan_mismatch`（kind/path/sid 不符，不消费原令牌）。进程重启后令牌失效属预期，重新预演即可。前端在路径/会话输入变化时立即作废本地令牌并禁用确认按钮。
- **自动整理写路由（新增）**：
  - `GET /api/wb/organize/candidates` → `{ items:[{slug, zone, when, body, evidence, mtimeMs}], count }`（`experiences/work|him` 中 `status: candidate` 的候选，按修改时间倒序）。
  - `POST /api/wb/organize/reflect`（`{ mode: 'auto'|'recent'|'backfill' }`）→ 真实运行本地规则反思：成功 `{ ok:true, status:'done', runId, mode, count, user, assistant, conflicts, suggestions, file, message }`；无新原话 `{ ok:true, status:'nothing', message }`；并发 `{ ok:false, code:'busy' }`；日上限 `{ ok:false, code:'limit' }`；异常 `{ ok:false, code:'reflect_failed' }`。
  - `POST /api/wb/organize/distill`（`{ theme?, max?: 1..3 }`）→ 模块关 `module_off`、无 Key `no_key`、URL 非法 `bad_url`（三者**均不发请求**）；否则调 `distillOnce({ theme, max, approve:false })` 写候选并记日志 `by:'mem_distill'`；无产出 `distill_empty`；失败 `distill_failed`（错误脱敏、不泄露 Key/响应体）。
  - `POST /api/wb/organize/promote`（`{ slug }`）→ `mem_distill_review({ slug })` 去掉 `status: candidate`；写日志 `by:'wb-promote'`；缺 slug `bad_slug`。
  - `POST /api/wb/organize/undo`（`{ slug }`，**必须带 slug**，不允许一键清空当天全部）→ `mem_distill_undo({ slug })` 只删 `source: auto-distill` 的该候选文件；`removed===0` → `not_found`；写日志 `by:'wb-undo'`。
  - 以上 4 个 POST 与既有变更请求同防护：`x-wb-request: 1`、`Origin` 必须本机、请求体上限 64KB。
- **`GET /api/wb/organize` 新字段**：`availability: { localReflect, manualDistill, autoDistill, distillDaily, autoReflect }`，每项 `{ enabled, text, reason? }`；`mode.distillText` 拆为「模型模式 · 自动候选 已/未开启 · 每日归纳 已/未开启」；`mode` 增 `autoDistillDefault / distillDailyDefault / baseUrlInvalid`。`available` 保留（= `localReflect.enabled`）。
- **`GET /api/wb/facts` 新字段**：`q`、`matched`（命中总数）、`limit`；支持 `q`（关键字或 id）、`layer`、`since`、`before`、`limit ≤ 500`，服务端全库检索后再截断并给 `truncated`。`GET /api/wb/raw` 既有 `q / role / limit ≤ 200` 同样服务端全库检索。
- **`POST /api/wb/index/rebuild` 新字段**：`{ ok:true, rebuilt, rebuiltMemory, persisted, warning, index }`。`rebuilt` = 缓存真的写进 `index/` 目录（兼容旧调用）；`rebuiltMemory` = 内存索引可用；`persisted` 同 `rebuilt`；空数据目录（`files===0`，还没有原话可落盘）视为已持久化、不告警；写不进去时 `warning` 说明原因，前端显示告警（不再报假成功）；不改 `raw/` 与 `facts.jsonl`。
- **导出**：`mem_export` 每次写唯一文件 `export/heart-<YYYY-MM-DD>-<HHmmss>-<rand4>.md`（不再同日追加同一文件），`atomicWrite` 落盘，返回 `bytes = statSync(file).size`。
- **备份**：`mem_backup` 文件名 `memtracks-<ISO 毫秒>-<label>.tgz`，若撞名再追加 `-<rand4>`（不覆盖已有备份）。`lib/archive.mjs` 的 `readTgzBuffer` 在解压前读 gzip 尾部 ISIZE 预判压缩炸弹：声明解压体积 > 2GiB 拒绝；压缩比 > 300 且声明体积 > 16MiB 拒绝（错误信息含「过大」或「解压比异常」）；原有 gzip 魔数、`maxOutputLength`、条目数上限 50000、链接/设备条目整包拒绝、路径穿越校验、tar 截断检测保留。
- **前端文案与交互**：总览星轨按钮由「完整关系图 ↗」改为「打开记忆年轮 ↗」；年轮图例写明「覆盖全部可见记录；阅读卡里一条原话最多列 8 条关联事实，其余在「事实」页可查」；事实详情出处区提供「在原话时间线定位 ↗」（跳原话页并填 `ref` 搜索），出处不可见时明确说明；原话/事实搜索 300ms 防抖、服务端下推。
- **自测**：`tests/product-readiness.test.mjs`（8 项 node:test：白名单非空六写入口 + 对外拒绝、plan token 缺失/不匹配/复用/只补缺、导出唯一文件名与字节数、索引被占位 `rebuilt:false + warning` 且内存检索可用、organize 分项可用性 + 反思落盘 + mock 归纳出候选 + 升格/撤销 + 失败脱敏 + 无 Key 不联网、搜索下推、备份同毫秒不撞名 + 压缩炸弹拒绝 + 功能开关端到端持久化、organize 写接口 CSRF 403）；`tests/product-readiness-ui.test.mjs`（1 项 node:test + 本机 Edge 无头 CDP：自动整理操作卡/分项可用性/未配 Key 禁用/本地反思成功/mock 归纳出候选/升格、备份→预演令牌→确认禁用、导出成功、服务端搜索、事实→原话跳转、年轮范围说明、索引未持久化告警，共 11 张截图；截图写到环境变量 `WB_SCREENS_DIR`，未设时写到系统临时目录 `dsh-memory-tracks-screens/…`）。全部离线、临时目录、假 Key、本地 mock。

## 自测与回归

```bash
node tests/selftest.mjs
node tests/reflect.test.mjs
node tests/recall.test.mjs
node tests/shadow.test.mjs
node tests/bili-import.test.mjs
node tests/owner.test.mjs
node tests/edition.test.mjs
node tests/doctor.test.mjs
node tests/upgrade.test.mjs
node tests/safety.test.mjs
node tests/index.test.mjs
node tests/scale.test.mjs
node tests/usefulness.test.mjs
node tests/workbench-ui.test.mjs
node tests/meow-import.test.mjs
node tests/mainline-switch.test.mjs
node tests/distill-key.test.mjs
node tests/distill-dpapi.test.mjs
node tests/distill-ui.test.mjs
node tests/product-readiness.test.mjs
node tests/product-readiness-ui.test.mjs
node tests/a11y-ui.test.mjs
node tests/distill-privacy.test.mjs
node --test tests/http-defense.test.mjs
node --test tests/distill-neutral.test.mjs
node --test tests/visual.test.mjs
```

`tests/visual.test.mjs`（2 项 node:test：**工作台视觉「纸上天文台」**——静态：五张 nav-card 仍在且各带原创内联 SVG、团团小星云、HTML 资源全本地（仅 `/ui/` 与 `data:`）、零内联事件、CSS 无 `@import`/`url()`、JS 无 `innerHTML` 且无意外外链、暖纸/墨绿/铜金/夜观台 token 与离线 serif 回退栈、`prefers-reduced-motion` 关闭团团眨眼/轨道自转/卡片上浮、星屑与数字滚动在 reduced-motion 下短路、自动整理页内 4 tab、候选稿笺 `.cand-row.cand-paper`、整理台 `.org-flow`、年轮 `.ring-compass`、无假数据/付费诱导文案；真实渲染：今日星报 masthead/摘星简报/3 张主藏品卡 + 5 项收藏册/7 枚潮汐邮戳（今天金环）/回声便签纸胶带回形针/`details.more-status` 默认折叠/与 `/api/wb/overview` 的 `rawCount`/`live`/`today.raw`/`today.facts`/`today.streak`/`week` 逐项一致、点圆点换全文、旧日回声「再翻一页」只出公开旧原话、页面无外部资源请求、自动整理 4 tab 为互斥视图（运行状态只有概览卡与 `#orgGoCandidates/#orgGoSettings/#orgGoLogs` 三个快捷入口，逐个点击直达对应 tab；设置 tab 才有 `#distillCard`、候选 tab 才有 `#organizeCard`）、整理台三灯、候选每卡仅一个 `.primary`（「收入记忆册」）、「让它飘走」为 `.text-danger` 且注明撤销候选、无层候选 `.cand-star`/`.cand-neutral`、正文 ≥15px、候选可「展开全文」、点「收入记忆册」真实升格（文件移除 `status: candidate`、reduced-motion 下不生成星屑、toast 反馈）、年轮 canvas/aria-label/罗盘/图例计数/自转复位、reduced-motion 媒体查询生效、空库旧日回声团团空态与真实 0 值、全新空馆（0 条）团团提灯迎宾 + 只 3 个主数字 + 七枚灰淡空戳（V9b）、`/api/wb/echo` 40 个 seed 只出 5 条公开旧原话且不含私密/隔离、同 seed 可复现、空库返回 null）。`tests/distill-neutral.test.mjs`（10 项 node:test：**模型归纳不默认绑定任何厂商**——fresh 安装 provider/model 为空且 configured=false、未选 provider / 空 model / 只提交 auto 标志不能 save/test/auto、显式选择 DashScope / OpenAI 兼容后正常且 Key 绑定目标、旧显式配置兼容、旧记录缺 provider/model 保持中性、环境变量 Key 不反向决定厂商、本地规则反思仍默认可用）；`tests/http-defense.test.mjs`（10 项 node:test：本地 HTTP 防线——只监听 `127.0.0.1`（`::1` 不可达）、`Host` 白名单防 DNS rebinding、`Origin` 端口必须与 `Host` 一致、POST 只接受 `application/json`（否则 415）、请求体 64KB 上限回 413、`PUT` 405 / 未知接口 404 / `OPTIONS` 不回 CORS 允许头、`/ui` 与 `/api/wb/*` 安全响应头、旧 `/memory` 补 `nosniff`+`no-referrer`+CSP、旧 `POST /memory/edit` 与 `GET /gen` 跨站 403 且不写文件/不执行脚本、畸形百分号编码不崩进程、旧表单请求体 64KB 上限）。

`tests/distill-privacy.test.mjs`（5 项 node:test：模型归纳发送范围——私密/隔离/被取代/audit=no/过期事实与原话不外发，条数 ≤120、单条 ≤120 字符、清单 ≤16000 字符；模型输出只进 `status: candidate` 候选、不写事实/不改正式经验；`when` 换行注入/超长 `do`/伪造或不足 `evidence`/事实 id 混入 `do` 均被拒；401 回显 Key 不进回包与日志）。`tests/a11y-ui.test.mjs`（2 项 node:test：静态规则按 CSS 变量算 `--text-3` / `--warn` 在 8 种底色上的对比度均 ≥4.5:1、年轮深色区小字透明度、`.content:focus-visible` / `nav-card` / `item-head` 焦点环、窄屏 badge 换行、子标签 `aria-controls`、全部 `error-box` 带 `role="alert"`；真实渲染 1280/360 宽 13 个页面视图（含自动整理 `candidates` / `settings` 两个子页）横向溢出 0、1280 宽逐视图对比度不达标 0、Tab 到 `#content` 有可见焦点环且焦点环不被父级 overflow 裁切、子标签与按钮名称完整、无 console/CSP 错误）。用假 ctx 起一遍真实调用序列，覆盖注册、注入、落盘、欠账、原文取回、事实取代、导入导出、归档、情绪、里程碑、晚安曲、冰箱贴、纪念日、备份恢复等断言；`edition.test.mjs` 专项覆盖 `edition` 档位（默认 full 35 个 / core 14 个逐名匹配 / 隐藏工具不可调用 / 非法值抛错 / core 核心路径可用 / 注入不泄露隐藏工具名 / core 下 owner·shadow·自动归纳安全关闭）；`reflect.test.mjs` 专项覆盖尾部/历史回填游标、每日上限、私密跳过、留档、显式 commit 和空闲 timer；`doctor.test.mjs` 覆盖开箱自检与 `mem_status` 诊断（最小配置 core / 语义四态 / 加载失败回退字面 / 数据目录不可写 / 端口占用 / 最小 core 路径 note→recall→read）；`recall.test.mjs` 覆盖 `mem_recall` 跳过被取代 / `audit: "no"` / `expired` 事实；`upgrade.test.mjs` 覆盖 v1.0.2 升级/降级兼容（旧版真实源码生成的 fixture、full/core 读取、字节哈希不变、旧版回读新版数据、无迁移）；`safety.test.mjs` 覆盖备份→清空→恢复闭环（中文/空格路径、dryRun、只补缺不覆盖、0 字节占位补齐）、恶意/坏包（路径穿越、符号链接、坏 tgz → EUNSAFEPATH/EBADARCHIVE）、PATH 前置失败 tar 不影响备份恢复、坏数据/半截行保留、不可写目录（同名文件占位、单文件只读）、单进程 40 并发 + 3 进程跨进程并发、隔离 profile 的卸载/重装；`shadow.test.mjs` 与 `bili-import.test.mjs` 覆盖 shadow-run 观察器（含 msg-index.json 优先、老 trace 回退）与 billion-context 只读导入（含 WAL 库/干净库快照不触碰活库 sidecar、同 wireIndex 混排噪音过滤、traceRef 语义、损坏 payload 与旧 schema 容错）；`index.test.mjs`（41 项）覆盖原文索引的构建/命中/重建幂等、删 `index/` 重建、缓存坏/半截/版本不匹配/字段缺失自动重建、索引目录不可写回退、只读不改 raw/facts 字节、`mem_status.index` 诊断；`scale.test.mjs`（34 项）覆盖 `bench/gen-corpus.mjs` 路径守卫与确定性、万级语料（10,500 原话 / 3,200 事实）下的 status/recall/read/glance/search、导出不截断、新实例缓存命中且结果一致（可用 `M4_SCALE_RECORDS` / `M4_SCALE_FACTS` 调小规模）。

`tests/owner.test.mjs` 需要宿主模块（`DSH_HOST_NODE_MODULES` 或默认路径），其余测试只用临时目录与假 ctx，不联网、不下载模型、不碰真实 `~/.dsh/memory-tracks`。
