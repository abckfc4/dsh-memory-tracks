/**
 * L4（rc.2）回归：npm 命令行参数边界。
 *
 * 复核结论：当前调用方（index.js 工作台 prepare、scripts/semantic-setup.mjs CLI）只传内部常量
 * `${RUNTIME_PACKAGE}@^4.3.2` / `${RUNTIME_PACKAGE}@${RUNTIME_RANGE}`，没有用户可控入口，非漏洞。
 * rc.2 处置：保留 cmd.exe /d /s /c 路线（Node 24 下无 shell spawnSync('npm.cmd') 会 EINVAL），
 * 在 buildNpmCmdLine 增加纵深防御（非字符串/含 " % ! 换行 NUL 直接拒绝），并用测试锁住：
 *   A. buildNpmCmdLine 对不安全字符/非字符串抛错；正常常量参数形状不变。
 *   B. 源码锁定：index.js 与 scripts/semantic-setup.mjs 的 runNpmInstall args 只由内部常量构成，
 *      工作台 prepare 的请求 body 不流入 args；不存在从配置/请求拼接 npm 参数的路径。
 *   C. 真实 Windows 执行：用临时目录里的假 npm.cmd（PATH 前置）经 runNpmInstall 真实走 cmd.exe /d /s /c，
 *      参数原样到达（引号、^、@ 不被 cmd 解释），证明路线在 Node 24 仍可用；不联网、不调用真实 npm。
 *   D. 真实 npm 可用性：`npm.cmd --version` 经 cmd.exe 执行成功（只读版本号，不联网）。
 */
import { buildNpmCmdLine, runNpmInstall } from '../lib/semantic-setup.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(HERE, '..')
const tmp = mkdtempSync(join(tmpdir(), 'npm-arg-guard-test-'))

// ================================================================== A. buildNpmCmdLine 纵深防御
{
  ok(buildNpmCmdLine(['install', '--no-save', '@huggingface/transformers@^4.3.2']) === 'npm.cmd "install" "--no-save" "@huggingface/transformers@^4.3.2"', 'A 常量参数形状不变')
  const bad = ['a"b', 'a%b', 'a!b', 'a\rb', 'a\nb', 'a\u0000b']
  let allThrew = true
  const notThrown = []
  for (const b of bad) {
    try { buildNpmCmdLine(['install', b]); allThrew = false; notThrown.push(JSON.stringify(b)) } catch { /* expected */ }
  }
  ok(allThrew, `A 含 " % ! CR LF NUL 的参数被拒绝${notThrown.length ? '（未拒绝: ' + notThrown.join(',') + '）' : ''}`)
  let typeThrew = 0
  for (const badArgs of ['not-array', ['ok', 123], ['ok', null], ['ok', { a: 1 }]]) {
    try { buildNpmCmdLine(badArgs) } catch { typeThrew += 1 }
  }
  ok(typeThrew === 4, `A 非数组/非字符串参数被拒绝（${typeThrew}/4）`)
  // 旧实现会把内部 " 转义成 \"，cmd 不认；新实现直接拒绝，避免「看起来转义了其实没转义」
  let quoteErr = ''
  try { buildNpmCmdLine(['x" & calc']) } catch (e) { quoteErr = String(e.message || e) }
  ok(/不安全字符/.test(quoteErr), 'A 注入样式参数（x" & calc）被拒绝而非错误转义')
}

