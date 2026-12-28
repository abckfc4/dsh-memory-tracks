/**
 * owner 压缩引擎测试（路线 A，OWNER-SWITCH-20261219.md）：临时目录 + fake ctx。
 * 覆盖：
 *   1. owner:false 不注册（不碰 ctx.compaction）
 *   2. owner:true 注册占座（ctx.compaction === engine）；已有实现 / bili 活跃 → 拒绝启动
 *   3. 低于阈值 compactIfNeeded 返回 null，不写 surface
 *   4. 达阈值：trace blocks 摘要 → replace 事件序列（start → summary → user/message replace → end）
 *   5. summarize 抛错（LLM 失败 / summary 不更小）→ 不写半截 surface，compaction/end 带 error，返回 null
 *   6. 不碰 system 节点与首条 user 段；tool 配对（range 边界平衡；compactRegion 拒绝不平衡边界）
 *   7. 重启 log replay：Session.create(seed) 折叠视图一致，且不重复压缩
 *   8. compactNow：runMaintenance 内执行、ManualCompactionError 语义
 *
 * 说明：宿主包不在 profile node_modules，用 loadHostModules 的解析路线（从 DSH 安装目录）加载；
 * 解析不到时本测试会明确失败（不是静默跳过）。
 */
import { apply, testing } from '../index.js'
import {
  installOwnerEngine, loadHostModules, loadFromPkgJson, selectCompactableRange, selectNonOverlappingBlocks, traceSummaryFor, usesRequestFinish,
} from '../lib/owner-engine.mjs'
import { messageText, sha256Text } from '../lib/source-shadow.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

// 不写死某台 Windows 机器的 DSH 安装路径：显式 env 优先；否则用 loadHostModules 的宿主自动发现（正常解析、可执行文件与测试目录逐级回溯）。
const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
// 本套断言的是 1.3.0 旧策略（首条 user 原文永不折叠、旧事件恢复）。
// rc.1 模块仍可加载这套行为做回归；0.4 的 answered-history/keepUnread、新事件与压缩恢复由
// owner-request-finish.test.mjs 与 owner-rc1-selection.test.mjs 覆盖。
if (usesRequestFinish(host)) host.hostVersion = '0.3.0-rc.4'
const REQUEST_EVENT = usesRequestFinish(host) ? 'agent/request-finish' : 'agent/request-error'
if (!host) {
  console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction（设置 DSH_HOST_NODE_MODULES 指向 DSH 安装 node_modules）')
  process.exit(1)
}
const { CompactionEngine, ManualCompactionError } = host.compaction
const llm = host.llm
const { SessionId } = host.session
// 0.2.x：Session 在 @deepseek-ai/dsh-session，用 Session.create(id, seed)。
// 0.3+：Session 迁到 @deepseek-ai/dsh-session-store（Session.fromData + ArraySessionData + checkSessionLog）。
let makeSession
if (host.sessionStore && typeof host.sessionStore.Session?.fromData === 'function' && host.sessionData?.ArraySessionData) {
  const { Session } = host.sessionStore
  const { ArraySessionData } = host.sessionData
  const { checkSessionLog } = host.session
  const stub = { getState() { return undefined }, getStates() { return undefined } }
  makeSession = (id, seed) => {
    const log = checkSessionLog(SessionId(id), undefined, seed, undefined, 'snapshot')
    return Session.fromData(new ArraySessionData(log, stub), { mode: 'create' })
  }
} else {
  const { Session } = host.session
  makeSession = (id, seed) => Session.create(SessionId(id), seed)
}

const tmp = mkdtempSync(join(tmpdir(), 'owner-test-'))
let portSeq = 19050

// ------------------------------------------------------------------ 假 ctx / 假 agent

function makeCtx() {
  const tools = new Map()
  const handlers = new Map()
  let compactionSlot
  const provided = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { handlers.set(evt, fn); return () => handlers.delete(evt) },
    effect() {},
    tools: { register(def) { tools.set(def.name, def) } },
    get(name) {
      if (name === 'compaction') return compactionSlot
      return undefined
    },
    reflect: {
      provide(name, val) {
        provided.push(name)
        if (name === 'compaction') {
          if (compactionSlot) throw new Error('service "compaction" has been registered')
          compactionSlot = val
          return () => { compactionSlot = undefined }
        }
        return () => {}
      },
      get(name) { return name === 'compaction' ? compactionSlot : undefined },
    },
    _provided: provided,
    get compaction() { return compactionSlot },
  }
  return { ctx, tools, handlers, provided }
}

function makeAgent(session, extra = {}) {
  return {
    session,
    options: { provider: 'fake', model: 'fake-model' },
    async runMaintenance(task) { return task(new AbortController().signal) },
    ...extra,
  }
}

const mkUser = (text) => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'human', form: 'text', text } })
const mkAssistant = (text, toolCalls) => llm.createAssistantMessage({
  content: [
    { type: 'text', text },
    ...(toolCalls || []).map((t) => ({ type: 'tool-call', id: t.id, name: t.name, arguments: JSON.stringify(t.args || {}) })),
  ],
  source: { provider: 'fake', model: 'fake-model' },
})
// isError 必须显式 false：宿主 dsh-util-values 的 snapshotJsonValue 拒绝值为 undefined 的自有键
const mkToolResult = (callId, text) => llm.createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false })

/** 构造一个带 system + 首条 user 段 + 多轮对话的 Session（可带 tool 配对）。 */
function buildSession({ id = 'session-owner-1', turns = 6, toolPair = true } = {}) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('you are a helpful assistant') }, { surfaceOp: 'append' })
  s.append('user/message', mkUser('FIRST USER: 记住这个开场白，不要被压缩'), { surfaceOp: 'append' })
  // 首条 user 段：连续的非 checkpoint user 消息
  s.append('user/message', mkUser('FIRST USER 段第二条：也保留'), { surfaceOp: 'append' })
  s.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('好的，记住了'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < turns; i += 1) {
    s.append('user/message', mkUser(`用户第 ${i + 1} 轮：请处理任务 ${i + 1}，${'细节'.repeat(40)}`), { surfaceOp: 'append' })
    if (toolPair && i % 2 === 0) {
      const callId = `call-${i + 1}`
      s.append('assistant/message', {
        turn: 0, step: i + 1,
        message: mkAssistant(`我来调用工具 ${callId}`, [{ id: callId, name: 'read', args: { path: `file-${i}.txt` } }]),
        stream: [],
      }, { surfaceOp: 'append' })
      s.append('tool/result', { turn: 0, step: i + 1, message: mkToolResult(callId, `工具结果 ${callId}：${'内容'.repeat(80)}`) }, { surfaceOp: 'append' })
    }
    s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`完成第 ${i + 1} 轮：${'回复'.repeat(60)}`), stream: [] }, { surfaceOp: 'append' })
  }
  return s
}

// 度量 fake：每个 surface 节点按估算给价；totalTokens 可配置
function makeMeter(session, { totalTokens, perNode = 200 } = {}) {
  return {
    measure(sess) {
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: perNode, heuristicTokens: perNode }))
      const total = totalTokens ?? nodes.reduce((t, n) => t + n.tokens, 0)
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      const content = msg?.content
      let chars = 0
      if (Array.isArray(content)) for (const b of content) if (b?.type === 'text') chars += String(b.text || '').length
      return Math.ceil(chars / 4)
    },
  }
}

// 现场 LLM 假流：吐出给定文本
function makeFakeLlm(text, { throwErr = null } = {}) {
  const calls = []
  return {
    calls,
    async resolveModelInfo() { return { context: { contextWindow: 100000 }, defaultMaxTokens: 4096 } },
    stream(options) {
      calls.push(options)
      if (throwErr) {
        return (async function* () { throw throwErr })()
      }
      const chunks = [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text },
        { type: 'block-end', index: 0, block: { type: 'text', text } },
        { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
      return (async function* () { for (const c of chunks) yield c })()
    },
  }
}

/** 把 fake 服务塞进 ctx.get（owner-engine 用 svc(ctx,'tokenMeter'/'llm'/'sessions') 取）。 */
function withServices(ctx, services) {
  const baseGet = ctx.get
  ctx.get = (name) => (name in services ? services[name] : baseGet.call(ctx, name))
  return ctx
}

const eventsOf = (s) => s.snapshotEvents().map((e) => ({ seq: e.seq, type: e.type, surfaceOp: e.surfaceOp, sourceEventSeqs: e.sourceEventSeqs, data: e.data }))
const surfaceTypes = (s) => s.surface.nodes.map((seq) => {
  const e = s.eventAt(seq)
  return `${e.type}${e.type === 'user/message' && e.data?.source?.kind === 'compact-checkpoint' ? '(checkpoint)' : ''}`
})

// ================================================================== 1. 显式 owner:false 不注册；full 未写 owner → 默认走 owner 路径（rc.5）
{
  const dir = join(tmp, 'off')
  const { ctx } = makeCtx()
  apply(ctx, { dir, reflectAuto: false, webPort: portSeq++, owner: false })
  ok(ctx.compaction === undefined, 'owner:false：不挂 ctx.compaction')
  ok(ctx._provided.length === 0, 'owner:false：不调用 reflect.provide("compaction")')
  ok(!existsSync(join(dir, 'owner-engine')), 'owner:false：不产生 owner 产物')
  ok(testing.ownerState.enabledSource === 'config', `owner:false：enabledSource=config（实际 ${testing.ownerState.enabledSource}）`)
}

// 1z. rc.5 默认策略：full 未显式写 owner → 默认启用（source=default），缺宿主模块时 fail-soft 不抛不占座
{
  const dir = join(tmp, 'default-on')
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(null), llm: makeFakeLlm('summary') })
  // 临时去掉 env（env 优先于 hostRoot hint），模拟“宿主包不可解析”的机器（与 owner-ga 1a 同法）
  const prevEnv = process.env.DSH_HOST_NODE_MODULES
  delete process.env.DSH_HOST_NODE_MODULES
  let threw = null
  try {
    apply(ctx, { dir, reflectAuto: false, webPort: portSeq++, ownerHostRoot: join(tmp, 'no-such-host-root') })
  } catch (e) { threw = e } finally {
    if (prevEnv !== undefined) process.env.DSH_HOST_NODE_MODULES = prevEnv
  }
  ok(threw === null, `full 默认开：缺宿主模块时 apply 不抛（${threw && threw.message}）`)
  ok(testing.ownerState.enabled === true, 'full 未写 owner：ownerEnabled=true（默认走 owner 路径）')
  ok(testing.ownerState.enabledSource === 'default', `full 未写 owner：enabledSource=default（实际 ${testing.ownerState.enabledSource}）`)
  ok(testing.ownerState.status === 'blocked' && testing.ownerState.code === 'host_missing', `full 默认开：缺宿主模块 fail-soft（status=${testing.ownerState.status}/${testing.ownerState.code}）`)
  ok(ctx.compaction === undefined, 'full 默认开：fail-soft 时不占座')
  ok(testing.ownerState.mounted === false, 'full 默认开：未挂载时 mounted=false')
  ok(ctx._provided.length === 0, 'full 默认开：fail-soft 时不动 reflect.provide')
}

