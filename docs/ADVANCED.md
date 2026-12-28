# Advanced & experimental (dsh-memory-tracks)

> For `edition: full` users, self-hosted configurations and experimental capabilities. Ordinary users only need the 5-minute quick start in the [README](../README.md) (Chinese; an English TL;DR is there too). This file mirrors [ADVANCED.zh.md](ADVANCED.zh.md).

## Edition

`edition` decides which tools are registered, what the injected card says, and which automatic hooks run:

| Edition | Tools | Audience | Notes |
|---|---|---|---|
| `core` | 14 | Public core (recommended for ordinary users) | Registers only the 14 core tools; injected card mentions no companion/lab capabilities; `owner` / `shadow` / auto-distillation are force-disabled even if set to `true` |
| `full` | 35 | Full compatibility (advanced / self-use) | core 14 + advanced organization 7 + companion & personal log 10 + experimental 4; behaviour identical to the previous version |

- **Transitional default is `full`**: omitting `edition` (or `undefined`) keeps the existing behaviour so existing users do not lose tools on upgrade.
- **Explicit values take effect**: `edition: core` or `edition: full`; any other value (wrong case, empty string, number, …) **throws** explicitly and is never silently treated as `full`.
- **`core` is not just fewer tools**: hidden tools exist neither in the registry nor in internal `localTools` (uncallable); the injected card and compaction snapshot never mention hidden tool names or companion text; `owner: true`, `shadow: true`, `autoDistill: true`, `distillDaily: true`, `injectionStats: true` have no effect in `core`; generic `autoRecall` and auto reflection keep their defaults.
- **Experimental 4** (`mem_source_status`, `mem_source_link`, `mem_trace`, `mem_shadow_report`) and **companion 10** exist only in `full`, never in the public core.
- Layers: **core 14** = `mem_note`, `mem_recall`, `mem_glance`, `mem_read`, `mem_status`, `mem_search`, `mem_timeline`, `mem_chain`, `mem_reflect`, `mem_import`, `mem_export`, `mem_backup`, `mem_restore`, `mem_vault`; **advanced 7** = `mem_card`, `mem_card_used`, `mem_recall_used`, `mem_rule_used`, `mem_intend`, `mem_exp`, `mem_distill`; **companion & personal log 10** = `mem_diary`, `mem_letter`, `mem_poem`, `mem_mood`, `mem_mark`, `mem_days`, `mem_greet`, `mem_night`, `mem_fridge`, `mem_anniv`; **experimental 4** = `mem_source_status`, `mem_source_link`, `mem_trace`, `mem_shadow_report`.

## Module switches (`disabledModules` / workbench toggles, new in the 1.1.0 candidate)

**`edition` is only the initial preset, not a hard cap**: under `core` the 21 optional modules are off by default (only the 14 core tools register), under `full` they are all on by default (35 tools). In either edition you can toggle any of the 21 optional modules on the local workbench page `/ui` (功能开关) — enabling really registers the tool, disabling unregisters it and blocks calls; changes apply immediately and persist across restarts. Initial off-switches can also be set in config:

```yaml
    disabledModules: [mem_diary, mem_shadow_report]   # only the 21 optional module tool names; unknown/core names ignored; omit = all on
```

- **Backward compatible**: a new field; old configs (no `disabledModules`, no `workbench-config.json`) behave as before — `full` keeps 35 tools, `core` keeps 14. The 14 core tools are fixed and cannot be switched off.
- **Persistence (user override layer)**: toggles from the workbench are written to `<dir>/workbench-config.json` (v2: `{ version: 2, edition, overrides: { <tool>: true|false }, disabledModules: [...], updatedAt }`, atomic temp-file + rename). `overrides` records only modules the user toggled by hand; modules without an override follow the current `edition` preset (`core` off, `full` on); `disabledModules` is the derived effective off-list. The file wins over the config field; delete it to return to the `edition` preset. Legacy v1 files (only a `disabledModules` list) are read as “listed = off, others follow the preset”. Disabling only stops the module; no data is deleted.
- **Immediate effect**: registration changes apply immediately in any edition (no `EDITION` rejection, no need to switch to `full` first) — disabling calls the disposer returned by the host `ctx.tools.register`, removes the tool from the usable set, and the wrapped `execute` also rejects stale references with 「已在工作台关闭」; enabling re-registers when needed.
- **Requires reload**: `mem_distill` background distillation (`autoDistill` / `distillDaily`) and the `mem_shadow_report` `shadow` listener are read at startup only **when set in YAML**; `autoDistill` / `distillDaily` can be changed in the workbench (「自动整理 → 模型归纳设置」) and take effect immediately after saving. `maybeDistill()` also skips when `mem_distill` is disabled. The workbench states this on the module row.
- **Tests**: `tests/workbench.test.mjs` covers switch API persistence, restart persistence, stale-def rejection, re-enable, enabling/disabling optional modules under `core` with immediate effect and restart persistence, fixed core 14, old-config and v1-file compatibility, and `/ui` page/API safety.

## Use calibration (`mem_recall_used` → fact recall, v1.2 in development)

`usedOk` / `usedMiss` written by `mem_recall_used(ids, ok, note)` now take part in **fact-track** recall ordering (`mem_recall`, `mem_glance`). The pure functions live in `lib/usefulness.mjs`; no new dependencies:

```text
ok      = max(0, usedOk) + max(0, legacy inline usedOk)
miss    = max(0, usedMiss) + max(0, legacy inline usedMiss)
utility = (ok + 2) / (ok + miss + 4)      // prior 4, neutral 0.5
factor  = 0.9 + 0.2 * utility             // always within [0.9, 1.1]
adjustedScore = rawScore * factor         // exactly 1.0 with no feedback
```

- Only candidates that already passed the original gates are reranked: `mem_recall` legality/privacy/time window/supersession/`rawScore > 0.06` are unchanged, the raw track is untouched and the response format is unchanged; `mem_glance` keeps its `rel/sem` admission, `slice(0, k)` and 0.7 relative gate on raw scores and only reranks the final `kept` set, so negative feedback never drops rows; each row gains an optional `factor` field. `mem_search`, `mem_chain`, injection, reflection, merge, archive, lifecycle, isolated/private filtering and graph data are unaffected; `mem_recall_used` write semantics are unchanged.
- Negative or non-numeric values count as 0; `hits` is ignored; repeated feedback can never exceed `[0.9, 1.1]`; `facts-usage.json` is refreshed by file version before each recall.
- Workbench: `/api/wb/facts/detail` adds a read-only `calibration` (`usedOk`/`usedMiss`/`evidenceTotal`/`utility`/`factor`, up to 4 decimals) and the fact detail shows one 「使用校准」 line; `usedNote` text is never shown.
- Reset: clear the matching records in `facts-usage.json` (or set the file to `{}`) to return to neutral `1.0` and the original order; no fact-deleting API is added.

## Tools (`edition: full`, 35)

