/**
 * 「最近回忆记录 + 一键反馈」针对性测试：临时目录 + 临时端口 + 真实本地服务；不联网、不碰真实数据。
 *
 * 覆盖：
 *   R1  真实 mem_recall → 本地记一条回执（时间/查询摘要/返回的 fact id + 层级/短标题）；返回 shape 不变
 *   R2  上限淘汰（RECEIPT_MAX）、查询/标题截断、明显密钥样式遮盖、坏文件/坏形状容错
 *   R3  回执只记 mem_recall 成功返回；空结果不记；shadow/其他工具不误记
 *   R4  GET /api/wb/recall/receipts：最新在前；private/isolated 快照默认隐藏（include_private=1 才出现）
 *   R5  POST /api/wb/recall/feedback：合法票写入 facts-usage.json（复用 usedOk/usedMiss）；同票幂等；
 *       改票不叠加；撤回复原；未返回 id / 未知回执 / 坏 payload / 非法 vote 一律拒
 *   R6  反馈真实影响后续 mem_recall 排序（与 mem_recall_used 同一套有界系数），且原 mem_recall_used 语义不变
 *   R7  POST /api/wb/recall/clear：需确认；只清回执，不动已学排序权重
 *   R8  HTTP 防线：缺 x-wb-request 403 / 跨源 403 / 非 JSON 415 / 超长 413 / 坏 JSON 不崩 / XSS 文本安全返回
 */
import { apply } from '../index.js'
import {
  RECEIPT_MAX, sanitizePreview, buildRecallReceipt, normalizeReceipts, voteDelta, applyUsageDelta,
} from '../lib/recall-receipts.mjs'
import { usefulnessCalibration } from '../lib/usefulness.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { request } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口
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

const raw = (port, opts = {}) => new Promise((resolve, reject) => {
  const r = request({ host: '127.0.0.1', port, path: opts.path || '/api/wb/meta', method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
  })
  r.on('error', reject)
  if (opts.body) r.write(opts.body)
  r.end()
})

const tmpRoot = mkdtempSync(join(tmpdir(), 'recall-receipts-test-'))

async function startEnv(name, factsRows, extra = {}) {
  const dir = join(tmpRoot, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), factsRows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
  const port = await freePort()
  const tools = new Map()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: join(tmpRoot, 'secrets-' + name), ...extra })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
  return { dir, port, base, tools, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}
const getJson = async (base, p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
const postJson = async (base, p, body, headers = {}) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  let j = null; try { j = await r.json() } catch { /* ignore */ }
  return { status: r.status, body: j }
}

