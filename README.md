# dsh-memory-tracks · 多轨记忆

> 压缩可以降采样，原文不许消失。

**给在 DeepSeek Harness 里长时间聊天、做事的普通人**：上下文一压缩，模型手里只剩摘要，原话就回不来了。这个插件把每条原话和每件记下的事都留在本地公开格式的文件里——压缩、重启、换进程之后，仍能用一句话把当时那句话一字不差地捞回来，并告诉你每条事实出自哪句原话。

- **留得住**：原话自动落本地 JSONL，公开格式，压缩/重启不丢。
- **查得回**：一句话找到旧事；`mem_read` 按 `rid` 取回原文，一个字都不摘要；事实带 `ref` 指回出处。
- **能整理**：重复的合并建议、旧事实被新事实取代都留痕，删不删、合不合由你决定，不静悄悄删。
- **归自己**：本地优先，可导出、备份、恢复、卸载；不装语义模型也能用。

**English TL;DR** — Local-first durable memory for DeepSeek Harness: raw transcripts stay on disk and can be recalled verbatim, facts carry a `ref` back to the source quote, and `mem_reflect` produces evidence-backed review reports. Public default is `edition: core` with 14 tools; `edition: full` keeps 35 tools (advanced + companion + experimental). No external model is required · MIT. 详见 [English detail](docs/DETAIL.md) 与 [Advanced & experimental](docs/ADVANCED.md)。

<p align="center">
  <a href="https://github.com/abckfc4/dsh-memory-tracks/releases/tag/v1.1.0"><img alt="GitHub release" src="https://img.shields.io/github/v/release/abckfc4/dsh-memory-tracks"></a>
  <a href="https://www.npmjs.com/package/dsh-memory-tracks"><img alt="npm" src="https://img.shields.io/npm/v/dsh-memory-tracks"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node >= 22" src="https://img.shields.io/badge/node-%3E%3D22-3c873a">
  <img alt="DSH plugin" src="https://img.shields.io/badge/DSH-plugin-8b5cf6">
</p>

> **发行状态**：当前版本 **v1.1.0**（大众核心档与自选开关、开箱自检、数据安全与恢复、性能与可重建索引、本地可视化工作台、文档重排）。发行说明见 [CHANGELOG](CHANGELOG.md)，验收记录见 [发行清单](docs/RELEASE-CHECKLIST.md)。

<p align="center">
  <img src="docs/demo.gif" alt="dsh-memory-tracks: raw quotes, facts with refs, and reflection reports" width="100%">
</p>

## 5 分钟最快上手

### 1. 安装

推荐 **Node 24**（`engines.node` 要求 `>=22`）。三种装法任选其一，装完重启一次宿主：

```bash
# A. 从 npm 装（当前 1.1.0）
dsh plugin --profile desktop add dsh-memory-tracks

# B. 从 GitHub 作为 bundle 装
dsh plugin --profile desktop add github:abckfc4/dsh-memory-tracks

# C. 本地克隆后装目录
git clone https://github.com/abckfc4/dsh-memory-tracks.git
dsh plugin --profile desktop add /path/to/dsh-memory-tracks
```

也可以在 DSH 的 `plugin_manager` 里用 `install_bundle` 指向这个目录。想装本地开发版，把上面命令里的包名换成本地目录或打包出的 `.tgz`。

**离线 / 可选语义依赖（不用管也能用）**：核心 14 个工具**不依赖任何需要编译的包**，`npm install --offline --omit=optional --legacy-peer-deps` 只装本插件 1 个包即可跑；`--ignore-scripts` 也不影响核心。**语义模型权重和运行库都不随包分发**，`models/` 只留说明与空位；不准备它们时检索自动退回字面匹配，`mem_status` 会写明「字面模式：缺运行库/模型加载失败（…）」，不报错、不挡核心工具。想要语义检索的人自行准备运行库 `@huggingface/transformers`（可选 peer dependency，不会自动安装）和模型 `Xenova/bge-small-zh-v1.5`，放到 `<数据目录>/models/` 或 `autoRecallModelCache` 指定目录；默认 `autoRecallDtype: q8`。下载地址、目录结构与 SHA-256 见 [models/README.md](models/README.md)。插件本身不会联网下载模型。运行库示例：

