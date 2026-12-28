/**
 * 模型归纳设置（工作台 Key 配置）测试 — node:test + 本地 mock OpenAI/DashScope 服务。
 * 不联网、不花真实费用、不碰真实数据目录/真实 Key。
 * 覆盖：
 *   A. URL 校验/规范化（HTTPS、loopback HTTP、userinfo/查询串/片段、尾斜杠）
 *   B. 存储：保存→GET 不回显→重载后仍在→留空保存不覆盖→替换→清除（幂等）→损坏回退
 *   C. 优先级：工作台保存 > distillKeyPath > 环境变量；清除只清工作台
 *   D. 测试连接：成功 / 401 / 403 / 404 / 429 / 5xx / 重定向不跟随 / 慢响应超时 / 超大错误体不泄密
 *   E. 归纳调用适配：DashScope 默认地址、OpenAI 兼容地址、错误脱敏、响应中无 Key
 *   F. 数据目录 / 日志 / 备份 / 导出都不含 Key；Key 不在 API 回包中
 *   G. core/full 与默认关闭标志；工作台开关即时生效（保存后无需重载）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { TEST_SAFE_STORAGE, TEST_WORKBENCH_STORE_OPTS } from './test-safe-storage.mjs'
import {
  normalizeBaseUrl, validateModel, validateKey, chatCompletion, testConnection, chatUrlOf, PROVIDERS,
} from '../lib/distill-provider.mjs'
import {
  createDistillStore, resolveDistillRuntime, publicDistillState, defaultSecretsDir,
} from '../lib/distill-secrets.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, readlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNet } from 'node:net'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'

const SECRET = 'sk-test-SECRET-1234567890abcdef'
const SECRET2 = 'sk-test-REPLACED-0987654321zyxwv'

// fetch/undici 禁用端口：系统临时端口偶发落到这些端口（如 6000）会让 fetch 直接报 bad port，测试随机失败
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 本地 mock：记录收到的请求；按 handler 返回。 */
async function startMock(handler) {
  const calls = []
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body, at: Date.now() }
      calls.push(rec)
      try { handler(rec, res) } catch (e) { try { res.writeHead(500); res.end('mock error') } catch { /* ignore */ } }
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  return { port, base: `http://127.0.0.1:${port}/v1`, calls, close: () => new Promise((r) => srv.close(r)) }
}
const okChat = (content = 'ok') => (_rec, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ id: 'chatcmpl-1', choices: [{ message: { role: 'assistant', content } }] }))
}

async function startWb(dir, opts = {}) {
  const port = await freePort()
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} }, on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn) }, effect() {},
    tools: { register(d) { tools.set(d.name, d); return () => { tools.delete(d.name) } } },
  }
  const secretsDir = opts.secretsDir || join(dir, '..', 'secrets-' + Math.random().toString(36).slice(2, 8))
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: secretsDir, distillStoreOpts: TEST_WORKBENCH_STORE_OPTS, ...opts.cfg })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(25) }
  const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.clone().text(), body: await r.json() } }
  const postJson = async (p, body, headers = {}) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', ...headers }, body: JSON.stringify(body || {}) })
    const text = await r.text()
    let json = null; try { json = JSON.parse(text) } catch { /* ignore */ }
    return { status: r.status, text, body: json }
  }
  const fire = (type, text, kind) => {
    const fns = handlers.get('session/event') || []
    for (const fn of fns) fn({ id: 'sess-distill-1' }, { type, data: kind === 'user' ? { source: { kind: 'user' }, content: [{ type: 'text', text }] } : { content: [{ type: 'text', text }] } })
  }
  return { port, base, tools, getJson, postJson, fire, secretsDir, dispose: () => { for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } } } }
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'distill-key-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

