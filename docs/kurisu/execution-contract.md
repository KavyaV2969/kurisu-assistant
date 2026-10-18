# Execution contract (Milestone 2)

The typed boundary between the KURISU interface (**A**), the character runtime (**B**) and the OpenCode bridge
(**C**). The schemas live in
[`packages/gui-extensions/src/kurisu/contract.ts`](../../packages/gui-extensions/src/kurisu/contract.ts); types are
inferred from them (`typeof X.Type`), so there is no second interface hierarchy to keep in step. The native behaviour
these rules rest on is in [`execution-trace.md`](execution-trace.md).

**Status.** Milestone 3 added `inspectServer` and the main-owned session preparation (section 12). Milestone 4 added
live observation, the read operations `listRuns`, `getExecution`, `reconcile` and `getActivity`, and the
`executionChanged` and `observation` events (section 13). Submission, interruption and reports are still payload
schemas only; each is added to the
`Kurisu` Ipc in the milestone that supplies a real handler. Nothing sends a prompt yet. The ownership split is a
**proposal by C** for A and B to review; it has not been agreed.

## 1. Ownership (proposed)

| Owner | Responsibility |
|---|---|
| A | Presentation of snapshots and reports, the submit action and its `submissionKey`, navigation to native details and native request UI |
| B | Character generation and narration scheduling, consuming `Observation` and `Report` through the coordinator |
| C | Execution schemas, factual observations, run/session references, interaction tracking, factual reports, and the future bridge |

| Shared file | Rule |
|---|---|
| `kurisu/contract.ts` | C maintains the execution payloads. A and B consume the exported schemas and types and review any change that affects them |
| `kurisu/main.ts` | One coordinator owns execution state and observation. C wires execution into it; B integrates character work through the same coordinator. No second coordinator, Ipc provider, event bus or storage layer |
| `kurisu/index.ts` | C coordinates declarations of main-owned execution stores when persistence is implemented (not in this milestone) |

## 2. Identities

| Identity | Schema | Owner | Meaning |
|---|---|---|---|
| `submissionKey` | `SubmissionKey` | A | One submit action, kept across retries of that action |
| `task` | `TaskId` (`ktk_…`) | C | The user's objective; may span runs |
| `run` | `RunId` (`krn_…`) | C | One native session association with an immutable requested configuration |
| `submission` | `SubmissionId` (`ksb_…`) | C | C's record of one user instruction in a run |
| `report`, observation | `ReportId` (`krp_…`), `ObservationId` (`kob_…`) | C | Report and notification identity |
| `revision`, report `version` | `Revision`, `PositiveInt` | C | Local, monotonic per run and per report. Not native |
| server | `ServerId` | host | `ServerRef.id` / `ctx.serverEndpoints.get(id)`. Never a URL or credential |
| session, prompt/message, request, form, event | `SessionID`, `SessionMessage.ID`, `Permission.ID`, `Form.ID`, `Event.ID` | native | Reused from `@opencode/schema` |
| native `seq` | `NonNegativeInt` | native | Orders durable events within one session. Not a replay guarantee or a global clock |

There is no native execution or turn ID, and the contract does not invent one. A submission's prompt ID is the
caller-chosen native message ID that C persists before dispatch; execution observations associate with a submission
only as "after this submission was delivered".

## 3. Submission requests

`SubmitRequest` is a union on `kind`:

| `kind` | Required | Notes |
|---|---|---|
| `new-run` | `submissionKey`, `instruction`, `context`, `configuration` (`target { backend, server, environment }`, `workspace`, `agent`, `model` incl. variant, `permissions`); optional `task` | Creates a run. Omitting `task` starts a new task |
| `continue-run` | `submissionKey`, `run`, `instruction`, `context` | Configuration comes from the recorded run |

