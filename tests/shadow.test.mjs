/**
 * shadow-run 只观察测试：临时目录 + 假 manifest fixture。
 * 覆盖实施单第四节 1-7：
 *   1. 关闭时不注册监听、不写文件
 *   2. 监听器返回 next() 原迭代器；options 深度冻结下 observe 不抛、不写；chunk 原样透传
 *   3. 非 loop 请求（无 sessionId / 有 purpose / messages 空）被跳过
 *   4. covered 命中 → would_rewrite=true、covered_blocks 计数；命中 0 但有 active 块且消息带 id → mismatch_suspect
 *   5. prefix 公共前缀 / repay 估算；同 session 首条不报 prefix_changed
 *   6. 幂等/异常：observe 内部抛错被吞、请求照常成功；manifest 缺失不崩；写盘失败静默
 *   7. mem_shadow_report render/统计正确（session 过滤）
 */
import { apply } from '../index.js'
import { createShadowObserver, summarizeShadow, isObservedRequest, estTokens, SHADOW_FILE, MANIFEST_FILE, MESSAGES_FILE, MSG_INDEX_FILE } from '../lib/source-shadow.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
const sha = (t) => createHash('sha256').update(String(t), 'utf8').digest('hex')

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmp = mkdtempSync(join(tmpdir(), 'shadow-test-'))
const SID = 'session-shadow-aaaa-1111-2222-3333'
const SID2 = 'session-shadow-bbbb-4444-5555-6666'

// ------------------------------------------------------------------ manifest fixture
const traceDir = join(tmp, 'trace')
mkdirSync(traceDir, { recursive: true })
const manifest = [
  { session_id: SID, block_id: 'b1', tier: 1, active: true, effective_msg_ids: ['m1', 'm2'] },
  { session_id: SID, block_id: 'b2', tier: 1, active: true, effective_msg_ids: ['m3'] },
  { session_id: SID, block_id: 'b3', tier: 2, active: true, effective_msg_ids: ['m1', 'm2', 'm3'] },
  { session_id: SID, block_id: 'b4', tier: 1, active: false, effective_msg_ids: ['m4'] },
  { session_id: SID, block_id: 'b5', tier: 2, active: true, effective_msg_ids: ['m9'] },
  { session_id: SID2, block_id: 'c1', tier: 1, active: true, effective_msg_ids: ['q1'] },
]
writeFileSync(join(traceDir, MANIFEST_FILE), manifest.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')

const deepFreeze = (o) => {
  if (!o || typeof o !== 'object' || Object.isFrozen(o)) return o
  Object.freeze(o)
  for (const v of Object.values(o)) deepFreeze(v)
  return o
}

// ------------------------------------------------------------------ 假 ctx 工厂
let portSeq = 18950
const makeCtx = () => {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(evt, fn) { handlers.set(evt, fn) },
    effect() {},
    tools: { register(def) { tools.set(def.name, def) } },
  }
  return { ctx, tools, handlers }
}

