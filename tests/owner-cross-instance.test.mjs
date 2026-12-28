/**
 * F1（rc.3）回归：同进程多实例 owner 不得跨实例误释放自动压缩监听。
 *
 * 背景：rc.2 的 index.js 兜底释放 releaseOwnerListeners 除了本实例 ownerState.engine 外，还顺手释放了
 * 模块级 testing.ownerEngine（别的实例）。于是同进程里 A 先挂载占座（active）、B 再挂载（blocked/seat_occupied）
 * 后卸载 B，会把 A 的 4 个监听清掉（A 仍占座/显示 active，但自动压缩静默失效）；两个独立 Cordis root 同理。
 *
 * 修复：releaseOwnerListeners 只释放闭包捕获的本实例 ownerState.engine。
 *
 * 本测试用真实 @deepseek-ai/cordis（Context/plugin/fiber.dispose）覆盖：
 *   A. 同一 root：A 挂载 active 占座 → B 挂载 blocked/seat_occupied → B dispose 后 A 的监听数不变、
 *      A 座位仍在、A 的 engine 未 disposed、agent/pre-step 仍触发 A 的 compactIfNeeded。
 *   B. 两个独立 root：A、B 都 active；A dispose 后 B 的监听仍为原值、B 仍能自动压缩；B dispose 才释放 B 自己。
 *   C. A 自己 dispose（以及重新挂载/restart）仍正确释放本实例监听、座位释放、新实例生效。
 *   D. 极简 fake ctx（各自独立 handlers）：先挂 A、再挂 B，手动触发 A 的 effect cleanup 不得释放 B 的监听；
 *      B cleanup 只释放 B。
 *
 * 全部临时目录 + 本地 fake 宿主；不联网、不碰真实数据目录。
 */
import { apply, testing } from '../index.js'
import { loadHostModules, usesRequestFinish } from '../lib/owner-engine.mjs'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const HOST_ROOT = process.env.DSH_HOST_NODE_MODULES || ''
const host = loadHostModules(HOST_ROOT ? { hostRoot: HOST_ROOT } : {})
if (!host) {
  console.log('  FAIL 无法解析宿主 @deepseek-ai/dsh-compaction（设置 DSH_HOST_NODE_MODULES 指向 DSH 安装 node_modules）')
  process.exit(1)
}
const HOST = HOST_ROOT || dirname(host.pkgJsonPath)

let Cordis = null
try {
  const req = createRequire(join(HOST, 'package.json'))
  Cordis = await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')).href)
} catch { Cordis = null }
if (!Cordis || typeof Cordis.Context !== 'function') {
  console.log('  FAIL 无法加载真实 @deepseek-ai/cordis（需要宿主安装目录）')
  process.exit(1)
}
const { Context } = Cordis

const tmp = mkdtempSync(join(tmpdir(), 'owner-cross-instance-'))
let portSeq = 19550
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HOOKS = ['agent/pre-step', 'agent/status', 'session/event', usesRequestFinish(host) ? 'agent/request-finish' : 'agent/request-error']
const hookCount = (root, name) => (root.events._hooks[name] || []).length
const mkAgent = (sid) => ({
  session: { id: sid, surface: { nodes: [], replaceGenerator: 0, replaceGeneration: 0 }, requestHeader: () => undefined },
  options: { provider: 'fake', model: 'fake-model' },
})

function makeRoot() {
  const root = new Context()
  const tools = new Map()
  root.provide('tools', { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } })
  root.provide('systemPrompt', { context() {}, register() { return () => {} } })
  return root
}

function mountPlugin(root, dir, extra = {}) {
  return root.plugin({
    name: 'memory-tracks',
    apply(ctx) {
      apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: true, ownerHostRoot: HOST, ...extra })
    },
  })
}

async function preStep(root, sid) {
  let nextCalls = 0
  await root.events.waterfall('agent/pre-step', { agent: mkAgent(sid), signal: new AbortController().signal, modelSelection: undefined }, async () => { nextCalls += 1; return { kind: 'allow' } })
  return nextCalls
}