// ─────────────────────────────────────────────────────────────── A
test('A1 远程只允许 HTTPS；loopback 可用 HTTP；userinfo/查询串/片段被拒；尾斜杠规范化', () => {
  assert.equal(normalizeBaseUrl('', 'dashscope').baseUrl, PROVIDERS.dashscope.defaultBaseUrl)
  assert.equal(normalizeBaseUrl('', 'openai').baseUrl, PROVIDERS.openai.defaultBaseUrl)
  assert.equal(normalizeBaseUrl('https://api.example.com/v1/', 'openai').baseUrl, 'https://api.example.com/v1')
  assert.equal(normalizeBaseUrl('https://api.example.com/v1///', 'openai').baseUrl, 'https://api.example.com/v1')
  assert.equal(normalizeBaseUrl('https://api.example.com/v1/chat/completions', 'openai').baseUrl, 'https://api.example.com/v1')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8080/v1', 'openai').ok, true)
  assert.equal(normalizeBaseUrl('http://localhost:11434/v1', 'openai').ok, true)
  assert.equal(normalizeBaseUrl('http://[::1]:8080/v1', 'openai').ok, true)
  assert.equal(normalizeBaseUrl('http://example.com/v1', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('ftp://example.com/v1', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('https://user:pass@example.com/v1', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('https://user@example.com/v1', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('https://example.com/v1?x=1', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('https://example.com/v1#frag', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('not a url', 'openai').ok, false)
  assert.equal(normalizeBaseUrl('https://example.com/v1\r\nX: y', 'openai').ok, false)
  assert.equal(validateModel('').ok, false)
  assert.match(validateModel('').error, /模型名不能为空/)
  assert.equal(validateModel('qwen-plus-latest').value, 'qwen-plus-latest')
  // 不默认绑定任何厂商：未选择 provider 且未填地址 → 拒绝
  assert.equal(normalizeBaseUrl('', '').ok, false)
  assert.equal(normalizeBaseUrl('', undefined).ok, false)
  assert.equal(normalizeBaseUrl('', 'dashscope').ok, true)
  assert.equal(validateKey('abc').ok, false)
  assert.equal(validateKey('sk with space').ok, false)
  assert.equal(validateKey('sk-ok-key-123').ok, true)
  assert.equal(chatUrlOf('https://x.example/v1/'), 'https://x.example/v1/chat/completions')
})

// ─────────────────────────────────────────────────────────────── B
test('B1 存储：保存/读取/留空不覆盖/替换/清除/幂等/损坏回退/原子写', () => {
  const dir = join(tmpRoot, 'store1')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  assert.equal(store.get().exists, false)
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.example.com/v1/', key: SECRET, autoDistill: true })
  const f = store.file
  assert.equal(existsSync(f), true)
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).baseUrl, 'https://api.example.com/v1')
  assert.equal(store.storedKey(), SECRET)
  // 留空 key 保存不覆盖
  store.save({ model: 'gpt-4o' })
  assert.equal(store.storedKey(), SECRET)
  assert.equal(store.get().settings.model, 'gpt-4o')
  assert.equal(store.get().settings.autoDistill, true)
  // 替换
  store.save({ key: SECRET2 })
  assert.equal(store.storedKey(), SECRET2)
  // 非法输入不破坏旧设置
  assert.throws(() => store.save({ baseUrl: 'http://evil.example.com/v1' }), /HTTPS/)
  assert.throws(() => store.save({ provider: 'nope' }), /未选择模型服务提供商|不支持/)
  // 换 provider 不带 model / 空 model → 拒绝，旧设置不动
  assert.throws(() => store.save({ provider: 'dashscope' }), (e) => e.code === 'bad_model')
  assert.throws(() => store.save({ model: '' }), (e) => e.code === 'bad_model')
  assert.equal(store.storedKey(), SECRET2)
  assert.equal(store.get().settings.baseUrl, 'https://api.example.com/v1')
  // 清除（幂等）
  const c1 = store.clearKey()
  assert.equal(c1.cleared, true)
  assert.equal(store.storedKey(), '')
  assert.equal(store.get().settings.model, 'gpt-4o')
  const c2 = store.clearKey()
  assert.equal(c2.cleared, false)
  // 状态不含秘密
  store.save({ key: SECRET })
  const st = store.status()
  const dump = JSON.stringify(st) + JSON.stringify(publicDistillState(resolveDistillRuntime({ store, cfg: {}, env: {} })))
  assert.equal(dump.includes(SECRET), false)
  assert.equal(dump.includes(Buffer.from(SECRET).toString('base64')), false)
  // 损坏文件 → 安全回退默认值
  writeFileSync(f, '{not json', 'utf8')
  const raw = store.get()
  assert.equal(raw.corrupt, true)
  assert.equal(raw.settings.key, null)
  assert.equal(raw.settings.provider, '')
  // 写入后留档旧损坏文件（损坏文件回退为空设置：必须先显式选 provider + model 才能保存）
  assert.throws(() => store.save({ provider: 'dashscope' }), (e) => e.code === 'bad_model')
  store.save({ provider: 'dashscope', model: 'qwen-max' })
  assert.equal(store.get().corrupt, false)
  assert.equal(readdirSync(dir).some((n) => n.startsWith('distill.json.corrupt-')), true)
  // 默认目录不在数据目录里
  const dflt = defaultSecretsDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32')
  assert.equal(dflt.toLowerCase().includes('memory-tracks\\data'), false)
  assert.equal(dflt.includes(join('dsh-memory-tracks')), true)
  // POSIX 权限 0600
  if (process.platform !== 'win32') {
    const store2 = createDistillStore({ dir: join(tmpRoot, 'store-perm'), safeStorage: TEST_SAFE_STORAGE })
    // A fresh store has no provider/model; saving a key alone is rejected by design.
    store2.save({ provider: 'openai', model: 'gpt-4o-mini', key: SECRET })
    assert.equal(statSync(store2.file).mode & 0o777, 0o600)
    assert.equal(statSync(store2.dir).mode & 0o777, 0o700)
  }
})

test('B2 优先级：工作台保存 > 显式 distillKeyPath > 环境变量；清除只清工作台', () => {
  const dir = join(tmpRoot, 'prio')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  const kf = join(dir, 'keyfile.txt')
  mkdirSync(dir, { recursive: true })
  writeFileSync(kf, 'sk-keyfile-AAAA\n', 'utf8')
  const env = { DASHSCOPE_API_KEY: 'sk-env-BBBB' }
  // 未选择 provider：环境变量 Key 不得反向让新用户自动变成某家 provider（不解析 env/keyfile）
  let rt = resolveDistillRuntime({ store, cfg: { distillKeyPath: kf }, env })
  assert.equal(rt.provider, ''); assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none')
  assert.equal(rt.keyConfigured, false); assert.equal(rt.providerSelected, false)
  // 显式选定 dashscope + 填模型后：env 生效
  store.save({ provider: 'dashscope', model: 'qwen-max' })
  rt = resolveDistillRuntime({ store, cfg: {}, env })
  assert.equal(rt.key, 'sk-env-BBBB'); assert.equal(rt.keySource, 'env')
  // keyfile 优先于 env
  rt = resolveDistillRuntime({ store, cfg: { distillKeyPath: kf }, env })
  assert.equal(rt.key, 'sk-keyfile-AAAA'); assert.equal(rt.keySource, 'keyfile')
  // 工作台保存优先于 keyfile
  store.save({ key: SECRET })
  rt = resolveDistillRuntime({ store, cfg: { distillKeyPath: kf }, env })
  assert.equal(rt.key, SECRET); assert.equal(rt.keySource, 'workbench')
  // 清除只清工作台，退回 keyfile
  store.clearKey()
  rt = resolveDistillRuntime({ store, cfg: { distillKeyPath: kf }, env })
  assert.equal(rt.key, 'sk-keyfile-AAAA'); assert.equal(rt.keySource, 'keyfile')
  assert.equal(existsSync(kf), true)
  // 无 keyfile 时退回 env
  rt = resolveDistillRuntime({ store, cfg: {}, env })
  assert.equal(rt.key, 'sk-env-BBBB')
  // 本地回环 + 无 Key：允许空 Key，状态说明清楚
  const store2 = createDistillStore({ dir: join(tmpRoot, 'prio2'), safeStorage: TEST_SAFE_STORAGE })
  store2.save({ provider: 'openai', model: 'local-m', baseUrl: 'http://127.0.0.1:1234/v1' })
  rt = resolveDistillRuntime({ store: store2, cfg: {}, env: {} })
  assert.equal(rt.allowEmptyKey, true); assert.equal(rt.keyConfigured, true); assert.equal(rt.keySource, 'none')
  const pub = publicDistillState(rt, { cfg: {}, store: store2 })
  assert.equal(pub.configured, true); assert.equal(pub.keyConfigured, false); assert.match(pub.keySourceText, /无鉴权/)
  // 远程无 Key：未配置
  const store3 = createDistillStore({ dir: join(tmpRoot, 'prio3'), safeStorage: TEST_SAFE_STORAGE })
  rt = resolveDistillRuntime({ store: store3, cfg: {}, env: {} })
  assert.equal(rt.allowEmptyKey, false); assert.equal(rt.keyConfigured, false)
})

// ─────────────────────────────────────────────────────────────── D
test('D1 测试连接：成功 / 401 / 403 / 404 / 429 / 500，错误脱敏不含响应体与 Key', async () => {
  const mock = await startMock((rec, res) => {
    const auth = rec.headers.authorization || ''
    if (auth === 'Bearer sk-ok-000001') return okChat('pong')(rec, res)
    if (auth === 'Bearer sk-401-000001') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Invalid key ' + auth + ' BODY_SECRET_401' } })) }
    if (auth === 'Bearer sk-403-000001') { res.writeHead(403); return res.end('BODY_SECRET_403') }
    if (auth === 'Bearer sk-404-000001') { res.writeHead(404); return res.end('BODY_SECRET_404') }
    if (auth === 'Bearer sk-429-000001') { res.writeHead(429); return res.end('BODY_SECRET_429') }
    if (auth === 'Bearer sk-500-000001') { res.writeHead(500); return res.end('BODY_SECRET_500') }
    res.writeHead(400); res.end('unexpected')
  })
  try {
    const ok = await testConnection({ provider: 'openai', baseUrl: mock.base, model: 'm1', key: 'sk-ok-000001' })
    assert.equal(ok.ok, true); assert.equal(ok.status, 200); assert.equal(ok.model, 'm1')
    assert.equal(mock.calls[0].url, '/v1/chat/completions')
    assert.equal(JSON.parse(mock.calls[0].body).max_tokens, 1, '测试连接只发 max_tokens=1 的最小请求')
    for (const [k, code, re] of [
      ['sk-401-000001', 401, /401/], ['sk-403-000001', 403, /403/], ['sk-404-000001', 404, /404/],
      ['sk-429-000001', 429, /429/], ['sk-500-000001', 500, /500/],
    ]) {
      const r = await testConnection({ provider: 'openai', baseUrl: mock.base, model: 'm1', key: k })
      assert.equal(r.ok, false); assert.equal(r.status, code); assert.match(r.error, re)
      assert.equal(r.error.includes(k), false, '错误信息不含 Key')
      assert.equal(/BODY_SECRET/.test(r.error), false, '错误信息不含响应体')
      assert.equal(r.error.length < 120, true)
    }
  } finally { await mock.close() }
})

test('D2 重定向不跟随（Key 不被带去别的域）；慢响应超时；DNS/连接拒绝错误脱敏', async () => {
  const evil = await startMock(okChat('should-not-be-called'))
  const redirector = await startMock((_rec, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${evil.port}/v1/chat/completions` })
    res.end('redirect body')
  })
  try {
    const r = await testConnection({ provider: 'openai', baseUrl: redirector.base, model: 'm1', key: SECRET })
    assert.equal(r.ok, false); assert.equal(r.code, 'redirect')
    assert.equal(evil.calls.length, 0, '没有跟随重定向去另一个服务')
    assert.equal(redirector.calls.length, 1)
    assert.equal(r.error.includes(SECRET), false)
  } finally { await redirector.close(); await evil.close() }

  // 慢响应：超时
  const slow = await startMock((_rec, res) => { setTimeout(() => { try { okChat('late')(_rec, res) } catch { /* ignore */ } }, 2500) })
  try {
    const r = await testConnection({ provider: 'openai', baseUrl: slow.base, model: 'm1', key: SECRET, timeoutMs: 1000 })
    assert.equal(r.ok, false); assert.equal(r.code, 'timeout'); assert.match(r.error, /超时/)
  } finally { await slow.close() }

  // 连接被拒绝（未监听端口）
  const deadPort = await freePort()
  const r2 = await testConnection({ provider: 'openai', baseUrl: `http://127.0.0.1:${deadPort}/v1`, model: 'm1', key: SECRET, timeoutMs: 2000 })
  assert.equal(r2.ok, false); assert.match(r2.error, /连接被拒绝|网络/)
  assert.equal(r2.error.includes(SECRET), false)
})

test('D3 超大错误体：不整段泄露、不撑爆内存', async () => {
  const big = 'X'.repeat(3 * 1024 * 1024)
  const mock = await startMock((_rec, res) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('BIG_ERR_START' + big) })
  try {
    const r = await testConnection({ provider: 'openai', baseUrl: mock.base, model: 'm1', key: SECRET })
    assert.equal(r.ok, false); assert.equal(r.status, 502)
    assert.equal(r.error.includes('BIG_ERR_START'), false)
    assert.equal(r.error.length < 120, true)
    assert.equal(r.error.includes(SECRET), false)
  } finally { await mock.close() }
})

test('D4 归纳调用：显式 provider 地址（DashScope/OpenAI 兼容）与模型；temperature=0 / max_tokens 保留；未选 provider/空模型/畸形 URL 不发请求', async () => {
  const mock = await startMock(okChat('{"when":["a"],"do":"先跑","evidence":["e1","e2","e3"]}'))
  try {
    const txt = await chatCompletion({ provider: 'openai', baseUrl: mock.base, model: 'qwen-plus-latest', key: SECRET, messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(txt, '{"when":["a"],"do":"先跑","evidence":["e1","e2","e3"]}')
    const sent = JSON.parse(mock.calls[0].body)
    assert.equal(sent.model, 'qwen-plus-latest'); assert.equal(sent.temperature, 0); assert.equal(sent.max_tokens, 2000)
    assert.equal(mock.calls[0].headers.authorization, 'Bearer ' + SECRET)
    await assert.rejects(() => chatCompletion({ provider: 'openai', baseUrl: 'http://evil.example.com/v1', model: 'm', key: SECRET, messages: [] }), /HTTPS/)
    assert.equal(mock.calls.length, 1)
    // DashScope 地址仅作为用户显式选择后的可选地址保留（不发网络请求，只检查常量与 chatUrlOf）
    assert.equal(chatUrlOf(PROVIDERS.dashscope.defaultBaseUrl), 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
    assert.equal('defaultModel' in PROVIDERS.dashscope, false, '不再提供默认模型')
    assert.equal('defaultModel' in PROVIDERS.openai, false, '不再提供默认模型')
    // 未选择 provider / 未填 model 直接拒绝，不发请求
    const n0 = mock.calls.length
    await assert.rejects(() => chatCompletion({ baseUrl: mock.base, model: 'm', key: SECRET, messages: [] }), (e) => e.code === 'no_provider')
    await assert.rejects(() => chatCompletion({ provider: 'openai', baseUrl: mock.base, key: SECRET, messages: [] }), (e) => e.code === 'bad_model')
    assert.equal(mock.calls.length, n0)
  } finally { await mock.close() }
})

// ─────────────────────────────────────────────────────────────── B/F
test('F1 工作台 API：保存→GET 不回显→重载仍在→留空不覆盖→替换→测试成功/失败→清除→CSRF', async () => {
  const dir = join(tmpRoot, 'wb1'); mkdirSync(dir, { recursive: true })
  const mock = await startMock((rec, res) => {
    if (rec.headers.authorization === 'Bearer ' + SECRET) return okChat('pong')(rec, res)
    res.writeHead(401); res.end('nope')
  })
  let wb = await startWb(dir)
  try {
    // 初始：未选择任何模型服务（provider/model 为空）、未配置、自动关（不隐式绑定任何厂商）
    let g = await wb.getJson('/api/wb/distill')
    assert.equal(g.body.ok, true); assert.equal(g.body.configured, false); assert.equal(g.body.provider, '')
    assert.equal(g.body.providerSelected, false); assert.equal(g.body.providerLabel, '未选择模型服务')
    assert.equal(g.body.model, ''); assert.equal(g.body.modelSet, false)
    assert.equal(g.body.autoDistill, false); assert.equal(g.body.distillDaily, false)
    assert.equal(g.body.baseUrl, '')
    assert.match(g.body.incompleteReason, /未选择模型服务/)
    assert.equal(g.body.providers.some((p) => /默认/.test(p.label)), false, '可选服务商标签不含「默认」')
    // 未选择时：只保存开关 / 空 provider / 缺 model / 带 Key 都拒绝，且不落盘
    const s0 = await wb.postJson('/api/wb/distill/save', { autoDistill: true })
    assert.equal(s0.body.ok, false); assert.equal(s0.body.code, 'bad_provider')
    const s0b = await wb.postJson('/api/wb/distill/save', { provider: '', model: '' })
    assert.equal(s0b.body.ok, false); assert.equal(s0b.body.code, 'bad_provider')
    const s0c = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: '' })
    assert.equal(s0c.body.ok, false); assert.equal(s0c.body.code, 'bad_model')
    const s0d = await wb.postJson('/api/wb/distill/save', { key: SECRET })
    assert.equal(s0d.body.ok, false); assert.equal(s0d.body.code, 'bad_provider')
    assert.equal(s0d.text.includes(SECRET), false)
    // 未选择时：测试连接要求明确 provider/model，不发请求
    const t0 = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t0.body.ok, false); assert.equal(t0.body.code, 'no_provider')
    const t0b = await wb.postJson('/api/wb/distill/test', { provider: 'openai' })
    assert.equal(t0b.body.ok, false); assert.equal(t0b.body.code, 'no_model')
    // 未带 x-wb-request 头 → 403
    const noHdr = await fetch(wb.base + '/api/wb/distill/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(noHdr.status, 403)
    // 错误 Origin → 403
    const badOrigin = await wb.postJson('/api/wb/distill/save', { provider: 'openai' }, { origin: 'http://evil.example.com' })
    assert.equal(badOrigin.status, 403)
    // 畸形 URL 被拒且不破坏旧设置
    const bad = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-model', baseUrl: 'http://evil.example.com/v1', key: SECRET })
    assert.equal(bad.body.ok, false); assert.match(bad.body.error, /HTTPS/)
    // 正常保存（本地 mock）
    const saved = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-model', baseUrl: mock.base, key: SECRET, autoDistill: true })
    assert.equal(saved.body.ok, true); assert.equal(saved.body.configured, true); assert.equal(saved.body.keySource, 'workbench')
    assert.equal(saved.body.keyTail, '••••cdef')
    assert.equal(saved.text.includes(SECRET), false, '保存回包不含明文 Key')
    assert.equal(saved.text.includes(Buffer.from(SECRET).toString('base64')), false, '保存回包不含可逆密文')
    // GET 不回显
    g = await wb.getJson('/api/wb/distill')
    assert.equal(g.text.includes(SECRET), false)
    assert.equal(g.body.configured, true); assert.equal(g.body.model, 'mock-model'); assert.equal(g.body.autoDistill, true)
    assert.equal(g.body.keySource, 'workbench')
    assert.equal(JSON.stringify(g.body).includes('key"'), false, '回包不含 key 字段')
    // 重启/重载（同目录同密钥目录新实例）
    wb.dispose()
    wb = await startWb(dir, { secretsDir: wb.secretsDir })
    g = await wb.getJson('/api/wb/distill')
    assert.equal(g.body.configured, true); assert.equal(g.body.keySource, 'workbench'); assert.equal(g.body.model, 'mock-model'); assert.equal(g.body.autoDistill, true)
    // 留空 key 保存不覆盖
    const blank = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-model-2', baseUrl: mock.base, key: '' })
    assert.equal(blank.body.ok, true); assert.equal(blank.body.keyConfigured, true)
    // 测试连接成功
    const tOk = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(tOk.body.ok, true); assert.equal(tOk.body.connected, true); assert.match(tOk.body.message, /连接成功/)
    assert.equal(tOk.text.includes(SECRET), false)
    // 测试失败（用未保存的错误 Key，不污染已保存的）
    const tBad = await wb.postJson('/api/wb/distill/test', { key: 'sk-wrong-000001' })
    assert.equal(tBad.body.ok, false); assert.match(tBad.body.error, /401/); assert.equal(tBad.text.includes('sk-wrong-000001'), false)
    // 替换密钥
    const rep = await wb.postJson('/api/wb/distill/save', { key: SECRET2 })
    assert.equal(rep.body.ok, true); assert.equal(rep.body.keyTail, '••••yxwv')
    assert.equal(rep.text.includes(SECRET2), false)
    // 清除（幂等）
    const c1 = await wb.postJson('/api/wb/distill/clear', {})
    assert.equal(c1.body.ok, true); assert.equal(c1.body.cleared, true)
    assert.equal(c1.body.keyConfigured, false); assert.equal(c1.body.keySource, 'none')
    // 当前 Base URL 是本机回环端点：无 Key 仍可按无鉴权调用，但状态明确标出
    assert.equal(c1.body.allowEmptyKey, true); assert.equal(c1.body.configured, true)
    assert.match(c1.body.keySourceText, /无鉴权/)
    const c2 = await wb.postJson('/api/wb/distill/clear', {})
    assert.equal(c2.body.ok, true); assert.equal(c2.body.cleared, false)
    assert.equal(c2.text.includes(SECRET), false)
    // 未配置时测试远程 → 明确提示不发请求
    const before = mock.calls.length
    const tNoKey = await wb.postJson('/api/wb/distill/test', { provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '' })
    assert.equal(tNoKey.body.ok, false); assert.equal(tNoKey.body.code, 'no_key')
    assert.equal(mock.calls.length, before)
    // 数据目录里没有任何含 Key 的文件；密钥文件不在数据目录内
    const leak = (root) => {
      const out = []
      const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); const st = statSync(p); if (st.isDirectory()) walk(p); else { try { if (readFileSync(p, 'utf8').includes(SECRET) || readFileSync(p, 'utf8').includes(SECRET2)) out.push(p) } catch { /* ignore */ } } } }
      walk(root); return out
    }
    // 先存一个 Key 再检查数据目录
    await wb.postJson('/api/wb/distill/save', { key: SECRET })
    assert.deepEqual(leak(dir), [], '记忆数据目录不含 Key')
    assert.equal(wb.secretsDir.startsWith(dir), false, '密钥目录不在数据目录内')
  } finally { await mock.close(); wb.dispose() }
})

test('F2 备份 / 导出 / 整理日志都不含 Key', async () => {
  const dir = join(tmpRoot, 'wb2'); mkdirSync(dir, { recursive: true })
  const wb = await startWb(dir)
  try {
    await wb.postJson('/api/wb/distill/save', { provider: 'openai', baseUrl: 'http://127.0.0.1:1/v1', key: SECRET })
    // 导出
    const ex = await wb.postJson('/api/wb/export', { days: 7 })
    assert.equal(ex.body.ok, true)
    // 备份
    const bk = await wb.postJson('/api/wb/backup', { label: 'k' })
    assert.equal(bk.body.ok, true)
    const scan = (root) => {
      const hits = []
      const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); const st = statSync(p); if (st.isDirectory()) walk(p); else { const buf = readFileSync(p); if (buf.includes(Buffer.from(SECRET))) hits.push(relative(root, p)) } } }
      walk(root); return hits
    }
    assert.deepEqual(scan(dir), [], '数据目录（含 export/ 与 backup/）不含 Key')
    // 组织日志（若存在）不含
    if (existsSync(join(dir, 'organize-log.jsonl'))) assert.equal(readFileSync(join(dir, 'organize-log.jsonl'), 'utf8').includes(SECRET), false)
  } finally { wb.dispose() }
})

