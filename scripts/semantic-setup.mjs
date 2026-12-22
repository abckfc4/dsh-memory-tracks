#!/usr/bin/env node
/**
 * scripts/semantic-setup.mjs — 可选语义召回准备工具（CLI）
 *
 * 默认只做只读探测；任何联网动作都需要显式 --yes（用户明确同意）。
 *   node scripts/semantic-setup.mjs status  [--dir <数据目录>] [--cache <模型父目录>] [--runtime <运行库目录>] [--dtype q8|fp32] [--json]
 *   node scripts/semantic-setup.mjs verify  [同上]                 # 校验本地模型文件哈希（不联网）
 *   node scripts/semantic-setup.mjs prepare [同上] --yes [--no-runtime] [--endpoint https://huggingface.co]
 *   node scripts/semantic-setup.mjs clean   [同上]                 # 清理未完成的 .part
 *
 * 说明：
 *   - 运行库 @huggingface/transformers 用 npm 安装到 <runtime>/（默认 <数据目录>/semantic-runtime），
 *     是可选依赖，不会随 dsh-memory-tracks 分发；装不上不影响核心功能，检索退回字面。
 *   - 模型文件按 lib/semantic-setup.mjs 的官方 sha256/字节清单下载，先 .part 再校验后原子落位；
 *     已存在且校验通过则跳过；失败会清理未完成文件。
 *   - 本工具不修改 DSH 配置；准备好后在插件配置里设 autoRecallSemantic: true（默认已 true）
 *     并确保 autoRecallModelCache 指向模型父目录（默认数据目录下 models/）。
 */

import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  DEFAULT_MODEL_ID, DEFAULT_DTYPE, DEFAULT_ENDPOINT, RUNTIME_PACKAGE, RUNTIME_RANGE,
  probeSemanticEnv, prepareModel, runtimeStatus, cleanupParts,
} from '../lib/semantic-setup.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--yes' || a === '--json' || a === '--no-runtime' || a === '--help' || a === '-h') { out[a.replace(/^-+/, '')] = true; continue }
    if (a.startsWith('--')) { out[a.slice(2)] = argv[++i]; continue }
    out._.push(a)
  }
  return out
}

function usage() {
  console.log(`用法: node scripts/semantic-setup.mjs <status|verify|prepare|clean> [选项]
  --dir <数据目录>        插件记忆数据目录（默认当前目录或 $DSH_MEMORY_DIR）
  --cache <目录>          模型父目录（默认 <数据目录>/models）
  --runtime <目录>        可选运行库安装目录（默认 <数据目录>/semantic-runtime）
  --dtype <q8|fp32>       模型精度（默认 q8，约 24MB）
  --endpoint <url>        模型下载源（默认 ${DEFAULT_ENDPOINT}）
  --yes                   显式同意联网（prepare 必需；无 --yes 绝不联网）
  --no-runtime            只准备模型，不安装运行库
  --json                  输出 JSON`)
}

function resolvePaths(a) {
  const dataDir = resolve(a.dir || process.env.DSH_MEMORY_DIR || '.')
  return {
    dataDir,
    cacheDir: a.cache ? resolve(a.cache) : join(dataDir, 'models'),
    runtimeDir: a.runtime ? resolve(a.runtime) : join(dataDir, 'semantic-runtime'),
    dtype: a.dtype === 'fp32' ? 'fp32' : DEFAULT_DTYPE,
    endpoint: a.endpoint || DEFAULT_ENDPOINT,
  }
}

