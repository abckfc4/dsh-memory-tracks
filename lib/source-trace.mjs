/**
 * source-trace.mjs — 读 memory-tracks 自己的 trace/ 目录：manifest 查询、按 ref 追踪。
 * 只读，不写任何文件。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { blocksFileOf, linksFileOf, readJsonlFile } from './bili-import.mjs'

/** trace 目录现状：是否已建、行数、mtime。 */
export function traceStatus(traceDir) {
  const bf = blocksFileOf(traceDir)
  const lf = linksFileOf(traceDir)
  const one = (f) => {
    if (!existsSync(f)) return { exists: false, path: f, lines: 0, mtimeMs: null, bytes: 0 }
    let st = null
    try { st = statSync(f) } catch { /* ignore */ }
    const lines = readJsonlFile(f).length
    return { exists: true, path: f, lines, mtimeMs: st ? st.mtimeMs : null, bytes: st ? st.size : 0 }
  }
  const blocks = one(bf)
  const links = one(lf)
  return { dir: traceDir, blocks, links, built: blocks.exists || links.exists }
}

/** links 统计（按 method / who）。 */
export function linkStats(links) {
  const byMethod = {}
  const byWho = {}
  let matched = 0
  for (const l of links) {
    const m = String(l.method || 'unknown')
    byMethod[m] = (byMethod[m] || 0) + 1
    const w = String(l.who || '')
    byWho[w] = (byWho[w] || 0) + 1
    if (m === 'exact_text') matched++
  }
  return {
    total: links.length,
    matched,
    unmatched: byMethod.unmatched || 0,
    ambiguous: byMethod.ambiguous || 0,
    by_method: byMethod,
    by_who: byWho,
  }
}

/**
 * 按 ref（rid / uid / msg_id / m00003 形式的 bili ref）查链接与对应块。
 * 不猜：找不到就返回空结果。
 *   - raw rid / uid / msg_id：q 直接参与 msg_id 匹配（不依赖 links 命中），按 msg_id 找块始终可用；
 *   - bili ref（m00003）是 session 内序号：没有 session 线索（links 命中或 opts.session）时
 *     不跨 session 猜，返回空并带 hint 提示需要 session。
 */
export function traceRef(traceDir, ref, opts = {}) {
  const q = String(ref || '').trim()
  if (!q) return { query: q, found: false, links: [], blocks: [] }
  const sessionHint = opts && opts.session ? String(opts.session) : ''
  const links = readJsonlFile(linksFileOf(traceDir))
  const hitLinks = links.filter((l) =>
    (!sessionHint || String(l.sid) === sessionHint) &&
    (String(l.rid) === q || (l.uid && String(l.uid) === q) ||
      (Array.isArray(l.msg_ids) && l.msg_ids.includes(q)) ||
      (Array.isArray(l.refs) && l.refs.includes(q))))
  const msgIds = new Set([q]) // 原始查询本身按 msg_id 匹配（links 为空时也生效）
  const refNums = new Set()
  const linkSids = new Set()
  for (const l of hitLinks) {
    for (const x of l.msg_ids || []) msgIds.add(String(x))
    for (const x of l.refs || []) if (/^m\d+$/.test(String(x))) refNums.add(Number(String(x).slice(1)))
    linkSids.add(String(l.sid))
  }
  const isBiliRef = /^m\d+$/.test(q)
  // 直接用 bili ref（m00003）查询时，也按 ref 序号区间匹配同 session 的块
  if (isBiliRef) refNums.add(Number(q.slice(1)))
  const sidSet = new Set(linkSids)
  if (sessionHint) sidSet.add(sessionHint)
  if (isBiliRef && !sidSet.size) {
    return {
      query: q, found: false, links: hitLinks, blocks: [],
      hint: 'bili ref（如 m00003）是 session 内序号，缺少 session 线索：请改传 raw rid / uid / msg_id，或提供 session 参数。',
    }
  }
  const blocks = readJsonlFile(blocksFileOf(traceDir)).filter((b) => {
    const eff = Array.isArray(b.effective_msg_ids) ? b.effective_msg_ids : []
    const direct = Array.isArray(b.direct_msg_ids) ? b.direct_msg_ids : []
    if (eff.some((x) => msgIds.has(String(x))) || direct.some((x) => msgIds.has(String(x)))) return true
    if (!refNums.size) return false
    if (sidSet.size && !sidSet.has(String(b.session_id))) return false
    const s = b.start_ref ? Number(String(b.start_ref).replace(/^m0*/, '')) : NaN
    const e = b.end_ref ? Number(String(b.end_ref).replace(/^m0*/, '')) : NaN
    if (!Number.isFinite(s) || !Number.isFinite(e)) return false
    for (const n of refNums) if (n >= s && n <= e) return true
    return false
  })
  return {
    query: q,
    found: hitLinks.length > 0 || blocks.length > 0,
    links: hitLinks,
    blocks: blocks.map((b) => ({
      session_id: b.session_id,
      block_id: b.block_id,
      tier: b.tier,
      active: b.active,
      start_ref: b.start_ref,
      end_ref: b.end_ref,
      start_seq: b.start_seq,
      end_seq: b.end_seq,
      summary: b.summary,
      summary_hash: b.summary_hash,
      covered_hash: b.covered_hash,
      effective_msg_ids: b.effective_msg_ids,
    })),
  }
}

