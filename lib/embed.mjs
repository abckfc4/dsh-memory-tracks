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

let extractor = null
let loadErr = null
let conf = null

const onnxFileFor = (cacheDir, modelId, dtype) => {
  const base = join(cacheDir, modelId, 'onnx')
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

    let mod
    try {
      mod = await import('@huggingface/transformers')
    } catch (e) {
      loadErr = `缺少运行库 @huggingface/transformers（${(e && e.message) || e}）`
      return { ok: false, error: loadErr }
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
