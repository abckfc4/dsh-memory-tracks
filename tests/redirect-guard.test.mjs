/**
 * L3（rc.2）回归：模型下载重定向逐跳校验（redirect:'manual' + 每跳白名单 + 跳数上限）。
 *
 * 背景：rc.1 独立复核指出 lib/semantic-setup.mjs 的 fetchWithResume 用 redirect:'follow'，
 * 初始 URL 经 normalizeEndpoint 白名单校验，但重定向目标未二次校验——回环 endpoint 若被 302 到外部，
 * 会把请求带出去（仅显式 consent 触发，且模型文件仍有 sha256 兜底）。
 *
 * 覆盖（mock fetch / 本地假响应，不联网、不下载大模型）：
 *   A. checkDownloadUrl 白名单：允许 huggingface.co / 官方 CDN / 回环 http；拒绝其它域、http 非回环、账号密码、锚点、非 http(s)。
 *   B. loopback → evil：302 到 https://evil.example 被拒绝（错误含「拒绝跟随重定向」），后续 fetch 数为 0。
 *   C. huggingface → 未授权域：302 到 https://evil.example / https://huggingface.co.evil.example / http://huggingface.co 均拒绝，后续 fetch 0。
 *   D. 相对 Location：在 loopback 上 302 到相对路径 /x → 解析为 loopback 同源，允许跟随并成功下载。
 *   E. 超跳数：循环 302（loopback → loopback）超过 MAX_REDIRECTS → 拒绝（TOO_MANY_REDIRECTS），fetch 次数 = 上限+1。
 *   F. 合法官方/CDN 跳转：https://huggingface.co/... → 302 https://cdn-lfs.huggingface.co/... → 200 成功；
 *      以及 cdn-lfs.hf.co / cas-bridge.xethub.hf.co 允许。
 *   G. prepareModel 端到端：mock fetch 302 到 evil → prepare 失败且错误提到重定向；.part 被清理；mock 记录最终 fetch 0 次到 evil。
 *   H. 初始 URL 本身不在白名单（伪造 fetchImpl 场景下）也被 fetchWithResume 第一跳拒绝，fetch 0 次。
 *   I. 416 续传完成语义不变；206 续传语义不变。
 */
import * as SS from '../lib/semantic-setup.mjs'
// 兼容未修基线（rc.1）：新导出不存在时用占位，让基线测试表现为行为失败而非 import 崩溃
const { prepareModel, __test } = SS
const checkDownloadUrl = typeof SS.checkDownloadUrl === 'function' ? SS.checkDownloadUrl : () => ({ ok: false, error: 'not implemented' })
const REDIRECT_ALLOWED_HOSTS = SS.REDIRECT_ALLOWED_HOSTS || []
const MAX_REDIRECTS = SS.MAX_REDIRECTS || 5
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) } }

const tmp = mkdtempSync(join(tmpdir(), 'redirect-guard-test-'))
const { fetchWithResume } = __test
const partFile = join(tmp, 'f.part')

const mkRedirect = (location, status = 302) => new Response(null, { status, headers: { location } })

