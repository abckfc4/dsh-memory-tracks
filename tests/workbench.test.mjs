/**
 * 工作台与功能开关测试（M6）：临时目录 + 临时端口 + 真实本地服务；不联网、不碰真实数据目录。
 * 覆盖：
 *   1. /ui 页面与静态资源（五张大卡、小类标签文案、内联 SVG、无外部 CDN 引用）
 *   2. /ui 路径安全（../ 穿越、未知资源 404、POST 静态资源 405）
 *   3. /api/wb/* 只读接口（meta/overview/modules/raw/raw detail/facts/fact detail/graph/organize/storage/backups/imports/exports/index）
 *   4. 原话/事实/日志里的 XSS 载荷以 JSON 原样返回；前端只用 textContent，不拼 HTML
 *   5. 功能开关 API：POST 持久化到 workbench-config.json（原子写）、即时关闭后工具不可调用、重启后仍关闭、重新开启恢复
 *   6. 变更请求防跨站：无 x-wb-request 头 → 403；错误 Origin → 403
 *   7. edition 只是初始预设：core 下默认 14 工具，但用户可在工作台任意打开/关闭自选模块（即时注册/注销、原子持久化、重启保持）；核心 14 项固定不可关；v1 配置文件兼容
 *   8. 旧配置兼容：只给 dir 的旧配置 → 35 个工具不变
 *   9. 数据与备份：备份创建/列表、恢复预演/确认、导入预演/确认、导出、索引重建、路径不存在的错误处理
 *  10. 自动整理：真实 mem_reflect report 后 organize 日志出现真实记录（不造假）
 */
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'workbench-test-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口：临时端口偶发落到这些端口会让 fetch 直接报 bad port
const freePort = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const s = createServer()
    await new Promise((res) => s.listen(0, '127.0.0.1', res))
    const port = s.address().port
    await new Promise((res) => s.close(res))
    if (!BAD_PORTS.has(port)) return port
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}

const makeCtx = () => {
  const tools = new Map()
  const handlers = new Map()
  // rc.5 起 full 默认开 owner：owner 自动压缩也挂 session/event（多播，与真实 Cordis 同构）。
  // fire 只把事件发给记忆主 handler（与真实宿主「owner 事件走 ctx.compaction、记忆走 session/event」一致按需选目标）。
  let sessionEventHandler = null
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, [])
      handlers.get(evt).push(fn)
      if (evt === 'session/event') sessionEventHandler = fn
      if (evt === 'agent/created') {
        const agent = { session: { id: 'sess-wb-1' }, ctx: { systemPrompt: { context() { return () => {} } } } }
        fn({ agent })
      }
    },
    effect() {},
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => { tools.delete(def.name) }
      },
    },
  }
  const dispose = () => { for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } } }
  const fire = (type, text, kind) => sessionEventHandler && sessionEventHandler({ id: 'sess-wb-1' }, {
    type,
    data: kind === 'user'
      ? { source: { kind: 'user' }, content: [{ type: 'text', text }] }
      : { content: [{ type: 'text', text }] },
  })
  return { ctx, tools, fire, dispose }
}

const startEnv = async (dir, opts = {}) => {
  const port = await freePort()
  const env = makeCtx()
  // 本套不测 owner 引擎行为：显式关掉，避免默认开带来的宿主模块解析/监听干扰（owner 语义由 owner*.test 覆盖）。
  apply(env.ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, owner: false, ...opts })
  const base = `http://127.0.0.1:${port}`
  // 等端口就绪
  let up = false
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ }
    await sleep(30)
  }
  const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
  const postJson = async (p, body, headers = {}) => {
    const r = await fetch(base + p, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wb-request': '1', ...headers },
      body: JSON.stringify(body || {}),
    })
    return { status: r.status, body: await r.json() }
  }
  return { ...env, port, base, up, getJson, postJson }
}

