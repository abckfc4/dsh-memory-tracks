/**
 * mem_recall 事实轨过滤测试：临时目录 + 假 ctx。
 * 覆盖：
 *   1. supersedes 指向的旧事实默认不返（但 facts.jsonl 里仍在，可回查）
 *   2. audit==='no' 的事实默认不返
 *   2b. expired===true 的事实默认不返（与 indexFacts / mem_grep 同口径）
 *   3. 有效条目照常返回
 *   4. k 在过滤之后取：死条排在前面也不会把 k 个名额占掉
 *   5. 原文轨不受影响：mem_recall 仍返回原话，mem_read 仍能取回
 */
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmp = mkdtempSync(join(tmpdir(), 'recall-test-'))
const now = Date.now()
const today = (() => {
  const d = new Date(now)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
})()

// 事实轨 fixture：一条被 supersedes 的旧条、一条 audit:'no' 的、一条 expired 的、两条有效条
const facts = [
  { id: 'fold1', at: now - 5000, layer: 'L2', text: '部署端口 8080', ref: 'rtest#1', src: 'mem_note' },
  { id: 'fnew1', at: now - 4000, layer: 'L2', text: '部署端口 9090', supersedes: 'fold1', src: 'mem_note' },
  { id: 'fbad1', at: now - 3000, layer: 'L2', text: '部署端口 7070', audit: 'no', src: 'mem_note' },
  { id: 'fexp1', at: now - 2500, layer: 'L2', text: '部署端口 6060', expired: true, src: 'mem_note' },
  { id: 'fok1', at: now - 2000, layer: 'L2', text: '部署端口已确认用 9090，写入发布单', src: 'mem_note' },
]
writeFileSync(join(tmp, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')

// 原文轨 fixture：一句原话
const rawDir = join(tmp, 'raw', today)
mkdirSync(rawDir, { recursive: true })
writeFileSync(join(rawDir, 'sess-recall-test.jsonl'), JSON.stringify({
  rid: 'rtest#1', uid: 'uid-recall-1', at: now - 6000, sid: 'sess-recall-test', who: '用户',
  text: '部署端口改一下，别用 8080 了，用 9090',
}) + '\n', 'utf8')

// 假 ctx
const tools = new Map()
const ctx = {
  logger: { info() {}, warn() {} },
  on() {},
  effect() {},
  tools: { register(def) { tools.set(def.name, def) } },
}
apply(ctx, { dir: tmp, reflectAuto: false, webPort: 18980 + (process.pid % 500) })

const recall = tools.get('mem_recall')
const read = tools.get('mem_read')
const status = tools.get('mem_status')
ok(!!recall && !!read && !!status, 'mem_recall / mem_read / mem_status 已注册')

// ---- 1/2/3. 基本过滤
{
  const r = await recall.execute({ query: '部署端口', k: 10 })
  const ids = r.facts.map((f) => f.id)
  ok(!ids.includes('fold1'), '被 supersedes 的旧事实默认不返')
  ok(!ids.includes('fbad1'), 'audit:no 的事实默认不返')
  ok(!ids.includes('fexp1'), 'expired 的事实默认不返')
  ok(ids.includes('fnew1'), '取代后的新事实照常返回')
  ok(ids.includes('fok1'), '有效事实照常返回')
  ok(ids.length === 2, `事实轨只返 2 条有效条目（实际 ${ids.length}：${ids.join(',')}）`)
  ok(r.raw.length > 0 && r.raw.some((x) => x.rid === 'rtest#1'), '原文轨照常返回（原话未被过滤）')
}

// ---- 4. k 在过滤后取：死条即使排在最前也不占名额
{
  const r = await recall.execute({ query: '部署端口', k: 1 })
  ok(r.facts.length === 1, `k=1 仍返回 1 条（实际 ${r.facts.length}）`)
  ok(r.facts.length === 1 && r.facts[0].id !== 'fold1' && r.facts[0].id !== 'fbad1' && r.facts[0].id !== 'fexp1', 'k=1 返回的是有效条目，不是死条')
}

// ---- 5. 被取代/判否的仍可回查：facts.jsonl 里还在；mem_read 取原话仍通
{
  const lines = readFileSync(join(tmp, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  ok(lines.some((f) => f.id === 'fold1') && lines.some((f) => f.id === 'fbad1') && lines.some((f) => f.id === 'fexp1'), '被过滤的事实没被删，facts.jsonl 里仍可查到')
  const rd = await read.execute({ ref: 'rtest#1' })
  ok(rd.found === true && String(rd.text).includes('9090'), 'mem_read 仍能按 rid 取回被取代事实的原话')
  const st = await status.execute({})
  ok(st.facts === 5 && st.live === 2 && st.superseded === 3, `mem_status 统计：总 5 / 有效 2 / 被取代 3（实际 ${st.facts}/${st.live}/${st.superseded}）`)
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
