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
| No tools, no `tool_choice`, no persisted session | Verified at the model request: the outgoing body is `{ prompt, model }` only | `character/provider.test.ts` |
| Cancel in-flight generation | Verified: one `cancelled` settlement, no publication | `character/character.test.ts` |
| Configuration change mid-flight | Verified: late response discarded | `character/character.test.ts` |
| Instance scope shutdown | Verified: in-flight work aborted | `character/character.test.ts` |
| Sanitised diagnostics | Verified: canary prompt and credential absent from logs, reply and events | `character/character.test.ts` |
| Capability record | Protocol-derived (structured output, usage, token limit = `unavailable`; tools = none) | [provider-capabilities.md](provider-capabilities.md) |

**Not verified:** upstream-generation cancellation (needs the isolated service plus a slow fake provider) and the
real-provider smoke (one bounded JSON request, one abort, one bad model) — both require `bun run kurisu:dev` and stay
out of the repository. A's interface remains outside B1; B3 owns validation and durable chat.

## Milestone B3: validated, durable character dialogue

Fixture-verified on 20 October 2026 in the `dev2` working tree based on `cce444aaa5`, with the B5 corrections in the
same change. The character boundary now owns admission, validation, storage and publication; execution remains a
separate owner. The contract and prompt details are in [character-packs.md](character-packs.md); transport facts are in
[provider-capabilities.md](provider-capabilities.md).

A chat submission reserves one durable request key before dispatch. The model body is strict JSON (`segments` only,
1–8 entries, bounded text and expression ids, no extra fields), while the runtime result carries the request,
conversation, configuration revision, pack ref and stable segment ids. Unsupported expressions become the pack's own
fallback. A structural failure gets one repair attempt with a bounded summary and the same identity and deadline; the
malformed text is never echoed. A validated reply is persisted before the dialogue event is published. Failed,
cancelled and interrupted outcomes are never reported ready.

| Scenario | Result | Evidence |
|---|---|---|
| Two-segment JSON, no-neutral pack fallback and stable ids | Verified: event and reloaded history carry the same ids and pack expressions | `character/character.test.ts`, `character/dialogue.test.ts` |
| Extra fields, empty/whitespace/oversized text, empty expression, malformed JSON, trailing bytes | Verified: explicit `invalid-output`; nothing published or stored as current dialogue | `character/dialogue.test.ts` |
| Unsupported expression / pack without neutral | Verified: declared fallback is used without another provider request | `character/dialogue.test.ts`, `character/character.test.ts` |
| One malformed then valid answer | Verified: exactly two calls with the same request identity; repaired dialogue persisted | `character/character.test.ts` |
| Two malformed answers | Verified: explicit final failure, no dialogue event, failed history retained | `character/character.test.ts` |
| Repair prompt content | Verified: bounded validator summary, no raw malformed response | `character/character.test.ts`, `character/prompts.test.ts` |
| Cancel, configuration change or pack change during initial/repair request | Verified: late result settles cancelled and is never published; no repair after loss of ownership | `character/character.test.ts` |
| Identical concurrent retries, including an omitted conversation | Verified: one user entry, one request and one provider operation; one `accepted`, one `joined` | `character/character.test.ts` |
| Completed retry and changed identity | Verified: original outcome returned; changed text/conversation/configuration is a conflict | `character/character.test.ts` |
| Pending request from a previous process | Verified: becomes `interrupted`, is not re-sent, and the same key returns that outcome | `store.test.ts`, `character/character.test.ts` |
| Unknown explicit conversation; omitted conversation | Verified: explicit unknown id rejected; omitted id selects the active conversation or creates one | `character/character.test.ts` |
| Busy and desktop-wide bounds | Verified: one response per conversation, at most two desktop-wide, explicit `busy` | `character/character.test.ts` |
| Capacity and write failure | Verified: count and encoded-byte capacity checked before the provider call; write failure is explicit, preserves prior data and releases locks | `character/character.test.ts`, `character/store.test.ts` |
| B1 plain-text migration and unreadable data | Verified: legacy text retained as historical entries; unreadable JSON preserved with `store-unreadable`; execution IPC still answers | `store.test.ts`, `character/character.test.ts` |
| Bounded summaries, paged history and deletion | Verified: summaries omit bodies, pages continue before the oldest returned id, deletion cancels its request and leaves native sessions untouched | `character/store.test.ts`, `character/character.test.ts` |
| Pack root override and bounded discovery | Verified: `KURISU_CHARACTERS_DIR` is exclusive, distinct matches stay ambiguous, inventory overflow reports `truncated` | `character/character.test.ts`, `character/pack.test.ts` |
| Diagnostics | Verified: malformed model text, provider messages and credentials stay out of logs, replies and events | `character/character.test.ts` |
| Wire contract | Verified: tagged chat, conversation and pack replies round-trip through real JSON encoding/decoding | `contract.test.ts` |

