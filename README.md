# dsh-memory-tracks · 多轨记忆

> 压缩可以降采样，原文不许消失。

DSH 的上下文压缩会把一段对话折成摘要。折完之后，模型手里只剩下摘要——原话回不来了。这个插件把每条原话和每件记下的事都留在本地的公开格式里：压缩之后，仍能用一行字把当时那句话原样捞回来。

插件不接管宿主的压缩引擎。核心是基于本地文件（JSONL / Markdown）的原文轨、事实轨、线索、日记、经验与里程碑；语义检索和自动归纳是可选能力，默认不调用外部模型。

**English TL;DR** — Local-first durable memory for DeepSeek Harness: raw transcripts stay on disk and can be recalled verbatim, facts carry a `ref` back to the source quote, and `mem_reflect` produces evidence-backed review reports with persisted cursors. 31 tools · no external model required · MIT.

<p align="center">
  <a href="https://github.com/abckfc4/dsh-memory-tracks/releases/tag/v1.0.2"><img alt="GitHub release" src="https://img.shields.io/github/v/release/abckfc4/dsh-memory-tracks"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node >= 22" src="https://img.shields.io/badge/node-%3E%3D22-3c873a">
  <img alt="DSH plugin" src="https://img.shields.io/badge/DSH-plugin-8b5cf6">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="dsh-memory-tracks: raw quotes, facts with refs, and reflection reports" width="100%">
</p>

## 安装

直接装 npm 包：

```bash
dsh plugin --profile desktop add dsh-memory-tracks
```

或者通过 GitHub 作为 bundle 安装：

```bash
dsh plugin --profile desktop add github:abckfc4/dsh-memory-tracks
```

也可以克隆到本地后安装目录：

```bash
git clone https://github.com/abckfc4/dsh-memory-tracks.git
dsh plugin --profile desktop add /path/to/dsh-memory-tracks
```

或在 DSH 的 `plugin_manager` 里用 `install_bundle` 指向这个目录。装完重启一次宿主。

> **pnpm 11 首次安装提示 `ERR_PNPM_IGNORED_BUILDS`？** 这不是包缺失。pnpm 11 会拦下依赖的安装脚本，需要你在该 profile 里放行，然后重跑安装命令。在 DSH 插件管理界面批准它列出的待处理构建，或在该 profile 的 `pnpm-workspace.yaml` 中加上：
>
> ```yaml
> allowBuilds:
>   onnxruntime-node: true
>   protobufjs: true
>   sharp: true
> ```
>
> 这是 `@huggingface/transformers` 本地语义依赖的安装授权；不开启语义检索时，其余记忆功能照常工作。

## 数据放在哪

默认在 `~/.dsh/memory-tracks/`，可在配置里改 `dir`：

| 路径 | 内容 |
|---|---|
| `raw/<日期>/<会话>.jsonl` | 原话，一行一条：`{rid, uid, at, sid, who, text, norm, kind}` |
| `archive/<YYYY-MM>.jsonl.gz` | 旧日期归档，压缩成功且校验通过后才移出 `raw/` |
| `facts.jsonl` | 事实 / 决定 / 教训 / 原则 / 偏好，一行一条；带 `ref` 指回原话，`supersedes` 指回被取代的旧条 |
| `diary/<日期>.md` | 第一人称日记 |
| `experiences/` | 带 `when` 关键词的经验（命中才注入） |
| `cards/`、`marks.jsonl`、`mood.json`、`debts.json` | 方法卡、里程碑、情绪、欠账 |
| `models/` | 可选的本地语义向量模型（Xenova/bge-small-zh-v1.5，MIT） |

`rid` 是回读原话的钥匙；`ref` 指向支撑一条事实的那句原话；`supersedes` 指向旧版本。**取代不删**，旧条留在文件里但不再生效。

## 工具（31 个）

