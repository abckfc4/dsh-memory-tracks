import { apply } from '../index.js'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) }
}
const p2 = (n) => String(n).padStart(2, '0')
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` }
const writeRaw = (tmp, rec) => {
  const dir = join(tmp, 'raw', dayOf(rec.at))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 's.jsonl'), JSON.stringify(rec) + '\n', { flag: 'a' })
}

const tmp = mkdtempSync(join(tmpdir(), 'memory-reflect-'))
const tools = new Map()
let eventHandler = null
const ctx = {
  logger: { info() {}, warn(m) { console.log('  warn:', m) } },
  on(evt, fn) { if (evt === 'session/event') eventHandler = fn },
  tools: { register(def) { tools.set(def.name, def) } },
}
apply(ctx, { dir: tmp, reflectAuto: false, reflectRecentDays: 3, reflectMaxPerDay: 2, reflectBatchSize: 2, mergeAt: 0.99, webPort: 18990 })

ok(!!tools.get('mem_reflect'), 'mem_reflect 已注册')
ok(!!tools.get('mem_distill'), 'mem_distill 已注册')
ok(!['mem_health', 'mem_dream', 'mem_conflict', 'mem_recap', 'mem_distill_review', 'mem_distill_undo'].some((n) => tools.has(n)), '旧拆分工具不再暴露')

const now = Date.now()
const records = [
  { rid: 's#1', uid: 'u1', at: now - 8 * 864e5, sid: 's', who: '用户', text: '八天前的旧话一', norm: '八天前的旧话一', uniq: 'u1' },
  { rid: 's#2', uid: 'u2', at: now - 6 * 864e5, sid: 's', who: '用户', text: '六天前的旧话二', norm: '六天前的旧话二', uniq: 'u2' },
  { rid: 's#3', uid: 'u3', at: now - 4 * 864e5, sid: 's', who: '助手', text: '四天前的回复', norm: '四天前的回复', uniq: 'u3' },
  { rid: 's#4', uid: 'u4', at: now - 2 * 864e5, sid: 's', who: '用户', text: '两天前的原话', norm: '两天前的原话', uniq: 'u4' },
  { rid: 's#5', uid: 'u5', at: now - 1 * 864e5, sid: 's', who: '用户', text: '这条是私密原话不能进摘要', norm: '私密', uniq: 'u5', ns: 'private' },
  { rid: 's#6', uid: 'u6', at: now - 3600e3, sid: 's', who: '用户', text: '一小时前刚说的话', norm: '一小时前刚说的话', uniq: 'u6' },
]
for (const r of records) writeRaw(tmp, r)

// dryRun: 不写游标、不落报告
const dry = await tools.get('mem_reflect').execute({ action: 'report', mode: 'auto', dryRun: true, sample: 5 })
ok(dry.ok === true && dry.mode === 'recent' && dry.window.count === 2, 'dryRun 先取最近 2 条尾部')
ok(dry.window.privateSkipped === 1 && !JSON.stringify(dry.highlights).includes('私密原话'), '私密原话不进摘要/片段')
ok(!existsSync(join(tmp, 'reflections', 'state.json')), 'dryRun 不写 state.json')

// 第一次真实 report：尾部最近 2 条（批次=2）
const r1 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r1.ok === true && r1.mode === 'recent' && r1.window.count === 2, `第一次反思走尾部最近 2 条（实际 ${r1.mode}/${r1.window?.count}）`)
ok(typeof r1.file === 'string' && r1.file.endsWith('.md') && existsSync(r1.file), '第一次反思落成 Markdown 报告')
let state = JSON.parse(readFileSync(join(tmp, 'reflections', 'state.json'), 'utf8'))
ok(state.initialized === true && state.tail.throughKey && state.tailStartKey, 'state.json 记下 tail 和 tailStart 游标')
ok(state.days[dayOf(Date.now())].completed === 1 && state.backfill.lastKey === null && state.backfill.done === false, '第一次计数 1，历史回填还未开始')

// 第二次真实 report：没有更新的尾部原话 → 从头部开始回填最早两条
const r2 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r2.ok === true && r2.mode === 'backfill' && r2.window.count === 2, '第二次反思从历史头部回填 2 条')
state = JSON.parse(readFileSync(join(tmp, 'reflections', 'state.json'), 'utf8'))
ok(state.days[dayOf(Date.now())].completed === 2 && state.backfill.lastKey, '第二次计数 2，回填游标前进')

// 第三次命中每日上限
const r3 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r3.ok === false && r3.status === 'limit', '第三次被每日上限 2 次挡住')
state = JSON.parse(readFileSync(join(tmp, 'reflections', 'state.json'), 'utf8'))
ok(state.days[dayOf(Date.now())].completed === 2 && state.lastRun.mode === 'backfill', '被挡住的一轮不写游标、不占次数')

// 模拟第二天：继续回填剩下的两条，并追平到 tailStart（不重复已做尾部）
state.days = {}
writeFileSync(join(tmp, 'reflections', 'state.json'), JSON.stringify(state, null, 2) + '\n', 'utf8')
const r4 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r4.ok === true && r4.mode === 'backfill' && r4.window.count === 2, '第二天继续回填剩下 2 条')
state = JSON.parse(readFileSync(join(tmp, 'reflections', 'state.json'), 'utf8'))
ok(state.backfill.done === true, '回填追平后 done=true')
const r5 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r5.ok === true && r5.status === 'nothing', '没有新原话时返回 nothing，不再造空报告')

// 新原话进来 → 尾部增量
const newer = { rid: 's#7', uid: 'u7', at: Date.now(), sid: 's', who: '用户', text: '刚来的新原话', norm: '刚来的新原话', uniq: 'u7' }
writeRaw(tmp, newer)
const r6 = await tools.get('mem_reflect').execute({ action: 'report', sample: 5 })
ok(r6.ok === true && r6.mode === 'recent' && r6.window.count === 1 && JSON.stringify(r6.highlights).includes('刚来的新原话'), '新原话只走尾部增量，不重复回填')

// 统一收拢的 merge / recap / distill review / undo 可调用
const mg = await tools.get('mem_reflect').execute({ action: 'merge', dryRun: true })
ok(mg.ok === true && mg.dryRun === true, 'mem_reflect merge 默认试跑')
const rp = await tools.get('mem_reflect').execute({ action: 'recap', days: 7, save: false })
ok(typeof rp.preview === 'string' && rp.preview.includes('多轨记忆'), 'mem_reflect recap 能生成回顾')
const dr = await tools.get('mem_distill').execute({ action: 'review' })
ok(Array.isArray(dr.items), 'mem_distill review 路由可用')
const du = await tools.get('mem_distill').execute({ action: 'undo' })
ok(typeof du.removed === 'number', 'mem_distill undo 路由可用')

// commit：没有显式 decisions 不写；显式给一组才挂 supersedes
const cn1 = await tools.get('mem_note').execute({ text: '反思提交测试：旧事实', layer: 'L2' })
const cn2 = await tools.get('mem_note').execute({ text: '反思提交测试：新事实', layer: 'L2' })
const cBad = await tools.get('mem_reflect').execute({ action: 'commit', decisions: [] })
ok(cBad.ok === false && String(cBad.error || '').includes('decisions'), 'commit 没有 decisions 会明确报错，不自动改')
const cDry = await tools.get('mem_reflect').execute({ action: 'commit', dryRun: true, decisions: [{ keep: cn2.id, drop: cn1.id }] })
ok(cDry.ok === true && cDry.dryRun === true && cDry.wouldApply === 1, 'commit dryRun 只报 wouldApply')
const cOk = await tools.get('mem_reflect').execute({ action: 'commit', decisions: [{ keep: cn2.id, drop: cn1.id, reason: '显式测试' }] })
ok(cOk.ok === true && cOk.applied === 1, 'commit 在显式 decisions 后写入 supersedes')
const factsText = readFileSync(join(tmp, 'facts.jsonl'), 'utf8')
ok(factsText.includes('"tidiedBy":"reflect-commit"') || factsText.includes('"tidiedBy": "reflect-commit"'), 'commit 写入留痕字段 tidiedBy')

// 报告文件确实落盘
const files = existsSync(join(tmp, 'reflections')) ? readdirSync(join(tmp, 'reflections')).filter((x) => x.endsWith('.md')) : []
ok(files.length === 4, `反思报告已落盘 ${files.length} 份`)

// 自动调度：小空闲间隔触发一次（真实 timer 路径）
const tmpAuto = mkdtempSync(join(tmpdir(), 'memory-reflect-auto-'))
const toolsAuto = new Map()
let evAuto = null
const ctxAuto = {
  logger: { info() {}, warn() {} },
  on(evt, fn) { if (evt === 'session/event') evAuto = fn },
  effects: [],
  effect(fn) { this.effects.push(fn()); return () => {} },
  tools: { register(def) { toolsAuto.set(def.name, def) } },
}
apply(ctxAuto, { dir: tmpAuto, reflectAuto: true, reflectIdleMinutes: 0.004, reflectMaxPerDay: 1, reflectRecentDays: 3, reflectBatchSize: 50, webPort: 18991 })
// .004 分钟 = 240ms；给一条可反思原话并触发活动钩子
const autoRec = { rid: 'a#1', uid: 'ua1', at: Date.now(), sid: 'a', who: '用户', text: '自动反思应该看到这句话', norm: '自动反思应该看到这句话', uniq: 'ua1' }
writeRaw(tmpAuto, autoRec)
evAuto({ id: 'a' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '自动反思应该看到这句话' }] } })
await new Promise((r) => setTimeout(r, 1200))
ok(existsSync(join(tmpAuto, 'reflections', 'state.json')), '空闲 timer 能自动跑完并落 state.json')
try { for (const d of ctxAuto.effects) { if (typeof d === 'function') d() } } catch {}
rmSync(tmpAuto, { recursive: true, force: true })

// ──────────────────────────────────────────────────────────────────────────
// 回归：H1–H5 / M1–M5 / L2（v1.0.1 审查发现的问题）
// 每个用例单独起一个隔离目录，互不干扰。
// ──────────────────────────────────────────────────────────────────────────
const mkEnv = (cfg = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-reflect-v102-'))
  const t = new Map()
  const c = {
    logger: { info() {}, warn() {} },
    on() {},
    tools: { register(def) { t.set(def.name, def) } },
  }
  apply(c, { dir, reflectAuto: false, reflectRecentDays: 3, reflectMaxPerDay: 5, reflectBatchSize: 50, mergeAt: 0.6, webPort: 0, ...cfg })
  return { dir, t }
}
const putRaw = (dir, rec) => {
  const d = new Date(rec.at)
  const rdir = join(dir, 'raw', `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`)
  mkdirSync(rdir, { recursive: true })
  writeFileSync(join(rdir, 's.jsonl'), JSON.stringify(rec) + '\n', { flag: 'a' })
}
const readFacts = (dir) => readFileSync(join(dir, 'facts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
const writeFacts = (dir, list) => writeFileSync(join(dir, 'facts.jsonl'), list.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
const liveIds = (list) => {
  const dead = new Set(list.filter((f) => f.supersedes).map((f) => f.supersedes))
  return list.filter((f) => !dead.has(f.id)).map((f) => f.id)
}

// H1：多批 mem_import 不再撞 rid，反思不再把后一批吞掉
{
  const { dir, t } = mkEnv({ reflectBatchSize: 100 })
  const f1 = join(dir, 'imp1.jsonl'), f2 = join(dir, 'imp2.jsonl')
  const base = Date.now() - 3600e3
  writeFileSync(f1, JSON.stringify({ at: base, who: '用户', text: 'H1 导入甲：第一条历史原话' }) + '\n')
  writeFileSync(f2, JSON.stringify({ at: base + 1000, who: '用户', text: 'H1 导入乙：第二条历史原话' }) + '\n')
  await t.get('mem_import').execute({ path: f1 })
  await t.get('mem_import').execute({ path: f2 })
  const recs = []
  const rawDir = join(dir, 'raw')
  for (const d of readdirSync(rawDir)) {
    for (const f of readdirSync(join(rawDir, d))) {
      for (const line of readFileSync(join(rawDir, d, f), 'utf8').split('\n').filter(Boolean)) recs.push(JSON.parse(line))
    }
  }
  const rids = recs.map((r) => r.rid)
  ok(rids.length === 2 && new Set(rids).size === 2, `H1 两批导入的 rid 互不相同（${rids.join(',')}）`)
  ok(recs.every((r) => typeof r.uid === 'string' && r.uid), 'H1 导入记录补上了 uid')
  const r = await t.get('mem_reflect').execute({ action: 'report', dryRun: true })
  ok(r.window.count === 2 && r.highlights.length === 2, `H1 反思窗口两条导入都看到了（实际 ${r.window?.count}）`)
}

// H2：三条近似事实 merge，dryRun 报告与实际写入一致、每个 drop 只有一条边、只留一条有效事实
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  writeFacts(dir, [
    { id: 'h3', at: now - 1000, layer: 'L2', text: 'H2 周五下午三点在会议室开项目评审会哦', src: 'mem_note' },
    { id: 'h2', at: now - 2000, layer: 'L2', text: 'H2 周五下午三点在会议室开项目评审会呀', src: 'mem_note' },
    { id: 'h1', at: now - 3000, layer: 'L2', text: 'H2 周五下午三点在会议室开项目评审会', src: 'mem_note' },
  ])
  const dry = await t.get('mem_reflect').execute({ action: 'merge', dryRun: true })
  ok(dry.pairs === 2, `H2 dryRun 报告 2 组（实际 ${dry.pairs}）`)
  const real = await t.get('mem_reflect').execute({ action: 'merge', dryRun: false })
  const out = readFacts(dir)
  const edges = out.filter((f) => f.supersedes).map((f) => `${f.id}->${f.supersedes}`).sort()
  ok(real.pairs === dry.pairs && edges.length === dry.pairs, `H2 实际写入边数=${edges.length} 与报告 ${dry.pairs} 一致`)
  const drops = out.filter((f) => f.supersedes).map((f) => f.supersedes)
  ok(new Set(drops).size === drops.length, 'H2 每个 drop 只被一条边指向')
  ok(liveIds(out).length === 1 && liveIds(out)[0] === 'h3', `H2 合并后只剩最新一条有效（实际 ${liveIds(out).join(',')}）`)
}

// H3：mem_note 自动合并只能指向 live 事实；不产生多父分叉 / 死条接管
{
  const { dir, t } = mkEnv()
  const a = await t.get('mem_note').execute({ text: 'H3 周五下午三点在会议室开项目评审会' })
  const b = await t.get('mem_note').execute({ text: 'H3 周五下午三点在会议室开项目评审会，地点改到三楼' })
  const c = await t.get('mem_note').execute({ text: 'H3 周五下午三点在会议室开项目评审会，改到四楼' })
  const out = readFacts(dir)
  ok(b.superseded === a.id && c.superseded === b.id, `H3 自动合并串成链 a<-b<-c（实际 b->${b.superseded}, c->${c.superseded}）`)
  ok(liveIds(out).length === 1 && liveIds(out)[0] === c.id, 'H3 只剩最新一条有效，没有分叉')
  // 与已死事实逐字相同：不再被拒绝，也不会把 supersedes 指回死条
  const dead = await t.get('mem_note').execute({ text: 'H3 周五下午三点在会议室开项目评审会' })
  const out2 = readFacts(dir)
  const deadSet = new Set(out2.filter((f) => f.supersedes).map((f) => f.supersedes))
  ok(dead.ok === true && dead.superseded !== a.id && !deadSet.has(dead.id), `H3 与已死事实逐字相同不再被拒绝、也不会指向死条（superseded=${dead.superseded}）`)
}

// H4：commit 图校验（环 / 死 keep / 一 drop 多 keep / 跨 ns），dryRun 与真实执行一致
{
  const { dir, t } = mkEnv({ mergeAt: 0.95 })
  const note = (text) => t.get('mem_note').execute({ text })
  const commit = (decisions, dryRun) => t.get('mem_reflect').execute({ action: 'commit', decisions, ...(dryRun ? { dryRun: true } : {}) })

  // 成环：同批互指被拒绝
  {
    const x = await note('H4 环甲：周一下午一点去银行办理业务')
    const y = await note('H4 环乙：周二上午十点去图书馆借书')
    const cyc = await commit([{ keep: y.id, drop: x.id }, { keep: x.id, drop: y.id }])
    ok(cyc.ok === false && /环/.test(cyc.error || ''), `H4 成环被拒绝（${cyc.error || ''}）`)
  }
  // 已死 keep：b 已被 c 取代，不能再挂 supersedes
  {
    const a = await note('H4 甲事实：周一上午九点在三楼会议室开预算评审会')
    const b = await note('H4 乙事实：周二下午两点去口腔医院洗牙')
    const c = await note('H4 丙事实：周三晚上七点去游泳馆锻炼一小时')
    const r1 = await commit([{ keep: b.id, drop: a.id }])
    const r2 = await commit([{ keep: c.id, drop: b.id }])
    ok(r1.applied === 1 && r2.applied === 1, `H4 前置：b->a、c->b 两条边写入成功（${r1.applied}/${r2.applied}）`)
    const deadKeep = await commit([{ keep: b.id, drop: a.id }])
    ok(deadKeep.ok === false && /已被取代/.test(deadKeep.error || ''), 'H4 已死 keep 被拒绝')
  }
  // 一 drop 多 keep：同批 / 跨批
  {
    const k1 = await note('H4 多父一：周四中午十二点去银行办贷款手续')
    const k2 = await note('H4 多父二：周五上午十点去图书馆还书')
    const dp = await note('H4 多父被取代：周六下午四点去菜市场买菜')
    const fork = await commit([{ keep: k1.id, drop: dp.id }, { keep: k2.id, drop: dp.id }])
    ok(fork.ok === false && /重复|一 drop/.test(fork.error || ''), `H4 同批一 drop 多 keep 被拒绝（${fork.error || ''}）`)
    const f2 = await commit([{ keep: k1.id, drop: dp.id }])
    const f3 = await commit([{ keep: k2.id, drop: dp.id }])
    ok(f2.ok === true && f2.applied === 1 && f3.ok === false && /一 drop/.test(f3.error || ''), `H4 跨批一 drop 多 keep 被拒绝（${f2.error || ''} / ${f3.error || ''}）`)
  }
  // 跨 ns
  {
    const e = await note('H4 跨ns一：周日上午八点去公园跑步')
    const f = await note('H4 跨ns二：周日下午三点去商场买鞋')
    const list = readFacts(dir)
    list.find((x) => x.id === f.id).ns = 'private'
    writeFacts(dir, list)
    const cross = await commit([{ keep: e.id, drop: f.id }])
    ok(cross.ok === false && /跨命名空间/.test(cross.error || ''), `H4 跨 ns 合并被拒绝（${cross.error || ''}）`)
  }
  // dryRun 与真实执行同口径
  {
    const badDry = await commit([{ keep: 'nope', drop: 'nada' }], true)
    ok(badDry.ok === false, 'H4 dryRun 也走校验：不存在的 id 直接报错')
    const p1 = await note('H4 dryRun一：下周一上午九点去税务局办事')
    const p2 = await note('H4 dryRun二：下周二下午两点去健身房锻炼')
    const goodDry = await commit([{ keep: p1.id, drop: p2.id }], true)
    ok(goodDry.ok === true && goodDry.wouldApply === 1 && goodDry.skipped === 0, `H4 dryRun 正确报 wouldApply=1（实际 ${goodDry.wouldApply}/${goodDry.skipped}）`)
    const realNew = await commit([{ keep: p1.id, drop: p2.id }])
    ok(realNew.applied === goodDry.wouldApply && realNew.applied === 1, 'H4 dryRun.wouldApply 与真实 applied 一致')
    const again = await commit([{ keep: p1.id, drop: p2.id }], true)
    ok(again.ok === true && again.wouldApply === 0 && again.skipped === 1, `H4 已存在的边 dryRun 报 skipped（实际 ${again.wouldApply}/${again.skipped}）`)
    const againReal = await commit([{ keep: p1.id, drop: p2.id }])
    ok(againReal.ok === true && againReal.applied === 0 && againReal.skipped === 1, 'H4 同一取代关系重复提交是幂等的')
  }
}

// H5：私密隔离（recap / mergeSuggestions / health.weak / merge / 报告文件）
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  putRaw(dir, { rid: 's#1', uid: 'u-priv', at: now - 5000, sid: 's', who: '用户', text: 'H5 私密原话不能出现在回顾里', norm: 'p1', uniq: 'p1', ns: 'private' })
  putRaw(dir, { rid: 's#2', uid: 'u-iso', at: now - 4000, sid: 's', who: '用户', text: 'H5 隔离原话也不能出现', norm: 'p2', uniq: 'p2', ns: 'isolated' })
  putRaw(dir, { rid: 's#3', uid: 'u-pub', at: now - 3000, sid: 's', who: '用户', text: 'H5 普通原话用于触发窗口', norm: 'p3', uniq: 'p3' })
  writeFacts(dir, [
    { id: 'fpub', at: now - 9000, layer: 'L2', text: 'H5 公开事实：周三下午去口腔医院洗牙', ref: 's#3', src: 'mem_note' },
    { id: 'fpriv', at: now - 8000, layer: 'L2', text: 'H5 私密事项：周三下午去银行办理个人贷款续期', ns: 'private', ref: 's#1', src: 'mem_note' },
    { id: 'fpriv2', at: now - 7000, layer: 'L2', text: 'H5 私密事项：周三下午去银行办理个人贷款续期呀', ns: 'private', ref: 's#1', src: 'mem_note' },
  ])
  const rec = await t.get('mem_reflect').execute({ action: 'recap', days: 7, save: false })
  ok(!rec.preview.includes('H5 私密原话') && !rec.preview.includes('H5 隔离原话') && rec.preview.includes('H5 普通原话'), 'H5 recap 不泄漏 private / isolated 原话')
  const rep = await t.get('mem_reflect').execute({ action: 'report', dryRun: true, sample: 5, k: 5 })
  const bodyAll = JSON.stringify({ b: rep.body, ms: rep.mergeSuggestions, h: rep.health, nf: rep.newFacts, hi: rep.highlights, cf: rep.conflicts })
  ok(!bodyAll.includes('H5 私密事项'), 'H5 report 的 mergeSuggestions / health / body 不含私密事实文本')
  ok(rep.mergeSuggestions.length === 0, 'H5 私密事实之间不会出现在 mergeSuggestions')
  // 私密 + 公开近似：merge 不应把公开条交给私密条，也不应把私密条杀掉
  writeFacts(dir, [
    { id: 'mpub', at: now - 9000, layer: 'L2', text: 'H5 公开：周三下午三点去口腔医院洗牙', src: 'mem_note' },
    { id: 'mpriv', at: now - 8000, layer: 'L2', text: 'H5 公开：周三下午三点去口腔医院洗牙呀', ns: 'private', src: 'mem_note' },
    { id: 'mpriv2', at: now - 7000, layer: 'L2', text: 'H5 公开：周三下午三点去口腔医院洗牙哦', ns: 'private', src: 'mem_note' },
  ])
  const mg = await t.get('mem_reflect').execute({ action: 'merge', dryRun: false })
  const out = readFacts(dir)
  ok(mg.pairs === 0 && out.every((f) => !f.supersedes), 'H5 merge 默认不碰 private / 不跨 ns 合并')
  // 写出的报告文件也不含私密文本
  const { dir: d2, t: t2 } = mkEnv()
  putRaw(d2, { rid: 's#1', uid: 'u-pub2', at: now - 1000, sid: 's', who: '用户', text: 'H5 报告落盘测试原话', norm: 'p9', uniq: 'p9' })
  writeFacts(d2, [{ id: 'p1', at: now - 9000, layer: 'L2', text: 'H5 私密诊断：某某医院复诊', ns: 'private', ref: 's#1', src: 'mem_note' }])
  const rep2 = await t2.get('mem_reflect').execute({ action: 'report' })
  const md = readFileSync(rep2.file, 'utf8')
  ok(!md.includes('H5 私密诊断'), 'H5 落盘的反思报告文件不含私密事实文本')
}

// M1：sample / k 透传
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  const facts = []
  for (let i = 0; i < 8; i++) {
    // 每条都带可回读的 ref，health 才会真的抽检
    putRaw(dir, { rid: `s#m1-${i}`, uid: `um1-${i}`, at: now - 20000 - i, sid: 's', who: '用户', text: `M1 事实原话 ${i} 喜欢喝咖啡`, norm: `m1o-${i}`, uniq: `m1o-${i}` })
    facts.push({ id: `g${i}`, at: now - 1000 * i, layer: 'L2', text: i % 2 ? `喜欢喝咖啡${i}` : `不喜欢喝咖啡${i}`, ref: `s#m1-${i}`, src: 'mem_note' })
  }
  writeFacts(dir, facts)
  putRaw(dir, { rid: 's#1', uid: 'u1', at: now - 500, sid: 's', who: '用户', text: 'M1 触发窗口的一句话', norm: 'm1', uniq: 'm1' })
  const r = await t.get('mem_reflect').execute({ action: 'report', dryRun: true, sample: 2, k: 1 })
  ok(r.conflicts.length === 1, `M1 k=1 只返回 1 对冲突（实际 ${r.conflicts.length}）`)
  ok(r.health.tested === 2, `M1 sample=2 只抽检 2 条（实际 ${r.health.tested}）`)
}