```bash
npm i @huggingface/transformers
```

pnpm 11 在你自行安装语义运行库后若提示 `ERR_PNPM_IGNORED_BUILDS`（`onnxruntime-node` / `protobufjs` / `sharp` 的构建脚本被拦），**只影响语义增强**，不影响核心安装；需要语义检索时在该 profile 的 `pnpm-workspace.yaml` 里放行即可：

```yaml
allowBuilds:
  onnxruntime-node: true
  protobufjs: true
  sharp: true
```

> pnpm 11 的放行行为本仓库未在真实 pnpm profile 复验（只按语义与文档评估）；npm 路径已实测。见 [发行清单](docs/RELEASE-CHECKLIST.md) 的未覆盖项。

### 2. 最小配置

**不写 YAML 也能用**：所有配置项都有默认值。数据目录默认 `~/.dsh/memory-tracks`，想换位置只写 `dir`；想用大众核心面（推荐）加一行 `edition: core`。过渡期 `edition` 不写时仍是 `full`（35 个工具，老用户升级不会突然少工具）。

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks       # 数据目录（可省略，默认即此值）
    edition: core                   # 推荐：core（大众核心 14 个）| full（全功能兼容 35 个）
```

### 3. 说几句话

装完重启宿主，正常聊天就行。原话自动落盘（`<dir>/raw/<日期>/<会话>.jsonl`），不用每句都喊「记住」。

想让模型把某件事实/决定/教训单独记下来，直接说「记住：评审会改到周四上午十点」；模型会调 `mem_note`，把一条事实写进 `facts.jsonl`，并尽量用 `ref` 指回说这句话的原话。

### 4. 重启后取回原话与事实

关掉宿主再打开，直接问模型：

- 「我们上次说的评审会改到几点？」→ 模型调 `mem_recall`（同时搜原文轨与事实轨，每条结果带 `rid` / `ref`），再用 `mem_read` 按 `rid` 取回**原话**，一字不改。
- 「把那次评审会的结论记成一条事实」→ `mem_note` 落一条事实，带 `ref` 指回原话。
- 「看看这周我们都聊了什么」→ `mem_timeline` 按天看原文；`mem_search` 一句话搜遍原话、事实、日记等。

不用记命令：这些都以工具的形式交给模型，你用自然语言说就行。

### 5. 自检：`mem_status`

第一次用先让模型调一次 `mem_status`。它会用中文直接告诉你四件事（任何一项没就绪都写清原因，不用翻日志）：

| 诊断行 | 含义 |
|---|---|
| 档位 | `core（大众核心） · 可用工具 14 个`，或 `full（全功能兼容） · 可用工具 35 个` |
| 数据目录 | `（可写）` 或 `不可写：<原因>`（不可写时只读能力仍可用） |
| 语义回忆 | `已开启` / `已关闭` / `尚未触发` / `字面模式：缺运行库/模型加载失败（<原因>）` |
| 网页端口 | `已监听 127.0.0.1:<port>` / `被占用/不可用：<原因>` / `启动中` |

下面还有原文轨/事实轨条数、今天写了多少、欠账等统计。`mem_status` 本身不加载语义模型。

## 备份与恢复

**备份 → 拷出去 → 恢复**（推荐步骤）：

1. 让模型调 `mem_backup`（可带 `label`）。备份落在 `<dir>/backup/memtracks-<时间>[-<label>].tgz`——**包在数据目录里面**。
2. **清空数据目录前，先把包拷到数据目录之外**（桌面、U 盘）。清空会把 `backup/` 一起删掉。
3. 需要时调 `mem_restore({ path: "<拷出去的 .tgz 绝对路径>", dryRun: true })` 先看会补哪些（`wouldAdd` / `skipped` / `sample`）；确认后 `dryRun: false` 才写盘。
4. 恢复完 `mem_recall` / `mem_read` 即可用；原 `rid`、事实 id、`supersedes`、日记、里程碑都按原样回来。

**恢复只补缺，绝不覆盖、绝不删除**：本地已存在的非空文件一律跳过（`skipped`）；本地改过的 `facts.jsonl` 保留本地版本。唯一例外：本地同名文件是 0 字节占位（启动时预建的空壳）且备份里那份有内容时视为空缺补入。恢复前先在内存里校验包内路径，恶意包/坏包整包拒绝、一条都不写盘（`EUNSAFEPATH` / `EBADARCHIVE`）。备份恢复只用 Node 内置模块读写 `.tgz`，不依赖系统 `tar`。

**坏数据不会崩**：`facts.jsonl` 或 `raw/` 里出现坏行/半截行，启动与检索跳过坏行、有效数据照常可查，坏行原样保留（不为了「修好」重写原文）。数据目录不可写时 `mem_status` 报 `不可写：<原因>`，只读能力仍可用，写操作返回结构化错误、不抛崩。

更多细节（并发锁、归档校验、`.tgz` 安全上限、升级/降级证据）见 [进阶与实验文档](docs/ADVANCED.zh.md)。

## 本地工作台（`/ui`）

插件启动后在本机回环地址起一个本地网页（默认 `http://127.0.0.1:18800/ui`，端口由 `webPort` 决定，只监听 `127.0.0.1`；离线可用，不引用任何外部 CDN / 网络字体 / 在线图标）。左侧唯一固定导航栏五张大卡，点一张大卡后主区顶部只显示该类的小类标签：