// ================================================================== A. 同一 root：A active，B blocked，B 卸载不得杀 A
{
  const dirA = join(tmp, 'same-root-a'); const dirB = join(tmp, 'same-root-b')
  mkdirSync(dirA, { recursive: true }); mkdirSync(dirB, { recursive: true })
  const root = makeRoot()
  const fa = mountPlugin(root, dirA)
  await fa
  await sleep(30)
  ok(testing.ownerState.status === 'active', `A 挂载后 owner active（实际 ${testing.ownerState.status}/${testing.ownerState.code}）`)
  const engA = testing.ownerEngine
  const before = HOOKS.map((n) => hookCount(root, n))
  ok(before.every((c) => c >= 1), `A 4 个监听已注册（${before.join(',')}）`)

  // spy A 的 compactIfNeeded
  let compactA = 0
  const origA = engA.compactIfNeeded.bind(engA)
  engA.compactIfNeeded = async (...args) => { compactA += 1; return origA(...args) }
  await preStep(root, 's-a1')
  ok(compactA === 1, `A 卸载前 agent/pre-step 触发 A 的压缩（calls=${compactA}）`)

  const fb = mountPlugin(root, dirB)
  await fb
  await sleep(30)
  ok(testing.ownerState.status === 'blocked' && testing.ownerState.code === 'seat_occupied', `A 同 root 第二实例 B 被座位阻挡（${testing.ownerState.status}/${testing.ownerState.code}）`)
  ok(testing.ownerEngine === engA, 'A B 被阻挡时不替换 testing.ownerEngine（仍指 A）')

  await fb.dispose()
  await sleep(30)
  const afterB = HOOKS.map((n) => hookCount(root, n))
  ok(afterB.every((c, i) => c === before[i]), `A B 卸载后 A 的 4 个监听数不变（${afterB.join(',')} vs ${before.join(',')}）`)
  ok(engA._listenersDisposed === false, 'A B 卸载后 A 的 engine 未被标记释放')
  ok(!!root.get('compaction', false), 'A B 卸载后 A 的 compaction 座位仍被占')
  compactA = 0
  const nc = await preStep(root, 's-a2')
  ok(compactA === 1 && nc === 1, `A B 卸载后 A 仍能自动压缩（calls=${compactA}, next=${nc}）`)

  // C（同一 root）：A 自己 dispose 仍正确释放
  await fa.dispose()
  await sleep(30)
  ok(HOOKS.every((n) => hookCount(root, n) === 0), `C A 自己 dispose 后 4 个监听全部移除（${HOOKS.map((n) => hookCount(root, n)).join(',')}）`)
  ok(!root.get('compaction', false), 'C A 自己 dispose 后座位释放')
  ok(engA._listenersDisposed === true, 'C A 的 engine 标记已释放')
  compactA = 0
  await preStep(root, 's-a3')
  ok(compactA === 0, 'C A dispose 后旧 engine 不再被触发')
  let idem = null
  try { await fa.dispose() } catch (e) { idem = e }
  ok(idem === null, 'C 重复 dispose 不抛')

  // C2：同一 root 重新挂载新实例 → 生效
  const fc = mountPlugin(root, join(tmp, 'same-root-c'))
  await fc
  await sleep(30)
  const engC = testing.ownerEngine
  ok(engC && engC !== engA && testing.ownerState.status === 'active' && !!root.get('compaction', false), 'C2 重新挂载后新实例 active 并占座')
  ok(HOOKS.every((n) => hookCount(root, n) >= 1), `C2 新实例监听已注册（${HOOKS.map((n) => hookCount(root, n)).join(',')}）`)
  let compactC = 0
  const origC = engC.compactIfNeeded.bind(engC)
  engC.compactIfNeeded = async (...args) => { compactC += 1; return origC(...args) }
  await preStep(root, 's-c1')
  ok(compactC === 1, `C2 新实例 agent/pre-step 触发新 engine（calls=${compactC}）`)
  await fc.dispose()
  await sleep(20)
}

