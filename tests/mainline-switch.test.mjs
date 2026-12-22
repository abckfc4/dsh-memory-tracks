/**
 * 记忆主线配置切换器测试（临时目录，不碰真实 profile 配置）。
 * 覆盖：
 *   1. planSwitch：recall 模式只改 meow.enabled=false 与 memory-tracks.autoRecall=true；
 *      recall+card 模式再加 inject=true；已在期望状态时 changes 为空（幂等）
 *   2. 不破坏其它条目/注释/行尾风格（CRLF 保持）；缺条目/缺 config 明确报错
 *   3. apply：先备份再写，manifest sha256 正确；备份字节 = 改前；verify 通过
 *   4. rollback：sha256 一致时还原字节；之后被改过则拒绝；--force 强制
 *   5. CLI：plan/apply/verify/rollback 退出码与输出；--json 可解析
 */
import {
  planSwitch, verifySwitch, runSwitch, rollbackSwitch, MODES,
} from '../lib/mainline-switch.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const here = dirname(fileURLToPath(import.meta.url))
const CLI = join(here, '..', 'lib', 'mainline-switch.mjs')
const tmpRoot = mkdtempSync(join(tmpdir(), 'mainline-switch-test-'))

const SAMPLE = `# profile patch
- id: meow-memory
  name: 'meow-memory'
  config:
    promptLang: 'zh'
    dream:
      enabled: false # 保留检索、写入和手动 dream
- id: other-plugin
  name: other
  config:
    foo: bar
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    edition: full
    webPort: 18800
    inject: false
    autoRecall: false
    autoRecallSemantic: false
    reflectAuto: false
  disabled: false
`

const CRLF_SAMPLE = SAMPLE.replace(/\n/g, '\r\n')