// ================================================================== 2. owner:true 注册占座 + 拒绝条件
{
  const dir = join(tmp, 'on')
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(null), llm: makeFakeLlm('summary') })
  apply(ctx, { dir, reflectAuto: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  ok(ctx.compaction && ctx.compaction instanceof CompactionEngine, 'owner:true：ctx.compaction 是 CompactionEngine 实例（占座）')
  ok(ctx._provided.includes('compaction'), 'owner:true：reflect.provide("compaction") 被调用')
  ok(typeof ctx.compaction.compactIfNeeded === 'function' && typeof ctx.compaction.compactNow === 'function' && typeof ctx.compaction.compactRegion === 'function', 'owner:true：三个抽象方法均已实现')
  ok(testing.ownerEngine === ctx.compaction, 'owner:true：testing.ownerEngine 指向该实例')

  // 已有实现 → 拒绝
  const { ctx: ctx2 } = makeCtx()
  const existing = { constructor: { name: 'OtherEngine' } }
  ctx2.reflect.provide('compaction', existing)
  let err1 = null
  try { installOwnerEngine(ctx2, { host, auto: false }) } catch (e) { err1 = e }
  ok(err1 && /已被占用/.test(err1.message), '已有 ctx.compaction → 明确报错拒绝启动 owner 模式')
  ok(ctx2.compaction === existing, '拒绝时不抢已有座位（仍是原实现）')

  // bili 活跃 → 拒绝
  const { ctx: ctx3 } = makeCtx()
  const prev = globalThis.__BILI_DSH_COMPACTION_VERDICT__
  globalThis.__BILI_DSH_COMPACTION_VERDICT__ = 'active'
  let err2 = null
  try { installOwnerEngine(ctx3, { host, auto: false }) } catch (e) { err2 = e }
  globalThis.__BILI_DSH_COMPACTION_VERDICT__ = prev
  ok(err2 && /billion-context/.test(err2.message), 'billion-context active → 明确报错拒绝启动 owner 模式')
  ok(ctx3.compaction === undefined, '拒绝时不注册')

  // bili gate 服务在位 → 拒绝
  const { ctx: ctx4 } = makeCtx()
  ctx4.get = (name) => (name === 'biliBasicCompactionPolicy' ? { owner: 'billion-context' } : undefined)
  let err3 = null
  try { installOwnerEngine(ctx4, { host, auto: false }) } catch (e) { err3 = e }
  ok(err3 && /billion-context/.test(err3.message), 'biliBasicCompactionPolicy 在位 → 明确报错拒绝启动 owner 模式')
}

// ================================================================== 3. 低于阈值返回 null
{
  const { ctx } = makeCtx()
  const s = buildSession({ id: 'session-low' })
  const meter = makeMeter(s, { totalTokens: 1000 })
  withServices(ctx, { tokenMeter: meter, llm: makeFakeLlm('summary') })
  const engine = installOwnerEngine(ctx, { host, auto: false })
  const before = JSON.stringify(eventsOf(s))
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, '低于阈值：compactIfNeeded 返回 null')
  ok(JSON.stringify(eventsOf(s)) === before, '低于阈值：session log 一个事件都不写')
  ok(s.surface.replaceGeneration === 0, '低于阈值：surface 未变')
}

// ================================================================== 4. 达阈值：trace blocks 摘要 → replace 事件序列
const traceDir = join(tmp, 'trace')
mkdirSync(traceDir, { recursive: true })
{
  const s = buildSession({ id: 'session-owner-trace', turns: 6, toolPair: true })
  const nodes = [...s.surface.nodes]
  const meter = makeMeter(s)
  const range = selectCompactableRange(s, meter.measure(s), 0, host)
  ok(range !== null, 'selectCompactableRange 选出区间（retainTokens=0）')
  const startIdx = nodes.indexOf(range.start)
  const endIdx = nodes.indexOf(range.end)
  ok(startIdx >= 3, `区间不碰 system 节点（idx 0）和首条 user 段（idx 1,2）；实际 startIdx=${startIdx}`)
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1)
  // 写 trace blocks：把区间内每个消息（id）分组成两个 active 块，覆盖全部区间消息
  const ids = shadowedSeqs.map((seq) => s.deriveEventMessage(s.eventAt(seq)).id).filter(Boolean)
  const half = Math.ceil(ids.length / 2)
  const blocks = [
    { source: 'billion-context', session_id: s.id, block_id: 'tb1', ord: 0, tier: 1, active: true, summary: 'TRACE 摘要一：前半段讨论。', effective_msg_ids: ids.slice(0, half) },
    { source: 'billion-context', session_id: s.id, block_id: 'tb2', ord: 1, tier: 1, active: true, summary: 'TRACE 摘要二：后半段讨论。', effective_msg_ids: ids.slice(half) },
  ]
  writeFileSync(join(traceDir, 'blocks.jsonl'), blocks.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')

  const { ctx } = makeCtx()
  const fakeLlm = makeFakeLlm('LLM 摘要不应被调用')
  withServices(ctx, { tokenMeter: meter, llm: fakeLlm })
  // thresholdRatio 0.01（阈值=1000，本会话 4400 tokens 达标）；retainRatio 0 → 与上面预计算的 range 一致
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir, thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null && r.compactionId, '达阈值：compactIfNeeded 返回 CompactionResult')
  ok(fakeLlm.calls.length === 0, 'trace blocks 覆盖区间时优先用 trace 摘要，不调 LLM')
  const evs = eventsOf(s).slice(beforeSeq)
  ok(evs.map((e) => e.type).join(',') === 'compaction/start,compaction/summary,user/message,compaction/end', `事件序列 start→summary→user/message→end（实际 ${evs.map((e) => e.type).join(',')}）`)
  const startEv = evs[0], sumEv = evs[1], repEv = evs[2], endEv = evs[3]
  ok(startEv.data.compactionId === r.compactionId && sumEv.data.compactionId === r.compactionId && endEv.data.compactionId === r.compactionId, 'compactionId 贯穿 start/summary/end')
  ok(sumEv.data.provider === 'memory-tracks' && sumEv.data.model === 'trace-blocks', `摘要来源标为 memory-tracks/trace-blocks（实际 ${sumEv.data.provider}/${sumEv.data.model}）`)
  ok(repEv.surfaceOp && repEv.surfaceOp.op === 'replace' && repEv.surfaceOp.startSeq === range.start && repEv.surfaceOp.endSeq === range.end, 'user/message 带 surfaceOp replace(startSeq,endSeq)')
  ok(repEv.data.source.kind === 'compact-checkpoint' && repEv.data.source.compactionId === r.compactionId, '替换消息 source=compact-checkpoint（带 compactionId）')
  ok(Array.isArray(repEv.sourceEventSeqs) && repEv.sourceEventSeqs.includes(startEv.seq) && repEv.sourceEventSeqs.includes(sumEv.seq) && shadowedSeqs.every((q) => repEv.sourceEventSeqs.includes(q)), 'sourceEventSeqs 含 start/summary 与全部被遮蔽节点')
  ok(repEv.data.content.some((b) => b.type === 'text' && b.text.includes('TRACE 摘要一')) && repEv.data.content.some((b) => b.type === 'text' && b.text.includes('TRACE 摘要二')), 'checkpoint 文本含 trace 摘要')
  ok(repEv.data.content[0].text.includes('<compacted-summary>') && repEv.data.content.at(-1).text.includes('</compacted-summary>'), 'checkpoint 用宿主同形 <compacted-summary> 包裹')
  ok(endEv.data.error === undefined, '成功时 compaction/end 无 error')
  // surface：system 与首条 user 段保持原位；区间被一个 checkpoint 替换
  const types = surfaceTypes(s)
  ok(types[0] === 'system/message', 'system 节点仍是 surface[0]')
  ok(types[1] === 'user/message' && types[2] === 'user/message', '首条 user 段两条仍在 surface[1..2]')
  ok(types[startIdx] === 'user/message(checkpoint)', '区间位置变成 checkpoint')
  ok(s.surface.nodes.length === nodes.length - shadowedSeqs.length + 1, 'surface 节点数 = 原数 - 遮蔽数 + 1')
  ok(s.eventAt(s.surface.nodes[0]).type === 'system/message', 'system 节点（surface[0]）仍是最早的 system/message 事件')
  ok(r.shadowedSeqs.length === shadowedSeqs.length && r.shadowedSeqs.every((q, i) => q === shadowedSeqs[i]), 'result.shadowedSeqs 与实际替换区间一致')

  // ============================================================ 7. 重启 log replay：折叠视图一致，且不重复压缩
  const seed = s.snapshotEvents()
  const s2 = makeSession('session-owner-trace', seed)
  ok(JSON.stringify(s2.surface.nodes) === JSON.stringify(s.surface.nodes), '重启 replay：surface 折叠视图一致')
  ok(JSON.stringify(s2.deriveMessages().map((m) => m.role)) === JSON.stringify(s.deriveMessages().map((m) => m.role)), '重启 replay：deriveMessages 一致')
  const meter2 = makeMeter(s2)
  const { ctx: ctxR } = makeCtx() // 新 ctx：旧 ctx 的座位已被上一个 engine 占用
  withServices(ctxR, { tokenMeter: meter2, llm: fakeLlm })
  const engine2 = installOwnerEngine(ctxR, { host, auto: false, traceDir, thresholdRatio: 0.01, retainRatio: 0 })
  const genBefore = s2.surface.replaceGeneration
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  if (r2 === null) {
    ok(true, '重启 replay 后再次 compactIfNeeded 返回 null（不重复压缩）')
  } else {
    ok(r2.shadowedSeqs.every((q) => !shadowedSeqs.includes(q)), '再次压缩不重复替换已遮蔽过的原节点')
    ok(s2.surface.nodes[0] === s.surface.nodes[0] && s2.surface.nodes[1] === s.surface.nodes[1] && s2.surface.nodes[2] === s.surface.nodes[2], '再次压缩不碰 system 与首条 user 段')
    ok(s2.surface.nodes.length === s.surface.nodes.length, '再次压缩后节点数稳定（无重复展开）')
  }
  ok(s2.surface.replaceGeneration === genBefore + (r2 === null ? 0 : 1), 'replaceGeneration 只随成功压缩 +1')
}

// ================================================================== 5. summarize 抛错 → 不写半截 surface，error 链收尾
{
  // 5a: LLM 抛错（没有 trace 覆盖）
  const s = buildSession({ id: 'session-owner-fail-llm', turns: 4, toolPair: true })
  const meter = makeMeter(s)
  const { ctx } = makeCtx()
  const boom = new Error('LLM 挂了：fake failure')
  withServices(ctx, { tokenMeter: meter, llm: makeFakeLlm('x', { throwErr: boom }) })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const before = JSON.stringify(s.surface.nodes)
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, 'LLM 摘要抛错：compactIfNeeded 返回 null（不抛给 pre-step）')
  ok(JSON.stringify(s.surface.nodes) === before, 'LLM 摘要抛错：surface 未被修改（不写半截）')
  const evs = eventsOf(s).slice(beforeSeq)
  ok(evs.map((e) => e.type).join(',') === 'compaction/start,compaction/end', `失败只留 start + end 两条 log-only（实际 ${evs.map((e) => e.type).join(',')}）`)
  ok(evs[1].data.error && /LLM 挂了/.test(evs[1].data.error), 'compaction/end.error 记录错误链')
  ok(evs.every((e) => e.type !== 'compaction/summary' && e.type !== 'user/message'), '失败不写 compaction/summary 也不写 user/message')
  ok(s.surface.replaceGeneration === 0, '失败后 replaceGeneration 仍为 0')

  // 5b: summary 不比被遮蔽内容小 → 拒绝（宿主 region.ts 同款校验）
  // perNode=5 只是让 estimateMessage(超长摘要) 大于 Σtokens；totalTokens 用默认 ΣperNode 会低于阈值，
  // 所以显式给 totalTokens=2000 压过 thresholdRatio 0.01 的阈值（1000）
  const s2 = buildSession({ id: 'session-owner-fail-big', turns: 4, toolPair: true })
  const meter2 = makeMeter(s2, { perNode: 5, totalTokens: 2000 })
  const { ctx: ctx2 } = makeCtx()
  withServices(ctx2, { tokenMeter: meter2, llm: makeFakeLlm('超长摘要'.repeat(2000)) })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const before2 = JSON.stringify(s2.surface.nodes)
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 === null, 'summary 不更小：compactIfNeeded 返回 null')
  ok(JSON.stringify(s2.surface.nodes) === before2, 'summary 不更小：surface 未被修改')
  const evs2 = eventsOf(s2).filter((e) => e.type.startsWith('compaction/'))
  ok(evs2.length === 2 && evs2[1].type === 'compaction/end' && evs2[1].data.error && /not smaller/.test(evs2[1].data.error), 'summary 不更小：end.error 带 "not smaller"')

  // 5c: compactRegion 抛错（自动路径）→ 抛出原始错误
  const s3 = buildSession({ id: 'session-owner-manual-fail', turns: 4, toolPair: true })
  const meter3 = makeMeter(s3)
  const { ctx: ctx3 } = makeCtx()
  withServices(ctx3, { tokenMeter: meter3, llm: makeFakeLlm('x', { throwErr: new Error('boom') }) })
  const engine3 = installOwnerEngine(ctx3, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const range3 = selectCompactableRange(s3, meter3.measure(s3), 0, host)
  let err3 = null
  try { await engine3.compactRegion(range3.start, range3.end, makeAgent(s3), new AbortController().signal) } catch (e) { err3 = e }
  ok(err3 && /boom/.test(String(err3.message)), 'compactRegion 摘要失败：抛出原始错误（自动路径 owner=current-turn）')
  ok(s3.surface.replaceGeneration === 0, 'compactRegion 失败：surface 未变')
}

