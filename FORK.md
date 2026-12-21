# Fork-owned changes

`janbam/howaboua-pi-stuff` is a hard fork of `IgorWarzocha/howaboua-agent-stuff` (remote `upstream`). The last full merge was upstream `@howaboua/pi-stuff@0.0.129` (`f8d64bb9`), landed as `8f088b19` (fork PR #40). Since then the fork never merges `upstream/main`. It picks individual upstream fixes instead.

This ledger records the behavior the fork carries beyond that baseline, every upstream pick, and the historical integrations before the hard fork.

## Upstream picks

### Picked packages

Only these workspaces receive upstream fixes. Pi loads the first eight; the last two are their in-repo dependencies.

- `packages/pi-codex-conversion`, `packages/pi-codex-provider`, `packages/pi-ask`, `packages/pi-better-skills-tool`, `packages/pi-shepherdr`, `packages/pi-agent-comms`, `packages/pi-observatory`, `packages/pi-vent`
- `packages/pi-codex-wire`, `mcp/comms/core`

Every other workspace is frozen at the baseline. Add a workspace to this list when Pi starts loading it. Fork-owned packages (`pi-vent`, `pi-memories`) have no upstream counterpart.

### What to pick

- Pick: fixes for defects in picked packages that we can hit, including breakage caused by OpenAI's Codex backend and security fixes. Pi SDK compatibility counts only when we move to that Pi version ourselves.
- Skip: architecture changes, new features, behavior or UX changes, refactors, renames, settings migrations, dependency churn, version bumps, changelogs and release metadata. Also skip fixes for code paths that only exist because of a skipped change.
- Upstream often squashes features and fixes into one PR. Port only the fix hunks by hand, and reference the upstream commit.

### Workflow

1. `git fetch upstream`, then review `git log --oneline <last reviewed>..upstream/main`. Read the diffs for picked packages, not just the titles.
2. Bring each fix over with `git cherry-pick -x <sha>` or by hand, on one `chore/upstream-picks-<date>` branch per review. Keep fork behavior where the fix collides with it.
3. Log each pick below with the upstream commit or PR, package and outcome. Update "Last reviewed" even when nothing was picked. Note notable skipped fixes too, so they aren't re-evaluated each round.

### Review log

- Last reviewed upstream commit: `f8d64bb9` (baseline, Version Packages #676).
- Picks: none yet.

## Ledger conventions

- Entry = one feature: commits/PRs, behavior, files touched. Tests and changelogs are omitted; `git show --stat <commit>` has the full list.
- In-code divergences in shared files may carry `// FORK_MOD: <why>` comments; `rg FORK_MOD packages` lists them. Conflicts on those lines keep the fork side.
- Upstream baseline: `@howaboua/pi-stuff@0.0.129` (`f8d64bb9`). Codex Conversion 5.5.0, Codex Provider 0.1.4, Codex Wire 0.2.0, Live Voice 0.1.4, Agent Comms 0.2.2 and Shepherdr 1.1.4. Development uses the released Pi 1.10.0 SDK.
- Version policy: package versions stay at the baseline. Fork changes and picks are documented here, not in Changesets or changelogs. This fork does not version, publish or release packages; do not run the retained upstream release commands.
- Upstream status on entries below is "not proposed" unless stated. The "Upstream N integration" entries are history from before the hard fork.

## Repo

### Hard fork CI

- Behavior: a `CI` workflow checks PRs to `main` (`check:changed` against the PR base, plus fork tests) in place of upstream's pre-push hook, which also enforces changesets. `Build Codex tool binaries` rebuilds only linux-x64; other bundled platforms stay at the baseline build. Removed workflows that only serve upstream or packages Pi doesn't load: Cursor issue notifier, Release, preview publish, Herdr Voice, and the OpenAI voice and Grok audio binary builds. `check:all` no longer runs the Grok audio freshness planner: it hashes the removed workflow, and Live Voice's bundled binaries stay at the baseline.
- Files: `package.json`, `.github/workflows/{ci,codex-tool-binaries}.yml`, removed `.github/workflows/{cursor-new-issue,release,dev-publish,herdr-voice,openai-voice-binaries,grok-audio-binaries}.yml`, `AGENTS.md`.

### Fork delivery skill

- Behavior: the repo-local `pi-stuff-delivery` skill describes the hard fork's flow: short-lived branches, the CI check, upstream picks and `FORK.md` upkeep. Changeset, release and admin-merge guidance is removed, along with the `pi-stuff-release-umbrella` skill. The published copies in `plugins/h-pi-stuff-stack` stay at the baseline.
- Files: `.pi/skills/pi-stuff-delivery/SKILL.md`, removed `.pi/skills/pi-stuff-delivery/references/` and `.pi/skills/pi-stuff-release-umbrella/`.

### npm 12 `pack --json` in extension builds

- Behavior: `build-pi-extension.mjs` reads both npm's array output and npm 12's package-name-keyed object output, matching the existing handling in `verify-pi-extension-artifact.mjs`. Without it, every extension artifact step in `check:changed` fails on hosts with npm 12.
- Files: `scripts/build-pi-extension.mjs` (`FORK_MOD`).

### Upstream 0.0.129 integration

- Upstream release: `@howaboua/pi-stuff@0.0.129` (`f8d64bb9`, upstream #676), including #674 (Psychoscript execution modes, Agent Bridge moved to private MCP, Pi runtime overhead cuts). Merged with ancestry preserved.
- Adopt upstream's `/codex` → `/pcc` command rename, lazily compiled settings validator, Psychoscript modes and runtime-issue guard, apply-patch preview caching, background-shell render cache and quota reset countdown.
- Keep the fork's mixed and standalone tool scopes (validator accepts `codex-and-configured`, `codex-plus-extras`, `extras`), the prompt appendix flag, the session adapter switch on execution-host restarts, blank background-shell bindings, failed-patch reveal and the compact Codex status line.
- Integration choices: an unavailable Psychoscript runtime drops a model that would get the full toolkit to an inactive plan without tools, matching the missing-tools path. Models on standalone-only paths keep their standalone tools, which never use the execution host. Failed patches reuse upstream's expanded render cache and previews.
- Files: `packages/pi-codex-conversion/{README.md,src/adapter/activation/{activation,config-document,runtime-plan}.ts,src/extension/{register,session-lifecycle}.ts,src/tools/apply-patch/render-state.ts,src/ui/background-bash-widget.ts}`, `packages/pi-codex-provider/src/extension/status.ts`.

### Upstream 0.0.126 integration

- Fork PR: #39.
- Upstream release: `@howaboua/pi-stuff@0.0.126` (`b0487bf5`, upstream #657). Preserve release ancestry and metadata. The renamed upstream repository owns both release jobs, and the fork adds no changesets.
- Load Codex Provider alongside Codex Conversion to keep Codex transport, usage, and native compaction. Install it before resuming encrypted V2 checkpoints. Use Live Voice for voice, dictation and LAN remote access. Upstream migrates Structured to VM Code and legacy voice settings into Live Voice's configuration layers.
- Keep the session adapter switch, mixed and standalone tool scopes, the prompt appendix, empty background-shell bindings, patch diagnostics and silent host cancellation in Codex Conversion. Codex Provider owns transport, compact usage status and its one-minute cache. Live Voice owns the OpenAI voice audit cards and disabled voice bindings.
- Ask notifications, the Better Skills overlay and the private Memories and Vent packages remain fork-owned. Pi 1.10.0 matches upstream's exact pins. The checkout linker follows the expanded workspace layout.
- Files: `.github/workflows/{release,dev-publish}.yml`, `bun.lock`, `knip.jsonc`, `scripts/{link-pi-checkout,require-changeset}.mjs`, `packages/{pi-ask,pi-better-skills-tool,pi-codex-conversion,pi-codex-provider,pi-live-voice,pi-memories,pi-vent}`.

### Upstream 5.1.0 integration

- Upstream release: `@howaboua/pi-stuff@0.0.118` (`c4f48525`, upstream #615). Keep merge ancestry when landing the fork's integration PR.
- Follow upstream's Auto Trees and Smart BTW retirements and migrate standalone Notes Compaction and Agent Board to Agent Comms. Use current upstream release metadata, the Pi 1.6.0 schema package, and upstream's formatter and linter for shared workspaces.
- Keep PCC's session adapter toggle, prompt appendix, mixed provider scope, standalone patch and image tool settings, usage footer, shortcut disabling and expanded voice/patch diagnostics. Adopt the upstream VM Code, TS Notebook, tool-details presets and config upgrade paths. A standalone extra tool does not activate prompt or request rewriting.
- Preserve Ask notifications, the Skills catalog overlay, and private Vent and Memories. Vent uses Pi schema builders. The lockfile adds only the two private workspaces and uses upstream-pinned dependency versions. Generated changelog files remain limited to those private packages. Both release jobs are upstream-only.
- Files: `AGENTS.md`, `.github/workflows/{release,dev-publish}.yml`, `bun.lock`, `scripts/{link-pi-checkout,build-extension-changelog,require-changeset}.mjs`, `packages/{pi-ask,pi-better-skills-tool,pi-codex-conversion,pi-memories,pi-vent}`.

### Upstream 4.0.7 integration

- Upstream release: `@howaboua/pi-stuff@0.0.110` (`e4aa5bb4`), merged with ancestry preserved, including the intervening `0.0.109` release.
- Behavior: adopts upstream's voice models and delegation, Herdr Core, Notes role handoffs, browser loader fixes and package dependency updates. Preserves the fork's session adapter switch, prompt appendix, provider scope, shortcuts, status line, Ask notifications, skills overlay, Vent and Memories.
- Integration: combines session adapter restoration with upstream's execution-mode reapplication on tree navigation. Keeps the adapter toggle and voice web-search availability as separate settings inputs. Retains upstream's extracted prompt-guideline module and updated native binaries with matching provenance.
- Dependencies: Pi peer minima retain the fork's 1.2 floor without weakening higher upstream requirements. Root, PCC and Vent share the local Pi checkout's TypeBox pin. The checkout linker now includes `pi-codemode` so every declared Pi dependency resolves to the same checkout without changing portable package manifests.
- Files: `AGENTS.md`, `FORK.md`, `bun.lock`, package manifests, `scripts/link-pi-checkout.mjs`, `packages/pi-codex-conversion/src/{adapter/activation/config-contract.ts,extension/session-lifecycle.ts,prompt/build-system-prompt.ts,ui/settings/config-items.ts,ui/settings/screen/configuration.ts}`, `packages/pi-gippity-control/README.md`.

### Upstream 4.0.5 integration

- PR: #30
- Upstream releases: `@howaboua/pi-stuff@0.0.107` (`d67cb69b`) and `0.0.108` (`c8afcba3`), merged with ancestry preserved. The follow-up includes upstream's LAN voice handoff, Notes SQLite runtime and pruning-menu fixes without additional fork behavior.
- Behavior: adopts upstream's independent Notes extension, removal of built-in Notes and legacy Remote mode, and new TS and JS notebooks. The session adapter switch remains PCC-owned; Notes uses its own `/notes` controls. The switch is wired into the refactored settings owner without duplicating upstream's five-mode execution selector. Remaining fork features and upstream package versions are preserved.
- Compatibility: Pi peer minima retain the fork's 1.2 floor without weakening higher upstream requirements. The root, PCC and private Vent retain Pi's TypeBox pin. Generated changelog exclusions and Vent's Biome schema follow the updated formatter.
- Tooling: isolated artifact verification accepts both array and package-name-keyed `npm pack --json` results.
- Files: `AGENTS.md`, `FORK.md`, `bun.lock`, package manifests, `scripts/verify-pi-extension-artifact.mjs`, `packages/pi-ask/README.md`, `packages/pi-codex-conversion/{README.md,src/adapter/activation,src/extension,src/providers/code-mode-proxy-provider.ts,src/ui/settings,tests/adapter-tool-activation.test.ts}`, `packages/{pi-grok-realtime,pi-sandbox,pi-vent}/biome.json`.

### Upstream 4.0.4 integration

- PR: #29
- Behavior: preserves the fork's adapter switch, prompt appendix, provider scope, shortcuts, status line, Ask notifications and skill catalog overlay alongside upstream's Pi 1.4 transcript API and GPT prompt mode. Pi peer minima retain the fork's 1.2 floor without weakening higher upstream requirements. Other retired upstream packages are removed, while Vent remains fork-owned.
- Files: `AGENTS.md`, `FORK.md`, `bun.lock`, `knip.jsonc`, package manifests, `scripts/{link-pi-checkout,pi-sdk-policy,sync-aggregate-packages}.mjs`, `packages/pi-ask/ask/tool.ts`, `packages/pi-better-skills-tool/README.md`, `packages/pi-codex-conversion/{README.md,src/adapter/activation,src/extension,src/prompt/build-system-prompt.ts,src/ui/settings}`, `packages/{pi-observatory,pi-suggestions}/biome.json`

### Upstream-owned versioning and releases

- PR: #28
- Behavior: this fork's GitHub Release workflow is disabled; its retained source job also runs only in the upstream repository. The changeset check exempts forks. Fork-only changesets were removed after preserving their outcomes in this ledger. Incoming upstream release metadata remains untouched.
- Rationale: local source and Git commits identify fork modifications without drifting from upstream package versions or publishing under upstream package names.
- Files: `.github/workflows/release.yml`, `scripts/require-changeset.mjs`, `AGENTS.md`, `.changeset/*.md`

### Pi 1.2 SDK and checkout linking

- PR: #27
- Behavior: extensions require Pi 1.2.0, share its TypeBox pin, and prepare both user and custom kickoffs without treating custom messages as user-text handoffs. The checkout helper links declared Pi dependencies across all workspaces; the removed server package is no longer referenced.
- Files: `package.json`, `bun.lock`, `packages/*/package.json`, package requirement documentation, `scripts/{link-pi-checkout,pi-sdk-policy}.mjs`, `packages/pi-codex-conversion/src/extension/turn-lifecycle.ts`

### Root `AGENTS.md` rules

- Commits: `f75e2b8`, `c19a43d`, `99e1ef7`, this ledger
- Behavior: fork-added agent rules: K10 host (no Bun for TypeScript), `changelog.js` generation after install/build, TypeBox pins aligned with Pi, `FORK.md` maintenance.
- Files: `AGENTS.md`

### Generated `changelog.js` handling

- Commits: `f987721`, `e340b30`, PR #27
- Behavior: `changelog.js` is ignored at the repo root. Since upstream switched to Pi's built-in changelog handling, only private Vent and Memories still generate the module. The Biome and Knip exclusions for removed shared changelog entry points are historical.
- Files: `.gitignore`, `packages/pi-codex-conversion/.gitignore` (entry removed), `packages/*/biome.json`, `knip.jsonc`

## pi-ask

### Notify script and `pi-ask.json`

- PR: #23
- Behavior: `notifyScript` in the config runs an executable with the first prompt title whenever a wait or steer ask panel appears. Config file renamed `ask.json` → `pi-ask.json`, with automatic rename of an existing `ask.json`.
- Fork-only files: `packages/pi-ask/ask/notify.ts`
- Shared files: `ask/config.ts` (rename, migration, `notifyScript`), `ask/coordinator.ts` (`onPresent` hook in `present`), `ask/tool.ts` (threads `onPresent`), `index.ts` (wires `runNotifyScript`), `README.md` (Notifications section, config file name)
- Dropping it: revert the files above; existing users then need `pi-ask.json` renamed back to `ask.json`.

## pi-vent

### Centralized vent logs

- Commit: `f75e2b8`
- Ownership: retained as a private fork-owned package after upstream removed Vent in `9c5167e4`. Keep its last upstream version, `0.2.11`, without publishing it. Development dependencies follow the root Pi SDK pins. The tool schema uses `@earendil-works/pi-schema`.
- Behavior: vent logs live outside project repos, isolated per project via Pi's session-path encoding. A repo-local `VENT.md` is migrated on first use (moved, or appended to existing central history).
- Fork-only files: `packages/pi-vent/extensions/storage.ts`
- Shared files: `extensions/vent.ts`, `README.md`, `package.json`
- Dropping it: logs already migrated stay in central storage; move them back manually if needed.

## pi-memories

### Fork-owned shutdown memory distiller

- PR: #31
- Ownership: retained as a private fork-owned package after upstream removed Memories in `9c5167e4`. Keep its last upstream version, `0.1.5`, without publishing it. Development dependencies follow the root Pi SDK pins.
- Behavior: on `quit`, distil the newest compaction summary plus the following conversation through `ctx.modelRegistry.streamSimple` and append candidates to `memory-inbox.md`. `/memory-review` remains the manual promotion step. Failures go to `pi-memories.log`, not the inbox. The retired `includeProjectContext` option is ignored.
- Rationale: the retired child-process bridge stopped injecting the distillation prompt, so agent replies to the trigger sentence were written into the inbox. The direct request removes both the provider-payload rewrite and the child Pi process.
- Files: `packages/pi-memories/{index.ts,package.json,README.md,AGENTS.md}`, `bun.lock`
- Dropping it: remove the package and the local `~/.pi/agent/pi-memories.json`, `memory-inbox.md`, and `pi-memories.log`; existing candidate text stays until deleted.

## pi-better-skills-tool

### Loaded skills overlay the filesystem catalog

- Commit: `96d7696` (PR #20)
- Behavior: the filesystem catalog is always scanned and Pi-loaded skills are overlaid on it (winning name collisions) instead of replacing it; a partial loaded set (e.g. under `--no-skills`) no longer hides filesystem skills. A loaded skill with `disable-model-invocation` removes that name.
- Files: `packages/pi-better-skills-tool/src/discovery.ts`

### Full command in the skills call line

- Commit: `7f94a9d` (PR #21)
- Behavior: `renderCall` prints `skills <command>` untruncated; Pi's default renderer showed only the tool name.
- Files: `packages/pi-better-skills-tool/src/tool.ts`

## pi-live-voice

OpenAI voice moved from Codex Conversion to Live Voice in upstream #639.

### Exact realtime voice delegation in expanded cards

- PRs: #33, #34
- Behavior: expanded Task for Pi cards show the exact complete message submitted to Pi, including attached transcript context. Codex Live cards also retain and label the original delegation text before rewriting as UI-only audit data. Collapsed cards keep the prepared task. The same captured outgoing string is sent and saved with the card; older cards retain their recorded display.
- Files: `src/{audit-entries,renderers}.ts`, `src/providers/openai/{ui,turns,session-messages}.ts`, `src/providers/openai/conversation/turn-events.ts`

### Direct voice/Pi communication in expanded cards

- PR: #35
- Behavior: expanded Voice Context includes the exact startup text and refresh carryover. Compact Sent to Codex Live entries expose submitted Pi updates and control messages; voice-session cards expose instructions sent to Pi, and Sent to Pi entries reveal leftover transcript context. Audit entries are display-only, do not invalidate context refresh and omit the Live system prompt, model metadata and rewrite internals. Existing task and speech-transcript displays remain unchanged.
- Files: `src/{audit-entries,renderers}.ts`, `src/providers/openai/session-messages.ts`, `src/providers/openai/controller/{sessions,start}.ts`, `src/providers/openai/conversation/{session,turn-events}.ts`

### Hide redundant Codex Live forwarding audits

- Source: fork WIP `59c22aa0`, refs #36. Upstream #575 supplies the equivalent deduplication of identical same-turn handoffs.
- Behavior: forward Pi's typed input, progress and replies to Codex Live without adding extra audit cards for that content. Hidden controls, exact startup context, and original pre-rewrite delegation text remain inspectable. Existing saved audits keep their renderers.
- Files: `src/providers/openai/conversation/{session,turn-events}.ts`

## pi-codex-provider

### Compact status line with 5h usage, 1-minute usage cache

- Commits: `407c820`, `5edc924` (`FORK_MOD`)
- Behavior: status line shows 5-hour usage next to weekly usage from one cached `/wham/usage` read, with shortened labels ("Codex", "Cache", no "left"). The V2 indicator and verbosity level are hidden. The usage cache lasts 1 minute. Upstream's reset countdown is kept as a short `↻2h` suffix instead of `, resets in 2h`.
- Upstream status: five-hour extraction and display are upstream. Provider-specific usage and diagnostics moved from Codex Conversion to Codex Provider in upstream #639.
- Files: `src/codex-usage/client.ts`, `src/extension/status.ts`, `src/diagnostics/{runtime.ts,AGENTS.md}`

## pi-codex-conversion

Paths below are relative to `packages/pi-codex-conversion/`.

### Elapsed time before prompts

- PR: #58.
- Behavior: the opt-in `prompt.elapsedTimeNotice` setting in `/pcc` General records a notice for fresh user runs with a prior successful final response on the active branch. Queued steering and follow-ups skip the notice. The gap uses the response stream's end time when it precedes or matches journal persistence, and persistence time otherwise. Each notice is linked to its original prompt so replay preserves the text and branching cannot attach it to a replacement. Direct model selections with native developer support receive a separate developer message, regardless of toolkit model scope. Other selections receive a leading `<system-notification>` text block ending in two newlines within the same user message. This includes virtual models because Pi's extension hooks expose the selection and omit the dispatched model.
- Fork-only file: `src/adapter/elapsed-time-notice.ts`.
- Shared files: `src/adapter/activation/config-{contract,document,normalize,store}.ts`, `src/extension/{developer-delivery,events,turn-lifecycle}.ts`, `src/ui/settings/config-items-adapter.ts`, `README.md`, `../pi-codex-wire/src/{developer-carriers,developer-history}.ts`, `../pi-codex-provider/src/adapter/developer-messages.ts`.

### Full deferred tool descriptions

- Issue: #56 (`FORK_MOD`)
- Behavior: Code Mode inventories and refresh notices preserve full deferred tool descriptions and their whitespace, including grouped MCP server tools and custom tool definitions.
- Files: `src/adapter/code-mode/toolkit-updates.ts`, `src/tools/code-mode/{custom-tools,mcp-server-tools}.ts`

### Leading system message ordering

- Commit: `ecd31dbd` (PR #17)
- Historical behavior: on Pi 0.87, reasoning updates recorded before the first prompt could precede the system message. Context projection kept the leading system message ahead of virtual Codex bookkeeping, fixing `Handler removed the leading system message`. Current Pi 1.2 lifecycle handling is described above.
- Upstream status: equivalent ordering protection is included in baseline `76f20771`.
- File: `src/adapter/developer-history.ts`

### Empty shortcut binding disables the shortcut

- Commit: `e132fc8` (`FORK_MOD`)
- Behavior: blank background-shell bindings disable registration and disappear from the widget footer. Upstream Live Voice now owns and implements blank voice bindings, including migration from Codex Conversion.
- Files: `src/adapter/activation/config-{migration,normalize,values}.ts`, `src/extension/ui.ts`, `src/ui/background-bash-widget.ts`

### Appended Codex system prompt file

- Commit: `b452e63` (`FORK_MOD`)
- Behavior: optional user-owned file appended after Pi's prompt construction and conversion, controlled by a default-on General setting with global/project scope. Realtime Voice Mode's prompt is untouched.
- Fork-only files: `src/prompt/append-system-prompt.ts`
- Shared files: `src/prompt/build-system-prompt.ts`, `src/adapter/activation/config-{contract,normalize}.ts`, `src/extension/{register,runtime,turn-lifecycle}.ts`, `src/ui/settings/{command,config-items-adapter}.ts`, `README.md`

### Codex + Extra tools provider scope

- Commit: `09c586f`
- Behavior: mixed scope applies the full toolkit to Codex and GPT models and listed Responses providers. Listed providers on other APIs receive selected standalone tools. Extra tools only exposes those tools across providers. Legacy Codex and configured keeps its standalone-only behavior on Codex, GPT, and listed Responses models when either flag is on. An explicit per-model rule overrides scope. Scope and provider lists migrate from `scope` to `toolkitScope` on save.
- Files: `src/adapter/activation/{config-contract,config-document,config-file,config-migration,config-normalize,model-scope,runtime-plan}.ts`, `src/ui/settings/{config-items-adapter,config-items-tools}.ts`, `README.md`

### Standalone `apply_patch` replaces `edit` and `write`

- Commit: `8710da4`
- Behavior: standalone `apply_patch` hides Pi's builtin `edit` and `write` from requests and rejects stale top-level calls to them. Pi retains the underlying selections for branch replay and restores their visibility when patch is disabled.
- Files: `src/adapter/activation/{activation,tool-set}.ts`, `src/extension/{events,tools}.ts`, `src/ui/settings/config-items-tools.ts`, `README.md`

### Cancelled Code Mode host setup is silent

- Commit: `a41b207`
- Behavior: cancelling a Code Mode host download while switching to Notebook mode no longer surfaces as a download failure.
- Files: `src/extension/session-lifecycle.ts`, `src/tools/code-mode/install-host.ts`

### Session adapter switch and `apply_patch` failure diagnostics

- Commits: `352af15` (PR #15), `a563eca` (changeset restore); `FORK_MOD` in tests
- Behavior: the session-local "Adapter enabled" toggle under `/pcc` General controls the toolkit, including its prompt appendix and standalone tools. The session entry restores the preference per branch. Codex Provider continues to own transport, developer-message projection and native compaction, including encrypted V2 checkpoint replay. Failed `apply_patch` results render the exact model-visible error and full rejected patch, including after resume.
- Historical: through 0.0.118 the same switch unregistered the provider that Codex Conversion owned. Live-toggle guards for protected local and routed Remote Notes delivery were removed with upstream's legacy Remote mode in 4.0.5.
- Fork-only files: `src/adapter/activation/session-state.ts`
- Shared files: `src/adapter/activation/{runtime-plan,state}.ts`, `src/extension/{register,session-lifecycle,ui}.ts`, `src/tools/apply-patch/{render-state,tool}.ts`, `src/ui/settings/{command,screen,screen/configuration}.ts`, `README.md`.

## pi-agent-comms

### Optional Notes and Board viewer key

- Behavior: `viewer.requireKey` in the global `pi-agent-comms.json` defaults to true. After a restart with it set to false, the local read-only viewer serves the most recently registered archive without a browser key. Only the authenticated Pi extension can register an archive or shut down the viewer.
- Files: `packages/pi-agent-comms/src/board/viewer/{config,index,server}.ts`, `packages/pi-agent-comms/src/board/viewer/web/{app,session}.js`, `packages/pi-agent-comms/docs/{BOARD,NOTES}.md`.

### Board viewer link error messages

- Behavior: an unknown view token no longer always reports "expired". A token that is not 64 lowercase hex characters (e.g. a truncated paste) reports "This viewer key is invalid". A well-formed unknown token reports "expired or invalid".
- Files: `packages/pi-agent-comms/src/board/viewer/server.ts` (`FORK_MOD`)

### Notes viewer (TUI `/notes` + unified Notes & Board web viewer)

- Web Notes cards can copy a command to resume their source Pi session, show their action toolbar on the card header row, and All Notes automatically loads the next page when its pagination control scrolls into view. A non-modal docked Timespan Picker (`d` shortcut) filters Notes by local date and minute via `from`/`to` bounds and `GET /api/notes/activity` activity dots/counts, with lock-to-Now default, closest-endpoint / single-day drag & re-tap selection, tactile hour/minute grids, and fixed-separator overwrite Date/Time inputs.
- Behavior: adds a shared read-only `NotesArchive` + line-diff engine (`src/board/viewer/{notes-archive,diff}.ts`, zero Pi SDK imports) backing both an interactive Pi TUI `/notes` Markdown viewer (`src/notes/viewer-{data,screen}.ts`) and an upgraded `pi-comms-viewer/2` unified Notes + Board web viewer (`src/board/viewer/web/`). `/notes` opens the TUI viewer directly (Current / Folder / All scopes, live `/` filter, revision picker, unified diff, raw toggle, and one-key jumps to web viewer and settings); `/notes web` (alias `/notes viewer`) opens the unified web viewer on the Notes tab; `/notes settings` opens Notes settings (with direct viewer launchers). The web viewer adds read-only `/api/meta` and `/api/notes/*` routes (supporting structured multi-word AND filters for `content`, `path`, and `project`, inclusive minute-precision UTC `from`/`to` bounds, `/api/notes/activity` timestamp histograms, exact `folder`/`sessionId` targeting, `includeBody`, and pagination), loopback `POST /api/shutdown` (returning `lastSource` to authorized local callers), deterministic `buildId` fingerprinting in `GET /api/health` with automatic stale/reconfigured daemon replacement in `ensureServer()`, an explicit `bun run viewer:restart` script that rebuilds and restarts while restoring the active archive, warm editorial Light/Dark themes, human session labels across both Notes and Board, copyable code blocks, revision history + diff, keyboard shortcuts, and three Notes modes: `All Notes` (default chronological full-content stream with soft height cap for long notes), `Projects` (exact Pi session `cwd` accordions sorted A–Z or Recent with truncated click-to-expand notes and expand/collapse all), and `Selection` (focused view retargeted by clicking any project or session in the other views).
- Fork-only files: `packages/pi-agent-comms/src/viewer-source.ts`, `packages/pi-agent-comms/src/board/viewer/{build-id,daemon,diff,notes-archive}.ts`, `packages/pi-agent-comms/src/board/viewer/web/{markdown,notes,board,timespan-picker}.js`, `packages/pi-agent-comms/src/notes/viewer-{data,screen}.ts`, `packages/pi-agent-comms/scripts/restart-viewer.mjs`
- Shared files: `packages/pi-agent-comms/src/board/viewer/{archive,contracts,index,server,source}.ts`, `packages/pi-agent-comms/src/board/viewer/web/{index.html,style.css,app.js,session.js}` (replaced `{posts,render,navigation,updates}.js`), `packages/pi-agent-comms/src/board/{feature,settings/panel}.ts`, `packages/pi-agent-comms/src/notes/{feature,settings-command,settings-controls,settings-screen}.ts`, `packages/pi-agent-comms/{package.json,README.md,docs/NOTES.md,docs/BOARD.md}`
