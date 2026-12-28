/**
 * 产品化闭环端到端测试（第二轮）：临时目录 + 假 ctx + 随机端口 + 本地 mock 模型。
 * 不联网、不碰真实数据目录/真实 Key；每条都查磁盘、重载后状态或失败回滚，不只看 HTTP 200。
 *
 * 覆盖：
 *   A. 白名单非空时工作台六个写入口仍可用（受信内部调用），对外工具调用仍被拒
 *   B. 恢复/导入一次性 plan token（缺失/不匹配/复用/过期 被拒；路径一致才执行）
 *   C. 导出唯一文件名 + 真实字节数 + 同日两次导出不重复追加
 *   D. 索引重建：可写=persisted；index 被占位=rebuilt:false + warning，内存检索仍可用
 *   E. 自动整理：availability 分项；本地反思真实落盘；手动模型归纳（mock）写候选；升格/撤销真实生效；无 Key 不联网
 *   F. 搜索下推：raw 全库 q/role、facts 全库 q/layer 与 matched；旧数据超出单页也能命中
 *   G. 备份安全：同毫秒不撞名；压缩炸弹拒绝；备份不含 key；功能开关端到端持久化
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { TEST_WORKBENCH_STORE_OPTS } from './test-safe-storage.mjs'
import { readTgzBuffer, writeTgz } from '../lib/archive.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, renameSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { createServer as createNet } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync, createGzip } from 'node:zlib'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口：临时端口偶发落到这些端口会让 fetch 直接报 bad port
const freePort = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const s = createNet()
    await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const p = s.address().port
    await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}
const tmpRoot = mkdtempSync(join(tmpdir(), 'prod-ready-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

async function startMock(handler) {
  const calls = []
  const srv = createHttp((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body }
      calls.push(rec)
      try { handler(rec, res) } catch { try { res.writeHead(500); res.end('err') } catch { /* ignore */ } }
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  return { port, base: `http://127.0.0.1:${port}/v1`, calls, close: () => new Promise((r) => srv.close(r)) }
}

async function startEnv(dir, cfg = {}) {
  const port = await freePort()
  const tools = new Map()
  const handlers = new Map()
  let sessionEvent = null
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, [])
      handlers.get(evt).push(fn)
      if (evt === 'session/event') sessionEvent = fn
    },
    effect() {},
    tools: { register(d) { tools.set(d.name, d); return () => { tools.delete(d.name) } } },
  }
  const secretsDir = cfg.distillSecretsDir || join(tmpRoot, 'secrets-' + Math.random().toString(36).slice(2, 8))
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: secretsDir, distillStoreOpts: TEST_WORKBENCH_STORE_OPTS, ...cfg })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(25) }
  const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
  const postJson = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body || {}) })
    return { status: r.status, body: await r.json() }
  }
  const fire = (type, text, kind) => sessionEvent && sessionEvent({ id: 'sess-pr-1' }, {
    type, data: kind === 'user' ? { source: { kind: 'user' }, content: [{ type: 'text', text }] } : { content: [{ type: 'text', text }] },
  })
  return { port, base, tools, getJson, postJson, fire, secretsDir, dispose: () => { for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } } } }
}

