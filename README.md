# dsh-memory-tracks · 多轨记忆

> 压缩可以降采样，原文不许消失。

和 AI 聊久了，你大概遇到过：前面刚定好的规则、说过的偏好、交代过的细节，聊到后面它只记得一个大概。上下文一压缩，模型手里剩下的是摘要，你再说“就按刚才那个来”，它已经说不准你当时到底怎么讲的。

**dsh-memory-tracks 是给 DeepSeek Harness（DSH）用的开源（MIT）记忆插件。它把你说过的话原样存在你自己的电脑上。压缩、重启之后，你仍能把当时那句原话找回来，一字不差。** 除了聊天记录，它也能记下事实、日记、经验，并告诉你每条事实出自哪句原话；旧结论被新结论取代时留痕，不会悄悄覆盖或删掉原文。

- **它替你留底**：说过的话自动保存，不用每句都提醒“记住”。
- **找回的是原话**：插件取回当时存下的原文，不是模型凭印象复述。模型自由回答时可能转述，核对以存下的原文为准。
- **每件事有来路**：事实能指回原话，后来的更新保留取代痕迹；要合并、保留哪条由你决定。
- **数据归你自己**：本地优先、公开格式，能打开、导出、备份、恢复、卸载；不额外安装本地检索模型也能用。

**不想为它再配模型？用 `core`：14 个核心工具，不需要额外模型或 API key。**

## 先看演示：找回一句原话

<p align="center">
  <a href="docs/demo.gif" title="点开看 1280×800 原始动图"><img src="docs/demo.gif" alt="v1.3.1 工作台真实界面截图连播：六条合成对话落盘；重新拉起插件进程后搜索蓝色行李箱，只剩一条命中；点开显示逐字原话和 rid。合成测试数据，非真人记忆。" width="100%"></a>
</p>

上面是 **v1.3.1 工作台的真实界面截图连播，合成测试对话、非真人记忆**：六句原话落盘 → 重新拉起插件进程后搜「蓝色行李箱」→ 点开看到逐字原文和 `rid`。点击动图可看原始尺寸。

## 安装：一条命令，记得显式选 `core`

需要 DSH 与 Node ≥ 22（推荐 Node 24）。从 npm 安装：

```bash
dsh plugin --profile desktop add dsh-memory-tracks
```

装完重启一次宿主，然后在插件配置里**明确写上 `edition: core`**：

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks
    edition: core
```

**为什么不能省这一行**：当前过渡版省略 `edition` 时默认成 `full`（35 个工具）。`core` 只启用 14 个核心工具，并强制关闭 owner 压缩；`full` 的 owner 压缩引擎在未显式写 `owner: false` 时默认开启，会把被压缩区间的会话消息发给当前配置的模型，产生真实调用与费用。想按上面说的“零额外模型”来用，就把 `edition: core` 写出来。

### 30 秒自测：找回一句原话

1. 新建一个测试会话，说一句只有你知道、模型猜不出的合成句子，例如：`记住暗号：蓝色行李箱在第 7 格。`
2. 经历一次上下文压缩，或退出并重开 DSH。
3. 回来让它取回：`把刚才那句暗号的原话取回来，我要核对原文。`
4. 对照两处：本地 `~/.dsh/memory-tracks/raw/<日期>/<会话>.jsonl` 里的那一行，以及 `mem_read` 按 `rid` 返回的原话。

该行在文件里、聊天里却没答好：核心已经跑通，记下问题和问法即可。想不依赖模型回答直接看，也可以打开本地工作台 `/ui` 的「记忆库 → 原话时间线」搜同一个关键词。

<p align="center">
  <a href="https://github.com/abckfc4/dsh-memory-tracks/releases/tag/v1.3.1"><img alt="GitHub release" src="https://img.shields.io/github/v/release/abckfc4/dsh-memory-tracks"></a>
  <a href="https://www.npmjs.com/package/dsh-memory-tracks"><img alt="npm" src="https://img.shields.io/npm/v/dsh-memory-tracks"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node >= 22" src="https://img.shields.io/badge/node-%3E%3D22-3c873a">
  <img alt="DSH plugin" src="https://img.shields.io/badge/DSH-plugin-8b5cf6">
</p>

> **发行状态：v1.4.0 已正式发布**（npm `latest` 通道，2027-01-02）。这一版带来 **留页（PageKeeper）** 压缩：普通压力下保住最近 6 轮真人对话及其回答/工具步骤，只压更早内容；真实超窗、手动压缩或逼近硬上限时有界降级并如实记录实际保留轮数。较早对话继续逐字留在本地 `raw/` 对话库，可检索可取回。还新增 **回忆自评**：`mem_recall` 带 `receiptId`，模型自己用 `mem_recall_used` 判断哪些事实真用上了，工作台按钮只作人工纠正；`recallSelfJudge` 可选自动补判默认关闭，开启时只复核公开事实并可能额外调用当前模型。数据格式与 1.3.1 兼容，工具数不变（core 14 / full 35）。发行说明见 [CHANGELOG](CHANGELOG.md)，发布检查见 [发行检查清单](docs/RELEASE-CHECKLIST.md)。
>
> **费用与默认行为**：`full` 下单 owner 压缩引擎未显式写 `owner` 时**默认开启**——它会把被压缩区间的会话消息发给当前配置模型，产生真实调用与费用；显式 `owner: false` 或工作台「对话压缩」停用始终被尊重，`core` 强制关；宿主模块缺失、不兼容或座位被占时 fail-soft 让位。工作台显示的「节省」是本地 token 估算，不是账单。完整变更、兼容范围与验证记录见 [CHANGELOG](CHANGELOG.md)。

**English TL;DR** — Local-first durable memory for DeepSeek Harness: raw transcripts stay on disk and can be recalled verbatim, facts carry a `ref` back to the source quote, and `mem_reflect` produces evidence-backed review reports. Two editions: `edition: core` is the public core (14 tools) and `edition: full` keeps 35 tools (advanced + companion + experimental); the transitional default is `full`, so set `edition: core` explicitly for the smallest surface. No external model is required · MIT. 详见 [English detail](docs/DETAIL.md) 与 [Advanced & experimental](docs/ADVANCED.md)。

## 完整上手：更多安装方式、可选能力与自检

### 1. 安装

推荐 **Node 24**（`engines.node` 要求 `>=22`）。三种装法任选其一，装完重启一次宿主：

```bash
# A. 从 npm 装（最新发布 1.4.0；也可使用本地打包的 tgz 或克隆目录安装）
dsh plugin --profile desktop add dsh-memory-tracks

