/**
 * lib/recall-receipts.mjs — 「最近回忆记录」回执的纯函数（零依赖）
 *
 * 一次真实面向用户的 mem_recall 成功后，index.js 记一条轻量回执：
 *   时间、查询摘要（截断 + 明显密钥样式遮盖）、实际返回的事实 id 列表 / 条数，
 *   以及每条事实的只读短快照（层级 + 可见分类 c）。不复制整条事实全文，不联网、不发模型。
 *
 * 隐私边界（与工作台既有 wbFactVisible 同一口径，并更严）：
 *   · 每条快照只存 id / layer / 可见分类 c：
 *       c='pub'  公开事实：额外存截断短标题 title（仅作兜底；工作台返回时仍按当前事实库实时解析）
 *       c='priv' 本次召回时 ns=private：**不存标题**，工作台默认不展示；只有当前事实仍是 private
 *                且请求显式 include_private=1 时才按既有规则返回（标题取当前事实库）
 *       c='iso'  本次召回时 ns=isolated：**不存标题**，工作台永不返回（include_private=1 也不行）
 *   · 回执不抄 private / isolated 的正文或标题，事实以后被删/被取代/转私密/转隔离，旧回执也吐不出旧标题。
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

/** 可见分类：公开 / 私密 / 隔离（落盘只存分类，不抄私密、隔离的标题）。 */
export function factClass(f) {
  if (f && f.ns === 'isolated') return 'iso'
  if (f && f.ns === 'private') return 'priv'
  return 'pub'
}

/** 只读短快照：层级 + 可见分类；只有公开事实才存截断短标题（同样做密钥样式遮盖）。 */
export function snapshotFact(f) {
  if (!f || typeof f !== 'object') return null
  const id = String(f.id ?? '').trim()
  if (!id || id.length > 64 || !FACT_ID_RE.test(id)) return null
  const c = factClass(f)
  const item = { id, layer: safeLayer(f.layer), c }
  // private / isolated：只留 id + layer + 分类，不抄标题（避免事实删除/转隔离后旧回执仍留原文）。
  if (c === 'pub') item.title = sanitizePreview(f.text, TITLE_MAX) || '（无标题）'
  return item
}

/**
 * 构造一条回执（纯函数）。
 * @param {string} query  原始查询（会先 sanitizePreview 再存）
 * @param {Array} facts   mem_recall 实际返回的事实行
 * @param {number} rawN   mem_recall 实际返回的原话条数
 * @param {{now?:number, rand?:function, sid?:string, turn?:number}} opts  （priv 由事实的可见分类推出：实际含 private/isolated 条即 true；sid/turn 只在本机内部用于把后续自评对回本次回忆所在的这一轮，不在工作台 DTO 返回）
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
  if (typeof opts.sid === 'string' && opts.sid.trim()) rec.sid = opts.sid.trim().slice(0, 160)
  if (opts.turn !== null && opts.turn !== undefined && Number.isFinite(Number(opts.turn))) rec.turn = Math.max(0, Math.floor(Number(opts.turn)))
  // priv 口径 = 本次回执**实际含** private / isolated 条（不是「本次调用允许私密」）。
  if (items.some((x) => x.c !== 'pub')) rec.priv = true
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
        // 兼容旧格式：旧回执的 p:true 不知道是 private 还是 isolated，按最严的 iso 处理（永不展示、不可投票）；
        // 只有公开条才保留标题，私密/隔离条的旧标题一律丢弃（不再落盘、不再返回）。
        const c = it.c === 'priv' || it.c === 'iso' ? it.c : (it.p === true ? 'iso' : 'pub')
        const row = { id: fid, layer: safeLayer(it.layer), c }
        if (c === 'pub' && typeof it.title === 'string') row.title = sanitizePreview(it.title, TITLE_MAX) || '（无标题）'
        if (it.v === 'ok' || it.v === 'miss') {
          row.v = it.v
          if (it.vs === 'self' || it.vs === 'manual') row.vs = it.vs
          if (it.vb === 'tool' || it.vb === 'auto') row.vb = it.vb
          if (typeof it.why === 'string' && it.why.trim()) row.why = sanitizePreview(it.why, 80)
        }
        if (it.hd === true) row.hd = true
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
    if (r.priv === true || items.some((x) => x.c !== 'pub')) rec.priv = true
    if (typeof r.sid === 'string' && r.sid.trim()) rec.sid = r.sid.trim().slice(0, 160)
    if (Number.isFinite(Number(r.turn)) && r.turn !== null && r.turn !== undefined) rec.turn = Math.max(0, Math.floor(Number(r.turn)))
    if (r.judge && typeof r.judge === 'object' && !Array.isArray(r.judge)) {
      const status = ['done', 'error', 'skipped'].includes(r.judge.status) ? r.judge.status : ''
      if (status) {
        rec.judge = {
          status,
          at: Math.max(0, Math.floor(Number(r.judge.at) || 0)),
          ...(typeof r.judge.via === 'string' ? { via: r.judge.via.slice(0, 24) } : {}),
          ...(typeof r.judge.provider === 'string' ? { provider: r.judge.provider.slice(0, 80) } : {}),
          ...(typeof r.judge.model === 'string' ? { model: r.judge.model.slice(0, 120) } : {}),
          ...(typeof r.judge.error === 'string' && r.judge.error ? { error: sanitizePreview(r.judge.error, 120) } : {}),
          ...(Number.isFinite(Number(r.judge.judged)) ? { judged: Math.max(0, Math.floor(Number(r.judge.judged))) } : {}),
        }
      }
    }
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
