/**
 * 纯 Node 的 .tgz（ustar + PAX）读写：备份/恢复不再依赖系统 tar。
 *
 * 为什么自己写：
 *   - Windows 上 PATH 里的 tar 可能是 Git 的 GNU tar（把 C:/... 当远程主机，直接失败），
 *     也可能是 System32 的 bsdtar（参数/路径规则不同）。调用者装没装、谁排在前面都不可控。
 *   - 恢复来自外部的备份包时，必须能在写盘前逐条校验路径（`../`、绝对路径、盘符、符号链接），
 *     不能先解压到临时目录再事后检查。
 *   - 不引入任何新依赖：zlib 是 Node 内置。
 *
 * 格式范围：只写普通文件（typeflag '0'）与目录结束块；非 ASCII 或超过 100 字节的路径写 PAX 'x' 头。
 * 读取支持：ustar name/prefix、PAX 'x'（path/size）、GNU 'L' 长文件名、旧版 GNU tar 的 `./` 前缀。
 * 安全：拒绝绝对路径、盘符、`..` 段、反斜杠、NUL、符号链接/硬链接/设备条目；
 *       解压总量与条目数有上限，防止压缩炸弹。
 */
import { createGzip } from 'node:zlib'
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gunzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'

const BLOCK = 512
const MAX_ENTRIES = 50000
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024 // 2 GiB 解压后上限

/** 八进制字段：len-1 位数字 + NUL。 */
function octal(n, len) {
  return n.toString(8).padStart(len - 1, '0').slice(-(len - 1)) + '\0'
}

function paxLine(key, value) {
  const body = `${key}=${value}\n`
  let len = Buffer.byteLength(body) + 1
  for (;;) {
    const s = `${len} ${body}`
    const bl = Buffer.byteLength(s)
    if (bl === len) return s
    len = bl
  }
}

function isAscii(s) {
  return /^[\x20-\x7e]*$/.test(s)
}

/** 构造一个 512 字节 ustar 头。 */
function makeHeader({ name, size, mtime, type = '0' }) {
  const h = Buffer.alloc(BLOCK)
  const put = (str, off, len) => {
    const b = Buffer.from(str, 'utf8')
    b.copy(h, off, 0, Math.min(b.length, len))
  }
  put(name, 0, 100)
  put(octal(0o644, 8), 100, 8)
  put(octal(0, 8), 108, 8)
  put(octal(0, 8), 116, 8)
  put(octal(size, 12), 124, 12)
  put(octal(Math.max(0, Math.floor(mtime / 1000)), 12), 136, 12)
  // 校验和字段先填空格
  h.fill(0x20, 148, 156)
  h[156] = type.charCodeAt(0)
  put('ustar', 257, 6)
  put('00', 263, 2)
  put('', 265, 32)
  put('', 297, 32)
  put(octal(0, 8), 329, 8)
  put(octal(0, 8), 337, 8)
  put('', 345, 155)
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += h[i]
  put(octal(sum, 7) + ' ', 148, 8)
  return h
}

/** 路径是否需要 PAX 头（非 ASCII 或 UTF-8 字节超过 100）。 */
function needsPax(rel) {
  return Buffer.byteLength(rel, 'utf8') > 100 || !isAscii(rel)
}

/** 把相对路径规范成 POSIX 形式（无前导 ./、无空段）。 */
function normalizeRel(rel) {
  return String(rel).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').join('/')
}

/**
 * 校验备份条目路径；安全返回规范化的相对路径，不安全返回 null。
 * 规则：不许空、NUL、反斜杠、绝对路径、盘符、UNC、`..` 段。
 */
export function safeEntryPath(raw) {
  const s = String(raw ?? '')
  if (!s || s.includes('\0') || s.includes('\\')) return null
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.startsWith('//')) return null
  const parts = s.split('/')
  const out = []
  for (const p of parts) {
    if (!p || p === '.') continue
    if (p === '..') return null
    out.push(p)
  }
  if (!out.length) return null
  return out.join('/')
}

/**
 * 把若干文件流式写成一个 .tgz（先写临时文件再 rename，失败清理临时文件）。
 * @param {string} outFile 目标 .tgz 绝对路径
 * @param {Array<{full:string, rel:string}>} files
 */