# B. 从 GitHub 作为 bundle 装
dsh plugin --profile desktop add github:abckfc4/dsh-memory-tracks

# C. 本地克隆后装目录
git clone https://github.com/abckfc4/dsh-memory-tracks.git
dsh plugin --profile desktop add /path/to/dsh-memory-tracks
```

也可以在 DSH 的 `plugin_manager` 里用 `install_bundle` 指向这个目录。想装本地开发版，把上面命令里的包名换成本地目录或打包出的 `.tgz`。

> **想参与或发现安全问题？** 贡献方法与测试全景见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 走私密渠道报告，不要开公开 issue。

**离线 / 可选语义依赖（不用管也能用）**：核心 14 个工具**不依赖任何需要编译的包**，`npm install --offline --omit=optional --legacy-peer-deps` 只装本插件 1 个包即可跑；`--ignore-scripts` 也不影响核心。**语义模型权重和运行库都不随包分发**，`models/` 只留说明与空位；不准备它们时检索自动退回字面匹配，`mem_status` 会写明「字面模式：缺运行库/模型加载失败（…）」，不报错、不挡核心工具。想要语义检索的人自行准备运行库 `@huggingface/transformers`（可选 peer dependency，不会自动安装）和模型 `Xenova/bge-small-zh-v1.5`，放到 `<数据目录>/models/` 或 `autoRecallModelCache` 指定目录；默认 `autoRecallDtype: q8`。下载地址、目录结构与 SHA-256 见 [models/README.md](models/README.md)。插件本身不会联网下载模型。**更省事的方式**：工作台「自动整理 → 模型归纳设置」底部的「语义召回（可选增强）」卡片显示本地状态与哈希校验结果，勾选同意后点「准备语义模型与运行库」即可自动安装可选运行库（装到 `<数据目录>/semantic-runtime/`）并按官方 sha256 下载模型（先 `.part` 再校验后原子落位，失败清理）；或运行 `node scripts/semantic-setup.mjs prepare --yes`（`status`/`verify` 只读不联网，`prepare` 必须显式 `--yes`）。插件默认绝不静默下载。运行库示例：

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

> pnpm 11 的放行行为本仓库未在真实 pnpm profile 复验（只按语义与文档评估）；npm 路径已实测。见 [发行检查清单](docs/RELEASE-CHECKLIST.md) 的未覆盖项。

### 2. 最小配置

**不写 YAML 也能运行，但默认不等于 `core`**：所有配置项都有默认值。数据目录默认 `~/.dsh/memory-tracks`，想换位置只写 `dir`；想用大众核心面（推荐）加一行 `edition: core`。过渡期 `edition` 不写时仍是 `full`（35 个工具，老用户升级不会突然少工具；费用与默认行为见上面的发行状态）。面向新用户，建议按上面的首屏示例明确写 `edition: core`。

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
| 语义回忆 | `已开启` / `已关闭` / `未安装语义模型（可选）：当前用字面匹配；不会自动下载模型…`（模型文件不在本地时的待加载态）/ `待加载（…）`（模型文件已在本地，尚未首次触发）/ `字面模式：缺运行库/模型加载失败（<原因>）` |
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

插件启动后在本机回环地址起一个本地网页（默认 `http://127.0.0.1:18800/ui`，端口由 `webPort` 决定，只监听 `127.0.0.1`；离线可用，不引用任何外部 CDN / 网络字体 / 在线图标）。左侧唯一固定导航栏五张大卡，点一张大卡后主区顶部只显示该类的小类标签。视觉主题是 **「纸上天文台 / The Paper Observatory」**：白天是暖纸 + 墨绿 + 铜金细线的编辑手帐，记忆年轮是翻页后的深蓝夜观星台；原创 SVG 图标与「团团」小星云全部本地随包（无外链、无远程字体、无新框架），`prefers-reduced-motion` 下关闭星屑/数字滚动/眨眼、自转与落章。第二轮精修：总览收敛为四段、空馆团团提灯迎宾、潮汐七枚邮戳、旧日回声便签、自动整理四 tab 真正互斥、去胶囊化状态行与按钮层级、候选稿笺正文为主、成功动作一枚很轻的小邮票落章。数字排版：统计/摘星/藏品/轨道核心/ribbon/收藏架/邮戳数字用齐线等宽 `--num`（Bahnschrift 等回退栈，`tabular-nums lining-nums`），刊头日期用齐线衬线 `--num-serif`（Cambria），旧式高低不齐的 Georgia 数字不再用于计数。

