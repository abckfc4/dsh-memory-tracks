/**
 * DSH 0.4.x（0.4.0-rc.1 / 0.4.0-rc.2 / 0.4.1-alpha.1）owner 自动压缩兼容回归。
 *
 * rc.1 用 agent/request-finish 取代 agent/request-error；失败在 reason.kind/reason.failure 里，
 * max-tokens 带 reason.maxTokens 表示输出上限被调低后的截断，重发前应先压缩。
 * 这组用例走真实 Cordis 风格的事件处理函数与真实 Session/CompactionEngine 模块，验证：
 *   1. 0.4 只挂 agent/request-finish；0.3 仍挂旧事件（两条宿主线都不丢恢复能力）。
 *   2. 成功、非超窗错误、已取消的请求不误重发；error/aborted 超窗可压缩并返回 retry。
 *   3. max-tokens 截断在有可压缩区间时返回带 beforeResend 的重试；回调真正提交压缩；无区间不重试。
 *   4. 同一 agent 的溢出重试有上限，成功响应后计数清零。
 *   5. 0.4 压力阈值不再扣请求输出预留；旧宿主继续按旧口径。
 *
 * 设置 DSH_HOST_NODE_MODULES 指向 0.4.x（已实测 0.4.1-alpha.1）的 node_modules 即直接跑真实目标版本包。
 */
import { installOwnerEngine, loadHostModules, probeOwnerAvailability, usesRequestFinish } from '../lib/owner-engine.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
if (!host) {
  console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction（设置 DSH_HOST_NODE_MODULES 指向真实宿主 node_modules）')
  process.exit(1)
}
const modernHost = { ...host, hostVersion: '0.4.0-rc.1' }
const legacyHost = { ...host, hostVersion: '0.3.0-rc.4' }
const tmp = mkdtempSync(join(tmpdir(), 'owner-request-finish-'))
const llm = host.llm

let makeSession
if (host.sessionStore && typeof host.sessionStore.Session?.fromData === 'function' && host.sessionData?.ArraySessionData) {
  const { Session } = host.sessionStore
  const { ArraySessionData } = host.sessionData
  const { checkSessionLog } = host.session
  const stub = { getState() { return undefined }, getStates() { return undefined } }
  makeSession = (id) => Session.fromData(
    new ArraySessionData(checkSessionLog(host.session.SessionId(id), undefined, undefined, undefined, 'snapshot'), stub),
    { mode: 'create' },
  )
} else {
  const { Session, SessionId } = host.session
  makeSession = (id) => Session.create(SessionId(id))
}

const mkUser = (text) => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'human', form: 'text', text } })
const mkAssistant = (text) => llm.createAssistantMessage({
  content: [{ type: 'text', text }],
  source: { provider: 'fake', model: 'fake-model' },
})

function buildSession(id, turns = 6) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('you are a helpful assistant') }, { surfaceOp: 'append' })
  s.append('user/message', mkUser('FIRST USER: 开场白'), { surfaceOp: 'append' })
  s.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('好的'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < turns; i += 1) {
    s.append('user/message', mkUser(`第 ${i + 1} 轮：请继续，${'细节'.repeat(40)}`), { surfaceOp: 'append' })
    s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`第 ${i + 1} 轮完成，${'回复'.repeat(60)}`), stream: [] }, { surfaceOp: 'append' })
  }
  return s
}

function makeMeter({ totalTokens, perNode = 200 } = {}) {
  return {
    measure(session) {
      const nodes = session.surface.nodes.map((seq) => ({ seq, tokens: perNode, heuristicTokens: perNode }))
      const total = totalTokens ?? nodes.reduce((sum, node) => sum + node.tokens, 0)
      return { logRevision: session.seq, baseline: { kind: 'estimated', tokens: total }, surfaceDeltaTokens: 0, totalTokens: total, surfaceTokens: total, nodes }
    },
    estimateMessage(msg) {
      let chars = 0
      for (const block of msg?.content || []) if (block?.type === 'text') chars += String(block.text || '').length
      return Math.ceil(chars / 4)
    },
  }
}

