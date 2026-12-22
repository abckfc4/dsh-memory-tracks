/**
 * lib/distill-secrets.mjs — 工作台「模型归纳设置」的持久化（密钥 + 服务配置）
 *
 * 存储位置：按用户的应用配置目录（不在 memory-tracks 数据目录里，不会被备份/导出/同步带走）：
 *   Windows : %APPDATA%/dsh-memory-tracks/distill.json
 *   macOS   : ~/Library/Application Support/dsh-memory-tracks/distill.json
 *   Linux   : $XDG_CONFIG_HOME（默认 ~/.config）/dsh-memory-tracks/distill.json
 * 可用配置 distillSecretsDir 或环境变量 DSH_MEMORY_TRACKS_SECRETS_DIR 覆盖（测试用）。
 *
 * 密钥保护（文件格式 version 2；按能力选择，绝不静默降级明文）：
 *   1. 宿主注入的 Electron safeStorage（须实际探测「加密随机 nonce → 解密回原值」通过）→ storage = 'safeStorage'
 *   2. Windows：系统 DPAPI CurrentUser（lib/os-dpapi.mjs，经系统自带 PowerShell + .NET ProtectedData，
 *      无新增依赖；数据只走 stdin/stdout）→ storage = 'os-dpapi'。检测到 win32 即默认启用，不依赖 Electron。
 *   3. 其它平台没有可用的系统保护 → storage = 'unsupported'：拒绝保存密钥（fail-closed，不落明文），
 *      仍可在「测试连接 / 手动归纳」时使用本次输入的 Key（不落盘）。
 *   4. 显式开发诊断 allowPlain:true（仅测试/本地调试，默认绝不可开）→ storage = 'plain'。
 *
 * 密文封装（version 2）：
 *   key = { enc: 'os-dpapi'|'safeStorage'|'plain', value: base64(密文) | 明文 }
 *   加密载荷 = JSON { v: 2, key: <明文Key>, bind: { provider, baseUrl } }
 *   · DPAPI 的附加熵（entropy）= sha256('dsh-memory-tracks:distill-key:v2:' + provider + '\n' + baseUrl)：
 *     provider / 规范化 Base URL 被改 → 熵不同 → Unprotect 失败；密文被截断/篡改 → DPAPI 完整性校验失败；
 *   · 解密后再次复核载荷里的 v / bind 与文件里的 keyBind 一致，不一致一律拒绝（防换目标复用/拼接）。
 *   · 密钥与目标绑定（keyBind）：仅改 model / 开关 / 同目标留空保存 → 保留；
 *     改 provider 或 Base URL 且本次没带新 Key → 原子清除旧 Key 并返回 keyCleared:'target_changed'；
 *     带新 Key 切换 → 原子替换；旧格式无 keyBind 的记录继续不信任（keyDropped）。
 *   · 旧版 v1 明文（有 keyBind、ACL 保护）在可加密平台（os-dpapi / safeStorage）保存或 migrate() 时
 *     原子升级为 OS 加密并删除旧明文；失败则抛错、旧文件原样保留（不丢 Key、不留两份）。
 *
 * 原子写：临时文件（0600/目录 ACL）+ rename；写失败不破坏旧设置；损坏文件先改名留档再回退默认值。
 * 优先级（读取时实时解析）：工作台保存 > 显式 distillKeyPath > 环境变量。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, statSync, chmodSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  DEFAULT_PROVIDER, PROVIDERS, normalizeProvider, normalizeBaseUrl, validateModel, validateKey,
  isLoopbackHost,
} from './distill-provider.mjs'
import { getDefaultDpapi, probeDpapi } from './os-dpapi.mjs'

const FILE_NAME = 'distill.json'
const VERSION = 2
const ENC_PREFIX = 'dsh-memory-tracks:distill-key:v2:'

export const STORAGE_LABELS = {
  'os-dpapi': '由当前 Windows 用户加密保护（DPAPI）',
  'safeStorage': '由系统安全存储加密保护（Electron safeStorage）',
  'plain': '明文保存在当前用户目录（仅开发诊断，未加密）',
  'unsupported': '当前系统没有可用的密钥保护：拒绝保存 API Key（不会以明文落盘）',
}

export function storageLabel(type) {
  return STORAGE_LABELS[type] || String(type || 'unknown')
}

export function defaultSecretsDir(env = process.env, platform = process.platform) {
  const override = String(env.DSH_MEMORY_TRACKS_SECRETS_DIR || '').trim()
  if (override) return override
  if (platform === 'win32') {
    const base = String(env.APPDATA || '').trim() || join(homedir(), 'AppData', 'Roaming')
    return join(base, 'dsh-memory-tracks')
  }
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'dsh-memory-tracks')
  const xdg = String(env.XDG_CONFIG_HOME || '').trim() || join(homedir(), '.config')
  return join(xdg, 'dsh-memory-tracks')
}

/** 实际探测 safeStorage：加密随机 UTF-8 nonce 字符串 → 解密必须还原；抛错/空缓冲/不一致都视为不可用。 */
function probeSafeStorage(ss) {
  try {
    if (!ss || typeof ss.encryptString !== 'function' || typeof ss.decryptString !== 'function') return false
    if (typeof ss.isEncryptionAvailable === 'function' && !ss.isEncryptionAvailable()) return false
    const nonce = 'dsh-probe-' + randomBytes(16).toString('hex')
    const ct = ss.encryptString(nonce)
    if (!ct || !ct.length) return false
    const pt = ss.decryptString(Buffer.from(ct))
    return String(pt) === nonce
  } catch { return false }
}

