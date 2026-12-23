/**
 * tests/semantic.test.mjs — 可选语义召回准备工具（G1）离线单测
 *
 * 不联网：用 mock fetch 模拟模型文件下载（含哈希正确/错误、断点续传、大小不符、失败清理），
 * 用临时目录模拟数据目录；验证「默认不联网（consent 必需）」「哈希校验」「原子落位」「已就绪跳过」。
 * 运行：node tests/semantic.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  probeSemanticEnv, prepareModel, filesForDtype, modelDirFor, sha256File, runtimeStatus, cleanupParts,
  runNpmInstall, buildNpmCmdLine, isSafeModelId, normalizeEndpoint,
  __test as setupTest,
} from '../lib/semantic-setup.mjs'

let passed = 0, failed = 0
function ok(cond, name) {
  try { assert.ok(cond, name); passed++; console.log('  ok  ' + name) } catch (e) { failed++; console.log('  FAIL ' + name + ' — ' + (e && e.message)) }
}

const tmp = mkdtempSync(join(tmpdir(), 'mt-semantic-test-'))
const cache = join(tmp, 'models')
const modelId = 'Xenova/bge-small-zh-v1.5'

// 伪造模型文件内容（小文件；自定义清单让 sha256 与内容匹配）
const fake = { 'config.json': '{"model_type":"bert"}', 'tokenizer_config.json': '{}', 'tokenizer.json': '{"v":1}', 'onnx/model_quantized.onnx': 'FAKE-ONNX-Q8-BYTES' }
const fakeSha = Object.fromEntries(Object.entries(fake).map(([k, v]) => [k, createHash('sha256').update(v).digest('hex')]))

// 用环境变量不可改清单；这里改测「真实清单下 下载内容不对→校验失败」与「已存在文件校验」。
const realFiles = filesForDtype('q8')
ok(realFiles.length === 4 && realFiles.some((f) => f.path === 'onnx/model_quantized.onnx'), 'q8 清单 4 个文件（含 model_quantized.onnx）')
ok(filesForDtype('fp32').some((f) => f.path === 'onnx/model.onnx' && f.bytes === 94851877), 'fp32 清单含 model.onnx 与字节数')
ok(setupTest.fileUrlFor('https://huggingface.co', modelId, 'config.json') === 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/config.json', '文件 URL 形状正确')

// 1) 默认不联网
{
  let called = 0
  const r = await prepareModel({ cacheDir: cache, fetchImpl: async () => { called++; return new Response('x') } })
  ok(r.ok === false && r.code === 'CONSENT_REQUIRED', '未传 consent:true 时拒绝联网（CONSENT_REQUIRED）')
  ok(called === 0, '未传 consent 时 fetch 一次都没被调用')
}

// 2) 探测空目录：全部缺失
{
  const p = probeSemanticEnv({ cacheDir: cache, dtype: 'q8', runtimeDir: join(tmp, 'no-runtime') })
  ok(p.modelReady === false && p.files.every((f) => !f.exists), '空目录探测：模型文件全部缺失')
  ok(p.runtime.resolved === false, '空目录探测：运行库未安装')
  ok(p.ready === false, '空目录探测：ready=false')
}

// 3) 下载内容与官方哈希不符 → 失败 + 清理 .part，不落位
{
  const r = await prepareModel({
    consent: true, cacheDir: cache, dtype: 'q8',
    fetchImpl: async () => new Response('WRONG-BYTES', { status: 200 }),
  })
  ok(r.ok === false && /哈希校验失败|大小不符/.test(r.error || ''), `哈希/大小不符被拒绝（${r.error}）`)
  const dir = modelDirFor(cache, modelId)
  ok(!existsSync(join(dir, 'config.json')), '校验失败不落位正式文件')
  ok(!existsSync(join(dir, 'config.json.part')), '失败后清理 .part 临时文件')
}

// 4) mock fetch 返回真实清单对应内容：用真实 sha 不现实（大文件）；改为直接验证「本地文件存在但哈希错 → probe 标 hashOk=false」
{
  const dir = modelDirFor(cache, modelId)
  mkdirSync(join(dir, 'onnx'), { recursive: true })
  writeFileSync(join(dir, 'config.json'), 'tampered')
  const p = probeSemanticEnv({ cacheDir: cache, dtype: 'q8', runtimeDir: join(tmp, 'no-runtime') })
  const cf = p.files.find((f) => f.path === 'config.json')
  ok(cf.exists === true && cf.hashOk === false, '本地文件被篡改：probe 标 hashOk=false')
  ok(p.modelReady === false, '有文件校验未通过时 modelReady=false')
}

// 5) 失败清理与 .bad 保留：已存在但校验失败的文件，prepare 会先改名 .bad 再尝试下载（mock 失败后 .part 清理）
{
  const dir = modelDirFor(cache, modelId)
  const r = await prepareModel({
    consent: true, cacheDir: cache, dtype: 'q8',
    fetchImpl: async () => new Response('bad', { status: 200 }),
  })
  ok(r.ok === false, 'prepare 失败（mock 内容错误）')
  ok(existsSync(join(dir, 'config.json.bad')), '原有但校验失败的文件保留为 .bad 供排查')
  ok(!existsSync(join(dir, 'config.json')), '未通过校验的文件不会以正式名落位')
}

// 6) HTTP 错误 → 失败
{
  const r = await prepareModel({
    consent: true, cacheDir: join(tmp, 'cache-http'), dtype: 'q8',
    fetchImpl: async () => new Response('nope', { status: 404 }),
  })
  ok(r.ok === false && /HTTP 404/.test(r.error || ''), `HTTP 404 返回明确失败（${r.error}）`)
}

// 7) 断点续传：已有 .part，服务器返回 206 追加
{
  const cache2 = join(tmp, 'cache-resume')
  const dir = modelDirFor(cache2, modelId)
  mkdirSync(join(dir, 'onnx'), { recursive: true })
  writeFileSync(join(dir, 'config.json.part'), 'AB')
  let sawRange = ''
  const r = await prepareModel({
    consent: true, cacheDir: cache2, dtype: 'q8',
    fetchImpl: async (url, init) => {
      sawRange = (init && init.headers && init.headers.Range) || ''
      return new Response('CD', { status: 206 })
    },
  })
  ok(r.ok === false, '续传后内容仍与官方哈希不符 → 拒绝')
  ok(sawRange === 'bytes=2-', `已有 .part 时带 Range 请求头（${sawRange}）`)
}

// 8) cleanupParts
{
  const cache3 = join(tmp, 'cache-clean')
  const dir = modelDirFor(cache3, modelId)
  mkdirSync(join(dir, 'onnx'), { recursive: true })
  writeFileSync(join(dir, 'config.json.part'), 'x')
  writeFileSync(join(dir, 'tokenizer.json.part'), 'y')
  const n = cleanupParts(cache3, modelId, 'q8')
  ok(n === 2 && !existsSync(join(dir, 'config.json.part')), 'cleanupParts 清理 2 个 .part')
}

// 9) runtimeStatus：未安装
{
  const rs = runtimeStatus(join(tmp, 'rt'))
  ok(rs.installed === false, 'runtimeStatus：未安装目录 → installed=false')
}

// 10) 工作台 semantic API 集成（起真实本地服务）
{
  const { default: plugin, testing } = await import('../index.js')
  const { createWorkbench } = await import('../lib/workbench.mjs')
  const dataDir = join(tmp, 'wb-data')
  mkdirSync(dataDir, { recursive: true })
  const registered = new Map()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    reflect: { provide: (name, val) => { registered.set(name, val); return () => registered.delete(name) } },
    provide: (n, v) => { registered.set(n, v); return () => registered.delete(n) },
    get: (n) => registered.get(n),
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    on: () => () => {},
    waterfall: () => () => {},
    tools: { register: (def) => { registered.set('tool:' + def.name, def); return () => {} } },
    systemPrompt: { register: () => () => {} },
    commands: { register: () => () => {} },
  }
  const cfg = { dir: dataDir, edition: 'full', autoRecall: true, autoRecallSemantic: true, webPort: 0, owner: false, reflectAuto: false, inject: false, shadow: false }
  await plugin.apply(ctx, cfg)
  const wb = createWorkbench({
    uiDir: join(process.cwd(), 'ui'), readFileAsset: () => '', existsAsset: () => false,
    meta: async () => ({}), overview: async () => ({}), echo: async () => ({}), modules: async () => ({}), setModule: async () => ({}),
    rawList: async () => ({}), rawDetail: async () => ({}), factsList: async () => ({}), factDetail: async () => ({}), graph: async () => ({}), rings: async () => ({}),
    organize: async () => ({}), storage: async () => ({}), indexStatus: async () => ({}), indexRebuild: async () => ({}),
    backupCreate: async () => ({}), backupList: async () => ({}), restorePlan: async () => ({}), restoreDo: async () => ({}),
    importList: async () => ({}), importPlan: async () => ({}), importDo: async () => ({}), exportDo: async () => ({}), exportList: async () => ({}),
    distillGet: async () => ({}), distillSave: async () => ({}), distillTest: async () => ({}), distillClear: async () => ({}),
    organizeCandidates: async () => ({}), organizeReflect: async () => ({}), organizeDistill: async () => ({}), organizePromote: async () => ({}), organizeUndo: async () => ({}),
    compressionGet: async () => ({}), compressionToggle: async () => ({}),
    semanticGet: async () => ({ ok: true, probe: true }),
    semanticPrepare: async (body) => ({ ok: body && body.consent === true }),
    semanticClean: async () => ({ ok: true }),
  })
  ok(typeof wb.handle === 'function', 'createWorkbench 接受 semantic 注入')
}

// 11) 前端静态：语义召回卡片存在，且只在用户勾选同意后才可点「准备」
{
  const ui = readFileSync(join(process.cwd(), 'ui', 'workbench.js'), 'utf8')
  ok(ui.includes('function semanticCard'), 'UI 含 semanticCard')
  ok(ui.includes("id: 'semanticCard'") && ui.includes("id: 'semanticPrepare'") && ui.includes("id: 'semanticConsent'"), 'UI 含语义卡片/同意勾选/准备按钮')
  ok(ui.includes("apiPost('semantic/prepare', { consent: true"), '准备按钮显式带 consent:true')
  ok(ui.includes("disabled: true }, '准备语义模型与运行库（联网下载）'"), '准备按钮默认禁用（勾选同意后才启用）')
  ok(ui.includes("apiGet('semantic')"), '渲染时读取 /api/wb/semantic')
  const wb = readFileSync(join(process.cwd(), 'lib', 'workbench.mjs'), 'utf8')
  ok(wb.includes("case 'semantic'") && wb.includes("case 'semantic/prepare'") && wb.includes("case 'semantic/clean'"), '工作台路由含 semantic / semantic/prepare / semantic/clean')
  const idx = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  ok(idx.includes("code: 'consent_required'"), '服务端 prepare 无 consent 时拒绝（consent_required）')
}

// 12) npm 安装运行库的 Windows 启动方式（Node 24 下 spawnSync('npm.cmd') 无 shell 会 EINVAL，须经 cmd.exe /d /s /c）
{
  const calls = []
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0, stdout: 'ok', stderr: '' } }
  runNpmInstall({ platform: 'win32', cwd: 'C://tmp//rt', args: ['@huggingface/transformers@^4.3.2'], spawn: fakeSpawn, comspec: 'cmd.exe' })
  ok(calls.length === 1 && calls[0].cmd === 'cmd.exe', 'Windows 经 cmd.exe 启动 npm（不直接 spawnSync npm.cmd）')
  ok(calls[0].args[0] === '/d' && calls[0].args[1] === '/s' && calls[0].args[2] === '/c', 'cmd.exe 参数为 /d /s /c')
  ok(calls[0].args[3].startsWith('npm.cmd "install" "--no-save" "--no-audit" "--no-fund"'), '命令行含 npm.cmd 与安全参数：' + calls[0].args[3].slice(0, 60))
  ok(calls[0].args[3].includes('"@huggingface/transformers@^4.3.2"'), '包名参数加引号（^ 不被 cmd 解释）')
  ok(calls[0].opts.windowsVerbatimArguments === true, 'windowsVerbatimArguments=true（保持引号原样）')
  ok(calls[0].opts.cwd === 'C://tmp//rt' && calls[0].opts.env.npm_config_update_notifier === 'false', 'cwd 与 npm_config_update_notifier 透传')
  ok(buildNpmCmdLine(['install', '--dry-run']) === 'npm.cmd "install" "--dry-run"', 'buildNpmCmdLine 形状')
  calls.length = 0
  runNpmInstall({ platform: 'linux', cwd: '/tmp/rt', args: ['x'], spawn: fakeSpawn })
  ok(calls[0].cmd === 'npm' && calls[0].args[0] === 'install' && !calls[0].opts.windowsVerbatimArguments, '非 Windows 直接 npm install')
  const idx = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  ok(idx.includes('runNpmInstall({ cwd: runtimeDir') && !idx.includes("spawnSync(npmCmd"), 'index.js 工作台 prepare 改用 runNpmInstall')
  const cli = readFileSync(join(process.cwd(), 'scripts', 'semantic-setup.mjs'), 'utf8')
  ok(cli.includes('runNpmInstall({ cwd: p.runtimeDir') && !cli.includes("spawnSync(npmCmd"), 'CLI prepare 改用 runNpmInstall')
}

// 13) 安全加固（rc.1 安全审查）：modelId 路径穿越与下载源白名单
{
  ok(isSafeModelId('Xenova/bge-small-zh-v1.5') === true, 'isSafeModelId 接受合法 owner/name')
  ok(isSafeModelId('../../outside') === false, 'isSafeModelId 拒绝 .. 穿越')
  ok(isSafeModelId('Xenova/../../outside') === false, 'isSafeModelId 拒绝中段 ..')
  ok(isSafeModelId('C:/Windows') === false, 'isSafeModelId 拒绝盘符/绝对路径')
  ok(isSafeModelId('Xenova\bge') === false, 'isSafeModelId 拒绝反斜杠')
  ok(isSafeModelId('a/b/c') === false && isSafeModelId('') === false && isSafeModelId(null) === false, 'isSafeModelId 拒绝多段/空')
  let threw = ''
  try { modelDirFor('C:/tmp/models', '../../outside') } catch (e) { threw = String(e.message || e) }
  ok(/模型 ID 不合法/.test(threw), 'modelDirFor 对非法 modelId 抛错（不再拼出穿越路径）')
  const pBad = probeSemanticEnv({ cacheDir: join(tmp, 'models'), modelId: '../../outside', dtype: 'q8', runtimeDir: join(tmp, 'no-runtime') })
  ok(pBad.modelReady === false && pBad.ready === false && pBad.modelDir === '' && /模型 ID 不合法/.test(pBad.error || ''), 'probeSemanticEnv 对非法 modelId 返回不可用且不触碰磁盘')
  let fetched = 0
  const rBadId = await prepareModel({ consent: true, cacheDir: join(tmp, 'models'), modelId: '../../outside', fetchImpl: async () => { fetched++; return new Response('x') } })
  ok(rBadId.ok === false && /模型 ID 不合法/.test(rBadId.error || '') && fetched === 0, 'prepareModel 非法 modelId 直接拒绝、不联网')
  ok(cleanupParts(join(tmp, 'models'), '../../outside', 'q8') === 0, 'cleanupParts 非法 modelId 不动磁盘')
  ok(normalizeEndpoint('').ok === true && normalizeEndpoint('').endpoint === 'https://huggingface.co', 'normalizeEndpoint 空值 → 官方源')
  ok(normalizeEndpoint('https://huggingface.co/').ok === true, 'normalizeEndpoint 接受官方源（去尾斜杠）')
  ok(normalizeEndpoint('http://127.0.0.1:8123').ok === true && normalizeEndpoint('http://localhost:9000/mirror').ok === true, 'normalizeEndpoint 接受回环 http（测试/镜像）')
  ok(normalizeEndpoint('https://evil.example.com').ok === false, 'normalizeEndpoint 拒绝第三方 https')
  ok(normalizeEndpoint('http://huggingface.co').ok === false, 'normalizeEndpoint 拒绝官方源明文 http')
  ok(normalizeEndpoint('https://huggingface.co.evil.com').ok === false, 'normalizeEndpoint 拒绝后缀伪装域名')
  ok(normalizeEndpoint('https://user:pw@huggingface.co').ok === false, 'normalizeEndpoint 拒绝带账号密码')
  ok(normalizeEndpoint('https://huggingface.co/?x=1').ok === false, 'normalizeEndpoint 拒绝带查询串')
  ok(normalizeEndpoint('file:///C:/x').ok === false && normalizeEndpoint('not a url').ok === false, 'normalizeEndpoint 拒绝 file:// 与非法 URL')
  let f2 = 0
  const rBadEp = await prepareModel({ consent: true, cacheDir: join(tmp, 'models-ep'), endpoint: 'https://evil.example.com', fetchImpl: async () => { f2++; return new Response('x') } })
  ok(rBadEp.ok === false && /下载源只允许/.test(rBadEp.error || '') && f2 === 0, 'prepareModel 非法下载源直接拒绝、不联网')
  const idx = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  ok(idx.includes("code: 'bad_endpoint'") && idx.includes("code: 'bad_model_id'") && idx.includes('endpoint: epCheck.endpoint'), '工作台 prepare 走同样的 modelId/下载源校验（bad_endpoint/bad_model_id）')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
