/**
 * 数据安全测试（M3）：全部用 mkdtemp 临时目录 + 假 ctx；不联网、不下载模型、不碰真实 ~/.dsh/memory-tracks。
 *
 * 覆盖：
 *   1. 备份 → 把包拷出 → 清空数据目录 → 恢复 → 再检索 闭环（含空格/中文路径与 label；dryRun；只补缺不覆盖；
 *      本地改过的文件保留；启动预建的 0 字节占位被备份内容补齐；二次恢复 added=0）
 *   2. 恶意/坏备份包：../、绝对路径、盘符、a/../../、符号链接条目 → EUNSAFEPATH 且目录外无文件；
 *      随机字节/截断 gzip/只有魔数/纯文本 → EBADARCHIVE；安全的 sub/ok.txt 正常恢复；目录备份同样校验
 *   3. PATH 隐患回归：临时目录放一个永远失败的 tar.cmd 并前置 PATH，备份/恢复仍成功（不再调用系统 tar）；
 *      生成的 .tgz 能被 bsdtar（System32\tar.exe）列出（若本机有）
 *   4. 坏数据/半截写：facts.jsonl 坏行/半截行保留、有效事实照返、再写一条后旧坏行字节不变、reflect commit 覆写后仍在；
 *      raw 坏行/截断行不崩、有效原话可查、再写补换行不粘连、原文轨不被悄悄重写
 *   5. 不可写：数据目录被同名文件占位 → 只读工具仍可用、写工具返回结构化错误、不留 .tmp- 残留；
 *      备份目录被同名文件占位 → 清晰错误；单文件只读 → mem_note {ok:false}、原文轨写入 warn 且不崩
 *   6. 并发：单进程 Promise.all 40 条事实 + 20 段日记（行数/唯一 id/全合法 JSON/无残留）；
 *      跨进程 3 个 worker 各 25 条事实 + 20 条原话（75/60、0 坏行、无锁/tmp 残留）
 *   7. 卸载/重装：隔离 DSH_HOME 的 profile（link: 工作区）用真实 DSH CLI（若本机可用）add → 加其它插件 → remove → re-add，
 *      断言其它插件配置不受影响、profile 内没有数据目录；重装后同一数据目录数据仍在。CLI 不可用时退化为结构断言。
 */
import { apply } from '../index.js'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, renameSync,
  copyFileSync, statSync, chmodSync, appendFileSync, createReadStream, truncateSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, delimiter } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { writeTgz, readTgzFile } from '../lib/archive.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(HERE)

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmpRoot = mkdtempSync(join(tmpdir(), 'safety-test-'))
let portSeq = 22100
const nextPort = () => portSeq++

const makeEnv = (dir, opts = {}) => {
  const tools = new Map()
  const handlers = new Map()
  const warns = []
  const ctx = {
    logger: { info() {}, warn(m) { warns.push(String(m)) } },
    on(e, f) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(f) },
    effect() {},
    tools: { register(d) { tools.set(d.name, d) } },
  }
  // owner:false 说明：rc.5 起 full 默认开 owner；本套的假 ctx 无 reflect/宿主模块，
  // 默认开会 fail-soft（warn 进 warns 断言）且 apply 时预写 owner-stats.json，干扰「备份→清空→恢复」计数。
  // owner 语义由 owner*.test.mjs 覆盖，这里显式关掉保持对备份/恢复/并发的聚焦。
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: nextPort(), owner: false, ...opts })
  const dispose = () => { for (const f of handlers.get('dispose') || []) { try { f() } catch { /* ignore */ } } }
  return { tools, handlers, warns, dispose, T: (n) => tools.get(n) }
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const listAll = (root) => {
  const out = []
  const walk = (d, rel = '') => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(p, r)
      else out.push(r)
    }
  }
  if (existsSync(root)) walk(root)
  return out.sort()
}
const leftovers = (root) => listAll(root).filter((f) => /\.tmp-|\.restore-tmp-|\.memory-tracks\.lock$|\.probe-/.test(f))

