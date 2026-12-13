# Source Code Audit Report: `junhoyeo/tokscale` (v4.25.0) & Clean-Room Fixes in TokPulse

- **Reference Audited**: `junhoyeo/tokscale` @ `v4.25.0` (commit `292f84c`)
- **Audit Date**: 2026-12-13
- **Goal**: Identify every risk-control (风控), credential-exposure, token/cache-accounting, pricing, security, and Windows-compatibility defect in `tokscale`, and eliminate all of them by construction in **TokPulse**.

---

## 1. Risk-Control & Credential Exposure Findings

| Severity | Finding | Reference Location | TokPulse Clean-Room Fix |
| :--- | :--- | :--- | :--- |
| **CRITICAL** | **Silent Cursor credential harvesting & Vercel bot-evasion scraping on default runs** — Even without `cursor login`, default `tokscale` / `models` / `tui` opens Cursor's desktop `state.vscdb`, reads `cursorAuth/accessToken`, constructs a `WorkosCursorSessionToken` web cookie, saves it in plaintext, spoofs Chrome 120 headers, and switches TLS to `native-tls` specifically to bypass Vercel TLS fingerprinting. | `crates/tokscale-cli/src/main.rs:910,950,988,2012-2059` · `crates/tokscale-cli/src/cursor.rs:78-102,761-787,854-936` | **Eliminated by construction**: TokPulse contains zero IDE auth DB readers, zero cookie scrapers, and zero Cursor cloud requests. Cursor is supported only via optional user-exported offline CSV/JSON placed in `imports/cursor/`. |
| **CRITICAL** | **OAuth Refresh Token Theft / Rotation Races** — Hardcodes official Codex/Kimi/Cursor/Trae client IDs; spends Codex CLI's refresh token (breaking live CLI sessions); overwrites Kimi CLI's on-disk credentials JSON with a truncated 5-field schema; reverse-engineers ByteDance `byteCrypto.js` AES-128-CBC to decrypt Trae tokens. | `usage/codex.rs:196-220,261-264` · `usage/kimi.rs:102-173,212-245` · `usage/cursor.rs:3-35,128-199` · `trae.rs:64-70,697-718` | **Eliminated by construction**: Zero OAuth / quota polling modules, zero Keychain/WinCred access, zero writes to any external agent directory. |
| **HIGH** | **Undocumented Claude & Google Antigravity Internal API Polling + Process Sniffing** — Reads Claude `.credentials.json`/Keychain to hit private `api.anthropic.com/api/oauth/usage` (`oauth-2025-04-20`). Inspects running OS processes/env to steal Antigravity `--csrf_token`, probes localhost Connect-RPC, and falls back to reading `agy`'s saved Google OAuth token while spoofing `User-Agent: antigravity/2.31.0` against `daily-cloudcode-pa.googleapis.com`. | `usage/claude.rs:19-20,491-606` · `antigravity.rs:1363-1566` · `usage/antigravity.rs:1-37,1436-1621` | **Eliminated by construction**: Antigravity IDE & CLI are read purely from local read-only SQLite conversation DBs (`~/.gemini/antigravity*/conversations/*.db`) via a zero-dep protobuf wire reader. Zero RPC, zero process sniffing, zero Google/Anthropic requests. |
| **HIGH** | **Opt-in `--offline` instead of Offline-by-Default + Hidden Side Effects** — Default runs auto-fetch 3 remote pricing endpoints, poll `tokscale.ai/api/me/stats`, spawn `amp` / `gh` CLI (even offering to `PUT /user/starred/...`), and `report` pipes transcripts to external LLMs unless `--no-summarize`. | `pricing/mod.rs:597-617` · `tui/app.rs:1259-1291` · `main.rs:6380-6465` · `commands/report.rs:106-116` | **100% offline by default**: Scanning & dashboard rendering perform 0 outbound network requests. An embedded 421-model pricing catalog works offline on Day 1; pricing refresh is strictly an explicit manual opt-in CLI command hitting only public LiteLLM JSON. |

---

## 2. Cache & Token Accounting Findings

| Severity | Finding | Reference Location | TokPulse Clean-Room Fix |
| :--- | :--- | :--- | :--- |
| **HIGH** | **Claude `ephemeral_1h` & `5m` cache writes silently zeroed** when `cache_creation_input_tokens` is omitted and only nested `cache_creation: { ephemeral_5m_input_tokens, ephemeral_1h_input_tokens }` is present. TUI `TokenBreakdown` also drops `cache_write_1h`. | `sessions/utils.rs:702-705,750-771` · `sessions/claudecode.rs:1164-1177,1309-1318` | Parses both `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`, deriving `cacheWrite = max(reportedTotal, e5m + e1h)` and tracking `cacheWrite1h` end-to-end. |
| **HIGH** | **Codex `cache_write_input_tokens` ignored (hardcoded `0`)** — 2026 Codex rollouts emit `cache_write_input_tokens`, yet `CodexTokenUsage` does not deserialize it and hardcodes `cache_write: 0`. | `sessions/codex.rs:167-176,297,2620` | Deserializes `cache_write_input_tokens` / `cache_creation_input_tokens`, accurately subtracting both `cached_input` and `cache_write` from inclusive `input_tokens`. |
| **HIGH** | **Gemini headless JSONL double-counting** — Appends `result.stats` summary rows on top of already-emitted per-turn `gemini` token rows in the same session. | `sessions/gemini.rs:380-416` | Tracks per-turn emission per session and falls back to `result.stats` strictly when no per-turn token rows exist. |
| **HIGH** | **Cline / Roo / Kilo blind cache subtraction & brittle date cliff** — Unconditionally subtracting cache tokens from already-net Anthropic inputs clamps real input to `0`; Roo/Kilo uses a hardcoded `2025-11-02` calendar cutoff. | `sessions/cline.rs:205-220` · `sessions/roocode.rs:160-165,334-355` | Reconciles against `totalTokens` and `apiProtocol` (`anthropic` vs `openai`) before deciding inclusive vs exclusive subtraction. |
| **MEDIUM** | **Contagious `cache_hit_rate_incomplete` poisoning & Multiplier inconsistency** — One incomplete record wipes out HitRate (`—`) for the entire grand total, while `Multiplier` ignores the flag and prints misleading ratios. | `tui/data/mod.rs:53-60` · `tui/ui/widgets.rs:113-133` | Tracks complete-coverage accumulators separately alongside totals and enforces identical completeness checks on both HitRate and Reuse Multiplier. |
| **MEDIUM** | **DSH negative-token clamping gap** — `int_field` in `dsh.rs` does not clamp `inputTokens`, `cacheReadTokens`, `cacheWriteTokens` to `>= 0`. | `sessions/dsh.rs:595-610` | All token counters pass through `safeNonNegInt()` (`>= 0`, finite, bounded `<= MAX_SAFE_INTEGER`). |