> Full list for `edition: full`. `edition: core` registers only the 14 core tools (above). The short core table is in the [README](../README.md#工具edition-core-14-个).

| Tool | What it does |
|---|---|
| `mem_note` | Record one fact/decision/lesson/principle/preference; optional `ref` and `supersedes` |
| `mem_recall` | Literal search over both the raw track and the fact track; each hit carries a `rid`; accepts `since`/`before` (`2026-11-20` or `7d`/`12h`); the fact track skips superseded, `audit: "no"` and `expired` facts by default (before the top-k slice) |
| `mem_glance` | Quick relevance lookup: the most relevant facts for one sentence, one per line |
| `mem_card` / `mem_card_used` | Find method cards by question / report whether a card helped |
| `mem_recall_used` / `mem_rule_used` | Report whether a recall result or rule was actually useful |
| `mem_read` | Fetch the original by `rid`, verbatim |
| `mem_chain` | Follow references across facts, quotes, method cards, rules and principles |
| `mem_status` | Out-of-the-box self-check: edition & tool count, data dir writable, semantic recall state (on/off/pending/literal + reason), web port; plus raw/fact counts, today's raw, debts |
| `mem_intend` | Open/close an open thread, optionally with a due date |
| `mem_diary` | Append to `diary/<date>.md` |
| `mem_exp` | Write a keyword-triggered experience (`when`) |
| `mem_timeline` | Browse the raw track by day |
| `mem_import` | Import historical JSONL/JSON quotes; duplicates skipped |
| `mem_export` | Export facts, threads, diary and experiences as readable Markdown |
| `mem_letter` | Write / list / read letters |
| `mem_poem` | Assemble a doggerel from one day's quotes, verbatim, each line with a `rid` |
| `mem_distill` | Unified entry: `action=run` (needs an explicitly enabled external model), `review`, `undo` |
| `mem_reflect` | Unified entry: `report` (health/conflicts/merge suggestions, writes report & cursor; `dryRun:true` writes nothing), `merge`, `recap`, `commit` (only with explicit `decisions`) |
| `mem_mood` | Eight-dimension mood state (with half-life) |
| `mem_mark` | Pin a milestone |
| `mem_days` | Start date, day count, raw/fact/milestone/diary/experience counts |
| `mem_greet` | Local greeting by hour and mood |
| `mem_night` | Pick one quote from a day plus a good-night line |
| `mem_fridge` | Pull one quote older than three days |
| `mem_anniv` | Detect MM-DD anniversaries from milestones |
| `mem_backup` / `mem_restore` | Whole-directory backup / fill-only restore |
| `mem_search` | Search quotes, facts, diary, letters, experiences, milestones |
| `mem_vault` | Open the local read-only memory book (`http://127.0.0.1:18800/memory` by default) |
| `mem_source_status` | Read-only status of the billion-context source DB and `trace/`; writes nothing |
| `mem_source_link` | Read-only alignment of the raw track with billion-context text groups; dry-run by default, `apply: true` writes `trace/` files and `msg-index.json`; never modifies the live bili DB |
| `mem_trace` | Look up links and covering blocks by raw rid / uid / bili msg_id / bili ref; read-only. msg_id matches raw; a bili ref like `m00003` is a per-session sequence and needs a `session` hint or a link hit, otherwise empty with a hint |
| `mem_shadow_report` | Read-only summary of `trace/shadow.jsonl`: requests, would_rewrite rate, token and prefix-repay estimates, id-space mismatches; optional `session` filter |

The old split tools (`mem_dream`, `mem_health`, `mem_conflict`, `mem_recap`, `mem_distill_review`, `mem_distill_undo`) are no longer registered separately; they live inside `mem_reflect` and `mem_distill`.

## Companion & personal log (full only)

`mem_diary`, `mem_letter`, `mem_poem`, `mem_mood`, `mem_mark`, `mem_days`, `mem_greet`, `mem_night`, `mem_fridge`, `mem_anniv` are private companion-style uses. The capability is kept, but they are **not part of the public tool surface**; in `core` they are unregistered and never mentioned in the injected card. Their data lives in the same data directory (`diary/`, `letters/`, `mood.json`, `marks.jsonl`, …) and does not affect the core tools.

## Reflection: tail first, then backfill history

`mem_reflect` runs local rules only by default; `report` writes the report and cursor into `reflections/`, and `dryRun: true` writes nothing:

- **First run** takes the tail of the last `reflectRecentDays` days (default 3), storing `tail` and `tailStartKey`; later new raw records are taken incrementally after `tail`.
- **Backfill** runs when there is no new tail: from the earliest unreflected raw record forward until `tailStartKey`, without repeating the tail; an explicit `mode: "backfill"` does the same.
- **Time-hole patching**: late records that fall into an already-processed range but were not covered by any window (e.g. `mem_import` history) are picked up on the next round without duplication.
- Cursors, daily counts and last-run info live in `reflections/state.json`; each report is saved to `reflections/<time>-<runId>.md`. `dryRun: true` writes no reflection traces. A corrupt `state.json` is first renamed to `state.json.corrupt-*` with a warning, then reset — progress is not silently lost.
- Only one `report` runs per process at a time (manual and automatic share it); concurrent requests return `status: "busy"` and are not double-counted.
- Private records (`ns=private` / `ns=isolated`) never enter summaries, health samples or merge suggestions, and `merge` / `commit` never cross namespaces; each health/conflict/merge item carries a fact id, and `highlights` only contain user quotes with `rid`/time so you can check the source.
- At most 2 completed runs per day by default (1 tail + 1 backfill), up to 200 records each; nothing new returns `status: "nothing"`; hitting the cap returns `status: "limit"` without writing the cursor.
- Auto-trigger runs only after `reflectIdleMinutes` idle minutes (default 15); user activity aborts the current batch and reschedules; an aborted run writes no cursor and consumes no quota; repeated interruptions back off. `reflectAuto: false` turns it off.
- `merge` is a dry run by default; `commit` requires explicit `decisions: [{ keep, drop, reason? }]` before it attaches `supersedes` and `tidiedBy: "reflect-commit"` to the kept fact — "tidying" never edits facts on its own.

## Data safety & recovery (M3)

**Backup → copy out → restore (recommended)**

1. Call `mem_backup` (optional `label`; Chinese/spaces go into the filename). The archive lands in `<dir>/backup/memtracks-<time>[-<label>].tgz` — **inside the data directory**.
2. **Copy the archive outside the data directory before clearing it** (desktop, USB stick) — clearing removes `backup/` too.
3. Call `mem_restore({ path: "<absolute path of the copied .tgz>", dryRun: true })` to preview (`wouldAdd` / `skipped` / `sample`), then `dryRun: false` to write.
4. After restore, `mem_recall` / `mem_read` / `mem_card` work again; original `rid`s, fact ids, `supersedes`, backlinks, method cards, diary and milestones come back as they were.

- **Pure-Node .tgz** (`lib/archive.mjs`, ustar + PAX, Chinese/long paths): backup/restore **no longer call the system `tar`**, so a GNU tar earlier in PATH (which treats `C:/...` as a remote host and fails) cannot break it. The archives list fine with Windows `bsdtar`.
- **Fill only, never overwrite, never delete**: existing non-empty local files are skipped (`skipped`); a locally edited `facts.jsonl` is kept; extra local files are untouched. Only exception: a local **0-byte placeholder** (pre-created `facts.jsonl` / `alerts.jsonl`, or an empty shell after clearing) is filled from the archive if the archive copy has content (`filled` count). `mem_restore` returns `{ dryRun, wouldAdd, skipped, added, filled, sample }`; a partial failure returns `{ error: "恢复未全部完成（成功 N，失败 M）：…", failed }` instead of throwing.
- **Path safety**: the `.tgz` is parsed and every path is validated in memory before anything is written (no extract-to-temp-then-check). `../`, absolute `/x`, drive letters `C:/x`, UNC, backslashes, NUL, and symlink/hardlink/device entries are rejected — the whole archive is refused, nothing is written, `code: "EUNSAFEPATH"`. Bad archives (not gzip, truncated gzip, bad tar checksum, truncated data, plain text) return `code: "EBADARCHIVE"` without crashing or writing. Limits: 2 GiB total, 50000 entries (zip-bomb guard). Directory-form backups go through the same path validation. Writes go to `<target>.restore-tmp-<pid>-<time>-<rand>` then `rename`, leaving no half files.
- **The backup itself**: `mem_backup` creates `backup/` and writes a probe file to prove writability (otherwise "备份目录不可写（…）"); skips `backup/` (no recursion), `.plugin-manager/`, `.memory-tracks.lock` and `*.tmp-*`; writes a temp `.tgz` then renames. Returns `{ file, files, bytes, name }`.

**Bad data / half writes / unwritable**

- Bad or half lines in `facts.jsonl`: startup and recall skip them, valid facts are returned; **bad lines are kept byte-for-byte** — even after new facts or a `mem_reflect commit` rewrite they remain.
- Bad/truncated lines in `raw/` JSONL: logs/recall/read do not crash; valid quotes are searchable; **the raw track is never rewritten "to fix" it**. Appends add a newline first if the file does not end with one, so a half line never merges with the next record.
- Unwritable data dir (read-only, occupied by a file of the same name, …): `mem_status` reports `dirWritable: false` and `dirError`; facts already in memory can still be recalled; read-only core capability works. Every write tool (`mem_note` / `mem_diary` / `mem_exp` / `mem_intend` / `mem_mark` / `mem_letter` / `mem_mood` / `mem_export` / `mem_backup` / `mem_import`) returns a structured error (`{ error: "…写不进去（code）" }` or `{ ok: false, reason }`), never throws, leaves no `.tmp-` files; a raw-track write failure only logs a warning. A failed fact write leaves the in-memory count unchanged.

**Concurrency boundaries**

- All writes go through one in-directory lock `<dir>/.memory-tracks.lock` (`O_EXCL`; retries up to 5 s, a lock older than 15 s is treated as a crash leftover and cleared; Windows pending-delete `EPERM`/`EACCES`/`EBUSY` are also retried as busy). Appends (`facts.jsonl`, `raw/*.jsonl`, `diary/*.md`, `marks.jsonl`, …) and whole-table rewrites (`atomicWrite`: temp file + rename) happen under the lock.
- `saveFacts` re-reads facts on disk under the lock and merges ids appended by other processes before writing back, so a rewrite cannot swallow concurrent appends.
- **Verified**: single-process `Promise.all` of 40 `mem_note` + 20 `mem_diary` all succeed, unique ids, no leftovers; 3 separate processes × (25 facts + 20 quotes) alternating writes to one directory: 75 facts / 60 quotes / 0 bad lines / no lock or temp leftovers.
- **Not supported / not covered**: `O_EXCL` lock reliability on network filesystems (SMB/NFS) is unverified; when a whole-table rewrite (`mem_reflect commit` / dream) races with another process's append, the merge keeps new ids but final line order may differ from a single-process order; single facts/quotes larger than a few MB are untested.

## Upgrade / downgrade compatibility

- **v1.0.2 → 1.1.0 needs no migration**: the new version reads old data directly, writes no migration marker and rewrites no old file. `tests/upgrade.test.mjs` uses `tests/fixtures/m3-v102/` (generated from the published v1.0.2 source frozen verbatim via `git show HEAD:index.js` into `tests/fixtures/v102-index.js`; all content is fictional) to verify that under both `edition: full` and `core` the raw count/`rid`s, fact totals/live/superseded, `mem_recall` / `mem_glance` / `mem_read` / `mem_chain` / `mem_card` / `mem_search` / `mem_timeline` / `mem_export` all match; SHA-256 of `raw/` and `facts.jsonl` is unchanged after read-only operations.
- **Downgrade is possible**: after normal use of the new version (quotes/facts/diary/milestones/mood/experiences/backup), running v1.0.2 source on the same directory: `apply` does not throw, old data is readable, facts and quotes written by the new version are readable too (the new `rid` format parses in the old version), and the old version can keep writing. New helper files such as `facts-usage.json` do not affect it.
- Before upgrading, still run `mem_backup` and copy the archive out of the data directory.

## Uninstall / reinstall and the data directory

- **Data is not in the profile**: the default data dir is `~/.dsh/memory-tracks/` (or your `dir`), completely separate from DSH profiles (`~/.dsh/profiles/<name>/`). The plugin never reads or writes profile directories.
- `dsh plugin --profile <name> remove dsh-memory-tracks` only removes the plugin from that profile's `dependencies` and `dsh.profile.bundles`, leaving other plugins and `@deepseek-ai/dsh-base` alone; **it never deletes the data dir** (verified in an isolated `DSH_HOME` temp profile: `add link:…` → add an unrelated plugin → `remove` → `add link:…`; other deps unchanged, no data dir inside the profile).
- Whether to keep or delete the data dir **is your call**: delete `~/.dsh/memory-tracks/` by hand to start fresh, or leave it. Reinstalling with the same `dir` finds the data again.
- Moving machines: `mem_backup` and copy the archive out → install the plugin on the new machine → `mem_restore({ path: "…tgz", dryRun: true })` → `dryRun: false`.

## Performance & rebuildable index (M4)

On a synthetic corpus of 10,500 quotes + 3,200 facts, common queries stay sub-second; before/after numbers are in `bench/results/`.

- **The raw index is a disposable cache** (`lib/raw-index.mjs`): the truth is always the files in `raw/` and `archive/`; the index is only an acceleration layer at `<dir>/index/raw-index-v1.jsonl`, and **never modifies a byte of `raw/` or `facts.jsonl`** (SHA-256 unchanged after read-only operations; tests enforce it).
- **Lazy build**: startup does not scan raw; `mem_status` only does a light inventory (file size/mtime + line count, no JSON parsing); the first operation that needs raw content (`mem_recall` / `mem_search` / `mem_read` / `mem_timeline` / reflection reports …) builds the full index. Build/load/persist are **chunked async** (yield every ~8 ms), so the host is not blocked for long.
- **Incremental reuse**: the cache keys per file on `size + mtimeMs`; unchanged files are reused, changed ones re-parsed individually; grams are precomputed per record, so `mem_recall` does not re-tokenize. Writes to `raw/`, imports and archiving invalidate the index in-process.
- **Rebuildable / automatic fallback**:
  - Delete `index/` → rebuilt automatically next time (idempotent).
  - Corrupt, half-written, missing-field or version-mismatched cache (`v` ≠ current `RAW_INDEX_VERSION`) → discarded and rebuilt from the originals; `mem_status.index.reason` says why (e.g. 「索引损坏：头行解析失败」「索引版本不匹配（v=…，需要 v=1）」).
  - Unwritable index dir (read-only, occupied by a file, …) → no error, queries keep working from an in-memory index (`cache: "unwritable"`).
  - Any index exception is swallowed: `mode: "fallback"` falls back to direct file scanning, same as the old behaviour.
- **`mem_status` diagnostics**: a new `index` object — `mode` (`unbuilt` / `inventory` / `ready` / `fallback`), `cache` (`none` / `hit` / `rebuilt` / `corrupt-rebuilt` / `version-rebuilt` / `unwritable`), `reason`, `files`, `lines`, `records`, `buildMs`, `cachePath`, `cacheBytes`, `cacheWrites`, `persistFails`; rendered line 「原文索引：… · 缓存 …（原因）」.
- **Hot-path work**: fact bigrams and the superseded/dead set are cached by `facts.length`; `mem_conflict` and `dream` merge suggestions in reflection replace the O(n²) all-pairs comparison with "rare-prefix filter + inverted-index candidates + full-set verification", producing output identical to the old implementation (order, pair count, suggestions).
- **Self-benchmark** (temp dirs and synthetic corpus only; no network, no model download):

```bash
# 1) Deterministic synthetic corpus (same seed = byte-identical; writes only to an empty dir; refuses drive roots, home, the repo, real ~/.dsh/memory-tracks)
node bench/gen-corpus.mjs "%TEMP%/m4corpus" --records 10500 --facts 3200 --days 35 --seed 20261220
# 2) Benchmark (warm median/p95/max + cold processes + RSS/heap + per-case event-loop delay; writes bench/results/)
node bench/m4-baseline.mjs --label after --dir "%TEMP%/m4corpus" --runs 5
# Compare with the frozen baseline (--module points at the old index.js)
node bench/m4-baseline.mjs --label before --dir "%TEMP%/m4corpus" --runs 5 --module <old>/index.js
```

- **Not covered / limits**: event-loop delay was measured on the synthetic corpus only; a single very long record (a 10k-char line) is still parsed synchronously; the index cache is about 70% of the raw size (~4.4 MB at 10k records, uncompressed); every operation still stats raw files for freshness (420 files ≈ 30 ms), 100k files untested; `.gz` archives need whole-file decompression; `mem_search` is slightly slower after (22.5 vs 19.2 ms), still within threshold; the gain is latency bought with cache, memory grows a little — do not claim "faster and leaner across the board".

## Full configuration

Every option has a default; omitted options use the default. The grouped view (basic / common / experimental) is in the [README](../README.md#配置分组); the full list (including experimental) is:

```yaml
- id: memory-tracks
  name: dsh-memory-tracks
  config:
    dir: ~/.dsh/memory-tracks       # data directory
    edition: full                   # core (14 tools) | full (35 tools); transitional default full
    inject: true                    # inject the small card into the system prompt
    order: 955                      # card order
    recentFacts: 4                  # recent facts on the card (0–10)
    webPort: 18800                  # read-only memory book /memory port (127.0.0.1 only)
    allowedWorkspaceDirs: []        # optional: only sessions under these workspace dirs may read/write/inject/auto-recall; empty = legacy all-session behavior
    maxRawDays: 40                  # older days archived into archive/ (raw never deleted)
    mergeAt: 0.6                    # auto-merge threshold for same-topic facts (0.5–0.95)
    dreamIdleHours: 3               # idle hours before a local tidy-up run
    debtWords: ['记住', '记下', '别忘', '记一下', '记着', '你要记得']  # "remember" words that open a debt if nothing is recorded
    autoRecall: true                # automatic recall (local search)
    autoRecallMax: 3                # max items (1–5)
    autoRecallThreshold: 0.55
    autoRecallMinChars: 4           # shorter messages do not trigger recall (2–20)
    autoRecallSnippet: 80           # snippet length (40–160)
    autoRecallSemantic: true        # literal + local semantic
    autoRecallModel: Xenova/bge-small-zh-v1.5
    autoRecallDtype: q8             # q8 (default, user-supplied ~24 MB); or fp32 (~95 MB)
    autoRecallSemThreshold: 0.55
    autoRecallLitWeight: 0.4
    autoRecallSemWeight: 0.6
    autoRecallModelCache: ''        # semantic model dir (empty = <dataDir>/models/)
    reflectAuto: true               # idle auto reflection (local rules only)
    reflectIdleMinutes: 15
    reflectMaxPerDay: 2             # 1–5
    reflectRecentDays: 3            # 1–14
    reflectBatchSize: 200           # 1–500
    py: python                      # optional vault generator python
    genScript: ''                   # optional vault generator script
    # ---- full only; force-disabled in core; all off by default below except owner compaction ----
    autoDistill: false              # needs an API key; also toggleable in the workbench (effective immediately)
    # no default vendor: leaving these empty = not selected (manual and background distillation unavailable; local rule-based reflection unaffected)
    # distillProvider: dashscope    # optional: dashscope (Alibaba Cloud Bailian) | openai (OpenAI-compatible)
    # distillModel: <model name offered by the chosen provider>   # required, no default model
    distillBaseUrl: ''              # advanced: base URL (empty = the chosen provider's default; remote HTTPS only, loopback may use HTTP)
    distillSecretsDir: ''           # workbench key file directory (empty = per-user config dir, outside the data dir)
    distillKeyPath: ''              # or env DASHSCOPE_API_KEY / DASHSCOPE_API_KEY_FILE
    distillMinNew: 200
    distillMaxPerDay: 2
    distillDaily: false
    distillThemesPerDay: 2
    distillPerTheme: 2
    shadow: false                   # shadow-run observer; true registers the llm/stream listener
    shadowDir: ~/.dsh/memory-tracks/trace   # default <dir>/trace; must match the mem_source_link apply trace dir
    biliDbPath: ''                  # billion-context source DB (default ~/.local/share/billion-context/sessions/index.db)
    owner: false                    # example sets explicit off; under full, omitted owner defaults to on since 1.3.0-rc.5; explicit false and workbench disable are respected; core force-off
    ownerMode: engine
    ownerThresholdRatio: 0.75       # 0.05–0.99
    ownerRetainRatio: 0.16          # optional raw-tail retention, 0–0.95; omitted on 0.4+ means 0 (rc1 retainTail=false), legacy 0.3 default 0.16
    ownerHeadroomTokens: 0
    ownerSummaryMaxTokens: 32768
    ownerMaxOverflowRetries: 1
    ownerCompactionRetries: 1
    ownerAuto: true
    ownerSummarizationProvider: ''  # empty = follow the configured/answered route
    ownerSummarizationModel: ''
    ownerHostRoot: ''               # optional host module root (auto-detected by default)
    injectionStats: false           # experimental: local read-only stats for auto-injected context size / recall overview (off by default, full only; toggle in the workbench overview card, reload required)
```

- **Shadow-run observer (off by default)**: only `shadow: true` registers the `llm/stream` listener, which observes requests without modifying them or consuming/rewriting the stream; each request appends only coarse numbers and id counts to `shadowDir/shadow.jsonl` (no prompt text). Text mapping prefers `trace/msg-index.json` (the compact index from `mem_source_link apply`, a few MB) and only falls back to parsing `trace/messages.jsonl` for old traces. Summarise with `mem_shadow_report`; observer errors or write failures are swallowed and never affect the main request.
  - **Prefix repay scope**: `repay_est_tokens` only estimates the segment from the prefix break point `k` up to (not including) `first_hit_index` — changes after the first hit are not counted. When nothing is covered it estimates to the end of messages; the first request of a session records `prefix_changed: null` and repay 0.
  - **shadowDir scope**: the observer reads `<shadowDir>/blocks.jsonl` and `<shadowDir>/msg-index.json` (or falls back to `messages.jsonl`) and writes `<shadowDir>/shadow.jsonl`. If `shadowDir` points elsewhere it must be the `mem_source_link apply` trace dir, otherwise the manifest is missing and observation is skipped (`manifest_missing`).
- **billion-context read-only import (prototype)**: `mem_source_status` / `mem_source_link` / `mem_trace` read the bili source DB (default `~/.local/share/billion-context/sessions/index.db`, overridable via `biliDbPath` or the `db` argument) and the raw track read-only; output goes only to this plugin's own `trace/` (`blocks.jsonl`, `links.jsonl`, `messages.jsonl`, `msg-index.json`). Reading the live DB always copies `index.db` (plus existing `-wal`/`-shm`) to a temp dir first and opens the copy; no sidecar is created in the live DB directory; raw quotes are never modified.
- **Single-owner compaction engine (supported capability in `full`, **enabled by default since 1.3.0-rc.5** when `owner` is not explicitly written; `full` only — view/toggle in the workbench "Organize → Conversation compaction")**: registers `ctx.compaction` when enabled by default, by explicit `owner: true`, or by the workbench toggle stored as `compression.owner` in `workbench-config.json` (takes effect after restart); an **explicit `owner: false` (or a saved workbench disable) is always respected and never silently re-enabled**. Before taking the seat the engine probes the real host topology; if the host's existing compaction (compaction-basic or billion-context compaction) already holds the seat, billion-context is active, or host modules are missing/incompatible, it **fails soft**: no seat grabbing, the host keeps its own compaction, the plugin keeps loading, other tools stay available, and the status + reason (`blocked` / `failed` + code, with plain-language workbench guidance) is shown in the workbench. Disable and restart to switch back to host compaction. Single-owner means this session's compaction is owned solely by memory-tracks. It triggers at `agent/pre-step` (`ownerAuto: true`) or on context overflow; summarization uses the configured/answered model route (pin it with `ownerSummarizationProvider` / `ownerSummarizationModel`), sends the compacted conversation region to that model and makes real model calls (real costs; no workbench DPAPI key is used; quotes remain in the host session log and local `raw/`). Bounded retries and a circuit breaker: after 3 consecutive automatic compaction failures the breaker opens for 5 minutes and automatic compaction is skipped without calling the LLM; one success resets it; manual `/compact` is counted but does not trip the automatic breaker. Real stats persist to `<data dir>/owner-stats.json` (numbers only, no summary text). **"Saved (estimate)" means** the estimated tokens of the shadowed nodes minus the estimated tokens of the summary message: a local deterministic estimate (not a real tokenizer), **not a bill**, and it does not subtract the summarization call's own cost or retries. Since rc.5 each compaction also refreshes a **session-relevant snapshot** (`snap/<session>.json`, ≤900 chars, session facts/threads first, privacy-filtered, fail-soft) that keeps what the conversation was chasing after compaction; since rc.6 truncation is code-point safe (no broken surrogate pairs), dynamic text escapes `｜` and forged `【压缩快照】` headers, and an expired snapshot refreshes its timestamp even when the text is unchanged. Verified in a real DSH 0.3.0-rc.4 temporary environment (fresh DSH_HOME + headless profile + local 127.0.0.1 mock, no real key): cold long conversation, next-turn pre-step auto compaction, post-compaction continuation, restart replay via `--session-id` without duplicate compaction, raw track preserved, failure injection then recovery, circuit breaker, switch back to host compaction, and a real `/compact` command. For debugging set `DSH_OWNER_DEBUG=<absolute log path>`; zero overhead when unset.
- **Local semantic recall (optional)**: `@huggingface/transformers` is an optional peer dependency; core does not depend on it. Model weights are no longer bundled: `models/` contains only the `README.md` placeholder. Users who want semantic recall supply the runtime and download `Xenova/bge-small-zh-v1.5` themselves (default `q8`, ~24 MB) into `<dataDir>/models/Xenova/bge-small-zh-v1.5/` or `autoRecallModelCache`; the plugin never downloads them. Missing library, missing model or load failure falls back to literal matching (no error, no blocked core tools); `mem_status` reports 「已开启 / 已关闭 / 未安装语义模型（可选）… / 待加载（…）/ 字面模式（缺运行库/模型加载失败：原因）」 (when model files are not on disk the pending state says so explicitly and notes the plugin never downloads them automatically).
- **Auto-distillation**: calls the model service you chose (OpenAI-compatible `POST {baseUrl}/chat/completions`; both DashScope-compatible mode and OpenAI-compatible services use it) only when explicitly enabled and an API key is configured; off by default, no network otherwise. **No default vendor**: on a fresh install provider and model are empty; you must explicitly pick a provider and enter a model name (there is no default model). **What it sends (since 1.2.0)**: only public, live, non-superseded, non-expired facts with a passing `audit`; `ns=private` / `ns=isolated`, facts pointed to by `supersedes`, `audit:"no"` and `expired` are never sent; raw quotes are never sent; at most 120 facts per call, 120 chars per fact text, 16,000 chars for the whole fact list. Model output is only written as `experiences/work/auto-*.md` with `status: candidate` (no path to official experiences); entries whose `when` contains control chars/newlines/colons, `do`/`dont` > 200 chars, `evidence` not a real id from the sent set, or a fact id inside `do`/`dont` are rejected (`tests/distill-privacy.test.mjs` P1–P6).
- **Injected card**: a fixed short block per turn, kept slow-changing to avoid prefix-cache recomputation.
- **Auto-injection footprint / recall overview (experimental, `injectionStats`, off by default, `full` only)**: when enabled (`injectionStats: true`, or the "开启采样（仅本地数字）" button on the workbench overview card; the toggle is stored as `injectionStats` in `workbench-config.json`, same pattern as `compression.owner`, and **takes effect only after reloading the host** — it never pretends to apply immediately and never deletes old samples) each automatic recall (`agent/pre-step`, first step) appends one **numeric-only** sample to `<dataDir>/injection-stats.json` (rolling window of the last 120 samples, ~13 KB; only item counts / chars / bytes / estimated tokens / timestamp — **no injected text, no query, no fact id/title, no session id**). The workbench overview card shows actual auto-injections, the auto-injection rate, per-injection block size and estimated tokens, and a 30-sample trend (hollow bars = not injected / empty recall). "Auto-injection rate" = rounds that actually injected memory / rounds evaluated; items already injected in the same session are not injected again and count as not injected, so it is not a "retrieval success rate". Tokens are a deterministic local estimate (≈1 per CJK char, ≈1 per 4 other chars), not a real tokenizer and not billing. Force-disabled in `core` (even if `true` or toggled on); corrupt files or write failures fail soft and never affect normal auto recall; no network, no model calls. Samples are appended with an atomic write behind a cross-process lock (the lock waits 300 ms and the sample is dropped if still held); the rolling window keeps the last 120 samples **in write order, not re-sorted by timestamp**. There is no delete API; clearing `injection-stats.json` returns to the empty state.

## Complete data directory listing

Default `~/.dsh/memory-tracks/` (overridable via `dir`):

| Path | Content |
|---|---|
| `raw/<date>/<session>.jsonl` | Quotes, one per line: `{rid, uid, at, sid, who, text, norm, kind}` |
| `archive/<YYYY-MM>.jsonl.gz` | Archived old days; originals leave `raw/` only after verified compression |
| `facts.jsonl` | Facts / decisions / lessons / principles / preferences, one per line; `ref` back to the quote, `supersedes` to the replaced fact |
| `diary/<date>.md` | First-person diary |
| `experiences/` | Keyword-triggered experiences (`when`) |
| `cards/`, `marks.jsonl`, `mood.json`, `debts.json` | Method cards, milestones, mood, debts |
| `letters/`, `threads.jsonl`, `backlinks.json`, `blocks/`, `method/`, `health/`, `snap/`, `traces/`, `reflections/`, `export/` | Letters, threads, backlinks, blocks, method cards & rules, health samples, compaction snapshots, auto traces, reflection reports & cursor, exports |
| `trace/` | Output of read-only import and shadow-run: `blocks.jsonl`, `links.jsonl`, `messages.jsonl`, `msg-index.json` (`mem_source_link apply`) and `shadow.jsonl` (appended per request when `shadow: true`) |
| `models/` | `README.md` only: placeholder, download and checksum notes for user-supplied semantic weights (not bundled) |
| `backup/` | `mem_backup` `.tgz` archives (inside the data dir: copy them out before clearing) |
| `index/raw-index-v1.jsonl` | Rebuildable raw-track index cache (M4). **Not data**: delete `index/` and it rebuilds from `raw/` + `archive/`, same results |
| `alerts.jsonl`, `autocheck.jsonl`, `embeddings.json`, `facts-usage.json`, `sessions-era.json`, `distill-state.json`, `distill-daily.jsonl`, `auto-recall-seen.json`, `vault.html`, `vault-assets/` | Auxiliary state (alerts, self-check, vector cache, usage counters, session era, distillation state, vault page …) |
| `recall-receipts.json` | Workbench "Recent recall" receipts (last 60; query digest, fact id/layer/visibility class and truncated title of public items only; no raw quotes; private/isolated titles never stored) |
| `injection-stats.json` | Experimental (`injectionStats`, off by default, `full` only) auto-injection footprint stats: numeric-only rolling window ≤120 samples, no text/query/fact id; not created unless enabled |

`rid` is the key to read a quote back; `ref` points at the quote supporting a fact; `supersedes` points at the older version. **Supersede, never delete** — the old line stays on disk but stops being authoritative.

## meow-memory one-way import & mainline switch (1.2.0, offline, reversible)

- **`lib/meow-import.mjs` (CLI: `plan` / `apply` / `verify` / `rollback`, dry-run by default)**: imports **active** rows of `fact/lesson/rules/project/topic/soul/user` from a meow-memory SQLite DB (`<workspace>/.dsh-meow/memory.db`) into this plugin's `facts.jsonl`. Read-only snapshot: the DB (plus existing `-wal`/`-shm`) is copied to a temp dir before opening; no sidecar is created next to the source and the live meow DB is never written; source fingerprint (size + mtime + sha256) is compared before/after. No model calls, no new dependencies.
  - **Layer map**: `fact→L2`, `lesson→L3`, `rules→L4`, `soul→L5`, `user→L5`, `project→L2`, `topic→L2`; `kind` keeps the table name. `archived` / `stale` / other statuses are **never imported or revived**; empty content is skipped.
  - **Provenance**: `src = "meow:<table>:<sourceId>"` (also the idempotency key — reruns append 0); `imp` keeps original importance; the `meow` metadata object keeps table, source ID, original status, importance, `project/subcategory/goal/keywords/sourceSession/infoFrom/hitCount/createdAt/updatedAt/lastAccessedAt/lastVerifiedAt/corrected`; `at` = `created_at` (ms). `supersedes`/`audit`/`expired`/`ns` are not written — imported rows are live.
  - **Conflicts**: normalised exact match in own store → skipped as `exact-own`; same text within this run → first one kept (`exact-internal`); bigram dice ≥ 0.92 vs own → flagged `near-own` and still imported (`--near-dup skip` to skip); 0.6–0.92 recorded as `similar-own` for review. Conflict records carry IDs / hashes / dice only, never content.
  - **apply & rollback**: before writing, a full copy of `facts.jsonl` plus `manifest.json` (before bytes, appended lines, appended sha256, per-record IDs) goes to `<target>/backup/meow-import-<stamp>/`; `verify` re-checks "rerun adds 0"; `rollback <manifest.json>` checks the tail size and sha256 then restores the backup (refuses if written since, `--force` overrides). A missing trailing newline is added so lines never glue.
- **`lib/mainline-switch.mjs` (CLI: `plan` / `apply` / `verify` / `rollback`, dry-run by default)**: text-level edit of the profile's `cordis.patch.yml` that preserves ordering, comments and line endings. `recall` mode adds `enabled: false` under `meow-memory` (master switch: injection/reflection/tools all stop; data files stay intact, set `true` to restore) and flips `memory-tracks.autoRecall: false → true` (own auto-recall becomes the primary entry); `recall+card` also flips `memory-tracks.inject: false → true`. `apply` backs the original up to `../.memory-tracks-backups/before-mainline-switch-<stamp>/` with a sha256 manifest; `rollback` restores only when the current file still matches the post-switch sha256.
- **Tests**: `tests/meow-import.test.mjs` (92), `tests/mainline-switch.test.mjs` (43).

## Model distillation settings (workbench, 1.2.0)

The workbench Organize page gains a "Model distillation settings" card inside the existing five-card layout. It lets users configure model distillation without editing YAML or environment variables; **automatic calls are off by default** — only a manual test/distill, or auto mode once you enable it (auto candidate / daily distillation), requests the model service; **saving settings itself does not use the network**; no network without a key. The existing `distillKeyPath` / `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` keep working.

- **UI**: hint next to the title: "automatic calls are off by default; only a manual test/distill, or auto mode once enabled, requests the model service (saving settings itself does not use the network)"; status block (configured · source + tail / not configured; provider · model; whether background distillation is on; core lock; corrupt config; keyfile read error; key bound to a different target / legacy unbound key ignored); cost/privacy notice (testing and distillation send relevant memory snippets to the configured model service); fields: provider (the first option is a disabled placeholder "请选择模型服务"; options are DashScope (Alibaba Cloud Bailian) / OpenAI-compatible — **nothing is preselected or defaulted**, you must choose), model (initially empty, neutral placeholder, **no default model**), API key (`type=password`, write-only, never pre-filled), advanced Base URL; buttons: save, test connection, replace key (clears the input), clear key; toggles: auto candidate (`autoDistill`) and daily distillation (`distillDaily`), both off by default, with a note that once enabled they trigger background model calls on user messages / may cost money. Buttons are disabled while busy; success/failure/cleared/target-changed states are shown in Chinese (`role=status`, `aria-live=polite`). Local rule-based reflection never calls a model and is unaffected.
- **Same-origin API**:
  - `GET /api/wb/distill` -> `{ configured, keyConfigured, keySource, keySourceText, allowEmptyKey, keyTail, provider, providerLabel, model, baseUrl, baseUrlIsDefault, baseUrlInvalid, autoDistill, distillDaily, autoDistillDefault, distillDailyDefault, edition, autoLocked, storage, secretsDir, corrupt, keyfileError, providers[], defaultModel, runtime:{applyHint} }`. **Never returns plaintext or reversible ciphertext**; `keyTail` is `****` + last 4 chars only when the key length is >= 12.
  - `POST /api/wb/distill/save` (`{provider?, model?, baseUrl?, key?, autoDistill?, distillDaily?}`; empty/omitted `key` = keep the existing key **for the same service target**; `null` toggle = follow YAML) -> `{ ok, saved, ...publicState }`; invalid input -> `{ ok:false, code }` (`bad_provider`/`bad_model`/`bad_url`/`bad_toggle`/`bad_key`/`core_locked`/`write_failed`). **Key is bound to its target**: a workbench-saved key records `keyBind = {provider, baseUrl (normalized full URL)}`; changing only model/toggles or saving the same target with an empty key keeps it; changing provider or Base URL (different target) without a new key atomically clears the old key and returns `keyCleared:'target_changed'` plus `keyClearedText` (UI: "the service target changed, the old key was cleared, please enter the key for the new target"); supplying a new key atomically replaces it (old ciphertext is not left in the file).
  - `POST /api/wb/distill/test` (may carry unsaved `{provider, model, baseUrl, key}`; omitted `key` = currently resolved key) -> `{ ok, connected, status, ms, model, provider, keySource, message }` or `{ ok:false, connected:false, code, status, ms, error }`. **Target isolation**: when the requested provider/Base URL differs from the currently effective target, the effective key is never reused (whatever its source: workbench/env/keyfile); only an explicit `body.key` may be used for the new target, otherwise a remote endpoint returns `code:'no_key'` without sending anything. Sends a minimal `ping` request with `max_tokens: 1`, `temperature: 0`, 15s timeout; writes no facts/candidates/counters; loopback without a key is still tested.
  - `POST /api/wb/distill/clear` -> `{ ok, cleared, ...publicState }` (idempotent; clears only the workbench-saved key, keeps provider/model settings, does not touch keyfile/env).
  - All three POSTs reuse the existing guards: `x-wb-request: 1` required; `Origin`, when present, must be `http://127.0.0.1|localhost(:port)`; request body capped at 64KB.
- **Base URL rules** (`normalizeBaseUrl` in `lib/distill-provider.mjs`): empty = the provider's default URL, **only after you have explicitly chosen that provider** (DashScope `https://dashscope.aliyuncs.com/compatible-mode/v1`; OpenAI-compatible `https://api.openai.com/v1`); with no provider selected and an empty URL it is rejected; only `https:` and `http:`, with `http:` limited to `localhost`/`127.0.0.1`/`[::1]`; rejects userinfo, query strings, fragments, whitespace/control chars, length >500; normalizes the trailing slash and strips a trailing `/chat/completions`; requests `{baseUrl}/chat/completions`; `fetch` uses `redirect: 'manual'` and treats any 3xx as failure (`code:'redirect'`), so the key is never forwarded to another domain; no shell is used to build keys or URLs.
- **Adapter**: `callDistillModel` now goes through `chatCompletion()`: OpenAI-compatible `POST {baseUrl}/chat/completions` (`Authorization: Bearer <key>` only when a key exists; `temperature: 0`, `max_tokens: 2000`, `stream: false`), no default vendor or default model any more (empty `provider` / `model` is rejected without any request), plus the candidate / human-gate / read-only audit discipline (only `audit:ok` facts, >=3 pieces of evidence from 3 distinct dates, anti-fabrication dice<0.18 dropped, writes `experiences/work/auto-*.md` with `status: candidate`, never writes the fact track). Error bodies are read up to 2MB and never echoed whole; only a scrubbed Chinese message is returned (401 auth / 403 permission / 404 endpoint or model missing / 429 rate or quota / 400-422 rejected / 5xx unavailable / timeout / DNS / connection refused / certificate / network interrupted / unexpected response). The key is replaced with `***` in any exception text.
- **Key priority** (resolved live on read): **workbench-saved > explicit `distillKeyPath` (YAML or `DASHSCOPE_API_KEY_FILE`) > environment**. A workbench-saved key is only used when its `keyBind` matches the currently effective target (provider + normalized Base URL); otherwise it is not used and resolution falls back to keyfile / environment for the new target. Environment variables only honour the current provider's own variable: `dashscope` uses `DASHSCOPE_API_KEY` only, `openai` uses `OPENAI_API_KEY` only — **no cross-provider borrowing** (an old vendor's env key is never sent to the new endpoint). **Legacy records** (a `distill.json` key with no `keyBind`) are distrusted by default: dropped on read (`keyDropped:true`, status shows "legacy key record was not bound to a service target, ignored; please re-enter"), never used for requests; the next save or "clear key" removes the old ciphertext from the file — the user re-enters the key once. A loopback endpoint without a key is called unauthenticated and the status says so; a remote endpoint without a key counts as unconfigured (no network).
- **Key storage and threat model (1.2.0 OS-protected storage)** (`lib/distill-secrets.mjs` + `lib/os-dpapi.mjs`): stored in `distill.json` under the per-user config directory (Windows `%APPDATA%\\dsh-memory-tracks`, macOS `~/Library/Application Support/dsh-memory-tracks`, Linux `$XDG_CONFIG_HOME|~/.config/dsh-memory-tracks`; overridable via `distillSecretsDir` or `DSH_MEMORY_TRACKS_SECRETS_DIR`), **outside the `memory-tracks` data directory**, so it is not in backup tgz, `mem_export`, or data sync. **File format version 2**: `key = { enc: 'os-dpapi'|'safeStorage'|'plain', value }`, encrypted payload = `JSON { v:2, key:<plaintext>, bind:{provider,baseUrl} }`. Backend selection (all probed first; failure falls through; final fail-closed): (1) Electron-injected `safeStorage` must pass an "encrypt random nonce → decrypt must match" probe (`storage:'safeStorage'`); (2) on Windows, **DPAPI CurrentUser** is enabled by default (`storage:'os-dpapi'`, no Electron dependency): invokes system `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand` + `Add-Type -AssemblyName System.Security` + `ProtectedData::Protect/Unprotect(..., CurrentUser)`; data only via stdin/stdout (base64), never in command line / env / temp plaintext files / logs; optional entropy = `sha256('dsh-memory-tracks:distill-key:v2:' + provider + '\n' + baseUrl)` binds the target, so truncated/tampered ciphertext or a different provider/Base URL fails to decrypt; the payload `v/bind` is re-checked against `keyBind` after decryption; one call costs about 1.0–1.3 s (PowerShell cold start), default timeout 15 s (`timeoutMs`), timeout/non-zero exit/empty output throws and refuses to save — never falls back to plaintext; (3) other platforms (or 1+2 unavailable) → `storage:'unsupported'`, **fail-closed**: `save` with a key throws `storage_unsupported` and creates no file; key-less provider/model/toggles can still be saved; legacy plaintext keys are distrusted (`keyUnprotected`); the UI shows a prominent red alert and explains "Test connection" still works with the key typed in this session (not persisted), or use env / `distillKeyPath`; (4) explicit dev diagnostic `createDistillStore({ allowPlain:true })` (tests/local debugging only, never on by default) → `storage:'plain'` and clearly labelled "unencrypted". **Legacy migration**: a v1.2 plaintext key (with `keyBind`) is atomically upgraded on startup (`migrate()`) or on the next save to the current backend + v2 payload with the old plaintext removed; on failure it throws and leaves the old file byte-identical (no key loss, no duplicate, no temp residue). A v1.2 `safeStorage` raw ciphertext (bare key string) stays readable when the binding matches and is re-encrypted to a v2 payload on save/migrate; legacy unbound records stay distrusted (`keyDropped`). Atomic write: temp file 0600 + `icacls` directory inheritance removal / current user only + rename (brief retry on Windows concurrent-rename EPERM); a failed write leaves the old settings intact; a corrupt file is kept as `.corrupt-<timestamp>` and falls back to defaults. **Threat model** — protects against: copying `distill.json`/backups to another machine (DPAPI binds the local user credential); other Windows users and offline reads; tampered/truncated ciphertext or replaying ciphertext against another provider/Base URL; cross-user reads, frontend echo, leaks via logs/exceptions/exports/backups, sending the key to a non-configured domain, reusing an old key for a new target. Does **not** protect against: malicious processes running **as the current Windows user** (they can call the same DPAPI or read process memory), a compromised current account, keyloggers, administrators/debuggers, tools that sync/roam the directory (they get ciphertext but the same user can decrypt). **Backup note**: `distill.json` is not in memory-data backups; after moving to another machine or Windows user the ciphertext cannot be decrypted — re-enter the key. **Troubleshooting**: if the UI says "saved key cannot be decrypted", clear it and re-enter, or switch to env/keyfile; it never silently falls back to plaintext.
- **Immediate effect**: `distillRuntime()` re-reads `distill.json` each time, so no reload is needed; `autoDistill`/`distillDaily` changed in the workbench take effect on the next eligible user message (daily once a day / new facts reaching `distillMinNew` and within `distillMaxPerDay`). Values written in YAML are still read at startup only (workbench-saved booleans override YAML). In `core`, both are forced `false` (a hand-edited workbench file is ignored; save returns `core_locked`), but a key can still be saved.
- **Tests**: `tests/distill-key.test.mjs` (25 node:test cases: URL validation, storage/priority/corrupt fallback, test-connection success and scrubbed 401/403/404/429/500, no redirect following/timeout/connection refused, 3MB error body leak check, distillation call parameters, workbench API guards and no echo, no key in data dir/backup/export/logs, core/full and default-off, save-takes-effect triggering a mock call, no network/no state without key; **H1–H5 key/target binding**: DashScope→OpenAI default, DashScope→custom domain, custom domain→another domain, model-only change keeps the key, same-target empty key keeps it, switching with a new key succeeds and the old ciphertext is not in the file, resolver ignores a mismatched workbench key, legacy unbound records are distrusted and removed on save/clear, `test` never reuses the key for a different target and sends nothing, explicit new key works, env keys are not borrowed across providers; **I1–I8 storage/resolver counterexamples**: fake safeStorage encrypt/decrypt roundtrip, encrypt throw or empty buffer refuses and never falls back to plaintext, decrypt failure never borrows old provider/env, consecutive partial saves / toggle-only / model-only / same target in different spellings keep the key, explicit empty baseUrl and `cfg.distillBaseUrl` fallback, clear idempotence and legacy unbound ciphertext migration, workbench API cross-target test carries no key from any source and responses/files contain no plaintext or ciphertext, loopback without a key is testable with no Authorization header); `tests/distill-dpapi.test.mjs` (10 node:test cases, a **real DPAPI integration test** on Windows — not mocked; skipped honestly elsewhere: J1 Protect→Unprotect roundtrip + wrong entropy/tamper/truncation rejection + errors carry no secret + timings; J2 v2 envelope `enc=os-dpapi` + on-disk scan for plaintext/base64/hex + status/public leak check; J3 tamper/truncate/rebind rejected without plaintext fallback, falls back to the current provider's env; J4 legacy plaintext migration success/rollback (old file byte-identical, no temp residue); J5 unsupported branch via injection only: refuses to persist key, no plaintext; key-less settings still save; legacy plaintext distrusted; J6 allowPlain diagnostic only; J7 worker_threads concurrent-save atomicity; J8 v1.2 safeStorage raw ciphertext → v2 payload re-encryption; J9 workbench API storage/label exposure + test with typed-in key works under unsupported without persisting; J10 directory ACL is actually tightened: status.aclOk=true and icacls shows only the current user with no inherited ACE); `tests/distill-ui.test.mjs` (2 node:test cases with local Edge headless CDP + local mock model service: seven-state screenshots including "target changed, old key cleared", copy accuracy, password masking, readable labels, keyboard operable, usable inside an iframe, no key in the full DOM, no console/CSP errors; legacy unbound + invalid Base URL keyDropped / baseUrlInvalid badges, save failure never reports success, clear message). All offline, fake keys only.

## Product readiness: real workbench loops & hardening (1.2.0)

- **Trusted internal calls (P0 fix)**: the `reg()` wrapper used to apply the `allowedWorkspaceDirs` session whitelist to the workbench's internal `localTools.get(name).execute(args)` calls too, so once a whitelist was configured the six write entry points (backup / restore / import / export / index rebuild) always failed. Internal workbench calls now go through `wbExec(tool, args)` with `{ __wbTrusted: true }`; **external tool calls (model calls, single-argument calls, no session) are still rejected by the whitelist** — the flag is in the second argument and cannot be forged by the model. `index/rebuild` also goes through `wbExec`. **Internal alias forwarding** (`mem_distill` review/undo, `mem_reflect` merge/recap, reflection's internal `mem_health`/`mem_conflict`, workbench promote/undo) also carries the trusted flag in the second argument — the outer tool has already passed the whitelist, and without the flag these were wrongly rejected when a whitelist was configured (reflection report `health` became `undefined`).
- **Search `q` also matches ids**: `GET /api/wb/facts?q=` matches the text or the `id`; `GET /api/wb/raw?q=` matches the text or `rid`/`uid` (the UI's “在事实页查看” / “在原话时间线定位” fill in an id/ref). Still substring matching.
- **One-time plan tokens**: `POST /api/wb/restore/plan` and `POST /api/wb/import/plan` return `{ token, expiresInSec: 600, plan }` on success; `token` is `pt-…`, in-memory, valid for 10 minutes, **single-use**, bound to `kind` (restore/import) + `path` + `sid` (import). `POST /api/wb/restore` and `POST /api/wb/import` require `token` matching the current `path` (and `sid`) or return `{ ok:false, code }`: `plan_missing` (no plan / already used / unknown), `plan_expired`, `plan_mismatch` (kind/path/sid mismatch; the original token is not consumed). Tokens are lost on process restart by design — preview again. The UI invalidates its local token and disables the confirm button as soon as the path/session input changes.
- **New organize write routes**:
  - `GET /api/wb/organize/candidates` → `{ items:[{slug, zone, when, body, evidence, mtimeMs}], count }` (candidates with `status: candidate` under `experiences/work|him`, newest first).
  - `POST /api/wb/organize/reflect` (`{ mode: 'auto'|'recent'|'backfill' }`) → runs the real local-rule reflection: `{ ok:true, status:'done', runId, mode, count, user, assistant, conflicts, suggestions, file, message }`; nothing new → `{ ok:true, status:'nothing', message }`; concurrent → `code:'busy'`; daily cap → `code:'limit'`; error → `code:'reflect_failed'`.
  - `POST /api/wb/organize/distill` (`{ theme?, max?: 1..3 }`) → module off `module_off`, no key `no_key`, bad URL `bad_url` (**no request is sent in any of the three cases**); otherwise `distillOnce({ theme, max, approve:false })` writes candidates and logs `by:'mem_distill'`; no output `distill_empty`; failure `distill_failed` (errors scrubbed; no key / response body leaked).
  - `POST /api/wb/organize/promote` (`{ slug }`) → `mem_distill_review({ slug })` removes `status: candidate`; logs `by:'wb-promote'`; missing slug `bad_slug`.
  - `POST /api/wb/organize/undo` (`{ slug }`, **slug required**; no "clear all today's candidates") → `mem_distill_undo({ slug })` deletes only that `source: auto-distill` candidate file; `removed===0` → `not_found`; logs `by:'wb-undo'`.
  - All four POSTs share the existing mutation guard: `x-wb-request: 1`, loopback `Origin`, 64KB body limit.
- **`GET /api/wb/organize` new fields**: `availability: { localReflect, manualDistill, autoDistill, distillDaily, autoReflect }`, each `{ enabled, text, reason? }`; `mode.distillText` now reads “model mode · auto candidates on/off · daily distill on/off”; `mode` adds `autoDistillDefault / distillDailyDefault / baseUrlInvalid`. `available` is kept (`= localReflect.enabled`).
- **`GET /api/wb/facts` new fields**: `q`, `matched` (total hits), `limit`; supports `q` (keyword or id), `layer`, `since`, `before`, `limit ≤ 500`; server-side full search then truncation with `truncated`. `GET /api/wb/raw` (`q / role / limit ≤ 200`) is also full server-side search.
- **`POST /api/wb/index/rebuild` new fields**: `{ ok:true, rebuilt, rebuiltMemory, persisted, warning, index }`. `rebuilt` = the cache really landed in `index/` (backward compatible); `rebuiltMemory` = in-memory index usable; `persisted` same as `rebuilt`; an empty data dir (`files===0`, no raw records to persist yet) counts as persisted with no warning; when the cache cannot be written, `warning` explains why and the UI shows a warning instead of a false success. Never touches `raw/` or `facts.jsonl`.
- **Export**: `mem_export` writes a unique file per call `export/heart-<YYYY-MM-DD>-<HHmmss>-<rand4>.md` (no same-day append), `atomicWrite`, returns `bytes = statSync(file).size`.
- **Backup**: `mem_backup` names files `memtracks-<ISO ms>-<label>.tgz`; on a same-millisecond collision a `-<rand4>` suffix is added (never overwrites). `readTgzBuffer` in `lib/archive.mjs` reads the gzip trailer ISIZE before inflating to reject zip bombs: declared output > 2GiB rejected; ratio > 300 and declared output > 16MiB rejected (messages contain “过大” or “解压比异常”); existing gzip magic, `maxOutputLength`, 50000-entry cap, link/device entry rejection, path traversal checks and tar truncation detection remain.
- **UI copy & interaction**: the overview orbit button “完整关系图 ↗” is now “打开记忆年轮 ↗”; the rings legend states “覆盖全部可见记录；阅读卡里一条原话最多列 8 条关联事实，其余在「事实」页可查”; fact detail shows “在原话时间线定位 ↗” (jumps to raw and searches the `ref`) or explains when the source is not visible; raw/fact search is 300ms-debounced and server-side.
- **Tests**: `tests/product-readiness.test.mjs` (8 node:test cases: whitelisted workspace six write entries + external rejection, plan token missing/mismatch/reuse/fill-only, export unique file & byte count, occupied `index` → `rebuilt:false + warning` with in-memory search still working, organize availability + real reflection + mock distill candidates + promote/undo + scrubbed failure + no-key offline, server-side search pushdown, backup same-ms no collision + zip-bomb rejection + module toggle persistence, CSRF 403 on organize writes); `tests/product-readiness-ui.test.mjs` (1 node:test + local Edge headless CDP: organize actions card / per-item availability / disabled without key / local reflection success / mock distill candidates / promote, backup → plan token → confirm disabled, export success, server-side search, fact→raw jump, rings scope note, index warning; 11 screenshots; written to `WB_SCREENS_DIR` if set, otherwise to the system temp dir `dsh-memory-tracks-screens/…`). All offline, temp dirs, fake keys, local mock.

## Self-tests & regression

```bash
node tests/selftest.mjs
node tests/reflect.test.mjs
node tests/recall.test.mjs
node tests/shadow.test.mjs
node tests/bili-import.test.mjs
node tests/owner.test.mjs
node tests/edition.test.mjs
node tests/doctor.test.mjs
node tests/upgrade.test.mjs
node tests/safety.test.mjs
node tests/index.test.mjs
node tests/scale.test.mjs
node tests/usefulness.test.mjs
node tests/workbench-ui.test.mjs
node tests/meow-import.test.mjs
node tests/mainline-switch.test.mjs
node tests/distill-key.test.mjs
node tests/distill-dpapi.test.mjs
node tests/distill-ui.test.mjs
node tests/product-readiness.test.mjs
node tests/product-readiness-ui.test.mjs
node tests/a11y-ui.test.mjs
node tests/distill-privacy.test.mjs
node --test tests/http-defense.test.mjs
node --test tests/distill-neutral.test.mjs
node --test tests/visual.test.mjs
```

`tests/visual.test.mjs` (2 node:test cases: **"The Paper Observatory" workbench visuals** — static: five nav-cards remain, each with an original inline SVG icon, the Tuantuan mascot, all HTML resources local (`/ui/` or `data:` only), zero inline handlers, no CSS `@import`/`url()`, no `innerHTML` and no unexpected external URLs in JS, paper/jade/gold/night tokens with an offline serif fallback stack, `prefers-reduced-motion` disables mascot blink/orbit/card lift, stardust and count-up short-circuit under reduced motion, four organize tabs, `.cand-row.cand-paper` slips, `.org-flow` desk, `.ring-compass`, no fake-data or paid-nudge copy; real render: masthead / digest / 3 main collectible cards + a 5-item quiet shelf / 7 tide stamps (today ringed in gold) / echo note tape + clip / collapsed `details.more-status` match `/api/wb/overview` (`rawCount`, `live`, `today.raw`, `today.facts`, `today.streak`, `week`) value by value, clicking an orbit dot swaps the reader, "flip again" only returns public old quotes, no external resource requests, four organize tabs as mutually exclusive views (status shows only the overview card and `#orgGoCandidates` / `#orgGoSettings` / `#orgGoLogs`, each clicked to reach its tab; `#distillCard` exists only in the settings tab and `#organizeCard` only in the candidates tab), three-lamp organize desk, one `.primary` button per candidate slip ("收入记忆册"), "让它飘走" as a `.text-danger` button with a "撤销候选" note, neutral gold star for layerless candidates, body text ≥15px, candidate "expand full text", real promotion via "收入记忆册" (file loses `status: candidate`, no stardust under reduced motion, toast feedback), rings canvas/aria-label/compass/legend counts/spin-reset, reduced-motion media query effective, empty-library echo empty state with real zero values, brand-new empty library (0 quotes) welcome with the lantern-carrying mascot, only 3 main numbers and 7 blank stamps (V9b), `/api/wb/echo` over 40 seeds only returns 5 public old quotes with no private/isolated content, same seed reproducible, null on an empty library). `tests/distill-neutral.test.mjs` (10 node:test cases: **no default vendor for model distillation** — fresh install has empty provider/model and configured=false; no provider / empty model / auto-only save cannot save, test or enable auto; explicitly choosing DashScope / OpenAI-compatible works with the key bound to that target; existing explicit config is kept; legacy records missing provider/model stay neutral; env keys never pick a provider for you; local rule-based reflection stays available); `tests/http-defense.test.mjs` (10 node:test cases: local HTTP defence — listens on `127.0.0.1` only (`::1` unreachable), `Host` allowlist against DNS rebinding, `Origin` port must match `Host`, POST accepts `application/json` only (else 415), 64 KB body limit returns 413, `PUT` 405 / unknown API 404 / `OPTIONS` returns no CORS allow headers, `/ui` and `/api/wb/*` security headers, legacy `/memory` now sends `nosniff` + `no-referrer` + CSP, legacy `POST /memory/edit` and `GET /gen` reject cross-site with 403 without writing/executing, malformed percent-encoding no longer crashes the host process, legacy form body limit 64 KB).

`tests/distill-privacy.test.mjs` (5 node:test cases: distillation send scope — private/isolated/superseded/audit=no/expired facts and raw quotes never sent, ≤120 facts, ≤120 chars per fact, ≤16,000 chars per list; model output only becomes `status: candidate` files and never writes facts or official experiences; newline injection in `when`, over-long `do`, forged/short `evidence` and fact ids inside `do` are rejected; a 401 echoing the key never reaches replies or logs). `tests/a11y-ui.test.mjs` (2 node:test cases: static rules — `--text-3` / `--warn` contrast ≥4.5:1 against all 8 background tokens, dark rings-area small-text alpha, `.content:focus-visible` / `nav-card` / `item-head` focus rings, narrow-screen badge wrapping, sub-tab `aria-controls`, every `error-box` carries `role="alert"`; real render — no horizontal overflow across 13 views (including the `candidates` / `settings` organize sub-pages) at 1280/360, zero contrast violations at 1280, Tab reaches `#content` with a visible ring not clipped by parent overflow, accessible names present, no console/CSP errors). A fake ctx drives a real call sequence covering registration, injection, persistence, debts, quote recall, fact supersession, import/export, archiving, mood, milestones, good-night, fridge, anniversaries, backup/restore; `edition.test.mjs` covers the `edition` gate (default full 35 / core 14 name-by-name / hidden tools uncallable / invalid value throws / core paths work / injected text leaks nothing / owner·shadow·distillation force-disabled in core); `reflect.test.mjs` covers tail/backfill cursors, daily limits, private skipping, archiving, explicit commit and the idle timer; `doctor.test.mjs` covers the out-of-the-box self-check and `mem_status` diagnostics (minimal core / semantic four states / load failure fallback / unwritable data dir / port in use / minimal core note→recall→read); `recall.test.mjs` covers skipping superseded / `audit: "no"` / `expired` facts; `upgrade.test.mjs` covers v1.0.2 upgrade/downgrade (fixtures from the real old source, full/core reads, unchanged byte hashes, old version reading new data, no migration); `safety.test.mjs` covers backup→clear→restore (Chinese/space paths, dryRun, fill-only, 0-byte placeholder fill), malicious/bad archives (path traversal, symlinks, bad tgz → EUNSAFEPATH/EBADARCHIVE), failing tar in PATH not affecting backup/restore, bad data/half lines preserved, unwritable dirs, single-process 40-way and 3-process concurrency, isolated-profile uninstall/reinstall; `shadow.test.mjs` and `bili-import.test.mjs` cover the shadow-run observer and billion-context read-only import; `index.test.mjs` (41) covers the raw index build/hit/idempotent rebuild, `index/` deletion rebuild, corrupt/half/version/field-missing rebuild, unwritable index dir fallback, read-only raw/facts byte invariance, `mem_status.index` diagnostics; `scale.test.mjs` (34) covers `bench/gen-corpus.mjs` path guards and determinism, 10k-corpus status/recall/read/glance/search, full export, cache hit consistency (`M4_SCALE_RECORDS` / `M4_SCALE_FACTS` shrink the scale).

`tests/owner.test.mjs` needs host modules (`DSH_HOST_NODE_MODULES` or the default path); all other tests use temp dirs and a fake ctx only, no network, no model downloads, never touch the real `~/.dsh/memory-tracks`.
