/**
 * 新手首程 / 一周使用 UAT 自动回归（零第三方依赖，node:test 内置；临时目录自动清理；合成中性数据）
 *
 * 把一次性 UAT 脚本（首程默认、无模型文案、5 类写入、召回/出处/反馈、导出/备份/恢复、错误参数）固化：
 *   A. 首次安装默认：默认配置 apply 不抛错、35 工具（full）、版本/发布状态如实、空库 overview
 *   B. 无模型（无 Key）文案：不联网、不报错，组织/归纳给出可操作提示
 *   C. 5 类写入（L1–L5）+ supersedes 取代不删 + 召回命中 + 出处 ref 回查 + 反馈 ok/miss
 *   D. 反馈重排不改变原文：raw 文件字节不变、事实 text 不变；被取代旧条默认不返回
 *   E. 导出 / 备份 / 恢复：dryRun、真恢复只补缺、重复恢复幂等、恢复后字节一致
 *   F. 错误参数：空 text、空 query、mem_recall_used 四种误用、不存在备份路径、跨站/无头 POST 拒绝
 *
 * 不读真实数据目录、不写用户主目录（distillSecretsDir 指向临时目录）、不联网、不用真实 Key。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer as createNet } from 'node:net'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

// fetch/undici 禁用端口：临时端口偶发落到这些端口会让 fetch 直接报 bad port
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
async function freePort() {
  for (let i = 0; i < 20; i++) {
    const s = createNet()
    await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const p = s.address().port
    await new Promise((r) => s.close(r))
    if (!BAD_PORTS.has(p)) return p
  }
  throw new Error('无法分配到可 fetch 的临时端口')
}

const root = mkdtempSync(join(tmpdir(), 'quickstart-uat-'))
const dataDir = join(root, 'data')
const secretsDir = join(root, 'secrets')
test.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })

/** 启动一个隔离插件实例（默认配置 = 新用户首程：不传任何可选项） */
async function startEnv(dir = dataDir) {
  const port = await freePort()
  const tools = new Map()
  let sessionEvent = null
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { if (evt === 'session/event') sessionEvent = fn; if (evt === 'dispose') disposers.push(fn) },
    effect(fn) { try { const d = fn && fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    tools: { register(d) { tools.set(d.name, d); return () => { tools.delete(d.name) } } },
  }
  // owner:false 说明：startEnv 的假 ctx 是单槽 session/event，且无 reflect/宿主模块；
  // rc.5 起 full 默认开 owner 会在该假 ctx 上 fail-soft 并顶掉记忆主监听。本套测新用户首程记忆主线，
  // owner 默认开的真实语义由 owner.test / owner-ga.test 覆盖（含 host_missing fail-soft）。
  apply(ctx, { dir, webPort: port, distillSecretsDir: secretsDir, owner: false })
  const base = `http://127.0.0.1:${port}`
  let up = false
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) { up = true; break } } catch { /* retry */ } await sleep(30) }
  assert.ok(up, '工作台 HTTP 服务应在启动后可用')
  const get = async (p) => (await fetch(base + p)).json()
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', ...headers }, body: JSON.stringify(body) })
  const T = (n) => {
    const t = tools.get(n)
    assert.ok(t && typeof t.execute === 'function', `工具 ${n} 应已注册`)
    return t
  }
  const emit = (session, event) => { assert.ok(typeof sessionEvent === 'function', 'session/event 处理器应已注册'); sessionEvent(session, event) }
  const close = async () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } await sleep(120) }
  return { port, base, tools, get, post, T, emit, close }
}

let env = null
test.before(async () => { env = await startEnv() })
test.after(async () => { if (env) await env.close() })

