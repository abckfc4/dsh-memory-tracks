/**
 * 升级 / 降级兼容测试（M3）：临时目录 + 假 ctx；不联网、不下载模型、不碰真实数据目录。
 *
 * 样例数据 tests/fixtures/m3-v102/ 由 tests/make-m3-v102-fixture.mjs 用已发布 v1.0.2 的真实源码
 * （git show HEAD:index.js，原样固化在 tests/fixtures/v102-index.js）生成，内容全为虚构。
 *
 * 覆盖：
 *   1. fixture 自检：v102-index.js 与 HEAD 一致（有 git 时）；fixture 文件齐全
 *   2. 新版 full 直接读 v1.0.2 数据：状态计数一致、mem_recall / mem_glance / mem_read / mem_chain /
 *      mem_card / mem_search / mem_timeline / mem_export 可查；raw/ 与 facts.jsonl 字节哈希不变
 *   3. 新版 core 同上（core 14 工具范围内），字节哈希不变
 *   4. 降级：新版普通使用（原话/事实/日记/里程碑/情绪/经验）后，旧版 v1.0.2 读同一目录，
 *      旧 raw/facts 照常可读、新写内容也能读，不因新增文件（facts-usage.json 等）报错
 *   5. 新版读旧数据不产生隐式迁移：不生成迁移标记、facts.jsonl 行数/顺序不变
 */
import { apply } from '../index.js'
import {
  mkdtempSync, cpSync, readFileSync, readdirSync, existsSync, rmSync, statSync, mkdirSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)
const FIX = join(HERE, 'fixtures', 'm3-v102')
const V102 = join(HERE, 'fixtures', 'v102-index.js')

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'upgrade-test-'))
let portSeq = 20500

const makeCtx = () => {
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
  const dispose = () => {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    for (const f of handlers.get('dispose') || []) { try { f() } catch { /* ignore */ } }
  }
  return { ctx, tools, handlers, dispose }
}

/** 目录树 SHA-256：{ 相对路径: hex }（只列普通文件）。 */
const hashTree = (root, filter = () => true) => {
  const out = {}
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name)
      if (e.isDirectory()) walk(f)
      else if (e.isFile()) {
        const rel = f.slice(root.length).split(/[\\/]/).join('/')
        if (filter(rel)) out[rel] = createHash('sha256').update(readFileSync(f)).digest('hex')
      }
    }
  }
  walk(root)
  return out
}
const coreDataFilter = (rel) => rel.startsWith('/raw/') || rel === '/facts.jsonl' || rel === '/archive'