function detectSafeStorage() {
  try {
    if (!process.versions || !process.versions.electron) return null
    const req = createRequire(import.meta.url)
    const el = req('electron')
    const ss = el && el.safeStorage
    if (ss && probeSafeStorage(ss)) return ss
  } catch { /* 非 Electron 或不可用：继续尝试其它后端 */ }
  return null
}

function currentUser() {
  const u = String(process.env.USERNAME || process.env.USER || '').trim()
  return u || ''
}

/** Windows：去掉继承，只授当前用户完全控制；POSIX：目录 0700。失败不抛（返回 false，由 status 如实报告）。 */
function hardenDir(dir, platform = process.platform) {
  try {
    if (platform === 'win32') {
      const user = currentUser()
      if (!user) return false
      // icacls 的继承标记是两组括号 (OI)(CI)；写成 (OI|CI) 会被 icacls 判为无效参数（静默失败、ACL 不会收紧）。
      // (OI)(CI) 让目录内已有/新建的文件继承这条 ACE；否则去继承后旧文件会失去访问权。
      // 先试 用户名，失败再试 DOMAIN\用户名（不同账户命名方式）。
      const domain = String(process.env.USERDOMAIN || '').trim()
      const specs = [`${user}:(OI)(CI)F`]
      if (domain && domain.toUpperCase() !== user.toUpperCase()) specs.push(`${domain}\\${user}:(OI)(CI)F`)
      for (const spec of specs) {
        try {
          execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', spec], { stdio: 'ignore', windowsHide: true, timeout: 8000 })
          return true
        } catch { /* try next naming */ }
      }
      return false
    }
    chmodSync(dir, 0o700)
    return true
  } catch { return false }
}

function hardenFile(file, platform = process.platform) {
  try {
    if (platform === 'win32') return true // 目录已去继承，文件随目录只留当前用户
    chmodSync(file, 0o600)
    return true
  } catch { return false }
}

function emptySettings() {
  return {
    version: VERSION,
    provider: '',
    model: '',
    baseUrl: '',
    key: null,          // { enc: 'os-dpapi'|'safeStorage'|'plain', value: string }
    keyBind: null,      // { provider, baseUrl } —— 该 Key 绑定的服务目标（改目标即失效）
    keyDropped: false,  // 读取时丢弃了无绑定的旧格式 / 未知加密方式的 Key（不落盘）
    keyPlain: false,    // 读取到旧版明文 Key（有绑定，待迁移；不落盘）
    keyUnprotected: false, // 明文 Key 在无保护后端上不可用（不落盘）
    keyUpdatedAt: 0,
    autoDistill: null,  // null = 未在工作台设置（跟随 YAML 配置）
    distillDaily: null,
    updatedAt: 0,
  }
}

function maskTail(key) {
  const k = String(key || '')
  if (k.length < 12) return ''
  return '••••' + k.slice(-4)
}

/** DPAPI 附加熵：绑定 provider + 规范化 Base URL。 */
function entropyOf(bind) {
  const p = String((bind && bind.provider) || '')
  const b = String((bind && bind.baseUrl) || '')
  return createHash('sha256').update(`${ENC_PREFIX}${p}\n${b}`).digest()
}

function payloadOf(key, bind) {
  return Buffer.from(JSON.stringify({ v: 2, key: String(key), bind: { provider: bind.provider, baseUrl: bind.baseUrl } }), 'utf8')
}

function parsePayload(buf, bind) {
  let o = null
  try { o = JSON.parse(Buffer.from(buf).toString('utf8')) } catch { return '' }
  if (!o || typeof o !== 'object' || o.v !== 2) return ''
  if (typeof o.key !== 'string' || !o.key) return ''
  if (!o.bind || typeof o.bind !== 'object') return ''
  if (o.bind.provider !== bind.provider || o.bind.baseUrl !== bind.baseUrl) return ''
  return o.key
}

/**
 * 创建密钥/设置存储。
 * opts: { dir, platform, env, safeStorage, dpapi, allowPlain }
 *   · safeStorage / dpapi：可注入后端（测试用）；未注入时按平台自动探测。
 *   · allowPlain：显式开发诊断（默认 false，绝不可静默开启）。
 */
