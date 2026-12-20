/**
 * M4 基准：bench/m4-baseline.mjs
 *
 * 用法：
 *   node bench/m4-baseline.mjs --dir <合成语料目录> [--label before|after] [--out <json路径>] [--runs 7]
 *
 * 被测对象：用 --module 指定的插件入口（默认工作区 ../index.js；跑 before 时指向冻结 M3 快照目录）。
 *   node bench/m4-baseline.mjs --module "D:/.../snapshots/dsh-memory-tracks-20261220-0550-m3-accepted/index.js" ...
 *
 * 测量：
 *   a. 模块 import + apply 启动时间（含冷/热），事件循环阻塞（monitorEventLoopDelay）
 *   b. mem_glance / mem_recall（字面/缺语义库）/ mem_search / mem_read / mem_status / mem_timeline / mem_chain
 *   c. mem_export
 *   d. mem_reflect report（dryRun，报告大小与耗时）
 *   e. 进程 RSS / heapUsed 增量
 * 每项多次 warm 运行，报告 median/p95/max；冷进程单列（--cold 子进程模式）。
 * 结果写 JSON + Markdown（默认 bench/results/<label>.json/.md）。
 */
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync, cpSync, rmSync, writeFileSync, mkdirSync, existsSync, statSync, readFileSync, appendFileSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { monitorEventLoopDelay } from 'node:perf_hooks'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')

const args = process.argv.slice(2)
const opt = (name, fb) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] ? args[i + 1] : fb }
const has = (name) => args.includes('--' + name)

const label = opt('label', 'run')
const runs = Math.max(1, Number(opt('runs', 7)) || 7)
const corpusDir = opt('dir', '')
const modulePath = opt('module', join(REPO, 'index.js'))
const outJson = opt('out', join(HERE, 'results', `m4-${label}.json`))
const outMd = opt('md', join(HERE, 'results', `m4-${label}.md`))
const coldMode = has('cold')
const coldDir = opt('cold-dir', '')

const stats = (arr) => {
  const a = arr.slice().sort((x, y) => x - y)
  const q = (p) => a.length ? a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))] : 0
  const sum = a.reduce((s, x) => s + x, 0)
  return {
    n: a.length,
    min: +a[0].toFixed(3),
    median: +q(0.5).toFixed(3),
    p95: +q(0.95).toFixed(3),
    max: +a[a.length - 1].toFixed(3),
    mean: +(sum / (a.length || 1)).toFixed(3),
  }
}
const mb = (n) => +(n / 1048576).toFixed(2)
const nowMs = () => Number(process.hrtime.bigint()) / 1e6

// ------------------------------------------------------------------ 冷进程模式：只跑一次指定动作并输出 JSON
if (coldMode) {
  const t0 = nowMs()
  const mod = await import(pathToFileURL(modulePath).href)
  const tImport = nowMs() - t0
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on() {},
    effect() {},
    tools: { register(def) { tools.set(def.name, def) } },
  }
  const tApply0 = nowMs()
  mod.apply(ctx, { dir: coldDir, reflectAuto: false, autoRecallSemantic: false, webPort: Number(opt('cold-port', 25000 + (process.pid % 2000))), edition: 'full' })
  const tApply = nowMs() - tApply0
  const mem = process.memoryUsage()
  const st = await tools.get('mem_status').execute({})
  const out = {
    node: process.version, execPath: process.execPath, platform: process.platform, arch: process.arch,
    importMs: +tImport.toFixed(2), applyMs: +tApply.toFixed(2),
    rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external,
    rawCount: st.rawCount, facts: st.facts, live: st.live, superseded: st.superseded,
  }
  console.log(JSON.stringify(out))
  process.exit(0)
}

if (!corpusDir || !existsSync(corpusDir)) {
  console.error('缺少 --dir <合成语料目录>（先用 bench/gen-corpus.mjs 生成）')
  process.exit(2)
}

// ------------------------------------------------------------------ 准备临时副本（不污染语料目录：检索会写 facts-usage.json / traces）
const workRoot = mkdtempSync(join(tmpdir(), 'm4-bench-'))
const dataDir = join(workRoot, 'data')
cpSync(corpusDir, dataDir, { recursive: true })
let portSeq = 24000 + (process.pid % 5000)

/** 预热文件系统缓存：刚 cpSync 出来的文件首次读取会吃 Windows 杀软/缓存冷启动（实测 3s+），
 *  不是算法成本。复制后先把所有文件读一遍，让后续计时只反映插件本身的路径。 */
