# Phase prompts for Claude Code

**Setup (once):** put `COMPANION_SPEC.md` at `docs/companion/SPEC.md` in the repo (`E:\kurisu\kurisu-fork`) and commit it on a feature branch (for example `developer-a1-v1` or a new `companion-*` branch), never on `main`. Push only when you decide to.

**Each session:** run `/clear` (or start a fresh session), paste ONE phase prompt, and let it finish. Each phase reads only the spec sections it needs and ends by updating `PROGRESS.md`, so the next session picks up without re-reading everything. For phases marked ⚑, start in plan mode and approve the plan before it writes code.

**Repo rules (KURISU), paste above any phase prompt or keep in `docs/companion/PROGRESS.md`:**

```
Repo: E:\kurisu\kurisu-fork (KURISU, a fork of the OpenCode desktop app). Also read E:\kurisu\HANDOFF.md once.
Stack is fixed: Electron (packages/desktop), SolidJS, GUI-extension SDK (packages/gui-extensions/src/sdk). No React, no Tauri.
Companion code goes in packages/gui-extensions/src/kurisu/companion/. Follow packages/gui-extensions/AGENTS.md
(no createEffect, no module state, lazy heavy UI, every Ipc action handles "inactive", lint must be clean).
Shared files (kurisu/contract.ts, kurisu/main.ts, kurisu/index.ts) are coordinated with B (character) and C (execution).
Upstream OpenCode changes must be generic and recorded in docs/kurisu/upstream-patches.md.
Windows shell (Git Bash): export PATH="/e/kurisu/tools/node_modules/bun/bin:$PATH" NODE_OPTIONS=--experimental-strip-types
Run the app only via: KURISU_DEV_ROOT='E:\kurisu\kurisu-dev-profile' bun run kurisu:dev --mock
Checks before finishing: in packages/gui-extensions `bun typecheck` and `bun test src/kurisu`; at the root
`bun run lint:changed origin/main` and `bun run check`. Read the repo skill (.opencode/skills/unit-tests,
component-tests, app-e2e-tests, rtl-aware-development) before writing that kind of test or layout.
Do not commit or push unless I ask. Character names and art stay in characters/<id>/ (spec principle 6).
```

---

## Phase 0: Recon & plan (read-only first)

```
Read docs/companion/SPEC.md (whole file, this one time).
Then inspect the repo: language(s), frameworks, how the assistant backend runs, how it streams responses, whether any UI exists.
KURISU: start from E:\kurisu\HANDOFF.md, docs/kurisu/developer-a-status.md, docs/kurisu/execution-contract.md and
packages/gui-extensions/src/kurisu/. Check origin for new branches (B's dev2, C's work) first.

Do NOT write feature code. Instead:
1. Report the current stack in 5–10 lines.
2. KURISU: the desktop framework is already decided (OpenCode's Electron app; Tauri and React are excluded by the task
   list), so do not compare frameworks. Instead confirm, with the exact Electron/OS APIs, how this stack covers:
   transparent always-on-top click-through windows, global hotkeys (including push-to-talk key-up), multi-monitor/DPI,
   mic access, fullscreen-app detection on Windows, reading selected text, bundle size and RAM at idle. List the gaps
   (expected: fullscreen detection, push-to-talk key-up, selected text, an extension-owned surface window) with a
   proposed solution for each, and STOP for my answer.
3. Once decided, propose a folder layout for the companion UI and the event interface between backend and UI.
   KURISU: map the spec's events to C's observation/executionChanged and B's character events (SPEC.md section 2
   implementation note) instead of inventing a parallel backend interface.
4. Create docs/companion/PROGRESS.md with: stack decision, folder layout, event interface, a checklist of phases 1–9 from the spec, and a "Notes for next session" section.
Keep the report short.
```

## Phase 1: State machine + placeholder renderer

