/**
 * OS 保护密钥存储（Windows DPAPI CurrentUser）真实集成测试 — node:test。
 * 不联网、不用真实 Key、不碰真实配置目录（全部临时目录）。
 * 覆盖：
 *   J1 真实 DPAPI Protect→Unprotect roundtrip；错误熵/篡改/截断拒绝；错误信息不含秘密；记录耗时
 *   J2 存储：v2 封装（enc=os-dpapi）落盘扫描不含明文/base64(明文)/固定密钥；status/public 不泄密
 *   J3 密文篡改 / 截断 / 换绑定（provider 或 Base URL）拒绝；不降级明文、不借用旧 Key
 *   J4 旧版明文（有 keyBind）迁移成功；迁移失败回滚（旧文件字节不变、无临时残留、无两份）
 *   J5 unsupported 分支（仅注入模拟）：拒绝持久保存 Key、不落明文；无 Key 设置仍可保存；旧明文不信任
 *   J6 allowPlain 仅显式诊断：默认关闭；显式开启时如实标注
 *   J7 并发保存原子性（worker_threads 同时写同一目录）：最终文件合法 JSON 且可解
 *   J8 旧版 v1.2 safeStorage 裸密文 → v2 载荷自动重加密
 *   J9 工作台 API：storage/label 透出；unsupported 下保存 Key 被拒但 test 可用本次输入 Key（不落盘）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createNet } from 'node:net'
import { createDpapi } from '../lib/os-dpapi.mjs'
import {
  createDistillStore, resolveDistillRuntime, publicDistillState, storageLabel,
} from '../lib/distill-secrets.mjs'
import { apply } from '../index.js'

const IS_WIN = process.platform === 'win32'
const SECRET = 'sk-test-DPAPI-1234567890abcdef'
const SECRET2 = 'sk-test-DPAPI-REPLACED-0987654321zyxwv'
const tmpRoot = mkdtempSync(join(tmpdir(), 'distill-dpapi-test-'))
test.after(() => { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ } })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD_PORTS = new Set([19, 20, 21, 22, 23, 25, 42, 43, 53, 67, 68, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 163, 165, 167, 170, 171, 172, 173, 175, 177, 179, 181, 183, 184, 186, 187, 189, 191, 192, 193, 194, 195, 197, 199, 389, 419, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])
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

/** 扫描目录下所有文件：是否含明文 / base64(明文) / 十六进制(明文)。 */
function scanDir(root, secret) {
  const hits = []
  const b64 = Buffer.from(secret).toString('base64')
  const hex = Buffer.from(secret).toString('hex')
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      let st
      try { st = readFileSync(p) } catch { continue }
      const txt = st.toString('utf8')
      if (txt.includes(secret)) hits.push('plain:' + n)
      if (txt.includes(b64)) hits.push('base64:' + n)
      if (txt.includes(hex)) hits.push('hex:' + n)
    }
  }
  walk(root)
  return hits
}

// ─────────────────────────────────────────────────────────────── J1
test('J1 真实 DPAPI：Protect→Unprotect roundtrip；错误熵/篡改/截断拒绝；错误不泄密；记录耗时', { skip: !IS_WIN ? '仅 Windows 有 DPAPI' : false }, () => {
  const dp = createDpapi({ timeoutMs: 20000 })
  const ent = createHash('sha256').update('bind-A').digest()
  const msg = Buffer.from('dpapi-roundtrip-' + randomBytes(8).toString('hex'), 'utf8')
  const t0 = Date.now()
  const ct = dp.protect(msg, ent)
  const tProtect = Date.now() - t0
  assert.ok(Buffer.isBuffer(ct) && ct.length > 100, '密文非空且为 DPAPI blob')
  assert.equal(ct.includes(msg), false, '密文不含明文')
  const t1 = Date.now()
  const pt = dp.unprotect(ct, ent)
  const tUnprotect = Date.now() - t1
  assert.equal(pt.equals(msg), true, 'roundtrip 一致')
  // 记录耗时（在后续失败调用之前取快照）
  const stats0 = dp.stats()
  assert.equal(stats0.protectCalls, 1)
  assert.equal(stats0.unprotectCalls, 1)
  assert.ok(stats0.lastProtectMs > 0 && stats0.lastProtectMs <= tProtect + 5, '记录 protect 耗时')
  assert.ok(stats0.lastUnprotectMs > 0 && stats0.lastUnprotectMs <= tUnprotect + 5, '记录 unprotect 耗时')
  console.log(`[perf] DPAPI protect=${tProtect}ms unprotect=${tUnprotect}ms`)
  assert.ok(tProtect < 15000 && tUnprotect < 15000, '单次调用在 15s 内完成')
  // 错误熵（换目标）→ 拒绝
  const ent2 = createHash('sha256').update('bind-B').digest()
  assert.throws(() => dp.unprotect(ct, ent2), (e) => e.code === 'dpapi_failed' && !String(e.message).includes(msg.toString('utf8')))
  // 篡改密文中间一个字节 → 拒绝
  const bad = Buffer.from(ct); bad[Math.floor(bad.length / 2)] ^= 0xff
  assert.throws(() => dp.unprotect(bad, ent), (e) => e.code === 'dpapi_failed')
  // 截断 → 拒绝
  assert.throws(() => dp.unprotect(ct.subarray(0, 20), ent), (e) => e.code === 'dpapi_failed')
  // 空输入 → 拒绝（不发子进程）
  assert.throws(() => dp.protect(Buffer.alloc(0), ent), (e) => e.code === 'dpapi_bad_input')
  // 超时设置合理（<= 15s 默认）且本次耗时远小于超时
  assert.equal(dp.timeoutMs, 20000)
  assert.ok(dp.stats().unprotectCalls >= 4, '失败调用也计入统计')
})

