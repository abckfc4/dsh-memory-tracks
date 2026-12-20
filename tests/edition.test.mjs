/**
 * edition 档位测试（M1）：临时目录 + 假 ctx。
 * 覆盖：
 *   1. edition 缺省/undefined/null → full，35 个工具；显式 full 仍 35 个且逐名匹配
 *   2. 显式 core 只注册 14 个，逐名匹配；被隐藏工具在 tools 里不存在，且 localTools 里也没有
 *   3. 非法 edition 明确抛错（不静默放行成 full）
 *   4. core 下核心能力最小路径可用：note / recall / read / status / export / search / timeline / chain / reflect / backup / restore / vault
 *   5. core 注入文本（注入卡 + 压缩快照）不泄露任何隐藏工具名/陪伴文案；full 注入卡保持原样（含 mem_card）
 *   6. core 下 owner:true / shadow:true / autoDistill:true / distillDaily:true 全部安全关闭（fake ctx 验证不挂 ctx.compaction、不注册 llm/stream、不写 distill 状态）
 *   7. full 下 owner/shadow 行为照旧（开关仍生效）
 */
import { apply, CORE_TOOLS, EDITION_VALUES } from '../index.js'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'edition-test-'))
let portSeq = 19050

const CORE_EXPECTED = ['mem_note', 'mem_recall', 'mem_glance', 'mem_read', 'mem_status', 'mem_search', 'mem_timeline', 'mem_chain', 'mem_reflect', 'mem_import', 'mem_export', 'mem_backup', 'mem_restore', 'mem_vault']
const FULL_EXPECTED = [...CORE_EXPECTED,
  'mem_card', 'mem_card_used', 'mem_recall_used', 'mem_rule_used', 'mem_intend', 'mem_exp', 'mem_distill',
  'mem_diary', 'mem_letter', 'mem_poem', 'mem_mood', 'mem_mark', 'mem_days', 'mem_greet', 'mem_night', 'mem_fridge', 'mem_anniv',
  'mem_source_status', 'mem_source_link', 'mem_trace', 'mem_shadow_report',
]
const HIDDEN_IN_CORE = FULL_EXPECTED.filter((n) => !CORE_EXPECTED.includes(n))
const INTERNAL_ALIASES = ['mem_dream', 'mem_health', 'mem_conflict', 'mem_recap', 'mem_distill_review', 'mem_distill_undo']

// 假 ctx：记录 tools 注册、事件监听、systemPrompt 注入、compaction 占座
const makeCtx = () => {
  const tools = new Map()
  const handlers = new Map()
  const injected = []
  let compactionSlot
  const provided = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, [])
      handlers.get(evt).push(fn)
      if (evt === 'agent/created') {
        const agent = { session: { id: 'sess-edition-1' }, ctx: { systemPrompt: { context(o) { injected.push(o); return () => {} } } } }
        fn({ agent })
      }
    },
    effect() {},
    reflect: { provide(name, val) { if (name === 'compaction') { if (compactionSlot) throw new Error('compaction already provided'); compactionSlot = val; provided.push(name); return () => { compactionSlot = undefined } } } },
    get(name) { return name === 'compaction' ? compactionSlot : undefined },
    get compaction() { return compactionSlot },
    tools: { register(def) { tools.set(def.name, def) } },
  }
  return { ctx, tools, handlers, injected, provided }
}

const run = (dirName, cfg) => {
  const dir = join(tmpRoot, dirName)
  mkdirSync(dir, { recursive: true })
  const env = makeCtx()
  apply(env.ctx, { dir, reflectAuto: false, webPort: portSeq++, ...cfg })
  return { dir, ...env }
}

// ================================================================== 1. 默认 / 缺省 = full
{
  const a = run('default', {})
  ok(a.tools.size === 35, `未传 edition：注册 35 个（实际 ${a.tools.size}）`)
  ok(FULL_EXPECTED.every((n) => a.tools.has(n)), '未传 edition：35 个逐名匹配')

  const b = run('undef', { edition: undefined })
  ok(b.tools.size === 35, `edition: undefined → full（实际 ${b.tools.size}）`)
  ok(FULL_EXPECTED.every((n) => b.tools.has(n)), 'edition: undefined：35 个逐名匹配')

  const c = run('null', { edition: null })
  ok(c.tools.size === 35, `edition: null → full（实际 ${c.tools.size}）`)

  const d = run('full', { edition: 'full' })
  ok(d.tools.size === 35, `显式 full：注册 35 个（实际 ${d.tools.size}）`)
  ok(FULL_EXPECTED.every((n) => d.tools.has(n)), '显式 full：35 个逐名匹配')
  ok(FULL_EXPECTED.every((n) => !INTERNAL_ALIASES.includes(n)), 'full 里没有 internal 旧别名')
  ok(!INTERNAL_ALIASES.some((n) => d.tools.has(n)), 'full：internal 旧别名照旧隐藏')
  ok(EDITION_VALUES.join(',') === 'core,full', `EDITION_VALUES = core,full（实际 ${EDITION_VALUES.join(',')}）`)
  ok(CORE_TOOLS.length === 14, `CORE_TOOLS 常量 14 个（实际 ${CORE_TOOLS.length}）`)
}

