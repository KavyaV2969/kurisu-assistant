# Companion UI Spec

The look-and-interaction layer of KURISU: a character you summon over whatever you are doing, who works with the coding
agent and talks with you, and whose poses always reflect the assistant's **real** state. An ambient character on the
taskbar is an optional extra on top of that.

This file is the source of truth for the companion UI. Work in the milestones at the bottom (§9), one milestone or a
clear part of one per session, and record results in `docs/companion/PROGRESS.md`. Each rule below is stated once and
applies as written; there are no later exceptions that override it.

**Context.** KURISU is a fork of the OpenCode desktop app (`KavyaV2969/kurisu-assistant`). The stack is fixed: Electron
desktop shell (`packages/desktop`), SolidJS renderer, the GUI-extension SDK (`packages/gui-extensions/src/sdk`). Companion
code lives in the KURISU extension (`packages/gui-extensions/src/kurisu/`, companion files in `kurisu/companion/`). No
React, Tauri or other UI framework. The KURISU main-side coordinator (`kurisu/main.ts`) owns execution (Developer C's
contract, `kurisu/contract.ts`) and will own character generation (Developer B). Changes to upstream OpenCode files are
generic (no KURISU ids in host code) and recorded in `docs/kurisu/upstream-patches.md`. Paths such as a local checkout or
dev-profile folder are machine-specific inputs, never assumptions.

**Owners.** A: desktop interface, presentation, packaging. B: character runtime (prompts, generation, memory, voice
engines). C: execution (submission, observation, reports, interruption).

---

## 1. Design principles

1. **Poses mean something.** Every pose maps to a real fact (working, waiting for you, finished, connection lost). Purely
   decorative animation is limited to idle.
2. **The summonable companion comes first.** Shortcut → command bar → expanded companion with large portrait and agent
   activity → hide while work continues. Everything ambient (taskbar character, system-awareness poses) is optional and
   never required to reach or use KURISU.
3. **Annoyance budget.** Idle animations are rare and subtle. Unsolicited appearances and sound are suppressed during
   fullscreen apps, quiet hours and do-not-disturb. A deliberate summon always works.
4. **Serious things stay serious.** Permission and question prompts are answered in OpenCode's own interface, with its
   own wording. KURISU shows them faithfully and opens their exact session; the character may react next to them but
   never words or answers them.
5. **Honest status.** The UI never claims more than the facts: an ended turn is "finished", not "succeeded"; text
   arriving is not speech; unknown, reconnecting and suspended work never looks idle.
6. **Art is swappable.** All rendering goes through `CharacterRenderer` (§7). Placeholder art first; a sprite renderer is
   a complete final renderer; Rive or Live2D are optional upgrades.
7. **Original or licensed characters.** Personas are built on archetypes (kuudere, genki, tsundere, ...) as persona
   packs. Any build that leaves the team ships only original characters or characters the team has written permission
   to use: no third-party character art, names or likenesses without that permission. A persona based on an existing
   character may be used in private development builds only, kept in its own pack, and replaced (or licensed) before
   distribution. The current `characters/kurisu` pack is such a private development persona; renaming it or recording
   permission is a team decision taken before packaging (§9 M5), never done silently by an implementation step. Names,
   lines and images live in the pack, never in code.

---

## 2. Presentations

KURISU has three primary presentations, all showing one shared state (§3) and one conversation/task selection (§5):

| Presentation | Purpose |
|---|---|
| **Collapsed companion** | A summonable command bar: portrait, mode, one input line, compact task and waiting status |
| **Expanded companion** | Large portrait, character dialogue, factual agent activity and task card, task selection, input |
| **Native technical view** | OpenCode's own interface on the exact session: commands, diffs, full history, permissions and questions |

The expanded companion is the full experience; there is no second, separately implemented chat application. The KURISU
side panel and Home dialog in the OpenCode window are integration surfaces that reuse the same view.

Optional ambient presentations (§6): the taskbar character with its peek card, an anchored quick bubble, and
desktop-pet behaviours.

The expanded companion looks roughly like this:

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

