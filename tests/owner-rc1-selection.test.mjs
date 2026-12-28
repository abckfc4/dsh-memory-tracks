/**
 * DSH 0.4.0-rc.1 owner 区间选择回归。
 * rc.1 从“保护首条 user + 保留原始尾部”改为 answered-history / keepUnread：
 *   - 初始 system 永远不进区间，已有回答的首条 user 可以压；
 *   - pressure / manual 保留未读的 assistant+tool/result 步骤（keepUnread=true）；
 *   - overflow / max-tokens cut 允许把未读步骤一起替换（keepUnread=false）；
 *   - 区间终点必须是可进入请求的 assistant 回复或 tool/result，并满足配对平衡。
 * 这些用例用真实 Session/CompactionEngine 模块覆盖旧算法会选空或选错段的常见尾部。
 */
import { installOwnerEngine, loadHostModules, selectCompactableRange } from '../lib/owner-engine.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
if (!host) { console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction'); process.exit(1) }
const modernHost = { ...host, hostVersion: '0.4.0-rc.1' }
const tmp = mkdtempSync(join(tmpdir(), 'owner-rc1-selection-'))
const llm = host.llm

let makeSession
if (host.sessionStore && typeof host.sessionStore.Session?.fromData === 'function' && host.sessionData?.ArraySessionData) {
  const { Session } = host.sessionStore
  const { ArraySessionData } = host.sessionData
  const { checkSessionLog } = host.session
  const stub = { getState() { return undefined }, getStates() { return undefined } }
  makeSession = (id) => Session.fromData(new ArraySessionData(checkSessionLog(host.session.SessionId(id), undefined, undefined, undefined, 'snapshot'), stub), { mode: 'create' })
} else {
  const { Session, SessionId } = host.session
  makeSession = (id) => Session.create(SessionId(id))
}
const user = (text) => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'human', form: 'text', text } })
const assistant = (text, toolCall) => llm.createAssistantMessage({
  content: [{ type: 'text', text }, ...(toolCall ? [{ type: 'tool-call', id: toolCall, name: 'read', arguments: '{}' }] : [])],
  source: { provider: 'fake', model: 'fake-model' },
})
const toolResult = (callId, text) => llm.createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false })

function base(id) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('system') }, { surfaceOp: 'append' })
  return s
}
function addTurn(s, step, text, { toolCall, result } = {}) {
  const u = s.append('user/message', user(text), { surfaceOp: 'append' })
  const a = s.append('assistant/message', { turn: 0, step, message: assistant(`reply ${step}`, toolCall), stream: [] }, { surfaceOp: 'append' })
  const r = result ? s.append('tool/result', { turn: 0, step, message: toolResult(toolCall, result) }, { surfaceOp: 'append' }) : undefined
  return { u: u.seq, a: a.seq, r: r?.seq }
}
const types = (s) => s.surface.nodes.map((seq) => {
  const e = s.eventAt(seq)
  return `${e.type}${e.type === 'user/message' && e.data?.source?.kind === 'compact-checkpoint' ? '(checkpoint)' : ''}`
})

