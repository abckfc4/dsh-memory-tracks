/**
 * doctor 开箱自检测试（M2）：临时目录 + 假 ctx；不联网、不下载模型、不碰真实数据目录。
 * 覆盖：
 *   1. 最小配置 core（只给 dir + edition）即可装载；mem_status 报 core / 14 可用 / 数据目录可写 / 端口已监听
 *   2. 语义回忆状态四态：待加载（默认无模型文件时显示「未安装（可选）」子态）/ 已关闭（autoRecallSemantic:false）/ 字面模式（加载失败 + 原因）/ 已开启
 *   3. 语义加载失败回退：用 testing.embedModule 注入失败，核心检索仍可用，mem_status 报告字面与原因
 *   4. 数据目录不可写：apply 成功后把目录替换为同名普通文件，mem_status 不抛且明确写「不可写：<原因>」
 *   5. 启动时目录本身就是普通文件：apply 不崩，mem_status 仍能返回诊断
 *   6. 端口占用：先占 127.0.0.1 端口再 apply 同 webPort，mem_status 报「被占用/不可用」+ 错误码；释放后不残留句柄
 *   7. 最小 core 路径 note→recall→read（含 rid）可用；mem_status 渲染文本不含隐藏工具名/陪伴实验文案
 *   8. mem_status 不为了显示状态偷偷加载语义模型（默认 pending 时 ensureEmbApi 未被调用）
 */
import { apply, testing, CORE_TOOLS } from '../index.js'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'doctor-test-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const HIDDEN = ['mem_card', 'mem_card_used', 'mem_recall_used', 'mem_rule_used', 'mem_intend', 'mem_exp', 'mem_distill',
  'mem_diary', 'mem_letter', 'mem_poem', 'mem_mood', 'mem_mark', 'mem_days', 'mem_greet', 'mem_night', 'mem_fridge', 'mem_anniv',
  'mem_source_status', 'mem_source_link', 'mem_trace', 'mem_shadow_report']
const INTERNAL_ALIASES = ['mem_dream', 'mem_health', 'mem_conflict', 'mem_recap', 'mem_distill_review', 'mem_distill_undo']

const makeCtx = () => {
  const tools = new Map()
  const handlers = new Map()
  const injected = []
  const warns = []
  const infos = []
  const ctx = {
    logger: { info(m) { infos.push(String(m)) }, warn(m) { warns.push(String(m)) } },
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, [])
      handlers.get(evt).push(fn)
      if (evt === 'agent/created') {
        const agent = { session: { id: 'sess-doctor-1' }, ctx: { systemPrompt: { context(o) { injected.push(o); return () => {} } } } }
        fn({ agent })
      }
    },
    effect() {},
    tools: { register(def) { tools.set(def.name, def) } },
  }
  const dispose = () => { for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } } }
  return { ctx, tools, handlers, injected, warns, infos, dispose }
}

/** 找一个当前空闲的 127.0.0.1 端口（用后即放）。 */
const freePort = async () => {
  const s = createServer()
  await new Promise((res) => s.listen(0, '127.0.0.1', res))
  const port = s.address().port
  await new Promise((res) => s.close(res))
  return port
}

/** 等 mem_status 里的 web.status 变成期望值（最多 ~1.5s）。 */
const waitWeb = async (statusTool, want, ms = 1500) => {
  const t0 = Date.now()
  let st = null
  while (Date.now() - t0 < ms) {
    st = await statusTool.execute({})
    if (st.web && st.web.status === want) return st
    await sleep(20)
  }
  return st
}

const renderText = (tool, v) => {
  const r = tool.output.render({}, v)
  const arr = Array.isArray(r) ? r : [r]
  return arr.map((x) => (x && x.text) || '').join('\n')
}