try {
  // ============================================================
  // 0. 纯函数：预览安全化 / 票状态机增量
  // ============================================================
  {
    ok(sanitizePreview('  hello   world \n\n  ') === 'hello world', '纯函数：预览折叠空白与控制字符')
    const long = sanitizePreview('查'.repeat(200))
    ok(long.length === 61 && long.endsWith('…'), `纯函数：预览截断到 ${61} 字符（实际 ${long.length}）`)
    ok(!sanitizePreview('my key sk-abcdef1234567890xyz please').includes('sk-abcdef'), '纯函数：sk- 样式密钥被遮盖')
    ok(!sanitizePreview('Authorization: Bearer abcdefghijklmnop123').includes('abcdefghijklmnop'), '纯函数：Bearer 令牌被遮盖')
    ok(!sanitizePreview('password=hunter2 和 token: abc123').includes('hunter2'), '纯函数：password=/token: 值被遮盖')
    ok(sanitizePreview('正常查询：发布窗口周五晚八点') === '正常查询：发布窗口周五晚八点', '纯函数：普通查询原样保留')

    const longFact = '发布窗口周五晚八点，回滚脚本在 tools 目录，' + '另外这句用来把事实正文撑到超过标题上限，确认回执只留截断后的短标题而不是整条全文。'.repeat(3)
    const rec = buildRecallReceipt('发布窗口', [{ id: 'f1', layer: 'L2', text: longFact }], 2, { now: 1700000000000, rand: () => 0.5 })
    ok(/^r[0-9a-z]{6,32}$/.test(rec.id), '纯函数：回执 id 形状合法（' + rec.id + '）')
    ok(rec.at === 1700000000000 && rec.q === '发布窗口' && rec.n === 1 && rec.rawN === 2, '纯函数：回执字段完整')
    ok(rec.facts[0].id === 'f1' && rec.facts[0].layer === 'L2' && rec.facts[0].title.length <= 81, '纯函数：事实只存 id/层级/截断短标题')
    ok(!('text' in rec.facts[0]) && rec.facts[0].title.length === 81 && rec.facts[0].title.endsWith('…') && !('text' in rec.facts[0]), '纯函数：回执不复制整条事实全文（标题截断到上限）')
    ok(buildRecallReceipt('q', [{ id: 'fp', layer: 'L2', text: 'x', ns: 'private' }], 0, { now: 1, rand: () => 0.5 }).facts[0].p === true, '纯函数：private 事实只打标记')

    // 票状态机：6 种转移 + 同票幂等
    ok(voteDelta('', 'ok').ok === 1 && voteDelta('', 'ok').miss === 0, '状态机：未反馈→ok  ok+1')
    ok(voteDelta('', 'miss').miss === 1 && voteDelta('', 'miss').ok === 0, '状态机：未反馈→miss  miss+1')
    const sw = voteDelta('ok', 'miss')
    ok(sw.ok === -1 && sw.miss === 1, '状态机：ok→miss  ok-1 miss+1（不叠加）')
    const sw2 = voteDelta('miss', 'ok')
    ok(sw2.ok === 1 && sw2.miss === -1, '状态机：miss→ok  ok+1 miss-1')
    ok(voteDelta('ok', '').ok === -1 && voteDelta('ok', '').miss === 0, '状态机：ok→撤回  ok-1 复原')
    ok(voteDelta('miss', '').miss === -1, '状态机：miss→撤回  miss-1 复原')
    ok(voteDelta('ok', 'ok').changed === false && voteDelta('ok', 'ok').ok === 0, '状态机：同票幂等（增量 0）')
    ok(voteDelta('', '').changed === false, '状态机：都未反馈无变化')
    const row = { usedOk: 2, usedMiss: 1 }
    applyUsageDelta(row, { ok: -1, miss: 0 })
    ok(row.usedOk === 1 && row.usedMiss === 1, '状态机：applyUsageDelta 按增量改计数')
    applyUsageDelta(row, { ok: -9, miss: 0 })
    ok(row.usedOk === 0, '状态机：计数下限 0（不会减成负数）')
  }

  // ============================================================
  // 1. R1 真实 mem_recall → 回执；返回 shape 不变
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'fa', at: now - 5000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      { id: 'fb', at: now - 4000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      { id: 'fhi', at: now - 3000, layer: 'L3', text: '部署端口 9090', src: 'mem_note' },
      { id: 'fpriv', at: now - 2000, layer: 'L2', text: '部署端口 9090 私密内容', ns: 'private', src: 'mem_note' },
    ]
    const env = await startEnv('r1', rows)
    try {
      const recall = env.tools.get('mem_recall')
      const r1 = await recall.execute({ query: '部署端口 9090', k: 10 })
      ok(r1.facts.length === 3 && r1.facts.every((f) => typeof f.id === 'string' && typeof f.text === 'string' && !('factor' in f)), 'R1 mem_recall 返回 shape 不变（仍 3 条，无新增字段）')
      ok(Array.isArray(r1.raw), 'R1 mem_recall 仍有 raw 数组')
      ok(existsSync(join(env.dir, 'recall-receipts.json')), 'R1 回执文件已落盘')
      const disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      ok(Array.isArray(disk.receipts) && disk.receipts.length === 1, 'R1 落盘 1 条回执')
      const rec = disk.receipts[0]
      ok(rec.q === '部署端口 9090' && rec.n === 3 && rec.facts.length === 3, 'R1 回执记下查询摘要与 3 条命中')
      ok(rec.facts.map((f) => f.id).join(',') === r1.facts.map((f) => f.id).join(','), 'R1 回执事实 id 顺序与 mem_recall 返回一致')
      ok(rec.facts.every((f) => f.title && f.title.length <= 81 && !('text' in f)), 'R1 每条只存短标题快照，不存全文')
      ok(rec.facts.every((f) => !('text' in f) && typeof f.title === 'string'), 'R1 回执里没有事实全文（只有截断标题）')
      // 默认不返回私密条：不带 include_private 时 fpriv 不进返回
      ok(!r1.facts.some((f) => f.id === 'fpriv'), 'R1 默认不召回私密事实')
      // include_private 时回执给该条打 p 标记
      const r2 = await recall.execute({ query: '部署端口 9090', k: 10, include_private: true })
      ok(r2.facts.some((f) => f.id === 'fpriv'), 'R1 include_private 时私密事实照旧可返回')
      const disk2 = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      const rec2 = disk2.receipts.find((x) => x.facts.some((f) => f.id === 'fpriv'))
      ok(rec2 && rec2.priv === true && rec2.facts.find((f) => f.id === 'fpriv').p === true, 'R1 含私密的回执带 priv 标记，私密条只记标记')
      // 空查询不记回执
      const before = disk2.receipts.length
      const empty = await recall.execute({ query: '   ' })
      ok(empty.facts.length === 0 && JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts.length === before, 'R1 空查询不产生回执')
      // 没有任何命中（只有原话/啥都没有）也不记
      const miss = await recall.execute({ query: '完全不相关zzzzqqqq' })
      ok(miss.facts.length === 0, 'R1 无关查询返回空')
      // 工作台 list 接口：最新在前
      const list = await getJson(env.base, '/api/wb/recall/receipts')
      ok(list.status === 200 && list.body.ok === true && Array.isArray(list.body.receipts), 'R1 GET /api/wb/recall/receipts 正常')
      ok(list.body.receipts.length >= 1 && list.body.receipts[0].q === '部署端口 9090', 'R1 列表最新在前')
      ok(list.body.receipts.every((x) => Array.isArray(x.facts) && typeof x.at === 'number' && typeof x.q === 'string'), 'R1 列表项字段完整')
      // 私密快照默认隐藏
      const withPriv = list.body.receipts.find((x) => x.priv === true)
      ok(withPriv && !withPriv.facts.some((f) => f.id === 'fpriv') && withPriv.hidden === 1, 'R1 含私密回执默认隐藏私密条（hidden=1）')
      const listPriv = await getJson(env.base, '/api/wb/recall/receipts?include_private=1')
      const withPriv2 = listPriv.body.receipts.find((x) => x.priv === true)
      ok(withPriv2 && withPriv2.facts.some((f) => f.id === 'fpriv'), 'R1 显式 include_private=1 时私密条才出现')
    } finally { env.dispose() }
  }

  // ============================================================
  // 2. R2 上限淘汰 / 截断 / 坏文件容错
  // ============================================================
  {
    const now = Date.now()
    const rows = Array.from({ length: RECEIPT_MAX + 8 }, (_, i) => ({ id: 'f' + i, at: now - (RECEIPT_MAX + 8 - i) * 1000, layer: 'L2', text: `批量查询 测试 第${i}条`, src: 'mem_note' }))
    const env = await startEnv('r2', rows)
    try {
      const recall = env.tools.get('mem_recall')
      for (let i = 0; i < RECEIPT_MAX + 8; i++) await recall.execute({ query: `批量查询 测试 第${i}条`, k: 1 })
      const disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      ok(disk.receipts.length === RECEIPT_MAX, `R2 回执上限 ${RECEIPT_MAX}（实际 ${disk.receipts.length}）`)
      ok(disk.receipts[0].q.includes(`第${RECEIPT_MAX + 7}条`), 'R2 淘汰最旧、保留最新（最新在前）')
      ok(!disk.receipts.some((r) => r.q.includes('第0条')), 'R2 最旧的回执已被淘汰')
      // 超长查询：截断
      const longQ = '长查询' + '字'.repeat(500)
      await recall.execute({ query: longQ, k: 1 })
      const disk2 = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      ok(disk2.receipts[0].q.length <= 61, `R2 超长查询被截断（${disk2.receipts[0].q.length} 字符）`)
      // 密钥样式查询：入库前遮盖
      await recall.execute({ query: 'token: abcdef123456 sk-live1234567890abcdef', k: 1 })
      const disk3 = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      ok(!disk3.receipts[0].q.includes('sk-live1234567890abcdef') && !disk3.receipts[0].q.includes('abcdef123456'), 'R2 明显密钥样式查询在回执里被遮盖')
      // 坏文件：写入垃圾 → 再召回仍工作（不崩），回执从空重新开始
      writeFileSync(join(env.dir, 'recall-receipts.json'), '{ this is not json at all', 'utf8')
      const afterBad = await recall.execute({ query: '批量查询 测试 第1条', k: 1 })
      ok(afterBad.facts.length >= 1, 'R2 回执文件损坏时 mem_recall 照常返回')
      const disk4 = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8'))
      ok(disk4.receipts.length === 1 && disk4.receipts[0].q.includes('第1条'), 'R2 损坏后回执重建（只剩新记的 1 条）')
      const listBad = await getJson(env.base, '/api/wb/recall/receipts')
      ok(listBad.status === 200 && listBad.body.ok === true, 'R2 损坏后工作台 list 接口照常 200')
      // 坏形状（不是对象 / 数组里混入垃圾）
      writeFileSync(join(env.dir, 'recall-receipts.json'), JSON.stringify({ receipts: [null, 42, { id: 'bad id!' }, { id: 'r123456', at: 'x', q: 5, facts: [{ id: 'okid', layer: 'L2', title: '标题' }, { id: 'bad id', title: 'x' }] }] }), 'utf8')
      const listShape = await getJson(env.base, '/api/wb/recall/receipts')
      ok(listShape.body.receipts.length === 1 && listShape.body.receipts[0].facts.length === 1 && listShape.body.receipts[0].facts[0].id === 'okid', 'R2 坏形状条目被跳过，合法条目保留')
      const n = normalizeReceipts({ receipts: [{ id: 'r123456', facts: 'not array' }] })
      ok(n.length === 1 && n[0].facts.length === 0, 'R2 normalizeReceipts 对非数组 facts 容错')
    } finally { env.dispose() }
  }

  // ============================================================
  // 3. R5/R6 反馈状态机 + 真实排序变化 + 与 mem_recall_used 兼容
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'fa', at: now - 5000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      { id: 'fb', at: now - 4000, layer: 'L2', text: '部署端口 9090 已确认', src: 'mem_note' },
      { id: 'fhi', at: now - 3000, layer: 'L2', text: '部署端口 9090', src: 'mem_note' },
    ]
    const env = await startEnv('r5', rows)
    try {
      const recall = env.tools.get('mem_recall')
      const used = env.tools.get('mem_recall_used')
      const cold = (await recall.execute({ query: '部署端口 9090', k: 10 })).facts.map((f) => f.id)
      ok(cold.join(',') === 'fhi,fa,fb', `R5 冷启动顺序 fhi,fa,fb（${cold.join(',')}）`)
      const rec = (await getJson(env.base, '/api/wb/recall/receipts')).body.receipts[0]
      ok(rec && rec.facts.some((f) => f.id === 'fb') && rec.facts.some((f) => f.id === 'fa'), 'R5 回执包含 fb 与 fa')

      // 非法请求一律拒
      const bad1 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fhi', vote: 'maybe' })
      ok(bad1.body.ok === false && bad1.body.code === 'bad_vote', 'R5 非法 vote 被拒')
      const bad2 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: 'r000000zzzz', factId: 'fb', vote: 'ok' })
      ok(bad2.body.ok === false && bad2.body.code === 'unknown_receipt', 'R5 未知回执被拒')
      const bad3 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'f_not_returned', vote: 'ok' })
      ok(bad3.body.ok === false && bad3.body.code === 'fact_not_in_receipt', 'R5 回执未返回的 fact id 被拒')
      const bad4 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: '../../etc', factId: 'fb', vote: 'ok' })
      ok(bad4.body.ok === false && bad4.body.code === 'bad_id', 'R5 畸形回执号被拒')
      const bad5 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fb' })
      ok(bad5.body.ok === false && bad5.body.code === 'bad_vote', 'R5 缺 vote 被拒')
      const usageRejected = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(!Object.values(usageRejected).some((r) => (Number(r.usedOk) || 0) > 0 || (Number(r.usedMiss) || 0) > 0), 'R5 被拒请求不写任何 usedOk/usedMiss 计数')

      // 给 fb 点「帮上忙了」
      const v1 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fb', vote: 'ok' })
      ok(v1.body.ok === true && v1.body.changed === true && v1.body.vote === 'ok', 'R5 点「帮上忙了」成功')
      let usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fb && usage.fb.usedOk === 1 && (usage.fb.usedMiss || 0) === 0, 'R5 facts-usage.json 写入 usedOk=1（复用既有字段）')
      ok(v1.body.calibration && v1.body.calibration.usedOk === 1 && v1.body.calibration.factor > 1, `R5 返回校准系数 >1（${v1.body.calibration.factor}）`)
      // 同票重复点：幂等，不重复计票
      const v1b = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fb', vote: 'ok' })
      ok(v1b.body.ok === true && v1b.body.changed === false, 'R5 同票重复点：幂等（changed=false）')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fb.usedOk === 1, 'R5 重复点不重复计票（usedOk 仍 1）')

      // 真实排序变化：下一次 mem_recall fb 升到 fa 前，但不越过明显更高分的 fhi
      const warm = (await recall.execute({ query: '部署端口 9090', k: 10 })).facts.map((f) => f.id)
      ok(warm[0] === 'fhi' && warm.indexOf('fb') < warm.indexOf('fa'), `R6 正反馈后 fb 升到 fa 前（${warm.join(',')}）`)

      // 改票：fb ok → miss（不叠加）
      const v2 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fb', vote: 'miss' })
      ok(v2.body.ok === true && v2.body.changed === true && v2.body.vote === 'miss', 'R5 改票 ok→miss 成功')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fb.usedOk === 0 && usage.fb.usedMiss === 1, `R5 改票不叠加（usedOk=0 usedMiss=1，实际 ${usage.fb.usedOk}/${usage.fb.usedMiss}）`)
      // 刷新后回执状态持久一致
      const listAfter = (await getJson(env.base, '/api/wb/recall/receipts')).body.receipts.find((x) => x.id === rec.id)
      ok(listAfter && listAfter.facts.find((f) => f.id === 'fb').vote === 'miss', 'R5 刷新后票状态持久一致（fb=miss）')
      // 顶部统计口径：limit 只限制返回条数，total/stats 仍按全部回执算（总览只取前 8 条展示）
      const lim1 = (await getJson(env.base, '/api/wb/recall/receipts?limit=1')).body
      ok(lim1.receipts.length === 1 && lim1.total >= 2, `R5 limit 只截断返回列表，total 仍是全部回执数（${lim1.receipts.length}/${lim1.total}）`)
      ok(lim1.stats.miss === 1 && lim1.stats.ok === 0 && !lim1.receipts.some((r) => r.id === rec.id), 'R5 limit=1 时 stats 仍按全部回执统计（不是只算返回的那 1 条）')
      // 改票后排序：fb 变回 fa 后（负反馈）
      const missOrder = (await recall.execute({ query: '部署端口 9090', k: 10 })).facts.map((f) => f.id)
      ok(missOrder.indexOf('fa') < missOrder.indexOf('fb'), `R6 负反馈后 fb 回到 fa 后（${missOrder.join(',')}）`)

      // 撤回：miss → none 复原（计数回到 0）
      const v3 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fb', vote: 'none' })
      ok(v3.body.ok === true && v3.body.changed === true && v3.body.vote === '', 'R5 撤回（none）成功')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok((usage.fb.usedOk || 0) === 0 && (usage.fb.usedMiss || 0) === 0, 'R5 撤回后计数复原为 0/0')
      const coldAgain = (await recall.execute({ query: '部署端口 9090', k: 10 })).facts.map((f) => f.id)
      ok(coldAgain.join(',') === cold.join(','), `R6 撤回后排序复原（${coldAgain.join(',')}）`)

      // 再给 fa 一次负反馈：fa 在 fb 后（不剔除）
      const v4 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fa', vote: 'miss' })
      ok(v4.body.ok === true, 'R5 给 fa 点「没用」成功')
      const afterFaMiss = (await recall.execute({ query: '部署端口 9090', k: 10 })).facts.map((f) => f.id)
      ok(afterFaMiss.includes('fa') && afterFaMiss.indexOf('fb') < afterFaMiss.indexOf('fa'), `R6 负反馈只降位不剔除（${afterFaMiss.join(',')}）`)

      // 原 mem_recall_used 语义不变：一次只反馈部分 ids、ok=false 仍照旧累计
      const u1 = await used.execute({ ids: ['fa'], ok: true })
      ok(u1.n === 1 && u1.ok === true, 'R6 mem_recall_used 旧语义不变（部分 ids 正反馈）')
      const u2 = await used.execute({ ids: ['fb'], ok: false })
      ok(u2.n === 1 && u2.ok === false, 'R6 mem_recall_used 旧语义不变（ok=false）')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fa.usedOk === 1 && usage.fa.usedMiss === 1 && usage.fb.usedMiss === 1, 'R6 工具路径与工作台路径写同一对计数（叠加正确）')
      // 工具写完后工作台再撤回 fa 的 miss：只剩工具那次 ok
      const v5 = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rec.id, factId: 'fa', vote: 'none' })
      ok(v5.body.ok === true, 'R5 工作台撤回 fa 的 miss 成功')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fa.usedOk === 1 && usage.fa.usedMiss === 0, `R6 工作台撤回只减它自己那票，不碰工具那票（${usage.fa.usedOk}/${usage.fa.usedMiss}）`)
      const cal = usefulnessCalibration({}, usage.fa)
      ok(cal.usedOk === 1 && cal.factor > 1, 'R6 校准系数与 usefulnessCalibration 一致')

      // R7 清空回执：需确认；只清回执不动权重
      const c0 = await postJson(env.base, '/api/wb/recall/clear', {})
      ok(c0.body.ok === false && c0.body.code === 'need_confirm', 'R7 清空回执需要 confirm:true')
      const c1 = await postJson(env.base, '/api/wb/recall/clear', { confirm: true })
      ok(c1.body.ok === true && c1.body.cleared >= 1 && c1.body.weightsKept === true, 'R7 清空回执成功且声明权重保留')
      const afterClear = await getJson(env.base, '/api/wb/recall/receipts')
      ok(afterClear.body.receipts.length === 0 && afterClear.body.total === 0, 'R7 清空后列表为空')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.fa.usedOk === 1 && usage.fb.usedMiss === 1, 'R7 清空回执不抹掉已学排序权重（facts-usage.json 保留）')
    } finally { env.dispose() }
  }

  // ============================================================
  // 4. R8 HTTP 防线 + XSS 文本
  // ============================================================
  {
    const now = Date.now()
    const rows = [
      { id: 'fx', at: now - 2000, layer: 'L2', text: '<img src=x onerror=alert(1)> 注入标题样本', src: 'mem_note' },
    ]
    const env = await startEnv('r8', rows)
    try {
      const recall = env.tools.get('mem_recall')
      const rec = await recall.execute({ query: '<script>alert(1)</script> 注入标题样本', k: 5 })
      ok(rec.facts.length >= 1, 'R8 含 XSS 载荷的查询/事实照常召回')
      const list = await getJson(env.base, '/api/wb/recall/receipts')
      const payload = JSON.stringify(list.body)
      ok(list.status === 200 && payload.includes('<script>alert(1)</script>'), 'R8 回执 JSON 原样返回 XSS 文本（前端用 textContent 渲染，不拼 HTML）')
      const rid = list.body.receipts[0].id
      const fid = list.body.receipts[0].facts[0].id

      // 缺 x-wb-request → 403
      const r403 = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'POST', headers: { host: `127.0.0.1:${env.port}`, 'content-type': 'application/json' }, body: JSON.stringify({ receiptId: rid, factId: fid, vote: 'ok' }) })
      ok(r403.status === 403, 'R8 缺 x-wb-request → 403')
      // 跨源 Origin → 403
      const rCross = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'POST', headers: { host: `127.0.0.1:${env.port}`, 'content-type': 'application/json', 'x-wb-request': '1', origin: 'http://evil.example' }, body: JSON.stringify({ receiptId: rid, factId: fid, vote: 'ok' }) })
      ok(rCross.status === 403, 'R8 跨源 Origin → 403')
      // 同机其它端口 Origin → 403
      const rPort = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'POST', headers: { host: `127.0.0.1:${env.port}`, 'content-type': 'application/json', 'x-wb-request': '1', origin: `http://127.0.0.1:${env.port + 1}` }, body: JSON.stringify({ receiptId: rid, factId: fid, vote: 'ok' }) })
      ok(rPort.status === 403, 'R8 同机其它端口 Origin → 403')
      // 非 JSON Content-Type → 415
      const r415 = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'POST', headers: { host: `127.0.0.1:${env.port}`, 'content-type': 'text/plain', 'x-wb-request': '1' }, body: JSON.stringify({ receiptId: rid, factId: fid, vote: 'ok' }) })
      ok(r415.status === 415, 'R8 非 JSON Content-Type → 415')
      // 坏 JSON → 不崩，按 {} 处理 → 业务错误 200 { ok:false }
      const rBad = await postJson(env.base, '/api/wb/recall/feedback', '{ not json')
      ok(rBad.status === 200 && rBad.body.ok === false, 'R8 坏 JSON 不崩（返回 ok:false）')
      // 超长 body → 413
      const huge = JSON.stringify({ receiptId: rid, factId: fid, vote: 'ok', pad: 'x'.repeat(70 * 1024) })
      const r413 = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'POST', headers: { host: `127.0.0.1:${env.port}`, 'content-type': 'application/json', 'x-wb-request': '1' }, body: huge })
      ok(r413.status === 413, 'R8 超长 body → 413')
      // 超长字段 → 业务拒
      const rLong = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rid, factId: 'f'.repeat(100), vote: 'ok' })
      ok(rLong.body.ok === false, 'R8 超长 factId 被拒')
      // 错误方法 PUT → 405
      const r405 = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'PUT', headers: { host: `127.0.0.1:${env.port}` } })
      ok(r405.status === 405, 'R8 PUT → 405')
      // GET feedback 不在只读白名单 → 404
      const r404 = await raw(env.port, { path: '/api/wb/recall/feedback', method: 'GET', headers: { host: `127.0.0.1:${env.port}` } })
      ok(r404.status === 404, 'R8 GET /recall/feedback → 404')
      // 错误响应不泄路径/内部栈
      const rBadId = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: 'r000000zzzz', factId: fid, vote: 'ok' })
      ok(!String(rBadId.body.error).includes(env.dir) && !/at .*\.m?js/.test(String(rBadId.body.error)), 'R8 错误响应不含本地路径或内部栈')
      // 合法请求仍成功
      const good = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rid, factId: fid, vote: 'ok' })
      ok(good.body.ok === true && good.body.vote === 'ok', 'R8 合法同源请求成功')
    } finally { env.dispose() }
  }
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