try {
  // 1. plan 纯函数
  ok(MODES.join(',') === 'recall,recall+card', 'MODES 为 recall / recall+card')
  const p1 = planSwitch(SAMPLE, 'recall')
  ok(p1.ok === true && p1.changes.length === 2, 'recall 模式两处改动')
  ok(p1.changes.some((c) => c.key === 'meow-memory.enabled' && c.action === 'insert' && c.after === '    enabled: false'), 'meow-memory 补 enabled: false（缩进 4 空格）')
  ok(p1.changes.some((c) => c.key === 'memory-tracks.autoRecall' && c.action === 'replace' && c.after === '    autoRecall: true'), 'memory-tracks.autoRecall false → true')
  const out1 = p1.text
  ok(/^    autoRecall: true$/m.test(out1) && /^    enabled: false$/m.test(out1), '输出文本里两处值正确')
  ok(out1.includes("    dream:\n      enabled: false # 保留检索、写入和手动 dream"), 'meow 原有 dream 子块与注释原样保留')
  ok(out1.includes('    inject: false') && out1.includes('    reflectAuto: false') && out1.includes('    webPort: 18800'), 'recall 模式不动 inject/reflectAuto/webPort')
  ok(out1.includes('    foo: bar') && out1.includes('- id: other-plugin'), '其它插件条目原样保留')
  ok(out1.split('\n').length === SAMPLE.split('\n').length + 1, '只新增 1 行（meow enabled）')

  const p2 = planSwitch(SAMPLE, 'recall+card')
  ok(p2.ok === true && p2.changes.length === 3 && p2.changes.some((c) => c.key === 'memory-tracks.inject' && c.after === '    inject: true'), 'recall+card 模式把 inject 也开成 true')
  ok(/^    inject: true$/m.test(p2.text) && /^    autoRecall: true$/m.test(p2.text) && /^    enabled: false$/m.test(p2.text), 'recall+card 输出三处值正确')

  const p3 = planSwitch(p1.text, 'recall')
  ok(p3.ok === true && p3.changes.length === 0, '已切换后再 plan：幂等，改动 0 处')
  ok(p3.text === p1.text, '幂等 plan 文本不变')

  const crlf = planSwitch(CRLF_SAMPLE, 'recall')
  ok(crlf.ok === true && crlf.text.includes('\r\n') && !/[^\r]\n/.test(crlf.text), 'CRLF 输入保持 CRLF 行尾')
  ok(crlf.text.split('\r\n').length === CRLF_SAMPLE.split('\r\n').length + 1, 'CRLF 下同样只新增 1 行')

  // 已有 enabled: true 的 meow：替换而不是再插一行
  const withEnabled = SAMPLE.replace("    promptLang: 'zh'", "    enabled: true\n    promptLang: 'zh'")
  const p4 = planSwitch(withEnabled, 'recall')
  ok(p4.ok && p4.changes.some((c) => c.key === 'meow-memory.enabled' && c.action === 'replace' && c.after === '    enabled: false'), '已有 enabled: true 时替换为 false，不重复插入')
  ok(p4.text.split(String.fromCharCode(10)).filter((l) => l.trim().startsWith('enabled: false')).length === 2, 'enabled: false 出现在 meow 顶层与 dream 子块各一次（未多插）')

  const noMt = planSwitch(SAMPLE.replace('- id: memory-tracks', '- id: memory-other'), 'recall')
  ok(noMt.ok === false && /memory-tracks/.test(noMt.error), '缺 memory-tracks 条目明确报错')
  const noMm = planSwitch(SAMPLE.replace('- id: meow-memory', '- id: meow-other'), 'recall')
  ok(noMm.ok === false && /meow-memory/.test(noMm.error), '缺 meow-memory 条目明确报错')
  const badMode = planSwitch(SAMPLE, 'nope')
  ok(badMode.ok === false && /未知模式/.test(badMode.error), '未知模式报错')

  const v0 = verifySwitch(SAMPLE, 'recall')
  ok(v0.ok === false && v0.changes.length === 2, 'verify 未切换时为 false 并列出待改')
  const v1 = verifySwitch(p1.text, 'recall')
  ok(v1.ok === true && v1.changes.length === 0, 'verify 切换后为 true')

  // 2. apply / rollback
  const dir = join(tmpRoot, 'profile')
  mkdirSync(dir, { recursive: true })
  const cfg = join(dir, 'cordis.patch.yml')
  writeFileSync(cfg, SAMPLE, 'utf8')
  const dry = runSwitch({ configPath: cfg, mode: 'recall', apply: false })
  ok(dry.ok && dry.dryRun === true && readFileSync(cfg, 'utf8') === SAMPLE, 'dry-run 不改文件')
  ok(!existsSync(join(dir, '..', '.memory-tracks-backups')), 'dry-run 不建备份目录')
  const ap = runSwitch({ configPath: cfg, mode: 'recall', apply: true, backupDir: join(tmpRoot, 'bk1') })
  ok(ap.ok && ap.backup && existsSync(ap.backup.file) && existsSync(ap.backup.manifest), 'apply 建备份与 manifest')
  ok(readFileSync(ap.backup.file, 'utf8') === SAMPLE, '备份内容 = 改前原文')
  const afterText = readFileSync(cfg, 'utf8')
  ok(afterText === p1.text, 'apply 后文件 = plan 文本')
  ok(verifySwitch(afterText, 'recall').ok === true, 'apply 后 verify 通过')
  const m = JSON.parse(readFileSync(ap.backup.manifest, 'utf8'))
  ok(m.kind === 'mainline-switch' && m.beforeSha256.length === 64 && m.afterSha256.length === 64 && m.changes.length === 2, 'manifest 字段正确')
  const apAgain = runSwitch({ configPath: cfg, mode: 'recall', apply: true, backupDir: join(tmpRoot, 'bk2') })
  ok(apAgain.ok && apAgain.alreadyInDesiredState === true && apAgain.backup === null && !existsSync(join(tmpRoot, 'bk2')), '再次 apply 幂等：不写文件不建备份')

  // 之后又被改过 → rollback 拒绝；--force 可强制
  writeFileSync(cfg, afterText + '\n# 手工加的一行\n', 'utf8')
  let err = ''
  try { rollbackSwitch(ap.backup.manifest) } catch (e) { err = String(e.message || e) }
  ok(/不一致/.test(err), '切换后文件又被改过时 rollback 拒绝')
  const rbF = rollbackSwitch(ap.backup.manifest, { force: true })
  ok(rbF.restored === true && readFileSync(cfg, 'utf8') === SAMPLE, '--force 强制还原为改前字节')

  // 正常回滚
  const ap2 = runSwitch({ configPath: cfg, mode: 'recall+card', apply: true, backupDir: join(tmpRoot, 'bk3') })
  ok(ap2.ok && verifySwitch(readFileSync(cfg, 'utf8'), 'recall+card').ok === true, 'recall+card apply 后 verify 通过')
  const rb = rollbackSwitch(ap2.backup.manifest)
  ok(rb.restored === true && readFileSync(cfg, 'utf8') === SAMPLE, 'rollback 正常还原为改前字节')

  // 3. CLI
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30000 })
  const c1 = run(['plan', '--config', cfg])
  ok(c1.status === 0 && /dry-run（recall）/.test(c1.stdout) && /autoRecall: false\s+→\s+autoRecall: true/.test(c1.stdout), 'CLI plan 输出改动')
  ok(readFileSync(cfg, 'utf8') === SAMPLE, 'CLI plan 不改文件')
  const c2 = run(['plan', `--config=${cfg}`, '--mode=recall+card', '--json'])
  ok(c2.status === 0 && (() => { try { const j = JSON.parse(c2.stdout); return j.mode === 'recall+card' && j.changes.length === 3 } catch { return false } })(), 'CLI --key=value 与 --json 可解析')
  const c3 = run(['apply', '--config', cfg, '--backup-dir', join(tmpRoot, 'bk4')])
  ok(c3.status === 0 && /模式：apply/.test(c3.stdout) && /回滚：node lib\/mainline-switch.mjs rollback/.test(c3.stdout), 'CLI apply 输出回滚命令')
  const c4 = run(['verify', '--config', cfg])
  ok(c4.status === 0 && /已处于期望状态/.test(c4.stdout), 'CLI verify 通过（退出码 0）')
  const mp = (c3.stdout.match(/清单：(.*)/) || [])[1] || ''
  const c5 = run(['rollback', mp.trim()])
  ok(c5.status === 0 && /已回滚/.test(c5.stdout) && readFileSync(cfg, 'utf8') === SAMPLE, 'CLI rollback 还原')
  const c6 = run(['verify', '--config', cfg])
  ok(c6.status === 1 && /尚未切换/.test(c6.stdout), 'CLI verify 未切换退出码 1')
  const c7 = run(['plan'])
  ok(c7.status === 1 && /用法/.test(c7.stderr), 'CLI 缺 --config 退出码 1')
  const c8 = run(['bogus'])
  ok(c8.status === 1 && /未知子命令/.test(c8.stderr), 'CLI 未知子命令退出码 1')
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\nmainline-switch: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
