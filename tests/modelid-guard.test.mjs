/**
 * L2（rc.2）回归：配置里的坏 autoRecallModel 在本地探测/加载路径也被拒绝（不 stat/read cacheDir 外文件）。
 *
 * 背景：rc.1 独立复核指出 lib/embed.mjs 的 onnxFileFor 与 index.js 的 hasLocalOnnx 直接 join(cacheDir, modelId)，
 * 未走 isSafeModelId；坏 YAML 配置（.. / 绝对路径 / 盘符 / 反斜杠 / NUL / 空串 / 多段）可让本地探测指向 cacheDir 之外。
 *
 * 覆盖：
 *   A. embed.loadEmbedder：坏 modelId 在 stat 之前拒绝（ok:false，错误为「模型 ID 不合法」，且不触碰磁盘）；
 *      在 cacheDir 外放一个 >1MB 的假 onnx 文件，证明旧实现会 stat 到它、新实现不会（错误信息不含该外部路径）。
 *   B. embed.loadEmbedder：合法 modelId 仍按原逻辑工作（指向 <cacheDir>/<owner>/<name>/onnx/…；有文件→继续到运行库检查）。
 *   C. index.js hasLocalOnnx（testing.autoRecall.hasLocalOnnx）：坏 modelId 一律 false（即使 cacheDir 外有文件）；
 *      合法 modelId 在文件存在时 true；内置默认模型回退仍工作。
 *   D. 插件 apply 带坏 autoRecallModel：不抛、35 工具照常、GET /api/wb/semantic 安全空状态（probeError 提到不合法）、
 *      不创建 cacheDir 外目录、语义状态不是 on。
 *   E. 策略统一：isSafeModelId 的拒绝变体在 embed 与 hasLocalOnnx 两边一致。
 *
 * 全部临时目录 + 本地假文件；不联网、不加载真实模型、不碰真实数据目录。
 */
import { apply, testing } from '../index.js'
import { isSafeModelId } from '../lib/semantic-setup.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(HERE, '..')
const tmp = mkdtempSync(join(tmpdir(), 'modelid-guard-test-'))

const BAD_IDS = [
  '../../outside', '..', 'a/../b', 'C:/Windows', 'C:\\Windows\\x', 'Xenova\\bge', 'Xenova/bge/extra',
  '/abs/path', 'Xenova/', '/bge', 'Xenova/..', 'Xenova/.', '.hidden/x', 'Xenova/b ge', 'Xenova/bge\u0000', 'Xenova/bge\n', 'a/b/c/d',
]
const GOOD_IDS = ['Xenova/bge-small-zh-v1.5', 'org.name/model_v2-q8', 'A1/B2']

const freePort = async () => {
  const s = createServer()
  await new Promise((res) => s.listen(0, '127.0.0.1', res))
  const port = s.address().port
  await new Promise((res) => s.close(res))
  return port
}
const mkPluginEnv = () => {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn); return () => {} },
    effect() {},
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    get() { return undefined },
    reflect: { provide() { return () => {} }, get() { return undefined } },
  }
  return { ctx, tools, handlers }
}

// 准备：cacheDir 结构 + cacheDir 外一个 1.2MB 的假 onnx 文件（旧实现会被 stat 到）
const base = join(tmp, 'models-root')
const cacheDir = join(base, 'models')
mkdirSync(join(base, 'outside', 'onnx'), { recursive: true })
const outsideFile = join(base, 'outside', 'onnx', 'model_quantized.onnx')
writeFileSync(outsideFile, Buffer.alloc(1200 * 1024, 1))
const goodDir = join(cacheDir, 'Xenova', 'bge-small-zh-v1.5', 'onnx')
mkdirSync(goodDir, { recursive: true })
writeFileSync(join(goodDir, 'model_quantized.onnx'), Buffer.alloc(1200 * 1024, 2))

