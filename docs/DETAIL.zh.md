![左边：一份被压得很短的摘要；右边：同一个窗口里，摘要旁边放着一本还能翻回原句的原文册。](preview.svg)

## 它解决什么

上下文一压缩，模型拿到的是一份**摘要**——结构和取舍由摘要生成器决定。压缩因此变成一扇**单向门**：过了门，原话再也回不来。

多轨记忆不做「更多记忆」，只做一件事：**让压缩变成降采样**。

| 轨道 | 落在哪 | 压缩够得着吗 |
|---|---|---|
| 每轮注入卡 | 上下文 | 会被折掉 |
| 原文轨 `raw/日期/会话.jsonl` | 本地文件 | 折不掉 |
| 事实轨 `facts.jsonl` | 本地文件 | 折不掉 |

## 三条轨道

1. **原文轨**：用户和助手的原话逐条追加进 JSONL，不摘要、不切碎。公开格式，记事本可以打开。
2. **事实轨**：一行一条事实/教训/决定，带 `ref` 指回原话，带 `supersedes` 指回它取代的那条。**取代不删**——旧的留在文件里，只是不再生效，这样「为什么变了」还能查。
3. **注入卡**：每轮一小段（默认 400 字以内）：数据在哪、怎么查、还欠着哪笔账。

## 工具（31 个）

核心：`mem_note`（落笔）、`mem_recall`（原文 + 事实检索）、`mem_read`（按 rid 取原话）、`mem_glance`（一句话快速找相关事实）、`mem_status`（状态）、`mem_chain`（沿引用链走）、`mem_card` / `mem_card_used`（方法卡）、`mem_recall_used` / `mem_rule_used`（使用反馈）。

记录与整理：`mem_intend`（未结线索）、`mem_diary`（日记）、`mem_exp`（经验）、`mem_timeline`（按天原文）、`mem_import`（导入）、`mem_export`（导出）、`mem_letter`（信）、`mem_poem`（拼诗）、`mem_distill`（`action=run/review/undo`，可选候选规则归纳）、`mem_reflect`（`action=report/merge/recap/commit`：体检 + 重复合并 + 阶段回顾 + 显式提交取代关系）、`mem_backup` / `mem_restore`（备份恢复）、`mem_search`（全库搜）、`mem_vault`（本地记忆本页面）。旧拆分工具 `mem_dream`、`mem_health`、`mem_conflict`、`mem_recap`、`mem_distill_review`、`mem_distill_undo` 已收进这两个统一入口，不再单独注册。

反思默认只跑本地规则（`report` 会写报告与游标，`dryRun:true` 才完全不落盘）：首次取最近 3 天尾部，之后在无新尾部时从最早未反思原话回填到尾部起点；`reflections/state.json` 留 `tail`、`tailStartKey`、`backfill` 游标与每日计数，每次报告写入 `reflections/<时间>-<runId>.md`。每天默认最多 2 次（1 次尾部 + 1 次历史回填）、每次约 200 条；空闲 15 分钟才启动，用户活动会中止批次且不写游标，连续打断自动退避。私密记录跳过摘要，结果带事实 id/ref，`commit` 必须有显式 `decisions` 才写 `supersedes`。

情绪与日常：`mem_mood`（八维情绪）、`mem_mark`（里程碑）、`mem_days`（日子计数）、`mem_greet`（问候）、`mem_night`（晚安曲）、`mem_fridge`（旧话）、`mem_anniv`（纪念日）。

## 网络与依赖

- 核心只使用本地文件；不接管宿主的压缩引擎。
- 语义检索依赖 `@huggingface/transformers`（正式依赖）和随仓库自带的小模型 `Xenova/bge-small-zh-v1.5`（MIT）；模型在本机推理，不联网下载；缺失或装不上会退回纯字面检索。
- 可选自动归纳默认关闭；开启并配置 API Key 后才会调用你指定的模型服务。
- 除上述可选能力外，不向外部发送数据，也不保存任何内置密钥；密钥通过环境变量或本机文件提供。

## 数据放在哪

默认 `~/.dsh/memory-tracks/`，可在配置里改 `dir`：

```
memory-tracks/
├─ raw/2026-11-25/<会话>.jsonl   原文，逐条追加
├─ archive/2026-11.jsonl.gz      旧日期归档（校验通过后才移出 raw/）
├─ facts.jsonl                   事实，一行一条，带 ref / supersedes
├─ diary/                        日记
├─ experiences/                  经验
├─ cards/                        方法卡
└─ models/                       可选本地语义模型
```

删掉这个目录就等于从零开始，不会污染任何宿主状态。
