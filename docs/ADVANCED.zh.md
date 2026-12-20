# 进阶与实验（dsh-memory-tracks）

> 面向想用 `edition: full` 的进阶用户、自用配置与实验能力。普通用户只需要看 [README](../README.md) 的「5 分钟最快上手」。本文与英文版 [ADVANCED.md](ADVANCED.md) 内容对应。

## 产品档位 edition

配置项 `edition` 决定对外注册哪些工具、注入卡说什么、自动 hook 开什么：

| 档位 | 工具数 | 面向 | 说明 |
|---|---|---|---|
| `core` | 14 | 大众核心（推荐给普通用户） | 只注册核心 14 个；注入卡不提陪伴/实验能力；`owner` / `shadow` / 自动归纳等非核心自动行为强制安全关闭（即使配置写了 `true`） |
| `full` | 35 | 全功能兼容（进阶用户/自用） | core 14 + 进阶整理 7 + 陪伴与个人记录 10 + 实验 4；行为与旧版一致 |

- **过渡期默认 `full`**：不写 `edition`（或 `undefined`）时保持现有行为，老用户升级不会突然少工具。
- **显式值生效**：`edition: core` 或 `edition: full`；其他任何值（大小写不符、空串、数字等）都会**明确抛错**，不会静默当成 `full`。
- **`core` 不只是少注册**：未注册的工具在注册表和内部 `localTools` 里都不存在（不可调用）；注入卡与压缩快照不出现隐藏工具名或陪伴文案；`owner: true`、`shadow: true`、`autoDistill: true`、`distillDaily: true` 在 `core` 下全部不生效；通用的 `autoRecall` 与自动反思默认照旧。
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
- **需重载**：`mem_distill` 的后台自动归纳（`autoDistill` / `distillDaily`）与 `mem_shadow_report` 的 `shadow` 旁听只在启动时挂载，改这些配置需重载宿主；`mem_distill` 被关闭时 `maybeDistill()` 也会跳过。工作台在对应模块行内如实提示。
- **测试**：`tests/workbench.test.mjs` 覆盖开关 API 持久化、重启保持、旧 def 拦截、重新开启、`core` 下用户开启/关闭自选模块即时生效且重启保持、核心 14 项不可关、旧配置与 v1 配置文件兼容与 `/ui` 页面/接口安全。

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
| `mem_status` | 开箱自检 + 状态：档位与可用工具数、数据目录是否可写、语义回忆状态（已开启/已关闭/尚未触发/字面模式+原因）、网页端口是否被占用；以及条数、有效/被取代、今天写了多少、欠账 |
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
    reflectAuto: true               # 反思空闲自动跑（默认开；只读本地规则）
    reflectIdleMinutes: 15          # 空闲多久后触发一次反思
    reflectMaxPerDay: 2             # 每天最多完成的反思次数（1–5）
    reflectRecentDays: 3            # 第一次反思先看最近几天（1–14）
    reflectBatchSize: 200           # 每次最多处理的原文条数（1–500）
    py: python                      # 可选年轮生成器用的 Python
    genScript: ''                   # 可选年轮生成脚本
    # ---- 实验（仅 full 生效，core 强制关闭；默认都关）----
    autoDistill: false              # 自动归纳候选（需配置 API Key；默认关）
    distillModel: qwen-plus-latest
    distillKeyPath: ''              # 也可用环境变量 DASHSCOPE_API_KEY / DASHSCOPE_API_KEY_FILE
    distillMinNew: 200
    distillMaxPerDay: 2
    distillDaily: false             # 每日自动归纳（默认关）
    distillThemesPerDay: 2
    distillPerTheme: 2
    shadow: false                   # shadow-run 观察器（默认关；true 才注册 llm/stream 旁听）
    shadowDir: ~/.dsh/memory-tracks/trace   # 默认 <dir>/trace；须与 mem_source_link apply 的 trace 目录一致
    biliDbPath: ''                  # billion-context 源库（默认 ~/.local/share/billion-context/sessions/index.db）
    owner: false                    # 单 owner 压缩引擎（默认关；只有 true 才接管宿主 ctx.compaction）
    ownerMode: engine
    ownerThresholdRatio: 0.75       # 估算 token 达到窗口的比例时触发压缩（0.05–0.99）
    ownerRetainRatio: 0.16          # 压缩后保留的尾部比例（0–0.95）
    ownerHeadroomTokens: 0
    ownerSummaryMaxTokens: 32768    # 摘要请求的输出 token 上限
    ownerMaxOverflowRetries: 1      # 上下文溢出时最多重试压缩次数
    ownerCompactionRetries: 1       # 单次请求内最多压缩次数
    ownerAuto: true                 # 是否在宿主自动维护请求里接管压缩
    ownerSummarizationProvider: ''  # 可选：摘要请求的 provider（空则跟随已配置/已回答路由）
    ownerSummarizationModel: ''     # 可选：摘要请求的 model
    ownerHostRoot: ''               # 可选：宿主模块根（默认自动探测）