// ─────────────────────────────────────────────────────────────── J2
test('J2 存储：v2 封装 enc=os-dpapi；落盘扫描不含明文/base64/hex；status/public 不泄密', { skip: !IS_WIN ? '仅 Windows 有 DPAPI' : false }, () => {
  const dir = join(tmpRoot, 'j2'); mkdirSync(dir, { recursive: true })
  const store = createDistillStore({ dir, platform: 'win32' })
  assert.equal(store.storageType, 'os-dpapi')
  assert.equal(store.storageLabel, storageLabel('os-dpapi'))
  assert.match(store.storageLabel, /DPAPI/)
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.example.com/v1', key: SECRET })
  const rawTxt = readFileSync(store.file, 'utf8')
  const raw = JSON.parse(rawTxt)
  assert.equal(raw.version, 2)
  assert.equal(raw.key.enc, 'os-dpapi')
  assert.ok(raw.key.value.length > 100, '密文是 base64 DPAPI blob')
  assert.deepEqual(raw.keyBind, { provider: 'openai', baseUrl: 'https://api.example.com/v1' })
  assert.deepEqual(scanDir(dir, SECRET), [], '落盘扫描无明文/base64/hex')
  // 不含可逆固定密钥（固定 key/iv/secret 字段）
  assert.equal(/"(fixedKey|secretKey|iv|keyHex|plainKey)"/i.test(rawTxt), false)
  assert.equal(store.storedKey(), SECRET)
  // 重启（新实例）可解
  const store2 = createDistillStore({ dir, platform: 'win32' })
  assert.equal(store2.storedKey(), SECRET)
  const st = store2.status()
  assert.equal(st.storage, 'os-dpapi')
  assert.equal(st.storageProtected, true)
  assert.equal(st.hasKey, true)
  assert.equal(st.keyTail, '••••cdef')
  assert.equal(st.keyUnreadable, false)
  const pub = publicDistillState(resolveDistillRuntime({ store: store2, cfg: {}, env: {} }), { cfg: {}, store: store2 })
  assert.equal(pub.storage, 'os-dpapi')
  assert.match(pub.storageLabel, /DPAPI/)
  assert.equal(pub.storageProtected, true)
  const dump = JSON.stringify(st) + JSON.stringify(pub)
  assert.equal(dump.includes(SECRET), false)
  assert.equal(dump.includes(Buffer.from(SECRET).toString('base64')), false)
  assert.equal(dump.includes(raw.key.value.slice(0, 40)), false, '状态/API 不返回密文')
  // 同目标留空保存不覆盖；换目标清 Key 且旧密文不在文件
  const oldVal = raw.key.value
  store2.save({ model: 'gpt-4o' })
  assert.equal(store2.storedKey(), SECRET)
  const s = store2.save({ provider: 'dashscope', model: 'qwen-max' })
  assert.equal(s.keyCleared, 'target_changed')
  assert.equal(readFileSync(store.file, 'utf8').includes(oldVal), false, '旧密文已移除')
  assert.equal(JSON.parse(readFileSync(store.file, 'utf8')).key, null)
  assert.equal(store2.clearKey().cleared, false, '清除幂等')
})

