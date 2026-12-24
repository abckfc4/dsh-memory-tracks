![左边：一份被压得很短的摘要；右边：同一个窗口里，摘要旁边放着一本还能翻回原句的原文册。](preview.svg)

# 多轨记忆（dsh-memory-tracks）

> 压缩可以降采样，原文不许消失。

**发行状态**：当前已发布 **v1.2.0**（工作台「纸上天文台」、无默认厂商的模型归纳设置、API Key 系统保护存储、工作台真实闭环、使用反馈召回、记忆主线工具）。**预发布候选 1.3.0-rc.8（未发布 · 开发预览）**：在 rc.7 基础上只做工作台记忆面板的视觉精修（仅 CSS，不改功能/API/数据/默认值）；rc.7 含单 owner 压缩引擎升级为 `full` 下正式主能力、未显式写 `owner` 时默认开启（显式关闭始终被尊重、`core` 强制关、冲突安全让位；工作台「对话压缩」状态/启停、fail-soft、熔断）+ 压缩快照会话相关闭环（压完仍知道在追什么、能找回原话）+ 工作台只读「注入占用 · 召回概览」实验功能（默认关）+ 可选语义召回准备流程 + 工作台「最近回忆记录」回执卡与一键「帮上忙了 / 没用」反馈（写入 `mem_recall_used` 同一份计数并参与下次召回重排；私密/隔离标题不落盘，标题按当前事实库实时解析）；数据格式与 1.2.0 相同。另有独立预发布线路 **1.2.1-rc.3（未发布，待选型）**：只做安全加固、大规模性能修复与文档/体验打磨（详见 [CHANGELOG](../CHANGELOG.md)）。发布检查见 [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)。

## 它解决什么

上下文一压缩，模型拿到的是一份**摘要**——原话回不来了。多轨记忆不做「更多记忆」，只做一件事：**让压缩变成降采样**。每条原话和每件记下的事都留在本地公开格式里，压缩、重启、换进程之后仍能用一句话把原话一字不差捞回来，并指出每条事实出自哪句原话。

| 轨道 | 落在哪 | 压缩够得着吗 |
|---|---|---|
| 每轮注入卡 | 上下文 | 会被折掉 |
| 原文轨 `raw/日期/会话.jsonl` | 本地文件 | 折不掉 |
| 事实轨 `facts.jsonl` | 本地文件 | 折不掉 |

## 大众核心（`edition: core`，14 个工具）

面向普通用户，推荐默认面。安装、最小配置、5 分钟上手、备份恢复、常见问题见 [README](../README.md)。

| 工具 | 作用 |
|---|---|
| `mem_note` | 记一条事实/决定/教训/原则/偏好；可带 `ref` 与 `supersedes`（取代不删） |
| `mem_recall` | 按字面同时搜原文轨与事实轨，每条带 `rid`；默认跳过被取代、`audit: "no"`、`expired` 的旧事实 |
| `mem_glance` | 一句话快速找最相关的几条事实 |
| `mem_read` | 按 `rid` 取回原话，一个字都不摘要 |
| `mem_status` | 开箱自检：档位与工具数、数据目录是否可写、语义回忆状态、网页端口，以及条数与欠账 |
| `mem_search` | 一句话搜遍原话、事实、日记、信、经验、里程碑 |
| `mem_timeline` | 按天看原文轨 |
| `mem_chain` | 顺着引用关系在事实、原话、方法卡、规律、原则之间走 |
| `mem_reflect` | 反思与核对：`report`（默认，`dryRun: true` 才完全不落盘）、`merge`（默认试跑）、`recap`、`commit`（必须显式给 `decisions`） |
| `mem_import` | 把 JSONL/JSON 历史原话导进原文轨，重复自动跳过 |
| `mem_export` | 事实、线索、日记、经验打成可读 Markdown 包 |
| `mem_backup` | 整目录备份成 `.tgz`（落在 `<dir>/backup/`，清空前先拷出去） |
| `mem_restore` | 只补缺不覆盖的恢复（`.tgz`/`.tar.gz` 任意路径；解压目录限 `<dir>/backup/` 内） |
| `mem_vault` | 打开本地只读记忆本页面（`http://127.0.0.1:<webPort>/memory`） |

### 工作台视觉：纸上天文台（1.2.0）

