/**
 * lib/usefulness.mjs — 事实使用反馈的轻量校准（纯函数，零依赖）
 *
 * mem_recall_used 记下 usedOk / usedMiss（新数据在 facts-usage.json，旧数据可能在 facts 行内）。
 * 这里只做一件事：把这份反馈折算成有界的排序系数，让「真帮上忙」的事实下次稍微靠前，
 * 「没帮上」的稍微靠后；从没反馈过的保持 1.0，顺序与改动前逐项一致。
 *
 *   ok      = max(0, usedOk) + max(0, legacyUsedOk)
 *   miss    = max(0, usedMiss) + max(0, legacyUsedMiss)
 *   utility = (ok + 2) / (ok + miss + 4)      // 先验 4 次、中性 0.5；无反馈 = 0.5
 *   factor  = 0.9 + 0.2 * utility             // 永远在 [0.9, 1.1]
 *   adjustedScore = rawScore * factor         // 无反馈 factor 恰为 1.0
 *
 * 边界：负数、非数（字符串/NaN/Infinity/null/undefined）一律按 0；hits 不参与；
 * 只影响事实轨召回的排序，不改事实内容、层、时间、重要度或有效状态。
 */

/** 把计数安全归一为非负有限数：负数、非数、非有限数都按 0。 */
export function safeCount(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** 保留最多 4 位小数（用于对外展示与排序系数，避免浮点尾巴）。 */
export function round4(v) {
  return Math.round((Number(v) || 0) * 1e4) / 1e4
}

/**
 * 计算一条事实的使用校准。
 * @param {object|null|undefined} fact  事实行（兼容行内旧字段 usedOk / usedMiss）
 * @param {object|null|undefined} usage facts-usage.json 中该 id 的记录
 * @returns {{usedOk:number, usedMiss:number, evidenceTotal:number, utility:number, factor:number}}
 */
export function usefulnessCalibration(fact, usage) {
  const ok = safeCount(usage && usage.usedOk) + safeCount(fact && fact.usedOk)
  const miss = safeCount(usage && usage.usedMiss) + safeCount(fact && fact.usedMiss)
  const evidenceTotal = ok + miss
  const utilityExact = (ok + 2) / (ok + miss + 4)
  const factorExact = 0.9 + 0.2 * utilityExact
  return {
    usedOk: ok,
    usedMiss: miss,
    evidenceTotal,
    utility: round4(utilityExact),
    factor: round4(factorExact),
  }
}

/** 只要排序系数：无反馈时恰为 1。 */
export function usefulnessFactor(fact, usage) {
  const ok = safeCount(usage && usage.usedOk) + safeCount(fact && fact.usedOk)
  const miss = safeCount(usage && usage.usedMiss) + safeCount(fact && fact.usedMiss)
  return 0.9 + 0.2 * ((ok + 2) / (ok + miss + 4))
}

/**
 * 原始相关分 × 使用反馈系数。无反馈（factor=1）时原样返回；factor 非法按 1。
 */
export function calibratedScore(rawScore, factor) {
  const r = Number(rawScore) || 0
  const f = typeof factor === 'number' && Number.isFinite(factor) ? factor : 1
  return f === 1 ? r : r * f
}

/**
 * 有界、确定的重排：按 rawScore × factor 降序；分数相同保持原相对顺序（稳定排序，Node ≥22 的 sort 本就稳定，
 * 这里再显式用原下标兜底，避免任何环境下抖动）。
 * @param {Array<{rawScore:number, factor?:number}>} items
 * @returns {Array} 新数组，不改入参
 */
export function rerankByUsefulness(items) {
  return items
    .map((it, i) => ({ it, i, key: calibratedScore(it && it.rawScore, it && it.factor) }))
    .sort((a, b) => (b.key - a.key) || (a.i - b.i))
    .map((x) => x.it)
}
