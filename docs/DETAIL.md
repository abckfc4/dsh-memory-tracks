![Left: a transcript squeezed into a one-line digest. Right: the same window, with a booklet beside it that still opens to the exact sentence.](preview.svg)

# Memory Tracks (dsh-memory-tracks)

> Compaction may downsample; the original words may not vanish.

**Release status**: **v1.3.0** is the current published release (npm and GitHub Releases). Compared with v1.2.0: third-round visual polish of the "paper observatory" workbench; the single-owner compaction engine is a supported main capability under `full`, default-on when `owner` is omitted (explicit opt-out respected, `core` forced off, fail-soft yield when the host module is missing/incompatible or the seat is occupied; workbench state/toggle, circuit breaker and session-scoped snapshot closed loop); snapshots truncate safely by Unicode code point and escape forged fields; DSH 0.4 compatibility declared up to `<0.5.0-0`; workbench read-only "Injection footprint · recall overview" experimental card (explicit opt-in, off by default), optional semantic recall setup, "Recent recall" receipt card with one-click feedback feeding `mem_recall_used` and recall reranking (private/isolated titles never persisted), plus one-way meow-memory import and mainline switching. Data format and tool surface remain compatible with 1.2.0 (full 35 / core 14). **Cost note**: compaction enabled by default under `full` sends messages from the compacted window to the configured model and may incur real charges; the workbench "savings" figure is a local estimate, not a bill. See [CHANGELOG](../CHANGELOG.md) for details and [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) for the release checklist.

## What it solves

When context is compacted, the model receives a **summary** — the original words never come back. Memory Tracks does not try to store more; it makes compaction a **downsample**. Every utterance and every recorded fact stays in local, public-format files; after compaction, a restart or a new process, one sentence still pulls the exact quote back, and every fact points at the quote it came from.

| Track | Where it lands | Does compaction reach it |
|---|---|---|
| Injected card | context | yes, folded away |
| Raw track `raw/<day>/<session>.jsonl` | local file | no |
| Fact track `facts.jsonl` | local file | no |

## Public core (`edition: core`, 14 tools)

For ordinary users; the recommended default surface. Install, minimal config, the 5-minute quick start, backup/restore and FAQ are in the [README](../README.md) (Chinese; English TL;DR there).

| Tool | What it does |
|---|---|
| `mem_note` | Record one fact/decision/lesson/principle/preference; optional `ref` and `supersedes` (supersede, never delete) |
| `mem_recall` | Literal search over both tracks; each hit has a `rid`; skips superseded, `audit: "no"` and `expired` facts by default |
| `mem_glance` | Quick relevance lookup over facts |
| `mem_read` | Fetch the original by `rid`, verbatim |
| `mem_status` | Self-check: edition & tool count, data dir writable, semantic recall state, web port, counts and debts |
| `mem_search` | Search quotes, facts, diary, letters, experiences, milestones |
| `mem_timeline` | Browse the raw track by day |
| `mem_chain` | Follow references across facts, quotes, method cards, rules and principles |
| `mem_reflect` | Reflection: `report` (default; `dryRun: true` writes nothing), `merge` (dry run by default), `recap`, `commit` (explicit `decisions` only) |
| `mem_import` | Import historical JSONL/JSON quotes; duplicates skipped |
| `mem_export` | Export facts, threads, diary, experiences as readable Markdown |
| `mem_backup` | Whole-directory `.tgz` backup (in `<dir>/backup/`; copy it out before clearing) |
| `mem_restore` | Fill-only restore (`.tgz` or unpacked dir) |
| `mem_vault` | Open the local read-only memory book (`http://127.0.0.1:<webPort>/memory`) |

### Workbench visuals: The Paper Observatory (1.2.0)

The local workbench (`/ui`) is redesigned as **The Paper Observatory**: warm paper + jade + copper-gold editorial journal by day, a deep-blue night observatory for the memory rings after the page turns. The five large nav cards, the orbit-dot star track with full-text reader, and the deep-blue memory rings are all kept; Overview gains a daily star report (masthead / digest / collectible cards / 7-day tide / old-day echo, all computed from real local data), Organize now has four in-page tabs (status / pending candidates / model distillation settings / logs — key settings one click away), and candidates become review slips. Original SVG icons and the "Tuantuan" nebula mascot ship locally (no external links, no remote fonts, no new framework). `prefers-reduced-motion` disables stardust, count-up, blinking and spin. A second polish pass trims the overview to four blocks (morning masthead → digest + tide stamps → orbit + full-text reader → echo note with a short "recently noted" list) and folds the structure snapshot / plugin diagnostics into a collapsed "More status / system check" details; a brand-new empty library greets with the lantern-carrying mascot, one how-to-start line, only 3 main numbers and a quiet shelf; the four organize tabs became truly mutually exclusive (status = morning-style overview + three quick entries); status pills collapsed into one clear sentence plus at most one warning badge, and buttons are ranked (Save is the only solid primary); candidate slips make the body the hero (≥15px, id/trigger moved to a footnote, one primary "收入记忆册" button per slip, "让它飘走" as a quiet text-danger undo with a note); only three signature playful moments (empty-library lantern guide, seven tide stamps, a light stamp-drop on success — static under reduced motion). Number typography: stats, digest numbers, collectible numbers, orbit core, ribbon, shelf and tide-stamp numbers all use `--num` (Bahnschrift fallback stack, `tabular-nums lining-nums`), and the masthead date uses `--num-serif` (Cambria); old-style Georgia figures are no longer used for counting. See [CHANGELOG](../CHANGELOG.md) and `tests/visual.test.mjs`.

