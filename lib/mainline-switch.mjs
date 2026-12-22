/**
 * mainline-switch.mjs — 记忆主线配置切换（memory-tracks 主入口 / meow 停自动注入）的
 * 可回滚、可复验文本补丁器。只改 profile 的 cordis.patch.yml 文本；默认 dry-run。
 *
 * 做的事（--mode recall，默认）：
 *   - memory-tracks 段 config 下 `autoRecall: false` → `autoRecall: true`（自动回忆成主入口）
 *   - meow-memory 段 config 下补 `enabled: false`（注入/反思/工具全停；数据文件原样保留）
 * 可选（--mode recall+card）：
 *   - 再把 memory-tracks 段 `inject: false` → `inject: true`（注入卡一起开）
 *
 * 不碰：其它插件行、缩进层级、注释、行尾风格；不删 meow 数据；不重启 DSH。
 * 回滚：apply 前整份备份 + manifest（改前/改后 sha256）；rollback 仅在当前文件 sha256 等于
 * 改后 sha256 时还原（之后又被人改过则拒绝，--force 才强制）。
 *
 * CLI：
 *   node lib/mainline-switch.mjs plan   --config <cordis.patch.yml> [--mode recall|recall+card] [--json]
 *   node lib/mainline-switch.mjs apply  --config <cordis.patch.yml> [--mode recall|recall+card] [--backup-dir <dir>] [--json]
 *   node lib/mainline-switch.mjs verify --config <cordis.patch.yml> [--mode recall|recall+card] [--json]
 *   node lib/mainline-switch.mjs rollback <manifest.json> [--force]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

export const MODES = ['recall', 'recall+card']

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

/** 找 `- id: <id>` 顶层条目的行范围 [start, end)（下一个同级 `- ` 或文件尾）。 */
function entryRange(lines, id) {
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`^-\\s+id:\\s*['"]?${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*(?:#.*)?$`).test(lines[i])) { start = i; break }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^-\s/.test(lines[i])) { end = i; break }
  }
  return [start, end]
}

