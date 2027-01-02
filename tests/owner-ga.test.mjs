/**
 * owner 压缩引擎转正（1.3.0 候选）回归测试：
 *   1. fail-soft：显式启用但缺宿主模块 / 接口不兼容 / 座位被占 / billion-context 在位 / 安装异常
 *      → apply 不抛、不占座、状态 blocked/failed、其它记忆工具照常注册；宿主压缩实现继续在位。
 *   2. 正常挂载：状态 active、testing.ownerState 可读、ctx.compaction 为 owner 引擎。
 *   3. 真实统计：成功压缩 → ok/attempts/节省估算写入 owner-stats.json；失败计入 failed；
 *      连续失败达阈值 → 熔断（自动压缩不再调用 LLM、不烧费用）；成功清零。
 *   4. 监听注册失败 → 抛错但不占座（不再半启用）。
 *   5. 工作台 API：GET /api/wb/compression 真实状态；POST /api/wb/compression/toggle 持久化到
 *      workbench-config.json、重启后保持、core 强制关、无 x-wb-request → 403。
 *   6. 前端静态：工作台含「对话压缩」页签与卡片代码，只用 textContent。
 * 全部临时目录 + 假 ctx + 本地回环端口，不联网、不碰真实数据目录。
 */
import { apply, testing } from '../index.js'
import { installOwnerEngine, loadHostModules, probeOwnerAvailability, probeHostCapabilities, usesRequestFinish } from '../lib/owner-engine.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
const REQUEST_EVENT = usesRequestFinish(host) ? 'agent/request-finish' : 'agent/request-error'
if (!host) {
  console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction（设置 DSH_HOST_NODE_MODULES 指向 DSH 安装 node_modules）')
  process.exit(1)
}
const { CompactionEngine, ManualCompactionError } = host.compaction
const llm = host.llm
const { SessionId } = host.session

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

const tmp = mkdtempSync(join(tmpdir(), 'owner-ga-test-'))
let portSeq = 19350
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
const freePort = async () => {
  for (let attempt = 0; attempt < 30; attempt++) {
    const s = createServer()
    await new Promise((res) => s.listen(0, '127.0.0.1', res))
    const port = s.address().port
    await new Promise((res) => s.close(res))
    if (!BAD_PORTS.has(port)) return port
  }
  throw new Error('no free port')
}

function makeCtx() {
  const tools = new Map()
  const handlers = new Map()
  let compactionSlot
  const provided = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn); return () => {} },
    effect() {},
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    get(name) { if (name === 'compaction') return compactionSlot; return undefined },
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
const mkToolResult = (callId, text) => llm.createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false })

function buildSession({ id = 'session-ga-1', turns = 5, toolPair = true } = {}) {
  const s = makeSession(id)
  s.append('turn/start', { turn: 0 })
  s.append('system/message', { turn: 0, step: 0, message: llm.createSystemMessage('you are a helpful assistant') }, { surfaceOp: 'append' })
  s.append('user/message', mkUser('FIRST USER: 记住这个开场白，不要被压缩'), { surfaceOp: 'append' })
  s.append('assistant/message', { turn: 0, step: 0, message: mkAssistant('好的，记住了'), stream: [] }, { surfaceOp: 'append' })
  for (let i = 0; i < turns; i += 1) {
    s.append('user/message', mkUser(`用户第 ${i + 1} 轮：请处理任务 ${i + 1}，${'细节'.repeat(40)}`), { surfaceOp: 'append' })
    if (toolPair && i % 2 === 0) {
      const callId = `call-${i + 1}`
      s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`我来调用工具 ${callId}`, [{ id: callId, name: 'read', args: { path: `file-${i}.txt` } }]), stream: [] }, { surfaceOp: 'append' })
      s.append('tool/result', { turn: 0, step: i + 1, message: mkToolResult(callId, `工具结果 ${callId}：${'内容'.repeat(80)}`) }, { surfaceOp: 'append' })
    }
    s.append('assistant/message', { turn: 0, step: i + 1, message: mkAssistant(`完成第 ${i + 1} 轮：${'回复'.repeat(60)}`), stream: [] }, { surfaceOp: 'append' })
  }
  return s
}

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

