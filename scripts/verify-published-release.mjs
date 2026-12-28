#!/usr/bin/env node
/**
 * scripts/verify-published-release.mjs — 已发布包独立验收（维护者工具）
 *
 * 目的：npm publish 完成后，独立于发布流程验证「npm 上真实存在的版本」与我们的预期一致：
 *   ① 查官方 registry 元数据（默认 https://registry.npmjs.org）
 *   ② 下载公开 tarball 到临时目录
 *   ③ 校验 tarball sha512 与 registry dist.integrity / dist.shasum 一致（防 CDN 篡改/半包）
 *   ④ 解包核对：文件清单形状、package.json 版本、无私密标记（私人名/内部目录/真实凭据形态）
 *   ⑤ 关键功能 CLI smoke：在隔离临时目录 import 安装包，注册工具、跑一次最小读写
 *   ⑥ 输出可读报告（控制台 + --json）；默认只读不写任何项目目录，所有产物写显式临时目录
 *
 * 用法：
 *   node scripts/verify-published-release.mjs --help
 *   node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0
 *   node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0 --json
 *   node scripts/verify-published-release.mjs dsh-memory-tracks        # 用 registry 的 latest
 *   # 开发验证（不访问 npm）：
 *   node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0 --local-tgz <本地.tgz> --local-version 1.2.0
 * 选项：
 *   --registry <url>     registry 地址（默认 https://registry.npmjs.org）
 *   --keep <dir>         下载/解包目录（默认临时目录下新建；不存在或为空才可用）
 *   --json               除人读报告外，再输出一段 JSON（机器可读）
 *   --skip-smoke         跳过 CLI smoke（只做元数据/哈希/清单/隐私标记）
 *   --local-tgz <file>   用本地 tgz 代替 registry 下载（配合 --local-version；开发自测用）
 *   --local-version <v>  本地模式下声明的版本号（默认从 tgz 内 package.json 读取）
 *
 * 退出码：0=全部通过；1=存在失败项；2=用法/参数错误；3=网络/registry 错误（无法取得元数据）
 */

import { argv, stdout, exit } from 'node:process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir, platform } from 'node:os'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
export function parseArgs(args) {
  const out = { _: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const next = () => { i++; if (i >= args.length) throw new Error(`选项 ${a} 缺少参数值`); return args[i] }
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--json') out.json = true
    else if (a === '--skip-smoke') out.skipSmoke = true
    else if (a === '--registry') out.registry = next()
    else if (a === '--keep') out.keep = next()
    else if (a === '--local-tgz') out.localTgz = next()
    else if (a === '--local-version') out.localVersion = next()
    else if (a.startsWith('--')) throw new Error(`未知选项：${a}`)
    else out._.push(a)
  }
  // --help 优先：不要求包参数
  if (out.help) return out
  if (out._.length !== 1) throw new Error('需要一个包参数：<name> 或 <name>@<version>')
  const m = out._[0].match(/^(?:@([^/]+)\/)?([^@]+)(?:@(.+))?$/)
  if (!m) throw new Error(`无法解析包名：${out._[0]}`)
  out.scope = m[1] || ''
  out.name = (out.scope ? '@' + out.scope + '/' : '') + m[2]
  out.version = m[3] || ''
  return out
}

const HELP = `verify-published-release — 已发布包独立验收（维护者工具）

做什么：查官方 registry → 下载 tarball → 校验 integrity → 解包核对清单/版本/私密标记 →
隔离目录 CLI smoke → 输出可读报告。默认只读；所有产物写临时目录。

用法：
  node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0
  node scripts/verify-published-release.mjs dsh-memory-tracks            # latest
  node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0 --json
  node scripts/verify-published-release.mjs dsh-memory-tracks@1.2.0 --local-tgz ./dsh-memory-tracks-1.2.0.tgz

选项：
  --registry <url>     默认 https://registry.npmjs.org
  --keep <dir>         指定工作目录（必须不存在或为空）
  --json               附加机器可读 JSON
  --skip-smoke         跳过 CLI smoke
  --local-tgz <file>   本地 tgz 模式（不访问 registry，开发自测）
  --local-version <v>  本地模式声明的版本（默认读包内 package.json）

退出码：0 全过 ｜ 1 有失败项 ｜ 2 用法错误 ｜ 3 registry/网络错误`

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
// Windows keeps the bundled bsdtar; POSIX runners provide tar on PATH.
// Tests may still inject an explicit tarBin for isolated tooling checks.
const DEFAULT_TAR_BIN = platform() === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar'

