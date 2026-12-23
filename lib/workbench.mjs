/**
 * lib/workbench.mjs — 大众版本地可视化工作台（服务端）
 *
 * 职责：
 *   1. 功能自选模块目录（进阶整理 7 / 个人记录 10 / 实验功能 4）与中文说明；
 *   2. 只监听 127.0.0.1 的本地 HTTP 路由：/ui 静态资源 + /api/wb/* 只读/按需写接口；
 *   3. 安全边界：静态资源白名单、路径穿越校验、变更请求必须带 x-wb-request 头（防跨站表单），
 *      所有数据以 JSON 返回，页面用 textContent 渲染（不拼 HTML）；本模块自身不加载任何外部资源。
 *
 * 数据读取全部由 index.js 通过 opts 注入（闭包内可直接访问 raw / facts / 索引 / 工具），
 * 本文件不直接读写用户数据文件（模块开关持久化由 index.js 的 setModule 完成）。
 */

export const WB_GROUP_DEFS = [
  { id: 'advanced', title: '进阶整理', count: 7 },
  { id: 'personal', title: '个人记录', count: 10 },
  { id: 'experimental', title: '实验功能', count: 4 },
]

/** 21 个自选模块：每个模块对应一个工具；core 14 项固定可用，不在此列。 */
export const WB_MODULES = Object.freeze([
  // ── 进阶整理 7 ──────────────────────────────────────────────
  { tool: 'mem_card', group: 'advanced', name: '方法卡检索', purpose: '问一个问题，找出当下最该翻的那张方法卡。',
    deps: '依赖 cards/ 目录里的方法卡；没有卡时返回「没对上」。', impact: '关闭后模型不能按问题翻卡；已有卡片和 mem_chain 不受影响，数据不删。' },
  { tool: 'mem_card_used', group: 'advanced', name: '方法卡反馈', purpose: '记下某张方法卡有没有真帮上忙，用于卡片排序。',
    deps: '配合「方法卡检索」使用。', impact: '关闭后不再累计卡片使用效果；已有统计保留。' },
  { tool: 'mem_recall_used', group: 'advanced', name: '记忆效果反馈', purpose: '标记哪几条事实在召回后真帮上了忙；反馈以有界系数参与之后的事实召回排序。',
    deps: '配合 mem_recall / mem_glance 使用。', impact: '关闭后不再累计事实使用效果；已有计数保留。' },
  { tool: 'mem_rule_used', group: 'advanced', name: '规律验证', purpose: '记下某条规律有没有在实际事情里拦住坑。',
    deps: '依赖 method/rules.json 里的规律。', impact: '关闭后不再更新规律验证记录；rules.json 原样保留。' },
  { tool: 'mem_intend', group: 'advanced', name: '未结线索', purpose: '记下「还在追什么」和到期提醒。',
    deps: '写入 threads.jsonl；到期提醒会进压缩快照。', impact: '关闭后不能新增/关闭线索；已有线索文件保留，但不再提醒。' },
  { tool: 'mem_exp', group: 'advanced', name: '经验库', purpose: '写入带触发词的条件性经验，命中才注入。',
    deps: '写入 experiences/；自动归纳的候选也落在这里。', impact: '关闭后不能新增经验；已有经验仍可被 mem_search 搜到。' },
  { tool: 'mem_distill', group: 'advanced', name: '自动归纳（模型）', purpose: '把事实压成可执行规则候选，需要用户显式选择模型服务商、填写模型名并配置 API Key（不预设任何厂商）。',
    deps: '在工作台「自动整理 → 模型归纳设置」选择服务商、填写模型名与 API Key（或设置所选服务商的环境变量 / distillKeyPath）；自动模式另需开启 autoDistill / distillDaily。',
    impact: '关闭后不能手动归纳，自动归纳也不会运行；已有规则与候选文件保留。',
    reloadNote: '工具注册立即生效；自动归纳开关可在「自动整理 → 模型归纳设置」里改，保存后即时生效；YAML 里的 autoDistill / distillDaily 只在启动时读取。' },

  // ── 个人记录 10 ─────────────────────────────────────────────
  { tool: 'mem_diary', group: 'personal', name: '日记', purpose: '往日记里追加一段第一人称记录（diary/<日期>.md）。',
    deps: '写入 diary/，不依赖模型。', impact: '关闭后不能写日记；已有日记保留，导出/搜索仍可读。' },
  { tool: 'mem_letter', group: 'personal', name: '信件抽屉', purpose: '写信、列信、读信（letters/）。',
    deps: '写入 letters/。', impact: '关闭后不能写信/翻信；已有信件保留。' },
  { tool: 'mem_poem', group: 'personal', name: '拼诗', purpose: '用某天的原话拼一首打油诗，只摘不改字。',
    deps: '依赖原文轨 raw/。', impact: '关闭后不能拼诗；原文轨不受影响。' },
  { tool: 'mem_mood', group: 'personal', name: '情绪仪表', purpose: '记录八维情绪与亲近度，随时间衰减。',
    deps: '写入 mood.json。', impact: '关闭后不再读写情绪；已有 mood.json 保留。' },
  { tool: 'mem_mark', group: 'personal', name: '里程碑', purpose: '钉一个永不衰减的里程碑（marks.jsonl）。',
    deps: '写入 marks.jsonl。', impact: '关闭后不能新增里程碑；已有里程碑保留。' },
  { tool: 'mem_days', group: 'personal', name: '日子计数', purpose: '看一起过了多少天、多少原话 / 事实 / 里程碑。',
    deps: '只读统计。', impact: '关闭后不提供这项统计；数据不变。' },
  { tool: 'mem_greet', group: 'personal', name: '问候', purpose: '按钟点和心情说一句本地模板问候。',
    deps: '可选读取 mood.json。', impact: '关闭后不提供问候；不影响其它功能。' },
  { tool: 'mem_night', group: 'personal', name: '晚安曲', purpose: '从当天原话里挑一句，配一句晚安。',
    deps: '依赖原文轨与可选情绪。', impact: '关闭后不提供晚安曲；原话不删。' },
  { tool: 'mem_fridge', group: 'personal', name: '冰箱贴', purpose: '抽一句三天前说过的旧话。',
    deps: '依赖原文轨。', impact: '关闭后不提供旧话抽取；原话不删。' },
  { tool: 'mem_anniv', group: 'personal', name: '纪念日', purpose: '从里程碑里认纪念日，或新增纪念日。',
    deps: '写入 marks.jsonl。', impact: '关闭后不能新增纪念日；已有里程碑保留。' },

  // ── 实验功能 4 ──────────────────────────────────────────────
  { tool: 'mem_source_status', group: 'experimental', name: '源库状态', purpose: '只读查看 billion-context 源库与 trace 状态。',
    deps: '只读本机 bili index.db（默认路径或 biliDbPath）。', impact: '关闭后不能查看源库状态；不影响核心记忆。' },
  { tool: 'mem_source_link', group: 'experimental', name: '源链接对齐', purpose: '把原话轨与 billion-context 文本组只读对齐，写入 trace/。',
    deps: '需要本机 bili 源库；apply:true 才会写 trace/。', impact: '关闭后不能做源链接导入；已有 trace/ 保留。' },
  { tool: 'mem_trace', group: 'experimental', name: '引用追踪', purpose: '按 rid / uid / msg_id 查 trace/ 里的链接与块。',
    deps: '依赖 trace/（由「源链接对齐」生成）。', impact: '关闭后不能追踪引用；trace/ 保留。' },
  { tool: 'mem_shadow_report', group: 'experimental', name: 'shadow 观察报告', purpose: '只读汇总 shadow-run 观察记录。',
    deps: '需要配置 shadow:true 并重载后才会产生观察记录。', impact: '关闭后不能读 shadow 报告；已有 trace/shadow.jsonl 保留。',
    reloadNote: '工具注册立即生效；旁听开关 shadow 只在启动时挂载，修改后需重载宿主。' },
])