// ─────────────────────────────────────────────────────────────── G
test('G1 core 档位：后台自动归纳强制关闭，工作台不能开启；默认 full 也默认关闭', async () => {
  const dirC = join(tmpRoot, 'core'); mkdirSync(dirC, { recursive: true })
  const wbC = await startWb(dirC, { cfg: { edition: 'core', autoDistill: true, distillDaily: true } })
  try {
    const g = await wbC.getJson('/api/wb/distill')
    assert.equal(g.body.autoDistill, false); assert.equal(g.body.distillDaily, false); assert.equal(g.body.autoLocked, true)
    const s = await wbC.postJson('/api/wb/distill/save', { autoDistill: true })
    assert.equal(s.body.ok, false); assert.equal(s.body.code, 'core_locked')
    // core 下仍可保存 Key（手动 mem_distill 在 full 才可用，但 Key 可先存；必须先显式选 provider + model）
    const k0 = await wbC.postJson('/api/wb/distill/save', { key: SECRET })
    assert.equal(k0.body.ok, false, '未选择服务商/模型时不能只存 Key')
    const k = await wbC.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', key: SECRET })
    assert.equal(k.body.ok, true)
    // core 下即使工作台文件被手改成 true，也强制关闭
    const st = JSON.parse(readFileSync(join(wbC.secretsDir, 'distill.json'), 'utf8'))
    st.autoDistill = true; st.distillDaily = true
    writeFileSync(join(wbC.secretsDir, 'distill.json'), JSON.stringify(st), 'utf8')
    const g2 = await wbC.getJson('/api/wb/distill')
    assert.equal(g2.body.autoDistill, false); assert.equal(g2.body.distillDaily, false)
  } finally { wbC.dispose() }

  const dirF = join(tmpRoot, 'full'); mkdirSync(dirF, { recursive: true })
  const wbF = await startWb(dirF)
  try {
    const g = await wbF.getJson('/api/wb/distill')
    assert.equal(g.body.edition, 'full'); assert.equal(g.body.autoDistill, false); assert.equal(g.body.distillDaily, false)
  } finally { wbF.dispose() }
})