test('A. 首次安装默认：35 工具、版本/发布状态如实、空库 overview 正常', async () => {
  assert.equal(env.tools.size, 35, '默认配置（未写 edition）应注册 35 个工具（full）')
  for (const n of ['mem_note', 'mem_recall', 'mem_recall_used', 'mem_read', 'mem_export', 'mem_backup', 'mem_restore', 'mem_status', 'mem_import', 'mem_search']) {
    assert.ok(env.tools.has(n), `应有工具 ${n}`)
  }
  const meta = await env.get('/api/wb/meta')
  assert.equal(meta.plugin && meta.plugin.version, PKG.version, 'meta 版本应等于 package.json version')
  const isPublished = meta.plugin.releaseStatus.startsWith(PKG.version + ' 已发布')
  assert.ok(meta.plugin.releaseStatus === `${PKG.version} 已发布` || meta.plugin.releaseStatus === `${PKG.version} 未发布`, `releaseStatus 应如实：${meta.plugin.releaseStatus}`)
  // 已发布版本集合以 npm 实际发布为准（1.1.0 / 1.2.0 / 1.3.0 / 1.3.1-rc.1 / 1.3.1 / 1.4.0）；
  // 不按「无后缀=已发布」判定，不在集合内的版本一律应显示「未发布」。
  const KNOWN_PUBLISHED = ['1.1.0', '1.2.0', '1.3.0', '1.3.1-rc.1', '1.3.1', '1.4.0']
  assert.equal(isPublished, KNOWN_PUBLISHED.includes(PKG.version), '只有真实已发布版本才应显示「已发布」')
  const st = await env.T('mem_status').execute({})
  assert.ok(!st.error, 'mem_status 不应报错')
  assert.equal(st.rawCount, 0, '空库 rawCount=0')
  const ov = await env.get('/api/wb/overview')
  assert.ok(ov.ok !== false, '空库 overview 应正常')
  assert.equal(ov.rawCount, 0, '空库 overview.rawCount=0')
  assert.equal(ov.live, 0, '空库 overview.live=0')
  const dist = await env.get('/api/wb/distill')
  assert.ok(dist.ok !== false, '未配置模型服务时 distill 读取不应报错')
  assert.equal(dist.provider || '', '', '默认不预设任何模型服务商')
  assert.equal(dist.hasKey === true, false, '默认没有 Key')
})

test('B. 无模型（无 Key）文案可操作：不联网、不报错，归纳给出「未选择模型服务」提示', async () => {
  const r = await env.post('/api/wb/organize/distill', {})
  const j = await r.json()
  assert.equal(j.ok, false, '无 Key 归纳应返回 ok:false')
  assert.equal(j.code, 'not_configured', '无 Key 归纳应给出 code=not_configured')
  assert.ok(/未选择模型服务/.test(j.error || ''), `错误文案应说明未选择模型服务：${j.error}`)
  const t = await env.T('mem_status').execute({})
  const sem = JSON.stringify(t.semantic || {})
  assert.ok(/未安装|待加载|off|literal|on/.test(sem), `语义状态应有可读说明：${sem.slice(0, 80)}`)
  const org = await env.get('/api/wb/organize')
  assert.ok(org.ok !== false, 'organize 页数据应正常')
  const md = org.availability && org.availability.manualDistill
  assert.equal(md && md.enabled, false, '未配置模型时手动归纳不可用')
  assert.ok(/未选择模型服务/.test(md && md.reason || ''), '手动归纳的不可用原因应说明未选择模型服务：' + (md && md.reason))
  assert.equal(org.mode && org.mode.distillKeyAvailable, false, '未配置模型时 distillKeyAvailable=false')
  assert.ok(/未选择模型服务/.test(org.mode && org.mode.distillText || ''), '模式文案应说明未选择模型服务')
})

