/**
 * 规模压测脚本（P8）：bench/scale-stress.mjs
 *
 * 用法：
 *   node bench/scale-stress.mjs --dir <合成语料目录> [--label 10k] [--out <json>] [--port 0]
 *
 * 说明：
 *   - 只读/只量测：在给定合成语料目录上起一个本地工作台（临时端口），量测启动、首屏 API、
 *     时间线分页/搜索、事实过滤、年轮、图谱、索引重建、反思报告、召回/搜索等主路径的耗时与
 *     响应载荷大小；不改写语料（索引缓存除外，索引落在 <dir>/index）。
 *   - 数据必须由 bench/gen-corpus.mjs 生成的合成语料；本脚本不联网、不读真实数据。
 *   - 输出 JSON：每项 {ms, bytes?, rssMb, heapMb}，另附进程峰值。
 */
import { apply } from '../index.js'
import { createServer as createNet } from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const opt = (name, fb) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] ? args[i + 1] : fb }
const dir = opt('dir', '')
if (!dir) { console.error('缺少 --dir <合成语料目录>'); process.exit(2) }
const label = opt('label', 'run')
const outPath = opt('out', '')
const fixedPort = Number(opt('port', '0')) || 0

const nowMs = () => Number(process.hrtime.bigint()) / 1e6
const mb = (n) => +(n / 1048576).toFixed(1)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const peak = { rss: 0, heap: 0 }
const sampleMem = () => {
  const m = process.memoryUsage()
  if (m.rss > peak.rss) peak.rss = m.rss
  if (m.heapUsed > peak.heap) peak.heap = m.heapUsed
  return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed) }
}

const freePort = async () => {
  if (fixedPort) return fixedPort
  const s = createNet()
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const p = s.address().port
  await new Promise((r) => s.close(r))
  return p
}

const port = await freePort()
const disposers = []
const tools = new Map()
const ctx = {
  logger: { info() {}, warn() {} },
  on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
  effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
  tools: { register(d) { tools.set(d.name, d); return () => tools.delete(d.name) } },
}
const t0 = nowMs()
apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: join(dir, '..', 'secrets-' + Math.random().toString(36).slice(2, 8)) })
const applyMs = +(nowMs() - t0).toFixed(1)
const base = `http://127.0.0.1:${port}`
let up = false
for (let i = 0; i < 200; i++) {
  try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ }
  await sleep(30)
}
if (!up) { console.error('本地服务未就绪'); process.exit(1) }

const results = {}
const hit = async (name, path) => {
  const s = nowMs()
  const r = await fetch(base + path)
  const buf = Buffer.from(await r.arrayBuffer())
  const ms = +(nowMs() - s).toFixed(1)
  const mem = sampleMem()
  let extra = {}
  try {
    const j = JSON.parse(buf.toString('utf8'))
    if (j && j.ok === false) extra.error = String(j.error || '').slice(0, 80)
    if (Array.isArray(j.records)) extra.records = j.records.length
    if (Array.isArray(j.facts)) extra.facts = j.facts.length
    if (j.total !== undefined) extra.total = j.total
    if (j.counts) extra.counts = j.counts
    if (Array.isArray(j.raw)) extra.raw = j.raw.length
    if (Array.isArray(j.nodes)) extra.nodes = j.nodes.length
    if (Array.isArray(j.edges)) extra.edges = j.edges.length
  } catch { /* non-json */ }
  results[name] = { status: r.status, ms, bytes: buf.length, ...extra, ...mem }
  return { r, buf }
}