const readShadow = (dir) => {
  const f = join(dir, SHADOW_FILE)
  if (!existsSync(f)) return []
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

// ================================================================== 1. 关闭时不注册、不写
{
  const dir = join(tmp, 'off')
  const { ctx, handlers } = makeCtx()
  apply(ctx, { dir, reflectAuto: false, webPort: portSeq++ })
  ok(!handlers.has('llm/stream'), 'shadow 未开：不注册 llm/stream 监听')
  ok(!existsSync(join(dir, 'trace', SHADOW_FILE)), 'shadow 未开：不写 shadow.jsonl')
  ok(!existsSync(join(dir, SHADOW_FILE)), 'shadow 未开：也不在 dir 根下写 shadow.jsonl')
}

// ================================================================== 2/3/4/5. 打开 + 透传 + 过滤 + 命中 + prefix
const dirOn = join(tmp, 'on')
const shadowDir = join(dirOn, 'trace')
mkdirSync(shadowDir, { recursive: true })
writeFileSync(join(shadowDir, MANIFEST_FILE), manifest.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
const onEnv = makeCtx()
apply(onEnv.ctx, { dir: dirOn, shadow: true, reflectAuto: false, webPort: portSeq++ })
const llmHandler = onEnv.handlers.get('llm/stream')
ok(typeof llmHandler === 'function', 'shadow 打开：注册了 llm/stream 监听')

// 2. 返回 next() 的原迭代器；深度冻结 options 下不抛；chunk 原样透传
{
  const iter = { __iter: true }
  let called = 0
  const next = () => { called++; return iter }
  const options = deepFreeze({
    sessionId: SID,
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', id: 'm1', content: 'hello' },
      { role: 'assistant', id: 'm2', content: [{ type: 'text', text: 'world' }] },
      { role: 'user', id: 'm3', content: 'abc' },
      { role: 'user', id: 'x1', content: 'zz' },
    ],
  })
  let ret = null
  let threw = false
  try { ret = llmHandler(options, next) } catch { threw = true }
  ok(!threw, 'options 深度冻结下 handler 不抛')
  ok(ret === iter, 'handler 返回 next() 的同一个迭代器（不包一层）')
  ok(called === 1, 'next() 被调用一次')

  // chunk 原样透传：同一迭代器直接产出同一对象（用独立 session，避免干扰 SID 的 prefix 序列）
  const chunk = { type: 'text-delta', text: 'hi' }
  const it2 = (function* () { yield chunk })()
  const got = llmHandler(deepFreeze({ sessionId: 'session-shadow-passthrough', messages: [{ role: 'user', id: 'm1', content: 'hello' }] }), () => it2)
  const first = got[Symbol.iterator]().next()
  ok(first.value === chunk && first.done === false, 'chunk 原样透传（同一对象，不改写）')

  const recs = readShadow(shadowDir)
  const r0 = recs[0]
  ok(!!r0, '命中请求写出一行 shadow 记录')
  ok(r0.messages === 5 && r0.est_tokens_total === estTokens(3 + 5 + 5 + 3 + 2) && r0.chars_total === 18, 'est_tokens_total / chars_total 粗估正确（chars=18, est=6）')
  ok(r0.covered_msgs === 3 && r0.covered_chars === 13, 'covered_msgs / covered_chars 正确（3 条 / 13 字）')
  ok(r0.would_rewrite === true, 'covered 命中 → would_rewrite=true')
  ok(r0.covered_blocks.tier1 === 2 && r0.covered_blocks.tier2 === 1, 'covered_blocks 按 tier 计数正确（tier1=2, tier2=1；inactive/未命中不计）')
  ok(r0.first_hit_index === 1 && r0.last_hit_index === 3, 'first_hit_index / last_hit_index 正确')
  ok(r0.leaked_before_oldest_msgs === 0, 'first_hit 之前只有 system → leaked=0')
  ok(r0.unknown_id_msgs === 1, 'unknown_id_msgs 正确（system 无 id）')
  ok(r0.id_space_mismatch_suspect === false, '命中时不报 mismatch')
  ok(r0.prefix_changed === null && r0.prefix_same === null && r0.repay_est_tokens === 0, '同 session 首条请求不报 prefix_changed（null），repay=0')
  ok(r0.manifest_mtime != null, '记录带 manifest_mtime')
  const keys = Object.keys(r0)
  ok(!keys.includes('content') && !keys.includes('text') && !keys.includes('messages_text'), '记录不含正文/原文/工具参数')
  const rawLine = readFileSync(join(shadowDir, SHADOW_FILE), 'utf8')
  ok(!rawLine.includes('hello') && !rawLine.includes('world'), 'shadow.jsonl 里不落 prompt 正文')

  // 5. prefix：第二条请求前缀在第 2 条消息处断开 → prefix_changed=true，repay = est(messages[1]) = est(4)=2
  const r1 = llmHandler(deepFreeze({
    sessionId: SID,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', id: 'n1', content: 'aaaa' },
      { role: 'user', id: 'm1', content: 'hello' },
      { role: 'assistant', id: 'm2', content: [{ type: 'text', text: 'world' }] },
      { role: 'user', id: 'm3', content: 'abc' },
    ],
  }), () => ({ __iter: true }))
  void r1
  const recs2 = readShadow(shadowDir)
  const r2 = recs2[recs2.length - 1]
  ok(r2.prefix_changed === true && r2.prefix_same === false, '前缀断开：prefix_changed=true')
  ok(r2.first_hit_index === 2, '第二条请求 first_hit_index=2')
  ok(r2.repay_est_tokens === estTokens(4), `repay_est_tokens 只估 [k, first_hit) 段（期望 ${estTokens(4)}，实际 ${r2.repay_est_tokens}）`)

  // 第三条请求：前缀完全覆盖上一条（末尾追加）→ prefix_changed=false，repay=0
  llmHandler(deepFreeze({
    sessionId: SID,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', id: 'n1', content: 'aaaa' },
      { role: 'user', id: 'm1', content: 'hello' },
      { role: 'assistant', id: 'm2', content: [{ type: 'text', text: 'world' }] },
      { role: 'user', id: 'm3', content: 'abc' },
      { role: 'user', id: 'x9', content: 'tail' },
    ],
  }), () => ({ __iter: true }))
  const recs3 = readShadow(shadowDir)
  const r3 = recs3[recs3.length - 1]
  ok(r3.prefix_changed === false && r3.prefix_same === true, '前缀未变（只追加）：prefix_changed=false')
  ok(r3.repay_est_tokens === 0, '前缀未变时 repay_est_tokens=0')

  // 4b. 命中 0 但有 active 块且消息带 id → mismatch_suspect=true
  llmHandler(deepFreeze({
    sessionId: SID2,
    messages: [
      { role: 'user', id: 'w1', content: 'aaaa' },
      { role: 'assistant', id: 'w2', content: 'bbbb' },
    ],
  }), () => ({ __iter: true }))
  const recs4 = readShadow(shadowDir)
  const r4 = recs4[recs4.length - 1]
  ok(r4.session_id === SID2 && r4.would_rewrite === false, 'SID2 未命中 → would_rewrite=false')
  ok(r4.id_space_mismatch_suspect === true, '命中 0 + 有 active 块 + 消息带 id → mismatch_suspect=true')
  ok(r4.covered_blocks.tier1 === 0 && r4.covered_blocks.tier2 === 0, '未命中时 covered_blocks 全 0')
  ok(r4.first_hit_index === -1 && r4.last_hit_index === -1, '未命中时 first/last_hit_index=-1')
}

