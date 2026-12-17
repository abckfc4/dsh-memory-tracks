# dsh-memory-tracks · 多轨记忆

> 压缩可以降采样，原文不许消失。

DSH 的上下文压缩会把一段对话折成摘要。折完之后，模型手里只剩下摘要——原话回不来了。这个插件把每条原话和每件记下的事都留在本地的公开格式里：压缩之后，仍能用一行字把当时那句话原样捞回来。

插件不接管宿主的压缩引擎。核心是基于本地文件（JSONL / Markdown）的原文轨、事实轨、线索、日记、经验与里程碑；语义检索和自动归纳是可选能力，默认不调用外部模型。

## 安装

先克隆仓库：

```bash
git clone https://github.com/abckfc4/dsh-memory-tracks.git
```

直接通过 GitHub 作为 bundle 安装：

```bash
dsh plugin --profile desktop add github:abckfc4/dsh-memory-tracks
```

也可以克隆到本地后安装目录：

```bash
dsh plugin --profile desktop add /path/to/dsh-memory-tracks
```

或在 DSH 的 `plugin_manager` 里用 `install_bundle` 指向这个目录。装完重启一次宿主。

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

## 工具（36 个）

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
| `mem_dream` | 同层近似重复的两条：保留新的、旧的挂「被取代」；默认只试跑 |
| `mem_distill` | 可选：把事实轨（只读 audit=ok）按主题归纳成候选规则 |
| `mem_distill_review` / `mem_distill_undo` | 审核候选规则 / 撤销自动归纳 |
| `mem_health` | 召回自测 recall@5、孤儿比例、取代链、体积 |
| `mem_mood` | 八维情绪状态（带半衰期），返回「此刻该怎么说」 |
| `mem_mark` | 钉一个里程碑 |
| `mem_days` | 起始日、天数、原话/事实/里程碑/日记/经验计数 |
| `mem_greet` | 按钟点和心情给一句本地问候 |
| `mem_night` | 从某天原话里挑一句，配一句晚安 |
| `mem_fridge` | 抽一句三天以前的原话 |
| `mem_anniv` | 从里程碑里认 MM-DD 纪念日，算还有几天 |
| `mem_backup` / `mem_restore` | 整目录备份 / 只补不覆盖的恢复 |
| `mem_search` | 一句话搜遍原话、事实、日记、信、经验、里程碑 |
| `mem_conflict` | 挑出可能互相矛盾的事实对（只读） |
| `mem_recap` | 最近几天的回顾小报（本地规则） |
| `mem_vault` | 打开本地只读记忆本页面（默认 `http://127.0.0.1:18800/memory`） |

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
    # distillKeyPath: ~/.config/dsh/memory-tracks.key   # 也可用环境变量 DASHSCOPE_API_KEY
    # distillModel: qwen-plus
```

- **本地语义检索**：依赖 `@huggingface/transformers`（已在正式依赖里，安装时自动装好）；模型 `Xenova/bge-small-zh-v1.5` 随仓库自带在 `models/`，本机推理，不联网下载。模型缺失、装不上或手机环境会自动退回字面匹配。
- **自动归纳**：只在显式开启并配置 API Key 时调用 DashScope 兼容接口；默认关闭，不开启就不联网。
- **注入卡**：每轮固定的小段说明，只保留变化很慢的内容，避免每轮改字导致前缀缓存重算。

## 自测

```bash
node tests/selftest.mjs
```

用假 ctx 起一遍真实调用序列，覆盖注册、注入、落盘、欠账、原文取回、事实取代、导入导出、归档、情绪、里程碑、晚安曲、冰箱贴、纪念日、备份恢复等断言。

## 边界

1. 不接管宿主的压缩引擎。
2. 本地优先：默认只读写本地文件；语义检索用自带模型在本机跑，不联网；只有开启自动归纳（调用你配置的模型服务）时才会联网。
3. **原文轨永不删**：超过 `maxRawDays` 的日子按月压缩进 `archive/`；压缩并校验成功才移走原目录，失败就原地留着。
4. 删掉数据目录即可归零；不写宿主 profile。

## License

MIT · Copyright (c) 2026 dsh-memory-tracks contributors

## 姊妹项目

[dsh-think-loop-guard](https://github.com/abckfc4/dsh-think-loop-guard) —— 思考去重守卫：模型推理陷入重复循环时掐断并重试。