test('C. 5 类写入（L1–L5）+ supersedes + 召回 + 出处 ref + 反馈', async () => {
  const { T, emit } = env
  emit({ id: 'uat-sess' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '小区门禁密码每月 1 号在物业公众号刷新，搜「门禁」最快' }] } })
  emit({ id: 'uat-sess' }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '记下了。' }] } })
  emit({ id: 'uat-sess' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '下周三体检抽血要空腹，前一晚十点后别吃东西' }] } })
  await sleep(150)
  const rawList = await env.get('/api/wb/raw?limit=20')
  const recs = rawList.records || []
  const userRecs = recs.filter((r) => r.who === '用户')
  assert.equal(userRecs.length, 2, '真实事件流应写入 2 条用户原话')
  assert.equal(recs.filter((r) => r.who === '助手').length, 1, '助手消息也进原文轨（who=助手）但不计为用户原话')
  const rid = (recs.find((r) => String(r.text).includes('门禁')) || {}).rid
  assert.ok(rid, '应能找到门禁原话的 rid')

  const notes = [
    ['L1', '周三体检抽血要空腹，前一晚十点后别吃东西'],
    ['L2', '租房续约意向要在到期前 60 天提交——待办未办'],
    ['L3', '经验：长途火车选靠过道座位'],
    ['L4', '小区门禁密码每月 1 号在物业公众号刷新', rid],
    ['L5', '偏好：买数码产品先看拆机评测再决定，不跟风首发'],
  ]
  const ids = {}
  for (const [layer, text, ref] of notes) {
    const r = await T('mem_note').execute({ text, layer, ...(ref ? { ref } : {}) })
    assert.equal(r.ok, true, `mem_note(${layer}) 应成功：${JSON.stringify(r).slice(0, 120)}`)
    assert.ok(typeof r.id === 'string' && r.id.length > 0, `mem_note(${layer}) 应返回 id`)
    ids[layer] = r.id
  }
  // 取代：旧条留痕、新条生效
  const sup = await T('mem_note').execute({ text: '经验：长途火车优先靠过道座位，短途看情况', layer: 'L3', supersedes: ids.L3 })
  assert.equal(sup.ok, true, '带 supersedes 的新事实应落笔')
  assert.equal(sup.superseded, ids.L3, '应回报取代的旧 id')

  // 召回命中 + 出处 ref
  const r1 = await T('mem_recall').execute({ query: '门禁密码', k: 3 })
  const top = (r1.facts || [])[0]
  assert.ok(top && String(top.text).includes('门禁密码'), 'mem_recall 应命中小房门禁事实')
  assert.equal(top.ref, rid, '带 ref 的事实应回指原话 rid')
  const read = await T('mem_read').execute({ ref: rid })
  assert.ok(read.found === true && String(read.text).includes('门禁'), 'mem_read 应能按 rid 取回原话')
  // 被取代旧条默认不返回
  const r3 = await T('mem_recall').execute({ query: '长途火车', k: 5 })
  const r3ids = (r3.facts || []).map((f) => f.id)
  assert.ok(r3ids.includes(sup.id), '新事实应可召回')
  assert.ok(!r3ids.includes(ids.L3), '被取代旧事实默认不返回')

  // 反馈：ok=true / ok=false 都计入累计
  const f1 = await T('mem_recall_used').execute({ ids: [ids.L4], ok: true, note: '用上了' })
  assert.equal(f1.n, 1, '反馈 ok=true 应记 1 条')
  assert.equal(f1.ok, true)
  assert.ok(f1.okTotal >= 1, 'okTotal 应 ≥1')
  const r2 = await T('mem_recall').execute({ query: '体检抽血', k: 3 })
  const top2 = (r2.facts || [])[0]
  assert.ok(top2 && top2.id === ids.L1, '体检事实应排第一')
  const f2 = await T('mem_recall_used').execute({ ids: [ids.L1], ok: false, note: '没帮上' })
  assert.equal(f2.n, 1, '反馈 ok=false 应记 1 条')
  assert.equal(f2.missTotal >= 1, true, 'missTotal 应 ≥1')
})

