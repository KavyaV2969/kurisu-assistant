# Upstream patches

Every change to upstream OpenCode files, with purpose, affected feature, upstream dependency and regression test.
New files under `docs/kurisu`, `script/kurisu`, `characters` and `packages/gui-extensions/src/kurisu` are not patches.

| File | Purpose | Feature | Regression test |
|---|---|---|---|
| `packages/gui-extensions/src/main.ts` | Register the KURISU main entry | Extension | `builtins.typecheck.ts` |
| `packages/gui-extensions/src/renderer.ts` | Register the KURISU renderer entry | Extension | `builtins.typecheck.ts` |
| `packages/gui-extensions/README.md` | The guide must list every built-in (two blocks) | Extension | `bun run lint` (sdk-docs) |
| `package.json` | `kurisu:dev` script for the isolated profile | Development | `docs/kurisu/baseline.md` |
| `AGENTS.md` | Integration branch is `main`; use `kurisu:dev` | Process | none |
| `.opencode/command/rmslop.md` | Diff against `origin/main` | Process | none |
| `README.md` | KURISU fork notice at the top | Docs | none |

## Branches

`main` is this fork's integration branch. `upstream/dev` is upstream's branch and is fetched only to merge from; the
`v2.0.32` tag is the baseline. Cut KURISU branches from `origin/main`. To take upstream changes, branch from
`origin/main`, merge the chosen upstream ref there, resolve conflicts, run the checks in `baseline.md`, and merge the
branch back. Never branch from, rebase onto or open pull requests against `upstream/*`.
