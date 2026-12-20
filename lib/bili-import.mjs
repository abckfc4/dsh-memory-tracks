/**
 * bili-import.mjs — billion-context 只读导入原型。
 *
 * 约束（硬）：
 *   - 绝不写 bili 的 index.db / -wal / -shm，也不在活库目录新建任何 sidecar：
 *       读活库一律先「复制到临时目录」再打开副本——若源库已有 -wal（/ -shm），连同旁路文件
 *       一起复制；没有就只复制 index.db。副本上用 SQLite 一致性 backup（node:sqlite backup /
 *       VACUUM INTO）得到 snapshot 供读取。SQLite 在 WAL 模式下即使 mode=ro 也会在同目录
 *       建 -wal/-shm，所以不能在活库目录直接打开。
 *   - 只读 raw 轨；不写 raw 文本、不拿摘要覆盖原话。
 *   - 产出只写到 memory-tracks 自己的 trace/ 目录（或调用方指定的目录）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync, renameSync, mkdtempSync, copyFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join, dirname } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import {
  sha256Hex, ROLE_BY_WHO, isNoiseText,
  parseBiliPayload, biliMessageText, blockKey, expandEffectiveMessages,
} from './source-refs.mjs'

export const SOURCE_NAME = 'billion-context'
export const MSG_INDEX_FILE = 'msg-index.json'
const SIDECAR_SUFFIXES = ['-wal', '-shm']

/** bili 活库默认路径（只读）。 */
export function defaultBiliDbPath() {
  return join(homedir(), '.local', 'share', 'billion-context', 'sessions', 'index.db')
}

/** 源库同目录下已存在的 WAL 旁路文件（只探测，不创建）。 */
export function existingSidecars(dbPath) {
  const out = []
  for (const suffix of SIDECAR_SUFFIXES) {
    const p = `${dbPath}${suffix}`
    try { if (existsSync(p)) out.push({ suffix, path: p }) } catch { /* ignore */ }
  }
  return out
}

async function sqlite() {
  // 动态 import：node >=22.5 才有 node:sqlite；22.14+/24 才有 backup()。
  const mod = await import('node:sqlite')
  return { DatabaseSync: mod.DatabaseSync, backup: mod.backup }
}

/** 流式文件哈希（不把 1.5GB 读进内存）。 */
export async function hashFile(path) {
  const { createReadStream } = await import('node:fs')
  return await new Promise((resolvePromise, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(path)
    s.on('data', (c) => h.update(c))
    s.on('end', () => resolvePromise(h.digest('hex')))
    s.on('error', reject)
  })
}

async function fileFingerprint(path) {
  const st = statSync(path)
  return { sha256: await hashFile(path), mtimeMs: st.mtimeMs, size: st.size }
}

/**
 * 源库指纹：index.db 本体 + 调用时已存在的 -wal / -shm（只读探测，不创建）。
 * 用于证明本轮只读导入没有改动源库及原有旁路文件。
 */
export async function dbFingerprint(dbPath) {
  const main = await fileFingerprint(dbPath)
  const sidecars = []
  for (const s of existingSidecars(dbPath)) {
    try {
      const f = await fileFingerprint(s.path)
      sidecars.push({ suffix: s.suffix, ...f })
    } catch {
      sidecars.push({ suffix: s.suffix, missing: true })
    }
  }
  return { ...main, sidecars }
}

/** 比较两份 dbFingerprint：主库与所有原有旁路文件的 sha256/mtime 都必须一致。 */
export function sameFingerprint(a, b) {
  if (!a || !b) return false
  if (a.sha256 !== b.sha256 || a.mtimeMs !== b.mtimeMs) return false
  const sa = Array.isArray(a.sidecars) ? a.sidecars : []
  const sb = Array.isArray(b.sidecars) ? b.sidecars : []
  if (sa.length !== sb.length) return false
  for (let i = 0; i < sa.length; i++) {
    const x = sa[i], y = sb[i]
    if (x.suffix !== y.suffix || x.sha256 !== y.sha256 || x.mtimeMs !== y.mtimeMs || x.missing !== y.missing) return false
  }
  return true
}