```

- **shadow-run 观察器（默认关）**：只有 `shadow: true` 时才注册 `llm/stream` 监听，只观察请求、不修改请求也不消费/改写流；每条请求只把粗估数字与 id 计数追加写入 `shadowDir` 下的 `shadow.jsonl`（不落 prompt 正文）。文本映射优先读 `trace/msg-index.json`（`mem_source_link apply` 产出的紧凑索引，几 MB），没有该文件的老 trace 才回退解析 `trace/messages.jsonl`。用 `mem_shadow_report` 汇总；观察器出错或写盘失败一律静默，不影响主请求。
  - **prefix 重付口径**：`repay_est_tokens` 只估「与上一条请求的公共前缀断开处 k 到首个命中 `first_hit_index` 之前」那一段消息的 token（即命中之后尾部追加/变化的部分不计入重付）。未命中时估到消息末尾；同 session 首条请求不报 `prefix_changed`（记 null，repay=0）。
  - **shadowDir 口径**：观察器读 `<shadowDir>/blocks.jsonl` 与 `<shadowDir>/msg-index.json`（或回退 `messages.jsonl`），写 `<shadowDir>/shadow.jsonl`。若单独把 `shadowDir` 指到别处，须确认该目录就是 `mem_source_link apply` 的 `trace/` 目录，否则 manifest 缺失、观察器直接跳过（`manifest_missing`）。
- **billion-context 只读导入（原型）**：`mem_source_status` / `mem_source_link` / `mem_trace` 只读 bili 源库（默认 `~/.local/share/billion-context/sessions/index.db`，可用 `biliDbPath` 或参数 `db` 指定）与 raw 轨，产出只写到本插件自己的 `trace/`（`blocks.jsonl`、`links.jsonl`、`messages.jsonl`、`msg-index.json`）；读活库一律先把 `index.db`（连同已存在的 `-wal`/`-shm`）复制到临时目录再打开副本，不在活库目录创建或触碰任何 sidecar；不改 raw 原文。
- **单 owner 压缩引擎（实验性，默认关）**：只有 `owner: true` 才注册 `ctx.compaction`；默认 `false` 时行为与旧版完全一致，也不存在隐式抢座。启用时宿主里现有的压缩实现（`compaction-basic` 或 billion-context 压缩）必须先关掉，插件发现座位已被占用会拒绝挂载；单 owner 的语义是这段会话的压缩只由 memory-tracks 负责。它可在 `agent/pre-step`（`ownerAuto: true`）或上下文溢出时触发，摘要请求走当前已配置/已回答的模型路由（可用 `ownerSummarizationProvider` / `ownerSummarizationModel` 固定），会产生真实模型调用。窗口以当前模型解析值为准，摘要目标窗口不足时按预算降级为滚动摘要；摘要请求内容超窗时截断重试，仍失败就不提交半截 surface。被压缩的原话只存在于宿主会话日志和本地原文轨，memory-tracks 不改写 raw，也不修改 system prompt 前缀。真实 DSH 0.3.0-rc.4 临时环境已验证压缩、落盘、回复、重启续跑与回滚；另在隔离副本强制验证普通压力二次压缩与超窗滚动摘要，续聊正常。桌面 live profile 保持未启用。排障可设环境变量 `DSH_OWNER_DEBUG=<日志文件绝对路径>`，引擎把决策点追加到该文件；不设时零开销。
- **本地语义检索（可选增强）**：`@huggingface/transformers` 是可选 peer dependency，核心不依赖它；权重不再随包分发，`models/` 只保留 `README.md` 空位说明。想用的人自行准备运行库并下载 `Xenova/bge-small-zh-v1.5`，默认要 `q8`（约 24 MB），放到 `<数据目录>/models/Xenova/bge-small-zh-v1.5/` 或 `autoRecallModelCache`；插件不会自动联网下载。缺运行库、模型缺失或加载失败时自动退回字面匹配（不报错、不挡核心工具），`mem_status` 的「语义回忆」会写明是「已开启 / 已关闭 / 尚未触发 / 字面模式（缺运行库/模型加载失败：原因）」。
- **自动归纳**：只在显式开启并配置 API Key 时调用 DashScope 兼容接口；默认关闭，不开启就不联网。
- **注入卡**：每轮固定的小段说明，只保留变化很慢的内容，避免每轮改字导致前缀缓存重算。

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

`rid` 是回读原话的钥匙；`ref` 指向支撑一条事实的那句原话；`supersedes` 指向旧版本。**取代不删**，旧条留在文件里但不再生效。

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
```