test('G2 工作台开关即时生效：保存 distillDaily=true 后无需重载，下一条用户消息触发归纳（本地 mock，写候选不写事实）', async () => {
  const dir = join(tmpRoot, 'auto'); mkdirSync(dir, { recursive: true })
  // 每日主题按天轮换（不可预知），所以给 10 个主题各造 8 条事实；mock 按 prompt 里出现的 id 动态回一条合规规则。
  const THEME_SEEDS = [
    '端口 7227 网关入口检查记录', '插件 bundle profile 配置检查记录', '记忆 事实轨 原话 台账 审计 判否记录',
    '出图 姿势 denoise ComfyUI prompt 采样记录', '进程 pid 服务 重启 拉起 记录', '代理 mihomo 7890 节点 订阅 DNS 502 超时记录',
    '浏览器 CDP Edge 鼠标 点击 窗口 截图记录', '语音 TTS SoVITS 音色 音源 翻唱 转码记录',
    '编码 UTF-8 BOM 乱码 写文件 路径 反斜杠记录', '雨课堂 刷课 作业 测验 视频 学分记录',
  ]
  const facts = []
  let fi = 0
  for (const seed of THEME_SEEDS) {
    for (let i = 0; i < 8; i++) {
      fi++
      facts.push(JSON.stringify({ id: 'f' + fi, at: Date.now() - (fi % 10) * 86400000, layer: 'L2', text: seed + '第' + (i + 1) + '次', audit: 'ok' }))
    }
  }
  writeFileSync(join(dir, 'facts.jsonl'), facts.join('\n') + '\n', 'utf8')
  const mock = await startMock((rec, res) => {
    const prompt = JSON.parse(rec.body).messages[0].content
    const lines = prompt.split('\n').filter((l) => /^f\d+｜/.test(l)).slice(-3)
    const ids = lines.map((l) => l.split('｜')[0])
    const doText = '先查' + lines[0].split('｜')[2].slice(0, 24)
    const rule = JSON.stringify({ when: ['检查记录', '先查'], do: doText, dont: '别跳过检查', evidence: ids })
    okChat(rule)(rec, res)
  })
  const wb = await startWb(dir)
  try {
    const s = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-m', baseUrl: mock.base, key: SECRET, distillDaily: true })
    assert.equal(s.body.ok, true); assert.equal(s.body.distillDaily, true)
    wb.fire('user/message', '你好，测试自动归纳', 'user')
    for (let i = 0; i < 80 && mock.calls.length === 0; i++) await sleep(50)
    await sleep(250)
    assert.equal(mock.calls.length >= 1, true, '保存后无需重载即触发模型归纳调用')
    assert.equal(mock.calls[0].headers.authorization, 'Bearer ' + SECRET)
    assert.equal(mock.calls[0].url, '/v1/chat/completions')
    const exps = existsSync(join(dir, 'experiences', 'work')) ? readdirSync(join(dir, 'experiences', 'work')) : []
    assert.equal(exps.length >= 1, true, '归纳结果落为候选经验')
    assert.equal(readFileSync(join(dir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean).length, fi, '不写事实轨')
    assert.equal(readFileSync(join(dir, 'experiences', 'work', exps[0]), 'utf8').includes('status: candidate'), true)
    const n1 = mock.calls.length
    wb.fire('user/message', '再来一条', 'user')
    await sleep(400)
    assert.equal(mock.calls.length, n1, '同一天不重复每日归纳')
    if (existsSync(join(dir, 'organize-log.jsonl'))) assert.equal(readFileSync(join(dir, 'organize-log.jsonl'), 'utf8').includes(SECRET), false)
    if (existsSync(join(dir, 'distill-daily.jsonl'))) assert.equal(readFileSync(join(dir, 'distill-daily.jsonl'), 'utf8').includes(SECRET), false)
  } finally { wb.dispose(); await mock.close() }
})

test('G3 无 Key 不联网：开启开关但未配置 Key 时，发消息不触发任何请求、不写 distill-state', async () => {
  const dir = join(tmpRoot, 'nokey'); mkdirSync(dir, { recursive: true })
  const mock = await startMock(okChat('x'))
  const wb = await startWb(dir)
  try {
    const s = await wb.postJson('/api/wb/distill/save', { provider: 'openai', baseUrl: mock.base, distillDaily: true })
    // 远程地址（127.0.0.1 是回环，允许空 Key）；换成「远程」无 Key 场景：用 dashscope 默认地址但不起网络
    await wb.postJson('/api/wb/distill/save', { provider: 'dashscope', baseUrl: '', distillDaily: true })
    wb.fire('user/message', '无 Key 不应联网', 'user')
    await sleep(300)
    assert.equal(mock.calls.length, 0)
    assert.equal(existsSync(join(dir, 'distill-state.json')), false, '未配置 Key 不占当天额度')
  } finally { wb.dispose(); await mock.close() }
})


// ─────────────────────────────────────────────────────────────── H 密钥与目标绑定（P1）
test('H1 存储层：Key 与 provider+规范化 Base URL 绑定；换目标没带新 Key 就清掉，带新 Key 原子替换', () => {
  const dir = join(tmpRoot, 'bind1')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  // 显式选择 DashScope + 模型，Key 绑定到其默认地址
  store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  assert.equal(store.storedKey(), SECRET)
  const raw1 = JSON.parse(readFileSync(store.file, 'utf8'))
  assert.deepEqual(raw1.keyBind, { provider: 'dashscope', baseUrl: PROVIDERS.dashscope.defaultBaseUrl })
  // 仅改 model → 保留 Key
  store.save({ model: 'qwen-max' })
  assert.equal(store.storedKey(), SECRET)
  // 同目标留空 key 保存（显式带 provider/baseUrl，规范化后仍同一目标）→ 保留
  store.save({ provider: 'dashscope', baseUrl: PROVIDERS.dashscope.defaultBaseUrl + '/', key: '' })
  assert.equal(store.storedKey(), SECRET)
  // 自动开关 → 保留
  store.save({ autoDistill: true, distillDaily: true })
  assert.equal(store.storedKey(), SECRET)
  // 未完成配置（空存储）时只提交开关/Key → 拒绝
  const fresh = createDistillStore({ dir: join(tmpRoot, 'bind1-fresh'), safeStorage: TEST_SAFE_STORAGE })
  assert.throws(() => fresh.save({ autoDistill: true }), (e) => e.code === 'bad_provider')
  assert.throws(() => fresh.save({ provider: 'openai' }), (e) => e.code === 'bad_model')
  assert.throws(() => fresh.save({ key: SECRET }), (e) => e.code === 'bad_provider')
  // 换 provider（DashScope → OpenAI 默认）且没带新 Key → 清掉
  const s1 = store.save({ provider: 'openai', model: 'gpt-4o-mini' })
  assert.equal(s1.keyCleared, 'target_changed')
  assert.equal(store.storedKey(), '')
  assert.equal(JSON.parse(readFileSync(store.file, 'utf8')).key, null)
  assert.equal(readFileSync(store.file, 'utf8').includes(SECRET), false, '旧密文不在文件里')
  // 重新绑定 OpenAI 默认 + Key；再改自定义域名（同 provider 不同 baseUrl）→ 清掉
  store.save({ provider: 'openai', model: 'gpt-4o-mini', key: SECRET })
  assert.equal(store.storedKey(), SECRET)
  const s2 = store.save({ baseUrl: 'https://api.example.com/v1' })
  assert.equal(s2.keyCleared, 'target_changed')
  assert.equal(store.storedKey(), '')
  // 自定义域名 + Key；再换另一个域名 → 清掉
  store.save({ baseUrl: 'https://api.example.com/v1', key: SECRET })
  const s3 = store.save({ baseUrl: 'https://other.example.com/v1' })
  assert.equal(s3.keyCleared, 'target_changed')
  assert.equal(store.storedKey(), '')
  // 自定义域名 + 带新 Key 切换成功，旧密文不在文件
  store.save({ baseUrl: 'https://api.example.com/v1', key: SECRET })
  const encBefore = JSON.parse(readFileSync(store.file, 'utf8')).key.value
  store.save({ baseUrl: 'https://other.example.com/v1', key: SECRET2 })
  assert.equal(store.storedKey(), SECRET2)
  const fileTxt = readFileSync(store.file, 'utf8')
  assert.equal(fileTxt.includes(SECRET), false, '旧 Key 不在文件')
  assert.equal(fileTxt.includes(SECRET2), false, '新 Key 不以明文落盘（系统加密存储）')
  assert.equal(fileTxt.includes(Buffer.from(SECRET2).toString('base64')), false, '不含 base64(明文)')
  assert.equal(fileTxt.includes(encBefore), false, '旧密文不在文件（替换为全新密文）')
  assert.deepEqual(JSON.parse(fileTxt).keyBind, { provider: 'openai', baseUrl: 'https://other.example.com/v1' })
  // 非法输入不破坏绑定
  assert.throws(() => store.save({ baseUrl: 'http://evil.example.com/v1' }), /HTTPS/)
  assert.equal(store.storedKey(), SECRET2)
  // 清除幂等
  assert.equal(store.clearKey().cleared, true)
  assert.equal(store.clearKey().cleared, false)
  assert.equal(store.storedKey(), '')
})

test('H2 解析层：目标不匹配时 runtime 不用旧 Key，按新 provider 回退自身 keyfile/env（不借用旧 provider 的 env Key）', () => {
  const dir = join(tmpRoot, 'bind2')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  const kf = join(dir, 'keyfile.txt')
  mkdirSync(dir, { recursive: true })
  writeFileSync(kf, 'sk-keyfile-AAAA\n', 'utf8')
  // 显式 DashScope + 模型 + 工作台 Key
  store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  const envBoth = { DASHSCOPE_API_KEY: 'sk-env-DASH', OPENAI_API_KEY: 'sk-env-OAI' }
  let rt = resolveDistillRuntime({ store, cfg: {}, env: envBoth })
  assert.equal(rt.key, SECRET); assert.equal(rt.keySource, 'workbench')
  // 文件里 provider 被改成 openai 但没改 keyBind（模拟旧数据/手改）→ 不匹配：不用旧 Key；openai 只认 OPENAI_API_KEY
  const raw = JSON.parse(readFileSync(store.file, 'utf8'))
  raw.provider = 'openai'; raw.model = 'gpt-4o-mini'
  writeFileSync(store.file, JSON.stringify(raw), 'utf8')
  rt = resolveDistillRuntime({ store, cfg: {}, env: envBoth })
  assert.equal(rt.key, 'sk-env-OAI'); assert.equal(rt.keySource, 'env'); assert.equal(rt.keyBindMismatch, true)
  // 只有 DASHSCOPE_API_KEY 时，openai 目标不得借用它
  rt = resolveDistillRuntime({ store, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH' } })
  assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none'); assert.equal(rt.keyConfigured, false)
  // 显式 keyfile 仍可用（用户显式配置的单一路径）
  rt = resolveDistillRuntime({ store, cfg: { distillKeyPath: kf }, env: { DASHSCOPE_API_KEY: 'sk-env-DASH' } })
  assert.equal(rt.key, 'sk-keyfile-AAAA'); assert.equal(rt.keySource, 'keyfile')
})

test('H3 旧格式记录（有 Key 无 keyBind）默认不信任：读取时丢弃，保存/清除后从文件移除', () => {
  const dir = join(tmpRoot, 'bind3'); mkdirSync(dir, { recursive: true })
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  // 手写旧格式
  writeFileSync(store.file, JSON.stringify({ version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '', key: { enc: 'plain', value: SECRET }, keyUpdatedAt: 1, autoDistill: null, distillDaily: null, updatedAt: 1 }), 'utf8')
  assert.equal(store.status().hasKey, false, '旧格式 Key 不被信任')
  assert.equal(store.status().keyDropped, true)
  assert.equal(store.storedKey(), '')
  const rt = resolveDistillRuntime({ store, cfg: {}, env: {} })
  assert.equal(rt.key, ''); assert.equal(rt.keyDropped, true); assert.equal(rt.keyConfigured, false)
  // 保存一次即把旧密文从文件移除
  store.save({ model: 'qwen-max' })
  assert.equal(readFileSync(store.file, 'utf8').includes(SECRET), false, '旧密文已从文件移除')
  assert.equal(store.status().keyDropped, false)
  // clearKey 对旧格式也算清除（幂等）
  const dir2 = join(tmpRoot, 'bind3b'); mkdirSync(dir2, { recursive: true })
  const store2 = createDistillStore({ dir: dir2, safeStorage: TEST_SAFE_STORAGE })
  writeFileSync(store2.file, JSON.stringify({ version: 1, provider: 'dashscope', key: { enc: 'plain', value: SECRET } }), 'utf8')
  const c = store2.clearKey()
  assert.equal(c.cleared, true)
  assert.equal(readFileSync(store2.file, 'utf8').includes(SECRET), false)
  assert.equal(store2.clearKey().cleared, false)
})

test('H4 工作台 API：换目标保存明确告知旧 Key 已清除；test 在目标不同时绝不复用旧 Key/不发请求', async () => {
  const dir = join(tmpRoot, 'bind4'); mkdirSync(dir, { recursive: true })
  const mock = await startMock(okChat('pong'))
  const wb = await startWb(dir)
  try {
    // 显式 DashScope + 模型 + Key（不联网）
    let r = await wb.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max', key: SECRET })
    assert.equal(r.body.ok, true); assert.equal(r.body.keySource, 'workbench'); assert.equal(r.body.keyCleared, undefined)
    // 界面正常切换：选 OpenAI 默认，不带 key → 旧 Key 清除并告知
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '' })
    assert.equal(r.body.ok, true)
    assert.equal(r.body.keyCleared, 'target_changed')
    assert.match(r.body.keyClearedText, /旧 Key 已清除/)
    assert.equal(r.body.keyConfigured, false); assert.equal(r.body.keySource, 'none')
    assert.equal(r.text.includes(SECRET), false)
    const fileTxt = readFileSync(join(wb.secretsDir, 'distill.json'), 'utf8')
    assert.equal(fileTxt.includes(SECRET), false, '旧 Key 密文不在文件')
    // 换成自定义域名保存（带 Key）→ 正常；再换另一域名不带 key → 清掉
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', baseUrl: mock.base, key: SECRET })
    assert.equal(r.body.keySource, 'workbench')
    r = await wb.postJson('/api/wb/distill/save', { baseUrl: 'https://other.example.com/v1' })
    assert.equal(r.body.keyCleared, 'target_changed')
    assert.equal(r.body.keyConfigured, false)
    // 仅改 model 保留 Key
    await wb.postJson('/api/wb/distill/save', { baseUrl: mock.base, key: SECRET })
    r = await wb.postJson('/api/wb/distill/save', { model: 'mock-model-2' })
    assert.equal(r.body.keySource, 'workbench'); assert.equal(r.body.keyCleared, undefined)
    // 同一目标留空保留
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', baseUrl: mock.base, key: '' })
    assert.equal(r.body.keySource, 'workbench')
    // 表单请求了不同目标（不带 key）→ test 不复用已保存 Key，远程直接 no_key 不发请求
    const before = mock.calls.length
    const t1 = await wb.postJson('/api/wb/distill/test', { provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '' })
    assert.equal(t1.body.ok, false); assert.equal(t1.body.code, 'no_key')
    assert.equal(mock.calls.length, before, '目标不同不带 key：不发请求')
    const t2 = await wb.postJson('/api/wb/distill/test', { provider: 'openai', baseUrl: 'https://api.openai.com/v1' })
    assert.equal(t2.body.code, 'no_model', '显式指定服务商但未给模型 → 先拒（不隐式补默认模型）')
    const t2b = await wb.postJson('/api/wb/distill/test', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' })
    assert.equal(t2b.body.code, 'no_key')
    assert.equal(mock.calls.length, before)
    // 同目标（默认省略 provider/baseUrl）→ 用已保存 Key 正常测试
    const t3 = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t3.body.ok, true); assert.equal(t3.body.connected, true)
    assert.equal(mock.calls.length, before + 1)
    assert.equal(mock.calls[before].headers.authorization, 'Bearer ' + SECRET)
    // 不同目标但本次显式带新 Key → 可用新 Key 测（新 Key 发往新目标，旧 Key 不泄漏）
    const evil = await startMock(okChat('pong2'))
    try {
      const t4 = await wb.postJson('/api/wb/distill/test', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: evil.base, key: SECRET2 })
      assert.equal(t4.body.ok, true)
      assert.equal(evil.calls.length, 1)
      assert.equal(evil.calls[0].headers.authorization, 'Bearer ' + SECRET2)
    } finally { await evil.close() }
    // 带新 Key 切换成功且旧密文不在文件
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', baseUrl: 'https://other.example.com/v1', key: SECRET2 })
    assert.equal(r.body.ok, true); assert.equal(r.body.keyTail, '••••yxwv')
    const f2 = readFileSync(join(wb.secretsDir, 'distill.json'), 'utf8')
    assert.equal(f2.includes(SECRET), false, '旧 Key 不在文件'); assert.equal(f2.includes(SECRET2), false, '新 Key 不以明文落盘')
  } finally { wb.dispose(); await mock.close() }
})