/**
 * 把活库复制一份到临时目录（不在活库目录创建/触碰任何 sidecar）。
 *   - 源库已有 -wal（/ -shm）：index.db 与已有旁路文件一起复制到临时目录；
 *   - 没有：只复制 index.db。
 * 复制前后对比源文件 size+mtime，若期间被写入则重试（最多 3 次）。
 * 返回 { dir, path, cleanup() }，path 是临时目录里的副本（可直接只读打开）。
 */
export async function snapshotBiliDb(dbPath, opts = {}) {
  const tmpRoot = opts.tmpRoot || tmpdir()
  const dir = mkdtempSync(join(tmpRoot, 'bili-snap-'))
  const dest = join(dir, 'index.snapshot.db')
  try {
    const sidecars = existingSidecars(dbPath)
    const stamp = (p) => { try { const st = statSync(p); return `${st.size}:${st.mtimeMs}` } catch { return 'missing' } }
    const watched = [dbPath, ...sidecars.map((s) => s.path)]
    let copied = false
    for (let attempt = 0; attempt < 3 && !copied; attempt++) {
      for (const suf of SIDECAR_SUFFIXES) { try { rmSync(dest + suf, { force: true }) } catch { /* ignore */ } }
      const before = watched.map(stamp)
      copyFileSync(dbPath, dest)
      for (const s of sidecars) copyFileSync(s.path, dest + s.suffix)
      const after = watched.map(stamp)
      copied = before.every((v, i) => v === after[i])
    }
    // 校验副本可读（只读打开临时副本，sidecar 只会落在临时目录）
    const { DatabaseSync } = await sqlite()
    const db = new DatabaseSync(dest, { readOnly: true })
    try { db.prepare('SELECT 1').get() } finally { try { db.close() } catch { /* ignore */ } }
  } catch (e) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
  return {
    dir,
    path: dest,
    cleanup() { try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } },
  }
}

/** 只读统计：版本 / 会话 / 消息 / 块（按 active、tier 分组）。读临时副本，不碰活库目录。 */
export async function readBiliStatus(dbPath) {
  if (!existsSync(dbPath)) return { exists: false, path: dbPath }
  const empty = {
    exists: true,
    path: dbPath,
    user_version: 0,
    sessions: 0, messages: 0, refs: 0, content: 0,
    blocks: { total: 0, active: 0, inactive: 0, by_tier: {}, active_by_tier: {} },
    warnings: [],
  }
  let snap = null
  try {
    snap = await snapshotBiliDb(dbPath)
  } catch (e) {
    return { ...empty, error: String(e?.message || e), warnings: [`快照失败：${String(e?.message || e)}`] }
  }
  const warnings = []
  const { DatabaseSync } = await sqlite()
  let db = null
  try {
    db = new DatabaseSync(snap.path, { readOnly: true })
    let uv = { user_version: 0 }
    try { uv = db.prepare('PRAGMA user_version').get() || uv } catch (e) { warnings.push(`user_version 读不出：${e.message}`) }
    let tables = new Set()
    try { tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name))) } catch (e) { warnings.push(`sqlite_master 读不出：${e.message}`) }
    for (const t of ['sessions', 'messages', 'blocks', 'refs', 'content']) if (!tables.has(t)) warnings.push(`缺表：${t}`)
    const countOf = (table) => {
      try { return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n) || 0 } catch { return 0 }
    }
    const sessions = countOf('sessions')
    const messages = countOf('messages')
    let blockRows = []
    try {
      blockRows = db.prepare('SELECT tier, active, COUNT(*) AS n FROM blocks GROUP BY tier, active ORDER BY tier, active').all()
    } catch (e) {
      warnings.push(`blocks 表读不出：${e.message}`)
    }
    let total = 0, active = 0, inactive = 0
    const byTier = {}
    const tierActive = {}
    for (const r of blockRows) {
      const tier = Number(r.tier)
      const n = Number(r.n)
      total += n
      byTier[tier] = (byTier[tier] || 0) + n
      if (Number(r.active) === 1) { active += n; tierActive[tier] = (tierActive[tier] || 0) + n }
      else inactive += n
    }
    const refs = countOf('refs')
    const content = countOf('content')
    return {
      ...empty,
      user_version: Number(uv?.user_version ?? 0),
      sessions, messages, refs, content,
      blocks: { total, active, inactive, by_tier: byTier, active_by_tier: tierActive },
      warnings,
    }
  } catch (e) {
    return { ...empty, error: String(e?.message || e), warnings: [...warnings, `读库失败：${String(e?.message || e)}`] }
  } finally {
    try { db?.close() } catch { /* ignore */ }
    try { snap.cleanup() } catch { /* ignore */ }
  }
}

