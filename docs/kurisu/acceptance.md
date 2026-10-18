# Acceptance

Tracks the section 26 scenarios and the section 31 feature matrix in `architecture.md`. None of those product
scenarios has been verified yet: no KURISU bridge exists. The [Stage 1 baseline](baseline.md) records the unmodified
desktop and is kept as historical evidence.

## Milestone 1: execution trace and recovery semantics

Verified on 18 October 2026 at `dd6be3d4f3` against an isolated service (`bun run kurisu:dev --mock`, fresh disposable
profile). These are native OpenCode behaviours the bridge will depend on, not KURISU features. Details and the
source-derived expectations are in [`execution-trace.md`](execution-trace.md).

| Scenario | Result | Evidence |
|---|---|---|
| Permission denied, then restart | Verified, anomaly confirmed: denial ends as `interrupted(shutdown)`, keeps the recovery claim, and is resumed at the next service start (reproduced twice) | [`s1-permission-denied.json`](evidence/execution-recovery/s1-permission-denied.json) |
| Explicit interrupt while a permission is pending, then restart | Verified: `{ interrupted: true }` before settlement, then `interrupted(user)`; not resumed; no `permission.replied` for the abandoned request | [`s2-explicit-interrupt.json`](evidence/execution-recovery/s2-explicit-interrupt.json) |
| Process death during active execution | Verified with the isolated service killed and respawned by the isolated desktop: claimed turn resumed, stale tool failed, pending request vanished | [`s3-process-death.json`](evidence/execution-recovery/s3-process-death.json) |
| Completed execution, then restart | Verified: not rerun across two restarts | [`s4-completed.json`](evidence/execution-recovery/s4-completed.json) |
| Idle interrupt | Verified: `{ interrupted: false }`, no events, state unchanged | [`s5-idle-interrupt.json`](evidence/execution-recovery/s5-idle-interrupt.json) |
| Prompt ID reuse | Verified: first admission wins, pending and delivered; cross-session and cross-type reuse conflict; a retry can start an empty busy period | [`prompt-identity.json`](evidence/execution-recovery/prompt-identity.json) |
| Durable session log replay | Not available on the managed service: replay returns only the `log.synced` watermark | [`durable-log-and-claims.json`](evidence/execution-recovery/durable-log-and-claims.json) |
| Graceful shutdown | Not observed live (no graceful stop path on Windows); covered by the upstream teardown test, which passed | [`execution-trace.md`](execution-trace.md#expected-and-observed) |

Existing Core tests run in this milestone: 587 pass across 12 files (execution, run coordinator, prompt, wait, log,
create, permission, bus, runner, projector, view, tool events). No tests were added.

## Milestone 2: execution contract

Defined on 18 October 2026: schemas in
[`kurisu/contract.ts`](../../packages/gui-extensions/src/kurisu/contract.ts), semantics and proposed ownership in
[`execution-contract.md`](execution-contract.md). This proves representability and validation only; no handler,
service connection or recovery exists yet, and A and B have not yet reviewed the proposed ownership.

| Requirement | Result | Evidence |
|---|---|---|
| New-run and continuation requests decode and survive a JSON round trip | Verified | `contract.test.ts` |
| Missing identity or configuration, and continuation configuration overrides, are rejected | Verified (each forbidden key) | `contract.test.ts` |
| Admission, delivery and execution are independent, including delivery before the submit reply | Verified | `contract.test.ts` |
| Connection loss keeps the last observation while execution is unknown | Verified | `contract.test.ts` |
| Interactions keep distinct request identities and owning sessions; a vanished one carries no decision | Verified | `contract.test.ts` |
| Parent and child activity are distinguishable; recovered activity keeps its run and records uncertainty | Verified | `contract.test.ts` |
| Verified success cannot be expressed without criteria and evidence | Verified | `contract.test.ts` |
| Report revisions and incomplete evidence survive serialization | Verified | `contract.test.ts` |
| The live `Kurisu` Ipc exposes only `mode` and `setMode` | Verified | `contract.test.ts` |
| Duplicate prevention, single active slot, stale-narration rejection, reconnection | Not implemented; acceptance requirements for the handler milestones | [`execution-contract.md`](execution-contract.md#4-operations-payloads-now-handlers-later) |

Three guards (forbidden continuation keys, required assessment evidence, `gone` without a decision) were each
weakened once to confirm their test fails.

Review correction (Milestone 3): field limits did not bound the encoded size; a schema-valid request encoded to
1,574,975 bytes. Every top-level payload now enforces the 1 MiB UTF-8 budget, and preparation is a separate state
from execution (`not-started` replaces reporting an empty session as `starting`).

## Milestone 3: authenticated connection and session ownership

Verified on 18 October 2026 on branch `session-ownership` (Milestones 1 and 2 integrated on top of `origin/main`).
Semantics are in [`execution-contract.md`](execution-contract.md#12-service-inspection-and-session-preparation-milestone-3).
Tests drive `createExecution` and the `inspectServer` Ipc codecs against a loopback stand-in service through the
real public client ([`execution.test.ts`](../../packages/gui-extensions/src/kurisu/execution/execution.test.ts)); the
smoke test used the live isolated service ([`smoke.json`](evidence/session-ownership/smoke.json)).

| Scenario | Result | Evidence |
|---|---|---|
| Selected endpoint unavailable | Typed `endpoint-unavailable`; no request, fallback or creation | test; smoke (`remote-1`) |
| Authentication failure, malformed answer, unreachable service | `authentication-failed`, `unsupported-response`, `unreachable`; reply contains no credential, URL or native message | test |
| Successful inspection | `available` with version and `local`; only `GET /api/info` sent | test; smoke |
| Fresh preparation | Explicit directory, agent, model and permission rules; the stored record held the session ID and `creating` intent when the create request arrived | test; smoke |
| Repeated preparation of the same run | Same native session; no second create | test; smoke |
| Same-ID session with different configuration | `blocked { divergent-configuration }`; no corrective request | test; smoke (first attempt, variant bug, see below) |
| Lost creation acknowledgement | `uncertain`; retry reads first and finds the session (no second create); a never-committed create is retried with the same ID | test |
| Persistence failure before creation | `recording-failed`; zero native mutations; store unchanged | test |
| Persistence failure after creation | Durable `creating` intent kept; next load adopts the same session; one create in total | test |
| Reload or renderer closure | Caller gets `cancelled` while the owner finishes; reload restores read-only; only info, create, get, active and inbox requests ever sent; no prompt, resume or interrupt | test; smoke (0 model requests in three launches, 0 messages) |
| Existing session missing, busy or externally changed | `blocked` (`missing-session`, `external-activity`, `divergent-configuration`); never recreated or repaired; busy external work holds the slot | test |
| Oversized Unicode or nested payload | Rejected by the aggregate 1 MiB byte check; a large in-budget Unicode request round-trips untruncated | `contract.test.ts` |

The live smoke test found one defect, now fixed: OpenCode reports a model requested without a variant as
`variant: "default"`, so the first live preparation was blocked as divergent (correctly, without repair). The comparison
now treats an absent variant as `"default"`, with a regression test that fails without the fix.

After the reload, the extension's restore ran before the sidecar was ready and returned `unavailable`, leaving the
record unchanged; an explicit validation afterwards returned the same run and session as `ready`.

Not covered: `inspectServer` called from a window of the live app (the codecs and handler are tested; the live call
was made from the smoke script through the same production function). Five key guards were each broken once to
confirm a test fails (write-before-create, divergence detection, read-before-retry, slot holding, byte budget).

## Milestone 4: live observation and snapshot reconciliation

Verified on 19 October 2026 on branch `live-observation` (built on Milestones 1 to 3). Milestone 3's evidence above is
unchanged; the rows below are new verification. Semantics are in
[`execution-contract.md`](execution-contract.md#13-live-observation-and-snapshot-reconciliation-milestone-4). Tests drive
the production owner and the real public client against a loopback stand-in with a controllable event stream
([`execution.test.ts`](../../packages/gui-extensions/src/kurisu/execution/execution.test.ts)); the live run is in
[`live-observation/smoke.json`](evidence/live-observation/smoke.json).

| Scenario | Result | Evidence |
|---|---|---|
| Confirmed session, transient failure, then missing | Unavailable, then `blocked { missing-session }`; one create in total | test |
| External activity blocks a run, then ends | Blocked run re-read: execution `running` then `ended`; block kept; work not adopted | test; smoke |
| Two windows on one server | One native stream for two runs and repeated reads | test |
| Permission right after connection | Pending with its exact identity after reconciliation | test |
| Unrelated session and verified child | Unrelated ignored; child commentary attributed `child` with its parent | test |
| Identical text, duplicate event, revised text | Two messages kept; duplicate ignored; ending replaces fragments | test |
| Snapshot after newer live events | Running state and pending interaction survive; run read again | test |
| Stream ends, stalls (45 s, fake timers) or breaks | Readiness withdrawn, one gap, reconnect, reconciliation, gap closed | test; smoke (three service kills) |
| Endpoint or credential change (15 s check, fake timers) | New stream with the new credential; reconciled | test |
| Old outcome with newer work | `unknown`, then `running`; never `ended` | test |
| Permission or form vanishing during a disconnect | `gone` with disposition `unknown` | test; smoke |
| Character consumer fails or stalls | Ingestion and A's state continue | test |
| Reload | Revisions rise across the reload; only recovery notices emitted; history returned as `recovered`; no execution request | test; smoke (in-app reservations 256, 512, 768, 1024) |
| Large output and many interactions | 300 interactions bounded with `interactionTotal`; 100,000-character text marked incomplete; activity page omits 16 of 80 | test |
| Critical reference write fails | `recording-failed`, not ready, references unchanged | test |
| Version 1 envelope | Migrated to version 2 with the same run and session | test |
| Bridge requests | Only GET requests (the event stream included) from the observing owner; native history holds only the user's prompts and service restart notices | smoke |

The live run found five defects, all fixed with tests (details in the smoke evidence): in-app reference writes failed on
`undefined` values, each failed reconnection added a gap, a failed post-reconnect reconciliation was not retried, tool
names were lost across a disconnect, and gaps from an earlier instance stayed open after reload.

Not covered: the IPC events reaching a real window (the renderer's IPC transport is private); in-app behaviour is
evidenced by the stored reference row and the main log. Ten guards were each broken once to confirm a test fails.