// ─────────────────────────────────────────────────────────────── A
test('A 白名单非空：工作台六写入口全部可用并真实落盘；对外无会话调用仍被拒', async () => {
  const dir = join(tmpRoot, 'wl'); mkdirSync(dir, { recursive: true })
  const wl = join(tmpRoot, 'allowed-ws'); mkdirSync(wl, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '白名单测试事实：端口 9090', audit: 'ok' }) + '\n', 'utf8')
  const env = await startEnv(dir, { allowedWorkspaceDirs: [wl] })
  try {
    // 对外工具调用（无会话）被拒
    const denied = await env.tools.get('mem_note').execute({ text: '不该写进去' })
    assert.equal(denied.ok, false); assert.match(denied.error, /白名单/)
    // 对外工具调用（会话在白名单内）可用
    const allowed = await env.tools.get('mem_note').execute({ text: '白名单内的会话写入' }, { agent: { session: { id: 's1', cwd: wl } } })
    assert.notEqual(allowed.ok, false)
    // 1) 备份
    const bk = await env.postJson('/api/wb/backup', { label: 'wl' })
    assert.equal(bk.body.ok, true, JSON.stringify(bk.body).slice(0, 200))
    assert.equal(existsSync(bk.body.result.file), true)
    // 2) 恢复 plan → do
    const rp = await env.postJson('/api/wb/restore/plan', { path: bk.body.result.file })
    assert.equal(rp.body.ok, true); assert.match(rp.body.token, /^pt-/)
    const rd = await env.postJson('/api/wb/restore', { path: bk.body.result.file, confirm: true, token: rp.body.token })
    assert.equal(rd.body.ok, true, JSON.stringify(rd.body).slice(0, 200))
    // 3) 导入 plan → do
    const impFile = join(dir, 'imports', 'p.jsonl'); mkdirSync(join(dir, 'imports'), { recursive: true })
    writeFileSync(impFile, JSON.stringify({ at: Date.now() - 1000, who: '用户', text: '白名单导入原话甲' }) + '\n', 'utf8')
    const ip = await env.postJson('/api/wb/import/plan', { path: impFile })
    assert.equal(ip.body.ok, true); assert.equal(ip.body.plan.written, 1)
    const ido = await env.postJson('/api/wb/import', { path: impFile, confirm: true, token: ip.body.token })
    assert.equal(ido.body.ok, true); assert.equal(ido.body.result.written, 1)
    const rawDay = readdirSync(join(dir, 'raw'))[0]
    assert.match(readFileSync(join(dir, 'raw', rawDay, readdirSync(join(dir, 'raw', rawDay))[0]), 'utf8'), /白名单导入原话甲/)
    // 4) 导出
    const ex = await env.postJson('/api/wb/export', { days: 7 })
    assert.equal(ex.body.ok, true); assert.equal(existsSync(ex.body.result.file), true)
    // 5) 索引重建
    const rb = await env.postJson('/api/wb/index/rebuild', { confirm: true })
    assert.equal(rb.body.ok, true); assert.equal(rb.body.rebuilt, true); assert.equal(rb.body.persisted, true)
    // 6) 自动整理页写动作在白名单下也要能用（候选升格 / 撤销走 wbExec 受信调用）
    mkdirSync(join(dir, 'experiences', 'work'), { recursive: true })
    writeFileSync(join(dir, 'experiences', 'work', 'auto-wl-0.md'), '---\nzone: work\nwhen: 测试, 端口\nat: 2026-12-21\nsource: auto-distill\nstatus: candidate\nevidence: e1, e2, e3\n---\n先跑测试命令再改代码\n', 'utf8')
    const cand = await env.getJson('/api/wb/organize/candidates')
    assert.equal(cand.body.ok, true); assert.equal(cand.body.items.some((x) => x.slug === 'auto-wl-0'), true)
    const pr = await env.postJson('/api/wb/organize/promote', { slug: 'auto-wl-0' })
    assert.equal(pr.body.ok, true, JSON.stringify(pr.body).slice(0, 200))
    assert.equal(readFileSync(join(dir, 'experiences', 'work', 'auto-wl-0.md'), 'utf8').includes('status: candidate'), false)
    const un = await env.postJson('/api/wb/organize/undo', { slug: 'auto-wl-0' })
    assert.equal(un.body.ok, true, JSON.stringify(un.body).slice(0, 200)); assert.equal(un.body.removed, 1)
    assert.equal(existsSync(join(dir, 'experiences', 'work', 'auto-wl-0.md')), false)
    // 7) 本地反思 + 反思内部别名（mem_health/mem_conflict/mem_dream/mem_recap）在白名单下不被误拒
    const rf = await env.postJson('/api/wb/organize/reflect', { mode: 'auto' })
    assert.equal(rf.body.ok, true, JSON.stringify(rf.body).slice(0, 200))
    if (rf.body.status === 'done') {
      const rep = readFileSync(join(dir, 'reflections', rf.body.file), 'utf8')
      assert.match(rep, /health: 事实 \d+\/\d+ 有效/) // 不是 undefined（说明 mem_health 没被白名单误拒）
      assert.equal(rep.includes('undefined'), false)
    }
    const sess = { agent: { session: { id: 's1', cwd: wl } } }
    const mg = await env.tools.get('mem_reflect').execute({ action: 'merge' }, sess)
    assert.notEqual(mg.ok, false, JSON.stringify(mg).slice(0, 200))
    const md = await env.tools.get('mem_distill').execute({ action: 'review' }, sess)
    assert.equal(/白名单/.test(String(md.error || '')), false) // 不再出现白名单误拒
    assert.equal(Array.isArray(md.items), true)
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── B
test('B plan token：缺失/不匹配/复用被拒；恢复只补缺不覆盖；过期令牌失效', async () => {
  const dir = join(tmpRoot, 'tok'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '令牌测试事实甲' }) + '\n', 'utf8')
  const env = await startEnv(dir)
  try {
    const bk = await env.postJson('/api/wb/backup', { label: 'tok' })
    const bkPath = bk.body.result.file
    // 未预演直接确认 → plan_missing
    const noTok = await env.postJson('/api/wb/restore', { path: bkPath, confirm: true })
    assert.equal(noTok.body.ok, false); assert.equal(noTok.body.code, 'plan_missing')
    // 预演后篡改路径 → plan_mismatch
    const p1 = await env.postJson('/api/wb/restore/plan', { path: bkPath })
    const mismatch = await env.postJson('/api/wb/restore', { path: join(dir, 'backup', 'other.tgz'), confirm: true, token: p1.body.token })
    assert.equal(mismatch.body.ok, false); assert.ok(['plan_mismatch', 'plan_missing'].includes(mismatch.body.code))
    // 正常执行一次
    const ok1 = await env.postJson('/api/wb/restore', { path: bkPath, confirm: true, token: p1.body.token })
    assert.equal(ok1.body.ok, true)
    // 同一 token 复用 → 被拒
    const reuse = await env.postJson('/api/wb/restore', { path: bkPath, confirm: true, token: p1.body.token })
    assert.equal(reuse.body.ok, false); assert.equal(reuse.body.code, 'plan_missing')
    // 恢复只补缺：删掉一个新文件后再用新 token 恢复，原文件不被覆盖
    const factsBefore = readFileSync(join(dir, 'facts.jsonl'), 'utf8')
    writeFileSync(join(dir, 'facts.jsonl'), factsBefore + JSON.stringify({ id: 'f2', at: Date.now(), layer: 'L2', text: '本地新事实保留' }) + '\n', 'utf8')
    const p2 = await env.postJson('/api/wb/restore/plan', { path: bkPath })
    const ok2 = await env.postJson('/api/wb/restore', { path: bkPath, confirm: true, token: p2.body.token })
    assert.equal(ok2.body.ok, true); assert.equal(ok2.body.result.added, 0)
    assert.match(readFileSync(join(dir, 'facts.jsonl'), 'utf8'), /本地新事实保留/)
    // 导入 token 与 sid 绑定
    const impFile = join(dir, 'imports', 't.jsonl'); mkdirSync(join(dir, 'imports'), { recursive: true })
    writeFileSync(impFile, JSON.stringify({ at: Date.now() - 500, who: '用户', text: '令牌导入原话' }) + '\n', 'utf8')
    const ip = await env.postJson('/api/wb/import/plan', { path: impFile, sid: 'sA' })
    const badSid = await env.postJson('/api/wb/import', { path: impFile, sid: 'sB', confirm: true, token: ip.body.token })
    assert.equal(badSid.body.ok, false); assert.equal(badSid.body.code, 'plan_mismatch')
    // 原 token 未被消费（sid 不匹配时不作废），正确 sid 可用
    const goodSid = await env.postJson('/api/wb/import', { path: impFile, sid: 'sA', confirm: true, token: ip.body.token })
    assert.equal(goodSid.body.ok, true); assert.equal(goodSid.body.result.written, 1)
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── C
test('C 导出：同日两次导出各自唯一文件、字节数=磁盘大小、内容不重复追加', async () => {
  const dir = join(tmpRoot, 'exp'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '导出测试事实甲' }) + '\n', 'utf8')
  const env = await startEnv(dir)
  try {
    const e1 = await env.postJson('/api/wb/export', { days: 7 })
    const e2 = await env.postJson('/api/wb/export', { days: 7 })
    assert.equal(e1.body.ok, true); assert.equal(e2.body.ok, true)
    assert.notEqual(e1.body.result.file, e2.body.result.file, '两次导出文件名不同')
    assert.match(e1.body.result.name, /^heart-\d{4}-\d{2}-\d{2}-\d{6}-[a-z0-9]+\.md$/)
    for (const e of [e1, e2]) {
      const st = statSync(e.body.result.file)
      assert.equal(e.body.result.bytes, st.size, 'bytes 等于磁盘实际大小')
      const txt = readFileSync(e.body.result.file, 'utf8')
      assert.equal((txt.match(/^# 多轨记忆 · 导出/gm) || []).length, 1, '文件里只有一份导出内容')
      assert.equal(txt.includes('导出测试事实甲'), true)
    }
    // 旧文件未被第二次导出改动
    assert.equal(statSync(e1.body.result.file).size, e1.body.result.bytes)
    const list = await env.getJson('/api/wb/exports')
    assert.equal(list.body.exports.length >= 2, true)
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── D
test('D 索引重建：index 目录被占位时 rebuilt=false + warning，内存检索仍可用；恢复后 persisted=true', async () => {
  const dir = join(tmpRoot, 'idx'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '索引测试事实' }) + '\n', 'utf8')
  mkdirSync(join(dir, 'raw', '2026-12-20'), { recursive: true })
  writeFileSync(join(dir, 'raw', '2026-12-20', 's1.jsonl'), JSON.stringify({ rid: 'r1', uid: 'u1', at: Date.now(), sid: 's1', who: '用户', text: '索引测试原话' }) + '\n', 'utf8')
  // 用同名文件占住 index/ 目录，制造「缓存写不进去」
  writeFileSync(join(dir, 'index'), 'occupied', 'utf8')
  const env = await startEnv(dir)
  try {
    const rb = await env.postJson('/api/wb/index/rebuild', { confirm: true })
    assert.equal(rb.body.ok, true)
    assert.equal(rb.body.rebuilt, false, '缓存没落盘不能报 rebuilt')
    assert.equal(rb.body.rebuiltMemory, true, '内存索引仍可用')
    assert.equal(rb.body.persisted, false)
    assert.match(rb.body.warning, /不可写|未能写入|权限/)
    // 检索仍可用
    const raw = await env.getJson('/api/wb/raw?q=' + encodeURIComponent('索引测试原话'))
    assert.equal(raw.body.records.length, 1)
  } finally { env.dispose() }
  // 恢复正常后重建成功
  rmSync(join(dir, 'index'), { force: true })
  const env2 = await startEnv(dir)
  try {
    const rb2 = await env2.postJson('/api/wb/index/rebuild', { confirm: true })
    assert.equal(rb2.body.rebuilt, true); assert.equal(rb2.body.persisted, true); assert.equal(rb2.body.warning, '')
    assert.equal(existsSync(join(dir, 'index', 'raw-index-v1.jsonl')), true)
  } finally { env2.dispose() }
  // 空数据目录（还没有原话）重建：没有内容可落盘，但不应误报「未持久化」告警
  const emptyDir = join(tmpRoot, 'idx-empty'); mkdirSync(emptyDir, { recursive: true })
  const env3 = await startEnv(emptyDir)
  try {
    const rb3 = await env3.postJson('/api/wb/index/rebuild', { confirm: true })
    assert.equal(rb3.body.ok, true); assert.equal(rb3.body.rebuiltMemory, true)
    assert.equal(rb3.body.persisted, true); assert.equal(rb3.body.warning, '')
  } finally { env3.dispose() }
})

// ─────────────────────────────────────────────────────────────── E
test('E 自动整理：availability 分项、本地反思落盘、手动模型归纳→候选→升格→撤销；无 Key 不联网', async () => {
  const dir = join(tmpRoot, 'org'); mkdirSync(dir, { recursive: true })
  // 造 3 天原话 + 一组同主题事实
  const rawDir = join(dir, 'raw')
  for (let d = 0; d < 3; d++) {
    const day = `2026-12-1${d}`
    mkdirSync(join(rawDir, day), { recursive: true })
    writeFileSync(join(rawDir, day, 's1.jsonl'), JSON.stringify({ rid: `r${d}`, uid: `u${d}`, at: Date.now() - (3 - d) * 86400000, sid: 's1', who: '用户', text: `本地反思原话第${d + 1}天` }) + '\n', 'utf8')
  }
  const facts = []
  for (let i = 0; i < 8; i++) facts.push(JSON.stringify({ id: 'f' + i, at: Date.now() - (i % 3) * 86400000, layer: 'L2', text: `端口 7227 网关入口检查记录第${i + 1}次`, audit: 'ok' }))
  writeFileSync(join(dir, 'facts.jsonl'), facts.join('\n') + '\n', 'utf8')
  const mock = await startMock((rec, res) => {
    const prompt = JSON.parse(rec.body).messages[0].content
    const lines = prompt.split('\n').filter((l) => /^f\d+｜/.test(l)).slice(0, 3)
    const ids = lines.map((l) => l.split('｜')[0])
    const rule = JSON.stringify({ when: ['网关', '端口'], do: '先查' + lines[0].split('｜')[2].slice(0, 20), dont: '别跳过检查', evidence: ids })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: rule } }] }))
  })
  const env = await startEnv(dir)
  try {
    // 无 Key：availability 分项如实；归纳按钮原因；POST organize/distill 不发请求
    const o0 = await env.getJson('/api/wb/organize')
    assert.equal(o0.body.availability.localReflect.enabled, true)
    assert.equal(o0.body.availability.manualDistill.enabled, false)
    assert.match(o0.body.availability.manualDistill.reason, /未选择模型服务|API Key/)
    assert.equal(o0.body.availability.autoDistill.enabled, false)
    assert.equal(o0.body.availability.autoReflect.enabled, false)
    const d0 = await env.postJson('/api/wb/organize/distill', { theme: '端口与入口' })
    assert.equal(d0.body.ok, false); assert.equal(d0.body.code, 'not_configured')
    assert.equal(mock.calls.length, 0)
    // 本地反思：真实写报告 + 日志
    const rf = await env.postJson('/api/wb/organize/reflect', { mode: 'auto' })
    assert.equal(rf.body.ok, true); assert.equal(rf.body.status, 'done')
    assert.equal(rf.body.count >= 1, true)
    assert.equal(existsSync(join(dir, 'organize-log.jsonl')), true)
    assert.match(readFileSync(join(dir, 'organize-log.jsonl'), 'utf8'), /"kind":"reflect"/)
    assert.equal(readdirSync(join(dir, 'reflections')).some((f) => f.endsWith('.md')), true)
    // 配置 mock 模型 → 手动归纳写候选
    const sv = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-m', baseUrl: mock.base, key: 'sk-test-PRODUCT-READY-1234' })
    assert.equal(sv.body.ok, true)
    const o1 = await env.getJson('/api/wb/organize')
    assert.equal(o1.body.availability.manualDistill.enabled, true)
    const d1 = await env.postJson('/api/wb/organize/distill', { theme: '端口与入口', max: 1 })
    assert.equal(d1.body.ok, true, JSON.stringify(d1.body).slice(0, 200))
    assert.equal(d1.body.written, 1)
    assert.equal(mock.calls.length, 1)
    const slug = d1.body.items[0].slug
    const c1 = await env.getJson('/api/wb/organize/candidates')
    assert.equal(c1.body.items.some((x) => x.slug === slug), true)
    const pth = join(dir, 'experiences', 'work', slug + '.md')
    assert.match(readFileSync(pth, 'utf8'), /status: candidate/)
    // 升格：候选标记移除
    const pr = await env.postJson('/api/wb/organize/promote', { slug })
    assert.equal(pr.body.ok, true); assert.equal(pr.body.promoted, slug)
    assert.equal(readFileSync(pth, 'utf8').includes('status: candidate'), false)
    const c2 = await env.getJson('/api/wb/organize/candidates')
    assert.equal(c2.body.items.some((x) => x.slug === slug), false)
    // 升格后仍是 auto-distill 文件，可撤销（删除文件）
    const un = await env.postJson('/api/wb/organize/undo', { slug })
    assert.equal(un.body.ok, true); assert.equal(un.body.removed, 1)
    assert.equal(existsSync(pth), false)
    // 撤销不存在的 → 明确失败；无 slug → 拒绝
    const un2 = await env.postJson('/api/wb/organize/undo', { slug })
    assert.equal(un2.body.ok, false); assert.equal(un2.body.code, 'not_found')
    const un3 = await env.postJson('/api/wb/organize/undo', {})
    assert.equal(un3.body.ok, false); assert.equal(un3.body.code, 'bad_slug')
    // 模型失败：错误脱敏、不写候选、写失败日志
    const mockFail = await startMock((_rec, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"INTERNAL_BODY_SECRET"}') })
    await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-m', baseUrl: mockFail.base, key: 'sk-test-PRODUCT-READY-1234' })
    const d2 = await env.postJson('/api/wb/organize/distill', { theme: '端口与入口' })
    assert.equal(d2.body.ok, false)
    assert.equal(JSON.stringify(d2.body).includes('INTERNAL_BODY_SECRET'), false)
    assert.equal(JSON.stringify(d2.body).includes('sk-test-PRODUCT-READY'), false)
    assert.match(readFileSync(join(dir, 'organize-log.jsonl'), 'utf8'), /"by":"mem_distill","ok":false/)
    await mockFail.close()
  } finally { env.dispose(); await mock.close() }
})

