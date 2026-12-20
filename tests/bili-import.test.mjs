/**
 * 只读导入原型测试：用临时 SQLite fixture（bili 同构最小 schema）+ 临时 raw 轨。
 * 判据：不写/不改 bili 库、active/inactive 分离、tier2 递归展开、精确匹配/歧义/unmatched、
 *       幂等、默认 dry-run 不落盘。
 */
import { apply } from '../index.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync, readdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import {
  runBiliImport, readBiliStatus, readRawRecords, loadSessionTextGroups, buildLinks, snapshotBiliDb,
  readMessageIndex, summarizeMessages, messagesFileOf, msgIndexFileOf, dbFingerprint, sameFingerprint,
  buildBlockManifest, readBlockRows, matchSessionLinks,
} from '../lib/bili-import.mjs'
import { traceRef } from '../lib/source-trace.mjs'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

const tmp = mkdtempSync(join(tmpdir(), 'bili-import-test-'))
const dbPath = join(tmp, 'index.db')
const dataDir = join(tmp, 'memory-tracks')
const rawRoot = join(dataDir, 'raw')
mkdirSync(rawRoot, { recursive: true })

// ------------------------------------------------------------------ 造 bili 同构 fixture
const SID = 'session-aaaa1111-bbbb-2222-cccc-333344445555'
const SID2 = 'session-9999aaaa-8888-7777-6666-555544443333'

const content = new Map()
const addContent = (hash, textObj) => {
  const buf = Buffer.from(JSON.stringify(textObj), 'utf8')
  content.set(hash, buf)
  return hash
}

const db = new DatabaseSync(dbPath)
db.exec(`
  CREATE TABLE sessions (session_id TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER);
  CREATE TABLE content (hash TEXT PRIMARY KEY, byte_len INTEGER NOT NULL, refcount INTEGER NOT NULL DEFAULT 0, algo TEXT NOT NULL DEFAULT 'sha256', bytes BLOB NOT NULL);
  CREATE TABLE messages (session_id TEXT NOT NULL, seq INTEGER NOT NULL, msg_id TEXT NOT NULL, ref TEXT, ref_num INTEGER, role TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'message', content_hash TEXT NOT NULL, identity TEXT NOT NULL DEFAULT '', retired_at INTEGER, ts INTEGER, PRIMARY KEY (session_id, seq), UNIQUE (session_id, msg_id, content_hash));
  CREATE TABLE blocks (block_id TEXT NOT NULL, session_id TEXT NOT NULL, ord INTEGER NOT NULL, start_seq INTEGER NOT NULL, end_seq INTEGER NOT NULL, start_ref INTEGER, end_ref INTEGER, tier INTEGER NOT NULL, summary_hash TEXT NOT NULL, one_hash TEXT, supersedes_block_id TEXT, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, covered_hash TEXT NOT NULL, payload_json TEXT NOT NULL, summary_bytes BLOB, start_msgid TEXT, end_msgid TEXT, PRIMARY KEY (session_id, block_id));
`)
db.exec('PRAGMA user_version = 12')
db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(SID, 1, 2)
db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(SID2, 1, 2)

const putContent = (hash, buf) => db.prepare('INSERT INTO content (hash, byte_len, refcount, algo, bytes) VALUES (?, ?, 1, ?, ?)').run(hash, buf.length, 'sha256', buf)