// 读 fixture 里的关键值（不硬编码时间戳生成的 id）
const fxFacts = readFileSync(join(FIX, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const fxOld = fxFacts.find((f) => !f.supersedes)
const fxNew = fxFacts.find((f) => f.supersedes)
const fxOther = fxFacts.find((f) => !f.supersedes && f.id !== fxOld.id)
const fxRaw = readFileSync(join(FIX, 'raw', '2026-12-20', 'sess-m3fixture01.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const fxRid = fxOld.ref // sess-m3f#2

// ================================================================== 1. fixture 自检
{
  ok(existsSync(FIX) && existsSync(V102), 'fixture 目录与 v1.0.2 源码固化文件存在')
  const v102src = readFileSync(V102, 'utf8')
  ok(v102src.length > 200000 && /export function apply/.test(v102src), `v102-index.js 是完整插件源码（${v102src.length} 字节）`)
  // fixture 来源是已发布的 v1.0.2 tag（不是 HEAD：HEAD 已是更新版本）；无 tag 时退到 HEAD 比对
  let headSame = null, headRef = ''
  for (const ref of ['v1.0.2', 'HEAD']) {
    try {
      const src = execFileSync('git', ['show', ref + ':index.js'], { cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
      // 比对前统一行尾：git blob 内是 LF，Windows 检出（core.autocrlf=true）的 fixture 是 CRLF；
      // 归一化后比较内容，不被检出配置影响（CI 的 Linux/Windows runner 均适用）。
      const norm = (s) => s.replace(/\r\n/g, '\n')
      headSame = createHash('sha256').update(norm(src)).digest('hex') === createHash('sha256').update(norm(v102src)).digest('hex')
      headRef = ref
      break
    } catch { /* try next */ }
  }
  if (headSame === null) ok(true, '（无 git 环境，跳过 v102-index.js 与已发布 tag 的一致性比对）')
  else ok(headSame, `v102-index.js 与 git ${headRef}:index.js 内容一致（确实是已发布 v1.0.2 源码；比对前统一 LF）`)
  ok(fxFacts.length === 3 && fxOld && fxNew && fxOther, `fixture 事实 3 条：2 有效 + 1 被取代（${fxFacts.map((f) => f.id).join(',')}）`)
  ok(fxRaw.length === 4 && fxRid === 'sess-m3f#2', `fixture 原文 4 条，rid 为旧式 sess-m3f#N（${fxRaw.map((r) => r.rid).join(',')}）`)
  const files = Object.keys(hashTree(FIX)).sort()
  ok(files.some((f) => f.startsWith('/diary/')) && files.some((f) => f.startsWith('/experiences/work/')) &&
    files.some((f) => f.startsWith('/cards/')) && files.includes('/method/rules.json') && files.includes('/backlinks.json') &&
    files.includes('/marks.jsonl') && files.includes('/mood.json') && files.includes('/threads.jsonl') &&
    files.some((f) => f.startsWith('/export/')) && files.some((f) => f.startsWith('/letters/')),
    `fixture 覆盖 原文/事实/日记/经验/方法卡/规律/反链/里程碑/情绪/线索/导出/信件（${files.length} 个文件）`)
}

// 新版读旧数据的公共断言（full 与 core 共用）
const checkRead = async (label, tools, expectEdition) => {
  const T = (n) => tools.get(n)
  const st = await T('mem_status').execute({})
  ok(st.edition === expectEdition, `${label}：mem_status.edition = ${expectEdition}（实际 ${st.edition}）`)
  ok(st.facts === 3 && st.live === 2 && st.superseded === 1, `${label}：事实总数/有效/被取代 = 3/2/1（实际 ${st.facts}/${st.live}/${st.superseded}）`)
  ok(st.rawCount === 6 && st.rawDays === 1, `${label}：原文条数/天数 = 6/1（实际 ${st.rawCount}/${st.rawDays}）`)
  const rc = await T('mem_recall').execute({ query: '评审会', k: 10 })
  const rids = rc.raw.map((r) => r.rid)
  ok(rids.includes('sess-m3f#1') && rids.includes('sess-m3f#2'), `${label}：mem_recall 按旧 rid 搜到旧原话（${rids.join(',')}）`)
  ok(rc.facts.length === 1 && rc.facts[0].id === fxNew.id, `${label}：mem_recall 只返有效新事实 ${fxNew.id}（实际 ${rc.facts.map((f) => f.id).join(',')}）`)
  ok(!rc.facts.some((f) => f.id === fxOld.id), `${label}：被取代的旧事实 ${fxOld.id} 默认不返`)
  const rc2 = await T('mem_recall').execute({ query: '青松 文档', k: 5 })
  ok(rc2.facts.some((f) => f.id === fxOther.id), `${label}：另一条旧有效事实 ${fxOther.id} 可搜到`)
  const rd = await T('mem_read').execute({ ref: fxRid })
  ok(rd.found === true && String(rd.text).includes('评审会') && rd.rid === fxRid, `${label}：mem_read 用旧 rid ${fxRid} 取回原话`)
  const gl = await T('mem_glance').execute({ text: '评审会改到什么时候了', k: 3 })
  ok(Array.isArray(gl.rows) && gl.rows.length >= 1, `${label}：mem_glance 返回 ${gl.rows?.length ?? 0} 行`)
  const ch = await T('mem_chain').execute({ q: fxOld.id })
  ok(ch.text.includes(fxOld.id) && ch.text.includes('原话 ' + fxRid) && ch.text.includes('支撑方法卡') && ch.text.includes('R1'),
    `${label}：mem_chain 按旧事实 id 走通 事实→原话→方法卡→规律`)
  const ch2 = await T('mem_chain').execute({ q: '评审会' })
  ok(ch2.text.includes('命中 2 条'), `${label}：mem_chain 关键词模式命中 2 条旧事实`)
  const se = await T('mem_search').execute({ query: '评审会' })
  ok(se.hits.some((h) => h.source === 'raw') && se.hits.some((h) => h.source === 'facts' && h.id === fxNew.id) &&
    se.hits.some((h) => h.source === 'diary') && se.hits.some((h) => h.source === 'letters'),
  `${label}：mem_search 同时搜到旧原话、旧事实、旧日记与旧信（${se.hits.length} 条）`)
  const tl = await T('mem_timeline').execute({ days: 7 })
  ok(tl.days.length === 1 && tl.days[0].count === 6, `${label}：mem_timeline 旧日期 1 天 6 条（实际 ${tl.days.length} 天 / ${tl.days[0]?.count} 条）`)
  if (T('mem_card')) {
    const card = await T('mem_card').execute({ q: '评审会前要准备什么材料' })
    ok(Array.isArray(card.cards) && card.cards[0].name === '评审会准备卡' && card.cards[0].triggers.includes('评审会'),
      `${label}：mem_card 识别旧方法卡（triggers ${card.cards?.[0]?.triggers?.join('/')}）`)
  }
  if (T('mem_mood')) {
    const mo = await T('mem_mood').execute({})
    ok(typeof mo.bond === 'number' && Object.keys(mo.dims || {}).length === 8, `${label}：旧 mood.json 可读（bond ${mo.bond}）`)
  }
  if (T('mem_days')) {
    const days = await T('mem_days').execute({})
    ok(days.marks === 1 && days.raw >= 6, `${label}：旧 marks.jsonl / 原文计数可读（marks ${days.marks} / raw ${days.raw}）`)
  }
  const exp = await T('mem_export').execute({})
  ok(exp && exp.file && exp.facts === 2 && existsSync(exp.file), `${label}：mem_export 可导出旧数据（事实 ${exp.facts} 条）`)
}

// ================================================================== 2. full 读 v1.0.2 数据
{
  const dir = join(tmpRoot, 'full-v102')
  cpSync(FIX, dir, { recursive: true })
  const before = hashTree(dir, coreDataFilter)
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'full', reflectAuto: false, webPort: portSeq++ })
  await checkRead('full', env.tools, 'full')
  const after = hashTree(dir, coreDataFilter)
  const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k])
  ok(changed.length === 0, `full：只读操作后 raw/ 与 facts.jsonl 字节哈希完全不变（变动：${changed.join(',') || '无'}）`)
  const factLines = readFileSync(join(dir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean)
  ok(factLines.length === 3 && factLines[0].includes(fxOld.id) && factLines[1].includes(fxOther.id) && factLines[2].includes(fxNew.id),
    'full：facts.jsonl 行数/顺序原样（无隐式迁移、无重写）')
  ok(!readdirSync(dir).some((f) => /migrat/i.test(f)), 'full：没有生成迁移标记文件（升级无需迁移）')
  // 只读不写原文：raw 文件行数不变
  const rawTxt = readFileSync(join(dir, 'raw', '2026-12-20', 'sess-m3fixture01.jsonl'), 'utf8')
  ok(rawTxt.split('\n').filter(Boolean).length === 4, 'full：旧原文轨行数仍 4 条')
  env.dispose()
}

// ================================================================== 3. core 读 v1.0.2 数据
{
  const dir = join(tmpRoot, 'core-v102')
  cpSync(FIX, dir, { recursive: true })
  const before = hashTree(dir, coreDataFilter)
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: portSeq++ })
  ok(env.tools.size === 14, `core：只注册 14 个工具（实际 ${env.tools.size}）`)
  await checkRead('core', env.tools, 'core')
  const after = hashTree(dir, coreDataFilter)
  const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k])
  ok(changed.length === 0, `core：只读操作后 raw/ 与 facts.jsonl 字节哈希完全不变（变动：${changed.join(',') || '无'}）`)
  env.dispose()
}