export function createDistillStore(opts = {}) {
  const env = opts.env || process.env
  const platform = opts.platform || process.platform
  const dir = opts.dir || defaultSecretsDir(env, platform)
  const file = join(dir, FILE_NAME)

  // ── 后端选择（safeStorage 必须实际探测通过；DPAPI 在 Windows 上默认启用，首次加密/解密时由系统真实校验） ──
  const ssRaw = opts.safeStorage !== undefined ? opts.safeStorage : detectSafeStorage()
  const safeStorage = ssRaw && probeSafeStorage(ssRaw) ? ssRaw : null
  const safeStorageProbe = { ok: !!safeStorage, supplied: !!ssRaw }
  let dpapi = null
  let dpapiProbe = { ok: false, ms: 0, error: '', deferred: false }
  if (opts.dpapi !== undefined) {
    // 显式注入（测试/诊断）：传 null 表示明确关闭 DPAPI 后端（用于模拟 unsupported 分支）。
    if (opts.dpapi) {
      try { dpapiProbe = opts.dpapi.probe ? opts.dpapi.probe() : { ok: false, ms: 0, error: 'no_probe' } } catch { dpapiProbe = { ok: false, ms: 0, error: 'probe_threw' } }
      if (dpapiProbe && dpapiProbe.ok) dpapi = opts.dpapi
    }
  } else if (platform === 'win32') {
    // 不在这里做 2 秒的 PowerShell 冷启动探测（避免拖慢插件加载/首条消息）：
    // 检测到 Windows 就启用 os-dpapi；真正 Protect/Unprotect 时系统会校验，失败一律抛错（fail-closed）。
    dpapi = getDefaultDpapi()
    dpapiProbe = { ok: true, ms: 0, error: '', deferred: true }
  }
  let storageType = 'unsupported'
  if (safeStorage) storageType = 'safeStorage'
  else if (dpapi) storageType = 'os-dpapi'
  else if (opts.allowPlain === true) storageType = 'plain'
  const canEncrypt = storageType === 'os-dpapi' || storageType === 'safeStorage'

  let aclOk = null // 懒探测：目录首次创建/写入后设置
  let migrateInfo = null // { migrated, from, to, at, error }
  let lastKeyError = '' // 最近一次解密/加密失败的简短原因（不含任何秘密）

  const ensureDirHardened = () => {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      aclOk = hardenDir(dir, platform)
    } else if (aclOk === null) {
      aclOk = hardenDir(dir, platform)
    }
  }

  const readRaw = () => {
    if (!existsSync(file)) return { settings: emptySettings(), corrupt: false, exists: false }
    try {
      const o = JSON.parse(readFileSync(file, 'utf8'))
      if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not object')
      const s = emptySettings()
      // 旧记录缺 provider/model：保持「未选择/空」，绝不补默认厂商；带 keyBind 的 Key 仍保留，但要等用户显式选定匹配的服务商并填写模型后才生效。
      if (normalizeProvider(o.provider)) s.provider = normalizeProvider(o.provider)
      if (typeof o.model === 'string') s.model = o.model.slice(0, 200)
      if (typeof o.baseUrl === 'string') s.baseUrl = o.baseUrl.slice(0, 600)
      if (o.key && typeof o.key === 'object' && typeof o.key.value === 'string' && o.key.value) {
        // 旧格式记录（无 keyBind）：默认不信任——不知道该 Key 属于哪个服务目标，丢弃让用户重新输入。
        const b = o.keyBind && typeof o.keyBind === 'object' ? o.keyBind : null
        const bp = b ? normalizeProvider(b.provider) : ''
        const bb = b ? normalizeBaseUrl(b.baseUrl, bp || DEFAULT_PROVIDER) : { ok: false }
        if (b && bp && bb.ok) {
          const enc = o.key.enc
          const bind = { provider: bp, baseUrl: bb.baseUrl }
          if (enc === 'os-dpapi' || enc === 'safeStorage') {
            s.key = { enc, value: o.key.value }
            s.keyBind = bind
          } else if (enc === 'plain' || enc === undefined || enc === 'plaintext') {
            s.key = { enc: 'plain', value: o.key.value }
            s.keyBind = bind
            if (canEncrypt) {
              s.keyPlain = true // 旧版明文（有绑定）：待迁移；在可加密平台仍可用，保存/迁移时升级
            } else if (storageType === 'plain') {
              s.keyPlain = true // 显式开发诊断模式
            } else {
              s.keyUnprotected = true // fail-closed：无保护后端时不信任明文记录
              s.key = null
            }
          } else {
            s.keyDropped = true
          }
        } else {
          s.keyDropped = true
        }
      }
      s.keyUpdatedAt = Number(o.keyUpdatedAt) || 0
      s.autoDistill = typeof o.autoDistill === 'boolean' ? o.autoDistill : null
      s.distillDaily = typeof o.distillDaily === 'boolean' ? o.distillDaily : null
      s.updatedAt = Number(o.updatedAt) || 0
      return { settings: s, corrupt: false, exists: true }
    } catch {
      return { settings: emptySettings(), corrupt: true, exists: true }
    }
  }
  // 注意：keyDropped / keyPlain / keyUnprotected 属于 settings（不落盘字段），写文件时由 writeSettings 剥离。

  // 解密结果小缓存（同一进程内避免重复调用系统保护；写入/清除时失效）。
  let decCache = { id: '', value: '', error: '', legacy: false }
  let lastDecLegacy = false

  const decryptKey = (k, bind) => {
    lastDecLegacy = false
    if (!k || !k.value) return ''
    if (k.enc === 'plain') return String(k.value)
    const id = `${k.enc}|${k.value}|${bind ? bind.provider + '|' + bind.baseUrl : ''}`
    if (decCache.id === id) { lastDecLegacy = !!decCache.legacy; return decCache.value }
    let value = ''
    let error = ''
    let legacy = false
    try {
      if (k.enc === 'os-dpapi') {
        if (!dpapi) { error = 'DPAPI 不可用'; }
        else {
          const pt = dpapi.unprotect(Buffer.from(k.value, 'base64'), entropyOf(bind))
          value = parsePayload(pt, bind)
          if (!value) error = '密文载荷与绑定不符'
        }
      } else if (k.enc === 'safeStorage') {
        if (!safeStorage) { error = 'safeStorage 不可用'; }
        else {
          const pt = safeStorage.decryptString(Buffer.from(k.value, 'base64'))
          value = parsePayload(pt, bind)
          if (!value) {
            // 旧版 v1.2 safeStorage 记录（加密的是裸 Key 字符串，无 v2 载荷）：仍要求文件 keyBind 匹配；
            // 接受后会在下次保存时自动重加密为 v2 载荷。
            const raw = typeof pt === 'string' ? pt : Buffer.from(pt || '').toString('utf8')
            if (raw && validateKey(raw).ok) { value = raw; legacy = true } else error = '密文载荷与绑定不符'
          }
        }
      } else {
        error = '未知加密方式'
      }
    } catch (e) {
      value = ''
      error = String((e && (e.code || e.message)) || e || '解密失败').slice(0, 60)
    }
    decCache = { id, value, error, legacy }
    lastDecLegacy = legacy
    if (error) lastKeyError = error
    return value
  }

  const encryptKey = (key, bind) => {
    if (storageType === 'unsupported') {
      throw Object.assign(new Error('当前系统没有可用的密钥保护（不会以明文保存 API Key）；请改用所选服务商的环境变量（如 DASHSCOPE_API_KEY / OPENAI_API_KEY）或 distillKeyPath'), { code: 'storage_unsupported' })
    }
    if (storageType === 'plain') {
      // 显式开发诊断模式：明文落盘，状态与界面都如实标注。
      return { enc: 'plain', value: key }
    }
    const payload = payloadOf(key, bind)
    if (storageType === 'os-dpapi') {
      let ct = null
      try { ct = dpapi.protect(payload, entropyOf(bind)) } catch (e) {
        lastKeyError = String((e && e.code) || 'dpapi_failed').slice(0, 60)
        throw Object.assign(new Error(`系统密钥保护（DPAPI）加密失败：${(e && e.message) || '未知原因'}；未保存密钥`), { code: 'storage_failed' })
      }
      if (!ct || !ct.length) throw Object.assign(new Error('系统密钥保护（DPAPI）加密失败：返回为空；未保存密钥'), { code: 'storage_failed' })
      return { enc: 'os-dpapi', value: Buffer.from(ct).toString('base64') }
    }
    // safeStorage：抛错或空缓冲都拒绝保存，绝不静默降级为明文。
    let buf = null
    try { buf = safeStorage.encryptString(payload) } catch { buf = null }
    if (!buf || !buf.length) throw Object.assign(new Error('系统安全存储加密失败，未保存密钥'), { code: 'storage_failed' })
    return { enc: 'safeStorage', value: Buffer.from(buf).toString('base64') }
  }

  /** 目标 = provider + 规范化后的完整 Base URL（空串=该提供商默认地址）。未选择 provider → null（不隐式落到任何厂商）。 */
  const targetOf = (provider, baseUrlStored) => {
    const p = normalizeProvider(provider)
    if (!p) return null
    const b = normalizeBaseUrl(baseUrlStored || '', p)
    return { provider: p, baseUrl: b.ok ? b.baseUrl : PROVIDERS[p].defaultBaseUrl }
  }
  const sameTarget = (a, b) => !!(a && b && a.provider === b.provider && a.baseUrl === b.baseUrl)

  /** 原子写整个设置对象；失败抛错且不动旧文件。内部派生字段（keyDropped/keyCleared 等）不落盘。 */
  const writeSettings = (next) => {
    ensureDirHardened()
    if (existsSync(file)) {
      const probe = readRaw()
      if (probe.corrupt) {
        try { copyFileSync(file, `${file}.corrupt-${Date.now()}`) } catch { /* ignore */ }
      }
    }
    const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const { keyDropped: _d, keyCleared: _c, keyPlain: _p, keyUnprotected: _u, ...clean } = next
    const body = JSON.stringify({ ...clean, version: VERSION, updatedAt: Date.now() }, null, 2) + '\n'
    try {
      writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
      hardenFile(tmp, platform)
      // Windows 上并发 rename 覆盖可能短暂 EPERM/EBUSY（另一进程正在替换/读取目标）；短重试几次再放弃。
      let lastErr = null
      for (let attempt = 0; attempt < 8; attempt++) {
        try { renameSync(tmp, file); lastErr = null; break } catch (e) {
          lastErr = e
          if (platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(e && e.code)) break
          const wait = 15 + attempt * 15
          const until = Date.now() + wait
          while (Date.now() < until) { /* 短暂自旋等待文件句柄释放 */ }
        }
      }
      if (lastErr) throw lastErr
      hardenFile(file, platform)
    } catch (e) {
      try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
      throw e
    }
    decCache = { id: '', value: '', error: '' }
    return readRaw().settings
  }

  const get = () => readRaw()

  /**
   * 保存设置（部分更新）。patch: { provider?, model?, baseUrl?, key?(新 Key 明文; 空串/未传=不改), autoDistill?, distillDaily? }
   * 校验失败抛 Error（带 .code），不改旧文件。返回最新 settings（附加 keyCleared:'target_changed'）。
   */
  const save = (patch = {}, opts2 = {}) => {
    const cur = readRaw().settings
    const next = {
      ...cur,
      key: cur.key ? { ...cur.key } : null,
      keyBind: cur.keyBind ? { ...cur.keyBind } : null,
      keyPlain: false, keyUnprotected: false,
    }
    // 不再有默认厂商：provider 与 model 都必须由用户显式给出（或沿用已保存的显式配置）。
    // 未选择 / 空值 / 只提交 auto 标志 → 明确拒绝，绝不偷偷落回某家厂商或其模型。
    if (patch.provider !== undefined) {
      const p = normalizeProvider(patch.provider)
      if (!p) throw Object.assign(new Error('未选择模型服务提供商：请先选择服务商（如 DashScope 或 OpenAI 兼容服务）再保存'), { code: 'bad_provider' })
      if (p !== cur.provider && patch.model === undefined) {
        throw Object.assign(new Error('选择/更换模型服务提供商后需要填写对应的模型名'), { code: 'bad_model' })
      }
      // 换 provider 且未显式给 baseUrl：清掉旧 provider 的自定义地址（避免把新服务商的 Key 发到旧地址）；默认地址由新 provider 决定
      if (p !== cur.provider && patch.baseUrl === undefined) next.baseUrl = ''
      next.provider = p
    }
    if (patch.model !== undefined) {
      const m = validateModel(patch.model)
      if (!m.ok) throw Object.assign(new Error(m.error), { code: 'bad_model' })
      next.model = m.value
    }
    const effProvider = normalizeProvider(next.provider)
    if (!effProvider) throw Object.assign(new Error('未选择模型服务提供商：请先选择服务商并填写模型名后再保存'), { code: 'bad_provider' })
    if (!String(next.model || '').trim()) throw Object.assign(new Error('模型名不能为空：请填写所选服务商提供的模型名'), { code: 'bad_model' })
    if (patch.baseUrl !== undefined) {
      const b = normalizeBaseUrl(patch.baseUrl, effProvider)
      if (!b.ok) throw Object.assign(new Error(b.error), { code: 'bad_url' })
      next.baseUrl = b.isDefault ? '' : b.baseUrl
    }
    if (patch.autoDistill !== undefined) {
      if (typeof patch.autoDistill !== 'boolean') throw Object.assign(new Error('autoDistill 只能是 true/false'), { code: 'bad_toggle' })
      next.autoDistill = patch.autoDistill
    }
    if (patch.distillDaily !== undefined) {
      if (typeof patch.distillDaily !== 'boolean') throw Object.assign(new Error('distillDaily 只能是 true/false'), { code: 'bad_toggle' })
      next.distillDaily = patch.distillDaily
    }
    // 未保存自定义 Base URL 时，实际生效地址可能是 YAML 的 distillBaseUrl（由调用方传入）；绑定按实际生效目标算。
    const effBase = next.baseUrl || String(opts2.cfgBaseUrl || '')
    const newTarget = targetOf(effProvider, effBase)
    const hasNewKey = patch.key !== undefined && patch.key !== null && String(patch.key) !== ''
    if (hasNewKey) {
      const k = validateKey(patch.key)
      if (!k.ok) throw Object.assign(new Error(k.error), { code: 'bad_key' })
      next.key = encryptKey(k.value, newTarget)
      next.keyBind = { provider: newTarget.provider, baseUrl: newTarget.baseUrl }
      next.keyUpdatedAt = Date.now()
    } else if (next.key) {
      // 旧记录（无 keyBind）读取时已被丢弃，cur.key 为 null，不会走到这里；这里处理有绑定的 Key 与目标不符。
      if (!sameTarget(cur.keyBind, newTarget)) {
        next.key = null
        next.keyBind = null
        next.keyUpdatedAt = 0
        next.keyCleared = 'target_changed'
      } else if (next.key.enc === 'plain' && canEncrypt) {
        // 同目标保存：把旧版明文 Key 原子升级为 OS 加密（失败抛错，旧文件不动、不丢 Key、不留两份）。
        next.key = encryptKey(next.key.value, next.keyBind)
      } else if (next.key.enc === 'plain' && storageType === 'unsupported') {
        throw Object.assign(new Error('已保存的旧版明文 API Key 在当前系统无法安全加密；请先清除该 Key 或改用环境变量 / distillKeyPath'), { code: 'storage_unsupported' })
      } else if (next.key.enc !== storageType && canEncrypt && next.key.enc !== 'plain') {
        // 后端变了（例如换了可用后端）或旧版 v1.2 safeStorage 裸密文：同目标保存时重加密为当前后端 + v2 载荷。
        const plainKey = decryptKey(next.key, next.keyBind)
        if (plainKey) {
          next.key = encryptKey(plainKey, next.keyBind)
        } else {
          throw Object.assign(new Error('已保存的密钥无法用当前系统保护解密；不会降级明文，请重新输入或清除'), { code: 'storage_failed' })
        }
      } else if (next.key.enc === 'safeStorage' && storageType === 'safeStorage') {
        // 旧版 safeStorage 裸密文 → v2 载荷（同目标、同后端）
        const plainKey = decryptKey(next.key, next.keyBind)
        if (plainKey && lastDecLegacy) next.key = encryptKey(plainKey, next.keyBind)
      }
    } else {
      next.keyBind = null
    }
    const out = writeSettings(next)
    if (next.keyCleared) out.keyCleared = next.keyCleared
    return out
  }

  /** 只清工作台保存的 Key（provider/model/开关保留）；幂等。旧格式无绑定的 Key 也算被清（同时从文件移除密文）。 */
  const clearKey = () => {
    const cur = readRaw().settings
    if (!cur.key) {
      if (cur.keyDropped || cur.keyUnprotected) {
        const next = { ...cur, key: null, keyBind: null, keyUpdatedAt: 0, keyDropped: false, keyUnprotected: false }
        return { cleared: true, settings: writeSettings(next) }
      }
      return { cleared: false, settings: cur }
    }
    const next = { ...cur, key: null, keyBind: null, keyUpdatedAt: 0 }
    return { cleared: true, settings: writeSettings(next) }
  }

  /**
   * 把旧版明文 Key（有绑定）升级为当前可加密后端；已加密且后端一致则无事可做。
   * 失败抛错且旧文件原样保留（不丢 Key、不留两份）。返回 { migrated, from, to }。
   */
  const migrate = () => {
    const cur = readRaw()
    if (cur.corrupt || !cur.settings.key) return { migrated: false, from: '', to: storageType }
    const k = cur.settings.key
    if (k.enc === 'plain') {
      if (!canEncrypt) {
        if (storageType === 'unsupported') {
          throw Object.assign(new Error('当前系统没有可用的密钥保护，无法升级旧版明文 Key'), { code: 'storage_unsupported' })
        }
        return { migrated: false, from: 'plain', to: storageType }
      }
      const enc = encryptKey(k.value, cur.settings.keyBind)
      const next = { ...cur.settings, key: enc, keyDropped: false, keyPlain: false }
      writeSettings(next)
      migrateInfo = { migrated: true, from: 'plain', to: storageType, at: Date.now(), error: '' }
      return { migrated: true, from: 'plain', to: storageType }
    }
    if ((k.enc === 'os-dpapi' || k.enc === 'safeStorage') && k.enc !== storageType && canEncrypt) {
      const plainKey = decryptKey(k, cur.settings.keyBind)
      if (!plainKey) return { migrated: false, from: k.enc, to: storageType }
      const enc = encryptKey(plainKey, cur.settings.keyBind)
      const next = { ...cur.settings, key: enc }
      writeSettings(next)
      migrateInfo = { migrated: true, from: k.enc, to: storageType, at: Date.now(), error: '' }
      return { migrated: true, from: k.enc, to: storageType }
    }
    if (k.enc === 'safeStorage' && storageType === 'safeStorage') {
      // 旧版 v1.2 safeStorage 裸密文 → v2 载荷（同后端）
      const plainKey = decryptKey(k, cur.settings.keyBind)
      if (plainKey && lastDecLegacy) {
        const enc = encryptKey(plainKey, cur.settings.keyBind)
        writeSettings({ ...cur.settings, key: enc })
        migrateInfo = { migrated: true, from: 'safeStorage-v1', to: storageType, at: Date.now(), error: '' }
        return { migrated: true, from: 'safeStorage-v1', to: storageType }
      }
    }
    return { migrated: false, from: k.enc, to: storageType }
  }

  const storedKey = () => {
    const s = readRaw().settings
    if (!s.key) return ''
    return decryptKey(s.key, s.keyBind)
  }

  const status = () => {
    const raw = readRaw()
    const s = raw.settings
    // 注意：settings 里的 key 只给 hasKey/keyTail 两个派生字段，绝不外带明文或密文。
    const { key: _k, ...pub } = s
    let keyTail = ''
    let keyUnreadable = false
    if (s.key) {
      const k = decryptKey(s.key, s.keyBind)
      if (k) keyTail = maskTail(k)
      else keyUnreadable = true
    }
    return {
      dir,
      file,
      exists: raw.exists,
      corrupt: raw.corrupt,
      storage: storageType,
      storageLabel: storageLabel(storageType),
      storageProtected: canEncrypt,
      canPersistKey: storageType !== 'unsupported',
      backendProbe: { dpapi: dpapiProbe ? { ok: !!dpapiProbe.ok, ms: dpapiProbe.ms || 0, error: dpapiProbe.error || '', deferred: !!dpapiProbe.deferred } : null, safeStorage: safeStorageProbe },
      aclOk: aclOk === null ? null : !!aclOk,
      platform,
      settings: { ...pub, hasKey: !!s.key },
      hasKey: !!s.key,
      keyDropped: !!s.keyDropped,
      keyPlain: !!s.keyPlain,
      keyUnprotected: !!s.keyUnprotected,
      keyUnreadable,
      keyError: keyUnreadable ? lastKeyError : '',
      keyTail,
      migrated: migrateInfo ? { ...migrateInfo } : null,
      lastKeyError: lastKeyError || '',
    }
  }

  return {
    dir, file, platform, storageType,
    storageLabel: storageLabel(storageType),
    storageProtected: canEncrypt,
    canPersistKey: storageType !== 'unsupported',
    backend: { type: storageType, safeStorage, dpapi },
    get, save, clearKey, storedKey, status, readRaw, migrate,
  }
}