// ─────────────────────────────────────────────────────────────── J3
test('J3 篡改 / 截断 / 换绑定：拒绝解密、不降级明文、不借用旧 Key', { skip: !IS_WIN ? '仅 Windows 有 DPAPI' : false }, () => {
  const dir = join(tmpRoot, 'j3'); mkdirSync(dir, { recursive: true })
  const store = createDistillStore({ dir, platform: 'win32' })
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.example.com/v1', key: SECRET })
  const good = JSON.parse(readFileSync(store.file, 'utf8'))
  const writeVariant = (name, mut) => {
    const d = join(tmpRoot, name); mkdirSync(d, { recursive: true })
    const o = JSON.parse(JSON.stringify(good)); mut(o)
    writeFileSync(join(d, 'distill.json'), JSON.stringify(o, null, 2), 'utf8')
    return createDistillStore({ dir: d, platform: 'win32' })
  }
  const check = (st, label, expectEnv = 'sk-env-OAI-0001') => {
    assert.equal(st.storedKey(), '', label + '：解密被拒')
    const s = st.status()
    assert.equal(s.keyUnreadable, true, label + '：status 标记不可解密')
    assert.ok(s.keyError && !s.keyError.includes(SECRET), label + '：错误不含秘密')
    assert.equal(s.hasKey, true, label + '：密文记录仍在（不悄悄清空/降级）')
    const rt = resolveDistillRuntime({ store: st, cfg: {}, env: { OPENAI_API_KEY: 'sk-env-OAI-0001', DASHSCOPE_API_KEY: 'sk-env-DASH-0001' } })
    assert.equal(rt.key, expectEnv, label + '：按当前 provider 回退 env，不用旧密文')
    assert.equal(rt.keyUnreadable, true)
    assert.equal(JSON.stringify(st.status()).includes(SECRET), false)
  }
  // 篡改密文
  check(writeVariant('j3-tamper', (o) => { const v = o.key.value; o.key.value = v.slice(0, 30) + (v[30] === 'A' ? 'B' : 'A') + v.slice(31) }), '篡改密文')
  // 截断密文
  check(writeVariant('j3-trunc', (o) => { o.key.value = o.key.value.slice(0, 60) }), '截断密文')
  // 换绑定：改 keyBind.baseUrl（把 A 目标的密文塞给 B 目标复用）
  check(writeVariant('j3-rebind-url', (o) => { o.keyBind = { provider: 'openai', baseUrl: 'https://other.example.com/v1' }; o.baseUrl = 'https://other.example.com/v1' }), '换 Base URL 复用')
  // 换绑定：改 provider
  check(writeVariant('j3-rebind-prov', (o) => { o.keyBind = { provider: 'dashscope', baseUrl: 'https://api.example.com/v1' }; o.provider = 'dashscope' }), '换 provider 复用', 'sk-env-DASH-0001')
  // 非 base64 垃圾
  check(writeVariant('j3-garbage', (o) => { o.key.value = '!!!not-base64!!!' }), '非法密文')
})