/** 在条目范围内找 `  config:` 行，返回其下第一个子键的缩进（默认 4 空格）。 */
function configInfo(lines, range) {
  for (let i = range[0]; i < range[1]; i++) {
    const m = /^(\s+)config:\s*(?:#.*)?$/.exec(lines[i])
    if (!m) continue
    const base = m[1].length
    let end = range[1]
    for (let j = i + 1; j < range[1]; j++) {
      const l = lines[j]
      if (!l.trim() || /^\s*#/.test(l)) continue
      const ind = l.length - l.trimStart().length
      if (ind <= base) { end = j; break }
    }
    // 子键缩进：第一个非空非注释行的缩进
    let childIndent = base + 2
    for (let j = i + 1; j < end; j++) {
      const l = lines[j]
      if (!l.trim() || /^\s*#/.test(l)) continue
      childIndent = l.length - l.trimStart().length
      break
    }
    return { line: i, base, end, childIndent }
  }
  return null
}

/** 在 config 范围内找顶层（childIndent）键 key 的行号。 */
function findKey(lines, cfg, key) {
  const re = new RegExp(`^\\s{${cfg.childIndent}}${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`)
  for (let i = cfg.line + 1; i < cfg.end; i++) if (re.test(lines[i])) return i
  return -1
}

function setKey(lines, cfg, key, valueLiteral) {
  const idx = findKey(lines, cfg, key)
  const pad = ' '.repeat(cfg.childIndent)
  if (idx >= 0) {
    const old = lines[idx]
    const comment = /\s+#.*$/.exec(old)
    lines[idx] = `${pad}${key}: ${valueLiteral}${comment ? comment[0] : ''}`
    return { action: 'replace', before: old, after: lines[idx] }
  }
  const newLine = `${pad}${key}: ${valueLiteral}`
  lines.splice(cfg.end, 0, newLine)
  cfg.end += 1
  return { action: 'insert', before: null, after: newLine }
}

function getKeyValue(lines, cfg, key) {
  const idx = findKey(lines, cfg, key)
  if (idx < 0) return null
  const m = new RegExp(`^\\s{${cfg.childIndent}}${key}:\\s*([^#\\s]+)`).exec(lines[idx])
  return m ? m[1] : null
}

/**
 * 计算切换计划（纯函数，不改文件）。
 * @returns {{ok:boolean, error?:string, mode:string, changes:Array, desired:object}}
 */
export function planSwitch(text, mode = 'recall') {
  if (!MODES.includes(mode)) return { ok: false, error: `未知模式：${mode}（可选 ${MODES.join(' / ')}）`, mode, changes: [], desired: {} }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const mt = entryRange(lines, 'memory-tracks')
  if (!mt) return { ok: false, error: '找不到 `- id: memory-tracks` 条目', mode, changes: [], desired: {} }
  const mm = entryRange(lines, 'meow-memory')
  if (!mm) return { ok: false, error: '找不到 `- id: meow-memory` 条目', mode, changes: [], desired: {} }
  const mtCfg = configInfo(lines, mt)
  if (!mtCfg) return { ok: false, error: 'memory-tracks 条目里没有 config: 段', mode, changes: [], desired: {} }
  const mmCfg = configInfo(lines, mm)
  if (!mmCfg) return { ok: false, error: 'meow-memory 条目里没有 config: 段', mode, changes: [], desired: {} }

  const changes = []
  const desired = {
    'memory-tracks.autoRecall': true,
    'memory-tracks.inject': mode === 'recall+card' ? true : getKeyValue(lines, mtCfg, 'inject') === 'true',
    'meow-memory.enabled': false,
  }
  // 顺序：先改前面的条目，避免行号漂移（meow 在 memory-tracks 之前时先改 meow）
  const order = mm[0] < mt[0] ? [['meow', mm, mmCfg], ['mt', mt, mtCfg]] : [['mt', mt, mtCfg], ['meow', mm, mmCfg]]
  for (const [tag, _range, cfg] of order) {
    if (tag === 'meow') {
      const cur = getKeyValue(lines, cfg, 'enabled')
      if (cur !== 'false') changes.push({ key: 'meow-memory.enabled', ...setKey(lines, cfg, 'enabled', 'false') })
    } else {
      const curR = getKeyValue(lines, cfg, 'autoRecall')
      if (curR !== 'true') changes.push({ key: 'memory-tracks.autoRecall', ...setKey(lines, cfg, 'autoRecall', 'true') })
      if (mode === 'recall+card') {
        const curI = getKeyValue(lines, cfg, 'inject')
        if (curI !== 'true') changes.push({ key: 'memory-tracks.inject', ...setKey(lines, cfg, 'inject', 'true') })
      }
    }
  }
  return { ok: true, mode, changes, desired, text: lines.join(eol) }
}

/** 校验目标文本是否已处于期望状态。 */
export function verifySwitch(text, mode = 'recall') {
  const p = planSwitch(text, mode)
  if (!p.ok) return { ok: false, error: p.error, changes: [] }
  return { ok: p.changes.length === 0, changes: p.changes, mode }
}

const stampOf = () => {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

/** 执行切换（默认 dry-run）。apply 前备份整份配置 + manifest。 */
export function runSwitch({ configPath, mode = 'recall', apply = false, backupDir = '' }) {
  const file = resolve(String(configPath || ''))
  if (!file || !existsSync(file)) return { ok: false, error: `配置文件不存在：${file}` }
  const beforeText = readFileSync(file, 'utf8')
  const plan = planSwitch(beforeText, mode)
  if (!plan.ok) return { ok: false, error: plan.error, mode }
  const report = {
    ok: true, mode, configPath: file,
    dryRun: !apply,
    alreadyInDesiredState: plan.changes.length === 0,
    changes: plan.changes.map((c) => ({ key: c.key, action: c.action, before: c.before, after: c.after })),
    backup: null,
  }
  if (!apply || plan.changes.length === 0) return report

  const dir = backupDir ? resolve(backupDir) : join(dirname(file), '..', '.memory-tracks-backups', `before-mainline-switch-${stampOf()}`)
  mkdirSync(dir, { recursive: true })
  const backupFile = join(dir, 'cordis.patch.yml')
  copyFileSync(file, backupFile)
  const afterText = plan.text
  const tmp = `${file}.mainline-${process.pid}-${Date.now()}`
  writeFileSync(tmp, afterText, 'utf8')
  renameSync(tmp, file)
  const manifest = {
    kind: 'mainline-switch',
    at: new Date().toISOString(),
    mode,
    configPath: file,
    backupFile,
    beforeSha256: sha256(beforeText),
    afterSha256: sha256(afterText),
    changes: report.changes,
  }
  const manifestPath = join(dir, 'manifest.json')
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  report.backup = { dir, file: backupFile, manifest: manifestPath }
  return report
}

/** 回滚：仅当当前文件仍是本 manifest 写入后的样子（sha256 一致）才还原。 */
export function rollbackSwitch(manifestPath, { force = false } = {}) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!manifest || manifest.kind !== 'mainline-switch') throw new Error('不是 mainline-switch 的 manifest')
  if (!existsSync(manifest.backupFile)) throw new Error(`备份不存在：${manifest.backupFile}`)
  const cur = readFileSync(manifest.configPath, 'utf8')
  if (!force && sha256(cur) !== manifest.afterSha256) throw new Error('当前配置在切换之后又被改过（sha256 不一致）；确认后加 --force')
  const backup = readFileSync(manifest.backupFile)
  const tmp = `${manifest.configPath}.rollback-${process.pid}-${Date.now()}`
  writeFileSync(tmp, backup)
  renameSync(tmp, manifest.configPath)
  return { restored: true, configPath: manifest.configPath, backupFile: manifest.backupFile, bytes: backup.length }
}

// ------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const out = { _: [] }
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k]
    if (a.startsWith('--')) {
      const i = a.indexOf('=')
      if (i > 0) { out[a.slice(2, i)] = a.slice(i + 1); continue }
      const key = a.slice(2)
      const next = argv[k + 1]
      if (next != null && !String(next).startsWith('--')) { out[key] = next; k++ } else out[key] = true
    } else out._.push(a)
  }
  return out
}