| 大卡 | 小类 | 能做什么 |
|---|---|---|
| **总览** | 状态与轨道 | 今日星报四段（约 1600px 可读完，不再像统计后台）：① 晨报 masthead（日期 + 按时段问候 + 团团 + 真实状态印章：本地保存 / 模型归纳已配置或「可选模型未配置」/ 仅本机离线）→ 今日摘星简报（今日新原话 / 今日新事实 / 连续记录天数，均为本地真实计算，今天没记不扣）→ 3 张主藏品卡（原话 / 有效事实 / 原文天数）+ 一条「收藏册」小字行（规律 / 经验 / 日记 / 信 / 里程碑）；② 记忆潮汐：近 7 天七枚邮戳/星图印记（有原话的日期盖墨色戳，今天套金环，空日留灰淡空戳，点一枚跳原话时间线）；③ **圆点星轨 + 右侧全文阅读**（点珠换全文）；④ 旧日回声（夹在书里的便签：纸胶带 + 回形针 + 轻纸纹；随机翻出一条今天之前的公开原话，可「再翻一页」；私密/隔离永不出现；没有旧原话时给团团空态）+「最近记下的」3 条有效事实摘要。**全新空馆（0 条）**不走统计式晨报：团团提灯迎宾 + 一句怎么开始 + 三步引导 + 只 3 个真实为 0 的主数字，不摆一排 0 卡片像考卷。**「更多状态 / 系统体检」**（记忆结构速览 + 插件版本 / 档位 / 工具数 / 语义模式 / 最近整理）默认收进末尾折叠 details，普通用户首页不用先看到插件版本 / 35 工具 / YAML 参数 |
| **功能开关** | 进阶整理 7｜个人记录 10｜实验功能 4 | 一张大卡管所有自选模块启停：顶部窄栏说明大众核心 14 项固定可用（不混进开关行）；按用途分三组（进阶整理 / 个人记录 / 实验功能）各带分组头；每个模块一行只留「中文名 + 一个状态 + 开关」（不再同时堆「已开启 · 生效中」与「预设: 开」两枚徽章）；点行原地展开依赖、关掉影响、内部工具名（如 `mem_*`）、当前是否生效 / 是否需重载 |
| **记忆库** | 原话时间线｜事实｜关系图 | 原话与事实的搜索、角色/层筛选都是**服务端全库检索**（不再只过滤已加载的前几十条；单页上限原话 80 / 事实 300，超出会提示「还有更多，请加关键字或按层缩小」）；点开原话看原文与关联事实（可跳「在事实页查看」）；事实只展示当前有效内容（被取代/缺出处/私密默认不摆出），点条目展开出处原话（可点「在原话时间线定位 ↗」跳回原话；出处不可见时明确说明）、取代链与支撑方法卡，并显示一行「使用校准」（帮上忙 / 没帮上次数与排序系数，如 `帮上忙 2 · 没帮上 0 · 排序系数 ×1.033`；无反馈显示 `尚无使用反馈 · 排序系数 ×1.000`）；关系图即「记忆年轮」（深蓝夜观星台：一天一圈、彩珠、金环白核里程碑、自转/暂停/复位/拖拽/点珠读全文；角部刻度罗盘为纯装饰）：原话成星、事实成珠，点星珠读局部关系（一条原话最多列 8 条关联事实，其余在「事实」页可查），图例写明「覆盖全部可见记录」 |
| **记忆库** | 原话时间线｜事实｜关系图 | 原话与事实的搜索、角色/层筛选都是**服务端全库检索**（不再只过滤已加载的前几十条；单页上限原话 80 / 事实 300，超出会提示「还有更多，请加关键字或按层缩小」）；点开原话看原文与关联事实（可跳「在事实页查看」）；事实只展示当前有效内容（被取代/缺出处/私密默认不摆出），点条目展开出处原话（可点「在原话时间线定位 ↗」跳回原话；出处不可见时明确说明）、取代链与支撑方法卡，并显示一行「使用校准」（帮上忙 / 没帮上次数与排序系数，如 `帮上忙 2 · 没帮上 0 · 排序系数 ×1.033`；无反馈显示 `尚无使用反馈 · 排序系数 ×1.000`）；关系图即「记忆年轮」（深蓝夜观星台：一天一圈、彩珠、金环白核里程碑、自转/暂停/复位/拖拽/点珠读全文；角部刻度罗盘为纯装饰）：原话成星、事实成珠，点星珠读局部关系（一条原话最多列 8 条关联事实，其余在「事实」页可查），图例写明「覆盖全部可见记录」 |
| **数据与备份** | 存储位置｜备份恢复｜导入导出｜索引状态 | 顶部状态绶带（真实总大小 / 可写 / 条目数；备份数 / 最近一次 / 只补缺不覆盖；索引状态 / 记录 / 缓存）；真实路径/大小/可写状态；`mem_backup`（每次新文件名，同毫秒不撞名）/ `mem_restore`（**先预演拿一次性确认令牌**，再带令牌确认写入；只补缺不覆盖；令牌 10 分钟有效、用后即废、路径一改需重新预演）；`mem_import`（同样先预演拿令牌）/ `mem_export`（每次写唯一文件名，不追加、不覆盖旧导出）；索引 mode/cache/路径/大小与需确认的重建（缓存写不进磁盘时明确告警，不报假成功） |