// M2：report 并发/重入单飞，计数正确
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  for (let i = 0; i < 4; i++) putRaw(dir, { rid: `s#${i + 1}`, uid: `u${i}`, at: now - 10000 + i, sid: 's', who: '用户', text: `M2 并发测试原话 ${i}`, norm: `m2-${i}`, uniq: `m2-${i}` })
  const [a, b] = await Promise.all([t.get('mem_reflect').execute({ action: 'report' }), t.get('mem_reflect').execute({ action: 'report' })])
  const statuses = [a.status, b.status].sort()
  ok(statuses.includes('done') && statuses.includes('busy'), `M2 并发时一个完成一个 busy（实际 ${statuses.join(',')}）`)
  const st = JSON.parse(readFileSync(join(dir, 'reflections', 'state.json'), 'utf8'))
  const day = Object.keys(st.days)[0]
  const files = readdirSync(join(dir, 'reflections')).filter((x) => x.endsWith('.md'))
  ok(st.days[day].completed === 1 && files.length === 1, `M2 只写一份报告、只计 1 次（completed=${st.days[day].completed}, files=${files.length}）`)
}

// M3：时间洞补漏（迟到记录落在已处理区间内仍能被反思）
{
  const { dir, t } = mkEnv({ reflectBatchSize: 10 })
  const t0 = Date.now() - 60000
  putRaw(dir, { rid: 's#1', uid: 'u1', at: t0, sid: 's', who: '用户', text: 'M3 第一条原话甲', norm: 'a', uniq: 'a' })
  putRaw(dir, { rid: 's#2', uid: 'u2', at: t0 + 20000, sid: 's', who: '用户', text: 'M3 第二条原话乙', norm: 'b', uniq: 'b' })
  const r1 = await t.get('mem_reflect').execute({ action: 'report' })
  ok(r1.mode === 'recent' && r1.window.count === 2, 'M3 前置：首轮处理 t0 与 t0+20s')
  putRaw(dir, { rid: 's#3', uid: 'u3', at: t0 + 10000, sid: 's', who: '用户', text: 'M3 迟到记录丙', norm: 'c', uniq: 'c' })
  const r2 = await t.get('mem_reflect').execute({ action: 'report' })
  ok(r2.status === 'done' && r2.window.count === 1 && r2.highlights.some((h) => h.text.includes('M3 迟到记录丙')), `M3 迟到记录被补漏窗口捡起（status=${r2.status}, count=${r2.window?.count}）`)
  const r3 = await t.get('mem_reflect').execute({ action: 'report' })
  ok(r3.status === 'nothing', 'M3 补漏后不重复处理')
}