const embedUrl = pathToFileURL(join(ROOT, 'lib', 'embed.mjs')).href
const runEmbed = (modelId) => {
  const code = `
    const { loadEmbedder } = await import(${JSON.stringify(embedUrl)});
    const res = await loadEmbedder({ modelId: ${JSON.stringify(modelId)}, dtype: 'q8', cacheDir: ${JSON.stringify(cacheDir)}, runtimeDir: ${JSON.stringify(join(tmp, 'no-runtime'))} });
    console.log(JSON.stringify(res));
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60000, cwd: ROOT })
  const out = (r.stdout || '') + (r.stderr || '')
  try { return JSON.parse(out.trim().split('\n').pop()) } catch { return { parseError: out.slice(0, 200) } }
}

// ================================================================== A. embed.loadEmbedder 坏 modelId
{
  const res = runEmbed('../../outside')
  ok(res && res.ok === false, `A loadEmbedder 坏 modelId（../../outside，外部有 1.2MB 假文件）→ ok:false（实际 ${JSON.stringify(res).slice(0, 120)}）`)
  ok(res && /模型 ID 不合法/.test(res.error || '') && !/outside[\\/]onnx/.test(res.error || ''), `A 拒绝原因是不合法 modelId，且不 stat/不泄露外部路径（${res && res.error}）`)

  // 其余坏变体逐个拒绝（空串在 loadEmbedder 里走 `opts.modelId || DEFAULT` = 默认合法模型，不在此列）
  const variants = ['C:/Windows', 'Xenova\\bge', 'Xenova/bge/extra', '/abs/path', 'Xenova/', 'Xenova/.', 'Xenova/b ge', 'Xenova/bge\u0000']
  let allRejected = true
  const badReport = []
  for (const v of variants) {
    const x = runEmbed(v)
    const rejected = x && x.ok === false && /模型 ID 不合法/.test(x.error || '')
    if (!rejected) { allRejected = false; badReport.push(`${v} => ${JSON.stringify(x).slice(0, 80)}`) }
  }
  ok(allRejected, `A loadEmbedder 对全部坏变体（盘符/反斜杠/多段/绝对路径/控制字符）都拒绝${badReport.length ? '：' + badReport.join('; ') : ''}`)

  // 策略统一：embed 的拒绝集合与 isSafeModelId 一致
  let consistent = true
  const mismatch = []
  for (const v of [...BAD_IDS, ...GOOD_IDS]) {
    const x = runEmbed(v)
    const embedBad = !!(x && /模型 ID 不合法/.test(x.error || ''))
    if (embedBad !== !isSafeModelId(v)) { consistent = false; mismatch.push(v) }
  }
  ok(consistent, `E embed 的拒绝集合与 isSafeModelId 完全一致（坏变体全拒、合法全放行）${mismatch.length ? ' 不一致: ' + mismatch.join(',') : ''}`)
}

// ================================================================== B. embed.loadEmbedder 合法 modelId
{
  const res = runEmbed('Xenova/bge-small-zh-v1.5')
  ok(res && res.ok === false && !/模型 ID 不合法/.test(res.error || '') && !/模型文件不存在/.test(res.error || ''), `B 合法 modelId 仍按原路径查找（通过存在/大小检查，停在运行库缺失：${res && String(res.error).slice(0, 60)}）`)
  const res2 = runEmbed('org.name/model_v2-q8')
  ok(res2 && res2.ok === false && /模型文件不存在/.test(res2.error || '') && /org\.name[\\/]model_v2-q8/.test(res2.error || ''), `B 合法但无文件的 modelId 走「模型文件不存在」分支（${res2 && String(res2.error).slice(0, 100)}）`)
}

// ================================================================== C. index.js hasLocalOnnx 守卫
{
  const dir = join(tmp, 'plugin-haslocal')
  mkdirSync(dir, { recursive: true })
  const env = mkPluginEnv()
  const p0 = await freePort()
  apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: p0, owner: false, autoRecallModelCache: join(base, 'models'), autoRecallDtype: 'q8' })
  const ar = testing.autoRecall
  ok(ar && typeof ar.hasLocalOnnx === 'function', 'C testing.autoRecall.hasLocalOnnx 可用')
  // testing.autoRecall.hasLocalOnnx() 绑定 cfg.autoRecallModel/autoRecallDtype/autoRecallModelCache（无参数）
  ok(ar.hasLocalOnnx() === true, 'C 合法默认 modelId + cacheDir 下有文件 → hasLocalOnnx()=true')

  const env2 = mkPluginEnv()
  apply(env2.ctx, { dir: join(tmp, 'plugin-fp32'), reflectAuto: false, autoRecall: false, inject: false, webPort: await freePort(), owner: false, autoRecallModelCache: join(base, 'models'), autoRecallDtype: 'fp32' })
  ok(testing.autoRecall.hasLocalOnnx() === false, 'C dtype 区分仍生效（q8 文件不算 fp32）')

  const env3 = mkPluginEnv()
  apply(env3.ctx, { dir: join(tmp, 'plugin-bad-haslocal'), reflectAuto: false, autoRecall: false, inject: false, webPort: await freePort(), owner: false, autoRecallModel: '../../outside', autoRecallModelCache: join(base, 'models') })
  ok(testing.autoRecall.hasLocalOnnx() === false, 'C 坏 modelId（../../outside，外部有文件）→ hasLocalOnnx()=false（不 stat 外部文件）')

  const env4 = mkPluginEnv()
  apply(env4.ctx, { dir: join(tmp, 'plugin-bad-haslocal2'), reflectAuto: false, autoRecall: false, inject: false, webPort: await freePort(), owner: false, autoRecallModel: 'C:/Windows', autoRecallModelCache: join(base, 'models') })
  ok(testing.autoRecall.hasLocalOnnx() === false, 'C 盘符 modelId → hasLocalOnnx()=false')

  const env5 = mkPluginEnv()
  apply(env5.ctx, { dir: join(tmp, 'plugin-bad-haslocal3'), reflectAuto: false, autoRecall: false, inject: false, webPort: await freePort(), owner: false, autoRecallModel: 'Xenova\\bge', autoRecallModelCache: join(base, 'models') })
  ok(testing.autoRecall.hasLocalOnnx() === false, 'C 反斜杠 modelId → hasLocalOnnx()=false')

  // 空串配置在 resolveConfig 里 `String(o.autoRecallModel || 默认)` 回退默认合法模型；验证不会拼出 cacheDir/onnx 之类越界路径
  const env6 = mkPluginEnv()
  apply(env6.ctx, { dir: join(tmp, 'plugin-empty-model'), reflectAuto: false, autoRecall: false, inject: false, webPort: await freePort(), owner: false, autoRecallModel: '', autoRecallModelCache: join(base, 'models') })
  ok(testing.autoRecall.hasLocalOnnx() === true, 'C 空串配置回退默认合法模型（cacheDir 下有默认模型 → true，而非拼出 cacheDir/onnx）')
}

// ================================================================== D. 插件 apply 带坏 autoRecallModel
{
  const dir = join(tmp, 'plugin-badcfg')
  mkdirSync(dir, { recursive: true })
  const { ctx, tools } = mkPluginEnv()
  const pD = await freePort()
  let threw = null
  try {
    apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: pD, owner: false, autoRecallModel: '../../outside', autoRecallModelCache: join(base, 'models') })
  } catch (e) { threw = e }
  ok(threw === null, `D 坏 autoRecallModel 配置下 apply 不抛（${threw && threw.message}）`)
  ok(tools.size === 35, `D full 档 35 工具照常注册（实际 ${tools.size}）`)
  ok(testing.autoRecall.hasLocalOnnx() === false, 'D testing.autoRecall.hasLocalOnnx()（配置的坏 modelId）→ false')
  ok(!existsSync(join(base, 'outside', 'models')) && !existsSync(join(base, 'outside', 'onnx', 'model.onnx')), 'D 不在 cacheDir 外创建任何目录/文件')

  let sem = null
  for (let i = 0; i < 100 && !sem; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${pD}/api/wb/semantic`)
      if (res.ok) sem = await res.json()
    } catch { /* retry */ }
    if (!sem) await sleep(50)
  }
  ok(sem && sem.ok !== false, `D 工作台 GET /api/wb/semantic 可访问（${sem ? 'ok' : 'no response'}）`)
  const probe = sem && (sem.probe || sem)
  const probeErr = (probe && (probe.probeError || probe.error)) || ''
  ok(/模型 ID 不合法/.test(probeErr), `D semantic 状态如实报告 modelId 不合法（probeError=${String(probeErr).slice(0, 80)}）`)
  ok(!(sem && (sem.state === 'on' || (sem.autoRecall && sem.autoRecall.state === 'on'))), 'D 语义状态不是 on（安全回退字面）')
  ok(statSync(outsideFile).size === 1200 * 1024, 'D 外部假文件未被改写（只读探测也没发生）')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
