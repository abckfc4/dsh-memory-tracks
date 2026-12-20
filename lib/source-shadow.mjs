/**
 * source-shadow.mjs — shadow-run 只观察模块（billion-context → dsh-memory-tracks）。
 *
 * 约束（硬）：
 *   - 只读 options（宿主 loop 组装的请求是深度冻结的），绝不改写请求、不消费/改写流。
 *   - 观察逻辑出错、manifest 缺失、写盘失败一律静默返回，不 throw 到 waterfall 上游。
 *   - 只落粗估数字与 id 计数，不存 prompt 正文、不存内容原文、不存工具参数。
 *   - 依赖只有 node 内置模块。
 *
 * 输入：options（GenerateOptions）+ trace/blocks.jsonl（bili manifest）+ opts.traceDir。
 * 输出：trace/shadow.jsonl 一行一条 JSON；summarizeShadow(records) 汇总。
 */
import { statSync, readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// 不用 mtimeMs：部分文件系统时间精度较粗，同尺寸的快速覆盖可能误命中旧缓存。
// BigIntStats 保留纳秒字段；ctime 还会在回拨 mtime 的写入后变化。
function stampOf(st) {
  return `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}`
}

export const MANIFEST_FILE = 'blocks.jsonl'
export const SHADOW_FILE = 'shadow.jsonl'
export const MESSAGES_FILE = 'messages.jsonl'
export const MSG_INDEX_FILE = 'msg-index.json'

/** 粗估 token：ceil(chars / 3.5)。不装精确分词。 */
export function estTokens(chars) {
  return Math.ceil(Math.max(0, Number(chars) || 0) / 3.5)
}

/** 一条消息的字符数：string 直接算长度；数组逐 text 块累加；其它算 0。不保留正文。 */
function contentChars(content) {
  if (typeof content === 'string') return content.length
  if (!Array.isArray(content)) return 0
  let n = 0
  for (const b of content) {
    if (b && typeof b === 'object' && b.type === 'text') n += String(b.text ?? '').length
  }
  return n
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

/**
 * 请求消息抽文本（与 DSH 展平口径一致）：
 *   - content 是 string → 原样；
 *   - content 是数组 → 只取 type==='text' 的块，text 用 '\n' join；其它类型块忽略并标 nonText；
 *   - 其它 → 空文本。
 * 返回 { text, nonText }。
 */
export function messageText(content) {
  if (typeof content === 'string') return { text: content, nonText: false }
  if (!Array.isArray(content)) return { text: '', nonText: false }
  const parts = []
  let nonText = false
  for (const b of content) {
    if (b && typeof b === 'object' && b.type === 'text') parts.push(String(b.text ?? ''))
    else nonText = true
  }
  return { text: parts.join('\n'), nonText }
}

function safeStringify(v) {
  try { return JSON.stringify(v ?? '') ?? '' } catch { return '' }
}

/** 请求消息的 id：有 id 用 id；没有就派生 role+':'+sha256(content)[:16]（只用于 prefix 对比）。 */
function derivedId(m) {
  const raw = m && m.id != null ? String(m.id) : ''
  if (raw) return raw
  const role = String((m && typeof m === 'object' && m.role) || '')
  const h = createHash('sha256').update(safeStringify(m && typeof m === 'object' ? m.content : '')).digest('hex').slice(0, 16)
  return `${role}:${h}`
}

/**
 * 过滤：只观察 agent loop 的完整请求。
 * 不满足返回 false（调用方返回 null，不记录）。
 */
export function isObservedRequest(options) {
  if (!options || typeof options !== 'object') return false
  if (!Array.isArray(options.messages) || options.messages.length === 0) return false
  if (typeof options.sessionId !== 'string' || !options.sessionId.trim()) return false
  if (options.purpose != null) return false
  return true
}

// ------------------------------------------------------------------ 消息索引（trace/msg-index.json，回退 messages.jsonl）

/** 解析紧凑索引文本：sid -> Map(role\0text_sha256 -> [msg_id...])；解析失败返回 null。 */
export function parseMsgIndex(txt) {
  const bySession = new Map()
  let obj = null
  try { obj = JSON.parse(txt) } catch { return null }
  const sessions = obj && typeof obj === 'object' && obj.sessions && typeof obj.sessions === 'object' ? obj.sessions : null
  if (!sessions) return null
  for (const [sid, roles] of Object.entries(sessions)) {
    if (!sid || !roles || typeof roles !== 'object') continue
    const idx = new Map()
    for (const role of ['user', 'assistant']) {
      const bucket = roles[role]
      if (!bucket || typeof bucket !== 'object') continue
      for (const [sha, val] of Object.entries(bucket)) {
        if (!sha || typeof sha !== 'string') continue
        const ids = Array.isArray(val) ? val.map(String) : (val != null ? [String(val)] : [])
        if (!ids.length) continue
        idx.set(`${role}\u0000${sha}`, ids)
      }
    }
    if (idx.size) bySession.set(sid, idx)
  }
  return bySession
}

/** 解析老格式 messages.jsonl：sid -> Map(role\0text_sha256 -> [msg_id...])。 */
export function parseMessagesJsonl(txt) {
  const bySession = new Map()
  for (const line of txt.split('\n')) {
    const s = line.trim()
    if (!s) continue
    let m = null
    try { m = JSON.parse(s) } catch { continue }
    if (!m || typeof m !== 'object') continue
    const sid = String(m.session_id ?? '')
    const msgId = String(m.msg_id ?? '')
    const role = String(m.role ?? '')
    const sha = m.text_sha256
    if (!sid || !msgId || typeof sha !== 'string' || !sha) continue
    let idx = bySession.get(sid)
    if (!idx) { idx = new Map(); bySession.set(sid, idx) }
    const k = `${role}\u0000${sha}`
    let arr = idx.get(k)
    if (!arr) { arr = []; idx.set(k, arr) }
    if (!arr.includes(msgId)) arr.push(msgId)
  }
  return bySession
}

/**
 * 创建消息索引读取器（按纳秒 mtime/ctime + size + inode 缓存）。返回 () => Map(sid -> Map(role\0sha -> [msg_id...]))。
 * owner 引擎的 trace 摘要（M-1 文本映射）与 shadow 观察器共用同一份解析口径。
 */
export function createTraceMessageIndexReader(traceDir) {
  const dir = String(traceDir || '')
  const msgIndexPath = join(dir, MSG_INDEX_FILE)
  const msgPath = join(dir, MESSAGES_FILE)
  let cacheKey = ''
  let loaded = false
  let bySession = new Map()
  return () => {
    // 1) 紧凑索引优先
    let st = null
    try { st = statSync(msgIndexPath, { bigint: true }) } catch { st = null }
    if (st) {
      const key = `idx:${stampOf(st)}`
      if (loaded && key === cacheKey) return bySession
      let txt = ''
      try { txt = readFileSync(msgIndexPath, 'utf8') } catch { txt = '' }
      if (txt) {
        const parsed = parseMsgIndex(txt)
        if (parsed) {
          cacheKey = key
          bySession = parsed
          loaded = true
          return bySession
        }
      }
    }
    // 2) 老 trace 兼容：回退 messages.jsonl
    let mst = null
    try { mst = statSync(msgPath, { bigint: true }) } catch { return new Map() }
    const key = `jsonl:${stampOf(mst)}`
    if (loaded && key === cacheKey) return bySession
    let txt = ''
    try { txt = readFileSync(msgPath, 'utf8') } catch { return new Map() }
    bySession = parseMessagesJsonl(txt)
    cacheKey = key
    loaded = true
    return bySession
  }
}

/**
 * 创建观察器（小状态：manifest 缓存 + 每 session 上一条请求的 id 序列）。
 * opts.traceDir：trace 目录（含 blocks.jsonl 与 shadow.jsonl）。
 */
export function createShadowObserver(opts = {}) {
  const traceDir = String(opts.traceDir || '')
  const manifestPath = join(traceDir, MANIFEST_FILE)
  const shadowPath = join(traceDir, SHADOW_FILE)
  const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString()

  // manifest 缓存：按纳秒 mtime/ctime + size + inode 判断是否重读（12.5MB 不能每请求都读）
  let cacheKey = ''
  let cacheMtime = null
  let cacheBySession = new Map() // sid -> [{ tier, ids:Set }]
  let loaded = false

  const readManifest = () => {
    let st = null
    try { st = statSync(manifestPath, { bigint: true }) } catch { return { missing: true } }
    const key = stampOf(st)
    if (loaded && key === cacheKey) return { mtime: cacheMtime, bySession: cacheBySession }
    let txt = ''
    try { txt = readFileSync(manifestPath, 'utf8') } catch { return { missing: true } }
    const bySession = new Map()
    for (const line of txt.split('\n')) {
      const s = line.trim()
      if (!s) continue
      let b = null
      try { b = JSON.parse(s) } catch { continue }
      if (!b || typeof b !== 'object' || b.active !== true) continue
      const sid = String(b.session_id ?? '')
      if (!sid) continue
      const ids = Array.isArray(b.effective_msg_ids) ? b.effective_msg_ids.map(String) : []
      let arr = bySession.get(sid)
      if (!arr) { arr = []; bySession.set(sid, arr) }
      arr.push({ tier: Number(b.tier) || 0, ids: new Set(ids) })
    }
    cacheKey = key
    cacheMtime = Number(st.mtimeMs)
    cacheBySession = bySession
    loaded = true
    return { mtime: cacheMtime, bySession }
  }

  // 消息索引缓存：优先读紧凑的 trace/msg-index.json，没有再回退旧的 trace/messages.jsonl（老 trace 兼容）。
  // 解析口径与 owner 引擎的 trace 摘要共用（parseMsgIndex / parseMessagesJsonl 已导出）。
  const readMessageIndex = createTraceMessageIndexReader(traceDir)

  // 每 session 上一条请求的 message id 序列（prefix 重付估算用）
  const prevSeq = new Map()

  /**
   * 观察一次请求。返回记录对象；不满足过滤返回 null；
   * manifest 缺失返回 { skipped: 'manifest_missing' }。内部写盘失败静默。
   */
  const observe = (options) => {
    if (!isObservedRequest(options)) return null
    const man = readManifest()
    if (man.missing) return { skipped: 'manifest_missing' }

    const sid = options.sessionId
    const messages = options.messages
    const blocks = man.bySession.get(sid) || []

    // 候选块 = 该 session 的 active 块；coveredIds = 它们 effective_msg_ids 的并集
    const coveredIds = new Set()
    for (const b of blocks) for (const id of b.ids) coveredIds.add(id)

    // 文本映射索引（同 session）：(role, text_sha256) → [msg_id...]；缺失当空索引
    const msgIdx = readMessageIndex().get(sid) || new Map()

    let charsTotal = 0
    let coveredMsgs = 0
    let coveredChars = 0
    let firstHit = -1
    let lastHit = -1
    let unknownIdMsgs = 0
    let withId = 0
    let idHitMsgs = 0
    let mappedMsgs = 0
    let ambiguousTextMsgs = 0
    let unmappedMsgs = 0
    let nonTextMsgs = 0
    const seq = []
    const msgChars = []
    const reqIds = new Set() // 文本映射后的 bili msg_id（以及 id 直击命中的 id）

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      const c = m && typeof m === 'object' ? contentChars(m.content) : 0
      charsTotal += c
      msgChars.push(c)
      const rawId = m && m.id != null ? String(m.id) : ''
      if (rawId) withId += 1
      else unknownIdMsgs += 1
      seq.push(derivedId(m))

      // 旧路：uuid 直接命中 coveredIds（可能为 0，保留兼容）
      if (rawId && coveredIds.has(rawId)) {
        idHitMsgs += 1
        reqIds.add(rawId)
      }

      // 新路：文本映射 → bili msg_id
      const role = m && typeof m === 'object' ? String(m.role || '') : ''
      const { text, nonText } = m && typeof m === 'object' ? messageText(m.content) : { text: '', nonText: false }
      if (nonText) nonTextMsgs += 1
      let mappedId = null
      if (text && text.length > 0) {
        const cands = msgIdx.get(`${role}\u0000${sha256Text(text)}`) || []
        if (cands.length === 1) {
          mappedId = cands[0]
          mappedMsgs += 1
          reqIds.add(mappedId)
        } else if (cands.length > 1) {
          ambiguousTextMsgs += 1
        } else {
          unmappedMsgs += 1
        }
      } else {
        unmappedMsgs += 1
      }

      // covered：id 直击命中 或 文本映射命中 coveredIds
      const idHit = !!rawId && coveredIds.has(rawId)
      const mapHit = mappedId != null && coveredIds.has(mappedId)
      if (idHit || mapHit) {
        coveredMsgs += 1
        coveredChars += c
        if (firstHit < 0) firstHit = i
        lastHit = i
      }
    }

    // 命中块按 tier 计数（命中 = 该块 effective_msg_ids 至少有一条出现在请求里，按文本映射后的 id）
    const coveredBlocks = { tier1: 0, tier2: 0 }
    for (const b of blocks) {
      let hit = false
      for (const id of b.ids) if (reqIds.has(id)) { hit = true; break }
      if (!hit) continue
      if (b.tier === 1) coveredBlocks.tier1 += 1
      else if (b.tier === 2) coveredBlocks.tier2 += 1
    }

    const wouldRewrite = coveredMsgs > 0
    const mismatchSuspect = idHitMsgs === 0 && mappedMsgs === 0 && withId > 0 && blocks.length > 0

    // 漏匹配：位置在 first_hit_index 之前、非 system、且不在 coveredIds（含映射后 id）里的消息数
    let leaked = 0
    if (firstHit >= 0) {
      for (let i = 0; i < firstHit; i++) {
        const m = messages[i]
        const role = m && typeof m === 'object' ? String(m.role || '') : ''
        if (role === 'system') continue
        const rawId = m && m.id != null ? String(m.id) : ''
        if (rawId && coveredIds.has(rawId)) continue
        const { text } = m && typeof m === 'object' ? messageText(m.content) : { text: '' }
        if (text && text.length > 0) {
          const cands = msgIdx.get(`${role}\u0000${sha256Text(text)}`) || []
          if (cands.length === 1 && coveredIds.has(cands[0])) continue
        }
        leaked += 1
      }
    }

    // prefix 公共前缀 + 重付估算（同 session 首条不报 prefix_changed）
    const prev = prevSeq.get(sid) || null
    let prefixChanged = null
    let prefixSame = null
    let repay = 0
    if (prev) {
      const n = Math.min(prev.length, seq.length)
      let k = 0
      while (k < n && prev[k] === seq[k]) k += 1
      prefixChanged = k < n
      prefixSame = !prefixChanged
      const end = firstHit >= 0 ? firstHit : seq.length
      if (k < end) {
        let c = 0
        for (let i = k; i < end; i++) c += msgChars[i]
        repay = estTokens(c)
      }
    }
    prevSeq.set(sid, seq)

    const rec = {
      at: now(),
      session_id: sid,
      provider: options.provider != null ? String(options.provider) : '',
      model: options.model != null ? String(options.model) : '',
      messages: messages.length,
      est_tokens_total: estTokens(charsTotal),
      chars_total: charsTotal,
      covered_msgs: coveredMsgs,
      covered_chars: coveredChars,
      covered_blocks: coveredBlocks,
      would_rewrite: wouldRewrite,
      first_hit_index: firstHit,
      last_hit_index: lastHit,
      leaked_before_oldest_msgs: leaked,
      unknown_id_msgs: unknownIdMsgs,
      id_hit_msgs: idHitMsgs,
      mapped_msgs: mappedMsgs,
      ambiguous_text_msgs: ambiguousTextMsgs,
      unmapped_msgs: unmappedMsgs,
      non_text_msgs: nonTextMsgs,
      id_space_mismatch_suspect: mismatchSuspect,
      prefix_same: prefixSame,
      prefix_changed: prefixChanged,
      repay_est_tokens: repay,
      manifest_mtime: man.mtime,
    }

    // 写盘失败静默，不影响请求
    try { appendFileSync(shadowPath, JSON.stringify(rec) + '\n', 'utf8') } catch { /* ignore */ }
    return rec
  }

  return {
    observe,
    shadowPath,
    manifestPath,
    resetPrefix: () => prevSeq.clear(),
  }
}

/**
 * 汇总 shadow 记录：
 * { requests, would_rewrite_requests, coverage_rate, est_tokens_total, repay_est_tokens_total,
 *   id_space_mismatch_sessions, by_session }
 */
export function summarizeShadow(records) {
  const list = Array.isArray(records) ? records.filter((r) => r && typeof r === 'object') : []
  const bySession = {}
  const mismatch = new Set()
  let would = 0
  let est = 0
  let repay = 0
  let mapped = 0
  let ambiguousText = 0
  let unmapped = 0
  for (const r of list) {
    const sid = String(r.session_id ?? '')
    let b = bySession[sid]
    if (!b) {
      b = bySession[sid] = {
        requests: 0,
        would_rewrite_requests: 0,
        coverage_rate: 0,
        est_tokens_total: 0,
        repay_est_tokens_total: 0,
        covered_msgs_total: 0,
        mapped_msgs_total: 0,
        ambiguous_text_msgs_total: 0,
        unmapped_msgs_total: 0,
        id_space_mismatch_suspect: false,
        first_at: r.at ?? null,
        last_at: r.at ?? null,
      }
    }
    b.requests += 1
    if (r.would_rewrite === true) { b.would_rewrite_requests += 1; would += 1 }
    const e = Number(r.est_tokens_total) || 0
    const p = Number(r.repay_est_tokens) || 0
    b.est_tokens_total += e
    b.repay_est_tokens_total += p
    b.covered_msgs_total += Number(r.covered_msgs) || 0
    const mp = Number(r.mapped_msgs) || 0
    const am = Number(r.ambiguous_text_msgs) || 0
    const um = Number(r.unmapped_msgs) || 0
    b.mapped_msgs_total += mp
    b.ambiguous_text_msgs_total += am
    b.unmapped_msgs_total += um
    mapped += mp
    ambiguousText += am
    unmapped += um
    if (r.id_space_mismatch_suspect === true) {
      b.id_space_mismatch_suspect = true
      mismatch.add(sid)
    }
    if (r.at != null) {
      if (b.first_at == null) b.first_at = r.at
      b.last_at = r.at
    }
    est += e
    repay += p
  }
  for (const b of Object.values(bySession)) {
    b.coverage_rate = b.requests ? b.would_rewrite_requests / b.requests : 0
  }
  const requests = list.length
  const mappedDenom = mapped + ambiguousText + unmapped
  return {
    requests,
    would_rewrite_requests: would,
    coverage_rate: requests ? would / requests : 0,
    est_tokens_total: est,
    repay_est_tokens_total: repay,
    mapped_msgs: mapped,
    ambiguous_text_msgs: ambiguousText,
    unmapped_msgs: unmapped,
    mapping_rate: mappedDenom ? mapped / mappedDenom : 0,
    id_space_mismatch_sessions: [...mismatch],
    by_session: bySession,
  }
}
