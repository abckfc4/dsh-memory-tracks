/**
 * 本地 HTTP 防线回归：只起本机 127.0.0.1 临时端口 + 临时目录，不联网、不碰真实数据。
 *
 * 覆盖：
 *   H1 监听范围：只绑 127.0.0.1；::1 连不上；带查询串/畸形路径/编码穿越都不能读到白名单外文件
 *   H2 Host 白名单（防 DNS rebinding）：Host: evil.example 对 /api/wb/*、/ui、/memory、/vault 一律 403；
 *      Host: 127.0.0.1:port / localhost:port 正常
 *   H3 变更请求：缺 x-wb-request → 403；外部 Origin → 403；同机其它端口 Origin → 403；无 Origin（非浏览器）→ 允许
 *   H4 Content-Type：POST 只接受 application/json；text/plain / 表单 / 缺头 → 415
 *   H5 请求体限长：>64KB → 413（不重置连接）；≤64KB 正常
 *   H6 方法/未知接口/OPTIONS 预检：PUT → 405；未知接口 404；OPTIONS 不返回任何 CORS 允许头
 *   H7 响应安全头：/ui 与 /api/wb/* 带 nosniff / CSP / no-referrer / no-store；旧页面 /memory 也带 nosniff+no-referrer+CSP
 *   H8 旧页面写入口（/memory/edit）：跨站 Origin / Sec-Fetch-Site: cross-site → 403 且不写文件；
 *      同源请求仍可改正（302 且写入 supersedes 新条）；畸形百分号编码不崩进程（单独子进程验证）
 *   H9 旧页面 /gen：跨站请求 → 403 且不执行生成脚本；同源导航才执行
 *   H10 旧页面请求体限长：>64KB 表单 → 413
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer as createNet, connect } from 'node:net'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HERE = fileURLToPath(new URL('.', import.meta.url))
const INDEX_URL = new URL('../index.js', import.meta.url).href

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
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

const tmpRoot = mkdtempSync(join(tmpdir(), 'http-defense-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

/** 原始 HTTP 请求（可自定义 Host / Origin / Content-Type / 路径）。 */
const raw = (port, opts = {}) => new Promise((resolve, reject) => {
  const r = request({
    host: '127.0.0.1', port,
    path: opts.path || '/api/wb/meta',
    method: opts.method || 'GET',
    headers: opts.headers || {},
  }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
  })
  r.on('error', reject)
  if (opts.body) r.write(opts.body)
  r.end()
})