/** 表的列名集合（表不存在返回空集合）。 */
function tableColumns(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => String(c.name)))
  } catch {
    return new Set()
  }
}

/** 读全部块行（含 summary_hash → content.bytes 的完整覆盖文本）。旧 schema 缺列时降级为 NULL。 */
export function readBlockRows(db) {
  const cols = tableColumns(db, 'blocks')
  if (!cols.size) throw new Error('缺表：blocks')
  const col = (name, alias) => (cols.has(name) ? `b.${name}` : `NULL AS ${alias || name}`)
  const rows = db.prepare(`
    SELECT b.session_id, b.block_id, b.ord, b.start_seq, b.end_seq,
           ${col('start_ref')}, ${col('end_ref')},
           b.tier, b.summary_hash, ${col('covered_hash')}, b.active, ${col('created_at')}, b.payload_json,
           ${col('supersedes_block_id')}, ${col('one_hash')},
           c.bytes AS summary_content
      FROM blocks b
      LEFT JOIN content c ON c.hash = b.summary_hash
     ORDER BY b.session_id, b.ord, b.block_id
  `).all()
  return rows.map((r) => ({ ...r }))
}

/** 把块行变成 manifest 记录（纯函数）。includeCoveredText 默认 false（完整覆盖文本不进 manifest）。 */
export function buildBlockManifest(rows, opts = {}) {
  const includeCoveredText = opts.includeCoveredText === true
  // 第一遍：建 payload 索引，供 tier2 递归展开。
  // 解析失败记 null（不是 {}）：expandEffectiveMessages 遇到 null 视为子块缺失 → 展开失败 → 回退 stored 并打标。
  const payloadMap = new Map()
  const badPayload = new Set()
  for (const r of rows) {
    let p = null
    try { p = JSON.parse(r.payload_json) } catch { p = null }
    if (!p || typeof p !== 'object') { badPayload.add(blockKey(r.session_id, r.block_id)); payloadMap.set(blockKey(r.session_id, r.block_id), null) } else {
      payloadMap.set(blockKey(r.session_id, r.block_id), p)
    }
  }
  const out = []
  for (const r of rows) {
    const p = payloadMap.get(blockKey(r.session_id, r.block_id)) || {}
    const selfBad = badPayload.has(blockKey(r.session_id, r.block_id))
    const directMsgIds = Array.isArray(p.directMessageIds) ? p.directMessageIds.map(String) : []
    const directBlockIds = Array.isArray(p.directBlockIds) ? p.directBlockIds.map(String) : []
    const storedEff = Array.isArray(p.effectiveMessageIds) ? p.effectiveMessageIds.map(String) : []
    // 统一按 directBlockIds 递归展开；递归本身失败（子块缺失/成环/payload 损坏）才退回 stored 并打标。
    // 递归成功但与 stored 不一致时保留展开结果，并记下差异（stored 往往含已退役子块的直系消息）。
    const expanded = expandEffectiveMessages(payloadMap, r.session_id, r.block_id)
    const expandOk = !selfBad && Array.isArray(expanded.ids) && expanded.missing.length === 0 && expanded.cycle.length === 0
    let effective = []
    if (expandOk) {
      const seen = new Set()
      for (const id of expanded.ids) { if (!seen.has(id)) { seen.add(id); effective.push(id) } }
    } else {
      effective = storedEff
    }
    const expandFailed = !expandOk
    const expSet = new Set(effective)
    const storedSet = new Set(storedEff)
    const storedOnly = storedEff.filter((x) => !expSet.has(x))
    const expandedOnly = effective.filter((x) => !storedSet.has(x))
    const storedMatches = storedOnly.length === 0 && expandedOnly.length === 0
    // 完整覆盖文本：summary_hash → content.bytes（JSON: {text, count}）
    let coveredText = null
    let coveredCount = null
    let coveredTextSha = null
    let coveredTextBytes = null
    if (r.summary_content != null) {
      const buf = Buffer.isBuffer(r.summary_content) ? r.summary_content : Buffer.from(r.summary_content)
      coveredTextBytes = buf.length
      coveredTextSha = sha256Hex(buf)
      try {
        const parsed = JSON.parse(buf.toString('utf8'))
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.text === 'string') coveredText = parsed.text
          if (parsed.count != null) coveredCount = parsed.count
        }
      } catch { /* 不是 JSON 就只留哈希与字节数 */ }
    }
    const rec = {
      source: SOURCE_NAME,
      session_id: r.session_id,
      block_id: r.block_id,
      ord: Number(r.ord),
      tier: Number(r.tier),
      active: Number(r.active) === 1,
      summary: typeof p.summary === 'string' ? p.summary : '',
      summary_hash: r.summary_hash,
      covered_hash: r.covered_hash,
      start_ref: r.start_ref == null ? null : String(r.start_ref),
      end_ref: r.end_ref == null ? null : String(r.end_ref),
      start_seq: r.start_seq == null ? null : Number(r.start_seq),
      end_seq: r.end_seq == null ? null : Number(r.end_seq),
      direct_msg_ids: directMsgIds,
      effective_msg_ids: effective,
      direct_block_ids: directBlockIds,
      run_id: p.runId != null ? String(p.runId) : null,
      topic: typeof p.topic === 'string' ? p.topic : null,
      created_at: r.created_at == null ? null : Number(r.created_at),
      // 完整覆盖文本的元数据（与短摘要 summary 严格分开）
      covered_text_sha256: coveredTextSha,
      covered_text_bytes: coveredTextBytes,
      covered_count: coveredCount,
      effective_msg_ids_source: expandOk ? 'expanded' : 'stored',
      expand_ok: !expandFailed,
      stored_effective_matches: storedMatches,
    }
    if (!storedMatches || expandFailed) {
      rec.expand_note = {
        missing_blocks: expanded.missing,
        cycle_blocks: expanded.cycle,
        bad_payload: selfBad ? true : undefined,
        stored_effective_count: storedEff.length,
        stored_only_count: storedOnly.length,
        expanded_only_count: expandedOnly.length,
        stored_only_sample: storedOnly.slice(0, 5),
        expanded_only_sample: expandedOnly.slice(0, 5),
      }
    }
    if (includeCoveredText) rec.covered_text = coveredText
    out.push(rec)
  }
  return out
}

