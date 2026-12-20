/**
 * 规模测试（M4）：万级合成语料下的正确性、确定性与导出完整性。
 * 全部用 mkdtemp 临时目录 + 合成语料；不联网、不下载模型、不碰真实 ~/.dsh/memory-tracks。
 *
 * 默认规模 = 派单口径（10,500 条原话 / 3,200 条事实 / 35 天），本机约 3–5 秒。
 * 可用环境变量 M4_SCALE_RECORDS / M4_SCALE_FACTS 调小（例如 CI 上跑 smoke）。
 *
 * 覆盖：
 *   1. gen-corpus 确定性：同 seed 两次生成逐字节一致；不同 seed 不同
 *   2. gen-corpus 路径守卫：非空目录、仓库目录、home 拒绝写入
 *   3. 万级语料下 mem_status 计数准确（rawCount/facts/live/superseded）
 *   4. mem_recall / mem_glance / mem_search / mem_read 在万级下返回正确结果、不返隔离记录
 *   5. mem_export 全量不截断（所有有效非私密事实都在导出文件里）
 *   6. 索引在万级下可用：首次构建后记录数 = 原话数；第二个实例缓存命中
 */
import { generateCorpus, assertSafeOutDir } from '../bench/gen-corpus.mjs'
import { apply } from '../index.js'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, statSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const RECORDS = Math.max(200, Number(process.env.M4_SCALE_RECORDS) || 10500)
const FACTS = Math.max(100, Number(process.env.M4_SCALE_FACTS) || 3200)
const DAYS = 35
const SEED = 20261220

const tmpRoot = mkdtempSync(join(tmpdir(), 'scale-test-'))
let portSeq = 27100
const nextPort = () => portSeq++

const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const treeHash = (root) => {
  const out = []
  const walk = (d, rel = '') => {
    let es = []
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(p, r)
      else out.push(`${r}:${sha(readFileSync(p))}`)
    }
  }
  walk(root)
  return sha(out.join('\n'))
}
const touchTree = (root) => {
  const walk = (d) => {
    let es = []
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { try { readFileSync(p); statSync(p) } catch { /* ignore */ } }
    }
  }
  walk(root)
}
const makeEnv = (dir) => {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(e, f) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f) },
    effect() {},
    tools: { register(d) { tools.set(d.name, d) } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: nextPort() })
  const dispose = () => { for (const f of handlers.get('dispose') || []) { try { f() } catch { /* ignore */ } } }
  return { tools, dispose, T: (n) => tools.get(n) }
}