export async function writeTgz(outFile, files, hooks = {}) {
  // hooks.createReadStream 仅供测试注入（默认就是 fs.createReadStream），生产调用不传、行为不变
  const openRead = typeof hooks.createReadStream === 'function' ? hooks.createReadStream : createReadStream
  const tmp = `${outFile}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  async function* chunks() {
    for (const f of files) {
      const rel = normalizeRel(f.rel)
      if (!rel) continue
      const st = statSync(f.full)
      if (!st.isFile()) continue
      const mtime = Math.floor(st.mtimeMs)
      if (needsPax(rel)) {
        const data = Buffer.from(paxLine('path', rel), 'utf8')
        const paxName = `PaxHeaders/${rel.replace(/[^\x20-\x7e]/g, '_').slice(0, 80) || 'entry'}`
        yield makeHeader({ name: paxName, size: data.length, mtime, type: 'x' })
        yield data
        const pad = (BLOCK - (data.length % BLOCK)) % BLOCK
        if (pad) yield Buffer.alloc(pad)
        const fallback = rel.replace(/[^\x20-\x7e]/g, '_').slice(-100)
        yield makeHeader({ name: fallback || 'file', size: st.size, mtime })
      } else {
        yield makeHeader({ name: rel, size: st.size, mtime })
      }
      // 备份不持锁，文件可能在读取期间被追加/截短：头部声明的大小是 stat 时刻的 st.size，
      // 所以只保留 stat 时刻的前 st.size 字节（多余字节截掉、不再读），读少了补零，保证 tar 不错位。
      let written = 0
      const limit = st.size
      if (limit > 0) {
        for await (const chunk of openRead(f.full)) {
          const remain = limit - written
          if (remain <= 0) break
          const take = chunk.length > remain ? chunk.subarray(0, remain) : chunk
          written += take.length
          yield take
          if (written >= limit) break
        }
      }
      if (written < limit) yield Buffer.alloc(limit - written)
      const pad = (BLOCK - (limit % BLOCK)) % BLOCK
      if (pad) yield Buffer.alloc(pad)
    }
    yield Buffer.alloc(BLOCK * 2)
  }
  try {
    await pipeline(Readable.from(chunks()), createGzip({ level: 9 }), createWriteStream(tmp))
    // 写完后把临时文件换到目标名（Windows 上 rename 覆盖已存在文件由 Node 处理）
    const { renameSync } = await import('node:fs')
    renameSync(tmp, outFile)
  } catch (e) {
    try { const { rmSync } = await import('node:fs'); rmSync(tmp, { force: true }) } catch { /* ignore */ }
    throw e
  }
}

/** 解析 PAX 扩展头记录，返回 { path?, size?, linkpath? }。 */
function parsePax(data) {
  const out = {}
  let i = 0
  while (i < data.length) {
    const sp = data.indexOf(0x20, i)
    if (sp < 0) break
    const len = parseInt(data.toString('ascii', i, sp), 10)
    if (!Number.isFinite(len) || len <= 0 || i + len > data.length) break
    const rec = data.toString('utf8', sp + 1, i + len).replace(/\n$/, '')
    const eq = rec.indexOf('=')
    if (eq > 0) {
      const k = rec.slice(0, eq)
      const v = rec.slice(eq + 1)
      if (k === 'path') out.path = v
      else if (k === 'size') {
        // PAX size 只接受十进制非负安全整数：负数/小数/科学计数/超长/带符号一律拒绝，
        // 否则负的 size 会让偏移回退或倒退，解析死循环（或绕开总量上限）。
        if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) {
          throw new Error(`坏 PAX 扩展头：size 字段非法（${JSON.stringify(String(v).slice(0, 24))}）`)
        }
        out.size = Number(v)
      } else if (k === 'linkpath') out.linkpath = v
    }
    i += len
  }
  return out
}

function cstr(buf, off, len) {
  let end = off
  const max = off + len
  while (end < max && buf[end] !== 0) end++
  return buf.toString('utf8', off, end)
}

function parseOctal(buf, off, len) {
  const s = cstr(buf, off, len).trim()
  if (!s) return 0
  if (!/^[0-7]+$/.test(s)) return NaN
  return parseInt(s, 8)
}

/**
 * 解析 .tgz 内容，返回普通文件条目 [{rel, data}]；任何损坏/不安全都抛错（中文原因）。
 * 只做内存解析，不落盘；调用方据此决定写哪些。
 */
export function readTgzBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
    throw new Error('不是 gzip/tgz 文件（魔数不对）')
  }
  // 压缩炸弹快速拒绝（解压前 O(1) 判定）：gzip 尾部 4 字节是解压后长度（ISIZE，<4GiB 时精确）。
  // 声明解压后超过总上限，或解压比 > 300:1（正常 JSONL 文本约 4–10 倍），直接拒绝，不分配内存。
  if (buf.length >= 18) {
    const isize = buf.readUInt32LE(buf.length - 4)
    if (isize > MAX_TOTAL_BYTES) throw new Error(`备份包解压后过大（声明 ${isize} 字节，超过上限 ${MAX_TOTAL_BYTES}）`)
    if (buf.length >= 512 && isize / buf.length > 300 && isize > 16 * 1024 * 1024) {
      throw new Error(`备份包解压比异常（${isize} / ${buf.length} 字节，疑似压缩炸弹），已拒绝`)
    }
  }
  let raw
  try {
    raw = gunzipSync(buf, { maxOutputLength: MAX_TOTAL_BYTES + 64 * 1024 * 1024 })
  } catch (e) {
    throw new Error('gzip 解压失败（文件损坏或被截断）：' + ((e && e.message) || e))
  }
  const entries = []
  let off = 0
  let pending = {}
  let total = 0
  let zeroBlocks = 0
  while (off + BLOCK <= raw.length) {
    const h = raw.subarray(off, off + BLOCK)
    off += BLOCK
    let allZero = true
    for (let i = 0; i < BLOCK; i++) if (h[i] !== 0) { allZero = false; break }
    if (allZero) {
      zeroBlocks++
      if (zeroBlocks >= 2) break
      continue
    }
    zeroBlocks = 0
    // 校验和
    const want = parseOctal(h, 148, 8)
    let sum = 0
    for (let i = 0; i < BLOCK; i++) sum += (i >= 148 && i < 156) ? 0x20 : h[i]
    if (!Number.isFinite(want) || want !== sum) throw new Error('tar 头校验和不对（文件损坏）')
    const type = String.fromCharCode(h[156] || 0x30)
    let size = parseOctal(h, 124, 12)
    if (!Number.isFinite(size) || size < 0) throw new Error('tar 头 size 字段不合法')
    if (type === 'x' || type === 'g') {
      if (off + size > raw.length) throw new Error('tar 数据被截断')
      const data = raw.subarray(off, off + size)
      off += size + ((BLOCK - (size % BLOCK)) % BLOCK)
      if (type === 'x') {
        const px = parsePax(data)
        if (px.path !== undefined) pending.path = px.path
        if (px.size !== undefined) pending.size = px.size
        if (px.linkpath !== undefined) pending.linkpath = px.linkpath
      }
      continue
    }
    if (type === 'L') {
      if (off + size > raw.length) throw new Error('tar 数据被截断')
      pending.path = raw.toString('utf8', off, off + size).replace(/\0+$/, '')
      off += size + ((BLOCK - (size % BLOCK)) % BLOCK)
      continue
    }
    if (type === 'K') {
      if (off + size > raw.length) throw new Error('tar 数据被截断')
      off += size + ((BLOCK - (size % BLOCK)) % BLOCK)
      continue
    }
    if (pending.size !== undefined) {
      // 使用前再兜一道：PAX size 必须是非负安全整数且不超过剩余 tar 数据，否则按坏包处理
      if (!Number.isSafeInteger(pending.size) || pending.size < 0 || pending.size > raw.length - off) {
        throw new Error(`坏 PAX 扩展头：size 字段非法或超出数据长度（${pending.size}）`)
      }
      size = pending.size
    }
    const nameRaw = pending.path !== undefined ? pending.path : cstr(h, 0, 100)
    const prefix = cstr(h, 345, 155)
    const fullName = pending.path !== undefined ? nameRaw : (prefix ? `${prefix}/${nameRaw}` : nameRaw)
    pending = {}
    if (off + size > raw.length) throw new Error('tar 数据被截断')
    const data = raw.subarray(off, off + size)
    off += size + ((BLOCK - (size % BLOCK)) % BLOCK)
    if (type === '5') continue // 目录：只读普通文件，目录由写盘方按需创建
    if (type !== '0' && type !== '\0' && type !== '7') {
      // 链接/设备等：拒绝整个包，避免通过链接逃出目标目录
      const kind = type === '2' || type === '1' ? '链接' : type === '3' || type === '4' ? '设备' : `类型 ${JSON.stringify(type)}`
      throw new Error(`备份包包含不安全的条目（${kind}）：${String(fullName).slice(0, 80)}`)
    }
    const rel = safeEntryPath(fullName)
    if (!rel) throw new Error(`备份包包含不安全的路径：${String(fullName).slice(0, 80)}`)
    if (entries.length >= MAX_ENTRIES) throw new Error(`备份包条目过多（超过 ${MAX_ENTRIES}）`)
    total += data.length
    if (total > MAX_TOTAL_BYTES) throw new Error('备份包解压后过大（超过上限）')
    entries.push({ rel, data: Buffer.from(data) })
  }
  if (!entries.length && raw.length > 0 && zeroBlocks < 2) throw new Error('tar 结构不完整（没有结束块）')
  return entries
}

/** 读取 .tgz 文件并解析；错误统一抛中文 Error。 */
export function readTgzFile(file) {
  return readTgzBuffer(readFileSync(file))
}
