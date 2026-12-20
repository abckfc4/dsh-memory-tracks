/**
 * 原文索引测试（M4）：全部用 mkdtemp 临时目录 + 合成小语料；不联网、不下载模型、不碰真实 ~/.dsh/memory-tracks。
 *
 * 覆盖：
 *   1. 索引可重建、幂等：删除 index/ 后重建结果一致（条数/行数/查询结果），raw/facts 字节哈希不变
 *   2. 坏索引（半截/随机字节/字段缺失）→ 不崩，自动从 raw 重建，mem_status.index 给出原因
 *   3. 版本不匹配（v=999）→ 丢弃重建，原因含「版本不匹配」
 *   4. 索引目录只读/不可写（被同名文件占位）→ 只读工具仍可用，cache=unwritable，检索走内存索引/原始扫描
 *   5. 索引可删：删除 index/ 后查询与未删前一致（索引不是唯一真相）
 *   6. 索引与直接扫描等价：隔离记录默认不返回、归档 gz 可查、uid/rid 都能取回
 */
import { apply } from '../index.js'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, statSync, unlinkSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)
const { createRawIndex, RAW_INDEX_VERSION } = await import('../lib/raw-index.mjs')

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'index-test-'))
let portSeq = 26100
const nextPort = () => portSeq++

const makeEnv = (dir, opts = {}) => {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(e, f) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f) },
    effect() {},
    tools: { register(d) { tools.set(d.name, d) } },
  }
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: nextPort(), ...opts })
  const dispose = () => { for (const f of handlers.get('dispose') || []) { try { f() } catch { /* ignore */ } } }
  return { tools, dispose, T: (n) => tools.get(n) }
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const listAll = (root) => {
  const out = []
  const walk = (d, rel = '') => {
    let es = []
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(p, r)
      else { try { out.push({ rel: r, sha: sha(readFileSync(p)), size: statSync(p).size }) } catch { /* ignore */ } }
    }
  }
  walk(root)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}
const hashMap = (root) => Object.fromEntries(listAll(root).map((x) => [x.rel, x.sha]))

