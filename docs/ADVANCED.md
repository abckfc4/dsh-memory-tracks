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
- **`core` is not just fewer tools**: hidden tools exist neither in the registry nor in internal `localTools` (uncallable); the injected card and compaction snapshot never mention hidden tool names or companion text; `owner: true`, `shadow: true`, `autoDistill: true`, `distillDaily: true` have no effect in `core`; generic `autoRecall` and auto reflection keep their defaults.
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
- **Requires reload**: the background parts of `mem_distill` (`autoDistill` / `distillDaily`) and `mem_shadow_report` (`shadow`) are read at startup only; `maybeDistill()` also skips when `mem_distill` is disabled. The workbench states this on the module row.
- **Tests**: `tests/workbench.test.mjs` covers switch API persistence, restart persistence, stale-def rejection, re-enable, enabling/disabling optional modules under `core` with immediate effect and restart persistence, fixed core 14, old-config and v1-file compatibility, and `/ui` page/API safety.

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
    # ---- experimental (full only; force-disabled in core; all off by default) ----
    autoDistill: false              # needs an API key
    distillModel: qwen-plus-latest
    distillKeyPath: ''              # or env DASHSCOPE_API_KEY / DASHSCOPE_API_KEY_FILE
    distillMinNew: 200
    distillMaxPerDay: 2
    distillDaily: false
    distillThemesPerDay: 2
    distillPerTheme: 2
    shadow: false                   # shadow-run observer; true registers the llm/stream listener
    shadowDir: ~/.dsh/memory-tracks/trace   # default <dir>/trace; must match the mem_source_link apply trace dir
    biliDbPath: ''                  # billion-context source DB (default ~/.local/share/billion-context/sessions/index.db)
    owner: false                    # single-owner compaction engine; only true mounts ctx.compaction
    ownerMode: engine
    ownerThresholdRatio: 0.75       # 0.05–0.99
    ownerRetainRatio: 0.16          # 0–0.95
    ownerHeadroomTokens: 0
    ownerSummaryMaxTokens: 32768
    ownerMaxOverflowRetries: 1
    ownerCompactionRetries: 1
    ownerAuto: true
    ownerSummarizationProvider: ''  # empty = follow the configured/answered route
    ownerSummarizationModel: ''
    ownerHostRoot: ''               # optional host module root (auto-detected by default)
