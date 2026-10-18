# Execution recovery evidence (Milestone 1)

Compact, sanitised evidence for [`execution-trace.md`](../../execution-trace.md). No credentials, headers, databases or
full transcripts are kept; the profile path is written as `<profile>`.

| Item | Value |
|---|---|
| Tested commit | `dd6be3d4f3b2580256bd8affea46a724127c2cac` (`main`) |
| Date | 18 October 2026, Windows 11 |
| Service | Source CLI service started by `bun run kurisu:dev --mock` (reported version `2.0.0-local-…`), port 3084, scripted model `kurisu-mock/scripted` |
| Profile | Fresh disposable `KURISU_DEV_ROOT` outside the repository and real application data; the baseline profile was not used |
| Client | Public promise client (`packages/client/src/promise`) only, plus read-only SQLite reads of the claim columns |
| Real service | Same process IDs, port, file sizes and modification times, and `opencode://` handler before and after |

## Files

| File | Scenario | Key result |
|---|---|---|
| [`s1-permission-denied.json`](s1-permission-denied.json) | S1 and repeat S1b: reject, settle, restart | `interrupted(shutdown)`, claim kept, resumed after restart with a synthetic notice and a new reply |
| [`s2-explicit-interrupt.json`](s2-explicit-interrupt.json) | S2: interrupt while permission pending, `resume: false`, restart | `{ interrupted: true }`, then `interrupted(user)`; no `permission.replied`; not resumed |
| [`s3-process-death.json`](s3-process-death.json) | S3: kill only the service while permission pending | Desktop respawned the service; turn resumed; stale tool failed; request vanished |
| [`s4-completed.json`](s4-completed.json) | S4: allow once, complete, restart twice | Not rerun; file unchanged |
| [`s5-idle-interrupt.json`](s5-idle-interrupt.json) | S5: interrupt an idle session | `{ interrupted: false }`, no events, state unchanged |
| [`prompt-identity.json`](prompt-identity.json) | Prompt ID reuse | First admission wins; conflicts across session and type; retry after delivery makes an empty busy period |
| [`durable-log-and-claims.json`](durable-log-and-claims.json) | Log replay and claim columns at five checkpoints | `/log` returns only `log.synced`; `event` table empty; claim columns per session |

Event lists keep order, IDs, `durable.seq` and correlation fields, and omit `session.usage.updated` and
`session.instructions.updated` (seq 3 in every session). An event without `seq` is ephemeral. The harness
summarised events after waiting, so it kept no reliable receipt time and those timings were removed; the S2 request
and response times and the watcher's `at` timestamps are real.

One session, `ses_eb1de6137ffeRhXThfQ1a9jpSY`, is excluded: the first harness attempt stopped on a client-method typo
while its permission request was pending. It was ended with `session.interrupt` (user) before phase 1 and held no
claim.

## Reproducing

The scripts in [`reproduce/`](reproduce/) use the repository's promise client and require `KURISU_DEV_ROOT` pointing
at a fresh profile. They read the isolated service password from the profile at run time and never print it; output
goes to `<profile>/m1-out` unless `KURISU_EVIDENCE_OUT` is set.

1. `KURISU_DEV_ROOT=<new dir> bun run kurisu:dev --mock` from the repository root, and wait for port 3084.
2. From `reproduce/`: `bun harness.ts phase1` (S1, S2, S4, S5, prompt identity), then
   `bun claims.ts prerestart` (read-only).
3. Stop the launcher's process tree and start it again with the same `KURISU_DEV_ROOT`. Then
   `bun harness.ts observe restart1`.
4. Start `bun watch.ts 900` in the background, then `bun harness.ts phase2` (S1b, then S3 left pending).
5. Verify the service PID with `bun harness.ts pid` against the listener on 3084 and its `serve --service` command
   line, stop only that process, wait for the desktop to respawn it, then `bun harness.ts observe death`.
6. Stop the watcher and the launcher tree. Delete the profile when done.
