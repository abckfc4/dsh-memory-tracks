/**
 * 留页近期保护回归：压缩只动较早对话，最后 N 条真人发言及其回答+工具步骤留在 surface。
 * 同时确认专属名称是独立展示名，不改协议 backend id。
 */
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  OWNER_ENGINE_NAME, OWNER_ENGINE_LABEL, DEFAULT_OWNER_KEEP_TURNS,
  installOwnerEngine, loadHostModules, selectCompactableRange,
  retentionLadder, selectRangeWithRetentionFallback,
} from '../lib/owner-engine.mjs'

const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
assert.ok(host, '需要宿主 @deepseek-ai/dsh-compaction 才能跑本组测试')
const modernHost = { ...host, hostVersion: '0.4.0-rc.1' }
const llm = host.llm
const tmp = mkdtempSync(join(tmpdir(), 'owner-pagekeeper-'))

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
const user = (text) => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', form: 'text', text } })
const assistant = (text, toolCall) => llm.createAssistantMessage({
  content: [{ type: 'text', text }, ...(toolCall ? [{ type: 'tool-call', id: toolCall, name: 'read', arguments: '{}' }] : [])],
  source: { provider: 'fake', model: 'fake-model' },
})
const toolResult = (callId, text) => llm.createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false })
const base = (id) => {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('system') }, { surfaceOp: 'append' })
  return s
}
const addTurn = (s, i, withTool = false) => {
  const toolCall = withTool ? `call-${i}` : undefined
  const u = s.append('user/message', user(`问题 ${i}：这段近期原文要留着`), { surfaceOp: 'append' })
  const a = s.append('assistant/message', { turn: 0, step: i, message: assistant(`回答 ${i}：这段也要留着`, toolCall), stream: [] }, { surfaceOp: 'append' })
  const r = withTool ? s.append('tool/result', { turn: 0, step: i, message: toolResult(toolCall, '工具结果也属于这一轮') }, { surfaceOp: 'append' }) : undefined
  return { u: u.seq, a: a.seq, r: r?.seq }
}
const meter = (perNode = 200) => ({
  measure(session) {
    const nodes = session.surface.nodes.map((seq) => ({ seq, tokens: perNode, heuristicTokens: perNode }))
    return { totalTokens: nodes.length * perNode, nodes }
  },
  estimateMessage(msg) {
    let chars = 0
    for (const block of msg?.content || []) if (block?.type === 'text') chars += String(block.text || '').length
    return Math.ceil(chars / 4)
  },
})

let pass = 0
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`  ok   ${name}`) }

ok(OWNER_ENGINE_NAME === '留页' && OWNER_ENGINE_LABEL === '留页压缩引擎' && DEFAULT_OWNER_KEEP_TURNS === 6, '专属名：留页压缩引擎，插件默认保留最近 6 轮真人对话')

for (const [mode, flavor] of [['旧宿主/实际 0.3 路径', host], ['0.4 answered-history 路径', { ...host, hostVersion: '0.4.0-rc.1' }]]) {
  const s = base(`keep-${mode}`)
  const turns = Array.from({ length: 10 }, (_, k) => addTurn(s, k + 1, k === 8)) // 倒数第 2 轮带 tool/result
  const r = selectCompactableRange(s, meter().measure(s), 0, flavor, true, 3)
  ok(r !== null, `${mode}：有较早期内容可压`)
  ok(r.end < turns[7].u && r.end >= turns[6].u, `${mode}：压缩止于倒数第 3 条真人发言之前（实际 end=${r.end}, 保护边界=${turns[7].u}）`)
  const shadowed = new Set(s.surface.nodes.slice(s.surface.nodes.indexOf(r.start), s.surface.nodes.indexOf(r.end) + 1))
  ok(turns.slice(7).every((t) => [t.u, t.a, t.r].filter(Boolean).every((seq) => !shadowed.has(seq))), `${mode}：最近 3 条真人发言、回答和其中工具结果全部原样保留`)
}