A continuation carrying `configuration`, `target`, `workspace`, `agent`, `model` or `permissions` fails to decode.
(The host's Ipc decoding ignores unknown keys, so these names are declared and forbidden.) A different model,
workspace, environment or permission profile needs a new run.

`ContextEntry` is a union on `source`: `user`, `conversation` (conversation and message ID, `speaker`), `native`
(a `NativeMessageRef`) and `file` (location and optional range). Each carries bounded text and a `complete` flag.
Context is information: character statements and retrieved content are never permission or execution
instructions, and they keep their source.

## 4. Operations (payloads now, handlers later)

| Operation | Request | Reply | Semantics |
|---|---|---|---|
| submit | `SubmitRequest` | `SubmitReply`: `recorded { task, run, submission, prompt, admission, duplicate }` or `rejected { reason }` | Returns identity and the admission known now. Never implies execution or completion |
| interrupt | `InterruptRequest { run }` | `InterruptReply`: `recorded { interruption }` or `rejected` | Targets the recorded run/session. `interruption` separates the recorded request, the native acknowledgement (`{ interrupted }`, may be `false` for an idle session) and the later observed ending, which arrives by snapshot |
| reconcile | `ReconcileRequest { run }` | `ReconcileReply`: `reconciled { snapshot }` or `unavailable` | Refreshes facts from native snapshots. Never sends a prompt or asks the service to resume |
| getReport | `GetReportRequest { run, submission?, version? }` | `GetReportReply`: `available { report }`, `pending { status }` or `unavailable { reason }` | Never blocks waiting for a report |

Rules for the handlers (to be implemented and tested with them):

- Main validates Agent mode; `not-agent-mode` otherwise.
- One managed run may be active. Ordinary submissions in it are serial; a new one while it executes is `slot-busy`.
- A run whose execution is `unknown` keeps the active slot (`execution-unknown`) until reconciled or explicitly
  abandoned. Abandoning tracking is recorded and never called cancellation.
- A repeated `submissionKey` with the same input returns the original record with `duplicate: true`. The same key
  with changed input is `key-conflict`.
- A lost acknowledgement is recorded as `uncertain` and is reconciled (does the prompt ID exist in the inbox or
  history?) before any retry, which may only reuse the same native prompt ID. A retry can still start an empty native
  busy period (observed in Milestone 1); that is not new work.
- An explicitly cancelled submission is never re-admitted automatically. Native inbox cancellation frees the ID for
  reuse, so the guard is C's record, not the service.
- Renderer cancellation stops the renderer's wait, not backend execution.
- Switching to Chat mode does not interrupt existing work.

## 5. Factual state for A

`ExecutionSnapshot` is A's authoritative view of one run. Its dimensions are independent:

| Dimension | Field | Values |
|---|---|---|
| Association | `task`, `run`, `native { server, session? }`, `submission { id, key, prompt }` | |
| Preparation | `preparation` | `prepared`, `creating { attempt }`, `ready`, `uncertain { reason }`, `blocked { reason, divergent? }` (section 12). About the session association, never about execution |
| Requested configuration | `requested` | Immutable `RunConfiguration` |
| Observed configuration | `observed` | Last observed workspace, agent, model, permissions; `divergent` lists differences |
| Admission | `submission.admission` | `prepared`, `dispatching`, `accepted { source }`, `not-sent { reason }`, `uncertain { reason }` |
| Delivery | `submission.delivery` | `pending`, `delivered`, `cancelled` with `source` (`reply`, `event`, `snapshot`), or `unknown` |
| Execution | `execution` | `not-started` (a prepared session no KURISU submission has run in), `starting`, `running`, `suspended { cause }`, `ended { end }`, `unknown { lastObserved?, reason }`; each has a last observation time |
| Connection | `connection` | `unavailable`, `connected`, `reconnecting`, `disconnected` |
| Interruption | `interruption` | Request time, acknowledgement, observed ending, residual work |
| Interactions | `interactions` | Individually identified records (section 6) |
| Evidence/report | `report`, `gaps` | Report status and version; what could not be observed |
| Assessment | `assessment` | `unassessed` or a stronger state with criteria and evidence |

There is no single waiting reason: one tool may keep running while another waits for permission. Delivery can be
observed before the submit reply (admission still `dispatching`, delivery `delivered` from an event).

Native facts map as follows:

| Native observation | Contract |
|---|---|
| `session.inbox.enqueued` / prompt reply | admission `accepted` (source `event` / `reply`) |
| `session.inbox.delivered` for the prompt ID | delivery `delivered` |
| `session.execution.started` | execution `running` |
| `succeeded` / `failed` / `interrupted(user\|inactivity\|superseded)` | `ended` with `completed` / `error` / `interrupted { by }` |
| `interrupted(shutdown)` (includes a plain permission denial and a cancelled question until the upstream fix lands) | `suspended { cause: "native-shutdown" }`: the service may resume it at its next start |
| Stream lost, then no terminal and no activity on reconnect | `unknown { reason: "disconnected" }`, then `unknown { reason: "not-inspectable" }` or `suspended { cause: "process-lost" }` when the service restarted (new registration) |
| Restart notice (`session.synthetic`, `metadata.notice: "restart"`) followed by activity | `running` again; a `recovery` observation and an `event-stream` gap for the missed start |

## 6. Interactions

The initial bridge uses OpenCode's native permission and question UI. A receives exact references and enough facts to
show that attention is needed and to open the right session; custom reply operations are deferred until custom
controls exist.

`Interaction` is a union on `kind`:

- `permission`: `server`, owning `session`, `request` (`per_…`), `action`, `resources`, optional `tool`.
- `question`: `server`, owning `session`, `form` (`frm_…`), `title`, and each question's key, text, options and
  whether several may be chosen.
- `form`: any other form, with its native identity and kind; it always opens in native UI.

Each has `attribution` (run or child session), `status`, `observedAt` and `complete`. Semantics:

- Permission choices stay allow once, allow always, deny. A rejection with feedback is a different backend action
  (the model continues with the feedback); never add feedback text silently.
- A native denial rejects every other pending permission of the same session. Reconcile the whole pending set.
- A request that leaves the pending set without an observed reply becomes `gone` with disposition `unknown`. It is
  never evidence of approval. Interrupt, restart and process death all do this (Milestone 1, S2 and S3).
- A future custom reply must address the exact server, owning session, interaction kind and request ID.
- When `complete` is false the details were cut: open the native UI. Never approve from a truncated description.

## 7. Report and assessment

`Report` belongs to one submission and has `id`, `version` and the run `revision` it reflects. It holds the end
reason and reference, native response references, tool outcomes, change references (`agent-step` or
`unattributed`), verification evidence, labelled agent assessment excerpts, outstanding failures and interactions,
residual activity (`none-known`, `known`, `unknown`), gaps and `complete`.

`assessment` defaults to `unassessed`. `verified-success`, `partial` and `failed` must name at least one criterion and
at least one piece of `VerificationEvidence` (a captured verification or a user confirmation), so an
`execution.succeeded`, an empty busy period or a tool's success flag cannot express objective success. A terminal
event also does not mean background jobs stopped; that is `residual`.

## 8. Observations for B

`Observation` is a union on `kind`: `commentary`, `tool`, `interaction`, `execution`, `connection`, `recovery`,
`report`. Each carries the association (`task`, `run`, `submission`, `certainty`), the native source (server,
session, event, seq), `attribution` (run, child or untracked, with the parent), the observation time, the run
`revision`, bounded content with completeness, and `activity` (`continuing`, `suspended`, `ended`, `unknown`).
`report` observations carry the report ID and version.

B consumes observations through the main coordinator and may process them asynchronously; ingestion never awaits
character generation. Rules:

1. Identify revisions by native identity and content position (message, ordinal, range). Identical text is not a
   duplicate.
2. Internal reasoning and title generation are not observations.
3. Restart notices, instruction synthetics and subagent completion messages do not end a submission's activity
   range.
4. Associate activity with tracked work only where the evidence supports it; otherwise `certainty: "ambiguous"` or
   `"untracked"`.
5. A terminal observation invalidates stale progress narration at once. Final narration uses the version from the
   report observation.
6. Resumed activity or late evidence advances the revision and invalidates outdated final narration.
7. Reconnection restores factual state by snapshot without replaying historical speech.
8. A character failure cannot change execution state or report availability.

Snapshots are authoritative for presentation; observations are incremental delivery, not a durable journal.

## 9. Limits

`ExecutionLimits` bounds instructions (32,768 code units), context text (16,384 each, 32 entries), excerpts (4,096),
labels (512), locations (4,096) and lists (256 entries). Field bounds alone do not bound a payload: 32 full context
entries of three-byte characters encode to more than 1.5 MB. So every top-level payload (`SubmitRequest`,
`SubmitReply`, `InterruptRequest`/`Reply`, `ReconcileRequest`/`Reply`, `GetReportRequest`/`Reply`,
`ExecutionSnapshot`, `Report`, `Observation`, `InspectServerRequest`/`Reply`) also checks that its UTF-8 JSON is at
most `ExecutionLimits.payloadBytes` (1 MiB, the Ipc limit in
[`architecture.md`](architecture.md#93-control-events-and-bulk-output)). The check runs on decode and encode, counts
nested collections and multi-byte text, and rejects; it never truncates an instruction, configuration or permission
rule. Bulk output stays in native history; payloads carry references and bounded excerpts. There is no universal
shell-output parser and no transcript copy.

## 10. Example: permission pending, disconnect, reconciliation, incomplete end

Abbreviated `ExecutionSnapshot` revisions for one submission (the full fixtures are in
[`contract.test.ts`](../../packages/gui-extensions/src/kurisu/contract.test.ts)):

```jsonc
// r3: dispatch reply not yet received, but the delivery event arrived; a write waits for permission
{ "revision": 3, "submission": { "admission": { "state": "dispatching", "at": 900 },
    "delivery": { "state": "delivered", "at": 950, "source": "event" } },
  "execution": { "state": "running", "since": 940, "lastObservedAt": 1000 },
  "connection": { "state": "connected", "since": 100 },
  "interactions": [{ "kind": "permission", "request": "per_…", "status": { "state": "pending", "since": 1000 }, "complete": true }],
  "report": { "state": "none" }, "assessment": { "state": "unassessed" } }

// r4: stream lost; the last observation is kept and the present is unknown
{ "revision": 4, "connection": { "state": "disconnected", "since": 1100, "lastConnectedAt": 1090 },
  "execution": { "state": "unknown", "since": 1100, "lastObservedAt": 1000, "lastObserved": "running", "reason": "disconnected" } }

// r5: reconnected and reconciled from snapshots; the session ended while disconnected
{ "revision": 5, "submission": { "admission": { "state": "accepted", "at": 2050, "source": "snapshot" } },
  "connection": { "state": "connected", "since": 2040 },
  "execution": { "state": "ended", "at": 1900, "lastObservedAt": 2050, "end": { "kind": "completed" } },
  "interactions": [{ "kind": "permission", "request": "per_…", "status": { "state": "gone", "at": 2050, "disposition": "unknown" } }],
  "report": { "state": "incomplete", "report": "krp_01", "version": 1 },
  "gaps": [{ "source": "event-stream", "from": 1100, "until": 2040 }, { "source": "interaction-disposition" }],
  "assessment": { "state": "unassessed" } }
```

The permission is not reported as approved, the end is `completed` but not success, and the report says what is
missing.

## 11. Dependencies and verification

Milestone 2 status; Milestone 3 additions are in section 12.

- **Upstream recovery fix**: tracked separately on the local branch `decline-interrupt-reason` (not merged). The
  contract represents both behaviours: before the fix a denial appears as `suspended { cause: "native-shutdown" }`,
  after it as `ended { interrupted { by: "user" } }`.
- **Proven here** (schema tests in `contract.test.ts`): requests decode and survive JSON round trips; missing identity
  or configuration and continuation overrides are rejected; admission, delivery and execution are independent;
  disconnection keeps the last observation; interactions keep distinct identities and owners; a vanished interaction
  has no decision; parent and child activity differ; recovered activity keeps its run and records uncertainty;
  verified success needs evidence; revisions and incomplete evidence survive serialization; the live Ipc is
  unchanged.
- **Not proven here** (acceptance requirements for the handler milestones): duplicate prevention, the single active
  slot, stale-narration rejection, reconnection behaviour and anything that talks to a service.

## 12. Service inspection and session preparation (Milestone 3)

One owner, `createExecution` in
[`kurisu/execution/execution.ts`](../../packages/gui-extensions/src/kurisu/execution/execution.ts), runs inside the
existing main coordinator ([`kurisu/main.ts`](../../packages/gui-extensions/src/kurisu/main.ts)). Operations run one at
a time. Nothing here sends a prompt, starts model execution, answers interactions, interrupts, deletes or asks
OpenCode to resume. (Observation of the prepared sessions arrived in Milestone 4, section 13.)

**Public: `inspectServer({ server })`.** The only new Ipc method. It resolves `ctx.serverEndpoints.get(server)` afresh,
calls `server.info` through the public promise client with a 15 s timeout and the instance's lifetime signal, and
validates the answer with the public `ServerInfo` schema from `@opencode/protocol`. It returns `available { server, at,
version, local }` or `failed { error, summary }` with `endpoint-unavailable`, `authentication-failed`, `unreachable` or
`unsupported-response` and a fixed summary. An unknown server is unavailable: nothing is scanned, discovered, launched or
substituted. No credential, URL, request or native error text is returned or logged. Success proves that `server.info`
worked with the current endpoint, not that later execution will.

**Internal operations.** The future submit handler calls these; it owns submission-key deduplication and allocates
submission and prompt identities, which this milestone does not.

| Operation | Behaviour |
|---|---|
| `prepare({ configuration, task? })` | Agent mode only. Refuses when the stored envelope is unreadable or another run holds the slot (`creating`, `uncertain`, or blocked by external activity). Inspects the endpoint, then synchronously persists the new run ID, task ID, caller-generated native session ID (`SessionID.create()`), configuration and `creating` intent. Only then calls `session.create` with that ID, `location.directory`, agent, model and permission rules, reads the session back, verifies it, and persists `ready` last |
| `retry(run)` | Re-inspects, reads the persisted session ID first, and creates again only when the service says it does not exist, with the same ID and original configuration. A ready run is revalidated, not recreated |
| `validate(run)` | Read-only. Compares workspace, agent, full model reference and ordered permission rules, and reads `session.active` and the inbox |
| `restore()` | Runs `validate` for every saved run at extension start. An unavailable endpoint leaves the record unchanged |

Rules the implementation enforces:

- **Persist before mutate.** If the intent cannot be written, no native request that changes anything is sent.
- **Verify every creation path.** OpenCode's same-ID create returns the existing session and ignores the new
  configuration, so the requested configuration is never assumed applied.
- **Native comparison semantics.** Workspace is compared as the exact string the service stored, with no local path
  resolution (wrong for a remote workspace). An absent model variant equals `"default"`, as session info reports it
  (found by the live smoke test). Permission rules are compared in order, since the last match wins.
- **Never repair.** Divergence, a missing session and a changed native identity (project or creation time differ from
  the verified checkpoint) become `blocked`. Nothing calls model switch, agent switch, move, update or create to fix
  them, and a confirmed session that disappears is never recreated.
- **External work is not adopted.** No KURISU submission exists yet, so an active session or pending inbox input means
  work started elsewhere: `blocked { external-activity }`, which also holds the managed slot.
- **Uncertainty is kept.** A failed create that may have committed is `uncertain { acknowledgement-lost }`; a declared
  refusal is `blocked { creation-rejected }`. A failed read on a verified run leaves it `ready` and reports the endpoint
  unavailable; on anything unverified it is `uncertain { verification-unavailable }`. A write failure after creation
  leaves the durable `creating` intent, which the next load reconciles read-only.
- **Lifetimes.** A caller's signal (a closed window) ends only its wait; the owner finishes the operation. Disposal
  aborts in-flight requests and nothing more is persisted, so a creation that may have committed stays `creating` for
  the next instance. Neither interrupts, deletes or rolls back anything.

**Store.** One main store, `executionReferences`, declared in
[`kurisu/index.ts`](../../packages/gui-extensions/src/kurisu/index.ts) as raw JSON and decoded by the owner as a
versioned envelope (version 1 in Milestone 3, version 2 since Milestone 4; see section 13). Each run holds its task and run IDs, configuration (with server and
environment), native session ID, creation time, preparation state and the verified native checkpoint (project ID and
session creation time). A store-level decode fallback would turn an unreadable value into an empty list; with raw JSON
an unsupported or malformed envelope blocks new preparation and stays stored for diagnosis. No credential, transcript,
tool output or copy of the native database is stored.

**Limits.** The SDK server ID is the logical association. A PID or port change is not proof that the native database
changed, and a successful inspection is not proof that it stayed the same (hence the checkpoint). Environment
selection only names the endpoint; it provisions nothing. Workspace selection is not a sandbox. At app start the
extension's restore ran before the sidecar was ready (observed), so it returned unavailable. Since Milestone 4 the
observer's stream keeps retrying with backoff and reconciles once the endpoint exists; there is still no polling of
preparation itself. A `ready` association does not mean that observation is connected or
that a prompt may be sent.

## 13. Live observation and snapshot reconciliation (Milestone 4)

The owner observes every **verified** association (one with a checkpoint) and exposes factual state to A and bounded
observations to B. It still submits no prompt, answers no interaction, interrupts nothing and builds no report:
`report.state` stays `none` and `assessment` stays `unassessed`. Code:
[`observer.ts`](../../packages/gui-extensions/src/kurisu/execution/observer.ts) (projection and reconciliation),
[`stream.ts`](../../packages/gui-extensions/src/kurisu/execution/stream.ts) (connections),
[`references.ts`](../../packages/gui-extensions/src/kurisu/execution/references.ts) (stored associations),
[`native.ts`](../../packages/gui-extensions/src/kurisu/execution/native.ts) (public wire boundary).

### Ipc

| Operation | Behaviour |
|---|---|
| `listRuns({ cursor? })` | Saved associations in creation order, 64 per page; `cursor` is the last run of the previous page |
| `getExecution({ run })` | The cached `ExecutionSnapshot`; never contacts the service |
| `reconcile({ run })` | Reads native snapshots and merges them; concurrent calls for a run share one refresh |
| `getActivity({ run, session?, cursor? })` | A page of native history (16 messages) as `recovered` commentary and tool observations, at most 64 items and 1 MiB, oldest first; `session` must be the run's or a verified descendant (`session-not-tracked` otherwise) |
| event `executionChanged` | A run's snapshot after any change; reload with `getExecution`, events are not durable history |
| event `observation` | A `live` observation; recovered history is never delivered here |

Failures are typed `ReadFailure`s (`run-not-found`, `store-invalid`, `endpoint-unavailable`, `authentication-failed`,
`unreachable`, `unsupported-response`, `session-not-tracked`). Every outbound payload is validated against its Ipc
schema (including the 1 MiB budget) before emission, because the host only logs encoding failures; a payload that
cannot be represented sets `observation.failure: "unrepresentable"` and withdraws readiness.

### Contract additions

- `ExecutionSnapshot.observation` (`ObservationStatus`): `readiness` (`ready` only while the stream is connected and the
  run was reconciled on that connection), `reconciliation` (`never`, `running`, `current`, `stale`, `failed` with a
  `ReadFailure`), `origin` (`external` for any observed work, since KURISU has submitted none), `pendingInput` and
  `failure` (`recording-failed` or `unrepresentable`).
- `ExecutionSnapshot.interactionTotal`: every tracked interaction, when `interactions` had to be bounded.
- `Observation.delivery` (`live` or `recovered`) and `Observation.origin` (`kurisu`, `external`, `unknown`). No
  submission ID is ever invented for external work.
- `EndReason.interrupted.by` gained `unknown` (an idle marker records an interruption but not its reason) and gaps gained
  the `commentary` source.

### Streams

- One public `event.subscribe()` consumer per SDK server ID, shared by every run and window; the iterator is consumed at
  once (subscribing alone does not connect). Each attempt resolves the endpoint afresh.
- `server.connected` then reconciliation of every tracked run on that server gives readiness. An internal
  `whenReady(run, { signal, timeout })` is the gate for Milestone 5's submission route.
- Reconnection after end, error or overflow uses 1, 2, 4, 8, 16 s, then 30 s. A stream with no activity (events or the
  service's 15 s heartbeats, through `onActivity`) for 45 s is replaced. The 15 s request timeout is not applied to it.
- A main-owned 15 s timer re-resolves each tracked server's endpoint; a changed URL or credential replaces the
  generation. Comparison data stays in memory.
- Generations: late results from an obsolete connection are dropped. Disposal stops streams, timers and requests; no
  cleanup path calls native interruption.
- A disconnect is reported once per outage (only for a generation that had connected). It keeps the last observation
  and its time, sets execution `unknown { reason: "disconnected" }`, withdraws readiness and opens one `event-stream` gap,
  closed (with `until`) by the next successful reconciliation. A failed reconciliation on a live connection is retried
  with the same backoff.

### Event projection

Correlated by server plus native session, never by the selected tab. Interpreted: execution started, succeeded,
failed, interrupted; text started, delta, ended; tool input started (it carries the name), called, progress, success,
failed; inbox enqueued, delivered, cancelled; restart notices; child creation; agent, model, permission and location
changes and deletion (each triggers a read-only reconciliation); permission asked and replied; form created, replied and
cancelled. Reasoning, title generation, catalogue updates and unrelated sessions are ignored. Child sessions are tracked
only when a parent relationship establishes them (a creation event or paged session listing); nothing is attributed by
timing or text.

- Text is keyed by session, message and ordinal, and tools by call; fragments and progress are coalesced and published
  at most every 250 ms. A text ending or tool result is an authoritative replacement. Duplicate event IDs are ignored;
  identical text in different messages is not a duplicate.
- Lifecycle and interaction changes publish at once; pending text is flushed before a terminal so progress never
  follows it.
- Buffers are bounded (128 text and 128 tool entries per run); evicting unpublished output records a gap. Excerpts are
  bounded with completeness markers; native references stay exact.
- The reader never awaits HTTP, storage-heavy work or B. B's listeners run later and are never awaited; a failing or
  stalled listener changes nothing.
- Native work in a ready association blocks it with `external-activity` (the work is observed, never adopted). A block
  never lifts automatically; a stronger reason (divergence, identity change, missing session) may replace a weaker one.

### Reconciliation

After every connection, explicit `reconcile`, blocked-run validation and configuration event: session identity and
configuration, verified children (paged `session.list` by parent, bounded to 64 sessions), `session.active`, the inbox,
the newest 50 messages, and pending permissions and forms of every tracked session. `session.log` is not used (the
managed service keeps no replayable payloads, Milestone 1).

- Merge: execution and interactions are skipped if live events changed them while the reads were in flight; the run is
  then read again. Buffered text is never replayed over a snapshot.
- Lifecycle: an active session is `running`; the newest activity message decides otherwise. An idle marker newer than
  any work ends the period (`completed`, `error` or `interrupted { by: "unknown" }`); an older idle marker never ends
  newer work; work after the last marker with nothing active is `unknown` (`suspended` stays suspended). A session with
  no activity messages is `not-started`. A missing confirmed session is blocked and its present `unknown`.
- Interactions: pending requests are taken as listed; one that left the pending set without an observed reply becomes
  `gone` with disposition `unknown`, never approved, denied or answered. Non-question forms stay generic linked forms.
- Restart notices are a `recovery` observation, never a new submission. A successful reconciliation emits one compact
  `recovery` notice (`reconciled`, or `gap` with the closed gap), not historical speech.

### Persistence (envelope version 2)

Each record adds `reserved` (the highest revision it may publish), a compact `observed` lifecycle (state, time, end)
and up to 8 gaps. Version 1 envelopes migrate explicitly at startup; unreadable or unsupported ones are kept and block
new work. Revisions are reserved 256 at a time before use and continue above the saved reservation after a reload. A
failed reference write sets `failure: "recording-failed"` and withdraws readiness while the stored references stay
intact. Writes are serialised through JSON, since desktop main storage refuses non-JSON values such as `undefined`.
No transcript or event journal is stored.

### Milestone 3 review corrections

- A session that was verified once (it has a checkpoint) is never recreated: a transient read failure no longer erases
  that fact, and a later missing answer blocks it as `missing-session`.
- Blocked runs can be refreshed read-only: their execution facts update, and the block stays.
- Each operation resolves one endpoint and inspects and acts through that same client.
