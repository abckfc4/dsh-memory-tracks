/**
 * lib/distill-provider.mjs — 模型归纳服务适配（OpenAI 兼容协议；DashScope / OpenAI 仅为可选服务商）
 *
 * 设计底线：
 *   1. 只支持「Base URL + /chat/completions」的 OpenAI 兼容协议。**不默认绑定任何厂商**：
 *      provider 与 model 必须由用户显式选择/填写；未选择时 provider/model 为空，不隐式落到
 *      某家云厂商或其模型。保留既有 temperature=0 / max_tokens 约束，不改归纳候选/人工闸/只读审计纪律。
 *   2. 远程只允许 HTTPS；只有本机回环地址（127.0.0.1 / localhost / [::1]）允许 HTTP（本地推理端点）。
 *      拒绝带用户名密码、查询串、片段的 URL；规范化尾斜杠；禁止自动跟随重定向，避免把 Key 带去别的域。
 *   3. 错误提示可操作但脱敏：不带响应体、不带 Key、不带完整 URL；只给状态码/错误类别/主机名。
 *   4. 不通过 shell 拼接 Key 或 URL；所有请求走 Node 内置 fetch。
 */

// 不再有默认厂商：DEFAULT_PROVIDER 保留导出名以兼容旧引用，值为空串（未选择）。
export const DEFAULT_PROVIDER = ''

export const PROVIDERS = Object.freeze({
  dashscope: {
    id: 'dashscope',
    label: 'DashScope（阿里云百炼）',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envKey: 'DASHSCOPE_API_KEY',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI 兼容服务',
    defaultBaseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
  },
})

export function normalizeProvider(v) {
  const s = String(v ?? '').trim().toLowerCase()
  return PROVIDERS[s] ? s : ''
}

export function providerInfo(v) {
  const p = normalizeProvider(v)
  return p ? PROVIDERS[p] : null
}

export function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1'
}

/** 只保留 host 用于错误提示（不暴露路径/查询串，更不暴露凭据）。 */
export function safeHost(baseUrl) {
  try { return new URL(String(baseUrl || '')).host || '' } catch { return '' }
}

/** 把字符串里可能出现的 Key 抹掉（防御性，构造错误信息时兜底）。 */
export function scrubSecret(text, key) {
  let s = String(text ?? '')
  const k = String(key ?? '').trim()
  if (k.length >= 4) s = s.split(k).join('***')
  return s
}

function distillError(code, message, extra = {}) {
  const e = new Error(String(message || '模型服务请求失败'))
  e.code = code
  if (extra.status) e.status = extra.status
  return e
}

/**
 * 校验并规范化 Base URL。
 * 返回 { ok:true, baseUrl, isDefault } 或 { ok:false, error }。
 * 空串表示使用「已选定提供商」的默认地址；未选择提供商且未填地址 → 明确拒绝（不隐式落到任何厂商）。
 */
export function normalizeBaseUrl(raw, providerId) {
  const pid = normalizeProvider(providerId)
  const def = pid ? PROVIDERS[pid].defaultBaseUrl : ''
  const s = String(raw ?? '').trim()
  if (!s) {
    if (!pid) return { ok: false, error: '未选择模型服务提供商：请先选择服务商，或填写自定义 Base URL' }
    return { ok: true, baseUrl: def, isDefault: true }
  }
  if (s.length > 500) return { ok: false, error: 'Base URL 过长（最多 500 字符）' }
  if (/[\u0000-\u001f\u007f\s]/.test(s)) return { ok: false, error: 'Base URL 不能包含空白或控制字符' }
  let u
  try { u = new URL(s) } catch { return { ok: false, error: 'Base URL 不是合法地址（示例：https://your-endpoint.example.com/v1）' } }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, error: 'Base URL 只支持 https://（本机回环地址可用 http://）' }
  }
  if (u.username || u.password) return { ok: false, error: 'Base URL 不能包含用户名或密码' }
  if (u.search || u.hash || s.includes('?') || s.includes('#')) {
    return { ok: false, error: 'Base URL 不能带查询串（?）或片段（#）' }
  }
  if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) {
    return { ok: false, error: '远程地址只允许 HTTPS；只有本机回环地址（127.0.0.1 / localhost / [::1]）可以用 HTTP' }
  }
  // 去掉尾斜杠；用户若直接粘了完整的 /chat/completions，也顺手归一成 Base URL
  let pathname = u.pathname.replace(/\/+$/, '')
  pathname = pathname.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
  const baseUrl = `${u.protocol}//${u.host}${pathname}`
  return { ok: true, baseUrl, isDefault: baseUrl === def }
}