Focused verification: 100 character/contract tests, 92 execution tests and 7 desktop packaging tests pass; see the B5
section for the pack tests. `bun typecheck` and `bun run lint:changed origin/main` are clean.

**A handoff.** The shared renderer-safe shape is `Dialogue`/`CharacterSegment`, delivered by the `characterDialogue`
event and returned in `CharacterConversationPage`. A must submit through `submitCharacterChat`, key presentation by
`conversation`/`requestId`/`revision`, reconnect with `listCharacterConversations` and `getCharacterConversation`, read the pack's declared
`expressions`/`fallbackExpression` from `listCharacterPacks`, and keep custom expression ids in the presentation type
even when it has no art for them. It must not read the filesystem, fetch arbitrary image URLs or call the private
transport. Missing images remain placeholders.

**Not verified:** A's M3 UI and the existing-view integration check. The `origin/execution-closeout` ref could not be
fetched or inspected locally, and `dev2` still has only the placeholder `view.tsx` (no A `model.ts`, `pack.ts`,
`dialogue.tsx` or `portrait.tsx`). The handoff above is therefore recorded as outstanding rather than simulated with a
second UI. Also outstanding: the real-provider JSON smoke, a recorded abort against a slow local provider, packaged
`resources/characters` acceptance, and actual expression image rendering.

## Milestone B5: data-only pack runtime

Fixture-verified on 20 October 2026 in the `dev2` working tree based on `cce444aaa5`, including the B3 corrections. The
pack is read as data: a manifest plus four plain UTF-8 prompt documents. No template language, script, remote URL or
approval rule is loaded. The runtime contract is in [character-packs.md](character-packs.md). Validated dialogue and
durable chat are now B3; live/final narration (B7), memory (B11) and speech (B12) remain outside this milestone, and
`view.tsx` still has no pack picker.

| Scenario | Result | Evidence |
|---|---|---|
| Load manifest and all four prompts | Verified: `core.md`, `chat.md`, `live.md`, `final.md` read through `loadPack` | `character/pack.test.ts` |
| Path containment | Verified: manifests and prompts use lexical containment; relative, absolute, drive-relative and junction escapes rejected; asset open repeats realpath containment | `character/pack.test.ts` |
| Prompt bounds and encoding | Verified: 32 KiB per file, 64 KiB total, invalid UTF-8 rejected, never truncated | `character/pack.test.ts` |
| Required content | Verified: empty `core`/`chat` rejected; empty `live`/`final` allowed until B7 | `character/pack.test.ts` |
| Expression and fallback validation | Verified: own-key fallback membership; non-empty bounded ids; 64-expression limit | `character/pack.test.ts` |
| Declared asset paths | Verified: empty, absolute, drive-relative, overlong and escaping paths rejected at manifest load; absent image files do not reject the pack | `character/pack.test.ts` |
| Discovery is cheap and bounded | Verified: manifests read without prompt files; 512 entries per root, 64-pack inventory, deterministic order, `truncated` on overflow; invalid and unreadable packs skipped | `character/pack.test.ts` |
| Effective roots | Verified: `KURISU_CHARACTERS_DIR` replaces the default roots; distinct matching packs stay ambiguous; `kurisu:dev` supplies the absolute repository root | `character/character.test.ts`, `character/pack.test.ts` |
| Listing availability | Verified: an invalid pack is listed with `available: false`; expressions, fallback, stored selection and `truncated` are returned | `character/character.test.ts`, `contract.test.ts` |
| Selection validated before persistence | Verified: `pack-not-found`, `pack-ambiguous`, `pack-invalid` leave the stored config and revision untouched | `character/character.test.ts` |
| Selection invalidates in-flight output | Verified: a reply started under the old pack settles `cancelled` | `character/character.test.ts` |
| No silent fallback | Verified: an unavailable stored pack rejects chat with `pack-unavailable` before any provider request | `character/character.test.ts` |
| Prompt assembly | Verified: application rules separate from persona, JSON example uses the pack fallback, serialized history, newest eight turns, oldest dropped first, new user turn appears once | `character/prompts.test.ts`, `character/character.test.ts` |
| Wire replies | Verified: tagged selection, chat, conversation and listing replies round-trip through JSON | `contract.test.ts` |

**Not verified:** packaged `resources/characters` reachability on an installed build (source/dev reachability is
verified; this remains a packaging gate), the pack picker and expression rendering (no window consumer yet),
`live`/`final` narration use (B7), and a real provider with the shipped prompts. `characters/kurisu/expressions/`
contains placeholders only; the manifest declares the seven expected files, `resolveAsset` enforces containment when an
asset is opened, and missing images intentionally do not block text chat.
