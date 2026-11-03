# Companion progress

Spec: [`SPEC.md`](SPEC.md). Prompts: [`PHASE_PROMPTS.md`](PHASE_PROMPTS.md) (one per milestone). Branch:
`developer-a1-v1` (push only when asked). Repo rules: the "Repo rules" block in `PHASE_PROMPTS.md`.

## Checklist (milestones, SPEC.md §9; re-planned 2026-10-20 after an external review)

- [~] M0. Reconcile contracts and scope (plan and progress recorded; re-check B/C branches each milestone)
- [x] M1. Summonable shell (built and verified live: earlier phases 4b-1, 4b-2)
- [x] M2. Usable Agent interface (verified live 2026-10-20)
- [~] M3. Character integration (`dev2` is in main, with Chat, narration and character model settings; the expression
  policy is still a stand-in, `expressionOf`, and the milestone's exit evidence is not recorded)
- [x] M4. Daily-use controls and lifecycle (verified live 2026-10-20; on main's code in `developer-a1-m4`, PR not opened)
- [~] M5. Packaged Windows prototype (build checked 2026-11-03, see "M5 packaged build check"; open: the persona decision,
  an installer, running beside installed OpenCode, what the UI says about Quit)
- [ ] M6. Voice
- Optional extras: [x] taskbar character and peek (phase 2), [x] system awareness (phase 3), [ ] quick bubble,
  [ ] desktop-pet behaviours, [ ] real art (sprite renderer)
- Foundation (done): [x] state machine and placeholder renderer (phase 1), [x] surface-window host patch (2a),
  [x] `Sessions.open` (4b-2)

### To do, in priority order (requested 2026-11-03)

1. **High priority: read what's on the screen.** Ask her about the screen and get a response. Not
   designed; nothing captures the screen today and her input takes no images.
2. **Then, order not set yet:**
   - Images and selected text from elsewhere as input to her.
   - Options on clicking the taskbar character (ask about the screen, full-screen UI mode, more to be named). Not designed.
   - Full-screen UI mode. Not designed.
   - Voice, speaking and listening (M6): the Voice button falls back to visual novel mode and the voice profile is empty.
   - Acting outside coding tasks: she has no mouse or keyboard control over other apps; anything on the PC goes through
     Agent tasks and their permission prompts. Not designed.
   - Prove the character on a real model: run the held-out test set, and see live narration on a real model (the test
     tasks so far produced no mid-run commentary).

### Developer C follow-up (20 October 2026)

Question text now prefers the native full description, and activity shows bounded command/path summaries separately
from output. C integrated the typed denial-recovery patch and fixed exact terminal reason/source preservation through
snapshot reloads. Source identities include server/session/message for tools, preventing repeated call ids from ending
another message's tool. Native denial/question cancellation and isolated restart were checked. The approved GPT-6 Luna
Agent-path run also passed: companion submission, native question/Allow once controls, exact `alpha\n` file contents,
and unchanged report version 1 after reload. Native recorded cost: $0.00195289. The key was supplied through process
environment, outside repository files, and the isolated launcher was stopped. B runtime acceptance remains pending.
Details and A/B revision handoff rules: [execution contract](../kurisu/execution-contract.md#interface-integration-follow-up-developer-c-20-october-2026),
[acceptance](../kurisu/acceptance.md#developer-c-interface-closeout-20-october-2026).

Continuation checks: 479 GUI-extension tests and 350 focused Core tests pass; affected package typechecks, root check
(35 tasks), changed-file lint and diff whitespace check pass. The unrelated Office worker timing case failed once,
then its file passed ten repetitions and the full package suite passed. No commit or push was made.

Reviewed local `origin/dev2` at `180bbcf739`: its character contracts/configuration revisions and `main.ts` wiring need
an intentional M3 merge that retains the companion and execution owner. C's optional summary field is additive; B's
configuration revision does not supply execution/run/submission/report identity. No B files were merged here.

Earlier sections below keep their original phase names (Phase 1 ... Phase 4b) for history.

## UI polish plan (approved 2026-10-20)

From screenshots of every surface after M4. Presentation only: no behaviour or contract changes; every change keeps
labels, keyboard access and reduced motion.

1. **Companion windows can be moved.** Frameless windows have no title bar: give the collapsed bar and the expanded
   header a drag region (controls stay clickable), and remember the position per size until the display changes.
2. **Expanded companion.**
   - Portrait: replace the flat grey "K" square with a proper placeholder card (soft gradient from the state tint, the
     state face from the placeholder renderer, name and a state chip such as "Needs your permission"), driven by the
     revealed state; real art drops into the same slot later.
   - Header: compact icon buttons with tooltips (technical details, collapse, close) instead of text buttons; the
     context line as a quiet breadcrumb ("OpenCode · project").
   - Body: hide the empty "No messages yet." log in Agent mode so the task card and activity use the space; tighter
     spacing in the task card; status as a coloured chip; activity lines with aligned icons.
   - Input: mode and task target on one row, the configuration line small and muted under the field, a send button
     inside the field.
3. **Collapsed bar.** Icon buttons (expand, close) with tooltips; a state chip beside the portrait when something
   needs the user (waiting requests count, working, connection lost); larger input text and an Enter hint; a subtle
   entrance animation (none with reduced motion).
4. **Taskbar character and peek.** Soft drop shadow and a small hover lift for the character; the peek card with the
   same chip styles and an arrow toward the character; badges as small rounded pills.
5. **Task picker.** Relative times ("5 min ago") with the date on hover, and the status as a chip; the active task
   marked.
6. **Consistency.** One set of status chip colours shared by the task card, picker, peek and bar; check light and dark
   themes in every companion window; check 100/125/150 % scaling.

Evidence: before/after screenshots of each surface recorded here.

## M4 result

- **Task picker** (`task-picker.tsx`, `tasks.ts`, +3 tests): above the task card in the panel and the companion.
  "Newest task (follows new tasks)" is the default; the 12 most recent tasks are named by time, project folder and
  status (C's run summaries carry no instruction text), kept current by snapshots. Picking a task stops following;
  the companion's summon rule respects it (`WindowState.following/pick/followNewest`).
- **Companion settings** (Settings → KURISU → Companion, `companion/settings-section.tsx`): desktop companion on/off,
  do not disturb, quiet hours (from/until), summon shortcut recorder (`companion/shortcut.ts`, +6 tests; needs Ctrl,
  Alt or Win plus a key; Esc cancels), character timing (bored, asleep, long task, CPU %, low battery %, validated, reset
  to defaults), reduce motion (system/reduce/full). Main applies each change at once (`setQuiet`, `setThresholds` →
  `machine.configure`, `setShortcut` re-registers and keeps the old one if the new one is taken, `setMotion`).
- **Lifecycle:** after `powerMonitor` resume or unlock the taskbar window re-places itself, re-checks fullscreen and
  samples CPU afresh; a visible companion window re-centres when a display is removed or changes.
- **Verified live:** the picker listed 12 tasks plus "Newest" and showed the picked one; settings changed the shortcut
  to Ctrl+Alt+J (registered) and back, saved "bored after 1 min" then reset, quiet hours 22–07 hid the taskbar
  character at 3 am and turning them off restored it; keyboard: summoning focuses the input, Tab reaches every
  control in order (collapsed: mode, input, Expand, Hide; expanded: header actions, task picker, report, mode, target,
  message), no unlabelled controls. Sleep/unlock and display removal are not reproducible here (manual checks).
- **Deferred:** character chat history and B's memory controls (M3); voice settings (M6).
- **Request to C:** a short instruction excerpt in `RunSummary`, so tasks can be named by what they were about.
- Checks: gui-extensions 481 tests, typecheck 35/35, lint:changed and full lint clean.

## M5 packaged build check (2026-11-03, `kurisu:build` at 897bfbee90, mock model)

- **Build:** 1 min 40 s; `win-unpacked` is 796 MB. It makes an unpacked folder only (`--dir`), no installer.
- **No terminal:** launched through Explorer on a clean profile: no console, main process responding, service started,
  own database created. The portrait loads from the packaged `resources/characters`. `koffi.node` is unpacked; fullscreen
  hiding on the packaged build itself was not exercised.
- **Isolation:** service, database and provider settings stay in `%APPDATA%\ai.kurisu.desktop`; the real
  `~/.local/share/opencode/opencode.db` was unchanged. No protocol is registered and the updater is off (`dev` channel).
  Not tested: running at the same time as an installed OpenCode.
- **Quit (SPEC §2.1 verified):** with a model stream in flight, quitting closes every Kurisu process and the service keeps
  going; the stream finished with the client connected. The next start adopted the same service process and showed the
  task ended with its report ready. Quit went through `Browser.close`, not the tray or character menu item (`app.quit()`).
- **Quit fix (not committed):** the character's and tray's Quit now stop the service when nothing is working, and ask when
  something is: keep it running, stop it, or cancel. If the service cannot say, it is left running. Busy comes from the
  service's `/api/session/active`, so sessions outside KURISU count. Verified on the packaged build with the real menu:
  idle Quit leaves no process; Cancel keeps everything; Keep closes the app while the stream finishes; a second Quit
  does not stack a dialog; a session started in OpenCode's own composer, with the character idle, still gets the question.
- **Found while testing Stop:** stopping the service alone does not end work. On its next start the service adds "The server
  restarted while you were working. Continue..." and the turn resumes, tools included. Stop now interrupts the active
  sessions (`resume=false`) and waits for them to settle. Verified: after Stop and a reopen the task shows Interrupted, its
  record says `interrupted`, and the model gets no new request.
- **Found while testing idle Quit:** stopping the service while windows were open made them start a new one during
  shutdown, so a service could survive by chance. The process now stops last, in `will-quit`, after the windows close.
  Verified: three idle Quits in a row, and one after Stop, left no process.
- **Quits nobody is asked about:** Windows has no Quit in the OpenCode menu (that item is macOS only), but closing the last
  window with the companion hidden quits the app. Every way out now ends in one `will-quit` hook: with no choice made, the
  service stops only if it says it is idle. Verified: closing the last window while idle leaves no process; closing it
  mid-task leaves the service, and the task finishes.
- **Test note:** a service started by an app launched with a debug port inherits that listening port, so it stays
  unusable until the service exits. Only test setups see this.
- **Idle, about 60 s after start, windows hidden or collapsed:** app 7.3 % of one core (0.3 % of 24 threads), 717 MB
  working set, 376 MB private. Service 0.47 % of one core, 266 MB working set, 396 MB private. Measured with a debug port
  open; the two were sampled separately.
- **Test note:** redirecting `APPDATA` and `USERPROFILE` makes the packaged app fail with "Failed to get 'appData' path",
  so `kurisu:dev` remains the way to isolate. A normal launch does not hit it.
- **Naming:** every packaged window is now titled "Kurisu", in the taskbar and Alt+Tab. Labels such as "OpenCode · project"
  and "OpenCode menu" stay, since they describe the agent backend or are upstream's text.

## Rechecks (2026-11-03, on `developer-a1-m4` at 60d0ab5561)

- **Component tests:** all 122 passed across two runs. The full run failed 20 browser-pane and composer tests, each
  waiting 30 s for a story to render; all 50 tests in those two specs passed re-run with two workers. The branch changes
  nothing in `packages/app`, `ui`, `storybook` or `desktop`, so these are load timeouts.
- **Verified live with the mock:** a real Alt+press shows Embarrassed and "Being moved", then returns, without moving the
  window. Quiet hours covering the current hour hide the taskbar character while the main panel keeps its dot; turning
  them off brings it back.
- **Still not checked live:** resume or unlock wake and display removal, which need the real events, and a physical
  Alt+drag. A left-side taskbar needs a taskbar tool on Windows 11.

## M4 port onto main (2026-11-03, branch `developer-a1-m4`)

`origin/developer-a1-v1` was moved back to `39470e4`, so M4 existed only locally (`cab0ca4`). It was brought onto main
at `9ba60045b1` on its own branch; the original branch is untouched. Both sides kept in every conflict: main's narration
view, saved `position`, launcher Menu and Agent settings buttons, drag-aware hover and `second-instance`/`activate`
handling, with M4's settings, shortcut, motion, wake and display recovery.

- **Changed in the port:** `recover` now keeps the window inside its display instead of re-placing it, so it no longer
  loses where the user moved it.
- **Picker bug found and fixed:** main reports every saved run again when it starts. A run outside the recent twelve
  looked new, got the current time and pushed the real tasks out, so every label showed the same time. The window now
  keeps all saved tasks and shows the recent twelve (`withSaved`, 4 new tests). `listRuns` pages oldest first, so the
  page cap, which would have dropped the newest runs, is gone.
- **Verified live with the mock:** real times newest first, pinning a task, a send moving to that task, following the
  newest; the Companion section on main's KURISU settings tab, shortcut change and restore, motion setting; taskbar
  surface and launcher open. Not rechecked live after the port: quiet hours taking effect, resume or unlock wake, and
  display removal (unit tests only).
- **Not caused by the port:** `character/pack.test.ts` fails when the temp path is a Windows short name (`THRIAM~1`);
  `inside` compares a real path with an unresolved root. `worker-rpc.test.ts` failed once in a full run and passed 3 of
  3 alone. Sending logs a Solid "computations created outside a root" warning from main's `onSubmit` prop in `view.tsx`.
- **Dev note:** Windows may reserve the default debug port 9333 (`netsh interface ipv4 show excludedportrange
  protocol=tcp`); set `KURISU_CDP_PORT`, for example 9555.

## Taskbar expression fix (2026-11-03)

- **Stuck portrait:** the taskbar chose its expression inside a `Show` function child, which Solid runs untracked, so it
  kept its first image. `portrait` now takes an accessor, so passing a frozen value is a type error, and the launcher
  and taskbar share `expressionOf` (`states.ts`).
- **Questions:** new `needs_answer` state ("Has a question for you"), just below `needs_permission`, fed by
  `QUESTION_ASKED`/`QUESTION_RESOLVED`. The tray and titlebar waiting count includes both. `SPEC.md` §2 updated.
- **Label layout:** a long label stays on one line and runs away from the screen edge (`grow`) instead of wrapping and
  pushing the character up; a short one stays centred under the character.
- **Verified live with the mock:** question and permission both show Worried with the right label and a count of 1, and
  return to Idle and Neutral once handled. Not rechecked live: the startled face on Alt+drag (same accessor; CDP drags
  drift). No component test covers the reactive update: `bun test` has no Solid JSX setup, so the accessor type guards
  it instead.

## Emoji badges replaced by a status dot in every window (2026-11-03, on request)

The emoji badges on the character (🔌 ❓ 🥵 🥱 🪫) are gone. A dot now says what she is doing, on the taskbar, peek card,
command bar, panel and expanded window (`presenceOf`, `PresenceDot`): green available, red busy, orange after a long idle.
Overlays have no glance signal any more: they stay in the taskbar hover text and screen-reader label, and the task card
still reports connection lost and task state unknown.

## M4 plan (approved 2026-10-20)

M3 needs B's `dev2` (now has `submitCharacterChat`, conversation list/create/select, character config and pack
selection; it rewrites `kurisu/main.ts`), which is not merged; merging it is a team decision. M4 has no dependency.
Split into two sessions:

### M4-1. Task selection and companion settings
- **Task selection** in the expanded companion: a "Tasks" menu in the header listing recent runs (`listRuns`, newest
  first, with status), picking one shows it; the summon rule becomes "follow the newest task unless you picked one
  since the last summon". The panel gets the same picker in its task card header.
- **Companion settings** (new "Companion" section on the KURISU settings page, values in the companion store, applied
  live by main through new Ipc methods):
  - Summon shortcut: record a key combination, re-register it, show "in use by another app" when registration fails.
  - Desktop companion on/off; do not disturb; quiet hours (from/until hour, off by default).
  - Thresholds: bored after (min), asleep after (min), long task after (s), strained at CPU %, low battery at %;
    validated, with "reset to defaults". The machine reconfigures live (`configure`).
  - Reduce motion: system / always / never, used by every companion renderer.
- Separate actions: Stop audio (exists), Interrupt task (task card); Stop response belongs to Chat (M3).

### M4-2. Accessibility and lifecycle
- **Keyboard:** every companion control reachable and labelled; the collapsed bar's tab order; focus returns to the
  previous app on Esc; the taskbar character stays non-focusable by design, with the tray and shortcut as the keyboard
  route (documented).
- **Lifecycle:** on `powerMonitor` resume and unlock, re-place the taskbar window, re-check fullscreen, restart CPU
  sampling (no stale delta) and re-read idle time; a companion window left on a removed display is re-centred when
  shown; a renderer reload re-syncs the launcher state without resubmitting; reconnects never resubmit (C) and never
  replay speech (nothing to replay until M6).
- **Tests:** settings validation and live reconfigure, shortcut re-registration and conflict, task picker selection,
  lifecycle helpers; live checks recorded here.

Not in M4: character chat history and B's memory controls (with M3), voice settings (M6), packaging (M5).

## M2 result (uncommitted)

- **Test scenarios:** the dev mock model gained `MOCK:QUESTION` (asks one question) and `MOCK:CHILD` (a subagent runs
  `MOCK:BASH`, so the permission comes from a child session; subagents are not offered the question tool). The
  isolated dev profile's OpenCode config sets `"permission": { "bash": "ask" }` (backup `opencode.json.before-m2`), so
  `MOCK:BASH` waits for approval; without it OpenCode allows the echo.
- **Verified live:**
  - A permission raised while the companion was hidden: the summoned bar read "Needs your permission"; the expanded
    companion listed it with its command, its session and "Open in OpenCode", which focused OpenCode on that session
    with its own prompt (Deny / Allow always / Allow once, not relabelled).
  - A child-session permission: "Open in OpenCode" opened the exact child session (breadcrumb "parent / Run a shell
    command").
  - Allow once: the request left the list, activity said "(no longer waiting)", the tool ran, the turn ended. Deny: "✗
    The user declined this tool call", the child "Paused by OpenCode", the report said "Nothing has checked whether
    the goal was met".
  - A question: shown with "Open in OpenCode". Stop task from the companion: "Interrupted · The stop was observed" in
    under a second; the question became "(no longer waiting)".
  - Sending a new task while one is active: C refuses honestly ("Not sent: another task is still active").
  - Everything above ran with no character runtime (B), as required.
- **Fixes found live:**
  - The companion showed only the task it had selected at app start; tasks started in OpenCode (and their requests)
    never appeared. It now follows the newest task each time it is summoned (`RunTracker.follow`); picking an earlier
    task is M4's task selection.
  - A deliberately summoned companion read "hidden" during a fullscreen app. The machine now also publishes `revealed`
    (the same facts without ambient fullscreen/DND suppression), which the summoned companion uses; the taskbar keeps
    the suppressed state (+2 tests).
- **Request to C (resolved in the follow-up above):** questions lose their text. `execution/observer.ts` (around line 1308) builds the question as
  `field.title ?? field.description ?? field.key`; OpenCode's question tool puts the short header in `title`
  ("Branch") and the question in `description` ("Which branch should I use?"), so rows read "Question: Questions |
  Branch". Prefer `description`, or keep both.
- Lost-answer retry: covered by unit tests (`remote.test.ts`); not reproducible live without breaking the connection.
- Checks: gui-extensions 472 tests, typecheck 35/35, lint:changed and full lint clean.

## Task list mapping (Developer A tasks → milestones)

| Task | Where it stands |
|---|---|
| A1 Usable extension view | Done (panel, Home dialog, companion) |
| A2 Data-only character assets | Done for the current pack; manifest alignment with B's schema in M3 |
| A3 Explicit input routing | Done for Agent (one submitter, forwarding from the companion); Chat routing in M3 |
| A4 Dialogue and factual task information separate | Done (task card independent of narration); dialogue content in M3 |
| A5 Approvals and questions unavoidable but accurate | Done and verified live (M2), incl. child sessions; question text corrected in C's follow-up |
| A6 One dialogue renderer, three presentation modes | Silent/VN done; Full Voice in M6 |
| A7 Voice playback and microphone | M6 |
| A8 Compact desktop behaviour | Done: summonable companion, tray, shortcut, taskbar character (optional) |
| A9 Commands, settings and history | Commands done; settings and history in M4 |
| A10 Lifecycle, accessibility, untrusted content | Labels and reduce motion done; full pass and lifecycle in M4 |
| A11 Packaging and release integration | M5 |
| Native Claude execution, other environments | Separately assigned future work, not a prerequisite |

## Review fixes (2026-10-20, from an external review of the plan)

- `speaking` means audible speech only; agent output keeps the character `thinking` (machine + tests).
- `success` renamed `finished` (🏁 "Finished"): a turn ending is not a claim that its goal was met; the launcher shows a
  neutral expression for it.
- New overlays that stay while their fact lasts: `disconnected` (a running task's connection lost or reconnecting) and
  `unsure` (state unknown or suspended), per task, from C's snapshots; ended tasks never raise them (+3 tests).
- Each waiting request has "Open in OpenCode", opening that request's own server/session (child sessions included), with
  a message when unavailable; the companion's `openSession` now reports whether an OpenCode window received it.
- Tray: amber-dot icon and tooltip count while requests wait; tooltip says when Ctrl+Alt+K is taken by another app.
- Quit wording states only what is known (separate background service; not yet verified end to end).
- Cross-window tests: launcher forwarding, concurrent answers, no window, timeout, abort, shared configuration,
  session opening (7); remote submitter including a retry from another window after a lost answer (6).
- Not seen live: the 🏁 pose (a fullscreen app kept the companion hidden during the check); the app started and ran a
  task cleanly with all fixes. Checks: gui-extensions 470 tests, desktop 109, typecheck 35/35, full lint clean.
- Docs: SPEC.md rewritten around the summonable companion (three presentations, state as a projection of facts,
  native-only approvals, ownership, hide/DND/Quit policy, Windows limits, restored settings/accessibility/packaging
  scope, milestones M0–M6); PHASE_PROMPTS.md regenerated as milestone prompts with environment-input paths.

## Stack decision

- **Fixed stack:** OpenCode's Electron 44.4.5 desktop shell, SolidJS renderer, GUI-extension SDK, Bun 1.4.2, tsgo.
  No React or Tauri (task list).
- **Backend:** the KURISU main-side coordinator (`kurisu/main.ts`). C's execution owner streams `observation` and
  `executionChanged`; B's character generation (`generateCharacter`, `characterGenerationChanged`) is on `origin/dev2`.
- **Decided gaps (user, 2026-10-19):**
  1. Push-to-talk release, 2. fullscreen detection, 3. selected text: a prebuilt FFI library, **`koffi`** (no
     compiler; same per-platform-prebuilt pattern as `@lydell/node-pty`). Calls: `GetAsyncKeyState` (poll after the
     `globalShortcut` press until release), `SHQueryUserNotificationState` (poll every few seconds), `SendInput`
     (Ctrl+C) + Electron `clipboard` with restore. Check koffi's licence and installed size, pin an exact version, and
     keep all FFI in one main-only module with a no-op fallback when it fails to load.
  2. **Select text + hotkey:** included, **off by default** behind a setting; the previous clipboard is restored.
  3. **Companion window and mic:** build the generic host change **as a proposal on this branch** in Phase 2 (surface
     window) and Phase 6 (microphone permission), with tests and entries in `docs/kurisu/upstream-patches.md`, for team
     review.

## Folder layout

The repo's lint bans `../folder/file` imports inside `gui-extensions` (it reads them as reaching into another
extension), so the companion is **one flat folder**; files import siblings with `./` and the SDK with
`../../sdk/<module>` (as `execution/` does).

```
packages/gui-extensions/src/kurisu/companion/
  events.ts            CompanionEvent union, eventTypes, createEventBus          (Phase 1, done)
  states.ts            CharacterState, Overlay, shortStates, CharacterView       (Phase 1, done)
  config.ts            Thresholds schema + defaults, isLate                       (Phase 1, done)
  machine.ts           pure reduce/derive/nextChange + createStateMachine         (Phase 1, done)
  machine.test.ts      transitions, priority, auto-return, thresholds, bus        (Phase 1, done)
  renderer.ts          CharacterRenderer interface, Viseme/Mouth, openness        (Phase 1, done)
  renderer.test.ts                                                                (Phase 1, done)
  placeholder.tsx      PlaceholderRenderer (Solid, implements CharacterRenderer)  (Phase 1, done)
  placeholder.stories.tsx  dev harness: every event, reduce motion, mouth         (Phase 1, done)
  source-execution.ts  C observations/snapshots -> CompanionEvent                 (next)
  source-character.ts  B characterGenerationChanged -> CompanionEvent             (after dev2 lands)
  native.ts, idle.ts, stats.ts, fullscreen.ts, hotkeys.ts   main only             (Phase 2-3)
  taskbar.tsx, peek.tsx, bubble.tsx, launcher.tsx, companion.tsx, full.tsx        (Phase 2, 4, 4b, 5)
  capture.ts, playback.ts, lipsync.ts                                             (Phase 6)
```

Host (Phase 2 proposal): SDK surface-window API in `packages/gui-extensions/src/sdk`, rendering path in
`packages/app`, window creation in `packages/desktop`; `Sessions.open(server, session)`.

## Event interface

- **One owner:** a single `CharacterStateMachine` instance in the main coordinator. Windows never compute state.
- **Into the machine (main):**
  - from C (existing Ipc events, observed in main): `observation` kind `tool` (`called`/`progress` → `TOOL_START`,
    `succeeded`/`failed` → `TOOL_END`, `failed` also `ERROR`), kind `interaction` (`pending` →
    `PERMISSION_REQUESTED`, else `PERMISSION_RESOLVED`; `gone` is never approval), kind `execution` (`started` →
    `GEN_START`, `ended` → `GEN_END`, `ended`+`error` → `ERROR`).
  - from B (once `dev2` lands): `characterGenerationChanged` `generating` → `GEN_START`, `ready` → `FIRST_TOKEN` then
    `GEN_END` (generation is not streamed yet), `failed` → `ERROR`.
  - from windows (new Ipc input): `USER_INPUT`, `LISTENING_START/END` (mic or typing), `SPEAKING_START/END` (TTS
    playback), `NOTICED` (clears `attention`).
  - from main's system pollers: `IDLE_TICK` (`powerMonitor.getSystemIdleTime()`), `SYSTEM_STATS`,
    `FULLSCREEN_ON/OFF`, `DND_ON/OFF`.
- **Out to windows:** new Ipc snapshot `companionState` and event `companionChanged`:
  `{ state, overlays[], since, revision }`; windows render it through `CharacterRenderer`.
- **Contract changes** (`kurisu/contract.ts`, `kurisu/main.ts`, `kurisu/index.ts`) are coordinated with B and C;
  B's `dev2` also edits these files, so merge `dev2` (or rebase on it) before adding the companion Ipc.

## Phase 1 result

- `createStateMachine(thresholds, now)`: one owner; holds no timers. Callers pass time; `nextChange()` tells the owner
  when to call `tick(now)` (short states ending, long tasks). Listeners fire only on visible changes (state or
  overlays); `since` records when the state began.
- State is derived from facts on every event (`derive`), in the spec's priority order, so no transition can be missed.
  Events the spec lists, plus `LISTENING_START/END`, `SPEAKING_START/END`, `PRESENCE`, `NOTICED` (from the event
  interface above). `GEN_END { ok: false }` shows no success; sources emit `ERROR` for real errors. A failed
  `TOOL_END` flashes `error`. `IDLE_TICK` carries the local hour so late-night rules stay testable.
- Thresholds: `Thresholds` schema with defaults (bored 5 min, asleep 20 min, long task 30 s, CPU 85 %, memory 90 %,
  battery 15 %, late night 23–6, success 2 s, error 3 s, waking 1.5 s). Not yet declared as a store: do it when main
  owns the machine (Phase 2/3), in `kurisu/index.ts` (coordinated file).
- `PlaceholderRenderer`: tinted circle + emoji per state, overlay badges, mouth bar, visible label and `aria-label`
  ("<name>: <state>, <overlays>"), reduced motion, `getHitArea()`; the name comes from the caller (persona pack),
  never from code. Labels are in `kurisu/i18n/en.ts` (`companion.*`).
- Verified: 52 state-machine and 2 renderer unit tests (241 KURISU tests total), `bun run check` 35/35,
  `lint:changed` clean, harness exercised in Storybook (thinking → speaking → needs_permission → success → idle after
  2 s, error → idle after 3 s, overlays, sleeping → waking → idle, working → long_task, DND hides), axe: no violations.

## Phase 2a result

- **SDK:** `Surface` registry `{ id, render() }` (`sdk/registries.ts`); main `ctx.surfaces.open({ id, width, height,
  x?, y?, transparent?, alwaysOnTop?, focusable?, skipTaskbar?, resizable? })` returns `{ window, show, hide, close,
  on("closed") }` (`sdk/main.ts`). Windows open hidden; `show()` uses `showInactive` when `focusable: false`; they are
  closed with the extension's scope. README guide rows added.
- **Desktop main:** `main/windows/surfaces.ts` creates the frameless window (transparent: `#00000000`, no shadow) with
  the same preload and security policies (permissions, navigation, headers), a stable bootstrap id
  `surface:<extension>:<id>` and `surface: { extension, id }` in the bootstrap. Surface windows are not persisted or
  restored, are skipped by the theme background, get extension broadcasts, and close with the last app window.
  `extension/host.ts` implements `ctx.surfaces`; `extension/index.ts` passes the preload and the external-URL opener
  (`windows/index.ts` left untouched).
- **Desktop renderer:** `renderer/index.tsx` renders `DesktopSurfaceApp` (`renderer/surface-app.tsx`: platform,
  locale, `AppBaseProviders`, `ExtensionSurface`) when the bootstrap has `surface`; no menu, deep links, router or
  shell; transparent document (`styles.css`, `html[data-surface]`).
- **App:** `runtime/extension/surface.tsx` `ExtensionSurface` renders the one matching contribution inside
  `Contribution` (error isolation, extension context); exported from `app/src/desktop.ts`.
- **Tests:** window-bootstrap surface round trip (desktop); extension-host component story "a surface window shows
  only the surface it was opened for". C's execution test fake context gains a `surfaces` stub.
- **Verified:** typecheck (gui-extensions, app, desktop), `lint:changed` clean (50 files), `bun run check` 35/35,
  KURISU tests 241 pass, desktop shared/windows tests 14 pass, and the real app (`kurisu:dev --mock`) still boots: the
  service is ready, the main window renders the shell and the KURISU pill, with no `data-surface`.
- **Not yet verified:** the component story (Playwright Chromium is not installed; needs the user's OK to download
  ~150 MB), and a real surface window on screen: the first user is 2b/2c. All files are listed in
  `docs/kurisu/upstream-patches.md`.

## Phase 3 result

- **Polling in main** (`owner.ts`, 5 s, only while the taskbar window is open; torn down with it): `IDLE_TICK` from
  `powerMonitor.getSystemIdleTime()` + local hour; `SYSTEM_STATS` from `os.cpus()` deltas, `os.freemem()/totalmem()`
  and battery via koffi `GetSystemPowerStatus` (`native.ts`, parsed with a schema; desktops and unknown levels report no
  battery); quiet hours → effective DND (manual DND or quiet hours), dispatched only on change. Fullscreen stays on its
  own 2 s poll.
- **Config:** `CompanionPrefs` gains optional `quiet: { from, until }` and `thresholds` (validated `Thresholds`), so
  stored values from before stay valid and settings (Phase 8) can edit them; the owner reads thresholds at start.
- **Pure helpers** `companion/system.ts` (+10 tests): CPU percent from two samples, memory percent, battery from a power
  status, quiet hours (wrapping midnight).
- **Host fix found live (2a bug):** surface windows were not actually topmost on Windows (`topmost=False` via Win32;
  the companion sat under a maximised app). `surfaces.ts` now calls `setAlwaysOnTop(true)` after creation and the
  host's `show()` reapplies it. Confirmed on the real screen: the companion shows above the taskbar on top of a
  maximised window.
- **Verified live:** at 02:28 the companion showed the 🥱 `tired` overlay ("Kurisu: Idle, late night"), which only the
  new polling can produce; battery read as mains/100 % (no overlay, correct); fullscreen read live; no animation runs
  while idle (`document.getAnimations()` empty; Chromium produced no frames for the idle window). Bored/sleeping
  thresholds (5/20 min) and `strained` (CPU ≥ 85 %) are covered by unit tests; seeing them live needs 5 minutes without
  input or a CPU load.
- **Idle cost (dev build, 60 s, companion idle and visible):** companion renderer 0.96 % of one core (0.04 % of all 24
  cores), 68 MB working set / 86 MB private; main process (whole app, polling included) 0.57 % of one core, 144 MB.
  The dev build includes the Vite dev client; a packaged build should be lower.
- Checks: typecheck 35/35, full lint and lint:changed clean, 279 KURISU tests, 109 desktop main/shared tests.

## Phase 3 plan (2026-10-20; the user asked to plan and then build in one go)

- **Sources, polled in main every 5 s while the taskbar companion window is open** (one timer, torn down with the
  window and the extension scope; nothing runs while it is switched off):
  - `IDLE_TICK`: `powerMonitor.getSystemIdleTime()` (system-wide input idle) + local hour → idle/bored/sleeping, waking
    on input, `tired` late at night (thresholds already in `config.ts`).
  - `SYSTEM_STATS`: CPU from `os.cpus()` time deltas between polls, memory from `os.freemem()/os.totalmem()`, battery
    from koffi `kernel32!GetSystemPowerStatus` (level and mains/battery; no battery or unknown level → none). Without
    koffi: `powerMonitor.isOnBatteryPower()` gives charging only, so no `low_battery`.
  - **Quiet hours**: an optional `quiet: { from, until }` (local hours, may wrap midnight) in the companion prefs; effective
    DND = manual DND or inside quiet hours, dispatched as `DND_ON/OFF` only on change. Off by default; the settings UI
    for it and for thresholds is Phase 8.
- **Thresholds store:** `companionThresholds` (`Store.main(Thresholds, defaults)`) in `kurisu/index.ts`, read by the
  owner, so settings can edit them later without code changes.
- **Only changes reach windows:** the machine already publishes only visible changes; polls that change nothing send
  nothing.
- **Renderer power saving:** the placeholder animates only thinking/attention/needs_permission (CSS), nothing in the idle
  family; hidden windows are throttled by Chromium. Verify no animation runs while idle.
- **Pure helpers with tests** (`companion/system.ts`): CPU percent from two samples, memory percent, battery from a
  power status, quiet-hours check.
- **Report:** idle CPU and memory of the companion window's renderer process (found by its `surface:kurisu:taskbar`
  bootstrap argument) over 60 s, plus the main process's share of the polling.

## Phase 4b-2 result

- **Expanded companion = the real KURISU view:** `Stage` gains `layout: "companion"` (large portrait and expression on
  the left; header with "OpenCode · project" and actions; the same status, task card with terminal-style activity,
  conversation and input on the right). The panel layout is unchanged (same markup, split into `portrait()` and
  `body()`). `Portrait` gains `size: "large"`.
- **Surface windows submit remotely:** `companion/remote.ts` implements the same `Submitter` interface over the companion
  Ipc. Submissions carry the task chosen in the companion (`target`, `run`) and the reply carries the run, so the
  companion selects it. `Submitter.send(text, choice)` added for that. App windows report their new-task
  configuration (`configuration` method → view `configuration`), so the companion's agent bar shows the same
  "OpenCode · model · agent · folder" line and refuses honestly when it is missing.
- **Technical details:** a header button opens OpenCode's interface on the task's session in the last focused app
  window, which comes to the front. Generic SDK call **`Sessions.open(server, session)`** (upstream patch: SDK,
  app host, component story; recorded in `docs/kurisu/upstream-patches.md`).
- **Tool titles:** C's tool observations still carry name, phase and output only, so activity lines read "› shell…" /
  "✓ shell". **Request to C:** add a bounded input summary or title to `tool` observations (e.g. the file path for read
  and edit, the command for shell) so lines can read "✓ Read login.test.ts".
- **Host fix found live (2a bug):** `windows.focused()` returned a focused surface window (the launcher takes focus),
  so launcher submissions went to the launcher itself and failed as "configuration not ready". `host.ts` now tracks
  the last focused app window and returns it while a surface has focus; `windows.on("close")` reports app windows
  only, as documented.
- **Verified live:** summon (bar centred at 448,370 on 1536x864, input focused, Agent mode); Expand → 960x600
  two-column companion with "OpenCode · kurisu-dev-profile", Technical details/Collapse/Hide, the task card with its
  activity and the full configuration line from the app window; a **new task sent from the companion** ran through the
  app window ("Agent started working" → mock reply → "Agent stopped"), the companion switched to that run and back to
  "Continue task"; **Technical details** opened a new OpenCode tab on that exact session and focused the window.
  Typecheck (gui-extensions, app, desktop), lint clean, 269 KURISU tests, 14 desktop tests.
- **Full test pass (2026-10-20, before pushing Phases 1-4b):** Playwright Chromium installed; app component tests
  122/122 (including "a surface window shows only the surface it was opened for" and the host-writes story with
  `Sessions.open`); gui-extensions 444/444, app unit 760/760, desktop 131/132 (the one failure needs PowerShell 7
  `pwsh`, not installed here; untouched by this branch); `bun run typecheck` 35/35; full `bun run lint` clean after
  replacing two module-level `Set`s that the GUI-extension "no module state" rule flags (`lint:changed` runs oxlint
  only, so run the full lint before pushing). Component tests need a fresh Storybook: a stale one on port 6006 makes
  every story time out.
- Manual checks: summon, Expand → two-column view with the current task; send a follow-up in Agent mode (continues
  the shown task) and with "New task"; Technical details → OpenCode comes to the front on that session; no OpenCode
  window → the configuration line says no server and sending explains why.

## Phase 4b-1 result

- **One submission path:** View's Agent-mode block moved unchanged into `kurisu/submit.ts` (`createSubmitter`, one per
  window: configuration, target, persisted pending submission, send, retry, discard). The panel and Home dialog use it
  through a `submitter` prop. Surface windows have no app shell (`ctx.servers`/`ctx.sessions` are empty there), so the
  launcher cannot resolve a configuration itself: main forwards its text (`forward` event, request id, 20 s timeout)
  to the last focused app window, whose submitter sends it and `answer`s. No OpenCode window → a clear message.
- **Main (`companion/summon.ts`):** second surface `launcher` (focusable, transparent, on top, not in the taskbar),
  collapsed 640x76 / expanded 960x600 centred on the display under the pointer (`centre`, tested); the bar hides on
  blur, the expanded view stays; Esc/close hides, never quits. Global shortcut **Ctrl+Alt+K** toggles (warns in the
  log if another app owns it). Tray icon (embedded 32x32 placeholder PNG): click summons; right-click menu: Summon,
  Desktop companion (on/off), Do not disturb, Quit. Shortcut and tray start only inside Electron (tests unaffected) and
  go with the extension scope.
- **Ipc:** view gains `launcher`; methods `summon`, `dismiss`, `expand`, `collapse`, `submit`, `answer`; event
  `forward`. **Renderer:** `companion/launcher.tsx` (portrait with a state-mapped expression, mode switch, input;
  Enter sends then expands; interim expanded view: status + activity list), registered as Surface `launcher`;
  palette command "Summon Kurisu (Ctrl+Alt+K)"; clicking the taskbar character summons the bar.
- **Verified:** typecheck (gui-extensions, desktop), lint clean, 269 KURISU tests (+3 `centre`); the shortcut
  registered (no warning); the panel still submits and runs a task through the shared submitter after the refactor.
- **Not verified live yet:** the launcher window itself (summon, focus, Esc, blur, expand, forwarded submit, tray). The
  user was in a fullscreen game during the session, so nothing was summoned over it. Manual checks:
  1. Ctrl+Alt+K → bar appears centred on the display under the pointer with the input focused; Ctrl+Alt+K again or Esc
     hides it; focus returns to the previous app.
  2. Click elsewhere → the bar hides. Expand → 960x600; clicking elsewhere keeps it.
  3. Agent mode, type a task, Enter → bar expands, status and activity follow the run; the panel shows the same run.
  4. Conversation mode → the "not available yet" notice; close all OpenCode windows → "Open OpenCode first".
  5. Tray: click summons; right-click menu toggles the desktop companion and DND; Quit while a task runs.
  6. Another app holding Ctrl+Alt+K → log warning, tray still works.

## Phase 4b plan (approved 2026-10-19)

Split into two sessions: **4b-1** summon + launcher (main side and collapsed bar), **4b-2** expanded companion and
technical details. Both reuse the Phase 2 surface window and the one `CharacterStateMachine` in main.

### 4b-1. Summon, tray and collapsed launcher
- **Second surface** `companion` (separate from the taskbar character): frameless, focusable (it takes typing), not in
  the taskbar, always on top while shown. Two sizes: collapsed bar 640x76, expanded 960x600 DIPs, centred on the
  display under the cursor (`screen.getDisplayNearestPoint(getCursorScreenPoint())`), clamped to its work area.
- **Global shortcut** registered in main: default **Ctrl+Alt+K** (Alt+Space is PowerToys Run and the window menu;
  Ctrl+Shift+K is taken by browsers). It toggles: hidden → collapsed and focused; shown → hidden. If registration fails
  (another app owns it), log it and keep the tray route; a setting to change it comes in Phase 8.
- **Tray icon** (`Tray`, a small built-in PNG): click summons; menu: Summon KURISU, Show/Hide desktop companion, Do not
  disturb, Quit. Destroyed with the extension scope.
- **Hide rules:** Esc or the close button hides (never quits; work continues in main). The collapsed bar also hides when
  it loses focus (launcher feel); the expanded companion stays until Esc/close.
- **Ipc** (extend `kurisu.companion`): view gains `launcher: "hidden" | "collapsed" | "expanded"`; methods `summon()`,
  `dismiss()`, `expand()`, `collapse()`. Main owns the window state; the renderer only asks.
- **Collapsed bar** (`launcher.tsx`): small portrait face (renderer, current state), mode switch (Conversation/Agent),
  one-line input. Enter submits through the existing path (agent.ts plan + persisted pending submission, the same code
  the panel uses), then expands to show the reply/activity. A ⤢ control expands without sending.
- **Taskbar character click:** summons the collapsed bar until the quick bubble (Phase 4) exists.
- Tests: pure helpers (summon placement/clamping, launcher transitions), plus manual guide rows.

### 4b-2. Expanded companion and technical details
- **Layout** (`companion.tsx`), as SPEC 3.5's sketch: large portrait left; header "backend · project" (from the run
  configuration), dialogue and terminal-style activity on the right; mode + input at the bottom. Reuse, don't copy:
  give `Stage` a `layout: "panel" | "companion"` prop and reuse `activity-view.tsx`, `task.tsx`, `report.tsx` and the
  shared `WindowState` (one conversation across panel, dialog and companion).
- **Activity lines:** C's tool observations carry name, phase and output only, so lines read "› shell…",
  "✓ shell"; record a request to C for a bounded input summary/title ("✓ Read login.test.ts").
- **Technical details:** a header control that opens OpenCode's full interface on the run's session. Needs a generic
  SDK call **`Sessions.open(server, session)`** (upstream patch in `packages/gui-extensions/src/sdk` +
  `packages/app` runtime, recorded with a component test). From the surface window, main forwards it to the last
  focused app window (the existing `open` event, extended with the session), which navigates and comes to the front.
- **Permissions:** pending requests show in the task card with the existing "open in native UI" link (now via
  `Sessions.open`).

### Edge cases to handle and test
Shortcut taken by another app; summon on a secondary monitor and at different DPI; summon while a fullscreen app runs
(shows on top, then hides on Esc); typing focus returns to the previous app after Esc; launcher blur hides but the
expanded view does not; Esc during a running task (work continues, taskbar character keeps showing state); tray click
and menu; Quit from the tray while a task runs; technical details with no app window open (opens one) and with the
session already open; no run yet (technical details disabled).

## Phase 2c result

- `peek.tsx`: card with "<name> · <state>", the shown run's status (`run.status.*` via `card()`), its error line and
  waiting requests (`waiting()`); opens after resting 300 ms on the character, closes on leave or right-click.
- `taskbar.tsx`: window grows to 300x240 DIPs; the character sits in the corner next to the taskbar and the card opens
  away from it (main publishes `edge` in the view). Fixed a 2b bug: the hit test now measures against the character's
  own element (the hit area is relative to it), so click-through is exact. The renderer's state label sits on a pill
  so it reads on any wallpaper.
- `docs/companion/phase2-manual-tests.md`: 20 manual cases (edges, auto-hide, monitors, DPI, fullscreen, DND,
  click-through, peek, focus, menu, task states, quit, koffi missing). `upstream-patches.md` records koffi and C's test.
- Verified in the real app: window at 1224,576 (300x240 at the computed corner), peek shows "Kurisu · Idle / Turn
  ended" above the character, typecheck/lint/259 tests pass. Fullscreen hiding observed live: Windows reported
  QUNS_BUSY and the companion hid itself.

## Phase 2b result

- New: `companion/contract.ts` (Ipc `kurisu.companion`: state view + `pointer`, `menu`, `input`, `setEnabled`,
  `setDnd`; event `open`), `source-execution.ts` (+9 tests), `placement.ts` (+9 tests), `native.ts` (koffi
  `SHQueryUserNotificationState`, lazy, no-op fallback), `owner.ts` (machine, timers, surface window, click-through,
  display re-placement, 2 s fullscreen poll, menu; Electron loaded lazily so tests never need it), `taskbar.tsx`
  (minimal surface). Coordinated edits: `kurisu/main.ts`, `index.ts` (provides + `companion` store), `renderer.tsx`
  (Surface, commands Show/Hide companion and DND, `open` handler), `i18n/en.ts`, C's `execution.test.ts` (companion
  store off + inert provider + token type guard). Dependency: `koffi` 3.3.3 (MIT) exact in `packages/desktop`.
- Verified: typecheck (gui-extensions, desktop, app), lint clean, 259 KURISU tests; in the real app the surface opens
  at the computed corner (1384,680 on 1536x864 @125 %), transparent, no shell; a mock agent run shows success then idle
  after 2 s; DND hides/unhides; Hide/Show closes/reopens the window.
- Not verified (manual): right-click menu, click-through, fullscreen hiding, display/DPI changes, packaged build with
  koffi. Known: the state label is hard to read on light wallpapers (fix in 2c); surface windows also run the rest of
  KURISU's renderer setup (harmless, could be trimmed).
- 2c done (above).

## Phase 2 plan (approved 2026-10-19)

Split into three sessions: **2a** host capability, **2b** main side, **2c** taskbar surface UI.

### 2a. Generic "surface window" host capability (upstream patch, recorded)
- **SDK (renderer):** a `Surface` registry: `{ id, render() }`. The host renders a surface only inside a surface window
  opened for `${extension}:${id}`; normal windows ignore it.
- **SDK (main):** `ctx.surfaces.open({ id, bounds, transparent, alwaysOnTop, focusable, skipTaskbar, resizable })`
  returning a handle with the `BrowserWindow` (for bounds and `setIgnoreMouseEvents`), `show`, `hide`, `close` and
  `on("closed")`; closed with the extension's scope.
- **Desktop main:** creates the window with those options, applies the existing security policies (renderer
  permissions, navigation policy, headers), passes `surface: { extension, id }` in the window bootstrap arguments
  (`shared/window-bootstrap.ts`) and loads the same `index.html`. Surface windows are not added to the persisted
  window list and are not restored on start.
- **Desktop renderer:** `DesktopApp` sees `bootstrap.surface` and renders the app providers + extension host + that
  one surface on a transparent body, instead of `AppInterface`.
- **Tests:** desktop unit tests (bootstrap argument round trip, window options, not persisted); extension host
  component test that a surface renders only in its window. TSDoc + README guide update (SDK rules).

### 2b. KURISU main side
- New Ipc `KurisuCompanion` in its own `companion/contract.ts` (declared in `kurisu/index.ts`, provided in
  `kurisu/main.ts`), so B's and C's `contract.ts` is not touched: `state` snapshot + `changed` event, `pointer(inside)`,
  `menu()`, `peek(open)`.
- The `CharacterStateMachine` instance in main, fed by `source-execution.ts` (pure, tested mapping of C's
  observations) and scheduled with `nextChange()`.
- `placement.ts` (pure, tested): taskbar edge from `display.bounds` vs `display.workArea`; auto-hide fallback (no
  difference → bottom edge with a small offset); position in DIPs; re-run on `screen` `display-added`, `-removed`,
  `-metrics-changed` and on taskbar changes (work area change).
- `native.ts` (koffi, loaded lazily, no-op fallback): `SHQueryUserNotificationState` every 2 s →
  `FULLSCREEN_ON/OFF` (QUNS_BUSY / RUNNING_D3D_FULL_SCREEN / PRESENTATION_MODE count as fullscreen).
- Click-through: window starts with `setIgnoreMouseEvents(true, { forward: true })`; the renderer reports pointer
  enter/leave of `getHitArea()` and main toggles it.
- Right-click menu: Electron `Menu.popup` in main: Open full window (focus the OpenCode window, stub), Do not disturb
  (toggle, `DND_ON/OFF`), Settings (stub: open KURISU settings), Quit (`app.quit`; the OpenCode background service and
  running work continue, per the existing service model).
- Dependency: add `koffi` (pinned exact version) after checking licence and size.

### 2c. Taskbar surface UI
- `taskbar.tsx`: the surface: `PlaceholderRenderer` driven by the `changed` event, transparent background, reports hit
  area, hover opens the peek card, click is a stub for the bubble (Phase 4), right-click asks main for the menu.
- `peek.tsx`: state label + current task status from the run tracker (status line, waiting requests).
- Manual test guide for every edge case (below).

### OS / Electron APIs
`BrowserWindow` (transparent, frame false, alwaysOnTop, skipTaskbar, focusable, setIgnoreMouseEvents forward,
setBounds, showInactive), `screen` (getDisplayNearestPoint, getPrimaryDisplay, bounds, workArea, scaleFactor, display
events), `Menu.popup`, `app.quit`, koffi → shell32 `SHQueryUserNotificationState`.

### Edge cases to handle and test
Taskbar bottom/top/left/right; auto-hide taskbar; taskbar moved while running; second monitor added/removed; window on
a secondary monitor; DPI 100/125/150 % and changing scale; resolution change; fullscreen game/video/presentation hides
and returns; DND hides; clicks pass through outside the character; hover/peek near screen edges (card stays on screen);
companion not stealing focus; Quit while a task runs; koffi missing (no fullscreen hiding, everything else works).

## Notes for next session

- **M4 is done (committed).** Next: a UI polish pass across every companion surface (the user's request),
  then M3 once B's `dev2` is merged, or M5 (packaging). The old Phase 4 (quick bubble)
  and Phase 5 (full window) are replaced: the bubble is an optional extra, the full window is the expanded companion.
- Phase 3 is done (committed); the review fixes and doc rewrite above are the latest work.
- **Phase 4b is done (committed, verified live).**
  Next: Phase 3 (idle and system awareness) or Phase 4 (quick bubble), plan mode first.
- **Phase 2 is done (committed).** Run the manual guide (`phase2-manual-tests.md`) cases 11-16 and 19
  with a real mouse. Next: Phase 4b (summonable companion, priority) or Phase 3 (idle and
  system awareness: `IDLE_TICK` from `powerMonitor.getSystemIdleTime()`, `SYSTEM_STATS`), plan mode first.
- Known: surface windows also run the rest of KURISU's renderer setup (commands, titlebar item, view preload);
  harmless but could be skipped in surface windows later.
- **2a is done (above, committed).** Next session: 2b (KURISU main side), then 2c. Open a test surface early in 2b
  to see a real transparent window, and run the extension-host component story once Chromium is installed.
- Phase 2 (taskbar companion window, plan mode first). Read this file and SPEC.md §3.1 only.
  It starts with the generic "surface window" host patch (SDK + `packages/app` + `packages/desktop`, recorded in
  `docs/kurisu/upstream-patches.md`), then `native.ts` with `koffi` (fullscreen via `SHQueryUserNotificationState`),
  then the KURISU taskbar surface. Phase 4b (summonable companion) follows Phase 2.
- Before main owns the machine: merge B's `dev2` (it edits `contract.ts`, `main.ts`, `index.ts`) or coordinate, then
  add the `companionState` snapshot + `companionChanged` event and `companionEvent` input to the KURISU Ipc.
- Write `source-execution.ts` (pure, tested) mapping C's `observation` kinds to `CompanionEvent` as listed in "Event
  interface"; `mood()` in `kurisu/agent.ts` then becomes redundant for the companion.
- Committed on the branch: the activity list and instant reaction (pre-spec), `docs/companion/*` updates, and all of
  Phase 1 are committed (`97a80a3`). Phase 2a is committed too. Nothing after `4c8488d` is pushed.