function summarize(r) {
  if (!r.ok) return `失败：${r.error}`
  if (r.dryRun) {
    const lines = [`模式：dry-run（${r.mode}）  |  配置：${r.configPath}`]
    if (!r.changes.length) lines.push('  已在期望状态，无需改动。')
    for (const c of r.changes) lines.push(`  ${c.key}: ${c.before == null ? '（无）' : c.before.trim()}  →  ${c.after.trim()}`)
    return lines.join('\n')
  }
  const lines = [`模式：apply（${r.mode}）  |  配置：${r.configPath}`]
  if (!r.changes.length) lines.push('  已在期望状态，未写文件。')
  for (const c of r.changes) lines.push(`  ${c.key}: ${c.before == null ? '（无）' : c.before.trim()}  →  ${c.after.trim()}`)
  if (r.backup) {
    lines.push(`  备份：${r.backup.file}`)
    lines.push(`  清单：${r.backup.manifest}`)
    lines.push(`  回滚：node lib/mainline-switch.mjs rollback "${r.backup.manifest}"`)
  }
  return lines.join('\n')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const cmd = args._[0] || 'plan'
  const mode = String(args.mode || 'recall')
  const configPath = args.config || ''
  try {
    if (cmd === 'plan' || cmd === 'apply') {
      if (!configPath) throw new Error('用法：node lib/mainline-switch.mjs plan|apply --config <cordis.patch.yml> [--mode recall|recall+card]')
      const r = runSwitch({ configPath, mode, apply: cmd === 'apply', backupDir: args['backup-dir'] || '' })
      if (args.json) console.log(JSON.stringify(r, null, 2))
      else console.log(summarize(r))
      if (!r.ok) process.exitCode = 1
    } else if (cmd === 'verify') {
      if (!configPath) throw new Error('用法：node lib/mainline-switch.mjs verify --config <cordis.patch.yml> [--mode recall|recall+card]')
      const v = verifySwitch(readFileSync(resolve(configPath), 'utf8'), mode)
      if (args.json) console.log(JSON.stringify(v, null, 2))
      else console.log(v.ok ? `已处于期望状态（${mode}）` : `尚未切换（${mode}）：还有 ${v.changes.length} 处待改：${v.changes.map((c) => c.key).join(', ')}`)
      if (!v.ok) process.exitCode = 1
    } else if (cmd === 'rollback') {
      const mp = args._[1] || args.manifest || ''
      if (!mp) throw new Error('用法：node lib/mainline-switch.mjs rollback <manifest.json> [--force]')
      const r = rollbackSwitch(mp, { force: args.force === true })
      console.log(`已回滚：${r.configPath} ← ${r.backupFile}（${r.bytes} 字节）`)
    } else {
      throw new Error(`未知子命令：${cmd}`)
    }
  } catch (e) {
    console.error(`mainline-switch 失败：${(e && e.message) || e}`)
    process.exitCode = 1
  }
}

const isMain = (() => {
  try { return process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) main()