export const MODULE_BY_TOOL = new Map(WB_MODULES.map((m) => [m.tool, m]))
export const MODULE_TOOLS = Object.freeze(WB_MODULES.map((m) => m.tool))

/** 极简 HTML 转义（仅用于本文件内少量服务端文本输出，页面数据一律 JSON + textContent）。 */
export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
}

/** 允许从本地工作台读取的静态资源白名单（防止 ../ 穿越与任意文件读取）。 */
export const UI_ASSETS = Object.freeze({
  '/ui/workbench.html': 'workbench.html',
  '/ui/workbench.css': 'workbench.css',
  '/ui/workbench.js': 'workbench.js',
})

function sendJson(res, status, obj) {
  if (res.headersSent || res.writableEnded) return
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...SEC_HEADERS,
  })
  res.end(body)
}

function sendText(res, status, text, ct = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': ct, 'cache-control': 'no-store', ...SEC_HEADERS })
  res.end(text)
}

/** 读请求体（上限 64KB），返回解析后的 JSON 对象；非法 JSON 返回 {}。 */
function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let done = false
    let tooLarge = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    req.on('data', (c) => {
      if (tooLarge) return
      size += c.length
      // 超限：不再缓存，把剩余字节丢弃（不立刻 destroy，否则客户端读不到 413），等 end 后由调用方回 413。
      if (size > limit) { tooLarge = true; chunks.length = 0; finish({ __tooLarge: true }); return }
      chunks.push(c)
    })
    req.on('end', () => {
      if (tooLarge) { finish({ __tooLarge: true }); return }
      try {
        const txt = Buffer.concat(chunks).toString('utf8')
        const o = txt ? JSON.parse(txt) : {}
        finish(o && typeof o === 'object' && !Array.isArray(o) ? o : {})
      } catch { finish({}) }
    })
    req.on('error', () => finish({}))
    req.on('aborted', () => finish({}))
  })
}