// ─────────────────────────────────────────────────────────────── J4
test('J4 旧版明文（有 keyBind）迁移：成功原子升级；失败回滚旧文件字节不变、无临时残留', { skip: !IS_WIN ? '仅 Windows 有 DPAPI' : false }, () => {
  const legacy = (dir) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'distill.json'), JSON.stringify({
      version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '',
      key: { enc: 'plain', value: SECRET }, keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      keyUpdatedAt: 1, autoDistill: null, distillDaily: null, updatedAt: 1,
    }, null, 2) + '\n', 'utf8')
  }
  // 成功：create 后（不手动 migrate）旧明文仍可用但标记 keyPlain；migrate() 后升级为 os-dpapi 且文件无明文
  const d1 = join(tmpRoot, 'j4-ok'); legacy(d1)
  const st1 = createDistillStore({ dir: d1, platform: 'win32' })
  assert.equal(st1.status().keyPlain, true)
  assert.equal(st1.storedKey(), SECRET)
  const mr = st1.migrate()
  assert.equal(mr.migrated, true); assert.equal(mr.from, 'plain'); assert.equal(mr.to, 'os-dpapi')
  const raw1 = JSON.parse(readFileSync(st1.file, 'utf8'))
  assert.equal(raw1.version, 2); assert.equal(raw1.key.enc, 'os-dpapi')
  assert.deepEqual(scanDir(d1, SECRET), [], '迁移后无明文残留')
  assert.equal(readdirSync(d1).filter((n) => n.includes('.tmp-')).length, 0, '无临时文件残留')
  assert.equal(st1.status().keyPlain, false)
  assert.equal(st1.storedKey(), SECRET)
  // 保存路径（同目标留空保存）也会自动升级
  const d2 = join(tmpRoot, 'j4-save'); legacy(d2)
  const st2 = createDistillStore({ dir: d2, platform: 'win32' })
  st2.save({ model: 'qwen-max' })
  assert.equal(JSON.parse(readFileSync(st2.file, 'utf8')).key.enc, 'os-dpapi')
  assert.deepEqual(scanDir(d2, SECRET), [])
  assert.equal(st2.storedKey(), SECRET)
  // 失败回滚：注入「探测通过但 protect 抛错」的 DPAPI → migrate 抛错，旧文件字节不变，不留两份
  const d3 = join(tmpRoot, 'j4-fail'); legacy(d3)
  const before = readFileSync(join(d3, 'distill.json'), 'utf8')
  const failing = {
    name: 'os-dpapi', timeoutMs: 1000,
    probe: () => ({ ok: true, ms: 1, error: '' }),
    protect: () => { throw Object.assign(new Error('injected protect failure'), { code: 'dpapi_failed' }) },
    unprotect: () => { throw Object.assign(new Error('injected'), { code: 'dpapi_failed' }) },
    stats: () => ({}),
  }
  const st3 = createDistillStore({ dir: d3, platform: 'win32', dpapi: failing })
  assert.equal(st3.storageType, 'os-dpapi')
  assert.throws(() => st3.migrate(), /加密失败|DPAPI/)
  assert.equal(readFileSync(join(d3, 'distill.json'), 'utf8'), before, '失败后旧文件字节不变（不丢 Key）')
  assert.deepEqual(readdirSync(d3), ['distill.json'], '无临时文件/无第二份密文')
  // 失败后旧明文仍可读（不丢 Key），状态仍标 keyPlain
  assert.equal(st3.storedKey(), SECRET)
  assert.equal(st3.status().keyPlain, true)
  // 保存路径失败：带新 Key 替换失败 → 旧文件不变
  assert.throws(() => st3.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET2 }), /加密失败|DPAPI/)
  assert.equal(readFileSync(join(d3, 'distill.json'), 'utf8'), before)
  assert.equal(st3.storedKey(), SECRET)
})

// ─────────────────────────────────────────────────────────────── J5
test('J5 unsupported 分支（仅注入模拟）：拒绝持久保存 Key 不落明文；无 Key 设置可存；旧明文不信任', () => {
  const dir = join(tmpRoot, 'j5'); mkdirSync(dir, { recursive: true })
  const store = createDistillStore({ dir, platform: 'linux', safeStorage: null, dpapi: null })
  assert.equal(store.storageType, 'unsupported')
  assert.equal(store.canPersistKey, false)
  assert.match(store.storageLabel, /拒绝保存/)
  // 带 Key 保存 → 拒绝，且不创建文件
  assert.throws(() => store.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET }), (e) => e.code === 'storage_unsupported')
  assert.equal(existsSync(store.file), false, '拒绝保存时不创建 distill.json')
  // 不带 Key 的设置（provider/model/开关）仍可保存
  store.save({ provider: 'openai', model: 'gpt-4o-mini', autoDistill: true })
  assert.equal(existsSync(store.file), true)
  assert.equal(readFileSync(store.file, 'utf8').includes(SECRET), false)
  // 旧版明文 Key（有绑定）在 unsupported 上不信任（keyUnprotected），不返回明文
  const d2 = join(tmpRoot, 'j5b'); mkdirSync(d2, { recursive: true })
  writeFileSync(join(d2, 'distill.json'), JSON.stringify({
    version: 1, provider: 'dashscope', key: { enc: 'plain', value: SECRET },
    keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, updatedAt: 1,
  }), 'utf8')
  const st2 = createDistillStore({ dir: d2, platform: 'linux', safeStorage: null, dpapi: null })
  const s2 = st2.status()
  assert.equal(s2.keyUnprotected, true)
  assert.equal(s2.hasKey, false)
  assert.equal(st2.storedKey(), '')
  const rt = resolveDistillRuntime({ store: st2, cfg: {}, env: {} })
  assert.equal(rt.key, ''); assert.equal(rt.keyUnprotected, true); assert.equal(rt.canPersistKey, false)
  // 保存任意设置：旧明文不可信、不加密也不保留 → 保存后文件里旧明文被移除（fail-closed）
  st2.save({ model: 'qwen-max' })
  assert.equal(readFileSync(join(d2, 'distill.json'), 'utf8').includes(SECRET), false, '保存后旧明文移除')
  assert.equal(st2.status().keyUnprotected, false)
  // 重新手写旧明文后 clearKey 也能清理
  writeFileSync(join(d2, 'distill.json'), JSON.stringify({
    version: 1, provider: 'dashscope', key: { enc: 'plain', value: SECRET },
    keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, updatedAt: 1,
  }), 'utf8')
  const st3 = createDistillStore({ dir: d2, platform: 'linux', safeStorage: null, dpapi: null })
  const c = st3.clearKey()
  assert.equal(c.cleared, true)
  assert.equal(readFileSync(join(d2, 'distill.json'), 'utf8').includes(SECRET), false, '清除后旧明文移除')
})