{
  const s = base('keep-small')
  const turns = Array.from({ length: 2 }, (_, k) => addTurn(s, k + 1))
  const r = selectCompactableRange(s, meter().measure(s), 0, host, true, 6)
  ok(r === null && s.surface.nodes.includes(turns[0].u), '只有 2 条真人发言 < 保留 6 条：宁可不压，不吞掉全部近期对话')
}
{
  // 保留比例很低时（实际用户当前配置 0.02），按轮保护仍把最后 3 轮原文留住。
  const s = base('keep-vs-ratio')
  const turns = Array.from({ length: 8 }, (_, k) => addTurn(s, k + 1))
  const r = selectCompactableRange(s, meter().measure(s), 10, host, true, 3)
  ok(r !== null && r.end < turns[5].u && turns.slice(5).every((t) => t.u > r.end && t.a > r.end), '低 token 保留比例下，按轮保护优先于按比例缩尾')
  const legacy = selectCompactableRange(s, meter().measure(s), 10, host, true, 0)
  ok(legacy === null || legacy.end > r.end, '显式 keepTurns=0 不启用按轮扩展，保持旧算法（既有回归另行覆盖旧行为）')
}

{
  // 插件入口把默认值传进引擎；直接调用引擎不传时为 0，老测试可保持原样。
  let installed
  const ctx = {
    logger: { info() {}, warn() {} }, on() { return () => {} }, effect() {},
    get(name) { if (name === 'compaction') return installed; if (name === 'tokenMeter') return meter(); if (name === 'llm') return { async resolveModelInfo() { return { context: { contextWindow: 100000 }, defaultMaxTokens: 4096 } } } },
    reflect: { provide(name, value) { if (name === 'compaction') { installed = value; return () => {} } return () => {} }, get(name) { return name === 'compaction' ? installed : undefined } },
    get compaction() { return installed },
  }
  const engine = installOwnerEngine(ctx, { host, auto: false, thresholdRatio: 0.35, keepTurns: 3 })
  ok(engine.getStatus().keepTurns === 3 && engine.getStatus().retainRatio === 0.16, '引擎状态如实报告留页保留策略')
}

{
  const ui = readFileSync(join(import.meta.dirname, '..', 'ui', 'workbench.js'), 'utf8')
  ok(ui.includes("'留页 · 对话压缩'") && ui.includes('启用留页压缩') && !ui.includes('启用对话压缩（owner 引擎）'), '工作台以专属名「留页」显示，不再把按钮叫作 owner 引擎')
  ok(ui.includes('最近 ${Number(comp.engine.keepTurns)} 轮真人对话') && ui.includes('raw/') && ui.includes('对话库'), '工作台写明近期原文保留与早期对话库归档')
}