```

- **Shadow-run observer (off by default)**: only `shadow: true` registers the `llm/stream` listener, which observes requests without modifying them or consuming/rewriting the stream; each request appends only coarse numbers and id counts to `shadowDir/shadow.jsonl` (no prompt text). Text mapping prefers `trace/msg-index.json` (the compact index from `mem_source_link apply`, a few MB) and only falls back to parsing `trace/messages.jsonl` for old traces. Summarise with `mem_shadow_report`; observer errors or write failures are swallowed and never affect the main request.
  - **Prefix repay scope**: `repay_est_tokens` only estimates the segment from the prefix break point `k` up to (not including) `first_hit_index` — changes after the first hit are not counted. When nothing is covered it estimates to the end of messages; the first request of a session records `prefix_changed: null` and repay 0.
  - **shadowDir scope**: the observer reads `<shadowDir>/blocks.jsonl` and `<shadowDir>/msg-index.json` (or falls back to `messages.jsonl`) and writes `<shadowDir>/shadow.jsonl`. If `shadowDir` points elsewhere it must be the `mem_source_link apply` trace dir, otherwise the manifest is missing and observation is skipped (`manifest_missing`).
- **billion-context read-only import (prototype)**: `mem_source_status` / `mem_source_link` / `mem_trace` read the bili source DB (default `~/.local/share/billion-context/sessions/index.db`, overridable via `biliDbPath` or the `db` argument) and the raw track read-only; output goes only to this plugin's own `trace/` (`blocks.jsonl`, `links.jsonl`, `messages.jsonl`, `msg-index.json`). Reading the live DB always copies `index.db` (plus existing `-wal`/`-shm`) to a temp dir first and opens the copy; no sidecar is created in the live DB directory; raw quotes are never modified.
- **Single-owner compaction engine (experimental, off by default)**: only `owner: true` registers `ctx.compaction`; `false` behaves exactly as before with no implicit seat grabbing. When enabled, the host's existing compaction (compaction-basic or billion-context compaction) must be disabled first; the plugin refuses to mount if the seat is taken. Single-owner means this session's compaction is owned solely by memory-tracks. It triggers at `agent/pre-step` (`ownerAuto: true`) or on context overflow; summarization uses the configured/answered model route (pin it with `ownerSummarizationProvider` / `ownerSummarizationModel`) and makes real model calls. The window comes from the resolved model info; if the summary target window is insufficient it degrades to rolling summaries; over-window summary requests are truncated and retried, and on failure no half surface is committed. Compacted quotes remain in the host session log and the local raw track; memory-tracks does not rewrite raw or the system prompt prefix. Verified in a real DSH 0.3.0-rc.4 temporary environment (compaction, persistence, reply, restart continuation and rollback), plus forced stress compaction and rolling summaries in an isolated copy. The desktop live profile stays disabled. For debugging set `DSH_OWNER_DEBUG=<absolute log path>`; zero overhead when unset.
- **Local semantic recall (optional)**: `@huggingface/transformers` is an optional peer dependency; core does not depend on it. Model weights are no longer bundled: `models/` contains only the `README.md` placeholder. Users who want semantic recall supply the runtime and download `Xenova/bge-small-zh-v1.5` themselves (default `q8`, ~24 MB) into `<dataDir>/models/Xenova/bge-small-zh-v1.5/` or `autoRecallModelCache`; the plugin never downloads them. Missing library, missing model or load failure falls back to literal matching (no error, no blocked core tools); `mem_status` reports 「已开启 / 已关闭 / 尚未触发 / 字面模式（缺运行库/模型加载失败：原因）」.
- **Auto-distillation**: calls a DashScope-compatible endpoint only when explicitly enabled and an API key is configured; off by default, no network otherwise.
- **Injected card**: a fixed short block per turn, kept slow-changing to avoid prefix-cache recomputation.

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

`rid` is the key to read a quote back; `ref` points at the quote supporting a fact; `supersedes` points at the older version. **Supersede, never delete** — the old line stays on disk but stops being authoritative.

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
```

A fake ctx drives a real call sequence covering registration, injection, persistence, debts, quote recall, fact supersession, import/export, archiving, mood, milestones, good-night, fridge, anniversaries, backup/restore; `edition.test.mjs` covers the `edition` gate (default full 35 / core 14 name-by-name / hidden tools uncallable / invalid value throws / core paths work / injected text leaks nothing / owner·shadow·distillation force-disabled in core); `reflect.test.mjs` covers tail/backfill cursors, daily limits, private skipping, archiving, explicit commit and the idle timer; `doctor.test.mjs` covers the out-of-the-box self-check and `mem_status` diagnostics (minimal core / semantic four states / load failure fallback / unwritable data dir / port in use / minimal core note→recall→read); `recall.test.mjs` covers skipping superseded / `audit: "no"` / `expired` facts; `upgrade.test.mjs` covers v1.0.2 upgrade/downgrade (fixtures from the real old source, full/core reads, unchanged byte hashes, old version reading new data, no migration); `safety.test.mjs` covers backup→clear→restore (Chinese/space paths, dryRun, fill-only, 0-byte placeholder fill), malicious/bad archives (path traversal, symlinks, bad tgz → EUNSAFEPATH/EBADARCHIVE), failing tar in PATH not affecting backup/restore, bad data/half lines preserved, unwritable dirs, single-process 40-way and 3-process concurrency, isolated-profile uninstall/reinstall; `shadow.test.mjs` and `bili-import.test.mjs` cover the shadow-run observer and billion-context read-only import; `index.test.mjs` (41) covers the raw index build/hit/idempotent rebuild, `index/` deletion rebuild, corrupt/half/version/field-missing rebuild, unwritable index dir fallback, read-only raw/facts byte invariance, `mem_status.index` diagnostics; `scale.test.mjs` (34) covers `bench/gen-corpus.mjs` path guards and determinism, 10k-corpus status/recall/read/glance/search, full export, cache hit consistency (`M4_SCALE_RECORDS` / `M4_SCALE_FACTS` shrink the scale).

`tests/owner.test.mjs` needs host modules (`DSH_HOST_NODE_MODULES` or the default path); all other tests use temp dirs and a fake ctx only, no network, no model downloads, never touch the real `~/.dsh/memory-tracks`.