// ─────────────────────────────────────────────────────────────── J6
test('J6 allowPlain 仅显式诊断：默认关闭（非 Windows/无注入 → unsupported）；显式开启才 plain 且如实标注', () => {
  const d1 = join(tmpRoot, 'j6a'); mkdirSync(d1, { recursive: true })
  const st1 = createDistillStore({ dir: d1, platform: 'linux', safeStorage: null, dpapi: null })
  assert.equal(st1.storageType, 'unsupported')
  assert.throws(() => st1.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET }), /没有可用的密钥保护/)
  const d2 = join(tmpRoot, 'j6b'); mkdirSync(d2, { recursive: true })
  const st2 = createDistillStore({ dir: d2, platform: 'linux', safeStorage: null, dpapi: null, allowPlain: true })
  assert.equal(st2.storageType, 'plain')
  assert.equal(st2.storageProtected, false)
  assert.match(st2.storageLabel, /未加密|开发诊断/)
  st2.save({ provider: 'dashscope', model: 'qwen-max', key: SECRET })
  assert.equal(st2.storedKey(), SECRET)
  assert.equal(st2.status().storage, 'plain')
  // 默认选项里没有 allowPlain=true 的任何路径（源码层面：createDistillStore 仅在显式 === true 时启用）
})

// ─────────────────────────────────────────────────────────────── J7
test('J7 并发保存原子性（worker_threads 同时写同一目录）：最终文件为合法 JSON 且密钥可解', { skip: !IS_WIN ? '仅 Windows 有 DPAPI' : false }, async () => {
  const dir = join(tmpRoot, 'j7'); mkdirSync(dir, { recursive: true })
  const modUrl = new URL('../lib/distill-secrets.mjs', import.meta.url).href
  const workerSrc = `
    import { parentPort, workerData } from 'node:worker_threads'
    const { createDistillStore } = await import(workerData.modUrl)
    const store = createDistillStore({ dir: workerData.dir, platform: 'win32' })
    for (let i = 0; i < 2; i++) {
      store.save({ provider: 'dashscope', model: 'qwen-max', key: workerData.key + '-' + i })
      store.save({ model: 'qwen-plus-latest' })
    }
    parentPort.postMessage('done')
  `
  const keys = ['sk-test-CONC-AAAA-111111111111', 'sk-test-CONC-BBBB-222222222222', 'sk-test-CONC-CCCC-333333333333']
  const runs = keys.map((key) => new Promise((res, rej) => {
    const w = new Worker(workerSrc, { eval: true, workerData: { modUrl, dir, key } })
    w.on('message', () => res())
    w.on('error', rej)
  }))
  await Promise.all(runs)
  const txt = readFileSync(join(dir, 'distill.json'), 'utf8')
  const raw = JSON.parse(txt) // 不得是半截 JSON
  assert.equal(raw.version, 2)
  assert.equal(raw.key.enc, 'os-dpapi')
  const store = createDistillStore({ dir, platform: 'win32' })
  const k = store.storedKey()
  assert.equal(keys.some((x) => k === x || k === x + '-0' || k === x + '-1'), true, '最终密钥是某一次完整保存的值')
  assert.equal(readdirSync(dir).filter((n) => n.includes('.tmp-')).length, 0, '无临时文件残留')
  for (const key of keys) assert.equal(scanDir(dir, key).length, 0, '落盘无明文')
})

