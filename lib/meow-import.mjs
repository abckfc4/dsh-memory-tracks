/**
 * meow-import.mjs — meow-memory → dsh-memory-tracks 事实轨的单向只读导入器（CLI + 库）。
 *
 * 硬约束：
 *   - 绝不写 meow 活库（memory.db / -wal / -shm）。读之前先把库（及已有旁路文件）复制到临时目录，
 *     在临时副本上以 readOnly 打开；复制前后对比 size+mtime，期间被写则重试。
 *   - 默认 dry-run：只算计划与统计，不碰目标 facts.jsonl。`--apply` 才追加。
 *   - 不调模型、不联网、零新增依赖（node:sqlite 是 Node 内置）。
 *   - 幂等：按 `src = "meow:<表>:<来源ID>"` 去重；重复运行新增 0 条。
 *   - archived / stale / 被 refuted 的行不导入、不复活；只在报告里计数与列 ID。
 *   - 可回滚：`--apply` 前把目标 facts.jsonl 整份备份到 `<target>/backup/meow-import-<stamp>/`，
 *     写 manifest（追加前字节数、追加内容 sha256、追加行数）；`rollback <manifest>` 校验尾部后还原。
 *   - 隐私：报告/终端输出不含正文原文，只给数量、来源 ID、哈希与脱敏样例。
 *
 * 分层映射（自有分层 L1 决定 / L2 事实 / L3 教训 / L4 原则 / L5 偏好）：
 *   fact    → L2   lesson → L3   rules → L4   soul → L5   user → L5
 *   project → L2   topic  → L2
 *
 * CLI：
 *   node lib/meow-import.mjs plan   --meow <memory.db> --target <dataDir> [--json]
 *   node lib/meow-import.mjs apply  --meow <memory.db> --target <dataDir> [--near-dup=flag|skip] [--json]
 *   node lib/meow-import.mjs verify --meow <memory.db> --target <dataDir> [--json]
 *   node lib/meow-import.mjs rollback <manifest.json> [--force]
 */
