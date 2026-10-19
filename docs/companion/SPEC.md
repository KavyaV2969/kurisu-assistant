# Companion UI Spec

The look-and-interaction layer of our desktop assistant: a character that lives on the taskbar, opens into a quick chat or voice reply, and expands into a full chat/coding-agent window. The character's expressions always reflect the assistant's **real** internal state.

This file is the source of truth for the UI. Build in the phases listed at the bottom, one phase per session. After each phase, update `docs/companion/PROGRESS.md`.

> **Implementation (KURISU):** the assistant is KURISU, a fork of the OpenCode desktop app (`KavyaV2969/kurisu-assistant`).
> The stack is fixed: Electron desktop shell (`packages/desktop`), SolidJS renderer, and the existing GUI-extension SDK
> (`packages/gui-extensions/src/sdk`). Companion code lives in the KURISU extension
> (`packages/gui-extensions/src/kurisu/`). Do not introduce React, Tauri or another UI framework (Developer A task list).
> "The backend" means the KURISU main-side coordinator (`kurisu/main.ts`), which already owns execution (Developer C's
> contract, `kurisu/contract.ts`, `docs/kurisu/execution-contract.md`) and character generation (Developer B). Changes to
> upstream OpenCode files must be generic (no KURISU ids in host code) and recorded in `docs/kurisu/upstream-patches.md`.

---

## 1. Design principles

1. **Expressions mean something.** Every expression maps to a real state (listening, thinking, running a tool, waiting for permission, error, done). Decorative-only animations are limited to idle.
2. **Three intensity levels.** Ambient (taskbar), Quick (bubble or voice), Full (window). The user moves between them without losing the conversation.
3. **Annoyance budget.** Idle animations are rare and subtle. The character hides during fullscreen apps. Do-not-disturb mutes everything.
4. **Serious things stay serious.** Permission prompts for agent actions (deleting files, running commands, network access) use plain, neutral text and buttons. The character may react next to them but never words the prompt itself.
5. **Art is swappable.** All rendering goes through a `CharacterRenderer` interface. Placeholder art first; Rive / Live2D / sprite sheets later.
6. **Original or licensed characters.** Personas are built on anime archetypes (kuudere, genki, tsundere, etc.) and defined as persona packs. Any build that leaves the team (shared, published or packaged for others) ships only original characters or characters the team has written permission to use: no third-party copyrighted character art, names or likenesses without that permission. A persona based on an existing character may be used in private development builds only, kept in its own pack so it can be swapped out, and must be replaced with an original persona (or licensed) before distribution.