// ================================================================== 6. system / 首条 user 段保护 + tool 配对
{
  const s = buildSession({ id: 'session-owner-guard', turns: 5, toolPair: true })
  const meter = makeMeter(s)
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: meter, llm: makeFakeLlm('OK 摘要') })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const nodes = s.surface.nodes
  const sysSeq = nodes[0]
  const firstUserSeq = nodes[1]
  const firstUser2Seq = nodes[2]

  // 6a: compactRegion 拒绝覆盖 system 节点
  let e1 = null
  try { await engine.compactRegion(sysSeq, nodes[4], makeAgent(s), new AbortController().signal) } catch (e) { e1 = e }
  ok(e1 && /protected|system|first user/.test(e1.message), 'compactRegion 拒绝覆盖 system 节点 / 首条 user 段')
  // 6b: 拒绝覆盖首条 user 段
  let e2 = null
  try { await engine.compactRegion(firstUserSeq, nodes[4], makeAgent(s), new AbortController().signal) } catch (e) { e2 = e }
  ok(e2 && /protected|system|first user/.test(e2.message), 'compactRegion 拒绝覆盖首条 user 段')
  let e3 = null
  try { await engine.compactRegion(firstUser2Seq, nodes[4], makeAgent(s), new AbortController().signal) } catch (e) { e3 = e }
  ok(e3 && /protected|system|first user/.test(e3.message), 'compactRegion 拒绝覆盖首条 user 段（第 2 条）')
  ok(s.surface.replaceGeneration === 0, '被拒绝后 surface 未变')

  // 6c: tool 配对平衡：找一个 assistant(tool-call) 节点，区间结束在该节点（tool/result 之前）→ 应拒绝
  let toolCallIdx = -1
  for (let i = 0; i < nodes.length; i += 1) {
    const e = s.eventAt(nodes[i])
    if (e.type === 'assistant/message' && e.data.message.content.some((b) => b.type === 'tool-call')) { toolCallIdx = i; break }
  }
  ok(toolCallIdx > 3, '找到带 tool-call 的 assistant 节点')
  let e4 = null
  try { await engine.compactRegion(nodes[toolCallIdx - 1] ?? nodes[3], nodes[toolCallIdx], makeAgent(s), new AbortController().signal) } catch (e) { e4 = e }
  ok(e4 && /not a balanced boundary/.test(e4.message), 'compactRegion 拒绝 tool 配对不平衡的结束边界（会拆开 tool-call/result）')

  // 6d: 正常区间（selectCompactableRange）边界必定平衡
  const range = selectCompactableRange(s, meter.measure(s), 0, host)
  const endIdx = nodes.indexOf(range.end)
  ok(host.compaction.toolPairingBalancedAfter(s, range.end), 'selectCompactableRange 的结束边界 tool 配对平衡')
  ok(host.compaction.toolPairingBalancedBefore(s, range.start), 'selectCompactableRange 的起始边界 tool 配对平衡')
  ok(endIdx >= toolCallIdx + 1, '区间若含 tool-call 则必含其后 tool/result')

  // 6e: 自动压缩成功路径：system / 首条 user 段仍在原位
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null, '保护场景：自动压缩成功')
  ok(s.surface.nodes[0] === sysSeq, 'system 节点 seq 原样保留在 surface[0]')
  ok(s.surface.nodes[1] === firstUserSeq && s.surface.nodes[2] === firstUser2Seq, '首条 user 段两条原样保留在 surface[1..2]')
  const derived = s.deriveMessages()
  ok(derived[0].role === 'system' && derived[0].content[0].text.includes('helpful assistant'), 'deriveMessages[0] 仍是 system 原文')
  ok(derived[1].role === 'user' && derived[1].content[0].text.startsWith('FIRST USER'), 'deriveMessages[1] 仍是首条 user 原文')
  // tool 配对在 checkpoint 两侧平衡：遍历 derived，tool-call 都有对应 tool 结果
  const pendingCalls = new Set()
  let balanced = true
  for (const m of derived) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === 'tool-call') pendingCalls.add(b.id)
    }
    if (m.role === 'tool') {
      const id = m.toolCallId || m.source?.callId
      if (!pendingCalls.delete(id)) balanced = false
    }
  }
  ok(balanced && pendingCalls.size === 0, '压缩后 deriveMessages 中 tool-call/tool-result 配对平衡')
}

// ================================================================== 8. compactNow（手动 /compact 路径）
{
  // compactNow 是 standalone 事务（owner=null）：要求无 open turn，先补 turn/end
  const s = buildSession({ id: 'session-owner-now', turns: 5, toolPair: true })
  s.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
  const meter = makeMeter(s, { totalTokens: 1000 }) // 即使低于阈值，手动也能压
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: meter, llm: makeFakeLlm('手动压缩摘要') })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace') })
  let ranInMaintenance = false
  const agent = makeAgent(s, {
    async runMaintenance(task) { ranInMaintenance = true; return task(new AbortController().signal) },
  })
  const r = await engine.compactNow(agent, new AbortController().signal, 'cmd-1')
  ok(ranInMaintenance, 'compactNow 在 agent.runMaintenance 内执行')
  ok(r !== null && r.compactionId, 'compactNow 返回结果（低于自动阈值也能压）')
  const evs = eventsOf(s)
  const startEv = evs.find((e) => e.type === 'compaction/start')
  ok(startEv && startEv.data.turn === null, 'compactNow 的 compaction/start turn=null（standalone 手动事务）')
  ok(startEv.data.sourceCommandId === 'cmd-1', 'sourceCommandId 透传进 compaction/start')
  ok(surfaceTypes(s)[0] === 'system/message' && surfaceTypes(s)[1] === 'user/message' && surfaceTypes(s)[2] === 'user/message', 'compactNow 也不碰 system 与首条 user 段')
  const r2 = await engine.compactNow(agent, new AbortController().signal)
  ok(r2 === null || r2.shadowedSeqs.every((q) => q !== s.surface.nodes[3]), 'compactNow 二次调用不重复替换已落地的 checkpoint')
  // compactNow 失败 → ManualCompactionError
  const s2 = buildSession({ id: 'session-owner-now-fail', turns: 4, toolPair: true })
  s2.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
  const { ctx: ctx2 } = makeCtx()
  withServices(ctx2, { tokenMeter: makeMeter(s2), llm: makeFakeLlm('x', { throwErr: new Error('manual boom') }) })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace') })
  let err = null
  try { await engine2.compactNow(makeAgent(s2), new AbortController().signal) } catch (e) { err = e }
  ok(err instanceof ManualCompactionError && err.code === 'summary', `compactNow 摘要失败 → ManualCompactionError('summary')（实际 ${err?.code || err}）`)
  ok(s2.surface.replaceGeneration === 0, 'compactNow 失败：surface 未变')
}


// ================================================================== 9. 本轮修复回归（B-1/B-2/M-1/M-2/M-3/m-1..m-10）

// ---- 共用小工具：可脚本化 fake LLM / 动态 totalTokens meter / 长消息会话
const textChunks = (text) => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
  { type: 'finish', reason: { kind: 'stop' } },
]
const maxTokensChunks = (text) => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
  { type: 'finish', reason: { kind: 'max-tokens' } },
]
const errorChunks = (code, message) => [
  { type: 'finish', reason: { kind: 'error', failure: { code, message } } },
]
const imageChunks = () => [
  { type: 'block-start', index: 0, blockType: 'image' },
  { type: 'block-end', index: 0, block: { type: 'image', mediaType: 'image/png', data: 'AAAA' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

function makeScriptedLlm(scripts, { window = 100000, defaultMaxTokens = 4096 } = {}) {
  const calls = []
  let i = 0
  return {
    calls,
    async resolveModelInfo() { return { context: { contextWindow: window }, defaultMaxTokens } },
    stream(options) {
      calls.push(options)
      const script = scripts[Math.min(i, scripts.length - 1)]
      i += 1
      return (async function* () { for (const c of script(options)) yield c })()
    },
  }
}

/** totalTokens 由回调动态决定（可按 surface.replaceGeneration 变化）；estimateMessage 同 makeMeter。 */
function makeDynamicMeter(totalFn, { perNode = 200 } = {}) {
  return {
    measure(sess) {
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: perNode, heuristicTokens: perNode }))
      const total = typeof totalFn === 'function' ? totalFn(sess) : totalFn
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      const content = msg?.content
      let chars = 0
      if (Array.isArray(content)) for (const b of content) if (b?.type === 'text') chars += String(b.text || '').length
      return Math.ceil(chars / 4)
    },
  }
}

function buildLongSession({ id, turns = 6, chars = 4000 }) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('you are a helpful assistant') }, { surfaceOp: 'append' })
  s.append('user/message', mkUser('FIRST USER: 保留'), { surfaceOp: 'append' })
  s.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('好的'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < turns; i += 1) {
    s.append('user/message', mkUser(`U${i}:${'x'.repeat(chars)}`), { surfaceOp: 'append' })
    s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`A${i}:${'y'.repeat(chars)}`), stream: [] }, { surfaceOp: 'append' })
  }
  return s
}

// ------------------------------------------------------------------ B-1：窗口来源以 resolveModelInfo 为准
{
  // requestContext 是旧窗口 100000；resolveModelInfo 是当前 2000000。thresholdRatio 0.01：
  //   按 2M → 阈值 20000；按 100k（旧值）→ 阈值 1000。totalTokens=1500 时，按 2M 不该压。
  const s = buildSession({ id: 'session-b1', turns: 4, toolPair: false })
  const meter = makeDynamicMeter((sess) => (sess.surface.replaceGeneration === 0 ? 1500 : 100))
  s.requestContext = () => ({ contextWindow: 100000 })
  const { ctx } = makeCtx()
  const fakeLlm = makeScriptedLlm([() => textChunks('B1 摘要')], { window: 2000000, defaultMaxTokens: 4096 })
  withServices(ctx, { tokenMeter: meter, llm: fakeLlm })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, 'B-1：requestContext=100000 而 resolveModelInfo=2000000 时，totalTokens=1500 不触发压缩（阈值按 2M×0.01=20000）')
  ok(fakeLlm.calls.length === 0, 'B-1：未发起摘要调用（没有按 100k 旧窗口误压）')
  ok(s.surface.replaceGeneration === 0, 'B-1：surface 未变')

  // 同一窗口下把 totalTokens 提到 25000（> 20000，但远小于 100k 旧窗口下的 1M 阈值之外）：按 2M 应触发压缩
  const s2 = buildSession({ id: 'session-b1b', turns: 4, toolPair: false })
  const meter2 = makeDynamicMeter((sess) => (sess.surface.replaceGeneration === 0 ? 25000 : 500))
  s2.requestContext = () => ({ contextWindow: 100000 })
  const { ctx: ctx2 } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('B1 摘要')], { window: 2000000, defaultMaxTokens: 4096 })
  withServices(ctx2, { tokenMeter: meter2, llm: llm2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 !== null && r2.compactionId, 'B-1：totalTokens=25000 ≥ 20000（2M 窗口阈值）时触发压缩')
  ok(llm2.calls.length === 1, 'B-1：确实调用了摘要（1 次）')

  // 兜底：resolveModelInfo 抛错 → 回退 session.requestContext() 的窗口（100000×0.01=1000；1500 ≥ 1000 → 压）
  const s3 = buildSession({ id: 'session-b1c', turns: 4, toolPair: false })
  const meter3 = makeDynamicMeter((sess) => (sess.surface.replaceGeneration === 0 ? 1500 : 100))
  s3.requestContext = () => ({ contextWindow: 100000 })
  const { ctx: ctx3 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('B1 回退摘要')])
  llm3.resolveModelInfo = async () => { throw new Error('resolve boom') }
  withServices(ctx3, { tokenMeter: meter3, llm: llm3 })
  const engine3 = installOwnerEngine(ctx3, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r3 = await engine3.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(r3 !== null, 'B-1 兜底：resolveModelInfo 抛错时回退 session.requestContext() 窗口（100k×0.01=1000，1500 触发）')
  ok(llm3.calls.length === 1, 'B-1 兜底：走 LLM 摘要（1 次）')
}