| 工具 | 作用 |
|---|---|
| `mem_note` | 记一条事实/决定/教训/原则/偏好；可带 `ref` 与 `supersedes` |
| `mem_recall` | 按字面同时搜原文轨与事实轨，每条带 `rid`；可传 `since`/`before`（`2026-11-20` 或 `7d`/`12h`） |
| `mem_glance` | 按一句话快速找最相关的几条事实，一句话一行 |
| `mem_card` / `mem_card_used` | 按问题找方法卡 / 回报方法卡有没有帮上忙 |
| `mem_recall_used` / `mem_rule_used` | 回报检索结果、规则是否真的有用 |
| `mem_read` | 按 `rid` 取回原话，一个字都不摘要 |
| `mem_chain` | 顺着引用关系在事实、原话、方法卡、规律、原则之间走 |
| `mem_status` | 条数、有效/被取代、今天写了多少、欠账 |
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

旧的拆分工具名（`mem_dream`、`mem_health`、`mem_conflict`、`mem_recap`、`mem_distill_review`、`mem_distill_undo`）已不再对外注册，统一收进 `mem_reflect` 和 `mem_distill`。

### 反思：从尾部拆起，再回填历史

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

## 配置

在 `cordis.patch.yml` 的插件条目下：

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks       # 数据目录
    cardBudget: 400                 # 注入卡字数上限
    recentFacts: 4                  # 卡上带几条最近事实
    webPort: 18800                  # 只读页面端口
    maxRawDays: 30                  # 超过的日期压进 archive/（原文不删）
    autoRecall: true                # 自动回忆（默认开）
    autoRecallSemantic: true        # 可选：字面 + 本地语义
    autoRecallDtype: fp32           # fp32（默认）或 q8
    autoDistill: false              # 可选：自动归纳候选（默认关）
    distillDaily: false             # 可选：每日自动归纳（默认关）
    reflectAuto: true               # 反思空闲自动跑（默认开；只读本地规则）
    reflectIdleMinutes: 15          # 空闲多久后触发一次反思
    reflectMaxPerDay: 2             # 每天最多完成的反思次数（1-5）
    reflectRecentDays: 3            # 第一次反思先看最近几天
    reflectBatchSize: 200           # 每次最多处理的原文条数
    # distillKeyPath: ~/.config/dsh/memory-tracks.key   # 也可用环境变量 DASHSCOPE_API_KEY
    # distillModel: qwen-plus
```

- **本地语义检索**：依赖 `@huggingface/transformers`（已在正式依赖里，安装时自动装好）；模型 `Xenova/bge-small-zh-v1.5` 随仓库自带在 `models/`，本机推理，不联网下载。模型缺失、装不上或手机环境会自动退回字面匹配。
- **自动归纳**：只在显式开启并配置 API Key 时调用 DashScope 兼容接口；默认关闭，不开启就不联网。
- **注入卡**：每轮固定的小段说明，只保留变化很慢的内容，避免每轮改字导致前缀缓存重算。

## 自测

```bash
node tests/selftest.mjs
node tests/reflect.test.mjs
```

用假 ctx 起一遍真实调用序列，覆盖注册、注入、落盘、欠账、原文取回、事实取代、导入导出、归档、情绪、里程碑、晚安曲、冰箱贴、纪念日、备份恢复等断言；`reflect.test.mjs` 专项覆盖尾部/历史回填游标、每日上限、私密跳过、留档、显式 commit 和空闲 timer。

## 边界

1. 不接管宿主的压缩引擎。
2. 本地优先：默认只读写本地文件；语义检索用自带模型在本机跑，不联网；只有开启自动归纳（调用你配置的模型服务）时才会联网。
3. **原文轨永不删**：超过 `maxRawDays` 的日子按月压缩进 `archive/`；压缩并校验成功才移走原目录，失败就原地留着。
4. 删掉数据目录即可归零；不写宿主 profile。

## License

MIT · Copyright (c) 2026 dsh-memory-tracks contributors

## 姊妹项目

[dsh-think-loop-guard](https://github.com/abckfc4/dsh-think-loop-guard) —— 思考去重守卫：模型推理陷入重复循环时掐断并重试。

---

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