/**
 * 解析「当前生效」的归纳模型配置（不返回 Key 明文，只给 configured/source/tail）。
 * 优先级：工作台保存 > 显式 distillKeyPath > 环境变量。
 *   · 环境变量：只认当前 provider 自己的变量——dashscope → DASHSCOPE_API_KEY，openai → OPENAI_API_KEY（不跨 provider 借用）。
 *   · keyfile：cfg.distillKeyPath（来自 YAML 或 DASHSCOPE_API_KEY_FILE）。
 * 入参：{ store, cfg, env }
 */
export function resolveDistillRuntime({ store, cfg = {}, env = process.env } = {}) {
  const st = store ? store.status() : null
  const s = (st && st.settings) || emptySettings()
  // 不默认绑定任何厂商：只有用户显式保存的 provider，或 YAML 显式配置的 distillProvider 才算「已选择」。
  const provider = normalizeProvider(s.provider) || normalizeProvider(cfg.distillProvider)
  const model = String(s.model || cfg.distillModel || '').trim()
  const providerSelected = !!provider
  const modelSet = !!model
  const baseRaw = s.baseUrl || cfg.distillBaseUrl || ''
  let baseUrl = ''
  let baseUrlInvalid = ''
  if (providerSelected) {
    const bu = normalizeBaseUrl(baseRaw, provider)
    baseUrl = bu.ok ? bu.baseUrl : PROVIDERS[provider].defaultBaseUrl
    baseUrlInvalid = bu.ok ? '' : bu.error
  }
  let loopback = false
  try { loopback = !!baseUrl && isLoopbackHost(new URL(baseUrl).hostname) } catch { loopback = false }

  let key = ''
  let source = 'none'
  let keyfileError = ''
  let keyBindMismatch = false
  let keyUnreadable = false
  // 未选择 provider 时：不解析工作台 Key / keyfile / 环境变量（环境变量 Key 不得反向让新用户自动变成某家 provider）。
  // 只有用户显式选定 provider 后，其对应的 workbench Key / keyfile / 该 provider 自己的 env 才可用。
  if (providerSelected) {
    // 1) 工作台保存：只有 Key 绑定的目标（provider + 规范化 Base URL）与当前生效目标一致才使用；
    //    不一致（或旧格式无绑定，已被读取层丢弃）绝不使用，按新目标正常回退到 keyfile / 环境变量。
    if (st && st.hasKey) {
      const bind = s.keyBind
      const bindOk = !!(bind && bind.provider === provider && bind.baseUrl === baseUrl)
      if (bindOk) {
        const k = store.storedKey()
        if (k) { key = k; source = 'workbench' } else { keyUnreadable = true }
      } else {
        keyBindMismatch = true
      }
    }
    // 2) 显式 distillKeyPath（用户显式配置的单一路径，与 provider 无关；仅在已选定 provider 后生效）；
    //    DASHSCOPE_API_KEY_FILE 只在用户已显式选择 dashscope 时才作为 keyfile 回退（不跨 provider、不反向选厂商）。
    const keyPath = cfg.distillKeyPath || (provider === 'dashscope' ? String(cfg.distillKeyPathEnv || '') : '')
    if (!key && keyPath) {
      try {
        const k = String(readFileSync(keyPath, 'utf8')).trim()
        if (k) { key = k; source = 'keyfile' }
      } catch (e) { keyfileError = (e && (e.code || e.message)) || '读取失败' }
    }
    // 3) 环境变量：只认当前 provider 自己的变量（dashscope → DASHSCOPE_API_KEY；openai → OPENAI_API_KEY）。
    //    不跨 provider 借用另一个厂商的 env Key（旧 provider 的凭据不会发给新端点）。
    if (!key) {
      const name = provider === 'openai' ? 'OPENAI_API_KEY' : 'DASHSCOPE_API_KEY'
      const k = String(env[name] || '').trim()
      if (k) { key = k; source = 'env' }
    }
  }
  const allowEmptyKey = providerSelected && modelSet && !key && loopback
  const keyReady = providerSelected && modelSet && (!!key || allowEmptyKey)
  const storage = st ? st.storage : 'unsupported'
  let incompleteReason = ''
  if (!providerSelected) incompleteReason = '未选择模型服务：请先选择模型服务提供商并填写模型名'
  else if (!modelSet) incompleteReason = '未填写模型名：请填写所选服务商提供的模型名'
  else if (!keyReady) incompleteReason = '未配置模型 API Key：请填写 API Key（或设置所选服务商的环境变量 / distillKeyPath）'
  return {
    provider: provider || '', model: model || '', providerSelected, modelSet, baseUrl, baseUrlInvalid,
    key, keySource: source, keyConfigured: keyReady, allowEmptyKey,
    incompleteReason,
    keyTail: maskTail(key),
    loopback,
    keyBindMismatch,
    keyDropped: !!(st && st.keyDropped),
    keyPlain: !!(st && st.keyPlain),
    keyUnprotected: !!(st && st.keyUnprotected),
    keyUnreadable: keyUnreadable || !!(st && st.keyUnreadable),
    keyError: (st && st.keyError) || '',
    storage,
    storageLabel: storageLabel(storage),
    storageProtected: storage === 'os-dpapi' || storage === 'safeStorage',
    canPersistKey: storage !== 'unsupported',
    secretsDir: st ? st.dir : '',
    corrupt: !!(st && st.corrupt),
    keyfileError,
  }
}

