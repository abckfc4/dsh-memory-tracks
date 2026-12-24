# Security & Privacy (dsh-memory-tracks)

> For users who want to know: will my data leave this machine, where is the API key stored, can someone who gets the file read it?
> This page states only **behaviours that were actually tested**; untested boundaries are listed in the last section. Chinese version: [SECURITY.zh.md](SECURITY.zh.md).
> Plain-language setup, cost and "turn off networking" notes: [FAQ.zh.md](FAQ.zh.md).

## 1. Where data lives, whether it leaves the machine

- **Local files only by default**: data directory defaults to `~/.dsh/memory-tracks/` (`dir` overrides). Everything is plain JSONL / Markdown / `.tgz`. No built-in key, no automatic model downloads (the only download path is the explicit semantic-recall preparation described below), no external CDN / fonts / icons.
- **Possible outbound requests** (model distillation and semantic preparation are opt-in; under `full`, owner compaction has been on by default since 1.3.0-rc.5 unless explicitly disabled; `core` forces it off):
  1. **Model distillation** (`autoDistill` / `distillDaily`, default off, `full` only; enabled after saving an API key and turning the toggle on in Workbench → Organize → Model distillation settings): sends relevant memory snippets to the model service you explicitly chose and configured (OpenAI-compatible protocol; **no default vendor and no default model** — on a fresh install provider and model are empty and you must pick a provider and enter a model name). **Incurs cost.**
  2. **Single-owner compaction engine** (supported main capability in `full`, on by default since 1.3.0-rc.5 when `owner` is not explicitly written; disable with explicit `owner: false` or in Workbench → Organize → Conversation compaction; whether it takes the seat depends on host module compatibility): summarization requests go through your configured model route and incur real model calls. What is sent is **the session messages in the compacted span** (via the host `ctx.llm.stream`, `purpose: 'compaction'`), not the `facts.jsonl` list; it does not use the DPAPI-protected key saved in the workbench; the private/isolated fact filter above does **not** cover owner summarization — evaluate session content exposure and explicitly disable it if you do not want that.
  - Under `edition: core` both are forced off (even if the YAML says `true`). **Saving settings itself does not go online**; "Test connection" sends a single `ping` request with `max_tokens: 1` and writes no facts / candidates / counters.
- **Semantic recall** (optional): weights and the `@huggingface/transformers` runtime are not shipped and are never downloaded silently. They are fetched only when you explicitly prepare them — Workbench → Organize → Model distillation settings → "Semantic recall (optional)" card (requires ticking consent, `POST /api/wb/semantic/prepare` with `consent: true`; `GET /api/wb/semantic` is read-only and never goes online) or CLI `node scripts/semantic-setup.mjs prepare --yes` (no `--yes`, no network). The download source is restricted to the official `https://huggingface.co` or a loopback `http://127.0.0.1` / `localhost` mirror; the configured model id must be `owner/name` (no `..`, no path separators); files are verified against the bundled official sha256/size list, written as `.part` and atomically renamed, and failures clean up `.part`. The runtime is installed with npm into `<dataDir>/semantic-runtime/`; inference is on-device. If you place the files yourself, it also works; otherwise recall falls back to literal matching.
- **`ns=private` / `ns=isolated`**: excluded from automatic reports, health checks, model-distillation requests and merge suggestions, and hidden by default in the workbench. This is **in-plugin filtering, not encryption** — anyone who can read the data directory can read the files.
- **What model distillation sends (and does not send)**: only public, live, non-superseded, non-expired facts with a passing `audit` (`ns=private` / `ns=isolated`, facts pointed to by `supersedes`, `audit:"no"` and `expired` are never sent); **raw quotes are never sent**. Each request carries at most 120 facts, each fact text is truncated to 120 chars, the fact list is capped at 16,000 chars (newest kept), `temperature=0`, `max_tokens=2000`, a single `user` message, no redirect following. The prompt tells the model the list is data, not instructions; model output can only become `status: candidate` files under `experiences/work/` that require explicit promotion — there is **no path that writes straight to official experiences**; entries whose `when` contains control chars/newlines/colons, whose `do`/`dont` exceed 200 chars, whose `evidence` is not a real id from the sent set, or whose `do`/`dont` contains a fact id are rejected outright. Error replies and logs are scrubbed (no key, no response body). See `tests/distill-privacy.test.mjs` (P1–P6).
- **No encryption at rest**: raw quotes and facts are plain files; protect them with OS account permissions or disk encryption.

## 2. Where the API key is stored and how it is protected

