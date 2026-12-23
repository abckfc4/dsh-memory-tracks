/**
 * 「最近回忆记录 + 一键反馈」真实页面 UI 测试：本机 Edge/Chrome 无头 + 真实本地服务 + 临时数据目录。
 * 不联网、不碰真实数据；浏览器找不到时如实标记 skip（不判失败）。
 * 覆盖：
 *   1. 总览里回执卡的位置（echo-wrap 之后、more-status 之前）与 3 条真实回执的渲染（查询、时间、条数、层级、标题）
 *   2. 已有票加载时即显示（aria-pressed / 「已记：帮上忙」），折叠（>3 条时「展开其余 N 条」/「收起」）
 *   3. 点「帮上忙了」→ 选中 + toast + 顶部 chips 同步 + 后端计数真实写入；同按钮再点 = 撤回；
 *      改票（没用→帮上忙了）不叠加；刷新页面后状态持久
 *   4. 清空回执两段确认（「清空回执」→「确认清空」），清空后进入空态；facts-usage.json 的权重保留
 *   5. 私密条默认隐藏并给出 hidden 说明；XSS 载荷只当文本渲染（无 img/script 注入，无 __xss 标记）
 *   6. 1280 / 360 宽无横向溢出；回执卡内文字对比度 0 违规；无 console error / 异常 / CSP 日志
 */
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0, skipped = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
  const scope = document.querySelector('.recall-card'); if (!scope) return [{ cls: 'recall-card', ratio: 0, need: 4.5, sample: 'missing' }];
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

