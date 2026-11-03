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
| `packages/gui-extensions/src/sdk/registries.ts` | `Surface` registry (proposal, companion Phase 2a) | Surface windows | `extension-host.spec.ts` "a surface window shows only the surface it was opened for" |
| `packages/gui-extensions/src/sdk/main.ts` | `ctx.surfaces` (`Surfaces`, `SurfaceOptions`, `SurfaceWindow`) | Surface windows | `bun typecheck` (gui-extensions, desktop) |
| `packages/gui-extensions/README.md` | Guide tables list `Surface` and `ctx.surfaces` | Surface windows | `bun run lint` (sdk-docs) |
| `packages/gui-extensions/src/kurisu/execution/execution.test.ts` | C's fake `MainContext` gains `surfaces: { open: unused }` for the new required member | Surface windows | the test itself |
| `packages/desktop/src/main/windows/surfaces.ts` (new) | Creates surface windows: frameless, optional transparency, same preload and security policies as app windows, not persisted or restored; always-on-top applied explicitly (the constructor option alone left the window non-topmost on Windows; the host's `show()` reapplies it) | Surface windows | manual check in `kurisu:dev` (needs Electron) |
| `packages/desktop/src/main/windows/appearance.ts` | Theme background colour is not forced on surface windows; the file's existing lint findings fixed without behaviour change (platform chrome helper, `Predicate.isString`) | Surface windows | manual check |
| `packages/desktop/src/main/extension/host.ts` | Implements `ctx.surfaces` (windows owned by the extension instance); broadcasts and per-window wiring include surface windows; surfaces close when the last app window closes, so they never keep the app running; `windows.focused()` returns the last focused app window while a surface window has focus, and `windows.on("close")` reports app windows only (fix found in Phase 4b-2) | Surface windows | `bun typecheck` (desktop) |
| `packages/desktop/src/main/extension/index.ts` | Passes the app windows' preload path and external-URL policy to the host for surface windows | Surface windows | `bun typecheck` (desktop) |
| `packages/desktop/src/shared/window-bootstrap.ts` | Optional `surface: { extension, id }` in the window bootstrap | Surface windows | `window-bootstrap.test.ts` |
| `packages/desktop/src/renderer/index.tsx`, `surface-app.tsx` (new), `styles.css` | Surface windows render only `ExtensionSurface` on a transparent page and skip the app menu and deep links | Surface windows | manual check |
| `packages/app/src/runtime/extension/surface.tsx` (new), `packages/app/src/desktop.ts` | `ExtensionSurface` renders one surface with its extension context and error isolation | Surface windows | `extension-host.spec.ts` |
| `packages/app/component-tests/extension-host.fixture.tsx` | Fixture can render as a surface window | Surface windows | `extension-host.spec.ts` |
| `packages/desktop/package.json`, `bun.lock` | `koffi` 3.3.3 (MIT, exact) for the companion's fullscreen detection; loaded lazily by `kurisu/companion/native.ts`, which falls back to a no-op | Companion (Phase 2b) | manual check; packaged build not yet verified (electron-builder must ship the `@koromix/koffi-<platform>` binary) |
| `packages/gui-extensions/src/kurisu/execution/execution.test.ts` | C's fake `MainContext`: `companion` store switched off, an inert provider for `kurisu.companion`, and a token type guard instead of the cast (the host's generic spec now spans two Ipcs) | Companion (Phase 2b) | the test itself |
| `packages/gui-extensions/src/sdk/host-apis.ts` | `Sessions.open(server, session)`: open a session in a shell tab and show it (proposal, companion Phase 4b-2 "technical details"; also needed by the full window, SPEC 3.4) | Sessions | `extension-host.spec.ts` (host writes wait for the interface, now including `Sessions.open`) |
| `packages/app/src/runtime/extension/host-apis.tsx` | Implements `Sessions.open` as the app's own session picking does (`tabs.addSessionTab` + `tabs.select`), queued until the interface mounts; throws for an unlisted server | Sessions | `extension-host.spec.ts` |
| `packages/app/component-tests/extension-host.fixture.tsx`, `extension-host.spec.ts` | Stand-in interface and fake host APIs gain `open`; the host-writes story calls `ctx.sessions.open` before mount and expects it applied in order | Sessions | the story itself |

## Denial recovery (Developer C)

Integrated from local branch `decline-interrupt-reason`, patch `cb35924026`, into `developer-a1-v1` on 20 October 2026.
This is a Core fix, not an extension-side reinterpretation of shutdown. No public Protocol/Server API changed.

| Files | Purpose | Regression test |
|---|---|---|
| `packages/core/src/session/error.ts`, `runner/step.ts`, `runner/index.ts` | Surface tool declines and question dismissal as typed `StepDeclinedError`; leave Location closure and feedback unchanged | `session-runner.test.ts` decline, cancelled-question and permission-feedback scenarios |
| `packages/core/src/session/execution.ts` | Convert the typed decline to an interrupt-only exit, settle as user interruption and release the claim; preserve shutdown recovery | `session-execution.test.ts`: declined claim release/listSuspended and existing scope teardown cases |
| `packages/core/test/session-execution.test.ts`, `session-runner.test.ts`, `session-runner-recorded.test.ts` | Add the claim regression and adapt direct runner callers to the typed decline | the suites themselves |

Drop this patch when an equivalent upstream fix is integrated. Historical baseline recovery evidence is unchanged.

## Kurisu Windows application (October 2026)

A standalone Windows x64 build of the fork (`bun run kurisu:build`, `script/kurisu/build.ts`,
`packages/desktop/electron-builder.kurisu.ts`, `packages/desktop/icons/kurisu/`). No public Protocol/Server API changed.

| Files | Purpose | Regression test |
|---|---|---|
| `packages/desktop/src/main/constants.ts` | A packaged build is named "Kurisu" with app id `ai.kurisu.desktop`, instead of the upstream channel names and ids | manual build check |
| `packages/desktop/src/main/lifecycle/configure.ts`, `environment.ts`, `index.ts`, `src/main/index.ts` | A packaged Windows build keeps its service, database and provider configuration under its own profile (`%APPDATA%/ai.kurisu.desktop`); the local build does not use upstream's update channel | manual build check |
| `packages/desktop/src/main/windows/early.ts`, `index.ts`, `window-state.ts` | The app starts with the companion: the first renderer boots hidden for background integrations and the OpenCode window opens only when asked; stored window state is decoded with a schema | `window-state.test.ts` |
| `packages/desktop/src/main/windows/appearance.ts`, `defaults.ts`, `early.ts`, `index.ts`, `surfaces.ts` | A packaged window keeps the app's name as its title instead of the renderer page's "OpenCode" | manual build check |
| `packages/desktop/README.md`, root `package.json` | Build instructions and the `kurisu:build` script | none |

Drop or rebase these when packaging moves to the fork's release workflow.

## Branches

`main` is this fork's integration branch. `upstream/dev` is upstream's branch and is fetched only to merge from; the
`v2.0.32` tag is the baseline. Cut KURISU branches from `origin/main`. To take upstream changes, branch from
`origin/main`, merge the chosen upstream ref there, resolve conflicts, run the checks in `baseline.md`, and merge the
branch back. Never branch from, rebase onto or open pull requests against `upstream/*`.