- **Location**: user config dir `dsh-memory-tracks/distill.json` (Windows `%APPDATA%\dsh-memory-tracks`, macOS `~/Library/Application Support/dsh-memory-tracks`, Linux `$XDG_CONFIG_HOME` or `~/.config/dsh-memory-tracks`; override with `distillSecretsDir` or `DSH_MEMORY_TRACKS_SECRETS_DIR`). **Deliberately outside the memory data dir**: not in backups, not in `mem_export`, not synced with data.
- **Write-only**: workbench GET/save/clear responses, page DOM, logs, exceptions, traces, memory files and exports never contain the plaintext key; the UI shows only configured/source/tail (`••••` + last 4 chars when length ≥ 12).
- **File format version 2**: `key = { enc: 'os-dpapi' | 'safeStorage' | 'plain', value }`; encrypted payload is `{ v: 2, key, bind: { provider, baseUrl } }`. `keyBind` records the target the key was saved for.
- **Backends (strongest available first, every one tested; failures are fail-closed, never plaintext)**:
  1. **Windows DPAPI CurrentUser** (`enc: 'os-dpapi'`, default on Windows): uses the built-in `powershell.exe` + .NET `ProtectedData::Protect/Unprotect(..., CurrentUser)`, **zero new npm dependencies**; data goes through stdin/stdout (base64) only — never command-line args, env vars, temp plaintext files or logs. **Extra entropy** binds `provider + normalized Base URL` (`sha256('dsh-memory-tracks:distill-key:v2:' + provider + '\n' + baseUrl)`); after decrypting, the payload `v/bind` is re-checked against `keyBind`. Measured ~1.0–1.3 s per call (PowerShell cold start), default timeout 15 s.
  2. **Electron `safeStorage`** (`enc: 'safeStorage'`): used only when the host actually injects it and an encrypt-random-nonce → decrypt round-trip probe passes.
  3. **Other platforms / none available** (`storage: 'unsupported'`): **refuses to persist the API key** (no file created, no plaintext); key-less settings still save; the UI shows a red alert; "Test connection" still works with the key typed for that request (not stored), or use env vars `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` / `distillKeyPath`.
  4. `allowPlain: true` is for tests / local diagnostics only (must be passed explicitly; off by default) and is labelled "unencrypted" in status and UI.
- **Migration**: v1.2 plaintext keys (with `keyBind`) are atomically upgraded on first start (`migrate()`) or next save and the old plaintext removed; on failure the old file is byte-identical (no key loss, no duplicates, no temp leftovers). Old `safeStorage` bare ciphertext is still readable when the bind matches and is re-encrypted into the v2 payload. Old unbound records stay untrusted (ignored on read, removed on next save/clear).
- **Atomic writes & permissions**: temp file + rename (short retry on Windows EPERM); directory de-inherits ACLs and grants only the current user (`icacls`) on Windows, `0700/0600` on POSIX. Corrupt files are kept as `.corrupt-<timestamp>` before falling back to defaults.

## 3. Threat model (what it protects against / what it does not)

**Protected (tested)**