function makeFakeLlm(text, { throwErr = null } = {}) {
  const calls = []
  return {
    calls,
    async resolveModelInfo() { return { context: { contextWindow: 100000 }, defaultMaxTokens: 4096 } },
    stream(options) {
      calls.push(options)
      if (throwErr) return (async function* () { throw throwErr })()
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

function withServices(ctx, services) {
  const baseGet = ctx.get
  ctx.get = (name) => (name in services ? services[name] : baseGet.call(ctx, name))
  return ctx
}

const readStats = (dir) => JSON.parse(readFileSync(join(dir, 'owner-stats.json'), 'utf8'))

// ================================================================== 1. fail-soft
{
  // 1a. 显式启用但宿主模块解析不到 → 不抛、不占座、其它工具照常注册
  const dir = join(tmp, 'fs-missing-host')
  const { ctx, tools, provided } = makeCtx()
  // 临时去掉 env（env 优先于 hostRoot hint），模拟“宿主包不可解析”的机器
  const prevEnv = process.env.DSH_HOST_NODE_MODULES
  delete process.env.DSH_HOST_NODE_MODULES
  let threw = null
  try {
    apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: join(tmp, 'no-such-host-root') })
  } catch (e) { threw = e } finally {
    if (prevEnv !== undefined) process.env.DSH_HOST_NODE_MODULES = prevEnv
  }
  ok(threw === null, `1a fail-soft：缺宿主模块时 apply 不抛（${threw && threw.message}）`)
  ok(ctx.compaction === undefined && provided.length === 0, '1a fail-soft：不占 ctx.compaction 座位')
  ok(tools.has('mem_note') && tools.has('mem_recall') && tools.has('mem_status'), '1a fail-soft：其它记忆工具照常注册')
  ok(testing.ownerState && testing.ownerState.status === 'blocked' && testing.ownerState.code === 'host_missing', `1a fail-soft：状态 blocked/host_missing（实际 ${testing.ownerState && testing.ownerState.status}/${testing.ownerState && testing.ownerState.code}）`)
  ok(typeof testing.ownerState.reason === 'string' && testing.ownerState.reason.includes('dsh-compaction'), '1a fail-soft：原因说明缺哪个宿主模块')
}

// 1b. 座位被占（如宿主 compaction-basic 在位）→ 不抢、blocked/seat_occupied，原实现仍在位
{
  const dir = join(tmp, 'fs-seat')
  const { ctx, tools } = makeCtx()
  const existing = { constructor: { name: 'BasicCompactionEngine' } }
  ctx.reflect.provide('compaction', existing)
  let threw = null
  try { apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT }) } catch (e) { threw = e }
  ok(threw === null, '1b fail-soft：座位被占时 apply 不抛')
  ok(ctx.compaction === existing, '1b fail-soft：不抢已有座位（仍是原实现）')
  ok(testing.ownerState.status === 'blocked' && testing.ownerState.code === 'seat_occupied', `1b fail-soft：状态 blocked/seat_occupied（实际 ${testing.ownerState.status}/${testing.ownerState.code}）`)
  ok(/BasicCompactionEngine/.test(testing.ownerState.reason), '1b fail-soft：原因里指出座位占用者')
  ok(tools.size > 30, `1b fail-soft：其它工具照常注册（${tools.size} 个）`)
}