| 大卡 | 小类 | 能做什么 |
|---|---|---|
| **总览** | 状态与轨道 | 插件名 / 版本与发行状态（`1.1.0 已发布`）、档位、可用工具数、运行是否正常、数据目录可写、语义模式及字面回退原因、最近自动整理结果；记忆结构速览（原话 → 事实/决定/教训 → 规律/经验；另有日记/信/里程碑）；**记忆轨道图**（点击节点高亮关联链） |
| **功能开关** | 进阶整理 7｜个人记录 10｜实验功能 4 | 一张大卡管所有自选模块启停：顶部窄栏说明大众核心 14 项固定可用（不混进开关行）；每个模块显示中文名、一句话用途、最右开关；点行原地展开依赖、关掉影响、当前是否生效 / 是否需重载 |
| **记忆库** | 原话时间线｜事实｜关系图 | 原话按时间/角色呈现，点开看原文与关联事实；事实只展示当前有效内容（被取代/缺出处/私密默认不摆出），点条目展开出处原话、取代链与支撑方法卡；关系图同轨道图 |
| **自动整理** | 运行状态｜整理日志 | 只读：反思/归纳模式、是否可用、今日次数/限额、最近结果；日志来自真实 `organize-log.jsonl` / `reflections/runs.jsonl` / `distill-daily.jsonl`（写盘才记，dryRun 不记），含依据的 keep/drop、耗时与跳过/失败原因；不提供人工待办队列 |
| **数据与备份** | 存储位置｜备份恢复｜导入导出｜索引状态 | 真实路径/大小/可写状态；`mem_backup` / `mem_restore`（先预演再确认写入，只补缺不覆盖）；`mem_import` / `mem_export`（导入先预演、确认后写原文轨）；索引 mode/cache/路径/大小与需确认的重建 |

**功能开关怎么生效**：`edition` 只是**初始预设**（`core` → 21 个自选模块默认关闭、只注册核心 14 个；`full` → 默认全开 35 个），**不是硬上限**。无论 `core` 还是 `full`，都能在工作台「功能开关」把 21 个自选模块任意打开/关闭：打开即真实注册工具、关闭即注销并拦截调用，**即时生效**；选择写入数据目录的 `workbench-config.json`（`{version:2, edition, overrides:{tool:true|false}, disabledModules:[...], updatedAt}`，临时文件 + rename 原子写，`overrides` 是用户覆盖层、未覆盖的模块跟随当前 `edition` 预设），重启后保持；删掉该文件即回到 `edition` 预设。旧 v1 文件（只有 `disabledModules` 列表）按「列表里的关、其余跟随预设」兼容读取。也可在配置里写 `disabledModules: [...]` 作为初始关闭项（文件优先）。**关闭只停用、不删数据**；大众核心 14 项固定可用、不可关闭。`mem_distill` / `mem_shadow_report` 的后台部分（`autoDistill` / `distillDaily` / `shadow`）只在启动时读取，页面会提示需重载宿主；其余工具注册即时生效。

