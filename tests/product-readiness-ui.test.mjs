/**
 * 产品化闭环真实渲染验收（第二轮）：本机 Edge 无头 + 本地服务 + 本地 mock 模型。
 * 不联网、不碰真实数据；截图写到 WB_SCREENS_DIR，未设时写系统临时目录。
 * 覆盖：自动整理真实操作（分项可用性 / 未配 Key 禁用 / 本地反思成功 / mock 归纳出候选 / 候选升格撤销）、
 *       备份与恢复预演令牌、导出成功、索引未持久化告警、服务端搜索、事实→原话跳转、年轮范围说明。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HERE = dirname(fileURLToPath(import.meta.url))
const SCREENS = process.env.WB_SCREENS_DIR || join(tmpdir(), 'dsh-memory-tracks-screens', 'product-readiness-screens')
const MOCK_KEY = 'sk-ui-round2-MOCK-1234567890abcd'

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口：临时端口偶发落到这些端口会让 fetch 直接报 bad port
const freePort = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const s = createNet()
    await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const p = s.address().port
    await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}
const findBrowser = () => [
  process.env.EDGE_PATH, process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean).find((p) => existsSync(p)) || ''

async function startEnv(dir, cfg = {}) {
  const port = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: join(dir, '..', 'secrets-' + Math.random().toString(36).slice(2, 8)), ...cfg })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 120; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
  const post = async (p, body) => {
    const r = await fetch(base + '/api/wb/' + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body || {}) })
    return r.json()
  }
  return { base, post, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

function seed(dir) {
  mkdirSync(join(dir, 'raw', '2026-12-19'), { recursive: true })
  mkdirSync(join(dir, 'raw', '2026-12-20'), { recursive: true })
  const raw = []
  for (let i = 0; i < 6; i++) raw.push(JSON.stringify({ rid: 'r' + i, uid: 'u' + i, at: Date.now() - (6 - i) * 86400000, sid: 's1', who: i % 2 ? '用户' : '助手', text: `第${i + 1}天原话：端口 7227 的网关入口又检查了一次` }))
  writeFileSync(join(dir, 'raw', '2026-12-19', 's1.jsonl'), raw.slice(0, 3).join('\n') + '\n', 'utf8')
  writeFileSync(join(dir, 'raw', '2026-12-20', 's1.jsonl'), raw.slice(3).join('\n') + '\n', 'utf8')
  const facts = []
  for (let i = 0; i < 8; i++) facts.push(JSON.stringify({ id: 'f' + i, at: Date.now() - (8 - i) * 86400000, layer: i < 6 ? 'L2' : 'L3', text: `端口 7227 网关入口检查记录第${i + 1}次`, ref: 'r' + (i % 6), audit: 'ok' }))
  writeFileSync(join(dir, 'facts.jsonl'), facts.join('\n') + '\n', 'utf8')
}

async function launchEdge(browser, dbgPort) {
  const ud = mkdtempSync(join(tmpdir(), 'pr-ui-ud-'))
  const edge = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    `--user-data-dir=${ud}`, `--remote-debugging-port=${dbgPort}`, 'about:blank',
  ], { stdio: 'ignore' })
  let target = null
  for (let i = 0; i < 100; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); target = l.find((x) => x.type === 'page'); if (target) break } catch { /* retry */ }
    await sleep(200)
  }
  if (!target) { try { edge.kill() } catch { /* ignore */ } throw new Error('无头浏览器调试端口未就绪') }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
  let seq = 0
  const pending = new Map()
  const errors = []
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console:' + JSON.stringify(m.params.args).slice(0, 200))
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception:' + JSON.stringify(m.params.exceptionDetails).slice(0, 200))
    if (m.method === 'Log.entryAdded' && m.params.entry && m.params.entry.level === 'error') errors.push('log:' + JSON.stringify(m.params.entry).slice(0, 200))
  })
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++seq
    const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP 超时：' + method + '（30000 ms 未响应）')) }, 30000)
    pending.set(i, (m) => {
      clearTimeout(timer)
      if (m && m.error) { rej(new Error('CDP 错误：' + method + '：' + JSON.stringify(m.error).slice(0, 200))); return }
      res(m)
    })
    try { ws.send(JSON.stringify({ id: i, method, params })) } catch (e) { clearTimeout(timer); pending.delete(i); rej(e) }
  })
  ws.addEventListener('close', () => { for (const [id, fn] of pending) { try { fn({ error: { message: 'CDP 连接已关闭' } }) } catch { /* ignore */ } } pending.clear() })
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.result && r.result.exceptionDetails) throw new Error('eval 失败：' + JSON.stringify(r.result.exceptionDetails).slice(0, 300))
    return r.result && r.result.result ? r.result.result.value : undefined
  }
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    const buf = Buffer.from(r.result.data, 'base64')
    writeFileSync(join(SCREENS, name), buf)
    return buf.length
  }
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false })
  const close = async () => {
    try { ws.close() } catch { /* ignore */ }
    try { edge.kill() } catch { /* ignore */ }
    await sleep(300)
    try { rmSync(ud, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { evalJs, shot, errors, close, send }
}

test('真实渲染：产品化闭环 10 张截图（操作/令牌/告警/搜索/跳转/年轮）', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  mkdirSync(SCREENS, { recursive: true })
  const tmpRoot = mkdtempSync(join(tmpdir(), 'pr-ui-test-'))
  const dir = join(tmpRoot, 'data'); mkdirSync(dir, { recursive: true })
  seed(dir)

  // 本地 mock 模型：返回一条合规规则（evidence 取 prompt 里的真实 id）
  const mockSrv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer ' + MOCK_KEY) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"bad key INTERNAL"}'); return }
      let prompt = ''
      try { prompt = JSON.parse(body).messages[0].content } catch { /* ignore */ }
      const lines = prompt.split('\n').filter((l) => /^f\d+｜/.test(l)).slice(0, 3)
      const ids = lines.map((l) => l.split('｜')[0])
      const rule = JSON.stringify({ when: ['网关', '端口'], do: '先查' + ((lines[0] || '｜｜端口').split('｜')[2] || '端口占用').slice(0, 18), dont: '别跳过检查', evidence: ids })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: rule } }] }))
    })
  })
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r))
  const mockBase = `http://127.0.0.1:${mockSrv.address().port}/v1`

  const env = await startEnv(dir)
  const edge = await launchEdge(browser, await freePort())
  // 导航卡/子标签可能在首屏渲染/重绘之间被替换：统一等到元素存在再点，避免偶发 null
  const clickWhen = async (ev, sel) => {
    for (let i = 0; i < 120; i++) { if (await ev.evalJs(`!!document.querySelector(${JSON.stringify(sel)})`)) break; await sleep(100) }
    await ev.evalJs(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (n) n.click(); return !!n; })()`)
  }
  try {
    const { evalJs, shot, errors } = edge
    await edge.send('Page.navigate', { url: env.base + '/ui' })
    for (let i = 0; i < 100; i++) { if (await evalJs(`document.querySelectorAll('.nav-card').length`) === 5) break; await sleep(100) }

    // ── 1) 自动整理：运行状态是互斥概览（快捷入口），整理操作卡在「待审候选」tab，模型设置在「模型归纳设置」tab
    await clickWhen(edge, '.nav-card[data-page="organize"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.getElementById('orgGoCandidates') && !document.querySelector('#content .loading')`)) break; await sleep(100) }
    assert.equal(await evalJs(`!!document.getElementById('orgGoCandidates')`), true, '自动整理默认进入运行状态概览（三个快捷入口）')
    assert.equal(await evalJs(`!!document.getElementById('distillCard') || !!document.getElementById('organizeCard')`), false, '运行状态 tab 不再同屏铺开设置表单与整理操作卡（真正互斥）')
    // 分项可用性收进概览卡的折叠区（排查时才展开）：先确认存在，再展开读文案
    const avDetails = await evalJs(`(() => { const d = document.querySelector('.org-avail-more'); if (d) d.open = true; return { has: !!d, text: document.getElementById('content').innerText } })()`)
    assert.equal(avDetails.has, true, '运行状态概览保留「可用性（分项）」折叠区')
    assert.ok(avDetails.text.includes('可用性（分项）'), '分项可用性可见')
    // 快捷入口「去审候选」→ 整理操作卡（含本地反思 / 模型归纳 / 候选列表）
    await clickWhen(edge, '#orgGoCandidates')
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.getElementById('organizeCard') && !document.querySelector('#content .loading')`)) break; await sleep(100) }
    assert.equal(await evalJs(`!!document.getElementById('organizeCard')`), true, '待审候选 tab 出现「整理操作」卡')
    assert.equal(await evalJs(`!!document.getElementById('distillCard')`), false, '待审候选 tab 不再同屏铺开模型归纳设置表单')
    const avText = await evalJs(`document.getElementById('content').innerText`)
    assert.ok(avText.includes('未选择模型服务') || avText.includes('未配置模型 API Key'), '未选择模型服务（或未配 Key）原因可见')
    assert.equal(await evalJs(`document.getElementById('orgDistillBtn').disabled`), true, '未选择模型服务/未配 Key 时归纳按钮确实禁用')
    assert.equal(await evalJs(`document.getElementById('orgReflectBtn').disabled`), false, '本地反思按钮可用')
    assert.equal(await evalJs(`document.getElementById('orgReflectBtn').tagName`), 'BUTTON', '键盘可聚焦的 button 元素')
    // 标签：新控件都有 label[for] 或 aria-label
    const labels = await evalJs(`(() => {
      const ids = ['orgDistillTheme', 'orgReflectBtn', 'orgDistillBtn'];
      return ids.every((id) => { const n = document.getElementById(id); return !!n && (n.getAttribute('aria-label') || document.querySelector('label[for="' + id + '"]') || n.textContent.trim().length > 0); });
    })()`)
    assert.equal(labels, true, '操作卡控件有可读名称')
    assert.ok((await shot('01-organize-actions.png')) > 5000)

    // ── 2) 本地反思：点按钮 → 真实成功提示（不联网）
    await evalJs(`document.getElementById('orgReflectBtn').click()`)
    for (let i = 0; i < 120; i++) {
      const flash = await evalJs(`(() => { const n = document.querySelector('.distill-msg.ok'); return n ? n.textContent : '' })()`)
      if (flash && flash.includes('反思')) break
      await sleep(100)
    }
    const reflMsg = await evalJs(`(() => { const n = document.querySelector('.distill-msg.ok'); return n ? n.textContent : '' })()`)
    assert.ok(reflMsg.includes('本地反思完成') || reflMsg.includes('反思'), '本地反思结果提示：' + reflMsg)
    assert.ok((await shot('02-reflect-success.png')) > 5000)

    // ── 3) 未配 Key 时点不了归纳（disabled 拦截）→ 截图保留禁用态与原因
    const disabledBefore = await evalJs(`document.getElementById('orgDistillBtn').disabled`)
    assert.equal(disabledBefore, true)
    assert.ok((await shot('03-distill-disabled-no-key.png')) > 5000)

    // ── 4) 配置 mock 模型（走工作台保存接口）→ 刷新 → 归纳成功 → 候选出现
    const sv = await env.post('distill/save', { provider: 'openai', model: 'mock-model', baseUrl: mockBase, key: MOCK_KEY })
    assert.equal(sv.ok, true, JSON.stringify(sv).slice(0, 400))
    await evalJs(`document.getElementById('btnRefresh').click()`)
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`!!document.getElementById('orgDistillBtn') && !document.getElementById('orgDistillBtn').disabled`)) break
      await sleep(100)
    }
    assert.equal(await evalJs(`document.getElementById('orgDistillBtn').disabled`), false, '配置 Key 后归纳按钮启用')
    await evalJs(`(() => { const s = document.getElementById('orgDistillTheme'); s.value = '端口与入口'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`)
    await evalJs(`document.getElementById('orgDistillBtn').click()`)
    for (let i = 0; i < 150; i++) {
      if (await evalJs(`document.querySelectorAll('#orgCandidates .cand-row').length > 0`)) break
      await sleep(100)
    }
    const candN = await evalJs(`document.querySelectorAll('#orgCandidates .cand-row').length`)
    assert.equal(candN >= 1, true, '归纳后出现候选行')
    const pageText = await evalJs(`document.getElementById('content').innerText`)
    assert.ok(pageText.includes('已写出候选') || pageText.includes('候选'), '候选结果提示可见')
    assert.ok((await shot('04-distill-success-mock.png')) > 5000)
    const slug = await evalJs(`document.querySelector('#orgCandidates .cand-row').dataset.slug`)
    assert.ok(slug, '候选行带 slug')
    assert.equal(await evalJs(`!!document.getElementById('orgPromote-' + ${JSON.stringify(slug)}) && !!document.getElementById('orgUndo-' + ${JSON.stringify(slug)})`), true, '候选行有升格/撤销按钮')
    assert.ok((await shot('05-candidates.png')) > 5000)
    // 升格：候选消失、提示保留
    await evalJs(`document.getElementById('orgPromote-' + ${JSON.stringify(slug)}).click()`)
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`document.querySelectorAll('#orgCandidates .cand-row').length === 0`)) break
      await sleep(100)
    }
    assert.equal(await evalJs(`document.querySelectorAll('#orgCandidates .cand-row').length`), 0, '升格后候选列表清空')
    assert.ok((await evalJs(`document.getElementById('content').innerText`)).includes('已升格'), '升格结果提示保留')

    // ── 5) 数据与备份：立即备份 → 预演恢复 → 出现一次性令牌说明
    await clickWhen(edge, '.nav-card[data-page="data"]')
    await sleep(400)
    await clickWhen(edge, '#subtabs [data-sub="backup"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.querySelector('.plan-box')`)) break; await sleep(100) }
    // 点「立即备份」
    await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '立即备份'); if (b) b.click(); })()`)
    for (let i = 0; i < 120; i++) {
      const t = await evalJs(`document.getElementById('toast').textContent`)
      if (t.includes('备份完成')) break
      await sleep(100)
    }
    assert.ok((await evalJs(`document.getElementById('toast').textContent`)).includes('备份完成'), '备份成功')
    await sleep(400)
    // 点第一行「选此包」→ 预演恢复
    await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '选此包'); if (b) b.click(); })()`)
    await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '预演恢复（只读）'); if (b) b.click(); })()`)
    for (let i = 0; i < 120; i++) {
      const t = await evalJs(`document.getElementById('content').innerText`)
      if (t.includes('分钟内有效')) break
      await sleep(100)
    }
    const planText = await evalJs(`document.getElementById('content').innerText`)
    assert.ok(planText.includes('分钟内有效'), '预演结果显示令牌有效期')
    assert.ok(planText.includes('只补缺'), '预演结果说明只补缺')
    // 未勾选确认时确认按钮仍禁用（令牌≠自动执行）
    assert.equal(await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('确认恢复')); return b ? b.disabled : null })()`), true, '未勾选确认前不能执行恢复')
    assert.ok((await shot('06-backup-restore-plan-token.png')) > 5000)

    // ── 6) 导入导出：导出两次 → 各自成功
    await clickWhen(edge, '#subtabs [data-sub="io"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`[...document.querySelectorAll('button')].some((x) => x.textContent.trim() === '导出记忆摘要')`)) break; await sleep(100) }
    await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '导出记忆摘要'); if (b) b.click(); })()`)
    for (let i = 0; i < 120; i++) {
      if ((await evalJs(`document.getElementById('toast').textContent`)).includes('导出完成')) break
      await sleep(100)
    }
    assert.ok((await evalJs(`document.getElementById('toast').textContent`)).includes('导出完成'), '导出成功提示')
    assert.ok((await shot('07-export-success.png')) > 5000)

    // ── 7) 记忆库：原话服务端搜索；事实→原话跳转；年轮范围说明
    await clickWhen(edge, '.nav-card[data-page="memory"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.querySelector('input[aria-label="搜索原话"]')`)) break; await sleep(100) }
    await evalJs(`(() => { const n = document.querySelector('input[aria-label="搜索原话"]'); n.value = '网关入口'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    for (let i = 0; i < 100; i++) {
      const info = await evalJs(`document.getElementById('rawSearchInfo') ? document.getElementById('rawSearchInfo').textContent : ''`)
      if (info.includes('服务端全库检索') && info.includes('已加载')) break
      await sleep(100)
    }
    const rawInfo = await evalJs(`document.getElementById('rawSearchInfo').textContent`)
    assert.ok(rawInfo.includes('服务端全库检索'), '原话页显示服务端全库检索口径：' + rawInfo)
    assert.ok((await shot('08-search-server-side.png')) > 5000)
    // 切到事实页 → 展开第一条 → 点「在原话时间线定位」
    await clickWhen(edge, '#subtabs [data-sub="facts"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.getElementById('factSearch')`)) break; await sleep(100) }
    await sleep(400)
    await evalJs(`(() => { const h = document.querySelector('#content .item-head'); if (h) h.click(); })()`)
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.querySelector('[id^="gotoRaw-"]')`)) break; await sleep(100) }
    assert.equal(await evalJs(`!!document.querySelector('[id^="gotoRaw-"]')`), true, '事实详情有「在原话时间线定位」按钮')
    await evalJs(`document.querySelector('[id^="gotoRaw-"]').click()`)
    for (let i = 0; i < 100; i++) {
      const v = await evalJs(`(() => { const n = document.querySelector('input[aria-label="搜索原话"]'); return n ? n.value : '' })()`)
      if (v && v.startsWith('r')) break
      await sleep(100)
    }
    const jumped = await evalJs(`(() => { const n = document.querySelector('input[aria-label="搜索原话"]'); return n ? n.value : '' })()`)
    assert.ok(jumped && jumped.startsWith('r'), '跳转后原话搜索框已填入出处 id：' + jumped)
    assert.ok((await shot('09-fact-raw-jump.png')) > 5000)
    // 关系图（年轮）范围说明
    await clickWhen(edge, '#subtabs [data-sub="graph"]')
    for (let i = 0; i < 120; i++) { if (await evalJs(`!!document.querySelector('.ring-legend')`)) break; await sleep(100) }
    const legend = await evalJs(`document.querySelector('.ring-legend').innerText`)
    assert.ok(legend.includes('覆盖全部可见记录'), '年轮图例说明覆盖范围')
    assert.ok(legend.includes('最多列 8 条'), '年轮图例说明阅读卡只列 8 条关联')
    await sleep(600)
    assert.ok((await shot('10-rings-scope-note.png')) > 5000)
    // 总览星轨按钮文案
    await clickWhen(edge, '.nav-card[data-page="overview"]')
    for (let i = 0; i < 100; i++) { if (await evalJs(`document.getElementById('content').innerText.includes('打开记忆年轮')`)) break; await sleep(100) }
    assert.equal(await evalJs(`document.getElementById('content').innerText.includes('完整关系图')`), false, '总览不再出现夸大的「完整关系图」按钮')

    assert.deepEqual(errors, [], '主流程无 console error / 异常 / CSP 错误')
  } finally {
    await edge.close()
    env.dispose()
  }

  // ── 8) 索引未持久化告警（index 被同名文件占位）
  const dir2 = join(tmpRoot, 'data2'); mkdirSync(dir2, { recursive: true })
  seed(dir2)
  writeFileSync(join(dir2, 'index'), 'occupied', 'utf8')
  const env2 = await startEnv(dir2)
  const edge2 = await launchEdge(browser, await freePort())
  try {
    const { evalJs, shot, errors } = edge2
    await edge2.send('Page.navigate', { url: env2.base + '/ui' })
    for (let i = 0; i < 100; i++) { if (await evalJs(`document.querySelectorAll('.nav-card').length`) === 5) break; await sleep(100) }
    // 等 boot() 的初始总览渲染落定（否则它晚到会把页面翻回总览，吞掉下面的点击）
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.querySelector('.masthead, .welcome-hero')`)) break; await sleep(100) }
    await clickWhen(edge2, '.nav-card[data-page="data"]')
    await clickWhen(edge2, '#subtabs [data-sub="index"]')
    // 子标签/内容可能被重绘替换：轮询等到确认按钮出现，再安全点击（缺失时不抛异常，继续轮询）
    for (let i = 0; i < 120; i++) {
      if (await evalJs(`!!document.getElementById('idxConfirm')`)) break
      if (i === 40) await clickWhen(edge2, '#subtabs [data-sub="index"]')
      await sleep(100)
    }
    await evalJs(`(() => { const c = document.getElementById('idxConfirm'); if (c) c.click(); return !!c; })()`)
    // 勾选确认后按钮才会启用：轮询等到按钮可用再点，避免重绘竞态
    for (let i = 0; i < 80; i++) {
      const enabled = await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '重建索引缓存'); return !!b && !b.disabled; })()`)
      if (enabled) break
      if (i === 30) await evalJs(`(() => { const c = document.getElementById('idxConfirm'); if (c && !c.checked) c.click(); return !!c; })()`)
      await sleep(100)
    }
    await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '重建索引缓存'); if (b && !b.disabled) b.click(); })()`)
    for (let i = 0; i < 120; i++) {
      if ((await evalJs(`document.getElementById('content').innerText`)).includes('没有写进磁盘')) break
      await sleep(100)
    }
    const idxText = await evalJs(`document.getElementById('content').innerText`)
    assert.ok(idxText.includes('没有写进磁盘'), '索引未持久化时明确告警：' + idxText.slice(0, 200))
    assert.ok(idxText.includes('内存索引仍可用'), '告警里说明内存索引仍可用')
    assert.ok((await shot('11-index-warning.png')) > 5000)
    assert.deepEqual(errors, [], '索引告警流程无 console error')
  } finally {
    await edge2.close()
    env2.dispose()
    try { mockSrv.close() } catch { /* ignore */ }
    try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
