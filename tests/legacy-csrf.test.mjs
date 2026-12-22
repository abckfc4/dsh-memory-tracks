/**
 * 旧页面写路由的跨站防护硬化回归（F1/F2）。
 *
 * 背景（红队审计 F1）：旧 /memory/edit 与 /gen 在请求既无 Origin 又无
 * Sec-Fetch-Site（老浏览器 / 无头客户端）时被放行 —— 老浏览器的跨站表单
 * 可以触发改正或年轮生成。
 *
 * 修复策略：
 *   - 现代浏览器：Origin / Sec-Fetch-Site 校验照旧（同源或 none 放行，跨站 403）。
 *   - 老浏览器 / 无头：两个头都缺失时，必须带一次性表单令牌（csrf_token）。
 *     令牌来自 /memory 页面渲染（跨站读不到响应体 → 拿不到令牌）。
 *   - 不误伤新工作台（/api/wb/* 的 x-wb-request + Origin 防线不变）。
 *
 * 覆盖：
 *   L1 老浏览器跨站表单（无 Origin 无 Sec-Fetch-Site 无令牌）→ 403 且不写
 *   L2 现代浏览器同源 Origin → 302 写入（正常路径不回归）
 *   L3 Sec-Fetch-Site: same-origin → 302 写入
 *   L4 无头客户端带 /memory 页面令牌 → 302 写入（老浏览器正常路径）
 *   L5 跨站 Sec-Fetch-Site: cross-site → 403
 *   L6 跨站 Origin → 403
 *   L7 /gen 无头无令牌 → 403 且不执行；带令牌 → 302 执行
 *   L8 /gen 同源导航（Sec-Fetch-Site: same-origin）→ 302 执行
 *   L9 无效令牌 → 403
 *   L10 令牌一次性：同一令牌第二次使用 → 403
 *   L11 /memory 页面表单内嵌令牌；跨站 GET 读不到令牌（无 CORS 头）
 *   L12 新工作台 API 不受影响（x-wb-request + Origin 正常）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer as createNet } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmpRoot = mkdtempSync(join(tmpdir(), 'legacy-csrf-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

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

const raw = (port, opts = {}) => new Promise((resolve, reject) => {
  const r = request({
    host: '127.0.0.1', port,
    path: opts.path || '/memory',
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
  return {
    dir, port, host, genMarker,
    raw: (o) => raw(port, { ...o, headers: { host, ...(o.headers || {}) } }),
    dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } },
  }
}

const env = await startEnv()
const factsOf = () => readFileSync(join(env.dir, 'facts.jsonl'), 'utf8')
const formOf = (text) => 'id=fpub001&include_private=0&text=' + encodeURIComponent(text)
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

/** 从 /memory 页面里取一个表单令牌（页面内嵌 hidden input）。 */
async function pageToken() {
  const r = await env.raw({ path: '/memory' })
  assert.equal(r.status, 200)
  const m = /name="csrf_token"\s+value="([^"]+)"/.exec(r.body)
  return m ? m[1] : ''
}

test('L1 老浏览器跨站表单（无 Origin 无 Sec-Fetch-Site 无令牌）→ 403 且不写', async () => {
  const before = factsOf()
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM }, body: formOf('OLD_BROWSER_CSRF') })
  assert.equal(r.status, 403, `无令牌的老浏览器提交应 403（实际 ${r.status}）`)
  assert.equal(factsOf(), before, '被拒绝的请求不能写 facts.jsonl')
})

test('L2 同源 Origin 表单 → 302 写入（现代浏览器正常路径）', async () => {
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM, origin: `http://${env.host}` }, body: formOf('SAME_ORIGIN_OK') })
  assert.equal(r.status, 302, `同源 Origin 应 302（实际 ${r.status}）`)
  assert.ok(decodeURIComponent(r.headers.location || '').includes('已改正'))
  assert.ok(factsOf().includes('SAME_ORIGIN_OK'))
})

test('L3 Sec-Fetch-Site: same-origin → 302 写入', async () => {
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM, 'sec-fetch-site': 'same-origin' }, body: formOf('SFS_SAME_ORIGIN_OK') })
  assert.equal(r.status, 302)
  assert.ok(factsOf().includes('SFS_SAME_ORIGIN_OK'))
})

test('L4 无头客户端带页面令牌 → 302 写入（老浏览器正常路径）', async () => {
  const tok = await pageToken()
  assert.ok(tok && tok.startsWith('ft-'), `页面应内嵌一次性表单令牌（实际 ${JSON.stringify(tok)}）`)
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM }, body: formOf('TOKEN_OK') + '&csrf_token=' + encodeURIComponent(tok) })
  assert.equal(r.status, 302, `带有效令牌应 302（实际 ${r.status}）`)
  assert.ok(factsOf().includes('TOKEN_OK'))
})