```
Read docs/companion/PROGRESS.md, then SPEC.md sections 2 and 6 only.

Build:
- CharacterStateMachine with all states, overlays, priority rules and auto-return for short states. Thresholds come from a config file.
- The event types from section 2 and a small event bus.
- CharacterRenderer interface and PlaceholderRenderer (coloured shape or emoji + state label text).
- A dev harness window or page with buttons to fire every event, so each state can be checked by hand.
- Unit tests for the transition and priority rules.

KURISU: the state machine is pure TypeScript in kurisu/companion/state/ (no Electron or Solid imports) so `bun test`
covers it; use injected time instead of real timers for auto-return. "Config file" = a validated store declared in
kurisu/index.ts. The dev harness is a Storybook story next to the renderer (packages/storybook picks up
gui-extensions stories), not a new window. Wire it to the main coordinator only in a later phase.

Do not build the taskbar window, chat, or voice yet.
When done: run the tests, update PROGRESS.md (tick phase 1, note anything the next phase needs), and stop.
```

## Phase 2 ⚑: Taskbar companion window

```
Read docs/companion/PROGRESS.md, then SPEC.md section 3.1 only.

Build the taskbar companion window using the PlaceholderRenderer from phase 1:
- Transparent, frameless, always-on-top, positioned just above the taskbar.
- Click-through except over renderer.getHitArea().
- Handle taskbar on any edge, auto-hide, multiple monitors, DPI, and resolution change.
- Detect fullscreen foreground apps and fire FULLSCREEN_ON/OFF.
- Hover shows a peek card (state + running-task status placeholder). Right-click menu: open full window (stub), DND, settings (stub), quit.

KURISU: this needs the generic extension "surface window" host capability (SPEC.md 3.1 implementation note): plan the
SDK addition, the packages/app rendering path and the packages/desktop window creation as one reviewed upstream patch,
with its own tests, before building the KURISU side. Use Electron screen/BrowserWindow APIs for placement and
click-through; the fullscreen helper chosen in Phase 0. The peek card's task status comes from the existing run tracker
(kurisu/runs.ts). Quit must follow the agreed execution ownership policy (work keeps running unless the user chooses).

Start in plan mode: list the OS APIs you'll use and the edge cases, then wait for approval.
When done: tell me exactly how to test each edge case manually, update PROGRESS.md, and stop.
```

## Phase 3: Idle & system awareness

```
Read docs/companion/PROGRESS.md, then SPEC.md sections 1 (principle 3) and 2 only.

Add:
- Idle detection (system-wide input idle, not just our window): idle → bored → sleeping, waking on input.
- Late-night tired overlay, high CPU/RAM strained overlay, low_battery overlay. Poll cheaply (e.g. every 5–10s) and keep thresholds in config.
- Quiet hours and DND (DND → hidden).
- Idle renderer power saving: lower the frame rate or pause when nothing is animating.

KURISU: poll in the main coordinator with Electron powerMonitor.getSystemIdleTime(), powerMonitor battery events and
os.cpus()/os.freemem() deltas; send only state changes to windows over the KURISU Ipc. Tear timers down with
ctx.scope.addFinalizer. Measure with the packaged-style numbers from scripts in packages/desktop where possible.

When done: report idle CPU/RAM usage of the companion, update PROGRESS.md, and stop.
```

## Phase 4 ⚑: Quick bubble

```
Read docs/companion/PROGRESS.md, then SPEC.md section 3.2 only.

Build the quick bubble:
- Popover anchored to the character; opens on click or global hotkey (configurable).
- Select-text + hotkey opens it pre-filled with the selected text.
- Drag a file onto the character, and the bubble opens with the file attached and asks what to do.
- Streams responses from the existing backend and fires the correct state events (USER_INPUT, GEN_START, FIRST_TOKEN, GEN_END, ERROR).
- An expand button hands the same conversation ID to the full window (stub the window if it isn't built yet).
- Esc / focus loss closes it, unless a response is still streaming.

KURISU: "the existing backend" = B's generateCharacter for Conversation mode and C's submit for Agent mode (reuse
kurisu/agent.ts plan/pending logic and the existing view components). Selected text needs a simulated copy plus
clipboard restore (SPEC.md 3.2 note): put it behind a setting and say so in the plan. If B's character API is not on
main yet, use a clearly labelled development fixture and never present it as real output.

Plan mode first. When done, update PROGRESS.md and stop.
```

