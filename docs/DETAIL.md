![Left: a transcript squeezed into a one-line digest. Right: the same window, with a booklet beside it that still opens to the exact sentence.](preview.svg)

## What it solves

When context is compacted, the model receives a **summary**. Compaction therefore becomes a one-way door: past it, the original words never come back.

Memory Tracks does not try to store more. It makes compaction a **downsample**.

| Track | Where it lands | Does compaction reach it |
|---|---|---|
| Injected card | context | yes, folded away |
| Raw track `raw/<day>/<session>.jsonl` | local file | no |
| Fact track `facts.jsonl` | local file | no |

## Tracks and tools

- **Raw track** — every utterance append-only, unabridged JSONL. Public format: any editor can open it.
- **Fact track** — one fact per line, each with `ref` back to the exact quote and `supersedes` back to the fact it replaces. **Supersede, never delete**: the old line stays on disk, it just stops being authoritative.
- **Injected card** — a short block each turn: where the data lives, how to query it, what is still owed.

There are 36 tools, including: `mem_note` (record), `mem_recall` (literal search over both tracks), `mem_glance` (quick relevance lookup), `mem_read` (fetch the original by `rid`), `mem_status` (health), `mem_chain` (follow references), `mem_timeline`, `mem_diary`, `mem_exp`, `mem_import`, `mem_export`, `mem_search`, `mem_health`, `mem_backup` / `mem_restore`, `mem_mood`, `mem_mark`, `mem_days`, `mem_night`, `mem_fridge`, `mem_anniv`, `mem_vault` and method-card helpers. Optional auto-distillation tools are `mem_distill`, `mem_distill_review`, and `mem_distill_undo`.

## Boundaries and network use

- It never takes over the host compaction engine.
- Local-first: by default it only reads and writes local files.
- Semantic recall uses `@huggingface/transformers` (a regular dependency) with the bundled model `Xenova/bge-small-zh-v1.5` (MIT); inference runs locally and nothing is downloaded. If the model is missing or unavailable, recall falls back to literal matching.
- Optional auto-distillation is disabled by default; when enabled with your own API key it calls the configured model endpoint.
- No built-in credentials; keys come from environment variables or a local file you control.

## Data location

Defaults to `~/.dsh/memory-tracks/`, overridable with `dir`. Old raw days beyond `maxRawDays` are archived into monthly `.jsonl.gz` files only after a verified successful compression; originals are never deleted.
