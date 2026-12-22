# 多轨记忆 Cookbook：常用公共 API 食谱（1.2.1 候选）

> 面向使用者的最小可运行示例。所有示例都在**临时目录 + 合成数据**上实测过（见文末「验证方式」），
> 工具名与参数取自插件真实 schema（`edition: full` 默认 35 工具；`edition: core` 为 14 个核心工具）。
> 不联网、不用真实 Key、不读真实记忆。

## 0. 先准备一个隔离环境（每个示例都从这里开始）

`apply(ctx, config)` 是插件入口。下面是一个**最小假宿主**（真实宿主由 DSH 提供，`ctx` 接口相同）：

```js
// harness：临时目录 + 假 ctx + 随机端口；所有数据写临时目录，跑完可整目录删除
import { apply } from 'dsh-memory-tracks' // 本地源码/安装副本：'./index.js' 或包名
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function startMemory({ dir = mkdtempSync(join(tmpdir(), 'mem-cook-')) } = {}) {
  const s = createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const port = s.address().port; await new Promise((r) => s.close(r))
  const tools = new Map(); let onEvent = null
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'session/event') onEvent = fn },
    effect() {},
    tools: { register(def) { tools.set(def.name, def) } },
  }
  // 关键配置：dir（数据目录）、webPort（仅 127.0.0.1）、distillSecretsDir（密钥目录，和记忆数据分开）
  apply(ctx, { dir, webPort: port, distillSecretsDir: join(dir, 'secrets') })
  const call = (name, args = {}) => tools.get(name).execute(args)
  return { dir, port, tools, call, emit: (session, event) => onEvent?.(session, event), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
```

> 默认配置说明：`edition` 不写 = `full`（35 工具）；`webPort` 默认 18800，只监听 `127.0.0.1`；
> 自动归纳 / 每日归纳默认关闭；**不预设任何模型服务商**。

## 1. 每日记录 + 事实引用 + 回查出处

真实对话里，用户原话由宿主事件流自动落盘（`session/event` → `user/message`）；你（模型）只需要用 `mem_note` 把结论落成事实，并用 `ref` 指回原话。

```js
const m = await startMemory()
// ① 用户说了一句原话（真实环境由宿主自动触发；这里用事件流模拟）
m.emit({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '下周三体检抽血要空腹，前一晚十点后别吃东西' }] } })

// ② 记一条事实（layer: L1 决定 / L2 事实 / L3 教训 / L4 原则 / L5 偏好，默认 L2）
const note = await m.call('mem_note', { text: '体检抽血要空腹，前一晚十点后别吃东西', layer: 'L1' })
// → { ok: true, id: 'fm...' }

// ③ 召回：同时搜事实轨与原文轨；每条事实带 ref 可回查原话
const r = await m.call('mem_recall', { query: '体检', k: 3 })
// → { facts: [{ id, layer, text, ... }], raw: [{ rid: 's1#1', who: '用户', text, ... }] }
const rid = r.raw[0].rid

// ④ 取回原话原文（一字不差）
const read = await m.call('mem_read', { ref: rid })
// → { found: true, text: '下周三体检抽血要空腹，前一晚十点后别吃东西', ... }
```

参数要点（来自真实 schema）：
- `mem_note`：`text`（必填）、`layer?`、`ref?`（原话 rid）、`supersedes?`（取代的旧事实 id）。
- `mem_recall`：`query`（必填）、`k?`（默认 5，1–20）、`since?`/`before?`（`YYYY-MM-DD` 或 `7d`/`12h`/`30m`）、`include_isolated?`、`include_private?`。
- `mem_read`：`ref`（必填，rid 或 uid）。

## 2. 用完 `mem_recall` 后给反馈（`mem_recall_used`）

反馈只影响排序/校准，**不改变事实真假，也不改写原文**。`ids` 必须传数组（就是 `mem_recall` 结果里每条事实的 `id`）。

```js
const note = await m.call('mem_note', { text: '体检抽血要空腹，前一晚十点后别吃东西', layer: 'L1' })
// 正确用法：
const fb = await m.call('mem_recall_used', { ids: [note.id], ok: true, note: '这次真用上了' })
// → { n: 1, ok: true, okTotal: 1, missTotal: 0 }
const fb2 = await m.call('mem_recall_used', { ids: [note.id], ok: false }) // 没用上
// → { n: 1, ok: false, okTotal: 1, missTotal: 1 }

// 常见误用（会得到可操作错误，不会静默成功）：
await m.call('mem_recall_used', { id: note.id, used: true }) // ✗ { error: '...ids...', n: 0, invalid: 'ids_empty' }
await m.call('mem_recall_used', { ok: true })               // ✗ { error: '...ids...', n: 0, invalid: 'ids_empty' }
await m.call('mem_recall_used', { ids: 'x1', ok: true })    // ✗ invalid: 'ids_not_array'
await m.call('mem_recall_used', { ids: [], ok: true })      // ✗ invalid: 'ids_empty'
await m.call('mem_recall_used', { ids: ['no-such-id'], ok: true }) // ✓ n: 0（未知 id 不报错）
```

## 3. 纠错不覆盖原文：用 `supersedes` 取代旧事实

原话永不改写；事实是「当前有效的那条」，旧条**不删、留痕**，默认不再被召回。

```js
const old = await m.call('mem_note', { text: '体检抽血要空腹，前一晚十点后别吃东西', layer: 'L1' })
const sup = await m.call('mem_note', { text: '体检抽血要空腹，前一晚八点后别吃东西', layer: 'L1', supersedes: old.id })
// → { ok: true, id: 'fm...new', superseded: 'fm...old' }
const r = await m.call('mem_recall', { query: '体检', k: 5 })
// facts 里只有新条（旧条被过滤，不返回）；raw 原话一字未改
```