// 1c. billion-context active / gate → blocked
{
  const dir = join(tmp, 'fs-bili')
  const { ctx } = makeCtx()
  const prev = globalThis.__BILI_DSH_COMPACTION_VERDICT__
  globalThis.__BILI_DSH_COMPACTION_VERDICT__ = 'active'
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  globalThis.__BILI_DSH_COMPACTION_VERDICT__ = prev
  ok(testing.ownerState.status === 'blocked' && testing.ownerState.code === 'bili_active', '1c fail-soft：billion-context active → blocked/bili_active')
  ok(ctx.compaction === undefined, '1c fail-soft：不占座')

  const { ctx: ctx2 } = makeCtx()
  const baseGet = ctx2.get
  ctx2.get = (name, strict) => (name === 'biliBasicCompactionPolicy' ? { owner: 'billion-context' } : baseGet.call(ctx2, name, strict))
  apply(ctx2, { dir: join(tmp, 'fs-bili2'), reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  ok(testing.ownerState.status === 'blocked' && testing.ownerState.code === 'bili_gate', '1c fail-soft：bili gate 在位 → blocked/bili_gate')
}

// 1d. 宿主接口不兼容（缺导出）→ probeOwnerAvailability blocked/host_incompatible；probeHostCapabilities 列出缺失项
{
  const fakeHost = { compaction: { CompactionEngine: function () {}, ManualCompactionError: function () {} }, llm: {}, hostVersion: '9.9.9' }
  const caps = probeHostCapabilities(fakeHost)
  ok(caps.compatible === false && caps.missing.includes('llm.createUserMessage') && caps.hostVersion === '9.9.9', '1d 能力探测：列出缺失导出与宿主版本')
  const { ctx } = makeCtx()
  const p = probeOwnerAvailability(ctx, { host: fakeHost })
  ok(p.ok === false && p.code === 'host_incompatible' && /9\.9\.9/.test(p.reason) && p.capabilities.missing.length > 0, '1d 可用性探测：接口不兼容 → host_incompatible')
  const pOk = probeOwnerAvailability(makeCtx().ctx, { host: host })
  ok(pOk.ok === true && pOk.code === 'ok' && pOk.hostVersion === host.hostVersion, `1d 可用性探测：当前宿主 ${host.hostVersion} 接口兼容`)
}

// 1e. 安装期异常（reflect.provide 抛错）→ failed/fail-soft，不拖垮 apply
{
  const dir = join(tmp, 'fs-install-throw')
  const { ctx, tools } = makeCtx()
  ctx.reflect.provide = (name) => {
    if (name === 'compaction') throw new Error('simulated provide failure')
    return () => {}
  }
  let threw = null
  try { apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT }) } catch (e) { threw = e }
  ok(threw === null, '1e fail-soft：安装期异常时 apply 不抛')
  ok(testing.ownerState.status === 'failed' && testing.ownerState.code === 'install_failed', `1e fail-soft：状态 failed/install_failed（实际 ${testing.ownerState.status}/${testing.ownerState.code}）`)
  ok(tools.has('mem_note'), '1e fail-soft：其它工具照常注册')
}

// 1f. 监听注册失败 → installOwnerEngine 抛错，且不占座（不再半启用）
{
  const { ctx, handlers } = makeCtx()
  const origOn = ctx.on
  ctx.on = (evt, fn) => { if (evt === REQUEST_EVENT) throw new Error('listener boom'); return origOn(evt, fn) }
  let err = null
  try { installOwnerEngine(ctx, { host, auto: true }) } catch (e) { err = e }
  ok(err && /监听注册不完整/.test(err.message), '1f 监听注册失败 → 抛错拒绝半启用')
  ok(ctx.compaction === undefined, '1f 监听注册失败 → 未占 ctx.compaction 座位（先接线后占座）')
}

// ================================================================== 2. 正常挂载 + 状态
{
  const dir = join(tmp, 'active')
  const { ctx, tools, provided } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(null), llm: makeFakeLlm('summary') })
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  ok(ctx.compaction instanceof CompactionEngine && testing.ownerEngine === ctx.compaction, '2 正常挂载：ctx.compaction 是 owner 引擎')
  ok(provided.includes('compaction'), '2 正常挂载：reflect.provide("compaction") 被调用')
  ok(testing.ownerState.status === 'active' && testing.ownerState.mounted === true && testing.ownerState.code === 'active', '2 状态 active')
  ok(testing.ownerState.host.version === host.hostVersion && testing.ownerState.host.compatible === true, `2 状态带宿主版本与兼容性（${testing.ownerState.host.version}）`)
  ok(testing.ownerState.backend === 'memory-tracks-owner', '2 状态标明当前压缩后端为 memory-tracks owner')
  ok(tools.has('mem_note') && tools.size > 30, '2 其它工具照常注册')
}

