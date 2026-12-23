/**
 * lib/semantic-setup.mjs — 可选语义召回的准备工具（运行库 + 模型文件）
 *
 * 设计原则：
 *   - 插件默认绝不联网、绝不静默下载。所有网络动作只发生在调用方显式传入 consent:true
 *     （CLI 的 --yes，或工作台里用户点「准备」）时。
 *   - 不引入新的核心依赖：运行库 @huggingface/transformers 是可选 peer，由用户/CLI 用 npm
 *     安装到数据目录下的 runtime/（或指定目录），不随本包分发。
 *   - 模型权重不随包分发：按官方文件清单（sha256 + 字节数）下载到数据目录下的 models/，
 *     先写 .part 临时文件 → 校验哈希 → 原子 rename；失败清理；已存在且校验通过则跳过（离线友好）。
 *   - 任何失败只返回 { ok:false, error }，不抛给调用方（上层退回字面检索）。
 *
 * 本模块只做「准备/校验」，加载模型仍由 lib/embed.mjs 完成。
 */

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join, isAbsolute, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const DEFAULT_MODEL_ID = 'Xenova/bge-small-zh-v1.5'
export const DEFAULT_DTYPE = 'q8'
export const DEFAULT_ENDPOINT = 'https://huggingface.co'
export const RUNTIME_PACKAGE = '@huggingface/transformers'
export const RUNTIME_RANGE = '^4.3.2'