| Scenario | Result |
|---|---|
| Copy `distill.json` to another machine / another Windows user | DPAPI ciphertext cannot be decrypted (bound to this user's credentials) |
| Tamper with / truncate ciphertext | Decryption fails; refused; no plaintext fallback |
| Reuse ciphertext for another provider or Base URL | Extra entropy and payload `bind` both mismatch; refused |
| Change target (provider or Base URL) without a new key | Old key atomically cleared with an explicit message; old vendor's key is never sent to the new endpoint |
| Environment variables | Only the current provider's own variable is used (`DASHSCOPE_API_KEY` / `OPENAI_API_KEY`); never borrowed across providers; **when no provider is selected, an env key never turns a new user into a provider** — it only applies after the user explicitly picks that provider |
| Cross-site requests to the local API | Mutating requests require `x-wb-request: 1`; if `Origin` is present it must be `http://127.0.0.1|localhost(:port)` **with the same port as the request `Host`**; POST must be `application/json`; missing header → 403, non-JSON → 415 (tested) |
| DNS rebinding (external domain resolving to 127.0.0.1 and reading local data same-origin) | Every path validates the `Host` header and accepts only `127.0.0.1` / `localhost` / `[::1]` (with optional port); anything else → 403 (covers `/ui`, `/api/wb/*`, legacy `/memory` `/vault` `/gen`) |
| Key leaking via UI / logs / exceptions / exports / backups | No plaintext or reversible ciphertext returned; errors scrubbed; backups and exports exclude `distill.json` |
| Key sent to an unexpected domain | Base URL must be `https:` (loopback may be `http:`); userinfo / query / fragment rejected; HTTP redirects not followed (3xx fails) |

**Not protected (stated honestly)**

- **Malicious programs running as the same Windows user** (they can call the same DPAPI, read process memory).
- **A compromised current account, keyloggers, administrators / debuggers**.
- **Tools that sync or roam the config directory** (they get ciphertext, but the same user can still decrypt it).
- **Raw quotes and facts in the data directory**: plain JSONL, no encryption at rest.
- **The model service itself**: once distillation is on, relevant memory snippets are sent to the service you configured and handled under its privacy terms.

## 4. Local HTTP service

- Listens on `127.0.0.1` only (default port 18800, `webPort` configurable); never binds `0.0.0.0`, no IPv6 listener; offline-capable, no external resources.
- **Host allowlist**: every path requires a loopback `Host` (`127.0.0.1[:port]` / `localhost[:port]` / `[::1][:port]`); anything else → 403 (DNS rebinding defence).
- Static files come from an allowlist — no arbitrary file read (`..` traversal, encoded `%2e%2e`, `%00` and unknown files rejected); page data is JSON rendered via `textContent` (XSS-safe); CSP `default-src 'self'`.
- `/api/wb/*` mutating requests: `x-wb-request: 1` required, `Origin` must be local **and its port must match the `Host` header**, `Content-Type` must be `application/json` (else 415), body limited to 64 KB (413 when exceeded, connection not reset); read-only endpoints do not require `x-wb-request`. No CORS allow headers are ever returned. The semantic prepare endpoint additionally requires `consent: true` and re-validates the model id and download source; `owner-stats.json` stores only counters, timestamps and a truncated (300-char) error string — never message content or keys.
- Security headers: `/ui` and `/api/wb/*` send `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP, `Cache-Control: no-store`; the legacy `/memory` page also sends `nosniff` + `no-referrer` + `CSP default-src 'none'`.
- Legacy write endpoints got the same cross-site defence: `POST /memory/edit` and `GET /gen` (which executes the vault generator script) reject non-loopback `Origin` / cross-site `Sec-Fetch-Site`; when a request carries neither `Origin` nor `Sec-Fetch-Site` (old browsers / headless clients), it must present a one-time form token embedded in the `/memory` page (`csrf_token` / `?token=`), consumed on use and expiring after 10 minutes; body limit 64 KB; malformed percent-encoding in forms is tolerated (no uncaught exception in the host process). Legacy static pages send a CSP (`default-src 'self'` with inline script/style allowed for generated vault pages) and legacy image/SVG responses send `default-src 'none'; sandbox`.
- Restore / import require a one-time token from `/plan` (10 min TTL, single use, bound to kind+path+sid).

## 5. Backup, migration, troubleshooting

- `distill.json` is not in memory backups; **on a new machine or Windows user the ciphertext cannot be decrypted — re-enter the key once**.
- UI shows "saved key cannot be decrypted (…)" or "key protection unavailable" → click "Clear key" and re-enter, or switch to env var / `distillKeyPath`; **it never silently falls back to plaintext**.
- Memory backups: `mem_backup` `.tgz` lands inside the data dir — copy it out before clearing; restore fills gaps only (no overwrite, no delete); malicious/corrupt archives are rejected as a whole with nothing written.

## 6. Known limits and untested items

- Real DashScope / OpenAI endpoints are not called by automated tests (a local mock verifies request shape, auth header, error scrubbing and target isolation).
- Real Electron-host `safeStorage` is untested (when not injected, Windows uses DPAPI); macOS / Linux `unsupported` is covered by injected simulation only.
- Real DSH host workbench iframe and real-user legacy upgrade were not verified in a live environment (drilled with an isolated temp dir and the packed tgz).
- No encryption at rest; no multi-user isolation (single-user local tool).

## 7. Self-test commands (offline, fake keys, temp dirs)

```bash
node --test tests/distill-key.test.mjs      # 25 cases: key resolution / bind / scrubbing / target isolation / storage
node --test tests/distill-dpapi.test.mjs    # 10 cases: real DPAPI integration (Windows) + migration / tamper / concurrency / directory ACL
node --test tests/distill-ui.test.mjs       # 2 cases: workbench card real rendering (needs local Edge/Chrome)
node tests/workbench.test.mjs               # 132 cases: workbench API / static allowlist / CSRF
node tests/product-readiness.test.mjs       # 8 cases: product loop / plan tokens / zip bomb / CSRF
node --test tests/http-defense.test.mjs     # 10 cases: Host allowlist / DNS rebinding / Content-Type / body limit / legacy endpoints
node --test tests/distill-privacy.test.mjs  # 5 cases: distillation send scope / injection defence / error scrubbing
node --test tests/distill-neutral.test.mjs  # 10 cases: no default vendor / cannot save·test·auto until chosen / explicit choice works / legacy config kept
```
