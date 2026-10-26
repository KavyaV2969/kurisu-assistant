# Implementation plan: minibar output and Agent settings (for an implementing agent)

Audience: the coding agent implementing this (ChatGPT/Codex). Work on branch `kurisu-consolidation` (commit `329ed4b44f`
or later), in the worktree that already has dependencies installed. Read this file, the root `AGENTS.md`,
`packages/gui-extensions/AGENTS.md` and `docs/companion/SPEC.md` §2–§3 before writing code.

## Goals

1. **Minibar output.** The collapsed command bar (the "minibar", `companion/launcher.tsx`) should show what just
   happened, not only an input line: Kurisu's latest reply or narration, a task status, and send errors. Then prove it
   with tests and a scripted desktop check.
2. **Agent settings.** Add an **Agent settings** entry to the second-layer menu (the minibar's Menu button and the
   taskbar character's right-click menu) and to the expanded companion header. It opens one screen to configure
   the execution agent for the next Agent task: which project or folder it works in, new task versus continuing the
   current one, which agent and which model it uses (with variant), its permission preset, and a link to the rest of
   OpenCode's settings. It must be reachable from the companion ("V2") without opening the main OpenCode window.

Non-goals: voice, a new backend, editing OpenCode's provider credentials inside KURISU, and changing a task that is
already running. Per the architecture, a model or workspace change starts a **new** run; it never mutates a running one.

## Ground rules (from the repository; enforced by review and lint)

- Run the desktop only with `bun run kurisu:dev` and an isolated profile (`KURISU_DEV_ROOT`). Never use `dev:live`,
  plain `bun run dev`, or `opencode service ...`. Pass any API key by environment only; never write keys to files.
- No module-level state; no `createEffect`, `createRenderEffect` or `createComputed` (use `createKeyed`, `createLatest`,
  memos). No `try/catch` where avoidable, no `any`, no aliased or star imports, no unchecked type assertions, no
  conditional empty-object spreads (`...(x ? {y} : {})`); build the object, then return `x ? { ...base, y } : base`.
  Leave a blank line before statements after a block, as the anti-slop lint requires.
- Validate unknown data once at the boundary with Effect `Schema`. Main owns durable state (`Store.main`); windows read
  it through the `Kurisu` Ipc. The companion windows have no server or session of their own.
- Copy goes in `packages/gui-extensions/src/kurisu/i18n/en.ts`. Theme tokens only (the KURISU theme in
  `kurisu/theme.ts` re-colours them); no raw colours except in `theme.ts`.
- Conventional commits (`feat(kurisu): …`). Before finishing, from `packages/gui-extensions`: `bun typecheck`,
  `bun test src/kurisu`; from the repo root: `bun run lint:changed origin/dev2` (0 problems) and `bun run check`. On
  Windows without symlinks, use the workaround in `docs/kurisu/dev-isolation.md` locally and do not commit it.
- Do not edit generated client files. Public OpenCode HTTP routes are used through `@opencode/client/promise` from
  main, as `kurisu/native.ts` and `kurisu/main.ts` (`listCharacterModels`) already do.

## Where things are today

| Concern | File | Notes |
|---|---|---|
| Minibar UI | `kurisu/companion/launcher.tsx` | Collapsed: portrait, mode switch, input, Expand, Menu, Hide; a `notice` line only on send failure; `chat.pending()` retry/discard. Expanded: the full `View`. |
| Minibar window | `kurisu/companion/summon.ts` | Size 780×76, stretches sideways 560–1400, height fixed; expanded min 520×380. |
| Second-layer menu | `kurisu/companion/owner.ts` `menu(window)` | Native `Menu` with Full view, DND, Settings, Hide, Quit; opened from the minibar's Menu button and right-click on the taskbar character. |
| Companion Ipc | `kurisu/companion/contract.ts` (`KurisuCompanion`), wired in `kurisu/main.ts` | Add new methods and events here. |
| New-task configuration | `kurisu/submit.ts` (`configuration` memo), `kurisu/agent.ts` (`resolveConfiguration`) | Built from the routed session's directory (or the server's default location) and that location's OpenCode config (`model`, `default_agent`, permissions). |
| Shared to companion | `launcher.report(window, configuration)` / `CompanionView.configuration` | The last focused app window reports its resolved configuration; the companion only displays it. |
| Execution contract | `kurisu/contract.ts` `RunConfiguration` (`target`, `workspace`, `agent`, `model`, `permissions`), `NewRunRequest` / `ContinueRunRequest` | Already carries everything the settings need. Do not change C's submission semantics. |
| Character settings page | `kurisu/settings.tsx` | Shows the working model read-only; link to the new Agent settings from here too. |