test('H5 环境变量 Key 不跨 provider 借用：openai 目标只认 OPENAI_API_KEY，dashscope 只认 DASHSCOPE_API_KEY', async () => {
  const dir = join(tmpRoot, 'bind5'); mkdirSync(dir, { recursive: true })
  const mock = await startMock((rec, res) => { if (rec.headers.authorization === 'Bearer sk-env-OAI-0001') return okChat('pong')(rec, res); res.writeHead(401); res.end('no') })
  const oldDash = process.env.DASHSCOPE_API_KEY
  const oldOai = process.env.OPENAI_API_KEY
  process.env.DASHSCOPE_API_KEY = 'sk-env-DASH-0001'
  delete process.env.OPENAI_API_KEY
  const wb = await startWb(dir)
  try {
    // 保存 openai + 模型 + 默认远程地址（无 Key，不联网）
    let r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '' })
    assert.equal(r.body.ok, true)
    // 只有 DASHSCOPE_API_KEY → openai 目标不得借用；远程无 Key 的 test 直接 no_key，不发请求
    const t1 = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t1.body.ok, false); assert.equal(t1.body.code, 'no_key'); assert.equal(mock.calls.length, 0)
    // 设置 OPENAI_API_KEY 后按 openai 自己的 env 正常测试（指向本地 mock）
    process.env.OPENAI_API_KEY = 'sk-env-OAI-0001'
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: mock.base })
    assert.equal(r.body.keySource, 'env')
    const t2 = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t2.body.ok, true); assert.equal(t2.body.keySource, 'env')
    assert.equal(mock.calls[0].headers.authorization, 'Bearer sk-env-OAI-0001')
    // 切回 dashscope（显式选 dashscope + 模型）：只用 DASHSCOPE_API_KEY（不拿 OPENAI 的）
    r = await wb.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max', baseUrl: '' })
    const g = await wb.getJson('/api/wb/distill')
    assert.equal(g.body.keySource, 'env')
    assert.equal(g.body.keyTail, '••••0001')
  } finally {
    wb.dispose(); await mock.close()
    if (oldDash === undefined) delete process.env.DASHSCOPE_API_KEY; else process.env.DASHSCOPE_API_KEY = oldDash
    if (oldOai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldOai
  }
})

