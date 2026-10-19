# Decision: the browser rule added by the native session view

Status: option A accepted for the execution-module closeout on 19 October 2026 and implemented inside the bridge.

## Problem

Opening a session in the desktop's native session view appends `{ action: "browser", resource: "*", effect: "allow" }`
to that session's permissions (`evidence/interruption-reports/smoke.json`, `compatibility.md`). Before closeout, the
bridge compared permissions exactly, reported `divergent-configuration`, and retained that block. Permission and
question decisions are made in the native view, so handoff prevented continuation and KURISU interruption.

## The writer

The rule is written by upstream's browser plugin, not by the session screen or a KURISU file. Chain, confirmed by
reading code:

1. Window: the browser extension attaches the routed session as soon as its server is compatible
   (`packages/gui-extensions/src/browser/model.ts:310-317`, wake at `:302`). Any session view on the desktop does this.
2. Desktop main: the pane calls the plugin RPC `attach` (`packages/gui-extensions/src/browser/pane.ts:284`).
3. Server: `attach` acquires `grant` (`packages/plugin-browser/src/connection.ts:101`), which reads the session and
   appends the allow rule through the plugin context's `session.update` (`connection.ts:30-40`, write at `:34-36`).
   That reaches `Session.setPermissions` via `packages/core/src/plugin/host.ts:579`, not the HTTP handler at
   `packages/server/src/handlers/session.ts:278`; the resulting `session.permissions` event is what the observer
   reconciles on (`execution/observer.ts:1026`).

Why it exists: the plugin denies `browser` for every agent (`connection.ts:26-28`) and lifts that per session while a
desktop browser is attached. Session rules are merged after agent rules (`packages/core/src/permission.ts:162`) and the
last match wins, so the rule affects only the `browser` action.

Lifetime: the release removes one matching rule when the attachment ends (`connection.ts:41-52`): its shell tab closes,
it is replaced, the session is deleted or moved, or the plugin shuts down. Switching to another session does not end
it. If the service dies first, the release never runs and the rule stays stored until a later attachment's release
removes it.

## Options

**A (chosen). Tolerate this one rule without adopting it.** Match requested rules in order and skip only extra observed
`browser`/`*`/`allow` copies; keep reporting the full observed permissions. Requested grants cannot disappear and no
other rule can be ignored. Bridge-local, no upstream patch. Cost: a KURISU
run may use the desktop browser tool without asking while its session is open in the desktop. That is upstream's
intended behaviour for any session and widens nothing else. It can override a requested browser deny/ask, and a stored
grant surviving a crash is accepted. The public surface does not identify the rule's writer: the exception recognises
the exact rule shape. The allow-list is one named rule, not "additive rules".

**B. Hand off without opening the session view.** Not viable. The handoff exists so the user decides permissions and
questions in the native view, which attaches the browser. The user can open the session from the sidebar at any time,
so KURISU cannot prevent the write.

**C. Patch the writer.** Make the plugin grant the browser in memory per attachment instead of storing a session rule,
recorded in `upstream-patches.md`. Also removes the stray rule after a crash. Cost: a behavioural patch in upstream's
server plugin to carry through every upstream merge, and the grant no longer appears in the session's stored
permissions.

Rejected: adding the rule to KURISU's requested permissions (diverges whenever no desktop is attached), and lifting a
block when the configuration matches again (the rule stays while the shell tab is open, which is the whole handoff).

## Recovery and verification

The shared association boundary applies the exception to preparation, reconciliation, dispatch and interruption.
An older permissions-only block may lift only after a current, complete, unchanged reconciliation verifies the original
session and requested configuration, still sees an extra grant and finds no external activity. If the grant has gone,
there is insufficient evidence to explain the old block; reopen the native view and reconcile. Other blocks stay.
KURISU records only its local preparation change; revalidation never submits, resumes or rewrites native permissions.

Focused HTTP/SSE regressions cover exact extra grants, replacement copies, requested browser rules, other changes,
native-view stop/continuation/reload, and conservative recovery. Closeout results and fresh isolated evidence are in
[acceptance.md](acceptance.md) and [compatibility.md](compatibility.md).
