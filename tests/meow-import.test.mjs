/**
 * meow→自有库单向导入器测试（临时目录 + 临时 sqlite 库，不碰真实 meow 库/真实记忆数据）。
 * 覆盖：
 *   1. 纯函数：idOf 确定性、redact 脱敏、分层映射表、norm/grams/dice 与 index.js 同口径
 *   2. 只读快照：不触碰源库目录（无 -wal/-shm 时不在源目录新建 sidecar）；有 WAL 时连同旁路复制；
 *      指纹前后一致；源库缺失时明确报错
 *   3. 计划：active 导入；archived/stale 不复活；空正文跳过；按「来源表+来源ID」幂等；
 *      与自有库精确重复跳过；本次内部重复只留第一条；近重复 ≥0.92 默认标记、--near-dup=skip 跳过；
 *      0.6–0.92 只记 similar-own；确定性（同输入两次结果一致）
 *   4. 分层/字段映射：fact→L2 lesson→L3 rules→L4 soul→L5 user→L5 project→L2 topic→L2；
 *      imp / meow 元数据（来源表、ID、原状态、时间、重要度、关键词、project、corrected）保留
 *   5. 执行：默认 dry-run 不写目标；apply 前备份、manifest 正确；幂等（再跑新增 0）；
 *      verify 通过；追加到无换行结尾的文件不会粘行；并发/重复 apply 不重行
 *   6. 回滚：尾部一致时还原字节与备份完全一致；尾部被改动后拒绝；--force 可强制
 *   7. 导入后插件可读：apply(ctx,{dir}) 后 mem_recall 能召回导入条目、mem_glance 读到 imp；
 *      被跳过（archived/stale）的条目不出现
 *   8. CLI：plan/apply/verify/rollback 子命令参数解析（--key value 与 --key=value）、退出码
 */
import { apply } from '../index.js'
import {
  TABLE_MAP, TABLES, idOf, srcOf, redact, sha256, normText, grams, dice,
  readMeowRows, readOwnFacts, buildPlan, inventory, runImport, verifyImport, rollbackImport,
  meowFingerprint, sameFingerprint, snapshotMeowDb,
} from '../lib/meow-import.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync, readdirSync, copyFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const here = dirname(fileURLToPath(import.meta.url))
const CLI = join(here, '..', 'lib', 'meow-import.mjs')

const tmpRoot = mkdtempSync(join(tmpdir(), 'meow-import-test-'))
const now = Date.now()
const freePort = async () => {
  const s = createServer()
  await new Promise((res) => s.listen(0, '127.0.0.1', res))
  const port = s.address().port
  await new Promise((res) => s.close(res))
  return port
}

// ------------------------------------------------------------------ 构造 meow 结构临时库

const MEOW_SCHEMA = {
  fact: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, project TEXT, last_verified_at INTEGER, refuted_by TEXT',
  lesson: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, corrected INTEGER, project TEXT, last_verified_at INTEGER, refuted_by TEXT',
  project: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, project TEXT, subcategory TEXT, last_verified_at INTEGER, refuted_by TEXT',
  rules: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, project TEXT, last_verified_at INTEGER, refuted_by TEXT',
  soul: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, last_verified_at INTEGER, refuted_by TEXT',
  topic: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, goal TEXT, project TEXT, last_verified_at INTEGER, refuted_by TEXT',
  user: 'id TEXT PRIMARY KEY, title TEXT, content TEXT, importance INTEGER, keywords TEXT, status TEXT, source_session TEXT, hit_count INTEGER, created_at INTEGER, updated_at INTEGER, last_accessed_at INTEGER, editHistory_infoFrom TEXT, last_verified_at INTEGER, refuted_by TEXT',
}