**使用反馈怎么影响召回（使用校准）**：`mem_recall_used` 记下的「有用 / 没用」会参与**事实轨**下一次召回的有界重排——`mem_recall` 与 `mem_glance` 对已通过原有门槛的候选按 `原始分 × 系数` 排序，系数 = `0.9 + 0.2 × (ok + 2) / (ok + miss + 4)`，永远在 `[0.9, 1.1]`；没反馈过的恰为 `1.0`（顺序与以前完全一致）。它只让相近的候选换一点位次，不把不相关事实捞进来，不改事实内容/层/时间/重要度/有效状态，也不是纠错或真理优先级；`hits` 不参与。想清零：清空 `facts-usage.json` 里相应记录即可回到中性（没有删除事实的接口）。工作台「记忆库 → 事实」展开详情可看到这行「使用校准」。

**功能开关怎么生效**：`edition` 只是**初始预设**（`core` → 21 个自选模块默认关闭、只注册核心 14 个；`full` → 默认全开 35 个），**不是硬上限**。无论 `core` 还是 `full`，都能在工作台「功能开关」把 21 个自选模块任意打开/关闭：打开即真实注册工具、关闭即注销并拦截调用，**即时生效**；选择写入数据目录的 `workbench-config.json`（`{version:2, edition, overrides:{tool:true|false}, disabledModules:[...], updatedAt}`，临时文件 + rename 原子写，`overrides` 是用户覆盖层、未覆盖的模块跟随当前 `edition` 预设），重启后保持；删掉该文件即回到 `edition` 预设。旧 v1 文件（只有 `disabledModules` 列表）按「列表里的关、其余跟随预设」兼容读取。也可在配置里写 `disabledModules: [...]` 作为初始关闭项（文件优先）。**关闭只停用、不删数据**；大众核心 14 项固定可用、不可关闭。`mem_distill` / `mem_shadow_report` 的后台部分（`autoDistill` / `distillDaily` / `shadow`）若写在 YAML 里只在启动时读取，页面会提示需重载宿主；在「自动整理 → 模型归纳设置」里改的 `autoDistill` / `distillDaily` 保存后即时生效（下一次满足条件的用户消息即触发）；其余工具注册即时生效。

