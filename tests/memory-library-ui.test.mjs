/**
 * 记忆库日签 + 记忆潮汐直达 + 年轮操作回归（零新增依赖；API 用临时库，真实交互用本机 Edge/Chrome 无头）。
 *   A. 服务端 raw?date= 先筛选再截断：目标日可落在最新 N 条之外；私密/隔离不入；非法日期返回空。
 *   B. 真实页面：点潮汐某天 → 记忆库出现对应日签、滚入视野、标题获焦；不是只切到 raw。
 *   C. 全部日期：按本地日分成独立栏目，各自标题、日期牌、条数、角色统计和当天原话；空日有明确空态。
 *   D. 年轮：操作提示写明左键旋转 / 右键拖平移 / Shift 拖平移 / 滚轮缩放 / 双击复位 / 点珠读全文；
 *      真实右键拖动改 pan 不改选中；左键仍旋转；Shift+方向键平移；复位清零。
 * 浏览器找不到时只跳过真实渲染用例，静态与 API 仍照常跑。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const p2 = (n) => String(n).padStart(2, '0')
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` }
const ROOT = join(import.meta.dirname, '..')
const findBrowser = () => [
  process.env.EDGE_PATH, process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean).find((p) => existsSync(p)) || ''
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
const freePort = async () => {
  for (let a = 0; a < 20; a++) {
    const s = createNet()
    await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const p = s.address().port
    await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}

// 临时库：今天 3 条、昨天 3 条（另有 private/isolated 各 1）、前天 2 条、三天前空着。
function makeFixture({ older = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'memory-library-ui-'))
  const dir = join(root, 'data'); mkdirSync(join(dir, 'raw'), { recursive: true })
  const now = Date.now()
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0)
  const elapsed = Math.max(0, now - midnight.getTime())
  const atToday = (f) => midnight.getTime() + Math.floor(elapsed * f)
  const atPast = (delta, h, m = 0) => { const d = new Date(now); d.setDate(d.getDate() + delta); d.setHours(h, m, 0, 0); return d.getTime() }
  const kToday = dayKey(now), kYesterday = dayKey(atPast(-1, 12)), kBefore = dayKey(atPast(-2, 12)), kEmpty = dayKey(atPast(-3, 12)), kOlder = dayKey(atPast(-4, 8))
  const recs = [
    { rid: 'before-a', uid: 'ub1', at: atPast(-2, 9, 15), who: '用户', text: '前天的第一句：把潮汐的邮戳接到具体日期。' },
    { rid: 'before-b', uid: 'ub2', at: atPast(-2, 20, 40), who: '助手', text: '前天的第二句：每个日期单独一栏，别挤成流水账。' },
    { rid: 'yest-a', uid: 'uy1', at: atPast(-1, 9, 10), who: '助手', text: '昨天的第一句：左栏放日期牌，右栏只放这一天的原话。' },
    { rid: 'yest-b', uid: 'uy2', at: atPast(-1, 15, 25), who: '用户', text: '昨天的第二句：点记忆潮汐应该直接翻到那一天。' },
    { rid: 'yest-c', uid: 'uy3', at: atPast(-1, 22, 5), who: '助手', text: '昨天的第三句：空的那天也要好好说一声没有公开原话。' },
    { rid: 'yest-private', uid: 'uyp', at: atPast(-1, 13), who: '用户', text: 'PRIVATE_CANARY 昨天的私密原话不该出现', ns: 'private' },
    { rid: 'yest-isolated', uid: 'uyi', at: atPast(-1, 14), who: '用户', text: 'ISOLATED_CANARY 昨天的隔离原话不该出现', ns: 'isolated' },
    { rid: 'today-a', uid: 'ut1', at: atToday(0.25), who: '用户', text: '今天第一句：日期要一眼看清，像翻手帐的日签。' },
    { rid: 'today-b', uid: 'ut2', at: atToday(0.5), who: '助手', text: '今天第二句：年轮右键可以拖着平移，操作要写在台面上。' },
    { rid: 'today-c', uid: 'ut3', at: atToday(0.75), who: '用户', text: '今天第三句：点星珠还是读全文，拖动不能误选。' },
  ]
  for (let i = 0; i < older; i++) recs.push({ rid: `older-${p2(i + 1)}`, uid: `uo${i + 1}`, at: atPast(-4, 8) + i * 60000, who: i % 2 ? '助手' : '用户', text: `四天前的第 ${i + 1} 条：更早的书页也能一页页翻回来。` })
  recs.sort((a, b) => a.at - b.at)
  const rawDay = join(dir, 'raw', kToday); mkdirSync(rawDay, { recursive: true })
  writeFileSync(join(rawDay, 's-memory-ui.jsonl'), recs.map((r) => JSON.stringify({ ...r, sid: 's-memory-ui', kind: 'message' })).join('\n') + '\n', 'utf8')
  return { root, dir, now, older, keys: { today: kToday, yesterday: kYesterday, before: kBefore, empty: kEmpty, older: kOlder } }
}
const mkServer = async (root, data) => {
  const port = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir: data, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: join(root, 'secrets') })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
  return { base, dispose: () => { for (const d of disposers.reverse()) { try { d() } catch { /* ignore */ } } } }
}

