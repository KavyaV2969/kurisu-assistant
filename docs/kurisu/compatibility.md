# Compatibility

| Component | Pinned version |
|---|---|
| OpenCode (upstream) | `v2.0.32` (`anomalyco/opencode@843a6c5`), remote `upstream`; `upstream/dev` fetched for reference |
| Bun | `1.4.2` (root `packageManager`) |
| Electron | `44.4.5` (resolved from the lockfile) |
| Node on the baseline machine | `26.7.0` (only used for the debugging helpers; the app uses Electron's) |
| Claude Agent SDK | not yet pinned (Stage 1 spike) |
| Character model | not yet selected (Stage 1 spike) |

The specification's section 29 was inspected at dev commit `63c1a27`, which is not in this fork's history; the tag
above is the pinned baseline. Results for this baseline are in [`baseline.md`](baseline.md).

## Public API dependencies

The execution bridge depends on these public client calls (traced and exercised in
[`execution-trace.md`](execution-trace.md)); recheck them on every upstream merge:

- `event.subscribe` through the shared promise-client wrapper, and the `server.connected`-first ordering of
  `/api/event`;
- `session.create` (explicit `location`, caller `id`, `permissions`), `session.get`, `session.active`,
  `session.prompt` (caller `id`, explicit `delivery: "queue"`, `resume: true`), `session.inbox.list`,
  `session.message.get` (exact delivered prompt ID), `message.list`, and `session.interrupt` (live since Milestone 6);
- `permission.list/get` and `session.form.list` for observation only;
- the `session.inbox.*`, `session.execution.*`, `session.step.*`, `session.text.*`, `session.tool.*`,
  `permission.asked/replied` and `form.*` event shapes and their `sessionID`, `inboxID`, `assistantMessageID`, tool
  call and request ID fields;
- main-process `ctx.serverEndpoints.get(id)` and renderer `ServerRef.client`;
- `server.info` validated with `ServerInfo` from `@opencode/protocol` (a `gui-extensions` dependency since Milestone 3),
  `session.get` validated with `Session.Info` plus `Location.PublicRef` from `@opencode/schema`, and the shapes of
  `session.active` and `session.inbox.list`, and prompt replies validated with `SessionInbox.User`.

Experimental routes considered but not used: `session.wait`, `session.log`.

## Confirmed recovery limitations (v2.0.32)

Observed on 18 October 2026; evidence in [`evidence/execution-recovery/`](evidence/execution-recovery/README.md).

- A permission rejection without a message, and (by source) a cancelled question, settle as
  `session.execution.interrupted` with `reason: "shutdown"`. The recovery claim is kept and the service resumes the
  session at its next start **on the unpatched baseline**. KURISU now integrates the narrow `StepDeclinedError` fix
  from `decline-interrupt-reason` (`cb35924026`): these user-caused ends settle as `interrupted(user)` and release
  the claim. Actual shutdown/process death still preserves recovery. See
  [`execution-trace.md`](execution-trace.md#fix-integrated-in-kurisu).
- The managed service does not persist durable event payloads, so `session.log` replays nothing before `log.synced`.
- Pending permissions and forms are process memory. Interrupt and process death remove them without a
  `permission.replied` event.
- After a restart, the first recovery events are committed before subscribers can connect.
- `session.status` and `session.idle` are declared public events but are not emitted.

## Session preparation dependencies (Milestone 3)

Observed and relied on; recheck on upstream merges:

- `session.create` with an existing ID returns that session and ignores the new configuration.
- Session info reports an absent model variant as `"default"` (`core/src/session/info.ts`).
- `location.directory` is stored as given; the owner compares it as an exact string.
- At app start the KURISU main entry can run before the sidecar endpoint exists, so startup validation returns
  unavailable. Since Milestone 4 the stream reconnects and reconciles once it exists; this happened again in Milestone 5.

## Observation dependencies (Milestone 4)

Observed and relied on; recheck on upstream merges:

- `/api/event` sends `server.connected` after the subscriber is registered, a heartbeat every 15 seconds, and the event
  shapes in `SessionEvent`, `Permission.Event` and `Form.Event` (validated with those public definitions).
- The tool name arrives on `session.tool.input.started`; `session.tool.called` does not repeat it.
- `message.list` (validated with the public `PublicSessionMessage`), `session.list` with `parentID`, `permission.list` and
  `session.form.list` are the snapshot sources; `session.log` is not used.
- A respawned service can refuse its first reads after the stream reconnects; reconciliation retries.
- Desktop main storage encodes stores with `Schema.toCodecJson` and refuses non-JSON values.

## Durable submission dependencies (Milestone 5)

- One synchronous main-store replacement persists the whole version-3 envelope before native mutation. Version 1/2
  associations and revision reservations migrate; minimal submission-key records are retained across continuations.
- `session.prompt` acknowledges durable inbox admission, not delivery, execution or success. Reply/event ordering is
  not guaranteed. An exact user message proves delivery; an exact inbox item proves pending admission.
- Native same-ID admission is idempotent while pending or delivered, but cancellation allows reuse and even an
  already-delivered retry can wake an empty busy period. Consequently, **KURISU never retries a prompt after recording
  its dispatch attempt**, including after acknowledgement loss/reload. It reconciles read-only and keeps uncertainty
  rather than allocating another ID. Only an explicit identical Agent-mode request may resume a never-attempted record.
- There is **no atomic native “submit only if still idle with this configuration” precondition**. A locally current
  generation/revision/endpoint guard prevents known-stale dispatch; native input/configuration can still race it.
  Explicit queue delivery avoids steering competing work. KURISU exposes divergence and does not reconfigure or repair.
- Native prompt admission can commit a staged revert. KURISU checks it and withholds submission; it sends neither
  revert clear nor commit. Recheck this behaviour and session-info revert shape on every upstream merge.
- Child discovery uses `session.list` cursors until exhausted or 64 total tracked sessions. Incomplete inspection
  records a limitation and prevents both dispatch and release based on apparently idle children.
- Execution events have session IDs, not a per-submission execution ID. Delivery/history ordering supports managed
  attribution; pre-delivery activity stays uncertain, synthetics do not establish a new user boundary, and a terminal
  after delivery establishes an observed end only. Tool execution can repeat under native restart recovery.
- The smoke evidence uses the production owner and persisted row, not a renderer IPC client/native UI clicks. Real
  main registration and IPC codecs are covered by tests; that does not substitute for the remaining live UI smoke.

## Interruption and report dependencies (Milestone 6)

Observed and relied on; recheck on upstream merges:

- `session.interrupt({ sessionID, resume: false })` answers `{ interrupted }` (`false` for an idle session) and leaves
  queued inbox input parked. It targets the session; there is no precondition naming the busy period, so a stop can
  reach work that started after KURISU's last check. A native interrupt removes pending permissions without a
  `permission.replied` event.
- `session.step.started` names the assistant message a step writes, which is how message ownership is fixed. Child
  sessions are linked to the turn that created them through `session.created` with `parentID`.
- Report ranges come from `message.list` cursor paging (newest first) back to the submission's prompt, a `user` message
  with the prompt ID. Assistant messages carry `snapshot { start, end, files }`, used as change references; no session
  diff is used.
- The shell tool's result metadata (`core/src/tool/plugin/shell.ts`) is `{ status, truncated, exit?, signal?,
  timeout?, shellID? }`; `status: "running"` means backgrounded. A backgrounded shell settles with a synthetic message
  whose metadata is `{ source: "shell", shellID, state }` (`core/src/shell/result.ts`). Other tools' metadata is not
  interpreted.
- Opening the native session view attaches the browser pane; upstream's browser plugin appends
  `{ action: "browser", resource: "*", effect: "allow" }` in `plugin-browser/src/connection.ts` (`grant` in `attach`).
  KURISU accepts extra copies of exactly that rule while preserving every requested rule and its order. Full observed
  permissions remain visible; requested configuration is never rewritten. This exception also applies to interruption
  validation. Other permission, model, agent, workspace and identity changes still block. See the accepted
  [browser policy](native-browser-permission.md) and execution-contract section 16.
- This deliberately accepts upstream's automatic browser access, including when it overrides a requested browser
  deny/ask or survives a crash. The rule has no writer provenance on the public surface; the exception recognises its
  exact shape, not who wrote it. Detaching removes a matching grant, but switching sessions does not detach.
- A saved permissions-only block can recover read-only only while a fresh, complete reconciliation finds an extra
  browser grant, an otherwise matching verified identity/configuration, and no external activity. An exact match with
  no extra grant cannot explain an old block and does not lift it. Other blocks remain in place.

## Character generation dependencies (Milestone B1)

Observed and relied on; recheck on upstream merges:

- `client.generate.text` calls `POST /api/experimental/generate` and returns the unwrapped `{ text }`
  (`packages/protocol/src/groups/generate.ts`). The route is stateless: its request is `{ prompt, model }` and it exposes
  no tools, no usage accounting, no output-token limit and no structured-output field. B3 therefore requests JSON in the
  prompt and validates it locally. If upstream changes that payload, the capability table in
  `docs/kurisu/provider-capabilities.md` must be re-derived.
- `GenerateHandler` reports a bad model as `400 InvalidRequestError` and every other generation failure as
  `503 ServiceUnavailableError`; a provider without credentials uses the message "Generation credentials are
  unavailable". The classifier keys the credential case on that message, so a reworded message would become
  `provider-error` rather than `authentication-failed`.
- Cancellation is enforced client-side (abort plus the durable chat request's conversation/request-id/revision
  identity). Whether OpenCode stops the upstream provider's generation is unmeasured; correctness does not depend on it.
