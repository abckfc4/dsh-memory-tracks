/**
 * 模型归纳「不默认绑定任何厂商」回归：
 * 只动源码与临时目录，不联网、不发真实请求、不用真实 Key（本地 mock + 假数据）。
 *
 * 覆盖：
 *   N1 全新安装/无保存配置：GET /api/wb/distill 中性（provider=''、model=''、configured=false、未选择模型服务）
 *   N2 未选 provider / 空 model / 只提交 auto 标志 → 保存被拒，不落盘，不偷偷落回任何厂商
 *   N3 测试连接要求明确 provider/model：无 provider → no_provider；有 provider 无 model → no_model，不发请求
 *   N4 未完成配置时不能开启后台自动归纳（autoDistill / distillDaily 预检拒绝）
 *   N5 显式选择 DashScope + 模型 + Key：保存成功、Key 绑定到 DashScope 目标、env 仅在选定后生效
 *   N6 显式选择 OpenAI 兼容 + 模型 + Key：保存成功、Key 绑定、env 不跨 provider
 *   N7 旧显式 provider/model 配置（v1）原样读取
 *   N8 旧记录缺 provider/model：保持中性（不补默认），带 keyBind 的 Key 保留但需显式选定后生效
 *   N9 环境变量 Key 存在但未选 provider：不自动变成某家 provider，configured=false
 *   N10 本地规则反思仍默认可用；无 provider 时手动归纳不可用且原因明确
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { TEST_SAFE_STORAGE, TEST_WORKBENCH_STORE_OPTS } from './test-safe-storage.mjs'
import { createDistillStore, resolveDistillRuntime, publicDistillState } from '../lib/distill-secrets.mjs'
import { PROVIDERS, DEFAULT_PROVIDER, normalizeBaseUrl, validateModel, chatCompletion } from '../lib/distill-provider.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { createServer as createNet } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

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

const SECRET = 'sk-neutral-TEST-1234567890abcd'
const SECRET2 = 'sk-neutral-OTHER-0987654321zyxw'
const tmpRoot = mkdtempSync(join(tmpdir(), 'distill-neutral-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

async function startMock(handler) {
  const calls = []
  const srv = createHttp((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body }
      calls.push(rec)
      try { handler(rec, res) } catch { try { res.writeHead(500); res.end('mock err') } catch { /* ignore */ } }
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  return { base: `http://127.0.0.1:${srv.address().port}/v1`, calls, close: () => new Promise((r) => srv.close(r)) }
}
const okChat = (_rec, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ id: 'chatcmpl-n', choices: [{ message: { role: 'assistant', content: 'pong' } }] }))
}

/** 启动一个工作台环境；env 是注入给 apply 所在进程的 process.env（用 save/restore 包裹）。 */
async function startEnv(dir, opts = {}) {
  const port = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: opts.secretsDir || join(dir, '..', 'secrets-' + Math.random().toString(36).slice(2, 8)), distillStoreOpts: TEST_WORKBENCH_STORE_OPTS, ...(opts.cfg || {}) })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 120; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
  const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
  const postJson = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body || {}) })
    return { status: r.status, body: await r.json() }
  }
  return { base, getJson, postJson, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

const withEnv = async (vars, fn) => {
  const old = {}
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k] }
  try { return await fn() } finally {
    for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k] }
  }
}

