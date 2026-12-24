/**
 * 自测：不起宿主，拿一个假 ctx 把 apply() 跑起来，走一遍真实调用序列。
 * 判据：不是"代码没抛错"，而是"落盘的文件里真的能捞出那句话说过的原话"。
 */
import { apply } from '../index.js'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) }
}

const tmp = mkdtempSync(join(tmpdir(), 'memory-tracks-'))
const tools = new Map()
const injected = []
let sessionEventHandler = null

const ctx = {
  logger: { info() {}, warn(m) { console.log('  warn:', m) } },
  on(evt, fn) {
    if (evt === 'session/event') sessionEventHandler = fn
    if (evt === 'agent/created') {
      const agent = { session: { id: 'sess-test-1' }, ctx: { systemPrompt: { context(o) { injected.push(o); return () => {} } } } }
      fn({ agent })
    }
  },
  tools: { register(def) { tools.set(def.name, def) } },
}

apply(ctx, { dir: tmp, reflectAuto: false, owner: false })
// owner:false 说明：rc.5 起 full 默认开 owner；自测的极简假 ctx 无 reflect/宿主模块，
// 默认开只会走 fail-soft（blocked/failed）不占座，但会多打一条 warn、多挂一个 no-op 监听。
// 本套测的是记忆主线，owner 行为由 owner*.test.mjs 覆盖，这里显式关掉保持聚焦。

// 归档用的旧目录要在第一次 assistant 事件之前就位（归档有每小时守卫，只在这轮里跑一次）
const oldDir = join(tmp, 'raw', '2026-01-05')
mkdirSync(oldDir, { recursive: true })
writeFileSync(join(oldDir, 'x1.jsonl'), JSON.stringify({ rid: 'old#1', at: Date.parse('2026-01-05T10:00:00+08:00'), who: '用户', text: '这是一句很老的原话，归档之后也要能解出来' }) + '\n', 'utf8')

const card = () => injected[0].text()
const fire = (type, text, kind) => sessionEventHandler({ id: 'sess-test-1' }, {
  type,
  data: kind === 'user'
    ? { source: { kind: 'user' }, content: [{ type: 'text', text }] }
    : { content: [{ type: 'text', text }] },
})

// ── 基础：注册与注入
const EXPECTED = ['mem_chain', 'mem_note', 'mem_recall', 'mem_glance', 'mem_card', 'mem_card_used', 'mem_recall_used', 'mem_rule_used', 'mem_read', 'mem_status', 'mem_intend', 'mem_diary', 'mem_exp', 'mem_distill', 'mem_mood', 'mem_timeline', 'mem_import', 'mem_export', 'mem_letter', 'mem_poem', 'mem_mark', 'mem_days', 'mem_greet', 'mem_night', 'mem_fridge', 'mem_anniv', 'mem_backup', 'mem_restore', 'mem_search', 'mem_reflect', 'mem_vault', 'mem_source_status', 'mem_source_link', 'mem_trace', 'mem_shadow_report']
ok(EXPECTED.length === 35 && EXPECTED.every((n) => tools.has(n)), `35 个工具全部注册（缺 ${EXPECTED.filter((n) => !tools.has(n)).join(',') || '无'}）`)
ok(tools.size === 35, `对外注册的工具数正好是 35（实际 ${tools.size}）`)
ok(!['mem_health', 'mem_dream', 'mem_conflict', 'mem_recap', 'mem_distill_review', 'mem_distill_undo'].some((n) => tools.has(n)), '旧的拆分工具名不再暴露，统一收进 mem_reflect / mem_distill')
ok(injected.length === 1, '注入卡已注册')
ok(card().includes('多轨记忆'), '注入卡有内容')

// ── 原文轨 + 欠账
fire('user/message', '记住，校园网别预约 20 元包月，封顶就是 20 块', 'user')
fire('assistant/message', '记下了：别预约，直接充 20–30。')
const debtNow = async () => { const r = await tools.get('mem_status').execute({}); return r.debt ? String(r.debt.word) : '' }
ok((await debtNow()) === '记住', '说了「记住」没落笔 → 欠账记下了（mem_status 里）')
const cardBeforeDebt = card()

