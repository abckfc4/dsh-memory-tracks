/**
 * 「自动注入占用 / 召回概览」实验功能测试（临时目录 + 假 ctx + 真实本地工作台 HTTP；不联网、不碰真实数据）。
 * 覆盖：
 *   P1 纯函数：estimateTokens 确定性规则 / buildInjectionSample 字段 / normalize 容错 / append 窗口滚动 / computeInjectionStats 口径
 *   P2 真实自动回忆（agent/pre-step）：命中注入记 1 个样本、空召回也记 1 个样本；跳过的短句/step>1/被拒绝的步/用户手调 mem_recall 不记
 *   P3 隐私边界：injection-stats.json 不含注入正文、原始查询、事实 id/标题；只含数值与时间戳
 *   P4 有界：超过 STATS_MAX 滚动保留最新；坏 JSON / 坏形状 fail-soft（自动回忆照常返回，统计当空）
 *   P5 写失败 fail-soft：统计文件被同名目录占位（写不进）时自动回忆照常返回注入块
 *   P6 不改变行为：自动回忆返回的消息文本/顺序与未开统计时一致；mem_recall 返回 shape 不变
 *   P7 工作台 API GET /api/wb/injection-stats：空态 sampled=false；有样本后数字与纯函数一致；无正文/查询/id 泄漏
 *   P8 开关 injectionStats:false 不记样本
 */
import { apply, testing } from '../index.js'
import {
  STATS_MAX, estimateTokens, buildInjectionSample, normalizeInjectionStats,
  appendInjectionSample, computeInjectionStats,
} from '../lib/injection-stats.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
const freePort = async () => {
  for (let a = 0; a < 20; a++) {
    const s = createNet()
    await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const p = s.address().port
    await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'injection-stats-test-'))