---

## Part 1: minibar output

### 1.1 Behaviour

Add one **output line** to the collapsed bar, between the notice area and the input row, so the bar grows to a fixed
second line (height 76 → about 112; update `launcherSizes.collapsed` and the `setMaximumSize` height in `summon.ts`).
Show exactly one item, in this priority:

1. A send error or refusal (`notice`), or the unresolved-send retry/discard (already present).
2. A waiting permission or question: "Waiting for you: <title>", with an **Open** button that calls
   `client.openSession` for that request's session. Never answer it here (SPEC §1.4).
3. Agent mode with a shown task: the task status word, plus Kurisu's narration text when the narration state is `ready`
   for that exact run/submission, else the last activity line.
4. Conversation mode: Kurisu's latest settled reply, first segment, truncated to one line with an ellipsis and the full
   text in `title`; or "Kurisu is thinking…" while a request is in flight.
5. Otherwise nothing (no empty line).

The portrait in the bar already follows `expressionOf(view()?.revealed.state)`. Make it prefer the expression of the
segment being shown in the output line, so the face matches the text.

Keep it cheap: derive everything with memos from data the launcher already has (`props.chat`, `submitter.shown()`,
`view().narration`); add no polling and no new Ipc calls.

### 1.2 Code shape

- Put the selection logic in a pure function, for example `minibarLine(input)` in a new
  `kurisu/companion/minibar.ts`, returning a tagged union (`error | waiting | task | reply | thinking | none`) with
  plain strings and ids. Render it in `launcher.tsx`. Pure logic is what the repo unit-tests.
- Reuse existing i18n keys for statuses (`run.status.*`, `narration.reason.*`); add only new phrases.

### 1.3 Tests

- `kurisu/companion/minibar.test.ts`: one table covering each priority and the tie-breaks (an error beats a waiting
  request; a waiting request beats narration; narration for another submission is ignored; long text is truncated, not
  dropped; empty input gives `none`). Each case must be able to fail; mutate one branch to confirm.
- Scripted desktop check (record in `docs/kurisu/acceptance.md`): in the isolated profile, send one Conversation message
  from the minibar and confirm the reply appears in the output line without expanding; switch to Agent, run a read-only
  task, and confirm the status and then the narration appear. Use CDP on port 9333 with Playwright
  `connectOverCDP`. Two lessons from earlier runs: create any driver script **before** launching (the dev server watches
  `packages/app`), and prefer in-page `element.click()` for clicks in companion windows, because driving input across
  windows sometimes minimised the main window.

---

## Part 2: Agent settings

### 2.1 What the user can set

| Setting | Source of choices | Stored as |
|---|---|---|
| Project / folder | OpenCode's project list (`client.project.*`) plus "Choose folder…" (Electron `dialog.showOpenDialog` in main, directories only) | absolute path |
| Task target | "Continue current task" or "Start a new task" | `continue` or `new` |
| Agent | `client.agent.*` list for that location (`AgentInfo`: id, name) | agent id |
| Model and variant | `client.model.list` for that location (enabled models; the reply already decodes in `main.ts`) | `{ providerID, id, variant? }` |
| Permission preset | "Ask before edits and shell" (default) / "Use the project's OpenCode rules" | preset id, mapped to `Permission.Ruleset` |
| Everything else | Button "Open OpenCode settings" | none; it calls the existing `focusMain("settings")` path |

Each field also offers **"Project default"**, which keeps today's behaviour (location config). Defaults stay the
default; the override applies only when the user picks something.

### 2.2 State and contract (main owns it)