## Phase 4b ⚑: Summonable launcher + expanded companion

```
Read docs/companion/PROGRESS.md, then SPEC.md section 3.5 only (and the 3.1 implementation note for the surface window).

Build the summonable companion:
- A global shortcut summons KURISU over whatever the user is doing, without navigating through OpenCode.
- Collapsed launcher: a small command bar (mode + input).
- Expanded companion: large portrait with expressions on the left; dialogue and terminal-style activity on the right
  ("› Running tests…", "✓ Read login.test.ts"); header with backend and project; mode + input at the bottom.
- Technical details: a control that opens OpenCode's full interface on the run's session (commands, diffs, logs, native approvals).
- Esc / close hides the companion while work continues; the tray and the shortcut bring it back.
- All views share the existing execution owner, character runtime and CharacterStateMachine (no copies).

KURISU: reuse the surface window from Phase 2 (one window, collapsed and expanded sizes, centred on the focused
display) and the existing view pieces (render/, activity-view.tsx, task.tsx, report.tsx, agent.ts submission logic).
Technical details needs the generic Sessions.open SDK call (upstream patch, recorded). If tool input titles are not in
C's observations yet, show tool name + output and list the request to C in PROGRESS.md.
This is a priority surface (SPEC 3.5): if Phase 2's surface window exists, it may be built right after Phase 2.

Plan mode first. When done, update PROGRESS.md and stop.
```

## Phase 5 ⚑: Full window + agent mode

```
Read docs/companion/PROGRESS.md, then SPEC.md sections 1 (principle 4) and 3.4 only.

Build the full window:
- Conversation list, thread, input, markdown + code blocks, attachments.
- Character panel mirroring the shared state machine (same instance or synced, not a copy with its own logic).
- Agent mode: tool calls as collapsible steps with live status, diffs for code edits, TOOL_START/TOOL_END events, long_task after the threshold.
- Permission prompts: plain neutral text stating the exact command/path/scope, with Approve / Deny / Allow-for-this-session. No persona voice in the prompt text. Fire PERMISSION_REQUESTED/RESOLVED.
- If a task finishes while the window is unfocused, the taskbar character goes to `attention`.

KURISU: build on the existing task card, activity list and report view. The buttons need C's permission-reply
operation (SPEC.md 3.4 note); if it does not exist yet, show the exact request and open OpenCode's native prompt, and
list the reply operation as a request to C in PROGRESS.md. Opening the exact session needs a generic Sessions.open SDK
call (upstream patch). Use the repo's existing Markdown/diff components (packages/ui, packages/session-ui) through the
SDK, not new libraries.

Plan mode first. When done, update PROGRESS.md and stop.
```

## Phase 6 ⚑: Voice

```
Read docs/companion/PROGRESS.md, then SPEC.md section 3.3 only.

Build voice:
- Push-to-talk global hotkey (default on). Wake word behind a settings flag, off by default; just wire the interface plus one implementation (e.g. openWakeWord) if it's simple, otherwise stub it.
- STT and TTS behind interfaces so engines can be swapped. Recommend local vs cloud options for each, with trade-offs, and wait for my pick before installing anything.
- Lip sync: pass viseme timing to renderer.setMouth(); fall back to audio amplitude.
- Short spoken answers; long answers get a spoken summary plus the full text in the bubble.

KURISU: STT/TTS engines and workers are Developer B's; agree the audio interface with B before building, and build A's
side (capture UI, playback, lip sync, controls). Electron globalShortcut has no key-up, so "push-to-talk while held"
needs a native hook or a press-to-start/press-to-stop fallback: put the choice in the plan. Agent-mode transcripts stay
editable and need an explicit send.

Plan mode first. When done, update PROGRESS.md and stop.
```

## Phase 7: Personality layer