// ================================================================== 2. 显式 core 只 14 个
{
  const a = run('core', { edition: 'core' })
  ok(a.tools.size === 14, `显式 core：只注册 14 个（实际 ${a.tools.size}）`)
  ok(CORE_EXPECTED.every((n) => a.tools.has(n)), 'core：14 个逐名匹配（无缺）')
  const extra = [...a.tools.keys()].filter((n) => !CORE_EXPECTED.includes(n))
  ok(extra.length === 0, `core：没有多余工具（多出：${extra.join(',') || '无'}）`)
  ok(HIDDEN_IN_CORE.every((n) => !a.tools.has(n)), `core：${HIDDEN_IN_CORE.length} 个隐藏工具全部未注册`)
  ok(!INTERNAL_ALIASES.some((n) => a.tools.has(n)), 'core：internal 旧别名也照旧隐藏')

  // 被隐藏工具不可调用：tools 里没有，调用就抛/返回 undefined
  const hiddenCall = HIDDEN_IN_CORE.map((n) => {
    const t = a.tools.get(n)
    return t === undefined
  })
  ok(hiddenCall.every(Boolean), 'core：被隐藏工具 tools.get 全为 undefined（调用不可达）')
  // 即使从导出里按名调用，也没有可执行定义
  ok(!a.tools.has('mem_card') && !a.tools.has('mem_mood') && !a.tools.has('mem_source_status'), 'core：陪伴/实验代表工具（mem_card / mem_mood / mem_source_status）均不在注册表')
  // internal 内部别名在 core 下也不应进 localTools：通过工具列表无法看到；mem_reflect 仍能正常用（下节验证）
}

// ================================================================== 3. 非法 edition 抛错
{
  const bad = ['CORE', 'Full', 'pro', '', ' ', 'core ', ' full', 1, 0, true, false, {}, [], 'core,full', 'full-core']
  const results = bad.map((v) => {
    try { run(`bad-${Math.random().toString(36).slice(2, 8)}`, { edition: v }); return { v, threw: false } }
    catch (e) { return { v, threw: true, msg: String(e?.message || e) } }
  })
  ok(results.every((r) => r.threw), `非法 edition 全部明确抛错（${bad.map((x) => JSON.stringify(x)).join(', ')}）`)
  ok(results.every((r) => /edition/.test(r.msg || '')), '抛错信息点名 edition')
  // 非法值不能被静默当成 full 或 core：异常发生在 apply 内 resolveConfig
  let silent = null
  try { run('bad-silent', { edition: 'turbo' }) } catch (e) { silent = e }
  ok(!!silent, '未知值 turbo 明确抛错，不静默放行成 full')
}

