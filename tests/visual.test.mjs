/**
 * 「纸上天文台」视觉升级回归（静态规则 + 真实本地服务 + 本机 Edge/Chrome 无头；不联网、不碰真实数据）。
 * 覆盖：
 *   静态（无浏览器也可跑）：
 *     V1 五张导航卡仍在、原创团团/图标为本地内联 SVG；HTML/CSS/JS 无外链资源（http(s) 仅 SVG 命名空间与用户自选的模型 Base URL 说明）、无内联 onclick/onchange、无 innerHTML
 *     V2 CSS：暖纸 token、prefers-reduced-motion 关闭星屑/自转/上浮、无 url(...) 外链、无 @import
 *     V3 JS：自动整理页内 4 个 tab（运行状态/待审候选/模型归纳设置/整理日志）；星屑与计数在 reduced-motion 下短路；候选稿笺类名；echo 只读接口
 *   真实渲染：
 *     V4 总览「今日星报」：masthead / 摘星简报 / 8 张藏品卡 / 7 天潮汐 / 圆点星轨+点珠换全文 / 旧日回声；数字与 API 一致（无假数据）
 *     V5 无外部请求（performance resource 全部同源或 data:）
 *     V6 自动整理：页内 5 tab、点导航后 Key 设置卡一键可达（无需滚动过候选）、整理台三灯、候选稿笺可展开、点「收入记忆册」真实升格
 *     V7 记忆年轮：深蓝舞台 canvas + 角部罗盘 + 图例计数 + 自转/复位按钮
 *     V8 prefers-reduced-motion：matchMedia 生效、团团眼睛/轨道动画为 none、升格成功不产生星屑
 *     V9 空状态：没有旧原话时旧日回声显示团团空态；未配置模型显示「可选模型未配置」中性印章
 *     V10 旧日回声接口：只返回今天之前的公开原话，私密/隔离永不出现，seed 确定性，空库返回 null
 * 浏览器找不到时如实 skip。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) // fetch/undici 禁用端口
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
const findBrowser = () => [
  process.env.EDGE_PATH, process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean).find((p) => existsSync(p)) || ''

const dayOf = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }

// ── 静态规则 ─────────────────────────────────────────────
test('纸上天文台静态规则：本地资源、原创 SVG、无外链、无内联事件、reduced-motion、页内 5 tab', () => {
  const html = readFileSync(join(ROOT, 'ui', 'workbench.html'), 'utf8')
  const css = readFileSync(join(ROOT, 'ui', 'workbench.css'), 'utf8')
  const js = readFileSync(join(ROOT, 'ui', 'workbench.js'), 'utf8')

  // 五张导航卡 + 每张带原创内联 SVG 图标
  assert.equal((html.match(/class="nav-card"/g) || []).length, 5, 'HTML 恰好 5 张 nav-card（class 单值）')
  for (const p of ['overview', 'modules', 'memory', 'organize', 'data']) assert.ok(html.includes(`data-page="${p}"`), `nav-card 保留 ${p}`)
  assert.ok(html.includes('id="brandMascot"') && html.includes('mascot-orbit') && html.includes('mascot-eye'), '品牌区有原创「团团」小星云 SVG（轨道 + 眼睛）')
  assert.ok(html.includes('id="navCards"') && html.includes('id="subtabs"') && html.includes('id="content"') && html.includes('id="toast"'), '工作台骨架 id 保留')
  assert.ok(html.includes('aria-label="团团'), '团团按钮有可读名称')
  // 无内联事件、无外链脚本/样式/图片（favicon 是 data: URI，允许）
  assert.equal(/<script[^>]+src="(?!\/ui\/)/.test(html), false, '只加载本地 /ui/workbench.js')
  assert.equal(/onclick=|onchange=|oninput=|onload=/.test(html), false, 'HTML 零内联事件')
  const hrefs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1])
  for (const h of hrefs) assert.ok(h.startsWith('/ui/') || h.startsWith('data:'), `HTML 资源全部本地：${h.slice(0, 40)}`)
  assert.equal(/@import|url\(\s*['"]?https?:/i.test(css), false, 'CSS 无 @import / 远程 url()')
  assert.equal(/url\(/i.test(css), false, 'CSS 不引用任何外部图片/字体文件（全部 CSS/SVG 生成）')
  assert.ok(!/innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML/.test(js), 'JS 不拼 HTML（只用 textContent / createElement）')
  // 只允许相对本机的 API 路径；JS 中的 http(s) 只应是 SVG 命名空间与用户自选的模型服务默认地址（不是被加载的资源）
  const urls = [...js.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0])
  for (const u of urls) assert.ok(u === 'http://www.w3.org/2000/svg' || /^https:\/\/(dashscope\.aliyuncs\.com|api\.openai\.com)\//.test(u), `JS 无意外外链：${u}`)
  assert.equal(/fetch\(\s*['"]https?:/.test(js), false, 'JS 不向外部地址发请求')

  // 暖纸 token 与夜观台
  assert.ok(/--bg:\s*#F5EFE2/.test(css) && /--panel:\s*#FFFBF3/.test(css), '暖纸底/卡片 token')
  assert.ok(/--accent:\s*#2E7568/.test(css) && /--gold:\s*#C3923D/.test(css), '墨绿/铜金 token')
  assert.ok(/--night-0:\s*#071827/.test(css), '年轮深蓝夜观台 token')
  assert.ok(/--serif:/.test(css), 'editorial serif 回退栈（离线）')
  // 数字排版：统计/邮戳/收藏架/ribbon 用齐线等宽 --num，mast-date 用齐线衬线 --num-serif
  assert.ok(/--num:\s*"Bahnschrift"/.test(css) && /--num-serif:\s*"Cambria"/.test(css), '数字字体 token：--num=Bahnschrift / --num-serif=Cambria')
  for (const sel of ['.stat .num', '.digest-num b', '.collect-num', '.orbit-core strong', '.ribbon-item b', '.collect-shelf .shelf-item b', '.tide-seal-n']) {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(esc + ' \\{[^}]*font-family: var\\(--num\\)')
    assert.ok(re.test(css), sel + ' 使用 --num 齐线等宽数字')
  }
  assert.ok(/\.mast-date \{[^}]*font-family: var\(--num-serif\)/.test(css), '.mast-date 使用 --num-serif 齐线衬线')
  assert.ok(!/\.(stat \.num|collect-num|tide-seal-n)[^{]*\{[^}]*font-family: var\(--serif\)/.test(css), '统计数字不再回退到旧式 serif 数字')
  // reduced-motion：关闭星屑/自转/上浮
  const rm = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)
  assert.ok(rm, 'CSS 有 prefers-reduced-motion 块')
  assert.ok(/\.mascot-eye, \.mascot-orbit \{ animation: none !important; \}/.test(rm[1]), 'reduced-motion 关闭团团眨眼/轨道自转')
  assert.ok(/\.card:hover, \.collect-card:hover, \.btn:hover, \.nav-card:hover, \.tide-day:hover \{ transform: none; \}/.test(rm[1]), 'reduced-motion 关闭卡片上浮')
  assert.ok(/if \(reducedMotion\(\)\) return;/.test(js), '星屑在 reduced-motion 下不生成')
  assert.ok(/if \(reducedMotion\(\) \|\| n <= 0 \|\| n > 100000\) return;/.test(js), '数字滚动在 reduced-motion 下直接显示真实值')

  // 自动整理页内 5 tab（1.3.0：新增「对话压缩」）
  const orgBlock = js.slice(js.indexOf('organize: {'), js.indexOf('data: {'))
  for (const [id, label] of [['status', '运行状态'], ['candidates', '待审候选'], ['settings', '模型归纳设置'], ['compression', '对话压缩'], ['logs', '整理日志']]) {
    assert.ok(new RegExp(`id: '${id}', label: '${label}'`).test(orgBlock), `自动整理页内 tab：${label}`)
  }
  assert.ok(orgBlock.includes("dyn: 'candCount'"), '待审候选 tab 的数量来自真实接口（dyn candCount）')
  // 候选稿笺 / 整理台 / 年轮罗盘 / 旧日回声
  assert.ok(js.includes("class: 'cand-row cand-paper'"), '候选稿笺化类名')
  assert.ok(js.includes("class: 'org-flow'"), '今日整理台三灯')
  assert.ok(js.includes("class: 'ring-compass'"), '年轮角部罗盘（装饰）')
  assert.ok(js.includes("apiGet(`echo?seed=") && js.includes("el('div', { class: 'echo-empty' }"), '旧日回声 + 空态')
  // 无假数据占位：数字都从入参/接口来
  assert.ok(js.includes('Number(today && today.raw) || 0') && js.includes('countUp(b, Number(val) || 0)'), '藏品卡/简报数字来自真实数据')
  assert.equal(/999\+|今日\+999|签到奖励|付费解锁/.test(js + html + css), false, '无假数据/付费诱导文案')
})

// ── 真实渲染 ─────────────────────────────────────────────
const mkServer = async (root, data, { extraApply } = {}) => {
  const port = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir: data, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: join(root, 'secrets'), ...(extraApply || {}) })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }
  return { base, dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } } }
}

test('真实渲染：今日星报 / 自动整理整理台与 Key 一键可达 / 年轮 / 旧日回声 / reduced-motion / 空状态', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  const tmpRoot = mkdtempSync(join(tmpdir(), 'visual-test-'))
  const dir = join(tmpRoot, 'data'); mkdirSync(dir, { recursive: true })
  const now = Date.now()
  const todayKey = dayOf(now)
  // 原话：今天 1 条 + 过去 5 天各 1 条（公开），另加 1 条 private + 1 条 isolated 旧原话（永远不能出现在回声里）
  const pub = []
  for (let i = 1; i <= 5; i++) pub.push({ rid: 'r' + i, uid: 'u' + i, at: now - i * 86400e3, sid: 's1', who: i % 2 ? '用户' : '助手', text: `旧日原话第${i}句：端口 7227 的网关入口检查` })
  const todayRec = { rid: 'r0', uid: 'u0', at: now - 60000, sid: 's1', who: '用户', text: '今天的原话：把工作台换成纸上天文台' }
  mkdirSync(join(dir, 'raw', todayKey), { recursive: true })
  writeFileSync(join(dir, 'raw', todayKey, 's1.jsonl'), [todayRec, ...pub].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  writeFileSync(join(dir, 'raw', todayKey, 'priv.jsonl'), [
    JSON.stringify({ rid: 'rp', uid: 'up', at: now - 2 * 86400e3, sid: 's2', ns: 'private', who: '用户', text: 'PRIV_ECHO_CANARY 私密旧原话不应被回声' }),
    JSON.stringify({ rid: 'ri', uid: 'ui', at: now - 3 * 86400e3, sid: 's3', ns: 'isolated', who: '用户', text: 'ISO_ECHO_CANARY 隔离旧原话不应被回声' }),
  ].join('\n') + '\n', 'utf8')
  // 事实：今天 2 条 + 过去 4 条
  const facts = []
  for (let i = 1; i <= 4; i++) facts.push({ id: 'f' + i, at: now - i * 86400e3, layer: i % 2 ? 'L2' : 'L3', text: `旧事实 ${i}：端口 7227 网关入口检查`, ref: 'r' + i, audit: 'ok' })
  facts.push({ id: 'f5', at: now - 30000, layer: 'L2', text: '今天新事实：工作台主题叫纸上天文台', ref: 'r0', audit: 'ok' })
  facts.push({ id: 'f6', at: now - 20000, layer: 'L3', text: '今天新事实：左侧保留五张大卡', ref: 'r0', audit: 'ok' })
  writeFileSync(join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
  // 候选稿笺：1 条长正文（测试「展开全文」）
  mkdirSync(join(dir, 'experiences', 'work'), { recursive: true })
  const longBody = '遇到端口入口检查就先核对监听与转发，再归档日志。' + '这一句用来把正文撑长到可以折叠展示，方便测试展开全文按钮。'.repeat(6)
  writeFileSync(join(dir, 'experiences', 'work', 'cand-visual-1.md'), ['---', 'zone: work', 'when: 端口, 网关', `at: ${todayKey}`, 'source: auto-distill', 'status: candidate', 'evidence: f1', '---', longBody].join('\n') + '\n', 'utf8')

  const srv = await mkServer(tmpRoot, dir)
  const base = srv.base
  const dbgPort = await freePort()
  const ud = mkdtempSync(join(tmpdir(), 'visual-test-ud-'))
  const edge = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${ud}`, `--remote-debugging-port=${dbgPort}`, 'about:blank'], { stdio: 'ignore' })
  let srv2 = null
  let srv3 = null
  let root2 = null
  let root3 = null
  try {
    let target = null
    for (let i = 0; i < 100; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); target = l.find((x) => x.type === 'page'); if (target) break } catch { /* retry */ } await sleep(200) }
    assert.ok(target, '无头浏览器调试端口就绪')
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
      pending.set(i, (m) => { clearTimeout(timer); if (m && m.error) { rej(new Error('CDP 错误：' + method + '：' + JSON.stringify(m.error).slice(0, 200))); return } res(m) })
      try { ws.send(JSON.stringify({ id: i, method, params })) } catch (e) { clearTimeout(timer); pending.delete(i); rej(e) }
    })
    ws.addEventListener('close', () => { for (const [id, fn] of pending) { try { fn({ error: { message: 'CDP 连接已关闭' } }) } catch { /* ignore */ } } pending.clear() })
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (r.result && r.result.exceptionDetails) throw new Error('eval 失败：' + JSON.stringify(r.result.exceptionDetails).slice(0, 300))
      return r.result && r.result.result ? r.result.result.value : undefined
    }
    const waitFor = async (expr, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(100) } return false }
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })

    const load = async (url) => {
      await send('Page.navigate', { url })
      assert.ok(await waitFor(`document.querySelectorAll('.nav-card').length === 5 && document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览'`), '总览页加载')
      assert.ok(await waitFor(`!document.querySelector('#content .loading') && document.querySelectorAll('#content .card').length > 0`), '总览内容渲染完成')
    }
    const goto = async (page, sub) => {
      await evalJs(`(() => { const c = document.querySelector('.nav-card[data-page="${page}"]'); if (c) c.click(); return true })()`)
      if (sub) {
        assert.ok(await waitFor(`!!document.querySelector('#subtabs .tab[data-sub="${sub}"]')`), `子标签 ${page}/${sub} 出现`)
        await evalJs(`(() => { const t = document.querySelector('#subtabs .tab[data-sub="${sub}"]'); if (t) t.click(); return true })()`)
      }
      assert.ok(await waitFor(`!document.querySelector('#content .loading') && document.querySelectorAll('#content .card, #content .item').length > 0`), `${page}/${sub || ''} 渲染完成`)
      await sleep(250)
    }
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await load(base + '/ui')

    // ── V4 总览「今日星报」
    const ov = await (await fetch(base + '/api/wb/overview')).json()
    const v4 = await evalJs(`(() => {
      const q = (s) => document.querySelector(s); const qa = (s) => Array.from(document.querySelectorAll(s));
      const dots = qa('.orbit-dot');
      return {
        mast: !!q('.masthead') && !!q('.masthead .mascot'),
        mastText: q('.masthead') ? q('.masthead').textContent : '',
        digest: !!q('.digest') && qa('.digest-num').length === 3,
        digestNums: qa('.digest-num b').map((b) => b.textContent),
        collect: qa('.collect-card').length,
        collectIcons: qa('.collect-card .collect-ico svg').length,
        collectNums: qa('.collect-num').map((b) => b.textContent),
        shelf: qa('.collect-shelf .shelf-item').length,
        shelfText: q('.collect-shelf') ? q('.collect-shelf').textContent : '',
        tide: qa('.tide-day').length,
        seals: qa('.tide-day .tide-seal').length,
        sealInked: qa('.tide-day.inked .tide-seal').length,
        sealToday: qa('.tide-day.today .tide-seal').length,
        tape: !!q('.echo-card .echo-tape') && !!q('.echo-card .echo-clip'),
        moreStatus: (() => { const d = q('details.more-status'); return d ? { closed: !d.open, inOverview: true } : null })(),
        topCards: qa('#content > *').map((n) => String(n.className || '')).slice(0, 12),
        dots: dots.length,
        readerBefore: q('.orbit-reader-text') ? q('.orbit-reader-text').textContent : '',
        readerIsBook: !!q('.orbit-reader') && qa('.orbit-reader .orbit-meta, .orbit-reader .orbit-reader-meta span').length >= 1,
        echo: !!q('.echo-card') && !!q('.echo-text') && q('.echo-text').textContent.length > 0,
        echoText: q('.echo-text') ? q('.echo-text').textContent : '',
        echoBtn: qa('.echo-wrap button').some((b) => b.textContent.includes('再翻一页')),
        order: qa('#content > *').map((n) => String(n.className || '').split(' ')[0]).slice(0, 6),
      };
    })()`)
    assert.equal(v4.mast, true, '晨报 masthead + 团团存在')
    assert.ok(v4.mastText.includes('纸上天文台') && /星期[日一二三四五六]/.test(v4.mastText), 'masthead 显示日期/星期与主题')
    assert.ok(v4.mastText.includes('本地保存正常'), 'masthead 显示真实本地保存状态印章')
    assert.ok(v4.mastText.includes('可选模型未配置'), '未配置模型时显示中性「可选模型未配置」印章（不谎称已配置）')
    assert.equal(v4.digest, true, '摘星简报三段数字')
    assert.equal(v4.collect, 3, '3 张主藏品卡（原话 / 有效事实 / 原文天数）')
    assert.equal(v4.collectIcons, 3, '每张主藏品卡有原创 SVG 图标')
    assert.equal(v4.shelf, 5, '其余 5 项计数并入安静的收藏册')
    assert.ok(v4.shelfText.includes('收藏册') && v4.shelfText.includes('规律') && v4.shelfText.includes('里程碑'), '收藏册展示规律/经验/日记/信/里程碑：' + v4.shelfText.slice(0, 80))
    assert.equal(v4.seals, 7, '潮汐 7 枚邮戳印记')
    assert.ok(v4.sealInked >= 1, `有原话的日期盖了墨色邮戳（${v4.sealInked} 枚）`)
    assert.equal(v4.sealToday, 1, '今天盖金环邮戳')
    assert.equal(v4.tape, true, '旧日回声像夹在书里的便签（纸胶带 + 回形针）')
    assert.equal(v4.moreStatus && v4.moreStatus.closed, true, '「更多状态 / 系统体检」默认折叠（首屏不先看到插件版本/工具数/YAML）')
    await sleep(700) // 等数字滚动（420ms）落定
    const nums = await evalJs(`Array.from(document.querySelectorAll('.collect-num')).map((b) => b.textContent)`)
    assert.equal(Number(nums[0]), ov.rawCount, `藏品卡「原话」= API rawCount（${nums[0]} vs ${ov.rawCount}）`)
    assert.equal(Number(nums[1]), ov.live, `藏品卡「有效事实」= API live（${nums[1]} vs ${ov.live}）`)
    const dnums = await evalJs(`Array.from(document.querySelectorAll('.digest-num b')).map((b) => b.textContent)`)
    assert.equal(Number(dnums[0]), ov.today.raw, '摘星简报「今日新原话」= API today.raw')
    assert.equal(Number(dnums[1]), ov.today.facts, '摘星简报「今日新事实」= API today.facts')
    assert.equal(Number(dnums[2]), ov.today.streak, '摘星简报「连续记录」= API today.streak')
    assert.ok(ov.today.streak >= 5, `连续记录天数真实计算（${ov.today.streak}）`)
    assert.equal(ov.today.week.length, 7, '近 7 天潮汐数据 7 天')
    assert.equal(ov.today.week[6].date, ov.today.date, '潮汐最后一天是今天')
    assert.equal(v4.tide, 7, '潮汐 7 枚日戳')
    assert.ok(v4.dots >= 4, `总览圆点星轨保留（${v4.dots} 个圆点）`)
    assert.ok(v4.readerBefore.length > 0, '星轨右侧全文阅读卡有内容')
    // 点珠换全文
    const changed = await evalJs(`(async () => {
      const dots = Array.from(document.querySelectorAll('.orbit-dot')); const before = document.querySelector('.orbit-reader-text').textContent;
      dots[dots.length - 1].click();
      for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 100)); const t = document.querySelector('.orbit-reader-text').textContent; if (t && t !== before) return { ok: true, t }; }
      return { ok: false, t: document.querySelector('.orbit-reader-text').textContent };
    })()`)
    assert.equal(changed.ok, true, '点另一个圆点，右侧全文阅读切换内容')
    assert.equal(v4.echo, true, '旧日回声有真实旧原话')
    assert.ok(v4.echoText.includes('旧日原话第'), '旧日回声来自旧原话')
    assert.ok(!v4.echoText.includes('CANARY'), '旧日回声不含私密/隔离内容')
    assert.equal(v4.echoBtn, true, '有「再翻一页」按钮')
    // 再翻一页
    const flip = await evalJs(`(async () => {
      const btn = Array.from(document.querySelectorAll('.echo-wrap button')).find((b) => b.textContent.includes('再翻一页'));
      btn.click();
      for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 100)); if (!btn.disabled && document.querySelector('.echo-text') && document.querySelector('.echo-text').textContent.includes('旧日原话第')) return document.querySelector('.echo-text').textContent; }
      return '';
    })()`)
    assert.ok(flip.includes('旧日原话第') && !flip.includes('CANARY'), '「再翻一页」仍只返回公开旧原话')
    assert.ok(v4.order.indexOf('masthead') === 0 && v4.order.indexOf('digest') === 1, '总览顺序：晨报 → 摘星简报 → …：' + v4.order.join(' → '))
    const idxOf = (cls) => v4.topCards.findIndex((c) => c.split(' ').includes(cls))
    assert.ok(idxOf('collect-strip') > idxOf('digest') && idxOf('tide-card') > idxOf('collect-strip'), '总览顺序：摘星 → 藏品 → 潮汐：' + v4.topCards.join(' → '))
    assert.ok(idxOf('more-status') > idxOf('echo-wrap'), '「更多状态」收进总览末尾 details：' + v4.topCards.join(' → '))
    assert.ok(idxOf('orbit-card') > idxOf('tide-card'), '星轨卡保留（潮汐之后）：' + v4.topCards.join(' | '))

    // ── V5 无外部请求
    const ext = await evalJs(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => !n.startsWith(${JSON.stringify(base)}) && !n.startsWith('data:'))`)
    assert.deepEqual(ext, [], '页面只请求本机同源资源：' + ext.join(', '))

    // ── V6 自动整理：页内 5 tab 互斥视图、运行状态晨报式概览 + 三个快捷入口、候选稿笺
    await evalJs(`(() => { document.querySelector('.nav-card[data-page="organize"]').click(); return true })()`)
    assert.ok(await waitFor(`!!document.getElementById('orgGoCandidates') && !document.querySelector('#content .loading')`), '点「自动整理」默认进入运行状态概览（晨报式 + 三个快捷入口）')
    assert.ok(await waitFor(`document.querySelectorAll('#subtabs .tab').length === 5`), '自动整理页内 5 个 tab')
    const tabs = await evalJs(`Array.from(document.querySelectorAll('#subtabs .tab')).map((t) => ({ sub: t.dataset.sub, label: t.textContent, sel: t.getAttribute('aria-selected'), ctrl: t.getAttribute('aria-controls') }))`)
    assert.deepEqual(tabs.map((x) => x.sub), ['status', 'candidates', 'settings', 'compression', 'logs'], 'tab 顺序：运行状态/待审候选/模型归纳设置/对话压缩/整理日志')
    assert.ok(tabs[0].label.includes('运行状态') && tabs[1].label.includes('待审候选') && tabs[2].label.includes('模型归纳设置') && tabs[3].label.includes('对话压缩') && tabs[4].label.includes('整理日志'), 'tab 名称')
    assert.ok(tabs.every((x) => x.ctrl === 'content'), 'tab 全部 aria-controls=content')
    assert.equal(tabs[0].sel, 'true', '默认选中运行状态')
    await sleep(300)
    const candTab = await evalJs(`document.querySelector('#subtabs .tab[data-sub="candidates"]').textContent`)
    assert.ok(/待审候选\s*·\s*1/.test(candTab), `待审候选 tab 数量来自真实接口（${candTab}）`)
    const flow = await evalJs(`(() => { const f = document.querySelector('.org-flow'); return { steps: document.querySelectorAll('.org-flow .flow-step').length, lit: document.querySelectorAll('.org-flow .flow-step.lit').length, text: f ? f.textContent : '' } })()`)
    assert.equal(flow.steps, 3, '今日整理台三枚小灯（拾取原话 → 生成候选 → 人审入册）')
    assert.ok(flow.lit >= 1, '至少「拾取原话」灯亮（本地规则反思默认可用的真实状态）')
    assert.ok(flow.text.includes('纸笔整理照常可用') || flow.lit >= 2, '未选模型时给出中性提示，不把模型画成必需')
    // 运行状态 = 真正的互斥概览：只有概览卡 + 三个快捷入口；候选/表单/日志都不铺在下面
    const statusView = await evalJs(`(() => ({
      card: !!document.querySelector('.org-status-card'),
      distill: !!document.getElementById('distillCard'),
      org: !!document.getElementById('organizeCard'),
      cand: !!document.getElementById('orgCandidates'),
      quick: ['orgGoCandidates', 'orgGoSettings', 'orgGoLogs'].map((id) => !!document.getElementById(id)),
      text: document.querySelector('.org-status-card') ? document.querySelector('.org-status-card').textContent : '',
    }))()`)
    assert.equal(statusView.card, true, '运行状态 tab 有晨报式概览卡')
    assert.equal(statusView.distill, false, '运行状态 tab 不再同屏铺开模型归纳设置表单')
    assert.equal(statusView.org, false, '运行状态 tab 不再同屏铺开整理操作卡与候选')
    assert.equal(statusView.cand, false, '运行状态 tab 不渲染候选列表')
    assert.deepEqual(statusView.quick, [true, true, true], '运行状态 tab 三个快捷入口：去审候选 / 配置模型 / 看日志')
    // 点「配置模型」快捷入口 → 直达设置 tab（Key 设置一键可达且不重复）
    await evalJs(`document.getElementById('orgGoSettings').click()`)
    assert.ok(await waitFor(`!!document.getElementById('distillCard') && !document.getElementById('organizeCard') && !document.querySelector('#content .loading')`), '快捷入口「配置模型」直达模型归纳设置 tab')
    assert.ok(await waitFor(`document.querySelector('#subtabs .tab[data-sub="settings"]').getAttribute('aria-selected') === 'true'`), '快捷入口把选中态切到设置 tab')
    // 回运行状态，再点「去审候选」→ 直达候选 tab
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="status"]').click()`)
    assert.ok(await waitFor(`!!document.getElementById('orgGoCandidates')`), '回到运行状态 tab')
    await evalJs(`document.getElementById('orgGoCandidates').click()`)
    assert.ok(await waitFor(`!!document.getElementById('organizeCard') && !!document.getElementById('orgCandidates') && !document.getElementById('distillCard')`), '快捷入口「去审候选」直达待审候选 tab')
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="status"]').click()`)
    assert.ok(await waitFor(`!!document.getElementById('orgGoLogs')`), '回到运行状态 tab（准备测看日志）')
    await evalJs(`document.getElementById('orgGoLogs').click()`)
    assert.ok(await waitFor(`document.getElementById('content').textContent.includes('整理日志') && !document.getElementById('distillCard')`), '快捷入口「看日志」直达整理日志 tab')
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="status"]').click()`)
    assert.ok(await waitFor(`!!document.getElementById('orgGoCandidates')`), '回到运行状态 tab（准备测设置）')

    // 设置 tab：只剩模型归纳设置（Key 一键可达的直达入口）
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="settings"]').click()`)
    assert.ok(await waitFor(`!!document.getElementById('distillCard') && !document.querySelector('#content .loading')`), '模型归纳设置 tab 直接显示 #distillCard')
    await sleep(250)
    const settingsOnly = await evalJs(`({ card: !!document.getElementById('distillCard'), org: !!document.getElementById('organizeCard'), provider: !!document.getElementById('distillProvider'), status: document.getElementById('distillStatus') ? document.getElementById('distillStatus').textContent : '' })`)
    assert.equal(settingsOnly.card, true, '设置 tab 有 #distillCard')
    assert.equal(settingsOnly.org, false, '设置 tab 不再重复渲染整理操作卡')
    assert.ok(settingsOnly.provider, '设置 tab 有服务商下拉')
    assert.ok(settingsOnly.status.includes('未选择模型服务'), '未选择状态中性（未选择模型服务）')

    // 候选 tab：稿笺化 + 展开全文
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="candidates"]').click()`)
    assert.ok(await waitFor(`document.querySelectorAll('#orgCandidates .cand-row.cand-paper').length === 1`), '候选稿笺渲染（.cand-row.cand-paper）')
    const cand = await evalJs(`(() => {
      const row = document.querySelector('#orgCandidates .cand-row.cand-paper');
      const slug = row.dataset.slug;
      return {
        slug,
        strip: row.style.getPropertyValue('--strip'),
        promote: !!document.getElementById('orgPromote-' + slug) && document.getElementById('orgPromote-' + slug).textContent,
        undo: !!document.getElementById('orgUndo-' + slug) && document.getElementById('orgUndo-' + slug).textContent,
        bodyBefore: row.querySelector('.cand-body').textContent.length,
        more: Array.from(row.querySelectorAll('button')).some((b) => b.textContent === '展开全文'),
        when: row.textContent.includes('触发：端口、网关'),
        ev: row.textContent.includes('依据：f1'),
        primaryBtns: Array.from(row.querySelectorAll('button')).filter((b) => b.classList.contains('primary')).map((b) => b.textContent),
        undoNote: row.querySelector('.cand-undo-note') ? row.querySelector('.cand-undo-note').textContent : '',
        undoClass: document.getElementById('orgUndo-' + slug) ? document.getElementById('orgUndo-' + slug).className : '',
        star: !!row.querySelector('.cand-tag .cand-star'),
        neutral: row.classList.contains('cand-neutral'),
        bodySize: parseFloat(getComputedStyle(row.querySelector('.cand-body')).fontSize),
        foot: row.querySelector('.cand-foot') ? row.querySelector('.cand-foot').textContent : '',
        top: !!row.querySelector('.cand-body-top'),
      };
    })()`)
    assert.equal(cand.slug, 'cand-visual-1', '候选 dataset.slug 保留')
    assert.ok(cand.strip && cand.strip !== '', '候选有层彩细条 --strip')
    assert.ok(cand.promote && cand.promote.includes('收入记忆册'), '主操作「收入记忆册」')
    assert.ok(cand.undo && cand.undo.includes('让它飘走'), '克制操作「让它飘走」')
    assert.deepEqual(cand.primaryBtns, ['收入记忆册'], '每张候选卡只有一个实心主按钮「收入记忆册」')
    assert.ok(cand.undoClass.includes('text-danger') && !cand.undoClass.includes('danger-ghost') && !cand.undoClass.includes('primary'), '「让它飘走」是低调文字按钮，不与主按钮抢层级：' + cand.undoClass)
    assert.ok(cand.undoNote.includes('撤销候选'), '「让它飘走」旁注明是撤销候选：' + cand.undoNote)
    assert.equal(cand.star, true, '模型候选没有层时用中性星点标记（不留空）')
    assert.equal(cand.neutral, true, '无层候选用中性稿笺样式 cand-neutral')
    assert.ok(cand.bodySize >= 15, `候选正文是主角（≥15px，实测 ${cand.bodySize}px）`)
    assert.equal(cand.top, true, '候选结构：正文 + 动作在上，ID/触发/依据缩到脚注')
    assert.ok(cand.foot.includes('触发：端口、网关') && cand.foot.includes('依据：f1') && cand.foot.includes('cand-visual-1'), 'ID/触发/依据收在脚注区：' + cand.foot.slice(0, 120))
    assert.equal(cand.more, true, '长正文候选有「展开全文」')
    assert.equal(cand.when, true, '显示触发来源')
    assert.equal(cand.ev, true, '显示依据')
    await evalJs(`Array.from(document.querySelectorAll('#orgCandidates .cand-row button')).find((b) => b.textContent === '展开全文').click()`)
    await sleep(150)
    const candAfter = await evalJs(`(() => { const row = document.querySelector('#orgCandidates .cand-row'); return { len: row.querySelector('.cand-body').textContent.length, more: Array.from(row.querySelectorAll('button')).some((b) => b.textContent === '收起全文') } })()`)
    assert.ok(candAfter.len > cand.bodyBefore && candAfter.more, '「展开全文」展开完整候选正文（不改写候选原文）')

    // 日志 tab
    await evalJs(`document.querySelector('#subtabs .tab[data-sub="logs"]').click()`)
    assert.ok(await waitFor(`!document.querySelector('#content .loading') && document.querySelectorAll('#content .card').length >= 1`), '整理日志 tab 渲染')
    assert.ok(await evalJs(`document.getElementById('content').textContent.includes('整理日志')`), '整理日志页有日志卡')

    // ── V7 记忆年轮
    await goto('memory', 'graph')
    assert.ok(await waitFor(`!!document.querySelector('.ring-stage canvas.ring-canvas')`), '年轮深蓝舞台 canvas 渲染')
    const ring = await evalJs(`(() => {
      const c = document.querySelector('.ring-canvas');
      const lg = document.querySelector('.ring-legend');
      return {
        aria: c.getAttribute('aria-label') || '',
        compass: !!document.querySelector('.ring-compass'),
        compassHidden: document.querySelector('.ring-compass').getAttribute('aria-hidden') === 'true',
        stage: getComputedStyle(document.querySelector('.ring-stage')).backgroundColor,
        legendKeys: document.querySelectorAll('.ring-legend .ring-key').length,
        legendCounts: Array.from(document.querySelectorAll('.ring-legend .ring-layer-key .ring-key')).map((n) => n.textContent),
        tools: Array.from(document.querySelectorAll('.ring-tool')).map((b) => b.textContent),
        reader: !!document.querySelector('.ring-reader'),
      };
    })()`)
    assert.ok(/记忆年轮关系图：\d+ 句原话、\d+ 条有效事实、\d+ 个里程碑/.test(ring.aria), '年轮 canvas aria-label 保留：' + ring.aria)
    assert.equal(ring.compass, true, '年轮角部刻度罗盘存在')
    assert.equal(ring.compassHidden, true, '罗盘纯装饰 aria-hidden')
    assert.ok(ring.legendCounts.length >= 2 && ring.legendCounts.every((t) => /·\s*\d+/.test(t)), '图例各层带真实计数：' + ring.legendCounts.join(' | '))
    assert.ok(ring.tools.some((x) => x.includes('自转')) && ring.tools.some((x) => x.includes('复位')), '年轮保留自转/复位控制')
    assert.equal(ring.reader, true, '年轮右侧阅读卡保留')

    // ── V8 reduced-motion + 真实升格不产生星屑
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await load(base + '/ui')
    const rmState = await evalJs(`({ mm: window.matchMedia('(prefers-reduced-motion: reduce)').matches, eye: getComputedStyle(document.querySelector('.mascot-eye')).animationName, orbit: getComputedStyle(document.querySelector('.mascot-orbit')).animationName })`)
    assert.equal(rmState.mm, true, 'reduced-motion 媒体查询生效')
    assert.equal(rmState.eye, 'none', 'reduced-motion 下团团眨眼动画关闭')
    assert.equal(rmState.orbit, 'none', 'reduced-motion 下团团轨道自转关闭')
    await goto('organize', 'candidates')
    assert.ok(await waitFor(`document.querySelectorAll('#orgCandidates .cand-row').length === 1`), '候选页就绪（准备真实升格）')
    await evalJs(`document.getElementById('orgPromote-cand-visual-1').click()`)
    assert.ok(await waitFor(`document.getElementById('content').textContent.includes('没有待审核的候选')`, 15000), '「收入记忆册」真实升格后候选从待审列表消失')
    const afterPromote = await evalJs(`({ sparkles: document.querySelectorAll('.sparkle-layer, .sparkle').length, toast: document.getElementById('toast').textContent, toastHidden: document.getElementById('toast').hidden })`)
    assert.equal(afterPromote.sparkles, 0, 'reduced-motion 下成功升格不生成星屑')
    assert.ok(afterPromote.toast.includes('已升格') && afterPromote.toastHidden === false, '升格有真实 toast 反馈：' + afterPromote.toast)
    const promotedTxt = readFileSync(join(dir, 'experiences', 'work', 'cand-visual-1.md'), 'utf8')
    assert.ok(!promotedTxt.includes('status: candidate') && promotedTxt.includes(longBody.slice(0, 20)), '升格真实写盘（移除 status: candidate，正文不改写）')
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })

    // ── V9 空状态：只有今天的原话（没有更早的旧原话）→ 旧日回声团团空态
    root2 = mkdtempSync(join(tmpdir(), 'visual-test-empty-'))
    const dir2 = join(root2, 'data'); mkdirSync(join(dir2, 'raw', todayKey), { recursive: true })
    writeFileSync(join(dir2, 'raw', todayKey, 's1.jsonl'), JSON.stringify(todayRec) + '\n', 'utf8')
    srv2 = await mkServer(root2, dir2)
    await send('Page.navigate', { url: srv2.base + '/ui' })
    assert.ok(await waitFor(`document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览' && !!document.querySelector('.echo-empty')`, 15000), '空库总览加载并出现旧日回声空态')
    const emptyState = await evalJs(`(() => { const e = document.querySelector('.echo-empty'); return { text: e.textContent, art: !!e.querySelector('svg'), echoCard: !!document.querySelector('.echo-card'), mast: document.querySelector('.masthead').textContent } })()`)
    assert.equal(emptyState.art, true, '空状态用原创团团插画')
    assert.ok(emptyState.text.includes('还没有更早的原话可以回声'), '空状态一句人话（不制造焦虑）')
    assert.equal(emptyState.echoCard, false, '空状态不渲染假回声卡')
    assert.ok(emptyState.mast.includes('可选模型未配置'), '空库 masthead 仍是中性「可选模型未配置」')
    await sleep(700)
    const zeroNums = await evalJs(`Array.from(document.querySelectorAll('.collect-num')).map((b) => b.textContent)`)
    assert.deepEqual(zeroNums.slice(0, 2), ['1', '0'], '空库藏品卡显示真实 1 条原话 / 0 条事实（无假数据）')
    assert.ok(await evalJs(`document.getElementById('content').textContent.includes('暂无关系数据') || document.getElementById('content').textContent.includes('记忆轨道')`), '空库星轨有安静空态')

    // ── V9b 全新空馆（0 条原话）：团团提灯迎宾 + 一句怎么开始 + 只 3 个主数字（不摆一排 0 卡片像考卷）
    root3 = mkdtempSync(join(tmpdir(), 'visual-test-welcome-'))
    const dir3 = join(root3, 'data'); mkdirSync(dir3, { recursive: true })
    srv3 = await mkServer(root3, dir3)
    await send('Page.navigate', { url: srv3.base + '/ui' })
    assert.ok(await waitFor(`document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览' && !!document.querySelector('.welcome-hero')`, 15000), '全新空馆总览加载并出现迎宾团团')
    await sleep(700)
    const welcome = await evalJs(`(() => ({
      mascot: !!document.querySelector('.welcome-hero svg.welcome-mascot'),
      lantern: !!document.querySelector('.welcome-hero .welcome-lantern svg'),
      title: document.querySelector('.welcome-title') ? document.querySelector('.welcome-title').textContent : '',
      steps: document.querySelectorAll('.welcome-step').length,
      cards: document.querySelectorAll('.collect-card').length,
      nums: Array.from(document.querySelectorAll('.collect-num')).map((b) => b.textContent),
      shelf: document.querySelectorAll('.collect-shelf .shelf-item').length,
      mast: !!document.querySelector('.masthead'),
      tide: document.querySelectorAll('.tide-day').length,
      sealBlank: document.querySelectorAll('.tide-day.blank .tide-seal').length,
      moreStatus: !!document.querySelector('details.more-status') && !document.querySelector('details.more-status').open,
      text: document.getElementById('content').textContent,
    }))()`)
    assert.equal(welcome.mascot, true, '空馆迎宾：团团当向导（原创 SVG）')
    assert.equal(welcome.lantern, true, '空馆迎宾：团团提灯（原创提灯图标）')
    assert.ok(welcome.title.includes('从第一句话开始'), '空馆迎宾有一句怎么开始：' + welcome.title)
    assert.equal(welcome.steps, 3, '空馆迎宾三步引导')
    assert.equal(welcome.cards, 3, '空馆只展示 3 个主数字（不是一排七个 0 卡片）')
    assert.deepEqual(welcome.nums, ['0', '0', '0'], '空馆主数字真实为 0（不造假数据）')
    assert.equal(welcome.shelf, 0, '空馆不摆空收藏册')
    assert.equal(welcome.mast, false, '空馆用迎宾替掉统计式晨报 masthead')
    assert.equal(welcome.tide, 7, '空馆仍有七枚潮汐邮戳')
    assert.equal(welcome.sealBlank, 7, '空馆七枚都是灰淡空戳（没有原话不盖墨印）')
    assert.equal(welcome.moreStatus, true, '空馆也有默认折叠的「更多状态」')
    assert.ok(!welcome.text.includes('签到') && !welcome.text.includes('连续打卡'), '空馆不制造签到焦虑')
    await send('Page.navigate', { url: base + '/ui' })
    await waitFor(`document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览' && !!document.querySelector('.masthead')`)

    // ── V10 旧日回声接口：只返回今天之前的公开原话，私密/隔离永不出现，seed 确定性
    const seen = new Set()
    let totalSeen = 0
    for (let s = 1; s <= 40; s++) {
      const j = await (await fetch(`${base}/api/wb/echo?seed=${s}`)).json()
      assert.equal(j.ok, true, 'echo 接口 ok')
      assert.ok(j.echo && j.echo.text, `seed=${s} 返回回声`)
      assert.ok(!j.echo.text.includes('CANARY'), `seed=${s} 不返回私密/隔离原话`)
      assert.ok(j.echo.text.includes('旧日原话第'), `seed=${s} 只返回今天之前的公开原话：${j.echo.text}`)
      assert.ok(j.echo.at < now - 3600e3, `seed=${s} 不是今天的记录`)
      seen.add(j.echo.text); totalSeen = j.echo.total
    }
    assert.equal(totalSeen, 5, `回声候选池 = 5 条公开旧原话（私密/隔离/今天均排除）：${totalSeen}`)
    assert.equal(seen.size, 5, `40 个 seed 覆盖全部 5 条旧原话（实际 ${seen.size}）`)
    const a1 = await (await fetch(`${base}/api/wb/echo?seed=7`)).json()
    const a2 = await (await fetch(`${base}/api/wb/echo?seed=7`)).json()
    assert.equal(a1.echo.text, a2.echo.text, '同一 seed 返回同一条回声（可复现）')
    // 空库：只有今天的原话 → echo 为 null
    const e0 = await (await fetch(`${srv2.base}/api/wb/echo?seed=3`)).json()
    assert.equal(e0.ok, true, '空库 echo 接口 ok')
    assert.equal(e0.echo, null, '空库 echo 返回 null（不伪造）')

    assert.deepEqual(errors, [], '无 console error / 未捕获异常 / CSP 错误')
    ws.close()
  } finally {
    try { srv.dispose() } catch { /* ignore */ }
    try { if (srv2) srv2.dispose() } catch { /* ignore */ }
    try { if (srv3) srv3.dispose() } catch { /* ignore */ }
    try { edge.kill() } catch { /* ignore */ }
    await sleep(300)
    try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    for (const d of [root2, root3]) { try { if (d) rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } }
    try { rmSync(ud, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
