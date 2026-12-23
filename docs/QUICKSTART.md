# dsh-memory-tracks · Quick Start for New Users

> Applies to `dsh-memory-tracks` **1.2.0** (and the 1.2.1 / 1.3.0 prerelease candidates — same UI and core usage; screenshots ship as WebP to keep the package small). **1.3.0-rc.4 is an unpublished developer-preview candidate**; its new "Organize → Conversation compaction" tab (single-owner compaction engine state/toggle), "Semantic recall (optional)" card and the workbench overview "Recent recall" receipt card (one-click helped / not useful feedback) are described in section 10; 1.3.0 is not generally available yet. This guide only covers "first time, get it working" — no jargon required.
> Everything stays on your own computer; all core features work without an API key.

---

## 1. Install: one command

Prerequisites: Node **≥ 22** (24 recommended) and the DeepSeek Harness (DSH) host.

```bash
dsh plugin --profile desktop add dsh-memory-tracks
```

**Restart DSH once** after installing. The plugin then starts working on its own — just chat normally.

- To install from a local `.tgz` or a cloned directory, replace the package name with the local path.
- Optional semantic recall needs an extra runtime and model files; **you don't need them**: recall falls back to literal matching automatically (see section 10).

---

## 2. First open: the page is still empty

Open the memory workbench (`/ui`) in DSH. On a fresh install the first screen is an empty "observatory":

![Empty overview on first open](images/quickstart/00-first-run-empty-1280.webp)

*What this picture shows: with no memories yet, the page does not dump a wall of zeros on you. The mascot greets you with a lantern and three steps tell you where to start: ① say something — raw quotes are stored automatically; ② local reflection is free and can run any time; ③ model distillation is optional and never presets any vendor.*

---

## 3. Your first memory: raw quotes are automatic

You **don't have to write anything down manually**. Every human message and assistant reply in a session is appended verbatim to the "raw track" — not summarized, not rewritten, not chopped up. That is the root of every later recall.

You can also record a "fact" on purpose:

- Ask the assistant to call `mem_note` (for example "note this: fasting for Wednesday's check-up"), and it becomes a layered active fact;
- Or just say it and let the assistant decide whether to note it.

"Facts" and "raw quotes" are two tracks: facts are short and can be superseded; raw quotes are kept verbatim forever and can always be traced back to.

---

## 4. Recall and provenance: it remembers, and can prove it

When the assistant needs old information it calls `mem_recall`, which searches both the raw track and the fact track literally. Every hit carries a `ref` / `rid`, and `mem_read` returns the original quote verbatim.

You can also browse it yourself under "Memory Library" in the workbench:

**Raw timeline** — every day, every line, with a role filter and full-text search:

![Raw timeline](images/quickstart/03-raw-timeline-1280.webp)

*What this picture shows: the "all roles" dropdown is at the top left, the lines are listed in the middle, and the header says "raw quotes are never rewritten" — you can always check whether the assistant misremembered or made something up.*

**Fact list** — only currently active facts, colour-coded by layer (L1 decision / L2 fact / L3 lesson / L4 principle / L5 preference):

![Fact list](images/quickstart/04-facts-1280.webp)

*What this picture shows: five active facts listed one by one with a layer badge and a timestamp; superseded, expired or audit-failed facts are hidden by default, so what you see is what currently counts.*

**Usefulness feedback**: after using a recall result, the assistant reports back through `mem_recall_used` — "these helped (`ok=true`) / these did not (`ok=false`)". That feedback only nudges helpful facts slightly higher next time (a ranking factor between 0.9 and 1.1); **it never changes fact content and never deletes or hides facts**.

---

## 5. Reading the overview: four blocks

![Overview with data](images/quickstart/01-overview-1280.webp)

*What this picture shows: once there is data, the overview reads in four blocks — ① masthead (date, greeting, mascot, three real status stamps: local storage / optional model not configured / local-only offline); ② today's star report (new raw quotes today, new facts, streak days); ③ three main collectible cards (raw quotes / active facts / days with raw quotes) plus one quiet "shelf" line (rules / lessons / diary / letters / milestones); ④ below: memory tide, memory orbit and the old-day echo.*

