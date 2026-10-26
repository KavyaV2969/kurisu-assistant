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

Only processes the launcher spawned are stopped, by PID and with their own process tree. The desktop starts its
service detached, so it is in none of those trees; when the app exits or you press Ctrl+C, the launcher also stops the
one service registered in the profile's private file (`desktop-test-root\desktop\opencode\service-local.json`), the way
`opencode service stop` would. The real registration is never read.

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

## Controlled real-model UI task (Developer C)

Do this only after the deterministic interface/recovery checks pass and the user approves the provider/model,
credential use and a spend cap. The launcher is environment/path isolation, **not** a sandbox or a spending limiter.
Do not copy the everyday profile's credentials or use its server. Use a fresh marked `KURISU_DEV_ROOT`, configure the
approved provider in that profile, and launch `bun run kurisu:dev` without `--mock`. Keep the model, workspace and
Agent mode visible before sending. Configure `edit` and `shell` permission rules as `ask` in the isolated profile;
do not choose Allow always. Do not overwrite a profile that already contains mock configuration.

1. Use the profile's empty `workspace`, never the repository or the onboarding default Documents project. Submit
   from the companion, not a harness or HTTP call:

   > Ask me, using the question tool, whether the disposable file should contain `alpha` or `beta`. After my answer,
   > create only `smoke.txt` in the displayed workspace with that word and a newline. Read it back, then report the
   > file path and the content you observed. Do not run shell commands, access the network, delegate, install anything,
   > edit another file or retry a denied action. If anything is unavailable or denied, stop and say so.

2. While the request waits, hide and summon the companion. Check the full question text, exact owning session and
   Open in OpenCode destination; answer only through the native UI. Allow the one intended file write there.
3. Check the same task in the full window: bounded tool summary before output, distinct output/error, factual ending
   and submission-bound report version. A zero exit or the model's claim is not objective verification. Inspect
   `smoke.txt` separately and compare it with the chosen word.
4. Reload the view: keep the same run/submission/source references and report content/version; send nothing and
   replay no narration. If B is unavailable, record Agent-path coverage only, not complete character integration.
5. Stop if the model selects the wrong target, makes an unexpected request or exceeds the approved time/spend limit.
   Capture sanitised commit/model/run/submission/native-session identities, terminal/report revisions, screenshots
   and the manual file check. Never capture credentials or unrelated transcripts.

Exercise denial and question cancellation separately with the mock provider first: reject/cancel through the native
UI, require `interrupted(user)`, and check after an isolated service restart that neither session resumed. Genuine
shutdown recovery must still retain claims. Never force a service restart to clear an unrelated active task.

## Checking that the real service was not touched

Before launching, record the real service's process IDs and listening port, the size and modification time of its
state and config files, and the `HKCU\Software\Classes\opencode\shell\open\command` value. Compare after stopping. The
results of that comparison for the baseline run are in [`baseline.md`](baseline.md).
