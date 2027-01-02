/**
 * owner-engine.mjs — 路线 A：单 owner 压缩引擎（CompactionEngine 原型）
 *
 * 设计依据：OWNER-SWITCH-20261219.md §2.2 / §2.3。
 *   - 仅在 memory-tracks 配置 owner:true 时由 index.js 调用 installOwnerEngine() 挂载；
 *   - 挂载即成为 ctx.compaction（宿主 CompactionEngine 的 Service 座位，每个 context 只有一个）；
 *     已有其它实现、或检测到 billion-context 活跃 → 抛错拒绝启动 owner 模式（不抢座位）。
 *   - 自动触发接线（agent/pre-step pressure；0.4 起用 agent/request-finish，旧宿主用 agent/request-error）由本引擎自带：
 *     宿主核心不代劳（compaction-basic 的接线在它自己的插件里，被 disabled 后触发也消失）。
 *   - 摘要优先用 memory-tracks trace blocks（active 且完全覆盖区间），否则 ctx.llm.stream 现场摘要
 *     （purpose:'compaction' 非空，会被 memory-tracks 自己的 shadow 观察器忽略）。
 *   - 落盘语义按宿主 region.ts：compaction/start → compaction/summary → user/message(surfaceOp replace)
 *     → compaction/end；失败只留 log-only 的 error 链（compaction/end.error），不写半截 surface。
 *   - 不碰 system 节点与首条 user 段；区间边界 tool 配对平衡（toolPairingBalancedBefore/After）。
 *
 * 依赖解析：宿主包（@deepseek-ai/dsh-compaction、@deepseek-ai/dsh-llm）不在 profile node_modules 里，
 * 在 DSH 安装目录的 node_modules 下。这里用 createRequire（Node 22.12+/24 支持 require(esm)）同步解析，
 * 候选顺序：env DSH_HOST_NODE_MODULES → 正常模块解析（宿主 loader 拦截生效时）→ 从 process.execPath /
 * process.argv[1] / ctx.baseUrl / 插件自身目录逐级向上找 node_modules/@deepseek-ai/dsh-compaction。
 * 解析不到就明确报错，不降级成“假 owner”。
 */
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTraceMessageIndexReader, messageText, sha256Text } from './source-shadow.mjs'

/** 专属引擎名：出现在工作台、日志与诊断里，不再借用官方的“compact / owner”称呼。 */
export const OWNER_ENGINE_NAME = '留页'
export const OWNER_ENGINE_LABEL = `${OWNER_ENGINE_NAME}压缩引擎`
export const DEFAULT_OWNER_KEEP_TURNS = 6

// 调试开关：设置 DSH_OWNER_DEBUG=<文件路径> 时把 owner 引擎的决策点逐条追加写盘；不设时零开销。
const DEBUG_LOG = process.env.DSH_OWNER_DEBUG || ''
function dbg(msg) {
  if (!DEBUG_LOG) return
  try {
    const line = typeof msg === 'string' ? msg : JSON.stringify(msg)
    appendFileSync(DEBUG_LOG, `${new Date().toISOString()} ${line}\n`)
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ 宿主模块解析

const COMPACTION_PKG = '@deepseek-ai/dsh-compaction'
const LLM_PKG = '@deepseek-ai/dsh-llm'

/**
 * DSH 0.4 用 agent/request-finish 取代 agent/request-error，并改了自动压缩的压力口径。
 * 0.4.0 的所有预发布版本都晚于 0.4.0-0；以宿主包版本选择接线，保留 0.3 及更早宿主的运行路径。
 */
export function usesRequestFinish(hostOrVersion) {
  const version = typeof hostOrVersion === 'string' ? hostOrVersion : hostOrVersion?.hostVersion
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version || '').trim())
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 0 || (major === 0 && minor >= 4)
}

export function loadFromPkgJson(pkgJsonPath) {
  try {
    const req = createRequire(pkgJsonPath)
    const compaction = req(COMPACTION_PKG)
    const llm = req(LLM_PKG)
    if (!compaction || typeof compaction.CompactionEngine !== 'function') return null
    if (typeof compaction.ManualCompactionError !== 'function') return null
    if (typeof compaction.compactCheckpointSource !== 'function') return null
    if (typeof compaction.toolPairingBalancedBefore !== 'function') return null
    if (typeof compaction.toolPairingBalancedAfter !== 'function') return null
    if (!llm || typeof llm.createUserMessage !== 'function') return null
    // m-8：session 相关包全部可选。owner 引擎运行期只用 agent.session，不直接依赖 Session 类；
    // 只有测试需要 Session 构造器（0.2.x 在 @deepseek-ai/dsh-session，0.3 起在
    // @deepseek-ai/dsh-session-store + @deepseek-ai/dsh-session-data）。
    // 任一解析不到都不影响引擎加载（不再因为 dsh-session 不可解析而整个宿主解析失败）。
    const optionalRequire = (name) => { try { return req(name) } catch { return null } }
    let session = optionalRequire('@deepseek-ai/dsh-session')
    const sessionStore = optionalRequire('@deepseek-ai/dsh-session-store')
    const sessionData = optionalRequire('@deepseek-ai/dsh-session-data')
    if (session && typeof session.Session === 'function') {
      // 0.2.x：Session 与 SessionId 同包
    } else if (sessionStore && typeof sessionStore.Session === 'function') {
      session = { ...(session || {}), Session: sessionStore.Session }
    }
    let hostVersion = ''
    try {
      const pj = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
      if (pj && typeof pj.version === 'string') hostVersion = pj.version
    } catch { /* ignore */ }
    return { compaction, llm, session, sessionStore, sessionData, pkgJsonPath, hostVersion }
  } catch {
    return null
  }
}

/** 宿主接口能力清单：owner 引擎运行期真正用到的宿主导出。探测失败返回缺失项，供 fail-soft 状态报告。 */
export function probeHostCapabilities(host) {
  const need = [
    ['compaction.CompactionEngine', typeof host?.compaction?.CompactionEngine === 'function'],
    ['compaction.ManualCompactionError', typeof host?.compaction?.ManualCompactionError === 'function'],
    ['compaction.compactCheckpointSource', typeof host?.compaction?.compactCheckpointSource === 'function'],
    ['compaction.toolPairingBalancedBefore', typeof host?.compaction?.toolPairingBalancedBefore === 'function'],
    ['compaction.toolPairingBalancedAfter', typeof host?.compaction?.toolPairingBalancedAfter === 'function'],
    ['compaction.CompactionId', typeof host?.compaction?.CompactionId === 'function'],
    ['llm.createUserMessage', typeof host?.llm?.createUserMessage === 'function'],
    ['llm.BlockAssembler', typeof host?.llm?.BlockAssembler === 'function'],
    ['llm.errorChain', typeof host?.llm?.errorChain === 'function'],
    ['llm.LlmError', typeof host?.llm?.LlmError === 'function'],
    ['llm.CONTEXT_WINDOW_EXCEEDED_CODE', typeof host?.llm?.CONTEXT_WINDOW_EXCEEDED_CODE === 'string'],
  ]
  const missing = need.filter(([, ok]) => !ok).map(([n]) => n)
  return { compatible: missing.length === 0, missing, hostVersion: host?.hostVersion || '' }
}

