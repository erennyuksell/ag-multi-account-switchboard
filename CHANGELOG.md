# Changelog

All notable changes to **AG Multi-Account Switchboard** are documented here.

## [3.3.4] — 2026-12-11

### Fixed: Windows and Linux hubs "stayed on its account" (#21, #48, #49, #78, #81)

- **Two parts of the extension drove the same hub at once, and the switch gave up after 12 s.** On Windows and Linux the switch itself sent `GetAuthStatus` and then a `Restart` to this window's hub, while the hub keeper, woken by the same write, did the same. The second `Restart` could hit a hub that was already restarting, and each one spends one of the IDE's three hub recoveries per 10 minutes. The switch waited 4 s plus 8 s, although the IDE gives a hub 60 s to start (`DEFAULT_SERVER_STARTUP_TIMEOUT_MS`), and on timeout wrote the previous account back, so a hub that came up later came up on the old account. This fits the reports; whether it is their only cause is not yet confirmed on Windows.
- **Now only the hub keeper moves the hub, on every platform**, as it already did on macOS: `GetAuthStatus` first, a budgeted `Restart` if the hub has not reloaded within 8 s, an extension host restart after that. The switch writes the account and waits up to 60 s. On Windows and Linux it confirms only when this window's hub answers with the new account, and otherwise writes the previous one back.
- **`GetAuthStatus` is no longer cut off at 3 s.** The hub reloads the account inside that call, so the request now waits as long as the reload is allowed to take.
- **The switch checks for this window's hub before writing anything.** If it is missing, nothing is written and nothing needs to be put back.
- **Failure reports say what happened, without addresses or tokens:** which account the credential store and the token file name (new, previous or another), whether this window's hub restarted and which account it answers with, what the hub keeper last did, and the layout of both stores before the switch (with or without a token, size). agy 1.5.4 changed how a sign-in too large for Windows Credential Manager is stored; the layout line tells whether that is involved.
- **A switch is undone only on an answer, never on silence.** After the 60 s wait a hub that is still restarting gets 30 s more. When the hub keeper has to restart the extension host, the switch hands its check to the restarted host of the same window, which confirms or undoes it once that window's hub answers.
- **Two windows no longer overwrite each other's switch.** Reading the previous account, writing the new one and writing the previous one back all run under one lock in `~/.gemini`, and the undo is skipped when a newer switch has already written its own account.
- **A store that could not be read is never deleted.** The undo deletes only a store that was positively empty before the switch; on Windows and Linux a store that could not be read stops the switch before anything is written.
- **Checked only by simulation** (`npm run test:switch`, 23 scenarios against a fake hub and store, the Windows script run under `pwsh`). Not yet run in Antigravity itself on any platform.

## [3.3.3] — 2026-11-25

### Fixed — Hubs started by agy 1.5.2 and later are found again (#22, #23, #25 to #36)