try {
  // ============================================================
  // 1. 路径守卫
  // ============================================================
  {
    const nonEmpty = join(tmpRoot, 'nonempty')
    mkdirSync(nonEmpty, { recursive: true })
    writeFileSync(join(nonEmpty, 'x.txt'), 'x', 'utf8')
    const r1 = assertSafeOutDir(nonEmpty)
    ok(r1.ok === false && /非空/.test(r1.reason), '路径守卫：拒绝非空目录')
    const r2 = assertSafeOutDir(REPO)
    ok(r2.ok === false && /仓库/.test(r2.reason), '路径守卫：拒绝当前仓库')
    const r3 = assertSafeOutDir(homedir())
    ok(r3.ok === false, '路径守卫：拒绝 home 目录')
    const r4 = assertSafeOutDir(join(homedir(), '.dsh', 'memory-tracks'))
    ok(r4.ok === false, '路径守卫：拒绝真实记忆数据目录')
    let threw = false
    try { generateCorpus(nonEmpty, { records: 200, facts: 100 }) } catch { threw = true }
    ok(threw && readFileSync(join(nonEmpty, 'x.txt'), 'utf8') === 'x', '路径守卫：generateCorpus 对非空目录抛错且不覆盖原文件')
  }

  // ============================================================
  // 2. 确定性：同 seed 逐字节一致，不同 seed 不同
  // ============================================================
  const dirA = join(tmpRoot, 'corpus-a')
  const dirB = join(tmpRoot, 'corpus-b')
  const dirC = join(tmpRoot, 'corpus-c')
  const summary = generateCorpus(dirA, { records: RECORDS, facts: FACTS, days: DAYS, seed: SEED })
  generateCorpus(dirB, { records: RECORDS, facts: FACTS, days: DAYS, seed: SEED })
  generateCorpus(dirC, { records: RECORDS, facts: FACTS, days: DAYS, seed: SEED + 1 })
  ok(summary.records === RECORDS && summary.facts === FACTS, `语料规模：${summary.records} 原话 / ${summary.facts} 事实 / ${summary.rawDays} 天`)
  ok(treeHash(dirA) === treeHash(dirB), '确定性：同 seed 两次生成逐字节一致')
  ok(treeHash(dirA) !== treeHash(dirC), '确定性：不同 seed 生成内容不同')
  ok(summary.factsLive > 0 && summary.factsSuperseded > 0 && summary.factsAuditNo > 0 && summary.factsExpired > 0, `事实分层齐全（有效 ${summary.factsLive} / 被取代 ${summary.factsSuperseded} / audit:no ${summary.factsAuditNo} / expired ${summary.factsExpired}）`)
  ok(summary.diaries > 0 && summary.cards > 0 && summary.rules > 0, `核心相关记录齐全（日记 ${summary.diaries} / 卡片 ${summary.cards} / 规律 ${summary.rules}）`)

  // ============================================================
  // 3. 万级查询正确性
  // ============================================================
  const dataDir = join(tmpRoot, 'data')
  // 直接把 dirA 复制成 dataDir（cpSync 不引入额外依赖）
  const { cpSync } = await import('node:fs')
  cpSync(dirA, dataDir, { recursive: true })
  touchTree(dataDir)
  const env = makeEnv(dataDir)
  const t0 = performance.now()
  const st = await env.T('mem_status').execute({})
  const tStatus = performance.now() - t0
  ok(st.rawCount === RECORDS, `万级：mem_status rawCount=${st.rawCount}（期望 ${RECORDS}，${tStatus.toFixed(0)}ms）`)
  ok(st.facts === FACTS && st.live === summary.factsLive && st.superseded === summary.factsSuperseded + summary.factsAuditNo + summary.factsExpired, `万级：事实计数 总 ${st.facts} / 有效 ${st.live} / 被取代+失效 ${st.superseded}（${summary.factsSuperseded}+${summary.factsAuditNo}+${summary.factsExpired}）`)
  ok(st.index && (st.index.mode === 'inventory' || st.index.mode === 'ready') && st.index.lines === RECORDS, `万级：mem_status 索引清单行数准确（mode=${st.index && st.index.mode}, lines=${st.index && st.index.lines}）`)

  // 取一条真实原话（非 isolated、用户说的、含「校园网」）做召回目标
  const rawAll = []
  for (const d of readdirSync(join(dataDir, 'raw'))) {
    for (const f of readdirSync(join(dataDir, 'raw', d))) {
      for (const line of readFileSync(join(dataDir, 'raw', d, f), 'utf8').split('\n')) {
        if (!line) continue
        try { rawAll.push(JSON.parse(line)) } catch { /* ignore */ }
      }
    }
  }
  const target = rawAll.find((r) => r.who === '用户' && r.ns !== 'isolated' && String(r.text).includes('校园网'))
  ok(!!target && rawAll.length === RECORDS, `万级：读回 ${rawAll.length} 条原话，找到含「校园网」的用户原话`)
  const isolated = rawAll.find((r) => r.ns === 'isolated')
  ok(!!isolated, '万级：语料含隔离记录（用于验证默认不返回）')

  const rec = await env.T('mem_recall').execute({ query: '校园网 配置项', k: 5 })
  ok((rec.raw || []).length > 0 && (rec.facts || []).length > 0, `万级：mem_recall 有结果（facts ${(rec.facts || []).length} / raw ${(rec.raw || []).length}）`)
  ok((rec.raw || []).every((r) => typeof r.text === 'string' && r.text.length > 0), '万级：mem_recall 每条结果都有文本')
  ok(!(rec.raw || []).some((r) => isolated && r.rid === isolated.rid), '万级：mem_recall 默认不返回隔离记录')
  // 召回结果里的 rid 能按 rid 取回
  const recRid = (rec.raw || [])[0] && rec.raw[0].rid
  const rd = await env.T('mem_read').execute({ ref: recRid })
  ok(rd.found === true && typeof rd.text === 'string' && rd.text.length > 0, `万级：mem_read 按召回 rid 取回（${recRid}）`)
  // 按 uid 也能取回（索引 findByRef 两条路径）
  const rdUid = await env.T('mem_read').execute({ ref: target.uid })
  ok(rdUid.found === true && rdUid.rid === target.rid, `万级：mem_read 按 uid 取回同一条（${target.uid} → ${target.rid}）`)

  const gl = await env.T('mem_glance').execute({ text: '校园网的配置项检查了一下，先把原因弄清楚再动手', k: 3 })
  ok(Array.isArray(gl.rows) && gl.rows.length <= 3 && gl.rows.length > 0, `万级：mem_glance 有结果且不超 k（${gl.rows.length} 行）`)

  const sr = await env.T('mem_search').execute({ query: '备份恢复', k: 5 })
  ok((sr.hits || []).length > 0 && (sr.hits || []).some((h) => h.source === 'raw'), `万级：mem_search 命中（${(sr.hits || []).length} 条）`)
  ok((sr.hits || []).filter((h) => h.source === 'raw').length <= 5, '万级：mem_search raw 命中不超过 k')

  const st2 = await env.T('mem_status').execute({})
  ok(st2.index && st2.index.mode === 'ready' && st2.index.records === RECORDS, `万级：用后索引就绪（mode=${st2.index && st2.index.mode}, records=${st2.index && st2.index.records}）`)
  ok(st2.rawCount === RECORDS, '万级：索引就绪后 rawCount 仍准确')

  // ============================================================
  // 4. mem_export 全量不截断
  // ============================================================
  const ex = await env.T('mem_export').execute({})
  const factsAll = readFileSync(join(dataDir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const dead = new Set()
  for (const f of factsAll) { if (f.supersedes) dead.add(f.supersedes); if (f.audit === 'no') dead.add(f.id); if (f.expired) dead.add(f.id) }
  const expectLivePublic = factsAll.filter((f) => !dead.has(f.id) && f.ns !== 'private')
  ok(ex.facts === expectLivePublic.length, `导出：有效非私密事实 ${ex.facts} 条 = 期望 ${expectLivePublic.length}（全量不截断）`)
  const exTxt = readFileSync(ex.file, 'utf8')
  ok(ex.bytes === Buffer.byteLength(exTxt) && ex.bytes > 0, `导出：文件大小一致（${ex.bytes} bytes）`)
  const factIdsInFile = (exTxt.match(/^- `fm4[0-9a-f]+`/gm) || []).length
  ok(factIdsInFile === expectLivePublic.length, `导出：文件内事实条目 ${factIdsInFile} 条与返回值一致`)
  // 抽最后一条有效事实，确认它在导出文件里（防“只导前面一段”）
  const lastFact = expectLivePublic[expectLivePublic.length - 1]
  ok(exTxt.includes(lastFact.text) && exTxt.includes('`' + lastFact.id + '`'), `导出：最后一条有效事实也在文件里（${lastFact.id}）`)
  ok(ex.diaryDays === Math.min(30, summary.diaries), `导出：日记带最近 ${ex.diaryDays} 天（语料共 ${summary.diaries} 天）`)

  // 索引缓存落在 index/ 下，且不污染 raw/facts
  ok(existsSync(join(dataDir, 'index', 'raw-index-v1.jsonl')), '万级：索引缓存落在 index/raw-index-v1.jsonl')
  env.dispose()

  // ============================================================
  // 5. 第二个实例：缓存命中、结果一致
  // ============================================================
  const env2 = makeEnv(dataDir)
  const st3 = await env2.T('mem_status').execute({})
  const rec2 = await env2.T('mem_recall').execute({ query: '校园网 配置项', k: 5 })
  ok(st3.rawCount === RECORDS && st3.index && st3.index.cache === 'hit', `万级：新实例索引缓存命中（cache=${st3.index && st3.index.cache}）`)
  ok(JSON.stringify(rec2.raw) === JSON.stringify(rec.raw), '万级：缓存命中后 raw 召回结果与首次完全一致')
  ok(JSON.stringify((rec2.facts || []).map((f) => f.id).sort()) === JSON.stringify((rec.facts || []).map((f) => f.id).sort()), '万级：缓存命中后 facts 召回 id 集合与首次一致（顺序可因使用计数不同）')
  env2.dispose()
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