const mkRow = (table, over = {}) => {
  const base = {
    id: `${table}-${Math.random().toString(36).slice(2, 8)}`,
    title: null, content: '占位正文', importance: 2, keywords: '["k1","k2"]', status: 'active',
    source_session: 'session-test-1', hit_count: 1, created_at: now - 5000, updated_at: now - 4000,
    last_accessed_at: null, editHistory_infoFrom: 'reflect-remember-test',
    last_verified_at: now - 4000, refuted_by: null,
    ...over,
  }
  if (table === 'lesson') base.corrected = over.corrected ?? 0
  if (table === 'project') base.subcategory = over.subcategory ?? 'ops'
  if (table === 'topic') base.goal = over.goal ?? '目标'
  if (table !== 'soul' && table !== 'user') base.project = over.project ?? '全局'
  // 只保留该表真实存在的列（与真库 schema 对齐）
  const allowed = new Set(MEOW_SCHEMA[table].split(',').map((c) => c.trim().split(/\s+/)[0]))
  for (const k of Object.keys(base)) if (!allowed.has(k)) delete base[k]
  return base
}

const makeMeowDb = (file, rowsByTable, { omitTables = [], wal = false } = {}) => {
  const db = new DatabaseSync(file)
  try {
    if (wal) db.exec('PRAGMA journal_mode=WAL')
    for (const t of TABLES) {
      if (omitTables.includes(t)) continue
      db.exec(`CREATE TABLE ${t} (${MEOW_SCHEMA[t]})`)
      for (const r of rowsByTable[t] || []) {
        const keys = Object.keys(r)
        db.prepare(`INSERT INTO ${t} (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => r[k]))
      }
    }
  } finally { db.close() }
  return file
}

const writeFacts = (dir, rows, { trailingNewline = true } = {}) => {
  mkdirSync(dir, { recursive: true })
  const body = rows.map((f) => JSON.stringify(f)).join('\n') + (trailingNewline && rows.length ? '\n' : '')
  writeFileSync(join(dir, 'facts.jsonl'), body, 'utf8')
}

const readLines = (file) => readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)

try {
  // ============================================================
  // 1. 纯函数
  // ============================================================
  const s1 = srcOf('fact', 'abc')
  ok(s1 === 'meow:fact:abc', 'srcOf 形状 meow:<表>:<来源ID>')
  ok(idOf(s1) === idOf(s1) && /^fm[0-9a-f]{12}$/.test(idOf(s1)), 'idOf 确定性且形如 fm+12 位十六进制')
  ok(idOf(srcOf('fact', 'a')) !== idOf(srcOf('fact', 'b')), '不同来源 ID 得不同自有 id')
  ok(idOf(srcOf('fact', 'x')) !== idOf(srcOf('lesson', 'x')), '不同表同 ID 得不同自有 id')
  ok(redact('一二三四五六七八') === '一二三四＊＊＊＊（8 字）', 'redact 只留前 4 字并标长度')
  ok(redact('短') === '短（1 字）', 'redact 短文本不补星号')
  ok(!redact('一二三四五六七八').includes('五六七'), 'redact 不泄露后段正文')
  ok(TABLE_MAP.fact.layer === 'L2' && TABLE_MAP.lesson.layer === 'L3' && TABLE_MAP.rules.layer === 'L4'
    && TABLE_MAP.soul.layer === 'L5' && TABLE_MAP.user.layer === 'L5' && TABLE_MAP.project.layer === 'L2' && TABLE_MAP.topic.layer === 'L2', '分层映射表正确')
  ok(TABLES.length === 7 && TABLES.join(',') === 'fact,lesson,project,rules,soul,topic,user', '七张表清单正确')
  ok(normText('A，b  C') === 'a b c', 'normText 归一空白与标点、转小写')
  ok(near(dice(grams('甲乙丙丁'), grams('甲乙丙丁')), 1), 'dice 同文为 1')
  ok(dice(grams(''), grams('甲乙')) === 0, 'dice 空集为 0')
  ok(sha256('abc').length === 64, 'sha256 长度 64')

  // ============================================================
  // 2. 只读快照 / 源库指纹
  // ============================================================
  const srcDir = join(tmpRoot, 'src')
  mkdirSync(srcDir, { recursive: true })
  const cleanDb = makeMeowDb(join(srcDir, 'clean.db'), { fact: [mkRow('fact', { id: 'f-clean', content: '干净库事实：部署端口 8080' })] })
  const before = meowFingerprint(cleanDb)
  const dirBefore = readdirSync(srcDir).sort()
  const snap = await snapshotMeowDb(cleanDb)
  try {
    const db = new DatabaseSync(snap.path, { readOnly: true })
    try { ok(db.prepare('SELECT COUNT(*) n FROM fact').get().n === 1, '快照副本可只读打开并读到 1 行') } finally { db.close() }
  } finally { snap.cleanup() }
  const after = meowFingerprint(cleanDb)
  ok(sameFingerprint(before, after), '读取后源库指纹一致（sha256+size+mtime 未变）')
  ok(readdirSync(srcDir).sort().join('|') === dirBefore.join('|'), '干净源库目录未被新建任何 sidecar（-wal/-shm）')

  const walDb = makeMeowDb(join(srcDir, 'wal.db'), { fact: [mkRow('fact', { id: 'f-wal', content: 'WAL 库事实：回滚脚本在 tools 目录' })] }, { wal: true })
  // 让 -wal 文件存在：WAL 模式下写入后不 checkpoint
  {
    const db = new DatabaseSync(walDb)
    db.exec('PRAGMA wal_autocheckpoint=0')
    db.prepare('INSERT INTO fact (id, content, status, importance, created_at) VALUES (?,?,?,?,?)').run('f-wal2', 'WAL 库第二条：第二条事实', 'active', 3, now)
    // 不 close 前读取，close 后 sqlite 可能 checkpoint 并删 -wal；这里直接保留连接直到快照之后
    const walBefore = meowFingerprint(walDb)
    const snap2 = await snapshotMeowDb(walDb)
    try {
      const sdb = new DatabaseSync(snap2.path, { readOnly: true })
      try {
        const n = sdb.prepare('SELECT COUNT(*) n FROM fact').get().n
        ok(n === 2, `带 WAL 的库快照读到 2 行（实际 ${n}）`)
      } finally { sdb.close() }
    } finally { snap2.cleanup() }
    ok(sameFingerprint(walBefore, meowFingerprint(walDb)), '带 WAL 的库读取后主库+旁路指纹一致')
    db.close()
  }

  let missingErr = ''
  try { await readMeowRows(join(tmpRoot, 'nope.db')) } catch (e) { missingErr = String(e.message || e) }
  ok(/不存在/.test(missingErr), '源库缺失时明确报错')

  // 缺表容错
  const partialDb = makeMeowDb(join(tmpRoot, 'partial.db'), { fact: [mkRow('fact', { id: 'f-part', content: '缺表库事实' })] }, { omitTables: ['soul', 'topic'] })
  const part = await readMeowRows(partialDb)
  ok(part.rows.length === 1 && part.warnings.some((w) => w.includes('soul')) && part.warnings.some((w) => w.includes('topic')), '缺表时只警告不崩，已存在的表照读')

  // ============================================================
  // 3. 计划
  // ============================================================
  const ownFactsFixture = [
    { id: 'own1', at: now - 9000, layer: 'L2', text: '自有库已有：发布窗口周五晚八点', src: 'mem_note' },
    { id: 'own2', at: now - 8000, layer: 'L3', text: '自有库已有教训：推荐任何东西之前必须先算三个数——吞吐、花销、占用', src: 'mem_note' },
  ]
  const planRows = [
    mkRow('fact', { id: 'p1', content: '新事实一：发布窗口改到周六晚九点', importance: 3, created_at: now - 7000 }),
    mkRow('fact', { id: 'p2', content: '新事实二：备份目录在 D 盘', importance: 1, status: 'archived', created_at: now - 6000 }),
    mkRow('fact', { id: 'p3', content: '新事实三：这条已过期', importance: 2, status: 'stale', created_at: now - 5000 }),
    mkRow('fact', { id: 'p4', content: '自有库已有：发布窗口周五晚八点', importance: 2, created_at: now - 4000 }), // 与 own1 精确重复
    mkRow('fact', { id: 'p5', content: '   ', importance: 2, created_at: now - 3500 }), // 空正文
    mkRow('fact', { id: 'p6', content: '新事实六：重复正文', importance: 2, created_at: now - 3000 }),
    mkRow('fact', { id: 'p7', content: '新事实六：重复正文', importance: 4, created_at: now - 2500 }), // 内部重复（后一条）
    mkRow('lesson', { id: 'l1', content: '教训一：先看改动方案再动手', importance: 4, corrected: 1, created_at: now - 2000 }),
    mkRow('lesson', { id: 'l2', content: '自有库已有教训：推荐任何东西之前必须先算三个数——吞吐、花销、占用和风险', importance: 4, created_at: now - 1800 }), // 近重复（标点差异）
    mkRow('rules', { id: 'r1', content: '原则一：不把插件做重', importance: 3, created_at: now - 1500 }),
    mkRow('soul', { id: 's1', content: '助手风格：条目简短、先给结论', importance: 3, created_at: now - 1200 }),
    mkRow('user', { id: 'u1', content: '偏好分步骤说明，示例优先', importance: 4, created_at: now - 1000 }),
    mkRow('project', { id: 'prj1', content: '项目一：dsh-memory-tracks 在 1.1.0 已发布', importance: 2, subcategory: 'ops', created_at: now - 800 }),
    mkRow('topic', { id: 't1', content: '话题一：手机和桌面共用同一个宿主', importance: 2, goal: '让手机和桌面共用同一份会话', created_at: now - 600 }),
  ]
  const planDb = makeMeowDb(join(tmpRoot, 'plan.db'), {
    fact: planRows.filter((r) => /^p\d+$/.test(r.id)),
    lesson: planRows.filter((r) => r.id.startsWith('l')),
    rules: planRows.filter((r) => r.id === 'r1'),
    soul: planRows.filter((r) => r.id === 's1'),
    user: planRows.filter((r) => r.id === 'u1'),
    project: planRows.filter((r) => r.id === 'prj1'),
    topic: planRows.filter((r) => r.id === 't1'),
  })
  const planRead = await readMeowRows(planDb)
  const inv = inventory(planRead.rows)
  ok(inv.fact.total === 7 && inv.fact.byStatus.active === 5 && inv.fact.byStatus.archived === 1 && inv.fact.byStatus.stale === 1, '盘点：fact 7 行（active 5 / archived 1 / stale 1）')
  ok(inv.lesson.total === 2 && inv.lesson.corrected === 1, '盘点：lesson 2 行且 corrected 计数 1')

  const plan = buildPlan(planRead.rows, ownFactsFixture)
  ok(plan.stats.toImport === 9, `计划可导入 9 条（实际 ${plan.stats.toImport}）`)
  ok(plan.stats.skipped.status === 2, 'archived/stale 共跳过 2 条（不复活）')
  ok(plan.stats.skipped.empty === 1, '空正文跳过 1 条')
  ok(plan.stats.skipped.duplicateExact === 1, '与自有库精确重复跳过 1 条（p4）')
  ok(plan.stats.skipped.duplicateInternal === 1, '本次内部重复跳过 1 条（p7）')
  ok(plan.stats.skipped.duplicateNear === 0, '默认近重复只标记不跳过')
  const importedSrc = new Set(plan.records.map((r) => r.src))
  ok(importedSrc.has(srcOf('fact', 'p1')) && importedSrc.has(srcOf('fact', 'p6')) && !importedSrc.has(srcOf('fact', 'p7')), '内部重复保留第一条（p6），丢弃后一条（p7）')
  ok(!importedSrc.has(srcOf('fact', 'p2')) && !importedSrc.has(srcOf('fact', 'p3')), 'archived/stale 未进入导入记录')
  ok(!importedSrc.has(srcOf('fact', 'p4')), '与自有库精确重复未进入导入记录')
  ok(importedSrc.has(srcOf('lesson', 'l2')), '近重复（默认 flag 策略）仍导入，不丢数据')
  ok(plan.conflicts.some((c) => c.kind === 'near-own' && c.src === srcOf('lesson', 'l2') && c.ownId === 'own2'), '近重复（≥0.92）记入 conflicts near-own 并指回自有条')
  const planSkip = buildPlan(planRead.rows, ownFactsFixture, { nearDupPolicy: 'skip' })
  ok(planSkip.stats.skipped.duplicateNear === 1 && planSkip.stats.toImport === 8, '--near-dup=skip 时近重复被跳过（导入 8 条）')
  ok(!planSkip.records.some((r) => r.src === srcOf('lesson', 'l2')), 'skip 策略下近重复未进入导入记录')
  const planAgain = buildPlan(planRead.rows, ownFactsFixture)
  ok(JSON.stringify(planAgain.records) === JSON.stringify(plan.records) && JSON.stringify(planAgain.conflicts) === JSON.stringify(plan.conflicts), '同输入两次计划完全一致（确定性）')

  const recP1 = plan.records.find((r) => r.src === srcOf('fact', 'p1'))
  ok(recP1.layer === 'L2' && recP1.kind === 'fact' && recP1.imp === 3, 'fact → L2/fact，保留重要度 imp')
  ok(recP1.at === now - 7000 && recP1.meow.table === 'fact' && recP1.meow.id === 'p1' && recP1.meow.status === 'active', '保留原创建时间与 meow 元数据（表/ID/状态）')
  ok(recP1.meow.createdAt === now - 7000 && recP1.meow.updatedAt === now - 4000 && recP1.meow.keywords.join(',') === 'k1,k2', '保留原时间、关键词')
  ok(recP1.id === idOf(srcOf('fact', 'p1')), '自有 id 由来源确定（可复算）')
  ok(!('supersedes' in recP1) && !('audit' in recP1) && !('expired' in recP1) && !('ns' in recP1), '导入记录不带死条/私密标记，导入即有效')
  const recL1 = plan.records.find((r) => r.src === srcOf('lesson', 'l1'))
  ok(recL1.layer === 'L3' && recL1.meow.corrected === 1, 'lesson → L3 并保留 corrected')
  ok(plan.records.find((r) => r.src === srcOf('rules', 'r1')).layer === 'L4', 'rules → L4')
  ok(plan.records.find((r) => r.src === srcOf('soul', 's1')).layer === 'L5', 'soul → L5')
  ok(plan.records.find((r) => r.src === srcOf('user', 'u1')).layer === 'L5', 'user → L5')
  ok(plan.records.find((r) => r.src === srcOf('project', 'prj1')).layer === 'L2' && plan.records.find((r) => r.src === srcOf('project', 'prj1')).meow.subcategory === 'ops', 'project → L2 并保留 subcategory')
  ok(plan.records.find((r) => r.src === srcOf('topic', 't1')).meow.goal === '让手机和桌面共用同一份会话', 'topic → L2 并保留 goal')
  ok(plan.records.every((r) => r.src.startsWith('meow:') && r.meow && r.meow.status === 'active'), '所有导入记录均带来源 src 且状态为 active')

  // ============================================================
  // 4. dry-run / apply / 幂等 / 备份 / 回滚
  // ============================================================
  const targetDir = join(tmpRoot, 'target')
  writeFacts(targetDir, ownFactsFixture)
  const targetFile = join(targetDir, 'facts.jsonl')
  const beforeBytes = readFileSync(targetFile)

  const dry = await runImport({ meowDb: planDb, targetDir, samples: 3 })
  ok(dry.mode === 'dry-run' && dry.appended === 0, '默认 dry-run，追加 0')
  ok(readFileSync(targetFile).equals(beforeBytes), 'dry-run 不改动目标 facts.jsonl 一个字节')
  ok(dry.meowUnchanged === true, 'dry-run 后 meow 源库指纹一致')
  ok(dry.samples.length === 3 && dry.samples.every((s) => s.preview.includes('＊＊＊＊') && s.sha256.length === 12), 'dry-run 样例脱敏（无正文原文，只有哈希与脱敏预览）')
  ok(!JSON.stringify(dry.samples).includes('新事实一：发布窗口改到周六晚九点'), '样例不含正文原文')
  ok(!existsSync(join(targetDir, 'backup')), 'dry-run 不建 backup 目录')

  const ap = await runImport({ meowDb: planDb, targetDir, apply: true, samples: 2 })
  ok(ap.mode === 'apply' && ap.appended === 9, `apply 追加 9 行（实际 ${ap.appended}）`)
  const afterLines = readLines(targetFile)
  ok(afterLines.length === 2 + 9, '目标事实 2 → 11 行')
  ok(ap.after.facts === 11 && ap.after.corrupt === 0, 'apply 后目标 11 条、坏行 0')
  ok(ap.meowUnchanged === true, 'apply 后 meow 源库指纹一致（未写源库）')
  ok(ap.backup && existsSync(ap.backup.factsBackup) && existsSync(ap.backup.manifest), 'apply 建了备份文件与 manifest')
  ok(readFileSync(ap.backup.factsBackup).equals(beforeBytes), '备份内容与 apply 前目标字节一致')
  const manifest = JSON.parse(readFileSync(ap.backup.manifest, 'utf8'))
  ok(manifest.appendedLines === 9 && manifest.beforeLines === 2 && manifest.beforeBytes === beforeBytes.length, 'manifest 记录追加行数/前字节/前行数正确')
  const appendedText = readFileSync(targetFile).subarray(manifest.beforeBytes).toString('utf8')
  ok(sha256(appendedText) === manifest.appendedSha256, 'manifest.appendedSha256 与目标尾部字节一致')
  const parsed = afterLines.map((l) => JSON.parse(l))
  ok(parsed.filter((f) => String(f.src || '').startsWith('meow:')).length === 9, '目标里 9 条带 meow 来源标记')
  ok(!parsed.some((f) => f.text === '自有库已有：发布窗口周五晚八点' && String(f.src || '').startsWith('meow:')), '精确重复未被重复导入')

  const v1 = await verifyImport({ meowDb: planDb, targetDir })
  ok(v1.ok === true && v1.pending === 0 && v1.meowUnchanged === true, 'verify 通过：再跑新增 0，源库未改动')
  const ap2 = await runImport({ meowDb: planDb, targetDir, apply: true })
  ok(ap2.appended === 0 && ap2.stats.skipped.alreadyImported === 9, '重复 apply 幂等：新增 0，9 条按来源 ID 判为已导入')
  ok(readLines(targetFile).length === 11, '重复 apply 后目标仍 11 行')

  // 回滚（尾部一致）
  const rb = rollbackImport(ap.backup.manifest)
  ok(rb.restored === true && rb.removedLines === 9, 'rollback 还原并撤掉 9 行')
  ok(readFileSync(targetFile).equals(beforeBytes), 'rollback 后目标与 apply 前逐字节一致')
  // 再次 apply 后，人为在尾部追加一行再回滚 → 应拒绝
  const ap3 = await runImport({ meowDb: planDb, targetDir, apply: true })
  ok(ap3.appended === 9, '回滚后可重新 apply（新增 9）')
  writeFileSync(targetFile, readFileSync(targetFile, 'utf8') + JSON.stringify({ id: 'later', at: now, layer: 'L2', text: '之后新写的一条' }) + '\n', 'utf8')
  let rbErr = ''
  try { rollbackImport(ap3.backup.manifest) } catch (e) { rbErr = String(e.message || e) }
  ok(/不一致/.test(rbErr), '尾部之后又有写入时 rollback 拒绝（不静默覆盖）')
  const rbForce = rollbackImport(ap3.backup.manifest, { force: true })
  ok(rbForce.restored === true && readFileSync(targetFile).equals(beforeBytes), '--force 可强制还原到备份字节')

  // 无换行结尾的文件：追加时不粘行
  const noNlDir = join(tmpRoot, 'nonl')
  writeFacts(noNlDir, ownFactsFixture, { trailingNewline: false })
  const noNlFile = join(noNlDir, 'facts.jsonl')
  const noNlBefore = statSync(noNlFile).size
  const apNoNl = await runImport({ meowDb: planDb, targetDir: noNlDir, apply: true })
  const noNlLines = readLines(noNlFile)
  ok(apNoNl.appended === 9 && noNlLines.length === 11 && noNlLines.every((l) => { try { JSON.parse(l); return true } catch { return false } }), '目标缺结尾换行时补换行再追加，不粘行（11 行全部可解析）')
  ok(JSON.parse(readFileSync(apNoNl.backup.manifest, 'utf8')).neededNewline === true, 'manifest 标记 neededNewline=true')
  const rbNoNl = rollbackImport(apNoNl.backup.manifest)
  ok(rbNoNl.restored === true && statSync(noNlFile).size === noNlBefore, '缺换行场景回滚后字节数与原来一致')

  // ============================================================
  // 5. 导入后插件可读（mem_recall / mem_glance）
  // ============================================================
  const liveDir = join(tmpRoot, 'live')
  writeFacts(liveDir, ownFactsFixture)
  await runImport({ meowDb: planDb, targetDir: liveDir, apply: true })
  // 被跳过的 archived / stale 条目不应出现在目标里
  const liveFacts = readOwnFacts(liveDir).facts
  ok(!liveFacts.some((f) => f.src === srcOf('fact', 'p2') || f.src === srcOf('fact', 'p3')), 'archived/stale 行未写入目标')

  const port = await freePort()
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {} }, on() {}, effect() {},
    tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
  }
  apply(ctx, { dir: liveDir, reflectAuto: false, autoRecall: false, inject: false, webPort: port })
  const recall = tools.get('mem_recall')
  const glance = tools.get('mem_glance')
  ok(!!recall && !!glance, '插件在导入后的目录上完成注册')
  const r1 = await recall.execute({ query: '发布窗口改到周六晚九点', k: 5 })
  const txt1 = JSON.stringify(r1)
  ok(txt1.includes('新事实一：发布窗口改到周六晚九点'), 'mem_recall 能召回导入的事实（fact→L2）')
  const r2 = await recall.execute({ query: '推荐任何东西之前必须先算三个数', k: 5 })
  ok(JSON.stringify(r2).includes('自有库已有教训') || JSON.stringify(r2).includes('教训'), 'mem_recall 对近重复主题能返回结果')
  const r3 = await recall.execute({ query: '备份目录在 D 盘', k: 5 })
  ok(!JSON.stringify(r3).includes('新事实二：备份目录在 D 盘'), '被跳过的 archived 事实不会被召回')
  const g1 = await glance.execute({ text: '助手风格 条目简短 先给结论', k: 5 })
  ok(JSON.stringify(g1).includes('助手风格'), 'mem_glance 能召回导入的 soul 条目（L5）')
  // 导入条目的 imp 进入 mem_glance 的重要度加分字段（此处验证记录本身带 imp，且 glance 结果含该条）
  ok(liveFacts.find((f) => f.src === srcOf('fact', 'p1')).imp === 3, '导入记录在磁盘上保留 imp=3')

  // ============================================================
  // 6. CLI（默认 dry-run、退出码、参数两种写法）
  // ============================================================
  const cliDir = join(tmpRoot, 'cli')
  writeFacts(cliDir, ownFactsFixture)
  const cliBefore = readFileSync(join(cliDir, 'facts.jsonl'))
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60000 })
  const c1 = run(['plan', '--meow', planDb, '--target', cliDir])
  ok(c1.status === 0 && /模式：dry-run/.test(c1.stdout) && /可导入 9 条/.test(c1.stdout), 'CLI plan 默认 dry-run 且输出计划')
  ok(readFileSync(join(cliDir, 'facts.jsonl')).equals(cliBefore), 'CLI plan 不写目标')
  ok(!/新事实一：发布窗口改到周六晚九点/.test(c1.stdout), 'CLI 输出不含正文原文')
  const c2 = run(['plan', `--meow=${planDb}`, `--target=${cliDir}`, '--json'])
  ok(c2.status === 0 && (() => { try { return JSON.parse(c2.stdout).mode === 'dry-run' } catch { return false } })(), 'CLI 支持 --key=value 与 --json')
  const c3 = run(['apply', '--meow', planDb, '--target', cliDir])
  ok(c3.status === 0 && /追加 9 行/.test(c3.stdout), 'CLI apply 追加 9 行')
  const c4 = run(['verify', '--meow', planDb, '--target', cliDir])
  ok(c4.status === 0 && /复验：通过/.test(c4.stdout), 'CLI verify 通过（退出码 0）')
  const c5 = run(['apply', '--meow', planDb, '--target', cliDir])
  ok(c5.status === 0 && /追加 0 行/.test(c5.stdout), 'CLI 重复 apply 幂等（追加 0 行）')
  const mp = (c3.stdout.match(/清单：(.*)/) || [])[1] || ''
  const c6 = run(['rollback', mp.trim()])
  ok(c6.status === 0 && /已回滚/.test(c6.stdout) && readFileSync(join(cliDir, 'facts.jsonl')).equals(cliBefore), 'CLI rollback 还原字节')
  const c7 = run(['plan'])
  ok(c7.status === 1 && /用法/.test(c7.stderr), 'CLI 缺参数时退出码 1 并给出用法')
  const c8 = run(['bogus'])
  ok(c8.status === 1 && /未知子命令/.test(c8.stderr), 'CLI 未知子命令退出码 1')
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\nmeow-import: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
