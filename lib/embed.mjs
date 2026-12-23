/**
 * lib/embed.mjs — 多轨记忆的可选语义向量层
 *
 * 被 index.js 以 `await import('lib/embed.mjs')` 动态加载，接口只有三个：
 *   loadEmbedder(opts) -> { ok:boolean, error?:string, loadMs?:number }
 *   embedOne(text, opts) -> Float32Array | null
 *   textHash(text) -> string
 *
 * opts = { modelId, dtype, cacheDir }
 *   modelId  'Xenova/bge-small-zh-v1.5'
 *   dtype    'fp32' | 'q8'
 *   cacheDir 模型的父目录（其下应是 <modelId>/onnx/model.onnx）
 *
 * 设计原则：**加载失败一律返回 {ok:false}，绝不抛**——上层会 catch 并退回字面匹配。
 * 缺运行库（@huggingface/transformers）时同样只是 ok:false，插件其它功能不受影响。
 */

import { existsSync, statSync } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isSafeModelId } from './semantic-setup.mjs'

/** 尝试从数据目录下准备好的 runtime/ 加载可选运行库（由 lib/semantic-setup.mjs 准备）；找不到返回 null。 */
async function importRuntime(runtimeDir) {
  if (!runtimeDir) return null
  try {
    const base = isAbsolute(runtimeDir) ? runtimeDir : resolve(runtimeDir)
    const req = createRequire(join(base, 'package.json'))
    const entry = req.resolve('@huggingface/transformers')
    return await import(pathToFileURL(entry).href)
  } catch { return null }
}

let extractor = null
let loadErr = null
let conf = null

const onnxFileFor = (cacheDir, modelId, dtype) => {
  // L2（rc.2）：本地模型路径派生统一走 isSafeModelId（owner/name 两段安全字符，拒绝 ..、绝对路径、反斜杠、NUL 等），
  // 非法 modelId 直接抛错——调用方 loadEmbedder 捕获后安全回退字面模式，绝不 stat/read cacheDir 之外的文件。
  if (!isSafeModelId(modelId)) throw new Error(`模型 ID 不合法（只允许 owner/name 两段安全字符）：${String(modelId).slice(0, 80)}`)
  const base = join(cacheDir, ...String(modelId).split('/'), 'onnx')
  return dtype === 'q8' ? join(base, 'model_quantized.onnx') : join(base, 'model.onnx')
}

export async function loadEmbedder(opts = {}) {
  const t0 = Date.now()
  if (extractor) return { ok: true, loadMs: 0 }
  if (loadErr) return { ok: false, error: loadErr }

  const modelId = opts.modelId || 'Xenova/bge-small-zh-v1.5'
  const dtype = opts.dtype === 'q8' ? 'q8' : 'fp32'
  const rawDir = opts.cacheDir || 'models'
  const cacheDir = isAbsolute(rawDir) ? rawDir : resolve(rawDir)

  try {
    // L2（rc.2）：非法 modelId 在 stat/加载之前拒绝（不触碰磁盘），缓存失败原因后回退字面模式。
    if (!isSafeModelId(modelId)) {
      loadErr = `模型 ID 不合法（只允许 owner/name 两段安全字符）：${String(modelId).slice(0, 80)}`
      return { ok: false, error: loadErr }
    }
    const onnxPath = onnxFileFor(cacheDir, modelId, dtype)
    if (!existsSync(onnxPath)) {
      loadErr = `本地模型文件不存在: ${onnxPath}`
      return { ok: false, error: loadErr }
    }
    const sz = statSync(onnxPath).size
    if (sz < 1024 * 1024) {
      loadErr = `模型文件异常偏小: ${onnxPath} (${sz} bytes)`
      return { ok: false, error: loadErr }
    }

    let mod = await importRuntime(opts.runtimeDir)
    if (!mod) {
      try {
        mod = await import('@huggingface/transformers')
      } catch (e) {
        loadErr = `缺少运行库 @huggingface/transformers（${(e && e.message) || e}）`
        return { ok: false, error: loadErr }
      }
    }

    const { pipeline, env } = mod
    // 只用本地文件，不联网拉模型
    env.allowRemoteModels = false
    env.allowLocalModels = true
    env.localModelPath = cacheDir
    env.useBrowserCache = false

    extractor = await pipeline('feature-extraction', modelId, {
      dtype,
      local_files_only: true,
    })

    conf = { modelId, dtype, cacheDir, dim: 0 }
    return { ok: true, loadMs: Date.now() - t0 }
  } catch (e) {
    loadErr = (e && e.message) || String(e)
    extractor = null
    return { ok: false, error: loadErr }
  }
}

export async function embedOne(text, opts = {}) {
  if (!extractor) {
    const st = await loadEmbedder(opts)
    if (!st.ok) return null
  }
  // 注：extractor 已加载时忽略 opts（同一进程只加载一次）。
  const s = String(text == null ? '' : text).trim()
  if (!s) return null
  try {
    // bge 系列用 CLS 池化 + L2 归一化
    const out = await extractor(s, { pooling: 'cls', normalize: true })
    const data = out && out.data
    if (!data) return null
    const v = data instanceof Float32Array ? Float32Array.from(data) : Float32Array.from(data)
    if (conf && !conf.dim) conf.dim = v.length
    return v
  } catch {
    return null
  }
}

/** 余弦相似度（两个等长 Float32Array）；长度不一致或无效返回 0。 */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i], y = b[i]
    dot += x * y; na += x * x; nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}

/** 32 位 FNV-1a，用来判断"这段文字的向量还能不能复用" */
export function textHash(text) {
  const s = String(text == null ? '' : text)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(36)}:${s.length}`
}

export function status() {
  return {
    ok: !!extractor,
    error: loadErr || null,
    conf: conf ? { ...conf } : null,
  }
}