// ================================================================== 3. 统计 + 熔断
// OpenCode 独立审阅抓到的 P1：真实入口 apply → probe → install 必须把“未显式配置 retention”传到底。
if (usesRequestFinish(host)) {
  const dir = join(tmp, 'low-threshold-default-retention')
  const { ctx, tools } = makeCtx()
  withServices(ctx, { tokenMeter: makeMeter(null), llm: makeFakeLlm('summary') })
  let threw = null
  try {
    apply(ctx, {
      dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++,
      owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT, ownerThresholdRatio: 0.1,
    })
  } catch (e) { threw = e }
  ok(threw === null && testing.ownerState.status === 'active' && ctx.compaction === testing.ownerEngine,
    `P1 低阈值入口：0.4+ ownerThresholdRatio=0.1 且省略 ownerRetainRatio 时正常 active（${testing.ownerState.status}/${testing.ownerState.code} ${testing.ownerState.reason || ''}）`)
  ok(testing.ownerEngine && testing.ownerEngine.ownerConfig.retainExplicit === false && testing.ownerEngine.ownerConfig.retainRatio === 0.16,
    'P1 低阈值入口：入口如实传下 retainExplicit=false（旧默认值仅留作 0.3 兼容，不再误拒 0.4+）')
  ok(testing.ownerEngine && testing.ownerEngine.ownerConfig.keepTurns === 6,
    'P1 留页：插件默认保留最近 6 条真人发言（直接引擎调用保持旧默认 0）')
  ok(tools.has('mem_note') && tools.size > 30, 'P1 低阈值入口：其它记忆工具照常注册')
}

