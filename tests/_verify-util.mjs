/**
 * tests/_verify-util.mjs — 测试辅助：零依赖打包 tgz（gzip + tar，纯 Node）
 * 生成与 npm pack 相同形状的 tarball：根目录 package/，ustar 头，gzip 压缩。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

function tarHeader(name, size, mode = 0o644) {
  const b = Buffer.alloc(512)
  b.write(name.slice(0, 99), 0, 'utf8')
  // 与 npm pack 相同的 ustar 字段形状：mode 7 位八进制 + 空格；uid/gid 全 NUL；
  // size 11 位八进制 + 空格；mtime 11 位八进制 + 空格；checksum 6 位八进制 + NUL + 空格。
  b.write('0000644 ', 100)
  b.write(size.toString(8).padStart(11, '0') + ' ', 124)
  b.write('17000000000 ', 136)
  b.write('        ', 148) // checksum 占位
  b.write('0', 156)
  b.write('ustar\0', 257); b.write('00', 263)
  // checksum 字段已填 8 个空格占位，直接累加全部字节（不加 8*32 初值，避免双重计算）
  let sum = 0
  for (let i = 0; i < 512; i++) sum += b[i]
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'utf8')
  return b
}

export function packTarGz(srcDir, outFile) {
  const entries = []
  const walk = (p) => {
    for (const n of readdirSync(p).sort()) {
      const f = join(p, n)
      if (statSync(f).isDirectory()) walk(f)
      else entries.push(f)
    }
  }
  walk(srcDir)
  const chunks = []
  for (const f of entries) {
    const rel = 'package/' + relative(srcDir, f).split(sep).join('/')
    const data = readFileSync(f)
    chunks.push(tarHeader(rel, data.length))
    chunks.push(data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024)) // 两个 512 的 end
  const tgz = gzipSync(Buffer.concat(chunks))
  writeFileSync(outFile, tgz)
  return outFile
}