// ================================================================== 1. 最小配置 core
{
  const dir = join(tmpRoot, 'min-core')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  // 最小配置：只给 dir 与 edition（其余走默认）；reflectAuto 关掉只是避免测试进程里排 15 分钟定时器
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
  ok(env.tools.size === 14, `最小配置 core：注册 14 个对外工具（实际 ${env.tools.size}）`)
  ok(CORE_TOOLS.every((n) => env.tools.has(n)), '最小配置 core：14 个核心工具逐名匹配')
  const st = await waitWeb(env.tools.get('mem_status'), 'listening')
  ok(st.edition === 'core', `mem_status.edition = core（实际 ${st.edition}）`)
  ok(st.toolCount === 14, `mem_status.toolCount = 14（实际 ${st.toolCount}）`)
  ok(st.dirWritable === true && st.dirError === '', 'mem_status.dirWritable = true 且无错误')
  ok(st.web.status === 'listening' && st.web.port === port, `mem_status.web 已监听 127.0.0.1:${port}（实际 ${st.web.status} ${st.web.error || ''}）`)
  ok(/已监听 127\.0\.0\.1:/.test(st.web.text || ''), `web.text 含「已监听」（${st.web.text}）`)
  ok(st.semantic.state === 'pending' && /未安装语义模型（可选）/.test(st.semantic.text) && /不会自动下载/.test(st.semantic.text), `默认语义状态 = 未安装（可选）+ 字面 + 不会自动下载（实际 ${st.semantic.state} / ${st.semantic.text}）`)
  ok(testing.autoRecall && testing.autoRecall.embedMode() === 'literal', 'mem_status 没有偷偷加载语义模型（embedMode 仍 literal，未触发 ensureEmbApi）')
  const txt = renderText(env.tools.get('mem_status'), st)
  ok(/档位：core（大众核心） · 可用工具 14 个/.test(txt), 'mem_status 文本首行：档位 core · 可用工具 14 个')
  ok(/数据目录：.*（可写）/.test(txt), 'mem_status 文本含「数据目录：…（可写）」')
  ok(/语义回忆：未安装语义模型（可选）/.test(txt), 'mem_status 文本含「语义回忆：未安装语义模型（可选）…」')
  ok(/网页端口：已监听 127\.0\.0\.1:/.test(txt), 'mem_status 文本含「网页端口：已监听 127.0.0.1:…」')
  ok(/原文轨：\d+ 条/.test(txt) && /事实轨：\d+ 条/.test(txt), 'mem_status 保留原文轨/事实轨统计')
  const leaks = [...HIDDEN, ...INTERNAL_ALIASES].filter((n) => txt.includes(n))
  ok(leaks.length === 0, `mem_status 文本不含隐藏工具名/内部别名（泄露：${leaks.join(',') || '无'}）`)
  ok(!/陪伴|日记|信件|晚安|纪念日|冰箱贴|billion-context|shadow|owner/.test(txt), 'core 下 mem_status 文本不含陪伴/实验文案')
  const card = env.injected[0]?.text() || ''
  ok(card.includes('多轨记忆') && !HIDDEN.some((n) => card.includes(n)), 'core 注入卡存在且不含隐藏工具名')
  env.dispose()
}

// ================================================================== 1b. 最小配置 full（edition 缺省）仍报 35
{
  const dir = join(tmpRoot, 'min-full')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, reflectAuto: false, webPort: port })
  const st = await waitWeb(env.tools.get('mem_status'), 'listening')
  ok(st.edition === 'full' && st.toolCount === 35, `edition 缺省 → full，mem_status 报 35 个工具（实际 ${st.edition}/${st.toolCount}）`)
  const txt = renderText(env.tools.get('mem_status'), st)
  ok(/档位：full（全功能兼容） · 可用工具 35 个/.test(txt), 'full 下 mem_status 文本：档位 full · 可用工具 35 个')
  env.dispose()
}

// ================================================================== 1c. 模型文件已在本地但尚未触发 → 待加载（不是「未安装」）
{
  const dir = join(tmpRoot, 'min-pending-model')
  mkdirSync(join(dir, 'models', 'Xenova', 'bge-small-zh-v1.5', 'onnx'), { recursive: true })
  writeFileSync(join(dir, 'models', 'Xenova', 'bge-small-zh-v1.5', 'onnx', 'model_quantized.onnx'), 'placeholder')
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
  const st = await waitWeb(env.tools.get('mem_status'), 'listening')
  ok(st.semantic.state === 'pending' && /待加载/.test(st.semantic.text) && !/未安装/.test(st.semantic.text),
    `本地已有模型文件 → pending 仍为待加载（实际 ${st.semantic.state} / ${st.semantic.text}）`)
  ok(testing.autoRecall && testing.autoRecall.embedMode() === 'literal', '本地已有模型文件时 mem_status 仍不偷偷加载（embedMode literal）')
  env.dispose()
}

