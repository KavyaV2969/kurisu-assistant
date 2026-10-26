# Desktop shell and packaging notes (A8, A11)

Investigation only, at the v2.0.32 baseline. Nothing below is implemented. Each item names where the change would go
and whether it needs an upstream patch (recorded in [`upstream-patches.md`](upstream-patches.md) when made).

## Identity today (A11)

| Concern | Where | Current value |
|---|---|---|
| App name / id (runtime) | `packages/desktop/src/main/constants.ts` (`APP_NAME`, `APP_ID`, keyed by `OPENCODE_CHANNEL`) | `OpenCode Dev` / `ai.opencode.desktop.dev` when unpackaged; `ai.opencode.desktop[.beta]` packaged |
| userData directory | `packages/desktop/src/main/lifecycle/configure.ts` (`app.setPath("userData", …APP_ID)`) | `%APPDATA%\ai.opencode.desktop*` |
| Installer / product name, appId | `packages/desktop/electron-builder.config.ts` (`getConfig`, `APP_IDS`) | `OpenCode`, `OpenCode Beta`, `OpenCode Dev`; NSIS one-click, per-user |
| Protocol | builder `protocols.schemes: ["opencode"]`; runtime `app.setAsDefaultProtocolClient("opencode")` in `src/main/lifecycle/environment.ts` | `opencode://` (dev launcher disables it with `OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION=1`) |
| Updates | builder `publish` (beta/prod → `opencode.ai/update/...`); `packages/gui-extensions/src/updater/` (electron-updater, packaged only) | Upstream update feed |
| Error reporting | `packages/desktop/src/renderer/startup/sentry.ts` | Only when `VITE_SENTRY_DSN` is set at build time |
| Bundled CLI | `packages/desktop/scripts/prebuild.ts` | `prod` requires `OPENCODE_CLI_DIST`; `beta` downloads the upstream beta CLI when it is missing |

Implications for a KURISU build that installs beside OpenCode without colliding:

1. A KURISU channel (or a build-time identity override) is needed in both `constants.ts` and `electron-builder.config.ts`:
   distinct `appId`, `productName`, `artifactName`, userData directory and protocol scheme (for example `kurisu://`).
   This is an upstream patch; keep it to one table of identities rather than scattered `if` checks.
2. Disable the upstream feed: no `publish` block for the KURISU channel, and the updater must not run. The updater is a
   built-in extension, so either leave it out of KURISU's composition (patch to `src/main.ts` / `src/renderer.ts`) or
   have it treat a channel without a feed as "no updates". Decide with the team.
3. Never set `VITE_SENTRY_DSN` for KURISU builds until a KURISU destination exists.
4. Package the pinned CLI with `OPENCODE_CLI_DIST` (the `prod` path); the `beta` path would download an unrelated
   upstream CLI.
5. Symlinks: the baseline notes 43 tracked symlinks; Windows packaging must run with symlinks enabled or the documented
   `custom-elements.d.ts` workaround.

## Compact presentation and invocation (A8)

What the extension SDK already allows, without host changes:

- Main entries get `ctx.windows` (`get`, `list`, `focused`, `on("open" | "close")`) returning real `BrowserWindow`
  objects (`packages/gui-extensions/src/sdk/main.ts`), and existing main entries import `electron` directly
  (`src/updater/platform.ts`). So a **tray icon** (`Tray`), a **global shortcut** (`globalShortcut`, provisionally
  `Ctrl+Shift+Space`) and **show/hide/resize of the existing window** can live in `src/kurisu/main.ts`, torn down with
  `ctx.scope.addFinalizer`. That file is a coordinated file (task list §3), so agree on it first.
- The in-app keybinding is `Command.bind`; it is not a Windows-wide shortcut. Keep both and label them differently.

What needs a host change or an agreed exception:

- **Close/Esc hides instead of quitting.** Window close handling belongs to `packages/desktop/src/main/windows/`.
  Needs a generic, documented host option (for example "hide on close" requested by an extension), never a KURISU id
  check in host code.
- **A collapsed command-bar layout.** No SDK surface renders outside a session panel, dock, titlebar item, dialog or
  `window.bottom`. A compact route or window mode is a host patch; the architecture (§3.2, §18.1) allows a small
  reviewed one.
- **`kurisu` launcher and argument forwarding.** `requestSingleInstanceLock` (`src/main/lifecycle/configure.ts`) and
  the `second-instance` handler (`src/main/lifecycle/index.ts`) already exist and forward deep links. A launcher needs
  either a KURISU protocol URL routed to the extension (generic `LinkHandler`-style hook in main) or a host patch to
  pass argv through.
- **Off-screen recovery and DPI-aware bounds** are host window-state code (`src/main/windows/index.ts`,
  `windowStateFile`); check what it already does before adding anything.

## Suggested order

1. Agree the identity table and updater decision; produce an early isolated packaged build (task list §7 step 4).
2. Tray and global shortcut in `src/kurisu/main.ts` (no host patch), behind a setting.
3. Generic "hide on close" host option, with its test in `packages/desktop`.
4. Compact route/window mode as one reviewed shell patch.