// M4：state.json 损坏时备份 + 告警，不静默
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  putRaw(dir, { rid: 's#1', uid: 'u1', at: now - 50000, sid: 's', who: '用户', text: 'M4 原话一', norm: 'm4-1', uniq: 'm4-1' })
  await t.get('mem_reflect').execute({ action: 'report' })
  writeFileSync(join(dir, 'reflections', 'state.json'), '{broken')
  const r = await t.get('mem_reflect').execute({ action: 'report' })
  const files = readdirSync(join(dir, 'reflections'))
  ok(files.some((f) => f.startsWith('state.json.corrupt-')), 'M4 state.json 损坏被改名备份')
  const alerts = existsSync(join(dir, 'alerts.jsonl')) ? readFileSync(join(dir, 'alerts.jsonl'), 'utf8') : ''
  ok(alerts.includes('state.json') && alerts.includes('损坏'), 'M4 损坏写入了 alerts.jsonl 告警')
  ok(r.ok === true, 'M4 损坏后仍能继续反思（重置游标）')
}

// M5：首次运行 mode=backfill 生效
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  putRaw(dir, { rid: 's#1', uid: 'u1', at: now - 8 * 864e5, sid: 's', who: '用户', text: 'M5 八天前的老话', norm: 'm5', uniq: 'm5' })
  const r = await t.get('mem_reflect').execute({ action: 'report', mode: 'backfill' })
  ok(r.mode === 'backfill' && r.window.count === 1, `M5 首次 mode=backfill 走回填（实际 ${r.mode}/${r.window?.count}）`)
}

// L2：newFacts 排除已死事实
{
  const { dir, t } = mkEnv()
  const now = Date.now()
  putRaw(dir, { rid: 's#1', uid: 'u1', at: now - 10000, sid: 's', who: '用户', text: 'L2 窗口开始原话', norm: 'l2a', uniq: 'l2a' })
  putRaw(dir, { rid: 's#2', uid: 'u2', at: now - 1000, sid: 's', who: '用户', text: 'L2 窗口结束原话', norm: 'l2b', uniq: 'l2b' })
  writeFacts(dir, [
    { id: 'x1', at: now - 5000, layer: 'L2', text: 'L2 旧事实已死', src: 'mem_note' },
    { id: 'x2', at: now - 4000, layer: 'L2', text: 'L2 新事实', supersedes: 'x1', src: 'mem_note' },
  ])
  const r = await t.get('mem_reflect').execute({ action: 'report', dryRun: true })
  const ids = r.newFacts.map((f) => f.id)
  ok(ids.includes('x2') && !ids.includes('x1'), `L2 newFacts 排除已死事实（实际 ${ids.join(',')}）`)
}

console.log(`\n${pass} passed, ${fail} failed`)
rmSync(tmp, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
