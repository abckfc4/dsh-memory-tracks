/**
 * source-refs.mjs — 只读导入用的纯函数：文本哈希、会话短标签、内容解析、
 * 块 effectiveMessageIds 递归展开、bili 消息噪音过滤。
 *
 * 只依赖 node 内置模块，不碰数据库、不写文件。
 */
import { createHash } from 'node:crypto'

export function sha256Hex(input) {
  const h = createHash('sha256')
  h.update(input)
  return h.digest('hex')
}

/** 与 index.js 的 sidTag 保持同一规则：去 session- 前缀取前 8 个安全字符。 */
export function sidTag(sid) {
  const s = String(sid || '')
  const bare = s.startsWith('session-') ? s.slice('session-'.length) : s
  const tag = bare.replace(/[^\w.-]/g, '').slice(0, 8)
  return tag || s.replace(/[^\w.-]/g, '').slice(0, 8) || 'unknown'
}

/** raw 轨的说话人（who） ↔ bili 的 role 映射。 */
export const WHO_BY_ROLE = { user: '用户', assistant: '助手' }
export const ROLE_BY_WHO = { 用户: 'user', 助手: 'assistant' }

/**
 * bili 消息里不属于「对话正文」的噪音（memory-tracks raw 轨本来就不收这些）。
 * 与 index.js 的 RAW_TEXT_NOISE 保持同源；额外补上 bili 里见过的 user 注入消息。
 */
export const BILI_NOISE_PREFIXES = [
  '<system-reminder>',
  '===== 长期记忆',
  '[meow-memory-dream]',
  '[meow-memory-reflect]',
  'Time sampled while preparing',
  '[context-trim]',
  'The user changed the approval policy',
  'The approval policy changed',
  'Current runtime context',
  'The following instructions are ACTIVE',
  '可能相关的记忆，仅供参考',
  'You have produced this same output',
  '你是一个信息提炼员',
  '你是"记忆提炼工',
]

/** 是不是 raw 轨永远不会保存的噪音文本。 */
export function isNoiseText(text) {
  const t = String(text ?? '').trim()
  if (!t) return true
  for (const p of BILI_NOISE_PREFIXES) if (t.startsWith(p)) return true
  return false
}

/**
 * bili content.bytes 是 UTF-8 JSON：{id, role, contentType, text, wireIndex, ...}。
 * 解析失败返回 null（不抛）。
 */
export function parseBiliPayload(bytes) {
  if (bytes == null) return null
  try {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    const obj = JSON.parse(buf.toString('utf8'))
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

/** 取一条 bili text 消息的正文（去首尾空白，与 raw 轨 blocksToText().trim() 对齐）。 */
export function biliMessageText(payload) {
  if (!payload) return ''
  return String(payload.text ?? '').trim()
}

export const blockKey = (sessionId, blockId) => `${sessionId}\u0000${blockId}`

/**
 * 递归展开一个块的 effectiveMessageIds。
 *
 * 实测 bili 的 payload.effectiveMessageIds 语义（2033 块全量对账得出）：
 *   effective(block) = directMessageIds ∪ storedEffective(block) ∪ ⋃ effective(child)
 * 其中 storedEffective 是 bili 自己算过的完整集合（含 start_seq 边界消息等，
 * 仅靠 directMessageIds 会少）；子块同理。递归沿 directBlockIds 下钻，
 * 子块缺失或成环返回 null（调用方计为展开失败）。
 * 返回 { ids, missing, cycle }。
 */
export function expandEffectiveMessages(blockMap, sessionId, blockId) {
  const seen = new Set()
  const missing = []
  const cycle = []
  const walk = (bid) => {
    const key = blockKey(sessionId, bid)
    if (seen.has(key)) { cycle.push(bid); return null }
    const payload = blockMap.get(key)
    if (!payload) { missing.push(bid); return null }
    seen.add(key)
    const out = [...(payload.directMessageIds || []), ...(payload.effectiveMessageIds || [])]
    for (const child of payload.directBlockIds || []) {
      const sub = walk(child)
      if (sub === null) return null
      out.push(...sub)
    }
    seen.delete(key)
    return out
  }
  const ids = walk(blockId)
  return { ids, missing, cycle }
}

/** 同 session 内按顺序比较两个 id 列表（集合相同但顺序不同也算匹配，用于对账）。 */
export function sameIdSet(a, b) {
  const A = Array.isArray(a) ? a : []
  const B = Array.isArray(b) ? b : []
  if (A.length !== B.length) return false
  const set = new Set(A)
  if (set.size !== A.length) return false
  for (const x of B) if (!set.has(x)) return false
  return true
}