// 3. 非 loop 请求被跳过（不写记录）
{
  const before = readShadow(shadowDir).length
  const iter = { __iter: true }
  // 无 sessionId
  ok(llmHandler(deepFreeze({ messages: [{ role: 'user', content: 'x' }] }), () => iter) === iter, '无 sessionId：仍返回 next() 原迭代器')
  // 有 purpose（标题/辅助调用）
  ok(llmHandler(deepFreeze({ sessionId: SID, purpose: 'title', messages: [{ role: 'user', id: 'm1', content: 'x' }] }), () => iter) === iter, '有 purpose：仍返回 next() 原迭代器')
  // messages 空
  ok(llmHandler(deepFreeze({ sessionId: SID, messages: [] }), () => iter) === iter, 'messages 空：仍返回 next() 原迭代器')
  // 非对象
  ok(llmHandler(null, () => iter) === iter, 'options 非对象：仍返回 next() 原迭代器')
  const after = readShadow(shadowDir).length
  ok(after === before, `非 loop 请求全部跳过（记录数 ${before} → ${after}）`)
  ok(isObservedRequest({ sessionId: SID, purpose: null, messages: [{ role: 'user', content: 'x' }] }) === true, 'isObservedRequest：purpose==null 视为 loop 请求')
  ok(isObservedRequest({ sessionId: '  ', messages: [{ role: 'user', content: 'x' }] }) === false, 'isObservedRequest：空白 sessionId 跳过')
}