import {
  existsSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync, renameSync,
  copyFileSync, mkdtempSync, openSync, closeSync, appendFileSync, readSync, unlinkSync,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

export const SOURCE_PREFIX = 'meow'
export const TABLES = ['fact', 'lesson', 'project', 'rules', 'soul', 'topic', 'user']

/** 表 → 自有分层 / kind。 */
export const TABLE_MAP = {
  fact: { layer: 'L2', kind: 'fact' },
  lesson: { layer: 'L3', kind: 'lesson' },
  rules: { layer: 'L4', kind: 'rule' },
  soul: { layer: 'L5', kind: 'soul' },
  user: { layer: 'L5', kind: 'user' },
  project: { layer: 'L2', kind: 'project' },
  topic: { layer: 'L2', kind: 'topic' },
}

const SIDECAR_SUFFIXES = ['-wal', '-shm']
/**
 * 近重复阈值（dice）：与自有库已有事实「像不像」。
 *   0.92 以上按近重复处理（默认只标记，不阻断；--near-dup=skip 时跳过）；
 *   0.6 以上只记入 conflicts（near-own，仅供参考），不阻断。
 */
export const NEAR_DUP_THRESHOLD = 0.92
export const NEAR_FLAG_THRESHOLD = 0.6

export const srcOf = (table, id) => `${SOURCE_PREFIX}:${table}:${id}`

/** 稳定 id：fm + sha256(src) 前 12 位十六进制；撞现有 id 时调用方顺延。 */
export function idOf(src) {
  return 'fm' + createHash('sha256').update(String(src)).digest('hex').slice(0, 12)
}

// ------------------------------------------------------------------ 文本归一 / 相似度（与 index.js 同口径）

export function normText(s) {
  return String(s || '').toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim()
}

export function grams(s) {
  const t = String(s || '').toLowerCase().replace(/[\s\p{P}]+/gu, ' ')
  const out = new Set()
  for (const w of t.split(' ')) {
    if (!w) continue
    if (/^[a-z0-9_]+$/.test(w)) { if (w.length > 1) out.add(w) } else {
      const c = [...w]
      for (let i = 0; i < c.length; i++) { out.add(c[i]); if (i + 1 < c.length) out.add(c[i] + c[i + 1]) }
    }
  }
  return out
}

export function dice(a, b) {
  if (!a || !b || !a.size || !b.size) return 0
  let hit = 0
  for (const x of a) if (b.has(x)) hit++
  return (2 * hit) / (a.size + b.size)
}

/** 脱敏样例：只留前 4 个字符，其余遮掉；附长度。 */
export function redact(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  const chars = [...t]
  const head = chars.slice(0, 4).join('')
  return `${head}${chars.length > 4 ? '＊＊＊＊' : ''}（${chars.length} 字）`
}

export function sha256(s) {
  return createHash('sha256').update(String(s)).digest('hex')
}

// ------------------------------------------------------------------ 只读快照

async function sqlite() {
  const mod = await import('node:sqlite')
  return { DatabaseSync: mod.DatabaseSync }
}

export function existingSidecars(dbPath) {
  const out = []
  for (const suffix of SIDECAR_SUFFIXES) {
    const p = `${dbPath}${suffix}`
    try { if (existsSync(p)) out.push({ suffix, path: p }) } catch { /* ignore */ }
  }
  return out
}

function fileStamp(p) {
  try { const st = statSync(p); return `${st.size}:${st.mtimeMs}` } catch { return 'missing' }
}

/** 源库指纹（主库 + 已有旁路）：用于证明只读未改动源库。 */
export function meowFingerprint(dbPath) {
  const h = (p) => { try { return sha256(readFileSync(p)) } catch { return 'missing' } }
  return {
    path: resolve(dbPath),
    sha256: h(dbPath),
    stamp: fileStamp(dbPath),
    sidecars: existingSidecars(dbPath).map((s) => ({ suffix: s.suffix, sha256: h(s.path), stamp: fileStamp(s.path) })),
  }
}

export function sameFingerprint(a, b) {
  if (!a || !b) return false
  if (a.sha256 !== b.sha256 || a.stamp !== b.stamp) return false
  const sa = a.sidecars || [], sb = b.sidecars || []
  if (sa.length !== sb.length) return false
  for (let i = 0; i < sa.length; i++) {
    if (sa[i].suffix !== sb[i].suffix || sa[i].sha256 !== sb[i].sha256 || sa[i].stamp !== sb[i].stamp) return false
  }
  return true
}

/** 把 meow 库复制到临时目录再只读打开；不在源库目录创建/触碰任何 sidecar。 */
export async function snapshotMeowDb(dbPath, opts = {}) {
  if (!existsSync(dbPath)) throw new Error(`meow 库不存在：${dbPath}`)
  const tmpRoot = opts.tmpRoot || tmpdir()
  const dir = mkdtempSync(join(tmpRoot, 'meow-snap-'))
  const dest = join(dir, 'memory.snapshot.db')
  try {
    const sidecars = existingSidecars(dbPath)
    const watched = [dbPath, ...sidecars.map((s) => s.path)]
    let copied = false
    for (let attempt = 0; attempt < 3 && !copied; attempt++) {
      for (const suf of SIDECAR_SUFFIXES) { try { rmSync(dest + suf, { force: true }) } catch { /* ignore */ } }
      const before = watched.map(fileStamp)
      copyFileSync(dbPath, dest)
      for (const s of sidecars) copyFileSync(s.path, dest + s.suffix)
      const after = watched.map(fileStamp)
      copied = before.every((v, i) => v === after[i])
    }
    const { DatabaseSync } = await sqlite()
    const db = new DatabaseSync(dest, { readOnly: true })
    try { db.prepare('SELECT 1').get() } finally { try { db.close() } catch { /* ignore */ } }
  } catch (e) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
  return { dir, path: dest, cleanup() { try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } } }
}

// ------------------------------------------------------------------ 读取 meow 行

function parseKeywords(v) {
  if (Array.isArray(v)) return v.map(String)
  try {
    const a = JSON.parse(String(v || '[]'))
    return Array.isArray(a) ? a.map(String) : []
  } catch { return [] }
}

function tableColumns(db, table) {
  try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => String(c.name))) } catch { return new Set() }
}

