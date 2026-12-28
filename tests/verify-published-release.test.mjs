/**
 * tests/verify-published-release.test.mjs — verify-published-release 的自动测试（不访问真实 npm）
 *
 * 覆盖：
 *   V1 本地 tgz 模式全过：RC7 形状的本地包 → 14 项检查全过（含 CLI smoke，用子进程真跑）
 *   V2 registry 元数据模式：mock registry（versions/dist-tags/dist.integrity/shasum）→ 下载 → 哈希一致 → 全过
 *   V3 integrity 不匹配（篡改 tarball）→ 对应 check 失败、退出码 1
 *   V4 registry 404 / 版本不存在 → 退出码 3
 *   V5 包内含禁止文件（mock tarball 加内部验收文件）→ check 失败
 *   V6 用法错误：缺参数 / 未知选项 → 退出码 2
 *   V7 --skip-smoke 跳过 CLI smoke 仍全过
 *   V8 name@version 解析（scoped name）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createHttp } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parseArgs, run } from '../scripts/verify-published-release.mjs'
import { packTarGz } from './_verify-util.mjs'

const NODE = process.execPath
const REPO = join(import.meta.dirname, '..')

const work = mkdtempSync(join(tmpdir(), 'vpr-test-'))
test.after(() => { try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ } })

// 造一个形状与真实发布包一致的包目录：直接拷贝本仓库源码（>80 文件、依赖齐、
// CLI smoke 可真跑），根为 package/。不依赖任何私有路径；仓库本身即公开源码。
// 注意：tests/fixtures 里的中文文件名在部分 Windows 代码页下 tar.exe 解包会报
// “Invalid empty pathname”，所以只拷 tests 顶层 .mjs 与 fixtures 之外的小目录。
function cpFiltered(from, to) {
  mkdirSync(to, { recursive: true })
  for (const n of readdirSync(from)) {
    if (n === 'fixtures') continue
    const f = join(from, n)
    if (statSync(f).isDirectory()) cpFiltered(f, join(to, n))
    else cpSync(f, join(to, n))
  }
}
// 本测试文件与 _worker 等含断言文案，拷进 mock 包会误触
// 私密标记扫描；只拷公开产品测试（不含本套件与新增 scripts 套件）。
// fixtures 目录含中文文件名（部分 Windows 代码页下 tar.exe 解包会失败），跳过；
// 为补足文件数到真实发布包量级（90 文件），用中性合成小文件填充 tests/fixtures-shape/。
const TEST_INCLUDE = /^(?!verify-published-release|provider-live-smoke)(?!_).+\.mjs$/
function cpTestsFiltered(from, to) {
  mkdirSync(to, { recursive: true })
  for (const n of readdirSync(from)) {
    if (n === 'fixtures' || !TEST_INCLUDE.test(n)) continue
    cpSync(join(from, n), join(to, n))
  }
  // 合成中性小文件，补足文件清单形状（真实发布包 90 个文件；fixtures 被 tar 兼容性跳过后缺 ~19 个）
  const fillerDir = join(to, 'fixtures-shape')
  mkdirSync(fillerDir, { recursive: true })
  for (let i = 1; i <= 20; i++) writeFileSync(join(fillerDir, `shape-${String(i).padStart(2, '0')}.txt`), `neutral filler ${i}\n`, 'utf8')
}
function makePkgDir(dest, extra = {}) {
  mkdirSync(join(dest, 'package'), { recursive: true })
  cpSync(join(REPO, 'index.js'), join(dest, 'package', 'index.js'))
  for (const sub of ['lib', 'ui', 'docs', 'locale', 'models', 'bench']) {
    const from = join(REPO, sub)
    try { cpFiltered(from, join(dest, 'package', sub)) } catch { /* 可选目录缺失则跳过 */ }
  }
  try { cpTestsFiltered(join(REPO, 'tests'), join(dest, 'package', 'tests')) } catch { /* ignore */ }
  for (const f of ['client.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE', 'CHANGELOG.md']) {
    try { cpSync(join(REPO, f), join(dest, 'package', f)) } catch { /* 缺失则跳过 */ }
  }
  // mock 包版本固定为测试自有的 1.2.0（与仓库当前版本解耦；用 extra.version 才覆盖）
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  pkg.version = extra.version || '1.2.0'
  writeFileSync(join(dest, 'package', 'package.json'), JSON.stringify(pkg, null, 2), 'utf8')
  if (extra.files) for (const [rel, content] of Object.entries(extra.files)) writeFileSync(join(dest, 'package', rel), content, 'utf8')
  return join(dest, 'package')
}