// ─────────────────────────────────────────────────────────────── N1
test('N1 fresh defaults neutral：未保存配置时 provider/model 为空、configured=false、未选择模型服务', async () => {
  // 静态常量：没有默认厂商、没有默认模型
  assert.equal(DEFAULT_PROVIDER, '', '不再有默认厂商常量')
  for (const p of Object.values(PROVIDERS)) {
    assert.equal('defaultModel' in p, false, p.id + ' 不再提供默认模型')
    assert.equal(/默认/.test(p.label), false, p.label + ' 标签不含「默认」')
  }
  assert.equal(normalizeBaseUrl('', '').ok, false, '未选 provider 且空地址被拒')
  assert.equal(validateModel('').ok, false, '空模型名被拒')
  const n0 = await startMock(okChat)
  try {
    await assert.rejects(() => chatCompletion({ baseUrl: n0.base, model: 'm', key: SECRET, messages: [] }), (e) => e.code === 'no_provider')
    await assert.rejects(() => chatCompletion({ provider: 'openai', baseUrl: n0.base, key: SECRET, messages: [] }), (e) => e.code === 'bad_model')
    assert.equal(n0.calls.length, 0, '未选 provider/空模型不发请求')
  } finally { await n0.close() }

  const dir = join(tmpRoot, 'n1'); mkdirSync(dir, { recursive: true })
  const env = await startEnv(dir)
  try {
    const g = await env.getJson('/api/wb/distill')
    assert.equal(g.body.ok, true)
    assert.equal(g.body.provider, ''); assert.equal(g.body.providerSelected, false); assert.equal(g.body.providerLabel, '未选择模型服务')
    assert.equal(g.body.model, ''); assert.equal(g.body.modelSet, false)
    assert.equal(g.body.configured, false); assert.equal(g.body.keyConfigured, false)
    assert.equal(g.body.baseUrl, ''); assert.equal(g.body.baseUrlIsDefault, false)
    assert.equal(g.body.defaultModel, '')
    assert.match(g.body.incompleteReason, /未选择模型服务/)
    assert.equal(g.body.autoDistill, false); assert.equal(g.body.distillDaily, false)
    assert.equal(g.body.providers.length >= 2, true)
    assert.equal(g.body.providers.some((p) => /默认/.test(p.label)), false)
    assert.equal(g.body.providers.some((p) => 'defaultModel' in p), false, '可选服务商清单不下发默认模型')
    const txt = JSON.stringify(g.body)
    assert.equal(txt.includes('qwen'), false, 'GET /api/wb/distill 不含 qwen 字样')
    assert.equal(/默认\s*(DashScope|qwen|模型)/i.test(txt), false, 'GET 不含「默认 DashScope/qwen」')
    // 未选择时也不应隐式写入 distill.json
    assert.equal(existsSync(join(g.body.secretsDir, 'distill.json')), false, '未保存时没有 distill.json')
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── N2
test('N2 未完成配置不能保存：空 provider / 空 model / 只提交 auto 标志 → 拒绝且不落盘', async () => {
  const dir = join(tmpRoot, 'n2'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'n2-secrets'); mkdirSync(secretsDir, { recursive: true })
  const env = await startEnv(dir, { secretsDir })
  try {
    for (const [body, code] of [
      [{}, 'bad_provider'],
      [{ autoDistill: true }, 'bad_provider'],
      [{ distillDaily: true }, 'bad_provider'],
      [{ provider: '' }, 'bad_provider'],
      [{ provider: '', model: '' }, 'bad_provider'],
      [{ provider: 'nope', model: 'm' }, 'bad_provider'],
      [{ provider: 'openai' }, 'bad_model'],
      [{ provider: 'openai', model: '' }, 'bad_model'],
      [{ provider: 'openai', model: '   ' }, 'bad_model'],
      [{ key: SECRET }, 'bad_provider'],
      [{ model: 'gpt-4o-mini' }, 'bad_provider'],
    ]) {
      const r = await env.postJson('/api/wb/distill/save', body)
      assert.equal(r.body.ok, false, JSON.stringify(body) + ' 应被拒')
      assert.equal(r.body.code, code, JSON.stringify(body) + ' → ' + code + '，实际：' + JSON.stringify(r.body).slice(0, 200))
      assert.equal(JSON.stringify(r.body).includes(SECRET), false, '错误回包不含 Key')
    }
    assert.equal(existsSync(join(secretsDir, 'distill.json')), false, '全部被拒后不落盘')
    const g = await env.getJson('/api/wb/distill')
    assert.equal(g.body.provider, ''); assert.equal(g.body.model, ''); assert.equal(g.body.configured, false)
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── N3
test('N3 测试连接要求明确 provider/model：no_provider / no_model 且不发请求', async () => {
  const dir = join(tmpRoot, 'n3'); mkdirSync(dir, { recursive: true })
  const mock = await startMock(okChat)
  const env = await startEnv(dir)
  try {
    let t = await env.postJson('/api/wb/distill/test', {})
    assert.equal(t.body.ok, false); assert.equal(t.body.code, 'no_provider'); assert.match(t.body.error, /未选择模型服务/)
    t = await env.postJson('/api/wb/distill/test', { key: SECRET, baseUrl: mock.base })
    assert.equal(t.body.code, 'no_provider')
    t = await env.postJson('/api/wb/distill/test', { provider: 'openai' })
    assert.equal(t.body.code, 'no_model'); assert.match(t.body.error, /未填写模型名/)
    t = await env.postJson('/api/wb/distill/test', { provider: 'openai', model: '', baseUrl: mock.base, key: SECRET })
    assert.equal(t.body.code, 'no_model')
    t = await env.postJson('/api/wb/distill/test', { provider: 'dashscope' })
    assert.equal(t.body.code, 'no_model')
    assert.equal(mock.calls.length, 0, '未明确 provider/model 时测试连接不发任何请求')
    // 明确 provider + model 后才真正测试
    t = await env.postJson('/api/wb/distill/test', { provider: 'openai', model: 'mock-m', baseUrl: mock.base, key: SECRET })
    assert.equal(t.body.ok, true); assert.equal(t.body.connected, true)
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].headers.authorization, 'Bearer ' + SECRET)
  } finally { env.dispose(); await mock.close() }
})

// ─────────────────────────────────────────────────────────────── N4
test('N4 未完成配置不能开启后台自动归纳（保存预检拒绝，不落盘）', async () => {
  const dir = join(tmpRoot, 'n4'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'n4-secrets'); mkdirSync(secretsDir, { recursive: true })
  const env = await startEnv(dir, { secretsDir })
  try {
    // 无 provider
    let r = await env.postJson('/api/wb/distill/save', { autoDistill: true })
    assert.equal(r.body.ok, false); assert.equal(r.body.code, 'bad_provider')
    r = await env.postJson('/api/wb/distill/save', { provider: 'openai', autoDistill: true })
    assert.equal(r.body.ok, false); assert.equal(r.body.code, 'bad_model')
    // 有 provider+model 但无 Key → incomplete
    r = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', autoDistill: true })
    assert.equal(r.body.ok, false); assert.equal(r.body.code, 'incomplete')
    r = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', distillDaily: true })
    assert.equal(r.body.ok, false); assert.equal(r.body.code, 'incomplete')
    assert.equal(existsSync(join(secretsDir, 'distill.json')), false, '预检失败不落盘')
    const g = await env.getJson('/api/wb/distill')
    assert.equal(g.body.autoDistill, false); assert.equal(g.body.distillDaily, false); assert.equal(g.body.provider, '')
    // 完成配置后可开启
    r = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini', key: SECRET, autoDistill: true })
    assert.equal(r.body.ok, true); assert.equal(r.body.autoDistill, true); assert.equal(r.body.configured, true)
  } finally { env.dispose() }
})

// ─────────────────────────────────────────────────────────────── N5
test('N5 显式选择 DashScope + 模型 + Key：保存成功、Key 绑定 DashScope 目标；env 仅在显式选定后生效', async () => {
  const dir = join(tmpRoot, 'n5'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'n5-secrets'); mkdirSync(secretsDir, { recursive: true })
  // 先设 env（DASHSCOPE_API_KEY），未选 provider 时不得生效
  await withEnv({ DASHSCOPE_API_KEY: 'sk-env-DASH-0001', OPENAI_API_KEY: undefined }, async () => {
    const env = await startEnv(dir, { secretsDir })
    try {
      let g = await env.getJson('/api/wb/distill')
      assert.equal(g.body.provider, '', 'env Key 存在也不会自动变成 dashscope')
      assert.equal(g.body.configured, false)
      assert.equal(g.body.keySource, 'none')
      // 显式选择 dashscope + 模型（不带 Key）→ env 生效
      const s = await env.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max' })
      assert.equal(s.body.ok, true)
      assert.equal(s.body.provider, 'dashscope'); assert.equal(s.body.model, 'qwen-max')
      assert.equal(s.body.baseUrl, PROVIDERS.dashscope.defaultBaseUrl)
      assert.equal(s.body.keySource, 'env'); assert.equal(s.body.configured, true)
      // 换 provider 到 openai（带 model）→ 不带 Key 清掉旧绑定，且不借用 DASHSCOPE_API_KEY
      const s2 = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'gpt-4o-mini' })
      assert.equal(s2.body.ok, true)
      assert.equal(s2.body.keySource, 'none'); assert.equal(s2.body.keyConfigured, false); assert.equal(s2.body.configured, false)
      // 显式选择 dashscope + 模型 + Key → 绑定到 dashscope 默认地址
      const s3 = await env.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max', key: SECRET })
      assert.equal(s3.body.ok, true); assert.equal(s3.body.keySource, 'workbench'); assert.equal(s3.body.keyTail, '••••abcd')
      const raw = JSON.parse(readFileSync(join(secretsDir, 'distill.json'), 'utf8'))
      assert.equal(raw.provider, 'dashscope'); assert.equal(raw.model, 'qwen-max')
      assert.deepEqual(raw.keyBind, { provider: 'dashscope', baseUrl: PROVIDERS.dashscope.defaultBaseUrl })
      assert.equal(readFileSync(join(secretsDir, 'distill.json'), 'utf8').includes(SECRET), false, 'Key 不以明文落盘')
    } finally { env.dispose() }
  })
})

// ─────────────────────────────────────────────────────────────── N6
test('N6 显式选择 OpenAI 兼容 + 模型 + 自定义地址 + Key：保存成功、Key 绑定、env 不跨 provider', async () => {
  const dir = join(tmpRoot, 'n6'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'n6-secrets'); mkdirSync(secretsDir, { recursive: true })
  const mock = await startMock((rec, res) => {
    if (rec.headers.authorization === 'Bearer ' + SECRET) return okChat(rec, res)
    res.writeHead(401); res.end('no')
  })
  await withEnv({ OPENAI_API_KEY: 'sk-env-OAI-0001', DASHSCOPE_API_KEY: 'sk-env-DASH-0001' }, async () => {
    const env = await startEnv(dir, { secretsDir })
    try {
      // 未选 provider：两个 env 都不生效
      let g = await env.getJson('/api/wb/distill')
      assert.equal(g.body.provider, ''); assert.equal(g.body.configured, false); assert.equal(g.body.keySource, 'none')
      const s = await env.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock-model', baseUrl: mock.base, key: SECRET })
      assert.equal(s.body.ok, true); assert.equal(s.body.keySource, 'workbench'); assert.equal(s.body.configured, true)
      const raw = JSON.parse(readFileSync(join(secretsDir, 'distill.json'), 'utf8'))
      assert.equal(raw.provider, 'openai'); assert.equal(raw.model, 'mock-model')
      assert.deepEqual(raw.keyBind, { provider: 'openai', baseUrl: mock.base })
      // 同目标测试成功
      const t = await env.postJson('/api/wb/distill/test', {})
      assert.equal(t.body.ok, true)
      assert.equal(mock.calls.length, 1)
      // 换到 dashscope（带 model）→ 旧 Key 清掉，用 DASHSCOPE_API_KEY 而不是 OPENAI_API_KEY
      const s2 = await env.postJson('/api/wb/distill/save', { provider: 'dashscope', model: 'qwen-max' })
      assert.equal(s2.body.ok, true); assert.equal(s2.body.keyCleared, 'target_changed')
      assert.equal(s2.body.keySource, 'env')
      // 远端测试跨目标且不带 key → 不发请求（no_key）
      const before = mock.calls.length
      const t2 = await env.postJson('/api/wb/distill/test', { provider: 'openai', model: 'mock-model', baseUrl: 'https://other.example.com/v1' })
      assert.equal(t2.body.code, 'no_key'); assert.equal(mock.calls.length, before)
    } finally { env.dispose() }
  })
  await mock.close()
})

// ─────────────────────────────────────────────────────────────── N7
test('N7 旧显式 provider/model 配置原样读取（含 v1 明文 Key + keyBind 迁移路径）', async () => {
  const dir = join(tmpRoot, 'n7'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'distill.json'), JSON.stringify({
    version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '',
    key: { enc: 'plain', value: SECRET }, keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    keyUpdatedAt: 1, autoDistill: true, distillDaily: false, updatedAt: 1,
  }), 'utf8')
  const store = createDistillStore({ dir, platform: 'win32', safeStorage: TEST_SAFE_STORAGE })
  const rt = resolveDistillRuntime({ store, cfg: {}, env: {} })
  assert.equal(rt.provider, 'dashscope'); assert.equal(rt.model, 'qwen-plus-latest')
  assert.equal(rt.providerSelected, true); assert.equal(rt.modelSet, true)
  assert.equal(rt.key, SECRET); assert.equal(rt.keySource, 'workbench'); assert.equal(rt.keyConfigured, true)
  assert.equal(rt.incompleteReason, '')
  const pub = publicDistillState(rt, { cfg: {}, store })
  assert.equal(pub.configured, true); assert.equal(pub.provider, 'dashscope'); assert.equal(pub.model, 'qwen-plus-latest')
  assert.equal(pub.providerLabel, PROVIDERS.dashscope.label)
  assert.equal(JSON.stringify(pub).includes(SECRET), false)
  assert.equal(rt.keyPlain, true, '旧明文在有绑定、可加密平台仍可用并待迁移')
})

// ─────────────────────────────────────────────────────────────── N8
test('N8 旧记录缺 provider/model：保持中性不补默认；带 keyBind 的 Key 保留待显式选定后生效', () => {
  const dir = join(tmpRoot, 'n8'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'distill.json'), JSON.stringify({
    version: 2, provider: '', model: '', baseUrl: '',
    key: { enc: 'plain', value: SECRET }, keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    keyUpdatedAt: 1, autoDistill: true, distillDaily: null, updatedAt: 1,
  }), 'utf8')
  const store = createDistillStore({ dir, platform: 'win32', safeStorage: TEST_SAFE_STORAGE })
  const s = store.get().settings
  assert.equal(s.provider, '', '缺 provider 保持空，不补 dashscope')
  assert.equal(s.model, '', '缺 model 保持空，不补 qwen')
  assert.equal(s.keyDropped, false, '带 keyBind 的 Key 仍保留（等用户显式选定匹配目标）')
  const rt = resolveDistillRuntime({ store, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
  assert.equal(rt.providerSelected, false)
  assert.equal(rt.key, '', '未选 provider 时不使用工作台 Key / env')
  assert.equal(rt.keyConfigured, false)
  assert.equal(rt.incompleteReason.includes('未选择模型服务'), true)
  const pub = publicDistillState(rt, { cfg: {}, store })
  assert.equal(pub.configured, false); assert.equal(pub.providerLabel, '未选择模型服务')
  // 用户显式选定匹配的 dashscope + 模型后：Key 绑定匹配 → 生效
  store.save({ provider: 'dashscope', model: 'qwen-max' })
  const rt2 = resolveDistillRuntime({ store, cfg: {}, env: {} })
  assert.equal(rt2.provider, 'dashscope'); assert.equal(rt2.model, 'qwen-max')
  assert.equal(rt2.key, SECRET); assert.equal(rt2.keySource, 'workbench'); assert.equal(rt2.keyConfigured, true)
})

// ─────────────────────────────────────────────────────────────── N9
test('N9 环境变量 Key 存在但未选 provider：不自动变成某家 provider，configured=false', () => {
  const dir = join(tmpRoot, 'n9'); mkdirSync(dir, { recursive: true })
  const store = createDistillStore({ dir, platform: 'win32', safeStorage: TEST_SAFE_STORAGE })
  const rt = resolveDistillRuntime({ store, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001', OPENAI_API_KEY: 'sk-env-OAI-0001' } })
  assert.equal(rt.provider, ''); assert.equal(rt.providerSelected, false)
  assert.equal(rt.key, ''); assert.equal(rt.keySource, 'none')
  assert.equal(rt.keyConfigured, false); assert.equal(rt.configured, undefined)
  const pub = publicDistillState(rt, { cfg: {}, store })
  assert.equal(pub.configured, false); assert.equal(pub.provider, ''); assert.equal(pub.keySource, 'none')
  // 即使显式保存了 provider 但未填 model，env 也不让 configured 变 true（模型名缺失）
  const dir2 = join(tmpRoot, 'n9b'); mkdirSync(dir2, { recursive: true })
  writeFileSync(join(dir2, 'distill.json'), JSON.stringify({ version: 2, provider: 'dashscope', model: '', baseUrl: '', updatedAt: 1 }), 'utf8')
  const st2 = createDistillStore({ dir: dir2, platform: 'win32', safeStorage: TEST_SAFE_STORAGE })
  const rt2 = resolveDistillRuntime({ store: st2, cfg: {}, env: { DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
  assert.equal(rt2.providerSelected, true); assert.equal(rt2.modelSet, false)
  assert.equal(rt2.keyConfigured, false, '缺模型名时不认为已配置')
  assert.match(rt2.incompleteReason, /未填写模型名/)
})

// ─────────────────────────────────────────────────────────────── N10
test('N10 本地规则反思仍默认可用；无 provider 时手动归纳不可用且原因明确；organize 状态一致', async () => {
  const dir = join(tmpRoot, 'n10'); mkdirSync(dir, { recursive: true })
  const now = Date.now()
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: now, layer: 'L2', text: '端口 7227 网关入口检查记录', audit: 'ok' }) + '\n', 'utf8')
  const env = await startEnv(dir)
  try {
    const o = await env.getJson('/api/wb/organize')
    assert.equal(o.body.availability.localReflect.enabled, true, '本地规则反思仍默认可用')
    assert.equal(o.body.availability.manualDistill.enabled, false, '无 provider 时手动归纳不可用')
    assert.match(o.body.availability.manualDistill.reason, /未选择模型服务/)
    assert.equal(o.body.availability.autoDistill.enabled, false)
    assert.equal(o.body.availability.autoDistill.reason.includes('未选择模型服务') || o.body.availability.autoDistill.reason.includes('开关未开启'), true)
    assert.equal(o.body.availability.distillDaily.enabled, false)
    assert.equal(o.body.mode.distillKeyAvailable, false)
    assert.match(o.body.mode.distillText, /未选择模型服务/)
    assert.match(o.body.mode.distillText, /本地规则反思不受影响/)
    // 手动归纳直接拒绝（not_configured），不发请求
    const d = await env.postJson('/api/wb/organize/distill', { theme: '端口与入口' })
    assert.equal(d.body.ok, false); assert.equal(d.body.code, 'not_configured')
    // 本地反思真实可用
    const rf = await env.postJson('/api/wb/organize/reflect', { mode: 'auto' })
    assert.equal(rf.body.ok, true)
  } finally { env.dispose() }
})
