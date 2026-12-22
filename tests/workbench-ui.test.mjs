/**
 * 工作台真实页面 UI 测试（v1.2 使用校准）：本机 Edge/Chrome 无头模式 + 真实本地服务。
 * 不联网、不碰真实数据；浏览器找不到时如实标记 skip（不判失败）。
 * 覆盖：
 *   1. 记忆库 → 事实 → 单条详情：无反馈显示「尚无使用反馈 · 排序系数 ×1.000」
 *   2. 有反馈显示「帮上忙 2 · 没帮上 1 · 排序系数 ×1.014」（与纯函数一致），不显示 usedNote 原文
 *   3. 全程无 console error / page exception / CSP 违规日志
 */
import { apply } from '../index.js'
import { usefulnessCalibration } from '../lib/usefulness.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0, skipped = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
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

const findBrowser = () => {
  const cands = [
    process.env.EDGE_PATH, process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  return cands.find((p) => existsSync(p)) || ''
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'wb-ui-test-'))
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
    const rows = [
      { id: 'u1', at: now - 3000, layer: 'L2', text: '无反馈事实：发布窗口周五晚八点', src: 'mem_note' },
      { id: 'u2', at: now - 2000, layer: 'L2', text: '有反馈事实：回滚脚本在 tools 目录', src: 'mem_note' },
    ]
    writeFileSync(join(dir, 'facts.jsonl'), rows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
    const tools = new Map()
    const ctx = {
      logger: { info() {}, warn() {} }, on() {}, effect() {},
      tools: { register(def) { tools.set(def.name, def); return () => { tools.delete(def.name) } } },
    }
    const webPort = await freePort()
    apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort })
    const base = `http://127.0.0.1:${webPort}`
    let up = false
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ }
      await sleep(30)
    }
    ok(up, '本地工作台服务就绪')

    const used = tools.get('mem_recall_used')
    const secretNote = 'UI_SECRET_NOTE_不要展示'
    await used.execute({ ids: ['u2'], ok: true, note: secretNote })
    await used.execute({ ids: ['u2'], ok: true, note: secretNote })
    await used.execute({ ids: ['u2'], ok: false })
    const expect = usefulnessCalibration({}, { usedOk: 2, usedMiss: 1 })
    const expectFactor = expect.factor.toFixed(3)

    // ── 无头浏览器 + CDP
    const dbgPort = await freePort()
    userDataDir = mkdtempSync(join(tmpdir(), 'wb-ui-ud-'))
    edge = spawn(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${dbgPort}`, 'about:blank',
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
      await send('Runtime.enable')
      await send('Log.enable')
      await send('Page.enable')
      await send('Page.navigate', { url: base + '/ui' })
      // 等首屏
      let booted = false
      for (let i = 0; i < 80; i++) {
        const t = await evalJs(`(document.getElementById('pageTitle')||{}).textContent || ''`)
        if (t === '总览' && await evalJs(`document.querySelectorAll('.nav-card').length`)) { booted = true; break }
        await sleep(100)
      }
      ok(booted, '工作台页面加载并完成首屏渲染')

      // 进入 记忆库 → 事实
      await evalJs(`document.querySelector('.nav-card[data-page="memory"]').click()`)
      for (let i = 0; i < 60; i++) {
        if (await evalJs(`!!document.querySelector('.tab[data-sub="facts"]')`)) break
        await sleep(100)
      }
      await evalJs(`document.querySelector('.tab[data-sub="facts"]').click()`)
      let hasItems = false
      for (let i = 0; i < 80; i++) {
        if (await evalJs(`document.querySelectorAll('.item').length >= 2`)) { hasItems = true; break }
        await sleep(100)
      }
      ok(hasItems, '记忆库 → 事实 列表渲染出 2 条事实')

      const openFact = async (text) => {
        const clicked = await evalJs(`(() => {
          const items = [...document.querySelectorAll('.item')];
          const it = items.find((x) => (x.querySelector('.preview')||{}).textContent.includes(${JSON.stringify(text)}));
          if (!it) return false;
          it.querySelector('.item-head').click();
          return true;
        })()`)
        if (!clicked) return null
        for (let i = 0; i < 60; i++) {
          const line = await evalJs(`(() => {
            const items = [...document.querySelectorAll('.item')];
            const it = items.find((x) => (x.querySelector('.preview')||{}).textContent.includes(${JSON.stringify(text)}));
            const el = it && it.querySelector('.calibration-line');
            return el ? el.textContent : null;
          })()`)
          if (line) return line
          await sleep(100)
        }
        return null
      }

      const lineCold = await openFact('无反馈事实')
      ok(lineCold === '尚无使用反馈 · 排序系数 ×1.000', `无反馈文案正确（${JSON.stringify(lineCold)}）`)
      const lineWarm = await openFact('有反馈事实')
      const expectLine = `帮上忙 2 · 没帮上 1 · 排序系数 ×${expectFactor}`
      ok(lineWarm === expectLine, `有反馈文案正确（${JSON.stringify(lineWarm)}，期望 ${JSON.stringify(expectLine)}）`)
      const bodyText = await evalJs(`document.getElementById('content').innerText`)
      ok(!String(bodyText).includes(secretNote), '页面不展示 usedNote 原文')
      ok(!String(bodyText).includes('帮上忙 2 · 没帮上 1 · 排序系数 ×1.000') || lineWarm !== lineCold, '有反馈与无反馈文案可区分')
      // 每条展开详情只多一行：每个 .item.open 内 .calibration-line 恰好 1 个
      const calCount = await evalJs(`(() => {
        const opens = [...document.querySelectorAll('.item.open')];
        return opens.length === 2 && opens.every((it) => it.querySelectorAll('.calibration-line').length === 1);
      })()`)
      ok(calCount === true, '每条展开详情只增加一行使用校准（2 条展开各 1 行）')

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