### 2.1 Summoning, hiding and placement

- A global shortcut (default **Ctrl+Alt+K**) and the tray icon summon the collapsed companion; the shortcut toggles it.
  Registration can fail when another app owns the shortcut: the tray tooltip says so and the tray stays a way in. The
  shortcut becomes configurable in settings.
- The companion appears centred on the display under the pointer, clamped to its work area (also after a monitor is
  removed or the DPI changes).
- The collapsed bar hides when it loses focus; the expanded companion stays until Esc or its close control.
- Esc or close always hides; hiding never interrupts execution. Whether hiding stops current speech is a voice-milestone
  decision; there is never a hidden backlog of old speech.
- Quit is different from hide: it quits the desktop app. OpenCode's background service is a separate process the app
  adopts or starts, so its sessions can keep running while KURISU stops observing until the next start (verified on the
  packaged build, 2026-11-03). In a packaged build, the character's and tray's Quit stop the service when nothing is
  working and ask when something is (keep it running, stop it, or cancel); if the service cannot say, it is left running.
  Stop interrupts the work first, because a session cut off by a dying service continues on its own at the next start.
  The process stops last, after the windows have closed, because an open window that loses the service starts a new one.

### 2.2 The native technical view

- "Technical details" opens OpenCode's interface on the shown task's session in the last focused OpenCode window and
  brings it to the front.
- Each waiting permission or question has its own "Open in OpenCode" control that opens **that request's** server and
  session, which may be a child session of the run, preserving the request's identity. If the destination is
  unavailable (server not listed, no OpenCode window), the control says so.
- KURISU never answers permissions or questions itself and never relabels OpenCode's choices (for example "allow
  always"). Custom answer controls would be a separately agreed scope change with C.
- Opening a session uses the generic SDK call `Sessions.open(server, session)` (upstream patch).

---

## 3. Character state

### 3.1 Facts, not lifecycles

The displayed pose is a **projection of separate facts**, recomputed from them; it is not a second execution lifecycle.
The facts and their owners:

- **Execution (C):** run snapshots are authoritative (status, connection, interactions, report, interruption);
  observations (turn started/ended, tool called/succeeded/failed, interaction pending/resolved) enrich the display.
  Every task, tool and request is tracked by its own id, so one tool finishing never makes the character idle while
  another runs.
- **Character (B):** generation in progress, and validated dialogue with an expression per segment.
- **Presentation (A):** text being revealed, audio actually playing, microphone capture.
- **Environment:** window visibility, user presence and input idle time, fullscreen, quiet hours/DND, CPU, memory,
  battery.

One `CharacterStateMachine` (pure TypeScript, unit-tested, no Electron or Solid imports) owns the projection. One
instance runs in the main coordinator; every window receives its view over the companion Ipc and never computes its own.
Sources call the machine directly from the coordinator; there is no separate event bus unless a real integration need
shows one is required.

### 3.2 States

| State | From | Look |
|---|---|---|
| `idle` | Nothing in progress | Neutral, occasional blink |
| `bored` | Input idle > N minutes | Looking around |
| `sleeping` | Input idle > M minutes, or late night and idle > N | Eyes closed |
| `waking` | Input while sleeping | Stretch (short) |
| `listening` | Microphone capturing | Leans in |
| `thinking` | A turn or generation in progress with nothing visible yet, a submission preparing or queued; held at least a moment so instant replies still read as work | Looks up, taps chin |
| `speaking` | **Audio actually playing** (never text arriving or a typewriter reveal) | Talking, lip sync |
| `working` | One or more tools running | Typing on a tiny laptop |
| `long_task` | `working` for more than T seconds | Sipping tea, progress hint |
| `needs_permission` | A permission waiting for the user | Looks at the user, hand raised |
| `needs_answer` | A question or form waiting for the user | Looks at the user, hand raised |
| `finished` | A turn ended normally (execution ended; **not** a claim that the goal was met) | Calm "done" pose (short) |
| `error` | A tool failed or a turn ended in an error | Flustered (short) |
| `attention` | A turn finished while the user was away | Waves until acknowledged |
| `hidden` | Fullscreen app, quiet hours or DND (ambient surfaces only) | Not rendered |