// ================================================================== B. 两个独立 root：A dispose 不得杀 B
{
  const dirA = join(tmp, 'two-root-a'); const dirB = join(tmp, 'two-root-b')
  mkdirSync(dirA, { recursive: true }); mkdirSync(dirB, { recursive: true })
  const rootA = makeRoot(); const rootB = makeRoot()
  const fa = mountPlugin(rootA, dirA)
  await fa; await sleep(30)
  const engA = testing.ownerEngine
  ok(testing.ownerState.status === 'active' && !!rootA.get('compaction', false), 'B root A active 并占座')
  const fb = mountPlugin(rootB, dirB)
  await fb; await sleep(30)
  const engB = testing.ownerEngine
  ok(testing.ownerState.status === 'active' && !!rootB.get('compaction', false), 'B root B active 并占座')
  ok(engB && engB !== engA, 'B 两个 root 各持有独立 engine')
  const beforeA = HOOKS.map((n) => hookCount(rootA, n))
  const beforeB = HOOKS.map((n) => hookCount(rootB, n))
  ok(beforeA.every((c) => c >= 1) && beforeB.every((c) => c >= 1), `B 两个 root 监听都已注册（A ${beforeA.join(',')} / B ${beforeB.join(',')}）`)

  let compactB = 0
  const origB = engB.compactIfNeeded.bind(engB)
  engB.compactIfNeeded = async (...args) => { compactB += 1; return origB(...args) }

  await fa.dispose()
  await sleep(30)
  ok(HOOKS.every((n) => hookCount(rootA, n) === 0), `B root A dispose 后 A 自己的监听清空（${HOOKS.map((n) => hookCount(rootA, n)).join(',')}）`)
  ok(engA._listenersDisposed === true, 'B root A 的 engine 已释放')
  const afterB = HOOKS.map((n) => hookCount(rootB, n))
  ok(afterB.every((c, i) => c === beforeB[i]), `B root A dispose 后 root B 监听数不变（${afterB.join(',')} vs ${beforeB.join(',')}）`)
  ok(engB._listenersDisposed === false, 'B root B 的 engine 未被释放')
  ok(!!rootB.get('compaction', false), 'B root B 座位仍被占')
  compactB = 0
  const ncB = await preStep(rootB, 's-b1')
  ok(compactB === 1 && ncB === 1, `B root A dispose 后 root B 仍能自动压缩（calls=${compactB}, next=${ncB}）`)

  await fb.dispose()
  await sleep(30)
  ok(HOOKS.every((n) => hookCount(rootB, n) === 0), `B root B dispose 后 B 自己的监听清空（${HOOKS.map((n) => hookCount(rootB, n)).join(',')}）`)
  ok(engB._listenersDisposed === true && !rootB.get('compaction', false), 'B root B dispose 后 engine 释放、座位释放')
}

// ================================================================== D. 极简 fake ctx：A cleanup 不得释放 B（闭包归属）
{
  const makeFakeCtx = () => {
    const handlers = new Map()
    const effects = []
    let compactionSlot
    const ctx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn); return () => { const a = handlers.get(evt); const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
      effect(fn) { const c = fn(); effects.push(c); return () => { try { if (typeof c === 'function') c() } catch {} } },
      tools: { register() { return () => {} } },
      get(name) { return name === 'compaction' ? compactionSlot : undefined },
      reflect: {
        provide(name, val) { if (name === 'compaction') { compactionSlot = val; return () => { compactionSlot = undefined } } return () => {} },
        get(name) { return name === 'compaction' ? compactionSlot : undefined },
      },
      get compaction() { return compactionSlot },
    }
    return { ctx, handlers, effects }
  }
  const mkDir = (n) => { const d = join(tmp, n); mkdirSync(d, { recursive: true }); return d }
  const A = makeFakeCtx(); const B = makeFakeCtx()
  apply(A.ctx, { dir: mkDir('fake-a'), reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: true, ownerHostRoot: HOST })
  const engA = testing.ownerEngine
  ok(engA && A.handlers.get('agent/pre-step')?.length === 1, 'D fake ctx A 安装并注册 pre-step 监听')
  apply(B.ctx, { dir: mkDir('fake-b'), reflectAuto: false, autoRecall: false, inject: false, webPort: portSeq++, owner: true, ownerAuto: true, ownerHostRoot: HOST })
  const engB = testing.ownerEngine
  ok(engB && engB !== engA && B.handlers.get('agent/pre-step')?.length === 1, 'D fake ctx B 安装并注册 pre-step 监听')

  // 触发 A 的 effect cleanup（模拟 A 卸载）；B 不得被连带释放
  for (const c of A.effects) { if (typeof c === 'function') c() }
  ok(A.handlers.get('agent/pre-step')?.length === 0, 'D A cleanup 后 A 的 pre-step 监听移除')
  ok(engA._listenersDisposed === true, 'D A cleanup 后 A engine 已释放')
  ok(engB._listenersDisposed === false, 'D A cleanup 后 B engine 未被释放')
  ok(B.handlers.get('agent/pre-step')?.length === 1, 'D A cleanup 后 B 的 pre-step 监听仍在')
  let calledB = 0
  const origB = engB.compactIfNeeded.bind(engB)
  engB.compactIfNeeded = async (...a) => { calledB += 1; return origB(...a) }
  let nextB = 0
  await B.handlers.get('agent/pre-step')[0]({ agent: mkAgent('s-fb'), signal: new AbortController().signal }, async () => { nextB += 1; return { kind: 'allow' } })
  ok(calledB === 1 && nextB === 1, `D A cleanup 后 B 的监听仍触发 B engine（calls=${calledB}, next=${nextB}）`)

  // B 自己 cleanup → 只释放 B
  for (const c of B.effects) { if (typeof c === 'function') c() }
  ok(B.handlers.get('agent/pre-step')?.length === 0 && engB._listenersDisposed === true, 'D B cleanup 后 B 监听移除且 engine 释放')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