function makeLlm(text = '留页测试摘要') {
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

function mountEngine(name, session, hostFlavor, extra = {}) {
  const fakeLlm = makeLlm()
  const outcomes = []
  const warns = []
  let compaction
  const ctx = {
    logger: { info() {}, warn(m) { warns.push(String(m)) } },
    on() { return () => {} }, effect() {},
    get(name) { if (name === 'compaction') return compaction; if (name === 'tokenMeter') return meter(); if (name === 'llm') return fakeLlm },
    reflect: { provide(name, value) { if (name === 'compaction') { compaction = value; return () => {} } return () => {} }, get(name) { return name === 'compaction' ? compaction : undefined } },
    get compaction() { return compaction },
  }
  const engine = installOwnerEngine(ctx, {
    host: hostFlavor, auto: false, traceDir: join(tmp, `no-trace-${name}`), thresholdRatio: 0.01, retainRatio: 0, keepTurns: 6,
    onOutcome(o) { outcomes.push(o) }, ...extra,
  })
  const agent = {
    session, options: { provider: 'fake', model: 'fake-model' },
    async runMaintenance(task) { return task(new AbortController().signal) },
  }
  return { engine, agent, fakeLlm, outcomes, warns }
}

ok(JSON.stringify(retentionLadder(6)) === JSON.stringify([6, 3, 1, 0]) && JSON.stringify(retentionLadder(0)) === JSON.stringify([0]) && JSON.stringify(retentionLadder(-3)) === JSON.stringify([0]), '降级阶梯有界：6→3→1→0，0/负数归零')

try {
  // Grok 红队 P0-2：0.4 路径第一次只压掉较早两轮，最近六轮本身仍超阈值。
  // 第二次选不出范围时不得误报失败/熔断；应把已成功的压缩如实计成功并保留结果。
  {
    const s = base('pk-p0-2-recent-too-big')
    Array.from({ length: 8 }, (_, k) => addTurn(s, k + 1))
    const { engine, agent, fakeLlm, outcomes, warns } = mountEngine('p0-2', s, modernHost)
    const r = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    ok(r !== null && r.retention && r.retention.requestedKeepTurns === 6 && r.retention.effectiveKeepTurns === 6 && r.retention.degraded === false, 'P0-2：普通压力先硬保最近 6 轮，压掉较早 2 轮')
    ok(fakeLlm.calls.length === 1 && outcomes.length === 1 && outcomes[0].ok === true && outcomes[0].failed !== true, 'P0-2：第二次只剩 checkpoint/近期保护 → 只压 1 次、记成功不误报失败')
    ok(outcomes[0].requestedKeepTurns === 6 && outcomes[0].effectiveKeepTurns === 6 && outcomes[0].degraded === false, 'P0-2：统计如实记本次实际保留 6 轮')
    ok(warns.some((m) => /剩余空间受近期 6 轮保护.*保留成功结果/.test(m)), 'P0-2：明确记录为何停在阈值之上，不假装已降到阈值以下')
    ok(s.surface.replaceGeneration === 1 && engine.getStatus().consecutiveFailures === 0, 'P0-2：不触发失败熔断，已落地压缩保留')
  }

  // Grok 红队 P0-1：只有 1 条真人消息 + 多工具步骤。普通压力守住近期；真实超窗/手动救火才允许有界降级到 0。
  {
    const s = base('pk-p0-1-few-turns')
    addTurn(s, 1, true)
    const { engine, agent, fakeLlm, outcomes, warns } = mountEngine('p0-1-pressure', s, modernHost)
    const rp = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    ok(rp === null && fakeLlm.calls.length === 0 && s.surface.replaceGeneration === 0, 'P0-1：普通压力下仅 1 轮真人对话被保护，不压也不白调模型')

    const rOverflow = await engine.compactIfNeeded(agent, 'context-overflow', new AbortController().signal)
    ok(rOverflow !== null && rOverflow.retention && rOverflow.retention.requestedKeepTurns === 6 && rOverflow.retention.effectiveKeepTurns === 0 && rOverflow.retention.degraded === true, 'P0-1：真实超窗有界降级到 0 轮并成功恢复，不永久卡死')
    ok(fakeLlm.calls.length === 1 && outcomes.at(-1).ok === true && outcomes.at(-1).effectiveKeepTurns === 0 && outcomes.at(-1).degraded === true, 'P0-1：超窗降级写入真实统计，未冒充完整保留 6 轮')
    ok(warns.some((m) => /上下文已真实超窗，保留轮数由 6 降到 0/.test(m)) && s.surface.nodes.length === 2, 'P0-1：超窗降级明确告警，只留 system+checkpoint，原文仍另有 raw 库')

    const s2 = base('pk-p0-1-manual')
    addTurn(s2, 1, true)
    const m = mountEngine('p0-1-manual-engine', s2, modernHost)
    m.agent.session.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    const rm = await m.engine.compactNow(m.agent, new AbortController().signal)
    ok(rm !== null && rm.retention && rm.retention.effectiveKeepTurns === 0 && rm.retention.degraded === true && m.outcomes[0].ok === true, 'P0-1：手动压缩也能有界降级救火，返回真实生效轮数')
  }

  // Grok 红队 P0-3：0.3 旧路径一旦只剩 checkpoint，超窗/手动不得再摘要 checkpoint；要降级去压真正的原文。
  {
    const s = base('pk-p0-3-legacy-checkpoint')
    const turns = Array.from({ length: 8 }, (_, k) => addTurn(s, k + 1))
    const { engine, agent, fakeLlm, outcomes, warns } = mountEngine('p0-3-legacy', s, host)
    const first = await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)
    ok(first !== null && first.retention.effectiveKeepTurns === 6 && fakeLlm.calls.length === 1, 'P0-3：旧宿主路径先保住最近 6 轮，仅压较早原文')
    const checkpointSeq = s.surface.nodes.find((seq) => isCheckpoint(s, seq))
    ok(checkpointSeq !== undefined && s.surface.nodes.includes(turns[7].a), 'P0-3：检查点在位且最近回答原样保留')
    s.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    const before = fakeLlm.calls.length
    const manual = await engine.compactNow(agent, new AbortController().signal)
    ok(manual !== null && manual.shadowedSeqs.includes(checkpointSeq) && manual.shadowedSeqs.some((seq) => seq !== checkpointSeq), 'P0-3：手动压缩仍可滚动合并 checkpoint 与较早原文，但绝不只压 checkpoint 自己')
    ok(manual.retention.effectiveKeepTurns === 3 && manual.retention.degraded === true && fakeLlm.calls.length === before + 1, 'P0-3：旧路径手动压缩明确降级到 3 轮且有界，只调一次模型')
    ok(warns.some((m) => /手动压缩，保留轮数由 6 降到 3/.test(m)) && outcomes.at(-1).ok === true && outcomes.at(-1).effectiveKeepTurns === 3, 'P0-3：手动降级写入 warn 与统计，不虚假声称保留 6 轮')
  }

  // Grok 红队 P1-1：同一轮连发多条真人碎片只算一轮，不能挤掉上一完整问答。
  {
    const s = base('pk-p1-1-fragments')
    const older = addTurn(s, 1)
    const prev = addTurn(s, 2)
    for (let i = 0; i < 6; i += 1) s.append('user/message', user(`当前轮的第 ${i + 1} 条碎片`), { surfaceOp: 'append' })
    for (const flavor of [host, modernHost]) {
      const r = selectCompactableRange(s, meter().measure(s), 0, flavor, true, 2)
      ok(r !== null && r.end === older.a && r.end < prev.u, 'P1-1：连发 6 条碎片只占当前 1 轮，上一完整问答仍被原样保留')
    }
  }

  // 独立复测 P2：倒数第 N 轮本身含多条连续真人消息时，边界必须退到该轮第一条，不能从中间切开。
  {
    const s = base('pk-turn-boundary-fragments')
    const built = []
    for (let i = 1; i <= 8; i += 1) {
      if (i === 3) {
        const u1 = s.append('user/message', user('第三轮第一条'), { surfaceOp: 'append' }).seq
        const u2 = s.append('user/message', user('第三轮补充'), { surfaceOp: 'append' }).seq
        const a = s.append('assistant/message', { turn: 0, step: 30, message: assistant('第三轮一起回答'), stream: [] }, { surfaceOp: 'append' }).seq
        built.push({ u: u1, a })
      } else built.push(addTurn(s, i))
    }
    for (const flavor of [host, modernHost]) {
      const r = selectCompactableRange(s, meter().measure(s), 0, flavor, true, 6)
      const kept = r ? s.surface.nodes.slice(s.surface.nodes.indexOf(r.end) + 1) : []
      ok(r !== null && r.end === built[1].a && kept.includes(built[2].u) && kept.includes(built[2].u + 1) && kept.includes(built[2].a), '近期边界：倒数第6轮含连续真人消息时整轮保留，不从中间切开')
    }
  }

  // Grok 红队 P1-2：旧日志/其他渠道没有 source 或 kind=cli 也应算真人，不因白名单过窄而永久拒压。
  {
    for (const kind of ['cli', 'ui', undefined]) {
      const s = makeSession(`pk-p1-2-${String(kind)}`)
      s.append('turn/start', { turn: 0 })
      s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('system') }, { surfaceOp: 'append' })
      for (let i = 1; i <= 4; i += 1) {
        const msg = kind === undefined
          ? llm.createUserMessage({ content: [{ type: 'text', text: `问题 ${i}` }] })
          : llm.createUserMessage({ content: [{ type: 'text', text: `问题 ${i}` }], source: { kind, form: 'text', text: `问题 ${i}` } })
        s.append('user/message', msg, { surfaceOp: 'append' })
        s.append('assistant/message', { turn: 0, step: i, message: assistant(`回答 ${i}`), stream: [] }, { surfaceOp: 'append' })
      }
      const r = selectCompactableRange(s, meter().measure(s), 0, modernHost, true, 2)
      ok(r !== null && r.end === s.surface.nodes[s.surface.nodes.length - 5], `P1-2：source.kind=${String(kind)} 仍识别为真人，最近两轮不被吞`)
    }
  }

  // Grok 红队 P1-3：倒数第 N 轮前恰好有未回答的用户消息，边界必须继续向更早回退到已回答的助手，不能把孤儿 user 压掉。
  {
    const s = base('pk-p1-3-answered')
    const answered = addTurn(s, 1)
    const orphan = s.append('user/message', user('这条被取消，没有回答'), { surfaceOp: 'append' }).seq
    for (let i = 2; i <= 7; i += 1) addTurn(s, i)
    const r = selectCompactableRange(s, meter().measure(s), 0, modernHost, true, 6)
    ok(r !== null && r.end === answered.a, 'P1-3：0.4 边界同时满足已回答，回退到孤儿 user 前的已回答助手')
    const keptOrphan = s.surface.nodes.slice(s.surface.nodes.indexOf(r.end) + 1).includes(orphan)
    ok(keptOrphan && orphan > r.end, 'P1-3：被取消未回答的用户消息留在 checkpoint 后的尾部，不被压进 checkpoint')
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${pass} passed, 0 failed`)

function isCheckpoint(session, seq) {
  const e = session.eventAt(seq)
  return e?.type === 'user/message' && e?.data?.source?.kind === 'compact-checkpoint'
}
