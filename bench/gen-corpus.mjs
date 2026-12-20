/**
 * M4 确定性合成语料生成器（bench/gen-corpus.mjs）
 *
 * 用法：
 *   node bench/gen-corpus.mjs <目标目录> [--records 10500] [--facts 3200] [--days 35] [--seed 20261220]
 *
 * 设计：
 *   - 纯确定性（mulberry32 伪随机 + 固定模板），同一 seed/规模 → 逐字节相同的语料；
 *   - 中文为主，含少量英文/代码片段、重复文本、多角色、跨 35 天、多会话；
 *   - 事实含有效 / 被取代 / audit:'no' / expired / 不同 layer / private；
 *   - 另生成日记、方法卡、规律、反链、里程碑、线索、经验、信件等核心相关记录；
 *   - 只写调用者给的临时目录：拒绝危险路径（盘符根、home、当前仓库/工作区、系统目录）
 *     与非空目录，避免误写真实数据。
 */
import {
  existsSync, mkdirSync, writeFileSync, readdirSync, statSync, realpathSync,
} from 'node:fs'
import { join, resolve, dirname, parse as parsePath, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')

/** 确定性 PRNG（mulberry32） */
export function makeRng(seed) {
  let a = (Number(seed) >>> 0) || 1
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pad2 = (n) => String(n).padStart(2, '0')
const dayStr = (ms) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// ------------------------------------------------------------------ 危险路径守卫

const normForCompare = (p) => {
  let s = resolve(p)
  try { s = realpathSync(s) } catch { /* 尚不存在：用 resolve 结果 */ }
  return s.replace(/[\\/]+$/, '').toLowerCase()
}

/**
 * 检查目标目录是否可安全写入。
 * 返回 { ok:true } 或 { ok:false, reason }。
 * 规则：
 *   - 不能是文件系统根 / 盘符根 / home 本身 / 系统目录（Windows、Program Files、Users 根）；
 *   - 不能是当前仓库或它的父目录（避免把语料写进源码树/工作区）；
 *   - 目标已存在时必须是空目录（拒绝非空，防止覆盖用户数据）。
 */
export function assertSafeOutDir(outDir) {
  if (!outDir || typeof outDir !== 'string') return { ok: false, reason: '目标目录为空' }
  const abs = resolve(outDir)
  const root = parsePath(abs).root
  const cmp = normForCompare(abs)
  if (cmp === root.replace(/[\\/]+$/, '').toLowerCase()) return { ok: false, reason: '拒绝写文件系统根/盘符根：' + abs }
  const home = normForCompare(homedir())
  if (cmp === home) return { ok: false, reason: '拒绝直接写 home 目录：' + abs }
  if (home.startsWith(cmp + sep.toLowerCase()) || home.startsWith(cmp + '\\')) return { ok: false, reason: '拒绝写 home 的父目录：' + abs }
  const repo = normForCompare(REPO)
  if (cmp === repo || repo.startsWith(cmp + sep) || repo.startsWith(cmp + '\\')) return { ok: false, reason: '拒绝写当前仓库或其父目录：' + abs }
  const sys = ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\users', 'c:\\programdata']
  if (sys.some((s) => cmp === s)) return { ok: false, reason: '拒绝写系统目录：' + abs }
  // 真实数据目录明确拒绝
  const live = normForCompare(join(homedir(), '.dsh', 'memory-tracks'))
  if (cmp === live || cmp.startsWith(live + sep) || cmp.startsWith(live + '\\')) return { ok: false, reason: '拒绝写真实记忆数据目录：' + abs }
  if (existsSync(abs)) {
    let st
    try { st = statSync(abs) } catch (e) { return { ok: false, reason: '目标目录不可访问：' + ((e && e.message) || e) } }
    if (!st.isDirectory()) return { ok: false, reason: '目标路径不是目录：' + abs }
    let entries = []
    try { entries = readdirSync(abs) } catch (e) { return { ok: false, reason: '目标目录不可读：' + ((e && e.message) || e) } }
    if (entries.length) return { ok: false, reason: '目标目录非空，拒绝写入（防止覆盖已有数据）：' + abs }
  }
  return { ok: true, abs }
}

// ------------------------------------------------------------------ 语料模板

const TOPICS = [
  '校园网', '发布流程', '评审会', '数据库迁移', '日志轮转', '接口限流', '备份恢复', '索引重建',
  '桌面配置', '模型加载', '端口占用', '压缩策略', '缓存失效', '权限校验', '文件锁', '测试回归',
  '版本升级', '插件热重载', '长对话摘要', '搜索排序', '时间线', '日记归档', '经验库', '规律提炼',
  '方法卡', '反链', '里程碑', '情绪记录', '导入导出', '年轮页面', '构建脚本', '依赖安装',
  '磁盘空间', '内存占用', '事件循环', '批量任务', '断点续跑', '错误重试', '编码问题', '换行符',
]
const VERBS = ['检查', '调整', '重构', '验证', '记录', '排查', '优化', '合并', '拆分', '回滚', '对比', '梳理']
const OBJECTS = ['配置项', '索引文件', '原始记录', '事实条目', '接口参数', '错误日志', '缓存目录', '时间窗口', '备份包', '测试用例']
const PLACES = ['本地目录', '临时目录', '桌面环境', '插件工作区', '发布分支', '旧版本数据', '新版本候选', '只读目录']
const TIMES = ['今天上午', '昨天下午', '上周三', '前天晚上', '刚才', '刚才那一轮', '上个月', '这周一开始']
const SUFFIX = ['先把原因弄清楚再动手', '别直接覆盖原文件', '留一份可回查的证据', '按步骤一项项来', '结果要能复现', '顺手把测试补上', '注意别把老数据弄丢', '先小范围验证', '记得记录取舍', '别忘了回报数字']

const EN_LINES = [
  'npm test failed with ENOENT on Windows path C:\\Users\\demo\\tmp\\facts.jsonl',
  'The event loop was blocked for 180ms during scanRaw(); consider chunked scanning',
  'git status shows modified index.js and untracked lib/archive.mjs',
  'const rss = process.memoryUsage().rss; console.log(`rss=${(rss / 1048576).toFixed(1)}MB`)',
  'port 18833 is already in use, fallback to another port',
  'SELECT id, text FROM facts WHERE supersedes IS NULL ORDER BY at DESC',
  'HTTP 429 Too Many Requests from upstream, retry after 2s',
]
const CODE_LINES = [
  'function scanRaw(pred, limit) { for (const rec of records) if (pred(rec)) hits.push(rec) }',
  'if (!existsSync(p)) return []',
  'const mtime = statSync(factsFile).mtimeMs',
  'jsonl.split("\\n").filter(Boolean).map(JSON.parse)',
  'throw new Error("index version mismatch: v=1 expected")',
]

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length]

function makeSentence(rng, i) {
  const r = rng()
  if (r < 0.04) return pick(rng, EN_LINES)
  if (r < 0.07) return pick(rng, CODE_LINES)
  const a = pick(rng, TIMES), b = pick(rng, TOPICS), c = pick(rng, VERBS), d = pick(rng, OBJECTS)
  const e = pick(rng, PLACES), f = pick(rng, SUFFIX)
  if (r < 0.45) return `${a}我把${b}的${d}${c}了一遍，${f}。`
  if (r < 0.75) return `${b}这块${c}的时候注意${e}，${f}。`
  return `关于${b}：${a}${c}了${d}，${f}（第 ${i} 次记录）。`
}

const FACT_TOPICS = TOPICS.slice(0, 28)

// ------------------------------------------------------------------ 生成

export function generateCorpus(outDir, opts = {}) {
  const check = assertSafeOutDir(outDir)
  if (!check.ok) throw new Error('gen-corpus: ' + check.reason)
  const abs = check.abs
  const records = Math.max(100, Number(opts.records) || 10500)
  const factCount = Math.max(50, Number(opts.facts) || 3200)
  const days = Math.max(2, Number(opts.days) || 35)
  const seed = Number(opts.seed) || 20261220
  const rng = makeRng(seed)

  const now = Date.now()
  const DAY = 86400e3
  const todayStart = new Date(now)
  todayStart.setHours(0, 0, 0, 0)
  const base = todayStart.getTime()
  // 确定性时间戳：mood.json / debts.json 用固定的「今天 12:00」而不是 Date.now()，
  // 保证同一 seed 在同一天内两次生成逐字节一致（跨天时 base 变，属预期）。
  const fixedNow = base + 12 * 3600e3

  const dirs = ['raw', 'diary', 'cards', 'method', 'experiences', 'experiences/work', 'experiences/him', 'letters', 'blocks', 'threads', 'export', 'reflections', 'traces']
  for (const d of dirs) mkdirSync(join(abs, d), { recursive: true })

  // ---- 原文轨：records 条，跨 days 天，~12 个会话
  const sessions = Array.from({ length: 12 }, (_, i) => `sess-${(0x1000 + i).toString(16)}-m4corpus`)
  const perDay = new Map()
  let ridSeq = 0
  let uidSeq = 0
  const rawRecs = []
  const seenTexts = []
  for (let i = 0; i < records; i++) {
    const dayOff = Math.floor(rng() * days) // 0 = 今天
    const dayMs = base - dayOff * DAY
    const sid = sessions[Math.floor(rng() * sessions.length) % sessions.length]
    const isUser = rng() < 0.62
    const who = isUser ? '用户' : '助手'
    let text = makeSentence(rng, i)
    // 重复文本：少量逐字重复（模拟重放/口头禅），仍保证 rid/uid 唯一
    if (rng() < 0.035 && seenTexts.length) text = seenTexts[Math.floor(rng() * seenTexts.length) % seenTexts.length]
    else if (rng() < 0.2) seenTexts.push(text)
    ridSeq += 1
    uidSeq += 1
    const tag = sid.replace(/^session-/, '').replace(/[^\w.-]/g, '').slice(0, 8)
    const at = dayMs + Math.floor(rng() * 12 * 3600e3) + 9 * 3600e3
    const rec = {
      rid: `${tag}#${ridSeq}`,
      uid: `u${(0x100000 + uidSeq).toString(36)}m4`,
      at,
      sid,
      who,
      text,
      norm: text.toLowerCase(),
      uniq: `${sid}|${who}|${text.toLowerCase()}`,
    }
    if (rng() < 0.015) rec.ns = 'isolated'
    const d = dayStr(at)
    if (!perDay.has(d)) perDay.set(d, new Map())
    const m = perDay.get(d)
    if (!m.has(sid)) m.set(sid, [])
    m.get(sid).push(rec)
    rawRecs.push(rec)
  }
  const dayKeys = [...perDay.keys()].sort()
  for (const d of dayKeys) {
    const ddir = join(abs, 'raw', d)
    mkdirSync(ddir, { recursive: true })
    for (const [sid, list] of perDay.get(d)) {
      writeFileSync(join(ddir, `${sid}.jsonl`), list.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    }
  }

  // ---- 事实轨：factCount 条
  // 2400 有效 + 600 被取代 + 200 audit:'no' + 100 expired（按比例缩放）
  const facts = []
  let fid = 0
  const mkFid = () => `fm4${(0xf0000 + (++fid)).toString(16)}`
  const layers = ['L1', 'L2', 'L2', 'L2', 'L3', 'L3', 'L4', 'L5']
  const total = factCount
  const nSuperseded = Math.round(total * 0.19)
  const nAuditNo = Math.round(total * 0.06)
  const nExpired = Math.round(total * 0.03)
  const nPrivate = Math.round(total * 0.08)
  const nLive = total - nSuperseded - nAuditNo - nExpired
  const factAt = (k) => base - Math.floor(rng() * days * DAY) + (k % 12) * 60000

  const makeFactText = (k) => {
    const t = pick(rng, FACT_TOPICS)
    const o = pick(rng, OBJECTS)
    const v = pick(rng, VERBS)
    const r = rng()
    if (r < 0.5) return `${t}的${o}${v}结论：${pick(rng, SUFFIX)}（#${k}）`
    if (r < 0.8) return `${t}：${pick(rng, TIMES)}${v}${o}，${pick(rng, SUFFIX)}（#${k}）`
    return `${t}相关事实 #${k}：${o}已经${v}过，${pick(rng, PLACES)}可用`
  }
  // 被取代的旧条先造（供新条指向）
  const oldPool = []
  for (let i = 0; i < nSuperseded; i++) {
    const id = mkFid()
    const at = factAt(i)
    const rec = {
      id, at, layer: pick(rng, layers),
      text: `旧结论（待取代）${pick(rng, FACT_TOPICS)}：${pick(rng, OBJECTS)}${pick(rng, VERBS)}过（#${i}）`,
      src: 'mem_note',
    }
    const rawPick = rawRecs[Math.floor(rng() * rawRecs.length) % rawRecs.length]
    if (rawPick) rec.ref = rawPick.rid
    if (rng() < 0.1) rec.ns = 'private'
    facts.push(rec)
    oldPool.push(rec)
  }
  let oldIdx = 0
  for (let i = 0; i < nLive; i++) {
    const id = mkFid()
    const at = factAt(i + 1000)
    const rec = {
      id, at, layer: pick(rng, layers),
      text: makeFactText(i),
      src: 'mem_note',
    }
    if (i % 5 === 0) {
      const rp = rawRecs[Math.floor(rng() * rawRecs.length) % rawRecs.length]
      if (rp) rec.ref = rp.rid
    }
    if (i < nSuperseded && oldPool[oldIdx]) rec.supersedes = oldPool[oldIdx++].id
    if (i < nPrivate) rec.ns = 'private'
    if (i % 37 === 0) rec.imp = Math.round(rng() * 5)
    facts.push(rec)
  }
  for (let i = 0; i < nAuditNo; i++) {
    const id = mkFid()
    facts.push({
      id, at: factAt(i + 2000), layer: pick(rng, layers),
      text: `审计判否：${pick(rng, FACT_TOPICS)}的${pick(rng, OBJECTS)}原话并不支持这条说法（#${i}）`,
      audit: 'no', src: 'mem_note',
    })
  }
  for (let i = 0; i < nExpired; i++) {
    const id = mkFid()
    facts.push({
      id, at: factAt(i + 3000), layer: pick(rng, layers),
      text: `已过期：${pick(rng, FACT_TOPICS)}的临时${pick(rng, OBJECTS)}安排（#${i}）`,
      expired: true, src: 'mem_note',
    })
  }
  // 打乱顺序（但保持确定性）
  for (let i = facts.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)) % (i + 1)
    const t = facts[i]; facts[i] = facts[j]; facts[j] = t
  }
  writeFileSync(join(abs, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')

  // ---- 日记：最近 35 天
  for (let d = 0; d < Math.min(days, 35); d++) {
    const day = dayStr(base - d * DAY)
    const lines = [`# ${day}`, '', `## 09:30 · 平静60`, '']
    for (let k = 0; k < 4; k++) lines.push(`- ${makeSentence(rng, d * 10 + k)}`)
    writeFileSync(join(abs, 'diary', `${day}.md`), lines.join('\n') + '\n', 'utf8')
  }

  // ---- 方法卡：12 张
  const cardTopics = TOPICS.slice(0, 12)
  const cardIds = []
  for (let i = 0; i < cardTopics.length; i++) {
    const id = 'm-' + (0xa10000 + i).toString(16)
    cardIds.push(id)
    const t = cardTopics[i]
    const body = [
      `# ${t}处理卡`, '',
      `**这张卡干什么**：遇到${t}相关的事情时，按这里的步骤核对一遍。`, '',
      '## 翻它的词（triggers）：',
      `${t}, ${t}问题, ${t}处理`, '',
      '## 正文', '',
      '1. 先确认现状与边界。',
      '2. 再按步骤处理并留证据。',
      '3. 最后补一条事实指回原话。',
    ].join('\n') + '\n'
    writeFileSync(join(abs, 'cards', `${id}-${i}.md`), body, 'utf8')
  }

  // ---- 规律与原则
  const rules = []
  for (let i = 0; i < 20; i++) {
    rules.push({
      name: `规律${i + 1}`,
      rule: `${pick(rng, FACT_TOPICS)}相关操作先${pick(rng, VERBS)}再${pick(rng, VERBS)}`,
      check: `说出一件最近${pick(rng, FACT_TOPICS)}的事`,
      status: 'active',
      evidence: [facts[i].id, facts[i + 1].id].filter(Boolean),
    })
  }
  const principles = [
    { p: '先确认再承诺，改了就留痕', rules: ['R1', 'R2', 'R3'] },
    { p: '原文不丢，事实可追溯', rules: ['R4', 'R5'] },
  ]
  writeFileSync(join(abs, 'method', 'rules.json'), JSON.stringify({ rules, principles }, null, 2) + '\n', 'utf8')

  // ---- 反链
  const quote2facts = {}
  const fact2cards = {}
  const card2rules = {}
  for (let i = 0; i < 60; i++) {
    const f = facts[i]
    if (f.ref) {
      if (!quote2facts[f.ref]) quote2facts[f.ref] = []
      quote2facts[f.ref].push(f.id)
    }
    if (i < 24) {
      const c = cardIds[i % cardIds.length]
      if (!fact2cards[f.id]) fact2cards[f.id] = []
      fact2cards[f.id].push(c)
    }
  }
  for (let i = 0; i < cardIds.length; i++) card2rules[cardIds[i]] = [`R${(i % 20) + 1}`, `R${((i + 3) % 20) + 1}`]
  writeFileSync(join(abs, 'backlinks.json'), JSON.stringify({ quote2facts, fact2cards, card2rules, cardSiblings: {}, rule2cards: {} }, null, 2) + '\n', 'utf8')

  // ---- 里程碑 / 线索
  const marks = []
  for (let i = 0; i < 30; i++) marks.push({ id: `mm4${(0x9000 + i).toString(16)}`, at: base - i * DAY + 3600e3, kind: '干成', text: `${pick(rng, FACT_TOPICS)}第 ${i + 1} 次跑通` })
  writeFileSync(join(abs, 'marks.jsonl'), marks.map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8')
  const threads = []
  for (let i = 0; i < 20; i++) {
    const tid = `tm4${(0x8000 + i).toString(16)}`
    threads.push({ tid, at: base - i * DAY, act: 'open', text: `${pick(rng, FACT_TOPICS)}后续要跟进的事项 ${i + 1}`, cue: pick(rng, TOPICS) })
    if (i % 4 === 0) threads.push({ tid, at: base - i * DAY + 7200e3, act: 'close' })
  }
  writeFileSync(join(abs, 'threads.jsonl'), threads.map((t) => JSON.stringify(t)).join('\n') + '\n', 'utf8')

  // ---- 经验库
  for (let i = 0; i < 16; i++) {
    const zone = i % 3 === 0 ? 'him' : 'work'
    const t = pick(rng, TOPICS)
    const body = `---\nzone: ${zone}\nwhen: ${t}, ${t}相关\nat: ${dayStr(base - (i % 30) * DAY)}\n---\n遇到${t}相关的事先${pick(rng, VERBS)}再${pick(rng, VERBS)}。\n`
    writeFileSync(join(abs, 'experiences', zone, `exp-${i}.md`), body, 'utf8')
  }

  // ---- 信件 / 情绪 / 欠账 / 块
  for (let i = 0; i < 5; i++) {
    const day = dayStr(base - i * 3 * DAY)
    writeFileSync(join(abs, 'letters', `${day}-信${i + 1}.md`), `# 信${i + 1}\n\n*写给 你 · ${day}*\n\n今天${makeSentence(rng, i)}\n`, 'utf8')
  }
  writeFileSync(join(abs, 'mood.json'), JSON.stringify({ dims: { happy: 60, curio: 55, worry: 20, sad: 10, gloom: 10, tired: 35, jealous: 0, anger: 0 }, bond: 55, updatedAt: fixedNow }, null, 1) + '\n', 'utf8')
  writeFileSync(join(abs, 'debts.json'), JSON.stringify({ 'sess-1000-m4corpus': { word: '记住', excerpt: '记住把索引重建测一下', at: fixedNow - 3600e3, weight: 1 } }, null, 1) + '\n', 'utf8')
  writeFileSync(join(abs, 'blocks', 'blocks-01.txt'), 'R001 | 2026-11-20 10:00 | 用户 | 这是一条来自块文件的早期原话\nR002 | 2026-11-20 10:05 | 助手 | 好的，已记下这条早期原话\n', 'utf8')

  const summary = {
    outDir: abs,
    seed,
    records: rawRecs.length,
    facts: facts.length,
    factsLive: nLive,
    factsSuperseded: nSuperseded,
    factsAuditNo: nAuditNo,
    factsExpired: nExpired,
    rawDays: dayKeys.length,
    sessions: sessions.length,
    diaries: Math.min(days, 35),
    cards: cardIds.length,
    rules: rules.length,
    marks: marks.length,
    threads: threads.length,
    experiences: 16,
    letters: 5,
  }
  return summary
}

// ------------------------------------------------------------------ CLI

const isMain = (() => {
  try { return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) } catch { return false }
})()

if (isMain) {
  const args = process.argv.slice(2)
  const out = args.find((a) => !a.startsWith('--'))
  const opt = (name, fb) => {
    const i = args.indexOf('--' + name)
    return i >= 0 && args[i + 1] ? args[i + 1] : fb
  }
  if (!out) {
    console.error('用法：node bench/gen-corpus.mjs <临时目录> [--records 10500] [--facts 3200] [--days 35] [--seed 20261220]')
    process.exit(2)
  }
  try {
    const s = generateCorpus(out, {
      records: Number(opt('records', 10500)),
      facts: Number(opt('facts', 3200)),
      days: Number(opt('days', 35)),
      seed: Number(opt('seed', 20261220)),
    })
    console.log(JSON.stringify(s, null, 2))
  } catch (e) {
    console.error(String((e && e.message) || e))
    process.exit(1)
  }
}
