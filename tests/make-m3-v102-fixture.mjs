/**
 * 生成 tests/fixtures/m3-v102/：用已发布 v1.0.2 的真实源码（git show HEAD:index.js）
 * 在临时目录里跑一遍公开工具，产出小型样例数据（全部为虚构内容，不含私人数据）。
 *
 * 用法：node tests/make-m3-v102-fixture.mjs [输出目录]
 * 默认输出到 tests/fixtures/m3-v102。需要本机有 git 且 HEAD 是 v1.0.2。
 */
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync,
  copyFileSync, rmSync, existsSync,
} from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)
const OUT = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(HERE, 'fixtures', 'm3-v102')

const tmp = mkdtempSync(join(tmpdir(), 'm3-v102-fixture-'))
const dataDir = join(tmp, 'data')
mkdirSync(dataDir, { recursive: true })

// 1. 取出 v1.0.2 源码（只读，不 checkout）
const src = execFileSync('git', ['show', 'HEAD:index.js'], { cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const v102Path = join(tmp, 'v102.mjs')
writeFileSync(v102Path, src, 'utf8')
// 旧版源码原样固化一份，供「降级回读」测试在无 git 环境（如 npm 安装包）里也能跑
writeFileSync(join(HERE, 'fixtures', 'v102-index.js'), src, 'utf8')
const v102 = await import(pathToFileURL(v102Path).href)

// 2. 假 ctx：收集工具、事件、清理函数
const tools = new Map()
const handlers = new Map()
const disposers = []
const ctx = {
  logger: { info() {}, warn() {} },
  on(evt, fn) {
    if (!handlers.has(evt)) handlers.set(evt, [])
    handlers.get(evt).push(fn)
  },
  effect(fn) { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
  tools: { register(def) { tools.set(def.name, def) } },
}

// 端口用随机高位端口，避免和别的进程撞
const port = 20000 + Math.floor(Math.random() * 20000)
v102.apply(ctx, {
  dir: dataDir,
  reflectAuto: false,
  autoRecall: false,
  autoDistill: false,
  distillDaily: false,
  webPort: port,
  inject: false,
})

const call = (name, args = {}) => tools.get(name).execute(args)
const fire = (type, text, kind) => {
  const ev = kind === 'user'
    ? { type, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }
    : { type, data: { content: [{ type: 'text', text }] } }
  for (const fn of handlers.get('session/event') || []) fn({ id: 'sess-m3fixture01' }, ev)
}

// 3. 原文轨（两条用户原话 + 助手回复）
fire('user/message', '记住，周五下午三点开评审会，地点在三楼小会议室。', 'user')
fire('assistant/message', '记下了：周五下午三点评审会，三楼小会议室。')
fire('user/message', '项目代号是青松，文档统一放 docs 目录。', 'user')
fire('assistant/message', '好的，项目代号青松，文档统一放 docs 目录。')

// 4. 事实轨：两条有效 + 一条被取代（旧条不删）
const r1 = await call('mem_recall', { query: '评审会', k: 5 })
const rid1 = (r1.raw[0] && r1.raw[0].rid) || ''
const n1 = await call('mem_note', { text: '周五下午三点开评审会，地点在三楼小会议室', layer: 'L1', ref: rid1 })
const r2 = await call('mem_recall', { query: '项目代号', k: 5 })
const rid2 = (r2.raw[0] && r2.raw[0].rid) || ''
const n2 = await call('mem_note', { text: '项目代号是青松，文档统一放 docs 目录', layer: 'L2', ref: rid2 })
const n3 = await call('mem_note', { text: '评审会改到周四上午十点，地点还是三楼小会议室', layer: 'L1', supersedes: n1.id, ref: rid1 })

// 5. 日记 / 经验 / 线索 / 里程碑 / 情绪 / 信 / 导出
const d1 = await call('mem_diary', { text: '今天把评审会时间从周五改到了周四，通知了设计组。' })
await call('mem_diary', { text: '第二段：把会议材料清单也补上了。' })
await call('mem_exp', { text: '遇到会议改期就先核对日历再通知相关的人。', when: '会议,改期', zone: 'work', slug: 'meeting-reschedule' })
await call('mem_exp', { text: '对方赶工时先问要不要带饭，别只催进度。', when: '赶工,带饭', zone: 'him', slug: 'overtime-meal' })
const th = await call('mem_intend', { text: '评审会改到周四后要通知设计组', cue: '评审会,通知' })
await call('mem_mark', { text: '第一次把评审会流程完整跑通', kind: '第一次' })
await call('mem_mood', { tag: '感谢', note: '评审会顺利改期' })
await call('mem_letter', { title: '评审会前一天', body: '明天上午十点评审会，材料已备齐。', to: '你' })
await call('mem_export', { days: 30 })

// 6. 导入：一条历史原话（旧版 mem_import 的 rid 格式 #i<batch>-N）
const impFile = join(tmp, 'import.jsonl')
writeFileSync(impFile, [
  JSON.stringify({ at: Date.now() - 3600e3, who: '用户', text: '历史导入的一句话：评审会纪要放共享盘。', sid: 'imported-m3' }),
  JSON.stringify({ at: Date.now() - 3500e3, who: '助手', text: '好的，纪要放共享盘。', sid: 'imported-m3' }),
].join('\n') + '\n', 'utf8')
await call('mem_import', { path: impFile, sid: 'imported-m3' })

// 7. 方法卡 / 规律 / 原则 / 反链（v1.0.2 没有创建工具，按 HEAD 源码读取的格式手写）
mkdirSync(join(dataDir, 'cards'), { recursive: true })
mkdirSync(join(dataDir, 'method'), { recursive: true })
writeFileSync(join(dataDir, 'cards', 'review-meeting.md'), [
  '# 评审会准备卡',
  '',
  '**这张卡干什么**：评审会前把时间、地点、材料三件事核对一遍。',
  '',
  '## 翻它的词（triggers）：',
  '评审会, 会议准备, 评审材料',
  '',
  '## 正文',
  '',
  '1. 先看日历确认时间地点有没有变。',
  '2. 再核对材料清单。',
  '3. 改期了先通知相关的人。',
  '',
].join('\n'), 'utf8')
writeFileSync(join(dataDir, 'method', 'rules.json'), JSON.stringify({
  rules: [
    { name: '改期先核对日历', rule: '会议改期先核对日历，再通知相关的人', check: '说出一件最近改期的事', status: 'active', evidence: [n1.id, n3.id] },
    { name: '先确认再承诺', rule: '先确认事实再答应时间', check: '说出一件最近确认过的事', status: 'active', evidence: [n2.id] },
  ],
  principles: [
    { p: '先确认再承诺，改了就留痕', rules: ['R1', 'R2'] },
  ],
}, null, 2), 'utf8')
writeFileSync(join(dataDir, 'method', 'm-a1b2c3.md'), [
  'name: 评审会准备',
  'do: 时间地点材料三件事逐项核对',
  'when: 评审会前',
  `evidence: ${n1.id}, ${n3.id}`,
  '',
].join('\n'), 'utf8')
writeFileSync(join(dataDir, 'backlinks.json'), JSON.stringify({
  quote2facts: { [rid1]: [n1.id, n3.id], [rid2]: [n2.id] },
  fact2cards: { [n1.id]: ['m-a1b2c3'], [n3.id]: ['m-a1b2c3'] },
  card2rules: { 'm-a1b2c3': ['R1'] },
  cardSiblings: {},
  rule2cards: { R1: ['m-a1b2c3'], R2: [] },
}, null, 2), 'utf8')

// 8. 校验一下旧版自己读得回来（顺便把关键数字打印出来，方便写测试断言）
const st = await call('mem_status', {})
console.log('v1.0.2 generated:', JSON.stringify({
  facts: st.facts, live: st.live, superseded: st.superseded, rawCount: st.rawCount,
  ids: { n1: n1.id, n2: n2.id, n3: n3.id }, rids: { rid1, rid2 },
  diary: d1.file, thread: th.tid,
}))

// 9. 拷贝到 fixture（跳过 backup/ 与任何锁/临时文件）
const copyTree = (from, to) => {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.name === 'backup' || e.name === '.memory-tracks.lock' || e.name.includes('.tmp-')) continue
    const f = join(from, e.name)
    const t = join(to, e.name)
    if (e.isDirectory()) copyTree(f, t)
    else if (e.isFile()) copyFileSync(f, t)
  }
}
if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true })
copyTree(dataDir, OUT)

const list = []
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const f = join(d, e.name)
    if (e.isDirectory()) walk(f)
    else list.push(relative(OUT, f).split('\\').join('/') + ` (${statSync(f).size}B)`)
  }
}
walk(OUT)
console.log(`fixture written to ${OUT} (${list.length} files)`)
for (const l of list.sort()) console.log('  ' + l)

// 10. 清理临时目录与 web server
for (const d of disposers) { try { d() } catch { /* ignore */ } }
for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } }
await new Promise((r) => setTimeout(r, 50))
rmSync(tmp, { recursive: true, force: true })
process.exit(0)