本地工作台（`/ui`）在 1.2.0 重做为 **「纸上天文台 / The Paper Observatory」**：白天是暖纸 + 墨绿 + 铜金细线的编辑手帐，记忆年轮是翻页后的深蓝夜观星台。左侧五张大卡、总览圆点星轨 + 右侧全文阅读、深蓝记忆年轮全部保留；总览新增今日星报（晨报/摘星简报/藏品卡/潮汐/旧日回声，数值全部来自本地真实统计）、自动整理改为 4 个页内标签（运行状态/待审候选/模型归纳设置/整理日志，Key 入口一键可达）、候选改为待审稿笺；原创 SVG 图标与「团团」小星云全部本地随包（无外链、无远程字体、无新框架）。`prefers-reduced-motion` 下关闭星屑/数字滚动/眨眼与自转。第二轮精修把总览收敛为四段（晨报 → 摘星+潮汐邮戳 → 星轨+全文 → 旧日回声便签 + 最近回声摘要），把结构速览/插件诊断折叠进「更多状态 / 系统体检」；全新空馆改为团团提灯迎宾 + 只 3 个主数字 + 安静收藏册；自动整理四个页内标签做成真正互斥视图（运行状态只有晨报式概览 + 三个快捷入口）；去胶囊化状态行与按钮层级（保存唯一实心主按钮）；候选稿笺正文为主（≥15px，ID/触发收进脚注，每卡一个主按钮「收入记忆册」，「让它飘走」为低调文字按钮并注明撤销候选）；只保留三个签名趣味瞬间（空馆提灯向导、七枚潮汐邮戳、成功落章，reduced-motion 下静态完成）。数字排版：统计数字、摘星数字、藏品数字、轨道核心、ribbon、收藏架与邮戳数字统一用 `--num` 齐线等宽（Bahnschrift 等回退栈，`tabular-nums lining-nums`），刊头日期用 `--num-serif` 齐线衬线（Cambria）；Georgia 旧式数字不再用于计数。详见 [CHANGELOG](../CHANGELOG.md) 与 `tests/visual.test.mjs`。

### 使用校准（使用反馈参与事实召回）

`mem_recall_used(ids, ok, note)` 记录的 `usedOk` / `usedMiss` 现在会参与**事实轨**召回的有界重排：`mem_recall` 与 `mem_glance` 对**已通过原有门槛**的候选按 `rawScore × factor` 排序，帮上忙的只给一点优先、没帮上的只让一点位、从未反馈过的保持原样（`factor` 恰为 `1.0`）。

- 公式：`utility = (ok + 2) / (ok + miss + 4)`（先验 4 次、中性 0.5）；`factor = 0.9 + 0.2 × utility`，永远在 `[0.9, 1.1]`；负数/非数按 0，`hits` 不参与。
- 范围：只影响事实轨排序；合法性、隐私、时间窗、取代状态、`audit:no`、`expired` 与原有相关度门槛全部不变，不会把不相关事实捞进来；`mem_search`、`mem_chain`、注入、反思、合并、归档、关系图不受影响。
- 工作台：`/api/wb/facts/detail` 新增只读 `calibration` 字段（`usedOk`、`usedMiss`、`evidenceTotal`、`utility`、`factor`），「记忆库 → 事实 → 单条详情」显示一行「使用校准」，例如 `帮上忙 2 · 没帮上 0 · 排序系数 ×1.033`，无反馈显示 `尚无使用反馈 · 排序系数 ×1.000`；不展示 `usedNote` 原文。
- 清零：清空 `facts-usage.json` 中相应记录（或整文件置 `{}`）即回到中性 `1.0`、恢复原序；本功能不提供删除事实的接口。

### 实验功能：工作台「注入占用 · 召回概览」（只读，实验，默认关）

> 实验功能（`injectionStats`，默认关，仅 `full`，`core` 强制关；**不是已发布版本的一部分**，rc.4 起纳入候选供独立复核）；本次只做「可见」，不做三档预算、不做自动降级，也不改召回 / 排序 / 注入策略。

