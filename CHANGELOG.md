# Changelog

## 0.9.10

- 文档对齐代码：语义检索模型随仓库自带、本机推理、不联网下载；`@huggingface/transformers` 为正式依赖。
- `mem_glance` 默认跳过私密事实（`ns=private`），新增 `include_private` 参数，与 `mem_recall`、搜索、导出保持一致。