/** 读出全部 meow 行（只读临时副本）。列不齐时按存在的列取。 */
export async function readMeowRows(dbPath, opts = {}) {
  const snap = await snapshotMeowDb(dbPath, opts)
  const { DatabaseSync } = await sqlite()
  let db = null
  try {
    db = new DatabaseSync(snap.path, { readOnly: true })
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)))
    const rows = []
    const warnings = []
    for (const table of TABLES) {
      if (!tables.has(table)) { warnings.push(`缺表：${table}`); continue }
      const cols = tableColumns(db, table)
      const pick = ['id', 'title', 'content', 'importance', 'keywords', 'status', 'source_session', 'hit_count',
        'created_at', 'updated_at', 'last_accessed_at', 'editHistory_infoFrom', 'project', 'subcategory', 'goal',
        'last_verified_at', 'refuted_by', 'corrected'].filter((c) => cols.has(c))
      const sql = `SELECT ${pick.map((c) => `"${c}"`).join(', ')} FROM "${table}"`
      for (const r of db.prepare(sql).all()) {
        rows.push({
          table,
          id: String(r.id ?? ''),
          title: r.title == null ? '' : String(r.title),
          content: r.content == null ? '' : String(r.content),
          importance: r.importance == null ? null : Number(r.importance),
          keywords: parseKeywords(r.keywords),
          status: String(r.status ?? ''),
          source_session: r.source_session == null ? '' : String(r.source_session),
          hit_count: r.hit_count == null ? 0 : Number(r.hit_count),
          created_at: r.created_at == null ? null : Number(r.created_at),
          updated_at: r.updated_at == null ? null : Number(r.updated_at),
          last_accessed_at: r.last_accessed_at == null ? null : Number(r.last_accessed_at),
          infoFrom: r.editHistory_infoFrom == null ? '' : String(r.editHistory_infoFrom),
          project: r.project == null ? '' : String(r.project),
          subcategory: r.subcategory == null ? '' : String(r.subcategory),
          goal: r.goal == null ? '' : String(r.goal),
          last_verified_at: r.last_verified_at == null ? null : Number(r.last_verified_at),
          refuted_by: r.refuted_by == null ? '' : String(r.refuted_by),
          corrected: r.corrected == null ? 0 : Number(r.corrected),
        })
      }
    }
    return { rows, warnings }
  } finally {
    try { db?.close() } catch { /* ignore */ }
    try { snap.cleanup() } catch { /* ignore */ }
  }
}

// ------------------------------------------------------------------ 自有事实轨读取

export function readOwnFacts(targetDir) {
  const file = join(targetDir, 'facts.jsonl')
  const facts = []
  const bad = []
  if (existsSync(file)) {
    for (const l of readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!l.trim()) continue
      try { facts.push(JSON.parse(l)) } catch { bad.push(l) }
    }
  }
  return { file, facts, bad }
}

// ------------------------------------------------------------------ 计划

/**
 * 计算导入计划（纯内存，不写任何文件）。
 * @param {object[]} meowRows  readMeowRows().rows
 * @param {object[]} ownFacts  目标 facts.jsonl 现有行
 * @param {{nearDupPolicy?: 'flag'|'skip'}} [opts]
 */