test('L5 跨站 Sec-Fetch-Site: cross-site → 403', async () => {
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM, 'sec-fetch-site': 'cross-site' }, body: formOf('CROSS_SITE_BLOCKED') })
  assert.equal(r.status, 403)
  assert.ok(!factsOf().includes('CROSS_SITE_BLOCKED'))
})

test('L6 跨站 Origin → 403', async () => {
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM, origin: 'http://evil.example' }, body: formOf('EVIL_ORIGIN_BLOCKED') })
  assert.equal(r.status, 403)
  assert.ok(!factsOf().includes('EVIL_ORIGIN_BLOCKED'))
})

test('L7 /gen 无头无令牌 → 403 且不执行；带令牌 → 302 执行', async () => {
  if (existsSync(env.genMarker)) rmSync(env.genMarker)
  const noTok = await env.raw({ path: '/gen' })
  assert.equal(noTok.status, 403, `/gen 无头无令牌应 403（实际 ${noTok.status}）`)
  await sleep(100)
  assert.equal(existsSync(env.genMarker), false, '被拒绝的 /gen 不能执行生成脚本')
  const tok = await pageToken()
  const withTok = await env.raw({ path: '/gen?token=' + encodeURIComponent(tok) })
  assert.equal(withTok.status, 302, `/gen 带有效令牌应 302（实际 ${withTok.status}）`)
  assert.equal(existsSync(env.genMarker), true, '带令牌的 /gen 应执行生成脚本')
})

test('L8 /gen 同源导航（Sec-Fetch-Site: same-origin）→ 302 执行', async () => {
  if (existsSync(env.genMarker)) rmSync(env.genMarker)
  const r = await env.raw({ path: '/gen', headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(r.status, 302)
  assert.equal(existsSync(env.genMarker), true)
})

test('L9 无效令牌 → 403', async () => {
  const r = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM }, body: formOf('BAD_TOKEN') + '&csrf_token=ft-deadbeefdeadbeefdead' })
  assert.equal(r.status, 403)
  assert.ok(!factsOf().includes('BAD_TOKEN'))
})

test('L10 令牌一次性：同一令牌第二次使用 → 403', async () => {
  const tok = await pageToken()
  const first = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM }, body: formOf('TOKEN_ONCE_1') + '&csrf_token=' + encodeURIComponent(tok) })
  assert.equal(first.status, 302)
  const second = await env.raw({ path: '/memory/edit', method: 'POST', headers: { ...FORM }, body: formOf('TOKEN_ONCE_2') + '&csrf_token=' + encodeURIComponent(tok) })
  assert.equal(second.status, 403, '同一令牌第二次应 403')
  assert.ok(!factsOf().includes('TOKEN_ONCE_2'))
})

test('L11 /memory 页面内嵌令牌；跨站读不到（无 CORS 头）', async () => {
  const r = await env.raw({ path: '/memory', headers: { origin: 'http://evil.example' } })
  assert.equal(r.status, 200)
  assert.ok(/name="csrf_token"\s+value="ft-/.test(r.body), '页面表单应内嵌令牌')
  assert.equal(r.headers['access-control-allow-origin'], undefined, '无 CORS 头 → 跨站读不到页面内容')
})

test('L12 新工作台 API 不受影响（x-wb-request + Origin 正常）', async () => {
  const jh = { 'content-type': 'application/json' }
  const noHdr = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: jh, body: JSON.stringify({ tool: 'mem_poem', enabled: false }) })
  assert.equal(noHdr.status, 403, '新工作台缺 x-wb-request 仍 403')
  const same = await env.raw({ path: '/api/wb/modules', method: 'POST', headers: { ...jh, 'x-wb-request': '1', origin: `http://${env.host}` }, body: JSON.stringify({ tool: 'mem_poem', enabled: true }) })
  assert.equal(same.status, 200, '新工作台同源请求仍正常')
})

test('L13 旧静态路由 svg 响应带 CSP/安全头（F2）', async () => {
  // 放一个 svg 到数据目录，模拟年轮/页面引用
  writeFileSync(join(env.dir, 'ring.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8')
  const r = await env.raw({ path: '/ring.svg' })
  assert.equal(r.status, 200, 'svg 仍可读取（不破坏显示）')
  const csp = r.headers['content-security-policy'] || ''
  assert.ok(/default-src 'none'|script-src 'none'/.test(csp), `svg 响应应带禁脚本 CSP（实际 ${JSON.stringify(csp)}）`)
  assert.equal(r.headers['x-content-type-options'], 'nosniff')
  assert.equal(r.headers['referrer-policy'], 'no-referrer')
})

test.after(() => { try { env.dispose() } catch { /* ignore */ } })