// ================================================================== 4. core 核心能力最小路径
{
  const a = run('core-path', { edition: 'core' })
  const T = (n) => a.tools.get(n)
  const on = a.handlers.get('session/event')?.[0]
  ok(typeof on === 'function', 'core：session/event 监听已挂（原文轨照常采集）')
  // 模拟一轮用户原话 + 助手回复
  on({ id: 'sess-edition-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记住，部署端口用 9090，别用 8080' }] } })
  on({ id: 'sess-edition-1' }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '记下了：9090。' }] } })

  const recall = await T('mem_recall').execute({ query: '部署端口 9090', k: 5 })
  ok(recall.raw.length > 0, `core：mem_recall 原文轨搜到 ${recall.raw.length} 条`)
  const rid = recall.raw[0].rid
  const read = await T('mem_read').execute({ ref: rid })
  ok(read.found && String(read.text).includes('9090'), 'core：mem_read 取回原话')
  const note = await T('mem_note').execute({ text: '部署端口定为 9090，别用 8080', layer: 'L2', ref: rid })
  ok(note.ok === true, `core：mem_note 落笔成功（${note.id}）`)
  const status = await T('mem_status').execute({})
  ok(status.facts === 1 && status.live === 1 && status.rawCount >= 2, `core：mem_status 正常计数（事实 ${status.facts}/有效 ${status.live}/原话 ${status.rawCount}）`)
  const glance = await T('mem_glance').execute({ text: '部署端口定为 9090', k: 3 })
  ok(Array.isArray(glance.rows) && glance.rows.length >= 1, `core：mem_glance 返回 ${glance.rows?.length ?? 0} 条`)
  const search = await T('mem_search').execute({ query: '9090' })
  ok(Array.isArray(search.hits) && search.hits.length >= 1, `core：mem_search 搜到 ${search.hits?.length ?? 0} 条`)
  const tl = await T('mem_timeline').execute({ days: 7 })
  ok(Array.isArray(tl.days) && tl.days.length >= 1, 'core：mem_timeline 正常')
  const chain = await T('mem_chain').execute({ q: note.id })
  ok(typeof chain.text === 'string' && chain.text.length > 0, 'core：mem_chain 正常')
  const exp = await T('mem_export').execute({})
  ok(existsSync(exp.file) && exp.facts === 1, `core：mem_export 导出成功（${exp.bytes} 字节）`)
  const reflect = await T('mem_reflect').execute({ action: 'report', dryRun: true, sample: 5, k: 3 })
  ok(reflect && typeof reflect === 'object' && !reflect.error, 'core：mem_reflect(report, dryRun) 正常（内部依赖的 health/conflict/dream/recap 未缺位）')
  const merge = await T('mem_reflect').execute({ action: 'merge', dryRun: true })
  ok(merge && merge.ok === true, 'core：mem_reflect(merge, dryRun) 正常（内部 mem_dream 别名可用）')
  const recap = await T('mem_reflect').execute({ action: 'recap', days: 7, save: false })
  ok(recap && !recap.error, 'core：mem_reflect(recap, save:false) 正常（内部 mem_recap 别名可用）')
  // 备份/恢复：依赖系统 tar。Windows 上 PATH 若先命中 GNU tar 会因盘符路径失败（环境问题），
  // 这里按实际结果断言：成功就再验恢复；失败也必须是结构化 error（不能崩）。
  const backup = await T('mem_backup').execute({ label: 'edition-core' })
  ok(backup && typeof backup === 'object' && (backup.file || backup.error), 'core：mem_backup 可调用（返回文件或结构化错误）')
  if (backup && backup.file && existsSync(backup.file)) {
    const restore = await T('mem_restore').execute({ path: backup.file, dryRun: true })
    ok(restore && !restore.error && typeof restore.wouldAdd === 'number', `core：mem_restore(dryRun) 正常（可补 ${restore.wouldAdd} / 跳过 ${restore.skipped}）`)
  } else {
    ok(!!backup?.error, `core：mem_backup 在 tar 环境不可用时返回结构化错误（${String(backup?.error || '').slice(0, 40)}）`)
    ok(typeof T('mem_restore').execute === 'function', 'core：mem_restore 已注册可调用')
  }
  const vault = await T('mem_vault').execute({ open: false })
  ok(vault && typeof vault === 'object', 'core：mem_vault 可调用（未配置 genScript 时返回提示而非崩溃）')
  const imp = await T('mem_import').execute({ path: join(tmpRoot, 'nope.jsonl'), dryRun: true })
  ok(imp && typeof imp === 'object', 'core：mem_import 可调用（不存在文件给错误而非崩溃）')
}

// ================================================================== 5. 注入文本 core 不泄露隐藏名 / 陪伴文案
{
  const a = run('core-inject', { edition: 'core' })
  ok(a.injected.length === 1, 'core：注入卡已注册')
  const card = a.injected[0].text()
  ok(card.includes('多轨记忆'), 'core：注入卡有内容')
  const leak = HIDDEN_IN_CORE.filter((n) => card.includes(n))
  ok(leak.length === 0, `core：注入卡不出现任何隐藏工具名（泄露：${leak.join(',') || '无'}）`)
  ok(!/方法卡|mem_card/.test(card), 'core：注入卡不提方法卡 / mem_card')
  ok(!/陪伴|日记|信件|晚安|纪念日|情绪|里程碑|冰箱贴/.test(card), 'core：注入卡不含陪伴类文案')
  ok(!/billion-context|shadow|owner|压缩引擎|trace/.test(card), 'core：注入卡不含实验能力文案')
  // 压缩快照也不应带陪伴类「心情」行
  const on = a.handlers.get('session/event')?.[0]
  on({ id: 'sess-edition-1' }, { type: 'compaction/start', data: {} })
  const cardAfter = a.injected[0].text()
  ok(!/心情：/.test(cardAfter), 'core：压缩快照不带「心情」行（陪伴轨道不注入）')
  ok(cardAfter.includes('快照'), 'core：压缩快照仍正常生成')

  // 对照：full 注入卡保持原样（含 mem_card）
  const f = run('full-inject', { edition: 'full' })
  const fcard = f.injected[0].text()
  ok(fcard.includes('mem_card'), 'full：注入卡保持原样（含 mem_card）')
  ok(fcard.includes('方法卡'), 'full：注入卡仍提方法卡')
  ok(fcard !== card, 'core 与 full 注入卡文本不同')
}

