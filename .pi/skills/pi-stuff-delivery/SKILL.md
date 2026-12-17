---
name: pi-stuff-delivery
description: "Read before splitting modules, changing branches, committing work, picking upstream fixes, or opening, updating or landing a pull request."
---

This repo is a hard fork. It has no releases, changesets or npm publishing; ignore leftover upstream release scripts.

Check the branch before editing. Work on a short-lived branch off `main`, one PR per coherent change, squash merge. Use a worktree only when concurrent work needs isolation. Other branches require explicit authorisation.

Discover and load an applicable general repository delivery skill before committing or publishing.

Before pushing, run `bun run check:changed` locally. The `CI` workflow runs the same check against the PR base, plus the fork tests. When Codex tool Rust sources change, `Build Codex tool binaries` commits fresh linux-x64 binaries to the branch. Pull that commit before merging.

After a behaviour-preserving module split, run `bun refactor:compare --base <pre-refactor> --entry <old path> --probe <ESM>`. Give old and new modules identical inputs, assert normalised outputs, and explain every reachable old-side path. Traversal coverage is not proof. Retain probes only for durable independent contracts.

Upstream picks follow `FORK.md`: only defect fixes for the listed picked packages, never a merge of `upstream/main`. Port only the fix hunks from mixed upstream commits. Log every pick and advance the last reviewed upstream commit in the same PR.

Record fork behaviour that diverges from the baseline in `FORK.md`, and mark divergent lines in shared upstream files with `// FORK_MOD: <why>`.

Treat issue disposition as a PR preflight. Reconcile addressed issues against the final diff: fully resolved issues need `Closes #N` in the PR body; partial fixes need `Refs #N` and concrete remaining work. Read back the GitHub PR body before landing, then verify the issues closed after merge.