// ------------------------------------------------------------------ M-3 默认 summaryMaxTokens = 32768 + max-tokens 2× 重试
{
  const { ctx } = makeCtx()
  const engine = installOwnerEngine(ctx, { host, auto: false })
  ok(engine.ownerConfig.summaryMaxTokens === 32768, `M-3：installOwnerEngine 默认 summaryMaxTokens=32768（实际 ${engine.ownerConfig.summaryMaxTokens}）`)

  // 第一次 max-tokens（截断），第二次成功：maxTokens 从 32768 放大到 min(65536, 模型输出上限 65536, 窗口/2 100000) = 65536
  const s = buildSession({ id: 'session-m3', turns: 3, toolPair: false })
  const meter = makeMeter(s)
  const { ctx: ctx2 } = makeCtx()
  const llm2 = makeScriptedLlm([() => maxTokensChunks('截断摘要'), () => textChunks('完整摘要')], { window: 200000, defaultMaxTokens: 65536 })
  withServices(ctx2, { tokenMeter: meter, llm: llm2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.005, retainRatio: 0 })
  const r = await engine2.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(llm2.calls.length === 2, `M-3：max-tokens 后重试一次（实际调用 ${llm2.calls.length} 次）`)
  ok(llm2.calls[0]?.maxTokens === 32768, `M-3：首次 maxTokens=32768（实际 ${llm2.calls[0]?.maxTokens}）`)
  ok(llm2.calls[1]?.maxTokens === 65536, `M-3：重试 maxTokens 放大到 2×=65536（实际 ${llm2.calls[1]?.maxTokens}）`)
  ok(r !== null && r.compactionId, 'M-3：max-tokens 重试后压缩成功')

  // 已达模型输出上限时不再重试：defaultMaxTokens=32768 → 2× 被截到 32768，不放大 → 放弃并失败
  const s3 = buildSession({ id: 'session-m3-cap', turns: 3, toolPair: false })
  const { ctx: ctx3 } = makeCtx()
  const llm3 = makeScriptedLlm([() => maxTokensChunks('截断')], { window: 200000, defaultMaxTokens: 32768 })
  withServices(ctx3, { tokenMeter: makeMeter(s3), llm: llm3 })
  const engine3 = installOwnerEngine(ctx3, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.005, retainRatio: 0 })
  const r3 = await engine3.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(r3 === null && llm3.calls.length === 1, 'M-3：已达模型输出上限时 max-tokens 不重试（1 次调用即放弃）')
  ok(s3.surface.replaceGeneration === 0, 'M-3：max-tokens 失败不写 surface')
}

// ------------------------------------------------------------------ B-2：摘要前窗口估算 + 降级 + 滚动分段 + 超窗重试
{
  // (a) 估算超窗 → 先去掉 tools/toolHistory 降级后单次成功
  const s = buildSession({ id: 'session-b2a', turns: 3, toolPair: false })
  const bigTools = [{ name: 't', description: 'x'.repeat(20000) }]
  s.requestHeader = () => ({ config: { provider: 'p', model: 'm' }, tools: bigTools })
  const meter = makeMeter(s)
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('降级摘要')], { window: 4000, defaultMaxTokens: 500 })
  withServices(ctx, { tokenMeter: meter, llm: llm2 })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 500 })
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null, 'B-2a：估算超窗时降级（去 tools）后压缩成功')
  ok(llm2.calls.length === 1, `B-2a：降级后只调用 1 次（实际 ${llm2.calls.length}）`)
  ok(llm2.calls[0] && !('tools' in llm2.calls[0]), 'B-2a：降级调用不带 tools')
  ok(llm2.calls[0] && !('toolHistory' in llm2.calls[0]), 'B-2a：降级调用不带 toolHistory')

  // (b) 去 tools 后仍超窗 → 从最旧开始分段滚动摘要
  const s2 = buildLongSession({ id: 'session-b2b', turns: 6, chars: 4000 })
  const meter2 = makeMeter(s2)
  const { ctx: ctx2 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('滚动摘要')], { window: 8000, defaultMaxTokens: 4096 })
  withServices(ctx2, { tokenMeter: meter2, llm: llm3 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 1000 })
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 !== null, 'B-2b：估算超窗（去 tools 仍超）时滚动分段摘要成功')
  ok(llm3.calls.length >= 2, `B-2b：滚动分段产生多次摘要调用（实际 ${llm3.calls.length} 次）`)
  ok(llm3.calls.every((c) => !('tools' in c) && !('toolHistory' in c)), 'B-2b：滚动分段调用不带 tools/toolHistory')
  ok(llm3.calls.length >= 2 && llm3.calls[1].messages[0]?.content?.[0]?.text?.includes('A PRIOR PARTIAL CHECKPOINT'), 'B-2b：第 2 段起注入前段摘要（A PRIOR PARTIAL CHECKPOINT）')
  ok(llm3.calls.length >= 2 && llm3.calls[1].messages.length < llm3.calls[0].messages.length + 1, 'B-2b：每段消息数受段预算约束')

  // (c) 单次调用收到 CONTEXT_WINDOW_EXCEEDED → 改用滚动分段重试一次（成功）
  const s3 = buildLongSession({ id: 'session-b2c', turns: 6, chars: 1500 })
  const meter3 = makeMeter(s3)
  const { ctx: ctx3 } = makeCtx()
  const llm4 = makeScriptedLlm([
    () => errorChunks('CONTEXT_WINDOW_EXCEEDED', 'pi-ai detected context overflow'),
    () => textChunks('超窗重试摘要'),
  ], { window: 8000, defaultMaxTokens: 4096 })
  withServices(ctx3, { tokenMeter: meter3, llm: llm4 })
  const engine3 = installOwnerEngine(ctx3, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 1000 })
  const r3 = await engine3.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(r3 !== null, 'B-2c：CONTEXT_WINDOW_EXCEEDED 后滚动分段重试成功')
  ok(llm4.calls.length >= 3, `B-2c：首调失败 + 分段重试多次调用（实际 ${llm4.calls.length} 次）`)
  ok(llm4.calls[1] && llm4.calls[1].messages.length < llm4.calls[0].messages.length, 'B-2c：重试的每段消息数少于原始单次调用')

  // (d) 始终超窗 → 失败信息带估算 token 与目标窗口，且不写 surface
  const s4 = buildLongSession({ id: 'session-b2d', turns: 3, chars: 1500 })
  const meter4 = makeMeter(s4)
  const { ctx: ctx4 } = makeCtx()
  const llm5 = makeScriptedLlm([() => errorChunks('CONTEXT_WINDOW_EXCEEDED', 'pi-ai detected context overflow')], { window: 8000, defaultMaxTokens: 4096 })
  withServices(ctx4, { tokenMeter: meter4, llm: llm5 })
  const engine4 = installOwnerEngine(ctx4, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 1000 })
  const beforeNodes = JSON.stringify(s4.surface.nodes)
  const r4 = await engine4.compactIfNeeded(makeAgent(s4), 'pressure', new AbortController().signal)
  ok(r4 === null, 'B-2d：始终 CONTEXT_WINDOW_EXCEEDED → compactIfNeeded 返回 null')
  ok(JSON.stringify(s4.surface.nodes) === beforeNodes && s4.surface.replaceGeneration === 0, 'B-2d：失败不写 surface')
  const errEv = eventsOf(s4).find((e) => e.type === 'compaction/end' && e.data.error)
  ok(Boolean(errEv && /estimated input ~\d+ tokens/.test(errEv.data.error)), 'B-2d：end.error 带估算 token（estimated input ~N tokens）')
  ok(Boolean(errEv && /target window 8000/.test(errEv.data.error)), 'B-2d：end.error 带目标窗口（target window 8000）')
}

// ------------------------------------------------------------------ M-1：traceSummaryFor 用 msg-index 文本映射（h_ 哈希 id）+ 保留 UUID 直击
{
  const dirM1 = join(tmp, 'trace-m1')
  mkdirSync(dirM1, { recursive: true })
  const s = buildSession({ id: 'session-m1', turns: 6, toolPair: false })
  const nodes = [...s.surface.nodes]
  const meter = makeMeter(s)
  const range = selectCompactableRange(s, meter.measure(s), 0, host)
  const startIdx = nodes.indexOf(range.start)
  const endIdx = nodes.indexOf(range.end)
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1)
  const msgs = shadowedSeqs.map((seq) => s.deriveEventMessage(s.eventAt(seq)))
  const ids = msgs.map((_, i) => `h_${(i + 1).toString(16).padStart(16, '0')}`)
  const user = {}
  const assistant = {}
  msgs.forEach((m, i) => {
    const { text } = messageText(m.content)
    const sha = sha256Text(text)
    if (m.role === 'user') user[sha] = ids[i]
    else if (m.role === 'assistant') assistant[sha] = ids[i]
  })
  writeFileSync(join(dirM1, 'msg-index.json'), JSON.stringify({ v: 1, sessions: { [s.id]: { user, assistant } } }), 'utf8')
  const half = Math.ceil(ids.length / 2)
  const blocksM1 = [
    { session_id: s.id, block_id: 'm1-a', ord: 0, tier: 1, active: true, summary: 'M1 摘要一（h_ id 文本映射）', effective_msg_ids: ids.slice(0, half) },
    { session_id: s.id, block_id: 'm1-b', ord: 1, tier: 1, active: true, summary: 'M1 摘要二（h_ id 文本映射）', effective_msg_ids: ids.slice(half) },
  ]
  writeFileSync(join(dirM1, 'blocks.jsonl'), blocksM1.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')

  const { ctx } = makeCtx()
  const fakeLlm = makeScriptedLlm([() => textChunks('LLM 不应被调用')])
  withServices(ctx, { tokenMeter: meter, llm: fakeLlm })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: dirM1, thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null, 'M-1：DSH UUID 消息 + bili h_ id 块 + msg-index → trace 摘要生效')
  ok(fakeLlm.calls.length === 0, 'M-1：文本映射命中时不调 LLM')
  const repEv = eventsOf(s).slice(beforeSeq).find((e) => e.type === 'user/message')
  ok(Boolean(repEv && repEv.data.content.some((b) => b.type === 'text' && b.text.includes('M1 摘要一')) && repEv.data.content.some((b) => b.type === 'text' && b.text.includes('M1 摘要二'))), 'M-1：checkpoint 文本含两块 h_ 块摘要')
  const sumEv = eventsOf(s).slice(beforeSeq).find((e) => e.type === 'compaction/summary')
  ok(sumEv && sumEv.data.provider === 'memory-tracks' && sumEv.data.model === 'trace-blocks', 'M-1：摘要来源仍标为 memory-tracks/trace-blocks')

  // 文本映射有歧义/未命中 → 返回 null 回退 LLM
  const s2 = buildSession({ id: 'session-m1-miss', turns: 4, toolPair: false })
  const nodes2 = [...s2.surface.nodes]
  const meter2 = makeMeter(s2)
  const range2 = selectCompactableRange(s2, meter2.measure(s2), 0, host)
  const shadowed2 = nodes2.slice(nodes2.indexOf(range2.start), nodes2.indexOf(range2.end) + 1)
  const msgs2 = shadowed2.map((seq) => s2.deriveEventMessage(s2.eventAt(seq)))
  const ids2 = msgs2.map((_, i) => `h_${(i + 101).toString(16).padStart(16, '0')}`)
  const user2 = {}
  msgs2.forEach((m, i) => { if (m.role === 'user') user2[sha256Text(messageText(m.content).text)] = ids2[i] })
  // 故意只放 user 桶（assistant 消息映射不到）→ 回退 LLM
  writeFileSync(join(dirM1, 'msg-index.json'), JSON.stringify({ v: 1, sessions: { [s2.id]: { user: user2, assistant: {} } } }), 'utf8')
  writeFileSync(join(dirM1, 'blocks.jsonl'), JSON.stringify({ session_id: s2.id, block_id: 'm1-x', ord: 0, tier: 1, active: true, summary: '不该被用', effective_msg_ids: ids2 }) + '\n', 'utf8')
  const { ctx: ctx2 } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('回退 LLM 摘要')])
  withServices(ctx2, { tokenMeter: meter2, llm: llm2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: dirM1, thresholdRatio: 0.01, retainRatio: 0 })
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 !== null && llm2.calls.length === 1, 'M-1：有区间消息映射不到 msg-index → 返回 null 回退 LLM（调用 1 次）')
  const rep2 = eventsOf(s2).find((e) => e.type === 'user/message' && e.data?.source?.kind === 'compact-checkpoint')
  ok(Boolean(rep2 && rep2.data.content.some((b) => b.text && b.text.includes('回退 LLM 摘要'))), 'M-1：回退后 checkpoint 含 LLM 摘要')
}