// ------------------------------------------------------------------ 消息索引（v2：文本映射用）

/**
 * 导出消息索引（纯读）：每条消息 { session_id, seq, msg_id, role, kind, text_len, text_sha256 }。
 *   - text 取 bili payload.text 的未 trim 原文，text_sha256 = sha256Hex(text)（utf8）。
 *   - 非 text kind（reasoning / tool-call / tool-result）或空文本、解析失败：text_len 0 / text_sha256 null。
 *   - messages/content 表缺失或查询失败 → 返回空数组（不崩）。
 */
export function readMessageIndex(db) {
  let rows = []
  try {
    const mcols = tableColumns(db, 'messages')
    const ccols = tableColumns(db, 'content')
    if (!mcols.size || !ccols.size || !mcols.has('content_hash') || !ccols.has('bytes')) return []
    const mcol = (name) => (mcols.has(name) ? `m.${name}` : `NULL AS ${name}`)
    rows = db.prepare(`
      SELECT m.session_id, ${mcol('seq')}, ${mcol('msg_id')}, ${mcol('role')}, ${mcol('kind')}, m.content_hash, c.bytes
        FROM messages m JOIN content c ON c.hash = m.content_hash
       ORDER BY m.session_id, ${mcols.has('seq') ? 'm.seq' : 'm.rowid'}
    `).all()
  } catch {
    return []
  }
  const out = []
  for (const r of rows) {
    const kind = String(r.kind ?? '')
    const role = String(r.role ?? '')
    const payload = parseBiliPayload(r.bytes)
    let textLen = 0
    let textSha = null
    if (payload && kind !== 'reasoning' && kind !== 'tool-call' && kind !== 'tool-result' && typeof payload.text === 'string' && payload.text.length > 0) {
      const text = String(payload.text)
      textLen = text.length
      textSha = sha256Hex(text)
    }
    out.push({
      session_id: String(r.session_id ?? ''),
      seq: Number(r.seq) || 0,
      msg_id: String(r.msg_id ?? ''),
      role,
      kind,
      text_len: textLen,
      text_sha256: textSha,
    })
  }
  return out
}

