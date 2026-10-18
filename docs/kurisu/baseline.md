# Stage 1 baseline: unmodified desktop plus the KURISU skeleton

Recorded on 18 October 2026, Windows 11, repository at `v2.0.32` plus the scaffold commits. These are observed
results, not expectations. See [`dev-isolation.md`](dev-isolation.md) for how the runs were isolated.

## Setup

| Step | Result |
|---|---|
| Pinned Bun | `packageManager` is `bun@1.4.2`. Installed with `npm install -g bun@1.4.2`; `bun --version` prints `1.4.2` |
| Dependencies | `bun install --frozen-lockfile`: 2124 packages in 265 s, exit 0, `bun.lock` unchanged |
| Electron | `bun run install-electron` in `packages/desktop`: 64 s, binary in `node_modules` |

## Isolation

The real OpenCode install was running during every step (installed app plus its `opencode-cli.exe` service on one
loopback port). Before the first launch, and again after the last process was stopped, I recorded: the real service's
and desktop's process IDs, its listening port, size and modification time of `opencode.db`, `service.json`,
`model.json`, `cli.json`, `opencode.json`, the desktop's `drafts.sqlite` and window state, and the
`opencode://` handler in `HKCU`.

Result: identical before and after, apart from the real service's working-set size. The same seven real process IDs
were alive throughout. The dev stack used its own listeners (`3084` service, `9333` debugging, `4010` mock) and its
own profile at `C:\Users\Lenovo\kurisu-dev-profile`. Only the PIDs the launcher spawned were stopped.

Problems found and fixed while establishing isolation (all in `script/kurisu/dev.ts`):

1. `spawn bun ENOENT`: the npm `bun` shim cannot be spawned without a shell by the desktop main process. Fixed by
   putting the real `bun.exe` first on `PATH` for the launched processes.
2. `SQLiteError: unable to open database file`: the launcher set `OPENCODE_DB` without creating its directory.
3. Left alone because they are upstream's: a dev build registers `opencode://` unless told not to (disabled), and the
   isolated service binds `0.0.0.0:3084`.

## KURISU panel

- Settings, Extensions lists `kurisu` as Active alongside the 13 upstream built-ins, with a Reload control.
- In a session, the side region shows a pinned **KURISU** tab next to "Files Changed"; selecting it renders the
  placeholder view. Screenshot: [`evidence/kurisu-panel.png`](evidence/kurisu-panel.png).
- No `kurisu` entries and no `[error]` lines in any main log of the four runs.
- Not exercised: the `kurisu` Ipc methods (`mode`, `setMode`) were not called from the window; only that the
  extension and its main entry load and stay active is established.

## Native execution, permissions, history

Run against the isolated service with a scripted OpenAI-compatible model (`script/kurisu/mock-llm.ts`), so no
credentials were used. This proves the OpenCode execution path, not model quality.

| Check | Observed |
|---|---|
| Plain prompt | Reply rendered in the timeline; the offered tools were `edit, glob, grep, question, read, shell, skill, subagent, webfetch, websearch, write, execute` |
| Tool call, no permission needed | `MOCK:BASH` ran the shell tool; result `kurisu-mock-ok` returned to the model and shown |
| Write inside the workspace, default permissions | File created without a prompt (`out.txt`) |
| Write outside the workspace, default permissions | File created without a prompt. The session's project was `global`, so no project boundary applied |
| Permission required | Session created with `edit: ask`. The native "Permission required" card appeared with Deny, Allow always, Allow once ([`evidence/permission-request.png`](evidence/permission-request.png)); the file did not exist while pending |
| Allow once | File created, turn completed |
| Deny | File not created; turn ended "Interrupted" |
| History | Both sessions listed through `GET /api/session`, with 17 and 11 messages; transcripts render in the app |
| History across restart | After stopping and relaunching the dev stack with the same profile, both sessions and their transcripts were present |

Observed but not investigated: after the restart the denied session gained a `synthetic` message and one more
assistant reply (a plain mock reply). That is upstream's recovery behaviour for an interrupted turn, to keep in mind
when testing KURISU's no-blind-resubmit requirements.

Not covered: a real provider, "Allow always", approvals from the compact or collapsed view, questions
(`question` tool), subagents, and Claude.

## Checks

| Command | Result |
|---|---|
| `bun run typecheck` (all 35 packages) | 35 of 35 successful, 1 m 05 s |
| `bun run --cwd packages/gui-extensions test` | 175 pass, 0 fail, 31 files |
| `bun run --cwd packages/desktop test` | 131 pass, 0 fail, 32 files |
| `bun run lint` | exit 0; 1310 oxlint warnings, 0 errors, none in KURISU files; sdk-docs 0 problems, 15 guide blocks match; one informational ast-grep `unused-suppression` hint in `packages/util` |
| `bun run lint:changed` | 0 problems in the 8 changed files |

Two failures on the first run were mine and are fixed: the extension guide in `packages/gui-extensions/README.md`
must list every built-in (two blocks), and `renderer.tsx` lacked a blank line.

One environment failure: `packages/desktop` typecheck first failed with `TS1128` in
`packages/app/src/custom-elements.d.ts`. Upstream stores 43 files as symlinks; Windows checks them out as text files
containing the link target unless symlinks are enabled (`core.symlinks`, which needs Developer Mode or elevation).
The breaking one was materialised locally and hidden with `git update-index --skip-worktree`, so it cannot be
committed as a regular file. Nothing in Windows settings was changed. The other 42 are web assets under `public/`.

## Open items

- Upstream's `.github/workflows` are unchanged in this repository. Seven have `schedule:` triggers, others fire on
  issues, comments and pull requests, and the ones with `branches: [dev]` would run if a `dev` branch were ever
  pushed. GitHub Actions was therefore disabled for the repository on 18 October 2026. Before re-enabling it, retarget
  or delete the upstream workflows and write KURISU's own.
- The full-product feasibility items in the specification (character API, Claude SDK, extension store durability,
  packaged build) have not been started.