> 本地接口都在 `/api/wb/*`（仅回环；变更请求必须带 `x-wb-request: 1`，带 `Origin` 时必须为本机；静态资源走白名单，无任意文件读取；页面数据一律 JSON + `textContent` 渲染防 XSS）。既有 `/memory`、`/vault` 页面与全部工具行为不变。

## 常见问题 / 排错

- **搜不到旧话？** 先确认数据目录（`mem_status` 的「目录」行）和当时是不是同一个 `dir`。`mem_recall` 是字面匹配：换个更具体的关键词/人名/数字再试；也可以 `mem_timeline` 按天找。真没说过时 `mem_recall` 会明说「没搜到」。
- **`mem_status` 显示「字面模式」？** 语义增强的运行库和权重都要自己准备；缺 `@huggingface/transformers` 或缺对应精度的模型文件时自动退回字面，核心工具照常可用。按上面「可选语义依赖」及 [models/README.md](models/README.md) 自行准备，或在工作台「自动整理 → 模型归纳设置 → 语义召回」卡片勾选同意后点「准备」（需显式同意才会联网）。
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
| `facts-usage.json` | 事实的使用计数：`hits` / `lastHit` 与 `mem_recall_used` 记下的 `usedOk` / `usedMiss` / `usedNote`（使用校准系数的来源；清空相应记录即回到中性 `1.0`） |
| `workbench-config.json` | 本地工作台「功能开关」的持久化设置（v2：`overrides` 用户覆盖层 + 派生 `disabledModules` 列表；另可记 `compression.owner` 与实验功能 `injectionStats`；原子写；删掉即回到 `edition` 预设） |
| `injection-stats.json` | 实验功能（`injectionStats`，默认关，仅 `full`）的自动注入占用统计：纯数字滚动窗口 ≤120 条，无正文/查询/事实 id；不开启时不创建 |
| （不在数据目录）用户配置目录 `dsh-memory-tracks/distill.json` | 工作台「模型归纳设置」保存的服务/模型/Base URL/自动开关与 API Key（Windows `%APPDATA%\dsh-memory-tracks`，macOS `~/Library/Application Support/dsh-memory-tracks`，Linux `$XDG_CONFIG_HOME` 或 `~/.config/dsh-memory-tracks`；可用 `distillSecretsDir` 或环境变量 `DSH_MEMORY_TRACKS_SECRETS_DIR` 覆盖）。**刻意不放在数据目录**：不进备份包、不进 `mem_export`、不随数据同步。文件格式 version 2：**Windows 默认用当前用户的 DPAPI 加密 Key**（`enc: "os-dpapi"`，密文绑定提供商 + Base URL，防篡改/防换目标复用）；Electron 宿主 `safeStorage` 实际可用时优先用它；其它平台没有可用保护时**拒绝保存 Key（不落明文）**（见「隐私与边界」） |
| `organize-log.jsonl` | 自动整理真实写盘的留痕（`dream` 合并、`mem_reflect report/commit`、`auto-distill`；dryRun 不记），供工作台「自动整理」只读展示 |
| `imports/` | 工作台「导入导出」列出的待导入 `.jsonl` 候选文件（可放这里，也可直接填绝对路径） |

`rid` 是回读原话的钥匙；`ref` 指向支撑一条事实的那句原话；`supersedes` 指向旧版本。**取代不删**，旧条留在文件里但不再生效。

## 隐私与边界

> 面向非技术用户的简版问答见 [docs/FAQ.zh.md](docs/FAQ.zh.md)；完整威胁模型与安全边界见 [docs/SECURITY.zh.md](docs/SECURITY.zh.md)。

