/**
 * lib/injection-stats.mjs — 工作台只读「自动注入占用 / 召回概览」的纯函数（零依赖）
 *
 * 只服务自动回忆（agent/pre-step 里自动塞进上下文的那一小段记忆），不统计用户手调 mem_recall。
 * 每次自动回忆评估（通过跳过规则、真正跑了一次本地检索）记一个样本：
 *   · at          采样时间（ms）
 *   · items       本轮实际注入的记忆条数（事实 + 原话；0 = 未注入/空召回）
 *   · facts/raw   其中事实条数 / 原话条数
 *   · blockChars  注入块字符数（UTF-16 码元）：= renderAutoRecall 输出的整段文本长度，
 *                 含首行「可能相关的记忆，仅供参考：」与每条 `· [事实]/[原话] ` 轻量标签
 *   · blockBytes  注入块 UTF-8 字节数
 *   · bodyChars   纯记忆正文：各条截断后正文的 UTF-16 码元之和（不含提示行与标签）
 *   · tokens      注入块的本地确定性估算 token（不是真实 tokenizer，也不等于计费）
 *
 * 隐私边界：样本里只有数字与时间戳，绝不存注入正文、原始查询、事实 id/标题、会话 id。
 * 有界：只保留最近 STATS_MAX 个样本（滚动窗口），文件体积随样本数封顶。
 * 顺序：按写入顺序保存（旧 → 新），不按 at 重排（时钟回拨时新样本不会被当最旧淘汰）。
 *
 * 估算 token 规则（estimateTokens，本地、确定性、无依赖）：
 *   · 中日韩字符（汉字/假名/谚文）与全角/CJK 标点：每字 ≈ 1 token
 *   · 其余字符（ASCII 字母数字、半角符号、空白、换行）：每 4 个 ≈ 1 token（向上取整）
 *   · 只是量级参考，标「约/估算」，不声称等于任何模型的真实计费 token。
 */

export const STATS_MAX = 120

const safeInt = (v, max = 1e9) => {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(max, Math.floor(n))
}

/** 是否按「一字 ≈ 1 token」计的字符（CJK 汉字/假名/谚文 + 全角与 CJK 标点）。 */
function isCjkCodePoint(cp) {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK 统一表意文字
    (cp >= 0x3400 && cp <= 0x4dbf) || // 扩展 A
    (cp >= 0x20000 && cp <= 0x2ebef) || // 扩展 B–F
    (cp >= 0x3040 && cp <= 0x30ff) || // 平假名 / 片假名
    (cp >= 0xac00 && cp <= 0xd7af) || // 谚文音节
    (cp >= 0x3000 && cp <= 0x303f) || // CJK 标点
    (cp >= 0xff00 && cp <= 0xffef) // 全角字符
  )
}

/** 本地确定性 token 估算（见文件头规则）。非字符串按空串处理。 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : String(text ?? '')
  let cjk = 0
  let other = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0)
    if (isCjkCodePoint(cp)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

/** UTF-8 字节数（不依赖 Buffer，浏览器/Node 都能算）。 */
function utf8Bytes(s) {
  let n = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0)
    if (cp <= 0x7f) n += 1
    else if (cp <= 0x7ff) n += 2
    else if (cp <= 0xffff) n += 3
    else n += 4
  }
  return n
}

/**
 * 把一次自动回忆的结果量成样本（纯函数）。
 * @param {string} blockText  renderAutoRecall(hits) 的整段注入块；空召回传 ''。
 * @param {Array}  hits       实际注入的条目（{source:'facts'|'raw', text}）。
 * @param {number} [now]      采样时间（ms）。
 */
export function buildInjectionSample(blockText, hits, now = Date.now()) {
  const list = Array.isArray(hits) ? hits : []
  const block = list.length && typeof blockText === 'string' ? blockText : ''
  let facts = 0
  let raw = 0
  let bodyChars = 0
  for (const it of list) {
    if (!it || typeof it !== 'object') continue
    if (it.source === 'facts') facts += 1
    else if (it.source === 'raw') raw += 1
    bodyChars += String(it.text ?? '').length
  }
  const items = facts + raw
  return {
    at: safeInt(now, 4e12) || Date.now(),
    items,
    facts,
    raw,
    blockChars: block.length,
    blockBytes: utf8Bytes(block),
    bodyChars,
    tokens: estimateTokens(block),
  }
}