// ================================================================== 6. 幂等/异常
{
  // 6a. observe 内部抛错（读取 options 时抛）被 handler 吞掉，请求照常成功
  const iter = { __iter: true }
  const evil = {}
  Object.defineProperty(evil, 'messages', { get() { throw new Error('boom') }, enumerable: true })
  let threw = false
  let ret = null
  try { ret = llmHandler(evil, () => iter) } catch { threw = true }
  ok(!threw && ret === iter, 'observe 内部抛错被吞，next() 照常返回')

  // 6b. manifest 缺失不崩：返回 { skipped: 'manifest_missing' }，不写文件
  const emptyDir = join(tmp, 'no-manifest')
  mkdirSync(emptyDir, { recursive: true })
  const ob = createShadowObserver({ traceDir: emptyDir })
  let res = null
  let e2 = false
  try { res = ob.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'x' }] }) } catch { e2 = true }
  ok(!e2 && res && res.skipped === 'manifest_missing', 'manifest 缺失：返回 { skipped: "manifest_missing" } 不崩')
  ok(!existsSync(join(emptyDir, SHADOW_FILE)), 'manifest 缺失：不写 shadow.jsonl')
  ok(ob.observe({ sessionId: SID, messages: [] }) === null, '过滤不通过：observe 返回 null')

  // 6c. 写盘失败静默：shadow.jsonl 是目录 → appendFileSync 失败但 observe 不抛、仍返回记录
  const badDir = join(tmp, 'bad-write')
  mkdirSync(badDir, { recursive: true })
  writeFileSync(join(badDir, MANIFEST_FILE), manifest.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
  mkdirSync(join(badDir, SHADOW_FILE), { recursive: true })
  const ob2 = createShadowObserver({ traceDir: badDir })
  let res2 = null
  let e3 = false
  try { res2 = ob2.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'hello' }] }) } catch { e3 = true }
  ok(!e3 && res2 && res2.would_rewrite === true, '写盘失败静默：observe 不抛，仍返回记录')

  // 6d. 幂等：同一请求重复 observe 不改变已有记录语义（各写一行、计数一致）
  const d1 = createShadowObserver({ traceDir: shadowDir })
  const opts = { sessionId: 'session-idem-0000', provider: 'p', model: 'm', messages: [{ role: 'user', id: 'zz', content: 'abc' }] }
  const a = d1.observe(opts)
  const b = d1.observe(opts)
  ok(a && b && a.est_tokens_total === b.est_tokens_total && a.covered_msgs === b.covered_msgs && a.would_rewrite === b.would_rewrite, '重复 observe 结果一致（幂等）')

  // 6e. manifest 缓存：按纳秒 mtime/ctime + size + inode 判断是否重读
  const cacheDir = join(tmp, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const mf = join(cacheDir, MANIFEST_FILE)
  writeFileSync(mf, JSON.stringify({ session_id: SID, block_id: 'k1', tier: 1, active: true, effective_msg_ids: ['m1'] }) + '\n', 'utf8')
  const ob3 = createShadowObserver({ traceDir: cacheDir })
  const c1 = ob3.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'hello' }] })
  ok(c1 && c1.would_rewrite === true, 'manifest 缓存：首次读取命中')
  // 改成不含 m1 的块（内容字节数不变 → size 相同，只有 mtime 变 → 仍会重读）
  const sameSizeLine = JSON.stringify({ session_id: SID, block_id: 'k1', tier: 1, active: true, effective_msg_ids: ['zz'] }) + '\n'
  ok(Buffer.byteLength(sameSizeLine) === statSync(mf).size, 'manifest 缓存 fixture：改写后 size 相同（只靠 mtime 判定重读）')
  // Windows 的文件时间戳可能按系统时钟刻度更新：两次写入若落在同一刻度，mtime 不会变。
  // 等超过一个刻度再改写，确保这里验证的是新 mtime，而不是碰运气跨了刻度（Node 22 上已复现）。
  { const t0 = Date.now(); while (Date.now() - t0 < 40) { /* spin */ } }
  writeFileSync(mf, sameSizeLine, 'utf8')
  const c2 = ob3.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'hello' }] })
  ok(c2 && c2.would_rewrite === false, 'manifest 变更（size 相同、mtime 变化）后重读生效')
  // 即使回拨到同一个 mtime 且保持同 size，新写入也会更新 ctime；不能沿用旧缓存
  const fixed = new Date('2026-01-01T00:00:00.000Z')
  const lineZ = JSON.stringify({ session_id: SID, block_id: 'k1', tier: 1, active: true, effective_msg_ids: ['zz'] }) + '\n'
  const lineM = JSON.stringify({ session_id: SID, block_id: 'k1', tier: 1, active: true, effective_msg_ids: ['m1'] }) + '\n'
  writeFileSync(mf, lineZ, 'utf8')
  utimesSync(mf, fixed, fixed)
  const cacheHit1 = ob3.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'hello' }] })
  ok(cacheHit1 && cacheHit1.would_rewrite === false, 'manifest 缓存 fixture：固定 mtime 下首次读 zz')
  // Windows 上 ctime 粒度可能较粗（~15ms）：同一刻度内连续写两次会得到相同 ctime，缓存看起来仍新鲜。
  // 真实改写发生在两次观察之间，这里等待超过一个刻度再写，避免测试偶发。
  { const t0 = Date.now(); while (Date.now() - t0 < 40) { /* spin */ } }
  writeFileSync(mf, lineM, 'utf8')
  utimesSync(mf, fixed, fixed)
  const cacheHit2 = ob3.observe({ sessionId: SID, messages: [{ role: 'user', id: 'm1', content: 'hello' }] })
  ok(cacheHit2 && cacheHit2.would_rewrite === true, 'manifest 缓存：同 mtime+size 的快速覆盖也按新 ctime 重读（取到新内容 m1）')
}