- **默认只在本地读写文件**，不向外部发送数据；没有内置密钥。
- **会调用你配置的模型的路径**：① 自动归纳（`autoDistill` / `distillDaily`，默认关，仅 `full`；在工作台「自动整理 → 模型归纳设置」或 YAML/环境变量里配置 API Key 并开启后才会调用你指定的 DashScope / OpenAI 兼容接口；只保存设置不联网。测试连接与归纳会把相关记忆片段发给所配置的模型服务，可能产生费用；测试连接只发一条 `ping`、`max_tokens: 1` 的最小鉴权请求，不写事实/候选/计数）。② 单 owner 压缩引擎（`full` 下正式主能力，**1.3.0-rc.5 起未显式写 `owner` 时默认开启**；显式 `owner: false` 或工作台「自动整理 → 对话压缩」保存停用可关闭，`core` 强制关；实际接管取决于宿主模块兼容性与座位）。摘要请求走你当前配置的模型路由，会把被压缩区间的会话消息发给该模型并产生真实模型调用/费用；不读工作台 DPAPI Key；原文仍留在宿主会话日志与本地 `raw/`。私密/隔离事实过滤不覆盖会话摘要，不想外发请显式关闭。
- **模型归纳的 API Key**：只写不回显——工作台 GET 只返回是否已配置、来源、尾号（长度 ≥12 时才给 `••••` + 后 4 位），任何 API 回包、页面 DOM、日志、异常、trace、记忆与导出包都不含明文。存储优先级：**工作台保存 > 显式 `distillKeyPath` > 环境变量**；环境变量只认当前提供商的变量（DashScope 只用 `DASHSCOPE_API_KEY`，OpenAI 兼容只用 `OPENAI_API_KEY`，不跨提供商借用）；「清除密钥」只清工作台保存的那份，不删 keyfile/环境变量。**Key 与目标绑定**：工作台保存的 Key 记住保存时的提供商 + Base URL；只改模型或开关、同目标留空保存都保留 Key；换了提供商或 Base URL 且没填新 Key 时，旧 Key 会被清除并明确提示重新输入（不会把旧厂商的 Key 发给新端点）；带新 Key 保存则直接替换；`test` 在表单目标与已生效目标不同时也不复用旧 Key。旧版本留下的无绑定 Key 记录默认不信任，读取时忽略，下次保存或清除即从文件移除。远程端点只允许 HTTPS（仅 `localhost`/`127.0.0.1`/`[::1]` 允许 HTTP 本机推理，可无鉴权），拒绝带用户名密码/查询串/片段的 URL，不跟随 HTTP 重定向，Key 只发往规范化后的 Base URL。**系统保护存储（1.2.0）**：Windows 上工作台保存的 API Key 默认用 **DPAPI（CurrentUser）** 加密落盘（系统自带 PowerShell + .NET `ProtectedData`，无新增依赖；密钥只经 stdin/stdout，不写命令行参数/环境变量/临时明文文件/日志），密文绑定「提供商 + 规范化 Base URL」（改目标或篡改/截断密文都无法解密，不会降级明文，也不会把旧 Key 发给新目标）。目录同时用 `icacls` 去继承只授当前用户。**能防什么**：拷走 `distill.json` 文件或整块磁盘文件给别人/别的机器解不开；其它 Windows 用户、未登录的离线读取解不开；改密文/换绑定地址会被拒；日志/API/导出/备份不含 Key。**不能防什么**：以**当前 Windows 用户身份**运行的恶意程序、被接管的当前账户、键盘记录、管理员/调试器读进程内存——DPAPI CurrentUser 不防这些，请自行用系统账户与磁盘加密保护。Electron 宿主注入且实际探测可用的 `safeStorage` 优先；**其它平台**（或探测不到可用保护时）默认 **fail-closed**：工作台拒绝保存 API Key（不落明文），但仍可在「测试连接」里用本次输入的 Key 临时测试（不落盘），或改用环境变量 `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` / `distillKeyPath`。旧版（v1.2）明文 Key（有绑定）在可加密平台首次启动或下次保存时原子升级为系统加密并删除旧明文，失败则旧明文原样保留、不丢 Key。**备份注意**：`distill.json` 不随记忆数据备份；若要迁移到另一台电脑或另一个 Windows 用户，密文无法解密，需要在新环境重新输入一次 Key。**故障处理**：若界面显示「已保存的密钥无法解密」或「密钥保护不可用」，清除密钥后重新输入，或改用环境变量/keyfile；不会静默降级为明文。
- **语义检索**（可选，默认不开箱即用）由使用者自备的运行库和小模型 `Xenova/bge-small-zh-v1.5` 在本机推理；包内不携带权重、不会自动下载（只有你在工作台「语义召回」卡片勾选同意后点「准备」或运行 `scripts/semantic-setup.mjs prepare --yes` 才会按官方 sha256 下载，见上文第 54 行附近的说明），缺运行库/模型时退回字面。
- **不夸「绝对安全」**：数据是你本机上的明文 JSONL 文件，能读这个目录的人就能读内容；没有加密静态存储。敏感内容请自行用系统权限或加密盘保护；`ns=private` / `ns=isolated` 的记录不进自动报告、健康抽检与合并建议，但这只是插件内的过滤，不是加密。
- **删除/保留/恢复**：原文轨永不自动删（只归档）；事实被取代不删；恢复只补缺不覆盖；备份包在数据目录内，清空前先拷出；卸载不删数据，删不删由你。
- **降级回滚**：1.1.0 直接读 v1.0.2 数据、无需迁移；用回旧版也能读新版写的数据（`raw/`、`facts.jsonl` 格式未变）。升级前仍建议先 `mem_backup`。`owner` / `shadow` / `bili` 导入只属于 `full`，`core` 强制关闭；其中 `shadow` 与 `bili` 导入默认关，owner 压缩按上条默认策略。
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

