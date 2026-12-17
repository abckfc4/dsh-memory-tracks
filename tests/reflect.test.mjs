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

console.log(`\n${pass} passed, ${fail} failed`)
rmSync(tmp, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