function buildUnansweredSession(id) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('you are a helpful assistant') }, { surfaceOp: 'append' })
  s.append('user/message', mkUser('尚未回答的第一问'), { surfaceOp: 'append' })
  return s
}

function makeLlm(summaryText = '简短压缩摘要', { contextWindow = 100000, defaultMaxTokens = 4096, throwErr = null } = {}) {
  const calls = []
  return {
    calls,
    async resolveModelInfo() { return { context: { contextWindow }, defaultMaxTokens } },
    stream(options) {
      calls.push(options)
      if (throwErr) return (async function* () { throw throwErr })()
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: summaryText }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: summaryText } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

function makeCtx(services) {
  const handlers = new Map()
  let compaction
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { handlers.set(evt, fn); return () => handlers.delete(evt) },
    effect() {},
    get(name) {
      if (name === 'compaction') return compaction
      return services?.[name]
    },
    reflect: {
      provide(name, value) {
        if (name === 'compaction') { compaction = value; return () => { compaction = undefined } }
        return () => {}
      },
      get(name) { return name === 'compaction' ? compaction : undefined },
    },
    get compaction() { return compaction },
  }
  return { ctx, handlers }
}

const agentFor = (session) => ({ session, options: { provider: 'fake', model: 'fake-model' } })
const signal = () => new AbortController().signal
const dirFor = (name) => join(tmp, name)
const nextFn = () => { const state = { calls: 0 }; return { state, fn: async () => { state.calls += 1 } } }

function mount(hostFlavor, name, { meter, fakeLlm, ...opts } = {}) {
  const { ctx, handlers } = makeCtx({ tokenMeter: meter, llm: fakeLlm })
  const engine = installOwnerEngine(ctx, {
    host: hostFlavor, auto: true, traceDir: dirFor(`no-trace-${name}`), thresholdRatio: 0.01, retainRatio: 0,
    ...opts,
  })
  return { ctx, handlers, engine }
}

