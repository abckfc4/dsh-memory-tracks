# 语义向量模型：这里只留空位，不随包分发权重

`dsh-memory-tracks` 的核心工具、原话/事实记录、字面检索、备份恢复和工作台都不需要这里的模型。
语义向量回忆是**可选增强**：包内不再携带 ONNX 权重或运行库，默认只走字面检索，也不会自动联网下载模型或运行库；只有你在工作台「语义召回」卡片勾选同意后点「准备」，或运行 `node scripts/semantic-setup.mjs prepare --yes`（下载源仅限官方 `https://huggingface.co` 或本机回环镜像）时才会下载。

## 要启用的人自己准备什么

模型：`Xenova/bge-small-zh-v1.5`（上游 `BAAI/bge-small-zh-v1.5`，MIT）。从模型发布页自行下载：

- https://huggingface.co/Xenova/bge-small-zh-v1.5

运行库：`@huggingface/transformers`（可选 peer dependency，没有被本包捆绑，也不会随核心安装自动拉取）。在插件所在的 profile/Node 模块环境中自行准备，使 `lib/embed.mjs` 能解析到它。原生依赖（onnxruntime-node 等）是否可安装取决于你的平台；装不上时照旧退回字面检索，不影响核心。

## 一键准备（推荐）

工作台「自动整理 → 模型归纳设置 → 语义召回（可选增强）」卡片：查看状态 → 勾选同意 → 点「准备」。或命令行（默认只读，`prepare` 必须显式 `--yes` 才联网）：

```bash
node scripts/semantic-setup.mjs status            # 只读探测（不联网）
node scripts/semantic-setup.mjs verify            # 校验本地文件哈希（不联网）
node scripts/semantic-setup.mjs prepare --yes     # 安装可选运行库 + 下载并校验模型
node scripts/semantic-setup.mjs clean             # 清理未完成的 .part
```

默认装到 `<数据目录>/semantic-runtime/`（运行库）与 `<数据目录>/models/`（模型）；可用 `--runtime` / `--cache` 指定。运行库与模型都是可选的，不装不影响核心。

## 放哪里

默认读取当前插件的记忆数据目录，也就是你的 `config.dir`（默认 `~/.dsh/memory-tracks`）下的：

```text
<dir>/models/Xenova/bge-small-zh-v1.5/
  config.json
  tokenizer_config.json
  tokenizer.json
  onnx/model_quantized.onnx     # autoRecallDtype: q8（当前默认，推荐先用这份小的）
  onnx/model.onnx               # autoRecallDtype: fp32（可选，原始大权重；二选一即可）
```

也可以在配置里显式指定 `autoRecallModelCache: <模型父目录>`；该目录下同样按 `Xenova/bge-small-zh-v1.5/...` 组织。不要放到本包的安装目录里，升级/重装可能覆盖。

## 校验（可选）

以下 SHA-256 对应本次从候选中移除的权重与分词文件；自行下载的同一模型文件可据此核对（上游若更新导致哈希变化，请自行判断来源和版本）：

```text
config.json                       d4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f
tokenizer_config.json             e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a
tokenizer.json                    48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26
onnx/model_quantized.onnx         15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc  (24,010,842 bytes)
onnx/model.onnx                   69a0b846f4f116b5e6aabf9546ea6754d02264f3211a13a1bd69b31b8040749a  (94,851,877 bytes)
```

> 大文件的哈希以仓库发行校验记录为准；请不要仅凭本说明相信第三方镜像。模型来源、许可证与可信度由启用者自行判断。

## 状态

没装运行库或缺少对应精度的 ONNX 文件时，`mem_status` 的语义回忆会显示「字面模式」并写明原因，核心照常工作。首次启用后可拿自己的查询对比纯字面与混合检索的实际效果，再决定是否保留。