// ================================================================== 1. 备份 → 清空 → 恢复 → 再检索 闭环
{
  const base = join(tmpRoot, '闭环 目录')
  const dir = join(base, '数据 目录')
  mkdirSync(dir, { recursive: true })
  const env = makeEnv(dir)
  const T = env.T
  const on = env.handlers.get('session/event')[0]
  on({ id: 'sess-cl-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '记住，周五下午交周报。' }] } })
  const n1 = await T('mem_note').execute({ text: '周五下午交周报', layer: 'L2', ref: 'sess-cl-#1' })
  const d1 = await T('mem_diary').execute({ text: '闭环测试日记：今天把备份恢复跑通了。' })
  const mk = await T('mem_mark').execute({ text: '闭环测试里程碑' })
  const exp = await T('mem_exp').execute({ text: '备份包要先拷出数据目录再清空', when: '备份', slug: 'backup-copy-out' })
  mkdirSync(join(dir, 'cards'), { recursive: true })
  writeFileSync(join(dir, 'cards', 'c.md'), '# 闭环卡\n**这张卡干什么**：测试\n## 翻它的词（triggers）：\n闭环, 备份\n', 'utf8')
  ok(n1.ok && d1.count === 1 && mk.count === 1 && exp.file === 'work/backup-copy-out.md', '闭环：写入原话/事实/日记/里程碑/经验/方法卡')

  const bk = await T('mem_backup').execute({ label: '闭环 测试' })
  ok(!!bk.file && existsSync(bk.file) && bk.files >= 6 && bk.bytes > 0 && /闭环-测试\.tgz$/.test(bk.name),
    `闭环：mem_backup 生成中文/空格 label 的包（${bk.name}，${bk.files} 个文件，${bk.bytes} 字节）`)
  ok(bk.file.startsWith(join(dir, 'backup')), '闭环：备份落在 data/backup/ 下')
  ok(!listAll(dir).some((f) => f.startsWith('backup/') && f.includes('backup/backup')), '闭环：备份不套娃（backup/ 自身不进包）')

  // 用户动作：把包拷到数据目录之外（清空整个数据目录前必须这么做）
  const outDir = join(base, '外部 备份')
  mkdirSync(outDir, { recursive: true })
  const bkOut = join(outDir, bk.name)
  copyFileSync(bk.file, bkOut)
  const parsed = readTgzFile(bkOut)
  ok(parsed.some((e) => e.rel === 'facts.jsonl') && parsed.some((e) => e.rel.startsWith('raw/')) && parsed.some((e) => e.rel === 'cards/c.md'),
    `闭环：备份包内含 facts/raw/cards（${parsed.length} 个条目）`)
  env.dispose()

  // 清空整个数据目录（模拟用户手动清空 / 换机恢复）
  for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true })
  ok(listAll(dir).length === 0, '闭环：数据目录已清空')

  // 重新加载插件（apply 会预建 0 字节 facts.jsonl / alerts.jsonl —— 恢复不能被它挡住）
  const env2 = makeEnv(dir)
  const T2 = env2.T
  const st0 = await T2('mem_status').execute({})
  ok(st0.facts === 0 && st0.rawCount === 0, `闭环：清空后 mem_status 事实 0 / 原话 0（实际 ${st0.facts}/${st0.rawCount}）`)

  // 启动后本地已有 0 字节的 alerts.jsonl（备份里也是 0 字节 → 跳过）与当天 health/<day>.json（非空 → 跳过），
  // 其余 parsed.length - 2 个都是可补项；其中 facts.jsonl 是 0 字节占位，由备份内容补齐（filled）
  const expectAdd = parsed.length - 2
  const dry = await T2('mem_restore').execute({ path: bkOut, dryRun: true })
  ok(!dry.error && dry.wouldAdd === expectAdd && dry.added === 0 && Array.isArray(dry.sample),
    `闭环：dryRun 报告可补 ${dry.wouldAdd} 个（期望 ${expectAdd}）、未写盘 added=${dry.added}`)
  ok(!existsSync(join(dir, 'cards', 'c.md')) && (() => { try { return statSync(join(dir, 'facts.jsonl')).size === 0 } catch { return true } })(),
    '闭环：dryRun 确实没写盘')

  const rr = await T2('mem_restore').execute({ path: bkOut, dryRun: false })
  ok(!rr.error && rr.added === expectAdd && rr.skipped === 2 && rr.filled === 1,
    `闭环：恢复写入 ${rr.added} 个文件（skipped ${rr.skipped}，其中补齐 0 字节占位 ${rr.filled} 个）`)
  const rc = await T2('mem_recall').execute({ query: '周报', k: 5 })
  ok(rc.facts.some((f) => f.id === n1.id) && rc.raw.some((r) => r.rid === 'sess-cl-#1'),
    `闭环：恢复后 mem_recall 搜到事实 ${n1.id} 与原话 sess-cl-#1`)
  const rd = await T2('mem_read').execute({ ref: 'sess-cl-#1' })
  ok(rd.found === true && String(rd.text).includes('周五下午交周报'), '闭环：恢复后 mem_read 按 rid 取回原话')
  const st1 = await T2('mem_status').execute({})
  ok(st1.facts === 1 && st1.live === 1 && st1.rawCount === 1, `闭环：恢复后 mem_status 事实 1 / 原话 1（实际 ${st1.facts}/${st1.rawCount}）`)
  const todayStr = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` })()
  ok(existsSync(join(dir, 'diary', todayStr + '.md')) && readFileSync(join(dir, 'diary', todayStr + '.md'), 'utf8').includes('闭环测试日记'), `闭环：日记恢复（diary/${todayStr}.md）`)
  ok(existsSync(join(dir, 'marks.jsonl')) && readFileSync(join(dir, 'marks.jsonl'), 'utf8').includes('闭环测试里程碑'), '闭环：里程碑恢复')
  ok(existsSync(join(dir, 'cards', 'c.md')) && existsSync(join(dir, 'experiences', 'work', 'backup-copy-out.md')), '闭环：方法卡与经验恢复')
  const card = await T2('mem_card').execute({ q: '闭环备份卡怎么用' })
  ok(Array.isArray(card.cards) && card.cards.some((c) => c.name === '闭环卡'), '闭环：恢复后 mem_card 能命中恢复的方法卡')
  const ch = await T2('mem_chain').execute({ q: n1.id })
  ok(ch.text.includes('原话 sess-cl-#1'), '闭环：恢复后 mem_chain 事实→原话 链路走通')

  // 只补缺、绝不覆盖：本地改过的 facts.jsonl 与新增文件保留
  writeFileSync(join(dir, 'facts.jsonl'), 'LOCAL CHANGED\n', 'utf8')
  writeFileSync(join(dir, 'local-only.txt'), 'only here', 'utf8')
  const rr2 = await T2('mem_restore').execute({ path: bkOut, dryRun: false })
  ok(!rr2.error && rr2.added === 0 && rr2.skipped === parsed.length,
    `闭环：再次恢复只补缺，added ${rr2.added} / skipped ${rr2.skipped}`)
  ok(readFileSync(join(dir, 'facts.jsonl'), 'utf8') === 'LOCAL CHANGED\n', '闭环：本地改过的 facts.jsonl 保留本地版本不被覆盖')
  ok(readFileSync(join(dir, 'local-only.txt'), 'utf8') === 'only here', '闭环：恢复不删除本地多出来的文件')
  ok(leftovers(dir).length === 0, `闭环：恢复后无 .restore-tmp-/.tmp- 残留（${leftovers(dir).join(',') || '无'}）`)
  env2.dispose()
}

// ================================================================== 2. 恶意 / 坏备份包
{
  const mkTgzRaw = (entries) => {
    const parts = []
    for (const { name, data, type = '0' } of entries) {
      const h = Buffer.alloc(512)
      h.write(name, 0, 100, 'utf8')
      h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116)
      h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
      h.write('00000000000\0', 136)
      h.fill(0x20, 148, 156); h[156] = type.charCodeAt(0); h.write('ustar', 257); h.write('00', 263)
      let sum = 0; for (let i = 0; i < 512; i++) sum += h[i]
      h.write(sum.toString(8).padStart(7, '0') + '\0', 148)
      const pad = (512 - (data.length % 512)) % 512
      parts.push(h, data, Buffer.alloc(pad))
    }
    parts.push(Buffer.alloc(1024))
    return Buffer.concat(parts)
  }
  const dir = join(tmpRoot, 'evil-data')
  mkdirSync(dir, { recursive: true })
  const env = makeEnv(dir)
  const T = env.T
  const evilCases = [
    ['../evil.txt', '父目录穿越'],
    ['/abs.txt', '绝对路径'],
    ['C:/x.txt', '盘符路径'],
    ['a/../../b.txt', '中段穿越'],
    ['a\\..\\b.txt', '反斜杠穿越'],
    ['sub/ok.txt', '正常相对路径'],
  ]
  for (const [name, label] of evilCases) {
    const f = join(tmpRoot, `evil-${Math.random().toString(36).slice(2, 7)}.tgz`)
    writeFileSync(f, gzipSync(mkTgzRaw([{ name, data: Buffer.from('payload') }])))
    const r = await T('mem_restore').execute({ path: f, dryRun: false })
    if (name === 'sub/ok.txt') {
      ok(!r.error && r.added === 1 && readFileSync(join(dir, 'sub', 'ok.txt'), 'utf8') === 'payload', `恶意包：${label}（${name}）正常恢复 1 个文件`)
    } else {
      ok(!!r.error && r.code === 'EUNSAFEPATH' && r.added === undefined,
        `恶意包：${label}（${name}）→ EUNSAFEPATH（${String(r.error).slice(0, 46)}）`)
    }
  }
  // 符号链接条目
  {
    const f = join(tmpRoot, 'evil-link.tgz')
    writeFileSync(f, gzipSync(mkTgzRaw([{ name: 'link.txt', data: Buffer.alloc(0), type: '2' }])))
    const r = await T('mem_restore').execute({ path: f, dryRun: false })
    ok(!!r.error && r.code === 'EUNSAFEPATH' && /不安全的条目（链接）/.test(r.error), `恶意包：符号链接条目被整包拒绝（${String(r.error).slice(0, 40)}）`)
  }
  // 混合包：一个安全文件 + 一个穿越文件 → 整包拒绝，安全文件也不能先落盘
  {
    const f = join(tmpRoot, 'evil-mixed.tgz')
    writeFileSync(f, gzipSync(mkTgzRaw([{ name: 'first-safe.txt', data: Buffer.from('x') }, { name: '../escape.txt', data: Buffer.from('y') }])))
    const r = await T('mem_restore').execute({ path: f, dryRun: false })
    ok(r.code === 'EUNSAFEPATH' && !existsSync(join(dir, 'first-safe.txt')), '恶意包：混合包整包拒绝，先出现的安全条目也不会落盘')
  }
  ok(!existsSync(join(tmpRoot, 'evil.txt')) && !existsSync(join(tmpRoot, 'escape.txt')) && !existsSync(join(tmpRoot, 'b.txt')) &&
    !existsSync(join(dir, 'evil.txt')) && !existsSync(join(dir, 'abs.txt')) && !existsSync(join(dir, 'b.txt')),
  '恶意包：目录外/目录内均没有穿越出来的文件')
  const topUnexpected = readdirSync(tmpRoot, { withFileTypes: true }).filter((e) => e.isFile() && !/^evil-.*\.tgz$/.test(e.name)).map((e) => e.name)
  ok(topUnexpected.length === 0, `恶意包：临时根目录没有多出任何非测试文件（${topUnexpected.join(',') || '无'}）`)

  // 坏包
  const goodTgz = gzipSync(mkTgzRaw([{ name: 'a.txt', data: Buffer.from('hello') }]))
  const bads = {
    rand: Buffer.from('not a tgz at all'),
    trunc: goodTgz.subarray(0, 20),
    magic: Buffer.from([0x1f, 0x8b, 0x00, 0x00]),
    plain: Buffer.from('hello world'),
    // gzip 合法但内部 tar 头校验和被改坏
    badsum: (() => { const raw = Buffer.from(mkTgzRaw([{ name: 'a.txt', data: Buffer.from('hello') }])); raw[10] ^= 0xff; return gzipSync(raw) })(),
    // gzip 合法、tar 截断（只有头没有数据）
    tarcut: gzipSync(mkTgzRaw([{ name: 'a.txt', data: Buffer.from('hello') }]).subarray(0, 514)),
  }
  for (const [k, buf] of Object.entries(bads)) {
    const f = join(tmpRoot, `bad-${k}.tgz`)
    writeFileSync(f, buf)
    const before = listAll(dir).length
    let r = null, threw = null
    try { r = await T('mem_restore').execute({ path: f, dryRun: false }) } catch (e) { threw = e }
    ok(threw === null && !!r.error && r.code === 'EBADARCHIVE' && listAll(dir).length === before,
      `坏包：${k} → 结构化 EBADARCHIVE，不崩、不写任何文件（${String(r && r.error).slice(0, 44)}）`)
  }
  // 不存在的路径 / 非 tgz 后缀 / 空 path
  {
    const r1 = await T('mem_restore').execute({ path: join(tmpRoot, 'nope.tgz'), dryRun: false })
    ok(/找不到备份/.test(r1.error || ''), '坏包：不存在的路径 → 找不到备份')
    const plainFile = join(tmpRoot, 'not-tgz.txt'); writeFileSync(plainFile, 'x', 'utf8')
    const r2 = await T('mem_restore').execute({ path: plainFile, dryRun: false })
    ok(/只接受 \.tgz/.test(r2.error || ''), '坏包：非 .tgz 文件 → 只接受 .tgz/.tar.gz 或目录')
    const r3 = await T('mem_restore').execute({ path: '', dryRun: false })
    ok(/path 为空/.test(r3.error || ''), '坏包：空 path → 清晰错误')
  }
  // 目录备份（手工解出的目录）只允许位于插件自己的 backup/ 下，也走同样的路径校验
  {
    const outside = join(tmpRoot, 'dir-backup-outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'secret.txt'), 'not a backup', 'utf8')
    const rOutside = await T('mem_restore').execute({ path: outside, dryRun: false })
    ok(!!rOutside.error && rOutside.code === 'EOUTSIDEBACKUP' && !existsSync(join(dir, 'secret.txt')),
      '目录备份：backup/ 之外的目录明确拒绝，不吸入文件')
    const src = join(dir, 'backup', 'dir-backup')
    mkdirSync(join(src, 'raw', '2026-12-20'), { recursive: true })
    writeFileSync(join(src, 'raw', '2026-12-20', 'x.jsonl'), '{"rid":"x#1"}\n', 'utf8')
    writeFileSync(join(src, 'ok.txt'), 'from dir', 'utf8')
    const r = await T('mem_restore').execute({ path: src, dryRun: false })
    ok(!r.error && r.added === 2 && existsSync(join(dir, 'ok.txt')) && existsSync(join(dir, 'raw', '2026-12-20', 'x.jsonl')),
      `目录备份：backup/ 内的目录可恢复 ${r.added} 个文件`)
  }
  env.dispose()
}

// ================================================================== 3. PATH 隐患：失败 tar 前置也不能影响备份/恢复
{
  const fakeBin = join(tmpRoot, 'fake-bin')
  mkdirSync(fakeBin, { recursive: true })
  // 一个永远失败的 tar.cmd / tar.bat / tar（无扩展名，给 Git Bash 风格调用用）
  writeFileSync(join(fakeBin, 'tar.cmd'), '@echo off\r\necho fake tar called >&2\r\nexit /b 1\r\n', 'utf8')
  writeFileSync(join(fakeBin, 'tar.bat'), '@echo off\r\necho fake tar called >&2\r\nexit /b 1\r\n', 'utf8')
  const oldPath = process.env.PATH
  process.env.PATH = fakeBin + delimiter + oldPath
  const dir = join(tmpRoot, 'path-safe')
  mkdirSync(dir, { recursive: true })
  const env = makeEnv(dir)
  const T = env.T
  const on = env.handlers.get('session/event')[0]
  on({ id: 'sess-p1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'PATH 测试原话：备份不受系统 tar 影响。' }] } })
  const bk = await T('mem_backup').execute({ label: 'path' })
  ok(!!bk.file && existsSync(bk.file), `PATH：PATH 最前面是失败 tar 时 mem_backup 仍成功（${bk.name}）`)
  const out = join(tmpRoot, 'path-out.tgz'); copyFileSync(bk.file, out)
  const dir2 = join(tmpRoot, 'path-restore'); mkdirSync(dir2, { recursive: true })
  const env2 = makeEnv(dir2)
  const rr = await env2.T('mem_restore').execute({ path: out, dryRun: false })
  ok(!rr.error && rr.added === 1 && listAll(join(dir2, 'raw')).length === 1, `PATH：PATH 最前面是失败 tar 时 mem_restore 仍成功（恢复 raw ${listAll(join(dir2, 'raw')).length} 个文件）`)
  // 产物确实能被系统 tar 列出（bsdtar 在 System32；没有就跳过）
  const bsdtar = 'C:\\Windows\\System32\\tar.exe'
  if (existsSync(bsdtar)) {
    const r = spawnSync(bsdtar, ['-tzf', out], { encoding: 'utf8', env: { ...process.env, PATH: oldPath } })
    ok(r.status === 0 && r.stdout.includes('facts.jsonl') && r.stdout.includes('raw/'), `PATH：备份包可被 Windows bsdtar 正常列出（${r.stdout.trim().split(/\r?\n/).length} 条）`)
  } else {
    ok(true, 'PATH：（本机无 System32\\tar.exe，跳过 bsdtar 交叉验证）')
  }
  process.env.PATH = oldPath
  env.dispose(); env2.dispose()
}

// ================================================================== 4. 坏数据 / 半截写
{
  const dir = join(tmpRoot, 'corrupt')
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  const factsInit = [
    JSON.stringify({ id: 'fa', at: now - 3000, layer: 'L2', text: '有效事实甲：部署端口 9090' }),
    '{"broken":',
    JSON.stringify({ id: 'fb', at: now - 2000, layer: 'L2', text: '有效事实乙：部署端口不要用 8080' }),
    '{"id":"half","text":"半截',
  ].join('\n') // 末尾故意没有换行
  writeFileSync(join(dir, 'facts.jsonl'), factsInit, 'utf8')
  // 新原话会写到 raw/<今天>/，所以“当天目录”必须按运行日期取，不能写死某一天
  const todayRaw = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` })()
  const rawDay = join(dir, 'raw', todayRaw)
  mkdirSync(rawDay, { recursive: true })
  const rawInit = [
    JSON.stringify({ rid: 's1#1', uid: 'u1', at: now - 3000, sid: 's1', who: '用户', text: '原文有效一句：周五交周报' }),
    '{bad json',
    JSON.stringify({ rid: 's1#2', uid: 'u2', at: now - 2000, sid: 's1', who: '用户', text: '原文有效二句：下周一评审' }),
    '{"rid":"s1#3","text":"被截断',
  ].join('\n')
  const rawFile = join(rawDay, 's1.jsonl')
  writeFileSync(rawFile, rawInit, 'utf8')
  const env = makeEnv(dir)
  const T = env.T

  const st = await T('mem_status').execute({})
  ok(st.facts === 2 && st.live === 2 && st.rawCount === 4, `坏数据：启动不崩，mem_status 事实 2 / 有效 2 / 原话行 4（实际 ${st.facts}/${st.live}/${st.rawCount}）`)
  const rc = await T('mem_recall').execute({ query: '部署端口', k: 5 })
  ok(rc.facts.length === 2 && rc.facts.every((f) => f.id === 'fa' || f.id === 'fb'), '坏数据：有效事实 fa/fb 照常返回')
  const rc2 = await T('mem_recall').execute({ query: '周报 评审', k: 5 })
  ok(rc2.raw.some((r) => r.rid === 's1#1') && rc2.raw.some((r) => r.rid === 's1#2'), '坏数据：raw 里有效原话 s1#1/s1#2 可查')
  const rd = await T('mem_read').execute({ ref: 's1#1' })
  ok(rd.found === true, '坏数据：mem_read 读有效原话不崩')

  // 再写一条事实：坏行原样保留（字节前缀不变），新行是合法 JSON
  const n = await T('mem_note').execute({ text: '坏数据之后再写一条事实：新增事实丙' })
  ok(n.ok === true, '坏数据：facts.jsonl 有坏行时仍能写入新事实')
  const fl = readFileSync(join(dir, 'facts.jsonl'), 'utf8')
  ok(fl.startsWith(factsInit + '\n'), '坏数据：再写一条后原文件字节前缀（含坏行、半截行）原样保留')
  const flLines = fl.split('\n').filter(Boolean)
  ok(flLines.length === 5 && JSON.parse(flLines[4]).id === n.id, '坏数据：新增事实单独成行（半截行后先补换行，不粘连）')

  // 再写一条原话：原文轨不被重写，半截行后补换行
  const on = env.handlers.get('session/event')[0]
  on({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '坏数据之后再写一句原话。' }] } })
  const rl = readFileSync(rawFile, 'utf8')
  ok(rl.startsWith(rawInit + '\n'), '坏数据：raw 再写后原文件字节前缀（含坏行、截断行）原样保留，未被悄悄重写')
  const rlLines = rl.split('\n').filter(Boolean)
  ok(rlLines.length === 5 && JSON.parse(rlLines[4]).text === '坏数据之后再写一句原话。', '坏数据：新原话单独成行可解析（半截行后补换行）')
  const rc3 = await T('mem_recall').execute({ query: '再写一句', k: 5 })
  ok(rc3.raw.some((r) => String(r.text).includes('再写一句')), '坏数据：新写的原话可被 mem_recall 搜到')

  // reflect commit 整表覆写：坏行仍在
  const c = await T('mem_reflect').execute({ action: 'commit', decisions: [{ keep: 'fa', drop: 'fb' }] })
  ok(c.ok === true, '坏数据：mem_reflect commit 在含坏行的 facts.jsonl 上正常完成')
  const fl2 = readFileSync(join(dir, 'facts.jsonl'), 'utf8')
  ok(fl2.includes('{"broken":') && fl2.includes('{"id":"half","text":"半截'), '坏数据：reflect commit 覆写后坏行/半截行仍在（不丢原始字节）')
  const after = await T('mem_status').execute({})
  ok(after.facts === 3 && after.live === 2 && after.superseded === 1, `坏数据：commit 后事实 3 / 有效 2 / 被取代 1（实际 ${after.facts}/${after.live}/${after.superseded}）`)
  env.dispose()

  // 重新加载（重启）后仍不崩
  const env2 = makeEnv(dir)
  const st2 = await env2.T('mem_status').execute({})
  ok(st2.facts === 3 && st2.live === 2, '坏数据：重启加载含坏行的目录不崩，计数仍正确')
  env2.dispose()
}

