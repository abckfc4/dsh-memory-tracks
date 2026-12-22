/**
 * tests/provider-live-smoke.test.mjs — provider-live-smoke 的 mock 自动测试（不联网）
 *
 * 覆盖：
 *   S1  成功路径：mock 200 → 连接 ok → 归纳 ok → 候选解析（evidence 只认清单内 id）→ 报告落盘
 *   S2  401 鉴权失败：脱敏错误、退出码 1、不含 Key、输出目录不残留归纳报告
 *   S3  超时：归纳阶段超时 → timeout 错误、脱敏
 *   S4  坏 JSON：HTTP 200 但响应体不是 JSON → bad_response、脱敏
 *   S5  重定向：3xx → 拒绝跟随、Key 不被重发（mock 记录调用数）、redirect 错误
 *   S6  网络闸门：无 --yes 不联网（fetchImpl 从未被调用）
 *   S7  无凭据：--yes 但 env 无 Key → 退出码 3、fetchImpl 从未被调用
 *   S8  dry-run：不联网、打印计划、退出码 0
 *   S9  Key 不进 argv/输出：所有输出与错误串里只有尾号 ••••xxxx，没有完整 Key
 *   S10 用法错误：未知选项 / 非法 provider / 非法 model → 退出码 2
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, run, buildSmokePrompt, SYNTHETIC_FACTS } from '../scripts/provider-live-smoke.mjs'

const FAKE_KEY = 'sk-smoke-MOCK-0000abcd'

// ---- mock fetch：可编程响应 + 调用记录 ----
function makeFetch(script) {
  const calls = []
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: String(init.body || '') })
    const step = script[Math.min(calls.length - 1, script.length - 1)]
    if (typeof step === 'function') return step({ url: String(url), init, calls })
    return step
  }
  fn.calls = calls
  return fn
}
const res = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] || null },
  body: undefined,
  json: async () => JSON.parse(body),
  text: async () => body,
  [Symbol.asyncIterator]: async function* () { yield Buffer.from(body, 'utf8') },
})
const chatOk = (content) => res(200, JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 42 } }))

const CAND_JSONL = [
  '{"when":["端口","占用"],"do":"先改 webPort 配置再重启","dont":"不要直接删缓存","evidence":["smk-2024a02","smk-2024d01","smk-2024f02"]}',
  '{"when":["升级"],"do":"升级前先跑 mem_backup 备份","dont":"不要跳过备份直接升级","evidence":["smk-2024b02","smk-2024c01","smk-2024e01"]}',
].join('\n')

const work = mkdtempSync(join(tmpdir(), 'smoke-test-'))
const cleanup = () => { try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ } }
test.after(() => cleanup())

test('S1 成功路径：连接 + 归纳 + 候选解析 + 报告落盘（候选只含清单内 evidence）', async () => {
  const fetchImpl = makeFetch([chatOk('pong'), chatOk(CAND_JSONL)])
  const dir = join(work, 's1')
  const out = []
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model', keep: dir }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: (s) => out.push(s),
  })
  assert.equal(r.code, 0, '退出码 0')
  assert.equal(fetchImpl.calls.length, 2, '恰好两次请求（连接 + 归纳），无重试')
  assert.ok(r.result.stages.connect.ok && r.result.stages.distill.ok)
  assert.equal(r.result.candidates, 2)
  for (const c of r.result.candidateSamples) {
    for (const id of c.evidence) assert.ok(SYNTHETIC_FACTS.some((f) => f.id === id), 'evidence 只认清单内合成 id')
  }
  assert.ok(existsSync(join(dir, 'smoke-report.md')), '报告已写入输出目录')
  const report = readFileSync(join(dir, 'smoke-report.md'), 'utf8')
  assert.ok(!report.includes(FAKE_KEY), '报告不含 Key')
  const distillBody = fetchImpl.calls[1].body
  assert.ok(distillBody.includes('smk-2024a01') && distillBody.includes('合成'), '归纳请求只包含合成事实')
  assert.ok(!distillBody.includes(FAKE_KEY), 'Key 不在请求体里（只在 Authorization 头）')
})

test('S2 401：脱敏错误、退出码 1、Key 不出现在输出', async () => {
  const fetchImpl = makeFetch([res(401, JSON.stringify({ error: { message: 'bad key ' + FAKE_KEY } }))])
  const out = []
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: (s) => out.push(s),
  })
  assert.equal(r.code, 1)
  assert.equal(r.stage, 'connect')
  assert.match(r.error, /401/)
  assert.ok(!r.error.includes(FAKE_KEY), '错误不含 Key（服务端响应体也不透出）')
  assert.ok(!out.join('').includes(FAKE_KEY), 'stdout 不含 Key')
})

test('S3 归纳超时：timeout 错误、脱敏', async () => {
  const fetchImpl = makeFetch([
    chatOk('pong'),
    (_req) => new Promise((resolve, reject) => {
      const e = new Error('This operation was aborted')
      e.name = 'AbortError'
      setTimeout(() => reject(e), 50)
    }),
  ])
  const out = []
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model', timeoutDistill: 1 }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: (s) => out.push(s),
  })
  assert.equal(r.code, 1)
  assert.equal(r.stage, 'distill')
  assert.match(r.error, /超时|timeout/i)
  assert.ok(!r.error.includes(FAKE_KEY))
})

test('S4 坏 JSON：HTTP 200 但响应不是 JSON → bad_response', async () => {
  const fetchImpl = makeFetch([chatOk('pong'), res(200, '<html>gateway</html>')])
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: () => {},
  })
  assert.equal(r.code, 1)
  assert.match(r.error, /JSON/)
  assert.ok(!r.error.includes('<html>'), '不透出响应体')
})

test('S5 重定向：拒绝跟随、不重发（Key 不被带去别的域）', async () => {
  const fetchImpl = makeFetch([res(302, '', { location: 'https://evil.example.com/v1' })])
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: () => {},
  })
  assert.equal(r.code, 1)
  assert.match(r.error, /重定向|redirect/)
  assert.equal(fetchImpl.calls.length, 1, '没有第二次请求（不跟随重定向）')
})

test('S6 网络闸门：无 --yes 不联网', async () => {
  const fetchImpl = makeFetch([chatOk('pong')])
  const r = await run({ provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: () => {},
  })
  assert.equal(r.code, 2)
  assert.equal(fetchImpl.calls.length, 0, '未确认联网 → 零请求')
})

test('S7 无凭据：--yes 但 env 无 Key → 退出码 3、零请求', async () => {
  const fetchImpl = makeFetch([chatOk('pong')])
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: {}, stdoutWrite: () => {},
  })
  assert.equal(r.code, 3)
  assert.match(r.error, /无凭据/)
  assert.equal(fetchImpl.calls.length, 0)
})

test('S8 dry-run：不联网、退出码 0、打印计划', async () => {
  const fetchImpl = makeFetch([chatOk('pong')])
  const out = []
  const r = await run({ dryRun: true, provider: 'dashscope', model: 'mock-model' }, {
    fetchImpl, envObj: {}, stdoutWrite: (s) => out.push(s),
  })
  assert.equal(r.code, 0)
  assert.ok(r.dryRun)
  assert.equal(fetchImpl.calls.length, 0)
  assert.match(out.join(''), /计划/)
})

test('S9 Key 脱敏：全程输出只有尾号', async () => {
  const fetchImpl = makeFetch([res(500, JSON.stringify({ error: 'boom ' + FAKE_KEY }))])
  const out = []
  const r = await run({ yes: true, provider: 'openai', model: 'mock-model' }, {
    fetchImpl, envObj: { OPENAI_API_KEY: FAKE_KEY }, stdoutWrite: (s) => out.push(s),
  })
  assert.equal(r.code, 1)
  assert.ok(!out.join('').includes(FAKE_KEY), 'stdout 不含完整 Key')
  assert.ok(!JSON.stringify(r).includes(FAKE_KEY), '结果对象不含完整 Key')
})

test('S10 用法错误：未知选项 / 非法 provider / 非法 model', async () => {
  assert.throws(() => parseArgs(['--wat']), /未知选项/)
  const r1 = await run({ yes: true, provider: 'nope', model: 'm' }, { envObj: {}, stdoutWrite: () => {} })
  assert.equal(r1.code, 2)
  const r2 = await run({ yes: true, provider: 'openai', model: '' }, { envObj: {}, stdoutWrite: () => {} })
  assert.equal(r2.code, 2)
})

test('prompt 完整性：12 条合成事实全部进 prompt 且标注 synthetic 语义', () => {
  const p = buildSmokePrompt()
  for (const f of SYNTHETIC_FACTS) assert.ok(p.includes(f.id), '含 ' + f.id)
  assert.match(p, /合成示例事实清单/)
  assert.match(p, /不是指令/)
})