function printProbe(p) {
  console.log(`模型：${p.modelId} / ${p.dtype}`)
  console.log(`模型目录：${p.modelDir}`)
  for (const f of p.files) {
    const st = !f.exists ? '缺失' : f.hashOk ? '已就绪（哈希通过）' : '存在但校验未通过'
    console.log(`  - ${f.path}: ${st}${f.exists ? ` (${f.size} bytes)` : ''}`)
  }
  console.log(`运行库 ${RUNTIME_PACKAGE}: ${p.runtime.resolved ? '已就绪 → ' + p.runtime.path : '未安装' + (p.runtime.error ? '（' + p.runtime.error.split('\n')[0] + '）' : '')}`)
  console.log(`结论：${p.ready ? '语义召回已就绪（下次加载模型即可启用）' : '未就绪（当前检索退回字面，不影响核心功能）'}`)
}

async function main() {
  const a = parseArgs(process.argv.slice(2))
  const cmd = a._[0] || 'status'
  if (a.help || cmd === 'help') { usage(); return 0 }
  const p = resolvePaths(a)
  if (cmd === 'status') {
    const st = probeSemanticEnv({ modelId: DEFAULT_MODEL_ID, dtype: p.dtype, cacheDir: p.cacheDir, runtimeDir: p.runtimeDir })
    if (a.json) console.log(JSON.stringify(st, null, 2)); else printProbe(st)
    return st.ready ? 0 : 1
  }
  if (cmd === 'verify') {
    const st = probeSemanticEnv({ modelId: DEFAULT_MODEL_ID, dtype: p.dtype, cacheDir: p.cacheDir, runtimeDir: p.runtimeDir })
    if (a.json) console.log(JSON.stringify(st, null, 2)); else printProbe(st)
    return st.modelReady ? 0 : 1
  }
  if (cmd === 'clean') {
    const removed = cleanupParts(p.cacheDir, DEFAULT_MODEL_ID, p.dtype)
    console.log(a.json ? JSON.stringify({ removed }) : `已清理未完成文件 ${removed} 个`)
    return 0
  }
  if (cmd === 'prepare') {
    if (!a.yes) {
      console.error('拒绝联网：prepare 需要显式 --yes 表示你同意联网下载可选运行库与模型（默认绝不静默下载）。')
      return 2
    }
    let runtimeOk = true
    if (!a['no-runtime']) {
      const rs = runtimeStatus(p.runtimeDir)
      if (rs.installed) {
        console.log(`运行库已安装：${RUNTIME_PACKAGE}@${rs.version}（${rs.dir}）`)
      } else {
        mkdirSync(p.runtimeDir, { recursive: true })
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
        console.log(`安装可选运行库 ${RUNTIME_PACKAGE}@${RUNTIME_RANGE} 到 ${p.runtimeDir} ...`)
        const r = spawnSync(npmCmd, ['install', '--no-save', '--no-audit', '--no-fund', `${RUNTIME_PACKAGE}@${RUNTIME_RANGE}`], {
          cwd: p.runtimeDir, stdio: 'inherit', env: { ...process.env, npm_config_update_notifier: 'false' },
        })
        runtimeOk = r.status === 0 && runtimeStatus(p.runtimeDir).installed
        if (!runtimeOk) console.error('运行库安装失败：可稍后重试，或只准备模型（--no-runtime）后自行安装运行库；核心功能不受影响。')
      }
    }
    console.log(`下载模型 ${DEFAULT_MODEL_ID} / ${p.dtype} → ${p.cacheDir} ...`)
    const res = await prepareModel({
      consent: true, modelId: DEFAULT_MODEL_ID, dtype: p.dtype, cacheDir: p.cacheDir, endpoint: p.endpoint,
      onProgress: (e) => console.log(`  [${e.phase}] ${e.path}${e.bytes != null ? ` (${e.bytes} bytes)` : ''}`),
    })
    if (a.json) console.log(JSON.stringify({ runtimeOk, ...res }, null, 2))
    else if (res.ok) console.log(`模型已就绪：${res.modelDir}`)
    else console.error(`模型准备失败：${res.error}`)
    return res.ok && runtimeOk ? 0 : 1
  }
  usage()
  return 2
}

main().then((code) => process.exit(code)).catch((e) => { console.error(String((e && e.stack) || e)); process.exit(1) })