// ================================================================== 5. 不可写
{
  const dir = join(tmpRoot, 'nowrite')
  mkdirSync(dir, { recursive: true })
  const env = makeEnv(dir)
  const T = env.T
  const on = env.handlers.get('session/event')[0]
  on({ id: 'sess-nw-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '不可写测试原话：只读也要能用。' }] } })
  await T('mem_note').execute({ text: '不可写测试原有事实：只读也能查到' })
  const moved = dir + '-moved'
  renameSync(dir, moved)
  writeFileSync(dir, 'not a dir', 'utf8') // 数据目录被同名文件占位

  const st = await T('mem_status').execute({})
  ok(st.dirWritable === false && st.dirError.length > 0, `不可写：mem_status 报告 dirWritable=false（${st.dirError.slice(0, 24)}…）`)
  ok(st.facts === 1 && st.live === 1, `不可写：已加载进内存的事实仍可读（facts ${st.facts}）`)
  const rc = await T('mem_recall').execute({ query: '只读也要能用', k: 5 })
  ok(rc.facts.length >= 1, `不可写：只读 mem_recall 仍返回内存里的事实 ${rc.facts.length} 条（raw 轨按需读盘，目录不可读时为 ${rc.raw.length} 条，不崩）`)
  const gl = await T('mem_glance').execute({ text: '不可写测试', k: 3 })
  ok(Array.isArray(gl.rows), '不可写：mem_glance 不崩')
  const rd = await T('mem_read').execute({ ref: 'sess-nw-1#1' })
  ok(rd.found === false && typeof rd === 'object', '不可写：mem_read 读不到原文时返回 found:false 不崩')

  const imp = join(tmpRoot, 'imp-nw.jsonl')
  writeFileSync(imp, JSON.stringify({ at: Date.now(), who: '用户', text: '不可写导入' }) + '\n', 'utf8')
  const writes = {
    note: await T('mem_note').execute({ text: '写不进去的事实：目录被占位' }),
    diary: await T('mem_diary').execute({ text: '写不进去的日记' }),
    exp: await T('mem_exp').execute({ text: '写不进去的经验', when: 'x', slug: 'nw' }),
    intend: await T('mem_intend').execute({ text: '写不进去的线索' }),
    mark: await T('mem_mark').execute({ text: '写不进去的里程碑' }),
    letter: await T('mem_letter').execute({ title: 'x', body: '写不进去的信' }),
    mood: await T('mem_mood').execute({ tag: '感谢' }),
    export: await T('mem_export').execute({}),
    backup: await T('mem_backup').execute({}),
    import: await T('mem_import').execute({ path: imp }),
  }
  const fmt = {
    note: (v) => v.ok === false && /写不进去/.test(v.reason || ''),
    diary: (v) => /写不进去/.test(v.error || ''),
    exp: (v) => /写不进去/.test(v.error || ''),
    intend: (v) => /写不进去/.test(v.error || ''),
    mark: (v) => /写不进去/.test(v.error || ''),
    letter: (v) => /写不进去/.test(v.error || ''),
    mood: (v) => /写不进去/.test(v.error || ''),
    export: (v) => /写不进去/.test(v.error || ''),
    backup: (v) => /不可写/.test(v.error || ''),
    import: (v) => /写不进去/.test(v.error || ''),
  }
  for (const [k, v] of Object.entries(writes)) {
    ok(fmt[k](v) && !!v.error || fmt[k](v), `不可写：${k} 返回结构化错误（${String(v.error || v.reason).slice(0, 40)}）`)
  }
  ok(!listAll(moved).some((f) => /\.tmp-/.test(f)), '不可写：失败写操作在旧目录里不留 .tmp- 半截文件')

  rmSync(dir, { force: true })
  renameSync(moved, dir)

  // 备份目录被同名文件占位
  writeFileSync(join(dir, 'backup'), 'file', 'utf8')
  const bk = await T('mem_backup').execute({})
  ok(bk.error === '备份目录不可写（被同名文件占用）', `不可写：备份目录被同名文件占位 → 清晰错误（${bk.error}）`)
  rmSync(join(dir, 'backup'), { force: true })

  // 单文件只读：facts.jsonl 只读 → mem_note {ok:false}，内存不涨；raw 只读 → 记 warn 不崩
  const flFile = join(dir, 'facts.jsonl')
  chmodSync(flFile, 0o444)
  const nro = await T('mem_note').execute({ text: '只读文件上尝试写事实：应当失败' })
  ok(nro.ok === false && /事实轨写不进去/.test(nro.reason || ''), `不可写：facts.jsonl 只读时 mem_note 返回 ok:false（${nro.reason}）`)
  const stAfter = await T('mem_status').execute({})
  ok(stAfter.facts === 1, `不可写：写失败后内存事实数不变（${stAfter.facts}）`)
  chmodSync(flFile, 0o666)
  const rawDay = readdirSync(join(dir, 'raw'))[0]
  const rawFile = join(dir, 'raw', rawDay, 'sess-nw-1.jsonl')
  chmodSync(rawFile, 0o444)
  const warnBefore = env.warns.length
  on({ id: 'sess-nw-1' }, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '原文轨只读时再写一句，应当只记 warn。' }] } })
  ok(env.warns.length > warnBefore && env.warns.some((w) => /原文轨写入失败/.test(w)), `不可写：raw 只读时记 warn「原文轨写入失败」不崩（${env.warns.slice(-1)[0]?.slice(0, 40)}）`)
  chmodSync(rawFile, 0o666)
  ok(!listAll(dir).some((f) => /\.tmp-/.test(f)), '不可写：整个过程中没有留下 .tmp- 残留')
  env.dispose()
}