// ================================================================== 2. 语义关闭
{
  const dir = join(tmpRoot, 'sem-off')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, autoRecallSemantic: false, webPort: port })
  const st = await waitWeb(env.tools.get('mem_status'), 'listening')
  ok(st.semantic.state === 'off' && /已关闭/.test(st.semantic.text) && /字面/.test(st.semantic.text),
    `autoRecallSemantic:false → 已关闭 + 字面（实际 ${st.semantic.state} / ${st.semantic.text}）`)
  const txt = renderText(env.tools.get('mem_status'), st)
  ok(/语义回忆：已关闭（autoRecallSemantic=false，只用字面检索）/.test(txt), 'mem_status 文本明确写「已关闭（autoRecallSemantic=false…）」')
  env.dispose()
}

// ================================================================== 3. 语义加载失败回退（注入点，不联网不下载）
{
  const dir = join(tmpRoot, 'sem-fail')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  // 注入点：testing.embedModule 替换 lib/embed.mjs，模拟「缺少运行库/模型加载失败」，绝不联网
  const REASON = '缺少运行库 @huggingface/transformers（模拟：模块不存在）'
  testing.embedModule = {
    async loadEmbedder() { return { ok: false, error: REASON } },
    async embedOne() { return null },
    textHash(t) { return String(t).length + ':' + String(t) },
  }
  try {
    apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
    const T = (n) => env.tools.get(n)
    // 触发一次自动回忆的语义尝试（直接走注入的 ensureEmbApi）
    const api = await testing.autoRecall.ensureEmbApi()
    ok(api === null, '注入失败：ensureEmbApi 返回 null（不抛）')
    ok(testing.autoRecall.embedMode() === 'literal', '注入失败：embedMode 退回 literal')
    ok(testing.autoRecall.embedFailReason() === REASON, '注入失败：失败原因已保存供诊断读取')
    const st = await waitWeb(T('mem_status'), 'listening')
    ok(st.semantic.state === 'literal', `mem_status 语义状态 = literal（实际 ${st.semantic.state}）`)
    ok(/字面模式/.test(st.semantic.text) && st.semantic.text.includes(REASON), `语义状态含「字面模式」与失败原因（${st.semantic.text}）`)
    ok(st.semantic.error === REASON, '语义状态 error 字段保存原因')
    const txt = renderText(T('mem_status'), st)
    ok(/语义回忆：字面模式：缺运行库\/模型加载失败（/.test(txt), 'mem_status 文本含「字面模式：缺运行库/模型加载失败（…）」')
    // 核心检索仍可用
    const on = env.handlers.get('session/event')?.[0]
    on({ id: 'sess-doctor-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记住，周五晚上八点去取体检报告' }] } })
    on({ id: 'sess-doctor-1' }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '好，记下了。' }] } })
    const rec = await T('mem_recall').execute({ query: '体检报告', k: 5 })
    ok(rec.raw.length >= 1, `语义失败回退后核心 mem_recall 仍可用（原文 ${rec.raw.length} 条）`)
    const note = await T('mem_note').execute({ text: '周五晚八点取体检报告', layer: 'L2', ref: rec.raw[0]?.rid })
    ok(note.ok === true, '语义失败回退后 mem_note 仍可用')
    const glance = await T('mem_glance').execute({ text: '体检报告', k: 3 })
    ok(Array.isArray(glance.rows), '语义失败回退后 mem_glance 仍可用（不抛）')
    const st2 = await T('mem_status').execute({})
    ok(st2.semantic.state === 'literal' && st2.semantic.text.includes(REASON), '多次读取语义状态稳定为字面 + 原因')
  } finally {
    testing.embedModule = null
    env.dispose()
  }
}

