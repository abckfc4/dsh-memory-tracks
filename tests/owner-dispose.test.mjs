/**
 * L1（rc.2）回归：owner 自动压缩监听在真实 Cordis 生命周期（插件卸载/热重载）下被释放。
 *
 * 背景：rc.1 独立复核指出 installOwnerEngine 把 4 个监听 disposer 存进 engine._listenerDisposers，
 * 但没有任何卸载路径调用它们。注：Cordis 4.2.1 的 ctx.on 随 fiber 自动移除（on 内部走 fiber.effect），
 * 本回归验证的是显式释放 API（disposeAutomaticCompaction 幂等）、释放后 getEngine() no-op 守卫，
 * 以及无 fiber 的极简 ctx 下的真实释放；Cordis 4 不派发 'dispose' 事件。
 *
 * 本测试用宿主真实 @deepseek-ai/cordis 的 Context/plugin/fiber.dispose 跑生命周期：
 *   A. 挂载后：4 个监听注册在 root.events；agent/pre-step 会调用 engine.compactIfNeeded；compaction 座位被占。
 *   B. fiber.dispose() 后：4 个监听全部移除；再次触发事件不再调用旧 engine；compaction 座位释放。
 *   C. 幂等：重复 disposeAutomaticCompaction()/重复 fiber.dispose() 不抛。
 *   D. 部分清理失败：某个 disposer 抛错，其余仍被调用，且不抛到卸载路径。
 *   E. 热重载：同一 Context 重新挂载插件 → 监听数量不翻倍、座位重新占用、可再次压缩。
 *   F. 无 ctx.effect 的极简 fake ctx：installOwnerEngine 仍返回带 disposeAutomaticCompaction 的引擎，
 *      显式调用后监听闭包不再触发（getEngine() 返回 null）。
 *
 * 全部临时目录 + 本地 fake ctx/宿主模块；不联网、不碰真实数据目录。
 */
import { apply, testing } from '../index.js'
import { installOwnerEngine, loadHostModules, usesRequestFinish } from '../lib/owner-engine.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
const REQUEST_EVENT = usesRequestFinish(host) ? 'agent/request-finish' : 'agent/request-error'
if (!host) {
  console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction（设置 DSH_HOST_NODE_MODULES 指向 DSH 安装 node_modules）')
  process.exit(1)
}

// 真实 Cordis：从宿主安装目录解析 @deepseek-ai/cordis
let Cordis = null
try {
  const req = createRequire(join(HOST_ROOT || dirname(host.pkgJsonPath), 'package.json'))
  const entry = req.resolve('@deepseek-ai/cordis')
  Cordis = await import(pathToFileURL(entry).href)
} catch (e) {
  try {
    const req = createRequire(import.meta.url)
    const entry = req.resolve('@deepseek-ai/cordis')
    Cordis = await import(pathToFileURL(entry).href)
  } catch { Cordis = null }
}
if (!Cordis || typeof Cordis.Context !== 'function') {
  console.log('  FAIL 无法加载真实 @deepseek-ai/cordis（需要宿主安装目录）')
  process.exit(1)
}
const { Context } = Cordis

const tmp = mkdtempSync(join(tmpdir(), 'owner-dispose-test-'))
let portSeq = 19450
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HOOKS = ['agent/pre-step', 'agent/status', 'session/event', REQUEST_EVENT]
const hookCount = (root, name) => (root.events._hooks[name] || []).length

function makeRoot() {
  const root = new Context()
  const tools = new Map()
  root.provide('tools', { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } })
  root.provide('systemPrompt', { context() {}, register() { return () => {} } })
  return { root, tools }
}

function mountPlugin(root, dir, extra = {}) {
  const plugin = {
    name: 'memory-tracks',
    apply(ctx) {
      apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: true, ownerHostRoot: HOST_ROOT || dirname(host.pkgJsonPath), ...extra })
    },
  }
  return root.plugin(plugin)
}

const mkAgent = (sid) => ({
  session: { id: sid, surface: { nodes: [], replaceGeneration: 0 }, requestHeader: () => undefined },
  options: { provider: 'fake', model: 'fake-model' },
})