/** 宽容归一：坏形状/坏条目直接跳过，绝不抛错；样本数封顶 STATS_MAX（保留最新）。 */
export function normalizeInjectionStats(obj) {
  const list = obj && typeof obj === 'object' && Array.isArray(obj.samples) ? obj.samples : []
  const out = []
  for (const r of list) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const at = safeInt(r.at, 4e12)
    if (!at) continue
    const items = safeInt(r.items, 1e6)
    out.push({
      at,
      items,
      facts: Math.min(items, safeInt(r.facts, 1e6)),
      raw: Math.min(items, safeInt(r.raw, 1e6)),
      blockChars: safeInt(r.blockChars, 1e8),
      blockBytes: safeInt(r.blockBytes, 1e8),
      bodyChars: safeInt(r.bodyChars, 1e8),
      tokens: safeInt(r.tokens, 1e8),
    })
  }
  // 保持「写入顺序」（旧 → 新），不按 at 重排：系统时钟回拨时新样本也不会被当成最旧淘汰。
  // 只保留最近 STATS_MAX 条（淘汰最早写入的）。
  return { version: 1, samples: out.slice(-STATS_MAX) }
}

/** 追加一个样本（纯函数，返回新对象；窗口滚动，新样本直接追加到尾部，不重排）。 */
export function appendInjectionSample(obj, sample) {
  const cur = normalizeInjectionStats(obj)
  const fresh = normalizeInjectionStats({ samples: [sample] })
  const list = fresh.samples.length ? [...cur.samples, fresh.samples[0]] : cur.samples.slice()
  return { version: 1, samples: list.slice(-STATS_MAX) }
}

/**
 * 由滚动窗口算出工作台展示用的聚合量（纯函数）。
 * attempts = 窗口内自动回忆评估轮次（含未注入/空召回）；hits = 真正注入的轮次；empty = 未注入轮次。
 * hitRate = hits / attempts，是「自动注入率」：本轮实际注入了记忆的轮次占比（同会话已注入过的条目
 * 不重复注入，会记为未注入），不是「检索成功率」。
 * 体积/ token 均值只按「有注入的轮次」算（空召回没有注入块，不拉低均值）。
 */
export function computeInjectionStats(obj) {
  const { samples } = normalizeInjectionStats(obj)
  const attempts = samples.length
  const hitSamples = samples.filter((s) => s.items > 0)
  const hits = hitSamples.length
  const empty = attempts - hits
  const sum = (arr, k) => arr.reduce((a, s) => a + (Number(s[k]) || 0), 0)
  const avgOf = (arr, k) => (arr.length ? sum(arr, k) / arr.length : 0)
  const round = (v, d = 1) => {
    const p = 10 ** d
    return Math.round((Number(v) || 0) * p) / p
  }
  const blocks = hitSamples.map((s) => s.blockChars)
  const last = hitSamples.length ? hitSamples[hitSamples.length - 1] : null
  const maxBlock = blocks.length ? Math.max(...blocks) : 0
  const minBlock = blocks.length ? Math.min(...blocks) : 0
  return {
    sampled: attempts > 0,
    max: STATS_MAX,
    window: attempts,
    since: attempts ? samples[0].at : 0,
    until: attempts ? samples[attempts - 1].at : 0,
    attempts,
    hits,
    empty,
    hitRate: attempts ? round(hits / attempts, 4) : 0,
    avgBlockChars: round(avgOf(hitSamples, 'blockChars')),
    avgBlockBytes: round(avgOf(hitSamples, 'blockBytes')),
    avgBodyChars: round(avgOf(hitSamples, 'bodyChars')),
    avgTokens: Math.round(avgOf(hitSamples, 'tokens')),
    // 条数均值：事实 + 原话 = 总条数（先各自取 2 位小数，总数由两者相加得出，避免 2+0≠3 这类取整不自洽）
    avgFacts: round(avgOf(hitSamples, 'facts'), 2),
    avgRaw: round(avgOf(hitSamples, 'raw'), 2),
    avgItems: round(round(avgOf(hitSamples, 'facts'), 2) + round(avgOf(hitSamples, 'raw'), 2), 2),
    minBlockChars: minBlock,
    maxBlockChars: maxBlock,
    lastBlockChars: last ? last.blockChars : 0,
    lastBlockBytes: last ? last.blockBytes : 0,
    lastBodyChars: last ? last.bodyChars : 0,
    lastTokens: last ? last.tokens : 0,
    lastItems: last ? last.items : 0,
    lastAt: last ? last.at : 0,
    // 趋势：最多最近 30 个样本（旧 → 新），只含数值与时间，供前端画柱状小图
    trend: samples.slice(-30).map((s) => ({ at: s.at, items: s.items, blockChars: s.blockChars, tokens: s.tokens })),
  }
}