/** 消息索引统计：{ total, with_text, by_kind }。 */
export function summarizeMessages(index) {
  const list = Array.isArray(index) ? index : []
  let withText = 0
  const byKind = {}
  for (const m of list) {
    if (m.text_sha256) withText++
    const k = String(m.kind || '')
    byKind[k] = (byKind[k] || 0) + 1
  }
  return { total: list.length, with_text: withText, by_kind: byKind }
}

/**
 * 紧凑文本映射索引（纯函数）：只保留 user/assistant 且有 text_sha256 的消息，
 * 按 session 分组、按 role 分组：{ v:1, sessions: { sid: { user: { sha: msg_id | [msg_id...] }, assistant: {...} } } }。
 * shadow 观察器读这份小索引（几 MB），不必在请求路径上解析 80MB 的 messages.jsonl。
 */
export function buildMsgIndex(messageIndex) {
  const sessions = {}
  for (const m of Array.isArray(messageIndex) ? messageIndex : []) {
    if (!m || !m.text_sha256 || !m.msg_id) continue
    const role = String(m.role || '')
    if (role !== 'user' && role !== 'assistant') continue
    const sid = String(m.session_id || '')
    if (!sid) continue
    const ss = sessions[sid] || (sessions[sid] = { user: {}, assistant: {} })
    const bucket = ss[role]
    const sha = String(m.text_sha256)
    const id = String(m.msg_id)
    const prev = bucket[sha]
    if (prev == null) bucket[sha] = id
    else if (Array.isArray(prev)) { if (!prev.includes(id)) prev.push(id) } else if (prev !== id) bucket[sha] = [prev, id]
  }
  return { v: 1, sessions }
}

// ------------------------------------------------------------------ raw 轨读取（只读）

function readJsonlText(txt) {
  const out = []
  for (const line of String(txt || '').split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { out.push(JSON.parse(s)) } catch { /* 坏行跳过 */ }
  }
  return out
}

/** 读 raw 轨（日目录 + archive 归档），只读。返回按 session/seq 排序的记录。 */
export function readRawRecords(rawRoot, opts = {}) {
  const recs = []
  if (rawRoot && existsSync(rawRoot)) {
    for (const d of readdirSync(rawRoot).sort()) {
      const dir = join(rawRoot, d)
      let st = null
      try { st = statSync(dir) } catch { continue }
      if (!st.isDirectory()) continue
      for (const f of readdirSync(dir).sort()) {
        if (!f.endsWith('.jsonl')) continue
        try { recs.push(...readJsonlText(readFileSync(join(dir, f), 'utf8'))) } catch { /* ignore */ }
      }
    }
  }
  const archRoot = opts.archiveRoot || (rawRoot ? join(dirname(rawRoot), 'archive') : '')
  if (archRoot && existsSync(archRoot)) {
    for (const f of readdirSync(archRoot).sort()) {
      if (!f.endsWith('.jsonl.gz')) continue
      try { recs.push(...readJsonlText(gunzipSync(readFileSync(join(archRoot, f))).toString('utf8'))) } catch { /* ignore */ }
    }
  }
  const seqOf = (r) => {
    const m = /#(\d+)$/.exec(String(r?.rid || ''))
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
  }
  recs.sort((a, b) => {
    const sa = String(a?.sid ?? ''), sb = String(b?.sid ?? '')
    if (sa !== sb) return sa < sb ? -1 : 1
    const qa = seqOf(a), qb = seqOf(b)
    if (qa !== qb) return qa - qb
    return Number(a?.at || 0) - Number(b?.at || 0)
  })
  return recs.filter((r) => r && typeof r === 'object' && r.rid != null && r.text != null)
}

// ------------------------------------------------------------------ bili 消息 → 文本组

/**
 * 把某个 session 的 bili text 消息按 (role, wireIndex) 连续段合并成「文本组」。
 * 同一组的多个 text 块用 '\n' join 后 trim —— 与 raw 轨 blocksToText() 的口径一致。
 *
 * 先逐条过滤，再合并：raw 轨本来就不收的噪音（system-reminder / 时间 / runtime context /
 * 审批提示 / 记忆注入等，见 isNoiseText）逐条跳过；ref === 'BLOCKED' 的消息（被 bili 阻断、
 * 不进 ref 链的注入/图片占位等）同样跳过。否则同一 wireIndex 下混排的注入消息会把
 * 真实 user 消息拼成「原话\n注入文本」，导致精确匹配失效、注入文本混进 raw 对齐结果。
 */