{
  const dir = join(tmp, 'stats')
  const s = buildSession({ id: 'session-ga-stats', turns: 5, toolPair: true })
  // apply 会把 ownerThresholdRatio 夹到 >= 0.05（窗口 100000 → 阈值 5000）；perNode=2000 让总量 38000 稳定越过阈值
  const meter = makeMeter(s, { perNode: 2000 })
  const { ctx } = makeCtx()
  const fakeLlm = makeFakeLlm('GA 摘要内容：压缩成功')
  withServices(ctx, { tokenMeter: meter, llm: fakeLlm })
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT, ownerThresholdRatio: 0.01, ownerRetainRatio: 0, ownerKeepTurns: 0 })
  const engine = testing.ownerEngine
  ok(engine && existsSync(join(dir, 'owner-stats.json')), '3 启动时初始化 owner-stats.json')
  const st0 = readStats(dir)
  ok(st0.attempts === 0 && st0.ok === 0 && st0.failed === 0, '3 初始统计全 0（不造假）')
  const r = await engine.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
  ok(r !== null, '3 成功压缩一次')
  const st1 = readStats(dir)
  ok(st1.attempts === 1 && st1.ok === 1 && st1.failed === 0, `3 成功后落盘 attempts=1/ok=1（实际 ${st1.attempts}/${st1.ok}/${st1.failed}）`)
  ok(st1.lastShadowedTokens > 0 && typeof st1.lastSavedTokens === 'number' && st1.lastSavedTokens >= 0, `3 记录真实被替换 token 与节省估算（${st1.lastShadowedTokens} → ${st1.lastFramedTokens}，省 ${st1.lastSavedTokens}）`)
  ok(st1.lastTrigger === 'pressure' && st1.lastOkAt > 0, '3 记录触发来源与时间')
  ok(!/GA 摘要内容/.test(JSON.stringify(st1)), '3 统计文件不包含摘要原文')

  // 连续失败 → 熔断：自动压缩不再调用 LLM
  const dir2 = join(tmp, 'breaker')
  const s2 = buildSession({ id: 'session-ga-breaker', turns: 5, toolPair: true })
  const meter2 = makeMeter(s2, { perNode: 2000 })
  const { ctx: ctx2, handlers: handlers2 } = makeCtx()
  const badLlm = makeFakeLlm('x', { throwErr: new Error('mock provider 500') })
  withServices(ctx2, { tokenMeter: meter2, llm: badLlm })
  apply(ctx2, { dir: dir2, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: true, ownerHostRoot: HOST_ROOT, ownerThresholdRatio: 0.01, ownerRetainRatio: 0, ownerKeepTurns: 0 })
  const eng2 = testing.ownerEngine
  ok(eng2 && handlers2.has('agent/pre-step'), '3b auto:true 注册了自动压缩监听')
  for (let i = 0; i < 3; i += 1) {
    await eng2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  }
  const stB = readStats(dir2)
  ok(stB.failed === 3 && stB.consecutiveFailures === 3 && stB.circuitOpenUntil > Date.now(), `3b 连续 3 次失败 → 熔断打开（failed=${stB.failed}, until=${stB.circuitOpenUntil > Date.now()}）`)
  ok(eng2.getStatus().circuitOpen === true, '3b getStatus 报告 circuitOpen')
  ok(s2.surface.replaceGeneration === 0, '3b 失败期间 surface 未被修改（不写半截）')
  const callsBefore = badLlm.calls.length
  const rOpen = await eng2.compactIfNeeded(makeAgent(s2), 'pressure', new AbortController().signal)
  ok(rOpen === null && badLlm.calls.length === callsBefore, '3b 熔断期间自动压缩直接返回 null，不再调用 LLM（不烧费用）')
  // 手动 compactNow 仍可尝试（显式用户动作）
  s2.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
  let manualErr = null
  try { await eng2.compactNow(makeAgent(s2), new AbortController().signal) } catch (e) { manualErr = e }
  ok(manualErr instanceof ManualCompactionError && badLlm.calls.length > callsBefore, '3b 熔断期间手动 /compact 仍可尝试（由用户显式发起）')

  // 成功清零
  const dir3 = join(tmp, 'reset')
  const s3 = buildSession({ id: 'session-ga-reset', turns: 5, toolPair: true })
  const { ctx: ctx3 } = makeCtx()
  const flip = { fail: true }
  const llm3 = makeFakeLlm('OK')
  const origStream = llm3.stream.bind(llm3)
  llm3.stream = (o) => { if (flip.fail) return (async function* () { throw new Error('temporary fail') })(); return origStream(o) }
  withServices(ctx3, { tokenMeter: makeMeter(s3, { perNode: 2000 }), llm: llm3 })
  apply(ctx3, { dir: dir3, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT, ownerThresholdRatio: 0.3, ownerRetainRatio: 0, ownerKeepTurns: 0, ownerCompactionRetries: 0 })
  const eng3 = testing.ownerEngine
  await eng3.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(readStats(dir3).consecutiveFailures === 1, '3c 失败计数 +1')
  flip.fail = false
  const r3 = await eng3.compactIfNeeded(makeAgent(s3), 'pressure', new AbortController().signal)
  ok(r3 !== null, '3c 下一次成功压缩')
  const st3 = readStats(dir3)
  ok(st3.consecutiveFailures === 0 && st3.circuitOpenUntil === 0 && st3.ok === 1 && st3.failed === 1, '3c 成功后连续失败清零、熔断关闭、ok/failed 如实累计')
}