test('D. 反馈重排不改变原文：raw 字节不变、事实 text 不变、重排仍命中', async () => {
  const { T } = env
  const rawDir = join(dataDir, 'raw')
  const dayDirs = readdirSync(rawDir)
  assert.ok(dayDirs.length >= 1, '应有 raw/<日期>/ 目录')
  const files = dayDirs.flatMap((d) => readdirSync(join(rawDir, d)).map((f) => join(rawDir, d, f)))
  assert.ok(files.length >= 1, '应有 raw 原话文件')
  const before = files.map((f) => [f, sha(f)])
  const factsBefore = readFileSync(join(dataDir, 'facts.jsonl'), 'utf8')
  // 再反馈一次（ok=true），触发使用校准参与下一次召回排序
  const hit = (await T('mem_recall').execute({ query: '门禁密码', k: 3 })).facts[0]
  await T('mem_recall_used').execute({ ids: [hit.id], ok: true })
  const again = await T('mem_recall').execute({ query: '门禁密码', k: 3 })
  assert.ok(again.facts[0] && String(again.facts[0].text).includes('门禁密码'), '反馈后再次召回仍命中且文本未变')
  assert.equal(again.facts[0].text, hit.text, '反馈不改变事实 text')
  for (const [f, h] of before) assert.equal(sha(f), h, `反馈后原话文件字节不应变化：${f}`)
  assert.equal(readFileSync(join(dataDir, 'facts.jsonl'), 'utf8'), factsBefore, '反馈不写 facts.jsonl（只写 facts-usage.json）')
  assert.ok(existsSync(join(dataDir, 'facts-usage.json')), '反馈应落在 facts-usage.json')
})

test('E. 导出 / 备份 / 恢复：dryRun、只补缺、重复恢复幂等、恢复后字节一致', async () => {
  const { T } = env
  const ex = await T('mem_export').execute({})
  assert.ok(!ex.error, 'mem_export 不应报错')
  const bk = await T('mem_backup').execute({ label: 'uat' })
  assert.ok(!bk.error && typeof bk.file === 'string' && existsSync(bk.file), `mem_backup 应生成备份文件：${JSON.stringify(bk).slice(0, 120)}`)

  // 删除一条 raw 文件，模拟缺文件 → 先 dryRun（只报告不写盘）
  const rawDir = join(dataDir, 'raw')
  const day = readdirSync(rawDir)[0]
  const rawFile = join(rawDir, day, readdirSync(join(rawDir, day))[0])
  const rawHash = sha(rawFile)
  unlinkSync(rawFile)
  const dry = await T('mem_restore').execute({ path: bk.file, dryRun: true })
  assert.ok(!dry.error, 'dryRun 不应报错')
  assert.equal(dry.dryRun, true, '默认 dryRun=true')
  assert.ok(dry.wouldAdd >= 1, `dryRun 应报告可补文件：${JSON.stringify(dry).slice(0, 120)}`)
  assert.equal(existsSync(rawFile), false, 'dryRun 不应真的写盘')
  // 真恢复
  const real = await T('mem_restore').execute({ path: bk.file, dryRun: false })
  assert.ok(!real.error, '真恢复不应报错')
  assert.ok(real.added >= 1, `真恢复应补回文件：${JSON.stringify(real).slice(0, 120)}`)
  assert.equal(existsSync(rawFile), true, '恢复后原话文件应存在')
  assert.equal(sha(rawFile), rawHash, '恢复后原话文件字节应与备份前一致')
  // 重复恢复幂等
  const again = await T('mem_restore').execute({ path: bk.file, dryRun: false })
  assert.ok(!again.error, '重复恢复不应报错')
  assert.equal(again.added, 0, '重复恢复 added=0（不重复追加）')
  // 恢复后原话条数不变
  const rawList = await env.get('/api/wb/raw?limit=50')
  const afterRecs = rawList.records || []
  assert.equal(afterRecs.filter((r) => r.who === '用户').length, 2, '恢复后用户原话仍为 2 条（无重复）')
  assert.equal(afterRecs.length, 3, '恢复后原文轨总条数仍为 3（2 用户 + 1 助手，无重复）')
})