### 压缩与实验（`core` 强制关闭）

```yaml
    # 单 owner 压缩引擎：1.3.0-rc.5 起 full 下默认开启（正式主能力，不再要求先知道底层模块名再去手动点开）。
    # 未显式写 owner 的已有安装升级后同样默认走到可用 owner 路径；显式 owner: false 与工作台「对话压缩」关闭始终被尊重、不会偷偷重开。
    # core 档强制关闭；宿主内建/其他压缩器在位、模块缺失或不兼容时安全让位（fail-soft，不抢座、不影响聊天），状态与原因在工作台「对话压缩」卡可见。
    # owner: false                  # 显式关闭：写明即尊重
    ownerKeepTurns: 6               # 留页：最近 6 轮真人对话（同轮连发合并）连同回答/工具步骤原样留在上下文；0 关闭按轮保护
    # 较早对话逐字留在本地 raw/ 对话库（mem_search / mem_read 可查）；工作台「自动整理 → 对话压缩」显示为「留页」。
    recallSelfJudge: false          # 回忆自评兜底（full，默认关）：只在模型没用 mem_recall_used 自报时，最终回复后额外调用当前会话模型补判公开事实，可能计费
    shadow: false                   # shadow-run 观察器（实验性，默认关；true 才注册 llm/stream 旁听）
    autoDistill: false              # 自动归纳候选（需配置 API Key；默认关；也可在工作台「自动整理 → 模型归纳设置」里开关）
    distillDaily: false             # 每日自动归纳（默认关；同上）
    injectionStats: false           # 自动注入占用/召回概览的本地只读统计（实验，默认关，仅 full；工作台总览注入卡可开关，需重载生效；只记数字到 <dir>/injection-stats.json，≤120 样本）
    # 模型归纳不预设厂商：下面两项留空 = 未选择（手动归纳/自动归纳都不可用，本地规则反思不受影响）；
    # 请在工作台「自动整理 → 模型归纳设置」里主动选择服务商并填写模型名，或在 YAML 里显式写：
    # distillProvider: dashscope    # 可选：dashscope（阿里云百炼）| openai（OpenAI 兼容服务）
    # distillModel: <所选服务商提供的模型名>   # 必填，没有默认模型
    distillBaseUrl: ''              # 可选：高级 Base URL（选定服务商后留空 = 用该服务商官方地址；远程仅 HTTPS，loopback 可 HTTP）
    # distillSecretsDir: ''         # 可选：工作台密钥文件目录（默认用户配置目录，不在数据目录）
    # 其余 owner* / shadowDir / distill* / biliDbPath 等见进阶文档
```