// ------------------------------------------------------------------ M-2：重叠 active 块选非重叠覆盖集
{
  // 纯函数：tier2 父块优先；部分重叠无法非重叠覆盖 → null
  const overlap = selectNonOverlappingBlocks([
    { id: 'a', ord: 0, tier: 1, ids: new Set(['1', '2']), summary: 'A' },
    { id: 'b', ord: 1, tier: 1, ids: new Set(['2', '3']), summary: 'B' },
  ], new Set(['1', '2', '3']))
  ok(overlap === null, 'M-2：两个部分重叠块无法用非重叠集合覆盖 → 返回 null')
  const parentFirst = selectNonOverlappingBlocks([
    { id: 'child', ord: 0, tier: 1, ids: new Set(['1']), summary: 'C' },
    { id: 'parent', ord: 1, tier: 2, ids: new Set(['1', '2']), summary: 'P' },
  ], new Set(['1', '2']))
  ok(parentFirst !== null && parentFirst.picked.length === 1 && parentFirst.picked[0].id === 'parent', 'M-2：tier2 父块优先于 tier1 子块（子块被跳过）')

  // 端到端：父块（tier2 全覆盖）+ 子块（tier1 子集）同时 active → 摘要只含父块（不重复拼接子块）
  const dirM2 = join(tmp, 'trace-m2')
  mkdirSync(dirM2, { recursive: true })
  const s = buildSession({ id: 'session-m2', turns: 6, toolPair: false })
  const nodes = [...s.surface.nodes]
  const meter = makeMeter(s)
  const range = selectCompactableRange(s, meter.measure(s), 0, host)
  const shadowedSeqs = nodes.slice(nodes.indexOf(range.start), nodes.indexOf(range.end) + 1)
  const ids = shadowedSeqs.map((seq) => s.deriveEventMessage(s.eventAt(seq)).id).filter(Boolean)
  const half = Math.ceil(ids.length / 2)
  writeFileSync(join(dirM2, 'blocks.jsonl'), [
    { session_id: s.id, block_id: 'parent', ord: 0, tier: 2, active: true, summary: 'PARENT 摘要：覆盖全区间', effective_msg_ids: ids },
    { session_id: s.id, block_id: 'child', ord: 1, tier: 1, active: true, summary: 'CHILD 摘要：不应重复计入', effective_msg_ids: ids.slice(0, half) },
  ].map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
  const { ctx } = makeCtx()
  const fakeLlm = makeScriptedLlm([() => textChunks('LLM 不应被调用')])
  withServices(ctx, { tokenMeter: meter, llm: fakeLlm })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: dirM2, thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null && fakeLlm.calls.length === 0, 'M-2：父块+子块同时 active 时 trace 摘要仍生效')
  const repEv = eventsOf(s).slice(beforeSeq).find((e) => e.type === 'user/message')
  const ckText = repEv ? repEv.data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : ''
  ok(ckText.includes('PARENT 摘要'), 'M-2：checkpoint 含父块摘要')
  ok(!ckText.includes('CHILD 摘要'), 'M-2：checkpoint 不含被父块覆盖的子块摘要（不重复拼接）')

  // 端到端：只有两个部分重叠块（无法非重叠覆盖）→ trace 返回 null，回退 LLM
  const dirM2b = join(tmp, 'trace-m2b')
  mkdirSync(dirM2b, { recursive: true })
  const s2 = buildSession({ id: 'session-m2b', turns: 6, toolPair: false })
  const nodes2 = [...s2.surface.nodes]
  const meter2 = makeMeter(s2)
  const range2 = selectCompactableRange(s2, meter2.measure(s2), 0, host)
  const shadowed2 = nodes2.slice(nodes2.indexOf(range2.start), nodes2.indexOf(range2.end) + 1)
  const ids2 = shadowed2.map((seq) => s2.deriveEventMessage(s2.eventAt(seq)).id).filter(Boolean)
  const half2 = Math.ceil(ids2.length / 2)
  writeFileSync(join(dirM2b, 'blocks.jsonl'), [
    { session_id: s2.id, block_id: 'left', ord: 0, tier: 1, active: true, summary: 'LEFT 摘要', effective_msg_ids: ids2.slice(0, half2 + 1) },
    { session_id: s2.id, block_id: 'right', ord: 1, tier: 1, active: true, summary: 'RIGHT 摘要', effective_msg_ids: ids2.slice(half2) },
  ].map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
  const { ctx: ctx2 } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('重叠回退 LLM 摘要')])
  withServices(ctx2, { tokenMeter: meter2, llm: llm2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: dirM2b, thresholdRatio: 0.01, retainRatio: 0 })
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 !== null && llm2.calls.length === 1, 'M-2：部分重叠无法非重叠覆盖 → trace 返回 null 回退 LLM（调用 1 次）')
}

// ------------------------------------------------------------------ m-1 provider/model 成对校验
{
  const { ctx } = makeCtx()
  let e1 = null
  try { installOwnerEngine(ctx, { host, auto: false, summarizationProvider: 'p' }) } catch (e) { e1 = e }
  ok(e1 && /must be set together/.test(e1.message), 'm-1：只设 summarizationProvider 不设 model → 安装期抛错')
  const { ctx: ctx2 } = makeCtx()
  let e2 = null
  try { installOwnerEngine(ctx2, { host, auto: false, summarizationModel: 'm' }) } catch (e) { e2 = e }
  ok(e2 && /must be set together/.test(e2.message), 'm-1：只设 summarizationModel 不设 provider → 安装期抛错')
  const { ctx: ctx3 } = makeCtx()
  let e3 = null
  try { installOwnerEngine(ctx3, { host, auto: false, summarizationProvider: 'p', summarizationModel: 'm' }) } catch (e) { e3 = e }
  ok(e3 === null, 'm-1：provider/model 成对设置 → 正常安装')
}

// ------------------------------------------------------------------ m-2 ctx.llm 缺失 → 明确错误（不回退 host.llm）
{
  const s = buildSession({ id: 'session-m2', turns: 4, toolPair: true })
  s.requestContext = () => ({ contextWindow: 100000 })
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(s) }) // 故意不注入 llm
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, 'm-2：ctx.llm 缺失 → compactIfNeeded 返回 null（不崩）')
  const errEv = eventsOf(s).slice(beforeSeq).find((e) => e.type === 'compaction/end' && e.data.error)
  ok(Boolean(errEv && /ctx\.llm service is unavailable/.test(errEv.data.error)), 'm-2：end.error 明确说明 ctx.llm 不可用（不回退 host.llm 命名空间）')
  ok(s.surface.replaceGeneration === 0, 'm-2：失败不写 surface')
}

// ------------------------------------------------------------------ m-3 摘要输出含非 text 块 → UNSUPPORTED_CONTENT
{
  const s = buildSession({ id: 'session-m3-img', turns: 4, toolPair: false })
  const meter = makeMeter(s)
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => imageChunks()], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx, { tokenMeter: meter, llm: llm2 })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const range = selectCompactableRange(s, meter.measure(s), 0, host)
  const beforeNodes = JSON.stringify(s.surface.nodes)
  let err = null
  try { await engine.compactRegion(range.start, range.end, makeAgent(s), new AbortController().signal) } catch (e) { err = e }
  ok(err && err.code === 'UNSUPPORTED_CONTENT', `m-3：摘要输出含 image 块 → 抛 UNSUPPORTED_CONTENT（实际 ${err?.code || err}）`)
  ok(JSON.stringify(s.surface.nodes) === beforeNodes && s.surface.replaceGeneration === 0, 'm-3：UNSUPPORTED_CONTENT 不写 surface')
}

// ------------------------------------------------------------------ m-4 安装期校验 retainRatio < thresholdRatio
{
  const { ctx } = makeCtx()
  let e1 = null
  try { installOwnerEngine(ctx, { host, auto: false, thresholdRatio: 0.2, retainRatio: 0.9 }) } catch (e) { e1 = e }
  ok(e1 && /retainRatio/.test(e1.message) && /thresholdRatio/.test(e1.message), 'm-4：retainRatio >= thresholdRatio → 安装期抛错')
  const { ctx: ctx2 } = makeCtx()
  let e2 = null
  try { installOwnerEngine(ctx2, { host, auto: false, thresholdRatio: 0.2, retainRatio: 0.2 }) } catch (e) { e2 = e }
  ok(e2 && /retainRatio/.test(e2.message), 'm-4：retainRatio === thresholdRatio → 安装期抛错')
  const { ctx: ctx3 } = makeCtx()
  let e3 = null
  try { installOwnerEngine(ctx3, { host, auto: false, thresholdRatio: 0.75, retainRatio: 0.16 }) } catch (e) { e3 = e }
  ok(e3 === null, 'm-4：retainRatio < thresholdRatio → 正常安装')
}