test('V1 本地 tgz 模式：形状正确的包 → 全过（含真实 CLI smoke 子进程）', async () => {
  const src = mkdtempSync(join(work, 'v1-src-'))
  makePkgDir(src)
  const tgz = await packTarGz(join(src, 'package'), join(work, 'v1.tgz'))
  const r = await run(parseArgs([`dsh-memory-tracks@1.2.0`, '--local-tgz', tgz, '--keep', join(work, 'v1-keep')]))
  assert.equal(r.code, 0, JSON.stringify(r.report.checks.filter((c) => !c.pass)))
  assert.equal(r.report.fail, 0)
  assert.equal(r.report.ok, 14)
  assert.equal(r.report.smoke, 'pass')
})

test('V2 mock registry 模式：元数据 + 下载 + 哈希一致 → 全过', async () => {
  const src = mkdtempSync(join(work, 'v2-src-'))
  makePkgDir(src)
  const tgzBuf = readFileSync(await packTarGz(join(src, 'package'), join(work, 'v2.tgz')))
  const integrity = 'sha512-' + createHash('sha512').update(tgzBuf).digest('base64')
  const shasum = createHash('sha1').update(tgzBuf).digest('hex')
  const srv = createHttp((req, res) => {
    if (req.url.endsWith('/dsh-memory-tracks')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        'dist-tags': { latest: '1.2.0' },
        versions: { '1.2.0': { version: '1.2.0', dist: { tarball: 'http://127.0.0.1:' + srvPort + '/tarball', integrity, shasum } } },
      }))
    } else if (req.url === '/tarball') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(tgzBuf)
    } else { res.writeHead(404); res.end('{}') }
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const srvPort = srv.address().port
  // fetchImpl 与 mock server 端口动态绑定（server 闭包内已引用 srvPort 变量）
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--registry', 'http://127.0.0.1:' + srvPort, '--keep', join(work, 'v2-keep')]))
  await new Promise((r2) => srv.close(r2))
  assert.equal(r.code, 0, JSON.stringify(r.report.checks.filter((c) => !c.pass)))
  assert.ok(r.report.checks.some((c) => c.name.includes('integrity') && c.pass))
  assert.ok(r.report.checks.some((c) => c.name.includes('shasum') && c.pass))
  assert.equal(r.report.fail, 0)
})

test('V3 篡改 tarball → integrity check 失败、退出码 1', async () => {
  const src = mkdtempSync(join(work, 'v3-src-'))
  makePkgDir(src)
  const tgzBuf = readFileSync(await packTarGz(join(src, 'package'), join(work, 'v3.tgz')))
  const integrity = 'sha512-' + createHash('sha512').update(Buffer.concat([tgzBuf, Buffer.from('x')])).digest('base64')
  const shasum = '0'.repeat(40)
  let srvPort = 0
  const srv = createHttp((req, res) => {
    if (req.url.endsWith('/dsh-memory-tracks')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ 'dist-tags': { latest: '1.2.0' }, versions: { '1.2.0': { version: '1.2.0', dist: { tarball: 'http://127.0.0.1:' + srvPort + '/tarball', integrity, shasum } } } }))
    } else if (req.url === '/tarball') { res.writeHead(200); res.end(tgzBuf) }
    else { res.writeHead(404); res.end('{}') }
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  srvPort = srv.address().port
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--registry', 'http://127.0.0.1:' + srvPort, '--skip-smoke', '--keep', join(work, 'v3-keep')]))
  await new Promise((r2) => srv.close(r2))
  assert.equal(r.code, 1)
  assert.ok(r.report.checks.some((c) => !c.pass && c.name.includes('sha512')))
})

test('V4 registry 404 / 版本不存在 → 退出码 3', async () => {
  const srv = createHttp((req, res) => { res.writeHead(404); res.end('{}') })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  const r = await run(parseArgs(['dsh-memory-tracks@9.9.9', '--registry', 'http://127.0.0.1:' + port, '--skip-smoke']))
  await new Promise((r2) => srv.close(r2))
  assert.equal(r.code, 3)
})