- **The window's hub was "not found" on Antigravity 2.7, 2.8 and 2.9 on Windows.** Since 2.7, when agy is 1.5.2 or newer, the IDE no longer puts `--csrf_token` on the hub's command line; it passes the token in the `ANTIGRAVITY_SERVER_CSRF_TOKEN` environment variable instead (read in the IDE's agy extension, `MIN_ENV_CSRF_TOKEN_CLI_VERSION`). Every lookup required that argument, so the hub was skipped, the switch rolled back, and the panel found no server.
- **The token now comes from the hub's own discovery file** when the argument is absent: `~/.gemini/<app_data_dir>/daemon/hub_<port>.json`, which agy writes on start. A file counts only when its `pid` and `httpPort` match the running process, because files of exited hubs stay in that directory.
- **Reports now say which step failed.** When the hub is not found, the prefilled issue lists how many agy processes were seen, whether this window has one, whether it carries `--csrf_token`, and what was wrong with the discovery file (missing, unreadable, different pid or port). No token is included.
- **Checked on macOS with Antigravity 2.8.0 and agy 1.5.16**, whose hub also starts without `--csrf_token`: the switch reached the hub in place (same pid) in about 3 s, in both directions, and the panel followed. Not yet run on Windows.

## [3.3.2] — 2026-11-12

### Fixed — Antigravity 2.6 Account Switching & Hub Discovery on Windows

- **Fallback to Restart RPC on Windows (#15):** When `GetAuthStatus` does not immediately trigger an in-process keyring reload (e.g. on Windows with older `agy` versions like 1.5.3), the switch flow now cleanly triggers a `Restart` RPC on the window's hub instead of timing out and rolling back the credential store. The hub restarts in ~3–4 s and comes up on the target account from the credential store.
- **Hub discovery on Windows and loopback resolution (#17):**
  - Discovery now directly reads the `--hub-port` argument for 2.6+ agent hubs on HTTP, avoiding unnecessary port scanning or failed netstat sweeps.
  - Switched internal RPC connections from `localhost` to `127.0.0.1`, preventing IPv6 `::1` connection errors and delays on Windows with Node.js 18+.
  - Fixed a deadlock in the multi-window switch wait loop: if the current window's hub has verified the target account and no other hubs exist, the switch completes immediately instead of waiting for 60 seconds.

### Fixed — Panel data on 2.6 (regression in the #17 change)

- **The panel lost its window's local data on every platform.** Hub discovery stored the hub's plain-HTTP port in the field the direct RPC client reads as an HTTPS port, so it spoke HTTPS to an HTTP port and every call failed. The hub port is now kept separately and probed over HTTP. Measured on macOS: the end-to-end check went from 3/7 to 7/7.
- **A switch is no longer confirmed when no hub answers.** The single-hub shortcut confirmed a switch whenever the probe found no hubs. It now applies only on Windows and Linux, where the window's own hub has already been verified; on macOS an empty probe means the hubs are still restarting.

## [3.3.1] — 2026-11-06

### Added — Account switching on Antigravity 2.6 for Windows and Linux

- **The account is written where 2.6 reads it on every platform.** agy stores it with zalando/go-keyring: Windows Credential Manager (generic credential `gemini:antigravity`) and the Linux Secret Service (`service=gemini`, `username=antigravity`, through `secret-tool`). 3.3.0 wrote only the macOS Keychain, so on Windows and Linux a switch never reached the hubs, and the panel still showed the new account. The Linux writer follows [#12](https://github.com/erennyuksell/ag-multi-account-switchboard/pull/12) by [@s1ddhants1](https://github.com/s1ddhants1).
- **Untested on real Windows and Linux machines, so it checks itself.** After writing, the extension asks this window's hub to reload the account. If the hub has not moved within 10 s, the previous account is written back and the switch reports that it is not working on this build yet, with a prefilled issue. Nothing is left half-switched.
- **Checked as far as this macOS machine allows.** The Windows credential script compiles under PowerShell 7.6 and stops only where it loads Windows' `advapi32.dll`; the Windows process queries parse. The store snapshot and restore were run on macOS and restore the stored bytes exactly. The end-to-end switch check still passes 7/7 on macOS.
- **Hubs are found on Windows.** Discovery only looked for `language_server_win`, so on 2.6 the panel's local data, Usage Stats and Token Budget found no server. It now also finds `agy.exe` hubs, and maps their folders to the IDE's workspace ids (`R:\scraper` → `file_r_3A_scraper`).

## [3.3.0] — 2026-11-06

> Compatibility release for **Antigravity 2.5.x and 2.6.x**. 2.5 renamed every install location and changed how the language server takes an account; 2.6 replaced the language server with one agent hub per window and moved account storage out of the IDE. Older builds stay supported: the install layout, the server generation and the Antigravity version are detected at runtime.

### Platform support for account switching

| Antigravity | macOS | Linux | Windows |
|---|---|---|---|
| before 2.5 | 3.2.1 flow, unchanged | 3.2.1 flow, unchanged | 3.2.1 flow, unchanged |
| 2.5.x | tested | untested | untested |
| 2.6.x | tested | **not supported yet** | **not supported yet** |

Builds before 2.5 keep the account switch that shipped in 3.2.1. The 2.5 rework below was never run on them, and Open VSX cannot hold a release back from them: it picks a release only by the VS Code version the host reports, and the app before the IDE line, 2.5 and 2.6 all report 1.107.0. The build is read from the running app's `product.json` (`ideVersion`, or its data folder name when that is missing); a build that cannot be identified gets the current flow. The legacy flow differs from 3.2.1 only in fixes that hold on any build: its confirmation poll is paced, a superseded switch stays silent, and it never pushes another account into USS while settling.

On 2.6 the account lives in the OS credential store. Only the macOS Keychain is written today; on Linux (Secret Service) and Windows (Credential Manager) the hubs keep the previous account. Quotas, Usage Stats and Token Budget work on 2.6 regardless.

### Fixed — Account switching on 2.6 (agent hubs)

- **Switching did nothing on 2.6.** The hubs do not read the account from the IDE's shared state (USS) at all. They read a stored OAuth token: macOS Keychain item `gemini` / `antigravity`, with `~/.gemini/jetski-standalone-oauth-token` as fallback. A switch now writes both, and every window asks its own hub to reload it with `GetAuthStatus` (found in [#12](https://github.com/erennyuksell/ag-multi-account-switchboard/pull/12) by [@s1ddhants1](https://github.com/s1ddhants1)). The hub moves to the new account in place: no restart, the running agent is not interrupted.
- **Restart as fallback, inside the IDE's crash budget.** If a hub has not moved 5 s after `GetAuthStatus`, it is restarted through its own `Restart` RPC; the IDE treats that as a crash and allows three recoveries per window per ten minutes. The extension uses at most two and falls back to restarting the window's extension host after that, which has no such limit.
- **Hubs left behind by closed windows are ignored.** A hub can outlive its window and keep answering, adopted by the OS. Nothing restarts such a hub, so counting it held every switch until the 60 s timeout, and it could pass for the live hub of the same folder.
- **Measured:** about 2–3 s from click until every hub and every window's panel is on the new account, with no hub process restarted (7 of 7 end-to-end checks in three consecutive runs, including two windows switching 300 ms apart).

### Fixed — Account switching on 2.5 ([#10](https://github.com/erennyuksell/ag-multi-account-switchboard/issues/10))

- **Switches took 30–50 s or never landed.** Antigravity restarts a window's language server when the email in USS changes, and the new server reads the OAuth token at spawn. The extension now writes the token first and the email second, which triggers that restart immediately.
- **Restarted servers came back on an old account.** A new language server asks its window for the current token and gets the snapshot taken when the window opened, sometimes days earlier. The extension re-broadcasts the credentials after the restart, with a value that differs each round so the IDE forwards it as a live update.
- **"No models available" after a switch.** The extension used to overwrite the IDE's cached user record (which holds the model list) with a three-field stub. It now changes only the name and email in the existing record, so the model picker never empties.
- **A switch is confirmed only when every window's server is on the new account**, not the first one that answers.
- **Endpoint discovery missed servers** that do not advertise `--https_server_port`; listening sockets are now scanned. The confirmation poll is paced instead of flooding the server it waits on.

### Fixed — Account switching, all versions

- **A token stored under the wrong account is refused.** Before switching, the token's owner is checked with Google; a mismatch is reported instead of silently switching the IDE to someone else.
- **Switching to the account already in use** (2.5 and later) reports "Already on …" instead of running the whole flow and claiming a switch.
- **A switch superseded by a newer one** (same window or another window) stops quietly instead of waiting out its timeout and showing a warning.

### Fixed — Panel

- **Other windows' panels lagged by a minute or more after a switch.** Every window heard the change at the same moment, the cross-window refresh lock let one through, and the rest waited for their next poll. Windows now draw the new account at once and refresh their local quota when their own server catches up.
- **Panels stayed empty after starting the IDE** in all but one window, for the same lock. A window's first load no longer waits on it.
- **"Connecting to Antigravity…" could sit for a minute on startup**, waiting for the slowest tracked account. Accounts render immediately; each account's refresh has a 12 s deadline and keeps its last reading if it overruns.
- **Old or missing readings looked like live data.** Cards show `LOADING` before the first fetch and `Xm AGO` when a refresh could not update them.
- **The ACTIVE badge followed the request, not the IDE.** It now follows the account the IDE is actually on; a pending switch shows `SWITCHING` on its target.
- **The refresh-rate picker did nothing.** It set a timer inside the sidebar while a separate 60 s timer in the extension did the polling: `2m` and `5m` changed nothing, `30s` only added a second timer, and the choice lapsed whenever the sidebar was collapsed. The picker now sets the extension's timer, the only one, and the choice is remembered. Measured: 30 s → refreshes at 30/60/90 s; 2m → one refresh in 130 s.
- **The model list in an account card could not be scrolled** ([#11](https://github.com/erennyuksell/ag-multi-account-switchboard/issues/11)). Expanded lists were capped at 900 px with the overflow hidden, which cut off the last models of a tracked account (13+ rows). They are now capped relative to the panel height and scroll. The same applied to Token Budget's skill, MCP tool and workspace lists.

### Fixed — Usage Stats and Token Budget

- **Install layout detection.** 2.5 moved data to `~/.gemini/antigravity-ide` and the app to `Antigravity IDE`; 2.6 kept the app name but moved data back to `~/.gemini/antigravity`. The app and the data directory are now resolved separately, from whichever install was written to most recently. Override with `AG_PANEL_PROFILE` if detection picks wrong.
- **Usage Stats stopped counting on 2.6** (measured: 2 calls shown for a day with 500). Changed conversations are detected by step count, and both former sources went blank on 2.6. The conversation list, titles and step counts are now read from 2.6's own index, `conversation_summaries.db`.
- **Token Budget's workspace section was empty on 2.6.** The hubs return nothing for the workspace rules/skills/workflows query; those are now read from `.agents/` and `.agent/` on disk when the server returns nothing.
- **Days are local, not UTC.** The year grid keyed its cells with `toISOString()` while walking local dates, so east of UTC every cell sat one day early (a Monday's usage drawn under Tuesday), and daily and monthly totals were cut at UTC midnight while the weekday and hourly charts used local time. All of them now use the local date. Found in the [wellthewell fork](https://github.com/wellthewell/ag-multi-account-switchboard-fork).
- **Live prices now apply.** The LiteLLM catalog is keyed by model id but was asked with display names, and matched none of the models in use, so every cost came from the built-in keyword table. Costs are now resolved by model id in the extension host and sent to both the sidebar and the dashboard, so the two cannot disagree. On the development machine the totals barely moved ($4,755.35 → $4,755.41), since the built-in table is current; the difference shows when prices change.
- **Unknown models are no longer billed at Sonnet rates.** A model with no known price is counted in tokens and left out of cost.
- **Conversations moved by the 2.6 upgrade were not counted.** Usage Stats found conversations through their `brain/` folders, and the upgrade moved conversations without them; a hub creates the folder only when it opens the conversation. On the development machine 8 of 15 conversations were missing (241 calls). Conversations are now also found from the files in `conversations/`.
- **Unnamed models get their real names.** `MODEL_PLACEHOLDER_M<n>` ids the built-in map does not cover are named from the server's own model list (e.g. M319 → "Gemini 3.8 Flash (Medium)") and remembered after the model is withdrawn.
- **Conversation Guard works on 2.6.** It compared against an index 2.6 no longer maintains, so it reported conversations as missing and offered a fix that would rewrite a table 2.6 does not read. It now compares the conversation files (`.db`, and `.pb` carried over from older builds) with `conversation_summaries.db`. The fix restarts the window's agent: a starting hub restores missing index rows from the conversation files itself (measured on a copy of the data with one row deleted: restored, every field equal to the original). The extension writes nothing to the index.

### Changed — Quota view

- **Internal models are filtered out** (addresses [#7](https://github.com/erennyuksell/ag-multi-account-switchboard/pull/7)): `chat_<id>`, `tab_*`, and `-agent` / `-tiered` variants. A blocklist rather than an allowlist, so newly released models still appear.
- **Effort tiers collapse into one row** with an `L·M·H` chip when they share the same percentage and reset time; a tier that diverges gets its own row again.

### Added

- **Copy sign-in link** ([#8](https://github.com/erennyuksell/ag-multi-account-switchboard/issues/8)). Adding an account asks whether to open the default browser or copy the Google sign-in link, so it can be opened in a specific browser or Chrome profile. The wait for sign-in now shows a cancellable notification.
- **Remote SSH** ([#9](https://github.com/erennyuksell/ag-multi-account-switchboard/issues/9)): the extension is pinned to run on the local machine (`extensionKind: ui`), where the IDE's account data lives. Untested; local quota from a server on the remote host is not expected to appear.
- **`ag-switchboard.devControl`** (off by default): a file-based control channel used to test switching end to end without manual reloads.
- **Diagnostic logging of raw quota buckets** under `ag-switchboard.diagnosticMode`.

## [3.2.1] — 2026-05-04

> First 3.2.x marketplace release. Includes the 3.2.0 Conversation Guard release plus the Usage Stats accuracy fixes below.

### Fixed
- **Usage Stats duplicate counting** — Deduplicates model responses by stable `responseId` when Antigravity exposes the same usage telemetry through both generator metadata and trajectory steps.
- **Usage Stats total token semantics** — Total Tokens now consistently includes input, cache read, cache write, output, and reasoning tokens across sidebar KPIs, full dashboard cards, model totals, and conversation totals.
- **Usage Stats cache rebuild** — Bumped the disk cache schema to v2 so old fingerprint-based caches are discarded and rebuilt with response-aware entries.
- **Usage Stats refresh lifecycle** — The full Usage Statistics editor panel now receives refresh pushes from quota refreshes instead of staying stale until reopened.
- **Usage Stats monthly filters** — Monthly summaries use bounded date filtering and pure aggregation so switching ranges does not mutate cached totals.
- **Footer build number placement** — Build tags render in the footer build badge instead of drifting into the updated timestamp.
- **Quota 100% display bug** — Restored `projectId` parameter in `retrieveUserQuota` API call. Without it, Google returned generic empty buckets showing 100% for all models. (via [#3](https://github.com/erennyuksell/ag-multi-account-switchboard/pull/3) by [@ameenalasady](https://github.com/ameenalasady))

### Changed
- **Usage Stats entry preference** — When the same response appears in multiple local sources, generator metadata is preferred over step snapshots because it carries the canonical token accounting.
- **Model whitelist removed** — All models returned by the API are now displayed, not just hardcoded ones. Unknown model IDs are auto-humanized (`gemini-3.1-pro-high` → `Gemini 3.1 Pro (High)`). The old `MODEL_WHITELIST` is now `MODEL_DISPLAY_NAMES` — a cosmetic override map, not a filter.

## [3.2.0] — 2026-05-01

### Added
- **Conversation Guard** — Detects conversations that exist on disk (`.pb` files) but are missing from the sidebar index. Shows an expandable warning banner with conversation titles and dates, with a one-click fix that rebuilds the index.
- **Detached fix worker** — Index rebuild runs as a standalone Node.js process after AG quits, then auto-relaunches the IDE with the same workspace. Handles WAL checkpoint, backup, and cross-platform app discovery (macOS, Linux, Windows).
- **Protobuf codec** — Pure TypeScript varint encoder/decoder, field stripper, and entry builder. Shared between extension host and detached worker with zero external dependencies.
- **Title resolver** — Multi-source title extraction (LS trajectory → brain markdown → transcript log → date-based fallback). Filters generic auto-titles like "New Conversation".
- **Cross-platform path SSOT** — `agPaths.ts` centralizes all platform-specific filesystem paths (state DB, conversations dir, cert paths, LS binary name) for macOS/Linux/Windows.
- **`ag.fixConversations` command** — Command palette entry + footer wrench button for manual fix trigger.

### Changed
- **Constants refactor** — Platform paths and process detection patterns moved from `constants.ts` to `shared/agPaths.ts` (vscode-free, worker-safe).

## [3.1.1] — 2026-04-28

### Fixed
- **Cross-window state contamination** — Multiple IDE windows no longer overwrite each other's active conversation. Each window uses `workspaceState` for per-workspace cascade persistence.
- **Focus-gain listener bug** — Removed listener that could pick up stale cascade IDs from other windows' USS entries on alt-tab.
- **Disposable leak** — `topic.onDidChange()` subscriptions are now properly registered for disposal.
- **Boot poll snapshot inconsistency** — Boot polling now uses `readCascadeDiff()` to keep the internal snapshot in sync with runtime.
- **trajectorySummaries fallback persistence** — Fallback cascade assignment now writes to `workspaceState`.
- **Log severity** — Error conditions upgraded from `log.info()` to `log.warn()`.

### Changed
- **Quota API endpoint** — Migrated to `retrieveUserQuota` gRPC-transcoded endpoint with strict model whitelist.
- **USS event gating** — `onDidChange` events are only processed when `vscode.window.state.focused` is true.

## [3.1.0] — 2026-04-24

### Added
- **Cross-source pin matching** — Pinned models persist correctly across local/tracked accounts via host-side label map.
- **Host-managed quota polling** — Quota refresh via `setInterval`, ensuring data stays fresh regardless of sidebar visibility.
- **Cost per token in daily grid** — Heatmap cells show estimated cost alongside token counts.
- **Diagnostic logging harness** — DIAG-level logging with file sink for field debugging.
- **Build tag tracking** — Footer shows incremental build identifiers.

### Changed
- **Account card builder refactor** — Pure-function card builder module with zero side effects.
- **Anti-magic constants** — All UI thresholds, timeouts, and API URLs extracted to named constants.

## [3.0.0] — 2026-04-14

### Added
- **Context Window Detail** — Full editor panel with raw token breakdown.
- **Active Context sidebar** — Donut chart with category-colored stacked bar.
- **Export Markdown** — One-click conversation export.
- **LiveStream Watcher** — Real-time context window updates during model execution.
- **RPC Direct Client** — JSON-over-HTTP calls to local LS.
- **Reasoning tokens** — Tracks reasoning tokens alongside input/cache/output.
- **Monthly cost breakdown**, **Weekly pattern**, **Top conversations**.
- **Dual-LS Architecture** — Automatic discovery of Workspace LS + Global LS.
- **Server Discovery rewrite** — PID-based process scanning with `lsof` port resolution.
- **Account Switch Hardening** — LS Readiness Gate, Gate-Once-Pass-Down endpoint reuse.
- **Proactive Token Renewal** — Automatic access_token refresh before expiry.

## [2.3.0] — 2026-03-20

### Added
- **Usage Stats Dashboard** with sidebar compact view + full editor tab.
- 9 KPI cards, estimated cost per model, smart model merging.
- PostMessage architecture for detail panel DOM patching.

## [2.2.0] — 2026-03-10

### Added
- **Deep usage stats** — All-time token usage analytics with disk caching.
- **Bento grid layout**, **GitHub contribution grid**, **Progressive loading**.

## [2.1.0] — 2026-02-28

### Added
- **Branded init screen** with radar pulse animation.
- **Sticky layout** — Header and footer pinned.
- **Modular webview architecture** with esbuild bundling.

### Fixed
- Race condition in pending refresh queue.