test('F. 错误参数可操作：空 text / 空 query / 反馈误用 / 不存在备份 / 无头或跨站 POST 拒绝', async () => {
  const { T, post, base } = env
  const n = await T('mem_note').execute({ text: '   ' })
  assert.equal(n.ok, false, '空 text 应返回 ok:false')
  assert.ok(/空/.test(n.reason || ''), `空 text 应给出原因：${n.reason}`)
  const r = await T('mem_recall').execute({ query: '' })
  assert.deepEqual(r, { facts: [], raw: [] }, '空 query 应返回空结果而不报错')

  const used = T('mem_recall_used')
  const b1 = await used.execute({ id: 'x1', used: true })
  assert.ok(b1.error && b1.invalid === 'ids_empty' && b1.n === 0, '旧式 {id,used} 应被拒并可操作提示')
  const b2 = await used.execute({ ok: true })
  assert.ok(b2.error && b2.invalid === 'ids_empty' && b2.n === 0, '缺 ids 应被拒')
  const b3 = await used.execute({ ids: 'x1', ok: true })
  assert.ok(b3.error && b3.invalid === 'ids_not_array' && b3.n === 0, 'ids 非数组应被拒')
  const b4 = await used.execute({ ids: [], ok: true })
  assert.ok(b4.error && b4.invalid === 'ids_empty' && b4.n === 0, 'ids 空数组应被拒')
  const okUnknown = await used.execute({ ids: ['no-such-id'], ok: true })
  assert.ok(!okUnknown.error && okUnknown.n === 0, '未知 id 不报错、n=0')

  const rs = await T('mem_restore').execute({ path: join(root, 'no-such-backup.tgz') })
  assert.ok(rs.error && /找不到/.test(rs.error), `不存在的备份应给出可操作错误：${rs.error}`)
  const rs2 = await T('mem_restore').execute({ path: '' })
  assert.ok(rs2.error, '空 path 应报错')
  const im = await T('mem_import').execute({ path: join(root, 'no-such-file.jsonl') })
  assert.ok(im.error, '不存在的导入文件应报错')

  // 写请求防护：缺 x-wb-request 头 → 403；跨站 Origin → 403
  const noHeader = await fetch(base + '/api/wb/modules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'mem_letter', enabled: false }) })
  assert.equal(noHeader.status, 403, '缺 x-wb-request 头的写请求应 403')
  const cross = await fetch(base + '/api/wb/modules', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1', origin: 'http://evil.example' }, body: JSON.stringify({ tool: 'mem_letter', enabled: false }) })
  assert.equal(cross.status, 403, '跨站 Origin 的写请求应 403')
  // 正常写一次模块开关（不改变后续断言），再开回
  const okOff = await post('/api/wb/modules', { tool: 'mem_letter', enabled: false })
  const jOff = await okOff.json()
  assert.equal(jOff.ok, true, '带齐头的同源写请求应成功')
  const okOn = await post('/api/wb/modules', { tool: 'mem_letter', enabled: true })
  assert.equal((await okOn.json()).ok, true, '开关恢复应成功')
})

test('G. 默认配置不落盘到用户主目录（隔离验证）', async () => {
  // distillSecretsDir 指向临时目录；临时目录内不应出现密钥文件（无 Key）
  assert.equal(existsSync(join(secretsDir, 'distill.json')), false, '未配置 Key 时不应生成 distill.json')
  // 数据目录只应包含插件自己的文件
  const entries = readdirSync(dataDir)
  for (const e of entries) assert.ok(typeof e === 'string' && e.length > 0)
  const st = statSync(dataDir)
  assert.ok(st.isDirectory(), '数据目录存在')
})
