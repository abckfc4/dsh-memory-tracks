/**
 * 使用反馈校准测试（v1.2 usefulness feedback）：临时目录 + 假 ctx，不联网、不碰真实数据。
 * 覆盖：
 *   1. 纯函数：公式、无反馈恰为 1.0、上下界 [0.9, 1.1]、负数/非数按 0、hits 不参与、旧字段合并、舍入
 *   2. mem_recall：冷启动顺序与改动前一致（无反馈时 factor=1 且稳定）；正反馈提升、负反馈降位；
 *      有界（+10% 不会越过明显更高的分）；不相关/被取代/过期/审计不过/私密未授权候选不会因正反馈进入
 *   3. mem_glance：负反馈不减少返回条数、不改准入、不剔除；只重排 kept；带可选 factor 解释字段
 *   4. 数据来源：facts-usage.json 与事实行内旧字段都读；损坏 JSON / 负数 / 字符串安全按 0；
 *      mem_recall_used 写入后下一次召回立即读到（缓存刷新）；清空使用记录恢复原序
 *   5. 工作台 API：/api/wb/facts/detail 的 calibration 数值与纯函数一致，不泄露 usedNote 原文
 */
import { apply } from '../index.js'
import {
  usefulnessCalibration, usefulnessFactor, calibratedScore, rerankByUsefulness, safeCount,
} from '../lib/usefulness.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

const tmpRoot = mkdtempSync(join(tmpdir(), 'usefulness-test-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口：临时端口偶发落到这些端口会让 fetch 直接报 bad port
const freePort = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const s = createServer()
    await new Promise((res) => s.listen(0, '127.0.0.1', res))
    const port = s.address().port
    await new Promise((res) => s.close(res))
    if (!BAD_PORTS.has(port)) return port
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}
const makeCtx = () => {
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on() {},
    effect() {},
    tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
  }
  return { ctx, tools }
}
const startEnv = async (dir, opts = {}) => {
  const port = await freePort()
  const { ctx, tools } = makeCtx()
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, ...opts })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ }
    await sleep(30)
  }
  const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
  return { ctx, tools, base, getJson }
}