test('记忆日签静态约束：按天分栏、潮汐携带日期、年轮操作写全并保留高对比提示', () => {
  const js = readFileSync(join(ROOT, 'ui', 'workbench.js'), 'utf8')
  const css = readFileSync(join(ROOT, 'ui', 'workbench.css'), 'utf8')
  assert.ok(js.includes("state.rawTarget = { day: d.date }") && js.includes("if (activeDay) qs.set('date', activeDay)"), '潮汐把真实日期交给了原话查询')
  assert.ok(js.includes("class: 'raw-day'") && js.includes("class: 'raw-day-rail'") && js.includes('按天分成 ${groups.length} 栏'), '原话按本地日切成独立日签栏')
  assert.ok(js.includes('section.scrollIntoView') && js.includes('title.focus({ preventScroll: true })'), '直达后滚动并聚焦目标日标题')
  for (const text of ['左键拖', '右键拖', 'Shift', '滚轮', '双击', '点星珠', '平移']) assert.ok(js.includes(text), '年轮操作提示含：' + text)
  for (const text of ['pointer.button = e.button', 'pointer.pan = e.button === 1 || e.button === 2 || e.shiftKey', "if (!wasMoved && button === 0)", 'if (e.shiftKey) { panX', 'zoomBy(1.16)', 'zoomBy(0.86)']) assert.ok(js.includes(text), '年轮指针/键盘/缩放实现：' + text)
  assert.ok(css.includes('.raw-day {') && css.includes('grid-template-columns: 118px minmax(0, 1fr)') && css.includes('.raw-day-rail::before'), '日签有独立左日期栏')
  assert.ok(css.includes('@keyframes rawDayArrive') && css.includes('.raw-day.is-target { animation: none; }'), '目标日有到达动效且 reduced-motion 关闭')
  assert.ok(/\.ring-key-hint \{[^}]*rgba\(180, 197, 228, \.85\)/.test(css) && css.includes('.ring-kbd {'), '年轮操作提示保留原高对比并新增键帽样式')
})