### Memory tide (last 7 days)

Seven stamps: days with raw quotes get an inked stamp, **today gets a gold ring**, days with nothing keep a faint blank stamp — silence costs nothing, it is just recorded honestly. Click a stamp to jump to the raw timeline.

### Memory orbit (dot star track)

Click a star bead and the right side shows the **full text** of that memory and where it came from (which quote, which fact). No need to open files.

### Old-day echo

A note tucked in the book: one random public quote from **before today**, with a "turn another page" button. Private or isolated content never appears here.

On a narrow screen (phone width) the navigation collapses into a horizontal scroll and the layout never overflows:

![Overview at phone width](images/quickstart/02-overview-390.webp)

*What this picture shows: at 390px the masthead, number cards and tide are all readable with no horizontal scrollbar (the nav row scrolls sideways).*

---

## 6. Memory rings: time as circles

Under "Memory Library → Graph" you get deep-blue night-observatory rings:

![Memory rings](images/quickstart/05-graph-rings-1280.webp)

*What this picture shows: each raw quote is a star, each fact is a bead, each day is a ring — rings bulge on days with more words. The "selected memory" panel shows layer, time, sector and source; click any bead to switch.*

The rings also work on a narrow screen (zoom the window or rotate when stars are dense):

![Memory rings at phone width](images/quickstart/10-graph-390.webp)

*What this picture shows: at 390px the ring canvas, legend and the "auto-spin" toggle are all present with no horizontal overflow.*

---

## 7. Organize: free first, optional later

The "Organize" page has four sub-tabs: status, pending candidates, model distillation settings, logs. They show one at a time.

![Organize · status](images/quickstart/06-organize-status-1280.webp)

*What this picture shows: the organizing desk has three steps — ① pick up raw quotes → ② generate candidates → ③ human review. Without a model, "local reflection (offline, free)" already works; model distillation shows "not configured (optional)".*

### Local reflection (offline, free)

Click "立即运行本地反思" (run local reflection now) and the plugin organizes recent records with local rules into candidates. **No model is called and no fee is incurred.**

### Model distillation (optional, needs a key)

Only if you want smarter summaries do you configure a model service. **The plugin presets no vendor** — you pick it:

![Model distillation settings](images/quickstart/07-distill-settings-1280.webp)

*What this picture shows: ① the provider field is a "请选择模型服务" (choose a model service) placeholder — nothing is chosen behind your back; ② the model name is yours to type; ③ the API key box is write-only and shows only a tail after saving; ④ the four buttons Save / Test connection / Replace key / Clear key are ranked, with Clear as a quiet danger action; ⑤ "auto candidates" and "daily distillation" are off by default and say clearly that they cause model calls and possibly fees.*

**About keys and cost, plainly:**

- Saving settings does **not** go online; only "Test connection" or "归纳一个主题（调用模型）" (distill one theme) sends a request, and it sends **the relevant memory fragments** to the service you configured — which may cost money.
- The key is stored in the current user's app config directory (`distill.json`), **deliberately outside the memory data directory** — so it is not in backups, exports or data sync. On Windows it is encrypted with the OS (DPAPI, current user) and the UI shows a "key protection" status. On other platforms (or when no usable protection is detected) the plugin fails closed: it refuses to persist the key (never plaintext); a key typed for the current session can still run "Test connection". The macOS Keychain path is not verified.
- Changing the provider or Base URL does not carry the old key over — you re-enter it once.
- To stay offline: leave the key empty and make sure both "auto candidates" and "daily distillation" are off.

### Pending candidates: nothing counts until you nod

Candidates from model distillation or local reflection land in the "pending candidates" sub-tab and are **never written straight into the fact store**. Each candidate offers two choices: "收入记忆册" (promote into the memory book) and "让它飘走" (let it drift away — revoke this candidate without adding it). Until promoted, it is only a candidate.

---

## 8. Feature toggles: you decide how many tools

![Feature toggles](images/quickstart/08-modules-1280.webp)