/** 校验模型名：1–120 字符，不含控制字符。 */
export function validateModel(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, error: '模型名不能为空：请填写所选服务商提供的模型名' }
  if (s.length > 120) return { ok: false, error: '模型名过长（最多 120 字符）' }
  if (/[\u0000-\u001f\u007f]/.test(s)) return { ok: false, error: '模型名不能包含控制字符' }
  return { ok: true, value: s }
}

/** 校验 API Key：可见 ASCII、无空白、4–512 字符。空串由调用方决定是否允许（本地无鉴权端点）。 */
export function validateKey(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, error: 'API Key 不能为空' }
  if (s.length < 4) return { ok: false, error: 'API Key 太短（至少 4 个字符）' }
  if (s.length > 512) return { ok: false, error: 'API Key 过长（最多 512 字符）' }
  if (!/^[\x21-\x7e]+$/.test(s)) return { ok: false, error: 'API Key 只能包含可见 ASCII 字符，不能有空格或换行' }
  return { ok: true, value: s }
}

/** 实际请求的对话补全地址。 */
export function chatUrlOf(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '') + '/chat/completions'
}

async function readTextLimited(res, limit) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text()
    return t.length > limit ? t.slice(0, limit) : t
  }
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const buf = Buffer.from(value)
      if (size + buf.length > limit) {
        chunks.push(buf.subarray(0, Math.max(0, limit - size)))
        try { await reader.cancel() } catch { /* ignore */ }
        break
      }
      chunks.push(buf)
      size += buf.length
    }
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
  return Buffer.concat(chunks).toString('utf8')
}

function httpError(status, key) {
  const s = Number(status) || 0
  let msg
  if (s === 401) msg = '鉴权失败（HTTP 401）：API Key 无效、已过期，或填错了服务地址'
  else if (s === 403) msg = '无权限（HTTP 403）：这个 Key 没有调用该模型的权限，或账户受限'
  else if (s === 404) msg = '接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名'
  else if (s === 429) msg = '请求过于频繁或额度不足（HTTP 429）：请稍后重试或检查账户余额'
  else if (s === 400 || s === 422) msg = `请求被拒绝（HTTP ${s}）：请检查模型名和 Base URL 是否正确`
  else if (s >= 500) msg = `模型服务暂时不可用（HTTP ${s}）：请稍后再试`
  else msg = `模型服务返回错误（HTTP ${s}）`
  return distillError('http_' + s, scrubSecret(msg, key), { status: s })
}

function mapFetchError(e, { timedOut, timeoutMs, key, host }) {
  if (timedOut || e?.name === 'AbortError' || e?.name === 'TimeoutError') {
    return distillError('timeout', `请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）：模型服务没有及时响应，请检查网络或稍后再试`)
  }
  const code = String(e?.cause?.code || e?.code || '')
  const msg = String(e?.message || '')
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return distillError('dns', `域名解析失败（${code}）：请检查 Base URL 和网络`)
  if (/ECONNREFUSED/.test(code)) return distillError('refused', `连接被拒绝（${code}）：无法连到 ${host || '目标服务'}，请确认地址和端口`)
  if (/ECONNRESET|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH/.test(code)) return distillError('network', `网络连接中断（${code}）：请稍后再试`)
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|DEPTH_ZERO/i.test(code) || /certificate|self[- ]signed|TLS/i.test(msg)) {
    return distillError('tls', `TLS 证书校验失败（${code || 'certificate'}）：请确认 Base URL 是可信的 HTTPS 服务`)
  }
  return distillError('network', scrubSecret(`网络请求失败${code ? `（${code}）` : ''}：请检查 Base URL 与网络连接`, key))
}

/**
 * 最小对话补全调用。成功返回模型文本；失败抛 Error（带 .code/.status，消息已脱敏）。
 * opts: { provider, baseUrl, model, key, messages, temperature=0, maxTokens=2000, timeoutMs=60000, fetchImpl }
 */