// 1) 首屏 overview（首次触发索引构建/清单）
await hit('overview(first)', '/api/wb/overview')
await hit('overview(warm)', '/api/wb/overview')
// 2) 其他首屏/只读 API
await hit('meta', '/api/wb/meta')
await hit('rings', '/api/wb/rings')
await hit('graph', '/api/wb/graph')
await hit('organize', '/api/wb/organize')
await hit('facts(limit=200)', '/api/wb/facts?limit=200')
await hit('facts(q=校园网)', '/api/wb/facts?q=' + encodeURIComponent('校园网') + '&limit=200')
await hit('facts(layer=L2)', '/api/wb/facts?layer=L2&limit=200')
await hit('raw(limit=60)', '/api/wb/raw?limit=60')
await hit('raw(limit=200)', '/api/wb/raw?limit=200')
await hit('raw(q=校园网)', '/api/wb/raw?q=' + encodeURIComponent('校园网') + '&limit=60')
await hit('raw(q=无命中词xyz)', '/api/wb/raw?q=' + encodeURIComponent('无命中词xyz') + '&limit=60')
// 取一条 raw 记录 ref 做详情
let ref = ''
try {
  const r = await fetch(base + '/api/wb/raw?limit=1')
  const j = await r.json()
  ref = (j.records && j.records[0] && j.records[0].rid) || ''
} catch { /* ignore */ }
if (ref) await hit('raw/detail', '/api/wb/raw/detail?ref=' + encodeURIComponent(ref))

// 3) 工具主路径（edition: full，35 工具全注册；内部工具不在注册表、无法在此量测，属已知边界）
const toolTimes = {}
{
  const tool = (n) => tools.get(n) || null
  const timeTool = async (name, fn) => {
    const s = nowMs()
    let extra = {}
    try { extra = (await fn()) || {} } catch (e) { extra = { error: String((e && e.message) || e).slice(0, 80) } }
    toolTimes[name] = { ms: +(nowMs() - s).toFixed(1), ...extra, ...sampleMem() }
  }
  if (tool('mem_status')) await timeTool('mem_status(first)', async () => { const r = await tool('mem_status').execute({}); return { total: (r.raw && r.raw.total) ?? r.total } })
  if (tool('mem_recall')) {
    await timeTool('mem_recall(first)', () => tool('mem_recall').execute({ query: '校园网 配置项', k: 5 }))
    await timeTool('mem_recall(warm)', () => tool('mem_recall').execute({ query: '校园网 配置项', k: 5 }))
  }
  if (tool('mem_glance')) await timeTool('mem_glance', () => tool('mem_glance').execute({ text: '校园网的配置项检查了一下，先把原因弄清楚再动手', k: 3 }))
  if (tool('mem_search')) await timeTool('mem_search', () => tool('mem_search').execute({ query: '校园网', k: 5 }))
  if (tool('mem_timeline')) await timeTool('mem_timeline', () => tool('mem_timeline').execute({ limit: 20 }))
  if (tool('mem_export')) await timeTool('mem_export', async () => { const r = await tool('mem_export').execute({}); return { bytes: (r.text && r.text.length) || r.bytes || undefined } })
  if (tool('mem_reflect')) {
    await timeTool('mem_reflect(report,dryRun)1', () => tool('mem_reflect').execute({ mode: 'report', dryRun: true }))
    await timeTool('mem_reflect(report,dryRun)2', () => tool('mem_reflect').execute({ mode: 'report', dryRun: true }))
  }
}
if (Object.keys(toolTimes).length) results.tools = toolTimes

// 4) 索引重建（POST /api/wb/index/rebuild，带 confirm: true；写操作需要 x-wb-request + 同源 Origin）
{
  const s = nowMs()
  const r = await fetch(base + '/api/wb/index/rebuild', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: base }, body: JSON.stringify({ confirm: true }) })
  const txt = await r.text()
  const rec = { status: r.status, ms: +(nowMs() - s).toFixed(1), bytes: Buffer.byteLength(txt), ...sampleMem() }
  try { const j = JSON.parse(txt); if (j.warning) rec.warning = j.warning; rec.rebuilt = j.rebuilt; rec.persisted = j.persisted } catch { /* ignore */ }
  results['index/rebuild(confirm)'] = rec
}

const summary = {
  label,
  node: process.version,
  platform: process.platform + ' ' + process.arch,
  cpus: (await import('node:os')).cpus().length,
  totalMemGb: Math.round((await import('node:os')).totalmem() / 1e9),
  applyMs,
  peak: { rssMb: mb(peak.rss), heapMb: mb(peak.heap) },
  results,
}
if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8') }
console.log(JSON.stringify(summary, null, 2))
for (const d of disposers) { try { d() } catch { /* ignore */ } }
setTimeout(() => process.exit(0), 200)