// ================================================================== 6. 并发
{
  const dir = join(tmpRoot, 'concurrent')
  mkdirSync(dir, { recursive: true })
  const env = makeEnv(dir)
  const T = env.T
  const WORDS = ['苹果', '河流', '灯塔', '沙漠', '雪山', '港口', '森林', '草原', '铁路', '桥梁', '稻田', '风筝', '陶罐', '竹笛', '木船', '石碑', '铜钟', '纸伞', '油灯', '罗盘', '茶叶', '蜂蜜', '墨水', '剪刀', '画笔', '信封', '地图', '钥匙', '钟表', '雨靴']
  const res = await Promise.all(Array.from({ length: 40 }, (_, i) => T('mem_note').execute({
    text: `单进程并发事实第${i}号：${WORDS[i % 30]}和${WORDS[(i * 7 + 3) % 30]}要在第${i + 1}个工作日前处理完`,
  })))
  const okN = res.filter((r) => r.ok).length
  const ids = new Set(res.filter((r) => r.ok).map((r) => r.id))
  const fl = readFileSync(join(dir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean)
  const allJson = fl.every((l) => { try { JSON.parse(l); return true } catch { return false } })
  ok(okN === 40 && ids.size === 40, `并发：单进程 40 条 mem_note 全部成功且 id 唯一（ok ${okN} / unique ${ids.size}）`)
  ok(fl.length === 40 && allJson, `并发：facts.jsonl 恰好 40 行且全为合法 JSON（${fl.length} 行）`)
  ok(leftovers(dir).length === 0, `并发：无 .tmp-/.memory-tracks.lock 残留（${leftovers(dir).join(',') || '无'}）`)

  const dres = await Promise.all(Array.from({ length: 20 }, (_, i) => T('mem_diary').execute({ text: `并发日记第 ${i} 段` })))
  const df = readFileSync(dres[0].file, 'utf8')
  const counts = dres.map((r) => r.count).sort((a, b) => a - b).join(',')
  ok(dres.filter((r) => !r.error).length === 20 && (df.match(/^## /gm) || []).length === 20 &&
    counts === Array.from({ length: 20 }, (_, i) => i + 1).join(','),
  `并发：20 段日记全部写入，序号 1..20 不重不漏（${(df.match(/^## /gm) || []).length} 段）`)
  env.dispose()

  // 跨进程：3 个 worker 各 25 条事实 + 20 条原话，交替写同一目录
  const cdir = join(tmpRoot, 'cross-proc')
  mkdirSync(cdir, { recursive: true })
  const N = 3, NOTES = 25, RAWS = 20
  const runWorker = (id, port) => new Promise((resolve) => {
    const p = spawn(process.execPath, [join(HERE, '_worker.mjs'), cdir, String(id), String(NOTES), String(RAWS), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => resolve({ id, code, out, err }))
  })
  const wres = await Promise.all(Array.from({ length: N }, (_, i) => runWorker(i + 1, nextPort())))
  const parsedW = wres.map((r) => { try { return JSON.parse(r.out.trim().split('\n').pop()) } catch { return null } })
  ok(wres.every((r) => r.code === 0 && r.err.trim() === '') && parsedW.every((j) => j && j.failNote === 0),
    `并发：3 个进程 worker 正常退出且无失败（${parsedW.map((j) => j?.noteIds?.length).join('/')}）`)
  const cfl = readFileSync(join(cdir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean)
  const cids = new Set(); let cbad = 0
  for (const l of cfl) { try { cids.add(JSON.parse(l).id) } catch { cbad++ } }
  ok(cfl.length === N * NOTES && cids.size === N * NOTES && cbad === 0,
    `并发：跨进程 facts.jsonl ${cfl.length} 行 / ${cids.size} 唯一 id / ${cbad} 坏行（期望 ${N * NOTES}）`)
  let rawLines = 0, rawBad = 0
  for (const d of readdirSync(join(cdir, 'raw'))) for (const f of readdirSync(join(cdir, 'raw', d))) {
    for (const l of readFileSync(join(cdir, 'raw', d, f), 'utf8').split('\n').filter(Boolean)) { rawLines++; try { JSON.parse(l) } catch { rawBad++ } }
  }
  ok(rawLines === N * RAWS && rawBad === 0, `并发：跨进程 raw ${rawLines} 行 / ${rawBad} 坏行（期望 ${N * RAWS}）`)
  ok(leftovers(cdir).length === 0 && parsedW.every((j) => j && (j.warns || []).length === 0),
    `并发：跨进程无锁/tmp 残留、无写入 warn（${leftovers(cdir).join(',') || '无'}）`)
}

// ================================================================== 7. 卸载 / 重装（隔离 DSH_HOME）
{
  // 本机可用的 DSH CLI（候选：环境变量 → 临时烟雾测试目录）；找不到就退化为结构断言
  const cliCandidates = [
    process.env.DSH_CLI_BIN,
    join(tmpdir(), 'dsh-cli', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  ].filter(Boolean)
  const cli = cliCandidates.find((p) => existsSync(p))
  const pnpmCandidates = [
    process.env.DSH_PNPM_CJS,
    join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'),
  ].filter(Boolean)
  const pnpmCjs = pnpmCandidates.find((p) => existsSync(p))

  // 模拟用户数据目录（真实策略：数据在 ~/.dsh/memory-tracks，不在 profile 里）
  const dataDir = join(tmpRoot, 'home-sim', '.dsh', 'memory-tracks')
  mkdirSync(dataDir, { recursive: true })
  const e0 = makeEnv(dataDir)
  const note = await e0.T('mem_note').execute({ text: '卸载重装测试：这条事实要跨卸载保留' })
  e0.dispose()
  const dataBefore = sha(readFileSync(join(dataDir, 'facts.jsonl')))

  if (cli && pnpmCjs) {
    // 在临时目录里造 pnpm.cmd / node.cmd shim（DSH CLI 用 PATH 找 pnpm）
    const shim = join(tmpRoot, 'shim-bin')
    mkdirSync(shim, { recursive: true })
    writeFileSync(join(shim, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "${pnpmCjs}" %*\r\n`, 'utf8')
    writeFileSync(join(shim, 'node.cmd'), `@echo off\r\n"${process.execPath}" %*\r\n`, 'utf8')
    const home = join(tmpRoot, 'dsh-home')
    mkdirSync(home, { recursive: true })
    const envVars = { ...process.env, DSH_HOME: home, PATH: shim + delimiter + dirname(process.execPath) + delimiter + process.env.PATH }
    const dsh = (...args) => spawnSync(process.execPath, [cli, 'plugin', '--profile', 'p', ...args], { encoding: 'utf8', env: envVars, timeout: 90000 })
    const pkgFile = join(home, 'profiles', 'p', 'package.json')
    const readPkg = () => JSON.parse(readFileSync(pkgFile, 'utf8'))
    const repoLink = 'link:' + REPO.replace(/\\/g, '/')

    const r1 = dsh('add', repoLink)
    let pkg = existsSync(pkgFile) ? readPkg() : null
    ok(r1.status === 0 && pkg && pkg.dependencies['dsh-memory-tracks'] && pkg.dsh.profile.bundles.includes('dsh-memory-tracks'),
      `卸载重装：link: 工作区 add 进隔离 profile（bundles ${pkg?.dsh?.profile?.bundles?.join(',')}）`)

    // 第二个插件（无 dsh.bundle，作为普通依赖），验证卸载本插件不影响它
    const other = join(tmpRoot, 'other-plugin')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'other-plugin-probe', version: '1.0.0', type: 'module', main: 'index.js' }), 'utf8')
    writeFileSync(join(other, 'index.js'), 'export default {}\n', 'utf8')
    const r2 = dsh('add', 'link:' + other.replace(/\\/g, '/'))
    pkg = readPkg()
    const otherDep = pkg.dependencies['other-plugin-probe']
    ok(r2.status === 0 && !!otherDep, '卸载重装：再加一个无关插件 other-plugin-probe 成功')

    const r3 = dsh('remove', 'dsh-memory-tracks')
    pkg = readPkg()
    ok(r3.status === 0 && !pkg.dependencies['dsh-memory-tracks'] && !pkg.dsh.profile.bundles.includes('dsh-memory-tracks'),
      `卸载重装：remove 后本插件从 dependencies 与 bundles 移除（bundles ${pkg.dsh.profile.bundles.join(',')}）`)
    ok(pkg.dependencies['other-plugin-probe'] === otherDep && pkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-base'),
      '卸载重装：其它插件依赖与 dsh-base 完全不受影响')
    ok(!listAll(join(home, 'profiles')).some((f) => f.includes('memory-tracks') && !f.startsWith('p/node_modules')),
      '卸载重装：profile 目录里没有用户数据目录（数据不在 profile 内）')

    const r4 = dsh('add', repoLink)
    pkg = readPkg()
    ok(r4.status === 0 && pkg.dependencies['dsh-memory-tracks'] === repoLink && pkg.dsh.profile.bundles.includes('dsh-memory-tracks'),
      '卸载重装：re-add 后恢复依赖与 bundle 条目')
    ok(pkg.dependencies['other-plugin-probe'] === otherDep, '卸载重装：re-add 后其它插件仍保留')
  } else {
    ok(true, `卸载重装：（本机未找到 DSH CLI 或 pnpm，跳过真实 CLI 步骤；cli=${cli || '无'} pnpm=${pnpmCjs || '无'}）`)
    // 仍校验插件源码不引用 profile 目录、默认数据目录在 ~/.dsh/memory-tracks
    const src = readFileSync(join(REPO, 'index.js'), 'utf8')
    ok(/join\(homedir\(\),\s*'\.dsh',\s*'memory-tracks'\)/.test(src) && !/profiles/.test(src.slice(0, 200000)),
      '卸载重装：默认数据目录为 ~/.dsh/memory-tracks，插件不读写 profiles/ 目录')
  }
  // 重装后同一数据目录数据仍在（数据目录由用户保留，重装找回）
  const e1 = makeEnv(dataDir)
  const rc = await e1.T('mem_recall').execute({ query: '跨卸载保留', k: 5 })
  ok(rc.facts.some((f) => f.id === note.id) && sha(readFileSync(join(dataDir, 'facts.jsonl'))) === dataBefore,
    '卸载重装：重装后同一数据目录仍找回原事实（字节不变）')
  e1.dispose()
}

// ================================================================== 8. archive.mjs 回归（PAX 负数长度与截断包处理）
{
  // 8.1 PAX size 为负数/非法值时必须快速抛错，不能死循环挂死
  const paxRec = (key, value) => {
    const body = `${key}=${value}\n`
    let len = Buffer.byteLength(body) + 1
    for (;;) { const x = `${len} ${body}`; const bl = Buffer.byteLength(x); if (bl === len) return x; len = bl }
  }
  const mkRaw = (parts) => {
    const out = []
    for (const { name, data, type = '0' } of parts) {
      const h = Buffer.alloc(512)
      h.write(name, 0, 100, 'utf8')
      h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116)
      h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
      h.write('00000000000\0', 136)
      h.fill(0x20, 148, 156); h[156] = type.charCodeAt(0); h.write('ustar', 257); h.write('00', 263)
      let sum = 0; for (let i = 0; i < 512; i++) sum += h[i]
      h.write(sum.toString(8).padStart(7, '0') + '\0', 148)
      out.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
    }
    out.push(Buffer.alloc(1024))
    return Buffer.concat(out)
  }
  const makePaxBadSize = (badVal) => {
    const paxData = Buffer.from(paxRec('size', badVal), 'utf8')
    return gzipSync(mkRaw([
      { name: 'PaxHeaders/a.txt', data: paxData, type: 'x' },
      { name: 'a.txt', data: Buffer.from('hello'), type: '0' },
    ]))
  }
  // 用子进程 + 10s 超时验证「不挂死」：老代码会在这里死循环，子进程超时被 kill
  const probeInChild = (tgzFile) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { readTgzFile } from ${JSON.stringify(new URL('../lib/archive.mjs', import.meta.url).href)}; ` +
    `try { readTgzFile(process.argv[1]); console.log('NOERROR') } catch (e) { console.log('ERR:' + e.message) }`,
    tgzFile], { encoding: 'utf8', timeout: 10000 })
  for (const [badVal, label] of [['-1024', '负数'], ['1.5', '小数'], ['+5', '带正号'], ['99999999999999999999', '超出安全整数'], ['0x10', '十六进制']]) {
    const f = join(tmpRoot, `pax-badsize-${Math.random().toString(36).slice(2, 6)}.tgz`)
    writeFileSync(f, makePaxBadSize(badVal))
    const r = probeInChild(f)
    ok(r.status === 0 && /^ERR:坏 PAX 扩展头/.test(String(r.stdout).trim()) && !String(r.stdout).includes('NOERROR'),
      `archive 回归：PAX size ${label}（${badVal}）快速抛「坏 PAX 扩展头」不死循环（${String(r.stdout).trim().slice(0, 40)}${r.error ? ' / ' + String(r.error.message).slice(0, 30) : ''}）`)
  }
  // 经 mem_restore 走一遍：返回结构化 EBADARCHIVE，不崩不挂
  {
    const dir = join(tmpRoot, 'pax-bad-restore')
    mkdirSync(dir, { recursive: true })
    const env = makeEnv(dir)
    const f = join(tmpRoot, 'pax-badsize-restore.tgz')
    writeFileSync(f, makePaxBadSize('-1024'))
    const before = listAll(dir)
    const t0 = Date.now()
    const r = await env.T('mem_restore').execute({ path: f, dryRun: false })
    const ms = Date.now() - t0
    const after = listAll(dir)
    ok(!!r.error && r.code === 'EBADARCHIVE' && ms < 5000 && JSON.stringify(after) === JSON.stringify(before) && !existsSync(join(dir, 'a.txt')),
      `archive 回归：mem_restore 收到负 PAX size 包 → EBADARCHIVE，${ms}ms 内返回、不写文件`)
    env.dispose()
  }
  // 正常 PAX size（与头里一致）仍可读：保证校验没有误伤合法包
  {
    const data = Buffer.from('hello pax')
    const f = join(tmpRoot, 'pax-goodsize.tgz')
    writeFileSync(f, gzipSync(mkRaw([
      { name: 'PaxHeaders/g.txt', data: Buffer.from(paxRec('size', String(data.length)), 'utf8'), type: 'x' },
      { name: 'g.txt', data, type: '0' },
    ])))
    let entries = null, err = null
    try { entries = readTgzFile(f) } catch (e) { err = e }
    ok(!err && entries.length === 1 && entries[0].rel === 'g.txt' && entries[0].data.toString() === 'hello pax',
      `archive 回归：合法 PAX size（${data.length}）照常解析（${err ? err.message : entries?.[0]?.data?.toString()}）`)
  }

  // 8.2 备份期间文件变长：只保留 stat 时刻的前 st.size 字节，不截断/不错位
  {
    const growDir = join(tmpRoot, 'grow')
    mkdirSync(growDir, { recursive: true })
    const file = join(growDir, 'grow.bin')
    const INIT = 1024 * 1024 + 123 // 非 512 整数倍，顺带验证 padding
    const initBuf = Buffer.alloc(INIT)
    for (let i = 0; i < INIT; i++) initBuf[i] = (i * 31 + 7) & 0xff
    writeFileSync(file, initBuf)
    const extra = Buffer.alloc(4096, 0x5a)
    const out = join(tmpRoot, 'grow.tgz')
    // 确定性钩子：writeTgz 已 stat 完文件大小之后、开始读流之前，把文件追加 4096 字节（模拟备份期间被追加）
    let hookCalled = 0
    await writeTgz(out, [{ full: file, rel: 'grow.bin' }], {
      createReadStream(full) {
        hookCalled++
        appendFileSync(full, extra)
        return createReadStream(full)
      },
    })
    ok(hookCalled === 1 && statSync(file).size === INIT + 4096, `archive 回归：钩子在读流前把文件追加到 ${INIT + 4096} 字节（原 ${INIT}）`)
    let entries = null, err = null
    try { entries = readTgzFile(out) } catch (e) { err = e }
    ok(!err && entries.length === 1 && entries[0].rel === 'grow.bin', `archive 回归：文件读流期间变长，生成的包仍可正常解析（${err ? err.message : 'ok'}）`)
    ok(entries && entries[0].data.length === INIT, `archive 回归：归档条目大小等于 stat 时刻的 ${INIT} 字节（实际 ${entries?.[0]?.data?.length}）`)
    ok(entries && entries[0].data.equals(initBuf), 'archive 回归：归档内容恰为 stat 时刻的前缀（逐字节相等，追加的 4096 字节被截掉）')
    // 不传钩子的默认路径也照常工作
    const out2 = join(tmpRoot, 'grow-default.tgz')
    await writeTgz(out2, [{ full: file, rel: 'grow.bin' }])
    let e2 = null
    try { e2 = readTgzFile(out2) } catch (e) { err = e }
    ok(Array.isArray(e2) && e2.length === 1 && e2[0].data.length === statSync(file).size && e2[0].data.equals(readFileSync(file)),
      `archive 回归：默认 writeTgz（不传钩子）行为不变，读回完整 ${statSync(file).size} 字节`)
  }
  // 8.3 文件读流期间被截短：补零到 stat 时刻大小，tar 仍可解析
  {
    const shrinkDir = join(tmpRoot, 'shrink')
    mkdirSync(shrinkDir, { recursive: true })
    const file = join(shrinkDir, 'shrink.bin')
    writeFileSync(file, Buffer.alloc(9000, 0x41))
    const out = join(tmpRoot, 'shrink.tgz')
    await writeTgz(out, [{ full: file, rel: 'shrink.bin' }], {
      createReadStream(full) {
        truncateSync(full, 100) // 模拟备份期间文件被截短
        return createReadStream(full)
      },
    })
    let entries = null, err = null
    try { entries = readTgzFile(out) } catch (e) { err = e }
    ok(!err && entries.length === 1 && entries[0].data.length === 9000 && entries[0].data.subarray(0, 100).equals(Buffer.alloc(100, 0x41)),
      `archive 回归：读流期间文件变短仍按声明大小补零可解析（${err ? err.message : entries?.[0]?.data?.length} 字节）`)
  }
}

try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