const recall = await tools.get('mem_recall').execute({ query: '校园网 预约', k: 5 })
ok(recall.raw.length > 0, `原文轨搜到 ${recall.raw.length} 条`)
const rid = recall.raw[0].rid
const read = await tools.get('mem_read').execute({ ref: rid })
ok(read.found && String(read.text).includes('封顶就是 20 块'), 'mem_read 取回的是原话')

const note = await tools.get('mem_note').execute({ text: '校园网包月别预约，直接充 20–30；封顶 20 元/月', layer: 'L2', ref: rid })
ok(note.ok === true, `mem_note 成功（${note.id}）`)
ok((await debtNow()) === '', '落笔后欠账消失')
ok(card() === cardBeforeDebt, '欠账出现又消失，注入卡一个字都没动（不触发前缀重写）')

// ── 情趣：写信、拼诗
const letter = await tools.get('mem_letter').execute({ title: '今天的信', body: '项目文档已经写好，明天发出去。', to: '你' })
const letterPath = join(tmp, 'letters', letter.file)
ok(letter.file && existsSync(letterPath), '信落成 md 了')
ok(readFileSync(letterPath, 'utf8').includes('文档已经写好'), '信里的字没被改写')
const poem = await tools.get('mem_poem').execute({ lines: 3 })
ok((poem.picked || []).length > 0 || !!poem.error, '拼诗能出（或者老实说没有）')
const mood2 = await tools.get('mem_mood').execute({ tag: '感谢' })
ok(typeof mood2.bond === 'number' && mood2.bond > 35, `亲近度会涨（现在 ${mood2.bond}）`)
ok((mood2.advice || []).some((a) => /亲近|比较近|正常|生疏/.test(a)), '亲近度给了对应说法')
const r2 = await tools.get('mem_recall').execute({ query: '校园网', k: 5 })
ok(r2.facts.length > 0 && r2.facts[0].ref === rid, '事实带 ref 指回原话')

