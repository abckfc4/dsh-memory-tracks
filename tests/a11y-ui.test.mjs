/**
 * 工作台可访问性与窄屏回归（真实本地服务 + 本机 Edge/Chrome 无头；不联网、不碰真实数据）。
 * 覆盖（对应 1.2.0「工作台可访问性与窄屏」修复，均为实测不达标项）：
 *   1. 次要文字/警告色对比度 ≥ 4.5:1（按 CSS 变量计算，最差底色也要过）
 *   2. 11 个页面视图在 1280 / 360 宽下无横向溢出（360 是修复前长徽章撑宽 5px 的宽度）
 *   3. 1280 宽下逐视图真实渲染对比度不达标项为 0（按计算后的颜色与实际底色）
 *   4. 键盘焦点：Tab 到 #content 有可见焦点环；nav-card / item-head 焦点环内缩不被裁切
 *   5. 子标签 tab 带 aria-controls；动态错误框带 role=alert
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

// 对比度（WCAG 2.1 相对亮度）：纯函数，CSS 变量与真实渲染共用
const hexRgb = (h) => { const s = String(h).replace('#', ''); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) }
const lum = (rgb) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]) }
const ratioHex = (a, b) => { const L1 = lum(hexRgb(a)), L2 = lum(hexRgb(b)); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05) }

const VIEWS = [
  ['overview', 'home'], ['modules', 'advanced'], ['memory', 'raw'], ['memory', 'facts'], ['memory', 'graph'],
  ['organize', 'status'], ['organize', 'candidates'], ['organize', 'settings'], ['organize', 'logs'], ['data', 'storage'], ['data', 'backup'], ['data', 'io'], ['data', 'index'],
]

test('可访问性静态规则：对比度变量、焦点样式、aria 关联（无浏览器也可跑）', () => {
  const css = readFileSync(join(HERE, '..', 'ui', 'workbench.css'), 'utf8')
  const js = readFileSync(join(HERE, '..', 'ui', 'workbench.js'), 'utf8')
  const v = (name) => { const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`)); return m ? m[1] : '' }
  const text3 = v('text-3'); const warn = v('warn')
  assert.ok(text3 && warn, 'CSS 含 --text-3 与 --warn 变量')
  // 实际用到的底色：panel/bg/bg-soft/panel-2/accent-soft/warn-soft/info-soft/danger-soft
  const bgs = { panel: v('panel'), bg: v('bg'), bgSoft: v('bg-soft'), panel2: v('panel-2'), accentSoft: v('accent-soft'), warnSoft: v('warn-soft'), infoSoft: v('info-soft'), dangerSoft: v('danger-soft') }
  for (const [bn, bg] of Object.entries(bgs)) {
    assert.ok(bg, 'CSS 含底色变量 ' + bn)
    const r3 = ratioHex(text3, bg)
    assert.ok(r3 >= 4.5, `--text-3 ${text3} 在 ${bn}(${bg}) 上对比度 ${r3.toFixed(2)} < 4.5`)
    const rw = ratioHex(warn, bg)
    assert.ok(rw >= 4.5, `--warn ${warn} 在 ${bn}(${bg}) 上对比度 ${rw.toFixed(2)} < 4.5`)
  }
  // 深色年轮区小字透明度不低于 .8（对 #070c1c 底 ≥ 6:1）
  assert.ok(/\.ring-hud small \{[^}]*rgba\(161, 179, 211, \.85\)/.test(css), '年轮 HUD 小字透明度 .85')
  assert.ok(/\.ring-key-hint \{[^}]*rgba\(180, 197, 228, \.85\)/.test(css), '年轮操作提示透明度 .85')
  assert.ok(/\.ring-tip-more \{[^}]*rgba\(173, 194, 228, \.8\)/.test(css), '年轮 tooltip 补充透明度 .8')
  // 焦点可见：内容区/导航卡/折叠头
  assert.ok(css.includes('.content:focus-visible { outline: 2px solid var(--accent)'), '#content 键盘焦点可见')
  assert.ok(css.includes('.nav-card:focus-visible { outline-offset: -2px; }'), 'nav-card 焦点环内缩（不被 overflow-y:auto 裁切）')
  assert.ok(css.includes('.item-head:focus-visible { outline-offset: -3px; }'), 'item-head 焦点环内缩（不被 overflow:hidden 裁切）')
  // 窄屏：badge 允许换行且不超容器
  assert.ok(/\.badge \{[^}]*max-width: 100%/.test(css), 'badge 有 max-width:100%')
  assert.ok(/@media \(max-width: 560px\) \{[^@]*\.badge \{ white-space: normal; overflow-wrap: anywhere; \}/.test(css), '≤560px 时 badge 允许换行')
  // 子标签 aria-controls
  assert.ok(js.includes("'aria-controls': 'content'"), '子标签 tab 带 aria-controls="content"')
  // 所有 error-box 都带 role=alert（含动态结果区）；同一行 el() 调用里必须出现 role: 'alert'
  const ebAll = (js.match(/class: 'error-box'/g) || []).length
  const ebAlert = (js.match(/class: 'error-box'[^\n]*role: 'alert'/g) || []).length
  assert.ok(ebAll >= 15, `error-box 渲染点数量合理（${ebAll}）`)
  assert.equal(ebAlert, ebAll, `error-box 全部带 role=alert（共 ${ebAll} 处，带 role ${ebAlert} 处）`)
})

test('真实渲染：1280/360 不溢出、对比度 0 违规、焦点可见、aria 关联', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  const tmpRoot = mkdtempSync(join(tmpdir(), 'a11y-ui-test-'))
  const dir = join(tmpRoot, 'data'); mkdirSync(dir, { recursive: true })
  const now = Date.now()
  mkdirSync(join(dir, 'raw', '2026-12-20'), { recursive: true })
  const raw = []
  for (let i = 0; i < 6; i++) raw.push(JSON.stringify({ rid: 'r' + i, uid: 'u' + i, at: now - (6 - i) * 86400000, sid: 's1', who: i % 2 ? '用户' : '助手', text: `第${i + 1}条示例原话：端口 7227 的网关入口检查` }))
  writeFileSync(join(dir, 'raw', '2026-12-20', 's1.jsonl'), raw.join('\n') + '\n', 'utf8')
  const facts = []
  for (let i = 0; i < 8; i++) facts.push(JSON.stringify({ id: 'f' + i, at: now - (8 - i) * 86400000, layer: i < 6 ? 'L2' : 'L3', text: `示例事实 ${i + 1}：端口 7227 网关入口检查`, ref: 'r' + (i % 6), audit: 'ok' }))
  writeFileSync(join(dir, 'facts.jsonl'), facts.join('\n') + '\n', 'utf8')

  const webPort = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort, distillSecretsDir: join(tmpRoot, 'secrets') })
  const base = `http://127.0.0.1:${webPort}`
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(25) }

  const dbgPort = await freePort()
  const ud = mkdtempSync(join(tmpdir(), 'a11y-ui-ud-'))
  const edge = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${ud}`, `--remote-debugging-port=${dbgPort}`, 'about:blank'], { stdio: 'ignore' })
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
    const tabKey = async () => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      await sleep(70)
    }
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: base + '/ui' })
    for (let i = 0; i < 150; i++) { if (await evalJs(`document.querySelectorAll('.nav-card').length === 5 && !!document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览'`)) break; await sleep(100) }
    for (let i = 0; i < 150; i++) { if (await evalJs(`!document.querySelector('#content .loading') && document.querySelectorAll('#content .card').length > 0`)) break; await sleep(100) }

    const goto = async (page, sub) => {
      await evalJs(`(() => { const c = document.querySelector('.nav-card[data-page="${page}"]'); if (c) c.click(); return true })()`)
      for (let i = 0; i < 80; i++) { if (await evalJs(`!!document.querySelector('#subtabs .tab[data-sub="${sub}"]')`)) break; await sleep(80) }
      await evalJs(`(() => { const t = document.querySelector('#subtabs .tab[data-sub="${sub}"]'); if (t) t.click(); return true })()`)
      for (let i = 0; i < 120; i++) { if (await evalJs(`!document.querySelector('#content .loading') && document.querySelectorAll('#content .card, #content .item').length > 0`)) break; await sleep(100) }
      await sleep(200)
    }
    const overflow = `(() => {
      const vw = document.documentElement.clientWidth; const out = [];
      for (const el of document.querySelectorAll('body *')) {
        const b = el.getBoundingClientRect(); if (b.width === 0 || b.height === 0) continue;
        const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
        if (b.right > vw + 1 || b.left < -1) {
          let q = el.parentElement, clip = false;
          while (q && q !== document.body) { if (/(hidden|auto|scroll|clip)/.test(getComputedStyle(q).overflowX)) { clip = true; break } q = q.parentElement }
          if (clip) continue;
          out.push((el.id ? '#' + el.id : el.tagName) + '.' + String(el.className || '').split(' ')[0] + '@' + Math.round(b.right));
        }
      }
      return { vw, docScrollW: document.documentElement.scrollWidth, offenders: out.slice(0, 6) };
    })()`
    const contrast = `(() => {
      const parse = (c) => { const m = String(c).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(x => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } };
      const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b) };
      const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
      const bgOf = (el) => { let p = el; const stack = []; while (p && p !== document.documentElement) { const c = parse(getComputedStyle(p).backgroundColor); if (c && c.a > 0) stack.push(c); if (c && c.a >= 1) break; p = p.parentElement } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) base = blend(stack[i], base); return base };
      const res = []; const seen = new Set();
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('canvas, svg, .ring-stage, .orbit-map-wrap, .toast')) continue;
        let hasText = false; for (const n of el.childNodes) { if (n.nodeType === 3 && n.textContent.trim().length > 0) { hasText = true; break } }
        if (!hasText) continue;
        const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
        const fg = parse(cs.color); if (!fg) continue;
        const bg = bgOf(el); const fgb = fg.a < 1 ? blend(fg, bg) : fg;
        const L1 = lum(fgb), L2 = lum(bg); const rt = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const fs = parseFloat(cs.fontSize); const bold = parseInt(cs.fontWeight, 10) >= 700;
        const need = (fs >= 18 || (bold && fs >= 14)) ? 3 : 4.5;
        const key = cs.color + '|' + cs.backgroundColor + '|' + Math.round(fs) + '|' + el.className;
        if (rt + 0.02 < need && !seen.has(key)) { seen.add(key); res.push({ cls: String(el.className || el.tagName).slice(0, 40), ratio: Math.round(rt * 100) / 100, need, sample: el.textContent.trim().slice(0, 20) }) }
      }
      return res.slice(0, 12);
    })()`

    // 1280：对比度 + 溢出
    const cIssues = []
    const oIssues = []
    for (const [p, s] of VIEWS) {
      await goto(p, s)
      const c = await evalJs(contrast)
      if (c && c.length) cIssues.push(`${p}/${s}:` + c.map((x) => `${x.cls}(${x.ratio}<${x.need})`).join(','))
      const o = await evalJs(overflow)
      if (o.offenders.length || o.docScrollW > o.vw + 1) oIssues.push(`1280 ${p}/${s}: doc ${o.docScrollW}/${o.vw} ${o.offenders.join(',')}`)
    }
    assert.deepEqual(cIssues, [], '1280 宽逐视图对比度不达标项：' + cIssues.join(' | '))
    assert.deepEqual(oIssues, [], '1280 宽横向溢出：' + oIssues.join(' | '))

    // 360：溢出（修前 #orgDistillReason 长徽章撑宽 5px）
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: false })
    await sleep(150)
    const nIssues = []
    for (const [p, s] of VIEWS) {
      await goto(p, s)
      const o = await evalJs(overflow)
      if (o.offenders.length || o.docScrollW > o.vw + 1) nIssues.push(`360 ${p}/${s}: doc ${o.docScrollW}/${o.vw} ${o.offenders.join(',')}`)
    }
    assert.deepEqual(nIssues, [], '360 宽横向溢出：' + nIssues.join(' | '))

    // 键盘焦点：Tab 到 #content 有可见焦点环；焦点环不被父级 overflow 裁切
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: base + '/ui' })
    for (let i = 0; i < 150; i++) { if (await evalJs(`document.getElementById('pageTitle') && document.getElementById('pageTitle').textContent === '总览' && document.querySelectorAll('.nav-card').length === 5`)) break; await sleep(100) }
    for (let i = 0; i < 150; i++) { if (await evalJs(`!document.querySelector('#content .loading')`)) break; await sleep(100) }
    const seen = []
    let contentFocus = null
    for (let i = 0; i < 8; i++) {
      await tabKey()
      const info = await evalJs(`(() => {
        const a = document.activeElement; if (!a || a === document.body) return { tag: 'BODY' };
        const cs = getComputedStyle(a);
        const ow = parseFloat(cs.outlineWidth) || 0; const off = parseFloat(cs.outlineOffset) || 0;
        const r = a.getBoundingClientRect();
        const clippedBy = [];
        if (cs.outlineStyle !== 'none' && ow > 0) {
          const l = r.left - off - ow, rr = r.right + off + ow, t = r.top - off - ow, b = r.bottom + off + ow;
          let p = a.parentElement;
          while (p && p !== document.documentElement) {
            const pcs = getComputedStyle(p);
            if (/(hidden|clip|auto|scroll)/.test(pcs.overflowX) || /(hidden|clip|auto|scroll)/.test(pcs.overflowY)) {
              const pr = p.getBoundingClientRect();
              if (l < pr.left - 0.5 || rr > pr.right + 0.5 || t < pr.top - 0.5 || b > pr.bottom + 0.5) clippedBy.push(p.id || p.tagName);
            }
            p = p.parentElement;
          }
        }
        return { tag: a.tagName, id: a.id, outline: cs.outlineStyle + ' ' + ow + 'px', shadow: cs.boxShadow, clippedBy };
      })()`)
      seen.push(info)
      if (info.id === 'content') { contentFocus = info; break }
    }
    assert.ok(contentFocus, 'Tab 能到达 #content（顺序：' + seen.map((x) => x.id || x.tag || '?').join(' → ') + '）')
    assert.ok(/solid 2px/.test(contentFocus.outline), '#content 键盘焦点有可见轮廓：' + contentFocus.outline)
    const clipped = seen.filter((x) => x.clippedBy && x.clippedBy.length).map((x) => (x.id || x.tag) + '被' + x.clippedBy.join(','))
    assert.deepEqual(clipped, [], '焦点环被父级 overflow 裁切：' + clipped.join(' | '))

    // aria：子标签 aria-controls + 动态错误框 role=alert
    await goto('organize', 'status')
    const aria = await evalJs(`(() => {
      const tabs = Array.from(document.querySelectorAll('#subtabs .tab'));
      const missing = tabs.filter((t) => t.getAttribute('aria-controls') !== 'content').length;
      const live = Array.from(document.querySelectorAll('[aria-live], [role="alert"], [role="status"]')).length;
      const btnsNoName = Array.from(document.querySelectorAll('button')).filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length;
      return { tabs: tabs.length, missing, live, btnsNoName };
    })()`)
    assert.ok(aria.tabs >= 2, '子标签渲染：' + JSON.stringify(aria))
    assert.equal(aria.missing, 0, '子标签 tab 全部 aria-controls="content"')
    assert.ok(aria.live >= 1, '运行状态 tab 有 aria-live/alert/status 区域：' + aria.live)
    assert.equal(aria.btnsNoName, 0, '按钮均有可读名称')
    // 第二轮精修后四个 tab 互斥：模型归纳设置表单只在「模型归纳设置」tab，动态提示区集中在那边
    await goto('organize', 'settings')
    const aria2 = await evalJs(`(() => {
      const live = Array.from(document.querySelectorAll('[aria-live], [role="alert"], [role="status"]')).length;
      const btnsNoName = Array.from(document.querySelectorAll('button')).filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length;
      return { live, btnsNoName };
    })()`)
    assert.ok(aria2.live >= 4, '模型归纳设置 tab 存在 aria-live/alert/status 区域：' + aria2.live)
    const liveIds = await evalJs(`['content','toast','distillMsg','distillStorageAlert'].map((id) => { const n = document.getElementById(id); return id + ':' + (n ? (n.getAttribute('role') || 'aria-live=' + n.getAttribute('aria-live')) : 'missing'); })`)
    assert.ok(liveIds.every((x) => !x.endsWith('missing')), '动态播报区齐备（#content / #toast / #distillMsg / #distillStorageAlert）：' + liveIds.join(' '))
    assert.equal(aria2.btnsNoName, 0, '设置 tab 按钮均有可读名称')

    assert.deepEqual(errors, [], '无 console error / 未捕获异常 / CSP 错误')
    ws.close()
  } finally {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    try { edge.kill() } catch { /* ignore */ }
    await sleep(300)
    try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(ud, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