// ================================================================== A. checkDownloadUrl 白名单
{
  ok(checkDownloadUrl('https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/config.json').ok === true, 'A 允许官方 huggingface.co')
  ok(checkDownloadUrl('https://cdn-lfs.huggingface.co/x').ok === true && checkDownloadUrl('https://cdn-lfs.hf.co/x').ok === true && checkDownloadUrl('https://cas-bridge.xethub.hf.co/x').ok === true, 'A 允许官方 CDN（huggingface.co / hf.co / xethub.hf.co 明确列表）')
  ok(checkDownloadUrl('http://127.0.0.1:8123/x').ok === true && checkDownloadUrl('http://localhost:9000/x').ok === true, 'A 允许回环 http')
  ok(checkDownloadUrl('https://evil.example/x').ok === false, 'A 拒绝第三方域')
  ok(checkDownloadUrl('https://huggingface.co.evil.example/x').ok === false, 'A 拒绝后缀伪装域')
  ok(checkDownloadUrl('http://huggingface.co/x').ok === false, 'A 拒绝官方源明文 http')
  ok(checkDownloadUrl('https://user:pw@huggingface.co/x').ok === false, 'A 拒绝带账号密码')
  ok(checkDownloadUrl('https://huggingface.co/x#frag').ok === false, 'A 拒绝带锚点')
  ok(checkDownloadUrl('file:///etc/passwd').ok === false && checkDownloadUrl('ftp://huggingface.co/x').ok === false && checkDownloadUrl('not a url').ok === false, 'A 拒绝非 http(s)/非法 URL')
  ok(checkDownloadUrl('https://sub.cdn-lfs.huggingface.co/x').ok === false, 'A 不放开任意子域（只允许明确列表）')
  ok(REDIRECT_ALLOWED_HOSTS.includes('huggingface.co') && MAX_REDIRECTS === 5, 'A 允许列表与跳数上限常量导出')
}

// ================================================================== B. loopback → evil
{
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, redirect: init && init.redirect })
    if (calls.length === 1) return mkRedirect('https://evil.example/payload')
    return new Response('SHOULD_NOT_FETCH', { status: 200 })
  }
  let err = null
  try { await fetchWithResume('http://127.0.0.1:8123/Xenova/bge-small-zh-v1.5/resolve/main/config.json', partFile, fetchImpl) } catch (e) { err = e }
  ok(err && /拒绝跟随重定向/.test(err.message) && err.code === 'BAD_REDIRECT', `B loopback→evil 被拒绝（${err && err.message}）`)
  ok(calls.length === 1, `B 拒绝后不再发下一跳请求（fetch 次数=${calls.length}）`)
  ok(calls[0].redirect === 'manual', 'B 首跳就用 redirect:manual（不再 follow）')
  ok(!existsSync(partFile), 'B 被拒绝时不创建 .part 文件')
}

// ================================================================== C. huggingface → 未授权域
{
  for (const loc of ['https://evil.example/x', 'https://huggingface.co.evil.example/x', 'http://huggingface.co/x', 'https://user:pw@huggingface.co/x', 'https://cdn-lfs.huggingface.co.evil.example/x']) {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url, redirect: init && init.redirect })
      if (calls.length === 1) return mkRedirect(loc)
      return new Response('SHOULD_NOT_FETCH', { status: 200 })
    }
    let err = null
    try { await fetchWithResume('https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/config.json', join(tmp, 'c.part'), fetchImpl) } catch (e) { err = e }
    ok(err && /拒绝跟随重定向/.test(err.message) && calls.length === 1, `C 官方源 302 到 ${loc.slice(0, 45)} 被拒绝且后续 fetch=0`)
  }
}

// ================================================================== D. 相对 Location
{
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    if (calls.length === 1) return mkRedirect('/mirror/config.json')
    return new Response('HELLO', { status: 200 })
  }
  const pf = join(tmp, 'd.part')
  const r = await fetchWithResume('http://127.0.0.1:8123/Xenova/bge-small-zh-v1.5/resolve/main/config.json', pf, fetchImpl)
  ok(r.status === 200 && calls.length === 2 && calls[1] === 'http://127.0.0.1:8123/mirror/config.json', `D 相对 Location 解析为同源并允许跟随（${calls[1]}）`)
  ok(existsSync(pf) && r.bytes === 5, 'D 相对跳转后正常落 .part（5 字节）')
}