export function buildPlan(meowRows, ownFacts, opts = {}) {
  const nearDupPolicy = opts.nearDupPolicy === 'skip' ? 'skip' : 'flag'
  const usedIds = new Set(ownFacts.map((f) => String(f.id || '')))
  const seenSrc = new Set(ownFacts.map((f) => String(f.src || '')).filter((s) => s.startsWith(`${SOURCE_PREFIX}:`)))
  const ownByNorm = new Map()
  const ownList = []
  for (const f of ownFacts) {
    const n = normText(f.text)
    if (!n) continue
    if (!ownByNorm.has(n)) ownByNorm.set(n, [])
    ownByNorm.get(n).push(f)
    ownList.push({ id: String(f.id || ''), norm: n, g: grams(f.text) })
  }
  // 倒排索引：只对候选对算 dice，与全量 O(n²) 等价且更快
  const inv = new Map()
  for (let i = 0; i < ownList.length; i++) {
    for (const g of ownList[i].g) {
      let a = inv.get(g)
      if (!a) { a = []; inv.set(g, a) }
      a.push(i)
    }
  }
  const bestOwn = (text) => {
    const g = grams(text)
    const cand = new Map()
    for (const x of g) {
      const a = inv.get(x)
      if (!a) continue
      for (const i of a) cand.set(i, (cand.get(i) || 0) + 1)
    }
    let best = null
    for (const [i, inter] of cand) {
      const d = (2 * inter) / (g.size + ownList[i].g.size)
      if (!best || d > best.dice) best = { id: ownList[i].id, dice: d }
    }
    return best
  }

  const stats = {
    meowTotal: meowRows.length,
    byTable: {},
    skipped: { status: 0, empty: 0, alreadyImported: 0, duplicateExact: 0, duplicateInternal: 0, duplicateNear: 0 },
    toImport: 0,
  }
  for (const t of TABLES) stats.byTable[t] = { total: 0, active: 0, archived: 0, stale: 0, other: 0, import: 0, skip: {} }
  const records = []
  const conflicts = []
  const skippedRows = []
  const seenNorm = new Map() // norm -> { table, id }

  // 按表、按创建时间升序处理，保证结果确定
  const ordered = [...meowRows].sort((a, b) =>
    TABLES.indexOf(a.table) - TABLES.indexOf(b.table) ||
    (Number(a.created_at) || 0) - (Number(b.created_at) || 0) ||
    String(a.id).localeCompare(String(b.id)))

  for (const r of ordered) {
    const st = stats.byTable[r.table] || (stats.byTable[r.table] = { total: 0, active: 0, archived: 0, stale: 0, other: 0, import: 0, skip: {} })
    st.total++
    if (r.status === 'active') st.active++
    else if (r.status === 'archived') st.archived++
    else if (r.status === 'stale') st.stale++
    else st.other++
    const bump = (bucket) => { stats.skipped[bucket] = (stats.skipped[bucket] || 0) + 1; st.skip[bucket] = (st.skip[bucket] || 0) + 1 }
    const src = srcOf(r.table, r.id)

    // 1) 非 active：archived / stale / 其他 → 不复活，不导入
    if (r.status !== 'active') {
      bump('status')
      skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: 'status:' + r.status, refutedBy: r.refuted_by || '' })
      continue
    }
    // 2) 空正文
    const text = String(r.content || '').trim()
    if (!text) { bump('empty'); skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: 'empty' }); continue }
    // 3) 已导入（按来源表+来源 ID）
    if (seenSrc.has(src)) { bump('alreadyImported'); skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: 'already-imported' }); continue }
    // 4) 与自有库精确同文（norm 后一致）
    const n = normText(text)
    if (ownByNorm.has(n)) {
      bump('duplicateExact')
      conflicts.push({ kind: 'exact-own', table: r.table, id: r.id, src, ownIds: ownByNorm.get(n).map((f) => f.id), dice: 1 })
      skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: 'duplicate-exact-own' })
      continue
    }
    // 5) 本次运行内部重复（同表或跨表同文）
    if (seenNorm.has(n)) {
      bump('duplicateInternal')
      const first = seenNorm.get(n)
      conflicts.push({ kind: 'exact-internal', table: r.table, id: r.id, src, kept: first.src, dice: 1 })
      skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: `duplicate-internal:${first.src}` })
      continue
    }
    // 6) 与自有库近重复
    const near = bestOwn(text)
    if (near && near.dice >= NEAR_DUP_THRESHOLD) {
      conflicts.push({ kind: 'near-own', table: r.table, id: r.id, src, ownId: near.id, dice: Number(near.dice.toFixed(3)) })
      if (nearDupPolicy === 'skip') {
        bump('duplicateNear')
        skippedRows.push({ table: r.table, id: r.id, src, status: r.status, reason: `near-own:${near.id}:${near.dice.toFixed(3)}` })
        continue
      }
    } else if (near && near.dice >= NEAR_FLAG_THRESHOLD) {
      conflicts.push({ kind: 'similar-own', table: r.table, id: r.id, src, ownId: near.id, dice: Number(near.dice.toFixed(3)) })
    }

    // 生成自有记录（只含自有 schema 认识的字段 + meow 元数据）
    let id = idOf(src)
    if (usedIds.has(id)) {
      let i = 1
      while (usedIds.has(`${id}x${i}`)) i++
      id = `${id}x${i}`
    }
    usedIds.add(id)
    seenSrc.add(src)
    seenNorm.set(n, { table: r.table, id: r.id, src })
    const map = TABLE_MAP[r.table] || { layer: 'L2', kind: r.table }
    const rec = {
      id,
      at: Number(r.created_at) || Date.now(),
      layer: map.layer,
      text,
      src,
      kind: map.kind,
      imp: r.importance == null ? undefined : r.importance,
      meow: {
        table: r.table,
        id: r.id,
        status: r.status,
        importance: r.importance,
        project: r.project || undefined,
        subcategory: r.subcategory || undefined,
        goal: r.goal || undefined,
        keywords: r.keywords.length ? r.keywords : undefined,
        sourceSession: r.source_session || undefined,
        infoFrom: r.infoFrom || undefined,
        hitCount: r.hit_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        lastAccessedAt: r.last_accessed_at,
        lastVerifiedAt: r.last_verified_at,
        corrected: r.table === 'lesson' ? r.corrected : undefined,
      },
    }
    for (const k of Object.keys(rec.meow)) if (rec.meow[k] === undefined) delete rec.meow[k]
    if (rec.imp === undefined) delete rec.imp
    records.push(rec)
    st.import++
    stats.toImport++
  }
  return { records, conflicts, skippedRows, stats }
}

