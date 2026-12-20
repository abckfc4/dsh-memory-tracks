/**
 * lib/raw-index.mjs — 原文轨的可重建索引（M4）
 *
 * 定位：raw/*.jsonl 与 archive/*.jsonl.gz 的只读加速层。真相永远在 raw/ 原文件里，
 * 索引只是缓存：任何时候删掉 index/ 目录、或索引损坏/版本不匹配/半截写，都会从 raw 原文件重建，
 * 结果与直接扫描原文件一致。索引绝不改写 raw/ 或 facts.jsonl。
 *
 * 设计：
 *   - 磁盘缓存 <dataDir>/index/raw-index-v1.jsonl：首行头（v/kind/builtAt），其后每行一个 raw 文件
 *     （path/size/mtimeMs/lines/recs）。按文件粒度校验 size+mtimeMs：没变的文件直接复用，变了的只重解析那一个。
 *   - 行数（lines，含坏行）单独记录，mem_status 的 rawCount 不解析 JSON 就能拿到。
 *   - 每条记录预计算 grams（与 index.js 的 grams 同口径），查询时不再重复切词。
 *   - 构建/加载分片异步：每 ~8ms 让出一次事件循环，避免万级语料一次性同步扫描卡住宿主。
 *   - 任何异常（缓存坏、写不进、读不了）都不抛：标记状态、退回原始文件扫描，原因写进 status() 给 mem_status。
 */
import {
  existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, renameSync, rmSync,
} from 'node:fs'
import { join, relative, sep, basename } from 'node:path'

export const RAW_INDEX_VERSION = 1
const KIND = 'dsh-memory-tracks/raw-index'
const CACHE_NAME = 'raw-index-v1.jsonl'

/** 与 index.js 的 grams 完全同口径：中文按字/二元组，英文数字按词。 */
export function gramsOf(s) {
  const t = String(s || '').toLowerCase().replace(/[\s\p{P}]+/gu, ' ')
  const out = new Set()
  for (const w of t.split(' ')) {
    if (!w) continue
    if (/^[a-z0-9_]+$/.test(w)) { if (w.length > 1) out.add(w) }
    else {
      const c = [...w]
      for (let i = 0; i < c.length; i++) {
        out.add(c[i])
        if (i + 1 < c.length) out.add(c[i] + c[i + 1])
      }
    }
  }
  return out
}

const errMsg = (e) => String((e && (e.code ? e.code + ' ' : '') + ((e && e.message) || e)) || e || '未知错误').trim()
const tick = () => new Promise((r) => setImmediate(r))
const nowMs = () => Number(process.hrtime.bigint()) / 1e6

// 记录压缩成元组：[rid, uid, at, who, sid, ns, text, gramsStr]
const recToTuple = (rec, gStr) => [
  rec.rid == null ? '' : rec.rid,
  rec.uid == null ? '' : rec.uid,
  Number(rec.at) || 0,
  rec.who == null ? '' : rec.who,
  rec.sid == null ? '' : rec.sid,
  rec.ns == null ? '' : rec.ns,
  String(rec.text == null ? '' : rec.text),
  gStr,
]
const tupleToEntry = (t) => {
  if (!Array.isArray(t) || t.length < 7 || typeof t[6] !== 'string') return null
  const rec = { rid: t[0], uid: t[1], at: t[2], who: t[3], sid: t[4], text: t[6] }
  if (t[5]) rec.ns = t[5]
  const g = new Set()
  if (typeof t[7] === 'string' && t[7]) for (const x of t[7].split(' ')) if (x) g.add(x)
  return { rec, tl: String(rec.text || '').toLowerCase(), g, gs: g.size }
}

/**
 * @param {object} o
 * @param {string} o.dataDir        数据目录（index/ 落在它下面）
 * @param {() => string[]} o.rawDirs 当前应扫的原文日目录（与 rawFiles() 同口径：倒序、限 maxRawDays）
 * @param {() => string[]} o.archiveFiles 归档 gz 文件（倒序）
 * @param {string} [o.indexDir]     覆盖索引目录（默认 dataDir/index）
 * @param {number} [o.checkMs]      两次新鲜度检查的最小间隔（毫秒，默认 250）
 * @param {number} [o.yieldEveryMs] 构建分片阈值（毫秒，默认 8）
 * @param {(m:string)=>void} [o.log]
 */