// ================================================================== E. 超跳数
{
  const calls = []
  const fetchImpl = async (url) => { calls.push(url); return mkRedirect('http://127.0.0.1:8123/loop') }
  let err = null
  try { await fetchWithResume('http://127.0.0.1:8123/start', join(tmp, 'e.part'), fetchImpl) } catch (e) { err = e }
  ok(err && err.code === 'TOO_MANY_REDIRECTS' && /超过上限/.test(err.message), `E 循环重定向超跳数被拒绝（${err && err.message}）`)
  ok(calls.length === MAX_REDIRECTS + 1, `E fetch 次数 = 上限+1（${calls.length}）`)
}

// ================================================================== F. 合法官方/CDN 跳转
{
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    if (calls.length === 1) return mkRedirect('https://cdn-lfs.huggingface.co/repo/file?token=abc')
    return new Response('MODELBYTES', { status: 200 })
  }
  const pf = join(tmp, 'f.part')
  const r = await fetchWithResume('https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx', pf, fetchImpl)
  ok(r.status === 200 && r.bytes === 10 && calls.length === 2, `F 官方 → 官方 CDN 允许跟随并成功（calls=${calls.length}）`)
  ok(calls[1].startsWith('https://cdn-lfs.huggingface.co/'), 'F 第二跳是 CDN 地址')

  const calls2 = []
  const fetchImpl2 = async (url) => {
    calls2.push(url)
    if (calls2.length === 1) return mkRedirect('https://cas-bridge.xethub.hf.co/x')
    return new Response('OK', { status: 200 })
  }
  const r2 = await fetchWithResume('https://huggingface.co/a/b/resolve/main/config.json', join(tmp, 'f2.part'), fetchImpl2)
  ok(r2.status === 200 && calls2.length === 2, 'F 官方 → xethub CDN 允许跟随')
}

// ================================================================== G. prepareModel 端到端
{
  const cache = join(tmp, 'cache-g')
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(url)
    if (url.startsWith('http://127.0.0.1:8123')) return mkRedirect('https://evil.example/steal')
    return new Response('SHOULD_NOT_FETCH', { status: 200 })
  }
  const r = await prepareModel({ consent: true, cacheDir: cache, dtype: 'q8', endpoint: 'http://127.0.0.1:8123', fetchImpl })
  ok(r.ok === false && /拒绝跟随重定向/.test(r.error || ''), `G prepareModel 遇 loopback→evil 重定向失败（${String(r.error).slice(0, 80)}）`)
  ok(calls.every((u) => u.startsWith('http://127.0.0.1:8123')), `G 没有向 evil.example 发过任何请求（calls=${calls.length}）`)
  const part = join(cache, 'Xenova', 'bge-small-zh-v1.5', 'config.json.part')
  ok(!existsSync(part), 'G 失败后清理 .part')
}

// ================================================================== H. 初始 URL 非白名单（绕过 normalizeEndpoint 的伪造调用）
{
  const calls = []
  const fetchImpl = async (url) => { calls.push(url); return new Response('x', { status: 200 }) }
  let err = null
  try { await fetchWithResume('https://evil.example/start', join(tmp, 'h.part'), fetchImpl) } catch (e) { err = e }
  ok(err && err.code === 'BAD_REDIRECT' && calls.length === 0, `H fetchWithResume 第一跳也校验初始 URL（fetch 次数=${calls.length}）`)
}

// ================================================================== I. 416 / 206 语义不变
{
  const pf = join(tmp, 'i.part')
  const r416 = await fetchWithResume('http://127.0.0.1:8123/x', pf, async () => new Response(null, { status: 416 }))
  ok(r416.status === 416, 'I 416 仍按「已完成，交哈希裁决」处理')
  writeFileSync(pf, 'AB')
  let sawRange = ''
  const r206 = await fetchWithResume('http://127.0.0.1:8123/x', pf, async (url, init) => { sawRange = init?.headers?.Range || ''; return new Response('CD', { status: 206 }) })
  ok(sawRange === 'bytes=2-' && r206.status === 206 && r206.bytes === 4, 'I 206 续传语义不变（Range bytes=2-，追加后 4 字节）')
}

try { rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