// ================================================================== 4. 降级：新版用过之后旧版回读
{
  const dir = join(tmpRoot, 'downgrade')
  cpSync(FIX, dir, { recursive: true })

  // 新版普通使用：原话、事实、日记、里程碑、情绪、经验、备份
  const envNew = makeCtx()
  apply(envNew.ctx, { dir, edition: 'full', reflectAuto: false, webPort: portSeq++ })
  const TN = (n) => envNew.tools.get(n)
  const onNew = envNew.handlers.get('session/event')[0]
  onNew({ id: 'sess-new-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '新版说的一句：下周一交周报。' }] } })
  const newNote = await TN('mem_note').execute({ text: '下周一交周报，发给组长', layer: 'L2' })
  const newDiary = await TN('mem_diary').execute({ text: '新版写的一段日记。' })
  const newMark = await TN('mem_mark').execute({ text: '新版钉的里程碑' })
  const newMood = await TN('mem_mood').execute({ tag: '感谢' })
  const newExp = await TN('mem_exp').execute({ text: '新版经验：周报周五前发', when: '周报', slug: 'weekly' })
  const newBk = await TN('mem_backup').execute({ label: 'downgrade' })
  // fixture 的日记是 2026-12-20（两段）；mem_diary 默认写今天。只有运行当天正好是 2026-12-20 才会是第 3 段
  const dNow = new Date(); const p2 = (n) => String(n).padStart(2, '0')
  const todayKey = `${dNow.getFullYear()}-${p2(dNow.getMonth() + 1)}-${p2(dNow.getDate())}`
  const expectDiaryCount = todayKey === '2026-12-20' ? 3 : 1
  ok(newNote.ok && newDiary.count === expectDiaryCount && newMark.count === 2 && newMood.bond > 45 && newExp.file === 'work/weekly.md' && newBk.file,
    `新版普通使用成功（事实/日记/里程碑/情绪/经验/备份；日记今天 ${todayKey} 第 ${newDiary.count} 段，期望 ${expectDiaryCount}）`)
  envNew.dispose()

  // 旧版 v1.0.2 读同一目录
  const v102 = await import(pathToFileURL(V102).href + '?downgrade=' + Date.now())
  const envOld = makeCtx()
  let threw = null
  try {
    v102.apply(envOld.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++ })
  } catch (e) { threw = e }
  ok(threw === null, `降级：v1.0.2 在新版用过的目录上 apply 不抛错（${threw ? threw.message : '无异常'}）`)
  const TO = (n) => envOld.tools.get(n)
  const st = await TO('mem_status').execute({})
  ok(st.facts === 4 && st.live === 3 && st.superseded === 1, `降级：旧版读到 4 条事实 / 有效 3 / 被取代 1（实际 ${st.facts}/${st.live}/${st.superseded}）`)
  ok(st.rawCount === 7, `降级：旧版读到 7 条原话（旧 6 + 新 1，实际 ${st.rawCount}）`)
  const rcOld = await TO('mem_recall').execute({ query: '评审会', k: 10 })
  ok(rcOld.facts.some((f) => f.id === fxNew.id) && rcOld.raw.some((r) => r.rid === 'sess-m3f#2'), '降级：旧版仍能搜到旧事实与旧原话')
  const rdOld = await TO('mem_read').execute({ ref: fxRid })
  ok(rdOld.found === true && String(rdOld.text).includes('评审会'), '降级：旧版 mem_read 仍能按旧 rid 取回原话')
  const rcNew = await TO('mem_recall').execute({ query: '周报', k: 10 })
  ok(rcNew.facts.some((f) => f.id === newNote.id) && rcNew.raw.some((r) => String(r.text).includes('下周一交周报')),
    '降级：旧版也能读到新版写入的事实与原话（新 rid 格式可读）')
  const rdNew = await TO('mem_read').execute({ ref: rcNew.raw[0].rid })
  ok(rdNew.found === true && String(rdNew.text).includes('周报'), '降级：旧版 mem_read 能读新版写的新式 rid')
  const chOld = await TO('mem_chain').execute({ q: fxOld.id })
  ok(chOld.text.includes('支撑方法卡') && chOld.text.includes('R1'), '降级：旧版 mem_chain 仍走通旧反链/方法卡/规律')
  const cardOld = await TO('mem_card').execute({ q: '评审会前要准备什么材料' })
  ok(Array.isArray(cardOld.cards) && cardOld.cards[0].name === '评审会准备卡', '降级：旧版 mem_card 仍识别旧方法卡')
  // 旧版在新版用过的目录上再写一笔，不报错
  const oldNote = await TO('mem_note').execute({ text: '旧版回退后又记了一条：评审材料放共享盘', layer: 'L2' })
  ok(oldNote.ok === true, `降级：旧版在混合目录上仍可继续落笔（${oldNote.id}）`)
  const oldRaw = await TO('mem_status').execute({})
  ok(oldRaw.facts === 5 && oldRaw.live === 4, `降级：旧版写入后事实 5 / 有效 4（实际 ${oldRaw.facts}/${oldRaw.live}）`)
  envOld.dispose()
}

// ================================================================== 5. 新版再读回「旧版写过的混合目录」
{
  const dir = join(tmpRoot, 'downgrade')
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'full', reflectAuto: false, webPort: portSeq++ })
  const st = await env.tools.get('mem_status').execute({})
  ok(st.facts === 5 && st.live === 4, `升级回来：新版读到混合目录 5 条事实 / 有效 4（实际 ${st.facts}/${st.live}）`)
  const rc = await env.tools.get('mem_recall').execute({ query: '共享盘', k: 5 })
  ok(rc.facts.length >= 1, '升级回来：旧版回退期间写的事实新版可搜到')
  env.dispose()
}

try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