export function loadSessionTextGroups(db, sessionId) {
  const mcols = tableColumns(db, 'messages')
  const ccols = tableColumns(db, 'content')
  if (!mcols.size || !ccols.size || !mcols.has('content_hash') || !ccols.has('bytes')) return []
  const mcol = (name) => (mcols.has(name) ? `m.${name}` : `NULL AS ${name}`)
  const seqCol = mcols.has('seq') ? 'm.seq' : 'm.rowid'
  const rows = db.prepare(`
    SELECT ${seqCol} AS seq, ${mcol('msg_id')}, ${mcol('ref')}, ${mcol('role')}, ${mcol('kind')}, c.bytes
      FROM messages m JOIN content c ON c.hash = m.content_hash
     WHERE m.session_id = ? AND ${mcols.has('kind') ? "m.kind = 'text'" : '1 = 1'} AND m.role IN ('user', 'assistant')
     ORDER BY ${seqCol}
  `).all(sessionId)
  const groups = []
  let cur = null
  const flush = () => {
    if (!cur) return
    const text = cur.parts.join('\n').trim()
    if (text) {
      groups.push({
        role: cur.role,
        text,
        msg_ids: cur.msg_ids,
        refs: cur.refs,
      })
    }
    cur = null
  }
  for (const r of rows) {
    if (r.ref != null && String(r.ref) === 'BLOCKED') continue
    const payload = parseBiliPayload(r.bytes)
    if (!payload) continue
    const role = String(r.role)
    const text = biliMessageText(payload)
    if (!text || isNoiseText(text)) continue
    const wire = payload.wireIndex != null ? String(payload.wireIndex) : `seq:${r.seq}`
    const key = `${role}|${wire}`
    if (!cur || cur.key !== key) {
      flush()
      cur = { key, role, parts: [], msg_ids: [], refs: [] }
    }
    cur.parts.push(text)
    cur.msg_ids.push(String(r.msg_id))
    if (r.ref != null) cur.refs.push(String(r.ref))
  }
  flush()
  return groups
}

// ------------------------------------------------------------------ 对齐（links）

/**
 * 同 session 按顺序精确匹配同角色文本组：
 *   - 唯一候选 → exact_text, confidence 1
 *   - 多个候选 → ambiguous, confidence 0（不猜）
 *   - 没有候选 → unmatched
 * 不跨会话、不模糊匹配、不改 raw 文本。
 */
export function matchSessionLinks(rawRecs, groups, opts = {}) {
  const created = opts.createdAt || new Date().toISOString()
  const byKey = new Map()
  groups.forEach((g, i) => {
    const k = `${g.role}\u0000${g.text}`
    if (!byKey.has(k)) byKey.set(k, [])
    byKey.get(k).push(i)
  })
  let minIdx = 0
  const out = []
  for (const raw of rawRecs) {
    const text = String(raw.text ?? '')
    const role = ROLE_BY_WHO[raw.who]
    const base = {
      rid: String(raw.rid),
      uid: raw.uid != null ? String(raw.uid) : '',
      sid: String(raw.sid ?? ''),
      who: String(raw.who ?? ''),
      text_sha256: sha256Hex(Buffer.from(text, 'utf8')),
      msg_ids: [],
      refs: [],
      method: 'unmatched',
      confidence: 0,
      created_at: created,
    }
    if (!role) { out.push({ ...base, reason: 'role_not_mapped' }); continue }
    if (!groups.length) { out.push({ ...base, reason: 'session_not_in_bili' }); continue }
    const list = byKey.get(`${role}\u0000${text}`) || []
    const cands = list.filter((i) => i >= minIdx)
    if (cands.length === 1) {
      const g = groups[cands[0]]
      minIdx = cands[0] + 1
      out.push({ ...base, msg_ids: [...g.msg_ids], refs: [...g.refs], method: 'exact_text', confidence: 1, reason: null })
    } else if (cands.length > 1) {
      out.push({
        ...base, method: 'ambiguous', confidence: 0, reason: 'multiple_text_candidates',
        candidate_msg_ids: cands.map((i) => groups[i].msg_ids),
      })
    } else {
      out.push({ ...base, reason: list.length ? 'before_cursor' : 'no_text_match' })
    }
  }
  return out
}

