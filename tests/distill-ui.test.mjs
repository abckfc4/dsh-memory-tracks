/**
 * 模型归纳设置：真实渲染验收（本机 Edge/Chrome 无头 + 本地 mock 模型服务 + 临时数据目录）。
 * 不联网、不碰真实数据；截图输出到 WB_SCREENS_DIR，未设时写系统临时目录。
 * 覆盖：未配置 → 输入中（password 掩码）→ 已配置 → 测试成功 → 测试失败 → 清除后；
 *       并验证 iframe 内可用、键盘可操作、标签可读、无 console/CSP 错误、Key 不出现在 DOM。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNet } from 'node:net'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HERE = dirname(fileURLToPath(import.meta.url))
const SCREENS = process.env.WB_SCREENS_DIR || join(tmpdir(), 'dsh-memory-tracks-screens', 'distill-key-ux-screens')
const GOOD_KEY = 'sk-ui-demo-GOOD-1234567890abcd'
const BAD_KEY = 'sk-ui-demo-BAD-0000000000000000'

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

test('真实渲染：模型归纳设置卡片六态截图 + iframe/键盘/标签', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  mkdirSync(SCREENS, { recursive: true })
  const tmpRoot = mkdtempSync(join(tmpdir(), 'distill-ui-test-'))
  const dir = join(tmpRoot, 'data'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'secrets')
  writeFileSync(join(dir, 'facts.jsonl'), JSON.stringify({ id: 'f1', at: Date.now(), layer: 'L2', text: '一条普通事实', audit: 'ok' }) + '\n', 'utf8')

  // 本地 mock 模型服务：只有 GOOD_KEY 成功
  const mockSrv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.headers.authorization === 'Bearer ' + GOOD_KEY) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }))
      } else {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Invalid API-key provided. INTERNAL_BODY_SHOULD_NOT_SHOW' } }))
      }
    })
  })
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r))
  const mockBase = `http://127.0.0.1:${mockSrv.address().port}/v1`

  const webPort = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort, distillSecretsDir: secretsDir })
  const base = `http://127.0.0.1:${webPort}`
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(25) }

  const dbgPort = await freePort()
  const userDataDir = mkdtempSync(join(tmpdir(), 'distill-ui-ud-'))
  const edge = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${dbgPort}`, 'about:blank',
  ], { stdio: 'ignore' })
  try {
    let target = null
    for (let i = 0; i < 100; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); target = list.find((x) => x.type === 'page'); if (target) break } catch { /* retry */ }
      await sleep(200)
    }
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
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: base + '/ui' })
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`document.querySelectorAll('.nav-card').length`) === 5) break
      await sleep(100)
    }
    // 进入 自动整理 → 运行状态
    // 导航卡可能在首屏渲染/重绘之间被替换：轮询等到存在再点，避免偶发 null
    for (let i = 0; i < 120; i++) {
      if (await evalJs(`!!document.querySelector('.nav-card[data-page="organize"]')`)) break
      await sleep(100)
    }
    await evalJs(`(() => { const n = document.querySelector('.nav-card[data-page="organize"]'); if (n) n.click(); return !!n; })()`)
    // 第二轮精修：四个 tab 互斥视图，模型归纳设置只在「模型归纳设置」tab
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`!!document.querySelector('#subtabs .tab[data-sub="settings"]')`)) break
      await sleep(100)
    }
    // 子标签/内容可能被重绘替换（renderOrganize 在候选数变化时会 renderSubtabs）：点到已脱离文档的旧按钮会丢点击。
    // 轮询重试点击「模型归纳设置」tab，直到 distillCard 真正出现（断言不变，只修等待/重试）。
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`!!document.getElementById('distillCard')`)) break
      if (i % 5 === 0) await evalJs(`(() => { const t = document.querySelector('#subtabs .tab[data-sub="settings"]'); if (t) t.click(); return !!t; })()`)
      await sleep(100)
    }
    assert.equal(await evalJs(`!!document.getElementById('distillCard')`), true, '自动整理 → 模型归纳设置 tab 出现「模型归纳设置」卡片')
    const cardText = await evalJs(`document.getElementById('distillCard').innerText`)
    assert.ok(cardText.includes('模型归纳设置'))
    assert.ok(cardText.includes('费用与隐私提示'), '屏幕上有费用/隐私提示')
    assert.ok(cardText.includes('不会进入记忆数据目录') || cardText.includes('不进入记忆数据目录'), '提示密钥存储位置')
    // 文案准确性：不再写「只在你保存或点击测试时才联网」（开启自动模式后发消息也会后台联网）
    assert.equal(cardText.includes('只在你保存或点击测试时才联网'), false, '不再有与自动模式矛盾的联网文案')
    assert.ok(cardText.includes('默认关闭自动调用') && cardText.includes('保存设置本身不联网'), '准确说明：默认关闭自动调用；手动测试/归纳或开启自动模式后才请求模型服务；保存本身不联网')

    // 标签可读：每个输入框都有 label[for] 或 aria-label
    const labelsOk = await evalJs(`(() => {
      const ids = ['distillProvider', 'distillModel', 'distillBaseUrl', 'distillKey', 'distillAuto', 'distillDaily'];
      return ids.every((id) => { const n = document.getElementById(id); return !!n && (n.getAttribute('aria-label') || (n.id && document.querySelector('label[for="' + n.id + '"]'))); });
    })()`)
    assert.equal(labelsOk, true, '所有控件都有可读标签（label[for] 或 aria-label）')
    // Key 输入框是 password、不预填
    assert.equal(await evalJs(`document.getElementById('distillKey').type`), 'password')
    assert.equal(await evalJs(`document.getElementById('distillKey').value`), '')

    // ① 未配置：不预设任何厂商（provider 为空/停在禁用占位项，模型为空，placeholder 中性）
    const st1 = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.ok(st1.includes('未选择模型服务'), '初始状态显示未选择模型服务：' + st1)
    assert.ok(st1.includes('未配置 API Key'), '初始状态显示未配置 API Key：' + st1)
    const neutral = await evalJs(`(() => {
      const p = document.getElementById('distillProvider'); const m = document.getElementById('distillModel'); const b = document.getElementById('distillBaseUrl');
      const o0 = p.options[0];
      return { pv: p.value, si: p.selectedIndex, o0t: o0.textContent, o0d: o0.disabled, o0v: o0.value, mv: m.value, mp: m.placeholder, bp: b.placeholder, opts: [...p.options].map((o) => o.textContent) };
    })()`)
    assert.equal(neutral.pv, '', '下拉未选中任何服务商')
    assert.equal(neutral.si, 0, '停在首项占位')
    assert.equal(neutral.o0v, ''); assert.equal(neutral.o0d, true); assert.equal(neutral.o0t, '请选择模型服务')
    assert.equal(neutral.mv, '', '模型输入初始为空')
    assert.ok(neutral.mp.includes('请先选择服务商'), '模型 placeholder 中性：' + neutral.mp)
    assert.equal(/dashscope|qwen|aliyun/i.test(neutral.bp), false, 'Base URL placeholder 不暗示已选阿里：' + neutral.bp)
    assert.equal(neutral.opts.some((t) => /默认/.test(t)), false, '可选服务商不含「默认」标签：' + JSON.stringify(neutral.opts))
    // 未选择时点保存 → 服务端拒绝并显示保存失败（不隐式落回任何厂商）
    await evalJs(`document.getElementById('distillSave').click()`)
    for (let i = 0; i < 60; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m.includes('保存失败')) break
      await sleep(100)
    }
    const saveNeutralMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(saveNeutralMsg.includes('保存失败') && /未选择模型服务/.test(saveNeutralMsg), '未选择服务商保存被拒：' + saveNeutralMsg)
    assert.equal(saveNeutralMsg.includes('已保存'), false)
    const s1 = await shot('01-unconfigured.png')
    assert.ok(s1 > 5000)

    // ② 输入中（掩码）：填入 Key，检查 input.type=password 且 DOM 文本不含明文
    await evalJs(`(() => { const n = document.getElementById('distillKey'); n.focus(); n.value = ${JSON.stringify(GOOD_KEY)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    assert.equal(await evalJs(`document.getElementById('distillKey').type`), 'password')
    assert.equal(await evalJs(`document.getElementById('distillCard').innerText.includes(${JSON.stringify(GOOD_KEY)})`), false, '卡片文本不含明文 Key')
    const s2 = await shot('02-typing-masked.png')
    assert.ok(s2 > 5000)

    // 键盘可操作：从 Key 输入框按 Tab 能到高级选项/按钮；按钮可聚焦
    const kb = await evalJs(`(() => {
      const key = document.getElementById('distillKey'); key.focus();
      const btn = document.getElementById('distillSave'); btn.focus();
      return document.activeElement === btn && !btn.disabled && btn.tagName === 'BUTTON';
    })()`)
    assert.equal(kb, true, '保存按钮可键盘聚焦且为 button')

    // 选 OpenAI 兼容 + 填本地 mock Base URL（高级项），点保存
    await evalJs(`(() => {
      const p = document.getElementById('distillProvider'); p.value = 'openai'; p.dispatchEvent(new Event('change', { bubbles: true }));
      const m = document.getElementById('distillModel'); m.value = 'mock-model'; m.dispatchEvent(new Event('input', { bubbles: true }));
      const b = document.getElementById('distillBaseUrl'); b.value = ${JSON.stringify(mockBase)}; b.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.distill-adv').open = true;
    })()`)
    await evalJs(`document.getElementById('distillSave').click()`)
    for (let i = 0; i < 80; i++) {
      if ((await evalJs(`document.getElementById('distillMsg').textContent`)).includes('已保存')) break
      await sleep(100)
    }
    const savedMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(savedMsg.includes('已保存'), '保存成功提示：' + savedMsg)
    // ③ 已配置：只显示「已配置」+ 来源；Key 输入框被清空；DOM 不含明文
    const status3 = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.ok(status3.includes('已配置') && status3.includes('工作台保存'), '状态显示已配置及来源：' + status3)
    assert.equal(await evalJs(`document.getElementById('distillKey').value`), '', '保存后输入框清空（不回显）')
    assert.equal(await evalJs(`document.documentElement.outerHTML.includes(${JSON.stringify(GOOD_KEY)})`), false, '整页 DOM 不含明文 Key')
    assert.equal(await evalJs(`document.documentElement.outerHTML.includes('sk-ui-demo')`), false, '整页 DOM 不含 Key 片段')
    const s3 = await shot('03-configured.png')
    assert.ok(s3 > 5000)

    // ④ 测试成功
    await evalJs(`document.getElementById('distillTest').click()`)
    for (let i = 0; i < 100; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m.includes('连接成功') || m.includes('测试失败')) break
      await sleep(100)
    }
    const okMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(okMsg.includes('连接成功'), '测试成功提示：' + okMsg)
    const s4 = await shot('04-test-success.png')
    assert.ok(s4 > 5000)

    // ⑤ 测试失败：输入错误 Key（不保存），点测试 → 401 脱敏提示
    await evalJs(`(() => { const n = document.getElementById('distillKey'); n.value = ${JSON.stringify(BAD_KEY)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    await evalJs(`document.getElementById('distillTest').click()`)
    for (let i = 0; i < 100; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m.includes('测试失败')) break
      await sleep(100)
    }
    const badMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(badMsg.includes('测试失败') && badMsg.includes('401'), '测试失败提示含 401：' + badMsg)
    assert.equal(badMsg.includes('INTERNAL_BODY_SHOULD_NOT_SHOW'), false, '错误提示不泄露响应体')
    assert.equal(badMsg.includes(BAD_KEY), false, '错误提示不泄露 Key')
    const s5 = await shot('05-test-failed.png')
    assert.ok(s5 > 5000)

    // ⑥ 清除：先清空输入框再点清除（清除只清工作台保存的 Key）
    await evalJs(`(() => { const n = document.getElementById('distillKey'); n.value = ''; })()`)
    await evalJs(`document.getElementById('distillClear').click()`)
    for (let i = 0; i < 100; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m.includes('已清除') || m.includes('清除失败')) break
      await sleep(100)
    }
    const clrMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(clrMsg.includes('已清除'), '清除提示：' + clrMsg)
    const status6 = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.equal(status6.includes('工作台保存'), false, '清除后不再显示工作台保存的 Key')
    const s6 = await shot('06-cleared.png')
    assert.ok(s6 > 5000)

    // ⑦ 换目标保护：在当前 openai 目标保存一个 Key，再切到 DashScope 默认、留空 Key 保存 → 旧 Key 被清除并明确提示
    await evalJs(`(() => { const n = document.getElementById('distillKey'); n.value = ${JSON.stringify(GOOD_KEY)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    await evalJs(`document.getElementById('distillSave').click()`)
    for (let i = 0; i < 80; i++) {
      if ((await evalJs(`document.getElementById('distillMsg').textContent`)).includes('已保存')) break
      await sleep(100)
    }
    assert.ok((await evalJs(`document.getElementById('distillStatus').innerText`)).includes('工作台保存'), '已在 openai 目标保存 Key（提示：' + (await evalJs(`document.getElementById('distillMsg').textContent`)) + '）')
    await evalJs(`(() => {
      const p = document.getElementById('distillProvider'); p.value = 'dashscope'; p.dispatchEvent(new Event('change', { bubbles: true }));
      const m = document.getElementById('distillModel'); m.value = 'qwen-max'; m.dispatchEvent(new Event('input', { bubbles: true }));
      const b = document.getElementById('distillBaseUrl'); b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true }));
      const k = document.getElementById('distillKey'); k.value = ''; k.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('distillSave').click();
    })()`)
    for (let i = 0; i < 80; i++) {
      if ((await evalJs(`document.getElementById('distillMsg').textContent`)).includes('旧 Key 已清除')) break
      await sleep(100)
    }
    const switchMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(switchMsg.includes('旧 Key 已清除') && switchMsg.includes('请重新输入'), '换目标保存明确告知旧 Key 已清除：' + switchMsg)
    const status7 = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.ok(status7.includes('未配置 API Key'), '换目标后状态为未配置：' + status7)
    assert.equal(await evalJs(`document.documentElement.outerHTML.includes(${JSON.stringify(GOOD_KEY)})`), false, '换目标提示不含明文 Key')
    const s7 = await shot('07-target-changed-key-cleared.png')
    assert.ok(s7 > 5000)

    // iframe 可用：同源页面内嵌 /ui，内容可访问；点 iframe 内导航进入「自动整理」后卡片渲染
    const iframeOk = await evalJs(`new Promise((resolve) => {
      document.body.innerHTML = '';
      const f = document.createElement('iframe');
      f.style.cssText = 'width:1200px;height:900px;border:0';
      f.src = '/ui';
      f.onload = () => {
        // onload 时内嵌页的脚本可能尚未完成导航绑定，稍等一拍再点
        setTimeout(() => {
          try {
            const d = f.contentDocument;
            const cards = d.querySelectorAll('.nav-card').length;
            const nav = d.querySelector('.nav-card[data-page="organize"]');
            if (!nav) return resolve({ cards, has: false, error: 'no nav-card' });
            nav.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: f.contentWindow }));
            let tries = 0;
            let clicked = false;
            const tick = () => {
              tries++;
              const tab = d.querySelector('#subtabs .tab[data-sub="settings"]');
              if (tab && !clicked) { clicked = true; tab.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: f.contentWindow })); }
              const has = !!d.getElementById('distillCard');
              if (has || tries > 40) resolve({ cards, has, title: d.getElementById('pageTitle') && d.getElementById('pageTitle').textContent });
              else setTimeout(tick, 100);
            };
            tick();
          } catch (e) { resolve({ error: String(e) }) }
        }, 300);
      };
      document.body.appendChild(f);
    })`)
    assert.ok(iframeOk && !iframeOk.error && iframeOk.has, '工作台页面可在 iframe 内正常加载（' + JSON.stringify(iframeOk) + '）')

    await sleep(300)
    assert.deepEqual(errors, [], '无 console error / 未捕获异常 / CSP 错误')
    ws.close()
  } finally {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    try { edge.kill() } catch { /* ignore */ }
    await sleep(300)
    try { mockSrv.close() } catch { /* ignore */ }
    try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

test('真实渲染：旧版无绑定 Key（keyDropped）与不合法 Base URL 的警告徽章；保存失败不误报成功', async (t) => {
  const browser = findBrowser()
  if (!browser) { t.skip('未找到本机 Edge/Chrome（可用 EDGE_PATH/CHROME_PATH 指定）'); return }
  const tmpRoot = mkdtempSync(join(tmpdir(), 'distill-ui2-test-'))
  const dir = join(tmpRoot, 'data'); mkdirSync(dir, { recursive: true })
  const secretsDir = join(tmpRoot, 'secrets'); mkdirSync(secretsDir, { recursive: true })
  // 旧格式记录：有 Key 无 keyBind；且 baseUrl 是远程 http（不合法）
  writeFileSync(join(secretsDir, 'distill.json'), JSON.stringify({
    version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: 'http://legacy.example.com/v1',
    key: { enc: 'plain', value: 'sk-legacy-DROPPED-1234567890abcd' }, keyUpdatedAt: 1, autoDistill: null, distillDaily: null, updatedAt: 1,
  }), 'utf8')

  const webPort = await freePort()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register() { return () => {} } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort, distillSecretsDir: secretsDir })
  const base = `http://127.0.0.1:${webPort}`
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(25) }

  const dbgPort = await freePort()
  const userDataDir = mkdtempSync(join(tmpdir(), 'distill-ui2-ud-'))
  const edge = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${dbgPort}`, 'about:blank',
  ], { stdio: 'ignore' })
  try {
    let target = null
    for (let i = 0; i < 100; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); target = list.find((x) => x.type === 'page'); if (target) break } catch { /* retry */ }
      await sleep(200)
    }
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
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: base + '/ui' })
    for (let i = 0; i < 120; i++) { if (await evalJs(`document.querySelectorAll('.nav-card').length`) === 5) break; await sleep(100) }
    for (let i = 0; i < 120; i++) { if (await evalJs(`!!document.querySelector('.nav-card[data-page="organize"]')`)) break; await sleep(100) }
    await evalJs(`(() => { const n = document.querySelector('.nav-card[data-page="organize"]'); if (n) n.click(); return !!n; })()`)
    for (let i = 0; i < 100; i++) { if (await evalJs(`!!document.querySelector('#subtabs .tab[data-sub="settings"]')`)) break; await sleep(100) }
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`!!document.getElementById('distillCard')`)) break
      if (i % 5 === 0) await evalJs(`(() => { const t = document.querySelector('#subtabs .tab[data-sub="settings"]'); if (t) t.click(); return !!t; })()`)
      await sleep(100)
    }
    assert.equal(await evalJs(`!!document.getElementById('distillCard')`), true, '自动整理 → 模型归纳设置 tab 出现「模型归纳设置」卡片')
    // 旧无绑定 Key：状态显示未配置 + 明确「已忽略」警告；不显示工作台保存
    const st = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.ok(st.includes('未配置 API Key'), '旧 Key 被丢弃后状态为未配置：' + st)
    assert.equal(st.includes('工作台保存'), false, '不得把被丢弃的旧 Key 当成已配置')
    assert.ok(st.includes('旧版 Key 记录未绑定服务目标，已忽略'), 'keyDropped 警告徽章可见：' + st)
    // 不合法 Base URL 警告徽章（回退默认地址，不调用模型）
    assert.ok(st.includes('Base URL 不合法'), 'baseUrlInvalid 警告徽章可见：' + st)
    // 不合法的旧地址不会作为生效地址（回退默认）；输入框留空，用户重填或直接保存即修复
    // 保存失败不误报成功：填非法远程 http Base URL → 服务端校验失败 → 显示「保存失败」而不是「已保存」
    await evalJs(`(() => { const b = document.getElementById('distillBaseUrl'); b.value = 'http://evil.example.com/v1'; b.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('distillSave').click(); })()`)
    for (let i = 0; i < 80; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m.includes('保存失败')) break
      await sleep(100)
    }
    const failMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(failMsg.includes('保存失败'), '非法 Base URL 保存显示失败：' + failMsg)
    assert.equal(failMsg.includes('已保存'), false, '失败提示不混入成功文案')
    assert.ok(/HTTPS/.test(failMsg), '失败原因说明远程只允许 HTTPS：' + failMsg)
    // 失败后旧设置仍在（不破坏）：状态仍是未配置，且没有变成已配置
    const st2 = await evalJs(`document.getElementById('distillStatus').innerText`)
    assert.ok(st2.includes('未配置 API Key'), '保存失败后状态未被误改')
    // 清除（此时无 Key）：明确说「没有保存的 API Key」，不误报已清除
    await evalJs(`document.getElementById('distillClear').click()`)
    for (let i = 0; i < 60; i++) {
      const m = await evalJs(`document.getElementById('distillMsg').textContent`)
      if (m && (m.includes('已清除') || m.includes('没有保存的 API Key') || m.includes('清除失败'))) break
      await sleep(100)
    }
    const clrMsg = await evalJs(`document.getElementById('distillMsg').textContent`)
    assert.ok(clrMsg.includes('已清除') || clrMsg.includes('没有保存的 API Key'), '清除后提示：' + clrMsg)
    assert.equal(clrMsg.includes('清除失败'), false)
    // 旧密文已从文件移除（清除或保存一次后）
    await sleep(200)
    assert.equal(readFileSync(join(secretsDir, 'distill.json'), 'utf8').includes('sk-legacy-DROPPED'), false, '旧密文已从文件移除')
    // 不合法的旧 baseUrl 仍留在设置里（清除只清 Key），但运行时已回退默认地址并在状态区告警
    assert.equal(readFileSync(join(secretsDir, 'distill.json'), 'utf8').includes('legacy.example.com'), true)
    assert.deepEqual(errors, [], '无 console error / 未捕获异常 / CSP 错误')
    ws.close()
  } finally {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    try { edge.kill() } catch { /* ignore */ }
    await sleep(300)
    try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