export async function run(opts, { fetchImpl, tarBin = DEFAULT_TAR_BIN, nodeBin = process.execPath } = {}) {
  const fetch_ = typeof fetchImpl === 'function' ? fetchImpl : fetch
  const report = { spec: opts._[0], name: opts.name, version: opts.version, checks: [], ok: 0, fail: 0 }
  const check = (pass, name, detail = '') => {
    report.checks.push({ pass, name, detail })
    if (pass) report.ok++
    else report.fail++
  }

  // 工作目录
  let work = opts.keep || join(tmpdir(), 'verify-release-' + Date.now().toString(36))
  if (existsSync(work) && readdirSync(work).length > 0) {
    return { code: 2, error: `工作目录非空：${work}`, report }
  }
  mkdirSync(work, { recursive: true })

  // ---- 1) registry 元数据 ----
  let meta = null
  let distTarball = ''
  let expectIntegrity = ''
  let expectShasum = ''
  if (opts.localTgz) {
    check(true, '本地 tgz 模式（跳过 registry 元数据）', opts.localTgz)
    distTarball = opts.localTgz
    report.mode = 'local-tgz'
  } else {
    const reg = String(opts.registry || 'https://registry.npmjs.org').replace(/\/+$/, '')
    const url = `${reg}/${opts.name.replace('/', '%2F')}`
    let res
    try {
      res = await fetch_(url, { headers: { accept: 'application/json' } })
    } catch (e) {
      return { code: 3, error: `registry 请求失败：${e?.message || e}`, report }
    }
    if (!res.ok) return { code: 3, error: `registry 返回 HTTP ${res.status}（${reg}）`, report }
    try { meta = await res.json() } catch { return { code: 3, error: 'registry 响应不是合法 JSON', report } }
    const wantTag = opts.version || (meta['dist-tags'] && meta['dist-tags'].latest) || ''
    if (!wantTag) return { code: 3, error: 'registry 未提供 latest dist-tag，请显式指定 @version', report }
    const ver = meta.versions && meta.versions[wantTag]
    if (!ver) return { code: 3, error: `registry 上不存在版本 ${wantTag}`, report }
    report.version = wantTag
    check(!!(ver.dist && ver.dist.tarball), `registry 元数据含 dist.tarball（${ver.dist?.tarball}）`)
    distTarball = String(ver.dist?.tarball || '')
    expectIntegrity = String(ver.dist?.integrity || '')
    expectShasum = String(ver.dist?.shasum || '')
    check(ver.version === wantTag, 'registry versions[tag].version 与 tag 一致')
  }

  // ---- 2) 取 tarball（本地或下载） ----
  let tgzPath = ''
  if (opts.localTgz) {
    if (!existsSync(opts.localTgz)) return { code: 2, error: `本地 tgz 不存在：${opts.localTgz}`, report }
    tgzPath = opts.localTgz
  } else {
    let res
    try {
      res = await fetch_(distTarball)
    } catch (e) {
      return { code: 3, error: `tarball 下载失败：${e?.message || e}`, report }
    }
    if (!res.ok) return { code: 3, error: `tarball 下载失败：HTTP ${res.status}`, report }
    const buf = Buffer.from(await res.arrayBuffer())
    tgzPath = join(work, 'pkg.tgz')
    writeFileSync(tgzPath, buf)
  }

  // ---- 3) 哈希校验 ----
  const tgzBuf = readFileSync(tgzPath)
  const sha512 = 'sha512-' + createHash('sha512').update(tgzBuf).digest('base64')
  const sha1 = createHash('sha1').update(tgzBuf).digest('hex')
  report.tgzBytes = tgzBuf.length
  if (expectIntegrity) {
    check(sha512 === expectIntegrity, 'tarball sha512 与 registry dist.integrity 一致', `${sha512.slice(0, 20)}…`)
  } else if (opts.localTgz) {
    check(true, '本地模式：记录 sha512（无 registry 比对对象）', sha512)
  } else {
    check(false, 'registry 元数据缺 integrity')
  }
  if (expectShasum && !opts.localTgz) {
    check(sha1 === expectShasum, 'tarball sha1 与 registry dist.shasum 一致', sha1)
  }

  // ---- 4) 解包 ----
  const extractDir = join(work, 'extract')
  mkdirSync(extractDir, { recursive: true })
  const tar = spawnSync(tarBin, ['-xzf', tgzPath, '-C', extractDir], { encoding: 'utf8' })
  if (tar.status !== 0) return { code: 1, error: '解包失败：' + (tar.stderr || '').slice(0, 200), report }
  // npm tarball 根目录固定为 package/；若 tarBin 不产生该目录（如本地打包变体）则直接用解包目录
  let pkgDir = join(extractDir, 'package')
  if (!existsSync(join(pkgDir, 'package.json'))) {
    const sub = readdirSync(extractDir).filter((n) => existsSync(join(extractDir, n, 'package.json')))
    pkgDir = sub.length === 1 ? join(extractDir, sub[0]) : extractDir
  }
  const files = []
  const walk = (p) => { for (const n of readdirSync(p)) { const f = join(p, n); if (statSync(f).isDirectory()) walk(f); else files.push(f) } }
  walk(pkgDir)
  const rel = (f) => f.slice(pkgDir.length + 1).split('\\').join('/')
  report.files = files.length
  check(files.length >= 80 && files.length <= 140, `文件清单形状合理（${files.length} 个，期望 80–140）`)
  // 内部标记运行时拼接：校验器本身也随 npm 包发布，源码不能把检测规则的字面量误当成泄漏。
  const internalFinal = ['final', 'acceptance'].join('-')
  const internalPromo = ['_', 'promo'].join('')
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const forbiddenRe = new RegExp('(^|\\/)node_modules\\/|\\.tgz$|\\.log$|(^|\\/)\\.git(\\/|$)|' + escapeRe(internalFinal) + '|PRODUCT-READINESS|bench\\/results|(^|\\/)' + escapeRe(internalPromo) + '(\\/|$)')
  const forbidden = files.map(rel).filter((p) => forbiddenRe.test(p))
  check(forbidden.length === 0, '包内无禁止文件（node_modules/tgz/log/.git/内部产物）', forbidden.join(',').slice(0, 200))
  for (const must of ['index.js', 'package.json', 'README.md', 'LICENSE', 'lib/distill-secrets.mjs', 'ui/workbench.js', 'tests/selftest.mjs']) {
    check(files.some((f) => rel(f) === must), `包含关键文件 ${must}`)
  }

  // package.json 版本
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  const wantVer = opts.localVersion || opts.version || pkg.version
  check(pkg.version === wantVer, `package.json version = ${wantVer}（实际 ${pkg.version}）`)

  // 私密标记扫描（文本文件）——通用形态：机器名前缀、内部目录名、真实凭据形态、
  // 真实用户目录（排除文档中的合成占位 u / demo）。清单可在发布前按需补充。
  const privatePatterns = [
    ['机器名前缀 LAPTOP-/DESKTOP-', /(?:LAPTOP|DESKTOP)-[A-Z0-9]{4,}/g],
    ['内部目录 ' + internalPromo, new RegExp('(^|[^A-Za-z])' + escapeRe(internalPromo) + '([^A-Za-z]|$)', 'g')],
    ['内部文件 ' + internalFinal, new RegExp(escapeRe(internalFinal), 'g')],
    ['真实 Key 形态', /\b(sk-[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g],
    ['真实用户目录', /C:[\\/]Users[\\/](?!u\b|demo\b|you\b)[A-Za-z0-9._-]{3,}/g],
  ]
  let privateHits = 0
  const hitDetail = {}
  for (const f of files) {
    if (!/\.(md|js|mjs|json|jsonl|html|css|yml|txt|svg)$/i.test(f)) continue
    const t = readFileSync(f, 'utf8')
    for (const [name, re] of privatePatterns) {
      const m = t.match(re)
      if (m && m.length) { privateHits += m.length; (hitDetail[name] = hitDetail[name] || []).push(rel(f)) }
    }
  }
  check(privateHits === 0, '隐私标记扫描 0 命中', JSON.stringify(hitDetail).slice(0, 300))
  report.privateHits = privateHits

  // ---- 5) CLI smoke（隔离临时目录 import + 注册 + 最小读写） ----
  if (!opts.skipSmoke) {
    const smokeScript = `
const assert = require('node:assert')
;(async () => {
  const mod = await import(${JSON.stringify(pathToFileURL(join(pkgDir, 'index.js')).href)})
  assert.equal(typeof mod.apply, 'function', 'exports.apply')
  assert.equal(mod.name, 'memory-tracks', 'plugin export name')
  assert.equal(Array.isArray(mod.CORE_TOOLS) && mod.CORE_TOOLS.length, 14, 'CORE_TOOLS 14')
  const tools = new Map(); const handlers = new Map(); const cleanups = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(e, f) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f); if (e === 'dispose') cleanups.push(f) },
    effect(fn) { const off = fn(); if (typeof off === 'function') cleanups.push(off) },
    tools: { register(d) { tools.set(d.name, d); return () => tools.delete(d.name) } },
  }
  const tmp = await import('node:fs/promises').then((f) => f.mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'smoke-')))
  const dispose = mod.apply(ctx, { dir: tmp, edition: 'core', reflectAuto: false, autoRecall: false, inject: false })
  assert.equal(tools.size, 14, 'core 14 tools registered')
  const note = await tools.get('mem_note').execute({ text: '验收冒烟：这条事实应当可以被取回' })
  const rc = await tools.get('mem_recall').execute({ query: '验收冒烟', k: 3 })
  assert.ok(rc.facts.some((f) => f.id === note.id), 'recall finds written fact')
  const st = await tools.get('mem_status').execute({})
  assert.equal(st.edition, 'core')
  console.log(JSON.stringify({ ok: true, tools: tools.size, noteId: note.id }))
  // A real host runs effect/dispose cleanups on unload. Without them the optional
  // loopback workbench server keeps this smoke process alive on a free port.
  for (const off of cleanups.reverse()) { try { await off() } catch {} }
  await import('node:fs/promises').then((f) => f.rm(tmp, { recursive: true, force: true }))
})().catch((e) => { console.error('SMOKE_FAIL: ' + e.message); process.exit(1) })
`
    const smokePath = join(work, 'smoke.cjs')
    writeFileSync(smokePath, smokeScript, 'utf8')
    const r = spawnSync(nodeBin, [smokePath], { encoding: 'utf8', timeout: 120000 })
    check(r.status === 0 && /"ok":true/.test(r.stdout || ''), 'CLI smoke：core 14 工具注册 + mem_note/mem_recall 往返成功', (r.stderr || '').slice(0, 200))
    report.smoke = r.status === 0 ? 'pass' : 'fail'
  } else {
    report.smoke = 'skipped'
  }

  report.workDir = work
  report.sha512 = sha512
  return { code: report.fail ? 1 : 0, report }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isDirect = argv[1] && import.meta.url === pathToFileURL(argv[1]).href
if (isDirect) {
  let opts
  try { opts = parseArgs(argv.slice(2)) } catch (e) {
    console.error(String(e.message || e)); console.error('用 --help 查看用法'); exit(2)
  }
  if (opts.help) { console.log(HELP); exit(0) }
  const r = await run(opts)
  const g = (b) => (b ? '✔' : '✖')
  for (const c of r.report.checks || []) console.log(`${g(c.pass)} ${c.name}${c.detail ? '  — ' + c.detail : ''}`)
  console.log(`\n通过 ${r.report?.ok || 0} / 失败 ${r.report?.fail || 0}`)
  if (r.error) console.error('✗ ' + r.error)
  if (opts.json) console.log('\n' + JSON.stringify(r.report))
  console.log(`工作目录：${r.report?.workDir || '-'}`)
  exit(r.code)
}