// ================================================================== A/B/C/E 真实 Cordis 生命周期
{
  const dir = join(tmp, 'lifecycle')
  mkdirSync(dir, { recursive: true })
  const { root } = makeRoot()
  const fiber = mountPlugin(root, dir)
  await fiber
  await sleep(30)

  ok(testing.ownerState && testing.ownerState.status === 'active', `A 挂载后 owner active（实际 ${testing.ownerState && testing.ownerState.status}/${testing.ownerState && testing.ownerState.code}）`)
  const before = HOOKS.map((n) => hookCount(root, n))
  ok(before.every((c) => c >= 1), `A 4 个监听已注册在 root.events（${before.join(',')}）`)
  ok(!!root.get('compaction', false), 'A ctx.compaction 座位被 owner 占用')
  const engine = testing.ownerEngine
  ok(engine && typeof engine.disposeAutomaticCompaction === 'function', 'A engine 暴露 disposeAutomaticCompaction')
  ok(engine._listenersDisposed === false && engine._listenerDisposers.length === before.filter((c) => c >= 1).length, `A 监听 disposer 已记录（${engine._listenerDisposers.length} 个）`)

  // 触发 agent/pre-step：监听应调用 engine.compactIfNeeded（用 spy 计数）
  let compactCalls = 0
  const origCompact = engine.compactIfNeeded.bind(engine)
  engine.compactIfNeeded = async (...args) => { compactCalls += 1; return origCompact(...args) }
  const nextCalls = { n: 0 }
  const next = async () => { nextCalls.n += 1; return { kind: 'allow' } }
  await root.events.waterfall('agent/pre-step', { agent: mkAgent('s-before'), signal: new AbortController().signal, modelSelection: undefined }, next)
  ok(compactCalls === 1 && nextCalls.n === 1, `A 卸载前 agent/pre-step 触发 owner 监听（compactCalls=${compactCalls}）`)

  // B. 真实 fiber.dispose()（Cordis 4 插件卸载/热重载走这里；不会派发 'dispose' 事件）
  await fiber.dispose()
  await sleep(30)
  const after = HOOKS.map((n) => hookCount(root, n))
  ok(after.every((c) => c === 0), `B fiber.dispose() 后 4 个监听全部移除（${after.join(',')}）`)
  ok(!root.get('compaction', false), 'B fiber.dispose() 后 compaction 座位释放')
  ok(engine._listenersDisposed === true && engine._listenerDisposers.length === 0, 'B engine 标记已释放且 disposer 列表清空')

  // 卸载后再触发事件：旧 engine 不再被调用，且 next() 仍被调用一次（不破坏事件链）
  compactCalls = 0
  nextCalls.n = 0
  await root.events.waterfall('agent/pre-step', { agent: mkAgent('s-after'), signal: new AbortController().signal, modelSelection: undefined }, next)
  ok(compactCalls === 0 && nextCalls.n === 1, `B 卸载后 agent/pre-step 不再触发旧 engine（compactCalls=${compactCalls}, next=${nextCalls.n}）`)
  // 其它三个事件（bail/同步）也不应再触发旧 engine
  let statusErr = null
  try {
    root.events.emit('agent/status', { agent: mkAgent('s-after'), status: 'idle' })
    root.events.emit('session/event', { id: 's-after' }, { type: 'assistant/message' })
    const failurePayload = REQUEST_EVENT === 'agent/request-finish'
      ? { agent: mkAgent('s-after'), reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } }, signal: new AbortController().signal }
      : { agent: mkAgent('s-after'), failure: { code: 'CONTEXT_WINDOW_EXCEEDED' }, signal: new AbortController().signal }
    await root.events.waterfall(REQUEST_EVENT, failurePayload, async () => undefined)
  } catch (e) { statusErr = e }
  ok(statusErr === null, 'B 卸载后其余事件派发无异常')

  // C. 幂等：重复释放 / 重复 dispose 不抛
  let idemErr = null
  try {
    engine.disposeAutomaticCompaction()
    engine.disposeAutomaticCompaction()
    await fiber.dispose()
  } catch (e) { idemErr = e }
  ok(idemErr === null, 'C 重复 disposeAutomaticCompaction()/fiber.dispose() 不抛错')

  // E. 热重载：同一 Context 重新挂载插件 → 监听不翻倍、座位重新占用、可再次触发
  const fiber2 = mountPlugin(root, join(tmp, 'lifecycle-reload'))
  await fiber2
  await sleep(30)
  const afterReload = HOOKS.map((n) => hookCount(root, n))
  ok(afterReload.every((c, i) => c === before[i]), `E 热重载后监听数量与首次挂载一致（不翻倍：${afterReload.join(',')} vs ${before.join(',')}）`)
  ok(!!root.get('compaction', false) && testing.ownerState.status === 'active', 'E 热重载后 owner 重新 active 并占座')
  const engine2 = testing.ownerEngine
  ok(engine2 !== engine && engine2._listenersDisposed === false, 'E 新 engine 持有新监听')
  let compact2 = 0
  const orig2 = engine2.compactIfNeeded.bind(engine2)
  engine2.compactIfNeeded = async (...args) => { compact2 += 1; return orig2(...args) }
  const nc2 = { n: 0 }
  await root.events.waterfall('agent/pre-step', { agent: mkAgent('s-reload'), signal: new AbortController().signal, modelSelection: undefined }, async () => { nc2.n += 1; return { kind: 'allow' } })
  ok(compact2 === 1 && nc2.n === 1, `E 热重载后 agent/pre-step 只触发新 engine 一次（compact2=${compact2}）`)
  await fiber2.dispose()
  await sleep(20)
  ok(HOOKS.every((n) => hookCount(root, n) === 0), 'E 二次卸载后监听再次清空')
}