// ================================================================== 8. v2 文本映射（text_sha256）
{
  const dir = join(tmp, 'v2')
  mkdirSync(dir, { recursive: true })
  const S = 'session-v2-0000-1111'
  const S2 = 'session-v2-2222-3333'
  // 块：b1 覆盖 h1；b2 覆盖 h3；b3 覆盖 h5（h5 文本重复，不能靠文本命中）
  writeFileSync(join(dir, MANIFEST_FILE), [
    { session_id: S, block_id: 'b1', tier: 1, active: true, effective_msg_ids: ['h1'] },
    { session_id: S, block_id: 'b2', tier: 1, active: true, effective_msg_ids: ['h3'] },
    { session_id: S, block_id: 'b3', tier: 2, active: true, effective_msg_ids: ['h5'] },
    { session_id: S2, block_id: 'c1', tier: 1, active: true, effective_msg_ids: ['q1'] },
  ].map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
  // 消息索引：h1=user "你好"；h2=assistant "好的"（同文本但 role 不同）；h3=user "只出现一次"
  // h5/h6=user "重复的话"（同文本两条 → ambiguous）；q1 在 S2 = user "别的会话"
  writeFileSync(join(dir, MESSAGES_FILE), [
    { session_id: S, seq: 0, msg_id: 'h1', role: 'user', kind: 'text', text_len: 2, text_sha256: sha('你好') },
    { session_id: S, seq: 1, msg_id: 'h2', role: 'assistant', kind: 'text', text_len: 2, text_sha256: sha('好的') },
    { session_id: S, seq: 2, msg_id: 'h3', role: 'user', kind: 'text', text_len: 5, text_sha256: sha('只出现一次') },
    { session_id: S, seq: 3, msg_id: 'h4', role: 'assistant', kind: 'reasoning', text_len: 0, text_sha256: null },
    { session_id: S, seq: 4, msg_id: 'h5', role: 'user', kind: 'text', text_len: 4, text_sha256: sha('重复的话') },
    { session_id: S, seq: 5, msg_id: 'h6', role: 'user', kind: 'text', text_len: 4, text_sha256: sha('重复的话') },
    { session_id: S2, seq: 0, msg_id: 'q1', role: 'user', kind: 'text', text_len: 4, text_sha256: sha('别的会话') },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8')
  const ob = createShadowObserver({ traceDir: dir })

  // 8a. uuid 不来挡路：请求带 uuid（id_hit_msgs=0），文本映射到 h1 → covered，would_rewrite=true
  const a = ob.observe({
    sessionId: S, provider: 'p', model: 'm',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', id: 'uuid-aaa', content: '你好' },
    ],
  })
  ok(a.covered_msgs === 1 && a.would_rewrite === true, 'v2：uuid 不挡路，文本映射命中 → covered / would_rewrite=true')
  ok(a.id_hit_msgs === 0 && a.mapped_msgs === 1 && a.ambiguous_text_msgs === 0 && a.unmapped_msgs === 1, 'v2：id_hit_msgs=0 但 mapped_msgs=1（system 文本未映射计入 unmapped）')
  ok(a.id_space_mismatch_suspect === false, 'v2：映射命中时不报 mismatch')
  ok(a.first_hit_index === 1 && a.last_hit_index === 1 && a.covered_chars === 2, 'v2：first/last_hit_index 与 covered_chars 按映射后的命中')
  ok(a.covered_blocks.tier1 === 1 && a.covered_blocks.tier2 === 0, 'v2：covered_blocks 按映射后 msg_id 计数')
  ok(a.non_text_msgs === 0, 'v2：纯字符串消息 non_text_msgs=0')

  // 8b. 数组内容：只取 type==='text' 块 '\n' join；其它块计入 non_text_msgs
  // "只出现一次" 拆成两块 join 后与原文本不等 → unmapped；改用单块数组应命中 h3
  const b1 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-b', content: [{ type: 'text', text: '只出现一次' }] }],
  })
  ok(b1.covered_msgs === 1 && b1.mapped_msgs === 1 && b1.first_hit_index === 0, 'v2：数组 text 块映射命中 h3')
  const b2 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-b2', content: [{ type: 'image', url: 'x' }, { type: 'text', text: '只出现一次' }] }],
  })
  ok(b2.non_text_msgs === 1 && b2.mapped_msgs === 1 && b2.covered_msgs === 1, 'v2：混合数组忽略非 text 块并计入 non_text_msgs，text 块仍能映射')
  const b3 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-b3', content: [{ type: 'text', text: '只出现' }, { type: 'text', text: '一次' }] }],
  })
  ok(b3.mapped_msgs === 0 && b3.unmapped_msgs === 1 && b3.covered_msgs === 0, 'v2：多 text 块用 \\n join 后与原文本不等 → unmapped')
  const b4 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-b4', content: [{ type: 'image', url: 'x' }] }],
  })
  ok(b4.non_text_msgs === 1 && b4.unmapped_msgs === 1 && b4.mapped_msgs === 0, 'v2：无 text 块 → non_text_msgs 且 unmapped')

  // 8c. 重复文本 → ambiguous，不算命中
  const c = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-c', content: '重复的话' }],
  })
  ok(c.ambiguous_text_msgs === 1 && c.mapped_msgs === 0 && c.covered_msgs === 0 && c.would_rewrite === false, 'v2：同文本两条 → ambiguous 不算命中')
  ok(c.covered_blocks.tier1 === 0 && c.covered_blocks.tier2 === 0, 'v2：ambiguous 不计 covered_blocks')

  // 8d. 无候选 → unmapped
  const d = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-d', content: '不存在的文本' }],
  })
  ok(d.unmapped_msgs === 1 && d.mapped_msgs === 0 && d.covered_msgs === 0, 'v2：无候选 → unmapped')
  // 空文本 → unmapped
  const d2 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-d2', content: '' }],
  })
  ok(d2.unmapped_msgs === 1 && d2.mapped_msgs === 0, 'v2：空文本 → unmapped')

  // 8e. role 不同不算：assistant 说 "你好"（索引里只有 user 的 h1）→ unmapped
  const e = ob.observe({
    sessionId: S,
    messages: [{ role: 'assistant', id: 'uuid-e', content: '你好' }],
  })
  ok(e.unmapped_msgs === 1 && e.mapped_msgs === 0 && e.covered_msgs === 0, 'v2：role 不同不算命中（assistant 文本不匹配 user 的 h1）')

  // 8f. 不跨 session：S2 请求 user "你好" → unmapped
  const f = ob.observe({
    sessionId: S2,
    messages: [{ role: 'user', id: 'uuid-f', content: '你好' }],
  })
  ok(f.unmapped_msgs === 1 && f.mapped_msgs === 0 && f.covered_msgs === 0, 'v2：同文本但不同 session 不算命中')
  // S2 自己索引里的 "别的会话" → 命中 q1
  const f2 = ob.observe({
    sessionId: S2,
    messages: [{ role: 'user', id: 'uuid-f2', content: '别的会话' }],
  })
  ok(f2.mapped_msgs === 1 && f2.covered_msgs === 1 && f2.would_rewrite === true, 'v2：同 session 文本映射命中 S2 的 q1')

  // 8g. 双路命中：id 命中 + 文本映射都算，但 covered 只计一次
  const g = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'h1', content: '你好' }],
  })
  ok(g.id_hit_msgs === 1 && g.mapped_msgs === 1 && g.covered_msgs === 1, 'v2：id 直击 + 文本映射同一条只计一次 covered')
  ok(g.id_space_mismatch_suspect === false, 'v2：id 命中时不报 mismatch')

  // 8h. mismatch：id 全不命中且文本也映射不上，但有 active 块且消息带 id
  const h = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', id: 'uuid-h', content: '完全没出现过' }],
  })
  ok(h.mapped_msgs === 0 && h.id_hit_msgs === 0 && h.would_rewrite === false && h.id_space_mismatch_suspect === true, 'v2：id 与文本都未命中 → mismatch_suspect=true')
  // 无 id 的消息（withId=0）不报 mismatch
  const h2 = ob.observe({
    sessionId: S,
    messages: [{ role: 'user', content: '完全没出现过' }],
  })
  ok(h2.id_space_mismatch_suspect === false, 'v2：消息无 id → 不报 mismatch')

  // 8i. messages.jsonl 缺失：当空索引，不崩（id 直击仍可用）
  const noMsgDir = join(tmp, 'v2-nomsg')
  mkdirSync(noMsgDir, { recursive: true })
  writeFileSync(join(noMsgDir, MANIFEST_FILE), JSON.stringify({ session_id: S, block_id: 'b1', tier: 1, active: true, effective_msg_ids: ['h1'] }) + '\n', 'utf8')
  const obNo = createShadowObserver({ traceDir: noMsgDir })
  let resNo = null
  let threw = false
  try { resNo = obNo.observe({ sessionId: S, messages: [{ role: 'user', id: 'uuid-x', content: '你好' }] }) } catch { threw = true }
  ok(!threw && resNo && resNo.mapped_msgs === 0 && resNo.unmapped_msgs === 1 && resNo.would_rewrite === false, 'v2：messages.jsonl 缺失当空索引，不崩')
  const resNo2 = obNo.observe({ sessionId: S, messages: [{ role: 'user', id: 'h1', content: '你好' }] })
  ok(resNo2 && resNo2.id_hit_msgs === 1 && resNo2.would_rewrite === true, 'v2：messages.jsonl 缺失时旧 id 直击仍生效')

  // 8j. messages.jsonl 缓存：mtime+size 变化后重读
  writeFileSync(join(noMsgDir, MESSAGES_FILE), JSON.stringify({ session_id: S, seq: 0, msg_id: 'h1', role: 'user', kind: 'text', text_len: 2, text_sha256: sha('你好') }) + '\n', 'utf8')
  const resNo3 = obNo.observe({ sessionId: S, messages: [{ role: 'user', id: 'uuid-y', content: '你好' }] })
  ok(resNo3 && resNo3.mapped_msgs === 1 && resNo3.would_rewrite === true, 'v2：messages.jsonl 新出现后重读生效')
  const resNo4 = obNo.observe({ sessionId: S, messages: [{ role: 'user', id: 'uuid-y', content: '你好' }] })
  ok(resNo4 && resNo4.mapped_msgs === 1 && resNo4.would_rewrite === true, 'v2：messages.jsonl 缓存命中结果一致')

  // 8k. summarizeShadow 映射计数
  const sum = summarizeShadow([
    { session_id: 'a', would_rewrite: true, est_tokens_total: 10, repay_est_tokens: 0, covered_msgs: 1, mapped_msgs: 2, ambiguous_text_msgs: 1, unmapped_msgs: 1, id_space_mismatch_suspect: false, at: 1 },
    { session_id: 'a', would_rewrite: false, est_tokens_total: 5, repay_est_tokens: 0, covered_msgs: 0, mapped_msgs: 1, ambiguous_text_msgs: 0, unmapped_msgs: 3, id_space_mismatch_suspect: false, at: 2 },
  ])
  ok(sum.mapped_msgs === 3 && sum.ambiguous_text_msgs === 1 && sum.unmapped_msgs === 4, 'summarizeShadow：mapped / ambiguous / unmapped 合计')
  ok(Math.abs(sum.mapping_rate - 3 / 8) < 1e-9, 'summarizeShadow：mapping_rate = mapped / (mapped+ambiguous+unmapped)')
  ok(sum.by_session.a.mapped_msgs_total === 3 && sum.by_session.a.unmapped_msgs_total === 4, 'summarizeShadow：by_session 映射计数')
  ok(summarizeShadow([]).mapping_rate === 0 && summarizeShadow([]).mapped_msgs === 0, 'summarizeShadow：空记录映射计数为 0')
}

