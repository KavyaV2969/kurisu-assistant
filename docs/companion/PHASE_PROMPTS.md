# Milestone prompts for Claude Code

One prompt per session: start a fresh session, paste the repo rules block and ONE milestone prompt, and let it finish.
Each prompt names the spec sections it needs and ends by updating `docs/companion/PROGRESS.md`, so the next session picks
up from there. Every instruction below is meant literally; none is overridden later. Milestones follow `SPEC.md` §9.

## Repo rules (paste above every prompt)

```
Repo: KURISU (a fork of the OpenCode desktop app, KavyaV2969/kurisu-assistant). Paths below are environment inputs:
  $REPO      the local checkout
  $BUN_BIN   a folder containing the pinned Bun 1.4.2
  $DEV_ROOT  an isolated development profile folder (it needs a Documents subfolder)
Stack is fixed: Electron (packages/desktop), SolidJS, GUI-extension SDK (packages/gui-extensions/src/sdk). No React or Tauri.
Companion code goes in packages/gui-extensions/src/kurisu/companion/ (one flat folder; import the SDK as
../../sdk/<module>). Follow packages/gui-extensions/AGENTS.md: no createEffect, no module state (not even a module-level
Set), lazy heavy UI, every Ipc action handles "inactive".
Shared files (kurisu/contract.ts, kurisu/main.ts, kurisu/index.ts) are coordinated with B (character) and C (execution).
Upstream OpenCode changes are generic and recorded in docs/kurisu/upstream-patches.md with their tests.
Shell on Windows (Git Bash): export PATH="$BUN_BIN:$PATH" NODE_OPTIONS=--experimental-strip-types
Run the app: KURISU_DEV_ROOT="$DEV_ROOT" bun run kurisu:dev --mock (stop any previous instance first).
Before finishing, all of: packages/gui-extensions `bun run typecheck` and `bun test`; root `bun run lint:changed origin/main`
AND the full `bun run lint` (it adds the GUI-extension rules lint:changed skips); root `bun run typecheck`.
Component tests (packages/app `bun run test:components`) need a fresh Storybook: stop any old one on port 6006 first.
Read the repo skills (.opencode/skills/unit-tests, component-tests, app-e2e-tests, rtl-aware-development) before
writing that kind of test or layout. Do not commit or push unless asked. Character names and art stay in
characters/<id>/ (SPEC principle 7).
```

---

## M0: Reconcile contracts and scope (read-only first)

```
Read docs/companion/PROGRESS.md, then SPEC.md §4, §5 and §9.

1. git fetch; list the A/B/C branches and their latest commits. For B's and C's branches, record which operations
   exist and their exact names (mark anything else "proposed").
2. Update PROGRESS.md: verified APIs with branch and commit, the ownership table from SPEC §5 with any gaps found, and
   the mapping of every item in Developer A's task list to a milestone, a dependency or an explicit deferral.
3. List the questions for B and C (for example C's tool-input summary, B's conversation submission operation).
Change no code. Stop.
```

## M1: Summonable shell

Built and verified (PROGRESS.md "Phase 4b-1 result", "Phase 4b-2 result"). Re-run its checks when touching the
companion window: shortcut and tray summon, Esc hides, collapsed bar hides on blur, expanded stays, centring on the
display under the pointer, shortcut conflict shown in the tray.

## M2: Usable Agent interface (finish and verify)

```
Read docs/companion/PROGRESS.md, then SPEC.md §2.2, §3 and §4.

Verify and close the gaps, with recorded evidence:
- Submit from the collapsed and expanded companion (continue and new task); interrupt; read the report.
- A permission and a question from a child session while the companion is hidden: the tray shows them waiting; on
  reopening they are visible; "Open in OpenCode" opens that exact session; a request resolved elsewhere disappears.
- With B unavailable, everything above still works.
- A lost acknowledgement followed by a surface switch retries the same submission (no new task).
Add tests where a path is not covered. Plan first if anything needs more than small fixes. Update PROGRESS.md and stop.
```

