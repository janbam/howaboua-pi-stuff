Hard fork of `IgorWarzocha/howaboua-agent-stuff` (`upstream`), aiming for a stable, customized system. Never merge `upstream/main`. Check upstream regularly and pick only defect fixes for the packages listed under "Picked packages" in FORK.md. Skip architecture changes, new features, behaviour or UX changes, refactors, renames and release metadata, even when they bundle a fix: port just the fix by hand. FORK.md defines the pick workflow and logs fork behaviour, picks and the last reviewed upstream commit. No versioning, changesets, publishing or release commands.

Generate `changelog.js` for the private Vent and Memories packages after a fresh checkout using `node scripts/build-extension-changelog.mjs packages/<package>`. On a host without AVX, use the repository's Node and TypeScript compiler paths instead of executing TypeScript through Bun.

Toolkit friction: propose fix; tiny low-risk→owning source, never installed tooling. Report validation. Release/install caveats only requested/actionable.

Oxfmt, not Biome. Finish related edits before formatting. Use `--check` first. Only rewrite touched files that fail, then reread before patching again.

Latest released Pi only. Update root SDK pins → `bun run pi:sdk:sync` → refresh lockfile. No older-Pi fallbacks, patches or forks. Standalone extensions, optional runtime integrations. Released `@earendil-works/pi-schema` builders/validators, not TypeBox. No personal names/paths, host assumptions, private workflows.

Use the real names of settings, modes, actions and data in identifiers. Name shared code for the capability it actually serves. When you encounter a misleading name in scope, rename it and its callers so readers can follow the code. Keep public and persisted names stable unless deliberately changing their contracts.

Package fragment→root workspace globs→refs. Pi packages: immediate `packages/` children. Standalone MCP products and their companions: `mcp/`, grouped by product when they span packages. Substantial merge: check dependency currency. Exact direct npm/Cargo registry pins; ranged npm peers.

Sandbox/live TUI ONLY on explicit request→`sandbox-reviewer`, consecutive real Pi turns via Herdr. Probes need no sandbox and aren't TUI review. Release acceptance: candidate bundled native helpers, no overrides.

Display times: minutes; keep stored/required precision. Permanent tests: delete unless consequential gap beyond static checks/probes; add ONLY on request. Fragile ownership/order→nearest AGENTS.md; runtime checks→owner.

Defects need supported exposure, not synthetic repro/interleaving alone. Consequence vs complexity. Optional ≠ defect. Cull before recovery/compat.

Short-lived branches off `main`, one PR each, squash merge. Preserve dirty/unpublished work. Provisional edits local; batch validated pushes. Human/bot comments pre/post push→fix concrete in-scope findings. Push ≠ merge.

Before calling a PR ready, compare the full base-to-head diff with open issues, including outstanding references from earlier PRs. Read the latest reporter replies on candidates. Don’t use the existing PR body as the issue list. Put `Closes #N` for resolved work and `Refs #N` with the remaining gap for partial work in the PR body. Verify with `gh pr view --json body,closingIssuesReferences` and report both lists, even when empty.

Don't install the repo hooks: `.githooks/pre-push` enforces upstream's changeset and release gate. The `CI` workflow checks PRs (changed workspaces plus fork tests); run `bun run check:changed` locally before pushing. Pushing Codex tool Rust sources to a branch makes `Build Codex tool binaries` commit fresh linux-x64 binaries to that branch. Pull that commit before merging. Other platforms stay at the upstream baseline build.

On PR creation or push, watch the PR's Actions runs. Read failures with `gh` and act on them.

Amend latest unpublished commit ONLY tiny immediate behaviour-preserving fix; behaviour/approach changes or later fixes→new commit.