/** 造一份小语料：2 天 raw + 1 个归档 gz + facts。 */
const seedCorpus = (dir) => {
  const raw = join(dir, 'raw')
  mkdirSync(join(raw, '2026-12-18'), { recursive: true })
  mkdirSync(join(raw, '2026-12-19'), { recursive: true })
  mkdirSync(join(dir, 'archive'), { recursive: true })
  const lines1 = [
    JSON.stringify({ rid: 'a#1', uid: 'u-a1', at: Date.parse('2026-12-18T10:00:00+08:00'), sid: 'a', who: '用户', text: '周五去爬山，山顶风很大' }),
    JSON.stringify({ rid: 'a#2', uid: 'u-a2', at: Date.parse('2026-12-18T10:01:00+08:00'), sid: 'a', who: '助手', text: '记得带外套，山顶冷' }),
    JSON.stringify({ rid: 'a#3', uid: 'u-a3', at: Date.parse('2026-12-18T10:02:00+08:00'), sid: 'a', who: '用户', text: '隔离的悄悄话不该被搜到', ns: 'isolated' }),
  ]
  const lines2 = [
    JSON.stringify({ rid: 'b#1', uid: 'u-b1', at: Date.parse('2026-12-19T09:00:00+08:00'), sid: 'b', who: '用户', text: '周六在图书馆看了一下午的书' }),
    JSON.stringify({ rid: 'b#2', uid: 'u-b2', at: Date.parse('2026-12-19T09:01:00+08:00'), sid: 'b', who: '助手', text: '图书馆很安静' }),
  ]
  writeFileSync(join(raw, '2026-12-18', 'a.jsonl'), lines1.join('\n') + '\n', 'utf8')
  writeFileSync(join(raw, '2026-12-19', 'b.jsonl'), lines2.join('\n') + '\n', 'utf8')
  // 归档：一条更早的话，gz
  const arch = [
    JSON.stringify({ rid: 'z#1', uid: 'u-z1', at: Date.parse('2026-11-02T08:00:00+08:00'), sid: 'z', who: '用户', text: '十一月在河边跑了五公里' }),
  ].join('\n') + '\n'
  writeFileSync(join(dir, 'archive', '2026-11.jsonl.gz'), gzipSync(Buffer.from(arch, 'utf8')))
  const facts = [
    { id: 'f1', at: Date.parse('2026-12-18T11:00:00+08:00'), layer: 'L2', ns: 'default', text: '周五去爬山，山顶风很大' },
    { id: 'f2', at: Date.parse('2026-12-19T10:00:00+08:00'), layer: 'L2', ns: 'default', text: '周六在图书馆看书' },
  ]
  writeFileSync(join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8')
  return { rawLines: lines1.length + lines2.length + 1 }
}

try {
  // ============================================================
  // A. 单元层：lib/raw-index.mjs 直接测（快、确定）
  // ============================================================
  {
    const dir = join(tmpRoot, 'unit')
    mkdirSync(dir, { recursive: true })
    const { rawLines } = seedCorpus(dir)
    const beforeRaw = hashMap(join(dir, 'raw'))
    const beforeFacts = sha(readFileSync(join(dir, 'facts.jsonl')))

    // 直接用 node:zlib 的 gunzip
    const { gunzipSync } = await import('node:zlib')
    const readGz = (gz) => { try { return gunzipSync(readFileSync(gz)).toString('utf8') } catch { return null } }
    const mk2 = () => createRawIndex({
      dataDir: dir,
      rawDirs: () => readdirSync(join(dir, 'raw')).sort().reverse().map((d) => join(dir, 'raw', d)),
      archiveFiles: () => readdirSync(join(dir, 'archive')).filter((x) => x.endsWith('.jsonl.gz')).sort().reverse().map((f) => join(dir, 'archive', f)),
      readGz,
    })

    const ix1 = mk2()
    const r1 = await ix1.ensureRecords()
    ok(r1 === true && ix1.isReady(), '单元：首次 ensureRecords 建索引成功')
    const st1 = ix1.status()
    ok(st1.mode === 'ready' && st1.records === rawLines && st1.lines === rawLines, `单元：索引记录数/行数对（${st1.records}/${st1.lines}，期望 ${rawLines}）`)
    ok(st1.cache === 'rebuilt' && existsSync(st1.cachePath), '单元：首次构建写缓存 raw-index-v1.jsonl')
    ok(ix1.findByRef('u-a1').length === 1 && ix1.findByRef('a#2').length === 1 && ix1.findByRef('u-z1').length === 1, '单元：findByRef 能按 uid / rid / 归档 uid 取回')
    ok(ix1.scan((r) => String(r.text).includes('爬山'), 10, {}).length === 1, '单元：scan 字面命中')
    ok(ix1.scan((r) => String(r.text).includes('悄悄话'), 10, {}).length === 0, '单元：scan 默认跳过隔离记录')
    ok(ix1.scan((r) => String(r.text).includes('悄悄话'), 10, { allowIsolated: true }).length === 1, '单元：scan allowIsolated 可含隔离记录')
    ok(ix1.linesOfDay('2026-12-18') === 3 && ix1.linesTotal() === rawLines, '单元：linesOfDay / linesTotal 与文件行数一致')

    // 新实例读缓存（hit）
    const ix2 = mk2()
    await ix2.ensureRecords()
    const st2 = ix2.status()
    ok(st2.mode === 'ready' && st2.cache === 'hit' && st2.records === rawLines, `单元：新实例缓存命中（cache=${st2.cache}）`)

    // 幂等：rebuild 两次结果一致
    const a = await ix2.rebuild()
    const stA = ix2.status()
    const b = await ix2.rebuild()
    const stB = ix2.status()
    ok(a === true && b === true && stA.records === stB.records && stA.lines === stB.lines, '单元：rebuild 幂等（两次条数/行数一致）')

    // raw/facts 字节没被动过
    ok(JSON.stringify(hashMap(join(dir, 'raw'))) === JSON.stringify(beforeRaw), '单元：建索引不改 raw 文件（字节哈希不变）')
    ok(sha(readFileSync(join(dir, 'facts.jsonl'))) === beforeFacts, '单元：建索引不改 facts.jsonl（字节哈希不变）')

    // 删掉 index/ 目录 → 索引可删，重建后结果一致
    rmSync(join(dir, 'index'), { recursive: true, force: true })
    const ix3 = mk2()
    await ix3.ensureRecords()
    ok(ix3.status().cache === 'rebuilt' && ix3.status().records === rawLines, '单元：删除 index/ 后可从 raw 重建')
    ok(ix3.scan((r) => String(r.text).includes('图书馆'), 10, {}).length === 2, '单元：重建后查询结果一致（图书馆命中 2 条）')

    // 缓存文件格式检查：首行头 + 版本
    const cachePath = join(dir, 'index', 'raw-index-v1.jsonl')
    const first = JSON.parse(readFileSync(cachePath, 'utf8').split('\n')[0])
    ok(first.v === RAW_INDEX_VERSION && first.kind === 'dsh-memory-tracks/raw-index', `单元：缓存首行头带版本 v=${first.v}`)

    // 半截写：截掉最后一行 → 判定损坏 → 重建且原因写清
    {
      const txt = readFileSync(cachePath, 'utf8')
      writeFileSync(cachePath, txt.slice(0, Math.max(1, Math.floor(txt.length * 0.6))), 'utf8')
      const ix4 = mk2()
      await ix4.ensureRecords()
      const st4 = ix4.status()
      ok(st4.mode === 'ready' && st4.cache === 'corrupt-rebuilt' && /损坏|半截/.test(st4.reason), `单元：半截索引 → 丢弃重建（${st4.cache}：${st4.reason}）`)
      ok(st4.records === rawLines, '单元：半截索引重建后记录数完整')
    }

    // 随机字节/头行坏
    {
      writeFileSync(cachePath, 'not-json-at-all\n{"garbage":1}\n', 'utf8')
      const ix5 = mk2()
      await ix5.ensureRecords()
      const st5 = ix5.status()
      ok(st5.mode === 'ready' && st5.cache === 'corrupt-rebuilt' && /损坏/.test(st5.reason), `单元：坏索引 → 丢弃重建（${st5.cache}）`)
    }

    // 版本不匹配
    {
      const txt = readFileSync(cachePath, 'utf8').split('\n')
      const head = JSON.parse(txt[0]); head.v = 999
      txt[0] = JSON.stringify(head)
      writeFileSync(cachePath, txt.join('\n'), 'utf8')
      const ix6 = mk2()
      await ix6.ensureRecords()
      const st6 = ix6.status()
      ok(st6.mode === 'ready' && st6.cache === 'version-rebuilt' && /版本不匹配/.test(st6.reason), `单元：版本不匹配 → 丢弃重建（${st6.cache}：${st6.reason}）`)
    }

    // 字段缺失
    {
      const txt = readFileSync(cachePath, 'utf8').split('\n')
      const e = JSON.parse(txt[1]); delete e.lines
      txt[1] = JSON.stringify(e)
      writeFileSync(cachePath, txt.join('\n'), 'utf8')
      const ix7 = mk2()
      await ix7.ensureRecords()
      const st7 = ix7.status()
      ok(st7.mode === 'ready' && st7.cache === 'corrupt-rebuilt' && /字段缺失/.test(st7.reason), '单元：字段缺失 → 判定损坏并重建')
    }

    // 索引目录被同名文件占位 → 写不进：仍可建内存索引、不抛
    {
      const dir2 = join(tmpRoot, 'unit-unwritable')
      mkdirSync(dir2, { recursive: true })
      seedCorpus(dir2)
      writeFileSync(join(dir2, 'index'), 'not a directory', 'utf8')
      const ix8 = createRawIndex({
        dataDir: dir2,
        rawDirs: () => readdirSync(join(dir2, 'raw')).sort().reverse().map((d) => join(dir2, 'raw', d)),
        archiveFiles: () => readdirSync(join(dir2, 'archive')).filter((x) => x.endsWith('.jsonl.gz')).map((f) => join(dir2, 'archive', f)),
        readGz,
      })
      const r8 = await ix8.ensureRecords()
      const st8 = ix8.status()
      ok(r8 === true && st8.mode === 'ready' && st8.cache === 'unwritable' && /不可写/.test(st8.reason), `单元：索引目录不可写 → 内存索引可用（${st8.cache}）`)
      ok(ix8.scan((r) => String(r.text).includes('爬山'), 10, {}).length === 1, '单元：索引目录不可写时查询仍正确')
      ok(ix8.status().persistFails >= 1, '单元：记录 persistFails')
    }

    // 空数据目录 / 不存在的 raw：不崩
    {
      const dir3 = join(tmpRoot, 'unit-empty')
      mkdirSync(dir3, { recursive: true })
      const ix9 = createRawIndex({ dataDir: dir3, rawDirs: () => [], archiveFiles: () => [], readGz })
      const r9 = await ix9.ensureRecords()
      ok(r9 === true && ix9.status().mode === 'ready' && ix9.status().records === 0, '单元：空语料索引可用（0 条）')
    }
  }

  // ============================================================
  // B. 集成层：通过 mem_status / mem_recall / mem_read 走完整插件
  // ============================================================
  {
    const dir = join(tmpRoot, 'plugin')
    mkdirSync(dir, { recursive: true })
    seedCorpus(dir)
    const env = makeEnv(dir)
    const st = await env.T('mem_status').execute({})
    ok(st.index && st.index.mode === 'inventory', `集成：mem_status 给索引诊断（mode=${st.index && st.index.mode}）`)
    ok(st.rawCount === 6, `集成：rawCount 走索引清单仍准确（${st.rawCount}）`)

    const rec = await env.T('mem_recall').execute({ query: '爬山', k: 5 })
    ok((rec.raw || []).some((r) => r.text.includes('爬山')), '集成：mem_recall 命中原文')
    ok(!(rec.raw || []).some((r) => r.text.includes('悄悄话')), '集成：mem_recall 默认不返隔离记录')
    const recArch = await env.T('mem_recall').execute({ query: '河边跑了五公里', k: 5 })
    ok((recArch.raw || []).some((r) => r.text.includes('河边跑了五公里')), '集成：mem_recall 能搜到归档 gz 里的原话')

    const rd = await env.T('mem_read').execute({ ref: 'u-a1' })
    ok(rd.found === true && rd.text.includes('爬山'), '集成：mem_read 按 uid 取回')
    const rd2 = await env.T('mem_read').execute({ ref: 'z#1' })
    ok(rd2.found === true && rd2.text.includes('河边'), '集成：mem_read 按 rid 取回归档记录')

    const srch = await env.T('mem_search').execute({ query: '图书馆', k: 5 })
    ok((srch.hits || []).some((h) => h.source === 'raw' && h.text.includes('图书馆')), '集成：mem_search 命中 raw')

    const st2 = await env.T('mem_status').execute({})
    ok(st2.index && st2.index.mode === 'ready' && st2.index.records === 6, `集成：用后索引就绪（records=${st2.index && st2.index.records}）`)
    ok(existsSync(join(dir, 'index', 'raw-index-v1.jsonl')), '集成：索引缓存落在 index/ 下')

    // 坏索引 + 新进程：插件照常工作、mem_status 给原因
    writeFileSync(join(dir, 'index', 'raw-index-v1.jsonl'), '{"v":1,"kind":"dsh-memory-tracks/raw-index"}\n{"p":"raw/x","size":1', 'utf8')
    const env2 = makeEnv(dir)
    const st3 = await env2.T('mem_status').execute({})
    ok(st3.rawCount === 6 && st3.index.cache === 'corrupt-rebuilt' && /损坏/.test(st3.index.reason), `集成：坏索引自动重建并给原因（${st3.index.cache}）`)
    const rec3 = await env2.T('mem_recall').execute({ query: '爬山', k: 5 })
    ok((rec3.raw || []).some((r) => r.text.includes('爬山')), '集成：坏索引重建后召回正常')

    // 索引目录只读/占位：只读工具仍可用
    const dirRO = join(tmpRoot, 'plugin-ro')
    mkdirSync(dirRO, { recursive: true })
    seedCorpus(dirRO)
    writeFileSync(join(dirRO, 'index'), 'blocker', 'utf8')
    const env3 = makeEnv(dirRO)
    const st4 = await env3.T('mem_status').execute({})
    ok(st4.index && st4.index.mode === 'inventory' && st4.rawCount === 6, `集成：索引目录不可用时 mem_status 仍准确（${st4.rawCount}）`)
    const rec4 = await env3.T('mem_recall').execute({ query: '爬山', k: 5 })
    ok((rec4.raw || []).some((r) => r.text.includes('爬山')), '集成：索引不可写时召回仍正常')
    const st5 = await env3.T('mem_status').execute({})
    ok(st5.index && (st5.index.cache === 'unwritable' || st5.index.mode === 'fallback'), `集成：索引不可写被诊断（cache=${st5.index && st5.index.cache}）`)

    // raw/facts 字节全程不变
    const before2 = hashMap(join(dirRO, 'raw'))
    const fsha = sha(readFileSync(join(dirRO, 'facts.jsonl')))
    await env3.T('mem_recall').execute({ query: '图书馆', k: 5 })
    await env3.T('mem_search').execute({ query: '图书馆', k: 5 })
    ok(JSON.stringify(hashMap(join(dirRO, 'raw'))) === JSON.stringify(before2), '集成：只读检索不改 raw 字节')
    ok(sha(readFileSync(join(dirRO, 'facts.jsonl'))) === fsha, '集成：只读检索不改 facts.jsonl 字节')

    env.dispose(); env2.dispose(); env3.dispose()
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