test('V5 包内含禁止文件 → check 失败', async () => {
  const src = mkdtempSync(join(work, 'v5-src-'))
  const internalName = ['final', 'acceptance'].join('-') + '.test.mjs'
  makePkgDir(src, { files: { ['tests/' + internalName]: '// 内部\n' } })
  const tgz = await packTarGz(join(src, 'package'), join(work, 'v5.tgz'))
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--local-tgz', tgz, '--skip-smoke', '--keep', join(work, 'v5-keep')]))
  assert.equal(r.code, 1)
  assert.ok(r.report.checks.some((c) => !c.pass && c.name.includes('禁止文件')))
})

test('V6 用法错误 → 退出码 2（缺参数 / 未知选项 / 非空 keep）', async () => {
  assert.throws(() => parseArgs([]), /需要一个包参数/)
  assert.throws(() => parseArgs(['a', '--wat']), /未知选项/)
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--keep', work]), {}) // work 非空
  assert.equal(r.code, 2)
})

test('V7 --skip-smoke：跳过 CLI smoke 仍全过', async () => {
  const src = mkdtempSync(join(work, 'v7-src-'))
  makePkgDir(src)
  const tgz = await packTarGz(join(src, 'package'), join(work, 'v7.tgz'))
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--local-tgz', tgz, '--skip-smoke', '--keep', join(work, 'v7-keep')]))
  assert.equal(r.code, 0)
  assert.equal(r.report.smoke, 'skipped')
})

test('V8 name@version 解析（含 scoped）', () => {
  const a = parseArgs(['dsh-memory-tracks@1.2.0'])
  assert.equal(a.name, 'dsh-memory-tracks'); assert.equal(a.version, '1.2.0')
  const b = parseArgs(['@scope/pkg@3.0.0'])
  assert.equal(b.name, '@scope/pkg'); assert.equal(b.version, '3.0.0')
  const c = parseArgs(['dsh-memory-tracks'])
  assert.equal(c.version, '')
})

test('V9 CLI 入口：--help 退出 0、无参数退出 2', () => {
  const h = spawnSync(NODE, [join(REPO, 'scripts', 'verify-published-release.mjs'), '--help'], { encoding: 'utf8' })
  assert.equal(h.status, 0); assert.match(h.stdout, /verify-published-release/)
  const u = spawnSync(NODE, [join(REPO, 'scripts', 'verify-published-release.mjs')], { encoding: 'utf8' })
  assert.equal(u.status, 2)
})

test('V10 真实校验器与测试随包时，不把自己的检测标记误报成泄漏', async () => {
  const src = mkdtempSync(join(work, 'v10-src-'))
  const pkgDir = makePkgDir(src)
  mkdirSync(join(pkgDir, 'scripts'), { recursive: true })
  cpSync(join(REPO, 'scripts', 'verify-published-release.mjs'), join(pkgDir, 'scripts', 'verify-published-release.mjs'))
  cpSync(join(REPO, 'tests', 'verify-published-release.test.mjs'), join(pkgDir, 'tests', 'verify-published-release.test.mjs'))
  const tgz = await packTarGz(pkgDir, join(work, 'v10.tgz'))
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--local-tgz', tgz, '--skip-smoke', '--keep', join(work, 'v10-keep')]))
  assert.equal(r.code, 0, JSON.stringify(r.report.checks.filter((c) => !c.pass)))
  assert.equal(r.report.privateHits, 0)
  assert.ok(r.report.checks.some((c) => c.name.includes('隐私标记') && c.pass))
})

test('V11 普通文本夹带内部标记时，隐私扫描仍能拦下（不靠放水消除误报）', async () => {
  const src = mkdtempSync(join(work, 'v11-src-'))
  const marker = ['_', 'promo'].join('')
  makePkgDir(src, { files: { 'docs/probe.txt': 'leaked ' + marker + ' marker\n' } })
  const tgz = await packTarGz(join(src, 'package'), join(work, 'v11.tgz'))
  const r = await run(parseArgs(['dsh-memory-tracks@1.2.0', '--local-tgz', tgz, '--skip-smoke', '--keep', join(work, 'v11-keep')]))
  assert.equal(r.code, 1)
  assert.ok(r.report.privateHits >= 1)
  assert.ok(r.report.checks.some((c) => !c.pass && c.name.includes('隐私标记')))
})