export async function chatCompletion(opts = {}) {
  const provider = normalizeProvider(opts.provider)
  if (!provider) throw distillError('no_provider', '未选择模型服务提供商：请先选择服务商（DashScope / OpenAI 兼容）再调用')
  const bu = normalizeBaseUrl(opts.baseUrl, provider)
  if (!bu.ok) throw distillError('bad_url', bu.error)
  // 不再隐式补默认模型：model 必须由调用方显式给出。
  const mv = validateModel(opts.model)
  if (!mv.ok) throw distillError('bad_model', mv.error)
  const key = String(opts.key || '').trim()
  if (key && !validateKey(key).ok) throw distillError('bad_key', 'API Key 格式不合法（只允许可见 ASCII 字符，4–512 位）')
  const timeoutMs = Math.max(1000, Math.min(120000, Number(opts.timeoutMs) || 60000))
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : fetch
  const url = chatUrlOf(bu.baseUrl)
  const headers = { 'content-type': 'application/json', accept: 'application/json' }
  if (key) headers.authorization = 'Bearer ' + key
  const body = JSON.stringify({
    model: mv.value,
    messages: Array.isArray(opts.messages) ? opts.messages : [],
    temperature: Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0,
    max_tokens: Math.max(1, Math.floor(Number(opts.maxTokens) || 2000)),
    stream: false,
  })
  const ac = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; try { ac.abort() } catch { /* ignore */ } }, timeoutMs)
  let res
  try {
    res = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'manual', signal: ac.signal })
  } catch (e) {
    clearTimeout(timer)
    throw mapFetchError(e, { timedOut, timeoutMs, key, host: safeHost(bu.baseUrl) })
  }
  // 明确禁止跟随重定向：3xx 直接报错，不读 Location，不重发请求（Key 不会被带去别的域）。
  if (res.status >= 300 && res.status < 400) {
    try { await res.body?.cancel?.() } catch { /* ignore */ }
    clearTimeout(timer)
    throw distillError('redirect', `服务返回重定向（HTTP ${res.status}），已拒绝跟随，避免把 Key 带到其他域名；请填写最终地址`, { status: res.status })
  }
  if (!res.ok) {
    try { await res.body?.cancel?.() } catch { /* ignore */ }
    clearTimeout(timer)
    throw httpError(res.status, key)
  }
  let text
  try {
    text = await readTextLimited(res, 2 * 1024 * 1024)
  } catch (e) {
    clearTimeout(timer)
    throw mapFetchError(e, { timedOut, timeoutMs, key, host: safeHost(bu.baseUrl) })
  }
  clearTimeout(timer)
  let d
  try { d = JSON.parse(text) } catch { throw distillError('bad_response', `模型服务返回的不是合法 JSON（HTTP ${res.status}）`) }
  const m = d?.choices?.[0]?.message || {}
  return String(m.content || m.reasoning_content || '')
}

/**
 * 测试连接：只发一次极小的鉴权请求（max_tokens=1，不写事实/候选/计数），有超时上限。
 * 返回 { ok, status, ms, model } 或 { ok:false, code, error, status, ms }；绝不抛错、绝不带 Key/响应体。
 */
export async function testConnection(opts = {}) {
  const t0 = Date.now()
  const timeoutMs = Math.max(1000, Math.min(60000, Number(opts.timeoutMs) || 15000))
  const key = String(opts.key || '').trim()
  const provider = normalizeProvider(opts.provider)
  const model = String(opts.model || '').trim()
  if (!provider) {
    return { ok: false, code: 'no_provider', status: 0, ms: 0, model, error: '未选择模型服务提供商：请先选择服务商再测试连接' }
  }
  if (!model) {
    return { ok: false, code: 'no_model', status: 0, ms: 0, model: '', error: '未填写模型名：请先选择服务商并填写模型名再测试连接' }
  }
  try {
    await chatCompletion({
      provider: opts.provider, baseUrl: opts.baseUrl, model, key,
      messages: [{ role: 'user', content: 'ping' }],
      temperature: 0, maxTokens: 1, timeoutMs, fetchImpl: opts.fetchImpl,
    })
    return { ok: true, status: 200, ms: Date.now() - t0, model }
  } catch (e) {
    return {
      ok: false,
      code: (e && e.code) || 'error',
      status: (e && e.status) || 0,
      ms: Date.now() - t0,
      model,
      error: scrubSecret(String((e && e.message) || e || '测试失败'), key),
    }
  }
}