const touchTree = (root) => {
  const walk = (d) => {
    let ents = []
    try { ents = fsMod.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { try { fsMod.readFileSync(p) } catch { /* ignore */ } }
    }
  }
  walk(root)
}
const tTouch0 = nowMs()
touchTree(dataDir)
const touchMs = nowMs() - tTouch0

const osMod = await import('node:os')
const fsMod = await import('node:fs')
const cpuInfo = (() => {
  try {
    const c = osMod.cpus() || []
    return { model: c[0]?.model || '', cores: c.length, totalMemGB: +(osMod.totalmem() / 1073741824).toFixed(1), hostname: osMod.hostname() }
  } catch { return {} }
})()

// ------------------------------------------------------------------ 热进程：import / apply 多次（每次新建 apply 实例，独立数据副本）
const results = { label, modulePath, corpusDir, node: process.version, execPath: process.execPath, cpu: cpuInfo, runs, timings: {}, memory: {}, meta: {} }

// a. import + apply（同一进程内重复 apply，测配置/启动路径）
{
  const t0 = nowMs()
  const mod = await import(pathToFileURL(modulePath).href)
  const tImport = nowMs() - t0
  results.timings.importMs = [tImport]
  results.timings.applyMs = []
  results.timings.statusAtStartupMs = []
  for (let i = 0; i < runs; i++) {
    const dir = join(workRoot, `start-${i}`)
    cpSync(corpusDir, dir, { recursive: true })
    touchTree(dir)
    const tools = new Map()
    const ctx = { logger: { info() {}, warn() {} }, on() {}, effect() {}, tools: { register(def) { tools.set(def.name, def) } } }
    const a0 = nowMs()
    mod.apply(ctx, { dir, reflectAuto: false, autoRecallSemantic: false, webPort: portSeq++, edition: 'full' })
    const a1 = nowMs()
    results.timings.applyMs.push(a1 - a0)
    const s0 = nowMs()
    await tools.get('mem_status').execute({})
    results.timings.statusAtStartupMs.push(nowMs() - s0)
  }
}

// 主实例：固定数据目录
const tools = new Map()
const ctx = {
  logger: { info() {}, warn() {} },
  on() {},
  effect() {},
  tools: { register(def) { tools.set(def.name, def) } },
}
const applyT0 = nowMs()
const mod = await import(pathToFileURL(modulePath).href)
mod.apply(ctx, { dir: dataDir, reflectAuto: false, autoRecallSemantic: false, webPort: portSeq++, edition: 'full' })
const applyMs = nowMs() - applyT0

// 取一条真实 rid 作为 mem_read 目标
const sampleRaw = (() => {
  const rawRoot = join(dataDir, 'raw')
  const days = fsMod.readdirSync(rawRoot).sort()
  const d = days[Math.floor(days.length / 2)]
  const f = fsMod.readdirSync(join(rawRoot, d))[0]
  const line = readFileSync(join(rawRoot, d, f), 'utf8').split('\n').find(Boolean)
  return JSON.parse(line)
})()
const sampleRid = sampleRaw.rid

const cases = [
  ['mem_status', 'mem_status', {}],
  ['mem_glance', 'mem_glance', { text: '校园网的配置项检查了一下，先把原因弄清楚再动手', k: 3 }],
  ['mem_recall', 'mem_recall', { query: '校园网 配置项 检查', k: 5 }],
  ['mem_recall_miss', 'mem_recall', { query: 'zzz-不存在的词-qqq', k: 5 }],
  ['mem_search', 'mem_search', { query: '备份恢复', k: 5 }],
  ['mem_read', 'mem_read', { ref: sampleRid }],
  ['mem_timeline', 'mem_timeline', { days: 7 }],
  ['mem_chain', 'mem_chain', { q: '校园网' }],
  ['mem_export', 'mem_export', {}],
  ['mem_reflect_report', 'mem_reflect', { action: 'report', dryRun: true, sample: 20, k: 5 }],
]

const measure = async (name, toolName, a) => {
  const t = tools.get(toolName)
  if (!t) { results.timings[name] = []; results.meta[name] = { missing: true }; return null }
  const times = []
  let last = null
  // 1 次预热（不计）
  try { last = await t.execute(a) } catch (e) { last = { error: String(e && e.message || e) } }
  for (let i = 0; i < runs; i++) {
    const t0 = nowMs()
    try { last = await t.execute(a) } catch (e) { last = { error: String(e && e.message || e) } }
    times.push(nowMs() - t0)
  }
  results.timings[name] = times
  let size = 0
  try { size = JSON.stringify(last).length } catch { size = 0 }
  results.meta[name] = { resultBytes: size }
  return last
}