test('原话接口：先按本地日筛选再截断，私密/隔离不混入，非法日期不回落成全部', async () => {
  const fx = makeFixture()
  const srv = await mkServer(fx.root, fx.dir)
  try {
    const newest = await (await fetch(srv.base + '/api/wb/raw?limit=5')).json()
    assert.equal(newest.records.length, 5)
    assert.ok(newest.records.every((r) => dayKey(r.at) === fx.keys.today || dayKey(r.at) === fx.keys.yesterday), '最新5条来自今天+昨天')
    assert.equal(newest.records.some((r) => r.rid === 'before-a'), false, '前天的记录确实落在默认最新5条之外')
    const p1 = await (await fetch(srv.base + '/api/wb/raw?limit=3&offset=0')).json()
    const p2 = await (await fetch(srv.base + '/api/wb/raw?limit=3&offset=3')).json()
    const p3 = await (await fetch(srv.base + '/api/wb/raw?limit=3&offset=6')).json()
    const p4 = await (await fetch(srv.base + '/api/wb/raw?limit=3&offset=8')).json()
    assert.deepEqual(p1.records.map((r) => r.rid), ['today-c', 'today-b', 'today-a'])
    assert.deepEqual(p2.records.map((r) => r.rid), ['yest-c', 'yest-b', 'yest-a'])
    assert.deepEqual(p3.records.map((r) => r.rid), ['before-b', 'before-a'])
    assert.deepEqual([p1.truncated, p2.truncated, p3.truncated, p4.truncated], [true, true, false, false], '还有下一条才报 truncated，到末尾不假报')
    assert.deepEqual([p1.offset, p2.offset, p3.offset, p4.offset], [0, 3, 6, 8])
    assert.deepEqual([...p1.records, ...p2.records, ...p3.records].map((r) => r.rid).sort(), ['before-a', 'before-b', 'today-a', 'today-b', 'today-c', 'yest-a', 'yest-b', 'yest-c'], '分页拼起来恰好是全部8条公开原话，不重不漏')
    assert.equal(p4.records.length, 0, '越过末尾返回空页')
    const target = await (await fetch(srv.base + '/api/wb/raw?limit=2&date=' + fx.keys.before)).json()
    assert.equal(target.day, fx.keys.before)
    assert.deepEqual(target.records.map((r) => r.rid), ['before-b', 'before-a'], '目标日在截断之前筛选，仍返回当天的2条')
    assert.equal(target.truncated, false)
    const yest = await (await fetch(srv.base + '/api/wb/raw?limit=80&date=' + fx.keys.yesterday)).json()
    assert.equal(yest.records.length, 3)
    assert.ok(yest.records.every((r) => dayKey(r.at) === fx.keys.yesterday), '只返回昨天的公开原话')
    assert.equal(yest.records.some((r) => /PRIVATE_CANARY|ISOLATED_CANARY/.test(r.text)), false, '私密与隔离永不混入')
    const yestP1 = await (await fetch(srv.base + '/api/wb/raw?limit=2&offset=0&date=' + fx.keys.yesterday)).json()
    const yestP2 = await (await fetch(srv.base + '/api/wb/raw?limit=2&offset=2&date=' + fx.keys.yesterday)).json()
    assert.deepEqual([...yestP1.records, ...yestP2.records].map((r) => r.rid), ['yest-c', 'yest-b', 'yest-a'], '按日翻页也连续、不重不漏')
    assert.equal(yestP1.truncated, true); assert.equal(yestP2.truncated, false)
    const empty = await (await fetch(srv.base + '/api/wb/raw?limit=80&date=' + fx.keys.empty)).json()
    assert.equal(empty.records.length, 0); assert.equal(empty.day, fx.keys.empty)
    const bad = await (await fetch(srv.base + '/api/wb/raw?date=../' + fx.keys.today)).json()
    assert.equal(bad.records.length, 0); assert.equal(bad.invalidDate, true, '非法日期不当作没有筛选')
  } finally { srv.dispose(); try { rmSync(fx.root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

test('真实浏览器：潮汐直达指定日、空日有落点、原话按天分栏、年轮右键平移与操作提示', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  const fx = makeFixture()
  const srv = await mkServer(fx.root, fx.dir)
  let fxMany = null, srvMany = null
  const dbgPort = await freePort()
  const ud = mkdtempSync(join(tmpdir(), 'memory-library-ui-ud-'))
  const edge = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${ud}`, `--remote-debugging-port=${dbgPort}`, 'about:blank'], { stdio: 'ignore' })
  let ws = null
  const shotDir = process.env.WB_SCREENS_DIR || ''
  try {
    let target = null
    for (let i = 0; i < 100; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); target = l.find((x) => x.type === 'page'); if (target) break } catch { /* retry */ } await sleep(200) }
    assert.ok(target, '无头浏览器调试端口就绪')
    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
    let seq = 0
    const pending = new Map(); const errors = []
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data)
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console:' + JSON.stringify(m.params.args).slice(0, 200))
      if (m.method === 'Runtime.exceptionThrown') errors.push('exception:' + JSON.stringify(m.params.exceptionDetails).slice(0, 200))
      if (m.method === 'Log.entryAdded' && m.params.entry && m.params.entry.level === 'error') errors.push('log:' + JSON.stringify(m.params.entry).slice(0, 200))
    })
    const send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++seq
      const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP 超时：' + method)) }, 30000)
      pending.set(i, (m) => { clearTimeout(timer); if (m && m.error) { rej(new Error('CDP 错误：' + method + '：' + JSON.stringify(m.error).slice(0, 200))); return } res(m) })
      ws.send(JSON.stringify({ id: i, method, params }))
    })
    ws.addEventListener('close', () => { for (const fn of pending.values()) { try { fn({ error: { message: 'CDP closed' } }) } catch { /* ignore */ } } pending.clear() })
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (r.result && r.result.exceptionDetails) throw new Error('eval 失败：' + JSON.stringify(r.result.exceptionDetails).slice(0, 300))
      return r.result && r.result.result ? r.result.result.value : undefined
    }
    const waitFor = async (expr, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(100) } return false }
    const screenshot = async (name) => {
      if (!shotDir) return
      mkdirSync(shotDir, { recursive: true })
      const r = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(shotDir, name), Buffer.from(r.result.data, 'base64'))
    }
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await send('Page.navigate', { url: srv.base + '/ui' })
    assert.ok(await waitFor(`document.querySelectorAll('.nav-card').length === 5 && document.querySelector('.tide-card') && document.querySelectorAll('.tide-day').length === 7`), '总览与七枚潮汐邮戳加载')
    const tideInfo = await evalJs(`Array.from(document.querySelectorAll('.tide-day')).map((b) => ({ day: b.dataset.day, text: b.textContent, title: b.title, aria: b.getAttribute('aria-label') }))`)
    assert.equal(tideInfo.length, 7, '仍展示近 7 天')
    const y = tideInfo.find((x) => x.day === fx.keys.yesterday)
    assert.ok(y && y.text.includes('3') && y.title.includes('翻开这一天'), '昨天的邮戳显示真实条数和新提示：' + JSON.stringify(y))

    // ── B. 从潮汐点昨天：必须落到具体日签，不能只打开全部原话。
    const scrolledFrom = await evalJs(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); return Math.round(window.scrollY); })()`)
    assert.ok(scrolledFrom > 0, '先在总览底下滚动，模拟用户滚到潮汐卡片再点')
    await evalJs(`document.querySelector('.tide-day[data-day="${fx.keys.yesterday}"]').click()`)
    assert.ok(await waitFor(`document.getElementById('pageTitle').textContent === '记忆库' && !!document.querySelector('.raw-day.is-target')`), '点击后进入记忆库并出现目标日签')
    assert.ok(await waitFor(`document.querySelector('.raw-day.is-target').dataset.day === '${fx.keys.yesterday}' && !document.querySelector('#content .loading')`), '日签就是昨天')
    await sleep(350)
    const landed = await evalJs(`(() => {
      const s = document.querySelector('.raw-day.is-target'); const r = s.getBoundingClientRect(); const info = document.getElementById('rawSearchInfo'); const scope = document.querySelector('.raw-scope');
      return {
        cards: document.querySelectorAll('.raw-day').length, day: s.dataset.day, title: s.querySelector('.raw-day-title').textContent,
        items: Array.from(s.querySelectorAll('.item')).map((n) => n.dataset.rid), info: info.textContent, scopeHidden: scope.hidden, scope: scope.textContent,
        inView: r.top >= -1 && r.bottom <= innerHeight + 1, active: document.activeElement === s.querySelector('.raw-day-title'),
        when: Array.from(s.querySelectorAll('.item .when')).map((n) => n.textContent),
      };
    })()`)
    assert.equal(landed.day, fx.keys.yesterday)
    assert.equal(landed.cards, 1, '直达视图只呈现所选那天，不混别天')
    assert.deepEqual(landed.items, ['yest-c', 'yest-b', 'yest-a'], '新→旧列出昨天的3条公开原话')
    assert.ok(/^\d{4}年\d{1,2}月\d{1,2}日/.test(landed.title) && landed.title.includes('昨天'), '日签大标题含完整年月日与相对日：' + landed.title)
    assert.ok(landed.info.includes('只看') && landed.info.includes('已加载 3 条'), '页面口径说明只看该日：' + landed.info)
    assert.equal(landed.scopeHidden, false); assert.ok(landed.scope.includes('正在翻阅'), '有显眼的正在翻阅哪天提示')
    assert.equal(landed.inView, true, '页面滚动后目标日签在视野内')
    assert.equal(landed.active, true, '键盘焦点落在目标日标题')
    assert.ok(landed.when.every((s) => /^\d{2}:\d{2}$/.test(s)), '日签内每条只显示时分，不重复糊日期：' + landed.when.join(','))
    await screenshot('01-tide-target-yesterday.png')

    // 指定日里搜不到东西 ≠ 这一天没记录：空态必须说出是筛选没命中，而且不能把日期筛选清掉。
    await evalJs(`(() => { const n = document.querySelector('input[aria-label="搜索原话"]'); n.value = '绝对搜不到的关键字zz9'; n.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    assert.ok(await waitFor(`!!document.querySelector('.raw-day.is-target .raw-day-empty') && document.getElementById('rawSearchInfo').textContent.includes('筛选')`), '指定日+关键字无命中进入筛选空态')
    const filteredOut = await evalJs(`({ text: document.querySelector('.raw-day-empty').textContent, info: document.getElementById('rawSearchInfo').textContent, scopeHidden: document.querySelector('.raw-scope').hidden, day: document.querySelector('.raw-day.is-target').dataset.day })`)
    assert.ok(filteredOut.text.includes('没有符合当前筛选的公开原话') && filteredOut.text.includes('清空关键字') && !filteredOut.text.includes('这一天没有公开原话'), '无命中空态不误报整天没记录：' + filteredOut.text)
    assert.equal(filteredOut.scopeHidden, false); assert.equal(filteredOut.day, fx.keys.yesterday, '筛选无命中仍停留在目标日')
    assert.ok(filteredOut.info.includes('筛选 关键字「绝对搜不到的关键字zz9」'), '口径写明正在筛什么：' + filteredOut.info)
    await evalJs(`(() => { const n = document.querySelector('input[aria-label="搜索原话"]'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    assert.ok(await waitFor(`document.querySelectorAll('.raw-day.is-target .raw-item').length === 3 && !document.querySelector('.raw-day-empty')`), '清空关键字后同一天3条恢复，日期没丢')

    // ── C. 清除指定日：按天独立分栏，每栏有自己的标题、撕历牌、计数。
    await evalJs(`document.querySelector('.raw-scope-clear').click()`)
    assert.ok(await waitFor(`document.querySelectorAll('.raw-day').length === 3 && document.querySelector('.raw-scope').hidden`), '清除日期后回到全部日期，出现3个公开日签')
    assert.ok(await waitFor(`document.getElementById('rawSearchInfo').textContent.includes('按天分成 3 栏')`), '说明按3天分栏')
    const groups = await evalJs(`Array.from(document.querySelectorAll('.raw-day')).map((s) => ({
      day: s.dataset.day, tone: s.dataset.tone, target: s.classList.contains('is-target'),
      title: s.querySelector('.raw-day-title').textContent.trim(), year: s.querySelector('.raw-day-year').textContent,
      num: s.querySelector('.raw-day-num').textContent, week: s.querySelector('.raw-day-week').textContent, rel: s.querySelector('.raw-day-rel') ? s.querySelector('.raw-day-rel').textContent : '',
      stats: s.querySelector('.raw-day-stats').textContent, rid: Array.from(s.querySelectorAll('.item')).map((n) => n.dataset.rid),
      time: Array.from(s.querySelectorAll('.item .when')).map((n) => ({ text: n.textContent, dt: n.getAttribute('datetime'), title: n.title })),
      cols: getComputedStyle(s).gridTemplateColumns, hasRail: !!s.querySelector(':scope > .raw-day-rail'), hasMain: !!s.querySelector(':scope > .raw-day-main'),
    }))`)
    assert.deepEqual(groups.map((g) => g.day), [fx.keys.today, fx.keys.yesterday, fx.keys.before], '三栏严格按天：今天、昨天、前天')
    assert.deepEqual(groups.map((g) => g.rid.length), [3, 3, 2], '各栏只装当天原话')
    assert.equal(groups[0].rid.includes('today-a'), true); assert.equal(groups[1].rid.includes('today-a'), false)
    assert.ok(groups.every((g) => g.hasRail && g.hasMain && g.num !== '—' && g.week.startsWith('星期')), '每栏都有独立左日期牌和右内容区')
    assert.ok(groups[0].title.includes(fx.keys.today.slice(0, 4)) && groups[0].title.includes('今天') && groups[1].title.includes('昨天'), '日期大标题清晰标年月日与今天/昨天')
    assert.ok(groups[0].stats.includes('3 条原话') && groups[0].stats.includes('用户 2') && groups[0].stats.includes('助手 1'), '每栏有自己的条数与角色统计：' + groups[0].stats)
    assert.ok(groups.every((g) => g.time.every((x) => /^\d{2}:\d{2}$/.test(x.text) && x.dt && x.title.includes('-'))), '时间元素有时分、ISO datetime 与完整悬停日期')
    assert.ok(groups.every((g) => g.cols.split(' ').length >= 2) && new Set(groups.map((g) => g.tone)).size >= 2, '桌面端确为双栏网格，不同日有不同色调')
    assert.deepEqual(groups[2].rid, ['before-b', 'before-a'], '前天栏新→旧两条')
    assert.equal(groups.some((g) => g.rid.some((id) => id.includes('private') || id.includes('isolated'))), false, '私密/隔离没有混进任何日签')
    await screenshot('02-library-day-groups.png')
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false })
    await sleep(250)
    assert.equal(await evalJs(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true, '390窄屏日签无横向溢出')
    await screenshot('02b-day-groups-narrow.png')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })
    await sleep(200)

    // ── 空日也直达对应日期的空态，而不是回到最近全部列表。
    await evalJs(`document.querySelector('.nav-card[data-page="overview"]').click()`)
    assert.ok(await waitFor(`!!document.querySelector('.tide-day[data-day="${fx.keys.empty}"]') && !!document.querySelector('.tide-day[data-day="${fx.keys.empty}"].blank')`), '三天前的空邮戳存在且无原话')
    await evalJs(`document.querySelector('.tide-day[data-day="${fx.keys.empty}"]').click()`)
    assert.ok(await waitFor(`!!document.querySelector('.raw-day.is-target[data-day="${fx.keys.empty}"]') && !!document.querySelector('.raw-day-empty')`), '点空邮戳也直达那一天的空态')
    const empty = await evalJs(`({ text: document.querySelector('.raw-day-empty').textContent, items: document.querySelectorAll('.raw-day .item').length, title: document.querySelector('.raw-day-title').textContent, scope: document.querySelector('.raw-scope-text').textContent })`)
    assert.ok(empty.text.includes('这一天没有公开原话') && empty.items === 0, '空日明确说明没有公开原话：' + empty.text)
    assert.ok(empty.title.includes(fx.keys.empty.slice(5, 7).replace(/^0/, '')) || empty.title.includes(fx.keys.empty.slice(5, 7)), '空日标题仍有目标日期')
    assert.ok(empty.scope.includes('正在翻阅'), '空日也标出正在翻阅哪天')
    await screenshot('03-empty-day.png')

    // ── D. 年轮：操作说明、真实右键拖动平移、左键旋转、键盘平移、复位。
    await evalJs(`document.querySelector('.nav-card[data-page="memory"]').click()`)
    assert.ok(await waitFor(`!!document.querySelector('#subtabs .tab[data-sub="graph"]')`))
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="graph"]').click()`)
    assert.ok(await waitFor(`!!document.querySelector('.ring-canvas') && !document.querySelector('#content .loading')`), '年轮画布加载')
    await sleep(300)
    const hint = await evalJs(`({ text: document.querySelector('.ring-key-hint').innerText, described: document.querySelector('.ring-canvas').getAttribute('aria-describedby'), hintId: document.querySelector('.ring-key-hint').id, tools: Array.from(document.querySelectorAll('.ring-tool')).map((b) => b.textContent), pan: document.querySelector('.ring-canvas').dataset.pan, readerMeta: document.querySelector('.ring-reader .orbit-reader-meta').innerText })`)
    for (const word of ['左键拖', '旋转', '右键拖', '平移', 'Shift', '滚轮', '缩放', '双击', '复位', '点星珠', '读全文']) assert.ok(hint.text.includes(word), '操作提示可见：' + word)
    assert.equal(hint.described, 'ringKeyHint'); assert.equal(hint.hintId, 'ringKeyHint', 'canvas aria-describedby 关联操作提示')
    assert.ok(hint.tools.some((x) => x.includes('自转')) && hint.tools.some((x) => x.includes('放大')) && hint.tools.some((x) => x.includes('缩小')) && hint.tools.some((x) => x.includes('复位')), '工具条：自转/旧记录/缩小/放大/复位')
    assert.equal(hint.pan, '0,0')
    assert.ok(hint.readerMeta.includes('时间 · 20') && !hint.readerMeta.includes('时间 · —'), '原话阅读卡的时间来自真实记录，不再显示占位横线：' + hint.readerMeta)
    await evalJs(`(() => { const b = Array.from(document.querySelectorAll('.ring-tool')).find((x) => x.textContent.includes('自转')); if (b.getAttribute('aria-pressed') === 'true') b.click(); return true })()`)
    await sleep(120)
    await screenshot('04-ring-controls.png')
    const rect = await evalJs(`(() => { const r = document.querySelector('.ring-canvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
    const x = Math.round(rect.x + rect.w * 0.5), y0 = Math.round(rect.y + rect.h * 0.48)
    const before = await evalJs(`({ selected: document.querySelector('.ring-reader-text').textContent, badge: document.querySelector('.ring-reader .orbit-layer-badge').textContent })`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y0, button: 'none', buttons: 0 })
    // 右键按下 → 拖动 → 松开，是真鼠标输入，不是直接改 dataset。
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: y0, button: 'right', buttons: 2, clickCount: 1 })
    const rightDown = await evalJs(`({ gesture: document.querySelector('.ring-canvas').dataset.gesture, button: document.querySelector('.ring-canvas').dataset.gestureButton, cursor: getComputedStyle(document.querySelector('.ring-canvas')).cursor })`)
    assert.equal(rightDown.gesture, 'pan'); assert.equal(rightDown.button, 'right'); assert.equal(rightDown.cursor, 'move', '右键按下进入平移态，光标明确变为 move')
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 64, y: y0 + 38, button: 'right', buttons: 2 })
    await sleep(120)
    await screenshot('05-ring-right-drag.png')
    const moved = await evalJs(`({ pan: document.querySelector('.ring-canvas').dataset.pan, gesture: document.querySelector('.ring-canvas').dataset.gesture })`)
    assert.equal(moved.gesture, 'pan'); assert.deepEqual(moved.pan.split(',').map(Number), [64, 38], '右拖位移直接累计为画布平移')
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 64, y: y0 + 38, button: 'right', buttons: 0, clickCount: 1 })
    await sleep(100)
    const afterRight = await evalJs(`({ last: document.querySelector('.ring-canvas').dataset.lastGesture, gesture: document.querySelector('.ring-canvas').dataset.gesture || '', selected: document.querySelector('.ring-reader-text').textContent, badge: document.querySelector('.ring-reader .orbit-layer-badge').textContent })`)
    assert.equal(afterRight.last, 'pan'); assert.equal(afterRight.gesture, '')
    assert.equal(afterRight.selected, before.selected); assert.equal(afterRight.badge, before.badge, '右键拖动不误选星珠，阅读卡保持原记录')
    // 普通左键拖动仍走旋转，不改 pan；松手也不应误选。
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: y0, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 44, y: y0 + 6, button: 'left', buttons: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 44, y: y0 + 6, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(80)
    const afterLeft = await evalJs(`({ last: document.querySelector('.ring-canvas').dataset.lastGesture, pan: document.querySelector('.ring-canvas').dataset.pan, spin: Array.from(document.querySelectorAll('.ring-tool')).find((b) => b.textContent.includes('自转') || b.textContent.includes('已暂停')).getAttribute('aria-pressed') })`)
    assert.equal(afterLeft.last, 'rotate'); assert.equal(afterLeft.pan, '64,38'); assert.equal(afterLeft.spin, 'false', '左拖旋转但不改变平移量')
    // Shift+方向键也能平移；复位回到 pan 0,0 并恢复自转。
    await evalJs(`(() => { const c = document.querySelector('.ring-canvas'); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true })); return true })()`)
    const afterKeys = await evalJs(`document.querySelector('.ring-canvas').dataset.pan`)
    assert.equal(afterKeys, '90,64', 'Shift+方向键每次平移26逻辑像素')
    const zoomed = await evalJs(`(() => { const b = Array.from(document.querySelectorAll('.ring-tool')); b.find((x) => x.textContent === '放大').click(); b.find((x) => x.textContent === '缩小').click(); return true })()`)
    assert.equal(zoomed, true)
    await evalJs(`document.querySelector('.ring-tool.ring-reset').click()`)
    assert.ok(await waitFor(`document.querySelector('.ring-canvas').dataset.pan === '0,0'`), '复位把平移清零')
    assert.equal(await evalJs(`Array.from(document.querySelectorAll('.ring-tool')).find((b) => b.textContent.includes('自转')).getAttribute('aria-pressed')`), 'true', '复位恢复自转')
    await sleep(150)
    await screenshot('06-ring-reset.png')

    // ── E. 超过一页：默认只展示最新80条，但能继续往前翻；次日签延续合并，不重复不丢。
    fxMany = makeFixture({ older: 75 }); srvMany = await mkServer(fxMany.root, fxMany.dir)
    await send('Page.navigate', { url: srvMany.base + '/ui' })
    assert.ok(await waitFor(`document.querySelectorAll('.nav-card').length === 5 && document.getElementById('pageTitle').textContent === '总览' && !!document.querySelector('.tide-card')`), '多记录库总览加载')
    await evalJs(`document.querySelector('.nav-card[data-page="memory"]').click()`)
    assert.ok(await waitFor(`document.querySelectorAll('.raw-item').length === 80 && !!document.querySelector('.raw-more-btn')`), '默认加载最新80条并出现继续往前翻')
    const firstPage = await evalJs(`({
      groups: Array.from(document.querySelectorAll('.raw-day')).map((s) => ({ day: s.dataset.day, count: s.querySelectorAll('.raw-item').length })),
      note: document.querySelector('.raw-more-note').textContent, btn: document.querySelector('.raw-more-btn').textContent,
      info: document.getElementById('rawSearchInfo').textContent, end: !!document.querySelector('.raw-more-end'), ids: Array.from(document.querySelectorAll('.raw-item')).map((n) => n.dataset.rid),
    })`)
    assert.deepEqual(firstPage.groups.map((g) => g.count), [3, 3, 2, 72], '第一页跨4天，最老那天被80条上限切开只显示最近72条')
    assert.equal(firstPage.groups[3].day, fxMany.keys.older); assert.equal(firstPage.note, '已显示最近 80 条，更早的原话还没翻完'); assert.equal(firstPage.btn, '继续往前翻'); assert.equal(firstPage.end, false)
    assert.ok(firstPage.info.includes('已加载 80 条') && firstPage.info.includes('还有更早的'), '口径如实说明只加载了最近80条：' + firstPage.info)
    await evalJs(`window.scrollTo(0, document.documentElement.scrollHeight)`)
    await sleep(200)
    await screenshot('07a-timeline-load-more.png')
    await evalJs(`document.querySelector('.raw-more-btn').click()`)
    assert.ok(await waitFor(`document.querySelectorAll('.raw-item').length === 83 && !document.querySelector('.raw-more-btn') && !!document.querySelector('.raw-more-end')`), '继续往前翻后补齐剩余3条，按钮换成到底提示')
    const allPage = await evalJs(`({
      groups: Array.from(document.querySelectorAll('.raw-day')).map((s) => ({ day: s.dataset.day, count: s.querySelectorAll('.raw-item').length })),
      ids: Array.from(document.querySelectorAll('.raw-item')).map((n) => n.dataset.rid), info: document.getElementById('rawSearchInfo').textContent,
      note: document.querySelector('.raw-more-note').textContent, end: document.querySelector('.raw-more-end').textContent,
    })`)
    assert.deepEqual(allPage.groups.map((g) => g.count), [3, 3, 2, 75], '翻完以后最老那天合并成完整75条，不拆成两个同号日签')
    assert.equal(new Set(allPage.ids).size, 83); assert.equal(allPage.ids.length, 83, '83条公开原话不重不漏')
    assert.ok(allPage.ids.includes('older-01') && allPage.ids.includes('older-75') && allPage.ids.includes('today-c'))
    assert.ok(allPage.info.includes('已加载 83 条') && allPage.info.includes('已到末尾') && allPage.info.includes('按天分成 4 栏'), '翻完后口径更新：' + allPage.info)
    assert.equal(allPage.note, '公开原话已经翻到最早一条'); assert.equal(allPage.end, '时间线的书页到底了')
    await evalJs(`window.scrollTo(0, document.documentElement.scrollHeight)`)
    await sleep(250)
    await screenshot('07-timeline-reached-oldest.png')
    assert.deepEqual(errors, [], '主流程无 console error / 异常 / CSP 错误')
  } finally {
    try { if (ws) ws.close() } catch { /* ignore */ }
    try { edge.kill() } catch { /* ignore */ }
    srv.dispose()
    if (srvMany) srvMany.dispose()
    if (fxMany) { try { rmSync(fxMany.root, { recursive: true, force: true }) } catch { /* ignore */ } }
    await sleep(150)
    try { rmSync(fx.root, { recursive: true, force: true }); rmSync(ud, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