// ------------------------------------------------------------------ m-5 pressure 路径有界重试直到低于阈值
{
  // 窗口 6000、defaultMaxTokens 500 → messageBudget 5500；thresholdRatio 0.1 → 阈值 600；retainRatio 0.1 → retainTokens 550。
  // 首压（gen0，每节点 200）保留 3 个尾部节点 → 3..16；压后 surface = head(0..2)+checkpoint(3)+tail(17..19)。
  // gen1 每节点 300：保留 walk 在 18 处即 ≥550 → keepFromIdx=5 → 第二段区间 3..4（checkpoint + 一个原始节点）可再压一次。
  const s = buildSession({ id: 'session-m5', turns: 8, toolPair: false })
  const perGen = [200, 300, 300]
  const totalGen = [3000, 1500, 400]
  const meter = {
    measure(sess) {
      const g = Math.min(sess.surface.replaceGeneration, 2)
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: perGen[g], heuristicTokens: perGen[g] }))
      const total = totalGen[g]
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      const content = msg?.content
      let chars = 0
      if (Array.isArray(content)) for (const b of content) if (b?.type === 'text') chars += String(b.text || '').length
      return Math.ceil(chars / 4)
    },
  }
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('M5 摘要')], { window: 6000, defaultMaxTokens: 500 })
  withServices(ctx, { tokenMeter: meter, llm: llm2 })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.12, retainRatio: 0.1 })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null && r.compactionId, 'm-5：首压后仍 ≥ 阈值 → 重试压缩并返回结果')
  const evs = eventsOf(s).slice(beforeSeq)
  const starts = evs.filter((e) => e.type === 'compaction/start').length
  const ends = evs.filter((e) => e.type === 'compaction/end').length
  ok(starts === 2 && ends === 2, `m-5：compactionRetries 默认 1 → 共压 2 次（start=${starts}, end=${ends}）`)
  ok(evs.filter((e) => e.type === 'compaction/end').every((e) => e.data.error === undefined), 'm-5：两次压缩都成功（end 无 error）')
  ok(s.surface.replaceGeneration === 2, 'm-5：replaceGeneration 增加 2')
  ok(llm2.calls.length === 2, `m-5：两次压缩各调一次摘要（实际 ${llm2.calls.length} 次）`)

  // compactionRetries: 0 → 只压一次；次数耗尽仍 >= 阈值 → 必须拒绝（对齐宿主 compactPressure：
  // 即使中途已有成功的 result 也抛错；surface 已替换不回滚）。compactIfNeeded 的 catch 把它转成 null + warn。
  const s2 = buildSession({ id: 'session-m5-zero', turns: 8, toolPair: false })
  const { ctx: ctx2 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('M5 摘要')], { window: 6000, defaultMaxTokens: 500 })
  withServices(ctx2, { tokenMeter: meter, llm: llm3 })
  const warns2 = []
  const engine2 = installOwnerEngine(ctx2, {
    host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.12, retainRatio: 0.1, compactionRetries: 0,
    logger: { info() {}, warn(msg) { warns2.push(String(msg)) } },
  })
  const beforeSeq2 = s2.seq
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(r2 === null, 'm-5：compactionRetries=0 且首压后仍高于阈值 → 必须拒绝（不返回已成功结果）')
  ok(warns2.some((m) => /still above threshold after 1 compaction attempt/.test(m)), `m-5：拒绝原因是 still above threshold（实际 warn：${warns2.join(' | ')}）`)
  ok(s2.surface.replaceGeneration === 1, 'm-5：compactionRetries=0 已落地的压缩仍保留（replaceGeneration=1）')
  const evs2 = eventsOf(s2).slice(beforeSeq2)
  ok(evs2.filter((e) => e.type === 'compaction/start').length === 1, 'm-5：compactionRetries=0 只压 1 次')
  ok(evs2.filter((e) => e.type === 'compaction/end').length === 1 && evs2.find((e) => e.type === 'compaction/end').data.error === undefined, 'm-5：压缩本身成功（end 无 error），拒绝来自次数耗尽仍高于阈值')

  // 跨调用防自噬：首压后总量仍 >= 阈值，但剩余唯一可压区间只是刚生成的 checkpoint。
  // 下一次 pre-step 不得再次摘要这个 checkpoint（真实 0.08 阈值预演中曾每 step 白花 ~22s）。
  const s3 = buildSession({ id: 'session-m5-checkpoint-repeat', turns: 8, toolPair: false })
  const perGenRe = [200, 250, 250]
  const totalGenRe = [3000, 1500, 1500]
  const meterRe = {
    measure(sess) {
      const g = Math.min(sess.surface.replaceGeneration, 2)
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: perGenRe[g], heuristicTokens: perGenRe[g] }))
      const total = totalGenRe[g]
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      const content = msg?.content
      let chars = 0
      if (Array.isArray(content)) for (const b of content) if (b?.type === 'text') chars += String(b.text || '').length
      return Math.ceil(chars / 4)
    },
  }
  const { ctx: ctxRe } = makeCtx()
  const llmRe = makeScriptedLlm([() => textChunks('M5 跨调用 checkpoint 摘要')], { window: 6000, defaultMaxTokens: 500 })
  withServices(ctxRe, { tokenMeter: meterRe, llm: llmRe })
  const engineRe = installOwnerEngine(ctxRe, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.12, retainRatio: 0.1 })
  const rRe1 = await engineRe.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(rRe1 !== null && llmRe.calls.length === 1, '跨调用防自噬：第一次 pressure 压一次后返回成功结果（即使仍略高于阈值）')
  ok(s3.surface.nodes.length === 7 && s3.surface.nodes[3] !== undefined && isCheckpointSeq(s3, s3.surface.nodes[3]), '跨调用防自噬：首压后 surface 只剩 checkpoint + 尾部（下一次唯一可压区间是 checkpoint）')
  const beforeRepeat = s3.seq
  const rRe2 = await engineRe.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  const repeated = eventsOf(s3).slice(beforeRepeat)
  ok(rRe2 === null, '跨调用防自噬：下一次 pressure 唯一区间为 checkpoint-only → 返回 null')
  ok(llmRe.calls.length === 1, `跨调用防自噬：下一次 pressure 不调用摘要 LLM（实际累计 ${llmRe.calls.length} 次）`)
  ok(repeated.filter((e) => e.type === 'compaction/start' || e.type === 'compaction/summary' || e.type === 'compaction/end').length === 0, '跨调用防自噬：下一次 pressure 不写任何 compaction 事件')
  ok(s3.surface.replaceGeneration === 1, '跨调用防自噬：surface 不被 checkpoint 再摘要改写')
}

function isCheckpointSeq(session, seq) {
  const ev = session.eventAt(seq)
  return ev?.type === 'user/message' && ev?.data?.source?.kind === 'compact-checkpoint'
}

// ------------------------------------------------------------------ m-6 toolResultPruner.pruneSession（pressure + overflow）
{
  const s = buildSession({ id: 'session-m6', turns: 5, toolPair: false })
  const meter = makeDynamicMeter((sess) => (sess.surface.replaceGeneration === 0 ? 3000 : 400))
  const pruner = { count: 0, pruneSession() { this.count += 1 } }
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('M6 摘要')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx, { tokenMeter: meter, llm: llm2, toolResultPruner: pruner })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null && pruner.count === 1, `m-6：pressure 路径先调 toolResultPruner.pruneSession（调用 ${pruner.count} 次）`)

  const s2 = buildSession({ id: 'session-m6-ovf', turns: 5, toolPair: false })
  const pruner2 = { count: 0, pruneSession() { this.count += 1 } }
  const { ctx: ctx2 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('M6 溢出摘要')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx2, { tokenMeter: makeMeter(s2), llm: llm3, toolResultPruner: pruner2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'context-overflow', new AbortController().signal)
  ok(r2 !== null && pruner2.count === 1, `m-6：context-overflow 路径先调 toolResultPruner.pruneSession（调用 ${pruner2.count} 次）`)
}

// ------------------------------------------------------------------ m-7 compactNow 只把同步拒绝包成 busy
{
  const s = buildSession({ id: 'session-m7', turns: 3, toolPair: false })
  s.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
  const { ctx } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(s), llm: makeScriptedLlm([() => textChunks('M7')]) })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace') })
  const busyAgent = makeAgent(s, { runMaintenance() { throw new Error('agent "x" already has active work') } })
  let e1 = null
  try { await engine.compactNow(busyAgent, new AbortController().signal) } catch (e) { e1 = e }
  ok(e1 instanceof ManualCompactionError && e1.code === 'busy', `m-7：runMaintenance 同步拒绝 → ManualCompactionError('busy')（实际 ${e1?.code || e1}）`)

  const asyncFailAgent = makeAgent(s, { runMaintenance() { return Promise.reject(new Error('async boom')) } })
  let e2 = null
  try { await engine.compactNow(asyncFailAgent, new AbortController().signal) } catch (e) { e2 = e }
  ok(e2 && e2.message === 'async boom', `m-7：runMaintenance 异步拒绝原样透传（实际 ${e2?.message}）`)
  ok(!(e2 instanceof ManualCompactionError), 'm-7：异步错误不再被包成 ManualCompactionError(busy)')
}

// ------------------------------------------------------------------ m-8 loadFromPkgJson 不再强制解析 dsh-session
{
  const shimRoot = join(tmp, 'm8', 'node_modules', '@deepseek-ai')
  mkdirSync(join(shimRoot, 'dsh-compaction'), { recursive: true })
  mkdirSync(join(shimRoot, 'dsh-llm'), { recursive: true })
  const asarCompactionPkg = host.pkgJsonPath
  const shimSrc = (name) => `const { createRequire } = require('node:module');\nconst req = createRequire(${JSON.stringify(asarCompactionPkg)});\nmodule.exports = req(${JSON.stringify(`@deepseek-ai/${name}`)});\n`
  for (const name of ['dsh-compaction', 'dsh-llm']) {
    writeFileSync(join(shimRoot, name, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, version: '0.0.0-shim', main: 'index.cjs' }))
    writeFileSync(join(shimRoot, name, 'index.cjs'), shimSrc(name))
  }
  const mod = loadFromPkgJson(join(shimRoot, 'dsh-compaction', 'package.json'))
  ok(mod !== null, 'm-8：只有 compaction+llm、没有 dsh-session 的宿主目录仍能解析成功')
  ok(mod && typeof mod.compaction?.CompactionEngine === 'function' && typeof mod.llm?.createUserMessage === 'function', 'm-8：compaction/llm 模块可用')
  ok(mod && mod.session === null && mod.sessionStore === null && mod.sessionData === null, 'm-8：session 相关包为可选（缺失时为 null）')
}

// ------------------------------------------------------------------ m-10 监听注册失败汇总后抛错
{
  const { ctx, handlers } = makeCtx()
  const origOn = ctx.on
  ctx.on = (evt, fn) => {
    if (evt === REQUEST_EVENT) throw new Error('listener boom')
    return origOn(evt, fn)
  }
  let err = null
  try { installOwnerEngine(ctx, { host, auto: true }) } catch (e) { err = e }
  ok(err && /监听注册不完整/.test(err.message) && new RegExp(REQUEST_EVENT.replace('/', '\\/')).test(err.message), 'm-10：任一监听注册失败 → 汇总后抛错拒绝半启用')

  const { ctx: ctx2, handlers: handlers2 } = makeCtx()
  const engine = installOwnerEngine(ctx2, { host, auto: true })
  ok(engine && ['agent/pre-step', 'agent/status', 'session/event', REQUEST_EVENT].every((k) => handlers2.has(k)), 'm-10：注册全部成功时 4 个监听都在位')
}