// ================================================================== 3d. 空摘要 / 纯空白摘要（C 段补口：明确结果，不写半截、如实计失败）
{
  for (const [label, blankText] of [['空字符串', ''], ['纯空白', '   \n  ']]) {
    const dir = join(tmp, `blank-${label === '空字符串' ? 'e' : 'w'}`)
    const s = buildSession({ id: `session-ga-blank-${label === '空字符串' ? 'e' : 'w'}`, turns: 5, toolPair: true })
    const { ctx } = makeCtx()
    const blankLlm = makeFakeLlm(blankText)
    withServices(ctx, { tokenMeter: makeMeter(s, { perNode: 2000 }), llm: blankLlm })
    apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT, ownerThresholdRatio: 0.01, ownerRetainRatio: 0, ownerKeepTurns: 0 })
    const eng = testing.ownerEngine
    const beforeNodes = JSON.stringify(s.surface.nodes)
    const r = await eng.compactIfNeeded(makeAgent(s), 'pressure', new AbortController().signal)
    const st = readStats(dir)
    ok(r === null, `3d ${label}摘要：compactIfNeeded 返回 null（明确结果）`)
    ok(JSON.stringify(s.surface.nodes) === beforeNodes && s.surface.replaceGeneration === 0, `3d ${label}摘要：失败不写半截 surface`)
    ok(st.failed === 1 && st.ok === 0 && st.consecutiveFailures === 1, `3d ${label}摘要：如实计入失败统计（failed=${st.failed}, ok=${st.ok}）`)
    const evs = s.snapshotEvents().filter((e) => e.type.startsWith('compaction/'))
    const end = evs.find((e) => e.type === 'compaction/end')
    ok(end && /no text summary content/.test(String(end.data.error || '')), `3d ${label}摘要：end.error 明确说明摘要无文本`)
    ok(!evs.some((e) => e.type === 'compaction/summary'), `3d ${label}摘要：不写 compaction/summary`)
  }
}

// ================================================================== 5. 工作台 API
{
  const dir = join(tmp, 'wb')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  const base = `http://127.0.0.1:${port}`
  let up = false
  for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ } await sleep(30) }
  ok(up, '5 工作台本地服务启动')
  const g = await (await fetch(base + '/api/wb/compression')).json()
  ok(g.ok === true && g.mounted === true && g.status === 'active', `5 GET /api/wb/compression 返回真实状态（${g.status}）`)
  ok(g.backend && g.backend.id === 'memory-tracks-owner', '5 状态标明后端 memory-tracks-owner')
  ok(g.backend && g.backend.name === '留页' && g.backend.label === '留页压缩引擎' && g.engine.keepTurns === 6, '5 留页专属展示名与默认保留策略随状态返回')
  ok(g.host && g.host.version === host.hostVersion && g.host.compatible === true, '5 状态含宿主版本与兼容性')
  ok(g.route && typeof g.route.summary === 'string' && /模型/.test(g.route.summary), '5 状态含模型路由说明')
  ok(typeof g.privacy === 'string' && /费用/.test(g.privacy) && /raw\//.test(g.privacy), '5 状态含费用与隐私说明')
  ok(g.stats && g.stats.attempts === 0, '5 统计来自真实文件（初始 0）')
  ok(!/apiKey|sk-/i.test(JSON.stringify(g)), '5 状态不含任何密钥')
  ok(g.reloadRequired === false, '5 当前生效与保存一致：reloadRequired=false')

  // POST 无 x-wb-request → 403
  const noHdr = await fetch(base + '/api/wb/compression/toggle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) })
  ok(noHdr.status === 403, '5 POST 缺 x-wb-request → 403')
  // POST 停用 → 持久化 + reloadRequired
  const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body) })).json()
  const off = await post('/api/wb/compression/toggle', { enabled: false })
  ok(off.ok === true && off.saved === true && off.reloadRequired === true, '5 POST 停用：保存成功并明确需重启生效')
  const cfgFile = JSON.parse(readFileSync(join(dir, 'workbench-config.json'), 'utf8'))
  ok(cfgFile.compression && cfgFile.compression.owner === false, '5 开关持久化到 workbench-config.json（compression.owner=false）')
  ok(cfgFile.version === 2 && cfgFile.overrides && typeof cfgFile.overrides === 'object', '5 保持 v2 结构，overrides 不丢')
  const g2 = await (await fetch(base + '/api/wb/compression')).json()
  ok(g2.reloadRequired === true && g2.enabled === true && g2.configured.effectiveOwner === false, '5 保存后：当前仍生效（enabled=true），已保存为停用（reloadRequired=true）')
  // 坏请求
  const bad = await post('/api/wb/compression/toggle', { enabled: 'yes' })
  ok(bad.ok === false && bad.code === 'bad_request', '5 非法 enabled → 明确报错')
}

