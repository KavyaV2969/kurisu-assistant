# Acceptance

Tracks the section 26 scenarios and the section 31 feature matrix in `architecture.md`. None of those product
scenarios has been fully verified yet. The bridge milestones below have focused owner/contract and isolated-service
evidence, not complete product acceptance. The [Stage 1 baseline](baseline.md) records the unmodified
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
| Duplicate prevention, single active slot, stale-narration rejection, reconnection | Milestone 2 did not implement these; later milestone results below | [`execution-contract.md`](execution-contract.md#4-operations) |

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

## Milestone 5: one durable, safe submission route

Verified on 19 October 2026 on `durable-submission`, based on `76873b9271` (`live-observation`). The main coordinator
registers `Kurisu.submit`; schema, registration and real HTTP/SSE owner tests are in
[`execution.test.ts`](../../packages/gui-extensions/src/kurisu/execution/execution.test.ts). Semantics:
[`execution-contract.md`, section 14](execution-contract.md#14-one-durable-safe-submission-route-milestone-5).
Sanitised isolated-service evidence: [`durable-submission/smoke.json`](evidence/durable-submission/smoke.json).

| Scenario | Result | Evidence |
|---|---|---|
| Main registration and declared IPC schemas | Actual main entry provides submit; decoded request/encoded reply reaches the production owner; Chat-mode duplicate retains identity | test |
| Two identical submissions concurrently / delayed acknowledgement | One durable record, native session and prompt; original identities returned with `duplicate: true` | test; smoke (`smoke-k1`, 4 s held reply) |
| Same key, changed instruction/context/target/configuration | `key-conflict`; no new mutation | test |
| Two different keys race | Only one reserves the desktop-wide slot | test |
| Persistence fails before dispatch marker | No prompt call; explicit identical Agent-mode retry may resume only when no attempt was recorded | test |
| Renderer closes or extension reloads | Main operation outlives caller; reload does not replay; original identities reconcile read-only | test; smoke (fourth acknowledgement lost) |
| Permission immediately after admission | Exact owning session and managed submission captured; slot remains held | test; smoke (answered through native API, not bridge) |
| Delivery/end precedes acknowledgement | Stronger event facts survive reply/timeout | test; smoke |
| Lost acknowledgement with inbox or exact delivered message | Acceptance recovered read-only, even outside latest 50 messages; no resend | test; smoke (fourth prompt) |
| Lost acknowledgement without conclusive evidence | Remains uncertain; blocks another key; no new prompt ID | test |
| Cancellation then duplicate/late acknowledgement | Cancellation retained; no re-admission | test |
| Own execution and history / external input or configuration change | Own delivered work is managed; external work remains divergence, never adopted/repaired | test; smoke (first permission); continuation-origin regression below |
| Model changes during reconciliation | Immediately stale; older read cannot authorize dispatch; another read required | test |
| Second-page child permission / inspection beyond 64 sessions | Permission discovered; incomplete inspection withholds dispatch and slot release | test |
| Native staged revert | Refused/withheld, revert untouched | test |
| Clean end then continuation | Same run/session/configuration, fresh submission/prompt IDs; prior keys remain available beyond 256 records and reload | test; smoke (four native user IDs) |
| Character consumer fails or stalls | Admission and factual activity continue independently | test |

Continuation review found three regressions and proved each assertion failed before its correction: settled keys were
evicted beyond 256 records, incomplete child inspection could release a finished submission, and managed history was
mislabelled external between continuations. Key eviction is removed; incomplete inspection keeps the slot; reconciliation
preserves managed history without relabelling actual external activity. The requested reconciliation-notice origin fix
also has a failing-before/passing-after assertion. Earlier milestone evidence remains unchanged.

The smoke run used a fresh `kurisu:dev --mock` profile, a script calling the production owner with decoded requests and
the real extension reference row, and a recording proxy delaying acknowledgements. Read-only inspection of both saved
databases confirmed **four recorded prompt IDs equal exactly four native user messages**, one native session, and no
pending inbox item. The app's own main owner reconciled the fourth attempt after reload: acceptance/delivery/end came
from snapshots and its slot was released. Main logged startup restore `unavailable` before the service was ready,
consistent with Milestone 3; later stream reconciliation completed it.

**Live acceptance still missing:** this smoke did not invoke submit from a real renderer IPC client or answer permission
by clicking the native UI. The native user was simulated through `permission.reply`; no bridge response operation was
added. Those UI steps must not be claimed verified. Follow-up code corrections were tested, not rerun against that
historical smoke. Native recovery may repeat tools; no objective-success/report verification was performed.

Continuation verification: GUI-extension package suite **249 pass, 0 fail**; package `bun typecheck`, changed-file
lint and `git diff --check` pass. Repository `bun run check` passes (35 typecheck tasks); its lint output retains
pre-existing repository-wide warnings, including an unused ast-grep suppression. No public Protocol/Server API or
generated client changed.

## Milestone 6: interruption, factual reports and final acceptance

Verified on 19 October 2026 on `durable-submission` (based on `76873b9271`, with the uncommitted Milestone 5 and
Milestone 6 work). Semantics: [`execution-contract.md`, section 15](execution-contract.md#15-interruption-factual-reports-and-attribution-milestone-6).
Sanitised live evidence: [`interruption-reports/smoke.json`](evidence/interruption-reports/smoke.json).

Coverage is stated per level, and each level only claims what it exercised:

- **Fixture**: the production owner against the HTTP/SSE stand-in in
  [`execution.test.ts`](../../packages/gui-extensions/src/kurisu/execution/execution.test.ts), through the declared Ipc
  schemas.
- **Live bridge**: the isolated `kurisu:dev --mock` desktop, driven from its own renderer through the production Ipc
  path by the development-only harness (`kurisu/harness.ts`).
- **Product interface**: A's finished interface. Not covered: KURISU's view is still a placeholder.

| Scenario | Result | Fixture | Live bridge |
|---|---|---|---|
| External input during managed execution | The next step is unknown, never the delivered submission; an older message keeps its exact owner | test | |
| Late output after release and during a continuation | Keeps its original submission; the run is not marked external | test | |
| Output of a child created during a managed turn | Attributed to that submission; a never-submitted run's activity is external | test | |
| Child starting after the active-set read | The older refresh neither releases the slot nor makes the run eligible | test | |
| Incomplete child inspection | Withholds submission and release | test | |
| Stop: correct target, acknowledgement `true`/`false` | One native call with `resume: false`; acknowledgement separate from the observed ending; late results still arrive | test | `acknowledged { true }`, a late `write` failure after it, ending `interrupted { user }` observed |
| Stale submission, duplicate operation key, failed persistence | `stale-target`; a duplicate returns the record without a call; `recording-failed` sends nothing | test | duplicate key before and after reload |
| Lost acknowledgement, changed target | `unknown { connection-lost }` and a read-only reconciliation; `not-sent { target-changed }` without a call | test | |
| Reload with a pending stop | `unknown`, never replayed | test | nothing replayed (native history) |
| Stream loss after a stop | No resubmission and no repeated stop | test | |
| Reports: source-linked, unassessed, paginated (210+ messages), shell metadata, change references, bounded | As specified; `assessment` stays `unassessed`; a zero exit is a command outcome only | test | complete reports for an allowed write and an interrupted write |
| Multiple submissions in one session, external input in the busy period | Each report keeps its own range; intruding input is excluded, disclosed and makes it incomplete | test | |
| Suspension, then resumed end | An explicitly incomplete report without an end reason, then a new version with the end | test | |
| Late result, facts changing during a build | A new version only for changed facts; an outdated build records no version | test | |
| Reload reconstruction | Same version, identical body; an unreproducible older version answers `version-missing` | test | both reports byte-identical after reload; version 1 served |
| Native interactions: several pending, allow once/always, deny, question answered/cancelled, vanished | Exact server/session/request references; dispositions only from native events; vanished is `gone/unknown` | test | a permission resolved `allowed-once` by the native UI's own button; a stopped permission became `gone/unknown` |
| Character consumer failing or stalling | Execution and reports unaffected; terminal and report revisions let stale narration be discarded | test | |
| Renderer closure, extension reload, endpoint change | Neither resubmits nor replays control operations | test | reload |

The native-UI decision in the live run used the native session view's own "Allow once" control, pressed with
synthesized Chromium input through the debugging port, not a physical mouse click; it is not counted as a human click.
No permission or question was answered through an API.

The live run found that opening a KURISU session in the native session view adds a `browser` allow rule to the
session's permissions before any decision. KURISU reported it as `divergent-configuration` and refused further
submissions to that run, as specified (see [`compatibility.md`](compatibility.md)). A first live profile also found two
report defects, fixed and covered by tests before the final run: a report listed a vanished permission that only that
process knew, so it rebuilt as a new version after reload; and a stream outage after an end produced intermediate
versions. Review of the earlier Milestone 6 draft found that `complete` was never true, that a stale build could record
and announce an outdated version, and that late output of a settled submission marked the run external; each now has a
test that fails without the correction. Fifteen Milestone 6 guards (attribution, child safety, interruption, reports)
were each broken once to confirm a test fails.

Verification: GUI-extension package suite **265 pass, 0 fail**; package `bun typecheck`, changed-file lint (0
problems) and `git diff --check` pass; repository `bun run check` passes (35 tasks, 0 lint errors; the
repository-wide warnings predate this work). No public Protocol, Server or generated client changed.

Not verified: a physical human click in the native UI, A's finished interface, B's character runtime, a real model,
a remote server, and a lost interrupt acknowledgement or process death during a stop against the live service.

## Execution-module closeout: native browser compatibility

Verified on 19 October 2026 against `39cdec6a67` plus this follow-up. The exact tested source fingerprint and sanitized
live results are in [browser-permission-closeout/smoke.json](evidence/browser-permission-closeout/smoke.json).
The [accepted policy](native-browser-permission.md) permits only extra `browser`/`*`/`allow` rules while retaining the
requested rules and their order. Preparation, reconciliation, continuation and interruption share the comparison.
Every observed permission stays visible; requested configuration stays immutable. This deliberately permits upstream's
automatic browser access, including after a requested browser deny/ask or a crash.

- **Fixture:** 20 new cases cover attachment/replacement grants, requested browser rules, missing/reordered rules,
  other actions/resources/effects, stop/detach/continuation/reload, existing permissions-only blocks, incomplete or stale
  reconciliation, and model divergence. Each passed 10 repetitions (200 checks). A permissions-only block accumulates
  any subsequently observed configuration differences, so reverting a model cannot accidentally make it recoverable.
- **Fresh live bridge:** a disposable `kurisu:dev --mock` profile was driven through the development renderer's
  production Ipc client. Opening the native session view added the browser rule while the run stayed ready. A native
  Allow once handler was invoked on its visible control with a synthetic DOM click; a same-session continuation then
  remained possible. A later permission-waiting write was interrupted through KURISU after that same native handoff:
  acknowledged `true`, ending observed `interrupted { user }`, and the interrupted file was absent.
- **Recovery:** after renderer reload and a full launcher/app restart, the run remained ready, the original submission
  and stop keys returned duplicates, and all four reports rebuilt at version 1. Read-only native history contained
  exactly the four recorded prompt IDs, with no pending inbox. Both approved files existed. Historical blocked-run
  recovery and attachment removal are fixture coverage, not claimed as live checks.
- **Checks:** final package suite **285 pass, 0 fail**; changed-file lint and `git diff --check` pass; root
  `bun run check` passed all 35 typecheck tasks with no lint errors. One earlier full-suite run hit the unrelated
  Office worker bitmap cleanup test's 20 ms timing assumption; its file passed 10 repetitions (60 tests) and the full
  suite then passed. That implementation was untouched.

The initial smoke driver had an async polling error and a click timeout; these are disclosed in the evidence, and the
approval/stop observations were rechecked with explicit awaited Ipc polling. A premature stop was safely rejected as
`not-active` before any intent was recorded. No custom permission/question reply API or upstream patch was added.

C's execution module is complete for this pinned local integration and accepted browser policy. A's product interface,
B's runtime, physical mouse input, real models and remote servers remain outside this acceptance. The native atomic
admission/interrupt precondition and denial/restart limitations documented in compatibility.md still apply.

## Milestone B1: character generation boundary

Fixture-verified on 19 October 2026 on `dev2`. This is the transport and lifetime boundary only, not a product route.
B3 now validates and persists the returned text; the raw `generateCharacter` IPC has been retired. Facts and per-row
verification are in [provider-capabilities.md](provider-capabilities.md).

The private `generateCharacterText` calls `client.generate.text` against the selected provider/model and never exposes
tools or a persisted execution session. B3's `submitCharacterChat` is the only product chat submission route: it
reserves durable identity, calls this transport, validates the JSON body and persists the settled result before
publishing it. Each request carries a request id and the configuration revision it started under; a reply is published
only while the request still owns its slot and `revision` is unchanged, so a cancel or a configuration change discards
a late response. Config changes and instance shutdown abort in-flight work; one runtime serves every caller.

| Scenario | Result | Evidence |
|---|---|---|
| Happy path: generate with a configured model | Verified: `ready` with the model's text | `character/character.test.ts` |
| Failure matrix (no endpoint, 400, 401/403, 503 credentials, 503 other, malformed body, timeout, abort, empty, oversized) | Verified: each maps to its documented kind | `character/provider.test.ts` |
| No tools, no `tool_choice`, no persisted session | Verified at the route input only: the outgoing body is `{ prompt, model }`; the generate route has no `tools` or `tool_choice` field, so upstream tool exposure is not asserted here (B1 exit gate) | `character/provider.test.ts` |
| Cancel in-flight generation | Verified: one `cancelled` settlement, no publication | `character/character.test.ts` |
| Configuration change mid-flight | Verified: late response discarded | `character/character.test.ts` |
| Instance scope shutdown | Verified: in-flight work aborted | `character/character.test.ts` |
| Sanitised diagnostics | Verified: canary prompt and credential absent from logs, reply and events | `character/character.test.ts` |
| Capability record | Protocol-derived (structured output, usage, token limit = `unavailable`; tools = none) | [provider-capabilities.md](provider-capabilities.md) |

**Not verified:** upstream-generation cancellation (needs the isolated service plus a slow fake provider) and the
real-provider smoke (one bounded JSON request, one abort, one bad model) – both require `bun run kurisu:dev` and stay
out of the repository. A's interface remains outside B1; B3 owns validation and durable chat.

## Milestone B3: validated, durable character dialogue

Fixture-verified on 20 October 2026 in the `dev2` working tree. This section records the corrected B3 boundary: version
dispatch, full reply reservation, owner lifetime and settlement results. The character boundary owns admission,
validation, storage and publication; execution remains a separate owner. The contract and prompt details are in
[character-packs.md](character-packs.md); transport facts are in [provider-capabilities.md](provider-capabilities.md).

A chat submission reserves one durable request key before dispatch. The model body is strict JSON (`segments` only,
1—8 entries, bounded text and expression ids, no extra fields), while the runtime result carries the request,
conversation, configuration revision, pack ref and stable segment ids. Unsupported expressions become the pack's own
fallback. A structural failure gets one repair attempt with a bounded summary and the same identity and deadline; the
malformed text is never echoed. A validated reply is persisted before the dialogue event is published. Failed,
cancelled and interrupted outcomes are never reported ready.

| Scenario | Result | Evidence |
|---|---|---|
| Two-segment JSON, no-neutral pack fallback and stable ids | Verified: event and reloaded history carry the same ids and pack expressions | `reserves once, validates JSON, persists stable segment ids and reports derived capabilities` |
| Extra fields, empty/whitespace/oversized text, empty expression, malformed JSON, trailing bytes | Verified: explicit `invalid-output`; nothing published or stored as current dialogue | `character/dialogue.test.ts` |
| Unsupported expression / pack without neutral | Verified: declared fallback is used without another provider request | `character/dialogue.test.ts`, `reserves once, validates JSON, persists stable segment ids and reports derived capabilities` |
| One malformed then valid answer | Verified: exactly two calls with the same request identity; repaired dialogue persisted | `an invalid response gets one repair, and a second failure is never published` |
| Two malformed answers | Verified: explicit final failure, no dialogue event, failed history retained | `an invalid response gets one repair, and a second failure is never published` |
| Repair prompt content | Verified: bounded validator summary, no raw malformed response | `a repair prompt does not echo the malformed response`, `character/prompts.test.ts` |
| Cancel, configuration change or pack change during initial/repair request | Verified: late result settles cancelled and is never published; no repair after loss of ownership | `cancellation settles cancelled, aborts the request and a retry never sends again`, `a configuration change discards a late reply without publishing it`, `a pack change discards a held reply and a later selection is the new revision`, `cancellation during repair spends no second provider call` |
| Identical concurrent retries, including an omitted conversation | Verified: one user entry, one request and one provider operation; one `accepted`, one `joined` | `simultaneous identical retries, including an omitted conversation, join one operation` |
| Completed retry and changed identity | Verified: original outcome returned; changed text/conversation/configuration is a conflict | `a completed retry returns the original outcome while changed identity is a conflict` |
| Pending request from a previous process | Verified: becomes `interrupted`, is not re-sent, and the same key returns that outcome | `settles a pending request from a previous process as interrupted`, `a pending request from a previous process becomes interrupted and is never re-sent` |
| Unknown explicit conversation; omitted conversation | Verified: explicit unknown id rejected; omitted id selects the active conversation or creates one | `an omitted conversation creates one, an explicit unknown one is rejected, and one conversation is busy` |
| Busy and desktop-wide bounds | Verified: one response per conversation, at most two desktop-wide across two conversations, explicit `busy` | `an omitted conversation creates one, an explicit unknown one is rejected, and one conversation is busy`, `at most two conversations generate at once and a third is busy` |
| Reply capacity reservation | Verified: the encoded settlement of every live pending request, including the second conversation, is reserved before the provider call; a near-full store rejects with `history-full` and sends nothing | `reserves the full encoded reply before the provider call`, `character/store.test.ts` |
| Write failure and storage degradation | Verified: admission write failure is explicit and never reaches the provider; a failed cancellation settlement emits `failed`/`storage-failure`; with writes restored, listing settles the ownerless pending record as interrupted (not in-flight) and the same key returns that outcome | `a storage write failure is explicit and never reaches the provider`, `a failed cancellation write is reported as storage degradation`, `recover(live) leaves an owned request pending and settles an ownerless one` |
| Owner lifetime after unload | Verified: a held response after `scope.close()` neither writes nor emits, leaving the pending record for the next instance's recovery | `an unloaded owner neither writes nor publishes after the await` |
| Store version dispatch | Verified: only the genuine unversioned B1 shape migrates; `version: 99` with a valid legacy shape and a malformed version-2 envelope are preserved with `store-unreadable` and no write | `an unsupported version never migrates an otherwise valid legacy shape`, `a malformed current envelope is preserved rather than decoded as legacy`, `preserves an unreadable envelope instead of replacing it` |
| B1 plain-text migration and unreadable data | Verified: legacy text retained as historical entries; unreadable JSON preserved with `store-unreadable`; execution IPC still answers | `migrates B1 plain text as historical messages and writes the versioned envelope once`, `an unreadable store is explicit, preserved, and does not disable execution` |
| Bounded summaries, paged history and deletion | Verified: summaries omit bodies, pages continue before the oldest returned id, deliberate deletion cancels its request and is not reported as a failed save | `pages oldest first and continues before the oldest returned message`, `summary counts messages and pending work without bodies`, `deleting a conversation cancels its request and releases the selection` |
| Paged history identity | Verified: both the user reservation and the settled character message carry the request's configuration snapshot, so a page without the paired user message still names its pack and revision | `reserves once, validates JSON, persists stable segment ids and reports derived capabilities` |
| Cross-window state | Verified at the Ipc boundary: admission/settlement/config/selection/create/delete publish identity-only change events | `configuration and conversation changes publish identity-only state events`, `contract.test.ts`; renderer consumption is **unverified** (below) |
| Pack root override and bounded discovery | Verified: `KURISU_CHARACTERS_DIR` is exclusive, distinct matches stay ambiguous, inventory overflow reports `truncated` | `KURISU_CHARACTERS_DIR is exclusive and the pack list reports truncation`, `a duplicated pack id/version is ambiguous and is never selected`, `character/pack.test.ts` |
| Diagnostics | Verified: malformed model text, provider messages and credentials stay out of logs, replies and events | `the provider error text, prompt and credential never reach logs, replies or events` |
| Wire contract | Verified: tagged chat, conversation, pack and asset replies round-trip through real JSON encoding/decoding | `contract.test.ts` |

Focused verification: `bun test src/kurisu` (215 tests across 8 files) and `bun typecheck` pass in `packages/gui-extensions`
on this change. These are deterministic fixture and real-registered-handler checks, not a built package, real renderer or
provider run.

**A handoff.** The shared renderer-safe shape is `Dialogue`/`CharacterSegment`, delivered by the `characterDialogue`
event and returned in `CharacterConversationPage`. A must submit through `submitCharacterChat`, key presentation by
`conversation`/`requestId`/`revision`, reconnect with `listCharacterConversations` and `getCharacterConversation`, read
the pack's declared `expressions`/`fallbackExpression`/`promptReadiness`/`assetAvailability` from `listCharacterPacks`,
fetch art through `getCharacterAsset`, and keep custom expression ids in the presentation type even when it has no art
for them. It must not read the filesystem, fetch arbitrary image URLs or call the private transport. Missing images
remain placeholders.

The same-key rule is explicit: after a model or pack revision change, a retry of the original request key returns
`request-conflict`. A must retain the original request identity, recover history, and offer an explicit new action
rather than silently inventing a retry key.

**Not verified:** A's M3 UI and the existing-view integration check. The `origin/execution-closeout` ref could not be
fetched locally (the remote rejected authentication), and `dev2` still has only the placeholder `view.tsx` (no A
`model.ts`, `pack.ts`, `dialogue.tsx` or `portrait.tsx`). The handoff above is therefore recorded as outstanding rather
than simulated with a second UI. Also outstanding: the real-provider JSON smoke, a recorded abort against a slow local
provider, packaged `resources/characters` acceptance, and actual expression image rendering.

## Milestone B4: mode prompts and evaluation content

Deterministic evidence only, 20 October 2026. Chat, Live and Final now assemble distinct inputs through one discriminated
shape, with one shared response format. The application rules prohibit claiming unobserved action, verification or
authority without banning accurate discussion of tools/files/permissions. Quoted history, examples and report/tool text
remain labelled untrusted data.

| Scenario | Result | Evidence |
|---|---|---|
| Chat input and data boundary | Verified: user message, bounded history and labelled conversation data; no tool or machine-state claim | `character/prompts.test.ts` |
| Live input and attribution | Verified: `Observation` values keep source, time, association, certainty, origin and delivery; planned/attempted/completed stay distinct | `live mode carries source, association, origin and delivery without forecasting` |
| Final input and qualifiers | Verified: the exact report id/version/revision, assessment, outstanding, residual and completeness are serialized; an oversized report fails instead of dropping qualifiers | `final mode explains one exact report and fails rather than dropping qualifiers` |
| Truthfulness rule | Verified: application rules reject invented action/verification/authority and allow accurate technical discussion | `prohibits invented action and authority without banning accurate technical discussion` |
| Bounded context | Verified: newest eight Chat turns, oldest dropped first; newest observations retained; new user message never cut | `drops the oldest turns first when the character budget is tight`, `keeps only the newest eight turns and never cuts the new user message`, `live mode drops older observations first and keeps the newest material fact` |
| Mode-specific repair | Verified: Chat/Final allow one bounded repair; Live allows none | `repair instructions are bounded, never contain model output, and follow the mode limit` |
| Missing narration prompt | Verified: a pack without `live`/`final` still chats; only that mode is unavailable | `a missing narration prompt makes only that mode unavailable`, `a missing live or final prompt makes only that mode unavailable` |
| Curated examples and evaluation set | Declared, not runtime content: original examples with provenance and 15 held-out cases with required facts and forbidden claims | `characters/kurisu/examples.md`, [prompt-evaluation.md](prompt-evaluation.md) |

**Not verified:** real-model factual/persona quality. The evaluation table records no results because no provider,
model and budget were selected for this run. JSON validity is not treated as semantic fidelity.

## Milestone B5: data-only pack runtime

Fixture-verified on 20 October 2026 in the `dev2` working tree. The pack is read as data: a manifest plus plain UTF-8
prompt documents. No template language, script, remote URL or approval rule is loaded. The runtime contract is in
[character-packs.md](character-packs.md).

| Scenario | Result | Evidence |
|---|---|---|
| Load manifest and prompts | Verified: `core.md` and `chat.md` are required; absent `live.md`/`final.md` makes only that mode unavailable | `loads the manifest and all four prompts`, `a missing live or final prompt makes only that mode unavailable` |
| Path containment | Verified: manifests and prompts use lexical containment; relative, absolute, drive-relative and junction escapes rejected; asset open repeats realpath containment | `rejects every declared path that escapes the pack`, `rejects a junction that leaves the pack even though its lexical path stays inside` |
| Prompt bounds and encoding | Verified: 32 KiB per file, 64 KiB total, invalid UTF-8 rejected, never truncated | `rejects an oversized prompt instead of truncating it`, `rejects prompts that are individually valid but exceed the total bound`, `rejects invalid UTF-8` |
| Expression and fallback validation | Verified: own-key fallback membership; non-empty bounded ids; 64-expression limit | `rejects a fallback expression that is not an own key`, `validates every expression id and every declared asset path before prompt files are read` |
| Local asset delivery | Verified: declared expression only; structural PNG preflight (signature, IHDR dimensions, IDAT, IEND) rather than a pixel decode; 512 KiB raw and 4096 px limits; base64 reply; unknown/missing/unsupported/oversized art returns an explicit reason and declared fallback | `reads one declared PNG with dimensions and reports unavailable art explicitly`, `rejects unsupported, oversized and over-dimension art without throwing` |
| Discovery is cheap and bounded | Verified: manifests read without prompt files; 512 entries per root, 64-pack inventory, deterministic order, `truncated` on overflow; invalid and unreadable packs skipped | `discovery` tests in `character/pack.test.ts` |
| Effective roots | Verified: `KURISU_CHARACTERS_DIR` replaces the default root; a source run reads `cwd/characters`; a packaged build ignores the launch directory and selects only `resources/characters`; distinct matching packs stay ambiguous | `a packaged build ignores the launch directory while a source run uses it`, `KURISU_CHARACTERS_DIR is exclusive and the pack list reports truncation`, `a duplicated pack id/version is ambiguous and is never selected` |
| Listing availability | Verified: invalid packs are listed with `available: false`; prompt readiness and asset availability are separate from pack availability; selection and `truncated` are returned | `character.test.ts`, `contract.test.ts` |
| Selection validated before persistence | Verified: `pack-not-found`, `pack-ambiguous`, `pack-invalid` leave the stored config and revision untouched | `pack chat uses the selected pack's prompts and rejects a pack that fails validation`, `a duplicated pack id/version is ambiguous and is never selected` |
| Selection invalidates in-flight output | Verified: a reply started under the old pack settles `cancelled`; re-selecting the same pack is a no-op | `a pack change discards a held reply and a later selection is the new revision` |
| No silent fallback | Verified: an unavailable stored pack rejects chat with `pack-unavailable` before any provider request | `an unavailable configured pack rejects chat before contacting the provider` |
| Prompt assembly | Verified: application rules separate from persona, JSON example uses the pack fallback, serialized history, newest eight turns, oldest dropped first, new user turn appears once | `character/prompts.test.ts`, `character/character.test.ts` |
| Wire replies | Verified: tagged selection, chat, conversation, asset and listing replies round-trip through JSON | `contract.test.ts` |

**Not verified:** packaged `resources/characters` reachability on an installed build (source/dev reachability is tested;
this remains a packaging gate), the pack picker and expression rendering against A's components, `live`/`final`
narration use, and a real provider with the shipped prompts. `characters/kurisu/expressions/` contains placeholders only;
they are not finished branded artwork. The manifest declares the seven expected files, asset delivery enforces format
and bounds, and missing images intentionally do not block text chat.

## Cross-cutting verification (20 October 2026)

- `bun test src/kurisu` from `packages/gui-extensions`: 215 pass, 0 fail across 8 files at the reviewed B4/B5 tip
  `8e93004985`. The earlier B3 working tree recorded 214; the added commit's test accounts for the difference.
- `bun typecheck` from `packages/gui-extensions`: pass.
- `bun test electron-builder.config.test.ts` from `packages/desktop`: 7 pass, 0 fail (configuration contract only).
- `bun run check` from the repository root: 35/35 turbo typecheck tasks successful; oxlint 0 errors with 1,309
  pre-existing warnings; SDK docs 0 problems. The documented Windows symlink workaround was applied locally and the
  tracked symlink was restored, not committed as a regular file.
- `bun run lint:changed origin/main`: 0 problems across the changed files.
- `git diff --check origin/main`: clean.

**External gates still open:** a real selected provider/model run and upstream cancellation trace; an
installed packaged artifact proving `resources/characters` reachability; A's M3 renderer/integration suite and
cross-window presentation; and the held-out prompt evaluation. These are not replaced by fixture or registered-handler
checks.
## Developer C interface closeout (20 October 2026)

Branch `developer-a1-v1`, base `39470e4b28` plus the working changes. Sanitised identities, source-diff fingerprint and
report hashes: [interface-closeout/smoke.json](evidence/interface-closeout/smoke.json).

- **Question projection:** the production question tool's short `title` and full `description` are distinct in the
  fixture; live and reconciled projections retain the full question, with title/key fallbacks and explicit bounds.
  The isolated UI showed “Which branch should I use?” in both activity and the pending request card.
- **Tool activity:** optional 512-character command/path summary, same projection live and recovered; output/errors
  remain separate. The companion submitted a harmless mock echo through A's normal submitter. Its pending permission
  and `shell echo kurisu-mock-ok` summary appeared before output; a native allowed-once event and the completed,
  unassessed report were observed. The allowance was not driven by this script, so this is not a new Allow once
  button-action acceptance claim.
- **Denial recovery:** integrated `cb35924026`'s typed-decline fix. Native Deny and question Dismiss controls were
  pressed with agent-browser input, not reply APIs. Both emitted `interrupted(user)` and released their claims. After
  a full isolated launcher/service restart, both retained three native messages, zero resume attempts and no claim;
  no restart continuation appeared. Both reports remained version 1 and byte-identical by SHA-256, including after a
  renderer reload. Real shutdown recovery remains covered by the existing Core teardown regression, not a new live run.
- **Integration identities:** tool call ids are scoped by server/session/message; request ids by owning server/session
  and kind; commentary by native source/message/ordinal. Collision tests protect the activity and companion adapters.
  Existing late-result, terminal-before-report, versioning/reload and report-binding tests still pass.
- **Live defect corrected:** a reconciled idle snapshot discarded a known terminal's reason/reference. Projection now
  reuses that fact only when the idle message id matches the stored terminal event. Reload retains `user` and its
  exact reference; a different terminal without a reason remains `unknown`. The regression checks both cases.
- **Checks:** full GUI-extension suite **479 pass, 0 fail**; focused Core suites **477 pass, 1 skip, 0 fail** across nine
  files; pure contract/adapter suites 10 repetitions (**440 pass**), projection cases 10 repetitions (**20 pass**),
  terminal/reload case 10 repetitions (**10 pass**), Core decline/teardown cases 10 repetitions (**20 pass**). Root
  `bun run check` passes all 35 tasks; changed-file lint and `git diff --check` pass. Repository-wide warnings include
  the existing untracked `.tmp` preview tree; it was not edited or deleted. No generated client or public HTTP API changed.

The mock phase above used no real provider credential. The approved real-model follow-up is recorded below.
B's integration, voice, remote servers and physical-input/packaging verification remain outside this closeout. Optional
`koffi` was missing in the local install and used its existing fallback; no native OS-awareness acceptance is claimed.
The companion screenshot timed out; the main-window screenshots and surface accessibility snapshots are retained as
described in the evidence. The disposable profile was kept for inspection; only its own launcher process tree was stopped.

### Approved real-model follow-up

The controlled task in [`dev-isolation.md`](dev-isolation.md#controlled-real-model-ui-task-developer-c) passed with
`openai/gpt-6-luna` on the same source fingerprint as the mock closeout. The user approved the supplied credential and
a $10 ceiling (reported as platform-capped; billing settings were not inspected). The native session recorded
**$0.00195289**, including title usage; this is a runtime cost estimate, not an invoice.
Sanitised identities, revisions and hashes: [real-model.json](evidence/interface-closeout/real-model.json).

- Submitted once through the companion in Agent mode, with the disposable `workspace` and approved model visible.
  An empty native setup session selected that workspace; it received no prompt. Profile draft state was seeded during
  setup because the OS folder picker is outside the browser driver. No production code was changed for this setup.
- The full question appeared in both activity and the request card. Hide/resummon retained it. Each request's
  Open in OpenCode control opened `ses_ea880bb7effekDYxmFZkKxCjBJ`; native radio/Submit selected `alpha`, then native
  Allow once approved only `smoke.txt`. These were synthetic DOM clicks on native controls, not reply APIs or physical input.
- The model used `question`, `patch` and `read`. Activity showed `read smoke.txt` separately from output. `patch`
  retained its name without exposing patch source; it has no supported command/path input field. The fast read's
  observation was coalesced with its result, so pre-output command-summary coverage remains the earlier mock check.
- Execution ended `completed`. The independent disk check found only `smoke.txt`, exactly six bytes `616c7068610a`
  (`alpha` plus newline). KURISU's report correctly remained `unassessed`; this external check did not rewrite it.
- The full UI showed the same task and report version 1. Reload retained the run/submission/original key, exact
  terminal reference and identical report hash; no fresh tool/commentary observation or conversation narration appeared.
  Screenshots: [completed](evidence/interface-closeout/real-model-completed.png),
  [reloaded report](evidence/interface-closeout/real-model-report-reloaded.png).
- The key was passed only through process environment. A text-file scan of the isolated profile found no API-key
  prefix; no credential entered repository files. Installed app PIDs and protocol registration stayed unchanged;
  installed state/config timestamps were not remeasured. Only the verified isolated launcher tree was stopped after
  completion, and the browser driver was closed. The profile remains for inspection.
- Continuation checks passed: **479 GUI-extension tests**, **350 focused Core tests** across seven suites, both package
  typechecks, root check (35 tasks), changed-file lint and `git diff --check`. The sandboxed GUI attempt could not reach
  localhost fixtures. With localhost access, the unrelated Office worker cancellation timing case failed once; its file
  then passed ten repetitions (60 tests), followed by the successful full suite. That implementation was untouched.

This completes the controlled Agent-path check. B's character integration, voice, remote servers, physical input and
packaging remain unverified. One existing UI count issue was observed while the write permission waited: a resolved
question caused the card to say more requests were waiting despite only one pending permission. It did not affect
ownership or the native decision and was left outside C's projection/recovery change.

## Milestone B6+B7: conversation mode and live narration (21 October 2026)

Fixture-verified on `dev2` on the B6+B7 series ending at `e24f852d53` (this documentation change follows it), after
merging `origin/execution-closeout` (`d56cd22b88`) and resolving the five conflicts by combining A, B and C ownership: one
execution owner, one character owner and A's companion. The branch is based on `origin/main` (`b33f2c35c9`), not an
upstream branch.

- **B6 controller:** `chat.ts` is the window's one Conversation controller. Panel, Home dialog and the summonable
  companion share it. It submits only through `submitCharacterChat`, keeps a separate persisted `characterPending`
  record, creates and selects a conversation before an empty-history send, merges events by conversation/request/message
  identity, coalesces invalidations, pages backwards through `next`/`before` with an in-memory bound, and exposes an
  explicit `fresh` id so restored or late hydration is silent. The view now has a real conversation selector, New/Delete,
  Stop response and retry/discard for a lost admission reply.
- **Settings and portraits:** provider id, model id and pack selection use the existing config IPC; no credential enters
  the renderer. Portraits read `getCharacterAsset` for the selected pack's declared expression and fallback, construct
  only the returned `image/png` data URL, cache a bounded number per pack version, and fall back to a text placeholder
  after an IPC or decode failure. The old window-side manifest reader (`schema`/`fallback`) is gone; pack-defined
  expression ids flow through the model, dialogue, portrait and stories.
- **Presentation ownership:** main records the calling window itself for `claimCharacterPresentation`; a later visible
  claim wins, a non-owner release is a no-op, window close clears ownership, and hidden views withdraw it. Only the owner
  receives a `fresh` entry in the view, so a second window can read the same dialogue without revealing or playing it.
- **B7 narrator:** `character/narration.ts` consumes C's existing snapshots and observations. Only a live, managed,
  exactly associated, complete `commentary` at `phase: final` can request one live call. Partials, routine tools,
  unknown/external/recovered text and child sessions never generate. One request is in flight, one bounded candidate is
  replaceable, starts are at least five seconds apart, and a submission is capped at twelve calls. Chat keeps priority
  for the shared two-call desktop cap by invalidating narration. Every result carries owner/config/pack/run/submission
  and native source identity and is rejected after terminal execution, disconnect, pending interaction, new submission,
  pack/model change, stop, target loss or unload. Live output decodes once with zero repair; invalid output is skipped.
  Input reduction keeps pending-interaction, failure and incompleteness qualifiers independent of replaceable
  commentary, and narration is skipped rather than dropping them.
- **Read model and companion:** `getCharacterNarration` plus `characterNarrationChanged` expose explicit idle,
  pending, ready, skipped, failed and invalidated states with fixed reasons. The companion view carries `ready` text as
  available narration, never as `speaking`; final narration on report events is not implemented in this slice.

| Check | Result |
|---|---|
| `bun typecheck` in `packages/gui-extensions` | Passed after the integration and B6/B7 changes |
| `bun test src/kurisu` in `packages/gui-extensions` | **416 pass, 0 fail**, 22 files |
| `bun run lint:changed origin/main` at the repository root | 0 problems across 99 changed files |
| Affected Core suites after the merge | 266 pass, 0 fail across `session-execution`, `session-runner` and `session-runner-recorded` |
| Desktop host/extension and packaging configuration | 48 pass, 0 fail across four files |
| Foreground presentation through production registered methods | Owner transfer, non-owner release and clearing pass; events carry only view identity |
| Live narration scheduling and invalidation | Eleven fixture tests cover eligibility, dedupe, flood replacement, five-second spacing, twelve-call budget, terminal/interaction/failure precedence, new submission reset, target/contention skips and configuration changes |
| Storage degradation through reads | Reads with writes still disabled report `recovery-unwritten` and settle ownerless work in memory; restoring writes persists it and the same key is never re-sent |
| Legacy B3 attribution | A reply without per-message config is attributed from its paired user request, never from the current selection; an unrecoverable record stays unknown |
| PNG honesty | Real RGBA PNG fixtures are accepted; header-only, text and oversized art are rejected; an unavailable pack returns only its declared fallback or no fallback expression |

**Not verified in this environment:** a real character provider/model run, the held-out Chat/Live evaluation, upstream
cancellation tracing through a slow fake provider, installed-pack `resources/characters` reachability, and Storybook,
component or app e2e rendering of the new conversation toolbar, portraits, cross-window freshness or two-window sound
ownership. The unit suite proves the registered main boundary and pure narrator policy, not that the renderer applies
them; those remain explicit gates. No paid provider request was made and no everyday service was touched.

The component-test attempt after installing the Playwright browser could not start Storybook: esbuild failed to resolve
`lodash-es@4.18.1` files such as `toString.js` in the existing local `node_modules` before any KURISU test ran. That is a
local dependency-install defect, not a KURISU assertion, and it is not presented as renderer evidence.

## B6+B7 review corrections and B8+B9 (21 October 2026)

Implemented on branch `b8-b9-narration-scheduler`, cut from the reviewed dev2 tip `b01642c23d`. This section records only
deterministic evidence produced here; every earlier renderer, real-provider and packaged-app gate stays open.

**Corrections to B6+B7.**

- **Chat admission identity:** `beginCharacterSend` now records the exact key, text, resolved conversation and
  configuration revision in main's synchronous store before any provider work. A second normal send returns the
  unresolved record instead of replacing it; only `confirmCharacterSend` (after a definitive submit reply) or
  `abandonCharacterSend` clears it. This removes the renderer-storage acknowledgement gap: main storage writes reach the
  database before they return, so a lost IPC reply or renderer reload recovers the same key. The old window
  `characterPending` store is left readable but is no longer authoritative.
- **Chat outcomes:** a durable terminal record or event always beats a late admission reply. `settled` never starts
  generating again, and authoritative pages/summaries reconcile request activity after reconnect, including the newest
  pending request that Stop targets. Event subscriptions are dropped with their owner and the refresh timer is cleared.
- **Paging:** `character/paging.ts` has distinct `prepend`, `newest` and `replace` operations. Older pages prepend,
  newest refreshes update known ids and append new ones in canonical order, both directions deduplicate by message id,
  each direction evicts the opposite edge at the 96-message bound, and the paging cursor belongs to the retained window.
  Paging past the bound sets `hasLatest`; `latest()` is the explicit path back without jumping the reader mid-read.
  Entry objects are reused when they render identically, so a periodic refresh cannot remount a keyed reveal.
- **Collapsed companion input:** the collapsed command bar sends Conversation text through the same `chat` controller,
  shows the unresolved-send retry/discard controls, and keeps Agent submissions on the existing submitter. The obsolete
  "Conversation is not available yet" copy is gone.
- **Narrator scope and lifetime:** `narration.ts` keeps bounded state per run/submission. A snapshot or observation from
  another task updates only that task's scope; it cannot select the foreground, reset another task's dedupe/budget or
  contribute its failure to another prompt. Presentation now carries a typed Chat-or-Agent target with a generation, and
  narration publishes only for the exact presented run/submission. An obsolete or disposed continuation returns without
  publishing, logging or touching a timer.
- **Capacity:** `character/scheduler.ts` is the one local capacity authority. An aborted request keeps its physical slot
  until its transport finalizer runs; a late finalizer releases only its own slot. Chat takes a free slot or preempts
  optional narration within a bounded wait; two active chats still refuse a third immediately.

**B8 final narration.**

- Only a live, managed, exactly associated `report` observation whose status is `ready` or `incomplete` can start an
  automatic final attempt. The exact `Report` is read through C's existing `execution.getReport`; a pending source is
  reported as `source-pending`, a missing version as `source-unavailable`, and there is no fallback to "latest".
- Announcements are deduplicated by run/submission/report id/version per submission. Two windows and repeated events
  produce one attempt. A submission gets two automatic final versions; exhaustion is explicit. A newer version aborts
  the older in-flight request logically and only the newest can become current.
- Final uses the existing `mode: "final"` assembly, pack `core.md`/`final.md`, dialogue decoder and runtime segment ids.
  It permits at most one structural repair inside one deadline; Live still permits none. Missing prompt, missing pack or
  provider, timeout, invalid output, unavailable source and exhaustion have separate bounded reasons.
- The result extends the narration envelope with a discriminated `live`/`final` source, the report id/version/source
  revision, the character configuration revision and the presentation generation. An explicit
  `requestCharacterNarration` targets one exact version with an idempotent request key and is offered only while a report
  is ready or incomplete. Main keeps only a bounded in-memory result cache: a restart restores the factual report and
  makes narration unavailable until a new live report or an explicit request.
- Panel, expanded companion and peek read the same model. The peek shows text only when its run/submission matches the
  displayed task. A pending, failed or skipped explanation is additive and never hides a report, permission or question.
  Final text appears in the task card beside the factual outcome; it is not appended to character conversation history.

**B9 shared scheduling.** Chat, Final and Live share the two-slot authority and one active request per conversation.
Final supersedes Live for the same submission. The five-second Live interval and twelve-call limit are per submission
across focus changes and interleaved snapshots. A deliberate Final attempt is counted separately from Live and remains a
new bounded attempt after automatic exhaustion.

| Check | Result |
|---|---|
| `bun typecheck` in `packages/gui-extensions` | Pass |
| `bun test src/kurisu` in `packages/gui-extensions` | **438 pass, 0 fail**, 25 files, 1,215 assertions |
| Changed-file lint from the repository root | 0 problems across 103 changed files |
| Chat paging | Unit cases cover prepend order, newest merge, stable dedupe, opposite-edge eviction, detached reading and cursor ownership |
| Chat admission identity | Registered main-boundary case proves a second send returns the unresolved key, a definitive reply alone does not clear it, and confirm/abandon do |
| Shared capacity | Unit cases cover immediate grant, chat/final/live priority, abort removal and idempotent release |
| Live narrator | Cases cover eligibility, dedupe, flood replacement, interval/budget, terminal/interaction/failure precedence, cross-task isolation, cancelled-slot occupancy, invalid output and obsolete continuations |
| Final narrator | Cases cover one announcement per version, newer-version supersession, two-version exhaustion, missing-version skip, one repair and idempotent explicit requests |

**Still pending, not claimed:** Storybook/component/app e2e rendering of the conversation toolbar, portraits,
cross-window freshness, the collapsed Chat path, the task-card narration and the matching peek; desktop storage delayed
or failed during admission; two real windows; a real character provider/model Chat/Live/Final run and the held-out
evaluation; upstream cancellation tracing through a slow local provider; installed `resources/characters` reachability;
and packaged-app smoke. At the time of that review, narration text was rendered statically in the task card, the
Silent/VN reveal and sound entitlement were not driven by narration freshness, and the narrator still exposed
`now`/`generate` injection parameters. The closeout section below records their correction.

## B closeout: runtime fixes and bounded memory (22 October 2026)

Implemented on `b-closeout`, cut from the reviewed `dev2` tip `c49de558e9` (itself based on `origin/main`
`b33f2c35c9`). This section records deterministic fixture evidence only.

**Runtime fixes**

- **Background final narration.** A task that finishes while another target is presented keeps its exact report
  announcement. Presenting it again enqueues one automatic final attempt for that version inside the existing
  two-version budget; leaving and returning never retries an attempted version, replays old text or builds a speech
  backlog. The snapshot's own `report` status is recorded too, so a missed observation cannot lose it.
- **No production test seams.** `createNarration` no longer accepts `now` or `generate`. Coverage drives the real
  generate route through a loopback `Bun.serve` fixture and controls the five-second interval, final deadline and
  supersession with fake timers.
- **Companion isolation.** `companion.track` and `companion.observe` now fail inside the main boundary like the
  narrator, so an adapter fault cannot stop `executionChanged` or `observation` from reaching windows.
- **Narration presentation.** A `ready` narration event in the window that owns presentation now drives the same
  reveal, skip, blip and portrait-expression path as a fresh chat reply. Snapshot reads, restored views and other
  windows remain silent; a changing target clears the fresh marker.
- **Honest capabilities.** `toolsExposed` is `unknown`, not `verified`: the generate route's request shape has no
  tools, but upstream provider exposure is still open B1 evidence.

**Bounded memory (brief B8)**

- `Store.main` keeps a raw versioned envelope (`character/memory.ts`). An unreadable envelope is preserved and never
  decoded as an empty store.
- Preferences, user-reported facts and pinned report references are distinct tagged records with provenance and
  `global`/`pack`/`conversation` scope. The model never writes memory.
- Chat prompts gain labelled, bounded sections. Selection is deterministic: narrowest scope first, then newest.
  Report references carry their captured age and exact verification limits and are marked stale by age or a newer
  known version. If the prompt is tight, report references reduce first, then reported facts, then preferences; the
  current message, application rules and core/mode prompts are never cut.
- Caps are 24 records per kind, 64 in total, 512 UTF-16 code units per stored text, and the existing 64 conversations
  with 256 messages each. Trimming removes the oldest record for the crowded kind.
- Contract operations are `listCharacterMemory`, `upsertCharacterPreference`, `rememberCharacterFact`,
  `deleteCharacterMemory`, `pinCharacterReport` and `unpinCharacterReport`; `characterMemoryChanged` carries identity
  only. Conversation-scoped records are removed with their conversation.
- A failed write rejects that write, marks list replies `degraded: "storage-failure"`, and never blocks chat or
  execution. Pinning requires the exact report id and version still to be readable; a newer version is never
  substituted.

| Check | Result |
|---|---|
| `bun typecheck` in `packages/gui-extensions` | Pass |
| `bun test src/kurisu` in `packages/gui-extensions` | **456 pass, 0 fail**, 26 files, 1,318 assertions |
| Changed-file lint from the repository root | 0 problems across 106 changed files |
| Background final narration | Cases cover a report announced while another target is presented, one attempt when that task returns, no retry after success, and no retry after a failed attempt |
| Live interval and final deadline | Fake-timer cases prove a queued candidate waits five seconds and a final attempt skips at 45 seconds |
| Bounded memory store | Cases cover scope selection, provenance, deletion, stale age and newer version, per-kind/per-section budgets, unreadable envelope preservation, write failure and absence of transcript fields |
| Registered main boundary | Cases prove a preference reaches the next chat prompt and disappears after delete, scopes must exist, a failed write does not block chat, an unreadable store remains unreadable, and pinning an unknown report is rejected |

**Still pending, not claimed:** the later milestone's speech host and TTS/STT, settings/privacy/operations controls,
component and two-window renderer evidence, real-provider and held-out evaluation, packaged-pack reachability, upstream
cancellation evidence, and the B11 integrated acceptance run. Narrator coverage currently exercises the real transport
and main-owned store through `createNarration` rather than the full `setup(...)` harness; the `setup` path is covered for
memory and chat, not yet for every narration race.

## Consolidation, B10 controls and first real-provider run (21 October 2026)

Branch `kurisu-consolidation`, cut from `origin/dev2` `44a912927f`, which already contains `origin/main`, A's
`developer-a1-v1` and C's `execution-closeout`; neither of those branches had commits missing from `dev2`. Voice
(TTS/STT) is deliberately out of scope for this pass.

**Added**

- **Emoji expressions.** Packs may declare an optional `emoji` map (pictographs only, at most 16 UTF-16 units, own
  keys of `expressions`). The listing returns it and the portrait shows the expression's emoji, then the fallback's,
  whenever no PNG is usable. The bundled Kurisu pack ships emoji for all seven expressions.
- **Kurisu prompts.** `core.md` (persona, role as the agent's interface, a fact-bound expression guide), `chat.md`,
  `live.md` and `final.md` turn OpenCode commentary and reports into her voice while preserving tense, negation,
  failures, uncertainty, pending interactions and the observation/assessment/verification distinction.
- **B10 operations.** `CharacterSettings` (live and final narration switches, an hourly request limit), a main-owned
  usage meter that admits every chat/live/final provider call before it is sent, `getCharacterUsage` (requests,
  outcomes, invalid replies, mean latency, skipped reasons; usage and cost reported as unknown), and
  `listCharacterModels` (enabled service models and the default execution model, identity and name only).
- **Settings page** in the character-first layout: character pack and model beside a read-only execution agent and
  working model, where text is sent, narration switches, usage and limit, a memory manager (add and forget
  preferences and facts, unpin reports) and presentation/sound. Task reports can be pinned into memory.

**Fixed (found in the real desktop run)**

- A final explanation aborted because its window stopped presenting kept a `pending` read model forever and counted
  as attempted; it is now reset, and returning retries that exact version once.
- Such cut-short automatic attempts also spent the two-attempt budget, so a few window switches left a new task
  reporting a spent budget; the attempt is now refunded.
- Settings selects showed the first option because their value was set before the options rendered.

| Check | Result |
|---|---|
| `bun typecheck` in `packages/gui-extensions` | Pass |
| `bun test src/kurisu` in `packages/gui-extensions` | **466 pass, 0 fail**, 27 files |
| Root `bun run typecheck` | 35/35 tasks (with the documented local `custom-elements.d.ts` symlink workaround, not committed) |
| Root `bun run lint` (inside `bun run check`) and `bun run lint:changed origin/dev2` | Pass; 0 problems |
| New contracts | Emoji validation table; limit refuses chat before the provider; usage rolling window; narration switches (live off stops a held request, final off skips automatic but honours a deliberate request); model listing strips provider settings and headers; stuck-pending and budget-refund regressions. Each guard was mutation-checked |

**Real-provider run (isolated profile, `openai/gpt-6-luna` for both character and execution, key by environment
only).**

- Settings listed the service's models; selecting GPT-6 Luna for the character left the working model untouched. A
  saved preference appeared in memory.
- Conversation: Kurisu introduced herself in character and stated that she has no tools in this mode and that work
  is submitted in Agent mode. An app restart restored the history without a new request.
- Agent: three read-only tasks ran through OpenCode. Activity showed the exact tool and result. Final narration
  explained report v1 accurately, e.g. "Execution completed … no files were changed, and nobody verified that
  assessment independently."
- No credential appears in repository files or the profile's text files.

**Not verified here:** live narration on a real model (the read-only tasks produced no mid-run commentary), the
permission/question handoff with narration running on a real model (covered by C's earlier real-model run and the
fixture suites), the held-out prompt evaluation set, upstream cancellation tracing, packaged
`resources/characters`, and two-window freshness in a real renderer.

## Character voice and companion UI refinements (21 October 2026)

- **Persona.** `core.md` now describes how Kurisu reasons and sounds (evidence first, dry and sparing sarcasm, brief
  fluster under praise, calm when the user is stressed), what she avoids (assistant boilerplate, tsundere cliches,
  repeated tics, stage directions) and eight loose style references. Every mode asks for a per-segment expression that
  follows that segment's delivery. Real run: a compliment drew "…I'll accept the compliment. Briefly." shown as
  `embarrassed`, followed by a practical answer.
- **Command bar first.** Clicking the taskbar character opens the command bar beside it (above, or below near the top
  of the screen). The bar has a Menu button for the former context menu (full view, settings, do not disturb, hide,
  quit); right-click still opens it. The bar stretches sideways (560–1400 DIP) and Expand grows it into the full
  companion.
- **Moving things.** Alt+drag moves the taskbar character (pointer capture, one move per frame) and shows a startled
  "being moved" face; the drop is kept on screen and saved. The command bar and the expanded companion move by their
  headers; the expanded companion is resizable (min 520×380), maximisable, remembers where the user left it, and is an
  ordinary window rather than always-on-top. On Home, "Open Kurisu" opens that window instead of a modal dialog, so the
  conversation behind stays usable. The task card is capped at 40% of the window height with its own scroll and folds to
  its status line; waiting requests stay visible when folded.
- **Look.** A green-on-black theme with a teal accent, resolved through the app's own theme functions and applied to
  every window, and a Courier/typewriter font for all text. Portraits get a brief teal glitch now and then; in Visual
  Novel mode the portrait gives a short vertical shake on each dialogue blip. Both stop under reduced motion.

| Check | Result |
|---|---|
| `bun typecheck` / `bun test src/kurisu` in `packages/gui-extensions` | Pass; **470 pass, 0 fail** |
| `bun run lint:changed origin/dev2` | 0 problems |
| Placement helpers | `keepInside` and `beside` tables in `companion/placement.test.ts` |
| Isolated desktop | Theme and font across settings and companion windows; click opens the bar beside the character; Expand; Alt-drag with the grabbed face; Home opens the companion window; folded task card |

**Not verified:** Alt+drag with a physical mouse (synthetic events drift as the window moves under them), the native
menu popup itself, and the visual-novel shake by eye. During scripted runs the main window was sometimes minimised after
the driver clicked in another window; no KURISU code minimises windows, but a hand check is worthwhile.

## Minibar output, Agent settings and final artwork (21 October 2026)

Implemented on `kurisu-consolidation`, following `plan-agent-settings-and-minibar.md`.
Changes remain uncommitted: staging was denied when Git tried to create
`C:/Users/Lenovo/Desktop/Kurisu/.git/worktrees/kurisu-final/index.lock`. The planned commit sequence could not be written
from this runner; no push was attempted.

- The collapsed bar stays collapsed after sending. Its single output prioritises send errors and unresolved sends,
  then a waiting request, then the shown task's status with submission-matched narration or activity, then Conversation
  thinking/reply text. Long text is ellipsised with the full text in its tooltip. The portrait follows the displayed
  segment. Waiting requests open their owning OpenCode session and cannot be answered in the companion.
- Agent settings opens in its own movable, resizable window from the companion's second-layer menu, both companion
  headers, or the KURISU settings page. It offers project/folder, next-message target, agent, model, variant and permission
  preset, plus OpenCode's own settings. Main stores versioned preferences, rejects stale revisions and invalid
  selections, and publishes identity-only change events. Unreadable stored records are preserved.
- Future-task configuration uses the chosen workspace's OpenCode defaults plus explicit overrides. A changed
  configuration selects a new task; existing runs retain their immutable configuration. Per-message target choices
  last for that send, then the saved target applies again. Unconfirmed submissions retain their exact retry identity.
- All seven final expression images are bundled as 512×512 PNGs, 290,894–493,469 bytes each, within the existing
  524,288-byte asset bound. The originals in `Pictures/kurisu/actual` were left unchanged. Taskbar, minibar and expanded
  portraits share the pack artwork; Alt-drag shows the embarrassed expression.

| Check | Result |
|---|---|
| Root `bun run check` | Pass: lint/SDK checks and 35 typecheck tasks. Existing repository lint warnings remain outside the changed files. |
| `bun run lint:changed origin/main` | 0 problems. Uses this fork's integration base rather than the old plan's `origin/dev2`. |
| `bun typecheck` in `packages/gui-extensions` | Pass. |
| `bun run build` in `packages/app` | Pass, including the lazy Agent settings chunk. Existing CSS/build warnings remain. |
| Focused configuration, preferences, minibar, remote-submit and IPC-contract tests | 68 pass. |
| Main boundary: stale revision and relative workspace rejection before service access | Pass. |
| Broader tests excluding HTTP-dependent suites | 300 pass; one pre-existing junction-containment test cannot create a junction (`EPERM`) in this runner. |
| Mutation checks | Removing the minibar error-priority guard and the preference revision guard each makes its owning test fail; both restored. |
| Production `loadPack` / `readPackAsset` checks | All seven images available, 512×512, within the byte limit. |
| Full `bun test src/kurisu` and the new main HTTP fixture | Attempted; not green here. Even a minimal `Bun.serve` → `fetch(127.0.0.1)` check returns `ConnectionRefused`; HTTP-dependent tests cannot reach their fixtures. |
| Isolated desktop smoke check | Blocked before launch. A CDP driver was prepared first, then `KURISU_DEV_ROOT=C:\workspace\kurisu-agent-check bun run kurisu:dev --mock` failed creating `C:\workspace` with `EPERM`; native directory creation was also denied. No desktop/service was started by this attempt. |

**Still needs a desktop run outside this restricted runner:** send Conversation text from the collapsed bar and see
its reply without expanding; observe Agent status followed by narration; open each settings entry point and the native
folder picker; save another workspace/model/variant, check the next task card's requested configuration, and confirm
the earlier task is unchanged. Exercise a waiting permission/question's Open button and verify the exact session.
Check the artwork and narrow/wide layouts visually. Use only `bun run kurisu:dev` with an isolated profile, prepare
the CDP driver before launching, and use in-page `element.click()` in companion windows.