/**
 * Host 头白名单（防 DNS rebinding）：只接受本机回环主机名。
 * 浏览器把 evil.example 解析到 127.0.0.1 时，请求里的 Host 仍是 evil.example，据此拒绝。
 */
export function isLoopbackHostHeader(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase()
  if (!h) return false
  // 去掉端口（IPv6 用 [::1]:port 形式）
  let host = h
  if (h.startsWith('[')) {
    const end = h.indexOf(']')
    if (end < 0) return false
    host = h.slice(0, end + 1)
    const rest = h.slice(end + 1)
    if (rest && !/^:\d{1,5}$/.test(rest)) return false
  } else {
    const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(h)
    if (!m) return false
    host = m[1]
  }
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
}

/**
 * 变更请求防跨站：必须带 x-wb-request: 1；带 Origin 时必须指向本机回环，
 * 且 Origin 的 host:port 必须与本请求的 Host 头一致——别的本机端口/页面不能代写。
 */
export function isTrustedMutation(req) {
  const h = req.headers || {}
  if (String(h['x-wb-request'] || '') !== '1') return false
  const origin = String(h.origin || '')
  if (!origin) return true
  let u
  try { u = new URL(origin) } catch { return false }
  if (u.protocol !== 'http:') return false
  const hn = u.hostname.toLowerCase()
  if (!(hn === '127.0.0.1' || hn === 'localhost' || hn === '[::1]' || hn === '::1')) return false
  const hostHdr = String(h.host || '').toLowerCase()
  if (!hostHdr) return false
  const originPort = u.port || '80'
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostHdr)
  const hostPort = (m && m[2]) || '80'
  return originPort === hostPort
}

/** POST 只接受 JSON（fetch 前端发 application/json）。跨站「简单请求」只能发 text/plain / 表单，直接 415。 */
function isJsonContentType(req) {
  const ct = String((req.headers || {})['content-type'] || '').toLowerCase()
  return ct.split(';')[0].trim() === 'application/json'
}

/**
 * 创建本地工作台请求处理器。
 * opts 全部由 index.js 注入；handle(req,res,url,q) 返回 true 表示已处理。
 */