> 本地接口都在 `/api/wb/*`（仅回环；变更请求必须带 `x-wb-request: 1`，带 `Origin` 时必须为本机；静态资源走白名单，无任意文件读取；页面数据一律 JSON + `textContent` 渲染防 XSS）。既有 `/memory`、`/vault` 页面与全部工具行为不变。

## 常见问题 / 排错

- **搜不到旧话？** 先确认数据目录（`mem_status` 的「目录」行）和当时是不是同一个 `dir`。`mem_recall` 是字面匹配：换个更具体的关键词/人名/数字再试；也可以 `mem_timeline` 按天找。真没说过时 `mem_recall` 会明说「没搜到」。
- **`mem_status` 显示「字面模式」？** 语义增强的运行库和权重都要自己准备；缺 `@huggingface/transformers` 或缺对应精度的模型文件时自动退回字面，核心工具照常可用。按上面「可选语义依赖」及 [models/README.md](models/README.md) 自行准备。
- **`mem_status` 显示数据目录不可写？** 检查 `dir` 是否被同名文件占用、路径是否存在、是否有写权限；Windows 上注意不要指向受保护目录。不可写期间只读工具仍可用。
- **`mem_status` 显示网页端口被占用？** 换一个 `webPort`（默认 18800）；只影响本地只读记忆本页面 `/memory`，不影响记忆读写。
- **升级后工具变少了 / 变多了？** 看 `edition` 与「功能开关」：`edition` 只是初始预设——`core` 默认只注册 14 个大众核心工具，`full` 默认 35 个（含进阶整理、陪伴与个人记录、实验）；在本地工作台 `/ui` 的「功能开关」里可以随时打开/关闭任意自选模块（即时生效、重启保持），实际可用功能以你的开关为准。过渡期不写 `edition` 默认 `full`；写错值会明确报错，不会静默当成 `full`。
- **卸载会不会删数据？** 不会。`dsh plugin --profile <名字> remove dsh-memory-tracks` 只从 profile 移除插件，数据目录（默认 `~/.dsh/memory-tracks/`）原样保留；想归零手动删它即可。重装后同一 `dir` 自动找回原数据。
- **换机器？** 旧机 `mem_backup` 并把包拷出数据目录 → 新机装插件 → `mem_restore` 先 `dryRun: true` 看清单，再 `dryRun: false`。
- **想关掉自动行为？** 自动回忆 `autoRecall: false`、自动反思 `reflectAuto: false`、语义 `autoRecallSemantic: false`；`core` 下 `owner` / `shadow` / 自动归纳即使写了 `true` 也不生效。

## 数据放在哪

默认 `~/.dsh/memory-tracks/`（可用 `dir` 改）。核心几项：

| 路径 | 内容 |
|---|---|
| `raw/<日期>/<会话>.jsonl` | 原话，一行一条：`{rid, uid, at, sid, who, text, norm, kind}` |
| `facts.jsonl` | 事实/决定/教训/原则/偏好，一行一条；带 `ref` 指回原话、`supersedes` 指回被取代的旧条 |
| `archive/<YYYY-MM>.jsonl.gz` | 超过 `maxRawDays` 的旧日期归档（压缩并校验成功才移出 `raw/`，原文不删） |
| `backup/` | `mem_backup` 的 `.tgz`（在数据目录里面，清空前先拷出去） |
| `index/raw-index-v1.jsonl` | 原文轨的可重建索引缓存。**不是数据**：删掉整个 `index/` 即可，下次自动从 `raw/` + `archive/` 重建，结果不变 |
| `export/`、`reflections/`、`diary/`、`experiences/`、`cards/`、`trace/` 等 | 导出包、反思报告、日记、经验、方法卡与实验产出（完整列表见进阶文档） |
| `workbench-config.json` | 本地工作台「功能开关」的持久化设置（v2：`overrides` 用户覆盖层 + 派生 `disabledModules` 列表；原子写；删掉即回到 `edition` 预设） |
| `organize-log.jsonl` | 自动整理真实写盘的留痕（`dream` 合并、`mem_reflect report/commit`、`auto-distill`；dryRun 不记），供工作台「自动整理」只读展示 |
| `imports/` | 工作台「导入导出」列出的待导入 `.jsonl` 候选文件（可放这里，也可直接填绝对路径） |