---

## 3. Deduplication, Grouping & Pricing Findings

| Severity | Finding | Reference Location | TokPulse Clean-Room Fix |
| :--- | :--- | :--- | :--- |
| **CRITICAL** | **Anthropic >200k long-context pricing severely undercounted** — `compute_cost()` uses progressive marginal brackets and evaluates each token bucket independently against 200k; a 215k-context call (`input=50, cache_read=195k, cache_write=20k, output=4k`) has every individual bucket `<200k`, so `0%` of the >200k rate is applied and `output_cost_per_token_above_200k_tokens` is virtually dead code. | `pricing/lookup.rs:2990-3028,3099-3211` | Evaluates whole-request context (`input + cacheRead + cacheWrite`) against each model's long-context tier threshold (100k/128k/200k/256k/272k) and switches all token buckets uniformly for that request. |
| **HIGH** | **`GroupBy` unescaped `:` delimiter collisions** — `format!("{}:{}", workspace, model)` collides on Windows drive letters (`C:\...`) and colon-tagged models (`qwen2.5:32b`, `:free`). | `tokscale-core/src/lib.rs:6381-6396` | Uses canonical JSON tuple keys (`JSON.stringify([...])`) for all grouping strategies. |
| **HIGH** | **Claude streaming dedup key mismatch** — Early chunk with only `message.id` (`message:<id>`) and later chunk with both `message.id + requestId` (`<id>:<req>`) fail to merge and double-count. | `sessions/claudecode.rs:1061-1065` | Maintains per-session `message.id` alias resolution so streaming chunks upgrading to include `requestId` merge cleanly into one final row. |
| **HIGH** | **Cold-start `--offline` returns `$0.00` everywhere** — No embedded flagship baseline pricing catalog. | `pricing/mod.rs:597-617` | Ships embedded 421-model `builtin-pricing.json` + explicit `unpricedMessages` tracking + user `pricing-overrides.json`. |
| **MEDIUM** | **Session aggregation keys only on `session_id`** (cross-client collision) & non-deterministic provider joining. | `aggregator.rs:193-208` · `lib.rs:6431` | Sessions always keyed by `(client, sessionId)`; provider sets sorted deterministically. |

---

## 4. Security & Windows Compatibility Findings

| Severity | Finding | Reference Location | TokPulse Clean-Room Fix |
| :--- | :--- | :--- | :--- |
| **CRITICAL** | **Windows `cmd /C start` OS command injection & OSC-8 terminal escape injection** in `auth.rs` using unvalidated remote `verification_url`. | `tokscale-cli/src/auth.rs:255-279,321-340` | Zero remote login / browser shell spawning; all displayed strings sanitized against control characters. |
| **HIGH** | **Live SQLite WAL contention** — Direct `SQLITE_OPEN_READ_ONLY` without `busy_timeout`, without `PRAGMA query_only = ON`, plus long `BEGIN DEFERRED` transactions pinning live agent WAL files. | `sessions/utils.rs:316-339` | `DatabaseSync(path, { readOnly: true, timeout: 1000 })` + `PRAGMA query_only = ON`, fast single-pass reads, immediate `close()` in `finally`. |
| **HIGH** | **Trae SSRF / token exfiltration** via unvalidated `host` in `storage.json` & Antigravity `danger_accept_invalid_certs(true)` + `%SystemRoot%\System32\curl.exe -k`. | `trae.rs:369-438` · `antigravity.rs:2535-2756` | Both integrations removed entirely. |
| **HIGH** | **Windows split config directories & raw SQLite `file:` URI bug** (`C:\Users\开发者\...` passed unencoded to `SQLITE_OPEN_URI`). | `paths.rs:94-111` · `auth.rs:72-74` · `cursor.rs:114-116,768` | Single unified path resolver (`%APPDATA%\tokpulse` on Windows), native OS path passing (no broken URI string formatting), full Unicode/CJK path tests. |
| **MEDIUM** | **Unbounded line/file reads** (`read_until` / `fs::read` with no cap) risking OOM on huge JSONL lines. | `sessions/utils.rs:60-87,541-543` | Explicit file-size caps, RFC 8878 bounded multi-frame zstd decompression (`256 MiB` cap), and no symlink following (`walkFilesSafe`). |
