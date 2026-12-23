/**
 * lib/recall-receipts.mjs — 「最近回忆记录」回执的纯函数（零依赖）
 *
 * 一次真实面向用户的 mem_recall 成功后，index.js 记一条轻量回执：
 *   时间、查询摘要（截断 + 明显密钥样式遮盖）、实际返回的事实 id 列表 / 条数，
 *   以及每条事实的只读短快照（层级 + 截断后的标题）。不复制整条事实全文，不联网、不发模型。
 *
 * 一键反馈的状态机（与 lib/usefulness.mjs 的计数公式对齐，不另写一套分数）：
 *   每条回执里的每条事实最多一票：''（未反馈）/ 'ok'（帮上忙了）/ 'miss'（没用）。
 *   票状态变化时，对 facts-usage.json 里同一对计数做「净变化」增量：
 *     ''    → 'ok'   : usedOk   +1
 *     ''    → 'miss' : usedMiss +1
 *     'ok'  → 'miss' : usedOk   -1, usedMiss +1
 *     'miss'→ 'ok'   : usedMiss -1, usedOk   +1
 *     'ok'  → ''     : usedOk   -1（撤回，复原）
 *     'miss'→ ''     : usedMiss -1（撤回，复原）
 *     同票重复点     : 增量为 0（幂等，不重复计票）
 *   计数下限为 0（不会把计数减成负数）。排序仍由 usefulnessCalibration / usefulnessFactor 的
 *   有界系数 [0.9, 1.1] 折算，所以一次点击只温和影响之后的召回排序，不会变成永久真理。
 */

export const RECEIPT_MAX = 60
export const QUERY_MAX = 60
export const TITLE_MAX = 80
export const ITEM_MAX = 20

/** 回执 id：r + 36 进制时间 + 4 位随机；只接受这种形状，杜绝任意字符串被当成回执号。 */
export const RECEIPT_ID_RE = /^r[0-9a-z]{6,32}$/
/** 事实 id：与 facts.jsonl 里的 id 形状一致（字母数字下划线点横线，最长 64）。 */
export const FACT_ID_RE = /^[\w.\-]{1,64}$/

const LAYER_RE = /^[A-Za-z0-9]{1,6}$/
const safeLayer = (v) => (typeof v === 'string' && LAYER_RE.test(v) ? v : 'L2')

/**
 * 查询 / 标题预览的安全化：控制字符压成空格、折叠空白，明显密钥样式遮盖，最后截断。
 * 只做「最小化」，不改写原查询本身（原查询不落盘到回执里）。
 */
export function sanitizePreview(text, max = QUERY_MAX) {
  let s = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  s = s
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, 'Bearer [已遮盖]')
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|AKIA|ASIA|xox[abp]|AIza)[-_A-Za-z0-9]{6,}/g, '[密钥已遮盖]')
    .replace(/((?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|密码|口令|令牌|密钥)\s*[:=：]\s*)\S+/gi, '$1[已遮盖]')
    .replace(/(?=[A-Za-z0-9_\-]*\d)[A-Za-z0-9_\-]{24,}/g, '[已遮盖]')
  const lim = Math.max(8, Number(max) || QUERY_MAX)
  return s.length > lim ? s.slice(0, lim) + '…' : s
}

/** 只读短快照：层级 + 截断标题（同样做密钥样式遮盖）。 */
export function snapshotFact(f) {
  if (!f || typeof f !== 'object') return null
  const id = String(f.id ?? '').trim()
  if (!id || id.length > 64 || !FACT_ID_RE.test(id)) return null
  const item = { id, layer: safeLayer(f.layer), title: sanitizePreview(f.text, TITLE_MAX) || '（无标题）' }
  // 私密/隔离范围：只记一个标记，工作台默认不展示、不返回标题；需要显式 include_private 才可见。
  if (f.ns === 'private' || f.ns === 'isolated') item.p = true
  return item
}

/**
 * 构造一条回执（纯函数）。
 * @param {string} query  原始查询（会先 sanitizePreview 再存）
 * @param {Array} facts   mem_recall 实际返回的事实行
 * @param {number} rawN   mem_recall 实际返回的原话条数
 * @param {{includePrivate?:boolean, now?:number, rand?:function}} opts
 */