### Use calibration (usage feedback in fact recall)

The `usedOk` / `usedMiss` counts written by `mem_recall_used(ids, ok, note)` now feed a bounded rerank of **fact-track** recall: `mem_recall` and `mem_glance` order candidates that already passed the original gates by `rawScore × factor`. Helpful facts get a small nudge, unhelpful ones a small demotion, never-reviewed ones stay exactly as before (`factor` is exactly `1.0`).

- Formula: `utility = (ok + 2) / (ok + miss + 4)` (prior 4, neutral 0.5); `factor = 0.9 + 0.2 × utility`, always within `[0.9, 1.1]`; negative or non-numeric values count as 0; `hits` is ignored.
- Scope: fact-track ordering only. Legality, privacy, time window, supersession, `audit:no`, `expired` and the original relevance gates are unchanged, so irrelevant facts can never be pulled in; `mem_search`, `mem_chain`, injection, reflection, merge, archive and graph views are unaffected.
- Workbench: `/api/wb/facts/detail` adds a read-only `calibration` field (`usedOk`, `usedMiss`, `evidenceTotal`, `utility`, `factor`), and the fact detail row shows one line 「使用校准」, e.g. `帮上忙 2 · 没帮上 0 · 排序系数 ×1.033` or `尚无使用反馈 · 排序系数 ×1.000`; `usedNote` text is never shown.
- Reset: clear the matching records in `facts-usage.json` (or set the whole file to `{}`) to return to neutral `1.0` and the original order; no fact-deleting API is added.

### Experimental: Workbench "Injection footprint · recall overview" (read-only, off by default)

> Experimental feature (`injectionStats`, off by default, `full` only, force-disabled in `core`; **not part of a published release** — included since rc.4 for independent review). This iteration only makes it *visible*: no three-tier budgets, no auto-degradation, and no change to recall / ordering / injection strategy.

- **What you see**: a read-only card on the Workbench overview (after "Recent recall") showing the real size of **auto-recall** (the memory block injected into context as the first step of every `agent/pre-step`): actual auto-injection count (= turns with injection), **auto-injection rate** (injected turns / evaluated turns), average characters per injected block (with UTF-8 bytes and body-only length), estimated tokens per injection (approximate, latest sample shown), and a char-count trend of the last 30 samples (hollow bars = not injected / empty recall, using a dedicated `.inject-bar.is-empty` class so the global `.empty` style cannot inflate them).
- **Counting rules**: auto-injection only; manual `mem_recall` calls are excluded. Skipped short queries, `step>1`, rejected/aborted steps don't count. The injected block is the full `renderAutoRecall` text including the header line and per-item `[fact]/[raw]` labels; `bodyChars` is the memory body only. The window is the last 120 auto-recall evaluations (including non-injected/empty recalls, rolling eviction, in write order — not re-sorted by timestamp); empty recalls have no block and don't drag averages down. The **auto-injection rate is not a "retrieval success rate"**: items already injected in the same session are deduplicated (counted as an evaluation without injection), so repeatedly asking the same thing in one session lowers the number. Per-block averages keep two decimals; fact average + raw average = total average.
- **Data & privacy**: appended only to the local `injection-stats.json` (atomic write + cross-process lock, at most 120 samples ≈ 13 KB; the write lock waits 300 ms and the sample is dropped if still held). Each sample holds only numbers and a timestamp (counts / chars / bytes / estimated tokens / time) — **no injected body text, no raw queries, no fact ids/titles, no session ids**, no network, no model calls, and `private`/`isolated` filtering is unchanged (only the final post-filter injected volume is recorded). Corrupt files and write failures are fail-soft and never affect auto-recall. Nothing is mixed into `facts.jsonl` / `facts-usage.json`.
- **APIs**: `GET /api/wb/injection-stats` (read-only; `sampled:false` when empty, the UI then shows "no auto-injection samples yet" instead of zeros; returns `enabled` / `coreLocked` / `reloadRequired` / `configured`); `POST /api/wb/injection-stats/toggle` (`{enabled:true|false}`, behind the same `/api/wb/` write defenses: loopback Host + same-origin Origin + `x-wb-request` + JSON Content-Type + 64 KB limit; writes `injectionStats` into `workbench-config.json` and **honestly returns `reloadRequired`** — sampling state is read at plugin startup, a host reload is required, it is not faked as immediate, and old samples are not deleted; `core` returns `core_locked`).
- **Toggle**: off by default (`injectionStats: false`, opt-in, `full` only). Enable via `injectionStats: true` in YAML or the overview card's "start sampling (local numbers only)" button (reload required). After disabling, existing samples remain visible with a "sampling off (old samples shown)" caption; a saved-off-but-not-reloaded state is labeled "saved off · reload required (old samples kept)".