// ------------------------------------------------------------------ m-9 模型切换压力压缩（agent/pre-step + modelSelection）
{
  // 切换成功：p/big → p/small（窗口 100000），阈值 0.01 → 1000；totalTokens=3200 → 压缩
  const s = buildSession({ id: 'session-m9', turns: 4, toolPair: true })
  s.requestHeader = () => ({ config: { provider: 'p', model: 'big' } })
  const meter = makeMeter(s, { perNode: 100 })
  const { ctx, handlers } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('M9 切换压缩摘要')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx, { tokenMeter: meter, llm: llm2 })
  installOwnerEngine(ctx, { host, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const preStep = handlers.get('agent/pre-step')
  ok(typeof preStep === 'function', 'm-9：auto:true 时注册了 agent/pre-step')
  const beforeSeq = s.seq
  let nextCalled = 0
  const next = async () => { nextCalled += 1; return { kind: 'enter', messages: ['NEXT'] } }
  const out = await preStep({ agent: makeAgent(s), signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'small' } }, next)
  ok(nextCalled === 1 && out && out.messages?.[0] === 'NEXT', 'm-9：模型切换压缩后继续 next()')
  ok(llm2.calls.length === 1, `m-9：模型切换触发一次压力压缩（LLM 调用 ${llm2.calls.length} 次）`)
  ok(eventsOf(s).slice(beforeSeq).some((e) => e.type === 'compaction/start'), 'm-9：模型切换路径写了 compaction/start')
  ok(s.surface.replaceGeneration === 1, 'm-9：模型切换路径 replaceGeneration=1')

  // 切换失败 → 抛 MODEL_SWITCH_COMPACTION_FAILED，不继续 next()
  const s2 = buildSession({ id: 'session-m9-fail', turns: 4, toolPair: true })
  s2.requestHeader = () => ({ config: { provider: 'p', model: 'big' } })
  const { ctx: ctx2, handlers: handlers2 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('x')], { window: 100000, defaultMaxTokens: 4096 })
  llm3.stream = () => (async function* () { throw new Error('switch summarize boom') })()
  withServices(ctx2, { tokenMeter: makeMeter(s2), llm: llm3 })
  installOwnerEngine(ctx2, { host, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const preStep2 = handlers2.get('agent/pre-step')
  let nextCalled2 = 0
  let err = null
  try {
    await preStep2({ agent: makeAgent(s2), signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'small' } }, async () => { nextCalled2 += 1; return { kind: 'enter' } })
  } catch (e) { err = e }
  ok(err && err.code === 'MODEL_SWITCH_COMPACTION_FAILED', `m-9：切换压缩失败 → 抛 MODEL_SWITCH_COMPACTION_FAILED（实际 ${err?.code || err}）`)
  ok(err && /Cannot switch to p\/small/.test(err.message), 'm-9：错误信息指明无法切换到目标模型')
  ok(nextCalled2 === 0, 'm-9：切换压缩失败时不继续 next()')

  // 未切换（同路由）→ 走普通 pressure 判断，不触发切换逻辑
  const s3 = buildSession({ id: 'session-m9-same', turns: 4, toolPair: true })
  s3.requestHeader = () => ({ config: { provider: 'p', model: 'big' } })
  const { ctx: ctx3, handlers: handlers3 } = makeCtx()
  const llm4 = makeScriptedLlm([() => textChunks('x')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx3, { tokenMeter: makeMeter(s3, { totalTokens: 500 }), llm: llm4 })
  installOwnerEngine(ctx3, { host, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  let nextCalled3 = 0
  await handlers3.get('agent/pre-step')({ agent: makeAgent(s3), signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'big' } }, async () => { nextCalled3 += 1; return { kind: 'enter' } })
  ok(nextCalled3 === 1 && llm4.calls.length === 0 && s3.surface.replaceGeneration === 0, 'm-9：同路由不触发切换压缩（正常 next，无压缩）')
}

// ================================================================== 2026-12-20 隐藏风险回归：trace 层序 + B-2 滚动工具配对
{
  // RISK-2：前段 tier1、后段 tier2 的 trace 块必须按时间顺序拼回，不能按 tier 优先级排。
  const sOrder = { id: 'session-risk-trace-order', eventAt: (seq) => ({ seq }), deriveEventMessage: (ev) => sOrder._msgs[ev.seq] }
  sOrder._msgs = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, role: 'user', content: [{ type: 'text', text: `msg ${i}` }] }))
  const orderBlocks = [
    { id: 'later-tier2', ord: 5, tier: 2, ids: new Set(['m4', 'm5']), summary: 'LATER_TIER2' },
    { id: 'earlier-tier1', ord: 1, tier: 1, ids: new Set(['m0', 'm1', 'm2', 'm3']), summary: 'EARLIER_TIER1' },
  ]
  const ordered = traceSummaryFor(() => new Map([[sOrder.id, orderBlocks]]), sOrder, [0, 1, 2, 3, 4, 5])
  const orderedText = ordered?.summary?.map((b) => b.text).join('') || ''
  ok(orderedText === 'EARLIER_TIER1\n\nLATER_TIER2', `RISK-2：trace 摘要按时间顺序拼接（实际 ${JSON.stringify(orderedText)}）`)
  ok(ordered && ordered.blockIds.join(',') === 'earlier-tier1,later-tier2', `RISK-2：blockIds 也按时间顺序（实际 ${JSON.stringify(ordered?.blockIds)}）`)
}
{
  // RISK-1：滚动摘要每段的 tool-call / tool-result 必须成对留在同一段。
  const sTool = makeSession('session-risk-toolpair')
  sTool.append('turn/start', { turn: 0 })
  sTool.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('sys') }, { surfaceOp: 'append' })
  sTool.append('user/message', mkUser('FIRST USER: protected'), { surfaceOp: 'append' })
  sTool.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('ACK'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < 20; i += 1) {
    const cid = `risk-call-${i}`
    sTool.append('user/message', mkUser(`U${i}`), { surfaceOp: 'append' })
    sTool.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`CALL ${i}`, [{ id: cid, name: 'read', args: { path: `f${i}.txt` } }]), stream: [] }, { surfaceOp: 'append' })
    sTool.append('tool/result', { turn: 0, step: i + 1, message: mkToolResult(cid, `RESULT ${i}`) }, { surfaceOp: 'append' })
    sTool.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`DONE ${i}`), stream: [] }, { surfaceOp: 'append' })
  }
  // 每条消息固定 100 tokens：window=7900、summaryMaxTokens=1000 时段预算 4022 → 每段 40 条，
  // 第 1 段恰好停在 turn 9 的 tool-call，下一段从它的 tool-result 开始。
  const flatMeter = {
    measure(sess) {
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: 100, heuristicTokens: 100 }))
      const total = sess.surface.replaceGeneration === 0 ? 5000 : 100
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage() { return 100 },
  }
  const { ctx: ctxTool } = makeCtx()
  const llmTool = makeScriptedLlm([() => textChunks('工具会话滚动摘要')], { window: 7900, defaultMaxTokens: 4096 })
  withServices(ctxTool, { tokenMeter: flatMeter, llm: llmTool })
  const engineTool = installOwnerEngine(ctxTool, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 1000 })
  const rTool = await engineTool.compactIfNeeded(makeAgent(sTool), 'pressure', new AbortController().signal)
  ok(rTool !== null && llmTool.calls.length >= 2, `RISK-1：工具会话触发滚动摘要（r=${rTool !== null} calls=${llmTool.calls.length}）`)
  const balanceProblem = (messages) => {
    const open = new Set()
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i]
      if (m.role === 'tool') {
        if (!m.toolCallId || !open.has(m.toolCallId)) return `第 ${i} 条 tool result(${m.toolCallId}) 没有同段的 tool-call`
        open.delete(m.toolCallId)
        continue
      }
      if (open.size) return `第 ${i} 条 ${m.role} 出现时仍有未闭合 tool-call: ${[...open].join(',')}`
      if (m.role === 'assistant') for (const b of m.content || []) if (b?.type === 'tool-call') open.add(b.id)
    }
    if (open.size) return `结尾仍有未闭合 tool-call: ${[...open].join(',')}`
    return ''
  }
  const problems = llmTool.calls.map((c, idx) => balanceProblem(c.messages) ? `#${idx}: ${balanceProblem(c.messages)}` : '').filter(Boolean)
  ok(problems.length === 0, `RISK-1：每段滚动摘要的 tool-call/tool-result 必须配对完整（${problems.join(' | ') || 'all balanced'}）`)
}


// ================================================================== 2026-12-20 补充回归（RISK-1 超大工具配对 + RISK-2 选块顺序）
{
  // RISK-2 补充：selectNonOverlappingBlocks 仍按 tier 优先选块（tier2 父块覆盖 tier1 子块），
  // 但 picked 输出顺序按 ord 升序（时间顺序）。
  const sel = selectNonOverlappingBlocks([
    { id: 'child-a', ord: 0, tier: 1, ids: new Set(['m0', 'm1']), summary: 'A' },
    { id: 'parent-b', ord: 3, tier: 2, ids: new Set(['m2', 'm3']), summary: 'B' },
  ], new Set(['m0', 'm1', 'm2', 'm3']))
  ok(sel !== null && sel.picked.length === 2 && sel.picked[0].id === 'child-a' && sel.picked[1].id === 'parent-b', 'RISK-2 补充：tier1 前块 + tier2 后块 → picked 按 ord 升序（child-a 在前）')
  const sel2 = selectNonOverlappingBlocks([
    { id: 'parent-late', ord: 4, tier: 2, ids: new Set(['m4', 'm5']), summary: 'L' },
    { id: 'child-early', ord: 0, tier: 1, ids: new Set(['m0', 'm1']), summary: 'E' },
  ], new Set(['m0', 'm1', 'm4', 'm5']))
  ok(sel2 !== null && sel2.picked.map((b) => b.id).join(',') === 'child-early,parent-late', 'RISK-2 补充：picked 顺序与输入/tier 无关，只按 ord 升序')
  // 重叠时 tier2 仍优先被选中
  const sel3 = selectNonOverlappingBlocks([
    { id: 'child-x', ord: 0, tier: 1, ids: new Set(['m0', 'm1']), summary: 'X' },
    { id: 'parent-y', ord: 1, tier: 2, ids: new Set(['m0', 'm1', 'm2']), summary: 'Y' },
  ], new Set(['m0', 'm1', 'm2']))
  ok(sel3 !== null && sel3.picked.length === 1 && sel3.picked[0].id === 'parent-y', 'RISK-2 补充：重叠时 tier2 父块仍优先（非重叠覆盖集语义不变）')
}
{
  // RISK-1 补充：单个超大的工具配对（assistant tool-call + 巨量 tool-result）不能靠破配对装进预算，
  // 要么按预算成对裁剪、要么整体独占一段；每段仍必须配对平衡，且滚动摘要整体成功。
  const sBig = makeSession('session-risk-toolpair-big')
  sBig.append('turn/start', { turn: 0 })
  sBig.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('sys') }, { surfaceOp: 'append' })
  sBig.append('user/message', mkUser('FIRST USER: protected'), { surfaceOp: 'append' })
  sBig.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('ACK'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < 6; i += 1) {
    const cid = `big-call-${i}`
    sBig.append('user/message', mkUser(`U${i}`), { surfaceOp: 'append' })
    sBig.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`CALL ${i}`, [{ id: cid, name: 'read', args: { path: `f${i}.txt` } }]), stream: [] }, { surfaceOp: 'append' })
    sBig.append('tool/result', { turn: 0, step: i + 1, message: mkToolResult(cid, `RESULT ${i} ${'R'.repeat(2000)}`) }, { surfaceOp: 'append' })
    sBig.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`DONE ${i}`), stream: [] }, { surfaceOp: 'append' })
  }
  // 工具消息估算 3000 tokens（单配对 100+3000=3100），其他 100；段预算 4022。
  // 首段可放 3 个普通消息后遇到 3100 的配对 → 配对整体进下一段（独占），不能拆开。
  const heavyToolMeter = {
    measure(sess) {
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: 100, heuristicTokens: 100 }))
      const total = sess.surface.replaceGeneration === 0 ? 5000 : 100
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      if (msg?.role === 'tool') return 3000
      return 100
    },
  }
  const { ctx: ctxBig } = makeCtx()
  const llmBig = makeScriptedLlm([() => textChunks('超大工具配对滚动摘要')], { window: 7900, defaultMaxTokens: 4096 })
  withServices(ctxBig, { tokenMeter: heavyToolMeter, llm: llmBig })
  const engineBig = installOwnerEngine(ctxBig, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0, summaryMaxTokens: 1000 })
  const rBig = await engineBig.compactIfNeeded(makeAgent(sBig), 'pressure', new AbortController().signal)
  ok(rBig !== null && llmBig.calls.length >= 2, `RISK-1 补充：超大工具配对仍触发滚动摘要（r=${rBig !== null} calls=${llmBig.calls.length}）`)
  const bal = (messages) => {
    const open = new Set()
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i]
      if (m.role === 'tool') {
        if (!m.toolCallId || !open.has(m.toolCallId)) return `第 ${i} 条 tool result(${m.toolCallId}) 没有同段 tool-call`
        open.delete(m.toolCallId)
        continue
      }
      if (open.size) return `第 ${i} 条 ${m.role} 出现时仍有未闭合 tool-call: ${[...open].join(',')}`
      if (m.role === 'assistant') for (const b of m.content || []) if (b?.type === 'tool-call') open.add(b.id)
    }
    if (open.size) return `结尾仍有未闭合 tool-call: ${[...open].join(',')}`
    return ''
  }
  const probs = llmBig.calls.map((c, idx) => bal(c.messages) ? `#${idx}: ${bal(c.messages)}` : '').filter(Boolean)
  ok(probs.length === 0, `RISK-1 补充：超大工具配对每段仍配对完整（${probs.join(' | ') || 'all balanced'}）`)
  ok(llmBig.calls.every((c) => c.messages.every((m) => m.role !== 'tool' || (m.content || []).some((b) => b.type === 'text'))), 'RISK-1 补充：裁剪保留 tool-result 文本块（未丢消息）')
}