*What this picture shows: the top lists the 14 "public core" tools (always on, cannot be switched off); below are 21 optional modules in three groups (advanced organization / personal records / experimental), each with a switch and one line on what turning it off means. Changes apply immediately and persist across restarts; turning a module off only disables it and never deletes data.*

- The transitional default edition is `full` (all 35 tools on). For the leaner "public core", add one line to the config: `edition: core` (only the 14 core tools register).
- The edition is only the initial preset, not a hard cap; any optional module can be toggled in the workbench at any time.

---

## 9. Data, backup and restore

The "Data & Backup" page has four sub-tabs: storage, backup/restore, import/export, index status.

**Storage**: shows the real data directory path and the size / modified time of each file and folder. Default is `~/.dsh/memory-tracks`.

![Storage](images/quickstart/09-data-backup-1280.webp)

*What this picture shows: the data directory, the toggle config file (`workbench-config.json`) and the directory listing at a glance; the "writable" status tells you saving works.*

**Backup / restore**: one click creates a `.tgz` backup under `backup/` in the data directory; before restoring you can run a read-only preview. **Only fills gaps, never overwrites** — restoring never clobbers newer local content.

![Backup and restore](images/quickstart/11-backup-1280.webp)

*What this picture shows: the list of created backups with size and time; the restore area has "预演恢复（只读）" (read-only preview) and, after ticking the confirmation box, "确认恢复（只补缺，不覆盖）" (confirm restore — fill gaps only, no overwrite).*

**Export**: one click exports a Markdown heartbeat digest into `export/`, handy for printing or migration.

---

## 10. FAQ

**Q: Can I use it without an API key?**
Yes. Raw quotes, literal recall, facts, timeline, rings, local reflection and backup/restore all work; only model distillation needs a key.

**Q: It says "未安装语义模型（可选）" (semantic model not installed, optional) or "字面模式：缺运行库/模型加载失败" — is something broken?**
No. Semantic recall is optional, and **the plugin never downloads models or goes online for them by itself**. Without model files, `mem_status` says "未安装语义模型（可选）：当前用字面匹配；不会自动下载模型" (not installed — optional: using literal matching; models are not downloaded automatically). After the first recall attempt fails to load, it shows "字面模式：缺运行库/模型加载失败（原因）" (literal mode: runtime missing or model failed to load, with the reason). Neither affects core features. To enable it: (1) use the Workbench "Organize → Model distillation settings → Semantic recall (optional)" card (tick consent, then "Prepare") or run `node scripts/semantic-setup.mjs prepare --yes` (no `--yes`, no network); or (2) prepare the runtime and model files yourself as described in `models/README.md` (default `q8` weights, about 24 MB).

**Q: Will it go online behind my back?**
Not by default. With no key and both "auto candidates" / "daily distillation" off, the plugin makes no external requests; local reflection never calls a model.

**Q: Where is the data, and how do I move computers?**
Default `~/.dsh/memory-tracks` (the real path is shown under "Storage"). To move: copy the whole directory, or create a backup on the old machine and restore it on the new one.

**Q: Why do I have 14 tools, or 35?**
It depends on `edition`: `core` registers the 14 public core tools, `full` registers 35. The transitional default is `full`; write `edition: core` in the config, or toggle modules individually under "Feature toggles".

**Q: Can raw quotes be modified?**
No. The raw track is append-only JSONL and is never rewritten; facts can be updated or superseded, but every fact carries a `ref` back to the raw quote so you can always verify.

**Q: Does negative feedback delete a fact?**
No. Feedback only moves the ranking factor within 0.9–1.1; content and truth are unchanged, and the number of results never shrinks.

**Q: Can I open the workbench from another computer or browser?**
The workbench listens on the loopback address only (`127.0.0.1`) and accepts local access only; write actions also require same-origin checks. Remote access is not a design goal.

---

## 11. Going deeper

- All options, advanced organization, experimental features: see [Advanced & experimental](ADVANCED.md)
- Privacy and security boundaries: see [Security](SECURITY.md)
- More Q&A (Chinese): see [FAQ](FAQ.zh.md)
- Full changelog: see [CHANGELOG](../CHANGELOG.md)
