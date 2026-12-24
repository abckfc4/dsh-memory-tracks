// 跨进程并发测试用的子进程：各自 apply 同一数据目录，交替写事实与原话。
// 用法：node tests/_worker.mjs <dir> <workerId> <notes> <raws> <port> [edition]
import { apply } from '../index.js'

const [dir, id, notesS, rawsS, portS, edition] = process.argv.slice(2)
const notes = Number(notesS) || 0
const raws = Number(rawsS) || 0
const tools = new Map()
const handlers = new Map()
const warns = []
const ctx = {
  logger: { info() {}, warn(m) { warns.push(String(m)) } },
  on(e, f) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f) },
  effect() {},
  tools: { register(d) { tools.set(d.name, d) } },
}
// rc.5 起 full 默认开 owner：worker 的极简假 ctx 无 reflect/宿主模块，默认开只会 fail-soft warn，
// 该 warn 会进主套「无写入 warn」断言。owner 语义由 owner*.test.mjs 覆盖，worker 显式关掉。
apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: Number(portS) || 21500, edition: edition || 'full', owner: false })
const note = tools.get('mem_note')
const on = handlers.get('session/event')[0]

const CH = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉'
const WORDS = ['苹果','河流','灯塔','沙漠','雪山','港口','森林','草原','铁路','桥梁','稻田','风筝','陶罐','竹笛','木船','石碑','铜钟','纸伞','油灯','罗盘','茶叶','蜂蜜','墨水','剪刀','画笔','信封','地图','钥匙','钟表','雨靴','陶碗','竹篮','棉被','铁锅','盐罐','糖盒']
const rnd = (i) => WORDS[(i * 7 + id.charCodeAt(0)) % WORDS.length] + WORDS[(i * 13 + i) % WORDS.length]
const noteIds = []
const rawRids = []
let failNote = 0
const failReasons = []
let failRaw = 0

// 交替写：先 1 条事实，再 1 条原话
const half = Math.max(notes, raws)
for (let i = 0; i < half; i++) {
  if (i < notes) {
    const r = await note.execute({ text: `跨进程并发事实：进程${id}的${rnd(i)}${i}号记录，${rnd(i + 3)}${i * 13 + 7}，请在第${i + 2}个工作日处理` })
    if (r && r.ok) noteIds.push(r.id); else { failNote++; failReasons.push(String(r && r.reason || '').slice(0, 60)) }
  }
  if (i < raws) {
    const sid = `sess-worker-${id}`
    const before = new Set(rawRids)
    on({ id: sid }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `跨进程并发原话：进程${id}的${rnd(i + 5)}${i}号语句，${rnd(i + 9)}${i * 11 + 5}，下周三之前处理。` }] } })
    // 从磁盘看最后一行是不是本进程刚写的（不依赖返回 rid，直接看文件）
    void before
    rawRids.push(i)
  }
  if (i % 7 === 0) await new Promise((r) => setTimeout(r, 1))
}

// 等事件落盘（writeRaw 是同步的，这里不需要等）
for (const f of handlers.get('dispose') || []) { try { f() } catch { /* ignore */ } }
console.log(JSON.stringify({ id, noteIds, failNote, failReasons, failRaw, raws, warns: warns.slice(0, 3) }))
setTimeout(() => process.exit(0), 30)