const note2 = await tools.get('mem_note').execute({ text: '校园网已改：直接充 30 元，别管包月', layer: 'L2', supersedes: note.id })
ok(note2.ok === true, '被取代的新条落笔成功')
const st1 = await tools.get('mem_status').execute({})
ok(st1.facts === 2 && st1.superseded === 1 && st1.live === 1, `取代关系正确（总 ${st1.facts}/有效 ${st1.live}/被取代 ${st1.superseded}）`)
ok(existsSync(join(tmp, 'facts.jsonl')), 'facts.jsonl 存在')
const flines = readFileSync(join(tmp, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean)
ok(flines.length === 2 && flines.every((l) => { try { JSON.parse(l); return true } catch { return false } }), 'facts.jsonl 一行一条、行行合法 JSON')

// ── 线索轨（不进注入卡：卡恒定，线索走 mem_intend 按需看）
const cardBefore = card()
const th = await tools.get('mem_intend').execute({ text: '周五前把发布说明写完', cue: '发布,说明' })
ok(th.tid && card() === cardBefore, '线索落笔，但注入卡一字不变（卡片恒定才不抖前缀）')
const th2 = await tools.get('mem_intend').execute({ close: th.tid })
ok(th2.open === 0 && card() === cardBefore, '结掉线索后卡仍然一字不变')

// ── 日记轨
const d1 = await tools.get('mem_diary').execute({ text: '今天在整理记忆模块，准备把它开源。' })
ok(d1.count === 1 && existsSync(d1.file), `日记写进 ${d1.file}`)
const d2 = await tools.get('mem_diary').execute({ text: '第二段：测试追加写入，不覆盖。' })
ok(d2.count === 2, '追加不覆盖（同一天两段）')
ok(card() === cardBefore, '写了日记，注入卡还是一字不变')

// ── 经验库：分区落盘；卡上不列明细（列了就等于每次写经验都抖一次前缀）
const c0 = card()
const e1 = await tools.get('mem_exp').execute({ text: '遇到插件改完必须真 import 一次，node --check 不算数。', when: '插件,import', slug: 'plugin-import' })
ok(e1.file === 'work/plugin-import.md' && e1.zone === 'work', `经验默认落 work 区：${e1.file}`)
const e2 = await tools.get('mem_exp').execute({ text: '对方熬夜时先接情绪再说事，别一上来给方案。', when: '熬夜,难受', zone: 'him', slug: 'night-first' })
ok(e2.file === 'him/night-first.md', `him 区落盘：${e2.file}`)
ok(existsSync(join(tmp, 'experiences', 'work', 'plugin-import.md')) && existsSync(join(tmp, 'experiences', 'him', 'night-first.md')), '两个区的文件各自存在')
const wf = readFileSync(join(tmp, 'experiences', 'work', 'plugin-import.md'), 'utf8')
ok(wf.includes('zone: work') && wf.includes('when: 插件, import'), 'work 区文件带 zone 与唤出词')
ok(card() === c0, '写了两条经验，注入卡一字不变')
fire('user/message', '这个插件改完怎么验证', 'user')
ok(card() === c0, '说了话之后注入卡一字不变（前缀缓存稳）')

// ── 情绪轨：本地算，不调模型、不联网
const mo0 = await tools.get('mem_mood').execute({})
ok(Object.keys(mo0.dims).length === 8 && mo0.advice.length >= 1, `默认八维齐全，建议 ${mo0.advice.length} 条`)
const mo1 = await tools.get('mem_mood').execute({ tag: '熬夜' })
ok(mo1.dims.tired > mo0.dims.tired, `熬夜后累：${mo0.dims.tired} → ${mo1.dims.tired}`)
ok(mo1.dims.tired - mo0.dims.tired <= 6, '单次冲击封顶 ±6')
const mo2 = await tools.get('mem_mood').execute({ set: { tired: 100, anger: 100 } })
ok(mo2.dims.tired <= 100 && mo2.dims.anger <= 100, '数值不会超过 100')
ok(mo2.advice.some((a) => a.includes('累得厉害')) && mo2.advice.some((a) => a.includes('在生气')), '累了/生气都有对应的说话方式')
const mo3 = await tools.get('mem_mood').execute({ tag: '被肯定', note: '用户希望回答更像真人' })
ok(existsSync(join(tmp, 'mood.json')) && readFileSync(join(tmp, 'mood.json'), 'utf8').includes('更像真人'), '情绪状态与备注落盘')
ok(card() === c0, '情绪变化不进注入卡（走工具，不抖前缀）')
const moBad = await tools.get('mem_mood').execute({ tag: '乱写的事件' })
ok(!!moBad.error, '未知事件给错误而不是静默')

// ── 时间线
const tl = await tools.get('mem_timeline').execute({ days: 7 })
ok(Array.isArray(tl.days) && tl.days.length >= 1 && tl.days[0].count >= 2, `时间线有 ${tl.days.length} 天、今天 ${tl.days[0].count} 条`)

// ── 导入（含去重）
const imp = join(tmp, 'imp.jsonl')
writeFileSync(imp, [
  JSON.stringify({ at: Date.now() - 86400000, who: '用户', text: '昨天说的一句话：发布流程要先跑测试' }),
  JSON.stringify({ at: Date.now() - 86400000, who: '助手', text: '好的，先跑一遍测试。' }),
  'not-json-line',
].join('\n'), 'utf8')
const ires = await tools.get('mem_import').execute({ path: imp })
ok(ires.written === 2 && ires.skipped === 1, `导入 ${ires.written} 条、跳过 ${ires.skipped} 条（坏行）`)
const ires2 = await tools.get('mem_import').execute({ path: imp })
ok(ires2.written === 0 && ires2.skipped === 3, '重复导入不重复写')
const readImp = await tools.get('mem_read').execute({ ref: (await tools.get('mem_recall').execute({ query: '发布流程' })).raw[0].rid })
ok(readImp.found && readImp.text.includes('发布流程要先跑测试'), '导入的原话能按 rid 取回')

// ── 再落一条带 ref 的事实，给体检度量用
const impRid = (await tools.get('mem_recall').execute({ query: '发布流程' })).raw[0].rid
const note3 = await tools.get('mem_note').execute({ text: '发布前必须先跑测试，不通过就不发', layer: 'L3', ref: impRid })
ok(note3.ok === true, '第三条带 ref 的事实落笔')

// ── 导出
const exp = await tools.get('mem_export').execute({})
ok(existsSync(exp.file) && exp.facts === 2 && exp.diaryDays === 1, `导出 ${exp.bytes} 字节，事实 ${exp.facts} 条、日记 ${exp.diaryDays} 天`)
const md = readFileSync(exp.file, 'utf8')
ok(md.includes('## 事实') && md.includes('## 日记') && md.includes('## 经验'), '导出包里事实/日记/经验都在')

// ── 体检度量
const h = await tools.get('mem_reflect').execute({ action: 'report', dryRun: true, sample: 10, k: 5 })
ok(h.tested === 1 && h.recall === 1, `召回自测：测 ${h.tested} 条，recall@5=${h.recall}`)
ok(h.orphanRatio >= 0 && h.orphanRatio <= 1, `孤儿事实比例可算（${h.orphans}/${h.live}）`)
ok(typeof h.maxChain === 'number' && h.raw >= 3, '取代链与原文条数可算')

// ── 归档：原文轨永不删。超期的日子按月 gzip，压成功才撤原目录
const gzPath = join(tmp, 'archive', '2026-01.jsonl.gz')
ok(existsSync(gzPath), '旧日子被压成 archive/2026-01.jsonl.gz')
ok(!existsSync(oldDir), '压成功之后原目录才撤掉')
ok(existsSync(gzPath) && gunzipSync(readFileSync(gzPath)).toString('utf8').includes('归档之后也要能解出来'), '归档里的原话能解出来（没丢字）')

// ── 压缩快照：宿主折掉老对话那一刻，卡尾要长出「折不掉的把手」
const beforeSnap = card()
ok(!beforeSnap.includes('快照'), '没压缩过时，卡尾没有快照行')
sessionEventHandler({ id: 'sess-test-1' }, { type: 'compaction/start', data: {} })
const withSnap = card()
ok(withSnap.includes('快照'), '压缩来了 → 卡尾贴出快照')
ok(withSnap.includes('在追') || withSnap.includes('最近记的'), '快照里有线索或最近事实')
const snapText = withSnap
sessionEventHandler({ id: 'sess-test-1' }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '折完了，接着干。' }] } })
ok(card() === snapText, '压缩之后卡保持不动（只在压缩那一下变一次，不抖前缀）')