注意：新条与旧条文字很接近时，`mem_note` 可能给出 `near`（相似度提醒）；带 `supersedes` 时以你指定的为准。
如果两条**几乎逐字重复**（相似度 ≥ 0.92），`mem_note` 会拒绝并返回 `{ ok: false, reason: '和已有 ... 几乎逐字重复' }`——这时不要硬写，直接沿用旧条。

## 4. 导出 / 备份 / 恢复

```js
// 导出：人类可读的「心跳手册」markdown，落在 <dir>/export/
const ex = await m.call('mem_export', { days: 30 })
// → { file: '<dir>/export/heart-YYYY-MM-DD-....md', name, facts, bytes }

// 备份：整个记忆目录打成 tgz，落在 <dir>/backup/
const bk = await m.call('mem_backup', { label: 'weekly' })
// → { file: '<dir>/backup/memtracks-....tgz', files, bytes }

// 恢复演练：默认 dryRun=true，只报告会补哪些，不写盘
const plan = await m.call('mem_restore', { path: bk.file })
// → { dryRun: true, wouldAdd: 0, skipped: 8, added: 0, ... }（数据都在时 wouldAdd=0）
// 真恢复：只补本地没有的文件，绝不覆盖、绝不删除；重复调用幂等
const done = await m.call('mem_restore', { path: bk.file, dryRun: false })
// → { dryRun: false, wouldAdd: 0, skipped: 8, added: 0, ... }
```

要点：`mem_restore` 的 `path` 必须是绝对路径（`.tgz`/`.tar.gz`，或 `<dir>/backup/` 内的解压目录）；
先 dryRun 看 `wouldAdd`，再 `dryRun: false` 真恢复；重复恢复 `added` 恒为 0（不重复追加）。
备份**不含** API Key（Key 存在用户应用配置目录，不在记忆数据目录里）。

## 5. 只读查询与错误处理

```js
const st = await m.call('mem_status', {})
// edition / toolCount / dirWritable / semantic / web / rawCount / facts / live / superseded / health ...

const s = await m.call('mem_search', { query: '体检' })      // 全库字面搜：原文 + 事实
// → { query, hits: [{ source: 'raw'|'facts', text, id, at }], total }

const tl = await m.call('mem_timeline', { days: 7 })          // 按天汇总（days? / day?）
const gl = await m.call('mem_glance', { text: '体检 空腹' })  // 动手前快速看一眼相关事实（text 必填）
const ch = await m.call('mem_chain', { q: '体检', depth: 2 }) // 关键词 + 关联展开

// 错误参数：都是「可操作错误」，不抛异常、不静默成功
await m.call('mem_note', { text: '   ' })                 // → { ok: false, reason: 'text 为空' }
await m.call('mem_recall', { query: '' })                 // → { facts: [], raw: [] }
await m.call('mem_restore', { path: '/no/such.tgz' })     // → { error: '找不到备份：...' }
await m.call('mem_import', { path: '/no/such.jsonl' })    // → { error: '文件不存在：...' }
```

## 6. 关闭自动联网 / 控制费用

| 想要 | 做法 |
|---|---|
| 完全不联网、不调模型 | 默认就是这样：不选模型服务商、不填 Key，只用语本地规则反思与字面检索 |
| 关闭语义检索（不尝试加载本地 ONNX 模型） | 配置 `autoRecallSemantic: false` → `mem_status.semantic.state = 'off'`（label「已关闭」） |
| 关闭自动回忆（不往消息尾塞召回结果） | 配置 `autoRecall: false` |
| 确认自动归纳/每日归纳关闭 | 默认关闭；`autoDistill`/`distillDaily` 不写或写 `false`；工作台「模型归纳设置」里两个开关也默认关 |
| 只保留大众核心 14 工具 | 配置 `edition: 'core'`（隐藏非核心工具；实验行为、owner、shadow 强制关闭） |
| 不填 Key 但想临时试一次模型归纳 | 工作台「测试连接 / 手动归纳」用本次输入的 Key（不落盘）；保存 Key 才需要系统保护（Windows DPAPI / 宿主 safeStorage） |
| 不想在工作台保存 Key | 用环境变量（如 `DASHSCOPE_API_KEY`，仅在显式选了对应服务商时生效）或 `distillKeyPath` |

```js
// 语义检索关闭示例
apply(ctx, { dir, webPort: port, autoRecallSemantic: false })
const st = await m.call('mem_status', {})
// st.semantic.state === 'off'（label 已关闭；不加载模型、不联网）
```

## 7. 工具清单速查（full 35 / core 14）

- 核心 14（core 档位固定可用）：`mem_backup` `mem_chain` `mem_export` `mem_glance` `mem_import` `mem_note` `mem_read` `mem_recall` `mem_reflect` `mem_restore` `mem_search` `mem_status` `mem_timeline` `mem_vault`
- 其余（full 档位）：`mem_card` `mem_card_used` `mem_rule_used` `mem_intend` `mem_diary` `mem_exp` `mem_distill` `mem_mood` `mem_letter` `mem_poem` `mem_mark` `mem_days` `mem_greet` `mem_night` `mem_fridge` `mem_anniv` `mem_source_status` `mem_source_link` `mem_trace` `mem_shadow_report` `mem_recall_used`
- 每个工具的准确参数见 `mem_status` 同级的 schema（`tools.get(name).parameters`）；本文只列常用参数。

## 验证方式

本文所有代码块按顺序在隔离临时目录（假 ctx + 随机回环端口 + 合成数据）里真实执行过（Node 22+，无第三方依赖、不联网）。
验证脚本只读本文代码块，不写仓库；每次运行都使用独立的临时目录，跑完自动清理。
