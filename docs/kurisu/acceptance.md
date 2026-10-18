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