`edition` (`'core' | 'full'`, transitional default `full`) controls the tool surface: `core` registers only the 14 above, keeps companion/lab text out of the injected card and force-disables `owner` / `shadow` / auto-distillation; `full` keeps 35 tools (core 14 + advanced 7 + companion & personal log 10 + experimental 4). Full tool table, companion, shadow-run, billion-context read-only import, single-owner compaction engine, reflection details, M3 safety details, M4 performance & index, full configuration: see [ADVANCED.md](ADVANCED.md) (Chinese: [ADVANCED.zh.md](ADVANCED.zh.md)).

## Data & privacy boundaries

- **Local-first**: memory reads, writes and recall stay local; no built-in credentials. Only the model-call paths stated below send content out. Data dir defaults to `~/.dsh/memory-tracks/` (overridable via `dir`), completely separate from DSH profiles; uninstalling never deletes data.
- **Only opt-in exceptions**: auto-distillation (`autoDistill` / `distillDaily`, off by default, `full` only, needs an API key) calls the model service you explicitly chose and configured (OpenAI-compatible endpoint; no default vendor, no default model); the single-owner compaction engine (a supported capability in `full` since 1.3.0-rc.5, **enabled by default** when `owner` is not explicitly written — explicit `owner: false` and a Workbench disable are always respected, `core` force-disables it) summarizes via your configured model route and makes real model calls (real costs; stats in `owner-stats.json` hold numbers only, never summary text). When the host's built-in or another compactor already holds the seat, host modules are missing or incompatible, it yields safely (fail-soft, no seat-grabbing, chat unaffected; status and reason visible in Workbench → Organize → Conversation compaction). Disabling and reloading returns compaction to the host. Both are force-disabled in `core`.
- **Optional semantic recall**: `@huggingface/transformers` is an optional peer dependency; weights for `Xenova/bge-small-zh-v1.5` (MIT) are no longer bundled. Users supply the runtime and download the model themselves into `<dataDir>/models/` or `autoRecallModelCache`, or use the explicit preparation entry (Workbench → Organize → Model distillation settings → "Semantic recall (optional)" card with consent, or `node scripts/semantic-setup.mjs prepare --yes`); the plugin never downloads anything silently, and the download source is restricted to the official `https://huggingface.co` or a loopback mirror. Inference is local. Without the library or model, recall falls back to literal matching and `mem_status` states the reason — core tools keep working. See `models/README.md` for layout, default `q8`, and checksums.
- **No "absolutely secure" claims**: the data is plain JSONL on your machine; anyone who can read the directory can read it; there is no encryption at rest. `ns=private` / `ns=isolated` are in-plugin filters (kept out of auto reports, health samples and merge suggestions), not encryption.
- **Never delete / recoverable**: the raw track is never auto-deleted (old days are compressed into `archive/` only after verified success); superseded facts stay; `mem_restore` fills only, never overwrites or deletes; backups live inside the data dir — copy them out before clearing; deleting the data dir resets everything.
- **Upgrade/downgrade**: 1.1.0 reads v1.0.2 data directly, no migration; the old version can read data written by the new one (`raw/` and `facts.jsonl` formats unchanged).
- The host compaction engine is taken over by the single-owner engine when it can safely hold the seat (`full`, default since 1.3.0-rc.5, explicit-off respected); otherwise the host keeps its own compaction.

## Data location

```
memory-tracks/
├─ raw/2026-11-25/<session>.jsonl   raw quotes, append-only
├─ archive/2026-11.jsonl.gz         archived old days (moved out only after verified compression)
├─ facts.jsonl                      facts, one per line, with ref / supersedes
├─ backup/                          mem_backup .tgz files (inside the data dir; copy out before clearing)
├─ index/raw-index-v1.jsonl         rebuildable index cache (not data; delete and it rebuilds)
├─ diary/  experiences/  cards/     diary, experiences, method cards
├─ reflections/  export/  trace/    reflection reports & cursor, exports, experimental output
└─ models/README.md                 optional local semantic model slot, download and checksum notes (no weights)
```

Deleting this directory starts from zero and leaves no host state behind.

## Further reading

- [README](../README.md): 5-minute quick start, minimal config, backup/restore, FAQ (Chinese)
- [ADVANCED.md](ADVANCED.md) / [ADVANCED.zh.md](ADVANCED.zh.md): advanced & experimental (EN / ZH)
- [DETAIL.zh.md](DETAIL.zh.md): Chinese version of this page
- [SECURITY.md](SECURITY.md) / [SECURITY.zh.md](SECURITY.zh.md): security & privacy (key protection, threat model, local HTTP defense)
- [FAQ.zh.md](FAQ.zh.md): plain-language FAQ (install, cost, turn off networking, backup/restore)
- [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md): release checklist
- [CHANGELOG.md](../CHANGELOG.md): change log and compatibility notes (including 1.2.0)
