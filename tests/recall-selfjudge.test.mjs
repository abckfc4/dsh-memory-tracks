/**
 * 回忆自评：模型自报同步回执 → 人工可纠正；未自报时由当前模型回复后补判。
 * 全部临时目录 + 假 LLM，不联网、不碰真实 memory-tracks 数据。
 */
import { apply } from '../index.js'
import {
  buildSelfJudgePrompt, parseSelfJudgeOutput, createTextCollector,
} from '../lib/recall-selfjudge.mjs'
import { normalizeReceipts } from '../lib/recall-receipts.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
const freePort = async () => {
  for (let a = 0; a < 30; a++) {
    const s = createNet(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('no free port')
}
const root = mkdtempSync(join(tmpdir(), 'recall-selfjudge-test-'))
const getJson = async (base, p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() } }
const postJson = async (base, p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() } }
const waitFor = async (fn, ms = 2500) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(20) } return false }

async function startEnv(name, factsRows, opts = {}) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), factsRows.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
  const port = await freePort()
  const tools = new Map(); const disposers = []; const handlers = new Map(); const calls = []; const warns = []; const events = []
  const fakeLlm = {
    async resolveModelInfo() { return { context: { contextWindow: 100000 }, defaultMaxTokens: 4096 } },
    stream(options) {
      calls.push(options)
      const reply = typeof opts.answer === 'function' ? opts.answer(options) : (opts.answer || '{"verdicts":[]}')
      return (async function* () {
        if (opts.streamThrows) throw new Error('mock judge stream failed')
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const ctx = {
    logger: { info() {}, warn(m) { warns.push(String(m)) } },
    on(evt, fn) { if (evt === 'session/event') handlers.set(evt, fn); if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    get(name) { if (name === 'llm') return fakeLlm; return undefined },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, owner: false, webPort: port, distillSecretsDir: join(root, 'secrets-' + name), recallSelfJudge: opts.enableJudge === true, ...(opts.extra || {}) })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/wb/meta')).ok) break } catch { /* retry */ } await sleep(20) }
  return {
    dir, base, tools, calls, warns, events,
    session: (sid) => ({ id: sid, header: { cwd: dir }, snapshotEvents: () => events }),
    fire: (sid, event) => {
      const ev = { time: Date.now(), ...event }
      const session = { id: sid, header: { cwd: dir }, snapshotEvents: () => events }
      events.push(ev)
      handlers.get('session/event')?.(session, ev)
    },
    dispose: () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } },
  }
}

try {
  // 纯函数：提示只收合法公开文本；解析严格，缺项/多项/非布尔都拒绝。
  {
    const p = buildSelfJudgePrompt({ query: '端口', facts: [{ id: 'a', text: '端口是 9090' }, { id: 'bad id', text: 'skip' }, { id: 'b', text: '颜色是蓝色' }], answer: '按 9090 连接', observations: ['先查配置'] })
    ok(p.includes('"id":"a"') && p.includes('"id":"b"') && !p.includes('bad id') && p.includes('{"verdicts"') && p.includes('9090'), '提示词只带合法回执事实、查询与自己的回答，并要求严格 JSON')
    ok(buildSelfJudgePrompt({ query: 'q', facts: [], answer: 'a' }) === null, '没有合法事实不构造评审请求')
    const idList = ['a', 'b']
    const good = parseSelfJudgeOutput('```json\n{"verdicts":[{"id":"a","used":true,"why":"用了端口"},{"id":"b","used":false,"why":"颜色无关"}]}\n```', idList)
    ok(good.ok && good.verdicts[0].used === true && good.verdicts[1].used === false, '解析：允许 JSON 围栏，逐条保留 boolean used 和短理由')
    ok(!parseSelfJudgeOutput('{"verdicts":[{"id":"a","used":true}]}', idList).ok, '解析：漏判 b 整份拒绝，不瞎补')
    ok(!parseSelfJudgeOutput('{"verdicts":[{"id":"a","used":true},{"id":"a","used":false}]}', idList).ok, '解析：重复 id 拒绝')
    ok(!parseSelfJudgeOutput('{"verdicts":[{"id":"a","used":"yes"},{"id":"b","used":false}]}', idList).ok, '解析：used 非布尔拒绝')
    ok(!parseSelfJudgeOutput('随便聊聊', idList).ok, '解析：非 JSON 拒绝')
    ok(!parseSelfJudgeOutput('说明文字 {"verdicts":[{"id":"a","used":true,"why":"x"},{"id":"b","used":false,"why":"y"}]} 结束', idList).ok, '解析：JSON 前后夹杂自然语言拒绝，不切片猜测')
    ok(!parseSelfJudgeOutput('{"verdicts":[{"id":"a","used":false,"used":true,"why":"x"},{"id":"b","used":false,"why":"y"}]}', idList).ok, '解析：同一对象重复 used 键拒绝')
    ok(!parseSelfJudgeOutput('{"verdicts":[],"verdicts":[{"id":"a","used":true,"why":"x"},{"id":"b","used":false,"why":"y"}]}', idList).ok, '解析：顶层重复 verdicts 键拒绝')
    const c = createTextCollector(); c.push({ type: 'reasoning-delta', text: '不算' }); c.push({ type: 'text-delta', text: '{"verdicts":' }); c.push({ type: 'text-delta', text: '[]}' }); c.push({ type: 'finish', reason: { kind: 'stop' } })
    ok(c.result().text === '{"verdicts":[]}' && c.result().finish.kind === 'stop', '流式收集只收 text-delta，忽略 reasoning')
  }

  // 落盘兼容：旧回执仍可读；新自评来源/理由/judge 状态被保留，非法枚举丢弃。
  {
    const uiSource = readFileSync(join(import.meta.dirname, '..', 'ui', 'workbench.js'), 'utf8')
    ok(uiSource.includes('模型自评：用上了') && uiSource.includes('这一轮超过自动评审上限') && !uiSource.includes('阿深'), '界面：中性展示模型自评，并如实渲染本轮超出上限的 skipped 状态')
    const r = normalizeReceipts({ receipts: [{ id: 'r123456', at: 1, q: 'q', sid: 's1', facts: [{ id: 'fa', layer: 'L2', c: 'pub', title: 'x', v: 'ok', vs: 'self', vb: 'auto', why: '参与回答' }], judge: { status: 'done', at: 2, via: 'auto', provider: 'p', model: 'm', judged: 1 } }] })[0]
    ok(r.sid === 's1' && r.facts[0].v === 'ok' && r.facts[0].vs === 'self' && r.facts[0].vb === 'auto' && r.facts[0].why === '参与回答' && r.judge?.status === 'done' && r.judge.judged === 1, '归一：保留内部 sid、自评来源/方式/短理由与 judge 诊断')
    const r2 = normalizeReceipts({ receipts: [{ id: 'r123457', facts: [{ id: 'fa', layer: 'L2', c: 'pub', v: 'ok', vs: 'evil', vb: 'other', why: 'x' }] }] })[0]
    ok(!('vs' in r2.facts[0]) && !('vb' in r2.facts[0]), '归一：未知来源枚举不写入')
  }

  // 1. 显式自报：mem_recall 带回执号；mem_recall_used 带 receipt_id 同步 UI 票与排序计数；幂等；人工可改票。
  {
    const now = Date.now()
    const env = await startEnv('explicit', [
      { id: 'f_keep', at: now - 2000, layer: 'L2', text: '接口地址是本地 18800 端口', src: 'mem_note' },
      { id: 'f_other', at: now - 1000, layer: 'L2', text: '接口地址是本地 18801 端口', src: 'mem_note' },
    ])
    try {
      const exec = { agent: { session: { id: 'sess-self-explicit', header: { cwd: env.dir } } } }
      const rr = await env.tools.get('mem_recall').execute({ query: '接口地址 端口', k: 5 }, exec)
      ok(rr.facts.length === 2 && /^r[0-9a-z]{4,}$/.test(rr.receiptId || ''), 'mem_recall：返回回执号供模型自己复盘')
      const rendered = env.tools.get('mem_recall').output.render({}, rr)
      const shown = Array.isArray(rendered) ? rendered.map((x) => x.text).join('\n') : rendered.text
      ok(shown.includes(rr.receiptId) && shown.includes('不要让用户去工作台点按钮') && shown.includes('mem_recall_used'), 'mem_recall 输出提醒模型自己判断并调用工具，不叫用户手点')
      const used = env.tools.get('mem_recall_used')
      const u1 = await used.execute({ receipt_id: rr.receiptId, ids: ['f_keep'], ok: true, note: '端口直接来自这条' }, exec)
      ok(u1.n === 1 && u1.receiptId === rr.receiptId && u1.receiptSynced === 1 && u1.okTotal === 1 && u1.missTotal === 0, '自报用上：同步回执 1 票，usedOk=1')
      const u2 = await used.execute({ receipt_id: rr.receiptId, ids: ['f_other'], ok: false, note: '未采用另一条' }, exec)
      ok(u2.receiptSynced === 1 && u2.okTotal === 1 && u2.missTotal === 1, '自报没用：另一条记 usedMiss=1')
      const a = (await getJson(env.base, '/api/wb/recall/receipts')).body
      const hitA = a.receipts[0].facts.find((f) => f.id === 'f_keep'), hitB = a.receipts[0].facts.find((f) => f.id === 'f_other')
      ok(hitA.vote === 'ok' && hitA.voteSource === 'self' && hitA.voteVia === 'tool' && hitB.vote === 'miss' && hitB.voteSource === 'self', '工作台：显示模型自评票及来源，不再等人工点击')
      ok(a.stats.selfOk === 1 && a.stats.selfMiss === 1 && a.stats.manualOk === 0 && a.stats.manualMiss === 0, '工作台统计：自评 ok/miss=1/1，人工票=0')
      const again = await used.execute({ receipt_id: rr.receiptId, ids: ['f_keep'], ok: true }, exec)
      let usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(again.receiptSynced === 1 && usage.f_keep.usedOk === 1 && (usage.f_keep.usedMiss || 0) === 0, '重复自报幂等：不再叠加 usedOk')
      const corr = await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rr.receiptId, factId: 'f_keep', vote: 'miss' })
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(corr.body.ok === true && corr.body.voteSource === 'manual' && usage.f_keep.usedOk === 0 && usage.f_keep.usedMiss === 1, '人工纠正：自评 ok 改为人工 miss，计数按净增量 1→0/0→1')
      const list2 = (await getJson(env.base, '/api/wb/recall/receipts')).body
      ok(list2.receipts[0].facts.find((f) => f.id === 'f_keep').voteSource === 'manual' && list2.stats.selfOk === 0 && list2.stats.selfMiss === 1 && list2.stats.manualMiss === 1, '工作台：改票后来源标人工，自评/人工统计分开')
      const badReceipt = await used.execute({ receipt_id: 'r000000bad', ids: ['f_keep'], ok: true }, exec)
      ok(!!badReceipt.error && badReceipt.invalid === 'unknown_receipt', '自报：未知回执明确报错，不误记')
      const oldDirect = await used.execute({ ids: ['f_keep'], ok: true })
      ok(oldDirect.n === 1 && !('receiptId' in oldDirect), '旧无回执调用仍兼容（只走原计数，不改回执票）')
    } finally { env.dispose() }
  }

  // 2. 模型没自报：最终回复后自动补判；只送公开事实，私密正文不发给评审；人工票优先不被覆盖。
  {
    const now = Date.now()
    const answer = (opt) => {
      const m = opt.messages[0].content[0].text
      const verdicts = []
      if (m.includes('"id":"f_pub_good"')) verdicts.push({ id: 'f_pub_good', used: true, why: '回答采用了蓝色' })
      if (m.includes('"id":"f_pub_bad"')) verdicts.push({ id: 'f_pub_bad', used: false, why: '没有采用' })
      return JSON.stringify({ verdicts })
    }
    const env = await startEnv('auto', [
      { id: 'f_pub_good', at: now - 3000, layer: 'L2', text: '最喜欢的颜色是蓝色', src: 'mem_note' },
      { id: 'f_pub_bad', at: now - 2000, layer: 'L2', text: '最喜欢的颜色也是绿色，api_key=sk-supersecret123456', src: 'mem_note' },
      { id: 'f_priv_secret', at: now - 1000, layer: 'L2', text: '机密正文不该送给回忆评审XYZ', ns: 'private', src: 'mem_note' },
    ], { enableJudge: true, answer })
    try {
      const sid = 'sess-self-auto'
      const exec = { agent: { session: { id: sid, header: { cwd: env.dir } } } }
      // 私密也召回进同一回执，验证自动评审只处理公开项、不把私密标题/正文发给评审。
      const rr = await env.tools.get('mem_recall').execute({ query: '喜欢 颜色 机密', k: 10, include_private: true }, exec)
      ok(rr.facts.some((f) => f.id === 'f_priv_secret') && rr.receiptId, '准备：回执同时含公开和私密事实')
      const before = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok((before.f_pub_good.usedOk || 0) === 0, '自动补判前未记任何使用票')
      env.fire(sid, { type: 'user/message', time: Date.now(), data: { source: { kind: 'user', form: 'text' }, content: [{ type: 'text', text: '那是什么颜色？' }] } })
      // 带 tool-call 的中间说明不触发；自然语言最终回复才触发。
      env.fire(sid, { type: 'assistant/message', time: Date.now(), data: { message: { role: 'assistant', content: [{ type: 'text', text: '我查一下。' }, { type: 'tool-call', id: 'c1', name: 'mem_recall', arguments: '{}' }], source: { provider: 'mock-provider', model: 'mock-judge' } } } })
      ok(env.calls.length === 0, '自动补判：带 tool-call 的中间回复不提前触发')
      env.fire(sid, { type: 'assistant/message', time: Date.now(), data: { message: { role: 'assistant', content: [{ type: 'text', text: '是蓝色的，我按这个回答。' }], source: { provider: 'mock-provider', model: 'mock-judge' } } } })
      ok(await waitFor(() => env.calls.length === 1), '自动补判：最终自然语言回复后自动调用当前模型的评审（无需用户点击）')
      const req = env.calls[0]
      const prompt = req.messages[0].content[0].text
      ok(req.provider === 'mock-provider' && req.model === 'mock-judge' && req.purpose === 'memory-recall-selfjudge' && req.maxTokens === 900, '自动评审走当前会话模型路由，独立 purpose/maxTokens')
      ok(prompt.includes('f_pub_good') && prompt.includes('f_pub_bad') && prompt.includes('是蓝色的') && !prompt.includes('机密正文不该送给回忆评审') && !prompt.includes('我查一下'), '隐私：评审只见公开事实和这一次最终可见回复，不含私密正文或中间步骤文本')
      ok(!prompt.includes('sk-supersecret123456') && prompt.includes('[已遮盖]'), '隐私：公开事实正文也做明显密钥样式遮盖，不原样发给评审')
      let a = null
      ok(await waitFor(async () => { a = (await getJson(env.base, '/api/wb/recall/receipts')).body; return a.receipts[0].judge?.status === 'done' }), '自动补判完成后回执带 judge=done 状态')
      const good = a.receipts[0].facts.find((f) => f.id === 'f_pub_good'), bad = a.receipts[0].facts.find((f) => f.id === 'f_pub_bad')
      ok(good.vote === 'ok' && good.voteSource === 'self' && good.voteVia === 'auto' && good.why === '回答采用了蓝色' && bad.vote === 'miss' && bad.voteVia === 'auto', '自动票：逐条填 ok/miss、来源 self+auto 与短理由')
      const diskRec = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts[0]
      const privItem = diskRec.facts.find((f) => f.id === 'f_priv_secret')
      ok(privItem && !privItem.v && a.receipts[0].facts.length === 2 && a.stats.selfOk === 1 && a.stats.selfMiss === 1, '自动票：私密条不展示、不自评；自评统计只计公开 1/1')
      let usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.f_pub_good.usedOk === 1 && usage.f_pub_bad.usedMiss === 1 && !(usage.f_priv_secret.usedOk) && usage.f_pub_good.usedNote.some((n) => n.src === 'self-auto'), '自动票进入同一份排序计数并留自评来源')
      ok(a.selfJudge?.enabled === true && /自动补判/.test(a.selfJudge.mode) && a.selfJudge.status.judgedReceipts === 1, '工作台状态：明确显示自动回忆自评已开启及成功回执数')
      ok((await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rr.receiptId, factId: 'f_pub_good', vote: 'miss' })).body.voteSource === 'manual', '自动票可被人工改票')
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(usage.f_pub_good.usedOk === 0 && usage.f_pub_good.usedMiss === 1, '人工覆盖自动票仍按净增量，不叠加计数')
    } finally { env.dispose() }
  }

  // 3. 评审模型坏了/格式坏了：不写猜测票、不抛到对话；错误如实进回执状态。
  {
    const now = Date.now()
    const env = await startEnv('bad', [{ id: 'f_x', at: now - 100, layer: 'L2', text: '只有这条公开事实', src: 'mem_note' }], { enableJudge: true, answer: '我不按 JSON 回答' })
    try {
      const sid = 'sess-self-bad'; const exec = { agent: { session: { id: sid, header: { cwd: env.dir } } } }
      const rr = await env.tools.get('mem_recall').execute({ query: '公开事实', k: 5 }, exec)
      env.fire(sid, { type: 'assistant/message', time: Date.now(), data: { message: { role: 'assistant', content: [{ type: 'text', text: '普通回答' }], source: { provider: 'p', model: 'm' } } } })
      let a = null
      ok(await waitFor(async () => { a = (await getJson(env.base, '/api/wb/recall/receipts')).body; return a.receipts[0].judge?.status === 'error' }), '坏输出：不无限等待，judge=error 如实显示')
      ok(a.receipts[0].judge.error.startsWith('invalid_verdict:') && a.receipts[0].facts[0].vote === '' && a.stats.ok === 0 && a.stats.miss === 0, '坏输出：不给猜测票、不计排序；只记录错误类别')
      const usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(!(usage.f_x && (usage.f_x.usedOk || usage.f_x.usedMiss)), '坏输出：facts-usage 不被污染')
    } finally { env.dispose() }
  }

  // 3b. 独立验收反例：上一轮没来得及补判的旧回执，不能被下一轮的新回答拿去打分；写票失败不能谎报 done。
  {
    const now = Date.now()
    const answer = (opt) => {
      const m = opt.messages[0].content[0].text
      const v = []
      if (m.includes('"id":"f_t1"')) v.push({ id: 'f_t1', used: true, why: '旧轮' })
      if (m.includes('"id":"f_t2"')) v.push({ id: 'f_t2', used: true, why: '新轮用了' })
      return JSON.stringify({ verdicts: v })
    }
    const env = await startEnv('turn-bound', [
      { id: 'f_t1', at: now - 3000, layer: 'L2', text: '第一轮的话题是苹果', src: 'mem_note' },
      { id: 'f_t2', at: now - 2000, layer: 'L2', text: '第二轮的话题是香蕉', src: 'mem_note' },
    ], { enableJudge: true, answer })
    try {
      const sid = 'sess-turn-bound'; const exec = { agent: { session: env.session(sid) } }
      env.fire(sid, { type: 'turn/start', data: { turn: 1 } })
      const oldRec = await env.tools.get('mem_recall').execute({ query: '话题 苹果', k: 5 }, exec)
      env.fire(sid, { type: 'turn/end', data: { turn: 1 } })
      env.fire(sid, { type: 'turn/start', data: { turn: 2 } })
      const newRec = await env.tools.get('mem_recall').execute({ query: '话题 香蕉', k: 5 }, exec)
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '第二轮答案是香蕉。' }], source: { provider: 'p', model: 'm' } } } })
      let disk = null
      ok(await waitFor(() => { disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts; return disk.find((r) => r.id === newRec.receiptId)?.judge?.status === 'done' }), '轮次归属：第二轮最终回复只完成第二轮回执的自动补判')
      const oldDisk = disk.find((r) => r.id === oldRec.receiptId), newDisk = disk.find((r) => r.id === newRec.receiptId)
      ok(env.calls.length === 1 && !oldDisk.judge && !oldDisk.facts.some((f) => f.v) && newDisk.facts.every((f) => f.v === 'ok'), '轮次归属：旧轮未判回执不被新回答误判，只调一次评审')
    } finally { env.dispose() }
  }
  {
    let envRef = null
    const env = await startEnv('vote-fail', [{ id: 'f_vf', at: Date.now() - 100, layer: 'L2', text: '写票失败回归事实', src: 'mem_note' }], {
      enableJudge: true,
      answer: () => {
        writeFileSync(join(envRef.dir, 'facts.jsonl'), '', 'utf8') // 模型返回后、落票前事实消失 → 投票写入必须失败
        return JSON.stringify({ verdicts: [{ id: 'f_vf', used: true, why: '模拟落票失败' }] })
      },
    })
    envRef = env
    try {
      const sid = 'sess-vote-fail'; const exec = { agent: { session: env.session(sid) } }
      await env.tools.get('mem_recall').execute({ query: '写票失败回归', k: 5 }, exec)
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '回答写了。' }], source: { provider: 'p', model: 'm' } } } })
      let a = null
      ok(await waitFor(async () => { a = (await getJson(env.base, '/api/wb/recall/receipts')).body; return a.receipts[0].judge?.status === 'error' }), '写票失败：judge 标 error，不谎报 done')
      ok(a.receipts[0].judge.error.startsWith('vote_write_failed:') && a.stats.ok === 0 && a.stats.miss === 0, '写票失败：没有成功票/计数，错误原因可核对')
    } finally { env.dispose() }
  }

  // 3c. 独立复测补丁：私密事实带同一回执重复自报不自增；人工撤票锁中性不被自动覆盖；手动票不被晚到模型自报覆盖。
  {
    const env = await startEnv('private-repeat', [
      { id: 'f_pub_vis', at: Date.now() - 2000, layer: 'L2', text: '公开事实：部署端口 9090', src: 'mem_note' },
      { id: 'f_hidden_secret', at: Date.now() - 1000, layer: 'L2', text: '私密事实：部署端口 9090 秘密', ns: 'private', src: 'mem_note' },
    ], { enableJudge: false })
    try {
      const exec = { agent: { session: env.session('sess-private-repeat') } }
      const rr = await env.tools.get('mem_recall').execute({ query: '部署端口 事实', k: 10, include_private: true }, exec)
      ok(rr.facts.some((f) => f.id === 'f_hidden_secret'), '准备：私密事实进入同一回执')
      const used = env.tools.get('mem_recall_used')
      const r1 = await used.execute({ receipt_id: rr.receiptId, ids: ['f_hidden_secret'], ok: true, note: '私密重复自报测试' }, exec)
      const r2 = await used.execute({ receipt_id: rr.receiptId, ids: ['f_hidden_secret'], ok: true, note: '私密重复自报测试' }, exec)
      const usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(r1.receiptSynced === 0 && r1.receiptSkipped === 1 && r2.receiptSynced === 0 && !(usage.f_hidden_secret?.usedOk), '私密事实带回执重复自报：幂等跳过，不落旧计数器双计')
      const a = (await getJson(env.base, '/api/wb/recall/receipts')).body
      ok(a.stats.ok === 0 && a.stats.miss === 0 && a.receipts[0].facts.every((f) => f.id !== 'f_hidden_secret'), '私密自报：不泄露到工作台票或统计')
    } finally { env.dispose() }
  }
  {
    const env = await startEnv('manual-lock', [{ id: 'f_lock', at: Date.now() - 100, layer: 'L2', text: '人工锁定的中性事实', src: 'mem_note' }], {
      enableJudge: true,
      answer: JSON.stringify({ verdicts: [{ id: 'f_lock', used: true, why: '自动想覆盖' }] }),
    })
    try {
      const sid = 'sess-manual-lock'; const exec = { agent: { session: env.session(sid) } }
      const rr = await env.tools.get('mem_recall').execute({ query: '人工锁定 中性事实', k: 5 }, exec)
      await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rr.receiptId, factId: 'f_lock', vote: 'ok' })
      await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rr.receiptId, factId: 'f_lock', vote: 'none' })
      let disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts[0]
      let usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      ok(disk.facts[0].hd === true && !disk.facts[0].v && !(usage.f_lock?.usedOk || usage.f_lock?.usedMiss), '人工撤票：计数回中性并留下人工决定锁，未恢复成“从未决定”')
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '最终回答。' }], source: { provider: 'p', model: 'm' } } } })
      await sleep(150)
      disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts[0]
      ok(env.calls.length === 0 && !disk.judge && disk.facts[0].hd === true && !disk.facts[0].v, '人工撤票后：自动补判尊重中性锁，不调用模型也不覆盖')
      await postJson(env.base, '/api/wb/recall/feedback', { receiptId: rr.receiptId, factId: 'f_lock', vote: 'miss' })
      const late = await env.tools.get('mem_recall_used').execute({ receipt_id: rr.receiptId, ids: ['f_lock'], ok: true, note: '晚到模型自报' }, exec)
      usage = JSON.parse(readFileSync(join(env.dir, 'facts-usage.json'), 'utf8'))
      const a = (await getJson(env.base, '/api/wb/recall/receipts')).body
      ok(late.receiptSynced === 0 && usage.f_lock.usedOk === 0 && usage.f_lock.usedMiss === 1 && a.receipts[0].facts[0].vote === 'miss' && a.receipts[0].facts[0].voteSource === 'manual', '人工纠正优先：晚到模型 ok 自报不覆盖人工 miss，计数不变')
    } finally { env.dispose() }
  }

  // 3d. facts-usage 落盘失败必须让整份自动票失败（不标 done、不假计数）。
  {
    const env = await startEnv('usage-fail', [
      { id: 'f_u1', at: Date.now() - 200, layer: 'L2', text: '计数落盘失败回归甲', src: 'mem_note' },
      { id: 'f_u2', at: Date.now() - 100, layer: 'L2', text: '计数落盘失败回归乙', src: 'mem_note' },
    ], { enableJudge: true, answer: JSON.stringify({ verdicts: [{ id: 'f_u1', used: true, why: '甲' }, { id: 'f_u2', used: true, why: '乙' }] }) })
    try {
      const sid = 'sess-usage-fail'; const exec = { agent: { session: env.session(sid) } }
      await env.tools.get('mem_recall').execute({ query: '计数落盘失败回归', k: 5 }, exec)
      rmSync(join(env.dir, 'facts-usage.json'), { force: true })
      mkdirSync(join(env.dir, 'facts-usage.json')) // 同名目录占位 → atomicWrite 必失败
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '回答。' }], source: { provider: 'p', model: 'm' } } } })
      let disk = null
      ok(await waitFor(() => { disk = JSON.parse(readFileSync(join(env.dir, 'recall-receipts.json'), 'utf8')).receipts[0]; return disk.judge?.status === 'error' }), 'facts-usage 写失败：judge=error 不谎报 done')
      ok(disk.judge.error.startsWith('vote_write_failed:') && disk.facts.every((f) => !f.v), 'facts-usage 写失败：没有回执票被写成成功')
    } finally { env.dispose() }
  }

  // 3e. 同一轮有多条纯文本助手消息时，自动补判上限仍按整轮合计（不是每条消息各 8 张）。
  {
    const env = await startEnv('per-turn-cap', [{ id: 'f_cap', at: Date.now() - 100, layer: 'L2', text: '配额测试事实：蓝色门牌七号', src: 'mem_note' }], {
      enableJudge: true,
      answer: JSON.stringify({ verdicts: [{ id: 'f_cap', used: false, why: '配额测试' }] }),
    })
    try {
      const sid = 'sess-cap'; const exec = { agent: { session: env.session(sid) } }
      env.fire(sid, { type: 'turn/start', data: { turn: 7 } })
      for (let i = 0; i < 5; i += 1) await env.tools.get('mem_recall').execute({ query: '配额测试 蓝色门牌', k: 1 }, exec)
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '第一批答完。' }], source: { provider: 'p', model: 'm' } } } })
      for (let i = 0; i < 5; i += 1) await env.tools.get('mem_recall').execute({ query: '配额测试 蓝色门牌', k: 1 }, exec)
      env.fire(sid, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '第二批答完。' }], source: { provider: 'p', model: 'm' } } } })
      let a = null
      ok(await waitFor(async () => {
        a = (await getJson(env.base, '/api/wb/recall/receipts?limit=20')).body
        return a.receipts.length === 10 && a.receipts.every((r) => r.judge?.status)
      }), '整轮配额：10 张同轮回执最终都有明确状态（done/skipped）')
      const done = a.receipts.filter((r) => r.judge.status === 'done').length, skipped = a.receipts.filter((r) => r.judge.status === 'skipped' && r.judge.error === 'turn_receipt_limit:8').length
      ok(done === 8 && skipped === 2 && env.calls.length === 8, `整轮配额：两条最终文本合计只补判 8 张、8 次评审，另 2 张 skipped（done=${done}, skipped=${skipped}, calls=${env.calls.length}）`)
    } finally { env.dispose() }
  }

  // 4. 没有开启自动补判：仍能显式自报，但不会偷偷多调模型。
  {
    const env = await startEnv('off', [{ id: 'f_off', at: Date.now() - 100, layer: 'L2', text: '自动评审关闭的普通记忆', src: 'mem_note' }], { enableJudge: false })
    try {
      const sid = 'sess-self-off'; const exec = { agent: { session: { id: sid, header: { cwd: env.dir } } } }
      await env.tools.get('mem_recall').execute({ query: '自动评审关闭', k: 5 }, exec)
      env.fire(sid, { type: 'assistant/message', time: Date.now(), data: { message: { role: 'assistant', content: [{ type: 'text', text: '完成' }], source: { provider: 'p', model: 'm' } } } })
      await sleep(150)
      const a = (await getJson(env.base, '/api/wb/recall/receipts')).body
      ok(env.calls.length === 0 && a.selfJudge.enabled === false && a.receipts[0].judge === null, '关闭时零额外模型调用；界面仍说明由模型在对话中显式自报')
    } finally { env.dispose() }
  }
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