// 5b. 重启后保持：workbench-config.json 的 compression.owner=false 覆盖 YAML owner:true
{
  const dir = join(tmp, 'wb')
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  ok(env.ctx.compaction === undefined && testing.ownerState.status === 'off' && testing.ownerState.enabledSource === 'workbench', `5b 重启后工作台停用生效（status=${testing.ownerState.status}, source=${testing.ownerState.enabledSource}）`)
  ok(env.tools.has('mem_note'), '5b 停用后其它工具照常')
}

// 5y. rc.5 默认策略最小兼容矩阵（真实 apply 真跑）：
//   YAML 未写 owner（full 默认开，source=default，真挂载 active）
//   YAML 显式 owner:true（source=config，active）
//   YAML 显式 owner:false（不启用，off）
//   工作台 compression.owner=false 覆盖「默认开」（off，source=workbench）
//   工作台 compression.owner=true 覆盖「YAML 显式 false」（active，source=workbench）
//   core + 未写 owner（core-locked，off）
//   座位被占时的默认开 → blocked/seat_occupied（安全让位，不抢）
{
  const mk = (name) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }
  // (1) YAML 未写 owner：默认开 + 真挂载
  {
    const dir = mk('mx-default')
    const port = await freePort()
    const env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === true && testing.ownerState.enabledSource === 'default', `矩阵1 默认开：enabled=true source=default（实际 ${testing.ownerState.enabled}/${testing.ownerState.enabledSource}）`)
    ok(env.ctx.compaction instanceof CompactionEngine && testing.ownerState.status === 'active', `矩阵1 默认开：真挂载 active（实际 ${testing.ownerState.status}）`)
  }
  // (2) YAML 显式 owner:true
  {
    const dir = mk('mx-true')
    const port = await freePort()
    const env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === true && testing.ownerState.enabledSource === 'config', `矩阵2 显式 true：source=config（实际 ${testing.ownerState.enabledSource}）`)
    ok(testing.ownerState.status === 'active' && env.ctx.compaction instanceof CompactionEngine, `矩阵2 显式 true：active（实际 ${testing.ownerState.status}）`)
  }
  // (3) YAML 显式 owner:false：被尊重，不偷偷重开
  {
    const dir = mk('mx-false')
    const port = await freePort()
    const env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: false, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === false && testing.ownerState.status === 'off' && env.ctx.compaction === undefined, `矩阵3 显式 false：off 不挂载（实际 ${testing.ownerState.status}）`)
    ok(testing.ownerState.enabledSource === 'config', `矩阵3 显式 false：source=config（实际 ${testing.ownerState.enabledSource}）`)
  }
  // (4) 工作台停用覆盖「默认开」：写入 workbench-config.json 后重启（重新 apply）
  {
    const dir = mk('mx-wb-off')
    const port = await freePort()
    let env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    const base = `http://127.0.0.1:${port}`
    for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(30) }
    const off = await (await fetch(base + '/api/wb/compression/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: false }) })).json()
    ok(off.ok === true, '矩阵4 工作台停用保存成功')
    // 模拟重启：新 ctx + 同一数据目录（workbench-config.json 已写 compression.owner=false）
    const port2 = await freePort()
    env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port2, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === false && testing.ownerState.status === 'off' && testing.ownerState.enabledSource === 'workbench', `矩阵4 工作台停用覆盖默认开：off/source=workbench（实际 ${testing.ownerState.status}/${testing.ownerState.enabledSource}）`)
    ok(env.ctx.compaction === undefined, '矩阵4 工作台停用后重启：不挂载')
  }
  // (5) 工作台启用覆盖「YAML 显式 false」：显式开优先于显式关（用户最后一次工作台操作为准）
  {
    const dir = mk('mx-wb-on')
    const port = await freePort()
    let env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: false, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    const base = `http://127.0.0.1:${port}`
    for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(30) }
    const on = await (await fetch(base + '/api/wb/compression/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: true }) })).json()
    ok(on.ok === true, '矩阵5 工作台启用保存成功')
    const port2 = await freePort()
    env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port2, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === true && testing.ownerState.enabledSource === 'workbench' && testing.ownerState.status === 'active', `矩阵5 工作台启用覆盖 YAML false：active/source=workbench（实际 ${testing.ownerState.status}/${testing.ownerState.enabledSource}）`)
    ok(env.ctx.compaction instanceof CompactionEngine, '矩阵5 工作台启用后重启：真挂载')
  }
  // (6) core + 未写 owner：core 强制关
  {
    const dir = mk('mx-core')
    const port = await freePort()
    const env = makeCtx()
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, edition: 'core', ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === false && testing.ownerState.enabledSource === 'core-locked' && env.ctx.compaction === undefined, `矩阵6 core 默认：core-locked off（实际 ${testing.ownerState.enabledSource}/${testing.ownerState.status}）`)
  }
  // (7) 座位被占时的默认开 → 安全让位 blocked/seat_occupied，不抢已有实现
  {
    const dir = mk('mx-seat')
    const port = await freePort()
    const env = makeCtx()
    const existing = { constructor: { name: 'BasicCompactionEngine' } }
    env.ctx.reflect.provide('compaction', existing)
    apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, ownerAuto: false, ownerHostRoot: HOST_ROOT })
    ok(testing.ownerState.enabled === true && testing.ownerState.status === 'blocked' && testing.ownerState.code === 'seat_occupied', `矩阵7 座位被占：blocked/seat_occupied（实际 ${testing.ownerState.status}/${testing.ownerState.code}）`)
    ok(env.ctx.compaction === existing, '矩阵7 座位被占：原实现仍在位（没抢）')
    ok(env.tools.has('mem_note') && env.tools.size >= 35, '矩阵7 让位后其它记忆工具照常注册')
  }
}

