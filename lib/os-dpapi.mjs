/**
 * lib/os-dpapi.mjs — Windows DPAPI（CurrentUser）密钥保护后端
 *
 * 设计要点：
 *   · 只依赖系统自带的 PowerShell + .NET `System.Security.Cryptography.ProtectedData`，不引入任何 npm 依赖；
 *   · 每次 Protect/Unprotect 是一个短生命周期子进程（冷启动约 0.9–1.2 秒），数据只经 stdin/stdout（base64）传递：
 *     不出现在命令行参数、环境变量、临时文件或日志里；
 *   · 保护范围 CurrentUser：只有「当前 Windows 用户在本机登录后」才能解开；DPAPI 自带完整性校验，
 *     密文被截断/篡改/换了 entropy（绑定目标）都会解密失败；
 *   · 失败（超时/退出码非 0/输出为空/无法启动）一律抛错，调用方必须拒绝保存、绝不降级明文；
 *   · 本模块不记录、不外带任何明文或密文内容，只记录调用次数与耗时用于性能诊断。
 */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

// PowerShell 脚本：从 stdin 读两行 base64（entropy、data），输出 base64 结果。
// 不用反引号转义，避免与 JS 模板字符串冲突。
const PS_PROTECT = [
  "$ErrorActionPreference='Stop'",
  "$ProgressPreference='SilentlyContinue'",
  'Add-Type -AssemblyName System.Security',
  '$t=[Console]::In.ReadToEnd().Split([char]10)',
  '$ent=[Convert]::FromBase64String($t[0].Trim())',
  '$data=[Convert]::FromBase64String($t[1].Trim())',
  '$o=[System.Security.Cryptography.ProtectedData]::Protect($data,$ent,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($o))',
].join('\n')

const PS_UNPROTECT = PS_PROTECT.replace('::Protect(', '::Unprotect(')

const encodeCommand = (script) => Buffer.from(script, 'utf16le').toString('base64')

const DEFAULT_TIMEOUT_MS = 15000

function scrubReason(r) {
  // 只给出稳定、不含任何输入/输出内容的短原因；stderr 可能是 CLIXML 进度信息，不做透传。
  if (r && r.error && r.error.code === 'ETIMEDOUT') return 'timeout'
  if (r && r.error) return String(r.error.code || 'spawn_failed').slice(0, 40)
  if (r && typeof r.status === 'number' && r.status !== 0) return 'exit_' + r.status
  return 'empty_output'
}

/**
 * 创建一个 DPAPI 后端实例。opts: { timeoutMs?, powershell? }
 * 返回 { protect(buf, entropyBuf) -> Buffer, unprotect(buf, entropyBuf) -> Buffer, probe() -> {ok, ms, error}, stats() }
 */
export function createDpapi(opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS
  const powershell = String(opts.powershell || 'powershell.exe')
  const stats = { protectCalls: 0, protectMs: 0, unprotectCalls: 0, unprotectMs: 0, lastProtectMs: 0, lastUnprotectMs: 0, lastError: '' }

  const run = (script, entropy, data, kind) => {
    if (!Buffer.isBuffer(entropy) || !entropy.length) throw Object.assign(new Error('DPAPI 缺少绑定参数'), { code: 'dpapi_bad_input' })
    if (!Buffer.isBuffer(data) || !data.length) throw Object.assign(new Error('DPAPI 输入为空'), { code: 'dpapi_bad_input' })
    const input = entropy.toString('base64') + '\n' + data.toString('base64')
    const t0 = Date.now()
    let r
    try {
      r = spawnSync(powershell, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', encodeCommand(script),
      ], { input, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 })
    } catch (e) {
      const ms = Date.now() - t0
      stats.lastError = 'spawn_exception'
      throw Object.assign(new Error(`系统密钥保护调用失败（${ms} ms）`), { code: 'dpapi_failed' })
    }
    const ms = Date.now() - t0
    if (kind === 'protect') { stats.protectCalls++; stats.protectMs += ms; stats.lastProtectMs = ms } else { stats.unprotectCalls++; stats.unprotectMs += ms; stats.lastUnprotectMs = ms }
    const out = String((r && r.stdout) || '').trim()
    if (!out || (r && r.status !== 0)) {
      const why = scrubReason(r)
      stats.lastError = why
      if (why === 'timeout') throw Object.assign(new Error(`系统密钥保护调用超时（${ms} ms）`), { code: 'dpapi_timeout' })
      throw Object.assign(new Error(`系统密钥保护调用失败（${why}，${ms} ms）`), { code: 'dpapi_failed' })
    }
    let buf
    try { buf = Buffer.from(out, 'base64') } catch { buf = null }
    if (!buf || !buf.length) {
      stats.lastError = 'bad_output'
      throw Object.assign(new Error('系统密钥保护返回为空'), { code: 'dpapi_failed' })
    }
    return buf
  }

  return {
    name: 'os-dpapi',
    timeoutMs,
    protect: (data, entropy) => run(PS_PROTECT, entropy, data, 'protect'),
    unprotect: (blob, entropy) => run(PS_UNPROTECT, entropy, blob, 'unprotect'),
    probe() {
      const t0 = Date.now()
      try {
        const ent = randomBytes(32)
        const nonce = randomBytes(16)
        const ct = run(PS_PROTECT, ent, nonce, 'protect')
        const pt = run(PS_UNPROTECT, ent, ct, 'unprotect')
        if (!Buffer.isBuffer(pt) || !pt.equals(nonce)) return { ok: false, ms: Date.now() - t0, error: 'roundtrip_mismatch' }
        return { ok: true, ms: Date.now() - t0, error: '' }
      } catch (e) {
        return { ok: false, ms: Date.now() - t0, error: String((e && e.code) || (e && e.message) || e).slice(0, 60) }
      }
    },
    stats: () => ({ ...stats }),
  }
}

let defaultBackend = null
let probeCache = null

/** 进程内共享的默认后端（Windows 上可用；其它平台调用会失败，由 probe 如实报告）。 */
export function getDefaultDpapi() {
  if (!defaultBackend) defaultBackend = createDpapi()
  return defaultBackend
}

/**
 * 探测默认 DPAPI 后端是否真实可用（Protect→Unprotect 随机 nonce 往返）。
 * 结果在进程内缓存（每次冷探测约 1–2 秒，由两次 PowerShell 调用组成）。fresh=true 强制重新探测。
 */
export function probeDpapi({ fresh = false } = {}) {
  if (probeCache && !fresh) return probeCache
  const b = getDefaultDpapi()
  const r = b.probe()
  probeCache = { ok: !!r.ok, ms: r.ms, error: r.error || '' }
  return probeCache
}

export function resetDpapiProbeCache() {
  probeCache = null
}

export function _resetDefaultDpapiForTest() {
  defaultBackend = null
  probeCache = null
}