- **看什么**：工作台总览「最近回忆记录」之后新增一张只读卡片，展示**自动回忆**（`agent/pre-step` 每轮第一步塞进上下文的记忆块）的真实体积与注入情况：实际自动注入次数（= 有注入的轮次）、**自动注入率**（实际注入轮次 / 评估轮次）、每次注入块平均字符数（并给出 UTF-8 字节与纯正文长度）、每次估算 token（约数，附最近一次注入）、最近 30 个样本的字符数趋势（空心柱 = 未注入/空召回，已改用独立类名 `.inject-bar.is-empty` 避免被全局 `.empty` 撑高）。
- **口径**：只统计自动注入，**不含用户手调 `mem_recall`**；被跳过的短句、`step>1`、被拒绝/中止的步不计。注入块 = `renderAutoRecall` 的整段文本，含首行「可能相关的记忆，仅供参考：」与每条 `· [事实]/[原话] ` 轻量标签；`bodyChars` 才是纯记忆正文。统计窗口为最近 120 次自动回忆评估（含未注入/空召回，滚动淘汰，按写入顺序不按时间戳重排）；空召回没有注入块，不拉低体积均值。**「自动注入率」不是「检索成功率」**：同会话已注入过的条目会被去重、不再重复注入，但仍记一次评估（记为未注入），因此同一会话重复问同一件事会拉低该数字。均值条数保留两位小数，事实均值 + 原话均值 = 总条数均值（如 `2.67 条（事实 2 / 原话 0.67）`）。
- **估算 token**：本地确定性轻量估算，不引入真实 tokenizer、不调用模型：CJK 字（汉字/假名/谚文/CJK 与全角标点）每字约 1 token，其余字符每 4 个约 1 token（向上取整）。**只是量级参考，不等于任何模型的真实计费 token**。
- **数据与隐私**：只追加到本机数据目录的 `injection-stats.json`（原子写 + 跨进程锁，最多 120 个样本，约 13 KB；写锁超时 300 ms，被占则放弃本次样本）；每个样本只有数字与时间戳（条数 / 字符数 / 字节数 / 估算 token / 时间），**不存注入正文、原始查询、事实 id/标题、会话 id**，不联网、不调模型，不改 `private`/`isolated` 过滤（只记录过滤后最终注入的量）。坏文件、写失败一律 fail-soft，不影响正常自动回忆。不往 `facts.jsonl` / `facts-usage.json` 混写字段。
- **接口**：`GET /api/wb/injection-stats`（只读；无样本时 `sampled:false`，前端显示「还没有自动注入样本」而非一排 0；返回 `enabled` / `coreLocked` / `reloadRequired` / `configured` 说明采样状态）；`POST /api/wb/injection-stats/toggle`（`{enabled:true|false}`，沿用既有 `/api/wb/` 写防线：回环 Host + 同源 Origin + `x-wb-request` + JSON Content-Type + 64KB 上限；写 `workbench-config.json` 的 `injectionStats` 并**如实返回 `reloadRequired`**——采样状态在插件启动时读取，需重载宿主才生效，不即时假装生效，也不删旧样本；`core` 下返回 `core_locked` 拒绝）。
- **开关**：实验功能，**默认关**（`injectionStats: false`，opt-in，仅 `full`；`core` 下强制关闭，即使写 `true` 或工作台保存开启也不采样）。开启方式：YAML 写 `injectionStats: true`，或在工作台总览卡片点「开启采样（仅本地数字）」（保存后需重载宿主）。关闭后已有样本仍会展示，口径行标注「统计已关闭（仅显示旧样本）」；已保存关闭但未重载时标注「已保存关闭 · 需重载宿主生效（旧样本保留）」。
- **如何预览**：在隔离克隆里 `apply` 后打开 `/ui`，在对话侧触发几次自动回忆（或由测试脚本经 `agent/pre-step` 触发）即可在总览看到；测试见 `tests/injection-stats.test.mjs`（纯函数/持久化/API/隐私/fail-soft）与 `tests/injection-ui.test.mjs`（真实浏览器渲染/窄屏/对比度）。

`edition`（`'core' | 'full'`，过渡期默认 `full`）控制对外工具面：`core` 只注册以上 14 个，注入卡不提陪伴/实验能力，`owner` / `shadow` / 自动归纳强制关闭；`full` 保留 35 个工具（core 14 + 进阶整理 7 + 陪伴与个人记录 10 + 实验 4）。完整工具表、陪伴、shadow-run、billion-context 只读导入、单 owner 压缩引擎、反思细节、M3 安全细节、M4 性能与索引、完整配置，见 [进阶与实验文档](ADVANCED.zh.md)（英文：[ADVANCED.md](ADVANCED.md)）。