// ================================================================== 7. mem_shadow_report
{
  const reportTool = onEnv.tools.get('mem_shadow_report')
  ok(!!reportTool, 'mem_shadow_report 工具已注册')
  const all = await reportTool.execute({})
  ok(all.ok === true && all.exists === true, 'mem_shadow_report 读取 shadow.jsonl')
  const s = all.summary
  ok(s.requests >= 6, `汇总请求数正确（${s.requests}）`)
  ok(s.would_rewrite_requests >= 3, `would_rewrite 请求数正确（${s.would_rewrite_requests}）`)
  ok(Math.abs(s.coverage_rate - s.would_rewrite_requests / s.requests) < 1e-9, 'coverage_rate = would_rewrite / requests')
  ok(s.est_tokens_total > 0 && s.repay_est_tokens_total > 0, 'est / repay 合计可算')
  ok(Array.isArray(s.id_space_mismatch_sessions) && s.id_space_mismatch_sessions.includes(SID2), 'id_space_mismatch_sessions 含 SID2')
  ok(s.by_session[SID] && s.by_session[SID].requests >= 3 && s.by_session[SID].would_rewrite_requests >= 3, 'by_session 统计 SID 正确')
  ok(s.by_session[SID2] && s.by_session[SID2].id_space_mismatch_suspect === true, 'by_session 标出 SID2 id 对不上')

  const only2 = await reportTool.execute({ session: SID2 })
  ok(only2.summary.requests === 1 && Object.keys(only2.summary.by_session).length === 1 && only2.summary.by_session[SID2], 'session 过滤只统计该 session')
  ok(only2.summary.id_space_mismatch_sessions.includes(SID2) && !only2.summary.id_space_mismatch_sessions.includes(SID), '过滤后 mismatch 只含被过滤 session')

  const rendered = reportTool.output.render({}, all)
  const text = Array.isArray(rendered) ? rendered.map((x) => x.text).join('\n') : (rendered.text || '')
  ok(text.includes('shadow 记录') && text.includes('would_rewrite') && text.includes(SID2), 'mem_shadow_report render 文本正确')
  ok(text.includes('文本映射') && text.includes('映射率'), 'mem_shadow_report render 带映射率一行')
  const rfilter = reportTool.output.render({ session: SID2 }, only2)
  const text2 = Array.isArray(rfilter) ? rfilter.map((x) => x.text).join('\n') : (rfilter.text || '')
  ok(text2.includes('请求 1 条'), 'render 带 session 过滤后的请求数')

  // summarizeShadow 纯函数
  const sum = summarizeShadow([
    { session_id: 'a', would_rewrite: true, est_tokens_total: 10, repay_est_tokens: 4, covered_msgs: 2, id_space_mismatch_suspect: false, at: 1 },
    { session_id: 'a', would_rewrite: false, est_tokens_total: 6, repay_est_tokens: 0, covered_msgs: 0, id_space_mismatch_suspect: true, at: 2 },
  ])
  ok(sum.requests === 2 && sum.would_rewrite_requests === 1 && sum.coverage_rate === 0.5, 'summarizeShadow：请求数 / 命中数 / 覆盖率')
  ok(sum.est_tokens_total === 16 && sum.repay_est_tokens_total === 4, 'summarizeShadow：est / repay 合计')
  ok(sum.id_space_mismatch_sessions.join(',') === 'a' && sum.by_session.a.requests === 2, 'summarizeShadow：mismatch 会话与 by_session')
  ok(summarizeShadow([]).requests === 0 && summarizeShadow([]).coverage_rate === 0, 'summarizeShadow：空记录不崩')
}