// ================================================================== D. 部分清理失败
{
  const dir = join(tmp, 'partial-fail')
  mkdirSync(dir, { recursive: true })
  const { root } = makeRoot()
  const fiber = mountPlugin(root, dir)
  await fiber
  await sleep(30)
  const engine = testing.ownerEngine
  ok(engine && engine._listenerDisposers.length === 4, 'D 4 个监听注册成功')
  // 让 owner 的第 2 个监听 disposer 第一次调用时抛错，其余正常（模拟单个取消失败）
  const origD = engine._listenerDisposers[1]
  engine._listenerDisposers[1] = () => { throw new Error('simulated disposer failure') }
  void origD
  let disposeErr = null
  try { await fiber.dispose() } catch (e) { disposeErr = e }
  ok(disposeErr === null, 'D 单个 disposer 抛错时 fiber.dispose() 不抛到卸载路径')
  // 抛错的那个监听会残留（宿主 disposer 本身失败），但其余 3 个已释放；且 engine 已标记释放 → 残留监听 no-op
  // 真实 Cordis 里 ctx.on 的监听是 fiber effect：即使我们的 disposer 抛错，fiber 卸载也会把 4 个监听全部摘除。
  // （极简 fake ctx 无 fiber 时，由 F 用例验证显式 dispose 后残留监听 no-op。）
  const remaining = HOOKS.map((n) => hookCount(root, n)).reduce((a, b) => a + b, 0)
  ok(remaining === 0, `D 单个 disposer 抛错时其余监听仍释放，Cordis fiber 卸载兜底清空（残留 ${remaining}）`)
  ok(engine._listenersDisposed === true, 'D engine 仍标记为已释放（残留监听 getEngine() 返回 null，不再触发压缩）')
}

// ================================================================== F. 极简 fake ctx（无 ctx.effect）：显式释放后监听闭包不再触发
{
  const dir = join(tmp, 'fake-ctx')
  mkdirSync(dir, { recursive: true })
  const handlers = new Map()
  let compactionSlot
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn); return () => { const a = handlers.get(evt); const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
    tools: { register() { return () => {} } },
    get(name) { return name === 'compaction' ? compactionSlot : undefined },
    reflect: {
      provide(name, val) { if (name === 'compaction') { compactionSlot = val; return () => { compactionSlot = undefined } } return () => {} },
      get(name) { return name === 'compaction' ? compactionSlot : undefined },
    },
    get compaction() { return compactionSlot },
  }
  const engine = installOwnerEngine(ctx, { host, auto: true, hostRoot: HOST_ROOT || dirname(host.pkgJsonPath) })
  ok(engine && typeof engine.disposeAutomaticCompaction === 'function', 'F fake ctx：安装成功并返回引擎')
  ok(handlers.get('agent/pre-step').length === 1, 'F fake ctx：pre-step 监听已注册')
  // 释放后：监听从 handlers 移除；再调用原监听（模拟宿主没给 disposer 的极端情况）也应 no-op
  const savedListener = handlers.get('agent/pre-step')[0]
  engine.disposeAutomaticCompaction()
  ok(handlers.get('agent/pre-step').length === 0, 'F 显式 dispose 后监听被移除')
  let called = false
  const orig = engine.compactIfNeeded.bind(engine)
  engine.compactIfNeeded = async (...a) => { called = true; return orig(...a) }
  let nextCalled = 0
  await savedListener({ agent: mkAgent('s-x'), signal: new AbortController().signal }, async () => { nextCalled += 1; return { kind: 'allow' } })
  ok(called === false && nextCalled === 1, 'F 残留监听调用 getEngine() 返回 null，不再触发旧 engine 且 next() 正常')
  let again = null
  try { engine.disposeAutomaticCompaction() } catch (e) { again = e }
  ok(again === null, 'F 重复 dispose 幂等')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