// 事件循环延迟监控（逐用例重置：记录每个用例期间的最大阻塞，不跨用例累积）
const h = monitorEventLoopDelay({ resolution: 10 })
h.enable()
const memBefore = process.memoryUsage()
const caseResults = {}
const elPerCase = {}
for (const [name, toolName, a] of cases) {
  h.reset()
  const r = await measure(name, toolName, a)
  elPerCase[name] = { max: +(h.max / 1e6).toFixed(2), p95: +(h.percentile(95) / 1e6).toFixed(2) }
  if (name === 'mem_status' && r) caseResults.status = { rawCount: r.rawCount, facts: r.facts, live: r.live, superseded: r.superseded, rawDays: r.rawDays }
  if (name === 'mem_export' && r) caseResults.export = { bytes: r.bytes, facts: r.facts, threads: r.threads, diaryDays: r.diaryDays }
  if (name === 'mem_reflect_report' && r) caseResults.reflect = { bodyBytes: typeof r.body === 'string' ? Buffer.byteLength(r.body) : 0, conflicts: r.conflictCount, mergeSuggestions: (r.mergeSuggestions || []).length, healthTested: r.health?.tested, error: r.error || '' }
  if (name === 'mem_read' && r) caseResults.read = { found: r.found, rid: r.rid || '' }
  if (name === 'mem_recall' && r) caseResults.recall = { facts: (r.facts || []).length, raw: (r.raw || []).length }
  if (name === 'mem_glance' && r) caseResults.glance = { rows: (r.rows || []).length }
}
const memAfter = process.memoryUsage()
h.disable()

results.memory = {
  rssBeforeMB: mb(memBefore.rss), rssAfterMB: mb(memAfter.rss), rssDeltaMB: mb(memAfter.rss - memBefore.rss),
  heapUsedBeforeMB: mb(memBefore.heapUsed), heapUsedAfterMB: mb(memAfter.heapUsed), heapUsedDeltaMB: mb(memAfter.heapUsed - memBefore.heapUsed),
  heapTotalMB: mb(memAfter.heapTotal), externalMB: mb(memAfter.external),
  eventLoopDelayMs: { mean: +(h.mean / 1e6).toFixed(2), p95: +(h.percentile(95) / 1e6).toFixed(2), max: +(h.max / 1e6).toFixed(2) },
}
results.eventLoopMaxPerCaseMs = elPerCase
results.applyMs = +applyMs.toFixed(2)
results.fsWarmupMs = +touchMs.toFixed(2)
results.cases = caseResults
results.summary = {}
for (const [name] of cases) results.summary[name] = stats(results.timings[name] || [])
results.summary.importMs = stats(results.timings.importMs)
results.summary.applyMs = stats(results.timings.applyMs)
results.summary.statusAtStartupMs = stats(results.timings.statusAtStartupMs)

// 冷进程：import + apply + status（独立 node 进程）
const coldRuns = []
for (let i = 0; i < 3; i++) {
  const dir = join(workRoot, `cold-${i}`)
  cpSync(corpusDir, dir, { recursive: true })
  touchTree(dir)
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--cold', '--cold-dir', dir, '--module', modulePath, '--cold-port', String(26000 + i * 7 + (process.pid % 500))], { encoding: 'utf8', timeout: 120000 })
  const line = String(r.stdout || '').trim().split('\n').filter(Boolean).pop()
  try { coldRuns.push(JSON.parse(line)) } catch { coldRuns.push({ error: String(r.stderr || r.stdout || '').slice(0, 500) }) }
}
results.cold = coldRuns

// ------------------------------------------------------------------ 输出
mkdirSync(dirname(outJson), { recursive: true })
writeFileSync(outJson, JSON.stringify(results, null, 2) + '\n', 'utf8')