// ================================================================== 4. 语义已开启状态
{
  const dir = join(tmpRoot, 'sem-on')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  testing.embedModule = {
    async loadEmbedder() { return { ok: true, loadMs: 1 } },
    async embedOne() { return new Float32Array([0.1, 0.2, 0.3]) },
    textHash(t) { return String(t).length + ':' + String(t) },
    cosine(a, b) { return 0.5 },
  }
  try {
    apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
    const api = await testing.autoRecall.ensureEmbApi()
    ok(!!api, '注入成功：ensureEmbApi 返回 api')
    const st = await waitWeb(env.tools.get('mem_status'), 'listening')
    ok(st.semantic.state === 'on' && /已开启/.test(st.semantic.text), `语义状态 = 已开启（实际 ${st.semantic.state} / ${st.semantic.text}）`)
    const txt = renderText(env.tools.get('mem_status'), st)
    ok(/语义回忆：已开启（/.test(txt), 'mem_status 文本含「语义回忆：已开启（…）」')
  } finally {
    testing.embedModule = null
    env.dispose()
  }
}

// ================================================================== 5. 数据目录不可写（apply 成功后替换为同名普通文件）
{
  const dir = join(tmpRoot, 'ro-dir')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
  const T = (n) => env.tools.get(n)
  await waitWeb(T('mem_status'), 'listening')
  const before = await T('mem_status').execute({})
  ok(before.dirWritable === true, '替换前：目录可写')

  // 把目录挪走，再在原路径放一个同名普通文件（不依赖管理员权限）
  const moved = join(tmpRoot, 'ro-dir-moved')
  renameSync(dir, moved)
  writeFileSync(dir, 'not a directory', 'utf8')
  let st = null
  let threw = null
  try { st = await T('mem_status').execute({}) } catch (e) { threw = e }
  ok(threw === null, `目录不可写：mem_status 不抛（${threw ? threw.message : '无异常'}）`)
  ok(st && st.dirWritable === false, '目录不可写：dirWritable = false')
  ok(st && typeof st.dirError === 'string' && st.dirError.length > 0, `目录不可写：dirError 非空（${st?.dirError}）`)
  const txt = renderText(T('mem_status'), st)
  ok(/数据目录：.*（不可写：.+）/.test(txt), `mem_status 文本明确写「不可写：<原因>」（${txt.split('\n')[1]}）`)
  ok(/不是目录|EEXIST|ENOTDIR|EACCES|EPERM/.test(st.dirError), `不可写原因含可读错误信息（${st.dirError}）`)
  // 核心能力不因诊断失败而崩：mem_status 仍返回原有统计字段
  ok(typeof st.rawCount === 'number' && typeof st.facts === 'number', '目录不可写时仍返回原文轨/事实轨统计')
  // 还原：删掉同名文件、把目录挪回，验证恢复后可写
  rmSync(dir, { force: true })
  renameSync(moved, dir)
  const after = await T('mem_status').execute({})
  ok(after.dirWritable === true, '还原目录后：dirWritable 恢复 true')
  env.dispose()
}

// ================================================================== 6. 启动时目录本身就是普通文件：apply 不崩
{
  const base = join(tmpRoot, 'dir-is-file')
  mkdirSync(base, { recursive: true })
  const dir = join(base, 'data')
  writeFileSync(dir, 'i am a file', 'utf8')
  const port = await freePort()
  const env = makeCtx()
  let threw = null
  try { apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port }) } catch (e) { threw = e }
  ok(threw === null, `启动时数据目录是普通文件：apply 不抛（${threw ? threw.message : '无异常'}）`)
  ok(env.tools.size === 14, '启动时目录不可用：14 个核心工具仍注册')
  let st = null
  try { st = await env.tools.get('mem_status').execute({}) } catch { st = null }
  ok(st && st.dirWritable === false && st.dirError.length > 0, `启动时目录不可用：mem_status 报不可写（${st?.dirError}）`)
  const txt = renderText(env.tools.get('mem_status'), st)
  ok(/不可写：/.test(txt), '启动时目录不可用：mem_status 文本含「不可写：」')
  // 核心工具调用不崩
  const rec = await env.tools.get('mem_recall').execute({ query: '任意', k: 3 })
  ok(Array.isArray(rec.raw) && Array.isArray(rec.facts), '目录不可用时 mem_recall 仍返回结构化结果')
  env.dispose()
}

