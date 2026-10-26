# Execution trace and recovery semantics (Milestone 1)

Implementation reference for the KURISU execution bridge. It traces OpenCode's public path from a client call to Core,
records which identities, events and snapshots a bridge can rely on, and reports the recovery investigation that
explains why the baseline's denied session resumed after a restart.

- **Source**: commit `dd6be3d4f3` (`main`, OpenCode `v2.0.32` plus the KURISU scaffold). Links below are relative to
  this file and point at that tree.
- **Observed**: 18 October 2026, Windows 11, isolated service started only through `bun run kurisu:dev --mock` with a
  fresh disposable profile. Evidence: [`evidence/execution-recovery/`](evidence/execution-recovery/README.md).
- **Labels used below**: *source* means read from code, *test* means established by an existing upstream test that I
  ran, *observed* means seen on the public wire or in the isolated profile in this milestone. The
  [baseline](baseline.md) results are earlier observations and are cited, not repeated.

Private Core and app internals are cited only to explain behaviour. The bridge must not import them.

## Summary

1. **The denial anomaly is explained and reproduced.** A permission rejection without a feedback message makes the
   runner end the step with `Effect.interrupt`. That interruption carries no reason, so execution settlement classifies
   it as `shutdown`, keeps the write-ahead recovery claim, and writes no idle marker. The next service start resumes the
   session with a synthetic "server restarted" notice and a new model step. Observed twice (S1, S1b); the explicit
   `session.interrupt` path is classified `user` and is not resumed (S2). This is an upstream defect in the baseline;
   the narrow fix is now integrated in KURISU (see [Fix](#fix-integrated-in-kurisu)).
2. **The durable session log is not available on the managed service.** `session.log` returns only the `log.synced`
   watermark. The CLI service never enables `Bus` payload persistence, so the `event` table stays empty while sequence
   numbers advance. Gap recovery must use snapshots (session, messages, inbox, pending requests), not log replay.
3. **Interaction dispositions are not durable and are sometimes not published.** Permission and form requests live in
   process memory. A request abandoned by `session.interrupt` or by process death disappears without a
   `permission.replied` event.
4. **Recovery begins before anyone can listen.** After a restart, the first recovery events (the synthetic notice and
   `execution.started`) were committed before the HTTP server accepted subscribers. A bridge sees the tail of a resumed
   busy period, not its start.
5. **Admission identity is solid; execution identity does not exist.** A caller-chosen prompt ID is reconciled on
   retry (pending or delivered, first payload wins, cross-session and cross-type reuse rejected). Execution events carry
   only a session ID, and a retry of an already delivered prompt still produced an empty `started`/`succeeded` busy
   period.

## 1. Native execution call path

### Endpoint and authentication

| Concern | Path |
|---|---|
| Main-process endpoint | `ctx.serverEndpoints.get(id)` ([`ServerEndpoints`](../../packages/gui-extensions/src/sdk/main.ts#L160)) is implemented by the host's [`server`](../../packages/desktop/src/main/extension/host.ts#L223) function. For `"sidecar"` it reads [`SidecarCredentials.get()`](../../packages/desktop/src/main/service/sidecar-credentials.ts) at call time and returns `{ url, headers.authorization, local: true }`, or `undefined` until the background service has connected once. For another id it searches the server lists that windows reported through `ExtensionConfigure` ([`configure`](../../packages/desktop/src/main/extension/index.ts#L126)), most recent window first, dropping closed windows; `undefined` when no open window lists it |
| Credential changes | The desktop's [`BackgroundService`](../../packages/desktop/src/main/service/background-service.ts) calls `SidecarCredentials.set` on the initial connection and on every reconnect ([line 89](../../packages/desktop/src/main/service/background-service.ts#L89)), so a fresh `get()` returns the current URL and credential. A cached `ServerEndpoint` object does not change. The service password comes from the service config when present ([`server-process.ts`](../../packages/cli/src/server-process.ts#L88)); the isolated profile has one, so it was stable across the observed respawn, but the PID, registration and version changed |
| Renderer | `ServerRef.client` and `ServerRef.data` ([`host-apis.ts`](../../packages/gui-extensions/src/sdk/host-apis.ts#L23)). The renderer never holds the sidecar credential; the main process adds it per request |
| Respawn | Observed: killing only the isolated service made the launcher-started desktop start a new one in about 5 s (`reason: 'missing'`), with the same port and profile. So "the service restarted" can happen without the desktop restarting |

### Client → Protocol → Server → Core

The promise client ([`OpenCode.make`](../../packages/client/src/promise/client.ts)) wraps the generated client and
replaces `event` with a shared subscription ([`SharedEvents`](../../packages/client/src/shared-events.ts)). Routes are
declared in [`protocol/src/groups/session.ts`](../../packages/protocol/src/groups/session.ts), handled in
[`server/src/handlers/session.ts`](../../packages/server/src/handlers/session.ts) and
[`permission.ts`](../../packages/server/src/handlers/permission.ts), and delegate to Core
[`Session`](../../packages/core/src/session.ts) and its per-session handle
[`session/session.ts`](../../packages/core/src/session/session.ts).

| Concern | Public call | Server → Core | Semantics (source unless marked) |
|---|---|---|---|
| Creation | `session.create({ id?, location?, parentID?, agent?, model?, permissions?, metadata?, title? })` | [`session.create`](../../packages/server/src/handlers/session.ts#L126) → [`Session.create`](../../packages/core/src/session.ts#L262) | A reused session ID returns the existing session and ignores every other field ([line 265](../../packages/core/src/session.ts#L265)): first creation wins, including permissions. Missing `location` falls back to the service's working directory, which is the service home in service mode, so always pass it. Children inherit location, metadata and permissions from the parent. Publishes durable `session.created` |
| Continuation | `session.switchAgent`, `session.switchModel`, `session.update` (permissions, metadata), `session.move` | `Session.switchAgent/switchModel/setPermissions/move` | Placement is `location` (directory, optional workspace); configuration is `agent`, `model`, `permissions`. Changes publish durable `session.agent.selected` (with `previous`), `session.model.selected`, `session.permissions`, `session.moved`. Agent and model are re-read at each step ([`SessionContext.select`](../../packages/core/src/session/context.ts)), so a change applies from the next step, not to a step already running. A move is admitted as inbox control work and applied at a safe boundary |
| Admission | `session.prompt({ sessionID, id?, text, files?, agents?, skills?, metadata?, delivery?, resume? })` → `SessionInboxUser` | [`session.prompt`](../../packages/server/src/handlers/session.ts#L308) → [`Session.prompt`](../../packages/core/src/session/session.ts#L145) → [`SessionInbox.reconcile/admit`](../../packages/core/src/session/inbox.ts#L155) | Returns the admitted inbox item, not a reply. New input publishes durable `session.inbox.enqueued`, whose projection inserts one `session_inbox` row. Then `execution.wake(sessionID)` unless `resume: false` ([line 174](../../packages/core/src/session/session.ts#L174)). The wake runs for a reconciled retry as well |
| Delivery | none (runner-internal) | [`SessionInbox.promote`](../../packages/core/src/session/inbox.ts#L496) inside [`SessionRunner.drain`](../../packages/core/src/session/runner/llm.ts#L57) | At a safe step boundary the runner publishes durable `session.inbox.delivered` per promoted item; its projection deletes the inbox row and inserts the visible user message with the same ID in one transaction. Steers deliver at the next boundary; a queued item waits for an idle boundary |
| Activity | `event.subscribe()` | [`EventHandler`](../../packages/server/src/handlers/event.ts#L11) → [`EventFeed`](../../packages/server/src/event-feed.ts) → `Bus.listen` | See [event matrix](#2-event-matrix) |
| Interactions | `permission.list/get/reply`, `permission.request.list`, `session.form.list/get/reply/cancel`, `form.list` | [`permission.ts` handlers](../../packages/server/src/handlers/permission.ts#L60) → [`Permission`](../../packages/core/src/permission.ts) ; [`Form`](../../packages/core/src/form.ts) | Pending permissions are a process-local `Map` ([line 130](../../packages/core/src/permission.ts#L130)); forms are an in-memory cache, pending forever, settled ones kept 10 minutes ([`RETENTION`](../../packages/core/src/form.ts#L8)). `reply` with `reject` and no message fails the waiting tool with `DeclinedError` and rejects every other pending request of the same session; `reject` with a message is a `CorrectedError` the model sees and continues from ([line 279](../../packages/core/src/permission.ts#L279)). The question tool waits on a form; a cancelled form becomes `QuestionTool.CancelledError` ([`question.ts`](../../packages/core/src/tool/plugin/question.ts#L97)) |
| Ending | events only; `session.get` for the last outcome | [`SessionExecution.terminal`](../../packages/core/src/session/execution.ts#L50) in the coordinator's [`settled`](../../packages/core/src/session/execution.ts#L119) hook | One terminal per process-local busy period: `succeeded`, `failed { error }`, `interrupted { reason }`. Non-`shutdown` terminals release the claim, cancel the session's jobs and project `outcome` and `time.idle` plus an `idle` message whose ID is the event ID with `msg_` in place of `evt_` ([`fromEvent`](../../packages/schema/src/session-message.ts#L28)). `interrupted(shutdown)` keeps the claim and projects nothing ([projector](../../packages/core/src/session/projector.ts#L421), [message updater](../../packages/core/src/session/message-updater.ts#L148)) |
| Interruption | `session.interrupt({ sessionID, resume? })` → `{ interrupted }` | [`session.interrupt`](../../packages/server/src/handlers/session.ts#L620) → [`SessionExecution.interrupt`](../../packages/core/src/session/execution.ts#L153) → [`coordinator.interrupt`](../../packages/core/src/session/run-coordinator.ts#L147) | Acknowledges once the interruption is accepted; cleanup and the terminal event follow asynchronously ([comment](../../packages/core/src/session/run-coordinator.ts#L163)). `true` only for an active, not already stopping, execution; idle or settling returns `false`. Reason is `user`. `resume: true` then wakes steering input and pending compaction/move; queued prompts stay parked. The public route does not expose `awaitSettlement`; use `session.wait` or the terminal event |
| Recovery | `session.get`, `message.list`, `session.inbox.list`, `session.active`, `permission.list`, `session.form.list`, `session.log` (experimental), `session.wait` (experimental) | [`SessionRestart.resumeSuspendedSessions`](../../packages/core/src/session/execution/restart.ts#L193), forked at server boot ([`process.ts`](../../packages/server/src/process.ts#L241)) | At boot every top-level session holding a claim gets a durable `session.synthetic` notice (`metadata.notice: "restart"`) and a forced drain, at most 10 times per claimed turn ([`DEFAULT_MAX_ATTEMPTS`](../../packages/core/src/session/execution/restart.ts#L33)) before it is failed instead. Child sessions recover through background job records. `session.active` lists only this process's executions |

## 2. Event matrix

All `SessionEvent.Definitions`, permission, form, agent, model and the other entries of
[`EventManifest.ServerDefinitions`](../../packages/schema/src/event-manifest.ts#L71) pass the public filter
[`isOpenCodeEvent`](../../packages/protocol/src/groups/event.ts#L67) in
[`EventFeed.publish`](../../packages/server/src/event-feed.ts#L49); nothing else reaches `/api/event`. Every frame
carries an event `id`; durable session events also carry `durable.seq`, the per-session aggregate sequence. *Seen*
marks types observed on the wire in this milestone.

| Event | Correlation fields | Durability | Seen | Notes |
|---|---|---|---|---|
| `session.created` | `sessionID`, `parentID?`, `location`, `agent?`, `model?`, `permissions?` | durable | yes | seq 0 |
| `session.inbox.enqueued` | `sessionID`, `inboxID` (= prompt/message ID), `item.type`, `item.delivery` | durable | yes | Admission. Not emitted for a reconciled retry |
| `session.inbox.delivered` | `sessionID`, `inboxID` | durable | yes | The visible message now exists with ID `inboxID` |
| `session.inbox.cancelled` | `sessionID`, `inboxID` | durable | no | Cancelled IDs may be admitted again ([test](../../packages/core/test/session-prompt.test.ts#L1140)) |
| `session.inbox.delivery.changed` | `sessionID`, `inboxID`, `delivery` | durable | no | steer ↔ queue before delivery |
| `session.execution.started` | `sessionID` | durable | yes | Start of a process-local busy period; commits the claim |
| `session.execution.succeeded` | `sessionID` | durable | yes | Also emitted for an empty busy period (see §3) |
| `session.execution.failed` | `sessionID`, `error` | durable | no | Includes resume-budget exhaustion |
| `session.execution.interrupted` | `sessionID`, `reason` (`user`, `shutdown`, `superseded`, `inactivity`) | durable | yes (`user`, `shutdown`) | `shutdown` is not an end: claim kept, no idle marker, resumed at next start |
| `session.synthetic` | `sessionID`, `description?`, `metadata?` | durable | yes (watcher) | Restart notice; published outside the inbox |
| `session.step.started/streamed/ended/failed` | `sessionID`, `assistantMessageID`, `agent`, `model` (started), `finish`/`error` | durable | yes | One step = one model call |
| `session.text.started/ended` | `sessionID`, `assistantMessageID`, `ordinal` | durable | yes | User-facing text boundaries; `ended` holds the full value |
| `session.text.delta` | `sessionID`, `assistantMessageID`, `ordinal`, `delta` | ephemeral | yes | Live only |
| `session.reasoning.started/delta/ended` | as text | durable / ephemeral delta | no | Not user-facing commentary |
| `session.tool.input.started/ended` | `sessionID`, `assistantMessageID`, `id` (call), `name` | durable | yes | |
| `session.tool.input.delta` | as above, `delta` | ephemeral | no | |
| `session.tool.called` | `sessionID`, `assistantMessageID`, `id`, `name`, `input`, `executed` | durable | yes | |
| `session.tool.progress` | `sessionID`, `assistantMessageID`, `id`, `metadata` | ephemeral | no | |
| `session.tool.success` / `session.tool.failed` | `sessionID`, `assistantMessageID`, `id`, `error?` | durable (v2) | yes | Decline: `aborted / The user declined this tool call`; interrupt: `aborted / Tool execution interrupted`; restart: `Tool execution interrupted: <name>` |
| `session.retry.scheduled` | `sessionID`, assistant | durable | no | |
| `session.agent.selected` / `session.model.selected` | `sessionID`, new value, `previous?` | durable | no | |
| `session.permissions` / `session.moved` / `session.deleted` | `sessionID` | durable | no | Deletion removes the aggregate |
| `permission.asked` | `id` (request), `sessionID`, `action`, `resources`, `source { messageID, id }` | ephemeral | yes | `source.id` is the tool call ID |
| `permission.replied` | `sessionID`, `requestID`, `reply` | ephemeral | yes | **Not** emitted when the request ends through interrupt or process death |
| `form.created/replied/cancelled` | `form.id`/`id`, `sessionID` | ephemeral | no | Question tool and other forms |
| `session.usage.updated`, `session.instructions.updated` | `sessionID` | ephemeral / durable | yes | Noise for the bridge |
| `agent.updated`, `model.updated`, `provider.updated`, … | none | ephemeral | yes | Catalogue changes, emitted twice during boot |
| `session.status`, `session.idle` | `sessionID` | ephemeral | **no** | Declared in the manifest for the TUI, but no Core publisher exists; none arrived during the runs. Do not depend on them |

### Volatile stream

- The handler subscribes its queue first and then emits `server.connected`
  ([event.ts](../../packages/server/src/handlers/event.ts#L11)), so every event after `server.connected` is delivered
  to that stream. Waiting for `server.connected` before dispatching is sufficient for "subscribe before dispatch".
- The shared client wrapper starts the HTTP stream on the first `next()`, not on `subscribe()`, and gives later
  subscribers the cached `server.connected` ([shared-events.ts](../../packages/client/src/shared-events.ts#L114)).
- Overflow: the server queue drops the subscriber at 4,096 queued frames
  ([`SubscriberCapacity`](../../packages/server/src/event-feed.ts#L8)) and the client wrapper fails a subscriber at
  4,096 unread events ([line 25](../../packages/client/src/shared-events.ts#L25)). The protocol marks the route
  "volatile by contract" ([event.ts](../../packages/protocol/src/groups/event.ts#L51)).
- Disconnect: the wrapper does not reconnect; the iterator ends or throws. Observed during the process kill:
  `socket connection was closed unexpectedly`, then `Unable to connect` for about 6 s, then `503` while the new
  service started, then a fresh `server.connected`. Events committed in that window are lost to the stream.

### Durable log

- Contract ([`Session.log`](../../packages/core/src/session.ts#L405), [`Bus.log`](../../packages/core/src/bus.ts#L828)):
  replay durable session events with `seq > after` (exclusive cursor), then one
  [`log.synced`](../../packages/schema/src/event-log.ts#L12) at the captured watermark; `follow: true` continues
  live. The watermark may exceed the last emitted event.
- **Observed limitation**: on the managed CLI service the replay is empty. `Bus` stores payloads only when
  `persist` is set ([bus.ts](../../packages/core/src/bus.ts#L203)), which the server takes from
  `options.events.persist` ([routes.ts](../../packages/server/src/routes.ts#L119)); the CLI never sets it
  ([server-process.ts](../../packages/cli/src/server-process.ts#L96)). In the isolated database `event_sequence` had
  7 rows and `event` had 0. `GET …/log` for the denied session after restart returned exactly one frame,
  `log.synced` at seq 20. The watermark is still useful as a cheap "has anything durable happened since seq N" check.

### Not reconstructable after the fact

| Lost information | Why |
|---|---|
| Any event payload, in order | Durable log disabled on the managed service; only projections remain |
| Permission request content and its disposition | Process-local map; `permission.asked/replied` are ephemeral; interrupt and death publish no reply. A tool part shows only `aborted` with the decline or interrupt message |
| Form/question content and answers | In-memory cache, settled entries kept 10 minutes, lost on restart |
| Text, reasoning and tool-input deltas | Ephemeral by design; the `ended` events carry the final value |
| Which busy period a terminal closed, and whether one is still claimed | Terminals carry `sessionID` only; the claim (`time_suspended`) is not in `SessionInfo` |
| Whether a `shutdown` interruption was a denial, a question cancel or a real shutdown | Same event and same projection for all three |
| Start of a recovered busy period | Committed before the restarted server accepts subscribers |

## 3. Admission, delivery, execution and identity

These are three separate facts:

1. **Admitted**: `session.prompt` returned a `SessionInboxUser`, or `session.inbox.enqueued` arrived. The input is
   durable in `session_inbox`. Nothing has run.
2. **Delivered**: `session.inbox.delivered` with that `inboxID`; the user message with the same ID is visible in
   `message.list`. The model will see it at its next step.
3. **Executing / ended**: `session.execution.*` for the session. A busy period may cover several deliveries
   (coalesced steers) and may be a restart continuation; a terminal is not a per-prompt result. `succeeded` means the
   loop went idle, not that the user's objective was met.

### Identities

| Identity | Format | Scope | Observed example |
|---|---|---|---|
| Session | `ses_…` (caller may supply) | service database | `ses_eb1ddd099ffe4JLPR0RC7qOsJW` |
| Prompt = inbox item = user message | `msg_…` (caller may supply) | globally unique in the database | `msg_m1_9ffs4ya8` |
| Assistant message | `msg_…` (server) | session | `msg_14e222f82001ffbcuz4MEPUFrh` |
| Idle marker | `msg_` + terminal event ID suffix | session | `msg_14e223692001…` ↔ `evt_14e223692001…` |
| Event | `evt_…` | stream | per frame |
| Aggregate sequence | integer `durable.seq` | per session; also advanced by events the log does not return | 0…20 for S1 |
| Permission request | `per_…` | process memory | `per_14e222fcf001EHH1cUd8sGaLDh` |
| Tool call | provider call ID | assistant message | `call_1792312225701` |

### Retry semantics

Existing tests ([`session-prompt.test.ts`](../../packages/core/test/session-prompt.test.ts#L602), lines 602–1140)
cover reconciliation; I reproduced the public behaviour with one caller-chosen ID
([evidence](evidence/execution-recovery/prompt-identity.json)):

| Step | Result (observed) |
|---|---|
| Admit `id=X` "first payload", `resume: false` | `SessionInboxUser` X, pending |
| Same session, same X, "CHANGED payload", `resume: false` | X with "first payload"; one inbox row |
| Same X on another session | `ConflictError` "Prompt message ID conflicts with an existing durable record" |
| Same X as `session.synthetic` on the first session | `ConflictError` "Synthetic input ID conflicts …" |
| Same X, default `resume` | X with "first payload"; this wake delivered and ran it |
| Same X after delivery, "CHANGED after delivery" | X with "first payload", reconciled from the visible message |
| Events after that last retry | `execution.started` (seq 11) and `execution.succeeded` (seq 12) with no step in between; the session's `outcome` and `time.idle` advanced |

So admission is idempotent per (session, type, ID), but a retry is not inert: it rings the doorbell and can create a
busy period and a new terminal. Retrying never produced a second user message. Admission idempotency does not make
execution exactly-once: restart recovery is explicitly at-least-once
([restart.ts](../../packages/core/src/session/execution/restart.ts#L52)), and a resumed step can repeat tool side
effects.

### KURISU submission

A *KURISU submission* is the future user-request unit. Native OpenCode has no turn ID, so the bridge associates by
identity it controls:

- allocate and persist the native prompt ID (`msg_…`) and the target server and session before sending;
- admission = the returned item or `inbox.enqueued` with that `inboxID`; delivery = `inbox.delivered` with that ID;
- execution observations = `session.execution.*` for the session after delivery, recorded as "busy period ended
  after this submission was delivered", never as "this submission's result";
- assistant output = messages after the delivered user message in `message.list` order, up to the next user or
  synthetic message.

## 4. Recovery investigation

### Hypothesis and source trace

> Permission rejection creates a declined-tool error. The runner converts tool declines into `Effect.interrupt`.
> Execution terminal classification defaults an interruption without an explicit reason to `shutdown`, which preserves
> the recovery claim. Startup recovery may therefore resume a denied session.

Every link holds in source:

1. `permission.reply(reject)` without a message fails the pending deferred with `DeclinedError`
   ([permission.ts](../../packages/core/src/permission.ts#L279)). `Permission.assert` re-throws it as a defect so
   tools cannot turn it into output, and `SessionModelRequest.executeTool` turns it back into a typed failure
   ([model-request.ts](../../packages/core/src/session/model-request.ts#L404)).
2. [`classifyToolExits`](../../packages/core/src/session/runner/step.ts#L298) collects the decline. The step marks the
   tool `aborted / The user declined this tool call`, fails the assistant with `Step interrupted`, and then, unless the
   location is closing, returns `Effect.interrupt` ([step.ts](../../packages/core/src/session/runner/step.ts#L274)).
   A cancelled question takes the same branch.
3. Nothing in the runner catches it. The coordinator fiber exits with an interrupt-only cause and calls `settled` with
   `execution.interruptionReason` ([run-coordinator.ts](../../packages/core/src/session/run-coordinator.ts#L104)),
   which only [`coordinator.interrupt`](../../packages/core/src/session/run-coordinator.ts#L162) sets. It is
   `undefined` here.
4. [`terminal`](../../packages/core/src/session/execution.ts#L50) maps an interrupt with no reason to `shutdown`. The
   settled hook then skips `jobs.cancel`, publishes `interrupted(shutdown)` without the release commit, and the
   projections write no outcome, `time.idle` or idle message.
5. At the next boot [`resumeSuspendedSessions`](../../packages/core/src/session/execution/restart.ts#L193) finds the
   claim, counts a resume, publishes the restart notice and forces a drain.

Existing tests cover links 2 and 4 separately: the runner scenario "interrupts runner continuation on a decline after
settling an ordinary tool error" ([session-runner.test.ts](../../packages/core/test/session-runner.test.ts#L4944))
asserts an interrupt-only exit, and "defaults owner-scope interruption to shutdown and preserves explicit reasons"
([session-execution.test.ts](../../packages/core/test/session-execution.test.ts#L49)) asserts the default. No test
composes them. The live runs below establish the composition, so I did not add a test that would pin the defective
behaviour; the follow-up below proposes a regression test that goes with the fix.

Explicit `session.interrupt` differs only in step 3: the coordinator records `reason = "user"` before interrupting the
fiber, so the terminal is `interrupted(user)`, the claim is released and the idle marker is written.

### Expected and observed

All five runs used the isolated service, `edit: ask`, and `MOCK:WRITE <workspace file>`. Recovery was observed
without calling `prompt`, `resume` or `interrupt` after restart. "Restart" in S1, S2, S4 and S5 means stopping the
launcher's process tree (forced, `taskkill /T /F`, which is how the launcher stops its children) and relaunching
`bun run kurisu:dev --mock` with the same profile. That is not a graceful shutdown; see the note after the table.

| Scenario | Source-derived expectation | Observed |
|---|---|---|
| **S1 Permission denied, then restart** ([evidence](evidence/execution-recovery/s1-permission-denied.json)) | `interrupted(shutdown)`, claim kept, no outcome; resumed at boot with a synthetic notice | Reject → `permission.replied(reject)`, `tool.failed` (declined), `step.failed` (`Step interrupted`), `execution.interrupted` **`reason: shutdown`** (seq 12). Snapshot: not active, `outcome` absent, no idle message, file absent. Read-only DB: `time_suspended` set for S1 only. After restart: synthetic message "The server restarted while you were working…" with `metadata.notice: "restart"`, one new assistant reply, idle `succeeded`; watermark 12 → 20; claim released, `resume_attempts` back to 0. File still absent (the scripted model only answers text to the notice). A second restart changed nothing. Repeated as S1b with the reconnecting watcher: same shape, and the resumed step (seq 15–20) arrived live while the notice (13) and `execution.started` (14) were committed before the watcher could reconnect |
| **S2 Explicit interrupt, then restart** ([evidence](evidence/execution-recovery/s2-explicit-interrupt.json)) | Acknowledged `true` before cleanup; `interrupted(user)`; claim released; not resumed | `session.interrupt(resume: false)` answered `{ interrupted: true }` 13 ms after the request. Afterwards: `tool.failed` (`Tool execution interrupted`), `step.failed`, `execution.interrupted` **`reason: user`** (seq 12). **No `permission.replied`** for the abandoned request; it simply left `permission.list`. Outcome `interrupted`, idle message present, no claim. Not resumed after restart; file absent |
| **S3 Process death during active execution** ([evidence](evidence/execution-recovery/s3-process-death.json)) | No terminal; claim survives; resumed at boot; pending request lost; stale tool settled | Killed only the verified service PID while the request was pending. The desktop respawned the service ~5 s later. No terminal for the killed busy period and no `permission.replied`. On boot: synthetic notice and `execution.started` (seq 10–11, before any subscriber), `tool.failed` `Tool execution interrupted: write` (12), one new step, `execution.succeeded` (18). Permission gone, file absent, claim released |
| **S4 Completed execution, then restart** ([evidence](evidence/execution-recovery/s4-completed.json)) | Claim released at `succeeded`; nothing rerun | `permission.replied(once)`, `tool.success`, two steps, `execution.succeeded` (seq 17), file written. Across two restarts: no new events or messages, file modification time unchanged |
| **S5 Idle interrupt** ([evidence](evidence/execution-recovery/s5-idle-interrupt.json)) | No-op `false` | `{ interrupted: false }`, no session events in the following 2 s, outcome and `time.idle` unchanged, not active. An unknown session ID answered `SessionNotFoundError` |

**Graceful shutdown** was not exercised live. On Windows the supported stop paths (`opencode service stop`, the
client's `Service.stop`) signal with `process.kill`, which terminates without running finalizers, and the launcher
stops its tree with `/F`. Upstream's test "claims at execution start, releases on completion, and preserves through
teardown" ([session-execution.test.ts](../../packages/core/test/session-execution.test.ts#L75), passed in this
milestone) establishes the graceful case: closing the owning scope interrupts with no reason, publishes
`interrupted(shutdown)` and keeps the claim, which is the same recovery signature as process death.

**Native UI consequence (source):** the Solid data layer marks the session idle on any execution terminal but skips
the idle marker for `shutdown` ([data.ts](../../packages/client/src/solid/data.ts#L1076)). After a denial the
timeline looks finished ("Step interrupted"), while the service still holds a claim that will restart the work. If the
session had an earlier terminal, `session.get().outcome` keeps showing that earlier value.

### Explanation

The denial anomaly is confirmed: denial and question cancellation are reported as recoverable shutdowns and are
resumed at the next service start, at most 10 times per turn. With the scripted model the resumption only produced
text; with a real model the continuation prompt asks it to "continue from where you left off", so it may retry the
denied action and raise a new permission request after every service restart.

### Fix integrated in KURISU

Developer C integrated the patch from `decline-interrupt-reason` (`cb35924026`) into `developer-a1-v1` on
20 October 2026. The step fails with `StepDeclinedError` only for a tool decline/question cancellation outside a
closing Location. `SessionExecution` catches it, records the user-caused end and re-raises an interrupt-only exit for
joiners. Settlement uses `interrupted(user)`, releases the claim and cancels the session's jobs; an explicit
interruption reason still wins. No generic reasonless interrupt is reclassified: scope shutdown/process death retains
recovery, a closing Location still continues, and a denial with feedback remains model-facing feedback.

The existing runner decline/cancel and feedback scenarios, plus the execution claim regression, cover the change.
The original S1 evidence above remains an observation of the unpatched baseline, not a result for the integrated fix.
An isolated native-UI denial/cancellation and restart check passed in the Developer C interface closeout in
[`acceptance.md`](acceptance.md#developer-c-interface-closeout-20-october-2026); no real provider was used.
Track the patch in [`upstream-patches.md`](upstream-patches.md); drop it when an equivalent upstream fix lands.

## 5. Bridge requirements

1. **Subscribe before dispatch.** Iterate the shared stream until `server.connected`, then send. Afterwards reconcile
   snapshots (`session.get`, `message.list`, `session.inbox.list`, `permission.list`, `session.form.list`) with
   events by identity: inbox and message IDs, `assistantMessageID`, tool call ID, request ID, and the event ID for
   de-duplication. Use `durable.seq` only to order events within one session.
2. **Persist native identity first.** Store server ID, session ID and the `msg_…` prompt ID with the KURISU submission
   before calling `prompt`. On a lost acknowledgement, retry with the same ID; never allocate a replacement. Expect a
   retry to possibly produce an extra empty busy period.
3. **Keep the states apart.** Admitted, delivered, executing and ended are separate observations, and "objective
   verified" is a fourth, KURISU-owned one. An execution terminal is a session busy-period boundary.
4. **Connection loss is uncertainty.** A stream error, `Unable to connect` or `503` is not a failure, interruption or
   completion. After reconnecting, re-read snapshots; never infer an outcome from missing events.
5. **Own the server/session association.** Persist the server ID and session ID with the submission, independent of
   the selected tab or `Sessions.current()`. Resolve endpoints per use through `ctx.serverEndpoints.get(id)` (main) or
   `ctx.servers.get(id)` (renderer). Never persist or log URLs with credentials, headers or passwords.
6. **Refresh endpoints.** Treat `undefined` from `serverEndpoints.get` as "not available yet", and re-read after a
   connection failure; the respawned service may have a new PID and registration even when the URL and password
   stay the same.
7. **Parents and children are separate sessions.** Child sessions (`parentID`) have their own events, requests and
   recovery path. Show their activity as child activity and resolve requests against the owning session ID.
8. **Keep late results.** After `interrupt` acknowledges, tool failures, step failures and the terminal still arrive
   and are durable; record them against the submission rather than discarding them.
9. **Recover facts, not intent.** On start-up, rebuild KURISU state from snapshots and stored native IDs. Never replay
   a user submission, re-send a prompt that is already admitted, or re-narrate history.
10. **Classify endings by observed native semantics.**
    - `interrupted(user)` and `failed` are final; `succeeded` is final for the busy period.
    - `interrupted(shutdown)` is **suspended, not ended**: the service may resume it at its next start without any
      KURISU action. An unpatched backend also uses this for permission denials and cancelled questions; a patched
      backend reports those as `interrupted(user)`. The bridge follows the observed reason, not the UI action.
    - Process death leaves no terminal; the next start resumes the claimed turn. Pending permissions and forms vanish
      without a reply event, so a pending interaction the bridge was showing must be closed when it disappears from
      `permission.list`/`session.form.list` or when the session's busy period ends.
    - Do not present any native recovery as exactly-once; tool side effects may repeat.

### Recovery guarantees the bridge may expose

| Safe to expose | Not safe to expose |
|---|---|
| A prompt retried with the same ID is admitted at most once and never becomes a second user message | That a denied or question-cancelled request has stopped |
| A busy period that ended `succeeded`, `failed` or `interrupted(user)` is not resumed by a restart (S2, S4) | That a submission ran exactly once, or that its side effects did not repeat after a restart |
| Interrupting an idle session changes nothing (S5) | Per-submission completion from execution terminals |
| A session with an unreleased claim is resumed at the next service start, bounded to 10 attempts | That the bridge observed every event of a recovered busy period |
| Completed visible history (messages, idle markers) survives restarts | Replay of missed events through `session.log` on the managed service |
| | The disposition of a permission or question after interrupt, restart or 10 minutes |

## 6. APIs for the next milestone

Minimum set, all already public through `ServerRef.client` or the main-process endpoint:

- `event.subscribe` (shared wrapper) for live observation;
- `session.create` with explicit `location` and, when needed, caller-supplied `id` and `permissions`;
- `session.prompt` with caller-supplied `id`; `delivery` and `resume` only when the product needs them;
- `session.get`, `message.list`, `session.inbox.list`, `session.active` for reconciliation;
- `permission.list` and `session.form.list` to observe pending interactions (resolution stays in the native docks);
- `session.interrupt` for user cancellation;
- optionally `session.wait` (experimental) to wait for settlement without polling.

Avoid for now: `session.log` (empty replay on the managed service), `session.status`/`session.idle` (never emitted),
`session.resume`-style recovery calls (the service already resumes claimed work).

### API gaps (recorded, not worked around)

| Gap | Effect on the bridge |
|---|---|
| No public claim/suspension indicator in `SessionInfo` | Cannot tell "ended" from "will resume" after `interrupted(shutdown)` except by the event itself |
| Durable log payloads disabled on the managed service | No replay of missed events; snapshots only |
| No execution or turn identity on terminal events | No per-submission completion; only "after delivery" association |
| No reply/disposition event when a request is abandoned by interrupt or death; interactions not durable | Pending-interaction UI must close on disappearance, and history cannot say what the user decided |
| `session.interrupt` does not expose `awaitSettlement` or the interrupted busy period | Acknowledgement and settlement must be correlated by waiting for the next terminal |
| Recovery events are published before the restarted server accepts subscribers | The beginning of a recovered busy period is only visible in snapshots |

## Blockers and follow-up

| Item | Evidence | Next action |
|---|---|---|
| **Baseline defect: denial and question cancellation classified as `shutdown`** | S1, S1b; [step.ts](../../packages/core/src/session/runner/step.ts), [execution.ts](../../packages/core/src/session/execution.ts) | **Fix integrated in KURISU**, pending upstream equivalence check: typed `StepDeclinedError` settles as `interrupted(user)`; claim-release and runner regressions included. Native-UI denial/cancellation and isolated restart verified with the mock provider (Developer C closeout in acceptance.md) |
| Durable log unusable on the managed service | `event` table 0 rows; `/log` returns only `log.synced` | Product decision: either the bridge relies on snapshots (recommended for the next milestone), or propose enabling `events.persist` for the service upstream and measure the database growth first |
| Interaction dispositions not published or retained | S2, S3: no `permission.replied`; forms in memory | Bridge closes pending interactions on disappearance. Optionally propose an upstream `permission.replied` with a `cancelled` reply when a pending request is abandoned |
| Graceful shutdown not observed live on Windows | No graceful stop path; relied on the upstream teardown test | If a graceful path is added (for example a service shutdown endpoint), repeat S3 with it |
| Real-model behaviour after a resumed denial | Scripted model only answers text | Repeat S1 with a real provider in a disposable profile once credentials are approved; record whether the model re-requests the denied action |
| Isolated onboarding points at the real `Documents\Default Project` | Launcher log on first start; nothing was written there in these runs | Note for [`dev-isolation.md`](dev-isolation.md) follow-up; Electron's `documents` path is not redirected by environment variables |

## Checks run in this milestone

| Command (tests from `packages/core`, the rest from the repository root) | Result |
|---|---|
| `bun run test test/session-execution.test.ts test/session-run-coordinator.test.ts test/session-prompt.test.ts test/session-wait.test.ts test/session-log.test.ts test/session-create.test.ts test/permission.test.ts test/bus.test.ts` (PowerShell) | 312 pass, 0 fail |
| `bun run test test/session-runner.test.ts test/session-projector.test.ts test/session-view.test.ts test/session-runner-tool-events.test.ts` (PowerShell) | 275 pass, 0 fail |
| The first group from Git Bash | 258 pass, 1 fail: `Session.create > runs a shell command …` expects PowerShell on Windows and got Git Bash from the inherited `SHELL`; passes from PowerShell (44/44). Environment-specific, unrelated |
| `bun run check` (repository root) | exit 0: lint 0 errors (1309 upstream warnings), typecheck 35 of 35 |
| `bun run lint:changed`; `bunx oxlint docs/kurisu/evidence/execution-recovery/reproduce` | 0 problems; 0 warnings, 0 errors |
| Relative links and anchors in the changed documents; `git diff --check` | 113 links resolve; clean |

No production code, tests, contracts or generated clients changed. Baseline results in [`baseline.md`](baseline.md)
were not re-run.