/** 给前端/API 的安全状态（绝不含明文或可逆密文）。 */
export function publicDistillState(rt, { cfg = {}, store, edition = 'full' } = {}) {
  const effAuto = cfg.edition === 'core' ? false : (rt.autoDistill)
  const storage = rt.storage || (store && store.storageType) || 'unsupported'
  return {
    configured: !!rt.keyConfigured,
    keyConfigured: !!rt.key,
    keySource: rt.keySource,             // workbench | keyfile | env | none
    keySourceText: rt.key ? ({ workbench: '工作台保存', keyfile: 'keyfile（distillKeyPath）', env: '环境变量' }[rt.keySource] || rt.keySource) : (rt.allowEmptyKey ? '未配置（本机端点按无鉴权调用）' : '未配置'),
    allowEmptyKey: !!rt.allowEmptyKey,
    keyTail: rt.keyTail || '',
    provider: rt.provider || '',
    providerSelected: !!rt.provider,
    providerLabel: rt.provider ? PROVIDERS[rt.provider].label : '未选择模型服务',
    model: rt.model || '',
    modelSet: !!rt.model,
    configComplete: !!rt.keyConfigured,
    incompleteReason: rt.incompleteReason || '',
    baseUrl: rt.baseUrl || '',
    baseUrlIsDefault: !!rt.provider && rt.baseUrl === PROVIDERS[rt.provider].defaultBaseUrl,
    baseUrlInvalid: rt.baseUrlInvalid || '',
    autoDistill: !!rt.autoDistill,
    distillDaily: !!rt.distillDaily,
    autoDistillDefault: !!cfg.autoDistill,
    distillDailyDefault: !!cfg.distillDaily,
    edition: cfg.edition || edition,
    autoLocked: (cfg.edition || edition) === 'core',
    storage,
    storageLabel: storageLabel(storage),
    storageProtected: storage === 'os-dpapi' || storage === 'safeStorage',
    canPersistKey: storage !== 'unsupported',
    secretsDir: rt.secretsDir,
    corrupt: !!rt.corrupt,
    keyfileError: rt.keyfileError || '',
    keyBindMismatch: !!rt.keyBindMismatch,
    keyDropped: !!rt.keyDropped,
    keyPlain: !!rt.keyPlain,
    keyUnprotected: !!rt.keyUnprotected,
    keyUnreadable: !!rt.keyUnreadable,
    keyError: rt.keyError || '',
    // 可选服务商清单（仅作选项，不含「默认」语义；defaultBaseUrl 仅在用户选定后用于填充 Base URL 提示）
    providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, defaultBaseUrl: p.defaultBaseUrl })),
    defaultModel: '',
  }
}