// ─────────────────────────────────────────────────────────────── J8
test('J8 旧版 v1.2 safeStorage 裸密文（有 keyBind）可读，并在保存/迁移时重加密为 v2 载荷', () => {
  const dir = join(tmpRoot, 'j8'); mkdirSync(dir, { recursive: true })
  const fakeSS = {
    encryptString: (s) => Buffer.from('SS1:' + s, 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^SS1:/, ''),
  }
  // 旧版：encryptString(裸 Key)
  const legacyVal = Buffer.from(fakeSS.encryptString(SECRET)).toString('base64')
  writeFileSync(join(dir, 'distill.json'), JSON.stringify({
    version: 1, provider: 'dashscope', model: 'qwen-plus-latest', baseUrl: '',
    key: { enc: 'safeStorage', value: legacyVal },
    keyBind: { provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    keyUpdatedAt: 1, autoDistill: null, distillDaily: null, updatedAt: 1,
  }), 'utf8')
  const store = createDistillStore({ dir, safeStorage: fakeSS, platform: 'linux', dpapi: null })
  assert.equal(store.storageType, 'safeStorage')
  assert.equal(store.storedKey(), SECRET, '旧版裸密文（绑定匹配）仍可读')
  const mr = store.migrate()
  assert.equal(mr.migrated, true)
  const raw = JSON.parse(readFileSync(store.file, 'utf8'))
  assert.equal(raw.version, 2)
  const pt = fakeSS.decryptString(Buffer.from(raw.key.value, 'base64'))
  const payload = JSON.parse(pt)
  assert.equal(payload.v, 2); assert.equal(payload.key, SECRET)
  assert.deepEqual(payload.bind, raw.keyBind)
  assert.equal(raw.key.value === legacyVal, false, '已重加密为 v2 载荷')
  assert.equal(store.storedKey(), SECRET)
  // 再次 migrate 无事可做
  assert.equal(store.migrate().migrated, false)
})

// ─────────────────────────────────────────────────────────────── J9
async function startWb(dir, opts = {}) {
  const port = await freePort()
  const handlers = new Map()
  const ctx = {
    logger: { info() {}, warn() {} }, on(evt, fn) { if (!handlers.has(evt)) handlers.set(evt, []); handlers.get(evt).push(fn) }, effect() {},
    tools: { register() { return () => {} } },
  }
  const secretsDir = opts.secretsDir || join(dir, 'secrets')
  apply(ctx, { dir, reflectAuto: false, autoRecall: false, inject: false, webPort: port, distillSecretsDir: secretsDir, ...opts.cfg })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + '/api/wb/meta'); if (r.ok) break } catch { /* retry */ } await sleep(25) }
  const getJson = async (p) => { const r = await fetch(base + p); const text = await r.text(); let body = null; try { body = JSON.parse(text) } catch { /* ignore */ } return { status: r.status, text, body } }
  const postJson = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-request': '1' }, body: JSON.stringify(body || {}) })
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch { /* ignore */ }
    return { status: r.status, text, body: json }
  }
  return { base, secretsDir, getJson, postJson, dispose: () => { for (const fn of handlers.get('dispose') || []) { try { fn() } catch { /* ignore */ } } } }
}

