# Changelog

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