用假 ctx 起一遍真实调用序列，覆盖注册、注入、落盘、欠账、原文取回、事实取代、导入导出、归档、情绪、里程碑、晚安曲、冰箱贴、纪念日、备份恢复等断言；`edition.test.mjs` 专项覆盖 `edition` 档位（默认 full 35 个 / core 14 个逐名匹配 / 隐藏工具不可调用 / 非法值抛错 / core 核心路径可用 / 注入不泄露隐藏工具名 / core 下 owner·shadow·自动归纳安全关闭）；`reflect.test.mjs` 专项覆盖尾部/历史回填游标、每日上限、私密跳过、留档、显式 commit 和空闲 timer；`doctor.test.mjs` 覆盖开箱自检与 `mem_status` 诊断（最小配置 core / 语义四态 / 加载失败回退字面 / 数据目录不可写 / 端口占用 / 最小 core 路径 note→recall→read）；`recall.test.mjs` 覆盖 `mem_recall` 跳过被取代 / `audit: "no"` / `expired` 事实；`upgrade.test.mjs` 覆盖 v1.0.2 升级/降级兼容（旧版真实源码生成的 fixture、full/core 读取、字节哈希不变、旧版回读新版数据、无迁移）；`safety.test.mjs` 覆盖备份→清空→恢复闭环（中文/空格路径、dryRun、只补缺不覆盖、0 字节占位补齐）、恶意/坏包（路径穿越、符号链接、坏 tgz → EUNSAFEPATH/EBADARCHIVE）、PATH 前置失败 tar 不影响备份恢复、坏数据/半截行保留、不可写目录（同名文件占位、单文件只读）、单进程 40 并发 + 3 进程跨进程并发、隔离 profile 的卸载/重装；`shadow.test.mjs` 与 `bili-import.test.mjs` 覆盖 shadow-run 观察器（含 msg-index.json 优先、老 trace 回退）与 billion-context 只读导入（含 WAL 库/干净库快照不触碰活库 sidecar、同 wireIndex 混排噪音过滤、traceRef 语义、损坏 payload 与旧 schema 容错）；`index.test.mjs`（41 项）覆盖原文索引的构建/命中/重建幂等、删 `index/` 重建、缓存坏/半截/版本不匹配/字段缺失自动重建、索引目录不可写回退、只读不改 raw/facts 字节、`mem_status.index` 诊断；`scale.test.mjs`（34 项）覆盖 `bench/gen-corpus.mjs` 路径守卫与确定性、万级语料（10,500 原话 / 3,200 事实）下的 status/recall/read/glance/search、导出不截断、新实例缓存命中且结果一致（可用 `M4_SCALE_RECORDS` / `M4_SCALE_FACTS` 调小规模）。

`tests/owner.test.mjs` 需要宿主模块（`DSH_HOST_NODE_MODULES` 或默认路径），其余测试只用临时目录与假 ctx，不联网、不下载模型、不碰真实 `~/.dsh/memory-tracks`。