// ── 里程碑 + 一起过日子的天数
const mk1 = await tools.get('mem_mark').execute({ text: '第一次把记忆模块跑通', kind: '第一次' })
ok(mk1.id && mk1.count === 1, `里程碑钉住了（${mk1.id}）`)
await tools.get('mem_mark').execute({ text: '今天插件跑通 45 项自测', kind: '干成' })
ok(existsSync(join(tmp, 'marks.jsonl')), 'marks.jsonl 落盘')
const days = await tools.get('mem_days').execute({})
ok(days.days >= 1 && days.raw > 0 && days.marks === 2, `一起第 ${days.days} 天，原话 ${days.raw} 条，里程碑 ${days.marks} 个`)
ok(typeof days.warm === 'string' && days.warm.length > 0, '天数里带一句暖话')

// ── 问候：本地模板，按钟点换
const gr = await tools.get('mem_greet').execute({})
ok(gr.say && ['morning', 'noon', 'afternoon', 'evening', 'night'].includes(gr.slot), `此刻问候（${gr.slot}）：${gr.say}`)
ok(card() === snapText, '问候不碰注入卡')

// ── 情绪的小方块：好看也算功能
const rendered = tools.get('mem_mood').output.render({}, { dims: { happy: 80, curio: 50, worry: 20, sad: 10, gloom: 10, tired: 90, jealous: 0, anger: 0 }, advice: ['累得厉害：话短，别硬撑，先说要歇'] })
const rtext = Array.isArray(rendered) ? rendered.map((b) => b.text).join('\n') : (rendered.text || '')
ok(/[▁▂▃▄▅▆▇█]{8}/.test(rtext), '情绪渲染带八格小方块')
ok(rtext.includes('♥') && rtext.includes('♡'), '开心值换成一排心')