/** 官方文件清单（与 models/README.md 一致；q8 只需要前 4 个）。 */
export const MODEL_FILES = {
  common: [
    { path: 'config.json', sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f', bytes: null },
    { path: 'tokenizer_config.json', sha256: 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a', bytes: null },
    { path: 'tokenizer.json', sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26', bytes: null },
  ],
  q8: [
    { path: 'onnx/model_quantized.onnx', sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc', bytes: 24010842 },
  ],
  fp32: [
    { path: 'onnx/model.onnx', sha256: '69a0b846f4f116b5e6aabf9546ea6754d02264f3211a13a1bd69b31b8040749a', bytes: 94851877 },
  ],
}

export function filesForDtype(dtype) {
  const d = dtype === 'fp32' ? 'fp32' : 'q8'
  return [...MODEL_FILES.common, ...MODEL_FILES[d]]
}

/** 校验 modelId 形状：只允许 `owner/name` 两段安全字符，拒绝 `..`、绝对路径、反斜杠与空段（防路径穿越）。 */
export function isSafeModelId(modelId) {
  const s = String(modelId == null ? '' : modelId)
  if (!s || s.length > 128) return false
  const parts = s.split('/')
  if (parts.length !== 2) return false
  return parts.every((p) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p) && p !== '.' && p !== '..')
}

/** 模型根目录：<cacheDir>/<modelId>（如 .../models/Xenova/bge-small-zh-v1.5）；modelId 非法时抛错。 */
export function modelDirFor(cacheDir, modelId = DEFAULT_MODEL_ID) {
  if (!isSafeModelId(modelId)) throw new Error(`模型 ID 不合法（只允许 owner/name 两段安全字符，不能含 .. 或路径分隔符）：${String(modelId).slice(0, 80)}`)
  const base = isAbsolute(cacheDir) ? cacheDir : resolve(cacheDir)
  return join(base, ...String(modelId).split('/'))
}

/**
 * 校验下载源：默认官方源或本机回环 http（测试/镜像）允许；其它地址拒绝（防止被诱导向任意 URL 发请求）。
 * 返回 { ok, endpoint, error }。
 */
export function normalizeEndpoint(endpoint) {
  const raw = String(endpoint == null || endpoint === '' ? DEFAULT_ENDPOINT : endpoint).trim()
  let u
  try { u = new URL(raw) } catch { return { ok: false, endpoint: '', error: `下载源不是合法 URL：${raw.slice(0, 80)}` } }
  const host = String(u.hostname || '').toLowerCase()
  const loop = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  const official = u.protocol === 'https:' && host === 'huggingface.co' && (u.port === '' || u.port === '443')
  const local = u.protocol === 'http:' && loop
  if (!official && !local) {
    return { ok: false, endpoint: '', error: `下载源只允许官方 https://huggingface.co 或本机回环 http://127.0.0.1 / localhost：${raw.slice(0, 80)}` }
  }
  if (u.username || u.password) return { ok: false, endpoint: '', error: '下载源不能包含账号密码' }
  if (u.search || u.hash) return { ok: false, endpoint: '', error: '下载源不能带查询串或锚点' }
  return { ok: true, endpoint: raw.replace(/\/+$/, ''), error: '' }
}

export function sha256File(file) {
  const h = createHash('sha256')
  const buf = readFileSync(file)
  h.update(buf)
  return h.digest('hex')
}

/**
 * 只读探测本地语义准备状态（绝不联网、不加载模型）。
 * 返回 { modelId, dtype, cacheDir, modelDir, files:[{path, exists, size, hashOk, bytes}], modelReady, runtime:{configured, resolved, path, error}, ready }
 */
export function probeSemanticEnv(opts = {}) {
  const modelId = opts.modelId || DEFAULT_MODEL_ID
  const dtype = opts.dtype === 'fp32' ? 'fp32' : DEFAULT_DTYPE
  const cacheDir = opts.cacheDir || 'models'
  if (!isSafeModelId(modelId)) return { modelId, dtype, cacheDir, modelDir: '', files: [], modelReady: false, runtime: probeRuntime(opts.runtimeDir), ready: false, error: `模型 ID 不合法：${String(modelId).slice(0, 80)}` }
  const modelDir = modelDirFor(cacheDir, modelId)
  const files = []
  for (const f of filesForDtype(dtype)) {
    const abs = join(modelDir, ...f.path.split('/'))
    let exists = false
    let size = 0
    let hashOk = false
    try {
      const st = statSync(abs)
      exists = st.isFile()
      size = st.size
      if (exists) {
        if (f.bytes != null && size !== f.bytes) hashOk = false
        else hashOk = sha256File(abs) === f.sha256
      }
    } catch { /* 不存在 */ }
    files.push({ path: f.path, exists, size, expectedBytes: f.bytes, hashOk })
  }
  const modelReady = files.every((x) => x.exists && x.hashOk)
  const rt = probeRuntime(opts.runtimeDir)
  return {
    modelId, dtype, cacheDir, modelDir, files, modelReady,
    runtime: rt,
    ready: modelReady && rt.resolved,
  }
}

/** 探测可选运行库是否可解析：先看 runtimeDir 下的 node_modules，再看正常解析。 */
export function probeRuntime(runtimeDir) {
  const out = { runtimeDir: runtimeDir || '', resolved: false, path: '', error: '' }
  if (runtimeDir) {
    try {
      const req = createRequire(join(isAbsolute(runtimeDir) ? runtimeDir : resolve(runtimeDir), 'package.json'))
      out.path = req.resolve(RUNTIME_PACKAGE)
      out.resolved = true
      return out
    } catch (e) {
      out.error = String((e && e.message) || e)
    }
  }
  try {
    const req = createRequire(import.meta.url)
    out.path = req.resolve(RUNTIME_PACKAGE)
    out.resolved = true
    out.error = ''
  } catch (e) {
    if (!out.error) out.error = String((e && e.message) || e)
  }
  return out
}

function fileUrlFor(endpoint, modelId, relPath) {
  const base = String(endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '')
  return `${base}/${modelId}/resolve/main/${relPath}`
}

/**
 * L3（rc.2）：下载重定向逐跳校验。
 * 初始 URL 已由 normalizeEndpoint 限定为官方 https://huggingface.co 或本机回环 http；
 * 重定向目标必须仍在允许列表内，否则在发出下一跳请求之前拒绝（绝不跟随到未授权域）。
 * 允许列表（最小）：
 *   - 本机回环 http：http://127.0.0.1 / localhost / [::1]（任意端口，测试/镜像）
 *   - 官方源：https://huggingface.co（默认/443）
 *   - 官方 CDN（Hugging Face resolve 302 的落点，仅 HTTPS）：cdn-lfs.huggingface.co、cdn-lfs-us-1.huggingface.co、
 *     cdn-lfs.hf.co、cas-bridge.xethub.hf.co、xethub.hf.co（及其 *.hf.co 子域不放开，逐项列出）
 * 拒绝：非 http/https、带账号密码、带锚点、非白名单主机、超跳数（默认 5）。
 */
export const REDIRECT_ALLOWED_HOSTS = Object.freeze([
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs.hf.co',
  'cas-bridge.xethub.hf.co',
  'xethub.hf.co',
])
export const MAX_REDIRECTS = 5

/** 校验单个下载 URL（初始或重定向目标）是否在允许列表内；返回 { ok, url, error }。 */
export function checkDownloadUrl(raw) {
  const s = String(raw == null ? '' : raw).trim()
  let u
  try { u = new URL(s) } catch { return { ok: false, url: '', error: `重定向/下载地址不是合法 URL：${s.slice(0, 120)}` } }
  if (u.username || u.password) return { ok: false, url: '', error: `下载地址不能包含账号密码：${s.slice(0, 120)}` }
  if (u.hash) return { ok: false, url: '', error: `下载地址不能带锚点：${s.slice(0, 120)}` }
  const host = String(u.hostname || '').toLowerCase()
  const loop = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  if (u.protocol === 'http:' && loop) return { ok: true, url: s, error: '' }
  if (u.protocol === 'https:' && (u.port === '' || u.port === '443') && REDIRECT_ALLOWED_HOSTS.includes(host)) {
    return { ok: true, url: s, error: '' }
  }
  return { ok: false, url: '', error: `下载重定向目标不在允许列表内（仅官方 huggingface.co / 官方 CDN / 本机回环）：${s.slice(0, 120)}` }
}

async function fetchWithResume(url, partFile, fetchImpl, signal, maxRedirects = MAX_REDIRECTS) {
  const fs = await import('node:fs')
  let start = 0
  try { start = statSync(partFile).size } catch { start = 0 }
  const headers = {}
  if (start > 0) headers.Range = `bytes=${start}-`
  // L3（rc.2）：redirect:'manual' 逐跳校验——初始 URL 先过白名单，每一跳 Location 在发出下一跳前校验。
  let currentUrl = url
  let res
  let hops = 0
  for (;;) {
    const check = checkDownloadUrl(currentUrl)
    if (!check.ok) {
      const err = new Error(check.error)
      err.code = 'BAD_REDIRECT'
      throw err
    }
    res = await fetchImpl(currentUrl, { headers, signal, redirect: 'manual' })
    const loc = res.status >= 300 && res.status < 400 ? res.headers?.get?.('location') : null
    if (!loc) break
    if (res.body && typeof res.body.cancel === 'function') { try { await res.body.cancel() } catch { /* ignore */ } }
    if (hops >= maxRedirects) {
      const err = new Error(`下载重定向次数超过上限（${maxRedirects}）：${currentUrl.slice(0, 120)}`)
      err.code = 'TOO_MANY_REDIRECTS'
      throw err
    }
    let next
    try { next = new URL(loc, currentUrl).href } catch { next = '' }
    const nextCheck = checkDownloadUrl(next)
    if (!nextCheck.ok) {
      const err = new Error(`拒绝跟随重定向：${nextCheck.error}`)
      err.code = 'BAD_REDIRECT'
      throw err
    }
    currentUrl = next
    hops += 1
  }
  if (res.status === 416) {
    // 已完整下载过（服务器认为范围越界）→ 直接当完成，由哈希校验裁决
    return { status: 416, bytes: start }
  }
  if (!(res.status === 200 || res.status === 206)) {
    const err = new Error(`HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  const append = res.status === 206 && start > 0
  if (!append) start = 0
  const ws = createWriteStream(partFile, { flags: append ? 'a' : 'w' })
  let got = 0
  try {
    const body = res.body
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        got += buf.length
        if (!ws.write(buf)) await new Promise((r) => ws.once('drain', r))
      }
    } else {
      const ab = await res.arrayBuffer()
      got = ab.byteLength
      ws.write(Buffer.from(ab))
    }
  } finally {
    await new Promise((r) => ws.end(r))
  }
  return { status: res.status, bytes: start + got }
}

/**
 * 下载模型文件到 <cacheDir>/<modelId>/，逐个校验 sha256 后原子 rename。
 * 必须显式传 consent:true 才会联网；否则返回 { ok:false, code:'CONSENT_REQUIRED' }。
 */
export async function prepareModel(opts = {}) {
  if (opts.consent !== true) {
    return { ok: false, code: 'CONSENT_REQUIRED', error: '未获得显式同意（consent:true），不会联网下载模型' }
  }
  const modelId = opts.modelId || DEFAULT_MODEL_ID
  const dtype = opts.dtype === 'fp32' ? 'fp32' : DEFAULT_DTYPE
  const cacheDir = opts.cacheDir || 'models'
  if (!isSafeModelId(modelId)) return { ok: false, error: `模型 ID 不合法：${String(modelId).slice(0, 80)}` }
  const ep = normalizeEndpoint(opts.endpoint)
  if (!ep.ok) return { ok: false, error: ep.error }
  const endpoint = ep.endpoint
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') return { ok: false, error: '当前 Node 没有可用的 fetch' }
  const modelDir = modelDirFor(cacheDir, modelId)
  const log = typeof opts.onProgress === 'function' ? opts.onProgress : () => {}
  const report = []
  try {
    mkdirSync(modelDir, { recursive: true })
    for (const f of filesForDtype(dtype)) {
      const abs = join(modelDir, ...f.path.split('/'))
      mkdirSync(dirname(abs), { recursive: true })
      // 已存在且校验通过 → 跳过（离线友好）
      if (existsSync(abs)) {
        let ok = false
        try { ok = sha256File(abs) === f.sha256 && (f.bytes == null || statSync(abs).size === f.bytes) } catch { ok = false }
        if (ok) { report.push({ path: f.path, skipped: true, bytes: statSync(abs).size }); log({ path: f.path, phase: 'skip' }); continue }
        // 已有但校验失败：保留为 .bad 供排查，再重下
        try { renameSync(abs, abs + '.bad') } catch { /* ignore */ }
      }
      const part = abs + '.part'
      log({ path: f.path, phase: 'start', url: fileUrlFor(endpoint, modelId, f.path) })
      const t0 = Date.now()
      const r = await fetchWithResume(fileUrlFor(endpoint, modelId, f.path), part, fetchImpl, opts.signal)
      const size = statSync(part).size
      if (f.bytes != null && size !== f.bytes) {
        throw new Error(`大小不符：${f.path} 期望 ${f.bytes} 实际 ${size}`)
      }
      const hash = sha256File(part)
      if (hash !== f.sha256) {
        throw new Error(`哈希校验失败：${f.path} 期望 ${f.sha256} 实际 ${hash}`)
      }
      renameSync(part, abs)
      report.push({ path: f.path, skipped: false, bytes: size, sha256: hash, ms: Date.now() - t0 })
      log({ path: f.path, phase: 'done', bytes: size, ms: Date.now() - t0 })
    }
    return { ok: true, modelId, dtype, modelDir, files: report }
  } catch (e) {
    // 失败清理：删掉未完成的 .part 与本次新建但校验失败的 .bad（不碰已校验通过的文件）
    try {
      for (const f of filesForDtype(dtype)) {
        const part = join(modelDir, ...f.path.split('/')) + '.part'
        if (existsSync(part)) rmSync(part, { force: true })
      }
    } catch { /* ignore */ }
    return { ok: false, error: String((e && e.message) || e), files: report }
  }
}

/** 检查 runtimeDir 是否已经装好可选运行库（读 package.json 版本）。 */
export function runtimeStatus(runtimeDir) {
  const base = isAbsolute(runtimeDir) ? runtimeDir : resolve(runtimeDir)
  const pkgFile = join(base, 'node_modules', ...RUNTIME_PACKAGE.split('/'), 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
    return { installed: true, version: pkg.version || '', dir: base }
  } catch {
    return { installed: false, version: '', dir: base }
  }
}

/** 清理残留的 .part 文件（不删已校验文件）。 */
export function cleanupParts(cacheDir, modelId = DEFAULT_MODEL_ID, dtype = DEFAULT_DTYPE) {
  if (!isSafeModelId(modelId)) return 0
  const modelDir = modelDirFor(cacheDir, modelId)
  let removed = 0
  for (const f of filesForDtype(dtype)) {
    const part = join(modelDir, ...f.path.split('/')) + '.part'
    if (existsSync(part)) { try { rmSync(part, { force: true }); removed += 1 } catch { /* ignore */ } }
  }
  return removed
}

/** 列出模型目录下的文件（诊断用）。 */
export function listModelFiles(cacheDir, modelId = DEFAULT_MODEL_ID) {
  if (!isSafeModelId(modelId)) return []
  const modelDir = modelDirFor(cacheDir, modelId)
  try {
    const out = []
    const walk = (d, rel) => {
      for (const name of readdirSync(d)) {
        const abs = join(d, name)
        const r = rel ? rel + '/' + name : name
        try {
          if (statSync(abs).isDirectory()) walk(abs, r)
          else out.push({ path: r, bytes: statSync(abs).size })
        } catch { /* ignore */ }
      }
    }
    walk(modelDir, '')
    return out
  } catch { return [] }
}


/**
 * 把 npm install 的命令行参数拼成一条 cmd.exe 命令行（每个参数都用双引号包住）。
 * L4（rc.2）：当前调用方只传内部常量（RUNTIME_PACKAGE / RUNTIME_RANGE），不是漏洞；
 * 这里做小而稳的纵深防御——参数必须是字符串，且拒绝 cmd.exe 双引号内仍会解释/无法可靠转义的字符
 * （" % ! 换行 CR NUL），非法直接抛错；同时保留测试锁定「无用户可控入口」。
 */
const NPM_ARG_FORBIDDEN = new RegExp('["%!' + String.fromCharCode(13) + String.fromCharCode(10) + String.fromCharCode(0) + ']')
export function buildNpmCmdLine(args) {
  if (!Array.isArray(args)) throw new TypeError('npm 参数必须是数组')
  for (const a of args) {
    if (typeof a !== 'string') throw new TypeError('npm 参数必须是字符串')
    if (NPM_ARG_FORBIDDEN.test(a)) throw new Error(`npm 参数包含不安全字符（" % ! 换行 NUL）：${a.slice(0, 60)}`)
  }
  const q = (s) => '"' + s + '"'
  // 注意：npm.cmd 本身不能加引号（cmd 对带引号的 .cmd 会走错路径解析）；参数逐个加引号。
  return ['npm.cmd', ...args.map(q)].join(' ')
}

/**
 * 运行 npm install（可选运行库 @huggingface/transformers）。
 * Windows 上 Node >= 20.12 / 22 / 24 直接 spawnSync('npm.cmd', ...)（无 shell）会抛 EINVAL
 * （CVE-2024-27980 修复后禁止无 shell 启动 .cmd/.bat），所以统一经 cmd.exe /d /s /c 执行。
 * 失败不抛错，返回 spawnSync 的结果（status/error/stdout/stderr）。
 */
export function runNpmInstall(opts = {}) {
  const args = ['install', '--no-save', '--no-audit', '--no-fund', ...(opts.args || [])]
  const env = { ...(opts.env || process.env), npm_config_update_notifier: 'false' }
  const spawn = opts.spawn || spawnSync
  const platform = opts.platform || process.platform
  const common = { cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeout || 15 * 60 * 1000, env, windowsHide: true }
  if (opts.stdio) common.stdio = opts.stdio
  if (platform === 'win32') {
    const comspec = opts.comspec || process.env.ComSpec || 'cmd.exe'
    return spawn(comspec, ['/d', '/s', '/c', buildNpmCmdLine(args)], { ...common, windowsVerbatimArguments: true })
  }
  return spawn('npm', args, common)
}

export const __test = { fileUrlFor, fetchWithResume }