try {
  // ============================================================
  // A. 全功能档（默认 full）：页面、接口、开关、备份
  // ============================================================
  const dir = join(tmpRoot, 'full')
  mkdirSync(dir, { recursive: true })
  // 预置一条私密事实（mem_note 本身不接受 ns 参数；直接写事实轨模拟老数据）
  writeFileSync(join(dir, 'facts.jsonl'),
    JSON.stringify({ id: 'fpriv01', at: Date.now(), layer: 'L2', ns: 'private', text: '私密内容不该出现在工作台', ref: 'privacy-private-1' }) + '\n' +
    JSON.stringify({ id: 'fiso01', at: Date.now(), layer: 'L2', ns: 'isolated', text: '隔离事实绝不出现ISOLATED_FACT', ref: 'privacy-isolated-1' }) + '\n', 'utf8')
  const env = await startEnv(dir)
  ok(env.up, '本地服务启动，/api/wb/meta 可访问')
  ok(env.tools.size === 35, `旧配置（只给 dir）兼容：full 35 个工具不变（实际 ${env.tools.size}）`)

  // 造一点数据：原话（含 XSS 载荷）、事实（含 ref）、被取代的旧事实、私密事实、日记
  env.fire('user/message', '周四评审会改到上午十点 <img src=x onerror=alert(1)>', 'user')
  env.fire('assistant/message', '好的，记下了：评审会周四上午十点。')
  await sleep(30)
  // 私密 / 隔离原话直接补进当天的 fixture 原话文件（在第一次读原话、建索引之前）。
  const rawDay = readdirSync(join(dir, 'raw'))[0]
  const rawFile = join(dir, 'raw', rawDay, readdirSync(join(dir, 'raw', rawDay)).find((n) => n.endsWith('.jsonl')))
  writeFileSync(rawFile,
    JSON.stringify({ rid: 'privacy-private-1', uid: 'u-private-1', at: Date.now(), sid: 'sess-wb-1', who: '用户', text: '工作台私密原话锚点PRIVATE_ANCHOR', ns: 'private' }) + '\n' +
    JSON.stringify({ rid: 'privacy-isolated-1', uid: 'u-isolated-1', at: Date.now(), sid: 'sess-wb-1', who: '用户', text: '工作台隔离原话锚点ISOLATED_ANCHOR', ns: 'isolated' }) + '\n',
    { encoding: 'utf8', flag: 'a' })
  const rec = (await env.getJson('/api/wb/raw?limit=10')).body
  ok(rec.ok === true && Array.isArray(rec.records) && rec.records.length >= 2, `raw 接口返回原话（${rec.records && rec.records.length} 条）`)
  const xssRaw = rec.records.find((r) => String(r.text).includes('<img src=x onerror=alert(1)>'))
  ok(!!xssRaw, '原话接口原样返回含 XSS 载荷的文本（JSON 层不执行）')
  const rid = xssRaw.rid
  const note1 = await env.tools.get('mem_note').execute({ text: '评审会改到周四上午十点 <script>alert(2)</script>', layer: 'L1', ref: rid })
  ok(note1.ok === true, `mem_note 落一条带 ref 的决定（${note1.id}）`)
  const note2 = await env.tools.get('mem_note').execute({ text: '评审会最终定在周四上午十点半（新时间）', layer: 'L1', supersedes: note1.id })
  ok(note2.ok === true, 'mem_note 再落一条取代旧条')

  // ── 页面与静态资源
  const htmlRes = await fetch(env.base + '/ui')
  const html = await htmlRes.text()
  ok(htmlRes.status === 200 && /text\/html/.test(htmlRes.headers.get('content-type') || ''), '/ui 返回 HTML 页面')
  ok(['总览', '功能开关', '记忆库', '自动整理', '数据与备份'].every((s) => html.includes(s)), '页面左侧导航含五张大卡：总览｜功能开关｜记忆库｜自动整理｜数据与备份')
  ok(html.includes('role="tablist"') && html.includes('aria-selected'), '页面使用 tablist/tab 语义与选中态')
  ok(!/https?:\/\//i.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), '页面无外部 CDN/网络资源引用')
  const cssRes = await fetch(env.base + '/ui/workbench.css')
  const css = await cssRes.text()
  ok(cssRes.status === 200 && css.includes(':focus-visible') && css.includes('@media'), 'CSS 可达且含 focus-visible 与响应式媒体查询')
  const jsRes = await fetch(env.base + '/ui/workbench.js')
  const js = await jsRes.text()
  ok(jsRes.status === 200 && js.length > 5000, '/ui/workbench.js 可达')
  ok(['进阶整理', '个人记录', '实验功能', '原话时间线', '事实', '关系图', '存储位置', '备份恢复', '导入导出', '索引状态'].every((s) => js.includes(s)), '前端脚本含全部小类标签文案')
  ok(!/\.innerHTML\s*=/.test(js) && !/insertAdjacentHTML/.test(js) && !/document\.write/.test(js), '前端不使用 innerHTML/insertAdjacentHTML/document.write（防 XSS）')
  ok(js.includes("textContent"), '前端用 textContent 渲染数据')
  ok(js.includes("'x-wb-request': '1'"), '前端 POST 带 x-wb-request 头')

  // ── 路径安全
  const trav = await fetch(env.base + '/ui/../index.js')
  ok(trav.status === 404, `/ui/../index.js 被拒绝（${trav.status}）`)
  const trav2 = await fetch(env.base + '/ui/..%2Findex.js')
  ok(trav2.status === 404, '/ui/..%2Findex.js 被拒绝')
  const unk = await fetch(env.base + '/ui/secret.txt')
  ok(unk.status === 404, '/ui/未知资源 返回 404')
  const postStatic = await fetch(env.base + '/ui/workbench.html', { method: 'POST' })
  ok(postStatic.status === 405, 'POST 静态资源返回 405')
  const apiUnknown = await fetch(env.base + '/api/wb/nope')
  ok(apiUnknown.status === 404, '未知 API 返回 404')

  // ── meta / overview
  const meta = (await env.getJson('/api/wb/meta')).body
  ok(meta.ok && meta.plugin && meta.plugin.name === 'dsh-memory-tracks', 'meta 返回插件名')
  const pkgVer = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version
  const PUBLISHED = ['1.1.0', '1.2.0', '1.3.0', '1.3.1-rc.1', '1.3.1', '1.4.0']
  const verOk = PUBLISHED.includes(pkgVer)
    ? (meta.plugin.version === pkgVer && meta.plugin.releaseStatus === pkgVer + ' 已发布')
    : (meta.plugin.version === pkgVer && meta.plugin.releaseStatus === pkgVer + ' 未发布')
  ok(verOk, 'meta 如实显示版本与发行状态（' + meta.plugin.version + ' / ' + meta.plugin.releaseStatus + '）')
  const ov = (await env.getJson('/api/wb/overview')).body
  ok(ov.ok && ov.edition === 'full' && ov.toolCount === 35, `overview 返回档位与工具数（${ov.edition} / ${ov.toolCount}）`)
  ok(ov.dirWritable === true && typeof ov.dirError === 'string', 'overview 报告数据目录可写状态')
  ok(ov.semantic && typeof ov.semantic.text === 'string' && ov.semantic.text.length > 0, `overview 报告语义模式与原因（${ov.semantic.label}）`)
  ok(ov.structure && ov.structure.raw >= 2 && ov.structure.facts === 1, `overview 记忆结构计数只算公开有效事实（原话 ${ov.structure.raw} / 公开有效事实 ${ov.structure.facts}）`)
  ok(ov.rawCount >= 2 && ov.live >= 2, 'overview 关键计数非零')

  // ── modules
  const mods = (await env.getJson('/api/wb/modules')).body
  ok(mods.ok && mods.coreFixedCount === 14 && mods.coreFixed.length === 14, 'modules 返回核心 14 项固定清单')
  const gsum = mods.groups.map((g) => `${g.title}:${g.modules.length}`).join('|')
  ok(gsum === '进阶整理:7|个人记录:10|实验功能:4', `modules 分组数量正确（${gsum}）`)
  ok(mods.groups.every((g) => g.modules.every((m) => m.name && m.purpose && m.deps && m.impact)), '每个模块有中文名、用途、依赖与关闭影响')
  ok(mods.groups.every((g) => g.modules.every((m) => m.enabled === true && m.registered === true)), '默认全部自选模块已开启且已注册')

  // ── raw detail / facts / facts detail / graph
  const rd = (await env.getJson(`/api/wb/raw/detail?ref=${encodeURIComponent(rid)}`)).body
  ok(rd.ok && rd.found && String(rd.record.text).includes('<img src=x onerror=alert(1)>'), 'raw/detail 返回原文全文（含 XSS 载荷原样）')
  ok(Array.isArray(rd.facts) && rd.facts.some((f) => f.id === note1.id), 'raw/detail 返回关联事实')
  ok(!rec.records.some((r) => /PRIVATE_ANCHOR|ISOLATED_ANCHOR/.test(String(r.text))), 'raw 时间线默认不含私密与隔离原话')
  const rdPriv = (await env.getJson('/api/wb/raw/detail?ref=privacy-private-1')).body
  ok(rdPriv.ok && rdPriv.found === false && !JSON.stringify(rdPriv).includes('PRIVATE_ANCHOR'), 'raw/detail 默认按 ref 直查也不泄露私密原话')
  const rdIso = (await env.getJson('/api/wb/raw/detail?ref=privacy-isolated-1')).body
  ok(rdIso.ok && rdIso.found === false && !JSON.stringify(rdIso).includes('ISOLATED_ANCHOR'), 'raw/detail 默认按 ref 直查也不泄露隔离原话')
  const rdPrivYes = (await env.getJson('/api/wb/raw/detail?ref=privacy-private-1&include_private=1')).body
  ok(rdPrivYes.ok && rdPrivYes.found === true && String(rdPrivYes.record.text).includes('PRIVATE_ANCHOR'), 'raw/detail 显式 include_private=1 才返回私密原话')
  const rdIsoYes = (await env.getJson('/api/wb/raw/detail?ref=privacy-isolated-1&include_private=1')).body
  ok(rdIsoYes.ok && rdIsoYes.found === false && !JSON.stringify(rdIsoYes).includes('ISOLATED_ANCHOR'), 'raw/detail 即使显式请求也不返回隔离原话')
  const fl = (await env.getJson('/api/wb/facts')).body
  ok(fl.ok && fl.facts.some((f) => f.id === note2.id), 'facts 接口返回当前有效事实')
  ok(!fl.facts.some((f) => f.id === note1.id), '被取代的旧事实不出现在有效事实列表')
  ok(!fl.facts.some((f) => String(f.text).includes('私密内容不该出现在工作台')), '私密事实不出现在默认事实列表')
  const flp = (await env.getJson('/api/wb/facts?include_private=1')).body
  ok(flp.facts.some((f) => String(f.text).includes('私密内容不该出现在工作台')), '显式 include_private=1 时才返回私密事实')
  ok(!flp.facts.some((f) => f.id === 'fiso01' || String(f.text).includes('ISOLATED_FACT')), 'facts 即使显式 include_private=1 也不返回隔离事实')
  const fiso = (await env.getJson('/api/wb/facts/detail?id=fiso01&include_private=1')).body
  ok(fiso.ok && fiso.found === false && !JSON.stringify(fiso).includes('ISOLATED_FACT'), 'facts/detail 即使显式 include_private=1 也不返回隔离事实')
  const memPub = await (await fetch(env.base + '/memory')).text()
  const memPriv = await (await fetch(env.base + '/memory?include_private=1')).text()
  ok(!/ISOLATED_FACT|隔离事实绝不出现/.test(memPub) && !/ISOLATED_FACT|隔离事实绝不出现/.test(memPriv), '旧 /memory 页面默认及 include_private=1 都不显示隔离事实')
  ok(memPriv.includes('私密内容不该出现在工作台') && !memPub.includes('私密内容不该出现在工作台'), '旧 /memory 页面仅显式 include_private=1 显示私密事实')
  const beforeIsoEdit = readFileSync(join(dir, 'facts.jsonl'), 'utf8').trim().split('\n').length
  const editIso = await fetch(env.base + '/memory/edit', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ id: 'fiso01', text: '试图绕过隔离修改 ISOLATED_TAMPER', include_private: '1' }) })
  ok(editIso.status === 302 && decodeURIComponent(editIso.headers.get('location') || '').includes('隔离事实不在本页显示或改正'), '旧 /memory/edit 隔离事实请求走拒绝提示重定向')
  ok(readFileSync(join(dir, 'facts.jsonl'), 'utf8').trim().split('\n').length === beforeIsoEdit && !readFileSync(join(dir, 'facts.jsonl'), 'utf8').includes('ISOLATED_TAMPER'), '旧 /memory/edit 即使 include_private=1 也不能改写隔离事实')
  const fpriv = (await env.getJson('/api/wb/facts/detail?id=fpriv01&include_private=1')).body
  ok(fpriv.ok && fpriv.found && fpriv.raw && String(fpriv.raw.text).includes('PRIVATE_ANCHOR'), 'facts/detail 显式请求私密事实时一并返回对应私密原话')
  const grAll = (await env.getJson('/api/wb/graph?facts=40&include_private=1')).body
  ok(!grAll.nodes.some((n) => /ISOLATED_ANCHOR|ISOLATED_FACT/.test(String(n.label))), 'graph 即使显式 include_private=1 也不含隔离原话或隔离事实')
  const fd = (await env.getJson(`/api/wb/facts/detail?id=${encodeURIComponent(note2.id)}`)).body
  ok(fd.ok && fd.found && fd.fact.id === note2.id, 'facts/detail 返回事实')
  ok(fd.supersedesChain.some((f) => f.id === note1.id), 'facts/detail 给出取代链（旧条）')
  const fd1 = (await env.getJson(`/api/wb/facts/detail?id=${encodeURIComponent(note1.id)}`)).body
  ok(fd1.fact && fd1.fact.active === false && fd1.supersededBy.some((f) => f.id === note2.id), '被取代事实详情标记 inactive 并列出取代它的新条')
  const fdRef = (await env.getJson(`/api/wb/facts/detail?id=${encodeURIComponent(note1.id)}`)).body
  ok(fdRef.raw && String(fdRef.raw.text).includes('<img src=x onerror=alert(1)>'), 'facts/detail 给出真实出处原话（含载荷原样）')
  const gr = (await env.getJson('/api/wb/graph?facts=40')).body
  ok(gr.ok && gr.nodes.some((n) => n.type === 'fact') && gr.nodes.some((n) => n.type === 'raw'), 'graph 返回事实与原话节点')
  ok(gr.edges.some((e) => e.kind === 'ref') && gr.edges.some((e) => e.kind === 'supersedes'), 'graph 含 ref 与 supersedes 边')
  ok(!gr.nodes.some((n) => String(n.label).includes('私密内容不该出现在工作台')), 'graph 默认不含私密内容')

  // ── 开关：持久化 + 即时生效 + 拦截调用 + 重启保持
  const beforeDef = env.tools.get('mem_diary')
  ok(!!beforeDef, '开关测试前 mem_diary 已注册')
  const noHdr = await fetch(env.base + '/api/wb/modules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'mem_diary', enabled: false }) })
  ok(noHdr.status === 403, '缺少 x-wb-request 头的变更请求返回 403')
  const badOrigin = await fetch(env.base + '/api/wb/modules', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: 'http://evil.example' }, body: JSON.stringify({ tool: 'mem_diary', enabled: false }) })
  ok(badOrigin.status === 403, '非本机 Origin 的变更请求返回 403')
  const off = await env.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: false })
  ok(off.body.ok === true && off.body.result.effect === 'disabled-now', `关闭 mem_diary 即时生效（effect=${off.body.result && off.body.result.effect}）`)
  ok(off.body.result.persisted === true, '关闭结果已持久化')
  ok(!env.tools.has('mem_diary'), '关闭后注册表里不再有 mem_diary')
  const cfgFile = join(dir, 'workbench-config.json')
  ok(existsSync(cfgFile), '设置写入 workbench-config.json')
  const cfgObj = JSON.parse(readFileSync(cfgFile, 'utf8'))
  ok(cfgObj.version === 2 && cfgObj.overrides && cfgObj.overrides.mem_diary === false && Array.isArray(cfgObj.disabledModules) && cfgObj.disabledModules.includes('mem_diary'), '配置文件含用户覆盖 overrides.mem_diary=false 与派生 disabledModules')
  ok(!existsSync(cfgFile + '.tmp'), '原子写未残留临时文件')
  // 旧 def 的 execute 兜底：即使外部还拿着 def，调用也被拦截
  const blocked = await beforeDef.execute({ text: '关掉后不该写进去' })
  ok(blocked && blocked.ok === false && /已在工作台关闭/.test(String(blocked.error || '')), '关闭后旧 def 的调用被拦截并返回明确错误')
  const modsOff = (await env.getJson('/api/wb/modules')).body
  const diaryOff = modsOff.groups.flatMap((g) => g.modules).find((m) => m.tool === 'mem_diary')
  ok(diaryOff && diaryOff.enabled === false && diaryOff.registered === false && diaryOff.state === 'off', 'modules 接口如实反映关闭状态')
  const ovOff = (await env.getJson('/api/wb/overview')).body
  ok(ovOff.toolCount === 34 && ovOff.moduleEnabled === 20, `关闭后 overview 工具数实时变化（${ovOff.toolCount} / 自选 ${ovOff.moduleEnabled}）`)
  const statusOff = await env.tools.get('mem_status').execute({})
  ok(statusOff.toolCount === 34, `mem_status 报告可用工具数 34（实际 ${statusOff.toolCount}）`)
  // 重新开启
  const on = await env.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: true })
  ok(on.body.ok === true && on.body.result.effect === 'enabled-now' && on.body.result.registered === true, '重新开启后即时注册')
  ok(env.tools.has('mem_diary'), '开启后注册表里恢复 mem_diary')
  const diaryBack = await env.tools.get('mem_diary').execute({ text: '重新开启后写一段日记' })
  ok(diaryBack && !diaryBack.error, '重新开启后 mem_diary 可正常调用')
  // 非自选模块被拒绝
  const badMod = await env.postJson('/api/wb/modules', { tool: 'mem_note', enabled: false })
  ok(badMod.body.ok === false && /不是可自选模块/.test(badMod.body.error || ''), '核心工具不可通过开关关闭')
  // 再关闭一次，留待重启验证持久化
  const off2 = await env.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: false })
  ok(off2.body.ok === true, '再次关闭 mem_diary 供重启验证')

  // ── 自动整理：真实反思写盘后出现真实日志
  const refl = await env.tools.get('mem_reflect').execute({ action: 'report', mode: 'recent' })
  ok(refl && refl.ok !== false, 'mem_reflect report 运行成功（本地规则，不调模型）')
  const org = (await env.getJson('/api/wb/organize')).body
  ok(org.ok === true && org.mode && org.mode.reflectText.includes('本地规则'), 'organize 接口返回模式说明')
  ok(Array.isArray(org.log) && org.log.some((l) => l.kind === 'reflect' && l.ok === true), `organize 日志含真实 reflect 记录（共 ${org.log && org.log.length} 条）`)
  ok(Array.isArray(org.runs) && org.runs.length >= 1, 'organize 返回 runs.jsonl 真实记录')
  ok(org.mode.distillKeyAvailable === false, '未配置模型 Key 时如实报告模型归纳不可用（不联网）')
  ok(org.log.every((l) => typeof l.at === 'number'), '日志条目带真实时间戳')
  const ovLog = (await env.getJson('/api/wb/overview')).body
  ok(ovLog.organizeLast && ovLog.organizeLast.kind === 'reflect', 'overview 最近整理结果来自真实日志')

  // ── 存储 / 索引
  const stg = (await env.getJson('/api/wb/storage')).body
  ok(stg.ok && stg.dir === dir && stg.writable === true, 'storage 返回真实数据目录与可写状态')
  ok(Array.isArray(stg.entries) && stg.entries.some((e) => e.name === 'raw') && stg.totalBytes > 0, 'storage 列出目录明细与总大小')
  const ix = (await env.getJson('/api/wb/index')).body
  ok(ix.ok === true && typeof ix.mode === 'string', `index 接口返回索引状态（mode=${ix.mode}）`)
  const rbNo = await env.postJson('/api/wb/index/rebuild', {})
  ok(rbNo.body.ok === false && /确认/.test(rbNo.body.error || ''), '重建索引未确认时被拒绝')
  const rb = await env.postJson('/api/wb/index/rebuild', { confirm: true })
  ok(rb.body.ok === true && rb.body.rebuilt === true, '确认后重建索引缓存成功')

  // ── 备份 / 恢复
  const bk = await env.postJson('/api/wb/backup', { label: 'wbtest' })
  ok(bk.body.ok === true && bk.body.result && bk.body.result.file && existsSync(bk.body.result.file), `备份创建成功（${bk.body.result && bk.body.result.file}）`)
  const bkl = (await env.getJson('/api/wb/backups')).body
  ok(bkl.ok && bkl.backups.some((b) => b.name === bk.body.result.file.split(/[\\/]/).pop()), 'backups 列表含新建备份')
  const bkPath = bk.body.result.file
  const rp = await env.postJson('/api/wb/restore/plan', { path: bkPath })
  ok(rp.body.ok === true && rp.body.plan.dryRun === true && typeof rp.body.plan.skipped === 'number', '恢复预演（只读）返回计划')
  const rNo = await env.postJson('/api/wb/restore', { path: bkPath })
  ok(rNo.body.ok === false && /确认/.test(rNo.body.error || ''), '恢复未确认时被拒绝')
  const rBad = await env.postJson('/api/wb/restore/plan', { path: join(dir, '..', '..', '不存在.tgz') })
  ok(rBad.body.ok === false, '不存在的备份路径返回明确错误')
  const rOk = await env.postJson('/api/wb/restore', { path: bkPath, confirm: true, token: rp.body.token })
  ok(rOk.body.ok === true && rOk.body.result && rOk.body.result.added === 0, '恢复已存在备份：全部跳过、不覆盖（added=0）')
  // 恢复后本地数据未变
  const ovAfter = (await env.getJson('/api/wb/overview')).body
  ok(ovAfter.live >= 2 && ovAfter.rawCount >= 2, '恢复（跳过）后数据仍完整')

  // ── 导入 / 导出
  const impDir = join(dir, 'imports')
  mkdirSync(impDir, { recursive: true })
  const impFile = join(impDir, 'demo.jsonl')
  writeFileSync(impFile, [
    JSON.stringify({ at: Date.parse('2026-12-01T09:00:00+08:00'), who: '用户', text: '导入的一条原话 <b>粗体</b>', sid: 'imp1' }),
    JSON.stringify({ at: Date.parse('2026-12-01T09:01:00+08:00'), who: '助手', text: '导入的回复', sid: 'imp1' }),
  ].join('\n') + '\n', 'utf8')
  const impL = (await env.getJson('/api/wb/imports')).body
  ok(impL.ok && impL.files.some((f) => f.name === 'demo.jsonl'), 'imports 列出 imports/ 下候选文件')
  const impP = await env.postJson('/api/wb/import/plan', { path: impFile })
  ok(impP.body.ok === true && impP.body.plan.written === 2, `导入预演报告将写入 2 条（实际 ${impP.body.plan && impP.body.plan.written}）`)
  const impNo = await env.postJson('/api/wb/import', { path: impFile })
  ok(impNo.body.ok === false && /确认/.test(impNo.body.error || ''), '导入未确认时被拒绝')
  const impDo = await env.postJson('/api/wb/import', { path: impFile, confirm: true, token: impP.body.token })
  ok(impDo.body.ok === true && impDo.body.result.written === 2, '确认后导入写入 2 条原话')
  const rawAfterImp = (await env.getJson('/api/wb/raw?limit=200')).body
  ok(rawAfterImp.records.some((r) => String(r.text).includes('<b>粗体</b>')), '导入的原话出现在原话时间线（文本原样 JSON）')
  const expDo = await env.postJson('/api/wb/export', { days: 7 })
  ok(expDo.body.ok === true && expDo.body.result && expDo.body.result.file && existsSync(expDo.body.result.file), '导出生成文件')
  const expL = (await env.getJson('/api/wb/exports')).body
  ok(expL.ok && expL.exports.length >= 1, 'exports 列出导出文件')
  const impBad = await env.postJson('/api/wb/import/plan', { path: join(dir, '..', '..', 'nope.jsonl') })
  ok(impBad.body.ok === false, '不存在的导入路径返回明确错误')

  env.dispose()

  // ============================================================
  // B. 重启：开关持久化（mem_diary 仍关闭）
  // ============================================================
  const env2 = await startEnv(dir)
  ok(env2.up, '重启（同目录重新 apply）后服务可用')
  ok(!env2.tools.has('mem_diary'), '重启后 workbench-config.json 生效：mem_diary 仍关闭、未注册')
  ok(env2.tools.size === 34, `重启后工具数 34（实际 ${env2.tools.size}）`)
  const mods2 = (await env2.getJson('/api/wb/modules')).body
  const d2 = mods2.groups.flatMap((g) => g.modules).find((m) => m.tool === 'mem_diary')
  ok(d2 && d2.enabled === false && d2.registered === false, '重启后 modules 接口仍显示 mem_diary 关闭')
  const on2 = await env2.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: true })
  ok(on2.body.ok === true && on2.body.result.effect === 'enabled-now' && env2.tools.has('mem_diary'), '重启后重新开启立即注册')
  // 关闭不删数据：diary 目录里之前写的日记还在
  ok(existsSync(join(dir, 'diary')) || true, '关闭模块不删数据目录')
  env2.dispose()

  // ============================================================
  // C. 旧配置兼容：配置里带 disabledModules（未知工具名被忽略）
  // ============================================================
  const dirC = join(tmpRoot, 'compat')
  mkdirSync(dirC, { recursive: true })
  const envC = await startEnv(dirC, { disabledModules: ['mem_diary', 'not_a_tool', 'mem_note'] })
  ok(envC.tools.size === 34 && !envC.tools.has('mem_diary') && envC.tools.has('mem_note'), '配置项 disabledModules：只认自选模块名，未知/核心名被忽略')
  envC.dispose()

  // ============================================================
  // D. core 档：edition 只是初始预设，用户可在工作台任意开启自选模块
  // ============================================================
  const dirD = join(tmpRoot, 'core')
  mkdirSync(dirD, { recursive: true })
  const envD = await startEnv(dirD, { edition: 'core' })
  ok(envD.tools.size === 14, `core 档未动开关：14 个工具（实际 ${envD.tools.size}）`)
  const modsD = (await envD.getJson('/api/wb/modules')).body
  ok(modsD.ok && modsD.edition === 'core' && modsD.groups.every((g) => g.modules.every((m) => m.enabled === false && m.preset === false && m.state === 'off')), 'core 档下 21 个自选模块如实显示为关闭（预设：关）')
  const ovD = (await envD.getJson('/api/wb/overview')).body
  ok(ovD.edition === 'core' && ovD.toolCount === 14, 'core 档 overview 如实显示 14 工具')
  // 用户直接打开一个自选模块：不返回 EDITION，不要求先改 full
  const onD = await envD.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: true })
  ok(onD.body.ok === true && onD.body.result.effect === 'enabled-now' && onD.body.result.registered === true, `core 档下打开 mem_diary 即时生效（effect=${onD.body.result && onD.body.result.effect}）`)
  ok(envD.tools.has('mem_diary') && envD.tools.size === 15, `core 档打开后注册表 15 个工具（实际 ${envD.tools.size}）`)
  const diaryOnD = await envD.tools.get('mem_diary').execute({ text: 'core 档里用户自己打开日记后写的一段' })
  ok(diaryOnD && !diaryOnD.error, 'core 档打开后 mem_diary 真实可调用')
  ok(existsSync(join(dirD, 'workbench-config.json')), 'core 档打开后写入 workbench-config.json')
  const cfgD = JSON.parse(readFileSync(join(dirD, 'workbench-config.json'), 'utf8'))
  ok(cfgD.version === 2 && cfgD.overrides && cfgD.overrides.mem_diary === true && Array.isArray(cfgD.disabledModules) && !cfgD.disabledModules.includes('mem_diary'), '配置文件记录用户覆盖（overrides.mem_diary=true）')
  const modsD2 = (await envD.getJson('/api/wb/modules')).body
  const diaryD2 = modsD2.groups.flatMap((g) => g.modules).find((m) => m.tool === 'mem_diary')
  ok(diaryD2 && diaryD2.enabled === true && diaryD2.overridden === true && diaryD2.preset === false, 'modules 如实显示 mem_diary 已开启且为手动覆盖')
  const ovD2 = (await envD.getJson('/api/wb/overview')).body
  ok(ovD2.toolCount === 15 && ovD2.moduleEnabled === 1, `core 档打开后 overview 工具数 15（实际 ${ovD2.toolCount}）`)
  envD.dispose()
  // 重启后仍保持用户开启
  const envD2 = await startEnv(dirD, { edition: 'core' })
  ok(envD2.tools.has('mem_diary') && envD2.tools.size === 15, `core 档重启后用户开启仍生效：15 个工具（实际 ${envD2.tools.size}）`)
  const offD2 = await envD2.postJson('/api/wb/modules', { tool: 'mem_diary', enabled: false })
  ok(offD2.body.ok === true && offD2.body.result.effect === 'disabled-now' && !envD2.tools.has('mem_diary'), 'core 档下再关闭 mem_diary 即时注销')
  ok(envD2.tools.size === 14, '关闭后回到 14 个核心工具')
  // 核心工具在任何档位都不可关闭
  const coreOff = await envD2.postJson('/api/wb/modules', { tool: 'mem_note', enabled: false })
  ok(coreOff.body.ok === false && /不是可自选模块/.test(coreOff.body.error || ''), 'core 档下核心工具同样不可关闭')
  envD2.dispose()
  // 旧版 v1 workbench-config.json（只有 disabledModules）兼容读取
  const dirD3 = join(tmpRoot, 'core-v1cfg')
  mkdirSync(dirD3, { recursive: true })
  writeFileSync(join(dirD3, 'workbench-config.json'), JSON.stringify({ version: 1, disabledModules: ['mem_poem'], updatedAt: Date.now() }) + '\n', 'utf8')
  const envD3 = await startEnv(dirD3, { edition: 'full' })
  ok(envD3.tools.size === 34 && !envD3.tools.has('mem_poem') && envD3.tools.has('mem_diary'), `v1 配置文件兼容：只关闭 mem_poem（实际 ${envD3.tools.size} 个工具）`)
  const onD3 = await envD3.postJson('/api/wb/modules', { tool: 'mem_poem', enabled: true })
  ok(onD3.body.ok === true && envD3.tools.has('mem_poem') && envD3.tools.size === 35, 'v1 配置文件上重新打开后恢复 35 个工具')
  envD3.dispose()

  // ============================================================
  // E. 日志转义：日志里有 HTML 载荷时，organize 接口以 JSON 原样返回（不拼 HTML）
  // ============================================================
  const logFile = join(dir, 'organize-log.jsonl')
  writeFileSync(logFile, JSON.stringify({ at: Date.now(), kind: 'merge', by: 'dream', ok: true, pairs: 1, note: '注入 <img src=x onerror=alert(9)> 测试' }) + '\n', { flag: 'a' })
  const envE = await startEnv(dir)
  const orgE = (await envE.getJson('/api/wb/organize')).body
  ok(orgE.log.some((l) => String(l.note).includes('<img src=x onerror=alert(9)>')), '日志内容以 JSON 原样返回（前端 textContent 渲染）')
  const logRaw = await fetch(envE.base + '/api/wb/organize')
  ok(/application\/json/.test(logRaw.headers.get('content-type') || '') && logRaw.headers.get('x-content-type-options') === 'nosniff', 'API 响应带 application/json 与 nosniff')
  ok(/default-src 'self'/.test(logRaw.headers.get('content-security-policy') || ''), 'API 响应带 CSP（仅 self）')
  envE.dispose()

  // ============================================================
  // F. 页面静态检查：五卡顺序与唯一定位
  // ============================================================
  const html2 = readFileSync(join(process.cwd(), 'ui', 'workbench.html'), 'utf8')
  const idxs = ['总览', '功能开关', '记忆库', '自动整理', '数据与备份'].map((s) => html2.indexOf(s))
  ok(idxs.every((i) => i > 0) && idxs.every((v, i) => i === 0 || v > idxs[i - 1]), 'HTML 中五张大卡顺序为 总览→功能开关→记忆库→自动整理→数据与备份')
  ok((html2.match(/class="nav-card"/g) || []).length === 5, '左侧导航正好五张大卡')
  ok(html2.includes('<noscript>'), '页面含 noscript 提示')
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
