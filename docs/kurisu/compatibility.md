# Compatibility

| Component | Pinned version |
|---|---|
| OpenCode (upstream) | `v2.0.32` (`anomalyco/opencode@843a6c5`), remote `upstream`; `upstream/dev` fetched for reference |
| Bun | `1.4.2` (root `packageManager`) |
| Electron | `44.4.5` (resolved from the lockfile) |
| Node on the baseline machine | `26.7.0` (only used for the debugging helpers; the app uses Electron's) |
| Claude Agent SDK | not yet pinned (Stage 1 spike) |
| Character model | not yet selected (Stage 1 spike) |

The specification's section 29 was inspected at dev commit `63c1a27`, which is not in this fork's history; the tag
above is the pinned baseline. Results for this baseline are in [`baseline.md`](baseline.md).