// ── 日记自带心情标签
await tools.get('mem_mood').execute({ set: { tired: 88 } })
const d3 = await tools.get('mem_diary').execute({ text: '今天累，但值得。' })
const dtext = readFileSync(d3.file, 'utf8')
ok(/^## \d\d:\d\d · \S+\d+$/m.test(dtext), `日记标题带上心情（${(dtext.match(/^## .*$/m) || [])[0]}）`)

// ── 晚安曲：只从他今天说过的话里挑，不编；提示词模板要挡掉
fire('user/message', '今天把测试跑通了，我挺累但高兴', 'user')
const nights = await tools.get('mem_night').execute({})
ok(nights.quote && nights.quote.length > 0, `晚安曲挑到一句：${nights.quote.slice(0, 24)}…`)
ok(nights.rid && nights.say.includes('晚安'), '晚安曲带 ref，也有晚安')
const nightEmpty = await tools.get('mem_night').execute({ day: '2020-01-01' })
ok(!!nightEmpty.error, '没那天的原话就给错误，不编一句假的')

// ── 冰箱贴：三天以前的话
const oldDayDir = join(tmp, 'raw', '2026-10-30')
mkdirSync(oldDayDir, { recursive: true })
writeFileSync(join(oldDayDir, 'o1.jsonl'), JSON.stringify({ rid: 'old#2', at: Date.parse('2026-10-30T21:00:00+08:00'), who: '用户', text: '我记得先备份再改配置，别把数据弄丢了' }) + '\n', 'utf8')
const fr = await tools.get('mem_fridge').execute({})
ok(fr.quote && fr.day === '2026-10-30', `冰箱贴贴的是旧话（${fr.day}）`)

// ── 纪念日：从里程碑里认 MM-DD
const an0 = await tools.get('mem_anniv').execute({})
ok(Array.isArray(an0.list), '纪念日能列（空也不报错）')
const an1 = await tools.get('mem_anniv').execute({ add: '11-08 项目纪念日' })
const hit = (an1.list || []).find((x) => x.date === '11-08')
ok(hit && hit.daysLeft >= 0 && hit.daysLeft <= 366, `加了 11-08，还有 ${hit ? hit.daysLeft : '?'} 天`)
ok(card() === snapText, '纪念日也不碰注入卡')

// ── 归一化去重：同一句话写两遍，只该占一条
const beforeRaw = (await tools.get('mem_status').execute({})).rawCount
fire('user/message', '这句话我一模一样说了两遍，一字不差。', 'user')
fire('user/message', '这句话我一模一样说了两遍，一字不差。', 'user')
const afterRaw = (await tools.get('mem_status').execute({})).rawCount
ok(afterRaw - beforeRaw === 1, `同一句话写两遍只占一条（多了 ${afterRaw - beforeRaw} 条）`)

// ── 使用反馈：被翻出来一次就记一笔
const used = await tools.get('mem_note').execute({ text: '校园网封顶 20 块，别预约包月', layer: 'L2', ref: 'aa11bb22#3' })
await tools.get('mem_recall').execute({ query: '校园网封顶 20', k: 5 })
const again = await tools.get('mem_recall').execute({ query: '校园网封顶 20', k: 5 })
const hitRow = (again.facts || []).find((f) => f.id === used.id)
ok(hitRow && hitRow.hits >= 2, `翻出来会记使用次数（现在 ${hitRow ? hitRow.hits : 0}）`)

// ── 时间窗：before 能把刚写的东西挡在外面
const win = await tools.get('mem_recall').execute({ query: '校园网封顶 20', k: 5, before: '1h' })
ok((win.facts || []).length === 0, 'before 时间窗能排除刚写的')
console.log(`\n${pass} passed, ${fail} failed`)
rmSync(tmp, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