try {
  ok(usesRequestFinish('0.3.0-rc.4') === false, '版本门：0.3.0-rc.4 走旧事件')
  ok(usesRequestFinish('0.4.0-alpha.1') && usesRequestFinish('0.4.0-rc.1') && usesRequestFinish('0.4.0-rc.2') && usesRequestFinish('0.4.1-alpha.1') && usesRequestFinish('0.4.1') && usesRequestFinish('0.4.0'), '版本门：0.4 的 alpha/rc/正式版（含 0.4.1 系列）都走新事件')
  ok(usesRequestFinish(modernHost) && !usesRequestFinish(legacyHost), '版本门：按宿主包版本选择，不靠测试名猜')

  {
    const { handlers } = mount(modernHost, 'hooks-modern')
    ok(handlers.has('agent/request-finish') && !handlers.has('agent/request-error'), '0.4：只挂 agent/request-finish，不再挂已移除的 request-error')
  }
  {
    const { handlers } = mount(legacyHost, 'hooks-legacy')
    ok(handlers.has('agent/request-error') && !handlers.has('agent/request-finish'), '0.3：仍挂 agent/request-error，不下掉旧宿主恢复能力')
  }

  // 成功、无关错误、无 maxTokens 标记、已取消：都不动表面、不返回 retry。
  {
    const s = buildSession('session-finish-ignore')
    const fakeLlm = makeLlm()
    const { handlers, engine } = mount(modernHost, 'ignore', { meter: makeMeter(), fakeLlm })
    const handler = handlers.get('agent/request-finish')
    const cases = [
      ['成功的请求', { kind: 'stop' }],
      ['普通限流错误', { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'busy' } }],
      ['无 maxTokens 标记的 max-tokens', { kind: 'max-tokens' }],
    ]
    for (const [name, reason] of cases) {
      const n = nextFn()
      const action = await handler({ agent: agentFor(s), reason, signal: signal() }, n.fn)
      ok(action === undefined && n.state.calls === 1 && s.surface.replaceGeneration === 0,
        `request-finish：${name} → next 一次、不压缩、不重发（action=${JSON.stringify(action)} next=${n.state.calls} gen=${s.surface.replaceGeneration}）`)
    }
    const canceled = new AbortController()
    canceled.abort()
    const n = nextFn()
    const abortedAction = await handler({
      agent: agentFor(s),
      reason: { kind: 'error', failure: { code: llm.CONTEXT_WINDOW_EXCEEDED_CODE } },
      signal: canceled.signal,
    }, n.fn)
    ok(abortedAction === undefined && n.state.calls === 1 && fakeLlm.calls.length === 0,
      'request-finish：已取消的超窗尝试不启动压缩、不重发')
    ok(engine._overflowRetries.get(agentFor(s)) === undefined, 'request-finish：未恢复的普通事件不写重试计数')
  }

  // 真实 error/aborted 超窗：压缩落地 → retry；同一 agent 达上限后不再重试；成功响应清零计数。
  for (const kind of ['error', 'aborted']) {
    const s = buildSession(`session-overflow-${kind}`)
    const agent = agentFor(s)
    const fakeLlm = makeLlm('超窗后生成的摘要')
    const { handlers, engine } = mount(modernHost, `overflow-${kind}`, { meter: makeMeter(), fakeLlm, maxOverflowRetries: 1 })
    const handler = handlers.get('agent/request-finish')
    const n1 = nextFn()
    const a1 = await handler({ agent, reason: { kind, failure: { code: llm.CONTEXT_WINDOW_EXCEEDED_CODE, message: 'overflow' } }, signal: signal() }, n1.fn)
    ok(a1 && a1.kind === 'retry' && n1.state.calls === 0 && s.surface.replaceGeneration > 0,
      `request-finish：${kind} 超窗 → 压缩落地并返回 retry（gen=${s.surface.replaceGeneration} next=${n1.state.calls}）`)
    const genAfter = s.surface.replaceGeneration
    const n2 = nextFn()
    const a2 = await handler({ agent, reason: { kind, failure: { code: llm.CONTEXT_WINDOW_EXCEEDED_CODE } }, signal: signal() }, n2.fn)
    ok(a2 === undefined && n2.state.calls === 1 && s.surface.replaceGeneration === genAfter,
      `request-finish：同一 agent 第二次超窗达到重试上限 → next，不再压（next=${n2.state.calls}）`)
    handlers.get('session/event')(s, { type: 'assistant/message' })
    ok(engine._overflowRetries.get(agent) === undefined, `request-finish：${kind} 路径在收到 assistant/message 后清零重试计数`)
  }

  // max-tokens cut：先返回带 beforeResend 的 retry；执行回调才压；重试有上限。
  {
    const s = buildSession('session-max-tokens-cut')
    const agent = agentFor(s)
    const fakeLlm = makeLlm('输出上限截断后的压缩摘要')
    const { handlers } = mount(modernHost, 'cut', { meter: makeMeter(), fakeLlm, maxOverflowRetries: 1 })
    const handler = handlers.get('agent/request-finish')
    const n1 = nextFn()
    const action = await handler({ agent, reason: { kind: 'max-tokens', maxTokens: 2048 }, signal: signal() }, n1.fn)
    ok(action && action.kind === 'retry' && typeof action.beforeResend === 'function' && n1.state.calls === 0,
      'max-tokens 截断：返回 { kind: retry, beforeResend }，不调用 next')
    ok(s.surface.replaceGeneration === 0 && fakeLlm.calls.length === 0, 'max-tokens 截断：返回动作时尚未压缩（由 beforeResend 执行）')
    await action.beforeResend()
    ok(s.surface.replaceGeneration > 0, `max-tokens 截断：beforeResend 真正提交压缩（gen=${s.surface.replaceGeneration}）`)
    const n2 = nextFn()
    const exhausted = await handler({ agent, reason: { kind: 'max-tokens', maxTokens: 2048 }, signal: signal() }, n2.fn)
    ok(exhausted === undefined && n2.state.calls === 1 && n1.state.calls === 0, 'max-tokens 截断：返回 retry 时不提前 next；达到重试上限后下一次 next，不无限重发')
  }

  // 没有可压缩区间：max-tokens 截断不空重发。
  {
    const s = buildUnansweredSession('session-max-tokens-norange')
    const fakeLlm = makeLlm()
    const { handlers } = mount(modernHost, 'cut-norange', { meter: makeMeter(), fakeLlm })
    const n = nextFn()
    const action = await handlers.get('agent/request-finish')({ agent: agentFor(s), reason: { kind: 'max-tokens', maxTokens: 2048 }, signal: signal() }, n.fn)
    ok(action === undefined && n.state.calls === 1 && s.surface.replaceGeneration === 0, 'max-tokens 截断：没有可压缩区间 → next，不空重发')
  }

  // 压缩失败：动作已经作为 retry 返回，beforeResend 不抛且不留半截 surface。
  {
    const s = buildSession('session-max-tokens-fail')
    const fakeLlm = makeLlm('', { throwErr: new Error('mock summary failure') })
    const { handlers } = mount(modernHost, 'cut-fail', { meter: makeMeter(), fakeLlm })
    const agent = agentFor(s)
    const action = await handlers.get('agent/request-finish')({ agent, reason: { kind: 'max-tokens', maxTokens: 2048 }, signal: signal() }, async () => undefined)
    let threw = null
    try { await action?.beforeResend?.() } catch (e) { threw = e }
    ok(action?.kind === 'retry' && threw === null && s.surface.replaceGeneration === 0, 'max-tokens 截断：beforeResend 内压缩失败不抛，surface 不留半截')
  }

  // 压力阈值：0.4 不再扣输出预留；旧宿主保留旧口径。
  {
    const runPressure = async (hostFlavor, id) => {
      const s = buildSession(id)
      const fakeLlm = makeLlm('阈值测试摘要', { contextWindow: 1000, defaultMaxTokens: 400 })
      const meter = makeMeter({ totalTokens: 700 })
      const { engine } = mount(hostFlavor, id, {
        meter, fakeLlm, thresholdRatio: 0.8, retainRatio: 0.01, headroomTokens: 100, maxOverflowRetries: 1,
      })
      const result = await engine.compactIfNeeded(agentFor(s), 'pressure', signal())
      return { result, gen: s.surface.replaceGeneration, calls: fakeLlm.calls.length }
    }
    const modern = await runPressure(modernHost, 'pressure-modern')
    ok(modern.result === null && modern.gen === 0 && modern.calls === 0,
      `0.4 压力阈值：W=1000,maxTokens=400,ratio=.8,headroom=100 → 阈值800，700 不触发（gen=${modern.gen} calls=${modern.calls}）`)
    const legacy = await runPressure(legacyHost, 'pressure-legacy')
    ok(legacy.result !== null && legacy.gen > 0 && legacy.calls > 0,
      `0.3 旧压力阈值：同参数旧口径阈值500，700 触发（gen=${legacy.gen} calls=${legacy.calls}）`)
    const sEdge = buildSession('pressure-modern-edge')
    const fakeEdge = makeLlm('阈值边界摘要', { contextWindow: 3750, defaultMaxTokens: 400 })
    const edge = mount(modernHost, 'pressure-edge', { meter: makeMeter(), fakeLlm: fakeEdge, thresholdRatio: 0.8, retainRatio: 0.01, headroomTokens: 100 })
    const rEdge = await edge.engine.compactIfNeeded(agentFor(sEdge), 'pressure', signal())
    ok(rEdge !== null && sEdge.surface.replaceGeneration > 0, `0.4 压力阈值边界：3000 tokens 等于阈值 3000 即触发并提交（gen=${sEdge.surface.replaceGeneration}）`)
  }

  // rc.1 默认 retainTail=false：现代压力压缩不再套用旧的 0.16 原始尾部保留；显式配置仍生效。
  {
    const run = async (id, extra) => {
      const s = buildSession(id)
      const fakeLlm = makeLlm('短摘要', { contextWindow: 2600, defaultMaxTokens: 400 })
      const { ctx } = makeCtx({ tokenMeter: makeMeter({ perNode: 1000 }), llm: fakeLlm })
      const engine = installOwnerEngine(ctx, {
        host: modernHost, auto: true, traceDir: dirFor(`retain-${id}`), thresholdRatio: 0.8, compactionRetries: 0, ...extra,
      })
      const result = await engine.compactIfNeeded(agentFor(s), 'pressure', signal())
      return { result, gen: s.surface.replaceGeneration, nodes: [...s.surface.nodes], calls: fakeLlm.calls.length }
    }
    const automatic = await run('retain-rc1-default')
    ok(automatic.result !== null && automatic.gen === 1 && automatic.nodes.length === 2,
      `0.4 默认保留量：未写 retainRatio 时按 rc1 retainTokens=0，压完只剩 system+checkpoint（nodes=${automatic.nodes.length}）`)
    const explicit = await run('retain-explicit', { retainRatio: 0.16, retainExplicit: true })
    ok(explicit.result === null && explicit.gen === 1 && explicit.nodes.length > 2,
      `0.4 显式保留：ownerRetainRatio=0.16 仍按原配置保留整节点（压后 nodes=${explicit.nodes.length}，单次未降到阈值）`)
  }

  // 独立审阅抓到的 P1：低阈值且未显式配置 retention 时，探针/安装校验必须按现代有效值 0，而不是旧默认 0.16。
  {
    const probeAt = (thresholdRatio, extra = {}) => probeOwnerAvailability(makeCtx({}).ctx, {
      host: modernHost, thresholdRatio, ...extra,
    })
    for (const ratio of [0.05, 0.1, 0.16]) {
      const p = probeAt(ratio)
      ok(p.ok === true && p.code === 'ok', `0.4 低阈值探针：threshold=${ratio} 省略 retainRatio 按有效值 0 放行（${p.code} ${p.reason}）`)
    }
    const pExplicitBad = probeAt(0.1, { retainRatio: 0.16, retainExplicit: true })
    ok(pExplicitBad.ok === false && pExplicitBad.code === 'invalid_config', '0.4 低阈值探针：显式 retainRatio=0.16 >= threshold=0.1 仍拒绝')
    const pLegacyBad = probeOwnerAvailability(makeCtx({}).ctx, { host: legacyHost, thresholdRatio: 0.1, retainRatio: 0.16 })
    ok(pLegacyBad.ok === false && pLegacyBad.code === 'invalid_config', '0.3 旧保留策略：默认 0.16 >= threshold=0.1 仍拒绝')

    const installAt = (thresholdRatio, extra = {}) => {
      const { ctx } = makeCtx({})
      let err = null
      try {
        installOwnerEngine(ctx, { host: modernHost, auto: false, thresholdRatio, traceDir: dirFor(`low-threshold-${thresholdRatio}`), ...extra })
      } catch (e) { err = e }
      return { err, mounted: Boolean(ctx.compaction) }
    }
    const iLow = installAt(0.1)
    ok(iLow.err === null && iLow.mounted === true, '0.4 低阈值安装：threshold=0.1 省略 retainRatio 正常占座')
    const iExplicitBad = installAt(0.1, { retainRatio: 0.16, retainExplicit: true })
    ok(iExplicitBad.err && /retainRatio \(0\.16\).*thresholdRatio \(0\.1\)/.test(iExplicitBad.err.message) && !iExplicitBad.mounted, '0.4 低阈值安装：显式 retainRatio=0.16 仍拒绝且不占座')
  }

  // 0.4 的 LlmRuntime 按输入占用的窗口下调真实输出上限；摘要先预扣，遇运行期标记 lowered 不盲目翻倍。
  {
    const heavy = (id) => {
      const s = makeSession(id)
      s.append('turn/start', { turn: 0 })
      s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('system') }, { surfaceOp: 'append' })
      s.append('user/message', mkUser('开始长会话'), { surfaceOp: 'append' })
      for (let i = 0; i < 10; i += 1) {
        s.append('user/message', mkUser(`第${i + 1}问：${'长输入测试'.repeat(500)}`), { surfaceOp: 'append' })
        s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`第${i + 1}答：${'详细回答'.repeat(500)}`), stream: [] }, { surfaceOp: 'append' })
      }
      return s
    }
    const W = 32000
    const requested = []
    const plain = {
      async resolveModelInfo() { return { context: { contextWindow: W }, defaultMaxTokens: 32768 } },
      stream(options) {
        requested.push(options.maxTokens)
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '预扣输出上限后的摘要' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '预扣输出上限后的摘要' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const s1 = heavy('session-output-cap-prefit')
    const one = mount(modernHost, 'output-cap-prefit', { meter: makeMeter(), fakeLlm: plain, summaryMaxTokens: 32768, thresholdRatio: 0.02 })
    const r1 = await one.engine.compactIfNeeded(agentFor(s1), 'pressure', signal())
    const ev1 = s1.snapshotEvents().find((e) => e.type === 'compaction/summary')
    ok(r1 !== null && requested.length === 1 && requested[0] < 16000, `输出上限：摘要先按 0.4 窗口公式预扣，不再固定请求 32768（实际请求 ${requested[0]}；events=${JSON.stringify(s1.snapshotEvents().filter((e) => e.type.startsWith('compaction/')).map((e) => ({ type: e.type, error: e.data?.error, maxTokens: e.data?.maxTokens })))}）`)
    ok(ev1 && ev1.data.maxTokens === requested[0], `输出上限：成功事件记录本次实际请求 cap（事件 ${ev1?.data.maxTokens} vs 调用 ${requested[0]}）`)

    const adaptiveCalls = []
    const adaptive = {
      async resolveModelInfo() { return { context: { contextWindow: W }, defaultMaxTokens: 32768 } },
      stream(options) {
        // 比 token meter 多算请求 JSON 的角色/结构开销，模拟运行期估计略保守地把 cap 再压低。
        const input = Math.ceil(JSON.stringify({ messages: options.messages, tools: options.tools }).length / 4)
        const room = W - input
        const fitted = Math.min(options.maxTokens, Math.floor(room - Math.min(32768, room / 4)))
        const actual = Math.max(Math.min(1024, options.maxTokens), fitted)
        const lowered = actual < options.maxTokens
        adaptiveCalls.push({ requested: options.maxTokens, actual, lowered })
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '运行期下调后的分段摘要' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '运行期下调后的分段摘要' } }
          yield { type: 'finish', reason: lowered ? { kind: 'max-tokens', maxTokens: actual } : { kind: 'stop' } }
        })()
      },
    }
    const s2 = heavy('session-output-cap-lowered')
    const two = mount(modernHost, 'output-cap-lowered', { meter: makeMeter(), fakeLlm: adaptive, summaryMaxTokens: 32768, thresholdRatio: 0.02 })
    const r2 = await two.engine.compactIfNeeded(agentFor(s2), 'pressure', signal())
    const ev2 = s2.snapshotEvents().find((e) => e.type === 'compaction/summary')
    ok(adaptiveCalls.length >= 2 && adaptiveCalls[0].lowered && adaptiveCalls[0].actual < adaptiveCalls[0].requested,
      `输出上限：首次调用模拟运行期下调 ${adaptiveCalls[0]?.requested}→${adaptiveCalls[0]?.actual}`)
    ok(adaptiveCalls.length >= 2 && adaptiveCalls.slice(1).every((c) => !c.lowered),
      `输出上限：遇 finish.maxTokens 标记后不原地翻倍，改走更小分段（${adaptiveCalls.map((c) => `${c.requested}→${c.actual}`).join(', ')}）`)
    ok(r2 !== null && ev2 && ev2.data.maxTokens === adaptiveCalls.at(-1).actual,
      `输出上限：降级成功后记录最终分段的真实 cap（事件 ${ev2?.data.maxTokens} vs 调用 ${adaptiveCalls.at(-1)?.actual}）`)
  }
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