/** 盘点：不依赖自有库，只统计 meow 各表状态与 refuted。 */
export function inventory(meowRows) {
  const out = {}
  for (const t of TABLES) out[t] = { total: 0, byStatus: {}, refuted: 0, corrected: 0 }
  for (const r of meowRows) {
    const o = out[r.table] || (out[r.table] = { total: 0, byStatus: {}, refuted: 0, corrected: 0 })
    o.total++
    o.byStatus[r.status || '(空)'] = (o.byStatus[r.status || '(空)'] || 0) + 1
    if (r.refuted_by) o.refuted++
    if (r.table === 'lesson' && r.corrected === 1) o.corrected++
  }
  return out
}

// ------------------------------------------------------------------ 目标文件锁 / 备份 / 回滚

const RETRYABLE = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY'])
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* ignore */ } }

function withLock(dir, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  mkdirSync(dir, { recursive: true })
  const lock = join(dir, '.memory-tracks.lock')
  const t0 = Date.now()
  let fd = null
  for (;;) {
    try {
      fd = openSync(lock, 'wx')
      try { writeFileSync(fd, `${process.pid} ${new Date().toISOString()}\n`) } catch { /* ignore */ }
      break
    } catch (e) {
      if (!e || !RETRYABLE.has(e.code)) throw e
      let stale = false
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) stale = true } catch { /* 刚释放 */ }
      if (stale) { try { rmSync(lock, { force: true }) } catch { /* ignore */ } ; continue }
      if (Date.now() - t0 > timeoutMs) { const err = new Error('写锁等待超时（另一个进程正在写同一数据目录）'); err.code = 'ELOCKTIMEOUT'; throw err }
      sleepSync(4 + Math.floor(Math.random() * 10))
    }
  }
  try { return fn() } finally {
    try { closeSync(fd) } catch { /* ignore */ }
    for (let i = 0; i < 20; i++) { try { rmSync(lock, { force: true }); break } catch (e) { if (!RETRYABLE.has(e && e.code)) break; sleepSync(2) } }
  }
}

function endsWithNewline(file) {
  try {
    const st = statSync(file)
    if (st.size === 0) return true
    const fd = openSync(file, 'r')
    try {
      const b = Buffer.alloc(1)
      const n = readSync(fd, b, 0, 1, st.size - 1)
      return n === 1 && b[0] === 0x0a
    } finally { try { closeSync(fd) } catch { /* ignore */ } }
  } catch { return true }
}