// ─────────────────────────────────────────────────────────────── F
test('F 搜索下推：超出单页的旧原话/事实也能全库命中；q/role/layer 参数生效', async () => {
  const dir = join(tmpRoot, 'search'); mkdirSync(dir, { recursive: true })
  const rawDir = join(dir, 'raw', '2026-12-19'); mkdirSync(rawDir, { recursive: true })
  const rows = []
  for (let i = 0; i < 120; i++) rows.push(JSON.stringify({ rid: 'r' + i, uid: 'u' + i, at: Date.now() - (200 - i) * 1000, sid: 's1', who: i % 2 ? '用户' : '助手', text: i === 5 ? '古老关键词只在旧记录里出现ZZZ' : '普通原话' + i }))
  writeFileSync(join(rawDir, 's1.jsonl'), rows.join('\n') + '\n', 'utf8')
  const facts = []
  for (let i = 0; i < 420; i++) facts.push(JSON.stringify({ id: 'f' + i, at: Date.now() - (500 - i) * 1000, layer: i % 2 ? 'L2' : 'L3', text: i === 3 ? '古老事实关键词QQQ' : '普通事实' + i }))
  writeFileSync(join(dir, 'facts.jsonl'), facts.join('\n') + '\n', 'utf8')
  const env = await startEnv(dir)
  try {
    // 默认只取最近 80 条：旧关键词不在其中
    const raw0 = await env.getJson('/api/wb/raw?limit=80')
    assert.equal(raw0.body.records.length, 80); assert.equal(raw0.body.truncated, true)
    assert.equal(raw0.body.records.some((r) => r.text.includes('ZZZ')), false)
    // 带 q 下推：全库命中
    const raw1 = await env.getJson('/api/wb/raw?limit=80&q=' + encodeURIComponent('ZZZ'))
    assert.equal(raw1.body.records.length, 1); assert.equal(raw1.body.truncated, false)
    const raw2 = await env.getJson('/api/wb/raw?limit=80&role=' + encodeURIComponent('助手'))
    assert.equal(raw2.body.records.every((r) => r.who === '助手'), true)
    // 事实默认 300 条不含最旧的 f3
    const f0 = await env.getJson('/api/wb/facts?limit=300')
    assert.equal(f0.body.facts.length, 300); assert.equal(f0.body.truncated, true)
    assert.equal(f0.body.facts.some((f) => f.text.includes('QQQ')), false)
    const f1 = await env.getJson('/api/wb/facts?limit=300&q=QQQ')
    assert.equal(f1.body.facts.length, 1); assert.equal(f1.body.matched, 1); assert.equal(f1.body.q, 'qqq')
    const f2 = await env.getJson('/api/wb/facts?limit=300&layer=L3')
    assert.equal(f2.body.facts.every((f) => f.layer === 'L3'), true)
    assert.equal(f2.body.matched, 210)
    // 页面跳转用的 id / ref 也必须能搜到（原话「在事实页查看」填 id；事实「在原话时间线定位」填 rid/uid）
    // 注：q 按包含匹配，f3 也会命中 f30..f399；这里只断言目标条出现，且 id 精确命中的独有 id 能单独搜到
    const byId = await env.getJson('/api/wb/facts?limit=300&q=f3')
    assert.equal(byId.body.facts.some((f) => f.id === 'f3'), true)
    const rawById = await env.getJson('/api/wb/raw?limit=200&q=u5')
    assert.equal(rawById.body.records.some((r) => r.uid === 'u5'), true)
    const rawByRid = await env.getJson('/api/wb/raw?limit=200&q=r5')
    assert.equal(rawByRid.body.records.some((r) => r.rid === 'r5'), true)
    // 精确 id 搜索：f419 只出现在 id 里（正文是「普通事实419」），按 id 也能命中
    const byExactId = await env.getJson('/api/wb/facts?limit=10&q=f419')
    assert.equal(byExactId.body.matched, 1); assert.equal(byExactId.body.facts[0].id, 'f419')
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── G
test('G 备份安全：同毫秒不撞名、压缩炸弹拒绝、功能开关端到端持久化', async () => {
  const dir = join(tmpRoot, 'sec'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '安全测试事实' }) + '\n', 'utf8')
  const env = await startEnv(dir)
  try {
    // 同标签连续两次备份：两份不同文件，第一份不被覆盖
    const b1 = await env.postJson('/api/wb/backup', { label: 'same' })
    const b2 = await env.postJson('/api/wb/backup', { label: 'same' })
    assert.equal(b1.body.ok, true); assert.equal(b2.body.ok, true)
    assert.notEqual(b1.body.result.file, b2.body.result.file)
    assert.equal(existsSync(b1.body.result.file) && existsSync(b2.body.result.file), true)
    assert.match(b1.body.result.name, /^memtracks-\d{4}-\d{2}-\d{2}T[\d-]+Z?.*-same(-\w+)?\.tgz$/)

    // 压缩炸弹：解压后 80MB 的零字节（压缩比极高）→ 拒绝且不落盘
    // 注意：不要一次性 Buffer.alloc(80MB) + Buffer.concat（并行跑测试时可能瞬时内存不足 → ERR_MEMORY_ALLOCATION_FAILED）；
    // 改为用流式 gzip 分块写入 1MB 零块，解压后声明长度仍是 80MB，断言与产品行为完全不变。
    const BOMB_BYTES = 80 * 1024 * 1024
    // 构造合法 tar：头 + 80MB 数据（只保留一个 512 字节头声称 80MB，后面补零；用 gzip 压缩）
    const hdr = Buffer.alloc(512, 0)
    hdr.write('bomb.bin', 0, 'utf8')
    hdr.write('0000644\0', 100, 'ascii')
    hdr.write('0000000\0', 108, 'ascii')
    hdr.write('0000000\0', 116, 'ascii')
    hdr.write(BOMB_BYTES.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
    hdr.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 'ascii')
    hdr.write('        ', 148, 'ascii')
    let sum = 0; for (let i = 0; i < 512; i++) sum += hdr[i]
    hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
    const bomb = await new Promise((resolve, reject) => {
      const gz = createGzip({ level: 9 })
      const chunks = []
      gz.on('data', (c) => chunks.push(c))
      gz.on('end', () => resolve(Buffer.concat(chunks)))
      gz.on('error', reject)
      const block = Buffer.alloc(1024 * 1024, 0)
      gz.write(hdr)
      let left = BOMB_BYTES
      const pump = () => {
        while (left > 0) {
          left -= block.length
          if (!gz.write(block)) { gz.once('drain', pump); return }
        }
        gz.end(Buffer.alloc(1024, 0))
      }
      pump()
    })
    const bombPath = join(dir, 'backup', 'bomb.tgz')
    writeFileSync(bombPath, bomb)
    let threw = ''
    try { readTgzBuffer(bomb) } catch (e) { threw = String(e.message || e) }
    assert.match(threw, /过大|解压比异常|炸弹/)
    const rr = await env.postJson('/api/wb/restore/plan', { path: bombPath })
    assert.equal(rr.body.ok, false)
    assert.equal(rr.body.code, 'EBADARCHIVE')
    assert.equal(existsSync(join(dir, 'bomb.bin')), false)
    // 正常备份仍可被解析（没误伤）
    const good = readTgzBuffer(readFileSync(b2.body.result.file))
    assert.equal(good.some((x) => x.rel === 'facts.jsonl'), true)

    // 功能开关端到端：关闭 mem_diary → 原子写 workbench-config.json → 运行时注销 → 重载后仍关闭
    const off = await env.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: false })
    assert.equal(off.body.ok, true); assert.equal(off.body.result.effect, 'disabled-now')
    assert.equal(env.tools.has('mem_diary'), false)
    const cfg = JSON.parse(readFileSync(join(dir, 'workbench-config.json'), 'utf8'))
    assert.equal(cfg.version, 2); assert.equal(cfg.overrides.mem_diary, false)
    assert.equal(cfg.disabledModules.includes('mem_diary'), true)
    // 非法 tool 被拒
    const bad = await env.postJson('/api/wb/modules', { tool: 'mem_note', enabled: false })
    assert.equal(bad.body.ok, false)
    const env2 = await startEnv(dir)
    try {
      assert.equal(env2.tools.has('mem_diary'), false)
      const on = await env2.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: true })
      assert.equal(on.body.result.effect, 'enabled-now'); assert.equal(env2.tools.has('mem_diary'), true)
    } finally { env2.dispose() }
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── H
test('H 自动整理页写接口 CSRF：缺 x-wb-request 头 → 403', async () => {
  const dir = join(tmpRoot, 'csrf'); mkdirSync(dir, { recursive: true })
  const env = await startEnv(dir)
  try {
    const r = await fetch(env.base + '/api/wb/organize/reflect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(r.status, 403)
    const r2 = await fetch(env.base + '/api/wb/organize/promote', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: JSON.stringify({ slug: 'x' }) })
    assert.equal(r2.status, 403)
  } finally { env.dispose() }
})