```
Read docs/companion/PROGRESS.md, then SPEC.md section 4 only.

Build:
- Persona pack format (persona.json schema + assets folder) and a loader with validation.
- One example original persona using placeholder art.
- Flavour dial 0–3 with per-mode defaults, applied to the system-prompt fragment and to state line templates (greeting, success, error, idle quips).
- Ensure permission prompts and error details ignore the flavour dial.

KURISU: the pack format is the existing characters/<id>/ manifest (B's schemaVersion/expressions/fallbackExpression/
prompts); extend it with B instead of adding a second format, and keep kurisu/pack.ts's rule that only files inside the
pack load. The example original persona must not reuse any existing character's name or art (SPEC.md principle 6).
Prompt application and line selection are B's; coordinate before changing generation.

When done, document the persona format in docs/companion/PERSONAS.md so teammates can make their own. Update PROGRESS.md and stop.
```

## Phase 8: Settings, accessibility, notifications

```
Read docs/companion/PROGRESS.md, then SPEC.md section 5 and the notification bullet in 3.1 only.

Build:
- Settings screen covering everything in section 5, persisted to a config file.
- Reduce-motion mode, text labels for every state (tooltip + screen-reader text), and keyboard navigation in the bubble and window.
- Assistant notifications as speech bubbles from the taskbar character, respecting DND and quiet hours.

KURISU: extend the existing KURISU settings page (kurisu/settings.tsx) and stores instead of a separate config file.
Follow the rtl-aware-development skill. Check the result with the A11y plugin and an axe pass in Storybook.

When done, update PROGRESS.md and stop.
```

## Phase 9 ⚑: Real art

```
Read docs/companion/PROGRESS.md, then SPEC.md section 6 only.

Art assets are in <path> in <format: sprite sheets / .riv / Live2D model>.
Implement the matching renderer behind the existing CharacterRenderer interface, covering every state and overlay, mouth/lip sync, reduced motion and hit area. No changes to the state machine.
Keep PlaceholderRenderer as a fallback if assets fail to load.

KURISU: assets go inside the persona pack (characters/<id>/) and load through the pack loader. Record each asset's
source and licence in the pack (SPEC.md principle 6). Rive/Live2D runtimes are new dependencies: check licence and
bundle size first and pin exact versions.

Plan mode first. When done, update PROGRESS.md and stop.
```

## Phase 9b (extra): Desktop-pet behaviours

```
Read docs/companion/PROGRESS.md, then SPEC.md section 7 (row 9b and its note) and 3.1 only.

Optional extras, in this order, each behind a setting (default on for 1-3, off for 4):
1. Drag the companion anywhere; on release it falls back to the taskbar edge with an eased "gravity" animation.
2. When bored, it sometimes walks a short way along the taskbar and back (window moves with setBounds; respects
   reduce motion, fullscreen and DND).
3. Eyes/head follow the cursor (main polls screen.getCursorScreenPoint() at a low rate only while visible).
4. Poke reactions (click on the character: annoyed/flustered short state; not while a permission is pending).
5. Stretch: sit on the title bar of the focused window (koffi EnumWindows/GetWindowRect), falling back to the taskbar
   when that window moves, minimises or closes.
New events go through the state machine (POKED, DRAGGED, DROPPED, WALK); renderers only add frames.
Tests: pure placement/physics helpers; manual guide for multi-monitor and DPI.

Plan mode first. When done, update PROGRESS.md and stop.
```

---

## Tips for saving session limit
- One phase per session, then `/clear`. PROGRESS.md is the memory between sessions.
- If a phase is running long, say: "Stop here, write what's done and what's left into PROGRESS.md." Then continue in a fresh session.
- Phases 2, 4, 4b, 5 and 6 are the big ones. If they hit the limit, split each into "core" and "edge cases".
- Phases 3, 7 and 8 can be handed to teammates in parallel once phase 1 is done.
- KURISU: keep E:\kurisu\HANDOFF.md in step with PROGRESS.md for anything outside the companion (branches, reviews, team decisions).