> 压缩主能力的完整说明（默认策略、让位规则、费用与隐私、怎么关/回退）、35 工具表、shadow-run、billion-context 只读导入、owner 引擎、性能与索引、M3 安全细节，全部在 [docs/ADVANCED.zh.md](docs/ADVANCED.zh.md)（英文：[docs/ADVANCED.md](docs/ADVANCED.md)）。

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
| [docs/QUICKSTART.zh.md](docs/QUICKSTART.zh.md) / [docs/QUICKSTART.md](docs/QUICKSTART.md) | 新手快速上手（中 / 英）：安装、第一句记忆、回忆与出处、总览/年轮、自动整理、备份恢复、FAQ（含真实界面截图） |
| [docs/DETAIL.zh.md](docs/DETAIL.zh.md) / [docs/DETAIL.md](docs/DETAIL.md) | 插件详情页（中 / 英）：它解决什么、核心工作流、数据与隐私、工具与配置概览 |
| [docs/ADVANCED.zh.md](docs/ADVANCED.zh.md) / [docs/ADVANCED.md](docs/ADVANCED.md) | 进阶与实验（中 / 英）：`full` 35 工具、陪伴、shadow-run、billion-context 只读导入、单 owner 压缩引擎、反思细节、M3 数据安全细节、M4 性能与索引、完整配置 |
| [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md) | 发行检查清单：版本、打包、干净安装、冷启、回归、隐私审查、发布执行 |
| [docs/SECURITY.zh.md](docs/SECURITY.zh.md) / [docs/SECURITY.md](docs/SECURITY.md) | 安全与隐私说明（中 / 英）：数据是否外发、API Key 存哪怎么保护、威胁模型能防/不能防、本地 HTTP 防线、备份迁移与故障、已知限制 |
| [docs/FAQ.zh.md](docs/FAQ.zh.md) | 常见问题（面向不写代码的用户）：安装、费用、关闭联网、Key 安全、备份恢复、已知限制 |
| [docs/COOKBOOK.zh.md](docs/COOKBOOK.zh.md) | 公共 API 食谱（面向集成/脚本）：每日记录与出处回查、`mem_recall_used` 正确反馈、纠错不覆盖原文、导出/备份/恢复、只读查询与错误处理、关闭自动联网与费用控制 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录（含 1.2.0、1.1.0 等版本的发行与兼容说明） |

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
node --test tests/memory-library-ui.test.mjs
```

全部用临时目录与假 ctx（owner 测试需宿主模块，见 `tests/owner.test.mjs` 顶部说明），不联网、不下载模型、不碰真实 `~/.dsh/memory-tracks`。`meow-import` / `mainline-switch` 默认 dry-run，只对临时副本或显式 `--target` / `--config` 生效；`workbench-ui` / `a11y-ui` / `distill-ui` / `product-readiness-ui` / `visual` / `memory-library-ui` 需要本机 Edge/Chrome，找不到时如实 skip（`a11y-ui` 的静态对比度/焦点/aria 用例、`visual` 的静态规则和 `memory-library-ui` 的静态约束/API 用例无浏览器也会跑）。各套件覆盖范围见 [进阶与实验文档](docs/ADVANCED.zh.md#自测与回归)。

Linux / macOS 上，`distill-key` / `distill-neutral` / `distill-privacy` / `product-readiness` 的成功路径使用 `tests/test-safe-storage.mjs` 的测试专用可逆替身（不是加密，生产代码不引用），用来验状态、密钥绑定、迁移和隐私逻辑；这不代表这些系统有可用的系统密钥保护。真实系统保护与无保护时拒绝落盘的边界仍由平台专用套件验证。

## 边界

1. 压缩引擎（1.3.0-rc.5 起 full 档默认启用）：插件先从真实宿主拓扑判定能否成为唯一 owner——宿主内建/其他压缩器在位（`compaction-basic` / billion-context 等）、宿主模块缺失或不兼容时安全让位（fail-soft：不抢座、不影响聊天，状态与原因在工作台「对话压缩」卡可见）。显式 `owner: false` 与工作台关闭始终被尊重；停用并重启即回退宿主压缩。`edition: core` 下 `owner` / `shadow` 强制关闭。owner 摘要走你配置的模型服务，会产生真实费用，统计在 `owner-stats.json` 只记数字不含摘要原文。
2. 本地优先：默认只读写本地文件；语义检索在用户自备运行库与本地权重后本机跑，插件不自动联网下载；只有开启自动归纳或 owner 摘要（你配置的模型服务）时才会联网。
3. **原文轨永不删**：超过 `maxRawDays` 的日子按月压缩进 `archive/`；压缩并校验成功才移走原目录，失败就原地留着。
4. 删掉数据目录即可归零；不写宿主 profile。

## License

MIT · Copyright (c) 2026 dsh-memory-tracks contributors

## 第三方与致谢

可选实验性的 billion-context 兼容/互操作模块读取其产生的数据、观察共存状态；不包含其软件包或二进制。感谢 [billion-context](https://github.com/ranxianglei/billion-context) 及其作者 ranxianglei 的工作；上游许可证包含额外的产品出处标注条款，完整文本与适用范围见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 姊妹项目

[dsh-think-loop-guard](https://github.com/abckfc4/dsh-think-loop-guard) —— 思考去重守卫：模型推理陷入重复循环时掐断并重试。

---

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