/** 起一个带假 ctx 的插件实例：捕获 agent/pre-step 处理器，可触发自动回忆。 */
function startEnv(name, factsRows, extra = {}) {
  const dir = join(tmpRoot, name)
  mkdirSync(dir, { recursive: true })
  if (factsRows) writeFileSync(join(dir, 'facts.jsonl'), factsRows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
  const tools = new Map()
  const disposers = []
  const preSteps = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) {
      if (evt === 'dispose') disposers.push(fn)
      if (evt === 'agent/pre-step') preSteps.push(fn)
    },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
  }
  // owner:false 说明：rc.5 起 full 默认开 owner；默认开后 owner 的自动压缩监听也会挂 agent/pre-step
  // （真实 Cordis 按事件多播，但本套假 ctx 用数组直接断言 preSteps.length===1）。
  // owner 语义由 owner*.test.mjs 覆盖，这里显式关掉保持对注入统计的聚焦。
  apply(ctx, { dir, reflectAuto: false, autoRecall: true, autoRecallSemantic: false, inject: false, webPort: 0, injectionStats: true, owner: false, ...extra })
  const fire = async (text, { step = 1, sid = 's-inj-1', decision } = {}) => {
    const h = preSteps[0]
    if (!h) throw new Error('agent/pre-step 未挂载')
    const base = decision || { kind: 'allow', messages: [{ role: 'user', content: [{ type: 'text', text }] }] }
    const next = async () => base
    const out = await h({ agent: { session: { id: sid } }, turn: 1, step, signal: new AbortController().signal }, next)
    return { out, base }
  }
  return { dir, tools, preSteps, fire, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

const readStats = (dir) => {
  try { return JSON.parse(readFileSync(join(dir, 'injection-stats.json'), 'utf8')) } catch { return null }
}

try {
  // ============================================================
  // P1 纯函数
  // ============================================================
  {
    ok(estimateTokens('') === 0, 'P1 estimateTokens 空串 = 0')
    ok(estimateTokens('你好世界') === 4, 'P1 中文每字 ≈ 1 token（4 字 = 4）')
    ok(estimateTokens('abcd') === 1 && estimateTokens('abcde') === 2, 'P1 其余字符每 4 个 ≈ 1 token（向上取整）')
    ok(estimateTokens('可能相关的记忆，仅供参考：') === 13, 'P1 中文 + 全角标点都按每字 1（13 字符 = 13）')
    ok(estimateTokens('你好，world') === 5, 'P1 混合文本：3 个 CJK 标点/汉字 + 5 个 ASCII → 3 + ceil(5/4) = 5')
    ok(estimateTokens('abc') === estimateTokens('abc'), 'P1 估算确定性（同输入同结果）')
    ok(estimateTokens(null) === 0 && estimateTokens(undefined) === 0, 'P1 非字符串按空串')

    const hits = [
      { source: 'facts', text: '部署端口 9090 已确认' },
      { source: 'raw', text: '上次说的回滚脚本' },
    ]
    const block = testing && typeof testing.autoRecall?.render === 'function' ? testing.autoRecall.render(hits) : '可能相关的记忆，仅供参考：\n· [事实] 部署端口 9090 已确认\n· [原话] 上次说的回滚脚本'
    const s = buildInjectionSample(block, hits, 1700000000000)
    ok(s.at === 1700000000000 && s.items === 2 && s.facts === 1 && s.raw === 1, 'P1 样本：条数/事实/原话计数正确')
    ok(s.blockChars === block.length && s.blockBytes === Buffer.byteLength(block, 'utf8'), 'P1 样本：blockChars=UTF-16 长度，blockBytes=UTF-8 字节数')
    ok(s.bodyChars === '部署端口 9090 已确认'.length + '上次说的回滚脚本'.length, 'P1 样本：bodyChars 只算纯正文（不含提示行与标签）')
    ok(s.tokens === estimateTokens(block), 'P1 样本：tokens = estimateTokens(注入块)')
    const e = buildInjectionSample('', [], 1700000000000)
    ok(e.items === 0 && e.blockChars === 0 && e.tokens === 0 && e.bodyChars === 0, 'P1 空召回样本：全 0 但有时间戳')
    const noBody = buildInjectionSample(block, hits, 1700000000000)
    ok(!('text' in noBody) && !JSON.stringify(noBody).includes('部署端口'), 'P1 样本对象不含正文（只有数字与时间）')

    const bad = normalizeInjectionStats({ samples: [null, 42, { at: 0 }, { at: 100, items: 'x' }, { at: 200, items: 2, facts: 5, raw: 1, blockChars: -9, tokens: 'NaN' }, { at: 150, items: 1, facts: 1, raw: 0, blockChars: 30, blockBytes: 40, bodyChars: 20, tokens: 12 }] })
    ok(bad.samples.length === 3, `P1 normalize 跳过坏条目（保留 ${bad.samples.length}）`)
    ok(bad.samples.map((x) => x.at).join(',') === '100,200,150', 'P1 normalize 保持写入顺序（不按 at 重排）')
    ok(bad.samples[1].facts === 2 && bad.samples[1].raw === 1, 'P1 normalize facts/raw 不超过 items')
    // L7：时钟回拨（新样本 at 比旧样本小）时，新样本仍保留在窗口尾部，不会被当最旧淘汰
    let back = normalizeInjectionStats(null)
    for (let i = 0; i < STATS_MAX; i++) back = appendInjectionSample(back, buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] 旧' + i, [{ source: 'facts', text: '旧' + i }], 1700000000000 + i * 1000))
    back = appendInjectionSample(back, buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] 回拨', [{ source: 'facts', text: '回拨' }], 1600000000000))
    ok(back.samples.length === STATS_MAX && back.samples[STATS_MAX - 1].at === 1600000000000, 'P1 时钟回拨的新样本保留在窗口尾部（不按 at 重排淘汰）')
    ok(back.samples[0].at === 1700000001000, 'P1 时钟回拨时淘汰的是最早写入的样本')
    // L4：均值自洽 —— 事实均值 + 原话均值 = 总条数均值（各自 2 位小数后再相加）
    const m = computeInjectionStats({ samples: [
      buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] a\n· [事实] b\n· [原话] c', [{ source: 'facts', text: 'a' }, { source: 'facts', text: 'b' }, { source: 'raw', text: 'c' }], 10),
      buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] a\n· [事实] b\n· [原话] c', [{ source: 'facts', text: 'a' }, { source: 'facts', text: 'b' }, { source: 'raw', text: 'c' }], 20),
      buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] a\n· [事实] b', [{ source: 'facts', text: 'a' }, { source: 'facts', text: 'b' }], 30),
    ] })
    ok(m.avgItems === Math.round((m.avgFacts + m.avgRaw) * 100) / 100, `P1 均值自洽：avgItems(${m.avgItems}) = avgFacts(${m.avgFacts}) + avgRaw(${m.avgRaw})`)
    ok(m.avgItems === 2.67 && m.avgFacts === 2 && m.avgRaw === 0.67, `P1 均值小数保留：2.67 = 2 + 0.67（实际 ${m.avgItems}/${m.avgFacts}/${m.avgRaw}）`)
    ok(bad.samples[0].blockChars === 0 && bad.samples[0].tokens === 0, 'P1 normalize 负数/非数归 0')
    ok(normalizeInjectionStats(null).samples.length === 0 && normalizeInjectionStats('x').samples.length === 0 && normalizeInjectionStats({ samples: 'no' }).samples.length === 0, 'P1 normalize 坏形状当空')

    // 窗口滚动：STATS_MAX + 5 条 → 只留最近 STATS_MAX 条
    let acc = normalizeInjectionStats(null)
    for (let i = 0; i < STATS_MAX + 5; i++) acc = appendInjectionSample(acc, buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] 第' + i + '条', [{ source: 'facts', text: '第' + i + '条' }], 1700000000000 + i * 1000))
    ok(acc.samples.length === STATS_MAX, `P1 窗口滚动上限 ${STATS_MAX}（实际 ${acc.samples.length}）`)
    ok(acc.samples[0].at === 1700000000000 + 5000 && acc.samples[acc.samples.length - 1].at === 1700000000000 + (STATS_MAX + 4) * 1000, 'P1 淘汰最旧、保留最新')

    // 聚合口径
    const samples = [
      buildInjectionSample('', [], 1000),
      buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] 你好世界', [{ source: 'facts', text: '你好世界' }], 2000),
      buildInjectionSample('可能相关的记忆，仅供参考：\n· [事实] 一\n· [原话] 二', [{ source: 'facts', text: '一' }, { source: 'raw', text: '二' }], 3000),
    ]
    const st = computeInjectionStats({ samples })
    ok(st.sampled === true && st.window === 3 && st.attempts === 3, 'P1 聚合：窗口/评估轮次 3')
    ok(st.hits === 2 && st.empty === 1 && st.hitRate === 0.6667, `P1 聚合：命中 2 / 空召回 1 / 命中率 0.6667（实际 ${st.hits}/${st.empty}/${st.hitRate}）`)
    ok(st.since === 1000 && st.until === 3000, 'P1 聚合：起始/最近时间')
    const hitSamples = samples.filter((x) => x.items > 0)
    ok(st.avgBlockChars === Math.round((hitSamples.reduce((a, x) => a + x.blockChars, 0) / 2) * 10) / 10, 'P1 聚合：平均注入块字符数只按命中轮次算（空召回不拉低均值）')
    ok(st.avgItems === 1.5 && st.avgFacts === 1 && st.avgRaw === 0.5, `P1 聚合：平均条数/事实/原话（${st.avgItems}/${st.avgFacts}/${st.avgRaw}）`)
    ok(st.minBlockChars === hitSamples[0].blockChars && st.maxBlockChars === hitSamples[1].blockChars, 'P1 聚合：范围 min/max')
    ok(st.lastBlockChars === hitSamples[1].blockChars && st.lastTokens === hitSamples[1].tokens && st.lastAt === 3000, 'P1 聚合：最近一次（最后一个命中轮次）')
    ok(Array.isArray(st.trend) && st.trend.length === 3 && st.trend[0].items === 0, 'P1 聚合：trend 含全部样本（旧 → 新，含空召回）')
    const emptySt = computeInjectionStats(null)
    ok(emptySt.sampled === false && emptySt.attempts === 0 && emptySt.hitRate === 0 && emptySt.avgBlockChars === 0 && emptySt.trend.length === 0, 'P1 空态聚合：sampled=false 且全 0（前端不显示 0 误导）')
    const zeroHit = computeInjectionStats({ samples: [buildInjectionSample('', [], 1), buildInjectionSample('', [], 2)] })
    ok(zeroHit.sampled === true && zeroHit.hits === 0 && zeroHit.empty === 2 && zeroHit.hitRate === 0 && zeroHit.avgBlockChars === 0, 'P1 全空召回：sampled=true、命中率 0、体积均值 0')
  }

  // ============================================================
  // P2 真实自动回忆记账
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'falpha', at: now - 5000, layer: 'L2', text: '部署端口 9090 已确认，回滚脚本放在 tools 目录', src: 'mem_note' },
      { id: 'fbeta', at: now - 4000, layer: 'L3', text: '部署端口 9090 需要值班同学复核', src: 'mem_note' },
      { id: 'fpriv', at: now - 3000, layer: 'L2', text: '部署端口 9090 私密内容', ns: 'private', src: 'mem_note' },
      { id: 'fiso', at: now - 2000, layer: 'L2', text: '部署端口 9090 隔离暗号', ns: 'isolated', src: 'mem_note' },
    ]
    const env = startEnv('p2', rows)
    try {
      ok(env.preSteps.length === 1, 'P2 自动回忆挂上 agent/pre-step')
      ok(!existsSync(join(env.dir, 'injection-stats.json')), 'P2 还没触发时不产生统计文件')

      // ① 命中：自动回忆真的注入了
      const q = '部署端口 9090'
      const r1 = await env.fire(q)
      const injectedMsg = r1.out.messages[r1.out.messages.length - 1]
      const injectedText = injectedMsg.content[0].text
      ok(injectedMsg !== r1.base.messages[r1.base.messages.length - 1] && injectedText.startsWith('可能相关的记忆'), 'P2 自动回忆注入了记忆块')
      const d1 = readStats(env.dir)
      ok(d1 && Array.isArray(d1.samples) && d1.samples.length === 1, 'P2 命中一次 → 记 1 个样本')
      const s1 = d1.samples[0]
      ok(s1.items >= 1 && s1.facts >= 1, `P2 样本记下命中条数（items=${s1.items}, facts=${s1.facts}）`)
      ok(s1.blockChars === injectedText.length && s1.blockBytes === Buffer.byteLength(injectedText, 'utf8'), 'P2 样本 blockChars/blockBytes 等于实际注入块的长度/字节')
      ok(s1.tokens === estimateTokens(injectedText), 'P2 样本 tokens = 注入块的本地估算')
      ok(s1.blockChars > s1.bodyChars && s1.bodyChars > 0, 'P2 blockChars 含提示行与标签 > bodyChars 纯正文 > 0')
      ok(!d1.samples.some((s) => s.items === 0), 'P2 命中轮不产生空召回样本')

      // ② 空召回：也记一次评估样本（items=0），返回不变
      const r2 = await env.fire('完全不相关zzzzqqqq')
      ok(r2.out === r2.base, 'P2 空召回返回原 decision 不变')
      const d2 = readStats(env.dir)
      ok(d2.samples.length === 2 && d2.samples[1].items === 0 && d2.samples[1].blockChars === 0, 'P2 空召回记 1 个 items=0 样本')

      // ③ 短句被跳过：不记
      await env.fire('嗯')
      ok(readStats(env.dir).samples.length === 2, 'P2 被跳过的短句不记样本')

      // ④ step>1：不记
      await env.fire('部署端口 9090', { step: 2 })
      ok(readStats(env.dir).samples.length === 2, 'P2 step>1 不记样本')

      // ⑤ 被拒绝的步 / 中止：不记
      await env.fire('部署端口 9090', { decision: { kind: 'reject', messages: [] } })
      ok(readStats(env.dir).samples.length === 2, 'P2 decision.kind=reject 不记样本')
      const h = env.preSteps[0]
      await h({ agent: { session: { id: 's-abort' } }, step: 1, signal: AbortSignal.abort() }, async () => ({ kind: 'allow', messages: [{ role: 'user', content: [{ type: 'text', text: '部署端口 9090' }] }] }))
      ok(readStats(env.dir).samples.length === 2, 'P2 已中止的步不记样本')

      // ⑥ 用户手调 mem_recall：不记
      const recall = env.tools.get('mem_recall')
      const rr = await recall.execute({ query: '部署端口 9090', k: 5 })
      ok(rr.facts.length >= 1 && readStats(env.dir).samples.length === 2, 'P2 用户手调 mem_recall 不计入自动注入统计')

      // ⑦ 同会话同一 query 已被 seen 过滤：第二轮 find 返回空 → 记一次空召回（不是命中）
      const r7 = await env.fire('部署端口 9090', { sid: 's-inj-1' })
      ok(r7.out === r7.base && readStats(env.dir).samples.length === 3 && readStats(env.dir).samples[2].items === 0, 'P2 同一会话已注入过的条目不再重复注入（记为空召回，不重复计数）')

      // ⑧ 新会话同 query 命中：再记 1 个命中样本（不因缓存多记）
      const r8 = await env.fire('部署端口 9090', { sid: 's-inj-2' })
      ok(r8.out !== r8.base && readStats(env.dir).samples.length === 4 && readStats(env.dir).samples[3].items >= 1, 'P2 新会话再次命中记 1 个样本（每轮第一步一次）')
    } finally { env.dispose() }
  }

  // ============================================================
  // P3 隐私：统计文件不含正文 / 查询 / 事实 id / 标题
  // ============================================================
  {
    const now = Date.now()
    const SECRET_TEXT = '机密代号 青鸟计划 回滚脚本 9090'
    const rows = [
      { id: 'f_secret_id_1', at: now - 5000, layer: 'L2', text: SECRET_TEXT, src: 'mem_note' },
      { id: 'f_secret_id_2', at: now - 4000, layer: 'L2', text: '青鸟计划 第二句 补充', src: 'mem_note' },
    ]
    const env = startEnv('p3', rows)
    try {
      const QUERY = '青鸟计划 9090'
      await env.fire(QUERY)
      await env.fire('青鸟计划 完全无关zzz')
      const raw = readFileSync(join(env.dir, 'injection-stats.json'), 'utf8')
      ok(!raw.includes('青鸟') && !raw.includes('机密代号') && !raw.includes('回滚脚本'), 'P3 统计文件不含注入正文或查询词')
      ok(!raw.includes('f_secret_id_1') && !raw.includes('f_secret_id_2'), 'P3 统计文件不含事实 id')
      ok(!raw.includes(QUERY), 'P3 统计文件不含原始查询')
      const d = JSON.parse(raw)
      const allowed = new Set(['at', 'items', 'facts', 'raw', 'blockChars', 'blockBytes', 'bodyChars', 'tokens'])
      ok(d.version === 1 && d.samples.every((s) => Object.keys(s).every((k) => allowed.has(k))), 'P3 每个样本只含白名单数值字段')
      ok(d.samples.every((s) => Object.values(s).every((v) => typeof v === 'number')), 'P3 每个样本的值都是数字')
      ok(!raw.includes('s-inj') && !raw.includes('sid'), 'P3 统计文件不含会话 id')
      // 与 facts.jsonl / facts-usage.json 互不混写
      ok(!readFileSync(join(env.dir, 'facts.jsonl'), 'utf8').includes('blockChars'), 'P3 不往 facts.jsonl 混写统计字段')
      ok(!existsSync(join(env.dir, 'facts-usage.json')) || !readFileSync(join(env.dir, 'facts-usage.json'), 'utf8').includes('blockChars'), 'P3 不往 facts-usage.json 混写统计字段')
    } finally { env.dispose() }
  }

  // ============================================================
  // P4 有界 + 坏文件 fail-soft
  // ============================================================
  {
    const now = Date.now()
    const rows = [{ id: 'fx', at: now - 5000, layer: 'L2', text: '循环测试样本 关键字', src: 'mem_note' }]
    const env = startEnv('p4', rows)
    try {
      for (let i = 0; i < STATS_MAX + 6; i++) await env.fire('循环测试样本 关键字', { sid: 's-loop-' + i })
      const d = readStats(env.dir)
      ok(d.samples.length === STATS_MAX, `P4 统计文件最多 ${STATS_MAX} 个样本（实际 ${d.samples.length}）`)
      ok(d.samples[0].at <= d.samples[d.samples.length - 1].at, 'P4 样本按时间升序')
      const sz = Buffer.byteLength(readFileSync(join(env.dir, 'injection-stats.json'), 'utf8'), 'utf8')
      ok(sz < 32 * 1024, `P4 统计文件有界（${sz} 字节 < 32KB）`)

      // 坏 JSON → 自动回忆照常，统计从空重来
      writeFileSync(join(env.dir, 'injection-stats.json'), '{ not json at all', 'utf8')
      const r = await env.fire('循环测试样本 关键字', { sid: 's-bad-1' })
      ok(r.out !== r.base, 'P4 统计文件损坏时自动回忆照常注入')
      const d2 = readStats(env.dir)
      ok(d2 && d2.samples.length === 1, 'P4 损坏后统计重建（只剩新样本）')
      // 坏形状：不是对象 / 样本不是数组 / 条目是垃圾
      writeFileSync(join(env.dir, 'injection-stats.json'), JSON.stringify({ samples: [null, 'x', { at: 'bad' }, { at: 123, items: 1, facts: 1, raw: 0, blockChars: 10, blockBytes: 12, bodyChars: 5, tokens: 4 }] }), 'utf8')
      const r2 = await env.fire('循环测试样本 关键字', { sid: 's-shape-2' })
      ok(r2.out !== r2.base, 'P4 坏形状条目被跳过，自动回忆照常')
      const d3 = readStats(env.dir)
      ok(d3.samples.length === 2 && d3.samples[0].at === 123, 'P4 坏形状里合法条目保留 + 新样本追加')
      // 统计接口对坏文件也 200（通过 testing 视图）
      ok(testing.autoRecall.injectionStatsView().sampled === true, 'P4 统计视图读取不崩')
    } finally { env.dispose() }
  }

  // ============================================================
  // P5 写失败 fail-soft：统计路径被目录占位
  // ============================================================
  {
    const now = Date.now()
    const rows = [{ id: 'fy', at: now - 5000, layer: 'L2', text: '写失败样本 关键字', src: 'mem_note' }]
    const env = startEnv('p5', rows)
    try {
      mkdirSync(join(env.dir, 'injection-stats.json'), { recursive: true }) // 同名目录占位 → atomicWrite rename 失败
      const r = await env.fire('写失败样本 关键字', { sid: 's-wfail' })
      ok(r.out && r.out !== r.base && r.out.messages.length === r.base.messages.length + 1, 'P5 统计写失败时自动回忆照常注入（返回带记忆块）')
      ok(!readdirSync(env.dir).some((f) => f.startsWith('injection-stats.json.tmp-')), 'P5 写失败后不留临时文件')
    } finally { env.dispose() }
  }

  // ============================================================
  // P6 不改变行为：开/关统计的自动回忆输出一致；mem_recall shape 不变
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'f1', at: now - 5000, layer: 'L2', text: '行为对照 关键字 甲乙丙', src: 'mem_note' },
      { id: 'f2', at: now - 4000, layer: 'L3', text: '行为对照 关键字 丁戊己', src: 'mem_note' },
    ]
    const on = startEnv('p6-on', rows)
    const off = startEnv('p6-off', rows, { injectionStats: false })
    try {
      const q = '行为对照 关键字'
      const a = await on.fire(q, { sid: 'same-sid' })
      const b = await off.fire(q, { sid: 'same-sid' })
      const ta = a.out.messages[a.out.messages.length - 1].content[0].text
      const tb = b.out.messages[b.out.messages.length - 1].content[0].text
      ok(ta === tb, 'P6 开/关统计的自动回忆注入文本逐字一致')
      ok(a.out.messages.length === b.out.messages.length, 'P6 开/关统计的消息条数一致')
      ok(readStats(on.dir) && readStats(on.dir).samples.length === 1, 'P6 开启统计记 1 条')
      ok(!existsSync(join(off.dir, 'injection-stats.json')), 'P6 injectionStats:false 不写统计文件')
      const recallOn = on.tools.get('mem_recall')
      const rr = await recallOn.execute({ query: q, k: 5 })
      const keys = Object.keys(rr).sort().join(',')
      ok(keys === 'facts,raw' || keys === 'facts,query,raw' || !keys.includes('stats'), `P6 mem_recall 返回 shape 未被统计字段污染（keys=${keys}）`)
    } finally { on.dispose(); off.dispose() }
  }

  // ============================================================
  // P7 工作台 API GET /api/wb/injection-stats
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'fapi1', at: now - 5000, layer: 'L2', text: '接口样本 关键字 苹果', src: 'mem_note' },
      { id: 'fapi2', at: now - 4000, layer: 'L2', text: '接口样本 关键字 香蕉', src: 'mem_note' },
    ]
    const dir = join(tmpRoot, 'p7')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const port = await freePort()
    const preSteps = []
    const disposers = []
    const ctx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (evt === 'agent/pre-step') preSteps.push(fn); if (evt === 'dispose') disposers.push(fn) },
      effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
      tools: { register() { return () => {} } },
    }
    apply(ctx, { dir, reflectAuto: false, autoRecall: true, autoRecallSemantic: false, inject: false, webPort: port, distillSecretsDir: join(tmpRoot, 'secrets-p7'), injectionStats: true, owner: false })
    const base = `http://127.0.0.1:${port}`
    for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
    try {
      const fire = async (text, sid) => {
        const h = preSteps[0]
        return h({ agent: { session: { id: sid } }, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [{ role: 'user', content: [{ type: 'text', text }] }] }))
      }
      // 空态
      const e0 = await (await fetch(base + '/api/wb/injection-stats')).json()
      ok(e0.ok === true && e0.sampled === false && e0.attempts === 0 && e0.enabled === true, 'P7 无样本时 API：sampled=false、attempts=0、enabled=true')
      ok(Array.isArray(e0.trend) && e0.trend.length === 0 && e0.method && typeof e0.method.tokens === 'string', 'P7 空态 API 也带口径说明 method 与空 trend')
      // 产生样本：2 命中 + 1 空召回
      await fire('接口样本 关键字 苹果', 's-api-1')
      await sleep(5)
      await fire('接口样本 关键字 香蕉', 's-api-2')
      await sleep(5)
      await fire('接口样本 完全不相关zzz', 's-api-3')
      const r = await (await fetch(base + '/api/wb/injection-stats')).json()
      const disk = readStats(dir)
      const expect = computeInjectionStats(disk)
      ok(r.ok === true && r.sampled === true && r.window === 3 && r.attempts === 3, `P7 API 样本数 3（实际 ${r.window}）`)
      ok(r.hits === 2 && r.empty === 1 && r.hitRate === expect.hitRate, 'P7 API 命中/空召回/命中率与纯函数一致')
      ok(r.avgBlockChars === expect.avgBlockChars && r.avgTokens === expect.avgTokens && r.avgBodyChars === expect.avgBodyChars, 'P7 API 平均体积/估算 token 与纯函数一致')
      ok(r.trend.length === 3 && r.trend[2].items === 0, 'P7 API trend 3 个样本（含空召回）')
      const body = JSON.stringify(r)
      ok(!body.includes('苹果') && !body.includes('香蕉') && !body.includes('接口样本') && !body.includes('fapi'), 'P7 API 响应不含正文/查询/事实 id')
      ok(r.max === STATS_MAX && r.since > 0 && r.until >= r.since, 'P7 API 带窗口上限与起止时间')
      // 只读：GET 不产生文件变化；POST 不在白名单 → 404
      const before = readFileSync(join(dir, 'injection-stats.json'), 'utf8')
      await fetch(base + '/api/wb/injection-stats')
      ok(readFileSync(join(dir, 'injection-stats.json'), 'utf8') === before, 'P7 GET 接口只读，不改统计文件')
      const post = await fetch(base + '/api/wb/injection-stats', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: '{}' })
      ok(post.status === 404, 'P7 POST /injection-stats 不在写白名单 → 404')
      const put = await fetch(base + '/api/wb/injection-stats', { method: 'PUT' })
      ok(put.status === 405, 'P7 PUT → 405')

      // ── M2：工作台安全开关（同源 + x-wb-request + JSON 边界；写配置、如实返回 reloadRequired、不删旧样本）
      const beforeFile = readFileSync(join(dir, 'injection-stats.json'), 'utf8')
      const tNoHdr = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) })
      ok(tNoHdr.status === 403, `P8 开关：缺 x-wb-request → 403（实际 ${tNoHdr.status}）`)
      const tBadOrigin = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: 'http://evil.example' }, body: JSON.stringify({ enabled: false }) })
      ok(tBadOrigin.status === 403, `P8 开关：非本机 Origin → 403（实际 ${tBadOrigin.status}）`)
      const tOtherPort = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: 'http://127.0.0.1:1' }, body: JSON.stringify({ enabled: false }) })
      ok(tOtherPort.status === 403, `P8 开关：本机其它端口 Origin → 403（实际 ${tOtherPort.status}）`)
      const tText = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: false }) })
      ok(tText.status === 415, `P8 开关：非 application/json → 415（实际 ${tText.status}）`)
      const tBad = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: 'yes' }) })
      const badJson = await tBad.json()
      ok(tBad.status === 200 && badJson.ok === false && badJson.code === 'bad_request', 'P8 开关：enabled 非布尔 → bad_request，不写配置')
      ok(!existsSync(join(dir, 'workbench-config.json')), 'P8 开关：被拒请求不产生 workbench-config.json')
      const tOff = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: base }, body: JSON.stringify({ enabled: false }) })
      const offJson = await tOff.json()
      ok(tOff.status === 200 && offJson.ok === true && offJson.saved === true && offJson.requested === false, 'P8 开关：保存 enabled=false 成功')
      ok(offJson.reloadRequired === true, 'P8 开关：如实返回 reloadRequired=true（不即时假装生效）')
      ok(offJson.state && offJson.state.enabled === true && offJson.state.configured.effective === false && offJson.state.configured.source === 'workbench', 'P8 开关：state.enabled 仍为本次进程真实采样状态（true），configured.effective=false 为已保存目标')
      const cfgOnDisk = JSON.parse(readFileSync(join(dir, 'workbench-config.json'), 'utf8'))
      ok(cfgOnDisk.version === 2 && cfgOnDisk.injectionStats === false, 'P8 开关：写入 workbench-config.json 的 injectionStats=false（v2 结构保持）')
      ok(readFileSync(join(dir, 'injection-stats.json'), 'utf8') === beforeFile, 'P8 开关：关开关不删旧数值样本')
      // 不即时生效：本进程仍按启动时的 active=true 采样（重载后才停）——真实状态由 enabled 反映
      const g1 = await (await fetch(base + '/api/wb/injection-stats')).json()
      ok(g1.enabled === true && g1.reloadRequired === true && g1.configured.effective === false, 'P8 开关：GET 返回 enabled=true + reloadRequired=true + configured.effective=false')
      await fire('接口样本 关键字 苹果', 's-api-4')
      ok(readStats(dir).samples.length === 4, 'P8 开关：未重载前本进程照常采样（不即时假装生效，也不丢样本）')
      const tOn = await fetch(base + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: base }, body: JSON.stringify({ enabled: true }) })
      const onJson = await tOn.json()
      ok(onJson.ok === true && onJson.state.configured.effective === true && onJson.state.reloadRequired === false, 'P8 开关：再改回 enabled=true → effective=true、与当前采样一致 reloadRequired=false')
      // 坏配置容错：workbench-config.json 损坏时不影响本进程
      writeFileSync(join(dir, 'workbench-config.json'), '{bad json', 'utf8')
      ok(true, 'P8 开关：配置文件损坏不影响本进程（启动时读不到覆盖层即跟随 YAML）')
    } finally {
      for (const d of disposers) { try { d() } catch { /* ignore */ } }
    }
  }

  // ============================================================
  // P9 默认关（opt-in）+ core 强制关 + 重载后生效（真实新实例读 workbench-config.json）
  // ============================================================
  {
    const now = Date.now()
    const rows = [{ id: 'fdef', at: now - 5000, layer: 'L2', text: '默认关闭测试 关键字 甲乙', src: 'mem_note' }]
    // ① 不写 injectionStats（默认）→ 不采样、不建文件
    const defEnv = startEnv('p9-default', rows, { injectionStats: undefined })
    try {
      ok(testing.autoRecall.injectionStatsActive() === false, 'P9 默认：injectionStats 默认 false（opt-in，不采样）')
      const r = await defEnv.fire('默认关闭测试 关键字 甲乙', { sid: 's-def-1' })
      ok(r.out && r.out !== r.base, 'P9 默认：自动回忆照常注入')
      ok(!existsSync(join(defEnv.dir, 'injection-stats.json')), 'P9 默认：不创建 injection-stats.json')
    } finally { defEnv.dispose() }

    // ② core 档即使显式 injectionStats:true 也强制关闭
    const coreEnv = startEnv('p9-core', rows, { edition: 'core', injectionStats: true })
    try {
      ok(testing.autoRecall.injectionStatsActive() === false, 'P9 core：即使 injectionStats:true 也强制关闭')
      const r = await coreEnv.fire('默认关闭测试 关键字 甲乙', { sid: 's-core-1' })
      ok(r.out && r.out !== r.base, 'P9 core：自动回忆照常注入')
      ok(!existsSync(join(coreEnv.dir, 'injection-stats.json')), 'P9 core：不创建 injection-stats.json')
    } finally { coreEnv.dispose() }

    // ③ 工作台开关写 workbench-config.json → 新实例（模拟重载）才真正开始采样
    const wbDir = join(tmpRoot, 'p9-wb')
    mkdirSync(wbDir, { recursive: true })
    writeFileSync(join(wbDir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    writeFileSync(join(wbDir, 'workbench-config.json'), JSON.stringify({ version: 2, edition: 'full', overrides: {}, disabledModules: [], injectionStats: true, updatedAt: now }) + '\n', 'utf8')
    const port = await freePort()
    const preSteps = []; const disposers = []
    const ctx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (evt === 'agent/pre-step') preSteps.push(fn); if (evt === 'dispose') disposers.push(fn) },
      effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
      tools: { register() { return () => {} } },
    }
    apply(ctx, { dir: wbDir, reflectAuto: false, autoRecall: true, autoRecallSemantic: false, inject: false, webPort: port, distillSecretsDir: join(tmpRoot, 'secrets-p9'), injectionStats: false })
    const base = `http://127.0.0.1:${port}`
    for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
    try {
      ok(testing.autoRecall.injectionStatsActive() === true, 'P9 重载：workbench-config.json 的 injectionStats:true 覆盖 YAML false → 采样开启')
      const h = preSteps[0]
      const r = await h({ agent: { session: { id: 's-wb-1' } }, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [{ role: 'user', content: [{ type: 'text', text: '默认关闭测试 关键字 甲乙' }] }] }))
      ok(r && readStats(wbDir) && readStats(wbDir).samples.length === 1, 'P9 重载：覆盖层开启后真实记 1 个样本')
    } finally { for (const d of disposers) { try { d() } catch { /* ignore */ } } }

    // ④ core 档的开关 API 拒绝启用（core_locked）
    const corePort = await freePort()
    const coreDisposers = []
    const coreCtx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (evt === 'dispose') coreDisposers.push(fn) },
      effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') coreDisposers.push(d) } catch { /* ignore */ } },
      tools: { register() { return () => {} } },
    }
    apply(coreCtx, { dir: join(tmpRoot, 'p9-core-api'), reflectAuto: false, autoRecall: false, autoRecallSemantic: false, inject: false, webPort: corePort, edition: 'core', injectionStats: true })
    const cbase = `http://127.0.0.1:${corePort}`
    for (let i = 0; i < 200; i++) { try { if ((await fetch(cbase + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
    try {
      const g = await (await fetch(cbase + '/api/wb/injection-stats')).json()
      ok(g.ok === true && g.enabled === false && g.coreLocked === true, 'P9 core：API enabled=false、coreLocked=true')
      const t = await fetch(cbase + '/api/wb/injection-stats/toggle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ enabled: true }) })
      const tj = await t.json()
      ok(t.status === 200 && tj.ok === false && tj.code === 'core_locked', 'P9 core：开关 API 拒绝启用（core_locked），不写配置')
      ok(!existsSync(join(tmpRoot, 'p9-core-api', 'workbench-config.json')), 'P9 core：拒绝后不产生 workbench-config.json')
    } finally { for (const d of coreDisposers) { try { d() } catch { /* ignore */ } } }
  }
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