`rid` 是回读原话的钥匙；`ref` 指向支撑一条事实的那句原话；`supersedes` 指向旧版本。**取代不删**，旧条留在文件里但不再生效。

## 隐私与边界

- **默认只在本地读写文件**，不向外部发送数据；没有内置密钥。
- **例外只有你显式开启的**：① 自动归纳（`autoDistill` / `distillDaily`，默认关，仅 `full`；开启并配置 API Key 后才会调用你指定的 DashScope 兼容接口）；② 单 owner 压缩引擎（`owner: true`，默认关，仅 `full` 实验能力；摘要请求走你当前配置的模型路由，会产生真实模型调用）。两者默认都不开，`core` 下强制关闭。
- **语义检索**（可选，默认不开箱即用）由使用者自备的运行库和小模型 `Xenova/bge-small-zh-v1.5` 在本机推理；包内不携带权重、不会自动下载，缺运行库/模型时退回字面。
- **不夸「绝对安全」**：数据是你本机上的明文 JSONL 文件，能读这个目录的人就能读内容；没有加密静态存储。敏感内容请自行用系统权限或加密盘保护；`ns=private` / `ns=isolated` 的记录不进自动报告、健康抽检与合并建议，但这只是插件内的过滤，不是加密。
- **删除/保留/恢复**：原文轨永不自动删（只归档）；事实被取代不删；恢复只补缺不覆盖；备份包在数据目录内，清空前先拷出；卸载不删数据，删不删由你。
- **降级回滚**：1.1.0 直接读 v1.0.2 数据、无需迁移；用回旧版也能读新版写的数据（`raw/`、`facts.jsonl` 格式未变）。升级前仍建议先 `mem_backup`。实验能力（`owner` / `shadow` / `bili` 导入）只属于 `full`，默认关闭。
- **插件不接管宿主压缩引擎**：默认不碰宿主上下文压缩；`core` 下实验能力强制关闭。

## 配置（分组）

