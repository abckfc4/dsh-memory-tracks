/**
 * 「自动注入占用 / 召回概览」真实页面 UI 测试：本机 Edge/Chrome 无头 + 真实本地服务 + 临时数据目录。
 * 不联网、不碰真实数据；浏览器找不到时如实标记 skip（不判失败）。
 * 覆盖：
 *   1. 空态：无样本时显示「还没有自动注入样本」空态（不显示 0 误导），卡片位于回执卡之后、more-status 之前
 *   2. 有样本（真实 agent/pre-step 自动回忆产生）：四个大数字、口径行、趋势条与 API 数值一致
 *   3. 1280 / 360 宽无横向溢出；注入卡内文字对比度 0 违规；无 console error / 异常 / CSP 日志
 */
import { apply } from '../index.js'
import { computeInjectionStats } from '../lib/injection-stats.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0, skipped = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
const findBrowser = () => [
  process.env.EDGE_PATH, process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean).find((p) => existsSync(p)) || ''

const OVERFLOW = `(() => {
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
const CONTRAST = `(() => {
  const parse = (c) => { const m = String(c).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(x => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b) };
  const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const bgOf = (el) => { let p = el; const stack = []; while (p && p !== document.documentElement) { const c = parse(getComputedStyle(p).backgroundColor); if (c && c.a > 0) stack.push(c); if (c && c.a >= 1) break; p = p.parentElement } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) base = blend(stack[i], base); return base };
  const res = []; const seen = new Set();
  const scope = document.querySelector('.inject-card'); if (!scope) return [{ cls: 'inject-card', ratio: 0, need: 4.5, sample: 'missing' }];
  for (const el of scope.querySelectorAll('*')) {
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

const tmpRoot = mkdtempSync(join(tmpdir(), 'injection-ui-test-'))
let edge = null
let userDataDir = ''
try {
  const browser = findBrowser()
  if (!browser) {
    skipped++
    console.log('  skip 未找到本机 Edge/Chrome，跳过真实页面 UI 测试（可用 EDGE_PATH/CHROME_PATH 指定）')
  } else {
    const dir = join(tmpRoot, 'ui')
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const facts = [
      { id: 'f001', at: now - 5 * 86400e3, layer: 'L1', text: '发布窗口定在周五晚八点，不提前也不顺延', src: 'mem_note' },
      { id: 'f002', at: now - 4 * 86400e3, layer: 'L2', text: '回滚脚本放在 tools 目录，上线前先跑一遍 dry-run', src: 'mem_note' },
      { id: 'f003', at: now - 3 * 86400e3, layer: 'L3', text: '发布前不要临时改配置，上次就是改配置出的问题', src: 'mem_note' },
      { id: 'f004', at: now - 2 * 86400e3, layer: 'L5', text: '偏好：周报用表格，不要长段落', src: 'mem_note' },
      { id: 'f005', at: now - 2 * 86400e3, layer: 'L2', text: '端口 18800 是本地工作台的默认端口', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const tools = new Map()
    const preSteps = []
    const disposers = []
    const ctx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (evt === 'agent/pre-step') preSteps.push(fn); if (evt === 'dispose') disposers.push(fn) },
      effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
      tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
    }
    const webPort = await freePort()
    apply(ctx, { dir, reflectAuto: false, autoRecall: true, autoRecallSemantic: false, inject: false, webPort, distillSecretsDir: join(tmpRoot, 'secrets'), injectionStats: true })
    const base = `http://127.0.0.1:${webPort}`
    let up = false
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ }
      await sleep(30)
    }
    ok(up, '本地工作台服务就绪')

    const fire = async (text, sid) => {
      const h = preSteps[0]
      return h({ agent: { session: { id: sid } }, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [{ role: 'user', content: [{ type: 'text', text }] }] }))
    }

    // ── 无头浏览器 + CDP
    const dbgPort = await freePort()
    userDataDir = mkdtempSync(join(tmpdir(), 'injection-ui-ud-'))
    edge = spawn(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--hide-scrollbars', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${dbgPort}`, 'about:blank',
    ], { stdio: 'ignore' })
    let target = null
    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${dbgPort}/json/list`)
        const list = await r.json()
        target = list.find((x) => x.type === 'page')
        if (target) break
      } catch { /* retry */ }
      await sleep(200)
    }
    ok(!!target, '无头浏览器调试端口就绪')
    if (target) {
      const ws = new WebSocket(target.webSocketDebuggerUrl)
      await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
      let seq = 0
      const pending = new Map()
      const consoleErrors = []
      const exceptions = []
      const logErrors = []
      ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data)
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(JSON.stringify(m.params.args))
        if (m.method === 'Runtime.exceptionThrown') exceptions.push(JSON.stringify(m.params.exceptionDetails))
        if (m.method === 'Log.entryAdded' && m.params.entry && m.params.entry.level === 'error') logErrors.push(JSON.stringify(m.params.entry))
      })
      const send = (method, params = {}) => new Promise((res) => { const i = ++seq; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
      const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
        return r.result && r.result.result ? r.result.result.value : undefined
      }
      const waitFor = async (expr, ms = 12000) => {
        const t0 = Date.now()
        while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(80) }
        return false
      }
      const load = async () => {
        await send('Page.navigate', { url: base + '/ui' })
        await waitFor(`document.querySelectorAll('.nav-card').length === 5 && !!document.querySelector('.inject-card') && !document.querySelector('#content .loading')`, 15000)
        await sleep(300)
      }
      await send('Runtime.enable')
      await send('Log.enable')
      await send('Page.enable')
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })

      // 1. 空态（还没有任何自动回忆样本）
      await load()
      const empty = await evalJs(`(() => {
        const cards = [...document.querySelectorAll('#content .card')];
        const idx = (sel) => cards.findIndex((c) => c.matches(sel));
        const ic = document.querySelector('.inject-card');
        return {
          echo: idx('.echo-wrap'), recall: idx('.recall-card'), inject: idx('.inject-card'), more: idx('details.more-status'),
          isEmpty: !!ic.querySelector('.inject-empty'),
          emptyText: ic.querySelector('.inject-empty') ? ic.querySelector('.inject-empty').innerText : '',
          bigs: ic.querySelectorAll('.inject-big').length,
          bars: ic.querySelectorAll('.inject-bar').length,
          title: (ic.querySelector('.card-title') || {}).textContent || '',
          tag: (ic.querySelector('.inject-exp-tag') || {}).textContent || '',
          foot: (ic.querySelector('.inject-foot') || {}).textContent || '',
          btnsNoName: [...ic.querySelectorAll('button')].filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length,
          toggleBtn: (ic.querySelector('#injectToggleBtn') || {}).textContent || '',
          toggleHint: (ic.querySelector('.inject-toggle-row') || {}).textContent || '',
        };
      })()`)
      ok(empty.recall >= 0 && empty.inject === empty.recall + 1 && empty.more > empty.inject, `注入卡位于最近回忆记录之后、more-status 之前（${empty.recall} < ${empty.inject} < ${empty.more}）`)
      ok(empty.isEmpty === true && empty.emptyText.includes('还没有自动注入样本'), '空态：显示「还没有自动注入样本」而非一排 0')
      ok(empty.bigs === 0 && empty.bars === 0, '空态不渲染大数字与趋势条')
      ok(empty.title.includes('注入占用') && empty.title.includes('召回概览') && empty.tag === '实验功能', '标题与「实验功能」标签')
      ok(empty.foot.includes('不存注入正文') && empty.foot.includes('不联网'), '卡脚说明只存数字、不联网')
      ok(empty.btnsNoName === 0, '卡内无不可读按钮')
      ok(empty.toggleBtn === '停止采样（需重载生效）', `卡上有采样开关按钮（实际：${empty.toggleBtn}）`)
      ok(empty.toggleHint.includes('采样中'), '开关行写明当前采样中')

      // 2. 产生真实样本：4 次命中 + 2 次空召回
      await fire('发布窗口 回滚脚本', 'ui-s1')
      await sleep(5)
      await fire('端口 18800 默认端口', 'ui-s2')
      await sleep(5)
      await fire('周报 偏好 表格', 'ui-s3')
      await sleep(5)
      await fire('发布前 临时改配置', 'ui-s4')
      await sleep(5)
      await fire('完全无关zzzzqqqq', 'ui-s5')
      await sleep(5)
      await fire('另一个完全无关yyyy', 'ui-s6')
      const api = await (await fetch(base + '/api/wb/injection-stats')).json()
      const expect = computeInjectionStats(JSON.parse(readFileSync(join(dir, 'injection-stats.json'), 'utf8')))
      ok(api.ok && api.sampled === true && api.attempts === 6 && api.hits === 4 && api.empty === 2, `真实自动回忆产生 6 样本（命中 4 / 空召回 2，实际 ${api.attempts}/${api.hits}/${api.empty}）`)
      ok(api.hitRate === expect.hitRate && api.avgBlockChars === expect.avgBlockChars && api.avgTokens === expect.avgTokens, 'API 聚合与纯函数一致')

      await load()
      const filled = await evalJs(`(() => {
        const ic = document.querySelector('.inject-card');
        const bigs = [...ic.querySelectorAll('.inject-big')].map((b) => ({
          lbl: b.querySelector('.inject-big-lbl').textContent,
          num: b.querySelector('.inject-big-num b').textContent,
          unit: (b.querySelector('.inject-big-unit') || {}).textContent || '',
          sub: b.querySelector('.inject-big-sub').textContent,
        }));
        return {
          isEmpty: !!ic.querySelector('.inject-empty'),
          bigs,
          chips: [...ic.querySelectorAll('.inject-meta .recall-sum-chip b')].map((x) => x.textContent),
          metaText: (ic.querySelector('.inject-meta') || {}).textContent || '',
          bars: ic.querySelectorAll('.inject-bar').length,
          emptyBars: ic.querySelectorAll('.inject-bar.is-empty').length,
          hitBarGeom: [...ic.querySelectorAll('.inject-bar:not(.is-empty)')].map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 } }),
          emptyBarGeom: [...ic.querySelectorAll('.inject-bar.is-empty')].map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, pad: getComputedStyle(b).padding } }),
          barTitles: [...ic.querySelectorAll('.inject-bar')].map((b) => b.title),
          trendFoot: (ic.querySelector('.inject-trend-foot') || {}).textContent || '',
          foot: (ic.querySelector('.inject-foot') || {}).textContent || '',
          text: ic.innerText,
        };
      })()`)
      const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('zh-CN')
      ok(filled.isEmpty === false && filled.bigs.length === 4, '有样本：渲染 4 个大数字卡')
      ok(filled.bigs[0].num === fmt(api.hits) && filled.bigs[0].sub.includes(`共评估 ${fmt(api.attempts)} 次`), `大数字① 实际自动注入 = ${fmt(api.hits)} 次（实际 ${filled.bigs[0].num}）`)
      const rateTxt = (api.hitRate * 100 >= 100 ? Math.round(api.hitRate * 100) : Math.round(api.hitRate * 1000) / 10) + '%'
      ok(filled.bigs[1].lbl === '自动注入率', `大数字② 改名为「自动注入率」（实际 ${filled.bigs[1].lbl}）`)
      ok(filled.bigs[1].num === rateTxt, `大数字② 自动注入率 = ${rateTxt}（实际 ${filled.bigs[1].num}）`)
      ok(filled.bigs[1].sub.includes('同会话已注入过的条目不重复注入') && filled.bigs[1].sub.includes('记为未注入'), '大数字② 副行说明同会话去重口径（不是检索成功率）')
      ok(filled.bigs[2].num === fmt(api.avgBlockChars) && filled.bigs[2].unit === '字符', `大数字③ 每次注入块 = ${fmt(api.avgBlockChars)} 字符（实际 ${filled.bigs[2].num} ${filled.bigs[2].unit}）`)
      ok(filled.bigs[3].num === fmt(api.avgTokens) && filled.bigs[3].unit === 'token', `大数字④ 每次估算 token ≈ ${fmt(api.avgTokens)}（实际 ${filled.bigs[3].num} ${filled.bigs[3].unit}）`)
      ok(filled.bigs[3].sub.includes('最近一次注入') && filled.bigs[3].sub.includes(fmt(api.lastTokens)), 'token 卡写明「最近一次注入」（L5）')
      ok(filled.chips.join(',') === `6,${api.hits},${api.empty}`, `口径行 chips：窗口 6 / 命中注入 4 / 未注入 2（实际 ${filled.chips.join(',')}）`)
      ok(filled.metaText.includes('窗口起始') && filled.metaText.includes('最近'), '口径行给出窗口起始时间与最近样本时间（L8：不是「统计起始」）')
      ok(!filled.metaText.includes('统计起始'), '口径行不再写容易误解的「统计起始」')
      ok(filled.bars === 6 && filled.emptyBars === 2, `趋势 6 根柱（其中未注入 2 根空心，实际 ${filled.bars}/${filled.emptyBars}）`)
      // M1：真实浏览器几何断言——空召回柱高度 <= 8px 且宽度与命中柱一致（<= 18px），不能比命中柱还高
      ok(filled.emptyBarGeom.every((g) => g.h <= 8), `M1 空召回柱高度 <= 8px（实际 ${JSON.stringify(filled.emptyBarGeom.map((g) => g.h))}）`)
      ok(filled.emptyBarGeom.every((g) => g.w <= 18 && g.pad === '0px'), `M1 空召回柱宽度 <= 18px 且无 padding 撑高（实际 ${JSON.stringify(filled.emptyBarGeom.map((g) => [g.w, g.pad]))}）`)
      ok(filled.hitBarGeom.every((g) => g.h > filled.emptyBarGeom[0].h), `M1 命中柱高度明显高于空召回柱（命中 ${JSON.stringify(filled.hitBarGeom.map((g) => g.h))} vs 空 ${filled.emptyBarGeom[0].h}）`)
      ok(filled.barTitles.some((t) => t.includes('未注入（空召回）')) && filled.barTitles.some((t) => t.includes('字符') && t.includes('token')), '趋势柱 title 带字符数/估算 token/未注入说明')
      ok(filled.trendFoot.includes('范围') && filled.trendFoot.includes('平均每次命中注入'), '趋势脚注给出范围与平均条数')
      // L4：均值脚注用小数（不再四舍五入成 3 条 = 2 + 0）
      ok(filled.trendFoot.includes('条（事实') && !/注入 \d+ 条（事实 \d+ \/ 原话 \d+）/.test(filled.trendFoot.replace(/\d+\.\d+/g, 'X')), 'L4 趋势脚注的条数用小数格式（不自相矛盾）')
      ok(filled.foot.includes('不含用户手调 mem_recall') && filled.foot.includes('不是真实 tokenizer') && filled.foot.includes('不等于计费'), '卡脚写明口径与「估算、非账单」')
      ok(filled.foot.includes('自动注入率') && filled.foot.includes('同会话已注入过的条目不重复注入'), '卡脚写明自动注入率口径与去重说明')
      ok(!filled.text.includes('发布窗口') && !filled.text.includes('回滚脚本'), '卡片不展示任何注入正文/查询内容')

      // 3. 1280 / 360 无溢出 + 对比度
      const o1280 = await evalJs(OVERFLOW)
      ok(o1280.docScrollW <= o1280.vw + 1 && o1280.offenders.length === 0, `1280 宽无横向溢出（doc ${o1280.docScrollW}/${o1280.vw} ${o1280.offenders.join(',')}）`)
      const c1280 = await evalJs(CONTRAST)
      ok(Array.isArray(c1280) && c1280.length === 0, `1280 宽注入卡对比度 0 违规（${JSON.stringify(c1280).slice(0, 300)}）`)
      await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: false })
      await sleep(300)
      const o360 = await evalJs(OVERFLOW)
      ok(o360.docScrollW <= o360.vw + 1 && o360.offenders.length === 0, `360 宽无横向溢出（doc ${o360.docScrollW}/${o360.vw} ${o360.offenders.join(',')}）`)
      const c360 = await evalJs(CONTRAST)
      ok(Array.isArray(c360) && c360.length === 0, `360 宽注入卡对比度 0 违规（${JSON.stringify(c360).slice(0, 300)}）`)

      // 4) 卡上开关：点击 → 写 workbench-config.json、如实提示需重载、旧样本保留（L9 chip）
      const clicked = await evalJs(`(async () => {
        const b = document.querySelector('#injectToggleBtn'); if (!b) return { ok: false };
        b.click();
        for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 100)); const m = document.querySelector('.inject-toggle-msg'); if (m && !m.hidden && m.textContent.includes('已保存')) return { ok: true, msg: m.textContent }; }
        return { ok: false, msg: (document.querySelector('.inject-toggle-msg') || {}).textContent || '' };
      })()`)
      ok(clicked.ok === true && clicked.msg.includes('重载宿主后生效') && clicked.msg.includes('旧样本保留'), `UI 开关：点击后如实提示需重载且旧样本保留（${String(clicked.msg || '').slice(0, 60)}）`)
      const cfgAfterClick = JSON.parse(readFileSync(join(dir, 'workbench-config.json'), 'utf8'))
      ok(cfgAfterClick.injectionStats === false, 'UI 开关：真实写入 workbench-config.json 的 injectionStats=false')
      await load()
      const afterOff = await evalJs(`(() => {
        const ic = document.querySelector('.inject-card');
        return { chips: [...ic.querySelectorAll('.inject-meta .recall-sum-chip')].map((x) => x.textContent), bars: ic.querySelectorAll('.inject-bar').length, btn: (ic.querySelector('#injectToggleBtn') || {}).textContent || '' };
      })()`)
      ok(afterOff.bars === 6 && afterOff.chips.some((c) => c.includes('已保存关闭') && c.includes('需重载宿主生效') && c.includes('旧样本保留')), '已保存关闭（未重载）：旧样本仍展示，口径行提示「已保存关闭 · 需重载宿主生效（旧样本保留）」')

      await sleep(300)
      ok(consoleErrors.length === 0, `页面无 console error（${consoleErrors.length}）${consoleErrors.length ? '：' + consoleErrors[0].slice(0, 200) : ''}`)
      ok(exceptions.length === 0, `页面无未捕获异常（${exceptions.length}）${exceptions.length ? '：' + exceptions[0].slice(0, 200) : ''}`)
      ok(logErrors.length === 0, `无 CSP/浏览器错误日志（${logErrors.length}）${logErrors.length ? '：' + logErrors[0].slice(0, 200) : ''}`)
      ws.close()
    }
  }
} catch (e) {
  fail++
  console.log('  FAIL 测试异常：' + ((e && e.stack) || e))
} finally {
  try { if (edge) edge.kill() } catch { /* ignore */ }
  await sleep(400)
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  try { if (userDataDir) rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
process.exit(fail ? 1 : 0)