// ─────────────────────────────────────────────────────────────── I 存储与解析边界（safeStorage / 连续部分保存 / cfg 回退 / 失败原子性 / 本机无鉴权）
test('I1 safeStorage：假 safeStorage 加密存储与 roundtrip；文件里无明文；keyBind 一并生效', () => {
  const dir = join(tmpRoot, 'ss1')
  const fakeSS = {
    encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, ''),
  }
  const store = createDistillStore({ dir, safeStorage: fakeSS })
  assert.equal(store.storageType, 'safeStorage')
  store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  const raw = JSON.parse(readFileSync(store.file, 'utf8'))
  assert.equal(raw.key.enc, 'safeStorage')
  assert.equal(raw.key.value.includes(SECRET), false, '密文不含明文')
  assert.equal(readFileSync(store.file, 'utf8').includes(SECRET), false, '文件无明文 Key')
  assert.deepEqual(raw.keyBind, { provider: 'dashscope', baseUrl: PROVIDERS.dashscope.defaultBaseUrl })
  assert.equal(store.storedKey(), SECRET)
  assert.equal(store.status().keyTail, '••••cdef')
  assert.equal(JSON.stringify(store.status()).includes(SECRET), false)
  assert.equal(JSON.stringify(store.status()).includes(Buffer.from(SECRET).toString('base64')), false)
  // 换目标清 Key 后密文不在文件（换 provider 必须同时给 model）
  const s = store.save({ provider: 'openai', model: 'gpt-4o-mini' })
  assert.equal(s.keyCleared, 'target_changed')
  assert.equal(readFileSync(store.file, 'utf8').includes('ENC:'), false, '旧密文已移除')
  assert.equal(store.storedKey(), '')
})