export function createWorkbench(opts) {
  const {
    uiDir, readFileAsset, existsAsset,
    meta, overview, echo, modules, setModule,
    rawList, rawDetail, factsList, factDetail, graph, rings,
    organize, storage, indexStatus, indexRebuild,
    backupCreate, backupList, restorePlan, restoreDo,
    importList, importPlan, importDo,
    exportDo, exportList,
    injectionStats, injectionStatsToggle,
    recallReceipts, recallFeedback, recallClear,
    distillGet, distillSave, distillTest, distillClear,
    compressionGet, compressionToggle,
    semanticGet, semanticPrepare, semanticClean,
    organizeCandidates, organizeReflect, organizeDistill, organizePromote, organizeUndo,
  } = opts

  async function handle(req, res, url, q) {
    const r = await route(req, res, url, q)
    return r !== false
  }

  async function route(req, res, url, q) {
    const method = String(req.method || 'GET').toUpperCase()

    // ── Host 白名单（防 DNS rebinding）：服务只绑 127.0.0.1，但浏览器把外部域名解析到 127.0.0.1 后
    //    仍会带上 Host: evil.example 并同源读取响应。这里对工作台所有路径统一拒绝非回环 Host。
    if (!isLoopbackHostHeader((req.headers || {}).host)) {
      sendJson(res, 403, { ok: false, error: '请求被拒绝：Host 不是本机回环地址' })
      return true
    }

    // ── 静态工作台资源（精确白名单） ──
    if (url === '/ui' || url === '/ui/') {
      if (method !== 'GET' && method !== 'HEAD') { sendText(res, 405, 'method not allowed'); return true }
      serveAsset(res, '/ui/workbench.html', uiDir, readFileAsset, existsAsset)
      return true
    }
    if (UI_ASSETS[url]) {
      if (method !== 'GET' && method !== 'HEAD') { sendText(res, 405, 'method not allowed'); return true }
      serveAsset(res, url, uiDir, readFileAsset, existsAsset)
      return true
    }
    if (url.startsWith('/ui/')) {
      sendText(res, 404, 'not found')
      return true
    }

    // ── API ──
    if (!url.startsWith('/api/wb/')) return false
    const api = url.slice('/api/wb/'.length)
    try {
      if (method === 'GET') {
        switch (api) {
          case 'meta': return sendJson(res, 200, { ok: true, ...(await meta()) })
          case 'overview': return sendJson(res, 200, { ok: true, ...(await overview()) })
          // 旧日回声：只读，从公开可见原话里随机取一条（私密/隔离永不返回）
          case 'echo': return sendJson(res, 200, { ok: true, ...(await echo(q)) })
          case 'modules': return sendJson(res, 200, { ok: true, ...(await modules()) })
          case 'raw': return sendJson(res, 200, { ok: true, ...(await rawList(q)) })
          case 'raw/detail': return sendJson(res, 200, { ok: true, ...(await rawDetail(q)) })
          case 'facts': return sendJson(res, 200, { ok: true, ...(await factsList(q)) })
          case 'facts/detail': return sendJson(res, 200, { ok: true, ...(await factDetail(q)) })
          case 'graph': return sendJson(res, 200, { ok: true, ...(await graph(q)) })
          // 记忆年轮：只为可视化返回可见记录。旧记录不可见/私密时不离开进程。
          case 'rings': return sendJson(res, 200, { ok: true, ...(await rings(q)) })
          // 最近回忆记录：只读，最新在前；私密/隔离快照默认隐藏（需显式 include_private=1）
          case 'recall/receipts': return sendJson(res, 200, { ok: true, ...(await recallReceipts(q)) })
          // 自动注入占用 / 召回概览（实验功能）：只读聚合数字，无正文/查询/id；enabled/reloadRequired/coreLocked 说明采样状态
          case 'injection-stats': return sendJson(res, 200, { ok: true, ...(injectionStats ? await injectionStats(q) : { sampled: false, enabled: false, coreLocked: false, reloadRequired: false }) })
          case 'organize': return sendJson(res, 200, { ok: true, ...(await organize()) })
          case 'organize/candidates': return sendJson(res, 200, { ok: true, ...(await organizeCandidates()) })
          case 'storage': return sendJson(res, 200, { ok: true, ...(await storage()) })
          case 'backups': return sendJson(res, 200, { ok: true, backups: await backupList() })
          case 'imports': return sendJson(res, 200, { ok: true, ...(await importList()) })
          case 'exports': return sendJson(res, 200, { ok: true, exports: await exportList() })
          case 'index': return sendJson(res, 200, { ok: true, ...(await indexStatus()) })
          // 模型归纳设置：只返回非秘密状态（configured/source/provider/model/baseUrl），绝不含 Key 明文或密文
          case 'distill': return sendJson(res, 200, { ok: true, ...(await distillGet()) })
          // 对话压缩（owner 引擎）：只返回真实状态与统计，不含任何原文/摘要/密钥
          case 'compression': return sendJson(res, 200, { ok: true, ...(await compressionGet()) })
          case 'semantic': return sendJson(res, 200, { ok: true, ...(await semanticGet()) })
          default: return sendJson(res, 404, { ok: false, error: `未知接口：${api}` })
        }
      }
      if (method === 'POST') {
        if (!isTrustedMutation(req)) return sendJson(res, 403, { ok: false, error: '请求被拒绝：缺少本地工作台请求头或来源不可信' })
        if (!isJsonContentType(req)) return sendJson(res, 415, { ok: false, error: '请求被拒绝：POST 只接受 application/json' })
        const body = await readJsonBody(req)
        if (body.__tooLarge) return sendJson(res, 413, { ok: false, error: '请求体过大' })
        switch (api) {
          case 'modules': return sendJson(res, 200, await setModule(body))
          case 'backup': return sendJson(res, 200, await backupCreate(body))
          case 'restore/plan': return sendJson(res, 200, await restorePlan(body))
          case 'restore': return sendJson(res, 200, await restoreDo(body))
          case 'import/plan': return sendJson(res, 200, await importPlan(body))
          case 'import': return sendJson(res, 200, await importDo(body))
          case 'export': return sendJson(res, 200, await exportDo(body))
          case 'index/rebuild': return sendJson(res, 200, await indexRebuild(body))
          // 模型归纳设置：保存（留空 key = 不改）/ 测试连接 / 清除工作台保存的 Key
          case 'distill/save': return sendJson(res, 200, await distillSave(body))
          case 'distill/test': return sendJson(res, 200, await distillTest(body))
          case 'distill/clear': return sendJson(res, 200, await distillClear(body))
          // 对话压缩启停（写 workbench-config.json；座位在启动时注册 → 重启 DSH 后生效）
          case 'compression/toggle': return sendJson(res, 200, await compressionToggle(body))
          // 自动注入占用统计开关（实验功能；写 workbench-config.json；启动时读取 → 返回 reloadRequired，不即时假装生效，不删旧样本）
          case 'injection-stats/toggle': return sendJson(res, 200, injectionStatsToggle ? await injectionStatsToggle(body) : { ok: false, code: 'unavailable', error: '统计开关不可用' })
          case 'semantic/prepare': return sendJson(res, 200, await semanticPrepare(body))
          case 'semantic/clean': return sendJson(res, 200, await semanticClean(body))
          // 自动整理页的真实动作：本地反思 / 手动模型归纳 / 候选升格 / 候选撤销（都落到真实工具与文件）
          case 'organize/reflect': return sendJson(res, 200, await organizeReflect(body))
          case 'organize/distill': return sendJson(res, 200, await organizeDistill(body))
          case 'organize/promote': return sendJson(res, 200, await organizePromote(body))
          case 'organize/undo': return sendJson(res, 200, await organizeUndo(body))
          // 最近回忆记录：一键「帮上忙了 / 没用 / 撤回」与清空回执（复用 facts-usage.json 计数与重排）
          case 'recall/feedback': return sendJson(res, 200, await recallFeedback(body))
          case 'recall/clear': return sendJson(res, 200, await recallClear(body))
          default: return sendJson(res, 404, { ok: false, error: `未知接口：${api}` })
        }
      }
      return sendJson(res, 405, { ok: false, error: '不支持的请求方法' })
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: String((e && e.message) || e || '内部错误').slice(0, 300) })
    }
  }

  return { handle }
}

function serveAsset(res, url, uiDir, readFileAsset, existsAsset) {
  const rel = UI_ASSETS[url]
  if (!rel || rel.includes('..') || rel.includes('/') || rel.includes('\\')) { sendText(res, 404, 'not found'); return true }
  if (typeof existsAsset === 'function' && !existsAsset(uiDir, rel)) { sendText(res, 404, 'not found'); return true }
  let buf
  try { buf = readFileAsset(uiDir, rel) } catch { sendText(res, 404, 'not found'); return true }
  const ext = rel.slice(rel.lastIndexOf('.'))
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
    ...SEC_HEADERS,
  })
  res.end(buf)
  return true
}