const fmt = (s) => s ? `${s.median.toFixed(1)} / ${s.p95.toFixed(1)} / ${s.max.toFixed(1)}` : '—'
const md = []
md.push(`# M4 基准结果（${label}）`, '')
md.push(`- 被测模块：\`${modulePath}\``)
md.push(`- Node：${results.node}（${results.execPath}）`)
md.push(`- CPU：${cpuInfo.model || '?'} × ${cpuInfo.cores || '?'}；内存 ${cpuInfo.totalMemGB || '?'} GB`)
md.push(`- 语料：${corpusDir}`)
md.push(`- warm 运行次数：${runs}；冷进程 ${coldRuns.length} 次`)
md.push(`- apply（热）：${applyMs.toFixed(1)} ms；文件系统预热（复制后通读一遍，不计入用例）：${touchMs.toFixed(1)} ms`)
md.push('')
md.push('| 项目 | median (ms) | p95 (ms) | max (ms) | 结果大小 (bytes) |')
md.push('|---|---:|---:|---:|---:|')
const rows = [
  ['import（模块加载）', 'importMs'], ['apply（插件装载）', 'applyMs'], ['mem_status（启动后首次）', 'statusAtStartupMs'],
  ['mem_status', 'mem_status'], ['mem_glance', 'mem_glance'], ['mem_recall', 'mem_recall'], ['mem_recall（无命中）', 'mem_recall_miss'],
  ['mem_search', 'mem_search'], ['mem_read', 'mem_read'], ['mem_timeline', 'mem_timeline'], ['mem_chain', 'mem_chain'],
  ['mem_export', 'mem_export'], ['mem_reflect(report,dryRun)', 'mem_reflect_report'],
]
for (const [name, key] of rows) {
  const s = results.summary[key]
  md.push(`| ${name} | ${s ? s.median.toFixed(1) : '—'} | ${s ? s.p95.toFixed(1) : '—'} | ${s ? s.max.toFixed(1) : '—'} | ${results.meta[key]?.resultBytes ?? ''} |`)
}
md.push('')
md.push('## 内存与事件循环', '')
md.push(`- RSS：${results.memory.rssBeforeMB} → ${results.memory.rssAfterMB} MB（Δ ${results.memory.rssDeltaMB} MB）`)
md.push(`- heapUsed：${results.memory.heapUsedBeforeMB} → ${results.memory.heapUsedAfterMB} MB（Δ ${results.memory.heapUsedDeltaMB} MB），heapTotal ${results.memory.heapTotalMB} MB`)
md.push(`- 事件循环延迟（整个用例期间）：mean ${results.memory.eventLoopDelayMs.mean} ms / p95 ${results.memory.eventLoopDelayMs.p95} ms / max ${results.memory.eventLoopDelayMs.max} ms`)
md.push('')
md.push('| 用例 | 事件循环最大阻塞 (ms) |')
md.push('|---|---:|')
for (const [name, v] of Object.entries(elPerCase)) md.push(`| ${name} | ${v.max} |`)
md.push('')
md.push('## 冷进程（import + apply + status）', '')
md.push('| 项 | 值 |')
md.push('|---|---:|')
if (coldRuns.length && !coldRuns[0].error) {
  md.push(`| import (ms) | ${coldRuns.map((x) => x.importMs).join(' / ')} |`)
  md.push(`| apply (ms) | ${coldRuns.map((x) => x.applyMs).join(' / ')} |`)
  md.push(`| RSS (MB) | ${coldRuns.map((x) => mb(x.rss)).join(' / ')} |`)
  md.push(`| heapUsed (MB) | ${coldRuns.map((x) => mb(x.heapUsed)).join(' / ')} |`)
} else md.push(`| 冷进程失败 | ${JSON.stringify(coldRuns).slice(0, 300)} |`)
md.push('')
md.push('## 结果摘要', '')
md.push('```json')
md.push(JSON.stringify({ cases: results.cases, cold: coldRuns.map((x) => ({ importMs: x.importMs, applyMs: x.applyMs, rssMB: x.rss != null ? mb(x.rss) : null, heapMB: x.heapUsed != null ? mb(x.heapUsed) : null })) }, null, 2))
md.push('```')
writeFileSync(outMd, md.join('\n') + '\n', 'utf8')

console.log(`[m4-baseline] ${label} 完成 → ${outJson}`)
for (const [name, key] of rows) {
  const s = results.summary[key]
  console.log(`  ${name.padEnd(26)} median=${s ? s.median.toFixed(1) : '—'} p95=${s ? s.p95.toFixed(1) : '—'} max=${s ? s.max.toFixed(1) : '—'} ms`)
}
console.log(`  RSS ${results.memory.rssBeforeMB}→${results.memory.rssAfterMB} MB, heapUsed Δ${results.memory.heapUsedDeltaMB} MB, EL max ${results.memory.eventLoopDelayMs.max} ms`)
console.log(`  cold: ${coldRuns.map((x) => x.error ? 'ERR' : `${x.importMs}/${x.applyMs}ms ${mb(x.rss)}MB`).join(' ; ')}`)
try { rmSync(workRoot, { recursive: true, force: true }) } catch {}
process.exit(0)