// 5c. core 强制关：POST toggle 拒绝
{
  const dir = join(tmp, 'wb-core')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, edition: 'core', owner: true, ownerAuto: false, ownerHostRoot: HOST_ROOT })
  const base = `http://127.0.0.1:${port}`
  let up = false
  for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ } await sleep(30) }
  ok(up, '5c core 工作台启动')
  const g = await (await fetch(base + '/api/wb/compression')).json()
  ok(g.coreLocked === true && g.enabled === false && g.status === 'off' && g.code === 'core_locked', '5c core：状态 core_locked，不挂载')
  ok(env.ctx.compaction === undefined, '5c core：不占 ctx.compaction')
  const r = await (await fetch(base + '/api/wb/compression/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: true }) })).json()
  ok(r.ok === false && r.code === 'core_locked', '5c core：POST 启用被拒绝（core_locked）')
}

// ================================================================== 6. 前端静态
{
  const uiJs = readFileSync(join(import.meta.dirname, '..', 'ui', 'workbench.js'), 'utf8')
  ok(uiJs.includes("{ id: 'compression', label: '对话压缩' }"), '6 前端：自动整理页有「对话压缩」页签')
  ok(uiJs.includes('function compressionCard(') && uiJs.includes("apiPost('compression/toggle'"), '6 前端：卡片与启停调用存在')
  ok(uiJs.includes("apiGet('compression')"), '6 前端：读取 compression 状态接口')
  const cardSrc = uiJs.slice(uiJs.indexOf('function compressionCard('), uiJs.indexOf('// ── 模型归纳设置卡片'))
  ok(cardSrc.length > 500 && !/innerHTML|insertAdjacentHTML|document\.write/.test(cardSrc), '6 前端：压缩卡片只用 createElement/textContent，不拼 HTML')
  ok(cardSrc.includes('compressionPrivacy') && cardSrc.includes('compressionStats'), '6 前端：含费用隐私说明与真实统计区')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