function makeMeter(perNode = 200) {
  return {
    measure(session) {
      const nodes = session.surface.nodes.map((seq) => ({ seq, tokens: perNode, heuristicTokens: perNode }))
      const total = nodes.length * perNode
      return { logRevision: session.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      let chars = 0
      for (const block of msg?.content || []) if (block?.type === 'text') chars += String(block.text || '').length
      return Math.ceil(chars / 4)
    },
  }
}

function makeLlm(text = '简短摘要') {
  const calls = []
  return {
    calls,
    async resolveModelInfo() { return { context: { contextWindow: 100000 }, defaultMaxTokens: 4096 } },
    stream(options) {
      calls.push(options)
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

function mount(name, session, { retainRatio = 0, thresholdRatio = 0.01 } = {}) {
  const fakeLlm = makeLlm()
  let compaction
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { handlers.set(evt, fn); return () => handlers.delete(evt) },
    effect() {},
    get(name) { if (name === 'compaction') return compaction; if (name === 'tokenMeter') return makeMeter(); if (name === 'llm') return fakeLlm },
    reflect: { provide(name, value) { if (name === 'compaction') { compaction = value; return () => { compaction = undefined } } return () => {} }, get(name) { return name === 'compaction' ? compaction : undefined } },
    get compaction() { return compaction },
  }
  const engine = installOwnerEngine(ctx, { host: modernHost, auto: false, traceDir: join(tmp, `no-trace-${name}`), thresholdRatio, retainRatio })
  const agent = { session, options: { provider: 'fake', model: 'fake-model' }, async runMaintenance(task) { return task(new AbortController().signal) } }
  return { engine, agent, fakeLlm }
}

try {
  // A. [S,U1,A1(call),T1]：旧算法在超窗时返回 null；rc.1 overflow 必须整对替换并让 request-finish 得以重试。
  {
    const s = base('sel-overflow-tool-tail')
    const t = addTurn(s, 1, '请读取文件', { toolCall: 'call-1', result: '工具结果' })
    const nodes = [...s.surface.nodes]
    const range = selectCompactableRange(s, makeMeter().measure(s), 0, modernHost, false)
    ok(range && range.start === t.u && range.end === t.r, `选择：overflow 的未读 tool 尾部一起选中 U1..T1（${JSON.stringify(range)}）`)
    const { engine, agent } = mount('overflow-tool-tail', s)
    const result = await engine.compactIfNeeded(agent, 'context-overflow', new AbortController().signal)
    ok(result !== null && JSON.stringify(result.shadowedSeqs) === JSON.stringify(nodes.slice(1)), 'overflow：[S,U1,A1(call),T1] 真实非空、替换 U1..T1 整对')
    ok(JSON.stringify(types(s)) === JSON.stringify(['system/message', 'user/message(checkpoint)']), `overflow：只留初始 system 与新 checkpoint（实际 ${types(s).join(',')}）`)
  }

  // B. [S,U1,A1]：旧算法 /compact 返回 null；rc.1 manual 应实际压 U1..A1。
  {
    const s = base('sel-manual-short')
    const t = addTurn(s, 1, '第一问')
    s.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    const { engine, agent } = mount('manual-short', s)
    const result = await engine.compactNow(agent, new AbortController().signal)
    ok(result !== null && JSON.stringify(result.shadowedSeqs) === JSON.stringify([t.u, t.a]), 'manual：[S,U1,A1] /compact 非空，精确压 U1..A1')
    ok(JSON.stringify(types(s)) === JSON.stringify(['system/message', 'user/message(checkpoint)']), `manual：首条 user 在已有回答后可折入 checkpoint（实际 ${types(s).join(',')}）`)
  }

  // C. [S,U1,A1,U2,A2]：旧算法只压 A1..U2；rc.1 压完整问答 U1..A2。
  {
    const s = base('sel-manual-four')
    const t1 = addTurn(s, 1, '第一问')
    const t2 = addTurn(s, 2, '第二问')
    const expected = [t1.u, t1.a, t2.u, t2.a]
    s.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    const { engine, agent } = mount('manual-four', s)
    const result = await engine.compactNow(agent, new AbortController().signal)
    ok(result !== null && JSON.stringify(result.shadowedSeqs) === JSON.stringify(expected), `manual：[S,U1,A1,U2,A2] 精确 shadowedSeqs=U1,A1,U2,A2（实际 ${JSON.stringify(result?.shadowedSeqs)}）`)
    ok(types(s).join(',') === 'system/message,user/message(checkpoint)', 'manual：整段问答成一个 checkpoint，不留下无问题的首条 user')
  }

  // D. compactRegion 对外按 rc.1 校验：允许从首条 user 开始，只拒绝初始 system。
  {
    const s = base('sel-region')
    const t = addTurn(s, 1, '第一问')
    const { engine, agent } = mount('region', s)
    let accepted = null, err = null
    try { accepted = await engine.compactRegion(t.u, t.a, agent, new AbortController().signal) } catch (e) { err = e }
    ok(accepted !== null && JSON.stringify(accepted.shadowedSeqs) === JSON.stringify([t.u, t.a]) && err === null, 'compactRegion：rc.1 合法区间 U1..A1 被接受')
    const s2 = base('sel-region-system')
    const tSystem = addTurn(s2, 1, '第一问')
    const second = mount('region-system', s2)
    let rejected = null
    try { await second.engine.compactRegion(s2.surface.nodes[0], tSystem.a, second.agent, new AbortController().signal) } catch (e) { rejected = e }
    ok(rejected && /protected initial system/.test(String(rejected.message)), 'compactRegion：仍拒绝把初始 system 放进区间')
  }

  // E. [S,U1,A1,U2,A2(call),T2]：pressure keepUnread=true 保留未读步骤；overflow keepUnread=false 替换它。
  {
    const s = base('sel-pressure-unread')
    const t1 = addTurn(s, 1, '已读的历史')
    const t2 = addTurn(s, 2, '刚调工具尚未回答', { toolCall: 'call-2', result: '未读工具结果' })
    const { engine, agent } = mount('pressure-unread', s, { thresholdRatio: 0.01, retainRatio: 0 })
    const result = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    ok(result !== null && JSON.stringify(result.shadowedSeqs) === JSON.stringify([t1.u, t1.a, t2.u]), `pressure keepUnread：只压已读的 U1,A1,U2，留下 A2+ToolResult（实际 ${JSON.stringify(result?.shadowedSeqs)}）`)
    ok(JSON.stringify(types(s)) === JSON.stringify(['system/message', 'user/message(checkpoint)', 'assistant/message', 'tool/result']), `pressure keepUnread：未读调用与结果原样留在 checkpoint 后（实际 ${types(s).join(',')}）`)
  }
  {
    const s = base('sel-overflow-unread')
    const t1 = addTurn(s, 1, '已读历史')
    const t2 = addTurn(s, 2, '当前未读调用', { toolCall: 'call-2', result: '未读工具结果' })
    const { engine, agent } = mount('overflow-unread', s)
    const result = await engine.compactIfNeeded(agent, 'context-overflow', new AbortController().signal)
    ok(result !== null && JSON.stringify(result.shadowedSeqs) === JSON.stringify([t1.u, t1.a, t2.u, t2.a, t2.r]), 'overflow keepUnread=false：末尾未读的 A2+ToolResult 一并替换')
    ok(types(s).join(',') === 'system/message,user/message(checkpoint)', 'overflow keepUnread=false：替换后只剩 system 与 checkpoint')
  }

  // F. 旧选择函数在未传 keepUnread 时仍保留旧算法（供旧宿主/旧回归使用），不污染 0.3。
  {
    const s = base('sel-legacy-shape')
    const t1 = addTurn(s, 1, '第一问')
    const t2 = addTurn(s, 2, '第二问')
    const r = selectCompactableRange(s, makeMeter().measure(s), 0, modernHost)
    ok(r && r.end === t2.u && r.start !== t1.u, '选择兼容：不传 keepUnread 保留 1.3.0 旧算法（start 跳过首条 user）')
  }
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