/** 读 bili 里某 session 的 session_id 是否存在（缺表返回 false，不抛）。 */
export function biliHasSession(db, sessionId) {
  try {
    const r = db.prepare('SELECT 1 AS x FROM sessions WHERE session_id = ?').get(sessionId)
    return !!r
  } catch {
    return false
  }
}

/**
 * 构建全部 links（纯读）：raw 记录 × bili 文本组。
 * db 必须是快照库（或只读库）。
 */
export function buildLinks(db, rawRecords, opts = {}) {
  const sessionFilter = opts.session ? String(opts.session) : null
  const raw = sessionFilter ? rawRecords.filter((r) => String(r.sid) === sessionFilter) : rawRecords
  const bySid = new Map()
  for (const r of raw) {
    const sid = String(r.sid ?? '')
    if (!bySid.has(sid)) bySid.set(sid, [])
    bySid.get(sid).push(r)
  }
  const links = []
  for (const [sid, recs] of [...bySid.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const inBili = sid && biliHasSession(db, sid)
    const groups = inBili ? loadSessionTextGroups(db, sid) : []
    links.push(...matchSessionLinks(recs, groups, { createdAt: opts.createdAt }))
  }
  return links
}

// ------------------------------------------------------------------ 写 manifest（幂等）

export function ensureDir(d) { if (!existsSync(d)) mkdirSync(d, { recursive: true }) }

export function atomicWrite(file, body) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
  writeFileSync(tmp, body, 'utf8')
  try { renameSync(tmp, file) } catch (e) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    throw e
  }
}

export function toJsonl(records) {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '')
}

const linkKey = (l) => `${l.rid}\u0000${l.uid}\u0000${l.sid}`
const linkSig = (l) => JSON.stringify({ ...l, created_at: undefined })

/**
 * 幂等合并：把本次 fresh 结果并入已有 links（existing 里不在 fresh 中的原样保留）。
 * 同 key 且除 created_at 外完全相同 → 保留旧 created_at。
 * 结果按 (sid, rid 序号) 排序，重复 apply 输出字节一致。
 */
export function mergeLinks(existing, fresh) {
  const freshKeys = new Set(fresh.map(linkKey))
  const old = new Map()
  for (const l of existing || []) if (l && l.rid != null) old.set(linkKey(l), l)
  const kept = (existing || []).filter((l) => l && l.rid != null && !freshKeys.has(linkKey(l)))
  const merged = [
    ...kept,
    ...fresh.map((l) => {
      const prev = old.get(linkKey(l))
      if (prev && linkSig(prev) === linkSig(l) && prev.created_at) return { ...l, created_at: prev.created_at }
      return l
    }),
  ]
  merged.sort((a, b) => {
    if (a.sid !== b.sid) return a.sid < b.sid ? -1 : 1
    const ra = /#(\d+)$/.exec(a.rid), rb = /#(\d+)$/.exec(b.rid)
    const na = ra ? Number(ra[1]) : 0, nb = rb ? Number(rb[1]) : 0
    if (na !== nb) return na - nb
    return a.rid < b.rid ? -1 : a.rid > b.rid ? 1 : 0
  })
  return merged
}

export function readJsonlFile(file) {
  if (!existsSync(file)) return []
  return readJsonlText(readFileSync(file, 'utf8'))
}

/** trace 目录路径：memory-tracks 数据目录下的 trace/。 */
export function traceDirOf(cfgDir) { return join(cfgDir, 'trace') }

export function blocksFileOf(traceDir) { return join(traceDir, 'blocks.jsonl') }
export function linksFileOf(traceDir) { return join(traceDir, 'links.jsonl') }
export function messagesFileOf(traceDir) { return join(traceDir, 'messages.jsonl') }
export function msgIndexFileOf(traceDir) { return join(traceDir, MSG_INDEX_FILE) }

/**
 * 完整导入流程（dry-run 默认；apply 才写 trace/）。
 * 读活库走临时副本快照（不在活库目录创建/触碰任何 sidecar）。
 */