- New `Store.main` in `kurisu/index.ts`: `agentPreferences`, versioned like the other stores (raw envelope decoded in
  one module, so an unreadable record is preserved, as in `character/memory.ts`). Fields: `workspace?`, `target`,
  `agent?`, `model?`, `permissions` preset, `revision`.
- `Kurisu` Ipc (in `contract.ts` and `main.ts`): `getAgentPreferences`, `setAgentPreferences` (whole-record compare-and-set
  on `revision`, like the character config), `listAgentChoices({ workspace? })` returning projects, agents and models
  (identity and display names only; never headers or settings, as `listCharacterModels` already does),
  `chooseWorkspaceFolder()` (opens the native folder picker over the calling window and returns a path or nothing),
  and an `agentPreferencesChanged` event carrying identity only.
- Validate a chosen workspace path once in main (absolute, exists, is a directory). Validate a model and agent against
  the lists for that workspace; return a typed rejection otherwise.
- Add the contract keys to `contract.test.ts`'s method list, as earlier milestones did.

### 2.3 Applying it to submissions

- In `submit.ts`, merge the preferences into the inputs of `resolveConfiguration` (`agent.ts`): workspace override
  replaces `location()`; model and agent overrides replace the config-derived values; the permission preset maps to a
  ruleset. Keep `resolveConfiguration` pure and give it an explicit `override` input; unit-test the merge in the
  existing `agent.test.ts` table (each override alone, all together, an invalid override reported as `missing`/`invalid`
  rather than silently ignored).
- The task target preference sets the submitter's initial target (`setTarget`) for the next send; the per-send toggle in
  the view still wins for that one send.
- The resolved configuration already reaches the companion through `launcher.report`, so the minibar's header line
  ("OpenCode · project") and the expanded view update without extra wiring. Confirm that.
- Never change a running task. When the user changes model or workspace while a task is shown, the next send in
  "continue" mode must say clearly that it starts a new task (or switch to "new"), matching `RunConfiguration` rules in
  `docs/kurisu/execution-contract.md`.

### 2.4 Where the screen lives

- A new `Surface` contribution `agent-settings`, opened by main as a small, movable, resizable window (like the
  launcher; reuse `kurisu-drag` for its header) and focused. The companion menu gets **Agent settings…** (in
  `owner.ts` `menu`), the minibar gets a gear button next to Menu, and the expanded companion header gets the same.
  The KURISU settings page (`settings.tsx`) "Execution agent" section gets an "Edit" button that opens the same surface.
- The screen itself is one Solid component (for example `kurisu/agent-settings.tsx`) using the same row markup as
  `settings.tsx` (`Row`) and per-option `selected` on `<select>` (a select's `value` set before options render falls
  back to the first option; this bit us before). Show what each field resolves to now ("Project default: GPT-6 Luna").
- Copy is short and honest: "Applies to new tasks. A running task keeps its configuration."

### 2.5 Tests

- Unit: the preferences store decode/migration/preserve-unreadable; the merge in `resolveConfiguration`; model and
  agent validation; the permission preset mapping.
- Main boundary (follow `character/character.test.ts`'s `setup(...)` harness with a `Bun.serve` fixture): set and get
  preferences, stale revision rejected, choices listed without provider settings or headers (canary string), invalid
  workspace rejected.
- Scripted desktop check: open Agent settings from the minibar Menu; pick a different folder and model; send a
  read-only Agent task from the minibar; confirm in the task card that the run used that workspace and model; confirm a
  running task was not changed.

---

## Order of work and commits

1. `feat(kurisu): show the latest reply, task status and waiting requests in the command bar` (Part 1 with tests).
2. `feat(kurisu): store agent preferences and list agent choices in main` (2.2 with tests).
3. `feat(kurisu): apply agent preferences to new tasks` (2.3 with tests).
4. `feat(kurisu): add an Agent settings window reachable from the companion` (2.4).
5. `docs(kurisu): record minibar output and agent settings acceptance` (results, screenshots, what was not verified).

Each step ends with `bun typecheck`, `bun test src/kurisu`, `bun run lint:changed origin/dev2` clean. Finish with
`bun run check` from the root. Report anything you could not verify instead of claiming it.
