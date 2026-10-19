# Developer A status

Desktop interface, presentation and packaging, checked against `KURISU-Developer-A-Tasks.md` on 19 October 2026.
All changes are uncommitted on top of `origin/main` at `b33f2c35c9` (durable submission merged).

Legend: **done** · **partial** (what is missing is listed) · **needs B** / **needs C** · **not started**.

## Checks run

| Check | Result |
|---|---|
| `bun run check` (lint and every package's typecheck) | 35/35 tasks pass |
| `bun test src/kurisu` in `packages/gui-extensions` | 171 pass, 0 fail (C's suites plus A's) |
| `bun run lint:changed origin/main`, gui-extensions ast-grep rules | clean |
| Isolated app, `bun run kurisu:dev --mock` | verified flows listed per task below |

Windows notes: `lint:changed` needs `NODE_OPTIONS=--experimental-strip-types` on Node below 22.18, and `@opencode/app`
typecheck needs the documented `custom-elements.d.ts` workaround from `dev-isolation.md` (applied locally with
`--skip-worktree`, never committed).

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

1. After a renderer reload, a run that was interrupted (card showed "Interrupted · The stop was observed") is
   reported with `interruption` absent and `execution.end.kind: "completed"`; reconcile returns the same. Either the
   interruption record is not restored or the end reason is re-derived on restore.
2. `@opencode/schema` `AbsolutePath` is a brand only; it accepts `game`. A validates the workspace itself before
   submitting; C may want the same check in `RunConfiguration`.
3. `config.get` returns the location's config sources (documents, lowest to highest priority), not a merged object. A
   resolves the model and agent as core's `Config.latest` does and sends no run permissions, because config
   permissions already apply to every agent natively.

## Needs a team decision

- A generic SDK call to open a session by server and id (for "open this request" and "open the run").
- Ownership of `kurisu/contract.ts` additions for A's future needs (B's dialogue and speech payloads).
- KURISU identity, updater and error-reporting policy before packaging (A11).