// ================================================================== 7. 端口占用
{
  const port = await freePort()
  // 测试自己先占住 127.0.0.1:port
  const blocker = createServer()
  await new Promise((res) => blocker.listen(port, '127.0.0.1', res))
  const dir = join(tmpRoot, 'port-busy')
  mkdirSync(dir, { recursive: true })
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
  const T = (n) => env.tools.get(n)
  // 等待 error 事件 → web.status 变 error
  const st = await waitWeb(T('mem_status'), 'error', 2000)
  ok(st.web.status === 'error', `端口占用：web.status = error（实际 ${st.web.status}）`)
  ok(/EADDRINUSE|EACCES/.test(String(st.web.error || '')), `端口占用：web.error 含错误码（${st.web.error}）`)
  const txt = renderText(T('mem_status'), st)
  ok(/网页端口：被占用\/不可用：/.test(txt), `mem_status 文本含「网页端口：被占用/不可用：…」（${txt.split('\n')[3]}）`)
  ok(env.warns.some((w) => /端口被占用\/不可用/.test(w)), '端口占用：logger.warn 也记录了原因（不再只静默）')
  // 释放占用方，插件自身不残留句柄：dispose 后应可立即再次绑定同一端口
  await new Promise((res) => blocker.close(res))
  env.dispose()
  await sleep(30)
  const again = createServer()
  let rebindOk = false
  try {
    await new Promise((res, rej) => { again.once('error', rej); again.listen(port, '127.0.0.1', res) })
    rebindOk = true
  } catch { rebindOk = false }
  await new Promise((res) => again.close(res))
  ok(rebindOk, `端口占用释放后：dispose 不残留句柄，同一端口可重新绑定（${port}）`)
}

// ================================================================== 8. 最小 core 路径 note→recall→read（含 rid）
{
  const dir = join(tmpRoot, 'core-path')
  mkdirSync(dir, { recursive: true })
  const port = await freePort()
  const env = makeCtx()
  apply(env.ctx, { dir, edition: 'core', reflectAuto: false, webPort: port })
  const T = (n) => env.tools.get(n)
  await waitWeb(T('mem_status'), 'listening')
  const on = env.handlers.get('session/event')?.[0]
  on({ id: 'sess-doctor-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记住，我们刚才聊到周三要交季度报表，交给财务小周' }] } })
  on({ id: 'sess-doctor-1' }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '记下了：周三交季度报表给财务小周。' }] } })
  const rec = await T('mem_recall').execute({ query: '季度报表 财务小周', k: 5 })
  ok(rec.raw.length >= 1 && typeof rec.raw[0].rid === 'string' && rec.raw[0].rid.length > 0, `最小 core：mem_recall 返回带 rid 的原话（${rec.raw[0]?.rid}）`)
  const rid = rec.raw[0].rid
  const read = await T('mem_read').execute({ ref: rid })
  ok(read.found === true && String(read.text).includes('季度报表'), '最小 core：mem_read 按 rid 取回原话')
  const note = await T('mem_note').execute({ text: '周三交季度报表给财务小周', layer: 'L2', ref: rid })
  ok(note.ok === true && typeof note.id === 'string', `最小 core：mem_note 落笔成功（${note.id}）`)
  const rec2 = await T('mem_recall').execute({ query: '季度报表', k: 5 })
  ok(rec2.facts.length >= 1 && rec2.facts[0].ref === rid, '最小 core：事实带 ref 指回原话 rid')
  const st = await T('mem_status').execute({})
  ok(st.facts === 1 && st.live === 1 && st.rawCount >= 2, `最小 core：mem_status 统计正确（事实 ${st.facts}/有效 ${st.live}/原话 ${st.rawCount}）`)
  const rendered = renderText(T('mem_status'), st)
  ok(!/自定义注入|内部调试|调试开关/.test(rendered), 'mem_status 不含内部调试/自定义注入文案')
  env.dispose()
}

// ================================================================== 收尾
await sleep(50)
rmSync(tmpRoot, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