async function startEnv() {
  const dir = join(tmpRoot, 'data-' + Math.random().toString(36).slice(2, 8))
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  writeFileSync(join(dir, 'facts.jsonl'), [
    JSON.stringify({ id: 'fpub001', at: now - 2000, layer: 'L2', text: '公开事实样本：端口检查', ns: 'work' }),
    JSON.stringify({ id: 'fpriv001', at: now - 1000, layer: 'L2', text: 'PRIVATE_FACT_SAMPLE', ns: 'private' }),
  ].join('\n') + '\n', 'utf8')
  const genMarker = join(dir, 'gen-ran.txt')
  writeFileSync(join(dir, 'gen.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(genMarker)}, 'ran')\n`, 'utf8')
  const port = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, py: process.execPath, genScript: join(dir, 'gen.cjs'), distillSecretsDir: join(dir, '..', 'secrets-' + Math.random().toString(36).slice(2, 8)) })
  const host = `127.0.0.1:${port}`
  let up = false
  for (let i = 0; i < 120; i++) {
    try { const r = await raw(port, { path: '/api/wb/meta', headers: { host } }); if (r.status === 200) { up = true; break } } catch { /* retry */ }
    await sleep(30)
  }
  assert.equal(up, true, '本地服务应已就绪')
  return { dir, port, host, genMarker, raw: (o) => raw(port, { ...o, headers: { host, ...(o.headers || {}) } }), dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

const env = await startEnv()
const factsOf = () => readFileSync(join(env.dir, 'facts.jsonl'), 'utf8')

test('H1 只监听 127.0.0.1；路径穿越/畸形路径读不到白名单外文件', async () => {
  const v6 = await new Promise((resolve) => {
    const s = connect({ host: '::1', port: env.port })
    s.on('connect', () => { s.destroy(); resolve('connected') })
    s.on('error', (e) => resolve('error:' + e.code))
  })
  assert.equal(v6, 'error:ECONNREFUSED', 'IPv6 ::1 不应可达')
  for (const p of ['/ui/../index.js', '/ui/%2e%2e/index.js', '/ui/..%2findex.js', '/ui/workbench.js%00', '/ui/workbench.html/../../index.js', '/ui//workbench.js', '/../package.json']) {
    const r = await env.raw({ path: p })
    assert.ok(r.status === 404, `${p} 应为 404（实际 ${r.status}）`)
    assert.ok(!r.body.includes('dsh-memory-tracks') && !r.body.includes('PLUGIN_META'), `${p} 不能泄漏源码`)
  }
  const ok = await env.raw({ path: '/ui/workbench.js?x=1' })
  assert.equal(ok.status, 200, '带查询串的白名单静态资源仍可读')
})

test('H2 Host 白名单（防 DNS rebinding）', async () => {
  for (const p of ['/api/wb/meta', '/api/wb/facts', '/ui', '/memory', '/vault', '/links']) {
    const evil = await raw(env.port, { path: p, headers: { host: 'evil.example' } })
    assert.equal(evil.status, 403, `${p} 带 Host: evil.example 应 403（实际 ${evil.status}）`)
    assert.ok(!evil.body.includes('PRIVATE_FACT_SAMPLE') && !evil.body.includes('公开事实样本'), `${p} 403 响应不能带数据`)
  }
  const byIp = await raw(env.port, { path: '/api/wb/meta', headers: { host: env.host } })
  assert.equal(byIp.status, 200, 'Host: 127.0.0.1:port 正常')
  const byName = await raw(env.port, { path: '/api/wb/meta', headers: { host: `localhost:${env.port}` } })
  assert.equal(byName.status, 200, 'Host: localhost:port 正常')
  for (const h of ['192.168.1.5:18800', '127.0.0.1.evil.example', 'localhost.evil.example:18800', 'evil.example:18800', '127.0.0.1:18800:18800']) {
    const r = await raw(env.port, { path: '/api/wb/meta', headers: { host: h } })
    assert.equal(r.status, 403, `Host: ${h} 应 403（实际 ${r.status}）`)
  }
})

test('H3 变更请求防跨站（x-wb-request + Origin 必须同源同端口）', async () => {
  const body = JSON.stringify({ tool: 'mem_poem', enabled: false })
  const jh = { 'content-type': 'application/json' }
  const noHdr = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: jh, body })
  assert.equal(noHdr.status, 403, '缺 x-wb-request → 403')
  const evil = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { ...jh, 'x-wb-request': '1', origin: 'http://evil.example' }, body })
  assert.equal(evil.status, 403, '外部 Origin → 403')
  const otherPort = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { ...jh, 'x-wb-request': '1', origin: 'http://127.0.0.1:65001' }, body })
  assert.equal(otherPort.status, 403, '同机其它端口 Origin → 403')
  const same = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { ...jh, 'x-wb-request': '1', origin: `http://${env.host}` }, body })
  assert.equal(same.status, 200, '同源 Origin + x-wb-request → 允许')
  // 还原开关，避免影响其它用例
  await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { ...jh, 'x-wb-request': '1', origin: `http://${env.host}` }, body: JSON.stringify({ tool: 'mem_poem', enabled: true }) })
})

test('H4 POST 只接受 application/json（简单跨站请求 415）', async () => {
  const body = JSON.stringify({ tool: 'mem_poem', enabled: false })
  const plain = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { 'content-type': 'text/plain', 'x-wb-request': '1' }, body })
  assert.equal(plain.status, 415, 'text/plain → 415')
  const none = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { 'x-wb-request': '1' }, body })
  assert.equal(none.status, 415, '缺 Content-Type → 415')
  const form = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-wb-request': '1' }, body: 'tool=mem_poem&enabled=0' })
  assert.equal(form.status, 415, '表单 → 415')
  const json = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', 'x-wb-request': '1' }, body: JSON.stringify({ tool: 'mem_poem', enabled: true }) })
  assert.equal(json.status, 200, 'application/json; charset=utf-8 允许')
})

test('H5 请求体上限 64KB：>64KB → 413（不重置连接），10KB 正常', async () => {
  const big = JSON.stringify({ pad: 'x'.repeat(70 * 1024) })
  const r = await env.raw({ path: '/api/wb/backup', method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: big })
  assert.equal(r.status, 413, '70KB → 413')
  assert.ok(JSON.parse(r.body).ok === false, '413 响应体仍是 JSON')
  const mid = await env.raw({ path: '/api/wb/backup', method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify({ pad: 'x'.repeat(10 * 1024) }) })
  assert.equal(mid.status, 200, '10KB 正常处理')
})