export function buildRecallReceipt(query, facts, rawN, opts = {}) {
  const now = Number(opts.now) || Date.now()
  const rand = typeof opts.rand === 'function' ? opts.rand : Math.random
  const q = sanitizePreview(query, QUERY_MAX)
  const items = (Array.isArray(facts) ? facts : []).slice(0, ITEM_MAX).map(snapshotFact).filter(Boolean)
  const id = 'r' + now.toString(36) + Math.floor(rand() * 36 ** 4).toString(36).padStart(4, '0')
  const rec = {
    id,
    at: now,
    q: q || '（空查询）',
    n: items.length,
    rawN: Math.max(0, Math.floor(Number(rawN) || 0)),
    facts: items,
  }
  if (opts.includePrivate === true) rec.priv = true
  return rec
}

/** 宽容归一：坏形状/坏条目直接跳过，绝不抛错。 */
export function normalizeReceipts(obj) {
  const list = obj && typeof obj === 'object' && Array.isArray(obj.receipts) ? obj.receipts : []
  const out = []
  const seen = new Set()
  for (const r of list) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const id = typeof r.id === 'string' && RECEIPT_ID_RE.test(r.id) ? r.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const items = []
    const seenF = new Set()
    if (Array.isArray(r.facts)) {
      for (const it of r.facts) {
        if (!it || typeof it !== 'object') continue
        const fid = typeof it.id === 'string' ? it.id.trim() : ''
        if (!fid || !FACT_ID_RE.test(fid) || seenF.has(fid)) continue
        seenF.add(fid)
        const row = {
          id: fid,
          layer: safeLayer(it.layer),
          title: sanitizePreview(it.title, TITLE_MAX) || '（无标题）',
        }
        if (it.p === true) row.p = true
        if (it.v === 'ok' || it.v === 'miss') row.v = it.v
        items.push(row)
        if (items.length >= ITEM_MAX) break
      }
    }
    const rec = {
      id,
      at: Math.max(0, Math.floor(Number(r.at) || 0)),
      q: sanitizePreview(r.q, QUERY_MAX) || '（空查询）',
      n: Math.max(0, Math.floor(Number(r.n) || items.length)),
      rawN: Math.max(0, Math.floor(Number(r.rawN) || 0)),
      facts: items,
    }
    if (r.priv === true) rec.priv = true
    out.push(rec)
    if (out.length >= RECEIPT_MAX) break
  }
  return out
}

/** 反馈值归一：只认 'ok' / 'miss'；'none' / '' / null / undefined 都算撤销（中性）。 */
export function normalizeVote(v) {
  return v === 'ok' || v === 'miss' ? v : ''
}

/** 票状态变化 → 计数净增量。同票幂等（增量 0、changed=false）。 */
export function voteDelta(cur, next) {
  const c = normalizeVote(cur)
  const n = normalizeVote(next)
  return {
    ok: (n === 'ok' ? 1 : 0) - (c === 'ok' ? 1 : 0),
    miss: (n === 'miss' ? 1 : 0) - (c === 'miss' ? 1 : 0),
    changed: c !== n,
    from: c,
    to: n,
  }
}

/**
 * 把净增量应用到 facts-usage.json 的单条记录（原地改 row，计数下限 0）。
 * 返回应用后的 { usedOk, usedMiss }。非数/负数先按 0 归一。
 */
export function applyUsageDelta(row, delta) {
  const r = row && typeof row === 'object' ? row : {}
  const curOk = Math.max(0, Math.floor(Number(r.usedOk) || 0))
  const curMiss = Math.max(0, Math.floor(Number(r.usedMiss) || 0))
  const d = delta || { ok: 0, miss: 0 }
  r.usedOk = Math.max(0, curOk + (Number(d.ok) || 0))
  r.usedMiss = Math.max(0, curMiss + (Number(d.miss) || 0))
  return { usedOk: r.usedOk, usedMiss: r.usedMiss }
}
