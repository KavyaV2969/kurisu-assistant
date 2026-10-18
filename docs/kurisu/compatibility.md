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

The execution bridge will depend on these public client calls (traced and exercised in
[`execution-trace.md`](execution-trace.md)); recheck them on every upstream merge:

- `event.subscribe` through the shared promise-client wrapper, and the `server.connected`-first ordering of
  `/api/event`;
- `session.create` (explicit `location`, caller `id`, `permissions`), `session.get`, `session.active`,
  `session.prompt` (caller `id`, `resume`), `session.inbox.list`, `session.interrupt`, `message.list`;
- `permission.list/get` and `session.form.list` for observation only;
- the `session.inbox.*`, `session.execution.*`, `session.step.*`, `session.text.*`, `session.tool.*`,
  `permission.asked/replied` and `form.*` event shapes and their `sessionID`, `inboxID`, `assistantMessageID`, tool
  call and request ID fields;
- main-process `ctx.serverEndpoints.get(id)` and renderer `ServerRef.client`;
- `server.info` validated with `ServerInfo` from `@opencode/protocol` (a `gui-extensions` dependency since Milestone 3),
  `session.get` validated with `Session.Info` plus `Location.PublicRef` from `@opencode/schema`, and the shapes of
  `session.active` and `session.inbox.list`.

Experimental routes in use or considered: `session.wait`, `session.log`.

## Confirmed recovery limitations (v2.0.32)

Observed on 18 October 2026; evidence in [`evidence/execution-recovery/`](evidence/execution-recovery/README.md).

- A permission rejection without a message, and (by source) a cancelled question, settle as
  `session.execution.interrupted` with `reason: "shutdown"`. The recovery claim is kept and the service resumes the
  session at its next start. Upstream defect; follow-up in [`execution-trace.md`](execution-trace.md#blockers-and-follow-up).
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
  unavailable until an explicit check.

## Observation dependencies (Milestone 4)

Observed and relied on; recheck on upstream merges:

- `/api/event` sends `server.connected` after the subscriber is registered, a heartbeat every 15 seconds, and the event
  shapes in `SessionEvent`, `Permission.Event` and `Form.Event` (validated with those public definitions).
- The tool name arrives on `session.tool.input.started`; `session.tool.called` does not repeat it.
- `message.list` (validated with the public `PublicSessionMessage`), `session.list` with `parentID`, `permission.list` and
  `session.form.list` are the snapshot sources; `session.log` is not used.
- A respawned service can refuse its first reads after the stream reconnects; reconciliation retries.
- Desktop main storage encodes stores with `Schema.toCodecJson` and refuses non-JSON values.
