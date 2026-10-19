# Companion progress

Spec: [`SPEC.md`](SPEC.md). Prompts: [`PHASE_PROMPTS.md`](PHASE_PROMPTS.md). Branch: `developer-a1-v1` (local commits,
push only when asked). Repo rules: the "Repo rules (KURISU)" block in `PHASE_PROMPTS.md`.

## Checklist

- [x] 0. Recon & plan (this file)
- [x] 1. State machine + placeholder renderer
- [ ] 2. Taskbar companion window (includes the surface-window host patch)
- [ ] 3. Idle & system awareness
- [ ] 4. Quick bubble
- [ ] 4b. Summonable launcher + expanded companion (priority; can follow Phase 2)
- [ ] 5. Full window + agent mode
- [ ] 6. Voice
- [ ] 7. Personality layer
- [ ] 8. Settings, accessibility, notifications
- [ ] 9. Real art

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

## Notes for next session

- **Next: Phase 2** (taskbar companion window, plan mode first). Read this file and SPEC.md §3.1 only.
  It starts with the generic "surface window" host patch (SDK + `packages/app` + `packages/desktop`, recorded in
  `docs/kurisu/upstream-patches.md`), then `native.ts` with `koffi` (fullscreen via `SHQueryUserNotificationState`),
  then the KURISU taskbar surface. Phase 4b (summonable companion) follows Phase 2.
- Before main owns the machine: merge B's `dev2` (it edits `contract.ts`, `main.ts`, `index.ts`) or coordinate, then
  add the `companionState` snapshot + `companionChanged` event and `companionEvent` input to the KURISU Ipc.
- Write `source-execution.ts` (pure, tested) mapping C's `observation` kinds to `CompanionEvent` as listed in "Event
  interface"; `mood()` in `kurisu/agent.ts` then becomes redundant for the companion.
- Uncommitted on the branch: the activity list and instant reaction (pre-spec), `docs/companion/*` updates, and all of
  Phase 1. Nothing is pushed.