Overlays layer on the base state and stay as long as their fact lasts:

- `disconnected`: a running task's server connection is lost or reconnecting.
- `unsure`: a task's state is unknown or suspended.
- `strained`: high CPU or memory. `tired`: late night. `low_battery`: low charge while not charging.

### 3.3 Rules

- Priority, highest first: `hidden` > `needs_permission` > `needs_answer` > `error` > `listening` > `speaking` > `working`/`long_task` >
  `thinking` > `finished` > `attention` > `waking` > idle family.
- Short states (`finished`, `error`, `waking`) return on their own after their duration. A short `error` ending never
  clears a persistent problem: those are overlays (`disconnected`, `unsure`) and the task card's status.
- A failed tool flashes `error` but does not mark the task failed; the agent may recover.
- `finished` celebrates finishing, never success. Claims of success require supporting evidence (C's report and
  assessment), shown by the task card, not the pose.
- Waiting includes permissions, questions and forms. A request leaving the pending set (`resolved` or `gone`) is never
  treated as approval.
- Stopping shows requested, acknowledged and observed-ended as distinct facts (task card).
- Generation is not assumed to stream. Distinguish: generation in progress, validated dialogue available, text being
  revealed, audio playing. Only the last is `speaking`.
- `attention` clears by an explicit acknowledgement (clicking the character, opening the companion), not by a timeout.
- All thresholds (N, M, T, the least thinking time, CPU %, memory %, battery %, late-night hours) live in validated
  config in the companion store.

### 3.4 Status versus expression

Operational status (the state above) and character expression (smug, embarrassed, happy, ...) are different dimensions.
One presentation policy combines them: operational state, B's validated segment expression while dialogue is shown, an
optional ambient overlay, and actual mouth activity. Packs map these semantic cues to the assets they have, with
fallbacks; a pack is never required to provide every animation, and the expression set is not fixed forever to the
current seven. High-frequency mouth animation stays in the playback renderer; main does not broadcast amplitude samples.

---

## 4. Agent and character integration

- **Agent mode** submits through C's contract via one per-window submitter (persisted unconfirmed-submission identity,
  exact retry, explicit target: continue the shown run or start a new task). Companion windows have no app shell, so
  their submissions are forwarded through main to the last focused OpenCode window's submitter with the target chosen
  in the companion; the reply carries the run so the companion selects it. Nothing else creates submissions.
- The task card shows C's facts at once (status, configuration, waiting requests, stop state, report, observed-at when
  stale) independent of any narration. Activity lines show the tool name and outcome; richer lines ("✓ Read
  login.test.ts") need a bounded input summary in C's tool observations (requested from C).
- **Conversation (Chat) mode** uses B's conversation submission operation, which owns conversation persistence and
  request identity; the UI never calls a lower-level generation operation directly to bypass it.
- API names that are proposals are marked as such until they exist on a merged branch; record the branch and commit
  when an API is verified.
- Agent mode keeps working when B's provider is unavailable; factual execution never depends on narration.

---

## 5. Shared ownership across windows

| Concern | Owner |
|---|---|
| Character state projection | The machine in the main coordinator |
| Selected task/run | Per window, set on purpose (confirmed submission, user choice); replies carry the run id |
| Chat conversation | B's conversation id (once B's operations land) |
| Draft | Per window |
| Unconfirmed submission | One app-wide record (`Store.global` is one value for the whole app, not per window); retry repeats it exactly |
| Foreground speech playback | One owner at a time (voice milestone) |
| Microphone capture | One owner at a time (voice milestone) |
| Generation cancellation and stale results | Keyed by conversation/run, request and pack/config revision; late results never change a newly selected task or character |
| Notifications and attention acknowledgement | Main; the tray shows waiting requests even when every window is hidden |

Events and replies carry the identities they concern (run, submission, request, generation, revision). Tests cover a
send followed by a surface switch, two surfaces sending, and a retry after a lost answer from another window.

---