test('I2 safeStorage 加密失败（抛错 / 返回空缓冲）拒绝保存且不降级明文，旧设置原样保留', () => {
  const dir = join(tmpRoot, 'ss2')
  const good = { encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const store = createDistillStore({ dir, safeStorage: good })
  store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  const before = readFileSync(store.file, 'utf8')
  // 换成「探测能过、但真正加密时抛错」的 safeStorage 做「带新 Key 替换」：必须失败，旧 Key 与旧设置原样保留
  let probeDone = false
  const throwing = { encryptString: (s) => { if (!probeDone) { probeDone = true; return Buffer.from('ENC:' + s, 'utf8') } throw new Error('dpapi down') }, decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const storeBad = createDistillStore({ dir, safeStorage: throwing })
  assert.equal(storeBad.storageType, 'safeStorage', '探测通过 → 后端可用')
  assert.throws(() => storeBad.save({ provider: 'openai', model: 'gpt-4o-mini', key: SECRET2 }), /加密失败/)
  assert.equal(readFileSync(store.file, 'utf8'), before, '失败后文件字节不变')
  assert.equal(store.storedKey(), SECRET, '旧 Key 仍可解')
  assert.equal(store.get().settings.provider, 'dashscope')
  // 返回空缓冲同样拒绝（旧实现会静默降级成明文）
  let probeDone2 = false
  const empty = { encryptString: (s) => { if (!probeDone2) { probeDone2 = true; return Buffer.from('ENC:' + s, 'utf8') } return Buffer.alloc(0) }, decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const storeEmpty = createDistillStore({ dir, safeStorage: empty })
  assert.equal(storeEmpty.storageType, 'safeStorage')
  assert.throws(() => storeEmpty.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET2 }), /加密失败/)
  assert.equal(readFileSync(store.file, 'utf8'), before, '空缓冲失败后文件字节不变')
  assert.equal(readFileSync(store.file, 'utf8').includes(SECRET2), false, '绝不降级明文')
  // 新建目录同样不留明文
  const dir2 = join(tmpRoot, 'ss2b')
  let probeDone3 = false
  const empty3 = { encryptString: (s) => { if (!probeDone3) { probeDone3 = true; return Buffer.from('ENC:' + s, 'utf8') } return Buffer.alloc(0) }, decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const storeEmpty2 = createDistillStore({ dir: dir2, safeStorage: empty3 })
  assert.equal(storeEmpty2.storageType, 'safeStorage')
  assert.throws(() => storeEmpty2.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET }), /加密失败/)
  assert.equal(existsSync(storeEmpty2.file), false, '拒绝保存时不创建 distill.json')
})