export async function runBiliImport(opts = {}) {
  const dbPath = opts.dbPath || defaultBiliDbPath()
  const rawRoot = opts.rawRoot
  const traceDir = opts.traceDir
  const apply = opts.apply === true
  const now = opts.now || new Date().toISOString()
  if (!existsSync(dbPath)) return { ok: false, error: `bili 库不存在：${dbPath}` }

  // 源库指纹（前后各算一次，证明只读）：index.db 本体 + 调用时已存在的 -wal/-shm
  const before = await dbFingerprint(dbPath)
  const snap = await snapshotBiliDb(dbPath, { tmpRoot: opts.tmpRoot })
  let db = null
  try {
    const { DatabaseSync } = await sqlite()
    db = new DatabaseSync(snap.path, { readOnly: true })
    const blockRows = readBlockRows(db)
    const blocks = buildBlockManifest(blockRows, { includeCoveredText: opts.includeCoveredText === true })
    const rawRecords = rawRoot ? readRawRecords(rawRoot, { archiveRoot: opts.archiveRoot }) : []
    const freshLinks = buildLinks(db, rawRecords, { session: opts.session, createdAt: now })
    const messageIndex = readMessageIndex(db)
    const msgIndex = buildMsgIndex(messageIndex)
    let links = freshLinks
    if (apply) {
      const existingLinks = readJsonlFile(linksFileOf(traceDir))
      // 本次没覆盖到的旧链接（别的 session / 别的 raw）原样保留；覆盖到的用新结果替换，
      // 内容没变则保留旧 created_at，保证重复 apply 字节一致。
      links = mergeLinks(existingLinks, freshLinks)
    }
    const blockCounts = summarizeBlocks(blocks)
    const linkCounts = summarizeLinks(links)
    const result = {
      ok: true,
      dry_run: !apply,
      db_path: dbPath,
      trace_dir: traceDir,
      db_before: before,
      blocks: { total: blocks.length, ...blockCounts },
      raw: { dir: rawRoot || null, records: rawRecords.length },
      links: linkCounts,
      messages: summarizeMessages(messageIndex),
      wrote: null,
    }
    if (apply) {
      ensureDir(traceDir)
      atomicWrite(blocksFileOf(traceDir), toJsonl(blocks))
      atomicWrite(linksFileOf(traceDir), toJsonl(links))
      atomicWrite(messagesFileOf(traceDir), toJsonl(messageIndex))
      atomicWrite(msgIndexFileOf(traceDir), JSON.stringify(msgIndex) + '\n')
      result.wrote = {
        blocks: blocksFileOf(traceDir),
        links: linksFileOf(traceDir),
        messages: messagesFileOf(traceDir),
        msg_index: msgIndexFileOf(traceDir),
      }
    }
    const after = await dbFingerprint(dbPath)
    result.db_after = after
    result.db_unchanged = sameFingerprint(before, after)
    return result
  } finally {
    try { db?.close() } catch { /* ignore */ }
    snap.cleanup()
  }
}

export function summarizeBlocks(blocks) {
  let active = 0, inactive = 0, tier1 = 0, tier2 = 0, expandFailed = 0, withCovered = 0, withSummary = 0, storedDiff = 0, storedDiffT2 = 0
  const activeTier = {}, inactiveTier = {}
  for (const b of blocks) {
    if (b.active) { active++; activeTier[b.tier] = (activeTier[b.tier] || 0) + 1 } else { inactive++; inactiveTier[b.tier] = (inactiveTier[b.tier] || 0) + 1 }
    if (b.tier === 1) tier1++
    if (b.tier === 2) tier2++
    if (!b.expand_ok) expandFailed++
    if (b.stored_effective_matches === false) { storedDiff++; if (b.tier === 2) storedDiffT2++ }
    if (b.covered_text_sha256) withCovered++
    if (b.summary) withSummary++
  }
  return {
    active, inactive, tier1, tier2,
    active_by_tier: activeTier, inactive_by_tier: inactiveTier,
    expand_failed: expandFailed,
    stored_effective_diff: storedDiff,
    stored_effective_diff_tier2: storedDiffT2,
    with_covered_text: withCovered, with_summary: withSummary,
  }
}

export function summarizeLinks(links) {
  const by = {}
  let matched = 0
  for (const l of links) {
    by[l.method] = (by[l.method] || 0) + 1
    if (l.method === 'exact_text') matched++
  }
  return { total: links.length, matched, unmatched: by.unmatched || 0, ambiguous: by.ambiguous || 0, by_method: by }
}