const tmpRoot = mkdtempSync(join(tmpdir(), 'recall-ui-test-'))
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
    mkdirSync(join(dir, 'raw', '2026-12-22'), { recursive: true })
    writeFileSync(join(dir, 'raw', '2026-12-22', 's1.jsonl'), [
      { rid: 'r1', uid: 'u1', at: now - 86400e3, sid: 's1', who: '用户', text: '发布窗口定在周五晚八点，回滚脚本放在 tools 目录里' },
      { rid: 'r2', uid: 'u2', at: now - 86000e3, sid: 's1', who: '助手', text: '记下了，发布窗口周五晚八点，回滚脚本在 tools 目录' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    const facts = [
      { id: 'f001', at: now - 5 * 86400e3, layer: 'L1', text: '发布窗口定在周五晚八点，不提前也不顺延', ref: 'r1', src: 'mem_note' },
      { id: 'f002', at: now - 4 * 86400e3, layer: 'L2', text: '回滚脚本放在 tools 目录，上线前先跑一遍 dry-run', ref: 'r2', src: 'mem_note' },
      { id: 'f003', at: now - 3 * 86400e3, layer: 'L3', text: '发布前不要临时改配置，上次就是改配置出的问题', src: 'mem_note' },
      { id: 'f004', at: now - 2 * 86400e3, layer: 'L5', text: '偏好：周报用表格，不要长段落', src: 'mem_note' },
      { id: 'f005', at: now - 2 * 86400e3, layer: 'L2', text: '端口 18800 是本地工作台的默认端口', src: 'mem_note' },
      { id: 'f006', at: now - 2 * 86400e3, layer: 'L2', text: '端口 18801 留给年轮生成器的备用端口', src: 'mem_note' },
      { id: 'f007', at: now - 2 * 86400e3, layer: 'L2', text: '发布窗口周五晚八点，回滚脚本在 tools 目录', src: 'mem_note' },
      { id: 'f008', at: now - 1 * 86400e3, layer: 'L2', text: '发布窗口相关：上线前通知值班同学', src: 'mem_note' },
      { id: 'f009', at: now - 1 * 86400e3, layer: 'L2', text: '发布窗口相关：发布后观察 30 分钟再收工', src: 'mem_note' },
      { id: 'f010', at: now - 1 * 86400e3, layer: 'L2', text: '发布窗口相关：周五晚八点前合并完所有 PR', src: 'mem_note' },
      { id: 'f011', at: now - 1 * 86400e3, layer: 'L2', text: '发布窗口相关：周五晚八点后不再接受新改动', src: 'mem_note' },
      { id: 'f012', at: now - 1 * 86400e3, layer: 'L2', text: '周报用表格，不要长段落', src: 'mem_note' },
      { id: 'fxss', at: now - 1 * 86400e3, layer: 'L2', text: '<img src=x onerror="window.__xss=1"> 注入标题样本 周报', src: 'mem_note' },
      { id: 'fpriv', at: now - 1 * 86400e3, layer: 'L2', text: '周报 私密内容 不该出现在工作台', ns: 'private', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const tools = new Map()
    const disposers = []
    const ctx = {
      logger: { info() {}, warn() {} },
      on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
      effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
      tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
    }
    const webPort = await freePort()
    apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort, distillSecretsDir: join(tmpRoot, 'secrets') })
    const base = `http://127.0.0.1:${webPort}`
    let up = false
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ }
      await sleep(30)
    }
    ok(up, '本地工作台服务就绪')

    // 真实 mem_recall 产生 3 条回执（最新在前：周报 → 端口 → 发布窗口）
    const recall = tools.get('mem_recall')
    await recall.execute({ query: '发布窗口 回滚脚本', k: 4 })
    await sleep(60)
    await recall.execute({ query: '端口 18800', k: 2 })
    await sleep(60)
    await recall.execute({ query: '周报 偏好', k: 5, include_private: true })
    const apiList = await (await fetch(base + '/api/wb/recall/receipts')).json()
    ok(apiList.receipts.length === 3, `真实 mem_recall 产生 3 条回执（${apiList.receipts.length}）`)
    const rPub = apiList.receipts.find((r) => r.q.includes('发布窗口'))
    const rWeek = apiList.receipts.find((r) => r.q.includes('周报'))
    ok(rPub && rPub.facts.length === 4, `发布窗口回执召回 4 条事实（${rPub && rPub.facts.length}）`)
    ok(rWeek && rWeek.hidden === 1 && !rWeek.facts.some((f) => f.id === 'fpriv'), '含私密条的回执：私密条隐藏（hidden=1）且不返回')
    ok(rWeek && rWeek.facts.some((f) => f.id === 'fxss'), 'XSS 标题事实在回执里（仅文本）')

    // 先给「发布窗口」回执的两条投票：f007=ok、f009=miss（真实接口）
    const postJson = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(b) })).json()
    const pre1 = await postJson('/api/wb/recall/feedback', { receiptId: rPub.id, factId: rPub.facts[0].id, vote: 'ok' })
    const pre2 = await postJson('/api/wb/recall/feedback', { receiptId: rPub.id, factId: rPub.facts[1].id, vote: 'miss' })
    ok(pre1.ok === true && pre2.ok === true, '预置两票（ok / miss）成功')

    // ── 无头浏览器 + CDP
    const dbgPort = await freePort()
    userDataDir = mkdtempSync(join(tmpdir(), 'recall-ui-ud-'))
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
      const waitFor = async (expr, ms = 8000) => {
        const t0 = Date.now()
        while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(80) }
        return false
      }
      const load = async () => {
        await send('Page.navigate', { url: base + '/ui' })
        await waitFor(`document.querySelectorAll('.nav-card').length === 5 && !!document.querySelector('.recall-card') && document.querySelectorAll('.recall-receipt').length > 0`, 15000)
        await sleep(250)
      }
      const hitState = (factId) => evalJs(`(() => {
        const h = document.querySelector('.recall-hit[data-fact="${factId}"]'); if (!h) return null;
        return { vote: h.dataset.vote, ok: h.querySelector('.recall-vote.ok').getAttribute('aria-pressed'), miss: h.querySelector('.recall-vote.miss').getAttribute('aria-pressed'), state: h.querySelector('.recall-hit-state').textContent };
      })()`)
      const clickVote = (factId, which) => evalJs(`(() => { const b = document.querySelector('.recall-hit[data-fact="${factId}"] .recall-vote.${which}'); if (!b) return false; b.click(); return true })()`)
      const usageOnDisk = () => { try { return JSON.parse(readFileSync(join(dir, 'facts-usage.json'), 'utf8')) } catch { return {} } }

      await send('Runtime.enable')
      await send('Log.enable')
      await send('Page.enable')
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })
      await load()

      // 1. 位置 + 渲染
      const layout = await evalJs(`(() => {
        const cards = [...document.querySelectorAll('#content .card')];
        const idx = (sel) => cards.findIndex((c) => c.matches(sel));
        const rc = document.querySelector('.recall-card');
        return {
          echo: idx('.echo-wrap'), recall: idx('.recall-card'), more: idx('details.more-status'),
          receipts: document.querySelectorAll('.recall-receipt').length,
          queries: [...document.querySelectorAll('.recall-r-qtext')].map((x) => x.textContent),
          counts: [...document.querySelectorAll('.recall-r-count')].map((x) => x.textContent),
          chips: [...document.querySelectorAll('.recall-sum-chip b')].map((x) => x.textContent),
          empty: !!document.querySelector('.recall-empty'),
          hasXssImg: !!rc.querySelector('img'), xssFlag: !!window.__xss,
          privLeak: rc.innerText.includes('私密内容'),
          hiddenNote: rc.innerText.includes('私密/隔离范围'),
          foot: (rc.querySelector('.recall-foot') || {}).textContent || '',
          btns: [...rc.querySelectorAll('button')].filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length,
        };
      })()`)
      ok(layout.echo >= 0 && layout.recall === layout.echo + 1 && layout.more > layout.recall, `回执卡位于 echo-wrap 之后、more-status 之前（${layout.echo} < ${layout.recall} < ${layout.more}）`)
      ok(layout.receipts === 3 && !layout.empty, `总览渲染 3 条回执（${layout.receipts}）`)
      ok(layout.queries[0].includes('周报') && layout.queries[1].includes('端口 18800') && layout.queries[2].includes('发布窗口'), `最新在前，查询为主文（${layout.queries.join(' | ')}）`)
      ok(layout.counts[2].includes('4 条事实') && layout.counts[2].includes('2 句原话'), `回执显示召回条数与原话数（${layout.counts[2]}）`)
      ok(layout.chips.join(',') === '3,1,1', `顶部 chips：3 次回忆 / 帮上忙 1 / 没用 1（${layout.chips.join(',')}）`)
      ok(layout.hasXssImg === false && layout.xssFlag === false, 'XSS 标题只当文本渲染（回执卡内无 img，未执行脚本）')
      ok(layout.privLeak === false && layout.hiddenNote === true, '私密条不展示（无「私密内容」字样），给出 hidden 说明')
      ok(layout.foot.includes('不联网') && layout.foot.includes('清空回执不会抹掉'), '卡脚有隐私/存储说明（不联网、清空不抹权重）')
      ok(layout.btns === 0, '回执卡内按钮都有可读名称')

      // 2. 折叠：发布窗口 4 条 → 默认显示 3 条 + 展开按钮；点开显示 4 条；再点收起
      const fold = await evalJs(`(() => {
        const r = document.querySelectorAll('.recall-receipt')[2];
        const more = r.querySelector('.recall-more');
        return { hits: r.querySelectorAll('.recall-hit').length, moreText: more ? more.textContent : '', expanded: more ? more.getAttribute('aria-expanded') : '' };
      })()`)
      ok(fold.hits === 3 && fold.moreText === '展开其余 1 条' && fold.expanded === 'false', `>3 条默认折叠（${fold.hits} 条，按钮「${fold.moreText}」）`)
      await evalJs(`document.querySelectorAll('.recall-receipt')[2].querySelector('.recall-more').click()`)
      await sleep(200)
      const fold2 = await evalJs(`(() => { const r = document.querySelectorAll('.recall-receipt')[2]; const m = r.querySelector('.recall-more'); return { hits: r.querySelectorAll('.recall-hit').length, text: m.textContent, exp: m.getAttribute('aria-expanded') }; })()`)
      ok(fold2.hits === 4 && fold2.text === '收起' && fold2.exp === 'true', `展开后 4 条全显示（${fold2.hits} 条，「${fold2.text}」）`)
      await evalJs(`document.querySelectorAll('.recall-receipt')[2].querySelector('.recall-more').click()`)
      await sleep(200)
      ok((await evalJs(`document.querySelectorAll('.recall-receipt')[2].querySelectorAll('.recall-hit').length`)) === 3, '再点「收起」回到 3 条')

      // 3. 加载时已有票状态：发布窗口 facts[0]=ok、facts[1]=miss
      const f0 = rPub.facts[0].id, f1 = rPub.facts[1].id, f2 = rPub.facts[2].id
      const s0 = await hitState(f0)
      const s1 = await hitState(f1)
      const s2 = await hitState(f2)
      ok(s0 && s0.ok === 'true' && s0.miss === 'false' && s0.state === '已记：帮上忙' && s0.vote === 'ok', `加载时显示既有「帮上忙」状态（${JSON.stringify(s0)}）`)
      ok(s1 && s1.miss === 'true' && s1.ok === 'false' && s1.state === '已记：没用' && s1.vote === 'miss', `加载时显示既有「没用」状态（${JSON.stringify(s1)}）`)
      ok(s2 && s2.vote === 'none' && s2.ok === 'false' && s2.miss === 'false' && s2.state === '', '未投票条目初始为中性')

      // 4. 点「帮上忙了」→ 选中 + toast + chips + 后端
      ok(await clickVote(f2, 'ok'), '点击 f2「帮上忙了」')
      ok(await waitFor(`document.querySelector('.recall-hit[data-fact="${f2}"]').dataset.vote === 'ok'`), '点击后立即进入选中态')
      const s2b = await hitState(f2)
      ok(s2b.ok === 'true' && s2b.miss === 'false' && s2b.state === '已记：帮上忙', '选中态：aria-pressed=true + 「已记：帮上忙」')
      const toast1 = await evalJs(`document.getElementById('toast').textContent`)
      ok(toast1.includes('帮上忙'), `成功 toast 反馈明确（${toast1}）`)
      const chips2 = await evalJs(`[...document.querySelectorAll('.recall-sum-chip b')].map((x) => x.textContent).join(',')`)
      ok(chips2 === '3,2,1', `顶部 chips 同步（帮上忙 2 / 没用 1，实际 ${chips2}）`)
      ok(usageOnDisk()[f2] && usageOnDisk()[f2].usedOk === 1, '后端 facts-usage.json 真实写入 usedOk=1')
      // 同票再点 = 撤回
      ok(await clickVote(f2, 'ok'), '再点一次同一按钮（撤回）')
      ok(await waitFor(`document.querySelector('.recall-hit[data-fact="${f2}"]').dataset.vote === 'none'`), '再点同按钮 → 回到中性（撤回）')
      const s2c = await hitState(f2)
      ok(s2c.ok === 'false' && s2c.miss === 'false' && s2c.state === '', '撤回后按钮未按下、状态文字清空')
      ok((await evalJs(`document.getElementById('toast').textContent`)).includes('撤回'), '撤回 toast 明确')
      const u2c = usageOnDisk()[f2] || {}
      ok((u2c.usedOk || 0) === 0 && (u2c.usedMiss || 0) === 0, '撤回后后端计数复原为 0/0')
      ok((await evalJs(`[...document.querySelectorAll('.recall-sum-chip b')].map((x) => x.textContent).join(',')`)) === '3,1,1', '撤回后 chips 复原（3,1,1）')

      // 5. 改票：f2 miss → ok（不叠加）
      await clickVote(f2, 'miss')
      ok(await waitFor(`document.querySelector('.recall-hit[data-fact="${f2}"]').dataset.vote === 'miss'`), 'f2 点「没用」→ 选中 miss')
      await clickVote(f2, 'ok')
      ok(await waitFor(`document.querySelector('.recall-hit[data-fact="${f2}"]').dataset.vote === 'ok'`), 'f2 改票 miss → ok')
      const u2d = usageOnDisk()[f2] || {}
      ok(u2d.usedOk === 1 && (u2d.usedMiss || 0) === 0, `改票不叠加（usedOk=1 usedMiss=0，实际 ${u2d.usedOk}/${u2d.usedMiss}）`)
      const s2d = await hitState(f2)
      ok(s2d.ok === 'true' && s2d.miss === 'false', '改票后只有「帮上忙了」按下')

      // 6. 刷新后状态持久
      await load()
      const p0 = await hitState(f0)
      const p1 = await hitState(f1)
      const p2 = await hitState(f2)
      const chips3 = await evalJs(`[...document.querySelectorAll('.recall-sum-chip b')].map((x) => x.textContent).join(',')`)
      ok(p0.ok === 'true' && p1.miss === 'true' && p2.ok === 'true' && chips3 === '3,2,1', `刷新后票状态持久一致（chips ${chips3}）`)

      // 7. 1280 / 360 无溢出 + 回执卡对比度
      const o1280 = await evalJs(OVERFLOW)
      ok(o1280.docScrollW <= o1280.vw + 1 && o1280.offenders.length === 0, `1280 宽无横向溢出（doc ${o1280.docScrollW}/${o1280.vw} ${o1280.offenders.join(',')}）`)
      const cIssues = await evalJs(CONTRAST)
      ok(Array.isArray(cIssues) && cIssues.length === 0, `1280 宽回执卡对比度 0 违规（${JSON.stringify(cIssues).slice(0, 300)}）`)
      // 360 宽（窄屏折行）
      await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: false })
      await sleep(300)
      const o360 = await evalJs(OVERFLOW)
      ok(o360.docScrollW <= o360.vw + 1 && o360.offenders.length === 0, `360 宽无横向溢出（doc ${o360.docScrollW}/${o360.vw} ${o360.offenders.join(',')}）`)
      const c360 = await evalJs(CONTRAST)
      ok(Array.isArray(c360) && c360.length === 0, `360 宽回执卡对比度 0 违规（${JSON.stringify(c360).slice(0, 300)}）`)
      // 360 宽下展开一条回执后仍不溢出
      await evalJs(`(() => { const m = document.querySelectorAll('.recall-receipt')[2].querySelector('.recall-more'); if (m) m.click(); return true })()`)
      await sleep(250)
      const o360b = await evalJs(OVERFLOW)
      ok(o360b.docScrollW <= o360b.vw + 1 && o360b.offenders.length === 0, `360 宽展开后仍无溢出（${o360b.offenders.join(',')}）`)
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false })
      await sleep(200)

      // 8. 清空回执：两段确认；清空后空态；权重保留
      const usageBefore = JSON.stringify(usageOnDisk())
      await evalJs(`(() => { const b = [...document.querySelectorAll('.recall-head-actions button')].find((x) => x.textContent.includes('清空回执')); b.click(); return true })()`)
      await sleep(150)
      const confirmUi = await evalJs(`(() => {
        const btns = [...document.querySelectorAll('.recall-head-actions button')].map((b) => b.textContent);
        const note = (document.querySelector('.recall-confirm-note') || {}).textContent || '';
        return { btns, note, receipts: document.querySelectorAll('.recall-receipt').length };
      })()`)
      ok(confirmUi.btns.includes('确认清空') && confirmUi.btns.includes('取消') && confirmUi.note.includes('不撤销排序权重'), `清空需两段确认，且说明不撤销排序权重（${confirmUi.btns.join(' / ')}；${confirmUi.note}）`)
      ok(confirmUi.receipts === 3, '进入确认态时回执仍在（未立即清空）')
      // 先点取消：什么都不变
      await evalJs(`[...document.querySelectorAll('.recall-head-actions button')].find((x) => x.textContent === '取消').click()`)
      await sleep(150)
      ok((await evalJs(`document.querySelectorAll('.recall-receipt').length`)) === 3 && (await evalJs(`!!document.querySelector('.recall-head-actions button')`)), '点「取消」不删任何回执')
      // 再点清空 → 确认清空
      await evalJs(`[...document.querySelectorAll('.recall-head-actions button')].find((x) => x.textContent.includes('清空回执')).click()`)
      await sleep(150)
      await evalJs(`[...document.querySelectorAll('.recall-head-actions button')].find((x) => x.textContent === '确认清空').click()`)
      ok(await waitFor(`!!document.querySelector('.recall-empty')`), '确认清空后卡片进入空态')
      const emptyInfo = await evalJs(`(() => { const e = document.querySelector('.recall-empty'); return { text: e ? e.innerText : '', receipts: document.querySelectorAll('.recall-receipt').length }; })()`)
      ok(emptyInfo.receipts === 0 && emptyInfo.text.includes('还没有回忆回执') && emptyInfo.text.includes('mem_recall'), '空态文案告诉用户去对话里回忆一次（不是死空白）')
      const apiAfter = await (await fetch(base + '/api/wb/recall/receipts')).json()
      ok(apiAfter.receipts.length === 0 && apiAfter.total === 0, '清空后接口返回空')
      ok(JSON.stringify(usageOnDisk()) === usageBefore && (usageOnDisk()[f0] || {}).usedOk === 1, '清空回执不抹掉已学排序权重（facts-usage.json 原样保留）')
      // 刷新后仍是空态
      await send('Page.navigate', { url: base + '/ui' })
      await waitFor(`!!document.querySelector('.recall-card') && !document.querySelector('#content .loading')`, 15000)
      await sleep(300)
      ok((await evalJs(`!!document.querySelector('.recall-empty') && document.querySelectorAll('.recall-receipt').length === 0`)) === true, '刷新后仍是空态（清空持久）')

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