test('I3 safeStorage 解密失败/为空：不借用旧 provider 的 env Key，只按当前 provider 回退', () => {
  const dir = join(tmpRoot, 'ss3')
  const good = { encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const store = createDistillStore({ dir, safeStorage: good })
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', key: SECRET })
  // 模拟 DPAPI 失效（探测能过，之后解密抛错）
  let d1 = 0
  const badDec = { encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'), decryptString: (b) => { d1++; if (d1 === 1) return Buffer.from(b).toString('utf8').replace(/^ENC:/, ''); throw new Error('dpapi fail') } }
  const storeBad = createDistillStore({ dir, safeStorage: badDec })
  let rt = resolveDistillRuntime({ store: storeBad, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001', OPENAI_API_KEY: 'sk-env-OAI-0001' } })
  assert.equal(rt.key, 'sk-env-OAI-0001'); assert.equal(rt.keySource, 'env')
  assert.equal(rt.keyBindMismatch, false, '绑定仍匹配，只是解不出来')
  // 只有旧 provider 的 env：不借用
  rt = resolveDistillRuntime({ store: storeBad, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
  assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none'); assert.equal(rt.keyConfigured, false)
  // 解密返回空串同样不回退到 workbench
  let d2 = 0
  const emptyDec = { encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'), decryptString: (b) => { d2++; if (d2 === 1) return Buffer.from(b).toString('utf8').replace(/^ENC:/, ''); return '' } }
  const storeEmpty = createDistillStore({ dir, safeStorage: emptyDec })
  rt = resolveDistillRuntime({ store: storeEmpty, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
  assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none'); assert.equal(rt.keyConfigured, false)
})

test('I4 连续部分保存：只提交开关 / 只改 model / 显式空 baseUrl / 尾斜杠与主机名大小写规范化 / 改 provider 保留自定义地址但清 Key', () => {
  const dir = join(tmpRoot, 'i4')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  // 目标：openai 自定义地址（带尾斜杠、主机名大写）→ 规范化后绑定
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://API.Example.COM/v1///', key: SECRET })
  assert.deepEqual(store.get().settings.keyBind, { provider: 'openai', baseUrl: 'https://api.example.com/v1' })
  assert.equal(store.get().settings.baseUrl, 'https://api.example.com/v1')
  // 只提交开关（不带 provider/model/baseUrl/key）→ 保留
  let r = store.save({ autoDistill: true })
  assert.equal(r.keyCleared, undefined); assert.equal(store.storedKey(), SECRET)
  r = store.save({ distillDaily: true })
  assert.equal(r.keyCleared, undefined); assert.equal(store.storedKey(), SECRET)
  // 只改 model → 保留
  r = store.save({ model: 'gpt-4o' })
  assert.equal(r.keyCleared, undefined); assert.equal(store.storedKey(), SECRET)
  // 同目标但写法不同（大写主机 + 尾斜杠 + 完整 /chat/completions）→ 仍算同目标，保留
  r = store.save({ baseUrl: 'https://api.example.com/v1/chat/completions/' })
  assert.equal(r.keyCleared, undefined); assert.equal(store.storedKey(), SECRET)
  // 显式 baseUrl:'' → 回到 openai 默认地址，目标变了 → 清 Key
  r = store.save({ baseUrl: '' })
  assert.equal(r.keyCleared, 'target_changed'); assert.equal(store.storedKey(), '')
  assert.equal(store.get().settings.baseUrl, '')
  // 重新绑 openai 默认；改 provider（带 model、不带 baseUrl）→ 旧 provider 的自定义地址被清空，Key 被清（目标已变）
  store.save({ baseUrl: 'https://api.openai.com/v1', key: SECRET })
  r = store.save({ provider: 'dashscope', model: 'qwen-max' })
  assert.equal(r.keyCleared, 'target_changed'); assert.equal(store.storedKey(), '')
  assert.equal(store.get().settings.provider, 'dashscope')
  assert.equal(store.get().settings.baseUrl, '', '换 provider 未给 baseUrl 时清掉旧地址')
  // dashscope 默认地址 + DASHSCOPE_API_KEY：目标已变 → 不会复用任何旧 Key，按新 provider 用 env
  const rt = resolveDistillRuntime({ store, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
  assert.equal(rt.keySource, 'env'); assert.equal(rt.baseUrl, PROVIDERS.dashscope.defaultBaseUrl)
  // 同目标再次保存显式空 baseUrl（默认地址）→ 稳定、幂等、不再报 keyCleared
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', key: SECRET })
  const a = store.save({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', key: '' })
  const b = store.save({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', key: '' })
  assert.equal(a.keyCleared, undefined); assert.equal(b.keyCleared, undefined)
  assert.equal(store.storedKey(), SECRET)
  assert.deepEqual(JSON.parse(readFileSync(store.file, 'utf8')).keyBind, { provider: 'openai', baseUrl: 'https://api.openai.com/v1' })
})

test('I5 cfg.distillBaseUrl 回退：绑定按实际生效目标；YAML 地址变化后 Key 不匹配（不用旧 Key）；保存不带 baseUrl 也按 cfg 目标判断', () => {
  const dir = join(tmpRoot, 'i5')
  const store = createDistillStore({ dir, safeStorage: TEST_SAFE_STORAGE })
  const cfgUrl = 'https://gw.example.com/v1'
  // 只带 Key 保存（未保存 baseUrl）→ 绑定到 cfg 的实际地址
  store.save({ provider: 'openai', model: 'gpt-4o-mini', key: SECRET }, { cfgBaseUrl: cfgUrl })
  assert.deepEqual(store.get().settings.keyBind, { provider: 'openai', baseUrl: cfgUrl })
  let rt = resolveDistillRuntime({ store, cfg: { distillBaseUrl: cfgUrl }, env: {} })
  assert.equal(rt.keySource, 'workbench'); assert.equal(rt.key, SECRET); assert.equal(rt.keyBindMismatch, false)
  // YAML 改了地址 → 目标变了：不用旧 Key
  rt = resolveDistillRuntime({ store, cfg: { distillBaseUrl: 'https://other-gw.example.com/v1' }, env: {} })
  assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none'); assert.equal(rt.keyBindMismatch, true)
  // 再保存一次（只改开关、不带 baseUrl）→ 实际目标已是新 cfg 地址 → 清掉旧 Key 并告知
  const r = store.save({ autoDistill: true }, { cfgBaseUrl: 'https://other-gw.example.com/v1' })
  assert.equal(r.keyCleared, 'target_changed'); assert.equal(store.storedKey(), '')
  // 显式 baseUrl:'' 且 cfg 有值 → 实际目标仍是 cfg 地址（不是 provider 默认），同目标保存保留 Key
  store.save({ provider: 'openai', model: 'gpt-4o-mini', key: SECRET }, { cfgBaseUrl: cfgUrl })
  const r2 = store.save({ baseUrl: '' }, { cfgBaseUrl: cfgUrl })
  assert.equal(r2.keyCleared, undefined); assert.equal(store.storedKey(), SECRET)
  // 显式 baseUrl 覆盖 cfg → 目标不同，清 Key
  const r3 = store.save({ baseUrl: 'https://explicit.example.com/v1' }, { cfgBaseUrl: cfgUrl })
  assert.equal(r3.keyCleared, 'target_changed'); assert.equal(store.storedKey(), '')
})

test('I6 clearKey 幂等 / 换目标后 clearKey / 旧无绑定密文（safeStorage）迁移', () => {
  const dir = join(tmpRoot, 'i6')
  const fakeSS = { encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^ENC:/, '') }
  const store = createDistillStore({ dir, safeStorage: fakeSS })
  // 换目标清 Key 后 clearKey 是幂等的 false（不会误报「已清除」）
  store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  store.save({ provider: 'openai', model: 'gpt-4o-mini' })
  assert.equal(store.clearKey().cleared, false)
  assert.equal(store.clearKey().cleared, false)
  // 旧格式（safeStorage 密文但无 keyBind）：丢弃 + keyDropped；clearKey 清理密文；再清为 false
  const dir2 = join(tmpRoot, 'i6b'); mkdirSync(dir2, { recursive: true })
  const store2 = createDistillStore({ dir: dir2, safeStorage: fakeSS })
  const enc = fakeSS.encryptString(SECRET)
  writeFileSync(store2.file, JSON.stringify({ version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '', key: { enc: 'safeStorage', value: Buffer.from(enc).toString('base64') }, keyUpdatedAt: 1, autoDistill: null, distillDaily: null, updatedAt: 1 }), 'utf8')
  assert.equal(store2.status().hasKey, false)
  assert.equal(store2.status().keyDropped, true)
  assert.equal(store2.storedKey(), '')
  const rt = resolveDistillRuntime({ store: store2, cfg: {}, env: {} })
  assert.equal(rt.key, ''); assert.equal(rt.keyDropped, true); assert.equal(rt.keyConfigured, false)
  const c1 = store2.clearKey()
  assert.equal(c1.cleared, true)
  assert.equal(readFileSync(store2.file, 'utf8').includes('RU5DOg'), false, '旧密文已从文件移除')
  assert.equal(store2.clearKey().cleared, false)
  // 无 Key 的普通设置：clearKey false 且不改文件
  const dir3 = join(tmpRoot, 'i6c'); mkdirSync(dir3, { recursive: true })
  const store3 = createDistillStore({ dir: dir3, safeStorage: TEST_SAFE_STORAGE })
  store3.save({ provider: 'openai', model: 'gpt-4o-mini', autoDistill: true })
  const before = readFileSync(store3.file, 'utf8')
  assert.equal(store3.clearKey().cleared, false)
  assert.equal(readFileSync(store3.file, 'utf8'), before)
})

test('I7 工作台 API：跨目标 test 不复用 keyfile/env 来源的 cur.key；保存/测试/错误/GET 均无明文或 base64 密文；换目标后 test 明确 no_key', async () => {
  const dir = join(tmpRoot, 'i7'); mkdirSync(dir, { recursive: true })
  const mock = await startMock(okChat('pong'))
  const kf = join(tmpRoot, 'i7-keyfile.txt')
  writeFileSync(kf, 'sk-keyfile-SECRET-0001\n', 'utf8')
  const oldDash = process.env.DASHSCOPE_API_KEY
  const oldOai = process.env.OPENAI_API_KEY
  delete process.env.DASHSCOPE_API_KEY
  delete process.env.OPENAI_API_KEY
  // 用 keyfile 作为当前来源（openai 默认目标），并保存自定义 mock 目标 keyfile 也可用
  const wb = await startWb(dir, { cfg: { distillKeyPath: kf } })
  try {
    // 保存 openai + 模型 + 默认目标（不带 key）→ 当前生效 Key 来自 keyfile
    let r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '' })
    assert.equal(r.body.ok, true)
    assert.equal(r.body.keySource, 'keyfile')
    assert.equal(r.body.keyTail, '••••0001')
    const b64 = Buffer.from('sk-keyfile-SECRET-0001').toString('base64')
    assert.equal(r.text.includes('sk-keyfile-SECRET-0001'), false, 'save 响应不含明文')
    assert.equal(r.text.includes(b64), false, 'save 响应不含 base64 密文')
    // 跨目标 test：请求 dashscope 默认（不同目标），即使 cur.key 来自 keyfile 也不复用、不联网
    const t1 = await wb.postJson('/api/wb/distill/test', { provider: 'dashscope', model: 'qwen-max', baseUrl: '' })
    assert.equal(t1.body.ok, false); assert.equal(t1.body.code, 'no_key')
    assert.equal(mock.calls.length, 0)
    assert.equal(t1.text.includes('sk-keyfile-SECRET-0001'), false, '错误响应不含 Key')
    assert.match(t1.body.error, /旧 Key 不会用于新目标/)
    // 切到本地 mock 目标（不带 key）→ 当前生效 Key 仍是 keyfile
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: mock.base })
    assert.equal(r.body.keySource, 'keyfile')
    // 跨目标 test：请求另一个 openai 地址（与当前 mock 目标不同）→ 同样 no_key 不联网
    const t2 = await wb.postJson('/api/wb/distill/test', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://other.example.com/v1' })
    assert.equal(t2.body.code, 'no_key'); assert.equal(mock.calls.length, 0)
    // 同目标 test（省略 provider/baseUrl）→ 用 keyfile 的 Key 正常测
    const t3 = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t3.body.ok, true); assert.equal(t3.body.keySource, 'keyfile')
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].headers.authorization, 'Bearer sk-keyfile-SECRET-0001')
    // 保存工作台 Key 到 mock 目标，再换到另一目标不带 key → keyCleared + GET 不含任何密文
    r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: mock.base, key: SECRET })
    assert.equal(r.body.keySource, 'workbench')
    assert.equal(r.text.includes(SECRET), false); assert.equal(r.text.includes(Buffer.from(SECRET).toString('base64')), false)
    r = await wb.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max', baseUrl: '' })
    assert.equal(r.body.keyCleared, 'target_changed')
    assert.equal(r.body.keySource, 'keyfile', '工作台 Key 已清，回退到 keyfile')
    assert.equal(r.text.includes(SECRET), false)
    const g = await wb.getJson('/api/wb/distill')
    assert.equal(g.body.keySource, 'keyfile', '工作台 Key 已清，回退到 keyfile')
    assert.equal(g.body.keyTail, '••••0001')
    assert.equal(g.text.includes(SECRET), false)
    assert.equal(g.text.includes(Buffer.from(SECRET).toString('base64')), false)
    const fTxt = readFileSync(join(wb.secretsDir, 'distill.json'), 'utf8')
    assert.equal(fTxt.includes(SECRET), false)
    // 换目标后立刻 test（不带 key）→ 本 wb 配了显式 distillKeyPath，会按 keyfile 回退（不是旧工作台 Key）；只断言不发往旧 mock 目标
    const before = mock.calls.length
    const t4 = await wb.postJson('/api/wb/distill/test', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://other.example.com/v1' })
    assert.equal(t4.body.code, 'no_key', '跨目标远程 test 不复用任何 Key、不发请求')
    assert.equal(mock.calls.length, before)
    // 跨目标但本机回环端点（允许无鉴权）：只发无 Authorization 的请求，旧工作台 Key 绝不带出
    const t5 = await wb.postJson('/api/wb/distill/test', { provider: 'openai', model: 'gpt-4o-mini', baseUrl: mock.base })
    assert.equal(t5.body.ok, true)
    assert.equal(mock.calls.length, before + 1)
    assert.equal(mock.calls[before].headers.authorization, undefined, '回环无鉴权测试不带任何旧 Key')
  } finally {
    wb.dispose(); await mock.close()
    if (oldDash === undefined) delete process.env.DASHSCOPE_API_KEY; else process.env.DASHSCOPE_API_KEY = oldDash
    if (oldOai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldOai
  }
})

test('I8 本机回环无 Key 端点：test 真正发请求且不带 Authorization；远程无 Key 仍 no_key 不发请求', async () => {
  const dir = join(tmpRoot, 'i8'); mkdirSync(dir, { recursive: true })
  const mock = await startMock(okChat('local-ok'))
  const wb = await startWb(dir)
  try {
    let r = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'local-m', baseUrl: mock.base })
    assert.equal(r.body.ok, true)
    assert.equal(r.body.keyConfigured, false); assert.equal(r.body.allowEmptyKey, true)
    const t = await wb.postJson('/api/wb/distill/test', {})
    assert.equal(t.body.ok, true, '本机无鉴权端点测试应成功：' + JSON.stringify(t.body).slice(0, 200))
    assert.equal(t.body.connected, true)
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].headers.authorization, undefined, '无 Key 时不带 Authorization 头')
    // 远程默认地址无 Key：仍 no_key，不发请求
    const t2 = await wb.postJson('/api/wb/distill/test', { provider: 'dashscope', model: 'qwen-max', baseUrl: '' })
    assert.equal(t2.body.ok, false); assert.equal(t2.body.code, 'no_key')
    assert.equal(mock.calls.length, 1)
  } finally { wb.dispose(); await mock.close() }
})