> **Implementation (KURISU):** the current `characters/kurisu` pack is named after an existing copyrighted character, so it
> counts as a private development persona under principle 6. Before any build leaves the team, either rename it to an
> original character on the same archetype (for example a sharp, sarcastic scientist "tsundere" with new name and art) or
> record the permission obtained. This matches `docs/kurisu/architecture.md` §16.1 ("record asset provenance and resolve
> distribution rights before publishing third-party character material"). Keep every name, line and image in the pack,
> never in code, so the swap touches only `characters/<id>/` and the selected pack setting.

---

## 2. Character state system

### States

| State | Trigger | Expression / animation |
|---|---|---|
| `idle` | No activity | Neutral, occasional blink |
| `bored` | Idle > N minutes | Looking around, swinging legs |
| `sleeping` | Idle > M minutes or late night | Eyes closed, zzz |
| `waking` | Any input while sleeping | Stretch, rub eyes (short) |
| `listening` | Mic active / user typing in bubble | Leans in, attentive |
| `thinking` | Model generating, before first token | Looks up, taps chin |
| `speaking` | Streaming response / TTS playing | Talking, lip sync when voiced |
| `working` | Agent running a tool / writing code | Typing on a tiny laptop |
| `long_task` | `working` > T seconds | Sipping tea / reading, progress hint |
| `needs_permission` | Agent waiting for user approval | Looks directly at user, hand raised |
| `success` | Task finished OK | "Got it!" face / thumbs up (short) |
| `error` | Tool/model error | Flustered / sweatdrop (short) |
| `attention` | Task finished while user was away | Waves / bounces until noticed |
| `hidden` | Fullscreen app or DND | Not rendered |

System-aware overlays (layer on top of the base state, don't replace it):
- `strained`: high CPU/RAM, sweating or fanning
- `tired`: late night, yawning
- `low_battery`: drained look

### Rules

- One central `CharacterStateMachine` owns the current state. Nothing else sets expressions directly.
- Backend and UI emit **events** (`USER_INPUT`, `GEN_START`, `FIRST_TOKEN`, `GEN_END`, `TOOL_START`, `TOOL_END`, `PERMISSION_REQUESTED`, `PERMISSION_RESOLVED`, `ERROR`, `IDLE_TICK`, `FULLSCREEN_ON/OFF`, `DND_ON/OFF`, `SYSTEM_STATS`). The state machine maps events to states.
- Priority, highest first: `hidden` > `needs_permission` > `error` > `listening` > `speaking` > `working`/`long_task` > `thinking` > `success` > `attention` > `waking` > idle family.
- Short states (`success`, `error`, `waking`) auto-return after their animation.
- All thresholds (N, M, T, CPU %, late-night hours) live in config.

> **Implementation (KURISU):**
> - **Where it runs.** The state machine is pure TypeScript (no Electron or Solid imports, unit-tested with `bun test`)
>   in `kurisu/companion/state/`. One instance lives in the main-side coordinator (`kurisu/main.ts`), so every window
>   (taskbar companion, bubble, full window) shows the same state; windows receive it through the KURISU `Ipc`
>   (a `companionState` snapshot plus change event) and never compute their own. Changes to `contract.ts` and
>   `main.ts` are coordinated with B and C.
> - **Where events come from** (map, do not duplicate):
>
>   | Event | Source |
>   |---|---|
>   | `USER_INPUT` | KURISU input (bubble, full window, push-to-talk transcript) |
>   | `GEN_START` / `FIRST_TOKEN` / `GEN_END` | B's character generation (`generateCharacter`, `characterGenerationChanged`); for agent work, C's `execution` observations (`started`, `ended`) |
>   | `TOOL_START` / `TOOL_END` | C's `observation` events of kind `tool` (`called`/`progress` → start, `succeeded`/`failed` → end) |
>   | `PERMISSION_REQUESTED` / `PERMISSION_RESOLVED` | C's `observation` of kind `interaction` and `ExecutionSnapshot.interactions` (`pending` → requested; `resolved`/`gone` → resolved; `gone` is never approval) |
>   | `ERROR` | C's execution end `error`, tool `failed`, B's generation `failed` |
>   | `IDLE_TICK` | Electron `powerMonitor.getSystemIdleTime()` polled in main |
>   | `FULLSCREEN_ON/OFF` | A small Windows helper in main (see 3.1) |
>   | `DND_ON/OFF` | KURISU settings / quiet hours |
>   | `SYSTEM_STATS` | Main process: `os.cpus()` deltas, `os.freemem()`, Electron `powerMonitor` battery state |
>
> - The existing `mood()` and dialogue expressions in `kurisu/agent.ts` / `kurisu/dialogue.tsx` become inputs to the
>   state machine rather than setting the portrait themselves.
> - Thresholds live in a validated config (`Store.main` in `kurisu/index.ts`), editable from the settings page.

---

## 3. Surfaces

### 3.1 Taskbar companion (Ambient)
- Transparent, frameless, always-on-top window positioned just above the taskbar (Windows has no API to draw *on* the taskbar).
- Click-through except over the character's hit area.
- Handles: taskbar on any edge, auto-hide taskbar, multiple monitors, DPI scaling, resolution changes.
- Hides on fullscreen apps (games, presentations, video).
- Hover shows a **peek card**: current state and, if an agent task is running, its status.
- Click opens the quick bubble. Right-click opens a menu (open full window, DND, settings, quit).
- Notifications from the assistant appear as the character's speech bubble instead of OS toasts.

> **Implementation (KURISU):**
> - The window is an Electron `BrowserWindow` with `transparent: true`, `frame: false`, `skipTaskbar: true`,
>   `alwaysOnTop` (level `"screen-saver"` only if needed), `focusable: false` while collapsed.
> - Click-through: `setIgnoreMouseEvents(true, { forward: true })`; the renderer reports the hit area and toggles
>   `ignore` as the pointer enters/leaves it.
> - Taskbar position: compare `screen.getDisplayNearestPoint(...).bounds` with `.workArea` to find the edge; auto-hide
>   taskbars leave `workArea` equal to `bounds`, so fall back to a bottom-edge offset. Re-place on `screen`
>   `display-added`/`display-removed`/`display-metrics-changed`. Use DIPs from `screen`, never raw pixels.
> - Fullscreen detection has no Electron API: use a small native helper (`SHQueryUserNotificationState`, which reports
>   fullscreen/presentation/D3D states) or poll the foreground window bounds against its display. Pick one in Phase 0.
> - This needs a generic host capability that does not exist yet: an extension-owned "surface" window (an extension
>   renders a single surface, frameless and transparent, instead of the whole OpenCode app). Add it to the SDK and host
>   as a reviewed upstream patch; record it in `docs/kurisu/upstream-patches.md`.
> - Tray and global shortcut use Electron `Tray` and `globalShortcut` from `kurisu/main.ts`.
> - "Open full window" opens/focuses the OpenCode window with KURISU's full view.

### 3.2 Quick bubble (Quick)
- Small chat popover anchored to the character.
- Opens on: click, global hotkey, or "select text + hotkey" (opens pre-filled with the selected text).
- Drag a file onto the character, and the bubble opens asking what to do with it.
- Streams responses. An "expand" button moves the same conversation into the full window.
- Closes on Esc or focus loss (unless a response is still streaming).

> **Implementation (KURISU):**
> - The global hotkey is `globalShortcut` in main. Electron cannot read another app's selection: "select text +
>   hotkey" must simulate a copy (send Ctrl+C), read `clipboard`, then restore the previous clipboard contents. Ask
>   before shipping it on by default, since it touches the clipboard.
> - Conversation (Chat mode) goes through B's `generateCharacter`; agent tasks go through C's `submit` (with the
>   persisted pending-submission identity already in `kurisu/agent.ts`). "The same conversation ID" is B's
>   `conversation` id for chat and C's run id for agent work.
> - Reuse the existing KURISU view components (`kurisu/view.tsx`, `task.tsx`, `activity-view.tsx`).

### 3.3 Voice (Quick)
- **Push-to-talk global hotkey by default.** Wake word is opt-in in settings.
- States: `listening` while held, `thinking` while waiting, `speaking` during TTS.
- Lip sync: the TTS layer exposes mouth-shape (viseme) timing, and the renderer consumes it. If unavailable, fall back to amplitude-based mouth movement.
- Short spoken answers. Long answers get a spoken summary plus "details in the bubble".

> **Implementation (KURISU):**
> - STT and TTS engines and workers are Developer B's (task list §3); A owns capture UI, playback, lip-sync rendering
>   and controls. Agree the audio contract with B first.
> - Electron `globalShortcut` fires on key press only, with no key-up, so "while held" needs either a native keyboard
>   hook (for example `uiohook-napi`) or a press-to-start / press-to-stop fallback. Decide in Phase 6.
> - In Agent mode the transcript is editable and needs an explicit send (task list A7); a transcript never answers a
>   permission request.

### 3.5 Summonable companion (Quick → Full)
- You should be able to press a global shortcut and summon KURISU over whatever you're doing, like a PowerToys launcher. You shouldn't need to navigate through OpenCode to reach her.
- It combines the large character presence and expression changes of an Undertale/VN conversation with a terminal-style agent transcript, activity and command input.
- Three views:
  - **Collapsed launcher:** a small summonable command bar.
  - **Expanded companion:** large portrait, dialogue/activity area and input. This is the main experience.
  - **Technical details:** OpenCode's full interface when you need commands, diffs, logs or native approvals.
- Escape or closing the companion hides it while work continues. The tray and shortcut bring it back.
- These views share the existing execution owner and character runtime (and the same `CharacterStateMachine`).
- The expanded popup could look roughly like this:

```
┌─ KURISU ────────────────────────────────────────┐
│                 │ OpenCode · project-name       │
│                 │                              │
│  Large character│ Kurisu: “Let’s see what broke.”│
│  portrait with  │                              │
│  expressions    │ › Inspecting authentication   │
│                 │ ✓ Read login.test.ts          │
│                 │ › Running tests…              │
│                 │                              │
├─────────────────┴──────────────────────────────┤
│ Agent ▾   > Fix the failing authentication tests│
└────────────────────────────────────────────────┘
```

- **Priority:** the side panel shipped so far is an early integration surface. This desktop presentation is the real product surface and is a priority for Developer A, alongside the correctness fixes from the review.

> **Implementation (KURISU):**
> - One frameless window with two sizes (collapsed bar, expanded companion), centred on the display that has focus,
>   built on the same extension "surface window" host capability as 3.1 (Phase 2). It is a separate surface from the
>   taskbar character; the quick bubble (3.2) stays as the taskbar entry point, and both share one conversation.
> - Global shortcut and tray: `globalShortcut` / `Tray` in `kurisu/main.ts`; Esc and close hide the window
>   (`hide()`, never quit); execution keeps running in the main coordinator.
> - Expanded view reuses the existing pieces: portrait/renderer (`render/`), the activity list
>   (`kurisu/activity-view.tsx`), task card and report (`kurisu/task.tsx`, `kurisu/report.tsx`), mode switch and input
>   with the persisted pending-submission logic (`kurisu/agent.ts`). The header shows backend and project from the
>   run configuration.
> - Technical details: open or focus the OpenCode window on the run's session (`Sessions.open(server, session)`, the
>   generic SDK call also needed by 3.4).
> - Activity lines like "✓ Read login.test.ts" need the tool's input or title; C's tool observations currently carry
>   only the tool name, phase and output, so ask C to add a bounded input summary.

### 3.4 Full window (Full)
- Standard chat UI: conversation list, message thread, input, code blocks, file attachments.
- Character panel in a corner of the window, mirroring the same state machine.
- **Agent mode:** shows tool calls as collapsible steps, live progress, and diffs for code changes.
- **Permission prompts:** plain modal or inline card stating exactly what will happen (command, path, scope). Approve / Deny / Always-allow-for-this-session. The character sits in `needs_permission` beside it.

> **Implementation (KURISU):**
> - Tool steps and live progress come from C's `observation` events and `getActivity` (already rendered by
>   `kurisu/activity-view.tsx`); results and changed files from C's `getReport` (`kurisu/report.tsx`).
> - Permission answers need an operation that does not exist yet: C's contract currently leaves every decision to
>   OpenCode's native prompt (no reply operation). Until C adds one that addresses the exact server, session, request id
>   and choice, the card shows the exact request and opens the native prompt. Map the buttons to OpenCode's choices:
>   Approve = allow once, Deny = deny, Always-allow-for-this-session = allow always, scoped to the session as OpenCode
>   defines it. Never send an approval from a truncated description (`complete: false`).
> - Opening the exact session needs a generic SDK call (`Sessions.open(server, session)`), also an upstream patch.

