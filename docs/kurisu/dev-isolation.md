# Development isolation

Run the desktop from source with `bun run kurisu:dev` (add `--mock` for a scripted model). Do not use `bun run dev`,
`bun run dev:live`, `bun dev` inside `packages/desktop`, or `opencode service ...` on a machine whose everyday OpenCode
service you care about. `dev:live` is documented upstream as connecting to the live service, and an implicit managed
connection from a different client version may replace it.

## Prerequisites

- Bun at the version in the root `package.json` (`packageManager`, currently `bun@1.4.2`). `npm install -g bun@1.4.2`
  works. The npm shim is not enough on its own: the desktop main process spawns a bare `bun` without a shell, which
  fails on Windows with `spawn bun ENOENT` when only the shim is on `PATH`. `kurisu:dev` puts the real `bun.exe` first
  on `PATH` for the processes it starts; it changes nothing global.
- `bun install --frozen-lockfile` from the repository root, then `bun run install-electron` in `packages/desktop` once
  (in the normal environment, so the Electron download is cached in `node_modules`).

- Windows without symlink support: upstream tracks 43 symlinks, and `packages/app/src/custom-elements.d.ts` among them
  breaks `packages/desktop` typecheck when checked out as a text file. Either enable symlinks (Developer Mode, then
  `git config core.symlinks true` and re-checkout), or locally run
  `cp packages/ui/src/custom-elements.d.ts packages/app/src/custom-elements.d.ts` followed by
  `git update-index --skip-worktree packages/app/src/custom-elements.d.ts` so it is never committed as a regular file.

## What the launcher isolates

`script/kurisu/dev.ts` keeps everything in a profile root, `%USERPROFILE%\kurisu-dev-profile` by default
(`KURISU_DEV_ROOT` to change it). It refuses a root that is the real home directory, sits under the real `.local`,
`.config`, `.cache` or `AppData`, or is inside the repository, and refuses a non-empty directory that lacks its
`.kurisu-dev-profile` marker.

| Concern | How |
|---|---|
| Service registration, database, config, credentials, logs | `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and every `XDG_*` point into the profile; `OPENCODE_DB` and `OPENCODE_CONFIG_DIR` are set explicitly |
| Inherited configuration | every `OPENCODE_*`, `OTEL_*` and `SENTRY_*` variable is dropped |
| Electron userData and session data | `OPENCODE_DESKTOP_TEST_ROOT` (a dev-only hook in `configure.ts`) |
| `opencode://` handler | `OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION=1`; without it a dev build overwrites the installed app's registration in `HKCU` |
| Service | `bun dev` runs the source CLI as a private service (`OPENCODE_DESKTOP_ISOLATED_SERVER`), found through the profile's `service-local.json`, never through the real registration |
| Remote debugging | `OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT` (default `9333`, `KURISU_CDP_PORT` to change) instead of upstream's `9222` |
| Provider | `--mock` writes a config with one provider pointing at `script/kurisu/mock-llm.ts` on `127.0.0.1:4010` and a placeholder key; no real credential is read or copied |
| Character packs | `KURISU_CHARACTERS_DIR` is set to the absolute repository `characters/` directory, so the source app uses the checked-out pack instead of a packaged copy |

Only processes the launcher spawned are stopped, by PID and with their own process tree.

Preflight fails if port `3084` (the isolated service's fixed port), the debugging port or the mock port is busy.

## Known limits

- The isolated service port is hard-coded upstream (`0x0c0c`, in `background-service.ts`) and the service binds
  `0.0.0.0`, so it is reachable from the local network behind its Basic-auth password. Windows may show a firewall
  prompt. Cancel it or allow private networks only; the launcher does not patch upstream for this.
- The first cold start of the source service can take 30 s or more. If the app shows "Background service failed to
  start" while the service port is still closed, wait and press Restart.
- Isolation is by environment and path. It is not an OS sandbox: the dev app and its tools run as your user.

## Mock model triggers

In a session in the profile's `workspace` directory:

- any text gets a plain reply listing the offered tools;
- `MOCK:BASH` makes the model call the shell tool with a harmless `echo`;
- `MOCK:WRITE <absolute path>` makes it call the write tool.

By default the edit tools are allowed without asking. To exercise the permission UI, create the session with a
permission ruleset, for example `POST /api/session` with
`{"location":{"directory":"..."},"permissions":[{"action":"edit","resource":"*","effect":"ask"}]}` against the private
service, then send `MOCK:WRITE`.

## Checking that the real service was not touched

Before launching, record the real service's process IDs and listening port, the size and modification time of its
state and config files, and the `HKCU\Software\Classes\opencode\shell\open\command` value. Compare after stopping. The
results of that comparison for the baseline run are in [`baseline.md`](baseline.md).