## 6. Optional ambient presentations

### 6.1 Taskbar character

- A small transparent, frameless, topmost window just above the taskbar (Windows has no API to draw on the taskbar),
  in the corner by the notification area; never focus-stealing.
- Clicks pass through everywhere except the character's own element; the interactive area includes any menu or card
  it opens.
- Placement handles taskbar edges, multiple monitors, DPI and resolution changes. An auto-hidden taskbar takes no work
  area, so its edge cannot be read from the work area: the character assumes the bottom edge with an offset (a known
  limit; detecting the real edge or a setting may replace it).
- Resting the pointer shows a peek card (state, the shown task's status, waiting requests); clicking acknowledges and
  summons the collapsed companion; right-click opens a menu (open, do not disturb, settings, hide, quit).
- It hides during fullscreen apps, quiet hours and DND. Detection uses Windows' notification state, which reports
  whether notifications are appropriate (busy fullscreen app, D3D fullscreen, presentation mode), not which app or
  display is fullscreen; those cases are what is suppressed.

### 6.2 Quick bubble

A small popover anchored to the taskbar character for a quick message, sharing the companion's conversation. Optional;
the collapsed companion already covers quick input.

### 6.3 Desktop-pet behaviours

Optional, inspired by 2D desktop mascots: drag and drop with gravity back to the taskbar, idle walking along it, eyes
following the cursor, poke reactions, and as a stretch, sitting on the focused window's title bar. Being partly hidden
behind other windows is out of scope (not supported for a topmost transparent window). Behaviours add events and
renderer variants; the machine stays the owner.

### 6.4 Selected text and attachments (later, opt-in)

- Start with ordinary paste.
- "Select text + hotkey" would simulate a copy (Ctrl+C), which can affect the foreground app, does not preserve every
  clipboard format when restoring, and can overwrite something copied meanwhile. It is an explicit, optional action,
  off by default, with failure handling and a documented clipboard policy, after the core milestones.
- File drops need a contract first (types, sizes, content or reference, which provider receives it, remote
  environments). Dropping prepares context and never submits automatically; a local path pasted into the prompt is not
  an attachment.

---

## 7. Renderer interface

```
CharacterRenderer
  setState(state, overlays[])
  setMouth(visemeOrAmplitude)
  setReducedMotion(bool)
  getHitArea() -> region
  dispose()
```

Renderers are SolidJS components implementing this interface in `kurisu/companion/`.

1. `PlaceholderRenderer`: tinted circle, emoji per state, mouth bar and a visible text label (built). Overlays are named in the hover text and for screen readers. A status dot on the portrait replaces the emoji badges (on request, 2026-11-03), in every window that shows the character: green available (idle, finished, attention, waking), red busy (working, thinking, listening, speaking, waiting on the user, error), orange away (bored, sleeping).
2. `SpriteRenderer`: sprite sheets or animated WebP/APNG per state plus mouth frames, loaded through the pack loader
   (`kurisu/pack.ts`, files inside the pack only). This is a complete final renderer and the default target for real art.
3. Optional: `RiveRenderer` or `Live2DRenderer`. Live2D's Cubism Core runtime is proprietary, free only under a revenue
   limit and likely not redistributable in this repo; Rive and Live2D are new dependencies whose licence and size are
   checked and versions pinned before adding. No frames from other products or official character art (principle 7).

GIF is acceptable for prototypes but has hard 1-bit transparency edges.

---

## 8. Settings, accessibility and resources

**Settings** (the KURISU settings page; values main needs live in `Store.main`):

- Character: persona pack, flavour dial, independent character provider/model.
- Execution: provider/model, workspace and backend for future runs.
- Presentation: Silent, VN and Full Voice; reveal speed; mute; volume.
- Companion: summon shortcut, taskbar character on/off, DND, quiet hours, thresholds.
- Voice: microphone device, TTS voice, push-to-talk key, wake word (opt-in).
- History: character chat history versus execution history, and B's memory controls.
- Separate actions: Stop audio, Stop response, Interrupt task.

**Accessibility starts with the first window**, not at the end: every state has a text label (visible and for screen
readers), so nothing is conveyed by animation alone; every control is reachable by keyboard; reduce motion follows the
system and has an explicit setting; no invisible rectangle blocks input.

**Resources:** idle polling is cheap and only runs while an ambient window is open; the renderer animates nothing in the
idle family, and hidden windows are throttled. Measure idle CPU and memory per milestone (packaged builds where
possible).

### 8.1 Windows behaviour and limits

| Need | Approach and limit |
|---|---|
| Battery level | Electron reports battery vs mains only; the level comes from Windows (`GetSystemPowerStatus` through the FFI helper). Desktops and unknown levels show no battery |
| Fullscreen | Windows' notification state (§6.1); reports appropriateness, not the exact app or display |
| Global shortcut | Can fail when another app owns it; shown in the tray, tray remains |
| Topmost windows | Applied explicitly (the constructor option alone did not keep a transparent window topmost); the `screen-saver` level is not used without a demonstrated need |
| Display for the companion | The display under the pointer |
| Auto-hidden taskbar edge | Not readable from the work area; bottom-edge fallback |
| Native helpers | `koffi` (prebuilt FFI), loaded lazily with a no-op fallback; everything works without it except fullscreen hiding and battery level |

---

## 9. Milestones

Each milestone has an exit condition with recorded evidence in `PROGRESS.md`. Status as of 2026-11-03.

| # | Milestone | Deliverable and exit condition | Status |
|---|---|---|---|
| M0 | Reconcile contracts and scope | Record actual A/B/C branches and commits, verified APIs, ownership (§5), window model (§2), deferred features | Partly: plan and progress recorded; B/C branch state to re-check at each milestone |
| M1 | Summonable shell | Shortcut and tray open the collapsed/expanded companion; large portrait placeholder; Esc hides; focus and monitor recovery | Built and verified live (companion Phase 4b-1/4b-2) |
| M2 | Usable Agent interface | Real C submission from the companion, factual activity and report, explicit configuration, interruption, exact native session for each waiting request; works with B unavailable | Built; live check of every request type pending |
| M3 | Character integration | B's validated Chat and narration through B's conversation operation, status/expression policy (§3.4), independent model settings, shared selection, one playback owner | Partly: `dev2` is merged; expression policy is a stand-in and exit evidence is not recorded |
| M4 | Daily-use controls and lifecycle | Task/history selection, settings (§8), pack switching, accessibility pass, reload/reconnect, sleep/lock, stale-result handling | Built and verified live; on `developer-a1-m4`, not yet on main |
| M5 | Packaged Windows prototype | Distinct identity, profile and protocol; deliberate updater policy; pinned backend; launch without a development terminal; resource measurements; persona/distribution decision (principle 7) | Partly: `kurisu:build` checked (identity, profile, no updater, no terminal, measurements, Quit); open: persona decision, installer, running beside OpenCode, Quit wording |
| M6 | Voice | B's engines with A's capture and playback controls; editable Agent transcript with explicit send; cancellation and device-loss tests | Not started |
| Optional | Ambient extras | Taskbar character and peek (built), system awareness (built), quick bubble, selected text, wake word, desktop-pet behaviours, Rive/Live2D | As listed |

Combined scenarios each milestone must keep passing:

- Summon from another application, submit, hide, and restore the same run.
- Switch surfaces during a lost acknowledgement without creating a fresh submission.
- Receive a permission or child-session question while hidden and open its exact native destination.
- Lose B's provider while factual execution remains usable.
- Switch task, pack or presentation while generation or audio is pending; discard stale results.
- Reconnect or reload without resubmitting, replaying old speech or inventing completion.
- Unplug a monitor, change DPI, meet a shortcut conflict, and still regain access.
- Run the packaged build beside ordinary OpenCode without profile, protocol or updater collisions.

Developer A's task list stays the responsibility checklist; `PROGRESS.md` maps each of its items to a milestone, a
dependency or an explicit deferral. Native Claude execution and additional environments stay separately assigned future
work, not prerequisites for closing the OpenCode companion work.