export function createRawIndex(o = {}) {
  const dataDir = o.dataDir
  const indexDir = o.indexDir || join(dataDir, 'index')
  const cacheFile = join(indexDir, CACHE_NAME)
  const checkMs = Number.isFinite(o.checkMs) ? Math.max(0, o.checkMs) : 0
  const yieldEveryMs = Math.max(1, Number(o.yieldEveryMs) || 8)
  const rawDirs = typeof o.rawDirs === 'function' ? o.rawDirs : () => []
  const archiveFiles = typeof o.archiveFiles === 'function' ? o.archiveFiles : () => []
  const log = typeof o.log === 'function' ? o.log : () => {}

  /** @type {Map<string, {p:string,full:string,dir:string,archive:boolean,size:number,mtimeMs:number,lines:number,recs:Array|null}>} */
  const pool = new Map()
  let order = []            // 当前规范顺序的 path 列表
  let entries = null        // 扁平后的 [{rec, tl, g, gs}]，非归档在前、归档在后
  let byUid = null
  let byRid = null
  let entriesReady = false
  let lastCheck = 0
  let dirty = true
  let cacheTried = false
  let cacheMap = new Map()
  let cacheBuiltAt = 0
  let queue = Promise.resolve()
  let persistFails = 0
  const st = {
    mode: 'unbuilt',       // unbuilt | inventory | ready | fallback
    cache: 'none',         // none | hit | rebuilt | corrupt-rebuilt | version-rebuilt | unwritable
    reason: '',
    files: 0,
    lines: 0,
    records: 0,
    buildMs: 0,
    loadMs: 0,
    cachePath: cacheFile,
    cacheBytes: 0,
    cacheWrites: 0,
  }

  const relOf = (full) => relative(dataDir, full).split(sep).join('/')

  function readCache() {
    if (!existsSync(cacheFile)) return { ok: false, missing: true, reason: '尚无索引缓存' }
    let txt
    try { txt = readFileSync(cacheFile, 'utf8') } catch (e) { return { ok: false, corrupt: true, reason: `索引读不出来（${errMsg(e)}）` } }
    const lines = txt.split('\n')
    let head = null
    try { head = JSON.parse(lines[0] || '') } catch { return { ok: false, corrupt: true, reason: '索引损坏：头行解析失败' } }
    if (!head || head.v !== RAW_INDEX_VERSION || head.kind !== KIND) {
      return { ok: false, corrupt: true, version: true, reason: `索引版本不匹配（v=${head && head.v}，需要 v=${RAW_INDEX_VERSION}）` }
    }
    const map = new Map()
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i]
      if (!ln) continue
      let e
      try { e = JSON.parse(ln) } catch { return { ok: false, corrupt: true, reason: `索引损坏：第 ${i + 1} 行解析失败（可能半截写）` } }
      if (!e || typeof e.p !== 'string' || typeof e.size !== 'number' || typeof e.mtimeMs !== 'number' || typeof e.lines !== 'number') {
        return { ok: false, corrupt: true, reason: `索引损坏：第 ${i + 1} 行字段缺失` }
      }
      if (e.recs != null && !Array.isArray(e.recs)) return { ok: false, corrupt: true, reason: `索引损坏：第 ${i + 1} 行 recs 不是数组` }
      map.set(e.p, e)
    }
    return { ok: true, map, builtAt: Number(head.builtAt) || 0 }
  }

  function parseRecsFromCache(recs) {
    if (!Array.isArray(recs)) return null
    const out = new Array(recs.length)
    for (let i = 0; i < recs.length; i++) {
      const en = tupleToEntry(recs[i])
      if (!en) return null // 形状不对：当作该文件缓存失效，回退重解析
      out[i] = en
    }
    return out
  }

  /** 读一个 raw 文件：返回 { lines, recs }。lines 计非空行（含坏行/半截行）。 */
  function readRawFile(full, archive, wantRecs) {
    let txt
    if (archive) {
      // 归档是 gz：调用方传进来的 full 以 .gz 结尾
      txt = o.readGz ? o.readGz(full) : null
      if (txt == null) return { lines: 0, recs: wantRecs ? [] : null }
    } else {
      txt = readFileSync(full, 'utf8')
    }
    let lines = 0
    const recs = wantRecs ? [] : null
    for (const line of txt.split('\n')) {
      if (!line) continue
      lines += 1
      if (!wantRecs) continue
      let rec = null
      try { rec = JSON.parse(line) } catch { continue }
      if (!rec || typeof rec !== 'object') continue
      const g = gramsOf(rec.text)
      recs.push({ rec, tl: String(rec.text == null ? '' : rec.text).toLowerCase(), g, gs: g.size })
    }
    return { lines, recs }
  }

  function resetDerived() {
    entries = null
    byUid = null
    byRid = null
    entriesReady = false
  }

  function rebuildEntries() {
    const out = []
    for (const p of order) {
      const e = pool.get(p)
      if (!e || !e.recs) continue
      for (const en of e.recs) { en.isArchive = !!e.archive; out.push(en) }
    }
    entries = out
    byUid = new Map()
    byRid = new Map()
    for (let i = 0; i < out.length; i++) {
      const r = out[i].rec
      if (r.uid && !byUid.has(r.uid)) byUid.set(r.uid, i)
      if (r.rid) {
        const arr = byRid.get(r.rid)
        if (arr) arr.push(i)
        else byRid.set(r.rid, [i])
      }
    }
    entriesReady = true
    st.records = out.length
  }

  /** 落盘缓存（分片异步：每 ~8ms 让出事件循环，避免万级语料一次性 stringify 卡住宿主）。 */
  async function persistCache() {
    // 只有所有文件 recs 都齐了才落盘（避免写出半份索引）
    for (const p of order) {
      const e = pool.get(p)
      if (!e || !e.recs) return
    }
    try {
      mkdirSync(indexDir, { recursive: true })
      const parts = [JSON.stringify({ v: RAW_INDEX_VERSION, kind: KIND, builtAt: Date.now(), node: process.version }) + '\n']
      let slice = nowMs()
      for (const p of order) {
        const e = pool.get(p)
        const recs = e.recs.map((en) => recToTuple(en.rec, [...en.g].join(' ')))
        parts.push(JSON.stringify({ p: e.p, size: e.size, mtimeMs: e.mtimeMs, lines: e.lines, recs }) + '\n')
        if (nowMs() - slice > yieldEveryMs) { await tick(); slice = nowMs() }
      }
      const body = parts.join('')
      const tmp = `${cacheFile}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      writeFileSync(tmp, body, 'utf8')
      renameSync(tmp, cacheFile)
      st.cacheBytes = Buffer.byteLength(body)
      st.cacheWrites += 1
      st.cache = st.cache === 'corrupt-rebuilt' || st.cache === 'version-rebuilt' ? st.cache : (st.cache === 'hit' ? 'hit' : 'rebuilt')
    } catch (e) {
      persistFails += 1
      st.cache = 'unwritable'
      st.reason = `索引目录不可写（${errMsg(e)}）：本次使用内存索引，不影响检索，也不改写 raw/facts`
    }
  }

  /** 核心刷新：列当前文件、按 size+mtime 复用、按需解析（分片异步）。 */
  async function doRefresh(wantRecs) {
    const t0 = nowMs()
    if (!cacheTried) {
      cacheTried = true
      const c = readCache()
      if (c.ok) {
        cacheMap = c.map
        cacheBuiltAt = c.builtAt
        if (st.cache === 'none') st.cache = 'hit'
      } else if (c.corrupt) {
        st.cache = c.version ? 'version-rebuilt' : 'corrupt-rebuilt'
        st.reason = c.reason + '；已丢弃并从 raw 原文件重建'
      } else {
        st.cache = 'none'
        st.reason = c.reason
      }
    }
    // 1. 当前规范顺序
    const cur = []
    let listErr = ''
    try {
      for (const dir of rawDirs()) {
        let fs = []
        try { fs = readdirSync(dir) } catch { continue }
        for (const f of fs) {
          if (!f.endsWith('.jsonl')) continue
          cur.push({ full: join(dir, f), dir: basename(dir), archive: false })
        }
      }
      for (const gz of archiveFiles()) cur.push({ full: gz, dir: '', archive: true })
    } catch (e) { listErr = errMsg(e) }
    if (listErr) throw new Error('列原文目录失败：' + listErr)

    // 2. 逐个文件 stat + 复用/标记
    const nextOrder = []
    const seen = new Set()
    let changed = false
    const needRead = []
    for (const c of cur) {
      const p = relOf(c.full)
      if (seen.has(p)) continue
      seen.add(p)
      let s
      try { s = statSync(c.full) } catch { continue }
      if (!s.isFile()) continue
      nextOrder.push(p)
      let e = pool.get(p)
      if (e && e.size === s.size && e.mtimeMs === s.mtimeMs) {
        if (wantRecs && !e.recs) needRead.push(e)
        continue
      }
      // 内存没有或已变化：尝试缓存
      const ce = cacheMap.get(p)
      if (ce && ce.size === s.size && ce.mtimeMs === s.mtimeMs && typeof ce.lines === 'number') {
        const recs = wantRecs ? parseRecsFromCache(ce.recs) : (e && e.recs ? e.recs : null)
        if (!wantRecs || recs) {
          e = { p, full: c.full, dir: c.dir, archive: c.archive, size: s.size, mtimeMs: s.mtimeMs, lines: ce.lines, recs }
          pool.set(p, e)
          if (wantRecs && !recs) needRead.push(e)
          continue
        }
      }
      // 需要读文件
      e = { p, full: c.full, dir: c.dir, archive: c.archive, size: s.size, mtimeMs: s.mtimeMs, lines: 0, recs: null }
      pool.set(p, e)
      needRead.push(e)
      changed = true
    }
    // 3. 删掉不再存在的文件
    for (const p of [...pool.keys()]) {
      if (!seen.has(p)) { pool.delete(p); changed = true }
    }
    if (nextOrder.join('\n') !== order.join('\n')) { order = nextOrder; changed = true }
    st.files = order.length

    // 4. 读需要的文件（分片异步）
    let slice = nowMs()
    let parsedAny = false
    for (let i = 0; i < needRead.length; i++) {
      const e = needRead[i]
      try {
        const r = readRawFile(e.full, e.archive, wantRecs)
        e.lines = r.lines
        if (wantRecs) { e.recs = r.recs || []; parsedAny = true }
        changed = true
      } catch (err) {
        // 单个文件读不了：保留旧条目（若有），没有就按 0 行；不影响其它文件
        if (!e.lines) e.lines = 0
        if (wantRecs && !e.recs) e.recs = []
        log(`raw-index: 读 ${e.p} 失败（${errMsg(err)}）`)
      }
      if (nowMs() - slice > yieldEveryMs) { await tick(); slice = nowMs() }
    }
    if (changed) resetDerived()
    st.lines = 0
    for (const p of order) { const e = pool.get(p); if (e) st.lines += e.lines }

    if (wantRecs) {
      let allHave = true
      for (const p of order) { const e = pool.get(p); if (!e || !e.recs) { allHave = false; break } }
      if (allHave) {
        if (!entriesReady) rebuildEntries()
        st.mode = 'ready'
        if (changed || parsedAny) {
          await persistCache()
          if (st.cache === 'none') st.cache = 'rebuilt'
        }
        if (st.reason && st.cache === 'none') st.reason = ''
        if (st.cache === 'hit' && cacheBuiltAt) st.reason = ''
        if (!st.reason) st.reason = st.cache === 'hit' ? '索引缓存命中' : '索引已从 raw 重建'
      }
    } else if (st.mode === 'unbuilt' || st.mode === 'ready') {
      if (st.mode !== 'ready') st.mode = 'inventory'
    }
    st.buildMs = +(nowMs() - t0).toFixed(2)
  }

  const enqueue = (fn) => {
    const run = () => fn()
    const p = queue.then(run, run)
    queue = p.catch(() => {})
    return p
  }

  /** 轻量：只保证文件清单与行数（不解析 JSON）。给 mem_status 用。 */
  function ensureInventory({ force = false } = {}) {
    return enqueue(async () => {
      try {
        const now = Date.now()
        if (!force && !dirty && st.mode !== 'unbuilt' && now - lastCheck < checkMs) return true
        lastCheck = now
        dirty = false
        await doRefresh(false)
        return true
      } catch (e) {
        st.mode = 'fallback'
        st.reason = `索引不可用（${errMsg(e)}）：退回原始文件扫描`
        return false
      }
    })
  }

  /** 全量：保证记录级索引就绪（分片异步，让出事件循环）。 */
  function ensureRecords({ force = false } = {}) {
    return enqueue(async () => {
      try {
        const now = Date.now()
        if (!force && entriesReady && !dirty && now - lastCheck < checkMs) return true
        lastCheck = now
        dirty = false
        await doRefresh(true)
        return entriesReady
      } catch (e) {
        st.mode = 'fallback'
        st.reason = `索引不可用（${errMsg(e)}）：退回原始文件扫描`
        return false
      }
    })
  }

  /** 强制丢弃内存与磁盘缓存并从 raw 重建（幂等；不改 raw/facts）。 */
  function rebuild() {
    return enqueue(async () => {
      pool.clear(); cacheMap = new Map(); order = []; resetDerived()
      cacheTried = true; st.cache = 'rebuilt'; st.reason = ''
      lastCheck = 0; dirty = true
      await doRefresh(true)
      return st.mode === 'ready'
    })
  }

  /** 标记需要重新检查（本进程写入 raw 后调用，绕过节流）。 */
  function invalidate() {
    lastCheck = 0
    dirty = true
  }

  /** 丢弃内存索引（测试/诊断用）。 */
  function dropMemory() {
    pool.clear(); cacheMap = new Map(); order = []; resetDerived()
    cacheTried = false; st.mode = 'unbuilt'; lastCheck = 0; dirty = true
    st.cache = 'none'; st.reason = ''
  }

  function isReady() { return entriesReady && entries && entries.length >= 0 }

  /** 与 scanRaw 同语义：按规范顺序遍历，跳过 isolated（除非 allowIsolated），pred 命中收集到 limit。 */
  function scan(pred, limit, opts) {
    const allowIso = !!(opts && opts.allowIsolated)
    const hits = []
    if (!entries) return hits
    for (let i = 0; i < entries.length; i++) {
      const en = entries[i]
      const rec = en.rec
      if (rec.ns === 'isolated' && !allowIso) continue
      if (pred(rec, en)) {
        hits.push(rec)
        if (hits.length >= limit) break
      }
    }
    return hits
  }

  /** 与 forEachRawRecord 同语义：fn 返回 true 停止。 */
  function forEach(fn, opts) {
    const includeArch = !(opts && opts.includeArchive === false)
    if (!entries) return false
    for (let i = 0; i < entries.length; i++) {
      const en = entries[i]
      const rec = en.rec
      if (!includeArch && en.isArchive) continue
      if (fn(rec, en)) return true
    }
    return false
  }

  /** 按 uid 或 rid 精确查（mem_read 用）：返回记录数组，顺序与 scanRaw 遍历顺序一致。 */
  function findByRef(ref) {
    if (!entriesReady || !entries) return []
    const idxs = []
    const seen = new Set()
    const ui = byUid && byUid.get(ref)
    if (ui != null) { idxs.push(ui); seen.add(ui) }
    const rl = byRid && byRid.get(ref)
    if (rl) for (const i of rl) if (!seen.has(i)) { idxs.push(i); seen.add(i) }
    idxs.sort((a, b) => a - b)
    return idxs.map((i) => entries[i].rec)
  }

  /** 与 scan 同语义，但返回带预计算 grams 的条目（供 mem_recall 复用，避免二次切词）。 */
  function scanEntries(pred, limit, opts) {
    const allowIso = !!(opts && opts.allowIsolated)
    const hits = []
    if (!entries) return hits
    for (let i = 0; i < entries.length; i++) {
      const en = entries[i]
      const rec = en.rec
      if (rec.ns === 'isolated' && !allowIso) continue
      if (pred(rec, en)) {
        hits.push(en)
        if (hits.length >= limit) break
      }
    }
    return hits
  }

  function linesTotal() { return st.lines }
  function linesOfDay(day) {
    let n = 0
    for (const p of order) { const e = pool.get(p); if (e && !e.archive && e.dir === day) n += e.lines }
    return n
  }
  function dirsSeen() {
    const s = new Set()
    for (const p of order) { const e = pool.get(p); if (e && !e.archive && e.dir) s.add(e.dir) }
    return s.size
  }

  function status() {
    return {
      mode: st.mode,
      cache: st.cache,
      reason: st.reason,
      files: st.files,
      lines: st.lines,
      records: st.records,
      buildMs: st.buildMs,
      cachePath: st.cachePath,
      cacheBytes: st.cacheBytes,
      cacheWrites: st.cacheWrites,
      persistFails,
      cacheDir: indexDir,
    }
  }

  return {
    ensureInventory, ensureRecords, rebuild, invalidate, dropMemory, isReady,
    scan, scanEntries, forEach, findByRef, linesTotal, linesOfDay, dirsSeen, status,
    get entries() { return entries },
  }
}