function candidatePkgJsons(hints = {}) {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  const fromRoot = (root) => {
    if (!root) return
    const r = resolve(root)
    // root 可以是 node_modules 本身，也可以是它的父目录
    if (existsSync(join(r, '@deepseek-ai', 'dsh-compaction', 'package.json'))) {
      push(join(r, '@deepseek-ai', 'dsh-compaction', 'package.json'))
    }
    push(join(r, 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    push(join(r, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    push(join(r, 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    // Electron 打包安装（Windows/Linux 的 resources/app.asar 与 asar.unpacked）：从可执行文件目录自动发现，不写死安装盘符。
    push(join(r, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    push(join(r, 'resources', 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    push(join(r, '..', 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
    push(join(r, '..', 'Resources', 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-compaction', 'package.json'))
  }
  // 1) 显式 env / 调用方 hint
  if (process.env.DSH_HOST_NODE_MODULES) fromRoot(process.env.DSH_HOST_NODE_MODULES)
  if (hints.hostRoot) fromRoot(hints.hostRoot)
  // 2) 正常解析（DSH loader 的 runtime interception 生效时可用）
  try {
    const req = createRequire(import.meta.url)
    const p = req.resolve(`${COMPACTION_PKG}/package.json`)
    if (p) push(p)
  } catch { /* 忽略，继续找安装目录 */ }
  // 3) 从若干起点逐级向上找
  const starts = []
  try { starts.push(dirname(process.execPath)) } catch {}
  try { if (process.argv[1]) starts.push(dirname(process.argv[1])) } catch {}
  try { starts.push(dirname(fileURLToPath(import.meta.url))) } catch {}
  if (hints.baseUrl && typeof hints.baseUrl === 'string' && hints.baseUrl.startsWith('file:')) {
    try { starts.push(dirname(fileURLToPath(hints.baseUrl))) } catch {}
  }
  for (const start of starts) {
    let dir = resolve(start)
    for (let i = 0; i < 12; i += 1) {
      fromRoot(dir)
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return out
}

let cachedHost = null
let cachedKey = ''

/**
 * 解析宿主模块（@deepseek-ai/dsh-compaction / dsh-llm）。同步、带缓存。
 * @param {{hostRoot?: string, baseUrl?: string}} [hints]
 * @returns {{compaction: object, llm: object, pkgJsonPath: string} | null}
 */
export function loadHostModules(hints = {}) {
  const key = JSON.stringify({ env: process.env.DSH_HOST_NODE_MODULES || '', hostRoot: hints.hostRoot || '', baseUrl: hints.baseUrl || '' })
  if (cachedHost && cachedKey === key) return cachedHost
  for (const p of candidatePkgJsons(hints)) {
    if (!existsSync(p)) continue
    const mod = loadFromPkgJson(p)
    if (mod) {
      cachedHost = mod
      cachedKey = key
      return mod
    }
  }
  return null
}

// ------------------------------------------------------------------ 小工具

function svc(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const v = ctx.get(name)
      if (v !== undefined && v !== null) return v
    }
  } catch { /* ignore */ }
  try { return ctx ? ctx[name] : undefined } catch { return undefined }
}

function peekService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const v = ctx.get(name, false)
      if (v !== undefined && v !== null) return v
    }
  } catch { /* ignore */ }
  try {
    if (ctx && ctx.reflect && typeof ctx.reflect.get === 'function') {
      const v = ctx.reflect.get(name, false)
      if (v !== undefined && v !== null) return v
    }
  } catch { /* ignore */ }
  return undefined
}

function deepEqualJson(a, b) {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => deepEqualJson(x, b[i]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqualJson(a[k], b[k]))
}

function logWarn(logger, msg) {
  try { logger?.warn?.(msg) } catch { /* ignore */ }
}
function logInfo(logger, msg) {
  try { logger?.info?.(msg) } catch { /* ignore */ }
}

// ------------------------------------------------------------------ 摘要 framing（照抄宿主 summarizer.ts 语义）

const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  `- If the conversation already contains a ${SUMMARY_OPEN_TAG} block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.`,
].join('\n')

/** 与宿主 frameSummary 同形：前言 + <compacted-summary> 包裹。 */
function frameSummary(summary) {
  return [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
  ]
}

// ------------------------------------------------------------------ trace blocks 摘要源

const TRACE_BLOCKS_FILE = 'blocks.jsonl'

export function createTraceBlockReader(traceDir) {
  let cacheKey = ''
  let cache = new Map() // session_id -> [{ id, ord, tier, ids:Set, summary }]
  const read = () => {
    const file = join(String(traceDir || ''), TRACE_BLOCKS_FILE)
    let st = null
    try { st = statSync(file) } catch { return cache }
    const key = `${st.mtimeMs}:${st.size}`
    if (key === cacheKey) return cache
    const bySession = new Map()
    let txt = ''
    try { txt = readFileSync(file, 'utf8') } catch { return cache }
    for (const line of txt.split('\n')) {
      const s = line.trim()
      if (!s) continue
      let b = null
      try { b = JSON.parse(s) } catch { continue }
      if (!b || typeof b !== 'object' || b.active !== true) continue
      const sid = String(b.session_id ?? '')
      if (!sid) continue
      const ids = Array.isArray(b.effective_msg_ids) ? b.effective_msg_ids.map(String) : []
      const summary = typeof b.summary === 'string' ? b.summary.trim() : ''
      if (!ids.length || !summary) continue
      let arr = bySession.get(sid)
      if (!arr) { arr = []; bySession.set(sid, arr) }
      arr.push({ id: String(b.block_id ?? ''), ord: Number(b.ord) || 0, tier: Number(b.tier) || 0, ids: new Set(ids), summary })
    }
    for (const arr of bySession.values()) arr.sort((a, b) => a.ord - b.ord || a.tier - b.tier)
    cacheKey = key
    cache = bySession
    return cache
  }
  return read
}

/**
 * M-2：从「完全落在区间内」的 active 块中选非重叠覆盖集。
 *   - tier 从高到低（tier2 先）贪心；同 tier 按 ord 升序先到先得（覆盖 id 多者优先由排序保证：
 *     tier 降序 → ord 升序；同 tier 同 ord 时按覆盖 id 数降序）；
 *   - 与已选块有 id 交集的块跳过（不再重复计入摘要）；
 *   - 返回 { picked, covered } 或 null（无法用非重叠集合覆盖 rangeIds 的全部 id）。
 *   - RISK-2：picked 按消息/区间的时间顺序（ord 升序）返回，不按 tier 优先级排——选块可以 tier 优先，
 *     但输出摘要与 blockIds 必须是「前段在前、后段在后」。
 * @param {Array<{id:string,ord:number,tier:number,ids:Set<string>,summary:string}>} inside
 * @param {Set<string>} rangeIds
 */
export function selectNonOverlappingBlocks(inside, rangeIds) {
  const ordered = [...inside].sort((a, b) => (b.tier - a.tier) || (a.ord - b.ord) || (b.ids.size - a.ids.size) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const picked = []
  const covered = new Set()
  for (const b of ordered) {
    let overlap = false
    for (const id of b.ids) if (covered.has(id)) { overlap = true; break }
    if (overlap) continue
    picked.push(b)
    for (const id of b.ids) covered.add(id)
  }
  for (const id of rangeIds) if (!covered.has(id)) return null
  picked.sort((a, b) => (a.ord - b.ord) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { picked, covered }
}

/**
 * 尝试用 trace blocks 生成摘要：要求该 session 的 active 块**完全落在区间内**（effective_msg_ids ⊆ 区间消息 id）
 * 且能用**非重叠覆盖集**完整覆盖区间全部消息 id。任一不满足返回 null（调用方回退到 LLM 现场摘要）。
 *
 * M-1：DSH 消息 id 是 UUID，bili 的 effective_msg_ids 是 `h_<hex>` 哈希 id，两者 id 空间不同。
 *   - 先试 id 直击（测试/混有 UUID 的会话）；
 *   - 否则走文本映射：与 source-shadow 同口径（messageText + sha256Text）查 trace/msg-index.json 的
 *     (role, text_sha256) 桶，唯一命中才映射到 bili msg_id；
 *   - 任一区间消息映射不出（或文本映射有歧义）→ 返回 null 回退 LLM（保持「完全覆盖」语义）。
 * @param {() => Map<string, Array>} traceReader createTraceBlockReader 的返回值
 * @param {() => Map<string, Map<string, string[]>>} [msgIndexReader] createTraceMessageIndexReader 的返回值
 */
export function traceSummaryFor(traceReader, session, shadowedSeqs, msgIndexReader) {
  const sid = String(session.id)
  const blocks = traceReader().get(sid) || []
  if (!blocks.length) return null

  const allBlockIds = new Set()
  for (const b of blocks) for (const id of b.ids) allBlockIds.add(id)

  // 收集区间消息：先看 id 是否直击 blocks（UUID 直击）；不直击的走文本映射
  const msgs = []
  for (const seq of shadowedSeqs) {
    const ev = session.eventAt(seq)
    if (!ev) return null
    const msg = session.deriveEventMessage(ev)
    if (!msg) continue
    msgs.push(msg)
  }
  if (!msgs.length) return null

  const anyIdHit = msgs.some((m) => m && m.id != null && allBlockIds.has(String(m.id)))
  const msgIdx = anyIdHit ? null : (msgIndexReader ? msgIndexReader().get(sid) : null) || null

  const rangeIds = new Set()
  for (const msg of msgs) {
    const rawId = msg && msg.id != null ? String(msg.id) : ''
    if (rawId && allBlockIds.has(rawId)) { rangeIds.add(rawId); continue }
    if (!msgIdx) return null // 有消息 id 不在 blocks 里，且没有可用文本索引 → 无法完整覆盖
    const role = String(msg.role || '')
    const { text, nonText } = messageText(msg.content)
    // 低-trace-nontext：含 image 等非 text 块的消息不参与文本映射（msg-index 只索引纯文本），
    // 即使 msg-index 有同 (role, text_sha256) 的唯一候选也不映射 → 回退 LLM，避免摘要丢失非文本内容。
    if (nonText) return null
    if (!text || !text.length) return null
    const cands = msgIdx.get(`${role}\u0000${sha256Text(text)}`) || []
    if (cands.length !== 1) return null // 歧义或未命中 → 回退 LLM
    rangeIds.add(cands[0])
  }
  if (!rangeIds.size) return null

  const inside = blocks.filter((b) => [...b.ids].every((id) => rangeIds.has(id)))
  if (!inside.length) return null
  const selection = selectNonOverlappingBlocks(inside, rangeIds)
  if (selection === null) return null
  const picked = selection.picked
  const text = picked.map((b) => b.summary).join('\n\n').trim()
  if (!text) return null
  return {
    summary: [{ type: 'text', text }],
    provider: 'memory-tracks',
    model: 'trace-blocks',
    blockIds: picked.map((b) => b.id).filter(Boolean),
  }
}

// ------------------------------------------------------------------ 现场 LLM 摘要

// 0.3 起 session.toolHistory() 读取 sessionData 上由 SessionStore 注册的 "toolHistory" 状态，
// 未经过 SessionStore 的独立 Session（如单测里的 ArraySessionData）会抛 SESSION_STATE_UNREGISTERED。
// 读不到就当没有工具历史（与 0.2.x 首次 request/header 之前的行为一致），不让摘要整体失败。
function readToolHistory(session) {
  if (typeof session?.toolHistory !== 'function') return undefined
  try { return session.toolHistory() } catch { return undefined }
}

/** 完整路由校验（对齐宿主 completeRoute）：provider/model 均为非空字符串才有效。 */
function completeRoute(route) {
  const provider = route && route.provider
  const model = route && route.model
  if (typeof provider !== 'string' || provider.length === 0) return undefined
  if (typeof model !== 'string' || model.length === 0) return undefined
  return { provider, model }
}

/**
 * 中-route：已回答路由（answered route）——日志里最后一条 assistant/message 的
 * event.data.message.source 的 provider/model，对齐宿主 compaction-basic 的
 * compactionAnsweredRoute 投影语义（宿主投影在 owner 模式下被禁用，这里直接从 session 日志取）。
 *   - 兼容 0.2.x / 0.3 / 测试里的 ArraySessionData：优先 snapshotEvents()，否则逆序 eventAt(seq)；
 *   - 没有 assistant/message（或 source 不完整）→ undefined。
 */
function answeredRoute(session) {
  let events
  try {
    if (typeof session?.snapshotEvents === 'function') {
      events = session.snapshotEvents()
    } else if (typeof session?.eventAt === 'function' && Number.isFinite(Number(session?.seq))) {
      events = []
      for (let seq = Number(session.seq) - 1; seq >= 0; seq -= 1) {
        const ev = session.eventAt(seq)
        if (ev) events.push(ev)
      }
    }
  } catch { events = undefined }
  if (!Array.isArray(events)) return undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (!ev || ev.type !== 'assistant/message') continue
    const source = ev.data && ev.data.message && ev.data.message.source
    const route = completeRoute(source)
    if (route) return route
  }
  return undefined
}

async function resolveSummaryWindow(llm, target, signal) {
  if (!llm || typeof llm.resolveModelInfo !== 'function') return null
  try {
    const info = await llm.resolveModelInfo(target.provider, target.model, signal)
    const cw = Number(info?.context?.contextWindow)
    const dm = Number(info?.defaultMaxTokens)
    return {
      contextWindow: Number.isFinite(cw) && cw > 0 ? cw : undefined,
      defaultMaxTokens: Number.isFinite(dm) && dm > 0 ? Math.floor(dm) : undefined,
    }
  } catch { return null }
}

/** 0.4 LlmRuntime 会按输入占用的窗口下调真实输出上限；摘要这边先按同一保守公式请求，避免账面值虚高。 */
function fittedSummaryCap(requested, contextWindow, inputTokens) {
  const room = contextWindow - inputTokens
  const fitted = Math.min(requested, Math.floor(room - Math.min(32768, room / 4)))
  return Math.max(Math.min(1024, requested), fitted)
}

/** 估算一组消息 + 工具 schema + toolHistory 的输入 token（用宿主 token meter 的启发式）。 */
function estimateInputTokens(meter, messages, tools, toolHistory) {
  let t = 0
  if (meter && typeof meter.estimateMessage === 'function') {
    for (const m of messages) { try { t += Number(meter.estimateMessage(m)) || 0 } catch { /* ignore */ } }
  } else {
    try { t += Math.ceil(JSON.stringify(messages).length / 4) } catch { /* ignore */ }
  }
  if (tools !== undefined) { try { t += Math.ceil(JSON.stringify(tools).length / 4) + 4 } catch { /* ignore */ } }
  if (toolHistory !== undefined) { try { t += Math.ceil(JSON.stringify(toolHistory).length / 4) + 4 } catch { /* ignore */ } }
  return t
}

/** 单条消息的估算 token（同 estimateInputTokens 口径）。 */
function estimateOneMessage(meter, message) {
  if (meter && typeof meter.estimateMessage === 'function') {
    try { return Number(meter.estimateMessage(message)) || 0 } catch { /* ignore */ }
  }
  try { return Math.ceil(JSON.stringify(message).length / 4) } catch { return 0 }
}

/** 单条消息超过预算时，按比例截断 text 块（保留开头），保证滚动摘要每段能装下。 */
function shrinkMessageToBudget(meter, message, budgetTokens) {
  if (budgetTokens <= 0 || estimateOneMessage(meter, message) <= budgetTokens) return message
  const content = Array.isArray(message?.content) ? message.content : null
  if (!content) return message
  const texts = content.filter((b) => b && b.type === 'text')
  if (!texts.length) return message
  const totalChars = texts.reduce((n, b) => n + String(b.text || '').length, 0)
  if (totalChars <= 0) return message
  // 粗略按字符比例缩减到预算的 80%，至少保留 200 字符
  const targetChars = Math.max(200, Math.floor(totalChars * 0.8 * (budgetTokens / Math.max(1, estimateOneMessage(meter, message)))))
  const perBlock = Math.max(1, Math.floor(targetChars / texts.length))
  const newContent = content.map((b) => {
    if (!b || b.type !== 'text') return b
    const t = String(b.text || '')
    const keep = Math.min(t.length, perBlock)
    return keep < t.length ? { ...b, text: `${t.slice(0, keep)}\n…[truncated ${t.length - keep} chars for summarization budget]` } : b
  })
  return { ...message, content: newContent }
}

/**
 * RISK-1：判断一条消息是否是「带 tool-call 的 assistant 消息」。
 * 这种消息与其后紧随的 tool result 消息必须留在同一段 LLM 调用里（配对平衡），不能按预算切开。
 */
function isToolCallMessage(m) {
  if (!m || m.role !== 'assistant' || !Array.isArray(m.content)) return false
  return m.content.some((b) => b && b.type === 'tool-call')
}

/**
 * 把消息列表切成「原子单元」：带 tool-call 的 assistant 消息 + 其后连续的所有 role==='tool' 消息
 * 合成一个单元（不可拆）；其余消息各自成单元。
 */
function toAtomicUnits(messages) {
  const units = []
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]
    if (isToolCallMessage(m)) {
      const unit = [m]
      let j = i + 1
      while (j < messages.length && messages[j] && messages[j].role === 'tool') {
        unit.push(messages[j])
        j += 1
      }
      units.push(unit)
      i = j - 1
      continue
    }
    units.push([m])
  }
  return units
}

/** 单元内所有消息合计的估算 token。 */
function estimateUnitTokens(meter, unit) {
  let t = 0
  for (const m of unit) t += estimateOneMessage(meter, m)
  return t
}

/**
 * 单元超过段预算时按预算裁剪（保持配对完整：只缩 text 块，不丢消息）：
 * 给单元内每条消息按 token 占比分配预算，逐条 shrinkMessageToBudget。
 * 无法再缩（非 text 内容）时原样返回，由上层按单个单元成段（不破配对）。
 */
function shrinkUnitToBudget(meter, unit, budgetTokens) {
  const total = estimateUnitTokens(meter, unit)
  if (budgetTokens <= 0 || total <= budgetTokens) return unit
  const shrunk = unit.map((m) => {
    const t = estimateOneMessage(meter, m)
    const share = Math.max(1, Math.floor((budgetTokens * t) / Math.max(1, total)))
    return shrinkMessageToBudget(meter, m, share)
  })
  return shrunk
}

/**
 * 把消息列表按预算切成若干段（从最旧开始），保证每段估算不超过 budgetTokens。
 * RISK-1：只在安全边界切组——带 tool-call 的 assistant 消息与其后续 tool result 视为同一原子单元，
 * 单元整体放进某一段（或单独成段），绝不把 tool-call 和它的 tool-result 分开。
 */
function splitMessagesByBudget(meter, messages, budgetTokens) {
  const units = toAtomicUnits(messages)
  const groups = []
  let cur = []
  let curTokens = 0
  const pushUnit = (unit) => {
    for (const m of unit) cur.push(m)
  }
  for (const rawUnit of units) {
    let unit = rawUnit
    let unitTokens = estimateUnitTokens(meter, unit)
    if (unitTokens > budgetTokens) {
      // 单个超大单元：按预算成对裁剪（不拆配对）；裁剪后仍超则单独成段（保持配对完整）
      unit = shrinkUnitToBudget(meter, unit, budgetTokens)
      unitTokens = estimateUnitTokens(meter, unit)
    }
    if (cur.length && curTokens + unitTokens > budgetTokens) {
      groups.push(cur)
      cur = []
      curTokens = 0
    }
    pushUnit(unit)
    curTokens += unitTokens
    if (curTokens >= budgetTokens) {
      // 单个超预算单元独占一段后立即收段，避免把后续消息硬塞进已超预算的段
      groups.push(cur)
      cur = []
      curTokens = 0
    }
  }
  if (cur.length) groups.push(cur)
  return groups
}

/**
 * B-2：摘要调用的窗口感知执行器。
 *   - 调摘要前用 resolveModelInfo(摘要目标) 取窗口，用 token meter 估算 input 的 token 量；
 *   - 超窗则先降级：去掉 tools/toolHistory → 仍超则从最旧开始分段滚动摘要（段预算 = 可用窗口的 60%）；
 *   - 收到 CONTEXT_WINDOW_EXCEEDED 时把分段预算减半（等价于区间减半）重试一次；
 *   - M-3：收到 MAX_TOKENS 时用 2× 输出上限重试一次（不超过目标模型输出上限 / 窗口的一半）；
 *   - 失败错误信息带估算 token 与目标窗口；失败仍不写 surface（由上层事务保证）。
 */
async function summarizeWithLlm({ ctx, host, input, agent, signal, config, meter }) {
  const llm = svc(ctx, 'llm')
  if (!llm || typeof llm.stream !== 'function') {
    // m-2：不再回退 host.llm（那是模块命名空间，没有 stream）；缺失时抛明确错误
    throw new Error('owner compaction: ctx.llm service is unavailable (no llm.stream); cannot summarize with LLM')
  }
  const modernOutputCap = usesRequestFinish(host)
  const session = agent.session
  const latest = session.requestHeader?.()?.config
  const configured = config.summarizationProvider && config.summarizationModel
    ? { provider: config.summarizationProvider, model: config.summarizationModel }
    : undefined
  const agentTarget = agent?.options?.provider && agent?.options?.model
    ? { provider: agent.options.provider, model: agent.options.model }
    : undefined
  // 中-route：对齐宿主 conversationTarget —— 显式配置最高；否则优先「已回答路由」（最后一条 assistant/message 的
  // source），其次 requestHeader.config（routedTarget），再其次 agent.options。已回答路由已接受过这段历史，
  // 摘要走它能复用前缀缓存；requestHeader 是下一步要发的路由，可能还没回答过。
  const answered = answeredRoute(session)
  const routed = completeRoute(latest)
  const target = configured || answered || routed || completeRoute(agentTarget)
  if (!target || !target.provider || !target.model) {
    throw new Error('owner compaction: no provider/model available for summarization')
  }
  const instructionMessage = { role: 'user', content: [{ type: 'text', text: COMPACTION_INSTRUCTION }] }
  const toolHistory = readToolHistory(session)
  const windowInfo = await resolveSummaryWindow(llm, target, signal)
  const contextWindow = windowInfo?.contextWindow
  const modelMaxTokens = windowInfo?.defaultMaxTokens

  // 输出上限：config.summaryMaxTokens（默认 32768，见 installOwnerEngine），再受目标模型输出上限与窗口一半约束
  let maxTokens = Math.max(1, Math.floor(Number(config.summaryMaxTokens) || 32768))
  if (modelMaxTokens !== undefined) maxTokens = Math.min(maxTokens, modelMaxTokens)
  if (contextWindow !== undefined) maxTokens = Math.min(maxTokens, Math.max(1, Math.floor(contextWindow / 2)))

  const callOnce = async (messages, tools, toolHistoryArg, maxTokensArg) => {
    const options = {
      provider: target.provider,
      model: target.model,
      messages,
      ...(toolHistoryArg === undefined ? {} : { toolHistory: toolHistoryArg }),
      ...(tools === undefined ? {} : { tools: [...tools] }),
      maxTokens: maxTokensArg,
      sessionId: session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    const assembler = new host.llm.BlockAssembler()
    for await (const chunk of llm.stream(options)) assembler.push(chunk)
    const finish = assembler.finish
    if (finish && finish.kind === 'max-tokens') {
      const estMax = estimateInputTokens(meter, messages, tools, toolHistoryArg)
      const err = new Error(`owner compaction: summarization truncated at the token cap (maxTokens=${maxTokensArg}, estimated input ~${estMax} tokens, target window ${contextWindow ?? 'unknown'})`)
      err.code = 'MAX_TOKENS'
      err.estimatedInputTokens = estMax
      err.maxTokens = maxTokensArg
      err.requestedMaxTokens = maxTokensArg
      const actualCap = Number(finish.maxTokens)
      if (Number.isFinite(actualCap) && actualCap > 0) {
        err.actualMaxTokens = actualCap
        err.message += `; runtime lowered request cap to ${actualCap}`
      }
      throw err
    }
    if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
      const failure = finish.failure
      const est = estimateInputTokens(meter, messages, tools, toolHistoryArg)
      const err = new Error(`owner compaction: summarization finished with ${finish.kind}${failure ? `: ${failure.message || failure.code || JSON.stringify(failure)}` : ''} (estimated input ~${est} tokens, target window ${contextWindow ?? 'unknown'}, maxTokens=${maxTokensArg})`)
      if (failure && failure.code) err.code = failure.code
      err.estimatedInputTokens = est
      err.targetContextWindow = contextWindow
      throw err
    }
    const rawOutput = assembler.blocks()
    // m-3：对齐宿主 UNSUPPORTED_CONTENT —— 摘要输出出现 image 等非 text 块时抛错（reasoning 块静默丢弃，与宿主 filter 一致）
    const bad = rawOutput.find((b) => b && b.type !== 'text' && b.type !== 'reasoning')
    if (bad) {
      const err = new Error(`owner compaction: compaction summary cannot contain ${bad.type} output (only text blocks are allowed)`)
      err.code = 'UNSUPPORTED_CONTENT'
      throw err
    }
    const summary = rawOutput.filter((b) => b && b.type === 'text')
    if (!summary.some((b) => String(b.text || '').trim().length > 0)) {
      throw new Error('owner compaction: summarization produced no text summary content')
    }
    return { summary, rawOutput, usage: assembler.usage, maxTokens: maxTokensArg }
  }

  // MAX_TOKENS → 2× 上限重试一次（不超过模型输出上限 / 窗口一半）
  const callWithMaxTokensRetry = async (messages, tools, toolHistoryArg, maxTokensArg) => {
    try {
      return await callOnce(messages, tools, toolHistoryArg, maxTokensArg)
    } catch (error) {
      if (error?.code !== 'MAX_TOKENS') throw error
      // rc.1：带 finish.maxTokens 说明运行期已经把请求上限压低了；同样输入再翻倍请求没有用，
      // 交给外层改用滚动分段（每段更小，运行期才会放出更多输出空间）。
      if (modernOutputCap && Number.isFinite(error.actualMaxTokens) && error.actualMaxTokens < maxTokensArg) {
        error.code = 'OUTPUT_CAP_LOWERED'
        throw error
      }
      let next = maxTokensArg * 2
      if (modelMaxTokens !== undefined) next = Math.min(next, modelMaxTokens)
      if (contextWindow !== undefined) next = Math.min(next, Math.max(1, Math.floor(contextWindow / 2)))
      if (next <= maxTokensArg) throw error
      dbg({ fn: 'summarizeWithLlm', retryMaxTokens: next, previous: maxTokensArg })
      return await callOnce(messages, tools, toolHistoryArg, next)
    }
  }

  const messagesWithInstruction = [...input.messages, instructionMessage]
  const tools = input.tools
  const estFull = estimateInputTokens(meter, messagesWithInstruction, tools, toolHistory)
  if (modernOutputCap && contextWindow !== undefined) {
    maxTokens = fittedSummaryCap(maxTokens, contextWindow, estFull)
  }
  dbg({ fn: 'summarizeWithLlm', target, contextWindow, modelMaxTokens, maxTokens, estFull, hasTools: tools !== undefined, hasToolHistory: toolHistory !== undefined })

  // 滚动分段摘要：把 input.messages 切成多段，逐段累积摘要（段1摘要 + 段2 → 合并摘要 …）
  const rollingSummary = async (segmentRatio) => {
    if (contextWindow === undefined) {
      throw new Error(`owner compaction: summarization input too large (estimated ~${estFull} tokens) and the summarization target window is unknown; cannot split`)
    }
    const instructionTokens = estimateOneMessage(meter, instructionMessage) + 32
    const available = contextWindow - maxTokens - instructionTokens - 64
    if (available <= 0) {
      throw new Error(`owner compaction: summarization target window too small (window ${contextWindow}, maxTokens ${maxTokens}) to summarize anything`)
    }
    const segmentBudget = Math.max(256, Math.floor(available * segmentRatio))
    const groups = splitMessagesByBudget(meter, input.messages, segmentBudget)
    dbg({ fn: 'summarizeWithLlm', rolling: true, segmentRatio, segmentBudget, groups: groups.length })
    let prevText = ''
    let last = null
    for (let i = 0; i < groups.length; i += 1) {
      const prior = prevText
        ? [{ role: 'user', content: [{ type: 'text', text: `A PRIOR PARTIAL CHECKPOINT of earlier conversation (merge it into the new checkpoint; do not copy verbatim):\n${SUMMARY_OPEN_TAG}\n${prevText}\n${SUMMARY_CLOSE_TAG}` }] }]
        : []
      const segMessages = [...prior, ...groups[i], instructionMessage]
      last = await callWithMaxTokensRetry(segMessages, undefined, undefined, maxTokens)
      prevText = last.summary.map((b) => String(b.text || '')).join('\n').trim()
    }
    return { ...last, rollingSegments: groups.length }
  }

  const wrapRolled = (rolled) => ({
    summary: rolled.summary,
    rawOutput: rolled.rawOutput,
    llmStreamCall: true,
    provider: target.provider,
    model: target.model,
    maxTokens: rolled.maxTokens,
    ...(rolled.usage === undefined ? {} : { usage: rolled.usage }),
    rollingSegments: rolled.rollingSegments,
  })

  // 1) 估算超窗 → 先去掉 tools / toolHistory 降级
  let useTools = tools
  let useToolHistory = toolHistory
  if (contextWindow !== undefined) {
    const reserve = maxTokens + 64
    if (estFull + reserve > contextWindow) {
      useTools = undefined
      useToolHistory = undefined
      const estDegraded = estimateInputTokens(meter, messagesWithInstruction, undefined, undefined)
      dbg({ fn: 'summarizeWithLlm', degraded: 'drop-tools-and-toolHistory', estDegraded, contextWindow, reserve })
      if (estDegraded + reserve > contextWindow) {
        // 2) 仍超 → 从最旧开始分段滚动摘要（段预算 = 可用窗口的 60%）
        try {
          return wrapRolled(await rollingSummary(0.6))
        } catch (error) {
          if (error?.code === 'CONTEXT_WINDOW_EXCEEDED' || error?.code === 'OUTPUT_CAP_LOWERED') {
            // 收到超窗或运行期下调输出上限 → 分段预算减半重试一次
            dbg({ fn: 'summarizeWithLlm', retryAfterOverflow: 'halve-segment-budget' })
            return wrapRolled(await rollingSummary(0.3))
          }
          throw error
        }
      }
    }
  }

  // 3) 常规单次调用；收到 CONTEXT_WINDOW_EXCEEDED → 改用分段滚动摘要（预算减半再试一次）
  try {
    const single = await callWithMaxTokensRetry(messagesWithInstruction, useTools, useToolHistory, maxTokens)
    return {
      summary: single.summary,
      rawOutput: single.rawOutput,
      llmStreamCall: true,
      provider: target.provider,
      model: target.model,
      maxTokens: single.maxTokens,
      ...(single.usage === undefined ? {} : { usage: single.usage }),
    }
  } catch (error) {
    if (error?.code !== 'CONTEXT_WINDOW_EXCEEDED' && error?.code !== 'OUTPUT_CAP_LOWERED') throw error
    if (contextWindow === undefined) throw error
    dbg({ fn: 'summarizeWithLlm', retryAfterOverflow: 'rolling', estFull, contextWindow })
    try {
      return wrapRolled(await rollingSummary(0.3))
    } catch (retryError) {
      const msg = retryError?.message || String(retryError)
      if (retryError && typeof retryError === 'object' && !msg.includes('estimated input')) {
        retryError.message = `owner compaction: summarization input exceeds the target window (estimated input ~${estFull} tokens, target window ${contextWindow}): ${msg}`
      }
      throw retryError
    }
  }
}

// ------------------------------------------------------------------ surface / 区间选择

function systemHead(session, headSeq) {
  const head = session.eventAt(headSeq)
  return head && head.type === 'system/message' ? head : undefined
}

/** 第一条可压缩的 surface 下标：跳过 system head 与首条 user 段（含紧随其后的非 checkpoint user 消息）。 */
function firstCompactableIdx(session, nodes) {
  if (!nodes.length) return 0
  const firstIdx = systemHead(session, nodes[0]) === undefined ? 0 : 1
  let i = firstIdx
  // 找首条 user 消息（通常是 firstIdx 本身）
  let u = -1
  for (let k = firstIdx; k < nodes.length; k += 1) {
    const ev = session.eventAt(nodes[k])
    if (ev && ev.type === 'user/message') { u = k; break }
    if (ev && ev.type === 'assistant/message') break
  }
  if (u === -1) return firstIdx
  i = u
  // 首条 user 段：从首条 user 起连续的非 checkpoint user/message
  while (i < nodes.length) {
    const ev = session.eventAt(nodes[i])
    if (!ev || ev.type !== 'user/message') break
    const src = ev.data && ev.data.source
    if (src && src.kind === 'compact-checkpoint') break
    i += 1
  }
  return i
}

/** 0.4：只有初始 system 不可进区间；首条 user 在已有回答后可以被压缩。 */
function firstUnprotectedIdx(session, nodes) {
  return nodes.length && systemHead(session, nodes[0]) !== undefined ? 1 : 0
}

/** 0.4：模型请求实际携带的 assistant/message 才算回答；空的输出截断消息不算。 */
function isAssistantReply(session, event) {
  return event?.type === 'assistant/message' && session.deriveEventMessage(event) != null
}

/** 不是真人发言的 user/message 来源（协议注入、工具、检查点等）；未知渠道 kind 不误杀。 */
const NON_HUMAN_DIALOGUE_KINDS = new Set([
  'compact-checkpoint', 'tool', 'model', 'time-context', 'runtime-context', 'agent-instructions',
  'skill-catalog', 'loop-guard', 'tool-jobs', 'system-prompt', 'schedule', 'agent-message',
  'subagent-settled', 'memory-tracks', 'plugin:meow-memory', 'plugin:cache-guard',
  'plugin:dsh-command-context-trim', 'context-trim', 'auto-recall',
])

function isHumanDialogueMessage(event) {
  if (event?.type !== 'user/message') return false
  const src = event.data?.source
  if (!src) return true // 老日志/极简夹具可能没有 source；普通 user/message 按真人算
  const kind = String(src.kind || '').trim().toLowerCase()
  if (!kind) return true
  if (kind === 'user' || kind === 'human') return true
  if (kind.startsWith('plugin:') || kind.startsWith('plugin-') || kind.startsWith('skill')) return false
  return !NON_HUMAN_DIALOGUE_KINDS.has(kind)
}

/**
 * 留页的近期保护：找出倒数第 keepTurns 个「对话轮」的起点下标。
 * 同一轮里连发的几条真人消息（中间没有助手回复）算一轮，不挤占上一轮的配额。
 * 从这里到末尾整段原样保留（包括工具调用/结果），压缩只动更早的对话。
 * 不足 keepTurns 轮时返回可压缩起点：宁可不压，也不吞掉仅有的近期对话。
 */
function recentDialogueKeepIdx(session, nodes, firstIdx, keepTurns) {
  const wanted = Math.floor(Number(keepTurns) || 0)
  // 关闭按轮保护时返回“全留”下标，后续 min() 不改变原有 token/keepUnread 选择。
  if (wanted <= 0) return nodes.length
  let seen = 0
  let assistantSinceHuman = false
  for (let i = nodes.length - 1; i >= firstIdx; i -= 1) {
    const event = session.eventAt(nodes[i])
    if (isAssistantReply(session, event)) { assistantSinceHuman = true; continue }
    if (!isHumanDialogueMessage(event)) continue
    if (seen === 0 || assistantSinceHuman) {
      seen += 1
      if (seen >= wanted) {
        // 倒数第 N 条可能只是同一轮里连发的最后一条；一直退到本段连续真人消息的第一条，
        // 不能把受保护的这一轮从中间切开（旧宿主 DSH 0.3 的 legacy 路径尤其会暴露边界）。
        let start = i
        for (let j = i - 1; j >= firstIdx; j -= 1) {
          const prev = session.eventAt(nodes[j])
          if (isAssistantReply(session, prev)) break
          if (isHumanDialogueMessage(prev)) start = j
        }
        return start
      }
    }
    assistantSinceHuman = false
  }
  return firstIdx
}

/** 0.4：末尾尚未被后续 assistant 回答的 tool/result 所在步骤的 assistant 下标。 */
function unreadStepIndex(session, nodes, host) {
  const assistantIdx = nodes.findLastIndex((seq) => isAssistantReply(session, session.eventAt(seq)))
  const resultIdx = nodes.findLastIndex((seq) => session.eventAt(seq)?.type === 'tool/result')
  if (assistantIdx < 0 || resultIdx < assistantIdx) return undefined
  return host.compaction.toolPairingBalancedAfter(session, nodes[resultIdx]) ? assistantIdx : undefined
}

/** 区间是否只含已有的 compaction checkpoint（再压只会把 checkpoint 摘要再摘要一遍，没有新信息）。 */
function isCheckpointOnlyRange(session, range) {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(range.start)
  const endIdx = nodes.indexOf(range.end)
  if (startIdx < 0 || endIdx < startIdx) return false
  for (let i = startIdx; i <= endIdx; i += 1) {
    const ev = session.eventAt(nodes[i])
    if (!ev || ev.type !== 'user/message') return false
    const src = ev.data && ev.data.source
    if (!src || src.kind !== 'compact-checkpoint') return false
  }
  return true
}

/** 有界紧急降级阶梯：N → N/2 → … → 1 → 0，去重且至多 log2(N)+2 级。 */
export function retentionLadder(requested) {
  const n = Math.max(0, Math.floor(Number(requested) || 0))
  const out = [n]
  for (let k = Math.floor(n / 2); k >= 1; k = Math.floor(k / 2)) if (k < out[out.length - 1]) out.push(k)
  if (out[out.length - 1] !== 0) out.push(0)
  return out
}

/**
 * 真实超窗 / 手动压缩 / 切小窗口时用：先尽量保住近期，若没有可压的早期范围
 * （或唯一剩下的是 checkpoint 自己）才逐级减少保留轮数。返回实际生效轮数，绝不静默。
 */
export function selectRangeWithRetentionFallback(session, measurement, retainTokens, host, keepUnread, requestedKeepTurns) {
  const requested = Math.max(0, Math.min(50, Math.floor(Number(requestedKeepTurns) || 0)))
  for (const effective of retentionLadder(requested)) {
    const candidate = selectCompactableRange(session, measurement, retainTokens, host, keepUnread, effective)
    if (candidate === null || isCheckpointOnlyRange(session, candidate)) continue
    return {
      range: candidate,
      requestedKeepTurns: requested,
      effectiveKeepTurns: effective,
      degraded: effective !== requested,
    }
  }
  return null
}

/**
 * 选择可压缩的连续 surface 区间。
 * 传入第五个布尔值时按 DSH 0.4 的 answered-history / keepUnread 语义（压力与手动保留未读步骤，溢出替换它）；
 * 不传时保留 1.3.0 的旧算法与首条 user 段保护，兼容旧宿主和既有回归测试。
 * @returns {{start:number,end:number}|null}
 */
export function selectCompactableRange(session, measurement, retainTokens, host, keepUnread, keepTurns = 0) {
  const priced = measurement && Array.isArray(measurement.nodes) ? measurement.nodes : []
  if (!priced.length) return null
  const nodes = session.surface.nodes
  if (nodes.length !== priced.length || nodes.some((seq, i) => seq !== priced[i].seq)) {
    throw new Error('owner compaction: token-meter surface does not match the current session surface')
  }
  if (typeof keepUnread === 'boolean' && usesRequestFinish(host)) {
    // 对齐 rc1 compaction-basic/region.ts selectCompactableRange：只留初始 system，
    // 从尾部按 route-priced tokens 保留新消息；压力/手动保留未读的 assistant+tool/result 步骤，
    // 溢出恢复允许把未读步骤一起替换；区间终点必须是已回答的 assistant 或 tool/result（或未读步骤前一位）。
    const firstIdx = firstUnprotectedIdx(session, nodes)
    const unreadIdx = keepUnread ? unreadStepIndex(session, nodes, host) : undefined
    let keepFromIdx = nodes.length
    let retained = 0
    while (keepFromIdx > firstIdx && (keepFromIdx > (unreadIdx ?? nodes.length) || retained < retainTokens)) {
      keepFromIdx -= 1
      retained += Number(priced[keepFromIdx]?.tokens) || 0
    }
    // 留页：先按“最近 N 轮真人对话”保住完整近期对话；它比单纯按 token 比例更符合人看到的上下文。
    // 必须在 answered 回退之前合入，最终边界才能同时满足“近期保护、已回答、工具配对”三条不变量。
    const askedKeepTurns = Math.max(0, Math.floor(Number(keepTurns) || 0))
    const recentKeepIdx = recentDialogueKeepIdx(session, nodes, firstIdx, askedKeepTurns)
    if (recentKeepIdx < keepFromIdx) keepFromIdx = recentKeepIdx
    while (keepFromIdx > firstIdx) {
      const seq = nodes[keepFromIdx - 1]
      const event = session.eventAt(seq)
      const checkpoint = event?.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint'
      const answered = isAssistantReply(session, event) || event?.type === 'tool/result'
        || (keepFromIdx === unreadIdx && !checkpoint)
      if (answered && host.compaction.toolPairingBalancedAfter(session, seq)) break
      keepFromIdx -= 1
    }
    if (keepFromIdx <= firstIdx) return null
    const tokens = priced.slice(firstIdx, keepFromIdx).reduce((total, node) => total + (Number(node.tokens) || 0), 0)
    return { start: nodes[firstIdx], end: nodes[keepFromIdx - 1], tokens }
  }
  const minStart = firstCompactableIdx(session, nodes)
  let accumulated = 0
  let keepFromIdx = priced.length
  for (let i = priced.length - 1; i >= 0; i -= 1) {
    accumulated += Number(priced[i].tokens) || 0
    keepFromIdx = i
    if (accumulated >= (Number(retainTokens) || 0)) break
  }
  dbg({ fn: 'selectCompactableRange', priced: priced.length, minStart, keepFromIdx, accumulated, retainTokens })
  if (keepFromIdx <= minStart) return null
  // 按轮保护先合入，再统一做旧宿主的配对边界回退；只向更早处扩，不把近期消息丢回去。
  const recentKeepIdx = recentDialogueKeepIdx(session, nodes, minStart, keepTurns)
  if (recentKeepIdx < keepFromIdx) keepFromIdx = recentKeepIdx
  while (keepFromIdx > minStart) {
    if (host.compaction.toolPairingBalancedBefore(session, nodes[keepFromIdx])) break
    keepFromIdx -= 1
  }
  dbg({ fn: 'selectCompactableRange', balancedKeepFromIdx: keepFromIdx })
  if (keepFromIdx <= minStart) return null
  return { start: nodes[minStart], end: nodes[keepFromIdx - 1] }
}

/** 校验一个显式区间：存在、顺序、tool 配对平衡、不碰 system head / 首条 user 段。 */
function validateSurfaceRegion(session, start, end, host) {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1) throw new Error(`compactRegion: start seq ${start} not found in surface`)
  if (endIdx === -1) throw new Error(`compactRegion: end seq ${end} not found in surface`)
  if (startIdx > endIdx) {
    throw new Error(`compactRegion: start seq ${start} (position ${startIdx}) is after end seq ${end} (position ${endIdx}) on the surface`)
  }
  const minStart = usesRequestFinish(host) ? firstUnprotectedIdx(session, nodes) : firstCompactableIdx(session, nodes)
  if (startIdx < minStart) {
    throw new Error(usesRequestFinish(host)
      ? 'compactRegion: the selected range includes the protected initial system message'
      : 'compactRegion: range would touch the protected system head or first user segment')
  }
  if (!host.compaction.toolPairingBalancedBefore(session, nodes[startIdx])) {
    throw new Error(`compactRegion: start seq ${start} is not a balanced boundary (would split a step's tool-call/result pair)`)
  }
  if (!host.compaction.toolPairingBalancedAfter(session, nodes[endIdx])) {
    throw new Error(`compactRegion: end seq ${end} is not a balanced boundary (would split a step, or the step is still open)`)
  }
  return { start, end, startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) }
}

// ------------------------------------------------------------------ compaction 锁 / 日志状态

function inspectCompactionEntryState(session) {
  let openTurn = null
  let openTurnKnown = false
  let unmatchedStart
  let compactionKnown = false
  let latestEndSeed
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    const ev = session.eventAt(seq)
    if (!ev) continue
    if (latestEndSeed === undefined && ev.type === 'session/end-seed') latestEndSeed = ev.seq
    if (!compactionKnown) {
      if (ev.type === 'compaction/start') { unmatchedStart = ev; compactionKnown = true }
      else if (ev.type === 'compaction/end') compactionKnown = true
    }
    if (!openTurnKnown) {
      if (ev.type === 'turn/start') { openTurn = ev.data.turn; openTurnKnown = true }
      else if (ev.type === 'turn/end') openTurnKnown = true
    }
    if (openTurnKnown && compactionKnown && latestEndSeed !== undefined) break
  }
  return { openTurn, unmatchedCompactionStart: unmatchedStart, latestEndSeedSeq: latestEndSeed }
}

function assertCompactionInactive(entryState, host, stage) {
  const { unmatchedCompactionStart: unmatched, latestEndSeedSeq: seed } = entryState
  if (unmatched === undefined || (seed !== undefined && seed > unmatched.seq)) return
  throw new host.compaction.ManualCompactionError(
    'busy',
    `${stage}: compaction already in progress; the session compaction lock is already active`,
  )
}

function assertNoActiveCompaction(session, host, stage) {
  assertCompactionInactive(inspectCompactionEntryState(session), host, stage)
}

// ------------------------------------------------------------------ 事务主体（对齐宿主 region.ts）

class SurfaceChangedError extends Error {}

function buildSummarizationInput(session, shadowedSeqs) {
  const nodes = session.surface.nodes
  const head = nodes.length ? systemHead(session, nodes[0]) : undefined
  const system = head === undefined ? null : session.deriveEventMessage(head)
  const regionMessages = []
  for (const seq of shadowedSeqs) {
    const ev = session.eventAt(seq)
    const msg = ev ? session.deriveEventMessage(ev) : null
    if (msg) regionMessages.push(msg)
  }
  const header = session.requestHeader?.()
  return {
    ...(header && header.tools ? { tools: header.tools } : {}),
    messages: system === null ? regionMessages : [system, ...regionMessages],
    shadowedSeqs: [...shadowedSeqs],
  }
}

function prepareCompaction(deps, session, selection) {
  const measurement = deps.meter.measure(session)
  const selectedNodes = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1)
  if (selectedNodes.length !== selection.shadowedSeqs.length
    || selectedNodes.some((node, i) => node.seq !== selection.shadowedSeqs[i])) {
    throw new SurfaceChangedError('compaction: selected surface changed before summarization began')
  }
  return {
    ...selection,
    measurement,
    selectedNodes,
    shadowedTokenCount: selectedNodes.reduce((t, n) => t + (Number(n.heuristicTokens) || 0), 0),
    shadowedRouteTokenCount: selectedNodes.reduce((t, n) => t + (Number(n.tokens) || 0), 0),
    input: buildSummarizationInput(session, selection.shadowedSeqs),
  }
}

function assertWholeSurfaceUnchanged(deps, session, prepared) {
  const current = deps.meter.measure(session)
  if (!deepEqualJson(current.nodes, prepared.measurement.nodes)) {
    throw new SurfaceChangedError('compaction: session surface changed during summarization')
  }
}

function assertSelectedSpanStable(deps, session, prepared) {
  let current
  try {
    current = validateSurfaceRegion(session, prepared.start, prepared.end, deps.host)
  } catch (error) {
    throw new SurfaceChangedError('compaction: the selected span is no longer a valid replacement target', { cause: error })
  }
  if (!deepEqualJson([...current.shadowedSeqs], [...prepared.shadowedSeqs])) {
    throw new SurfaceChangedError('compaction: the selected span changed during summarization')
  }
  const measured = deps.meter.measure(session).nodes.slice(current.startIdx, current.endIdx + 1)
  if (!deepEqualJson(measured, prepared.selectedNodes)) {
    throw new SurfaceChangedError('compaction: the selected span was rewritten during summarization')
  }
}

async function compactSurfaceRegion(deps, session, start, end, agent, options, signal) {
  const { host } = deps
  if (options.owner === null) signal?.throwIfAborted?.()
  const selection = validateSurfaceRegion(session, start, end, host)
  const entryState = inspectCompactionEntryState(session)
  assertCompactionInactive(entryState, host, 'compaction')

  let owner
  if (options.owner === null) {
    if (entryState.openTurn !== null) {
      throw new host.compaction.ManualCompactionError('busy', 'manual compaction: the session already has an open turn')
    }
    owner = null
  } else {
    if (entryState.openTurn === null) {
      throw new Error('compactRegion: no open turn — automatic compaction events must be enclosed in a turn')
    }
    owner = entryState.openTurn
  }

  const compactionId = host.compaction.CompactionId(randomUUID())
  const lifecycle = {
    compactionId,
    ...(options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId }),
    turn: owner,
  }
  const startEvent = session.append('compaction/start', lifecycle)
  const assertStable = options.stability === 'whole-surface' ? assertWholeSurfaceUnchanged : assertSelectedSpanStable
  let failure
  let flushFailure
  let result
  let closed = false
  let closing = false
  let stage = 'summary'

  try {
    let prepared = prepareCompaction(deps, session, selection)
    let summarized
    for (;;) {
      signal?.throwIfAborted?.()
      try {
        const summaryResult = await deps.summarize(prepared.input, agent, signal)
        const checkpointMessage = host.llm.createUserMessage({
          content: frameSummary(summaryResult.summary),
          source: host.compaction.compactCheckpointSource(compactionId, options.sourceCommandId),
        })
        const framedTokenCount = deps.meter.estimateMessage(checkpointMessage)
        if (framedTokenCount >= prepared.shadowedRouteTokenCount) {
          throw new Error(
            `summary is not smaller than the shadowed content (${framedTokenCount} estimated framed tokens >= ${prepared.shadowedRouteTokenCount})`,
          )
        }
        summarized = { ...prepared, ...summaryResult, checkpointMessage, framedTokenCount }
        break
      } catch (error) {
        if (signal?.aborted === true) throw error
        assertStable(deps, session, prepared)
        let recovered = false
        try {
          recovered = deps.recover(error, agent, prepared.shadowedSeqs, signal) === true
        } catch { recovered = false }
        if (!recovered) throw error
        prepared = prepareCompaction(deps, session, validateSurfaceRegion(session, prepared.start, prepared.end, host))
      }
    }
    if (options.owner === null) signal?.throwIfAborted?.()
    assertStable(deps, session, summarized)
    stage = 'commit'
    const pending = commitCompactionBody(session, startEvent, summarized)
    closing = true
    const endEvent = session.append('compaction/end', lifecycle)
    closed = true
    result = { ...pending, endSeq: endEvent.seq }
  } catch (error) {
    failure = { error, stage: closing ? 'commit' : stage }
    if (!closing) {
      closing = true
      try {
        const errorText = typeof host.llm.errorChain === 'function' ? host.llm.errorChain(error) : String(error?.message || error)
        session.append('compaction/end', { ...lifecycle, error: errorText })
        closed = true
      } catch (closeError) {
        failure = { error: closeError, stage: 'commit' }
      }
    }
  }

  if (closed && typeof options.flush === 'function') {
    try { await options.flush() } catch (error) { flushFailure = error }
  }

  if (options.owner === null) signal?.throwIfAborted?.()
  if (failure !== undefined) {
    if (options.owner === null) throwManualFailure(failure, host)
    throw failure.error
  }
  if (flushFailure !== undefined) {
    throw new host.compaction.ManualCompactionError('persistence', 'manual compaction durability checkpoint failed', { cause: flushFailure })
  }
  if (result === undefined) throw new Error('compaction committed without a result')
  return result
}

function throwManualFailure(failure, host) {
  const { ManualCompactionError } = host.compaction
  if (failure.stage === 'commit') {
    throw new ManualCompactionError('commit', 'manual compaction did not commit cleanly', { cause: failure.error })
  }
  if (failure.error instanceof SurfaceChangedError) {
    throw new ManualCompactionError('changed', 'the compacted history changed during manual compaction', { cause: failure.error })
  }
  throw new ManualCompactionError('summary', 'manual compaction could not produce a smaller summary', { cause: failure.error })
}

function commitCompactionBody(session, startEvent, summarized) {
  const {
    start, end, shadowedSeqs, shadowedTokenCount, summary,
    provider, model, maxTokens, usage, checkpointMessage,
  } = summarized
  const callRecord = summarized.llmStreamCall === true
    ? { rawOutput: summarized.rawOutput, llmStreamCall: true }
    : (summarized.rawOutput === undefined ? {} : { rawOutput: summarized.rawOutput })
  const summaryEvent = session.append('compaction/summary', {
    compactionId: startEvent.data.compactionId,
    ...(startEvent.data.sourceCommandId === undefined ? {} : { sourceCommandId: startEvent.data.sourceCommandId }),
    summary,
    ...callRecord,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
    provider,
    model,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(usage === undefined ? {} : { usage }),
  })
  session.append('user/message', checkpointMessage, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
  })
  return {
    compactionId: startEvent.data.compactionId,
    ...(startEvent.data.sourceCommandId === undefined ? {} : { sourceCommandId: startEvent.data.sourceCommandId }),
    startSeq: startEvent.seq,
    summarySeq: summaryEvent.seq,
    summary,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
    provider,
    model,
    ...(Number.isFinite(summarized.framedTokenCount) ? { framedTokenCount: summarized.framedTokenCount } : {}),
  }
}

// ------------------------------------------------------------------ owner 引擎工厂

function assertOwnerAllowed(ctx) {
  if (globalThis.__BILI_DSH_COMPACTION_VERDICT__ === 'active') {
    throw new Error('memory-tracks owner: billion-context 处于 active（globalThis.__BILI_DSH_COMPACTION_VERDICT__ === "active"），拒绝启动 owner 模式。请先从 profile 移除 billion-context bundle 再启用 owner:true。')
  }
  const biliPolicy = peekService(ctx, 'biliBasicCompactionPolicy')
  if (biliPolicy) {
    throw new Error('memory-tracks owner: 检测到 billion-context 的 dsh-compaction-gate（biliBasicCompactionPolicy）在位，拒绝启动 owner 模式。请先移除 billion-context bundle。')
  }
  const existing = peekService(ctx, 'compaction')
  if (existing) {
    const who = (existing && existing.constructor && existing.constructor.name) || typeof existing
    throw new Error(`memory-tracks owner: ctx.compaction 座位已被占用（${who}），不抢已有实现；请先 disabled 其它压缩实现（如 compaction-basic）再启用 owner:true。`)
  }
}

/**
 * 只读探测：owner 引擎此刻能否安全挂载（不抛错、不占座）。
 * 返回 { ok, code, reason, seatOccupiedBy, biliActive, biliGate, hostFound, hostVersion, capabilities }。
 * code 取值：'ok' | 'seat_occupied' | 'bili_active' | 'bili_gate' | 'host_missing' | 'host_incompatible' | 'bad_mode' | 'invalid_config'
 */
export function probeOwnerAvailability(ctx, opts = {}) {
  const out = {
    ok: false, code: '', reason: '',
    seatOccupiedBy: '', biliActive: false, biliGate: false,
    hostFound: false, hostVersion: '', capabilities: { compatible: false, missing: [] },
  }
  const mode = opts.ownerMode || 'engine'
  if (mode !== 'engine') {
    out.code = 'bad_mode'
    out.reason = `不支持的 ownerMode=${JSON.stringify(mode)}（只实现 'engine'）`
    return out
  }
  if (globalThis.__BILI_DSH_COMPACTION_VERDICT__ === 'active') {
    out.biliActive = true
    out.code = 'bili_active'
    out.reason = 'billion-context 处于 active，拒绝启动 owner 模式；请先从 profile 移除 billion-context bundle 再启用 owner'
    return out
  }
  const biliPolicy = peekService(ctx, 'biliBasicCompactionPolicy')
  if (biliPolicy) {
    out.biliGate = true
    out.code = 'bili_gate'
    out.reason = '检测到 billion-context 的 dsh-compaction-gate（biliBasicCompactionPolicy）在位；请先移除 billion-context bundle 再启用 owner'
    return out
  }
  const existing = peekService(ctx, 'compaction')
  if (existing) {
    out.seatOccupiedBy = (existing && existing.constructor && existing.constructor.name) || typeof existing
    out.code = 'seat_occupied'
    out.reason = `ctx.compaction 座位已被占用（${out.seatOccupiedBy}），不抢已有实现；请先禁用其它压缩实现（如 compaction-basic）再启用 owner`
    return out
  }
  let host = null
  try { host = opts.host || loadHostModules({ hostRoot: opts.hostRoot, baseUrl: ctx?.baseUrl }) } catch { host = null }
  if (!host) {
    out.code = 'host_missing'
    out.reason = '无法解析宿主 @deepseek-ai/dsh-compaction（宿主包不在 profile node_modules）；可设置 DSH_HOST_NODE_MODULES 指向 DSH 安装的 node_modules'
    return out
  }
  out.hostFound = true
  out.hostVersion = host.hostVersion || ''
  out.capabilities = probeHostCapabilities(host)
  if (!out.capabilities.compatible) {
    out.code = 'host_incompatible'
    out.reason = `宿主版本 ${out.hostVersion || '未知'} 的压缩接口不兼容，缺少：${out.capabilities.missing.join(', ')}`
    return out
  }
  // 与 installOwnerEngine 相同的参数校验（只读，不占座）
  const thresholdRatio = Number.isFinite(Number(opts.thresholdRatio)) ? Number(opts.thresholdRatio) : 0.75
  const retainRatio = Number.isFinite(Number(opts.retainRatio)) ? Number(opts.retainRatio) : 0.16
  const retentionExplicit = opts.retainExplicit === true
    || (opts.retainExplicit === undefined && opts.retainRatio !== undefined)
  // 0.4+ 未显式配置 retention 时有效值是 0（rc1 retainTail=false）；不能再拿旧默认 0.16 拒绝低阈值。
  const effectiveRetainRatio = usesRequestFinish(host) && !retentionExplicit ? 0 : retainRatio
  if (!(thresholdRatio > 0 && thresholdRatio <= 1)) {
    out.code = 'invalid_config'
    out.reason = `thresholdRatio (${thresholdRatio}) 必须在 (0, 1] 内`
    return out
  }
  if (!(effectiveRetainRatio >= 0 && effectiveRetainRatio < thresholdRatio)) {
    out.code = 'invalid_config'
    out.reason = `retainRatio (${retainRatio}) 必须 >= 0 且 < thresholdRatio (${thresholdRatio})`
    return out
  }
  const sp = String(opts.summarizationProvider || '')
  const sm = String(opts.summarizationModel || '')
  if ((sp.length === 0) !== (sm.length === 0)) {
    out.code = 'invalid_config'
    out.reason = 'summarizationProvider 与 summarizationModel 必须成对设置（同时为空或同时非空）'
    return out
  }
  out.ok = true
  out.code = 'ok'
  out.reason = ''
  return out
}

/**
 * 自动压缩监听接线（agent/pre-step、agent/status、session/event，以及请求结束/失败恢复）。
 * DSH 0.4+ 监听 agent/request-finish；更早宿主继续监听 agent/request-error。
 * 关键：在构造 OwnerCompactionEngine（即占 ctx.compaction 座位）之前调用。
 * 任一监听注册失败 → 汇总后抛错；此时尚未占座，不会出现「占了座位却没自动触发」的半启用。
 * 返回 disposer 列表，供安装失败或卸载时清理。
 */
function registerAutomaticCompaction(c, getEngine, host, config, logger) {
  if (!c || typeof c.on !== 'function') return []
  const disposers = []
  const registrationFailures = []
  const register = (eventName, listener) => {
    try {
      const d = c.on(eventName, listener)
      if (typeof d === 'function') disposers.push(d)
    } catch (e) {
      const message = `${OWNER_ENGINE_NAME}: ${eventName} 监听注册失败 ${e?.message || e}`
      logWarn(logger, message)
      registrationFailures.push(message)
    }
  }
  const logResult = (result, trigger) => {
    logInfo(logger, `${OWNER_ENGINE_NAME}压缩 (${trigger}): 保留近期对话，归档 ${result.shadowedSeqs.length} 个早期节点（seqs ${result.shadowedRange.start}-${result.shadowedRange.end}，约 ${result.shadowedTokenCount} tokens）`)
  }
  const { CONTEXT_WINDOW_EXCEEDED_CODE } = host.llm
  const modernRequestFinish = usesRequestFinish(host)

  register('agent/pre-step', async (payload, next) => {
    const { agent, signal, modelSelection } = payload || {}
    dbg({ hook: 'agent/pre-step', aborted: Boolean(signal?.aborted), sessionId: agent?.session?.id, hasModelSelection: Boolean(modelSelection) })
    const engine = getEngine()
    if (!engine) return next()
    if (!signal || !signal.aborted) {
      // m-9：模型切换压力压缩（对齐宿主 switchedHeader：模型从大窗口切到小窗口时先压到新阈值以下）
      const switched = switchedHeader(agent?.session?.requestHeader?.(), modelSelection)
      if (switched !== undefined) {
        try {
          const result = await engine._compactPressure(agent, switched, signal, true)
          if (result !== null) logResult(result, 'model switch')
        } catch (error) {
          if (signal?.aborted) return next()
          const message = error instanceof Error ? error.message : String(error)
          const cause = error
          const switchMessage = `Cannot switch to ${modelSelection.provider}/${modelSelection.model}: context compaction failed: ${message}. The previous request model is preserved; retry or select a model with a larger context window.`
          if (typeof host.llm.LlmError === 'function') {
            throw new host.llm.LlmError(switchMessage, 'MODEL_SWITCH_COMPACTION_FAILED', { cause })
          }
          const err = new Error(switchMessage, { cause })
          err.code = 'MODEL_SWITCH_COMPACTION_FAILED'
          throw err
        }
        return next()
      }
      try {
        const result = await engine.compactIfNeeded(agent, 'pressure', signal)
        dbg({ hook: 'agent/pre-step', compactIfNeeded: result ? { shadowed: result.shadowedSeqs?.length, range: result.shadowedRange } : null })
        if (result !== null) logResult(result, 'step pressure')
      } catch (error) {
        dbg({ hook: 'agent/pre-step', threw: String(error?.message || error) })
        logWarn(logger, `${OWNER_ENGINE_NAME}: step compaction failed (${error?.message || error}); continuing the turn`)
      }
    }
    return next()
  })

  register('agent/status', ({ agent, status }) => {
    const engine = getEngine()
    if (engine && status === 'idle') engine._overflowRetries.delete(agent)
  })

  register('session/event', (session, event) => {
    const engine = getEngine()
    if (!engine || event?.type !== 'assistant/message') return
    const agent = engine._overflowAgents.get(session)
    if (agent !== undefined) engine._overflowRetries.delete(agent)
  })

  if (modernRequestFinish) {
    // 0.4：无论成功失败都会派发 request-finish。只有 error/aborted 且失败码为超窗才按溢出恢复；
    // max-tokens 且带 maxTokens 表示 LlmRuntime 调低了输出上限导致截断，重发前压一次（标准后端同款语义）。
    register('agent/request-finish', async ({ agent, reason, signal }, next) => {
      const failure = reason && (reason.kind === 'error' || reason.kind === 'aborted') ? reason.failure : undefined
      const overflowed = failure?.code === CONTEXT_WINDOW_EXCEEDED_CODE
      const cut = reason?.kind === 'max-tokens' && reason.maxTokens !== undefined
      dbg({ hook: 'agent/request-finish', reason: reason?.kind, code: failure?.code, overflowed, cut, aborted: Boolean(signal?.aborted) })
      const engine = getEngine()
      if (!engine || (!overflowed && !cut) || signal?.aborted) return next()
      const session = agent?.session
      if (!session) return next()
      engine._overflowAgents.set(session, agent)
      const retries = engine._overflowRetries.get(agent) ?? 0
      if (retries >= config.maxOverflowRetries) return next()

      const recoverOverflow = async () => {
        if (signal?.aborted) return false
        const generation = session.surface.replaceGeneration
        try {
          const result = await engine.compactIfNeeded(agent, 'context-overflow', signal)
          if (signal?.aborted || session.surface.replaceGeneration <= generation) return false
          if (result !== null) logResult(result, 'context overflow recovery')
          return true
        } catch (error) {
          logWarn(logger, `${OWNER_ENGINE_NAME}: context-overflow compaction failed (${error?.message || error}); preserving the original request error`)
          return false
        }
      }

      if (cut) {
        // 没有可压缩区间就别重发同一个必然再截断的请求；有区间才允许一次带压缩的重试。
        let range = null
        try {
          const meter = svc(engine.ctx, 'tokenMeter')
          if (meter && typeof meter.measure === 'function') {
            // 与 beforeResend 的 context-overflow 路径使用同一套留页降级选区，防止预检说有区间、
            // 真正恢复时却选不出来而白耗一次重试。
            range = selectRangeWithRetentionFallback(session, meter.measure(session), 0, host, false, config.keepTurns)
          }
        } catch { range = null }
        if (range === null) return next()
        engine._overflowRetries.set(agent, retries + 1)
        return { kind: 'retry', beforeResend: async () => { await recoverOverflow() } }
      }

      if (!await recoverOverflow()) return next()
      engine._overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  } else {
    register('agent/request-error', async ({ agent, failure, signal }, next) => {
      dbg({ hook: 'agent/request-error', code: failure?.code, aborted: Boolean(signal?.aborted) })
      const engine = getEngine()
      if (!engine) return next()
      if (failure?.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal?.aborted) return next()
      engine._overflowAgents.set(agent.session, agent)
      const retries = engine._overflowRetries.get(agent) ?? 0
      if (retries >= config.maxOverflowRetries) return next()
      const generation = agent.session.surface.replaceGeneration
      try {
        const result = await engine.compactIfNeeded(agent, 'context-overflow', signal)
        if (signal?.aborted || agent.session.surface.replaceGeneration <= generation) return next()
        if (result !== null) logResult(result, 'context overflow recovery')
        engine._overflowRetries.set(agent, retries + 1)
        return { kind: 'retry' }
      } catch (error) {
        logWarn(logger, `${OWNER_ENGINE_NAME}: context-overflow compaction failed (${error?.message || error}); preserving the original request error`)
        return next()
      }
    })
  }

  if (registrationFailures.length) {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    throw new Error(`memory-tracks owner: 自动压缩监听注册不完整，拒绝半启用：${registrationFailures.join('; ')}`)
  }
  return disposers
}

/**
 * 挂载 owner 压缩引擎（成为 ctx.compaction）。仅 owner:true 时由 index.js 调用。
 * @param {object} ctx cordis context（或测试用 fake ctx）
 * @param {object} opts { ownerMode, auto, thresholdRatio, retainRatio, headroomTokens, summaryMaxTokens, maxOverflowRetries, summarizationProvider, summarizationModel, traceDir, hostRoot, host, logger }
 * @returns {object} engine 实例
 */
export function installOwnerEngine(ctx, opts = {}) {
  const mode = opts.ownerMode || 'engine'
  if (mode !== 'engine') {
    throw new Error(`memory-tracks owner: 不支持的 ownerMode=${JSON.stringify(mode)}（原型只实现路线 A 'engine'）`)
  }
  assertOwnerAllowed(ctx)
  const host = opts.host || loadHostModules({ hostRoot: opts.hostRoot, baseUrl: ctx?.baseUrl })
  if (!host) {
    throw new Error('memory-tracks owner: 无法解析宿主 @deepseek-ai/dsh-compaction（宿主包不在 profile node_modules）。可设置环境变量 DSH_HOST_NODE_MODULES 指向 DSH 安装的 node_modules 目录后重试。')
  }
  const { CompactionEngine, ManualCompactionError } = host.compaction
  const { CONTEXT_WINDOW_EXCEEDED_CODE } = host.llm
  const modernPressureTrigger = usesRequestFinish(host)
  // index.js 总是传入默认 retainRatio，另带 retainExplicit 区分“用户明确配置”与旧默认值。
  // 直接调用 installOwnerEngine 的测试/模式显式给 retainRatio 时，按明确配置处理。
  const retentionExplicit = opts.retainExplicit === true
    || (opts.retainExplicit === undefined && opts.retainRatio !== undefined)
  const traceReader = createTraceBlockReader(opts.traceDir || '')
  const msgIndexReader = createTraceMessageIndexReader(opts.traceDir || '')
  const logger = opts.logger || svc(ctx, 'logger') || ctx?.logger

  const config = {
    thresholdRatio: Number.isFinite(Number(opts.thresholdRatio)) ? Number(opts.thresholdRatio) : 0.75,
    retainRatio: Number.isFinite(Number(opts.retainRatio)) ? Number(opts.retainRatio) : 0.16,
    retainExplicit: retentionExplicit,
    // 直接调用引擎时默认 0（保持旧算法与既有回归）；插件配置默认从 index.js 传 6 轮。
    keepTurns: (() => {
      const n = Number(opts.keepTurns)
      return Number.isFinite(n) ? Math.max(0, Math.min(50, Math.floor(n))) : 0
    })(),
    headroomTokens: Math.max(0, Number.isFinite(Number(opts.headroomTokens)) ? Number(opts.headroomTokens) : 0),
    // M-3：默认 32768（对齐宿主 65536 的量级；宿主 headroomTokens 默认 65536、maxTokens 默认随 headroomTokens）
    summaryMaxTokens: Math.max(1, Number.isFinite(Number(opts.summaryMaxTokens)) ? Math.floor(Number(opts.summaryMaxTokens)) : 32768),
    maxOverflowRetries: Math.max(0, Number.isFinite(Number(opts.maxOverflowRetries)) ? Math.floor(Number(opts.maxOverflowRetries)) : 1),
    compactionRetries: Math.max(0, Number.isFinite(Number(opts.compactionRetries)) ? Math.floor(Number(opts.compactionRetries)) : 1),
    summarizationProvider: String(opts.summarizationProvider || ''),
    summarizationModel: String(opts.summarizationModel || ''),
    auto: opts.auto !== false,
    // 熔断：连续失败达到阈值后，自动压缩暂停 cooldown 毫秒（默认 3 次 / 5 分钟）；手动 /compact 仍可尝试。
    breakerThreshold: Math.max(0, Math.floor(Number.isFinite(Number(opts.breakerThreshold)) ? Number(opts.breakerThreshold) : 3)),
    breakerCooldownMs: Math.max(1000, Number.isFinite(Number(opts.breakerCooldownMs)) ? Math.floor(Number(opts.breakerCooldownMs)) : 300000),
    // 跨重启保留熔断状态（来自 owner-stats.json；无则从零开始）
    initialBreaker: (opts.breakerState && typeof opts.breakerState === 'object') ? {
      consecutiveFailures: Math.max(0, Math.floor(Number(opts.breakerState.consecutiveFailures) || 0)),
      openUntil: Math.max(0, Number(opts.breakerState.circuitOpenUntil) || 0),
      lastFailure: String(opts.breakerState.lastError || ''),
    } : null,
    // 统计回调：成功/失败结果上报给 index.js 落盘 owner-stats.json（可选，缺失时引擎只维护内部熔断计数）
    onOutcome: (typeof opts.onOutcome === 'function') ? opts.onOutcome : null,
  }
  // m-4：安装期校验 retainRatio < thresholdRatio（宿主 validateRatioRetention 同款；否则 selectCompactableRange 稳定返回 null、静默永不压缩）
  if (!(config.thresholdRatio > 0 && config.thresholdRatio <= 1)) {
    throw new Error(`memory-tracks owner: thresholdRatio (${config.thresholdRatio}) must be in (0, 1]`)
  }
  const effectiveRetainRatio = modernPressureTrigger && !config.retainExplicit ? 0 : config.retainRatio
  if (!(effectiveRetainRatio >= 0 && effectiveRetainRatio < config.thresholdRatio)) {
    throw new Error(`memory-tracks owner: retainRatio (${config.retainRatio}) must be >= 0 and < thresholdRatio (${config.thresholdRatio})`)
  }
  // m-1：summarizationProvider / summarizationModel 必须成对（同为空或同为非空），对齐宿主 validateSummarizationPair
  if ((config.summarizationProvider.length === 0) !== (config.summarizationModel.length === 0)) {
    throw new Error('memory-tracks owner: summarizationProvider and summarizationModel must be set together as an empty or non-empty pair')
  }

  class OwnerCompactionEngine extends CompactionEngine {
    constructor(c) {
      super(c)
      this.ownerConfig = config
      this._overflowRetries = new WeakMap()
      this._overflowAgents = new WeakMap()
      this._breaker = config.initialBreaker
        ? { ...config.initialBreaker }
        : { consecutiveFailures: 0, openUntil: 0, lastFailure: '' }
      this._autoRegistered = false
      this._listenerDisposers = []
      this._listenersDisposed = false
    }

    /**
     * 释放自动压缩监听（幂等）。插件热卸载/重载时由 ctx.effect 清理调用；
     * 也允许安装失败/测试显式调用。单个 disposer 抛错不影响其余释放；
     * 释放后 getEngine() 返回 null，即使有残留监听（例如宿主 on() 不返回可用 disposer）也不会再触发压缩。
     */
    disposeAutomaticCompaction() {
      if (this._listenersDisposed) return
      this._listenersDisposed = true
      const ds = Array.isArray(this._listenerDisposers) ? this._listenerDisposers : []
      this._listenerDisposers = []
      for (const d of ds) {
        try { if (typeof d === 'function') d() } catch { /* 单个取消失败不影响其它释放 */ }
      }
    }

    _circuitOpen() {
      const b = this._breaker
      if (!b.openUntil) return false
      if (Date.now() >= b.openUntil) { b.openUntil = 0; b.consecutiveFailures = 0; return false }
      return true
    }

    _recordSuccess(result, trigger) {
      const b = this._breaker
      b.consecutiveFailures = 0
      b.openUntil = 0
      b.lastFailure = ''
      const shadowed = Number(result?.shadowedTokenCount) || 0
      const framed = Number.isFinite(Number(result?.framedTokenCount)) ? Number(result.framedTokenCount) : null
      const outcome = {
        ok: true, trigger: String(trigger || ''), at: Date.now(),
        shadowedTokens: shadowed,
        framedTokens: framed,
        savedTokens: framed === null ? null : Math.max(0, shadowed - framed),
        shadowedNodes: Array.isArray(result?.shadowedSeqs) ? result.shadowedSeqs.length : 0,
        provider: String(result?.provider || ''), model: String(result?.model || ''),
        ...(result?.retention ? {
          requestedKeepTurns: result.retention.requestedKeepTurns,
          effectiveKeepTurns: result.retention.effectiveKeepTurns,
          degraded: result.retention.degraded === true,
        } : {}),
      }
      try { if (config.onOutcome) config.onOutcome(outcome) } catch { /* 统计失败不影响压缩 */ }
    }

    _recordFailure(error, trigger, countForCircuit = true) {
      const b = this._breaker
      if (countForCircuit) b.consecutiveFailures += 1
      b.lastFailure = String(error?.message || error || '').slice(0, 300)
      if (countForCircuit && config.breakerThreshold > 0 && b.consecutiveFailures >= config.breakerThreshold) {
        b.openUntil = Date.now() + config.breakerCooldownMs
        logWarn(logger, `${OWNER_ENGINE_NAME}: 连续 ${b.consecutiveFailures} 次压缩失败，熔断 ${Math.round(config.breakerCooldownMs / 1000)} 秒（自动压缩暂停，手动 /compact 仍可尝试）`)
      }
      try {
        if (config.onOutcome) config.onOutcome({
          ok: false, trigger: String(trigger || ''), at: Date.now(),
          error: b.lastFailure, consecutiveFailures: b.consecutiveFailures,
          circuitOpenUntil: b.openUntil || null,
        })
      } catch { /* ignore */ }
    }

    _countableFailure(error, signal) {
      if (signal && signal.aborted) return false
      if (error && error.name === 'AbortError') return false
      if (error instanceof ManualCompactionError && (error.code === 'busy' || error.code === 'cancelled')) return false
      return true
    }

    /** 状态快照（工作台/诊断读取；不包含任何原文或摘要内容）。 */
    getStatus() {
      const open = this._circuitOpen()
      return {
        mounted: true,
        auto: config.auto,
        autoRegistered: this._autoRegistered,
        circuitOpen: open,
        circuitOpenUntil: this._breaker.openUntil || null,
        consecutiveFailures: this._breaker.consecutiveFailures,
        lastFailure: this._breaker.lastFailure || '',
        breakerThreshold: config.breakerThreshold,
        breakerCooldownMs: config.breakerCooldownMs,
        thresholdRatio: config.thresholdRatio,
        retainRatio: config.retainRatio,
        keepTurns: config.keepTurns,
        summarizationProvider: config.summarizationProvider,
        summarizationModel: config.summarizationModel,
        hostVersion: host.hostVersion || '',
      }
    }

    _deps() {
      const ctxRef = this.ctx
      const meter = svc(ctxRef, 'tokenMeter')
      return {
        host,
        meter,
        summarize: async (input, agent, signal) => {
          // M-1：id 直击优先，否则用 trace/msg-index.json 的 (role, text_sha256) 文本映射；M-2：非重叠覆盖集
          const traceHit = traceSummaryFor(traceReader, agent.session, input.shadowedSeqs || [], msgIndexReader)
          if (traceHit) return traceHit
          return summarizeWithLlm({ ctx: ctxRef, host, input, agent, signal, config, meter })
        },
        recover: (error, agent, sourceEventSeqs, signal) => {
          const c = this.ctx
          if (!c || typeof c.waterfall !== 'function') return false
          return c.waterfall('compaction/summary-error', {
            session: agent.session,
            sourceEventSeqs,
            error,
            ...(signal === undefined ? {} : { signal }),
          }, () => false) === true
        },
      }
    }

    /**
     * B-1 + m-5 + m-6：pressure 路径。
     *   - 窗口来源以 llm.resolveModelInfo(当前路由) 为准；session.requestContext() 只做兜底（日志同时打印两个值与采用的来源）；
     *   - 可选服务 toolResultPruner.pruneSession 先剪工具结果，再重测；
     *   - 有界重试（config.compactionRetries，默认 1）：每次压缩后重测，直到 totalTokens < thresholdTokens 或次数用尽。
     */
    async _compactPressure(agent, header, signal, requireBelowThreshold) {
      const session = agent.session
      const meter = svc(this.ctx, 'tokenMeter')
      if (!meter || typeof meter.measure !== 'function') return null
      const routed = header?.config && header.config.provider && header.config.model
        ? { provider: header.config.provider, model: header.config.model }
        : (agent?.options?.provider && agent?.options?.model ? { provider: agent.options.provider, model: agent.options.model } : undefined)
      if (!routed) return null
      const llm = svc(this.ctx, 'llm')
      let info
      try {
        info = llm && typeof llm.resolveModelInfo === 'function'
          ? await llm.resolveModelInfo(routed.provider, routed.model, signal)
          : undefined
      } catch { info = undefined }
      const infoWindow = info?.context?.contextWindow
      const sessionWindow = session.requestContext?.()?.contextWindow
      const infoValid = Number.isFinite(infoWindow) && infoWindow > 0
      const sessionValid = Number.isFinite(sessionWindow) && sessionWindow > 0
      // B-1：resolveModelInfo 的当前解析值为主；仅缺失/非法时回退 session.requestContext()（日志旧值）
      const contextWindow = infoValid ? infoWindow : (sessionValid ? sessionWindow : undefined)
      const windowSource = infoValid ? 'resolveModelInfo' : (sessionValid ? 'session.requestContext' : 'none')
      dbg({ fn: '_compactPressure', routed, ctxWindowFromSession: sessionWindow, infoWindow, windowSource, contextWindow, defaultMax: info?.defaultMaxTokens, headerMax: header?.config?.maxTokens })
      if (contextWindow === undefined) return null
      const reserved = Number(header?.config?.maxTokens ?? info?.defaultMaxTokens ?? 0) || 0
      const messageBudget = contextWindow - reserved
      // rc.1 的压力阈值已不扣输出预留；默认输出上限接近或大于窗口时也不能直接放弃。
      // messageBudget 只继续服务本插件“保留原始尾部”的换算，负数按 0 处理。
      if (messageBudget <= 0 && !modernPressureTrigger) return null
      // 0.4 起压力阈值不再扣除请求输出预留；retainRatio 仍在保留原始尾部时按消息预算计算。
      const thresholdTokens = modernPressureTrigger
        ? Math.floor(Math.min(contextWindow * config.thresholdRatio, contextWindow - config.headroomTokens))
        : Math.floor(Math.min(contextWindow * config.thresholdRatio, messageBudget - config.headroomTokens))
      if (thresholdTokens <= 0) return null
      const retainTokens = Math.floor(Math.max(0, messageBudget) * config.retainRatio)
      // rc.1 默认 retainTail=false，压力压缩不为“保留原始尾部”另扣 retainTokens；
      // 0.3 旧默认和显式配置 ownerRetainRatio 的 0.4 用户仍按配置保留整节点。
      const effectiveRetainTokens = modernPressureTrigger && !config.retainExplicit ? 0 : retainTokens
      const measureNow = () => {
        try { return meter.measure(session, header) } catch { return meter.measure(session) }
      }
      let measurement = measureNow()
      dbg({ fn: '_compactPressure', contextWindow, reserved, messageBudget, thresholdTokens, retainTokens, effectiveRetainTokens, retainExplicit: config.retainExplicit, totalTokens: measurement?.totalTokens })
      if (measurement.totalTokens < thresholdTokens) return null
      // 低-锁：先 assertNoActiveCompaction 再 pruneSession（对齐宿主 compactPressure 顺序：
      // assert 在 prune 之前；已有未闭合 compaction/start 时不得先改 surface/落剪枝事件）。
      assertNoActiveCompaction(session, host, 'automatic pressure compaction')
      // m-6：剪工具结果再重测（宿主 compactPressure 同款）
      const pruner = svc(this.ctx, 'toolResultPruner')
      if (pruner && typeof pruner.pruneSession === 'function') {
        try { pruner.pruneSession(session) } catch { /* ignore */ }
        measurement = measureNow()
        dbg({ fn: '_compactPressure', pruned: true, totalTokens: measurement?.totalTokens })
        if (measurement.totalTokens < thresholdTokens) return null
      }
      // m-5：有界重试直到压到阈值以下（对齐宿主 compactPressure 的 compactionRetries 循环）。
      const attempts = config.compactionRetries + 1
      let result = null
      if (config.keepTurns > 0) {
        // 留页：普通压力优先硬保最近 N 轮；只有切模型/必须压到阈值，或已逼近硬上限（窗口 90%）时
        // 才按 N→N/2→…→1→0 有界降级，避免少轮长工具链把会话锁死。每次降级都写 warn 并带回结果。
        const highWaterTokens = Math.floor(contextWindow * 0.9)
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          const emergency = requireBelowThreshold || (Number(measurement.totalTokens) || 0) >= highWaterTokens
          let picked = null
          if (emergency) {
            picked = selectRangeWithRetentionFallback(session, measurement, effectiveRetainTokens, host, true, config.keepTurns)
          } else {
            const range = selectCompactableRange(session, measurement, effectiveRetainTokens, host, true, config.keepTurns)
            if (range !== null && !isCheckpointOnlyRange(session, range)) {
              picked = { range, requestedKeepTurns: config.keepTurns, effectiveKeepTurns: config.keepTurns, degraded: false }
            }
          }
          dbg({ fn: '_compactPressure', attempt, emergency, requestedTurns: config.keepTurns, picked: picked ? { start: picked.range.start, end: picked.range.end, effective: picked.effectiveKeepTurns } : null })
          if (picked === null) {
            if (result !== null) {
              if (!requireBelowThreshold) {
                logWarn(logger, `${OWNER_ENGINE_NAME}: 较早期内容已压缩，剩余空间受近期 ${config.keepTurns} 轮保护（${measurement.totalTokens} >= ${thresholdTokens}）；保留成功结果，等待下一轮自然滚动`)
                return result
              }
              throw new Error(`owner compaction: still above threshold after ${attempt} compaction attempt(s) (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens}); remaining range is protected recent dialogue or checkpoint only`)
            }
            if (!requireBelowThreshold) {
              dbg({ fn: '_compactPressure', stop: 'recent-dialogue-protected', totalTokens: measurement.totalTokens, thresholdTokens })
              return null
            }
            throw new Error(`owner compaction: no safe compaction range can reduce context below threshold (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens}); recent ${config.keepTurns} turn(s) are protected`)
          }
          if (picked.degraded) {
            logWarn(logger, `${OWNER_ENGINE_NAME}: ${requireBelowThreshold ? '模型切换' : '逼近上下文硬上限'}，本轮保留轮数由 ${picked.requestedKeepTurns} 降到 ${picked.effectiveKeepTurns}（近期原文仍在 raw/ 对话库）`)
          }
          result = await compactSurfaceRegion(this._deps(), session, picked.range.start, picked.range.end, agent, { owner: 'current-turn', stability: 'whole-surface' }, signal)
          if (result !== null) {
            result.retention = { requestedKeepTurns: picked.requestedKeepTurns, effectiveKeepTurns: picked.effectiveKeepTurns, degraded: picked.degraded }
          }
          measurement = measureNow()
          dbg({ fn: '_compactPressure', attempt, afterTokens: measurement?.totalTokens, thresholdTokens })
          if (measurement.totalTokens < thresholdTokens) return result
        }
        if (result !== null && !requireBelowThreshold) {
          logWarn(logger, `${OWNER_ENGINE_NAME}: ${attempts} 次有界重试后仍高于阈值（${measurement.totalTokens} >= ${thresholdTokens}），保留已成功的压缩结果，不再烧模型`)
          return result
        }
        throw new Error(`owner compaction: still above threshold after ${attempts} compaction attempt(s) (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens})`)
      }
      // keepTurns=0：保持原宿主对齐行为（既有回归覆盖有界重试耗尽与返回 null）。
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const range = selectCompactableRange(session, measurement, effectiveRetainTokens, host, true, 0)
        dbg({ fn: '_compactPressure', attempt, range: range ? { start: range.start, end: range.end } : null })
        if (range === null) {
          if (result === null && !requireBelowThreshold) return null
          if (result === null) {
            throw new Error(`owner compaction: no safe compaction range can reduce context below threshold (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens})`)
          }
          throw new Error(`owner compaction: still above threshold after ${attempt} compaction attempt(s) (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens}); no further safe compaction range`)
        }
        // 再压只会压到已经落地的 checkpoint（没有新的原始内容可压）→ 停止重试，避免自噬。
        // 这不是「次数耗尽」：已有一次成功的压缩落地，非 requireBelowThreshold（普通 pressure）时返回该结果；
        // requireBelowThreshold（模型切换）时仍高于阈值必须报错，否则会静默切到更小窗口的模型。
        if (isCheckpointOnlyRange(session, range)) {
          dbg({ fn: '_compactPressure', stop: 'checkpoint-only-range', attempt })
          // 跨调用同样禁止自噬：上一次 pressure 压完后总量仍略高于阈值时，下一次 pre-step
          // 得到的唯一区间仍是刚写下的 checkpoint。再摘要它既降不下去，又会每个 step 白花一次 LLM。
          if (!requireBelowThreshold) return result
          throw new Error(`owner compaction: still above threshold after ${attempt} compaction attempt(s) (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens}); the remaining range is only the checkpoint`)
        }
        result = await compactSurfaceRegion(this._deps(), session, range.start, range.end, agent, { owner: 'current-turn', stability: 'whole-surface' }, signal)
        measurement = measureNow()
        dbg({ fn: '_compactPressure', attempt, afterTokens: measurement?.totalTokens, thresholdTokens })
        if (measurement.totalTokens < thresholdTokens) return result
      }
      throw new Error(`owner compaction: still above threshold after ${attempts} compaction attempt(s) (${measurement.totalTokens} estimated tokens >= threshold ${thresholdTokens})`)
    }

    async compactIfNeeded(agent, trigger, signal) {
      let result = null
      try {
        if (this._circuitOpen()) {
          dbg({ fn: 'compactIfNeeded', trigger, circuit: 'open' })
          return null
        }
        const session = agent?.session
        dbg({ fn: 'compactIfNeeded', trigger, hasSession: Boolean(session), sessionId: session?.id })
        if (!session) return null
        const meter = svc(this.ctx, 'tokenMeter')
        dbg({ fn: 'compactIfNeeded', trigger, hasMeter: Boolean(meter), measureFn: typeof meter?.measure })
        if (!meter || typeof meter.measure !== 'function') return null
        const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
        dbg({ fn: 'compactIfNeeded', trigger, headerConfig: header?.config })
        const routed = header?.config && header.config.provider && header.config.model
          ? { provider: header.config.provider, model: header.config.model }
          : (agent?.options?.provider && agent?.options?.model ? { provider: agent.options.provider, model: agent.options.model } : undefined)
        dbg({ fn: 'compactIfNeeded', trigger, routed })
        if (!routed) return null

        if (trigger === 'pressure') {
          result = await this._compactPressure(agent, header, signal, false)
          if (result !== null) this._recordSuccess(result, trigger)
          return result
        }

        if (trigger === 'context-overflow') {
          // 低-锁：先 assertNoActiveCompaction 再 pruneSession（已有未闭合 compaction/start 时不得先剪枝改 surface）
          assertNoActiveCompaction(session, host, 'context-overflow compaction')
          // m-6：超窗常由超大工具输出引起，再调可选服务 toolResultPruner.pruneSession（取不到就跳过）
          const pruner = svc(this.ctx, 'toolResultPruner')
          if (pruner && typeof pruner.pruneSession === 'function') {
            try { pruner.pruneSession(session) } catch { /* ignore */ }
            dbg({ fn: 'compactIfNeeded', trigger, pruned: true })
          }
          const measurement = meter.measure(session)
          dbg({ fn: 'compactIfNeeded', trigger, totalTokens: measurement?.totalTokens })
          // 超窗是最后一道抢救：先尽量保近期；只有保近期后无可压早期范围（或只剩 checkpoint）时
          // 才按有界阶梯减少保留轮数。绝不再摘要 checkpoint 自己，降级写 warn 并带回结果。
          const picked = selectRangeWithRetentionFallback(session, measurement, 0, host, false, config.keepTurns)
          dbg({ fn: 'compactIfNeeded', trigger, picked: picked ? { start: picked.range.start, end: picked.range.end, requested: picked.requestedKeepTurns, effective: picked.effectiveKeepTurns } : null })
          if (picked === null) return null
          if (picked.degraded) logWarn(logger, `${OWNER_ENGINE_NAME}: 上下文已真实超窗，保留轮数由 ${picked.requestedKeepTurns} 降到 ${picked.effectiveKeepTurns} 以恢复会话（较早原文仍在 raw/ 对话库）`)
          result = await compactSurfaceRegion(this._deps(), session, picked.range.start, picked.range.end, agent, { owner: 'current-turn', stability: 'whole-surface' }, signal)
          if (result !== null) result.retention = { requestedKeepTurns: picked.requestedKeepTurns, effectiveKeepTurns: picked.effectiveKeepTurns, degraded: picked.degraded }
          if (result !== null) this._recordSuccess(result, trigger)
          return result
        }
        return null
      } catch (error) {
        dbg({ fn: 'compactIfNeeded', trigger, threw: String(error?.message || error), stack: String(error?.stack || '').split('\n').slice(0, 4) })
        logWarn(logger, `${OWNER_ENGINE_NAME}: compactIfNeeded(${trigger}) failed: ${error?.message || error}`)
        if (this._countableFailure(error, signal)) this._recordFailure(error, trigger)
        return null
      }
    }

    async compactNow(agent, signal, sourceCommandId) {
      try { signal?.throwIfAborted?.() } catch (e) { throw e }
      try {
        const r = await this._compactNowInner(agent, signal, sourceCommandId)
        if (r !== null) this._recordSuccess(r, 'manual')
        return r
      } catch (error) {
        // 手动 /compact 计入统计，但不触发自动压缩熔断（熔断只暂停自动触发；手动仍由用户显式发起）。
        if (this._countableFailure(error, signal)) this._recordFailure(error, 'manual', false)
        throw error
      }
    }

    async _compactNowInner(agent, signal, sourceCommandId) {
      const session = agent?.session
      const runMaintenance = agent?.runMaintenance
      const inner = async (operationSignal) => {
        operationSignal?.throwIfAborted?.()
        const meter = svc(this.ctx, 'tokenMeter')
        if (!session || !meter) return null
        // 手动压缩是显式救火：先按配置保留近期；若没有可压的早期原文（或只剩 checkpoint），
        // 才按有界阶梯降级，确保 /compact 不会虚假成功，也不会把 checkpoint 再摘要一遍。
        const picked = selectRangeWithRetentionFallback(session, meter.measure(session), 0, host, true, config.keepTurns)
        if (picked === null) return null
        if (picked.degraded) logWarn(logger, `${OWNER_ENGINE_NAME}: 手动压缩，保留轮数由 ${picked.requestedKeepTurns} 降到 ${picked.effectiveKeepTurns}（较早原文仍在 raw/ 对话库）`)
        const range = picked.range
        const sessionsSvc = svc(this.ctx, 'sessions')
        const compacted = await compactSurfaceRegion(
          this._deps(),
          session,
          range.start,
          range.end,
          agent,
          {
            owner: null,
            stability: 'selected-span',
            ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
            ...(sessionsSvc && typeof sessionsSvc.flush === 'function'
              ? { flush: async () => { await sessionsSvc.flush(session) } }
              : {}),
          },
          operationSignal,
        )
        if (compacted !== null) compacted.retention = { requestedKeepTurns: picked.requestedKeepTurns, effectiveKeepTurns: picked.effectiveKeepTurns, degraded: picked.degraded }
        return compacted
      }
      if (typeof runMaintenance !== 'function') {
        return inner(signal)
      }
      const job = async (agentSignal) => {
        const operationSignal = signal && agentSignal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([agentSignal, signal])
          : (signal || agentSignal)
        try {
          return await inner(operationSignal)
        } catch (error) {
          if (agentSignal?.aborted && operationSignal?.reason === agentSignal.reason) {
            throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error })
          }
          operationSignal?.throwIfAborted?.()
          throw error
        }
      }
      // m-7：只把 runMaintenance 的同步拒绝包成 busy（agent 非空闲）；异步错误（摘要失败、token-meter 不匹配等）原样透传
      let pending
      try {
        pending = runMaintenance.call(agent, job)
      } catch (error) {
        throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })
      }
      return await pending
    }

    async compactRegion(start, end, agent, signal) {
      try {
        const r = await compactSurfaceRegion(
          this._deps(),
          agent.session,
          start,
          end,
          agent,
          { owner: 'current-turn', stability: 'whole-surface' },
          signal,
        )
        if (r !== null) this._recordSuccess(r, 'region')
        return r
      } catch (error) {
        if (this._countableFailure(error, signal)) this._recordFailure(error, 'region', false)
        throw error
      }
    }
  }

  let engine = null
  // 监听闭包只在 engine 仍持有监听时返回引擎；dispose 之后返回 null，残留监听自动变成 no-op。
  const getEngine = () => (engine && !engine._listenersDisposed ? engine : null)
  let listenerDisposers = []
  if (config.auto) {
    // 先接线、后占座：监听注册失败时抛错，此时尚未调用 super(c) 占座（不会半启用）。
    listenerDisposers = registerAutomaticCompaction(ctx, getEngine, host, config, logger)
  }
  try {
    engine = new OwnerCompactionEngine(ctx)
  } catch (error) {
    for (const d of listenerDisposers) { try { d() } catch { /* ignore */ } }
    throw error
  }
  engine._listenerDisposers = listenerDisposers
  engine._autoRegistered = config.auto
  // L1（rc.2）：把监听释放挂到所属 fiber 的 effect 上——插件热卸载/重载时由 Cordis 生命周期真实调用。
  // 不依赖 ctx.on('dispose')（Cordis 4 不派发该事件）；ctx.effect 缺失（极简 fake ctx）时由调用方显式释放。
  if (config.auto && listenerDisposers.length && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => { engine.disposeAutomaticCompaction() }, 'memory-tracks owner compaction listeners')
    } catch (e) {
      logWarn(logger, `memory-tracks owner: 监听释放钩子注册失败（${e?.message || e}），改由卸载路径兜底`)
    }
  }
  return engine
}

/** m-9：与宿主 switchedHeader 同义——新选路由与上次持久化路由不同则返回切换后的 header，否则 undefined。 */
function switchedHeader(previous, selection) {
  if (!previous || !selection) return undefined
  const cfg = previous.config
  if (!cfg || !cfg.provider || !cfg.model) return undefined
  if (cfg.provider === selection.provider && cfg.model === selection.model) return undefined
  const config = { ...cfg, provider: selection.provider, model: selection.model }
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort
  else config.reasoningEffort = selection.reasoningEffort
  if (previous.adapterDefaults?.maxTokens === true) delete config.maxTokens
  const header = { ...previous, config }
  delete header.adapterDefaults
  return header
}

export default { installOwnerEngine, loadHostModules, selectCompactableRange, probeHostCapabilities, probeOwnerAvailability, usesRequestFinish }