---

## 4. Personality layer

- **Persona pack** = a folder with `persona.json` (name, archetype, voice settings, system-prompt fragment, line templates per state such as greeting, success, error, idle quips) plus an art asset folder.
- **Flavour dial** (0–3): 0 = terse/professional, 3 = full character. Per-mode defaults: taskbar/quick = 2, chat = 2, agent/coding = 1. User-adjustable.
- Each team member can build a persona against the same state system.

> **Implementation (KURISU):** persona packs are the existing character packs in `characters/<id>/` (B's manifest:
> `schemaVersion`, `id`, `name`, `version`, `expressions`, `fallbackExpression`, `prompts`). Add the persona fields
> (archetype, voice settings, line templates, flavour defaults) to that manifest with B rather than creating a second
> file format. B owns prompts, line selection and the flavour dial's effect on generation; A owns rendering and the
> settings control. Packs are data only: no scripts, no remote URLs (architecture §16.1).

---

## 5. Settings & accessibility

- Persona selection, flavour dial, hotkeys, wake word on/off, mic device, TTS voice.
- Idle thresholds, quiet hours, DND.
- **Reduce motion** setting: static expressions, no idle animations.
- Every state has a text label (tooltip / screen-reader text), so the state is never conveyed by animation alone.
- Low resource use when idle: renderer drops to a low frame rate or pauses when nothing is animating.