// ================================================================== 9. M4 紧凑索引 msg-index.json 优先，请求路径不解析大 messages.jsonl
{
  const dir = join(tmp, 'v2-index')
  mkdirSync(dir, { recursive: true })
  const S = 'session-idx-0000-1111'
  writeFileSync(join(dir, MANIFEST_FILE), [
    { session_id: S, block_id: 'b1', tier: 1, active: true, effective_msg_ids: ['h1'] },
    { session_id: S, block_id: 'b2', tier: 2, active: true, effective_msg_ids: ['h3'] },
  ].map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8')
  // 紧凑索引：h1=user "你好"，h3=user "只出现一次"
  writeFileSync(join(dir, MSG_INDEX_FILE), JSON.stringify({
    v: 1,
    sessions: { [S]: { user: { [sha('你好')]: 'h1', [sha('只出现一次')]: 'h3' }, assistant: {} } },
  }) + '\n', 'utf8')

  // 造一个「大」messages.jsonl（约 25MB / 20 万行），内容故意与紧凑索引不同（映射到别的 id），
  // 用来证明：有紧凑索引时请求路径根本不读 messages.jsonl（读的是索引，且耗时远小于解析大文件）。
  const bigLines = []
  const filler = { session_id: S, seq: 0, msg_id: 'zzz', role: 'user', kind: 'text', text_len: 1, text_sha256: sha('不存在') }
  const fillerLine = JSON.stringify(filler)
  const bigCount = 200000
  for (let i = 0; i < bigCount; i++) bigLines.push(fillerLine)
  bigLines.push(JSON.stringify({ session_id: S, seq: 1, msg_id: 'WRONG_ID', role: 'user', kind: 'text', text_len: 2, text_sha256: sha('你好') }))
  writeFileSync(join(dir, MESSAGES_FILE), bigLines.join('\n') + '\n', 'utf8')
  const bigSize = statSync(join(dir, MESSAGES_FILE)).size

  const ob = createShadowObserver({ traceDir: dir })
  const t0 = Date.now()
  const a = ob.observe({ sessionId: S, provider: 'p', model: 'm', messages: [{ role: 'user', id: 'uuid-1', content: '你好' }] })
  const firstMs = Date.now() - t0
  ok(a && a.mapped_msgs === 1 && a.covered_msgs === 1 && a.would_rewrite === true, 'M4：有 msg-index.json 时文本映射命中（来自索引的 h1，不是大文件的 WRONG_ID）')
  ok(!a.id_space_mismatch_suspect, 'M4：紧凑索引命中时不报 mismatch')
  ok(firstMs < 500, `M4：首次请求耗时 ${firstMs}ms（大 messages.jsonl ${(bigSize / 1e6).toFixed(1)}MB 未被解析）`)
  // 第二次请求走缓存（索引 mtime+size 不变）
  const t1 = Date.now()
  const b = ob.observe({ sessionId: S, provider: 'p', model: 'm', messages: [{ role: 'user', id: 'uuid-2', content: '只出现一次' }] })
  const secondMs = Date.now() - t1
  ok(b && b.mapped_msgs === 1 && b.covered_msgs === 1, 'M4：紧凑索引第二条映射命中 h3')
  ok(secondMs < 100, `M4：第二次请求走缓存 ${secondMs}ms`)

  // 损坏的 msg-index.json → 回退 messages.jsonl（老 trace 兼容路径）
  writeFileSync(join(dir, MSG_INDEX_FILE), '{broken json', 'utf8')
  const ob2 = createShadowObserver({ traceDir: dir })
  const c = ob2.observe({ sessionId: S, messages: [{ role: 'user', id: 'uuid-3', content: '你好' }] })
  ok(c && c.mapped_msgs === 1 && c.covered_msgs === 0 && c.would_rewrite === false, 'M4：msg-index.json 损坏时回退 messages.jsonl（映射到 WRONG_ID，未命中）')

  // 删掉 msg-index.json → 仍回退 messages.jsonl
  rmSync(join(dir, MSG_INDEX_FILE), { force: true })
  const ob3 = createShadowObserver({ traceDir: dir })
  const d = ob3.observe({ sessionId: S, messages: [{ role: 'user', id: 'uuid-4', content: '你好' }] })
  ok(d && d.mapped_msgs === 1 && d.covered_msgs === 0, 'M4：无 msg-index.json 时回退 messages.jsonl（老 trace 兼容）')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