所有配置项都有默认值，一项不写也能用；**最少只配 `dir`**。完整清单与默认值见 [进阶与实验文档](docs/ADVANCED.zh.md#完整配置)。

### 基本不用改

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks       # 数据目录（默认即此值）
    edition: core                   # core（大众核心 14 个）| full（全功能兼容 35 个）；过渡期默认 full
```

### 常见进阶

```yaml
    webPort: 18800                  # 本地只读记忆本 /memory 的端口（只监听 127.0.0.1）
    maxRawDays: 40                  # 超过的日期压进 archive/（原文不删）
    recentFacts: 4                  # 注入卡带几条最近事实（0–10）
    autoRecall: true                # 自动回忆（默认开，本地检索）
    autoRecallSemantic: true        # 字面 + 本地语义（缺运行期自动退回字面）
    reflectAuto: true               # 空闲时自动跑本地反思（默认开，只读本地规则）
    reflectIdleMinutes: 15          # 空闲多久后触发
    reflectMaxPerDay: 2             # 每天最多完成次数（1–5）
    inject: true                    # 是否往系统提示注入小卡片（默认开）
    order: 955                      # 注入卡排序
```

### 实验（仅 `full` 生效，`core` 强制关闭；默认都关）

```yaml
    owner: false                    # 单 owner 压缩引擎（实验性，默认关；只有 true 才接管 ctx.compaction）
    shadow: false                   # shadow-run 观察器（实验性，默认关；true 才注册 llm/stream 旁听）
    autoDistill: false              # 自动归纳候选（需配置 API Key；默认关）
    distillDaily: false             # 每日自动归纳（默认关）
    # 其余 owner* / shadowDir / distill* / biliDbPath 等见进阶文档
```

> 实验/陪伴能力的完整说明、35 工具表、shadow-run、billion-context 只读导入、owner 引擎、性能与索引、M3 安全细节，全部在 [docs/ADVANCED.zh.md](docs/ADVANCED.zh.md)（英文：[docs/ADVANCED.md](docs/ADVANCED.md)）。

## 工具（`edition: core` 14 个）

| 工具 | 作用 |
|---|---|
| `mem_note` | 记一条事实/决定/教训/原则/偏好；可带 `ref` 指回原话、`supersedes` 指回被取代的旧条（取代不删） |
| `mem_recall` | 按字面同时搜原文轨与事实轨，每条带 `rid`；可传 `since`/`before`（`2026-11-20` 或 `7d`/`12h`）；事实轨默认跳过被取代、`audit: "no"` 与 `expired` 的旧条 |
| `mem_glance` | 拿一句话快速找最相关的几条事实，一行一条 |
| `mem_read` | 按 `rid` 取回原话，一个字都不摘要 |
| `mem_status` | 开箱自检 + 状态：档位与工具数、数据目录是否可写、语义回忆状态、网页端口、条数与欠账 |
| `mem_search` | 一句话搜遍原话、事实、日记、信、经验、里程碑 |
| `mem_timeline` | 按天看原文轨：哪天多少条、先说了什么 |
| `mem_chain` | 顺着引用关系在事实、原话、方法卡、规律、原则之间走 |
| `mem_reflect` | 反思与核对：`report`（默认，写报告与游标，`dryRun: true` 才不落盘）、`merge`（默认试跑）、`recap`、`commit`（必须显式给 `decisions` 才写 `supersedes`） |
| `mem_import` | 把 JSONL/JSON 历史原话导进原文轨，重复自动跳过 |
| `mem_export` | 事实、线索、日记、经验打成可读 Markdown 包 |
| `mem_backup` | 整目录备份成 `.tgz`（落在 `<dir>/backup/`） |
| `mem_restore` | 只补缺不覆盖的恢复（`.tgz`/`.tar.gz` 任意路径；解压目录限 `<dir>/backup/` 内） |
| `mem_vault` | 打开本地只读记忆本页面（`http://127.0.0.1:<webPort>/memory`；可选年轮页需配置 `genScript`） |

`edition: full` 另有 21 个工具（进阶整理 7、陪伴与个人记录 10、实验 4），见 [进阶与实验文档](docs/ADVANCED.zh.md#工具edition-full-35-个)。

## 文档地图

| 文档 | 内容 |
|---|---|
| [docs/DETAIL.zh.md](docs/DETAIL.zh.md) / [docs/DETAIL.md](docs/DETAIL.md) | 插件详情页（中 / 英）：它解决什么、核心工作流、数据与隐私、工具与配置概览 |
| [docs/ADVANCED.zh.md](docs/ADVANCED.zh.md) / [docs/ADVANCED.md](docs/ADVANCED.md) | 进阶与实验（中 / 英）：`full` 35 工具、陪伴、shadow-run、billion-context 只读导入、单 owner 压缩引擎、反思细节、M3 数据安全细节、M4 性能与索引、完整配置 |
| [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md) | 发行验收清单：快照、打包、干净安装、冷启、回归、隐私审查、用户批准闸门 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录（1.1.0 发行说明） |

## 自测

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

全部用临时目录与假 ctx（owner 测试需宿主模块，见 `tests/owner.test.mjs` 顶部说明），不联网、不下载模型、不碰真实 `~/.dsh/memory-tracks`。各套件覆盖范围见 [进阶与实验文档](docs/ADVANCED.zh.md#自测与回归)。

## 边界

1. 默认不接管宿主的压缩引擎；只有 `edition: full` 且显式 `owner: true` 才启用实验性的单 owner 压缩引擎，且先要把宿主自带的压缩实现关掉。`edition: core` 下 `owner` / `shadow` 强制关闭。
2. 本地优先：默认只读写本地文件；语义检索在用户自备运行库与本地权重后本机跑，插件不自动联网下载；只有开启自动归纳或 owner 摘要（你配置的模型服务）时才会联网。
3. **原文轨永不删**：超过 `maxRawDays` 的日子按月压缩进 `archive/`；压缩并校验成功才移走原目录，失败就原地留着。
4. 删掉数据目录即可归零；不写宿主 profile。

## License

MIT · Copyright (c) 2026 dsh-memory-tracks contributors

## 姊妹项目

[dsh-think-loop-guard](https://github.com/abckfc4/dsh-think-loop-guard) —— 思考去重守卫：模型推理陷入重复循环时掐断并重试。

---

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