let seq = 0
const msg = (sid, role, kind, obj, ref) => {
  const s = seq++
  const buf = Buffer.from(JSON.stringify(obj), 'utf8')
  const hash = createHash('sha256').update(buf).digest('hex')
  putContent(hash, buf)
  db.prepare('INSERT INTO messages (session_id, seq, msg_id, ref, ref_num, role, kind, content_hash, identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sid, s, obj.id, ref, ref ? Number(String(ref).replace(/^m0*/, '')) || null : null, role, kind, hash, '')
  return s
}

// SID 的消息：
// 0 user text "The approval policy changed ..."（噪音）
// 1 user text "你好，帮我看看"（wireIndex 1）  ← raw 有
// 2 user text "第二行"（同 wireIndex 1，与 1 合并成文本组 "你好，帮我看看\n第二行"） ← raw 有（多 text 块 join）
// 3 assistant reasoning（忽略）
// 4 assistant text "好的，我来看看"（wireIndex 3） ← raw 有
// 5 user text "重复的话"（wireIndex 5）
// 6 user text "重复的话"（wireIndex 7） ← 同文本出现两次 → 歧义
// 7 assistant text "只匹配一次"（wireIndex 9） ← raw 有
msg(SID, 'user', 'text', { id: 'h_0', role: 'user', contentType: 'text', text: 'The approval policy changed from "ask" to "never"', wireIndex: 0 }, 'm00001')
msg(SID, 'user', 'text', { id: 'h_1', role: 'user', contentType: 'text', text: '你好，帮我看看', wireIndex: 1 }, 'm00002')
msg(SID, 'user', 'text', { id: 'h_2', role: 'user', contentType: 'text', text: '第二行', wireIndex: 1 }, 'm00003')
msg(SID, 'assistant', 'reasoning', { id: 'h_3', role: 'assistant', contentType: 'reasoning', text: '思考', wireIndex: 2 }, 'm00004')
msg(SID, 'assistant', 'text', { id: 'h_4', role: 'assistant', contentType: 'text', text: '好的，我来看看', wireIndex: 3 }, 'm00005')
msg(SID, 'user', 'text', { id: 'h_5', role: 'user', contentType: 'text', text: '重复的话', wireIndex: 5 }, 'm00006')
msg(SID, 'user', 'text', { id: 'h_6', role: 'user', contentType: 'text', text: '重复的话', wireIndex: 7 }, 'm00007')
msg(SID, 'assistant', 'text', { id: 'h_7', role: 'assistant', contentType: 'text', text: '只匹配一次', wireIndex: 9 }, 'm00008')

// SID2 一条消息（raw 里没有 → 不产生 link）
msg(SID2, 'user', 'text', { id: 'h_20', role: 'user', contentType: 'text', text: '另一个会话', wireIndex: 0 }, 'm00001')

// blocks：tier1 b1(active), b2(inactive)；tier2 b3(active，directBlockIds=[b1,b2]，无 start/end ref)
const block = (o) => db.prepare('INSERT INTO blocks (block_id, session_id, ord, start_seq, end_seq, start_ref, end_ref, tier, summary_hash, active, created_at, covered_hash, payload_json, summary_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(o.block_id, SID, o.ord, o.start_seq ?? 0, o.end_seq ?? 0, o.start_ref ?? null, o.end_ref ?? null, o.tier, o.summary_hash, o.active ? 1 : 0, 1000, o.covered_hash, JSON.stringify(o.payload), null)

const mkSummary = (hash, obj) => { const buf = Buffer.from(JSON.stringify(obj), 'utf8'); putContent(hash, buf) }
mkSummary('sh1', { text: 'b1 完整覆盖文本', count: 2 })
mkSummary('sh2', { text: 'b2 完整覆盖文本', count: 1 })
mkSummary('sh3', { text: 'b3 完整覆盖文本', count: 3 })

block({ block_id: 'b1', ord: 0, tier: 1, active: true, summary_hash: 'sh1', covered_hash: 'cv1', start_ref: 2, end_ref: 5, start_seq: 1, end_seq: 4, payload: { blockId: 'b1', runId: 'r1', tier: 1, topic: 't1', summary: '短摘要一', directMessageIds: ['h_1', 'h_4'], effectiveMessageIds: ['h_1', 'h_4'], directBlockIds: [] } })
block({ block_id: 'b2', ord: 1, tier: 1, active: false, summary_hash: 'sh2', covered_hash: 'cv2', start_ref: 6, end_ref: 7, start_seq: 5, end_seq: 6, payload: { blockId: 'b2', runId: 'r2', tier: 1, summary: '短摘要二', directMessageIds: ['h_5'], effectiveMessageIds: ['h_5'], directBlockIds: [] } })
block({ block_id: 'b3', ord: 2, tier: 2, active: true, summary_hash: 'sh3', covered_hash: 'cv3', start_ref: null, end_ref: null, start_seq: 0, end_seq: 0, payload: { blockId: 'b3', runId: 'r3', tier: 2, summary: '短摘要三', directMessageIds: [], effectiveMessageIds: [], directBlockIds: ['b1', 'b2'] } })
// b4：指向缺失子块 → 展开失败，应回退 stored 并打标
block({ block_id: 'b4', ord: 3, tier: 2, active: false, summary_hash: 'sh3', covered_hash: 'cv4', start_ref: null, end_ref: null, start_seq: 0, end_seq: 0, payload: { blockId: 'b4', runId: 'r4', tier: 2, summary: '短摘要四', directMessageIds: [], effectiveMessageIds: ['h_5'], directBlockIds: ['b99'] } })
db.close()

// ------------------------------------------------------------------ 造 raw 轨 fixture
const tag = SID.slice('session-'.length, 'session-'.length + 8)
const rawDay = join(rawRoot, '2026-12-19')
mkdirSync(rawDay, { recursive: true })
const rawRecs = [
  { rid: `${tag}#1`, uid: 'u1', at: 1000, sid: SID, who: '用户', text: '你好，帮我看看\n第二行' },
  { rid: `${tag}#2`, uid: 'u2', at: 2000, sid: SID, who: '助手', text: '好的，我来看看' },
  { rid: `${tag}#3`, uid: 'u3', at: 3000, sid: SID, who: '用户', text: '重复的话' },     // 歧义（bili 里两次）
  { rid: `${tag}#4`, uid: 'u4', at: 4000, sid: SID, who: '用户', text: 'raw 里有但 bili 没有' }, // unmatched
  { rid: `${tag}#5`, uid: 'u5', at: 5000, sid: SID, who: '助手', text: '只匹配一次' },
  { rid: `deadbeef#1`, uid: 'u6', at: 6000, sid: 'session-deadbeef-0000', who: '用户', text: '不在 bili 的会话' },
]
writeFileSync(join(rawDay, `${SID.slice(0, 40)}.jsonl`), rawRecs.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')

// 记录 fixture 指纹
const beforeSha = sha256(dbPath)
const beforeMtime = statSync(dbPath).mtimeMs

// ------------------------------------------------------------------ 1. 只读快照不改库
const snap = await snapshotBiliDb(dbPath)
ok(existsSync(snap.path), '一致性快照生成到临时目录')
{
  const sdb = new DatabaseSync(snap.path, { readOnly: true })
  const n = sdb.prepare('SELECT COUNT(*) AS n FROM blocks').get().n
  sdb.close()
  ok(n === 4, '快照副本能读出 4 个块')
}
snap.cleanup()
ok(!existsSync(snap.path), '快照清理后临时文件删除')
ok(sha256(dbPath) === beforeSha && statSync(dbPath).mtimeMs === beforeMtime, '快照只读：源库 sha256/mtime 不变')

// ------------------------------------------------------------------ 2. status
const status = await readBiliStatus(dbPath)
ok(status.exists && status.user_version === 12, 'status 读到 user_version=12')
ok(status.blocks.total === 4 && status.blocks.active === 2 && status.blocks.inactive === 2, 'status：块 4 / active 2 / inactive 2')
ok(status.blocks.by_tier[1] === 2 && status.blocks.by_tier[2] === 2, 'status：tier1=2 / tier2=2')
ok(status.blocks.active_by_tier[2] === 1, 'status：tier2 active=1')
ok(status.sessions === 2 && status.messages === 9, 'status：会话 2 / 消息 9')
ok(sha256(dbPath) === beforeSha && statSync(dbPath).mtimeMs === beforeMtime, 'status 只读：源库不变')

// ------------------------------------------------------------------ 3. dry-run 默认不写 trace
const dry = await runBiliImport({ dbPath, rawRoot, traceDir: join(dataDir, 'trace'), apply: false })
ok(dry.ok && dry.dry_run === true, '默认 dry-run')
ok(!existsSync(join(dataDir, 'trace', 'blocks.jsonl')) && !existsSync(join(dataDir, 'trace', 'links.jsonl')), 'dry-run 不写 trace 文件')
ok(!existsSync(messagesFileOf(join(dataDir, 'trace'))), 'dry-run 不写 messages.jsonl')
ok(dry.messages && dry.messages.total === 9 && dry.messages.with_text === 8, 'dry-run：messages 统计 9 条 / 带文本 8（reasoning 无文本）')
ok(dry.wrote === null, 'dry-run：wrote=null')
ok(dry.db_unchanged === true, 'dry-run 后 bili 库 sha256/mtime 不变')
ok(dry.blocks.total === 4 && dry.blocks.active === 2 && dry.blocks.inactive === 2, 'dry-run 块统计 4/2/2')
ok(dry.blocks.expand_failed === 1, 'dry-run：1 个块展开失败（b4 缺子块）')
ok(dry.raw.records === 6, 'dry-run：raw 6 条')

// ------------------------------------------------------------------ 4. manifest 内容（纯函数层）
const ro = new DatabaseSync(dbPath, { readOnly: true })
const rows = readBlockRows(ro)
const manifest = buildBlockManifest(rows, { includeCoveredText: true })
ro.close()
const mb = (id) => manifest.find((b) => b.block_id === id)
ok(mb('b1').active === true && mb('b2').active === false, 'active/inactive 分开标记')
ok(mb('b1').summary === '短摘要一', 'summary 是短摘要（payload_json.summary）')
ok(mb('b1').covered_text === 'b1 完整覆盖文本', '完整覆盖文本来自 summary_hash→content.bytes，与摘要分开')
ok(mb('b1').summary_hash === 'sh1' && mb('b1').covered_hash === 'cv1', 'summary_hash / covered_hash 保留')
ok(mb('b1').start_ref === '2' && mb('b1').end_ref === '5', 'tier1 start_ref/end_ref 保留')
ok(mb('b3').start_ref === null && mb('b3').end_ref === null, 'tier2 start_ref/end_ref 为空')
ok(JSON.stringify(mb('b3').effective_msg_ids) === JSON.stringify(['h_1', 'h_4', 'h_5']), 'tier2 effective 按 directBlockIds 递归展开')
ok(JSON.stringify(mb('b3').direct_block_ids) === JSON.stringify(['b1', 'b2']), 'tier2 保留 direct_block_ids')
ok(mb('b3').expand_ok === true, 'tier2 展开成功')
ok(mb('b4').expand_ok === false && mb('b4').effective_msg_ids_source === 'stored', '缺子块时展开失败并回退 stored')
ok(mb('b1').run_id === 'r1' && mb('b3').tier === 2, 'run_id / tier 字段')
ok(manifest.every((b) => b.source === 'billion-context' && b.session_id === SID), 'source/session_id 字段')
// includeCoveredText 默认口径：不传或 false → 不内联 covered_text（与 runBiliImport 的 === true 一致）
{
  const ro2 = new DatabaseSync(dbPath, { readOnly: true })
  const rows2 = readBlockRows(ro2)
  ro2.close()
  const mDefault = buildBlockManifest(rows2)
  ok(mDefault.every((b) => !('covered_text' in b)), 'buildBlockManifest 默认不内联 covered_text（默认口径统一为 false）')
  ok(mDefault[0].covered_text_sha256 && mDefault[0].covered_text_bytes > 0, '不内联时仍保留 covered_text_sha256 / covered_text_bytes')
  const mTrue = buildBlockManifest(rows2, { includeCoveredText: true })
  ok(mTrue.some((b) => b.covered_text === 'b1 完整覆盖文本'), 'includeCoveredText:true 才内联 covered_text')
}

// ------------------------------------------------------------------ 5. links 匹配
const rawAll = readRawRecords(rawRoot)
ok(rawAll.length === 6, 'raw 读取 6 条')
const groups = loadSessionTextGroups(new DatabaseSync(dbPath, { readOnly: true }), SID)
ok(groups.length === 5, 'bili 文本组 5 个（噪音与 reasoning 被过滤；多 text 块 join）')
ok(groups[0].text === '你好，帮我看看\n第二行' && groups[0].msg_ids.join(',') === 'h_1,h_2', '多 text 块用 \\n join 且 msg_ids 完整')
ok(groups[1].text === '好的，我来看看' && groups[1].msg_ids.join(',') === 'h_4', 'assistant 文本组')
{
  const rdb = new DatabaseSync(dbPath, { readOnly: true })
  const links = buildLinks(rdb, rawAll, { createdAt: '2026-12-19T00:00:00.000Z' })
  rdb.close()
  const byRid = (rid) => links.find((l) => l.rid === rid)
  ok(byRid(`${tag}#1`)?.method === 'exact_text' && byRid(`${tag}#1`).confidence === 1, '精确匹配：多 text 块 join 的 user 组')
  ok(JSON.stringify(byRid(`${tag}#1`).msg_ids) === JSON.stringify(['h_1', 'h_2']), '匹配带 msg_ids')
  ok(byRid(`${tag}#2`)?.method === 'exact_text' && byRid(`${tag}#2`).msg_ids.join(',') === 'h_4', '精确匹配：assistant 组')
  ok(byRid(`${tag}#3`)?.method === 'ambiguous' && byRid(`${tag}#3`).confidence === 0, '重复文本 → ambiguous（不猜）')
  ok(byRid(`${tag}#3`).msg_ids.length === 0, 'ambiguous 不填 msg_ids')
  ok(byRid(`${tag}#4`)?.method === 'unmatched' && byRid(`${tag}#4`).confidence === 0, 'bili 没有的 raw → unmatched')
  ok(byRid(`${tag}#5`)?.method === 'exact_text' && byRid(`${tag}#5`).msg_ids.join(',') === 'h_7', '精确匹配：只出现一次的文本')
  ok(byRid('deadbeef#1')?.method === 'unmatched', '会话不在 bili → unmatched')
  ok(byRid(`${tag}#1`).text_sha256 === createHash('sha256').update('你好，帮我看看\n第二行', 'utf8').digest('hex'), 'text_sha256 是 raw 原文哈希')
  ok(byRid(`${tag}#1`).sid === SID && byRid(`${tag}#1`).who === '用户' && byRid(`${tag}#1`).uid === 'u1', 'link 带 sid/who/uid')
}

// ------------------------------------------------------------------ 6. apply 幂等 + traceRef
const traceDir = join(dataDir, 'trace')
const a1 = await runBiliImport({ dbPath, rawRoot, traceDir, apply: true })
ok(a1.ok && a1.wrote && existsSync(join(traceDir, 'blocks.jsonl')) && existsSync(join(traceDir, 'links.jsonl')) && existsSync(messagesFileOf(traceDir)), 'apply 写出 blocks.jsonl / links.jsonl / messages.jsonl')
ok(a1.wrote.messages === messagesFileOf(traceDir), 'wrote.messages 指向 trace/messages.jsonl')
ok(a1.wrote.msg_index === msgIndexFileOf(traceDir) && existsSync(msgIndexFileOf(traceDir)), 'apply 写出紧凑索引 trace/msg-index.json')
{
  const midx = JSON.parse(readFileSync(msgIndexFileOf(traceDir), 'utf8'))
  ok(midx.v === 1 && midx.sessions && midx.sessions[SID], 'msg-index.json：v=1 且按 session 分组')
  const u = midx.sessions[SID].user
  const a = midx.sessions[SID].assistant
  ok(u[createHash('sha256').update('你好，帮我看看', 'utf8').digest('hex')] === 'h_1', 'msg-index.json：user 文本哈希 → msg_id')
  ok(a[createHash('sha256').update('好的，我来看看', 'utf8').digest('hex')] === 'h_4', 'msg-index.json：assistant 文本哈希 → msg_id')
  const dupSha = createHash('sha256').update('重复的话', 'utf8').digest('hex')
  ok(Array.isArray(u[dupSha]) && u[dupSha].length === 2, 'msg-index.json：重复文本 → msg_id 数组（供 shadow 判 ambiguous）')
  ok(!JSON.stringify(midx).includes('你好'), 'msg-index.json 不含正文（只有哈希与 id）')
  ok(Object.keys(midx.sessions[SID]).sort().join(',') === 'assistant,user', 'msg-index.json 只含 user/assistant 两类')
  ok(!midx.sessions[SID].user[''] && Object.values(u).every((x) => x && typeof x === 'string' || Array.isArray(x)), 'msg-index.json 无空哈希条目')
}
ok(a1.messages && a1.messages.total === 9 && a1.messages.with_text === 8, 'apply 结果带 messages 统计')
ok(a1.messages.by_kind.text === 8 && a1.messages.by_kind.reasoning === 1, 'messages.by_kind 正确（text 8 / reasoning 1）')
const blocks1 = readFileSync(join(traceDir, 'blocks.jsonl'), 'utf8')
const links1 = readFileSync(join(traceDir, 'links.jsonl'), 'utf8')
const msgs1 = readFileSync(messagesFileOf(traceDir), 'utf8')
ok(blocks1.trim().split('\n').length === 4, 'blocks.jsonl 4 行')
ok(links1.trim().split('\n').length === 6, 'links.jsonl 6 行')
ok(msgs1.trim().split('\n').length === 9, 'messages.jsonl 9 行')
{
  const mi = msgs1.trim().split('\n').map((l) => JSON.parse(l))
  const byId = (id) => mi.find((x) => x.msg_id === id)
  ok(byId('h_1').text_sha256 === createHash('sha256').update('你好，帮我看看', 'utf8').digest('hex'), 'messages.jsonl：h_1 的 text_sha256 是未 trim 原文哈希')
  ok(byId('h_1').text_len === 7 && byId('h_1').role === 'user' && byId('h_1').kind === 'text', 'messages.jsonl：h_1 text_len/role/kind 正确')
  ok(byId('h_1').session_id === SID && byId('h_1').seq === 1, 'messages.jsonl：session_id / seq 正确')
  ok(byId('h_3').text_sha256 === null && byId('h_3').text_len === 0 && byId('h_3').kind === 'reasoning', 'messages.jsonl：reasoning kind 的 text_sha256=null / text_len=0')
  ok(byId('h_5').text_sha256 === byId('h_6').text_sha256, 'messages.jsonl：重复文本两条哈希相同（留给 shadow 判 ambiguous）')
  ok(mi.every((x) => !('text' in x) && !('bytes' in x) && !('payload' in x)), 'messages.jsonl 不含正文/bytes')
  ok(mi.find((x) => x.msg_id === 'h_20').session_id === SID2, 'messages.jsonl 含 SID2 的消息')
}
const a2 = await runBiliImport({ dbPath, rawRoot, traceDir, apply: true })
const blocks2 = readFileSync(join(traceDir, 'blocks.jsonl'), 'utf8')
const links2 = readFileSync(join(traceDir, 'links.jsonl'), 'utf8')
const msgs2 = readFileSync(messagesFileOf(traceDir), 'utf8')
const midx1 = readFileSync(msgIndexFileOf(traceDir), 'utf8')
ok(blocks1 === blocks2, 'blocks.jsonl 重复 apply 字节一致')
ok(links1 === links2, 'links.jsonl 重复 apply 字节一致（created_at 保留）')
ok(msgs1 === msgs2, 'messages.jsonl 重复 apply 字节一致')
ok(JSON.parse(midx1).v === 1, 'msg-index.json 重复 apply 仍可解析且幂等')
ok(sha256(dbPath) === beforeSha && statSync(dbPath).mtimeMs === beforeMtime, 'apply 后 bili 库 sha256/mtime 不变')

{
  const t = traceRef(traceDir, `${tag}#1`)
  ok(t.found && t.links.length === 1 && t.blocks.length >= 1, 'mem_trace 按 rid 查到 link 与块')
  ok(t.blocks.some((b) => b.block_id === 'b1'), 'mem_trace 命中覆盖该消息的块 b1')
  ok(t.blocks.some((b) => b.block_id === 'b3'), 'mem_trace 命中递归覆盖的 tier2 块 b3')
  const tm = traceRef(traceDir, 'm00002')
  ok(tm.found && tm.blocks.some((b) => b.block_id === 'b1'), 'mem_trace 按 bili ref m00002 查块')
  const none = traceRef(traceDir, 'nope#999')
  ok(!none.found && none.links.length === 0, 'mem_trace 查不到返回空')
}

// ------------------------------------------------------------------ 7. 工具层（假 ctx）
const tools = new Map()
const ctx = {
  logger: { info() {}, warn() {} },
  on() {},
  tools: { register(def) { tools.set(def.name, def) } },
}
apply(ctx, { dir: dataDir, reflectAuto: false, biliDbPath: dbPath })
const st = await tools.get('mem_source_status').execute({})
ok(st.ok && st.bili.blocks.total === 4 && st.trace.links.exists && st.trace.links.lines === 6, 'mem_source_status 报告 bili + trace')
ok(st.links.total === 6 && st.links.by_method.exact_text === 3, 'mem_source_status 的 links 统计')
const dl = await tools.get('mem_source_link').execute({})
ok(dl.ok && dl.dry_run === true, 'mem_source_link 默认 dry-run')
const tr = await tools.get('mem_trace').execute({ ref: `${tag}#1` })
ok(tr.found && tr.blocks.length >= 1, 'mem_trace 工具返回 link + 块')
const rendered = tools.get('mem_source_status').output.render({}, st)
ok(Array.isArray(rendered) || (rendered && rendered.type), 'mem_source_status render 可用')

ok(sha256(dbPath) === beforeSha && statSync(dbPath).mtimeMs === beforeMtime, '全流程后 bili 库 sha256/mtime 不变')

// ------------------------------------------------------------------ 8. readMessageIndex：直接读库 + 表缺失不崩
{
  const rdb = new DatabaseSync(dbPath, { readOnly: true })
  const idx = readMessageIndex(rdb)
  rdb.close()
  ok(Array.isArray(idx) && idx.length === 9, 'readMessageIndex：9 条消息')
  const sidKeys = idx.map((x) => `${x.session_id}:${String(x.seq).padStart(4, '0')}`)
  ok(JSON.stringify(sidKeys) === JSON.stringify([...sidKeys].sort()), 'readMessageIndex：按 session_id, seq 排序')
  ok(summarizeMessages(idx).with_text === 8 && summarizeMessages([]).total === 0, 'summarizeMessages 统计')
  const emptyDb = new DatabaseSync(':memory:')
  const emptyIdx = readMessageIndex(emptyDb)
  emptyDb.close()
  ok(Array.isArray(emptyIdx) && emptyIdx.length === 0 && summarizeMessages(emptyIdx).total === 0, 'messages/content 表缺失：readMessageIndex 返回空不崩')
}

// ------------------------------------------------------------------ 9. M1：快照不触碰活库 sidecar
{
  // 9a. 干净库（非 WAL / 无 sidecar）：快照 + status 后活库目录不出现 -wal / -shm
  const cleanDir = join(tmp, 'clean-db')
  mkdirSync(cleanDir, { recursive: true })
  const cleanPath = join(cleanDir, 'index.db')
  copyFileSync(dbPath, cleanPath)
  const cleanBefore = readdirSync(cleanDir).sort()
  const fpBefore = await dbFingerprint(cleanPath)
  const cs = await snapshotBiliDb(cleanPath, { tmpRoot: tmp })
  {
    const sdb = new DatabaseSync(cs.path, { readOnly: true })
    ok(sdb.prepare('SELECT COUNT(*) AS n FROM blocks').get().n === 4, 'M1 干净库：快照副本可读')
    sdb.close()
  }
  cs.cleanup()
  await readBiliStatus(cleanPath)
  ok(JSON.stringify(readdirSync(cleanDir).sort()) === JSON.stringify(cleanBefore), 'M1 干净库：快照/status 后活库目录无新增文件（无 -wal/-shm）')
  const fpAfter = await dbFingerprint(cleanPath)
  ok(sameFingerprint(fpBefore, fpAfter), 'M1 干净库：dbFingerprint 前后一致')

  // 9b. WAL 库（有活 writer，未 checkpoint）：快照要读到 WAL 里的数据，且活库 -wal/-shm 的 sha256/mtime 不变
  const walDir = join(tmp, 'wal-db')
  mkdirSync(walDir, { recursive: true })
  const walPath = join(walDir, 'index.db')
  const writer = new DatabaseSync(walPath)
  writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(a INTEGER); INSERT INTO t VALUES (1);')
  writer.exec('INSERT INTO t VALUES (2)')
  ok(existsSync(walPath + '-wal') && statSync(walPath + '-wal').size > 0, 'M1 WAL fixture：-wal 已存在且非空')
  const walFiles = readdirSync(walDir).sort()
  const walFpBefore = await dbFingerprint(walPath)
  const ws = await snapshotBiliDb(walPath, { tmpRoot: tmp })
  {
    const sdb = new DatabaseSync(ws.path, { readOnly: true })
    const n = sdb.prepare('SELECT COUNT(*) AS n FROM t').get().n
    ok(n === 2, `M1 WAL 库：快照读到 WAL 里未 checkpoint 的数据（${n} 行）`)
    sdb.close()
  }
  ws.cleanup()
  const st2 = await readBiliStatus(walPath)
  ok(st2.warnings.includes('缺表：blocks'), 'M1 WAL 库：readBiliStatus 对缺表返回 0 + warning 不抛')
  const walFpAfter = await dbFingerprint(walPath)
  ok(sameFingerprint(walFpBefore, walFpAfter), 'M1 WAL 库：快照/status 后 index.db 与原有 -wal/-shm 的 sha256/mtime 均不变')
  ok(JSON.stringify(readdirSync(walDir).sort()) === JSON.stringify(walFiles), 'M1 WAL 库：活库目录文件集合不变')
  ok(!readdirSync(walDir).some((f) => f.startsWith('bili-snap-')), 'M1 WAL 库：临时目录不在活库目录下')
  writer.close()
  try { rmSync(walDir, { recursive: true, force: true }) } catch { /* ignore */ }

  // 9c. 打开失败时清理临时目录（m1）
  const snapRoot = join(tmp, 'snap-leak')
  mkdirSync(snapRoot, { recursive: true })
  let threw = false
  try { await snapshotBiliDb(join(tmp, 'no-such-dir', 'missing.db'), { tmpRoot: snapRoot }) } catch { threw = true }
  ok(threw, 'm1 快照失败会抛错')
  ok(readdirSync(snapRoot).filter((f) => f.startsWith('bili-snap-')).length === 0, 'm1 快照失败后临时目录已清理（无 bili-snap-* 残留）')
}

// ------------------------------------------------------------------ 10. m2/m3/m4：损坏 payload / 空库 / 旧 schema 容错
{
  // 10a. 子块 payload_json 损坏 → 视为展开失败，回退 stored 并打标 bad_payload
  const rowsBad = [
    { session_id: 's', block_id: 'p1', ord: 0, tier: 1, active: 1, summary_hash: null, covered_hash: null, payload_json: '{not json', start_ref: null, end_ref: null, start_seq: 0, end_seq: 0, created_at: 0 },
    { session_id: 's', block_id: 'p2', ord: 1, tier: 2, active: 1, summary_hash: null, covered_hash: null, payload_json: JSON.stringify({ directMessageIds: [], effectiveMessageIds: ['h_keep'], directBlockIds: ['p1'] }), start_ref: null, end_ref: null, start_seq: 0, end_seq: 0, created_at: 0 },
  ]
  const mBad = buildBlockManifest(rowsBad)
  const p1 = mBad.find((b) => b.block_id === 'p1')
  const p2 = mBad.find((b) => b.block_id === 'p2')
  ok(p1.expand_ok === false && p1.expand_note && p1.expand_note.bad_payload === true, 'm2 自身 payload_json 损坏：expand_ok=false 且 expand_note.bad_payload=true')
  ok(p2.expand_ok === false && p2.effective_msg_ids_source === 'stored' && JSON.stringify(p2.effective_msg_ids) === JSON.stringify(['h_keep']), 'm2 子块 payload 损坏：父块回退 stored 并打标（不静默丢消息）')
  ok(p2.expand_note && p2.expand_note.missing_blocks.includes('p1'), 'm2 子块损坏记入 missing_blocks')

  // 10b. 空库（无任何表）：readBiliStatus 不抛，返回 0 + warnings
  const emptyPath = join(tmp, 'empty.db')
  const edb = new DatabaseSync(emptyPath)
  edb.close()
  let stEmpty = null
  let eThrew = false
  try { stEmpty = await readBiliStatus(emptyPath) } catch { eThrew = true }
  ok(!eThrew && stEmpty && stEmpty.exists === true && stEmpty.blocks.total === 0 && stEmpty.sessions === 0, 'm3 空库：readBiliStatus 返回 0 不抛')
  ok(Array.isArray(stEmpty.warnings) && stEmpty.warnings.some((w) => w.includes('缺表')), 'm3 空库：warnings 列出缺表')

  // 10c. 旧 schema 缺列：readBlockRows / loadSessionTextGroups / readMessageIndex 容错
  const oldPath = join(tmp, 'old-schema.db')
  const odb = new DatabaseSync(oldPath)
  odb.exec(`
    CREATE TABLE messages (session_id TEXT, seq INTEGER, msg_id TEXT, role TEXT, kind TEXT, content_hash TEXT);
    CREATE TABLE content (hash TEXT, bytes BLOB);
    CREATE TABLE blocks (block_id TEXT, session_id TEXT, ord INTEGER, start_seq INTEGER, end_seq INTEGER, tier INTEGER, summary_hash TEXT, active INTEGER, payload_json TEXT);
  `)
  odb.prepare('INSERT INTO content VALUES (?, ?)').run('c1', Buffer.from(JSON.stringify({ id: 'x', role: 'user', text: '旧库里的原话', wireIndex: 0 }), 'utf8'))
  odb.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?)').run('s-old', 0, 'x', 'user', 'text', 'c1')
  odb.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('oldb', 's-old', 0, 0, 1, 1, null, 1, JSON.stringify({ directMessageIds: ['x'], effectiveMessageIds: ['x'] }))
  let oldErr = null
  let oldGroups = null
  let oldRows = null
  let oldIdx = null
  try {
    oldRows = readBlockRows(odb)
    oldGroups = loadSessionTextGroups(odb, 's-old')
    oldIdx = readMessageIndex(odb)
  } catch (e) { oldErr = e }
  odb.close()
  ok(!oldErr, `m4 旧 schema 缺列：readBlockRows / loadSessionTextGroups / readMessageIndex 不抛（${oldErr ? oldErr.message : 'ok'}）`)
  ok(oldRows && oldRows.length === 1 && oldRows[0].start_ref === null && oldRows[0].one_hash === null, 'm4 旧 schema：缺失列降级为 null')
  ok(oldGroups && oldGroups.length === 1 && oldGroups[0].text === '旧库里的原话' && oldGroups[0].refs.length === 0, 'm4 旧 schema：loadSessionTextGroups 缺 ref 列仍可用')
  ok(oldIdx && oldIdx.length === 1 && oldIdx[0].msg_id === 'x', 'm4 旧 schema：readMessageIndex 仍可用')
}

// ------------------------------------------------------------------ 11. M2：同 wireIndex 混排噪音，先逐条过滤再合并
{
  const SID3 = 'session-real-shape-0000'
  const mdb = new DatabaseSync(join(tmp, 'real-shape.db'))
  mdb.exec(`
    CREATE TABLE sessions (session_id TEXT PRIMARY KEY);
    CREATE TABLE content (hash TEXT PRIMARY KEY, bytes BLOB);
    CREATE TABLE messages (session_id TEXT, seq INTEGER, msg_id TEXT, ref TEXT, role TEXT, kind TEXT, content_hash TEXT);
  `)
  mdb.prepare('INSERT INTO sessions VALUES (?)').run(SID3)
  const realText = '请帮我看看这个报错：TypeError: x is not a function'
  const put = (seq, msgId, ref, role, text) => {
    const buf = Buffer.from(JSON.stringify({ id: msgId, role, contentType: 'text', text, wireIndex: 5 }), 'utf8')
    const h = createHash('sha256').update(buf).digest('hex')
    mdb.prepare('INSERT INTO content VALUES (?, ?)').run(h, buf)
    mdb.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)').run(SID3, seq, msgId, ref, role, 'text', h)
  }
  // 真实形态：同一 wireIndex 5 下混排 真实 user 消息 + system-reminder + 记忆注入 + Time sampled + BLOCKED 图片占位
  put(0, 'u_real', 'm00010', 'user', realText)
  put(1, 'u_rem', 'm00011', 'user', '<system-reminder>context trimmed</system-reminder>')
  put(2, 'u_mem', 'm00012', 'user', '可能相关的记忆，仅供参考：\n- 旧事一条')
  put(3, 'u_time', 'm00013', 'user', 'Time sampled while preparing turn: 2026-12-19')
  put(4, 'u_img', 'BLOCKED', 'user', '[image]')
  put(5, 'a_ok', 'm00014', 'assistant', '好的，我来看看')
  const groupsReal = loadSessionTextGroups(mdb, SID3)
  mdb.close()
  ok(groupsReal.length === 2, `M2 混排：文本组 2 个（真实 user + assistant），实际 ${groupsReal.length}`)
  ok(groupsReal[0]?.text === realText, 'M2 混排：真实 user 消息单独成组，不拼入注入内容')
  ok(groupsReal[0]?.msg_ids.join(',') === 'u_real' && groupsReal[0]?.refs.join(',') === 'm00010', 'M2 混排：msg_ids / refs 只含真实消息')
  ok(!groupsReal.some((g) => /system-reminder|可能相关的记忆|Time sampled|\[image\]/.test(g.text)), 'M2 混排：注入内容不进文本组')
  // 真实 raw 文本能精确对齐
  const realRaw = [{ rid: 'tag#1', uid: 'u1', at: 1, sid: SID3, who: '用户', text: realText }]
  const realLinks = matchSessionLinks(realRaw, groupsReal, { createdAt: '2026-12-19T00:00:00.000Z' })
  ok(realLinks[0].method === 'exact_text' && realLinks[0].msg_ids.join(',') === 'u_real', 'M2 混排：真实 raw 文本精确对齐到真实 msg_id')
  ok(realLinks[0].refs.join(',') === 'm00010', 'M2 混排：link refs 只含真实 ref（不含 BLOCKED）')
}

// ------------------------------------------------------------------ 12. M3：traceRef 用原始 q 匹配 msg_id；bili ref 无 session 线索不跨 session 误配
{
  const tdir = join(tmp, 'trace-m3')
  mkdirSync(tdir, { recursive: true })
  // links 为空（raw 没对齐上）；blocks 里有两个 session 的块，start_ref 都是 m00003 区间
  writeFileSync(join(tdir, 'blocks.jsonl'), [
    { session_id: 'S_A', block_id: 'a1', tier: 1, active: true, start_ref: 'm00001', end_ref: 'm00005', effective_msg_ids: ['h_real_1'], direct_msg_ids: ['h_real_1'], summary: 'A' },
    { session_id: 'S_B', block_id: 'b1', tier: 1, active: true, start_ref: 'm00001', end_ref: 'm00005', effective_msg_ids: ['h_real_2'], direct_msg_ids: ['h_real_2'], summary: 'B' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
  writeFileSync(join(tdir, 'links.jsonl'), '', 'utf8')
  const byMsg = traceRef(tdir, 'h_real_1')
  ok(byMsg.found && byMsg.blocks.length === 1 && byMsg.blocks[0].block_id === 'a1', 'M3 links 为空时按真实 msg_id 仍能查到覆盖块')
  const byRefNoSid = traceRef(tdir, 'm00003')
  ok(!byRefNoSid.found && byRefNoSid.blocks.length === 0, 'M3 bili ref 无 session 线索：不跨 session 误配（返回空）')
  ok(typeof byRefNoSid.hint === 'string' && byRefNoSid.hint.includes('session'), 'M3 bili ref 无 session 线索：返回 hint 提示需要 session')
  const byRefSid = traceRef(tdir, 'm00003', { session: 'S_B' })
  ok(byRefSid.found && byRefSid.blocks.length === 1 && byRefSid.blocks[0].session_id === 'S_B', 'M3 bili ref 带 session 线索：只匹配该 session 的块')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