// ================================================================== 2026-12-20 中低危收尾回归
// ------------------------------------------------------------------ 中-route：摘要 target 优先级对齐宿主 conversationTarget
{
  // 最新 assistant/message 的 source = answered-p/answered-m；requestHeader = routed-p/routed-m；
  // agent.options = fake/fake-model（makeAgent 默认）→ 摘要必须走 answered-p/answered-m。
  const s = buildSession({ id: 'session-route-answered', turns: 4, toolPair: false })
  s.append('assistant/message', {
    turn: 0, step: 99,
    message: llm.createAssistantMessage({ content: [{ type: 'text', text: '最后一条已回答的消息' }], source: { provider: 'answered-p', model: 'answered-m' } }),
    stream: [],
  }, { surfaceOp: 'append' })
  s.requestHeader = () => ({ config: { provider: 'routed-p', model: 'routed-m' } })
  const meter = makeMeter(s)
  const { ctx } = makeCtx()
  const llmRoute = makeScriptedLlm([() => textChunks('ROUTE 摘要')])
  withServices(ctx, { tokenMeter: meter, llm: llmRoute })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null && llmRoute.calls.length === 1, `中-route：触发 LLM 摘要（r=${r !== null} calls=${llmRoute.calls.length}）`)
  ok(llmRoute.calls[0]?.provider === 'answered-p' && llmRoute.calls[0]?.model === 'answered-m',
    `中-route：摘要目标优先「已回答路由」answered-p/answered-m（实际 ${llmRoute.calls[0]?.provider}/${llmRoute.calls[0]?.model}）`)

  // 显式配置的 summarizationProvider/Model 仍最高
  const sCfg = buildSession({ id: 'session-route-configured', turns: 4, toolPair: false })
  sCfg.append('assistant/message', {
    turn: 0, step: 99,
    message: llm.createAssistantMessage({ content: [{ type: 'text', text: '已回答' }], source: { provider: 'answered-p', model: 'answered-m' } }),
    stream: [],
  }, { surfaceOp: 'append' })
  sCfg.requestHeader = () => ({ config: { provider: 'routed-p', model: 'routed-m' } })
  const { ctx: ctxCfg } = makeCtx()
  const llmCfg = makeScriptedLlm([() => textChunks('CONFIG 摘要')])
  withServices(ctxCfg, { tokenMeter: makeMeter(sCfg), llm: llmCfg })
  const engineCfg = installOwnerEngine(ctxCfg, {
    host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0,
    summarizationProvider: 'cfg-p', summarizationModel: 'cfg-m',
  })
  const rCfg = await engineCfg.compactIfNeeded(makeAgent(sCfg), 'pressure', new AbortController().signal)
  ok(rCfg !== null && llmCfg.calls[0]?.provider === 'cfg-p' && llmCfg.calls[0]?.model === 'cfg-m',
    `中-route：显式配置仍最高（实际 ${llmCfg.calls[0]?.provider}/${llmCfg.calls[0]?.model}）`)

  // 无 assistant/message（日志里没有任何已回答路由）→ 回退 requestHeader.config
  const sNoA = makeSession('session-route-no-assistant')
  sNoA.append('turn/start', { turn: 0 })
  sNoA.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('sys') }, { surfaceOp: 'append' })
  sNoA.append('user/message', mkUser('FIRST USER: 保护'), { surfaceOp: 'append' })
  sNoA.append('developer/message', { message: llm.createDeveloperMessage({ content: [{ type: 'text', text: 'dev note' }], source: { kind: 'developer' } }) }, { surfaceOp: 'append' })
  for (let i = 0; i < 4; i += 1) sNoA.append('user/message', mkUser(`NA${i}:${'x'.repeat(120)}`), { surfaceOp: 'append' })
  sNoA.requestHeader = () => ({ config: { provider: 'routed-p', model: 'routed-m' } })
  const { ctx: ctxNoA } = makeCtx()
  const llmNoA = makeScriptedLlm([() => textChunks('ROUTED 摘要')])
  withServices(ctxNoA, { tokenMeter: makeMeter(sNoA), llm: llmNoA })
  const engineNoA = installOwnerEngine(ctxNoA, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const rNoA = await engineNoA.compactIfNeeded(makeAgent(sNoA), 'pressure', new AbortController().signal)
  ok(rNoA !== null && llmNoA.calls.length === 1, `中-route：无 assistant 消息的会话触发 LLM 摘要（r=${rNoA !== null} calls=${llmNoA.calls.length}）`)
  ok(llmNoA.calls[0]?.provider === 'routed-p' && llmNoA.calls[0]?.model === 'routed-m',
    `中-route：无 assistant 消息 → 回退 requestHeader.config routed-p/routed-m（实际 ${llmNoA.calls[0]?.provider}/${llmNoA.calls[0]?.model}）`)
}

// ------------------------------------------------------------------ 中-pressure：循环耗尽仍 >= 阈值必须抛错（即使已有成功 result）
{
  // 窗口 6000、defaultMaxTokens 500 → messageBudget 5500；thresholdRatio 0.12 → 阈值 600；retainRatio 0.1 → retainTokens 550。
  // totalGen=[3000,1500,1500]：压 2 次（compactionRetries=1）后仍 1500 >= 600 → 必须拒绝。
  const s = buildSession({ id: 'session-pressure-exhausted', turns: 8, toolPair: false })
  const perGen = [200, 300, 300]
  const totalGen = [3000, 1500, 1500]
  const meter = {
    measure(sess) {
      const g = Math.min(sess.surface.replaceGeneration, 2)
      const nodes = sess.surface.nodes.map((seq) => ({ seq, tokens: perGen[g], heuristicTokens: perGen[g] }))
      const total = totalGen[g]
      return { logRevision: sess.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage() { return 100 },
  }
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('PRESSURE 摘要')], { window: 6000, defaultMaxTokens: 500 })
  withServices(ctx, { tokenMeter: meter, llm: llm2 })
  const warns = []
  const engine = installOwnerEngine(ctx, {
    host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.12, retainRatio: 0.1,
    logger: { info() {}, warn(msg) { warns.push(String(msg)) } },
  })
  const beforeSeq = s.seq
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, '中-pressure：重试耗尽仍 >= 阈值 → 必须拒绝（不返回中间成功结果）')
  ok(warns.some((m) => /still above threshold after 2 compaction attempt\(s\)/.test(m)), `中-pressure：拒绝原因是 after 2 compaction attempt(s)（实际 warn：${warns.join(' | ')}）`)
  const evs = eventsOf(s).slice(beforeSeq)
  ok(evs.filter((e) => e.type === 'compaction/start').length === 2, '中-pressure：确实尝试了 2 次压缩')
  ok(s.surface.replaceGeneration === 2, '中-pressure：已落地的压缩保留（replaceGeneration=2）')
}

// ------------------------------------------------------------------ 低-锁：assertNoActiveCompaction 先于 toolResultPruner.pruneSession
{
  // 未闭合 compaction/start → pressure 路径：pruneSession 0 次、不新增事件、不替换 surface
  const s = buildSession({ id: 'session-lock-pressure', turns: 5, toolPair: false })
  s.append('compaction/start', { compactionId: 'unmatched-lock-p', turn: 0 })
  const meter = makeMeter(s)
  const pruner = { count: 0, pruneSession() { this.count += 1 } }
  const { ctx } = makeCtx()
  const llm2 = makeScriptedLlm([() => textChunks('LOCK 摘要')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx, { tokenMeter: meter, llm: llm2, toolResultPruner: pruner })
  const engine = installOwnerEngine(ctx, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq = s.seq
  const beforeNodes = JSON.stringify(s.surface.nodes)
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r === null, '低-锁：未闭合 compaction/start 时 pressure 拒绝（返回 null）')
  ok(pruner.count === 0, `低-锁：pressure 路径先 assert 再 prune → pruneSession 调用 0 次（实际 ${pruner.count}）`)
  ok(s.seq === beforeSeq, '低-锁：pressure 路径不新增任何事件')
  ok(JSON.stringify(s.surface.nodes) === beforeNodes && s.surface.replaceGeneration === 0, '低-锁：pressure 路径不替换 surface')

  // 未闭合 compaction/start → context-overflow 路径：同样先 assert 再 prune
  const s2 = buildSession({ id: 'session-lock-overflow', turns: 5, toolPair: false })
  s2.append('compaction/start', { compactionId: 'unmatched-lock-o', turn: 0 })
  const pruner2 = { count: 0, pruneSession() { this.count += 1 } }
  const { ctx: ctx2 } = makeCtx()
  const llm3 = makeScriptedLlm([() => textChunks('LOCK 溢出摘要')], { window: 100000, defaultMaxTokens: 4096 })
  withServices(ctx2, { tokenMeter: makeMeter(s2), llm: llm3, toolResultPruner: pruner2 })
  const engine2 = installOwnerEngine(ctx2, { host, auto: false, traceDir: join(tmp, 'no-trace'), thresholdRatio: 0.01, retainRatio: 0 })
  const beforeSeq2 = s2.seq
  const beforeNodes2 = JSON.stringify(s2.surface.nodes)
  const r2 = await engine2.compactIfNeeded(makeAgent(s2), 'context-overflow', new AbortController().signal)
  ok(r2 === null, '低-锁：未闭合 compaction/start 时 context-overflow 拒绝（返回 null）')
  ok(pruner2.count === 0, `低-锁：context-overflow 路径先 assert 再 prune → pruneSession 调用 0 次（实际 ${pruner2.count}）`)
  ok(s2.seq === beforeSeq2, '低-锁：context-overflow 路径不新增任何事件')
  ok(JSON.stringify(s2.surface.nodes) === beforeNodes2 && s2.surface.replaceGeneration === 0, '低-锁：context-overflow 路径不替换 surface')
}

// ------------------------------------------------------------------ 低-trace-nontext：含非 text 块的消息不走文本映射
{
  // 构造一条 text+image 的 user 消息：msg-index 有唯一同 (role, text_sha256) 候选，但 nonText → 必须 null 回退 LLM
  const sImg = makeSession('session-nontext-image')
  sImg.append('turn/start', { turn: 0 })
  const imgMsg = llm.createUserMessage({
    content: [
      { type: 'text', text: '图片说明文本' },
      { type: 'image', mediaType: 'image/png', data: 'AAAA' },
    ],
    source: { kind: 'human', form: 'text', text: '图片说明文本' },
  })
  const imgEv = sImg.append('user/message', imgMsg, { surfaceOp: 'append' })
  const imgText = messageText(imgMsg.content).text
  const imgBlocks = [{ id: 'nt-block', ord: 0, tier: 1, ids: new Set(['h_nt_img']), summary: '不应被使用的文本映射摘要' }]
  const imgIndex = () => new Map([[sImg.id, new Map([[`user\u0000${sha256Text(imgText)}`, ['h_nt_img']]])]])
  const imgRes = traceSummaryFor(() => new Map([[sImg.id, imgBlocks]]), sImg, [imgEv.seq], imgIndex)
  ok(imgRes === null, `低-trace-nontext：text+image 消息即使 msg-index 有唯一候选也返回 null（实际 ${imgRes === null ? 'null' : JSON.stringify(imgRes.summary)}）`)

  // 纯 text 消息同一套 msg-index 仍可映射
  const sTxt = makeSession('session-nontext-text')
  sTxt.append('turn/start', { turn: 0 })
  const txtMsg = mkUser('纯文本说明')
  const txtEv = sTxt.append('user/message', txtMsg, { surfaceOp: 'append' })
  const txtBlocks = [{ id: 'txt-block', ord: 0, tier: 1, ids: new Set(['h_nt_txt']), summary: '纯文本映射摘要' }]
  const txtIndex = () => new Map([[sTxt.id, new Map([[`user\u0000${sha256Text('纯文本说明')}`, ['h_nt_txt']]])]])
  const txtRes = traceSummaryFor(() => new Map([[sTxt.id, txtBlocks]]), sTxt, [txtEv.seq], txtIndex)
  ok(txtRes !== null && txtRes.summary[0].text === '纯文本映射摘要' && txtRes.blockIds.join(',') === 'txt-block',
    `低-trace-nontext：纯 text 消息仍走文本映射（实际 ${txtRes === null ? 'null' : txtRes.summary[0].text}）`)

  // 直接 UUID 命中 blocks 的路径保留（即使消息含 image）
  const imgBlocksUuid = [{ id: imgMsg.id, ord: 0, tier: 1, ids: new Set([imgMsg.id]), summary: 'UUID 直击摘要' }]
  const uuidRes = traceSummaryFor(() => new Map([[sImg.id, imgBlocksUuid]]), sImg, [imgEv.seq], null)
  ok(uuidRes !== null && uuidRes.summary[0].text === 'UUID 直击摘要', '低-trace-nontext：直接 UUID 命中 blocks 的路径保留（非 text 消息也生效）')
}

// ================================================================== 清理
try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