try {
  // ============================================================
  // 1. 纯函数
  // ============================================================
  {
    const cold = usefulnessCalibration({}, {})
    ok(cold.usedOk === 0 && cold.usedMiss === 0 && cold.evidenceTotal === 0, '纯函数：无反馈计数为 0')
    ok(cold.utility === 0.5 && cold.factor === 1, `纯函数：无反馈 utility=0.5、factor 恰为 1（实际 ${cold.utility}/${cold.factor}）`)
    ok(usefulnessFactor({}, {}) === 1, '纯函数：usefulnessFactor 无反馈恰为 1')

    const two = usefulnessCalibration({}, { usedOk: 2, usedMiss: 0 })
    ok(near(two.utility, 0.6667) && near(two.factor, 1.0333), `纯函数：ok=2 → utility≈0.6667、factor≈1.0333（实际 ${two.utility}/${two.factor}）`)
    ok(two.evidenceTotal === 2, '纯函数：evidenceTotal = ok + miss')

    // 极大正负反馈仍不超过 [0.9, 1.1]
    const bigOk = usefulnessCalibration({}, { usedOk: 100000, usedMiss: 0 })
    const bigMiss = usefulnessCalibration({}, { usedOk: 0, usedMiss: 100000 })
    ok(bigOk.factor <= 1.1 && bigMiss.factor >= 0.9, `纯函数：极大反馈仍在 [0.9,1.1]（${bigMiss.factor} ~ ${bigOk.factor}）`)
    ok(bigOk.factor > 1 && bigMiss.factor < 1, '纯函数：正反馈 >1、负反馈 <1')
    let bounded = true
    for (let i = 0; i < 200; i++) {
      const c = usefulnessCalibration({}, { usedOk: i * 37, usedMiss: (i * 13) % 97 })
      if (c.factor < 0.9 || c.factor > 1.1) bounded = false
    }
    ok(bounded, '纯函数：200 组随机计数 factor 全部落在 [0.9,1.1]')

    // 负数、非数、NaN、字符串按 0
    const bad = usefulnessCalibration({ usedOk: -5, usedMiss: 'x' }, { usedOk: NaN, usedMiss: -3 })
    ok(bad.usedOk === 0 && bad.usedMiss === 0 && bad.factor === 1, '纯函数：负数/非数/NaN/字符串按 0，factor=1')
    const bad2 = usefulnessCalibration({ usedOk: Infinity, usedMiss: '7' }, { usedOk: null, usedMiss: undefined })
    ok(bad2.usedOk === 0 && bad2.usedMiss === 0, '纯函数：Infinity/字符串数字/null 均按 0（不做隐式转换）')
    ok(safeCount(3) === 3 && safeCount(-1) === 0 && safeCount('3') === 0, 'safeCount：只认正有限数')

    // hits 再高都不影响系数
    const withHits = usefulnessCalibration({ hits: 9999 }, { hits: 9999, usedOk: 0, usedMiss: 0 })
    ok(withHits.factor === 1, '纯函数：hits 再高都不影响系数（仍为 1）')
    ok(usefulnessCalibration({ hits: 9999 }, { hits: 9999, usedOk: 1 }).factor === usefulnessCalibration({}, { usedOk: 1 }).factor, '纯函数：有无 hits 的相同反馈系数一致')

    // 旧版行内字段与 facts-usage 记录合并
    const legacy = usefulnessCalibration({ usedOk: 1, usedMiss: 2 }, { usedOk: 2, usedMiss: 1 })
    ok(legacy.usedOk === 3 && legacy.usedMiss === 3 && legacy.evidenceTotal === 6, '纯函数：行内旧字段与 usage 记录合并计数')
    ok(near(legacy.utility, 0.5) && legacy.factor === 1, '纯函数：3 对 3 回到中性 0.5/1.0')
    const legacyOnly = usefulnessCalibration({ usedOk: 2, usedMiss: 0 }, {})
    ok(legacyOnly.factor === two.factor, '纯函数：仅行内旧字段时与 usage 同公式')

    // calibratedScore：factor=1 原样返回；非法 factor 按 1
    ok(calibratedScore(0.123456, 1) === 0.123456, 'calibratedScore：factor=1 原样返回')
    ok(calibratedScore(0.5, undefined) === 0.5 && calibratedScore(0.5, NaN) === 0.5, 'calibratedScore：非法 factor 按 1')
    ok(near(calibratedScore(0.5, 1.1), 0.55), 'calibratedScore：rawScore × factor')

    // rerankByUsefulness：稳定、不改入参
    const arr = [{ id: 'a', rawScore: 1, factor: 1 }, { id: 'b', rawScore: 1, factor: 1 }, { id: 'c', rawScore: 0.9, factor: 1.1 }]
    const out = rerankByUsefulness(arr)
    ok(out.map((x) => x.id).join(',') === 'a,b,c', `rerank：同分保持原序、+10% 不越过明显更高分（${out.map((x) => x.id).join(',')}）`)
    ok(arr.map((x) => x.id).join(',') === 'a,b,c', 'rerank：不修改入参数组')
    const tie = rerankByUsefulness([{ id: 'a', rawScore: 1, factor: 1 }, { id: 'b', rawScore: 1, factor: 1.1 }])
    ok(tie.map((x) => x.id).join(',') === 'b,a', 'rerank：同分时正反馈者排前')
  }

  // ============================================================
  // 2. mem_recall：冷启动 / 正负反馈 / 边界 / 过滤
  // ============================================================
  {
    const dir = join(tmpRoot, 'recall')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    // 两条完全同文的有效事实：原始分相同，原序按 facts.jsonl 行序（fa 在前）
    const base = [
      { id: 'fa', at: now - 5000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      { id: 'fb', at: now - 4000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      // 分数明显更高的一条：即使另一条有正反馈也不该被越过（±10% 有界）
      { id: 'fhi', at: now - 3000, layer: 'L2', text: '部署端口 9090', src: 'mem_note' },
      // 不相关 / 被取代 / 过期 / 审计不过 / 私密（未授权）——即使给正反馈也不能进入
      { id: 'firr', at: now - 2000, layer: 'L2', text: '周末去爬山看日出', src: 'mem_note' },
      { id: 'fold', at: now - 2000, layer: 'L2', text: '部署端口 9090 旧结论', src: 'mem_note' },
      { id: 'fnew', at: now - 1900, layer: 'L2', text: '部署端口 9090 新结论', supersedes: 'fold', src: 'mem_note' },
      { id: 'fexp', at: now - 1800, layer: 'L2', text: '部署端口 9090 已过期', expired: true, src: 'mem_note' },
      { id: 'faudit', at: now - 1700, layer: 'L2', text: '部署端口 9090 审计不过', audit: 'no', src: 'mem_note' },
      { id: 'fpriv', at: now - 1600, layer: 'L2', text: '部署端口 9090 私密内容', ns: 'private', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), base.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const env = await startEnv(dir)
    const recall = env.tools.get('mem_recall')
    const used = env.tools.get('mem_recall_used')

    // 冷启动：无 feedback 时与改动前一致（fa 在 fb 前，fhi 第一）
    const cold = await recall.execute({ query: '部署端口 9090', k: 10 })
    const coldIds = cold.facts.map((f) => f.id)
    ok(coldIds[0] === 'fhi' && coldIds.indexOf('fa') < coldIds.indexOf('fb'), `冷启动：无反馈顺序保持原样（${coldIds.join(',')}）`)
    ok(coldIds.length === 4 && !coldIds.includes('fold') && !coldIds.includes('fexp') && !coldIds.includes('faudit') && !coldIds.includes('fpriv'), '冷启动：被取代/过期/审计不过/私密候选不返回')

    // 给 fb 正反馈：下一次召回 fb 升到 fa 前
    const w1 = await used.execute({ ids: ['fb'], ok: true, note: '这条帮上了' })
    ok(w1.n === 1 && w1.ok === true, 'mem_recall_used 写入正反馈')
    const warm = await recall.execute({ query: '部署端口 9090', k: 10 })
    const warmIds = warm.facts.map((f) => f.id)
    ok(warmIds[0] === 'fhi', `有界：+10% 正反馈不越过明显更高分的 fhi（${warmIds.join(',')}）`)
    ok(warmIds.indexOf('fb') < warmIds.indexOf('fa'), `正反馈：fb 在两条同分候选中提升到 fa 前（${warmIds.join(',')}）`)
    ok(warmIds.length === coldIds.length, '正反馈不改变返回条数')

    // 再给 fa 一次负反馈：fa 继续在 fb 后（不剔除）
    await used.execute({ ids: ['fa'], ok: false })
    const warm2 = await recall.execute({ query: '部署端口 9090', k: 10 })
    const w2 = warm2.facts.map((f) => f.id)
    ok(w2.includes('fa') && w2.indexOf('fb') < w2.indexOf('fa'), `负反馈：fa 只降位、不被剔除（${w2.join(',')}）`)
    ok(w2.length === 4, '负反馈不减少返回条数')

    // 负反馈与正反馈对调：fa 正反馈多、fb 负反馈多 → fa 在前
    for (let i = 0; i < 3; i++) await used.execute({ ids: ['fa'], ok: true })
    for (let i = 0; i < 3; i++) await used.execute({ ids: ['fb'], ok: false })
    const warm3 = await recall.execute({ query: '部署端口 9090', k: 10 })
    const w3 = warm3.facts.map((f) => f.id)
    ok(w3.indexOf('fa') < w3.indexOf('fb'), `正负反馈方向正确：fa 回到 fb 前（${w3.join(',')}）`)

    // 给不相关/被取代/过期/审计不过/私密候选都灌正反馈：仍不能进入
    for (let i = 0; i < 20; i++) await used.execute({ ids: ['firr', 'fold', 'fexp', 'faudit', 'fpriv'], ok: true })
    const guarded = await recall.execute({ query: '部署端口 9090', k: 10 })
    const gIds = guarded.facts.map((f) => f.id)
    ok(!gIds.includes('firr') && !gIds.includes('fold') && !gIds.includes('fexp') && !gIds.includes('faudit') && !gIds.includes('fpriv'), `正反馈不能把不相关/被取代/过期/审计不过/私密候选捞进来（${gIds.join(',')}）`)
    const privYes = await recall.execute({ query: '部署端口 9090', k: 10, include_private: true })
    ok(privYes.facts.some((f) => f.id === 'fpriv'), '显式 include_private 时私密候选照旧可返回')

    // hits 再高都不影响系数：清空反馈后只给 fa 灌 hits，顺序必须仍与冷启动一致
    const usageFile = join(dir, 'facts-usage.json')
    writeFileSync(usageFile, JSON.stringify({ fa: { hits: 99999, lastHit: now } }) + '\n', 'utf8')
    const hitOnly = await recall.execute({ query: '部署端口 9090', k: 10 })
    ok(hitOnly.facts.map((f) => f.id).join(',') === coldIds.join(','), `hits 很高但无使用反馈：顺序仍与冷启动一致（${hitOnly.facts.map((f) => f.id).join(',')}）`)

    // 清空使用记录 → 恢复冷启动顺序
    writeFileSync(usageFile, '{}\n', 'utf8')
    const cleared = await recall.execute({ query: '部署端口 9090', k: 10 })
    ok(cleared.facts.map((f) => f.id).join(',') === coldIds.join(','), `清空 facts-usage.json 后恢复原序（${cleared.facts.map((f) => f.id).join(',')}）`)

    // 返回格式不变：仍含原字段、不新增字段
    ok(cleared.facts.every((f) => typeof f.id === 'string' && typeof f.text === 'string' && f.layer && typeof f.hits === 'number'), 'mem_recall 事实返回格式保持兼容')
    ok(cleared.facts.every((f) => !('factor' in f)), 'mem_recall 事实返回不新增字段（返回格式不变）')
  }

  // ============================================================
  // 3. 旧字段 / 损坏数据 / 缓存刷新
  // ============================================================
  {
    const dir = join(tmpRoot, 'legacy')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    // 旧数据：反馈写在事实行内；facts-usage.json 是坏的 JSON
    const rows = [
      { id: 'l1', at: now - 3000, layer: 'L2', text: '周报模板放在共享盘', usedOk: 3, usedMiss: 0, src: 'mem_note' },
      { id: 'l2', at: now - 2000, layer: 'L2', text: '周报模板放在共享盘', usedOk: -9, usedMiss: 'oops', src: 'mem_note' },
      { id: 'l3', at: now - 1000, layer: 'L2', text: '周报模板放在共享盘', usedOk: 0, usedMiss: 4, src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    writeFileSync(join(dir, 'facts-usage.json'), '{ this is not json', 'utf8')
    const env = await startEnv(dir)
    const recall = env.tools.get('mem_recall')
    const r = await recall.execute({ query: '周报模板 共享盘', k: 10 })
    const ids = r.facts.map((f) => f.id)
    ok(r.facts.length === 3, `损坏 facts-usage.json 不影响召回（返回 ${r.facts.length} 条）`)
    ok(ids.indexOf('l1') < ids.indexOf('l2'), `旧行内 usedOk 被读取：l1 在 l2 前（${ids.join(',')}）`)
    ok(ids.indexOf('l2') < ids.indexOf('l3'), `负/脏旧字段按 0：l3 负反馈排最后（${ids.join(',')}）`)
    // 通过工作台详情核对折算系数（与纯函数同一公式）
    const d1 = (await env.getJson('/api/wb/facts/detail?id=l1')).body.calibration
    const d2 = (await env.getJson('/api/wb/facts/detail?id=l2')).body.calibration
    const d3 = (await env.getJson('/api/wb/facts/detail?id=l3')).body.calibration
    ok(d1.factor > 1 && d2.factor === 1 && d3.factor < 1, `行内旧字段折算系数正确（${d1.factor}/${d2.factor}/${d3.factor}）`)
    ok(d1.factor === usefulnessCalibration(rows[0], {}).factor, '行内旧字段系数与纯函数一致')

    // mem_recall_used 写入后下一次召回真能读到（防缓存漏更新）
    const used = env.tools.get('mem_recall_used')
    const before = (await recall.execute({ query: '周报模板 共享盘', k: 10 })).facts.map((f) => f.id)
    ok(before.join(',') === 'l1,l2,l3', `写入前顺序 l1,l2,l3（${before.join(',')}）`)
    for (let i = 0; i < 6; i++) await used.execute({ ids: ['l3'], ok: true, note: '后来确实用上了' })
    const after = (await recall.execute({ query: '周报模板 共享盘', k: 10 })).facts.map((f) => f.id)
    ok(after.join(',') === 'l1,l3,l2', `mem_recall_used 写入后下一次召回立即生效（${before.join(',')} → ${after.join(',')}）`)
    const d3b = (await env.getJson('/api/wb/facts/detail?id=l3')).body.calibration
    ok(d3b.factor > 1 && d3b.usedOk === 6 && d3b.usedMiss === 4, `写入反馈后 l3 校准更新（ok=${d3b.usedOk} miss=${d3b.usedMiss} factor=${d3b.factor}）`)
  }

  // ============================================================
  // 4. mem_glance：负反馈不减条数、不改准入
  // ============================================================
  {
    const dir = join(tmpRoot, 'glance')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const rows = [
      { id: 'g1', at: now - 3000, layer: 'L2', text: '评审会改到周四上午十点', src: 'mem_note' },
      { id: 'g2', at: now - 2000, layer: 'L2', text: '评审会改到周四上午十点', src: 'mem_note' },
      { id: 'g3', at: now - 1000, layer: 'L2', text: '评审会改到周四上午十点', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const env = await startEnv(dir)
    const glance = env.tools.get('mem_glance')
    const used = env.tools.get('mem_recall_used')
    const cold = await glance.execute({ text: '评审会改到周四上午十点', k: 3 })
    const coldIds = cold.rows.map((r) => r.id)
    ok(cold.rows.length === 3 && coldIds.join(',') === 'g3,g2,g1', `glance 冷启动：3 条按原分排序（${coldIds.join(',')}）`)
    ok(cold.rows.every((r) => r.factor === 1), 'glance 冷启动：factor 全为 1')
    ok(cold.rows.every((r) => typeof r.s === 'number' && typeof r.id === 'string' && typeof r.text === 'string' && typeof r.layer === 'string'), 'glance 返回字段兼容')

    // 给 g1（冷启动最后）正反馈、给 g3（冷启动第一）负反馈：只降/升位次，不减条数
    await used.execute({ ids: ['g1'], ok: true })
    await used.execute({ ids: ['g3'], ok: false })
    const warm = await glance.execute({ text: '评审会改到周四上午十点', k: 3 })
    ok(warm.rows.length === cold.rows.length, `glance 负反馈不减少返回条数（${cold.rows.length} → ${warm.rows.length}）`)
    ok(warm.rows.map((r) => r.id).join(',') === 'g1,g2,g3', `glance 重排：g1 提升到第一、g3 降到最后（${warm.rows.map((r) => r.id).join(',')}）`)
    ok(warm.rows.every((r) => r.factor !== undefined), 'glance 每行带可选 factor 解释字段')
    const f1 = warm.rows.find((r) => r.id === 'g1')
    const f3 = warm.rows.find((r) => r.id === 'g3')
    ok(f1.factor > 1 && f3.factor < 1, `glance factor 方向正确（${f3.factor} / ${f1.factor}）`)
    ok(near(f1.factor, usefulnessCalibration({}, { usedOk: 1 }).factor), 'glance factor 与纯函数一致')
    ok(near(f3.factor, usefulnessCalibration({}, { usedMiss: 1 }).factor), 'glance 负反馈 factor 与纯函数一致')
    // s 仍为原始分（不因重排改写）
    ok(warm.rows.every((r) => r.s === cold.rows.find((c) => c.id === r.id).s), 'glance 的 s 仍为原始分（不被 factor 改写）')
    // 负反馈再多也不剔除：准入不变
    for (let i = 0; i < 30; i++) await used.execute({ ids: ['g1', 'g2'], ok: false })
    const heavy = await glance.execute({ text: '评审会改到周四上午十点', k: 3 })
    ok(heavy.rows.length === 3 && heavy.rows.some((r) => r.id === 'g1') && heavy.rows.some((r) => r.id === 'g2'), `glance 大量负反馈仍不剔除原本会返回的事实（${heavy.rows.map((r) => r.id).join(',')}）`)
    ok(heavy.rows.map((r) => r.id).join(',') === 'g3,g1,g2', `glance 大量负反馈只降位（${heavy.rows.map((r) => r.id).join(',')}）`)
    // 准入/slice(0,k) 先按原始分：k=1 时取原始 top1 g3（即使它有负反馈）
    const k1 = await glance.execute({ text: '评审会改到周四上午十点', k: 1 })
    ok(k1.rows.length === 1 && k1.rows[0].id === 'g3', `glance k=1 按原始分切片，取原始第一 g3（${k1.rows.map((r) => r.id).join(',')}）`)
  }

  // ============================================================
  // 5. 工作台 API calibration
  // ============================================================
  {
    const dir = join(tmpRoot, 'wb')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const rows = [
      { id: 'w1', at: now - 3000, layer: 'L2', text: '工作台校准事实一', src: 'mem_note' },
      { id: 'w2', at: now - 2000, layer: 'L2', text: '工作台校准事实二', src: 'mem_note' },
      { id: 'w3', at: now - 1000, layer: 'L2', text: '工作台校准事实三（旧行内）', usedOk: 1, usedMiss: 2, src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const env = await startEnv(dir)
    const used = env.tools.get('mem_recall_used')
    const secretNote = 'SECRET_USED_NOTE_不该出现在详情里'
    await used.execute({ ids: ['w1', 'w1'], ok: true, note: secretNote })
    await used.execute({ ids: ['w1'], ok: false })
    const d1 = (await env.getJson('/api/wb/facts/detail?id=w1')).body
    const expect1 = usefulnessCalibration({}, { usedOk: 2, usedMiss: 1 })
    ok(d1.ok && d1.found && d1.calibration, 'facts/detail 返回 calibration')
    ok(d1.calibration.usedOk === expect1.usedOk && d1.calibration.usedMiss === expect1.usedMiss && d1.calibration.evidenceTotal === expect1.evidenceTotal, `calibration 计数与纯函数一致（${JSON.stringify(d1.calibration)}）`)
    ok(d1.calibration.utility === expect1.utility && d1.calibration.factor === expect1.factor, `calibration utility/factor 与纯函数一致（${d1.calibration.utility}/${d1.calibration.factor}）`)
    ok(!JSON.stringify(d1).includes(secretNote), 'facts/detail 不返回 usedNote 原文')
    const d2 = (await env.getJson('/api/wb/facts/detail?id=w2')).body
    ok(d2.calibration && d2.calibration.usedOk === 0 && d2.calibration.usedMiss === 0 && d2.calibration.factor === 1 && d2.calibration.utility === 0.5, '无反馈事实：calibration 为 0/0/0.5/1')
    const d3 = (await env.getJson('/api/wb/facts/detail?id=w3')).body
    const expect3 = usefulnessCalibration(rows[2], {})
    ok(d3.calibration.usedOk === 1 && d3.calibration.usedMiss === 2 && d3.calibration.factor === expect3.factor, '旧行内 usedOk/usedMiss 也计入 calibration')
    // 旧字段仍在（向后兼容）
    ok(d1.fact && d1.fact.id === 'w1' && Array.isArray(d1.supersedesChain) && Array.isArray(d1.supersededBy) && Array.isArray(d1.cards), 'facts/detail 原有字段保持兼容')
    // 小数不超过 4 位
    ok([d1.calibration.utility, d1.calibration.factor].every((v) => Math.round(v * 1e4) / 1e4 === v), 'calibration 数值最多 4 位小数')
  }

  // ============================================================
  // 6. mem_recall_used 参数误用提示（不写账，正常调用语义不变）
  // ============================================================
  {
    const dir = join(tmpRoot, 'misuse')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const rows = [
      { id: 'm1', at: now - 1000, layer: 'L2', text: '参数校验用事实一', src: 'mem_note' },
      { id: 'm2', at: now - 500, layer: 'L2', text: '参数校验用事实二', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const env = await startEnv(dir)
    const used = env.tools.get('mem_recall_used')
    const usageFile = join(dir, 'facts-usage.json')
    const readUsage = () => { try { return JSON.parse(readFileSync(usageFile, 'utf8')) } catch { return {} } }

    const before = JSON.stringify(readUsage())
    // 误用 1：传了 id / used 而没有 ids（P12 UAT 里真实遇到过的写法）
    const bad1 = await used.execute({ id: 'm1', used: true })
    ok(typeof bad1.error === 'string' && /ids/.test(bad1.error) && /id|used/.test(bad1.error) && bad1.n === 0, `误用 {id,used} → 明确报错并提示 ids/ok（${bad1.error || '无 error'}）`)
    // 误用 2：只传 ok、没有 ids
    const bad2 = await used.execute({ ok: true })
    ok(typeof bad2.error === 'string' && /ids/.test(bad2.error) && bad2.n === 0, `误用 {ok} 无 ids → 明确报错（${bad2.error || '无 error'}）`)
    // 误用 3：ids 为空数组
    const bad3 = await used.execute({ ids: [], ok: true })
    ok(typeof bad3.error === 'string' && /ids/.test(bad3.error) && bad3.n === 0, `误用 {ids:[]} → 明确报错（${bad3.error || '无 error'}）`)
    // 误用 4：ids 不是数组（单个字符串）
    const bad4 = await used.execute({ ids: 'm1', ok: true })
    ok(typeof bad4.error === 'string' && /数组|array/i.test(bad4.error) && bad4.n === 0, `误用 ids 为字符串 → 明确报错（${bad4.error || '无 error'}）`)
    // 误用不写账
    ok(JSON.stringify(readUsage()) === before, '所有误用调用均未写入 facts-usage.json')
    // 误用的 render 文本给出错误（不是「记下了」）
    const bad1Rendered = used.output.render({}, bad1)
    const bad1Text = Array.isArray(bad1Rendered) ? (bad1Rendered[0] && bad1Rendered[0].text) : bad1Rendered && bad1Rendered.text
    ok(bad1.error && bad1Text === bad1.error && !/记下了/.test(String(bad1Text)), '误用回显文本 = error（不显示「记下了」）')

    // 正常调用仍然生效：ok=true / ok=false 都记账
    const good1 = await used.execute({ ids: ['m1'], ok: true })
    ok(good1.error === undefined && good1.n === 1 && good1.ok === true && good1.okTotal === 1, `正常 ok=true 调用仍生效（${JSON.stringify(good1)}）`)
    const good2 = await used.execute({ ids: ['m2'], ok: false })
    ok(good2.error === undefined && good2.n === 1 && good2.ok === false && good2.missTotal === 1, `正常 ok=false 调用仍生效（${JSON.stringify(good2)}）`)
    // 正常调用后误用一次，不改变已有计数
    const u1 = readUsage()
    const badAfter = await used.execute({ id: 'm1', used: true })
    ok(badAfter.error && JSON.stringify(readUsage()) === JSON.stringify(u1), '正常调用之后的误用不改变已有计数')
    // 正常传未知 id 仍保持原语义：n=0 不报错
    const unknown = await used.execute({ ids: ['no-such-id'], ok: true })
    ok(unknown.error === undefined && unknown.n === 0, `正常 ids 但未知 id → n=0 不报错（保持原语义，${JSON.stringify(unknown)}）`)
  }
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
