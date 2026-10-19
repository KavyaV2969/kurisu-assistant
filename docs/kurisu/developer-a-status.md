# Developer A status

Desktop interface, presentation and packaging, checked against `KURISU-Developer-A-Tasks.md` on 19 October 2026.
Branch `developer-a1-v1` on top of `origin/main` at `b33f2c35c9` (durable submission merged). Updated after the
review of `056ebd4dce`; the review fixes below are not yet committed.

Legend: **done** · **partial** (what is missing is listed) · **needs B** / **needs C** · **not started**.

## Checks run

| Check | Result |
|---|---|
| `bun run check` (lint and every package's typecheck) | 35/35 tasks pass |
| `bun test src/kurisu` in `packages/gui-extensions` | 177 pass, 0 fail (C's suites plus A's) |
| `bun run lint:changed origin/main`, gui-extensions ast-grep rules | clean |
| Isolated app, `bun run kurisu:dev --mock` | verified flows listed per task below |

Windows notes: `lint:changed` needs `NODE_OPTIONS=--experimental-strip-types` on Node below 22.18, and `@opencode/app`
typecheck needs the documented `custom-elements.d.ts` workaround from `dev-isolation.md` (applied locally with
`--skip-worktree`, never committed).

## Review fixes (after `056ebd4dce`)

| Finding | Fix | Regression test (`agent.test.ts`) |
|---|---|---|
| An older task's fresh snapshot could replace the current task (`supersedes` compared `at` across runs) | `runs.ts` tracks one explicitly selected run; snapshots of other runs are cached, never shown on their own; the selection changes only after a confirmed submission (`select(reply.run)`) or a deliberate pick. The initial selection reads every `listRuns` page (`next`) and takes the most recently created run. | "a newer snapshot of another run never replaces the selected run"; "the initial selection is the most recently created run across every page" |
| Retry identity was lost when the view closed and reopened | The unconfirmed submission (text and exact request: key and original target) is stored (`pending` store, survives remount and reload) before the call and cleared only when the coordinator answers. Sending the same text repeats that exact request even if the controls changed; different text waits until the user sends it again or discards it (banner). The stop key moved to window state. | "after a lost reply and a remount, the same text repeats the exact original request and target"; "different text while a submission is unconfirmed waits" |
| A previous submission's report could stay under the next submission | The opened report and its late answers are bound to run and submission (`openedFor`); version comparison only within the same submission (`latestVersion`). | "an opened report is shown only for the same run and submission"; "versions compare only within the same submission's report" |

## Tasks

| Task | State | Evidence and gaps |
|---|---|---|
| A1 Usable view | done | Titlebar pill opens a dialog on Home and drafts (no session created) and toggles the side panel in a session; loading, unavailable, reconnecting, error, empty and generating states; lazy view behind Suspense; stories in `view.stories.tsx`. |
| A2 Character assets | partial | `pack.ts` validates the manifest, accepts only files inside `characters/kurisu/`, falls back to the pack fallback then the initial (unit tests); portrait follows the revealing segment's expression (Storybook). Missing: no PNGs in the pack; manifest fields not yet agreed with B; pack switching waits for B's selection. |
| A3 Input routing | partial | Mode always visible; Agent submits through C's `submit` with a `submissionKey` reused for identical retries; configuration (backend, model, agent, workspace, environment) shown before sending; Continue/New task; double Enter yields one run (verified); withheld and rejected reasons explained; draft kept across dialog/panel (verified) and never sent after reload (verified). Needs B: Conversation sending. |
| A4 Dialogue and facts | partial | Task card reads only C's snapshot; ended turns say the goal was not checked; unknown/disconnected show last-seen time; report view separates agent summary, tools, changes, verification (empty says so), open items, residual work and gaps, with version and a newer-version notice (verified); history paged 50 at a time (`recent`, unit tests). Missing: links to native tool activity (no SDK route). Needs C: Claude backend. |
| A5 Approvals | partial | Pending permissions/questions listed with exact action, resources and session; answered only in OpenCode's native prompt; gone/resolved requests not listed; titlebar shows "Kurisu · N waiting" while closed (verified); rows keep identity across snapshots (verified, unit test). Missing: open the exact session (needs a generic SDK navigation API). |
| A6 Presentation | partial | Silent and Visual Novel: typewriter capped at 8 s, Show all, instant cue, Mute, volume, per-mode defaults, switching mid-reveal stops sound without regenerating (Storybook). Needs B: Full Voice (falls back to VN visibly). |
| A7 Voice and microphone | needs B | Speech services not available. |
| A8 Compact desktop | not started | Investigation in `desktop-shell-notes.md` (tray and global shortcut can live in `kurisu/main.ts`; hide-on-close and compact route need a reviewed host patch). |
| A9 Commands and settings | partial | KURISU input reads `/chat`, `/agent`, `/presentation`, `/settings`, `/help`; other defined commands answer that they are not connected; nothing registered in the native composer (no clash with its `/agent`, `/model`); palette commands; Stop audio and Stop task; Settings → KURISU presentation page. Needs B: character model, voice, pack, memory, chat history. |
| A10 Lifecycle and accessibility | partial | No competing execution state; content kept while main is away; reload replays no sound and sends nothing; reduced motion; accessible names; screen readers get each reply once and each request once; paths and commands isolated for right-to-left text; no physical left/right CSS. Missing: cross-window audio ownership (main side), sleep/lock coordination, a contrast and high-DPI pass on real hardware. |
| A11 Packaging | not started | Findings in `desktop-shell-notes.md`; needs team decisions on identity and updater. |

## Findings for C (execution)

1. Retracted: the earlier report that an interrupted run reads as completed after a reload. Retested with exact
   identities (run `krn_35d2dd1c…`, submission `ksb_488b3705…`): before and after a reload the run keeps
   `interruption` (acknowledged, ending observed) and `end: interrupted`, and the card shows it. The earlier
   observation compared different runs, consistent with the run-selection defect fixed above.
2. `@opencode/schema` `AbsolutePath` is a brand only; it accepts `game`. A validates the workspace before
   submitting, but renderer-only validation does not cover every Ipc caller: the check belongs at C's request
   boundary (`RunConfiguration`).
3. `config.get` returns the location's config sources (documents, lowest to highest priority), not a merged object. A
   resolves the model and agent as core's `Config.latest` does and sends no run permissions, because config
   permissions already apply to every agent natively.

## Remaining interface work (from the review)

| Area | Remaining |
|---|---|
| Native approval navigation | A control that opens the exact server/session of a request (tasks started from Home, child-session questions); needs a generic SDK navigation call. |
| Activity and task history | An activity browser (`getActivity`) and task/run selection (`listRuns`, `select`); `/tasks` and `/history` are placeholders. |
| Execution selection | Explicit project and model choice for new tasks; `/project` and `/model` are placeholders. |
| Compact desktop | Command bar, tray, global shortcut, hide on close, `kurisu` invocation. |
| Packaging | Distinct identity, updater policy, verified Windows package. |
| Lifecycle and accessibility | Cross-window audio ownership, sleep/lock, real contrast and DPI validation. |
| Replaceable characters | Expression ids are fixed to Kurisu's seven and only `characters/kurisu` is bundled; agree the pack and dialogue contract with B (B's `dev2` manifest uses `schemaVersion` and `fallbackExpression`). |

## Needs a team decision

- A generic SDK call to open a session by server and id (for "open this request" and "open the run").
- Ownership of `kurisu/contract.ts` additions for A's future needs (B's dialogue and speech payloads).
- KURISU identity, updater and error-reporting policy before packaging (A11).