> **Implementation (KURISU):** settings are the existing KURISU `SettingsPage` (`kurisu/settings.tsx`) backed by
> extension stores (`Store.global` for per-window preferences, `Store.main` for values main needs, such as hotkeys and
> thresholds). Reduce motion already follows `prefers-reduced-motion`; add the explicit setting on top. Follow the
> repo's `rtl-aware-development` skill and the accessibility rules in `packages/gui-extensions/AGENTS.md`.

---

## 6. Renderer interface

```
CharacterRenderer
  setState(state, overlays[])
  setMouth(visemeOrAmplitude)
  setReducedMotion(bool)
  getHitArea() -> region
  dispose()
```

Implementations, in order:
1. `PlaceholderRenderer`: coloured shapes / emoji + state label (Phase 1)
2. `SpriteRenderer`: sprite sheets per state (prototype art)
3. `RiveRenderer` or `Live2DRenderer`: final art (Rive's built-in state machines map well to this spec)

> **Implementation (KURISU):** renderers are SolidJS components implementing the interface, under
> `kurisu/companion/render/`. `PlaceholderRenderer` extends the current `Portrait` fallback (initial letter) with a state
> label. `SpriteRenderer` reads images through the existing pack loader (`kurisu/pack.ts`), which only loads files inside
> the pack. Rive and Live2D are new dependencies: check licences and bundle size before adding them, and pin exact
> versions in the lockfile.
>
> **Renderer choice (KURISU, 2026-10-19):** frame animation (`SpriteRenderer`: sprite sheets or animated WebP/APNG per
> state, a few mouth frames for lip sync) is the default target for real art: no licences, cheap to run in a
> transparent window, and artists can draw it directly. GIF works but has hard 1-bit transparency edges. Live2D is the
> optional upgrade for a "Desktop Mate in 2D" look (breathing, blinking, head turns from one rigged drawing; web runtime
> via `pixi-live2d-display`), but the Cubism Core runtime is proprietary, free only under a revenue limit and likely
> not redistributable in this repo (users may have to fetch it themselves): decide with the team before Phase 9.
> Inochi2D is an open alternative with an immature web runtime. No frames from Desktop Mate, Anima Engine or official
> Steins;Gate art (principle 6).

---

## 7. Phases

| # | Phase | Output | Main owner (KURISU) |
|---|---|---|---|
| 0 | Recon & plan | `PROGRESS.md`, folder layout, stack decision | A |
| 1 | State machine + placeholder renderer | Events → states working, test harness | A (event sources: B, C) |
| 2 | Taskbar companion window | Overlay positioned, click-through, fullscreen hide | A (host patch reviewed by team) |
| 3 | Idle & system awareness | Idle/bored/sleep, CPU/battery/late-night overlays, DND | A |
| 4 | Quick bubble | Popover chat, hotkeys, selected-text, file drop, expand | A (chat: B, agent: C) |
| 4b | Summonable companion | Global-shortcut launcher, expanded companion, technical-details handoff, hide on Esc | A (priority; chat: B, agent: C) |
| 5 | Full window + agent mode | Chat UI, character panel, tool steps, permission prompts | A (permission reply: C) |
| 6 | Voice | Push-to-talk, STT/TTS hooks, lip sync, opt-in wake word | B engines, A UI and playback |
| 7 | Personality layer | Persona packs, flavour dial | B, A rendering |
| 8 | Settings, accessibility, notifications | Settings screen, reduce motion, bubble notifications | A |
| 9 | Real art | Sprite/Rive/Live2D renderer behind the same interface | A (art and rights: team) |
| 9b | Desktop-pet behaviours (extra) | Drag and drop with gravity back to the taskbar, idle walking along the taskbar, eyes/head follow the cursor, poke reactions; optional: sit on other windows' title bars | A |

> **Extra (KURISU, 2026-10-19):** 9b is optional and inspired by desktop mascots such as Desktop Mate, in 2D. Easy
> parts reuse Phase 2 (the companion window moves with `setBounds`; main polls `screen.getCursorScreenPoint()`).
> Sitting on other windows needs their rectangles (koffi `EnumWindows`/`GetWindowRect`) and is the last, hardest part;
> being partly hidden behind other windows is not supported by the OS for an always-on-top transparent window, so it
> is out of scope. Behaviours only add events (`POKED`, `DRAGGED`, `DROPPED`, `WALK`) and renderer variants; the state
> machine stays the owner.