test('H6 方法/未知接口/OPTIONS 预检', async () => {
  assert.equal((await env.raw({ path: '/api/wb/meta', method: 'PUT' })).status, 405, 'PUT → 405')
  assert.equal((await env.raw({ path: '/api/wb/nope' })).status, 404, '未知接口 → 404')
  const opt = await env.raw({ path: '/api/wb/modules', method: 'OPTIONS', headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-wb-request,content-type' } })
  assert.ok(!opt.headers['access-control-allow-origin'], 'OPTIONS 不返回 ACAO')
  assert.ok(!opt.headers['access-control-allow-methods'], 'OPTIONS 不返回 ACAM')
  assert.equal(opt.status, 405, 'OPTIONS → 405')
})

test('H7 响应安全头：/ui 与 /api/wb 带全套；旧页面 /memory 也带 nosniff/no-referrer/CSP', async () => {
  const ui = await env.raw({ path: '/ui' })
  assert.equal(ui.headers['x-content-type-options'], 'nosniff')
  assert.ok(/default-src 'self'/.test(ui.headers['content-security-policy'] || ''), '/ui 有 CSP')
  assert.equal(ui.headers['referrer-policy'], 'no-referrer')
  assert.equal(ui.headers['cache-control'], 'no-store')
  const api = await env.raw({ path: '/api/wb/meta' })
  assert.equal(api.headers['x-content-type-options'], 'nosniff')
  assert.ok(/default-src 'self'/.test(api.headers['content-security-policy'] || ''), '/api/wb 有 CSP')
  const mem = await env.raw({ path: '/memory' })
  assert.equal(mem.status, 200)
  assert.equal(mem.headers['x-content-type-options'], 'nosniff', '/memory 有 nosniff')
  assert.equal(mem.headers['referrer-policy'], 'no-referrer', '/memory 有 no-referrer')
  assert.ok(/default-src 'none'/.test(mem.headers['content-security-policy'] || ''), '/memory 有 CSP（禁止脚本）')
})

test('H8 旧 /memory/edit：跨站 403 且不写；同源仍可改正；畸形编码不崩', async () => {
  const before = factsOf()
  const form = 'id=fpub001&include_private=0&text=' + encodeURIComponent('CSRF_WRITTEN_TEXT')
  const cross = await env.raw({ path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' }, body: form })
  assert.equal(cross.status, 403, '跨站 Origin → 403')
  const crossSite = await env.raw({ path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' }, body: form })
  assert.equal(crossSite.status, 403, 'Sec-Fetch-Site: cross-site → 403')
  const otherPort = await env.raw({ path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:65001' }, body: form })
  assert.equal(otherPort.status, 403, '同机其它端口 Origin → 403')
  assert.equal(factsOf(), before, '被拒绝的请求不能写 facts.jsonl')
  // 同源（现代浏览器带 Sec-Fetch-Site: same-origin）：允许改正
  const same = await env.raw({ path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: 'id=fpub001&include_private=0&text=' + encodeURIComponent('同源改正文本') })
  assert.equal(same.status, 302, '同源表单 → 302')
  assert.ok(decodeURIComponent(same.headers.location || '').includes('已改正'), '302 带成功提示')
  const after = factsOf()
  assert.ok(after.includes('同源改正文本') && after.includes('"supersedes":"fpub001"'), '新条写入并标 supersedes')
  // 畸形百分号编码：不能让宿主进程崩（单独子进程跑，避免带崩测试进程）
  const childFile = join(tmpRoot, 'malformed-child.mjs')
  writeFileSync(childFile, `
import { apply } from ${JSON.stringify(INDEX_URL)}
import { request } from 'node:http'
const port = Number(process.argv[2]); const dir = process.argv[3]
apply({ logger: { info() {}, warn() {} }, on() {}, effect() {}, tools: { register() { return () => {} } } }, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port })
setTimeout(() => {
  const r = request({ host: '127.0.0.1', port, path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } }, (res) => { res.resume(); res.on('end', () => { console.log('CHILD_STATUS', res.statusCode); setTimeout(() => process.exit(0), 150) }) })
  r.on('error', (e) => { console.log('CHILD_REQERR', e.code); process.exit(0) })
  r.end('%zz=1&id=%E0%A4%A&text=%')
}, 500)
`, 'utf8')
  const childPort = await freePort()
  const child = spawnSync(process.execPath, [childFile, String(childPort), env.dir], { encoding: 'utf8', timeout: 20000 })
  assert.equal(child.status, 0, `畸形编码子进程应正常退出（exit=${child.status}, stderr=${(child.stderr || '').slice(0, 200)}）`)
  assert.ok(/CHILD_STATUS 302/.test(child.stdout || ''), '畸形编码按空字段处理并正常 302')
})

test('H9 旧 /gen：跨站 403 且不执行脚本；同源导航才执行', async () => {
  if (existsSync(env.genMarker)) rmSync(env.genMarker)
  const cross = await env.raw({ path: '/gen', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' } })
  assert.equal(cross.status, 403, '跨站 /gen → 403')
  await sleep(120)
  assert.equal(existsSync(env.genMarker), false, '跨站请求不能触发生成脚本')
  const imgTag = await env.raw({ path: '/gen', headers: { 'sec-fetch-site': 'same-site' } })
  assert.equal(imgTag.status, 403, 'Sec-Fetch-Site: same-site 也拒绝')
  const same = await env.raw({ path: '/gen', headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(same.status, 302, '同源导航 → 302')
  assert.equal(existsSync(env.genMarker), true, '同源导航触发了生成脚本')
})

test('H10 旧 /memory/edit 请求体上限 64KB', async () => {
  const before = factsOf()
  const huge = 'id=fpub001&text=' + 'y'.repeat(70 * 1024)
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: huge })
  assert.equal(r.status, 413, '70KB 表单 → 413')
  assert.equal(factsOf(), before, '413 不能写数据')
})

test.after(() => { try { env.dispose() } catch { /* ignore */ } })