function atomicWrite(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

const stampOf = () => {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

// ------------------------------------------------------------------ 执行

/**
 * 运行导入（默认 dry-run）。
 * @param {{meowDb:string, targetDir:string, apply?:boolean, nearDupPolicy?:'flag'|'skip', samples?:number}} o
 */
export async function runImport(o) {
  const meowDb = resolve(String(o.meowDb || ''))
  const targetDir = resolve(String(o.targetDir || ''))
  if (!meowDb || !existsSync(meowDb)) throw new Error(`meow 库不存在：${meowDb}`)
  if (!targetDir) throw new Error('缺少 targetDir')
  const apply = o.apply === true
  const before = meowFingerprint(meowDb)
  const { rows, warnings } = await readMeowRows(meowDb)
  const own = readOwnFacts(targetDir)
  const plan = buildPlan(rows, own.facts, { nearDupPolicy: o.nearDupPolicy })
  const inv = inventory(rows)
  const nSamples = Math.max(0, Math.min(20, Number(o.samples) || 5))
  const samples = plan.records.slice(0, nSamples).map((r) => ({
    id: r.id, src: r.src, layer: r.layer, kind: r.kind, imp: r.imp ?? null,
    at: r.at, preview: redact(r.text), sha256: sha256(r.text).slice(0, 12),
  }))
  const conflictSamples = plan.conflicts.slice(0, Math.max(nSamples, 8)).map((c) => ({ ...c }))

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    meowDb, targetDir,
    targetFactsFile: own.file,
    targetFactsBefore: own.facts.length,
    targetCorruptLines: own.bad.length,
    meowFingerprintBefore: before,
    inventory: inv,
    stats: plan.stats,
    conflicts: plan.conflicts,
    conflictSamples,
    skipped: plan.skippedRows,
    samples,
    warnings,
    backup: null,
    appended: 0,
    after: null,
    meowUnchanged: null,
  }

  if (apply) {
    const result = withLock(targetDir, () => {
      // 锁内重新读一遍目标，防止与并发写者交错（计划在锁外算，这里校验计数一致）
      const nowOwn = readOwnFacts(targetDir)
      const rePlan = buildPlan(rows, nowOwn.facts, { nearDupPolicy: o.nearDupPolicy })
      const lines = rePlan.records.map((r) => JSON.stringify(r))
      const payload = lines.length ? lines.join('\n') + '\n' : ''
      const stamp = stampOf()
      const bdir = join(targetDir, 'backup', `meow-import-${stamp}`)
      mkdirSync(bdir, { recursive: true })
      const factsFile = join(targetDir, 'facts.jsonl')
      const backupFacts = join(bdir, 'facts.jsonl')
      if (existsSync(factsFile)) copyFileSync(factsFile, backupFacts)
      else writeFileSync(backupFacts, '', 'utf8')
      const beforeBytes = existsSync(factsFile) ? statSync(factsFile).size : 0
      const needNl = !endsWithNewline(factsFile)
      if (payload) {
        if (needNl) appendFileSync(factsFile, '\n', 'utf8')
        appendFileSync(factsFile, payload, 'utf8')
      }
      const afterBytes = existsSync(factsFile) ? statSync(factsFile).size : 0
      const manifest = {
        kind: 'meow-import',
        at: new Date().toISOString(),
        meowDb,
        targetDir,
        factsFile,
        backupFacts,
        beforeLines: nowOwn.facts.length,
        beforeBytes,
        neededNewline: needNl,
        appendedLines: lines.length,
        appendedBytes: Buffer.byteLength(payload, 'utf8'),
        appendedSha256: sha256(payload),
        afterBytes,
        records: rePlan.records.map((r) => ({ id: r.id, src: r.src, layer: r.layer, kind: r.kind, imp: r.imp ?? null, at: r.at })),
        conflicts: rePlan.conflicts,
        stats: rePlan.stats,
      }
      const manifestPath = join(bdir, 'manifest.json')
      atomicWrite(manifestPath, JSON.stringify(manifest, null, 2))
      return { rePlan, manifest, manifestPath }
    })
    report.stats = result.rePlan.stats
    report.conflicts = result.rePlan.conflicts
    report.conflictSamples = report.conflicts.slice(0, Math.max(nSamples, 8))
    report.skipped = result.rePlan.skippedRows
    report.samples = result.rePlan.records.slice(0, nSamples).map((r) => ({
      id: r.id, src: r.src, layer: r.layer, kind: r.kind, imp: r.imp ?? null,
      at: r.at, preview: redact(r.text), sha256: sha256(r.text).slice(0, 12),
    }))
    report.backup = { dir: dirname(result.manifestPath), factsBackup: result.manifest.backupFacts, manifest: result.manifestPath }
    report.appended = result.manifest.appendedLines
    const post = readOwnFacts(targetDir)
    report.after = { facts: post.facts.length, corrupt: post.bad.length }
  }

  const afterFp = meowFingerprint(meowDb)
  report.meowFingerprintAfter = afterFp
  report.meowUnchanged = sameFingerprint(before, afterFp)
  return report
}

/** 复验：目标是否已包含 meow 全部可导入 active 行（幂等：再跑一次新增应为 0）。 */
export async function verifyImport({ meowDb, targetDir, nearDupPolicy }) {
  const before = meowFingerprint(meowDb)
  const { rows } = await readMeowRows(meowDb)
  const own = readOwnFacts(targetDir)
  const plan = buildPlan(rows, own.facts, { nearDupPolicy })
  const srcSet = new Set(own.facts.map((f) => String(f.src || '')))
  const active = rows.filter((r) => r.status === 'active' && String(r.content || '').trim())
  const imported = active.filter((r) => srcSet.has(srcOf(r.table, r.id))).length
  const after = meowFingerprint(meowDb)
  return {
    ok: plan.records.length === 0,
    pending: plan.records.length,
    activeTotal: active.length,
    importedActive: imported,
    conflicts: plan.conflicts.length,
    skippedByStatus: plan.stats.skipped.status,
    targetFacts: own.facts.length,
    meowUnchanged: sameFingerprint(before, after),
  }
}

/** 回滚：校验目标尾部确实是本 manifest 追加的内容后，用备份整份还原。 */
export function rollbackImport(manifestPath, { force = false } = {}) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!manifest || manifest.kind !== 'meow-import') throw new Error('不是 meow-import 的 manifest')
  const factsFile = manifest.factsFile
  if (!existsSync(manifest.backupFacts)) throw new Error(`备份不存在：${manifest.backupFacts}`)
  const cur = existsSync(factsFile) ? readFileSync(factsFile) : Buffer.alloc(0)
  const backup = readFileSync(manifest.backupFacts)
  const added = manifest.appendedBytes + (manifest.neededNewline && manifest.appendedBytes > 0 ? 1 : 0)
  const expectedSize = manifest.beforeBytes + added
  if (!force) {
    if (cur.length !== expectedSize) throw new Error(`目标大小 ${cur.length} 与预期 ${expectedSize} 不一致（之后可能又有写入）；确认后加 --force`)
    const tail = cur.subarray(cur.length - manifest.appendedBytes).toString('utf8')
    if (manifest.appendedBytes > 0 && sha256(tail) !== manifest.appendedSha256) throw new Error('目标尾部与本 manifest 追加内容不一致；确认后加 --force')
  }
  mkdirSync(dirname(factsFile), { recursive: true })
  const tmp = `${factsFile}.rollback-${process.pid}-${Date.now()}`
  writeFileSync(tmp, backup)
  renameSync(tmp, factsFile)
  return { restored: true, factsFile, backupFacts: manifest.backupFacts, restoredBytes: backup.length, removedLines: manifest.appendedLines }
}