/** 写 trace 报告的辅助：把统计汇成 markdown。 */
export function renderReport(r) {
  const lines = []
  lines.push('# billion-context 只读导入预演报告')
  lines.push('')
  lines.push(`- 时间：${r.at || new Date().toISOString()}`)
  lines.push(`- 模式：${r.dry_run ? 'dry-run（未写 trace/）' : 'apply（已写 trace/）'}`)
  lines.push(`- bili 库：\`${r.db_path}\``)
  lines.push(`- 库改动前 sha256：\`${r.db_before?.sha256}\`（mtime ${r.db_before?.mtimeMs}，size ${r.db_before?.size}）`)
  lines.push(`- 库改动后 sha256：\`${r.db_after?.sha256}\`（mtime ${r.db_after?.mtimeMs}，size ${r.db_after?.size}）`)
  lines.push(`- 库未改动：${r.db_unchanged ? '是' : '否（注意：活库可能正被写入）'}`)
  lines.push('')
  lines.push('## 块清单')
  lines.push(`- 总块数：${r.blocks?.total}`)
  lines.push(`- active：${r.blocks?.active}（tier1 ${r.blocks?.active_by_tier?.[1] || 0} / tier2 ${r.blocks?.active_by_tier?.[2] || 0}）`)
  lines.push(`- inactive：${r.blocks?.inactive}（tier1 ${r.blocks?.inactive_by_tier?.[1] || 0} / tier2 ${r.blocks?.inactive_by_tier?.[2] || 0}）`)
  lines.push(`- effective msg 展开失败：${r.blocks?.expand_failed}`)
  lines.push(`- 递归展开与 payload 里存量的 effectiveMessageIds 不一致的块：${r.blocks?.stored_effective_diff ?? 0}（其中 tier2 ${r.blocks?.stored_effective_diff_tier2 ?? 0}；展开结果保留，差异写在 expand_note）`)
  lines.push(`- 带完整覆盖文本（summary_hash→content.bytes）：${r.blocks?.with_covered_text}`)
  lines.push('')
  lines.push('## raw 与 links')
  lines.push(`- raw 目录：\`${r.raw?.dir ?? '(无)'}\`，记录数：${r.raw?.records}`)
  lines.push(`- links 总数：${r.links?.total}，匹配（exact_text）：${r.links?.matched}，unmatched：${r.links?.unmatched}，ambiguous：${r.links?.ambiguous}`)
  lines.push(`- 按 method：\`${JSON.stringify(r.links?.by_method || {})}\``)
  if (r.notes?.length) {
    lines.push('')
    lines.push('## 备注')
    for (const n of r.notes) lines.push(`- ${n}`)
  }
  return lines.join('\n') + '\n'
}