## 数据与隐私边界

- **本地优先**：记忆读写与检索都在本地，没有内置密钥；会自动外发摘要的只有下面明确写出的模型调用路径。数据目录默认 `~/.dsh/memory-tracks/`，可用 `dir` 改；与 DSH profile 完全分离，卸载不删数据。
- **会调用你配置的模型的路径**：自动归纳（`autoDistill` / `distillDaily`，默认关，仅 `full`，需配置 API Key）会调用你主动选择并配置的模型服务（OpenAI 兼容接口；不预设厂商、没有默认模型）。单 owner 压缩引擎（`full` 下正式主能力，1.3.0-rc.5 起未显式写 `owner` 时默认开启；显式 `owner: false` 或工作台「对话压缩」停用始终被尊重；`core` 强制关）会把被压缩区间的会话消息发给当前配置的模型路由、产生真实模型调用；统计数字存 `owner-stats.json`，不存摘要正文。私密/隔离事实过滤不覆盖会话摘要。两者 `core` 下强制关闭。
- **可选语义检索**：运行库 `@huggingface/transformers` 是可选 peer dependency，模型 `Xenova/bge-small-zh-v1.5`（MIT）的权重不再随包分发；使用者自行下载后放到 `<数据目录>/models/` 或 `autoRecallModelCache`，或走显式准备入口（工作台「自动整理 → 模型归纳设置」底部「语义召回（可选增强）」卡片勾选同意后点「准备」，或 `node scripts/semantic-setup.mjs prepare --yes`）；插件绝不静默下载，下载源只允许官方 `https://huggingface.co` 或本机回环镜像。由本机推理。缺运行库或模型时自动退回字面匹配，`mem_status` 写明原因，核心工具照常可用；目录、默认 `q8` 与校验见 `models/README.md`。
- **不夸「绝对安全」**：数据是本机明文 JSONL，能读目录的人就能读内容，没有静态加密；`ns=private` / `ns=isolated` 只是插件内过滤（不进自动报告、健康抽检与合并建议），不是加密。
- **不删 / 可恢复**：原文轨永不自动删（超过 `maxRawDays` 的旧日期压缩进 `archive/`，校验成功才移走）；事实被取代不删；`mem_restore` 只补缺、不覆盖、不删除；备份包在数据目录内，清空前先拷出；删掉数据目录即归零。
- **升级/降级**：1.1.0 直接读 v1.0.2 数据、无需迁移；用回旧版也能读新版写的数据（`raw/`、`facts.jsonl` 格式未变）。
- 默认不接管宿主压缩引擎。

## 数据放在哪

```
memory-tracks/
├─ raw/2026-11-25/<会话>.jsonl   原文，逐条追加
├─ archive/2026-11.jsonl.gz      旧日期归档（校验通过后才移出 raw/）
├─ facts.jsonl                   事实，一行一条，带 ref / supersedes
├─ backup/                       mem_backup 的 .tgz（在数据目录内，清空前先拷出去）
├─ index/raw-index-v1.jsonl      可重建的索引缓存（不是数据，删掉会自动重建）
├─ diary/  experiences/  cards/  日记、经验、方法卡
├─ reflections/  export/  trace/ 反思报告与游标、导出包、实验产出
└─ models/README.md              可选本地语义模型的空位、下载与校验说明（不含权重）
```

删掉这个目录就等于从零开始，不会污染任何宿主状态。

## 延伸阅读

- [README](../README.md)：5 分钟上手、最小配置、备份恢复、常见问题
- [ADVANCED.zh.md](ADVANCED.zh.md) / [ADVANCED.md](ADVANCED.md)：进阶与实验（中 / 英）
- [SECURITY.zh.md](SECURITY.zh.md) / [SECURITY.md](SECURITY.md)：安全与隐私说明（Key 保护、威胁模型、本地 HTTP 防线）
- [FAQ.zh.md](FAQ.zh.md)：常见问题（安装、费用、关闭联网、备份恢复）
- [DETAIL.md](DETAIL.md)：English version of this page
- [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)：发行检查清单
- [CHANGELOG.md](../CHANGELOG.md)：变更记录与兼容说明（含 1.2.0）