// ------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const out = { _: [] }
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k]
    if (a.startsWith('--')) {
      const i = a.indexOf('=')
      if (i > 0) { out[a.slice(2, i)] = a.slice(i + 1); continue }
      const key = a.slice(2)
      const next = argv[k + 1]
      if (next != null && !String(next).startsWith('--')) { out[key] = next; k++ } else out[key] = true
    } else out._.push(a)
  }
  return out
}

function summarize(report) {
  const lines = []
  lines.push(`模式：${report.mode}  |  meow 库：${report.meowDb}`)
  lines.push(`目标：${report.targetFactsFile}（导入前 ${report.targetFactsBefore} 条）`)
  lines.push('— meow 盘点（按表：total / active / archived / stale / refuted）—')
  for (const t of TABLES) {
    const o = report.inventory[t]
    if (!o || !o.total) continue
    const s = o.byStatus
    lines.push(`  ${t.padEnd(8)} ${String(o.total).padStart(4)}  active ${s.active || 0}  archived ${s.archived || 0}  stale ${s.stale || 0}  refuted ${o.refuted}${o.corrected ? `  corrected ${o.corrected}` : ''}`)
  }
  const st = report.stats
  lines.push(`— 计划 —  可导入 ${st.toImport} 条；跳过：非 active ${st.skipped.status} / 空 ${st.skipped.empty} / 已导入 ${st.skipped.alreadyImported} / 自有精确重复 ${st.skipped.duplicateExact} / 内部重复 ${st.skipped.duplicateInternal} / 近重复跳过 ${st.skipped.duplicateNear}`)
  const byKind = {}
  for (const t of TABLES) { const n = (report.stats.byTable[t] || {}).import || 0; if (n) byKind[t] = n }
  lines.push(`  各表导入：${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join('  ') || '（无）'}`)
  lines.push(`  冲突记录 ${report.conflicts.length} 条（exact-own ${report.conflicts.filter((c) => c.kind === 'exact-own').length} / exact-internal ${report.conflicts.filter((c) => c.kind === 'exact-internal').length} / near-own ${report.conflicts.filter((c) => c.kind === 'near-own').length}）`)
  if (report.conflictSamples.length) {
    lines.push('  冲突样例（ID/哈希，不含正文）：')
    for (const c of report.conflictSamples.slice(0, 8)) lines.push(`    · ${c.kind} ${c.src}${c.ownId ? ' ↔ ' + c.ownId : ''}${c.ownIds ? ' ↔ ' + c.ownIds.join(',') : ''}${c.kept ? ' ↔ 保留 ' + c.kept : ''}${c.dice != null ? ' dice=' + c.dice : ''}`)
  }
  if (report.samples.length) {
    lines.push('  导入样例（脱敏）：')
    for (const s of report.samples) lines.push(`    · ${s.src} → ${s.id} [${s.layer}/${s.kind}] imp=${s.imp} at=${s.at} sha=${s.sha256} 「${s.preview}」`)
  }
  if (report.mode === 'apply') {
    lines.push(`— 已写入 —  追加 ${report.appended} 行 → 目标现有 ${report.after.facts} 条（坏行 ${report.after.corrupt}）`)
    lines.push(`  备份：${report.backup.factsBackup}`)
    lines.push(`  清单：${report.backup.manifest}`)
    lines.push(`  回滚：node lib/meow-import.mjs rollback "${report.backup.manifest}"`)
  }
  lines.push(`meow 源库只读校验：${report.meowUnchanged ? '未改动（指纹一致）' : '指纹不一致！'}`)
  if (report.warnings.length) lines.push(`警告：${report.warnings.join('；')}`)
  return lines.join('\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const cmd = args._[0] || 'plan'
  const meowDb = args.meow || args['meow-db'] || ''
  const targetDir = args.target || ''
  try {
    if (cmd === 'plan' || cmd === 'apply') {
      if (!meowDb || !targetDir) throw new Error('用法：node lib/meow-import.mjs plan|apply --meow <memory.db> --target <dataDir>')
      const report = await runImport({ meowDb, targetDir, apply: cmd === 'apply', nearDupPolicy: args['near-dup'], samples: args.samples })
      if (args.json) console.log(JSON.stringify(report, null, 2))
      else console.log(summarize(report))
      if (args.report) { mkdirSync(dirname(resolve(args.report)), { recursive: true }); writeFileSync(resolve(args.report), JSON.stringify(report, null, 2), 'utf8') }
      if (!report.meowUnchanged) process.exitCode = 2
    } else if (cmd === 'verify') {
      if (!meowDb || !targetDir) throw new Error('用法：node lib/meow-import.mjs verify --meow <memory.db> --target <dataDir>')
      const v = await verifyImport({ meowDb, targetDir, nearDupPolicy: args['near-dup'] })
      if (args.json) console.log(JSON.stringify(v, null, 2))
      else console.log(`复验：${v.ok ? '通过（再跑新增 0）' : '未完成（仍有 ' + v.pending + ' 条待导入）'}；active ${v.activeTotal} 条，已导入 ${v.importedActive}；冲突 ${v.conflicts}；目标 ${v.targetFacts} 条；meow ${v.meowUnchanged ? '未改动' : '指纹不一致！'}`)
      if (!v.ok || !v.meowUnchanged) process.exitCode = 1
    } else if (cmd === 'rollback') {
      const mp = args._[1] || args.manifest || ''
      if (!mp) throw new Error('用法：node lib/meow-import.mjs rollback <manifest.json> [--force]')
      const r = rollbackImport(mp, { force: args.force === true })
      console.log(`已回滚：${r.factsFile} ← ${r.backupFacts}（${r.restoredBytes} 字节，撤掉 ${r.removedLines} 行）`)
    } else {
      throw new Error(`未知子命令：${cmd}`)
    }
  } catch (e) {
    console.error(`meow-import 失败：${(e && e.message) || e}`)
    process.exitCode = 1
  }
}

const isMain = (() => {
  try { return process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) main()