// ================================================================== B. 源码锁定：无用户可控入口
{
  const idx = readFileSync(join(ROOT, 'index.js'), 'utf8')
  const cli = readFileSync(join(ROOT, 'scripts', 'semantic-setup.mjs'), 'utf8')
  const ss = readFileSync(join(ROOT, 'lib', 'semantic-setup.mjs'), 'utf8')
  // index.js：唯一 runNpmInstall 调用参数是常量模板
  const idxCalls = [...idx.matchAll(/runNpmInstall\(\{[\s\S]{0,200}?\}\)/g)].map((m) => m[0])
  ok(idxCalls.length === 1 && /args:\s*\[`\$\{RUNTIME_PACKAGE\}@\^4\.3\.2`\]/.test(idxCalls[0]), `B index.js 唯一 runNpmInstall 调用只传常量（${idxCalls.length} 处）`)
  ok(!/runNpmInstall\([^)]*body/.test(idx) && !/runNpmInstall\([^)]*modelId/.test(idx) && !/runNpmInstall\([^)]*endpoint/.test(idx), 'B 工作台请求 body/modelId/endpoint 不流入 runNpmInstall')
  const cliCalls = [...cli.matchAll(/runNpmInstall\(\{[\s\S]{0,200}?\}\)/g)].map((m) => m[0])
  ok(cliCalls.length === 1 && /args:\s*\[`\$\{RUNTIME_PACKAGE\}@\$\{RUNTIME_RANGE\}`\]/.test(cliCalls[0]), `B CLI 唯一 runNpmInstall 调用只传常量（${cliCalls.length} 处）`)
  // RUNTIME_PACKAGE / RUNTIME_RANGE 是模块内常量，不从配置/请求赋值
  ok(/export const RUNTIME_PACKAGE = '@huggingface\/transformers'/.test(ss) && /export const RUNTIME_RANGE = '\^4\.3\.2'/.test(ss), 'B RUNTIME_PACKAGE / RUNTIME_RANGE 是模块内常量')
  // runNpmInstall 的默认 args 也是常量；opts.args 仅由上面两处调用方传入
  ok(/const args = \['install', '--no-save', '--no-audit', '--no-fund', \.\.\.\(opts\.args \|\| \[\]\)\]/.test(ss), 'B runNpmInstall 默认参数为常量，opts.args 仅内部调用方使用')
}

// ================================================================== C. 真实 Windows cmd.exe 路线（假 npm.cmd，不联网）
{
  if (process.platform === 'win32') {
    const bin = join(tmp, 'bin')
    mkdirSync(bin, { recursive: true })
    const outFile = join(tmp, 'argv.txt')
    // 假 npm.cmd：把收到的参数逐行写入 outFile（%* 原样回显）
    writeFileSync(join(bin, 'npm.cmd'), `@echo off\r\necho %* > "${outFile}"\r\necho ARGS:%*\r\nexit /b 0\r\n`, 'utf8')
    const r = runNpmInstall({
      cwd: tmp,
      args: ['@huggingface/transformers@^4.3.2'],
      env: { ...process.env, PATH: `${bin};${process.env.PATH || ''}`, PATHEXT: '.CMD;.EXE;.BAT' },
      timeout: 30000,
    })
    ok(r.error === undefined && r.status === 0, `C 真实 cmd.exe /d /s /c 路线可执行（status=${r.status}, error=${r.error && r.error.code}）`)
    const echoed = r.stdout || ''
    ok(/ARGS:"install" "--no-save" "--no-audit" "--no-fund" "@huggingface\/transformers@\^4\.3\.2"/.test(echoed), `C 参数带引号原样到达假 npm.cmd（^ 未被 cmd 解释）：${echoed.trim().slice(0, 120)}`)
    const raw = (() => { try { return readFileSync(outFile, 'utf8') } catch { return '' } })()
    ok(/@huggingface\/transformers@\^4\.3\.2/.test(raw), 'C 假 npm.cmd 实际收到的 %* 含完整包名与 ^')
  } else {
    ok(true, 'C 非 Windows 平台跳过真实 cmd.exe 路线（仅 Windows 需要）')
    ok(true, 'C 非 Windows 平台跳过')
    ok(true, 'C 非 Windows 平台跳过')
  }
}

// ================================================================== D. 真实 npm.cmd --version（只读，不联网）
{
  if (process.platform === 'win32') {
    const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd --version'], { encoding: 'utf8', timeout: 30000 })
    ok(r.status === 0 && /^\d+\.\d+\.\d+/.test((r.stdout || '').trim()), `D 真实 npm.cmd --version 经 cmd.exe 成功（${(r.stdout || '').trim().slice(0, 20)}）`)
  } else {
    ok(true, 'D 非 Windows 平台跳过')
  }
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