## M3: Character integration

```
Read docs/companion/PROGRESS.md, then SPEC.md §3.4, §4 and §5. Requires B's branch to be merged or rebased onto.

- Chat mode sends through B's conversation submission operation (it owns conversation persistence and request
  identity); never call a lower-level generation operation directly.
- Map B's facts into the machine as distinct facts: generation in progress (thinking), validated dialogue available,
  text revealed by A's typewriter (presentation only). None of these is `speaking`.
- Implement the status/expression policy (SPEC §3.4): operational state plus B's segment expression plus ambient
  overlay; packs map cues to their assets with fallbacks.
- Independent character provider/model setting, shared conversation/task selection across windows, stale-result
  handling keyed by conversation, request and pack/config revision.
- Align the pack manifest with B's schema (schemaVersion, fallbackExpression) in the loader.
Plan first and wait for approval. When done, update PROGRESS.md and stop.
```

## M4: Daily-use controls and lifecycle

```
Read docs/companion/PROGRESS.md, then SPEC.md §5 and §8.

- Task and history selection in the expanded companion (pick an earlier run; character chat history separate from
  execution history).
- Settings page items from SPEC §8 that exist so far (shortcut, taskbar character, DND, quiet hours, thresholds,
  presentation modes, separate Stop audio / Stop response / Interrupt task).
- Accessibility pass on every companion window: keyboard access to every control, labels, reduce motion setting.
- Lifecycle: reload and reconnect without resubmitting or replaying speech; system sleep/lock and resume; monitor
  removal and DPI change recovery for every companion window.
Plan first. When done, update PROGRESS.md and stop.
```

## M5: Packaged Windows prototype

```
Read docs/companion/PROGRESS.md, then SPEC.md §1 principle 7 and §9 M5, and docs/kurisu/desktop-shell-notes.md.

- Distinct app identity, profile and protocol so the build runs beside ordinary OpenCode without collisions.
- A deliberate updater policy (off or KURISU's own feed) and a pinned backend.
- Launch without a development terminal; native helper (koffi) shipped with its platform binary.
- Verify what Quit does to running work (SPEC §2.1) and state it accurately in the UI.
- Measure idle CPU and memory of the packaged build.
- Before anything leaves the team: the persona/distribution decision (principle 7) is recorded by the team.
Plan first. When done, update PROGRESS.md and stop.
```

## M6: Voice

```
Read docs/companion/PROGRESS.md, then SPEC.md §3.2 (speaking), §5 and §8.

- B owns STT/TTS engines and workers; agree the audio contract with B first and record it.
- A: capture UI and one microphone owner; playback with one foreground owner; `speaking` only while audio plays;
  mouth animation in the playback renderer (visemes or amplitude), never broadcast from main.
- Push-to-talk: Electron's global shortcut has no key-up; use a native hook or press-to-start/press-to-stop, decided
  in the plan. Wake word is opt-in.
- In Agent mode the transcript is editable and needs an explicit send; a transcript never answers a permission.
- Tests: cancellation, device loss, hiding during speech (no backlog of old speech).
Plan first. When done, update PROGRESS.md and stop.
```

---

## Optional extras (only when asked)

Each one: read PROGRESS.md and the named spec section, plan first, update PROGRESS.md and stop.

- **Quick bubble** (SPEC §6.2): popover anchored to the taskbar character, sharing the companion's conversation.
- **Selected text and attachments** (SPEC §6.4): explicit opt-in action, off by default, documented clipboard policy;
  file drops only after a contract for types, sizes and providers exists; dropping never submits.
- **Desktop-pet behaviours** (SPEC §6.3): drag and drop with gravity, idle walking, cursor following, poke reactions;
  stretch: sit on the focused window's title bar.
- **Real art** (SPEC §7): `SpriteRenderer` from assets in the persona pack with recorded source and licence; keep the
  placeholder as fallback. Rive or Live2D only after a licence and size check with the team.