test('J9 工作台 API：storage/label 透出且无密文；unsupported 下保存 Key 被拒但 test 用本次输入 Key（不落盘）', async () => {
  // 本地 mock 模型服务
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.headers.authorization === 'Bearer ' + SECRET) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }))
      } else { res.writeHead(401); res.end('no') }
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const mockBase = `http://127.0.0.1:${srv.address().port}/v1`
  try {
  const d1 = join(tmpRoot, 'j9a'); mkdirSync(d1, { recursive: true })
  const wb = await startWb(d1)
  try {
    const g0 = await wb.getJson('/api/wb/distill')
    if (IS_WIN) {
      assert.equal(g0.body.storage, 'os-dpapi')
      assert.match(g0.body.storageLabel, /DPAPI/)
      assert.equal(g0.body.canPersistKey, true)
      const sv = await wb.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock', baseUrl: mockBase, key: SECRET })
      assert.equal(sv.body.ok, true)
      assert.equal(sv.body.storage, 'os-dpapi')
      assert.equal(sv.text.includes(SECRET), false)
      assert.equal(sv.text.includes(Buffer.from(SECRET).toString('base64')), false)
      const raw = JSON.parse(readFileSync(join(wb.secretsDir, 'distill.json'), 'utf8'))
      assert.equal(raw.key.enc, 'os-dpapi')
      assert.equal(sv.text.includes(raw.key.value.slice(0, 30)), false, '响应不含密文')
      assert.deepEqual(scanDir(wb.secretsDir, SECRET), [])
      const t = await wb.postJson('/api/wb/distill/test', {})
      assert.equal(t.body.ok, true)
    }
  } finally { wb.dispose() }

  // unsupported（注入模拟）：保存 Key 被拒、不落盘；无 Key 设置可保存；test 可用本次输入 Key
  const d2 = join(tmpRoot, 'j9b'); mkdirSync(d2, { recursive: true })
  const wb2 = await startWb(d2, { cfg: { distillStoreOpts: { platform: 'linux', safeStorage: null, dpapi: null } } })
  try {
    const g = await wb2.getJson('/api/wb/distill')
    assert.equal(g.body.storage, 'unsupported')
    assert.equal(g.body.canPersistKey, false)
    assert.match(g.body.storageLabel, /拒绝保存/)
    const sv = await wb2.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock', baseUrl: mockBase, key: SECRET })
    assert.equal(sv.body.ok, false)
    assert.equal(sv.body.code, 'storage_unsupported')
    assert.match(sv.body.error, /不会以明文保存|没有可用的密钥保护/)
    assert.equal(sv.text.includes(SECRET), false)
    assert.equal(existsSync(join(wb2.secretsDir, 'distill.json')), false, '拒绝保存时不创建 distill.json')
    // 不带 Key 的设置可以保存（provider/baseUrl）
    const sv2 = await wb2.postJson('/api/wb/distill/save', { provider: 'openai', model: 'mock', baseUrl: mockBase })
    assert.equal(sv2.body.ok, true)
    assert.equal(sv2.body.keyConfigured, false)
    // 手动测试：本次输入 Key 不落盘
    const t = await wb2.postJson('/api/wb/distill/test', { key: SECRET })
    assert.equal(t.body.ok, true, 'unsupported 下仍可用本次输入 Key 测试：' + JSON.stringify(t.body).slice(0, 160))
    assert.equal(t.text.includes(SECRET), false)
    assert.equal(readFileSync(join(wb2.secretsDir, 'distill.json'), 'utf8').includes(SECRET), false)
  } finally { wb2.dispose() }
  } finally { await new Promise((r) => srv.close(r)) }
})

// ─────────────────────────────────────────────────────────────── J10
test('J10 目录 ACL 真正收紧：status.aclOk=true，icacls 只剩当前用户（无继承 ACE）', { skip: !IS_WIN ? '仅 Windows 有 icacls' : false }, () => {
  const dir = join(tmpRoot, 'j10', 'secrets'); mkdirSync(join(tmpRoot, 'j10'), { recursive: true })
  const store = createDistillStore({ dir, platform: 'win32' })
  store.save({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.example.com/v1', key: SECRET })
  const st = store.status()
  assert.equal(st.aclOk, true, 'hardenDir 必须真正成功（icacls 继承标记是 (OI)(CI)，不是 (OI|CI)）')
  const out = execFileSync('icacls', [dir], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && /:/.test(l) && !/^C:/.test(l))
  // 目录行自身带路径，其余行是 ACE；继承 ACE 会带 "(I)"
  const aceLines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /:\(/.test(l) || /:\(I\)/.test(l))
  assert.equal(aceLines.some((l) => l.includes('(I)')), false, '不应残留继承 ACE：' + out.slice(0, 400))
  const user = String(process.env.USERNAME || process.env.USER || '').trim()
  assert.ok(user && out.toLowerCase().includes(user.toLowerCase()), 'ACL 含当前用户')
  assert.ok(/\(OI\)\(CI\)\(F\)/.test(out), '当前用户有 (OI)(CI)(F) 完全控制')
  // 文件可读且不含明文
  assert.deepEqual(scanDir(dir, SECRET), [])
  void lines
})