// ================================================================== 6. core 下 owner/shadow/自动归纳安全关闭
{
  const dir = join(tmpRoot, 'core-off')
  mkdirSync(dir, { recursive: true })
  const env = makeCtx()
  // 即使配置显式写 owner:true / shadow:true / autoDistill:true / distillDaily:true，core 下都必须关掉
  apply(env.ctx, {
    dir, edition: 'core', reflectAuto: false, webPort: portSeq++,
    owner: true, shadow: true, autoDistill: true, distillDaily: true,
  })
  ok(env.ctx.compaction === undefined, 'core + owner:true：不挂 ctx.compaction（实验行为安全关闭）')
  ok(env.provided.length === 0, 'core + owner:true：不调用 reflect.provide("compaction")')
  ok(!env.handlers.has('llm/stream'), 'core + shadow:true：不注册 llm/stream 旁听')
  ok(!existsSync(join(dir, 'owner-engine')), 'core + owner:true：不产生 owner 产物')
  ok(!existsSync(join(dir, 'trace', 'shadow.jsonl')), 'core + shadow:true：不写 shadow.jsonl')
  // 自动归纳关闭：即使 distillDaily:true，用户消息事件后也不写 distill-state.json
  const on = env.handlers.get('session/event')?.[0]
  on({ id: 'sess-edition-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '测试自动归纳不会跑' }] } })
  await new Promise((r) => setTimeout(r, 30))
  ok(!existsSync(join(dir, 'distill-state.json')), 'core + distillDaily:true：不触发自动归纳（无 distill-state.json）')
  ok(!existsSync(join(dir, 'distill-daily.jsonl')), 'core + distillDaily:true：不写 distill-daily.jsonl')
  // core 下不注册任何实验工具
  ok(!env.tools.has('mem_source_status') && !env.tools.has('mem_shadow_report') && !env.tools.has('mem_trace') && !env.tools.has('mem_source_link'), 'core：4 个实验工具全未注册')

  // 对照：full 下 owner/shadow 仍生效
  const dirF = join(tmpRoot, 'full-on')
  mkdirSync(dirF, { recursive: true })
  const envF = makeCtx()
  // 只用 shadow 对照（owner 需要宿主 CompactionEngine，单独 owner.test.mjs 覆盖）
  apply(envF.ctx, { dir: dirF, edition: 'full', reflectAuto: false, webPort: portSeq++, shadow: true })
  ok(envF.handlers.has('llm/stream'), 'full + shadow:true：仍注册 llm/stream 监听')
}

// ================================================================== 7. core 下 autoRecall / 自动反思默认照旧
{
  const a = run('core-autorecall', { edition: 'core', autoRecall: true })
  ok(a.handlers.has('agent/pre-step'), 'core：autoRecall 默认照旧挂 agent/pre-step')
  const f = run('full-autorecall', { edition: 'full' })
  ok(f.handlers.has('agent/pre-step'), 'full：autoRecall 挂 agent/pre-step')
  // 反思默认开：core 下 reflectAuto 未显式关时挂上（用 apply 默认值验证，不真等空闲）
  // 只拦 setTimeout：apply 里唯一一处就是 reflectAuto 的排程，不实际等到 15 分钟。
  const dirR = join(tmpRoot, 'core-reflect-auto')
  mkdirSync(dirR, { recursive: true })
  const envR = makeCtx()
  const realSetTimeout = globalThis.setTimeout
  const scheduled = []
  globalThis.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return { unref() {} } }
  try {
    apply(envR.ctx, { dir: dirR, edition: 'core', webPort: portSeq++ })
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
  ok(scheduled.length === 1 && scheduled[0].ms === 15 * 60e3,
    `core：reflectAuto 默认开启并排了 15 分钟反思定时器（实际 ${scheduled.map((x) => x.ms).join(',') || '无'}）`)
  ok((envR.handlers.get('dispose')?.length || 0) > 0, 'core：reflectAuto 默认开启时注册了 dispose 清理')
}

console.log(`\n${pass} passed, ${fail} failed`)
rmSync(tmpRoot, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
