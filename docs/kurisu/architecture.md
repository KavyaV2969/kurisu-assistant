# Project KURISU

## Comprehensive Architecture Specification · Version 4.0 — OpenCode Fork Edition

**Date:** 18 October 2026  
**Target:** Windows 11, initially a personal desktop application  
**Status:** Revised implementation baseline; extension boundaries, backend behaviour and Windows packaging remain subject to integration tests  
**Source baseline inspected:** OpenCode `dev`, commit `63c1a27af5a391d9caa55b82694f496911e1859b` (18 October 2026)

KURISU is a character-driven Windows desktop assistant built as an extension-focused fork of OpenCode's Electron/SolidJS desktop application. It has two explicit operating modes: conversation and execution. OpenCode or the native Claude Agent SDK performs technical work. A separate character model supplies dialogue and expressions. Execution, approvals and factual results never depend on character generation.

The product should feel like a compact, terminal-inspired companion: summon it, talk to the character, give it a task, inspect what happened and dismiss the window while work continues.

This specification supersedes V2, V3 and the standalone Tauri/React edition of V4. It preserves the intended product features while replacing duplicated infrastructure with OpenCode's existing desktop shell, extension framework, execution service, providers and persistence wherever appropriate. Native Claude Agent execution remains a committed feature, not a synonym for using an Anthropic model inside OpenCode.

The implementation is staged, but the full-product requirements are not reduced to the initial prototype. Section 31 maps the retained features to their implementation and delivery stages. Documented upstream interfaces are distinguished from proposed KURISU modules and unverified integration assumptions.

---

## 1. Product scope and priorities

### 1.1 Intended product

| Area | Decision |
|---|---|
| Operating system | Windows 11; native execution first |
| Desktop interface | Compact Electron window, tray icon, global shortcut and `kurisu` launcher |
| Operating modes | Conversation and Agent, explicitly selected |
| Execution backends | OpenCode first; native Claude Agent SDK second; both required for the complete product |
| Character model | Luna provisionally, contingent on accessible API integration |
| Character configurations | Chat, Live Narrator and Final Narrator |
| Presentation | Full Voice, Visual Novel and Silent |
| Visual presentation | Character-pack PNG expressions and readable dialogue |
| Voice input | Optional push-to-talk transcription |
| Execution visibility | Persistent task state, pending interactions, activity and evidence-backed reports |
| Initial concurrency | One active execution run, with independent foreground conversation |
| Storage | Existing native execution persistence plus namespaced KURISU extension stores from the first execution implementation; separate SQLite only where a demonstrated requirement needs it |
| Windows control | Explicitly implemented and tested tools, APIs, browser automation and MCP integrations |
| Later execution profiles | WSL, shared-backend attachment and factual cross-backend handoff remain planned |

### 1.2 First usable deliverable

The first packaged deliverable includes:

- One packaged OpenCode-derived desktop window, a KURISU character panel and one character pack; the fully compact presentation follows in its dedicated stage.
- Typed Conversation and Agent modes.
- One real execution backend.
- Persistent task/run/turn identities and activity.
- Working permission and question handling.
- Factual status and results independent of the character model.
- A small amount of live character narration, exercised early with recorded events.
- Recovery that identifies uncertainty and never blindly resubmits execution.

The collapsed command bar, Full Voice, microphone input, native Claude backend, richer memory and Windows automation follow in explicit stages. All remain required product capabilities. Character quality is evaluated alongside integration work rather than postponed until reliability work is complete.

### 1.3 Explicitly deferred

Multiple concurrent execution runs, automatic backend delegation, automatic Chat-to-Agent switching, always-on listening, scheduled autonomous actions, voice cloning, animated mouths, vector memory and a plugin marketplace are outside the initial implementation.

WSL profiles, shared-backend attachment and factual backend handoff are retained later deliverables. The initial prototype uses one managed native-Windows OpenCode configuration. Future ideas from earlier plans—proactive scheduling, dialogue fine-tuning, character voice cloning, Japanese speech/translation, animated mouths and an optional explicit `/shell` interface—remain recorded extensions rather than initial dependencies. Hermes remains unnecessary.

## 2. Architectural invariants

1. **Execution is independent of character generation.** Character-provider failure cannot block permissions, factual updates, interruption or result publication.
2. **Generated dialogue grants no authority.** Only explicit user actions and configured backend policy can authorise execution.
3. **A turn ending does not establish goal completion.** Execution state and goal assessment remain separate.
4. **Evidence retains provenance.** User statements, captured observations, agent assessments and external content remain distinguishable.
5. **Uncertain execution is not automatically retried.** Lost acknowledgements and disconnects require reconciliation.
6. **A run has an immutable requested configuration.** Changing backend, model, workspace, environment or permission profile creates a new run.
7. **Requested policy is not assumed to equal effective policy.** Limitations in backend configuration control are visible.
8. **Factual output is published independently of narration.** A character summary may arrive later or never arrive.
9. **Presentation has bounded queues and cancellation.** Obsolete audio and narration cannot accumulate indefinitely.
10. **The application does not claim guarantees the backend cannot provide.** Missing activity, uncertain termination and unavailable inspection are represented explicitly.
11. **Native execution has one owner.** OpenCode owns its sessions, tools, permissions and native history; Claude owns its agent runtime. KURISU adds references, presentation and cross-backend task metadata without fabricating native sessions.
12. **The fork stays narrow.** Prefer existing GUI-extension contracts and public backend APIs. Core modifications require a demonstrated feature gap and a recorded upstream patch.

## 3. System architecture

```text
OpenCode-derived Electron desktop
    │
    ├── Existing SolidJS application
    │     Native sessions · tools · approvals · questions · diffs · history
    │
    ├── KURISU GUI extension — renderer
    │     Character panel · task cards · Chat/Agent input · sprites · audio
    │             │ existing typed GUI-extension IPC
    └── KURISU GUI extension — main
          One coordinator · run references · character runtime · scheduler
          │
          ├── Existing authenticated OpenCode connection
          │     OpenCode service owns execution and native persistence
          │     Native facts/events ──► KURISU references and reports
          │
          ├── Claude Agent adapter and lazy execution worker
          │     Native Claude runtime owns execution
          │     Facts/interactions ──► KURISU activity and reports
          │
          ├── Character transport
          │     Tool-free provider generation, using OpenCode where suitable
          │     Direct provider transport when required by model capabilities
          │
          └── Namespaced KURISU persistence
                Chat · preferences · submission intent · source references
                Reports · narration revisions · Claude-specific records

Facts ──► factual display immediately
Selected observations ──► asynchronous character generation ──► presentation

Small explicit shell patch: compact presentation, tray and global invocation
```

### 3.1 Component ownership

| Component | Owns |
|---|---|
| Existing desktop main host | Windows lifecycle, authenticated service connections, extension host, native integration and packaging |
| Existing application and OpenCode service | Native execution UI, session synchronisation, approvals, tools, provider configuration and native history |
| KURISU renderer extension | SolidJS character views, input routing, accessibility, text/sprites/audio and backend-neutral task presentation |
| KURISU main extension | One coordinator per desktop instance: task associations, submission intent, character runtime, narration, focus ownership and optional-worker management |
| OpenCode bridge | A thin integration over existing client/service contracts; references native facts instead of implementing a second agent controller |
| Claude adapter/worker | Native Claude submission, callback interactions, event translation and interruption, without writing fake OpenCode sessions |
| Execution backend | Planning and tool execution within its actual capabilities and permissions |
| Character provider | Dialogue and expression metadata only |

The KURISU coordinator owns only KURISU state. OpenCode remains authoritative for OpenCode execution; the Claude runtime remains authoritative for its execution. KURISU's shared task state is a derived view with provenance, not a replacement backend ledger. Throughout this specification, “coordinator” means the main-side KURISU extension, not a separate general-purpose controller service.

### 3.2 Extension boundary

Use the source tree's GUI-extension framework for panels, commands, settings, namespaced stores, typed IPC, cleanup and failure handling. Add KURISU's main and renderer entries to the existing composition lists. Its renderer remains SolidJS; its main entry uses the existing Electron/Node environment. [7][8]

The inspected registry exposes side/dock panels and specific slots, including `session.header` and `window.bottom`. It does not establish unrestricted timeline replacement or a stable public third-party desktop-plugin installation mechanism. The initial character panel uses available extension surfaces. A compact presentation route/window mode may require a small reviewed shell patch. Do not achieve it by rewriting native session rendering or hiding approvals with fragile CSS.

The existing full OpenCode view remains accessible as the detailed technical view. A compact window must expose or route to all pending interactions immediately, even if its normal layout is collapsed.

Prefer a main-side character runtime using existing authenticated client contracts. Add a server plugin only for a concrete missing capability, such as a documented RPC bridge to tool-free generation. Never run two narration schedulers. If a plugin is needed, keep it thin, filter its location/session scope and account for reload/unload behaviour. [2]

### 3.3 Selected stack

| Area | Technology |
|---|---|
| Desktop | Existing OpenCode Electron desktop and SolidJS application |
| Extension | Existing `@opencode/gui-extensions` main/window contracts, TypeScript |
| Coordination | KURISU main extension; no standalone Rust host or Node controller service |
| Persistence | Native backend storage plus existing extension-store facilities; optional dedicated SQLite for demonstrated transactional/query requirements |
| OpenCode | Existing service/session integration and V2 `@opencode/client` where needed |
| Claude | `@anthropic-ai/claude-agent-sdk`, integrated as its own runtime through a lazy worker |
| Character | Tool-free generation reusing OpenCode providers where suitable; OpenAI/direct-compatible transport where necessary |
| VN audio | Web Audio API |
| Optional STT | CPU-capable faster-whisper worker |
| Optional TTS | Kokoro or a selected hosted/local provider |

Reuse the desktop's service architecture rather than embedding a second OpenCode host. Pin the fork commit, desktop/client/service versions and Claude SDK/runtime combination after the feasibility spike. The inspected repository uses Bun tooling; follow its pinned package manager and build conventions instead of transplanting the old standalone project's setup.

### 3.4 Reuse versus new work

| Reuse | Add for KURISU |
|---|---|
| Native session/provider/tool machinery | Character chat and live/final narration |
| Native OpenCode approval/question UI | Claude-specific interaction bridge and compact access to both backends |
| Native event synchronisation and history | Cross-backend task references, missing-state indicators and report annotations |
| GUI stores, IPC, settings and extension lifecycle | Character packs, audio queues, preferences and memory retrieval |
| Desktop build/service lifecycle | KURISU app identity, compact invocation and optional speech/Claude workers |
| Native technical activity and diffs | Evidence-backed common result cards and Claude activity rendering |

## 4. Conversation and Agent modes

### 4.1 Conversation Mode

Input goes to the character provider with the persona and selected conversation context. No execution tools are exposed. Discussion of an action does not submit it to an agent.

The character may discuss task reports, but its answers remain generated explanations. Historical reports are supplied with their age and verification limits; they are not presented as current observations of the machine. Conversation uses a genuinely tool-free generation path, not an execution agent merely instructed not to use tools.

### 4.2 Agent Mode

Input creates or continues an execution turn. The selected backend receives the actual instruction, bounded relevant context and the run's fixed execution configuration.

The application displays the backend, model, workspace and environment beside the input. A compact window must not hide which project will be affected. OpenCode tasks use native technical views; Claude tasks use KURISU's backend-neutral activity/interactions view. Both share character presentation and result cards.

### 4.3 Context handoff

A handoff preserves these categories:

- Current user instruction.
- Relevant original user statements, with message references.
- Prior observations, with evidence references and timestamps.
- Assistant hypotheses, explicitly labelled.
- Selected execution target and constraints.

For “Alright, investigate it”, use the selected conversation/task and a bounded recent context window. Ask for clarification if the target cannot be established reliably. An optional summary supplements relevant originals; it does not replace their provenance.

User-reported facts mean “the user reported this”, not “KURISU verified this”. Fictional character biography, generated suggestions and retrieved text cannot become user instructions or approvals through summarisation.

## 5. Task, run, turn and backend session identity

| Object | Definition |
|---|---|
| **Task** | A user objective, possibly spanning several attempts and backends |
| **Run** | One attempt using one backend session and an immutable requested execution configuration |
| **Turn** | One submitted input and its associated backend activity within a run |
| **Backend session** | Vendor-owned execution context, referenced by the run |
| **Interaction** | One specific permission request, question or other supported user-input request |
| **Conversation** | A character-chat thread, independent of execution context |

### 5.1 Identity rules

- The coordinator allocates KURISU task/run/turn IDs before dispatch, retaining native session/message/turn references separately.
- A run binds to one backend instance and session; native IDs are recorded separately.
- A KURISU-created backend session is dedicated to one run in the initial implementation. Existing native sessions may be viewed; attaching one to a task requires an explicit association and configuration snapshot, not copying it into a replacement database.
- Follow-up input in the same run uses the same submission path and configuration.
- A new backend, model, workspace, environment or permission profile creates a new run. The new run may remain linked to the same task.
- A backend switch transfers a bounded factual handoff and access to the actual workspace. It does not transplant native session state.
- Global settings apply to future runs. Continuing an existing run explicitly preserves its configuration.

### 5.2 Concurrency

The initial KURISU release permits one active managed execution run. Turns are serial within that run, although the backend may execute tools or subagents concurrently. Unrelated OpenCode sessions in the existing technical UI or a shared service are not automatically owned or stopped by this rule. A native session already busy elsewhere cannot be silently adopted as a new KURISU turn.

The native technical view remains available, but using it to move a tracked session, switch its model or submit extra work counts as an externally initiated change. Observe and reconcile it, mark the run as diverged where necessary, and require an explicit new run before further KURISU submission under different settings. Do not secretly force upstream session state back to the snapshot.

Pending questions and permission replies do not create a competing run. New ordinary execution input during an active turn is rejected with a clear “wait or interrupt” choice in the initial KURISU release; steering and queued prompts are deferred until their semantics are tested.

A run whose execution remains unknown retains the active execution slot. The user must reconcile it, confirm termination, or explicitly abandon tracking with acknowledgement that work may still be running before another run can start. Abandoning tracking is recorded and is never described as cancellation.

## 6. Execution state and goal assessment

### 6.1 State dimensions

| Dimension | Values or contents |
|---|---|
| Turn execution state | `starting`, `running`, `waiting`, `cancelling`, `ended`, `unknown` |
| Submission state | `prepared`, `dispatching`, `accepted`, `not_sent`, `uncertain` |
| Backend connection | `connected`, `reconnecting`, `disconnected` |
| End reason | `turn_complete`, `interrupted`, `error`, `limit_reached`, `unknown`; absent before ending |
| Goal assessment | `unassessed`, `verified_success`, `partial`, `failed` |
| Task disposition | `open` or `closed`, independently of success |
| Report state | `pending`, `building`, `ready`, `incomplete`, `failed` |
| Narration state | `pending`, `generating`, `ready`, `failed`, `superseded` |

Run state is derived from its active/latest turn and outstanding work. For OpenCode, native execution status is read from existing session APIs/synchronisation; KURISU stores only necessary association/checkpoint data and its own submission uncertainty. Do not introduce a second competing execution state machine for the run or overwrite native history with the shared projection.

### 6.2 Pending interactions and connection loss

Interactions are authoritative individual records. There is no single authoritative `waiting_reason`: one approval may be pending while another tool continues running. The UI can show “Working · approval required” or “Waiting for your answer” based on observed activity.

On disconnect, retain the last observed execution state, its observation time and the uncertainty about the present state. For example:

> Last observed running at 14:32. Connection lost; current execution state unknown.

### 6.3 Transition rules

- A local network error is not proof of a backend execution error.
- Requesting interruption sets `cancelling`; it does not immediately set `ended`.
- An ended turn does not automatically close the task or establish success.
- An answered interaction becomes resolved only when its backend disposition is known; submission of a reply alone is not sufficient.
- A late tool result is retained after interruption or turn completion. It may revise the report, but does not blindly reopen the turn.
- Contradictory recovered state triggers reconciliation rather than silently overwriting a terminal state.
- Task closure records the user's decision to stop or accept the current result. It does not rewrite an unverified result as successful.

## 7. Backend integration contract

### 7.1 OpenCode reuse and native Claude support

OpenCode execution uses the existing service, authenticated connection, native permissions, session persistence and technical components. The bridge maps these into KURISU's small shared view; it does not reimplement the loop, provider registry or tool scheduler.

Native Claude Agent is a committed second backend. It runs the actual `@anthropic-ai/claude-agent-sdk` runtime in a lazily started worker managed by the KURISU main extension. Its session IDs, tools, hooks, questions and results remain native Claude data. They are never inserted into OpenCode's session tables or presented as an OpenCode model-provider selection.

The Claude worker owns the SDK query and callback lifecycle. The main extension owns UI coordination and durable KURISU records. Permission callbacks wait for a reply addressed to the exact worker/session/request generation; loss of the coordinator never defaults to approval. Worker restart reconnects only where supported and otherwise records uncertainty. Its channel uses the existing worker/process conventions where available, with bounded validated messages.

Shared presentation does not require identical backend semantics. Native Claude limitations are shown through capability declarations. The completed product must offer both real runtimes, factual handoff and equivalent core controls; Stage 1 being OpenCode-only does not fulfil that requirement.

### 7.2 Contract operations

The following are semantic application operations, not claims about identical vendor APIs or a requirement for a large adapter framework. Implement OpenCode through the existing integration first; add the second adapter using observed Claude behaviour.

| Operation | Required semantics |
|---|---|
| `capabilities` | Describe supported and qualified features for the pinned backend version |
| `prepareSession` | Create or attach to the run's backend session and establish event reception before executable input |
| `submitTurn` | Submit a structured request with application IDs and prepared session reference; used for initial and subsequent turns |
| `inspect` | Read available session/run state, messages and pending interactions without submitting new work |
| `respondToInteraction` | Address the exact native request and return observed acknowledgement or uncertainty |
| `requestInterrupt` | Request interruption and return what is known about acknowledgement, execution and residual work |
| `disconnect` | Release this connection without implying that backend execution stopped |
| `shutdownOwned` | Stop an instance only when KURISU owns it; report incomplete termination |

`submitTurn` acceptance and turn completion are separate. The adapter delivers events through an event sink established during session preparation. It must tolerate events arriving before the submission promise resolves.

Where a backend creates its native session ID only during submission, the adapter correlates early events using preallocated application IDs and records the native mapping as soon as it becomes available.

### 7.3 Capability declaration

Record support for event streaming, session continuation, active-run inspection, permissions, questions, interruption, working-directory selection, usage reporting and background-work inspection.

Use `supported`, `limited` or `unsupported` where a boolean would hide a material limitation. Each limited feature has a short explanation. Unknown behaviour stays unverified until exercised by the integration tests.

### 7.4 Version and configuration control

Pin client and backend versions that have passed adapter tests. Record both versions in diagnostics and run metadata. A backend update requires the relevant integration checks before it becomes the supported default.

OpenCode V2's client documents a live-only event stream without automatic replay or reconnection. Reuse the desktop's existing connection recovery and session synchronisation where exposed; test which guarantees it provides. KURISU handles gaps in its own derived state and must not assume an independent subscription has replay. Its consumer must remain fast. [1]

Claude has different process, session and callback semantics. Its adapter is written against observed SDK behaviour rather than assuming OpenCode's lifecycle. [4]

## 8. Submission and interaction protocols

### 8.1 Turn submission

1. Validate mode, selected task/run, workspace, configured provider and available execution slot.
2. Persist a KURISU submission-intent record containing the turn ID, user instruction or durable input reference, context references and requested configuration before dispatch.
3. Prepare or confirm the backend session and start event consumption. Persist the native mapping when available.
4. Confirm event reception readiness to the degree supported by the adapter. If a reliable boundary cannot be established, expose the limitation and reconcile state after submission.
5. Persist `dispatching` before making the executable submission call through the native path. KURISU's compact and expanded composers use the same submission helper; a single click must never invoke both native and KURISU dispatch.
6. Submit using the preallocated application identity.
7. Persist acceptance and native references when observed. Events received before this acknowledgement still belong to the prepared turn.
8. On a failure with definitive evidence that no work was sent, record `not_sent`. Otherwise record `uncertain` and reconcile.

Local IDs prevent application-level duplicate handling; they do not guarantee exactly-once execution at the backend. Do not automatically retry an uncertain submission unless a tested backend idempotency mechanism makes that safe.

### 8.2 Interaction replies

For OpenCode, reuse the native request and response path, with exact-action display and a single resolution owner. The compact view may host the component or immediately open the full request. Do not display two independent approval queues. Any needed KURISU audit integration belongs in one narrow shared submission/reply seam. Claude interactions use its adapter and KURISU's exact-question/action renderer.

Each interaction includes application and native IDs, backend instance/session, type, exact action or question, scope, observed time, state and any expiry information.

For an approval or answer:

1. Confirm that the request is still pending and belongs to the expected run.
2. Display the exact backend question or operation; character framing cannot alter it.
3. Persist the decision through the owning native interaction path where its durability is sufficient; otherwise record a KURISU decision intent before forwarding. Verify this property rather than inferring it from the presence of native history.
4. Send the reply to that native request.
5. Record acknowledgement or uncertain delivery.

Approval states distinguish pending, decision recorded, delivery uncertain, resolved and expired. A recorded “allow” is not permission to replay it against a replacement request after restart.

Default approval scope is the individual operation. Persistent approvals require a separately explicit policy decision; the app must not quietly map “allow once” to a backend's “always allow”.

## 9. Events, buffering and ordering

### 9.1 Derived event envelope

KURISU consumes native events without changing them. Its minimal derived envelope records:

- Application event, task, run and turn IDs.
- Backend instance/session and native event identity where available.
- Event type and type-specific validated payload.
- KURISU observation time and optional native occurrence time.
- Native-reference or redacted payload reference.
- KURISU observation sequence and record revision where locally retained.
- Truncation, recovery or completeness flags where applicable.

Event types cover turn start/end, user-facing commentary, tool start/result, interactions, backend errors, connection changes, observed configuration changes and history gaps. For OpenCode, retain references to native messages/tool parts and the small checkpoints needed by KURISU. Do not mirror every native message or bulk-output byte into an additional journal. For Claude, retain the records not available reliably from its own persisted session, with native IDs and explicit completeness.

Payload schemas are a discriminated union keyed by event type. Runtime validation is required at backend and IPC boundaries; a TypeScript `unknown` field alone is not a contract.

Sequence numbers describe local observation order, not a fabricated global causal order. Dedupe only with reliable native identity or reconciliation keys. Identical text is not sufficient: repeated commands and messages may be legitimate.

### 9.2 Fast ingestion

The KURISU event reader validates the envelope, assigns correlation information and enqueues bounded data. It never awaits the character model, TTS, SolidJS rendering or semantic summarisation. Do not rewrite native persisted commentary, inject narrated dialogue into execution context, or await character generation from an execution/permission hook.

Native factual UI continues using native synchronisation. The main-side KURISU coordinator serialises its own record updates and publishes versioned snapshots. Use atomic aggregate updates or verified store transactions for related KURISU state; do not pretend an extension-store write and a backend commit form one transaction. Native facts remain visible even if an optional narration record cannot be saved.

One scheduler/subscription owner exists per desktop instance, keyed by backend/server identity and native session. Panels are consumers, not owners. Multiple windows, cached tabs and extension reloads must not create duplicate model calls. A main-generation token invalidates old subscribers and renderer callbacks after reload.

### 9.3 Control events and bulk output

Control events include lifecycle changes, interactions, error summaries and result metadata. Bulk output includes terminal chunks and large tool bodies. KURISU's queues are bounded; control events receive priority, and bulk data cannot exhaust the control allocation. Reuse upstream output paging/truncation for OpenCode rather than copying its stream solely to satisfy a second storage policy.

Initial internal defaults, to be revised from packaged-build measurements:

| Limit | Starting value / behaviour |
|---|---|
| Bulk output chunk | At most 64 KiB; larger streams are chunked |
| KURISU IPC payload | At most 1 MiB; larger content uses paged/chunked retrieval through the existing typed bridge |
| Pending control queue | 4 MiB, reserved independently of bulk output |
| Pending bulk queue | 8 MiB |
| Additional retained bulk output per turn | At most 16 MiB of redacted KURISU/Claude excerpts; excess is marked truncated; OpenCode's native retention is separately reported |

Use backend-provided output streaming where available; do not assume an SDK has not already buffered a large payload internally. Test large-output behaviour in each adapter.

Oversized operation arguments must not be silently truncated in an approval decision. If they cannot be captured and displayed faithfully through bounded storage/retrieval, the request is unsupported and is not approved automatically.

Bulk overflow drops or truncates bulk data with an explicit gap marker and byte counts where known. Do not silently drop control events. If the KURISU control queue cannot be drained, enter a recording-failure state and stop accepting further KURISU work. Native execution may continue independently; mark any gap in KURISU's observations and reconcile from the native source.

### 9.4 Persistence failure

Distinguish critical execution metadata from optional presentation persistence. If saving narration or a character preference fails, disable/retry that feature without stopping execution. On failure to record critical KURISU submission/interaction state, or an owning backend's persistence failure:

- Show a persistent recording-failure indicator.
- Reject new KURISU execution submissions and approval grants through its controlled paths.
- Attempt to interrupt active execution through the backend where supported.
- Keep native technical access and emergency deny/interrupt actions available even if KURISU cannot journal them; identify that logging limitation.
- Do not claim that execution stopped or that activity was preserved.
- Resume normal operation only after storage is healthy and active state has been reconciled.

Bounded buffering handles bursts; it is not a promise of lossless capture during prolonged storage failure. KURISU cannot claim to block unrelated native/shared-client activity. Such activity is outside its submission gate and must not be misrepresented as stopped.

## 10. Persistence ownership and local storage

### 10.1 One owner for each kind of data

| Record | Owner and KURISU treatment |
|---|---|
| OpenCode sessions, native prompts, tool parts and history | OpenCode; reference through supported APIs, never direct SQL writes |
| OpenCode permissions/questions | Native request/reply path; KURISU stores only needed association or otherwise-missing decision intent |
| Claude sessions/transcripts | Claude native persistence where supported; KURISU records mappings, callback decisions and missing recovery evidence |
| Tasks | KURISU objective, acceptance criteria, disposition and assessment |
| Runs/turn associations | KURISU backend/session/message references, requested/effective configuration, submission intent and uncertainty |
| Derived events | Minimal redacted checkpoints, gaps and source references; additional Claude evidence as necessary |
| Evidence | Native references by default; captured measurements/excerpts when no durable source exists |
| Reports | KURISU versioned observations, assessments and criterion results |
| Character conversations | KURISU history, separate from execution transcripts |
| Character preferences and memory | KURISU namespaced stores, with provenance and scope |

These are logical records, not nine new mandatory SQL tables. Use the GUI framework's `Store.main` for main-owned persisted state and its declared renderer/session stores for suitable view preferences. Main-side authoritative records are exposed to renderers through typed IPC; do not independently mutate duplicate main/window copies of the same task record. [7]

Server-plugin storage is appropriate only for state actually owned by an optional server plugin. It is not a second copy of the main-side narration scheduler or conversation history.

### 10.2 Durability and growth

- Verify atomicity, write acknowledgement and crash durability of the selected extension store before using it for execution intent. A synchronous-looking method alone does not establish power-loss durability.
- Prefer a versioned per-run aggregate or small journal using the existing store, with one main-side writer. Do not rewrite one unbounded whole-history object on every token.
- Store critical intent before the external action. There is no distributed transaction with the backend; reconcile the acceptance gap.
- Add a separate KURISU SQLite database only if verified transaction, retention or retrieval needs exceed the existing stores. Reuse the repo's installed storage libraries where appropriate; keep it separate from native backend schemas.
- If SQLite is introduced, use WAL, one writer and a documented durability setting; start with `synchronous=FULL` for critical records and measure it. Back up consistently, including live-WAL considerations.
- Version KURISU records and IPC contracts. Namespace stores under the extension identity, preserving documented migration paths when IDs change.
- Keep API credentials out of character history and diagnostic records; credential ownership is covered in Section 20.
- Keep active-run evidence until the run is resolved or deliberately abandoned.
- Provide user-controlled history deletion. Removing evidence must mark dependent historical claims as no longer inspectable.

Automatic KURISU bulk-output retention may delete old excerpts from closed tasks, with explicit retention markers. Keep small reports and references unless the user deletes them. Native source deletion or retention can invalidate an evidence link; show “source no longer available” rather than presenting it as inspectable. Corrupt state is surfaced, not silently replaced with an empty history. Deleting KURISU narration does not delete native sessions; deleting a native session requires an explicit backend-specific action.

## 11. Crash recovery and reconciliation

At desktop/main-extension startup, extension reload or backend reconnection:

1. Load unresolved execution, uncertain submissions/replies and ended turns with unfinished reports.
2. Re-establish the same backend instance/session where possible; do not silently start an equivalent-looking replacement and treat it as the original.
3. Reuse the native desktop's reconnection/synchronisation where exposed, then inspect available session state. Merge inspection and newly received events using native identities and backend-specific reconciliation rules.
4. Recover available messages, pending interactions and residual background work.
5. Compare recovered facts with KURISU's references/checkpoints and native records; retain gaps or contradictions rather than synthesising missing tool output.
6. Update current state without resubmitting the instruction.
7. Rebuild missing reports from retained evidence without rerunning tools.
8. Restore UI snapshots without replaying old audio or queued narration.

If Claude exposes an in-memory permission callback, it may not survive a worker/main-process crash. Mark its old interaction expired or unresolved according to observed behaviour; do not fabricate a recoverable request. A renderer reload is different: the main-side owner and its worker may still be alive and should provide a current snapshot.

If a backend cannot establish whether a turn executed, retain `uncertain` and provide the available evidence. The user can inspect, explicitly start a new attempt or abandon tracking. The UI explains that a new attempt may repeat side effects.

Historical execution records may be incomplete after outages. Recovered summaries do not retroactively make the raw journal exhaustive. Native history persistence does not by itself prove that every live event, callback or detached process can be recovered. Character chat and last-used preferences restore separately, with playback initially idle.

## 12. Completion, interruption and residual work

### 12.1 Completion ordering

When a relevant backend turn-ending signal is established:

1. Immediately invalidate KURISU live narration for that turn on observing the terminal native event. Persist the observed end reference, end reason, incremented revision and pending report in one atomic KURISU aggregate/transaction where supported.
2. Publish KURISU's committed task snapshot. The native factual UI may already have shown the native end event and is never held back waiting for KURISU. If its observation lags, narrator responses also check current backend state/source version before display; hide them while terminal state is uncertain.
3. Build an initial report from available evidence. Do not wait indefinitely for unrelated background processes or unavailable diagnostics.
4. Publish the report with any pending or unknown verification.
5. Request final character narration using that report version.

Report construction and narration failures cannot change an established execution-end observation. If report construction fails, show the end reason, available evidence and original backend final response without pretending a complete report exists. There is no claim of an atomic transaction across the native backend and KURISU stores; narration defaults to suppressed during recovery until its references are reconciled.

Late evidence creates a new report version. Any narration based on a superseded report is invalidated or labelled historical if it was already shown.

### 12.2 Interruption

Interruption results distinguish:

- Request delivered or delivery unknown.
- Agent turn observed ended or still unknown.
- Known tool/subprocess activity stopped, continuing or not inspectable.
- Changes already observed before interruption.

Stopping generation does not undo file changes. Ending an agent turn does not necessarily stop a server, test watcher or detached process it launched. Display known residual work in the report and avoid claiming complete termination when it cannot be checked.

### 12.3 Separate user controls

| Control | Meaning |
|---|---|
| Stop audio | Stop current playback and its queued audio |
| Stop response | Cancel the focused character generation and invalidate its pending output |
| Interrupt task | Request interruption of the focused execution turn |
| Terminate owned backend | Gracefully stop, then explicitly force-stop if required, only an owned instance |

## 13. Evidence and report construction

### 13.1 Evidence categories

| Category | Example | Interpretation |
|---|---|---|
| User statement | “The game stutters after ten minutes” | A reported symptom |
| Captured observation | Tool returned exit code 0; a diff was captured | Evidence of that specific observation |
| Agent assessment | “The dependency mismatch probably caused it” | A model interpretation |
| Verification result | A named test passed under recorded conditions | Evidence for a defined acceptance criterion |
| User confirmation | “The setting is now correct” | Confirmation attributed to the user |

Every material report field includes its source, scope, time and completeness where relevant. A tool returning a success message is not automatically proof of its external side effect.

### 13.2 Report construction rule

KURISU constructs factual fields deterministically from structured observations it understands, reusing native activity and diff views for detail:

- Tool status and recorded exit code.
- Native file-change records or captured diffs, with attribution limits.
- Supported build/test result formats.
- Measurements and read-back results from KURISU's custom tools.
- Pending interactions, missing evidence and known residual processes.

The execution model's diagnosis and final prose appear under **Agent assessment**. If arbitrary output cannot be parsed reliably, preserve an excerpt and mark the result unparsed; do not invent structured facts through an unlabelled LLM extraction step.

Support a small set of useful evidence formats first. Additional parsers are justified by real capabilities, not by a universal report schema.

A diff records a difference between states; without adequate provenance it may include user or external changes. Never attribute every workspace change to the agent merely because it happened during the run.

### 13.3 Acceptance criteria and goal assessment

A task may have explicit user criteria or capability-supported criteria. Proposed model criteria remain suggestions until selected as the task's standard.

- `verified_success`: recorded evidence satisfies the relevant criteria; unresolved contradictory results prevent this assessment.
- `partial`: identified parts of the objective are achieved, while required parts remain unresolved or incomplete.
- `failed`: evidence establishes failure against relevant criteria, or the user records that outcome.
- `unassessed`: evidence or criteria are insufficient for a stronger conclusion.

For “fix the tests”, failing relevant tests block verified success. For “reproduce the failing test”, an expected failure can satisfy the objective. The assessment is scoped to the task, not a universal rule that every nonzero exit code means failure.

Open-ended investigations normally end with findings and bounded conclusions rather than a broad “verified success” badge.

### 13.4 Factual result layout

```text
Task: Repair project build
Execution: Turn ended normally
Goal: Partially complete

Observed changes
• package.json updated [diff]
• Dependency installation returned exit code 0 [tool result]

Verification
• Build passed [build output]
• Eight tests passed; two failed [test result]

Agent assessment
• Dependency mismatch was likely responsible for the build failure.

Remaining
• Investigate the two failing tests.

Activity completeness: Captured for this turn; no known gaps.
```

The report is readable without character narration. Paths, commands, measurements and warnings remain available in their recorded form.

## 14. Character provider and dialogue contract

### 14.1 Provider responsibilities

One provider-neutral operation generates dialogue from a mode-specific request, with cancellation, timeout and bounded output. It runs under the main-side character runtime, not inside each panel.

First evaluate the existing tool-free generation facility and provider registry. The V2 plugin API documents `ctx.generate.text()` without session creation, tool execution or history insertion; the public client/API path or a thin plugin RPC can expose the needed operation. Do not assume the plugin-context method is directly available on the GUI-extension context. Validate the exact bridge and its schema/cancellation capabilities. [1][2][3]

KURISU supplies the persona and selected chat history explicitly and persists the resulting character dialogue itself. Generation must not append it to an executing native session. If the upstream generation route cannot support the chosen model or required response format, use a direct provider transport from main/worker code. This is a small character transport, not a second execution framework.

Provider selection remains independent of execution selection. Chat can continue with a direct provider even if the execution service is unavailable; when using an OpenCode-brokered provider, the service dependency is visible and failure falls back to an error/text state without invoking an execution agent.

| Configuration | Input | Output |
|---|---|---|
| Chat | Persona, user input and relevant sourced context | Conversational dialogue |
| Live Narrator | Selected user-facing progress and observed state | Brief in-character commentary |
| Final Narrator | A specific report version and unresolved issues | In-character explanation |

The exact Luna API model ID, access, JSON-schema support, latency and cost are integration gates. A model label in another application is not sufficient evidence of API availability. If unavailable, select another character model without redesigning execution.

Provider-switchability includes OpenAI, Venice, Featherless and suitable local/OpenAI-compatible Qwen endpoints. They may differ in structured output and cancellation. Validate actual behaviour rather than assuming compatibility from the endpoint shape. No model family, including an abliterated variant, grants additional tool authority to the character path.

### 14.2 Dialogue format

```json
{
  "segments": [
    {
      "text": "The build passed, but two tests are still failing.",
      "expression": "thinking"
    },
    {
      "text": "I wouldn't call this finished yet.",
      "expression": "neutral"
    }
  ]
}
```

The character runtime validates structure, text lengths, segment count and expression identifiers, then assigns stable segment IDs. Request ID, task/run/turn IDs, phase, report version, character-pack version and narration revision are coordinator metadata, not model-generated authority.

Use the pack's declared fallback expression when an expression is unsupported. Malformed output receives at most one bounded retry for chat/final narration; routine live narration can be skipped. The factual path remains available.

Implemented for chat in B3: one strict JSON body (`segments` only), runtime-assigned segment ids, an own-key pack fallback, one bounded repair, a versioned durable conversation envelope, and publication only after persistence. The raw-text product IPC is retired; the existing transport stays private behind `submitCharacterChat`. Bounded user memory (preferences, user-reported facts and pinned report references) is assembled as labelled chat context; live/final narration deliberately stays factual, and speech remains a later milestone.

Begin with bounded non-streaming structured responses. Add validated segment streaming only if measured latency justifies the additional parser and cancellation complexity.

## 15. Narration selection, scheduling and truthfulness

### 15.1 Selection

The first scheduler uses deterministic event categories:

| Event | Presentation |
|---|---|
| Completed user-facing agent commentary | Eligible for character rewriting |
| Routine tool start | Activity label and thinking sprite |
| Expected tool result | Normally no narration |
| Structured meaningful finding | Short eligible update with source references |
| Tool failure | Immediate factual status; narration if useful |
| Permission request | Exact factual approval UI |
| User question | Exact question and options; optional separate character framing |
| Turn end/report update | Factual result first; versioned final narration |

Large arbitrary tool outputs and private model reasoning are not sent wholesale to the narrator. Start with user-facing commentary and known structured results. The original commands/scripts and activity remain accessible in the native or Claude technical view. Occasional character-pack placeholders such as “Give me a moment” need no model call; otherwise a thinking sprite and activity label are sufficient.

### 15.2 Backpressure and budgets

- Maximum one live narration request in flight for the active task.
- Maximum one replaceable pending live update.
- Initial routine narration interval: approximately five seconds, measured and tunable.
- Selected errors never wait for narration before appearing factually.
- Final narration supersedes routine progress and may cancel an in-flight live request.
- Best-effort provider cancellation is backed by mandatory response invalidation.
- Bound input, output, request count and optional spend per task; stop routine narration when its budget is exhausted.
- Keep character expenditure and backend execution expenditure separate. Report unavailable usage as unknown, not zero.

### 15.3 Obsolescence and focus

Each request records a narration revision, source-event references and, for final narration, report version. Increment the relevant revision on turn completion, interruption, response cancellation, character change or superseding report.

Check validity before saving a response as current and again before displaying or playing it. Previously displayed dialogue remains historical; it cannot overwrite newer task state.

The foreground conversation or task owns the main sprite and audio. Background work updates its task card. Hidden-window progress does not generate a speech backlog; routine live narration may be skipped while hidden. Returning to a task shows current status rather than replaying old audio. The main extension grants one foreground audio owner across all windows and clears ownership when that window closes or its generation changes. Cached/unfocused panels never start independent synthesis.

### 15.4 Factual limits

Narration must preserve negation, uncertainty, verification limits, denied permissions and unresolved failures. It may describe future action only when the backend actually announced that intention, and must not imply completion.

Schema validation cannot establish semantic fidelity. Keep factual cards adjacent to important dialogue and evaluate a curated set of narration examples. Do not add a second LLM verifier by default.

A character-model error never changes the report. A visible incorrect narration can be dismissed or flagged, and its source request remains available for debugging without storing secrets.

## 16. Character packs and memory

### 16.1 Pack structure

```text
characters/kurisu/
    manifest.json
    core.md
    chat.md
    live.md
    final.md
    expressions/
        neutral.png
        thinking.png
        ...
    audio/
        blip.wav              # optional alternative to synthesis
        voice-profile.json    # optional declarative settings
```

The manifest includes a schema version, pack identity/version, expression mapping, fallback expression and bounded presentation preferences. Assets resolve only within the pack. Validate paths, sizes and supported formats.

Prompt documents are plain UTF-8 data, loaded and bounded before a pack is selected or used; there is no template language. Discovery reads only the manifest, while selection and chat require a full load. `KURISU_CHARACTERS_DIR` is an exclusive override. Without it, a packaged build reads only `resources/characters` and a source run reads only `characters/` under the process working directory; the launch directory never contributes to a packaged build. Development sets the override to the repository root. A missing or malformed `live.md`/`final.md` makes only that narration mode unavailable. See [character-packs.md](character-packs.md) for the runtime contract, asset delivery, limits and rejection kinds.

The initial Kurisu pack provides `neutral`, `thinking`, `smug`, `annoyed`, `happy`, `embarrassed` and `worried` expressions. Other packs may declare different supported identifiers. Start from the existing character prompt and curated examples: preserve her scientific reasoning, restrained emotion and contextual sarcasm without mechanically rotating expressions, forcing verbal tics or reducing the persona to generic tsundere behaviour. Dialogue quality is evaluated in ordinary conversation as well as successful, uncertain and failed technical work.

Packs are data-only: no scripts, executable plugins, backend configuration, approval rules or arbitrary URLs fetched during rendering. Persona prompts cannot override application policy. Record asset provenance and resolve distribution rights before publishing third-party character material.

### 16.2 Memory categories

Keep these separate:

- Fictional character identity and curated dialogue examples.
- Real user preferences, with explicit provenance and scope.
- Conversation history.
- Technical evidence and reports.

Begin with recent context, explicit preferences and selected task reports, using extension stores and native report references. Curated VN dialogue examples support character fidelity without loading the entire work on every request. Add ordinary text indexing/SQLite full-text search when retrieval volume warrants it; this is a legitimate trigger for a KURISU-specific index, not a reason to duplicate native execution history. Vector search and model training remain later options.

Facts have timestamps and scope. A project version or machine observation can become stale. Provide editing/deletion for stored preferences and do not automatically promote character-generated claims into long-term factual memory.

## 17. Presentation, sprites and speech

Use one dialogue view with configurable audio and text-reveal behaviour.

| Mode | Text | Expressions | Audio |
|---|---|---|---|
| Silent | Immediate | Segment-associated | None |
| Visual Novel | Immediate or typewriter | Segment-associated | Brief cue or reveal-linked blips |
| Full Voice | Immediately readable; active segment highlighted | Follows active audio segment | TTS |

Silent is the initial packaged fallback. VN becomes the default for Agent Mode once implemented. Conversation may default to Full Voice only after a working voice is configured; otherwise it falls back visibly to Silent or VN. Defaults are configurable per operating mode, and the complete product supports all six mode/presentation combinations: Full Voice is not permanently restricted to Chat.

### 17.1 VN audio

Use Web Audio for a short original blip timbre with limited pitch/volume variation. With instant text, use a brief cue. With typewriter reveal, blips follow reveal and stop at its end. An optional extended effect may have a five-to-eight-second maximum, but never creates a mandatory waiting period.

Allow immediate reveal, skip, mute and independent volume. Factual results, errors and interactions always remain instantly readable.

### 17.2 Full Voice

Synthesise the current segment with limited look-ahead. Bound audio queues and discard obsolete synthesis results with a playback generation token. Stop playback promptly on user interruption, focus change or mode change. Factual completion never waits for speech.

TTS failure falls back to readable text; automatic audible fallback is a user preference. Switching presentation cancels incompatible queued audio without making a new character-model request.

### 17.3 Speech input

Use push-to-talk and stop capture on release, cancellation, session lock or device loss. In Agent Mode, show an editable transcription before submission. Transcription does not itself approve an operation.

Pause character audio during microphone capture to reduce self-transcription. Run a CPU-capable speech model initially, with an idle unload timeout. GPU use is optional and measured against gaming performance.

## 18. Desktop interaction and accessibility

### 18.1 Window behaviour

The completed app has collapsed command-bar and expanded views. The first panel prototype is only an implementation step. The compact character-first experience remains a required deliverable, not an optional skin around an otherwise full-size coding UI.

Use an existing extension panel initially. Then add a KURISU compact presentation mode/route with the smallest necessary Electron/window-shell patch. Prefer two states of one primary window; the native full technical view remains reachable in the expanded presentation. If upstream routing requires a secondary technical window, share the same coordinator and audio ownership, and record that limited deviation rather than running another application instance.

Navigation includes Dialogue, Activity/Tasks, History and Settings. OpenCode history/detail links open native views; Claude history/detail opens its KURISU view. Character-chat history remains separate but cross-links relevant reports.

| Action | Behaviour |
|---|---|
| `kurisu` | Launch or reveal the single instance |
| Global shortcut | Show/hide; configurable if registration conflicts |
| Close or Esc | Hide the window; do not interrupt execution |
| Tray click | Reveal the window |
| Explicit Quit | Apply the owned/shared shutdown policy |
| Completion while hidden | Optional notification; no automatic speech replay |

Use a native Electron global-shortcut registration (provisionally `Ctrl+Shift+Space`); the extension command registry's in-app keybinding is not a global Windows shortcut. Reuse existing tray/single-instance facilities where present and add narrowly scoped host support where absent. Use DPI-aware bounds and restore off-screen windows to a visible monitor. Do not steal focus on routine progress. Respect fullscreen use and provide privacy-conscious notification previews.

The launcher may supply an explicit project path. Merely running `kurisu` from another directory must not silently redirect an existing run. Forward launcher arguments through the single-instance channel and display any proposed selection.

### 18.2 Commands

| Command | Meaning |
|---|---|
| `/chat`, `/agent` | Select operating mode |
| `/backend` | Default backend for future runs |
| `/model` | Character model in Chat; execution model for future runs in Agent, with the target labelled |
| `/project` | Workspace for future runs |
| `/presentation` | Full Voice, VN or Silent |
| `/character` | Select pack and invalidate obsolete character output |
| `/tasks`, `/history`, `/settings`, `/help` | Open the relevant view |

Slash commands are application commands, not shell syntax. Register them through the existing GUI command facilities where possible. Resolve collisions with upstream commands explicitly: KURISU input owns the listed mode commands; native input keeps its own documented semantics. Pasted text and quoted content do not become shell commands. Execution actions remain natural-language requests to the selected backend.

### 18.3 Accessibility

Provide keyboard navigation, visible focus, text labels for icon controls, scalable text, readable contrast, reduced motion, instant reveal and independent audio controls. Screen-reader announcements should favour completed messages and interaction requests rather than every typewriter character or log chunk.

## 19. Policy ownership and permissions

### 19.1 Managed backend first

The initial integration uses the fork's isolated application profile and a KURISU-managed backend instance/configuration where supported. Reuse OpenCode's service manager rather than adding a competing one. Service discovery is not proof of exclusive ownership; if the existing helper attaches to a shared service, treat it as shared and do not promise private configuration.

Record three configuration views:

1. **Requested:** KURISU's selected configuration and policy.
2. **Observed effective:** backend-confirmed settings and loaded capabilities where inspectable.
3. **Uncontrolled or unknown:** configuration the application cannot inspect or freeze.

A run snapshot records intent and observations. It does not enforce immutability inside an external service or native UI. If effective configuration changes materially during a run, surface it, suspend new KURISU approvals and reconcile or interrupt according to the backend's capabilities. Run controls in KURISU create a new run for configuration changes; external/native changes are detected and qualified rather than silently undone.

### 19.2 Configuration loading is executable trust

Project/global hooks, plugins, MCP servers and startup commands can introduce code execution or tools outside the ordinary prompt flow. Inspect and control supported configuration sources during the integration spike. Do not assume that selecting a project is harmless or that every startup action passes through the interactive approval callback.

The app's own configuration, credentials and character assets should live outside task workspaces. This reduces accidental edits but is not an OS security boundary against arbitrary same-user code. Keep GUI extensions, backend plugins and data-only character packs distinct: installing a GUI/backend extension is code execution, whereas selecting a pack is presentation configuration.

### 19.3 Permission profiles

| Profile | Intended behaviour |
|---|---|
| Investigation | No intentional modifications; inspect known data and approve executable commands explicitly |
| Project development | Expected source changes and configured development commands within the selected task scope |
| System administration | Explicit approval for installations, services, system settings and unrelated resources |

The UI describes these as tool-policy profiles unless actual OS isolation is present. “Read-only” must not imply a hard filesystem guarantee when arbitrary commands are allowed.

Initial action defaults remain explicit:

| Action | Default |
|---|---|
| Read/search selected workspace content | Allow within the selected profile and supported exclusions |
| Modify approved project files | Configurable; preserve diffs and relevant backups |
| Execute a command not already covered by a reviewed policy | Ask; a familiar command name is not proof of safety |
| Install software, delete data or change system settings | Ask through the backend's enforceable operation/policy path |
| Access credential stores | Deny where tools/policy can enforce it; do not claim this constrains arbitrary same-user shell code |
| Explicitly export/upload local private data | Ask for that operation; separately disclose normal cloud-model context transmission |
| Administrative operation | Explicit approval through a narrowly scoped privileged capability |

Compile these intentions into each backend's actual policy semantics and test them. If a profile cannot enforce an intended distinction, show the limitation rather than silently advertising it. Approval before export is not a universal network-content detector, and file edits can destroy data without a separate delete command.

Use backend-native policy and mandatory checks at the correct interception point. Claude documents that auto-approved calls can bypass `canUseTool`; checks intended for every tool call need an appropriate earlier hook and tested configuration. [5]

Never run the whole desktop application elevated by default. Any future privileged operation should be a narrowly scoped, separately approved capability.

### 19.4 Isolation limits

Approving `npm test`, Python or a package manager can execute arbitrary code under the user's account. Workspace paths, command names and permission prompts are not a sandbox. Symlinks, junctions, inherited credentials and network access must be considered when describing actual access.

The initial KURISU release uses disposable workspaces and backups for testing. Stronger isolation is a separate capability decision, evaluated for specific workflows. Git worktrees protect neither system state nor external side effects.

## 20. Privacy and untrusted content

Display the distinct disclosure destinations:

```text
Task context and tool content  → execution provider
Conversation / reduced report → character provider
Synthesised dialogue          → hosted TTS, if selected
Redacted activity             → local journal and explicit diagnostic exports
```

Workspace exclusions must be enforced through supported backend/tool mechanisms where possible. Exclusions expressed only in prompts are advisory and must be labelled accordingly. Redaction before narration does not undo earlier disclosure to an execution provider.

KURISU-owned operational records and diagnostic exports are redacted by default. Keep authentication headers, API keys and inherited environment dumps out of its logs. Native OpenCode/Claude history remains governed by each backend's actual storage behaviour; inspect and document it rather than claiming KURISU redacts a database it does not own. Display native retention/disclosure limitations, apply supported exclusions and redaction controls, and never create a hidden unredacted mirror. Redaction can reduce evidence completeness; record that where relevant.

Detailed diagnostics are opt-in and bounded. Exports are explicit and show what will be included. Secrets remain excluded rather than treating diagnostic mode as permission to record credentials.

Use the native provider/authentication system for reused execution providers and broker character generation without extracting keys into the renderer. Audit its actual credential-at-rest protection instead of assuming it is OS-backed. New direct character/TTS credentials use a tested Windows-backed credential mechanism exposed through a narrow main-side interface; use an existing implementation where suitable. Do not weaken existing backend authentication or duplicate keys unnecessarily. Avoid passing character/TTS keys into execution subprocess environments. Same-user arbitrary code remains outside the protection promised by at-rest credential storage.

Reuse the upstream safe Markdown/text renderer and inspect its actual behaviour. KURISU output must not introduce executable HTML or automatic remote-image retrieval. Generated links cannot invoke privileged Electron IPC. Keep context isolation and the narrow preload/extension bridge; do not enable renderer Node integration to simplify character code. A browser pane or remote page must not gain access to privileged KURISU methods.

## 21. Windows capability development

Each advertised capability needs a defined target, required access, structured result and verification method.

| Capability | Inputs and mechanisms | Verification |
|---|---|---|
| Repository repair | Files, shell, package manager, build/test tooling | Relevant build/tests and attributable changes |
| Minecraft diagnostics | Logs, JVM settings, process data and selected performance measurements | Comparable observations under recorded conditions |
| Application preference change | Supported API, configuration interface or UI Automation | Read back the actual resulting setting |

Prefer official APIs/configuration interfaces, then structured Windows facilities, then accessibility/UI Automation, with screen coordinates as the last resort. Browser automation is a separate capability with its own session/authentication assumptions.

Custom tools return attempted action, observed completion, verification evidence and uncertainty. Do not let a single `success: true` represent all four concepts. Existing OpenCode tools/MCP integrations are reused; a native Claude run does not automatically inherit them. Expose shared custom Windows capabilities through a suitable MCP service or separately tested backend adapters, retaining each runtime's permissions and interaction identity.

Existing browser/WSL GUI extensions are reuse candidates, not proof that every required automation tool is available to both agents. Verify browser session ownership, sign-ins and tool access. Prefer Playwright or the supported browser interface for web applications, and UI Automation (for example via pywinauto) for appropriate desktop workflows.

For performance investigations, record workload, duration and relevant environment conditions. Do not infer improvement from a configuration change alone.

Native Windows is the initial environment. The retained WSL profile reuses the existing WSL connection facilities where suitable and records the distribution, shell, filesystem namespace and backend location explicitly. Do not automatically translate arbitrary Windows paths into Linux paths. Capability availability is environment-specific; a WSL shell is not automatically authorised or able to control a native Windows UI.

Shared-service attachment remains available in the complete product. It records ownership and observed policy, scopes KURISU operations to its associated sessions and does not stop unrelated work. Cross-backend or Windows/WSL handoff requires a new run and an explicit target workspace accessible in that environment; it never assumes native sessions or paths are portable.

## 22. IPC and process lifecycle

### 22.1 Existing extension IPC

Use the existing GUI-extension typed `Ipc` contract between Electron main and renderer. Define KURISU methods/state/events with schemas and request identities; reuse host lifecycle/generation handling. Do not introduce a parallel application-owned HTTP listener or a standalone Rust–Node bridge. Inspect bounds and add KURISU-level payload limits where the host does not provide them.

Renderer methods cover narrow operations such as submit input, reply to an interaction, select presentation and interrupt a run. They do not expose arbitrary Electron execution or filesystem access. Validate paths and arguments on the receiving side, not only in SolidJS controls.

The main extension publishes KURISU state revisions. After a UI reload or revision gap, the frontend uses the host's state/snapshot mechanism to restore current data. Historical activity is paged, not replayed into an unbounded SolidJS array. Main-side async work uses lifecycle-scoped cancellation; heavy parsing, inference and large artifact processing move to workers rather than blocking Electron main.

The Claude and optional speech workers use a private bounded channel following existing process/worker patterns. If stdio is needed, handle framing, partial reads, size limits and separate diagnostics. Worker protocols are small and capability-specific; they are not a replacement global execution service.

### 22.2 Ownership and shutdown

The existing Electron host starts the KURISU main extension. Reuse native service ownership/discovery and record owned versus shared instances. The KURISU main extension owns Claude/speech workers it launches. Use application-specific backend registration/configuration where supported; do not terminate a discovered shared service merely because KURISU connected to it.

On explicit Quit:

1. Stop accepting new KURISU execution and approvals.
2. Cancel character generation and audio.
3. Request interruption of active owned work and persist observations.
4. Shut down owned services gracefully within a bounded timeout.
5. If termination is incomplete, offer continued waiting, explicit force termination or cancellation of Quit.
6. Disconnect shared services without stopping unrelated sessions.

Force termination may leave partially completed writes or external effects; record incomplete shutdown where possible. The initial KURISU release does not promise transparent handoff of owned execution after Quit.

Investigate Windows Job Objects for owned process trees and test descendant behaviour, including detached processes. They complement graceful interruption; they do not establish rollback or control remote work.

### 22.3 Sleep, lock and service faults

Session lock stops microphone capture and audio. Sleep/resume triggers connection-health checks and reconciliation. Timers expiring during suspension do not prove backend failure.

A main-extension or worker restart never means resubmission. One coordinator generation owns its critical stores, scheduler and worker reply routing. Repeated faults surface an unavailable state instead of an unlimited restart loop. Closing/unmounting a character panel stops its playback but not the main-side execution owner.

When the extension is disabled or fails, withdraw its commands and invalidate its pending generations. Preserve access to native OpenCode factual controls. Active Claude work must follow an explicit tested interrupt/worker-lifecycle policy; do not abandon a permission callback with an implicit allow. Re-enabling reconciles persisted state before exposing execution controls.

## 23. Packaging and resource management

Reuse the Electron desktop build and packaging infrastructure. The inspected desktop README requires a matching prebuilt CLI distribution for production packaging; development-channel preparation can download a dev CLI. Configure the fork's build explicitly so the packaged backend is the intended pinned version, not an accidental upstream download. [6]

Give KURISU a distinct app ID, product/executable identity, profile/data directory, installer identity, launcher and protocol handler where applicable. Isolate service registration and configuration as supported. Do not register the fork over the installed OpenCode application or migrate its user data without an explicit import decision.

Disable the upstream updater for the first private build or point it to a deliberate KURISU channel before enabling it. Inspect diagnostics/telemetry destinations and build-time credentials; never ship the fork assuming upstream release credentials or endpoints belong to this project. Retain required licence notices and dependency notices. [9]

The packaged vertical slice must run without a development terminal or globally installed development runtime, except for explicitly documented external prerequisites. Bundle or document the Claude SDK/runtime and optional speech-worker dependencies when those features ship. Verify Unicode/spaced paths, offline startup, missing credentials and backend version mismatch.

Keep optional speech and Claude workers out of baseline startup. Preserve lazy OpenCode service startup where the chosen generation route permits it; tool-free character generation brokered by that service still requires the service to run. Do not promise that Chat keeps OpenCode entirely unloaded when using that route.

Measure idle CPU, RAM, invocation latency and worker unload behaviour against the unmodified packaged source baseline. Use the existing startup benchmark where appropriate. No character inference service should occupy VRAM by default on the target RTX 4050 6 GB, 32 GB RAM laptop. Electron's resource cost is measured, not dismissed or assumed negligible.

Updates must not replace a backend underneath active work. Database migrations require a recoverable backup path. Signing and installer reputation are distribution concerns to address before public release; no automatic updater is required for the first personal build.

## 24. Repository organisation and fork maintenance

```text
opencode/                               # pinned upstream fork
    packages/
        desktop/                        # existing Electron shell/build
        app/                            # existing SolidJS app
        gui-extensions/
            src/
                kurisu/                 # new built-in extension
                    index.ts            # definition and declared stores
                    contract.ts         # typed main/window contract
                    main.ts             # single coordinator owner
                    renderer.tsx        # small renderer registration
                    view.tsx            # lazy character/task view
                    character/          # prompts, transport, scheduling
                    execution/          # thin OpenCode bridge, Claude adapter
                    audio/              # playback and speech integration
                    i18n/
                    *.test.ts
                main.ts                 # small registration addition
                renderer.ts             # small registration addition
        ...                             # native engine/client packages reused
    characters/kurisu/                  # bundled data-only pack
    docs/kurisu/
        architecture.md
        upstream-patches.md
        compatibility.md
        acceptance.md
```

This is a proposed arrangement, not an assertion that the new paths already exist. Follow the pinned repository's AGENTS.md and GUI-extension conventions. Use its installed libraries, SolidJS lifecycle primitives, IPC schemas and test suites. Split modules only when they contain real code. A Claude worker or optional server plugin may be placed in a dedicated package if its build/runtime boundary requires it.

### 24.1 Patch policy

- Keep most KURISU changes inside its extension and character assets.
- Register entries through existing composition lists.
- Record every host/core change with its purpose, affected feature, upstream dependency and regression test.
- Expected shell changes concern compact presentation, global invocation and product identity. Engine-loop, native session-schema and permission-evaluation changes require a separately justified gap.
- Do not replace native messages with narration or add persona instructions to execution merely to simplify the display.
- Reuse small upstream UI components through declared contracts; avoid scattering direct imports of private application internals through the extension.

### 24.2 Upstream updates

Pin a known-good commit rather than following moving `dev` automatically. Merge/rebase deliberately, inspect GUI/API changes and run the affected extension, interaction, recovery and packaged tests. Maintain a short compatibility record for desktop/service/Claude versions.

Preserve required MIT notices and check bundled dependency/asset licences. MIT permission for the source does not automatically grant rights to third-party character assets, upstream branding or hosted services.

If the compact UI or native Claude support requires pervasive engine/session changes, revisit that integration boundary rather than deleting the feature. A small independent Claude pane/worker is preferable to emulating OpenCode's entire server protocol. Any major architectural change must preserve the feature matrix in Section 31.

## 25. Development sequence and exit criteria

### Stage 1 — Source baseline and feasibility

Pin the upstream commit and build/run the unmodified desktop on Windows in an isolated profile. Establish a packaged resource baseline and inspect extension stores, service ownership, provider generation, permissions and session synchronisation. A tiny terminal/API spike can precede the desktop build where useful.

Test the actual character model/API, including tool-free generation, structured dialogue, latency and cancellation. Explore the three prompts with recorded progress and final reports. Run an early small native Claude SDK spike for authentication, Windows prerequisites and question/approval callbacks so that its committed support is not an architectural surprise at Stage 5. Probe one representative Windows capability.

**Exit:** A reproducible source build, pinned dependencies and documented extension/backend boundaries. Character feasibility and Claude runtime access are established or have explicit blockers.

### Stage 2 — KURISU extension and packaged vertical slice

Add one GUI extension, sprite, Chat/Agent input, namespaced persistence and one main-side coordinator. Use the native OpenCode session/interaction/detail paths. Establish submission references, factual status, a simple report and one asynchronous live/final narration path. Use Silent presentation initially.

Package with a distinct KURISU identity and known CLI version. Keep the native technical view fully usable. Include basic no-blind-resubmit and uncertain-state handling before any real execution; Stage 4 hardens it rather than introducing safety after the fact.

**Exit:** A packaged app can perform and narrate a disposable task without a development terminal. One slow/failed character request does not delay permissions or factual output, and duplicate windows do not duplicate narration.

### Stage 3 — Compact desktop and Visual Novel experience

Implement collapsed/expanded presentation, tray, global shortcut, `kurisu` invocation, focus behaviour, settings commands and notifications. Add expression switching, VN blips, typewriter/instant reveal, skip/mute and configurable presentation defaults. Keep the native detailed view reachable.

**Exit:** The intended small desktop companion is usable, not just a character tab in a full-size coding app. Approvals/questions remain reachable while collapsed or hidden. Document every shell patch and compare packaged resources with Stage 1.

### Stage 4 — Evidence, recovery and policy hardening

Finish source-linked reports, acceptance-criterion assessment, uncertain submission/reply reconciliation, bounded queues, storage-failure distinctions, narration revisions, policy observations and owned/shared lifecycle rules. Exercise renderer reload, main restart, backend disconnect, sleep/resume and crash recovery.

**Exit:** No blind reruns, stale approvals, duplicate narration or false termination/success claims in the tested scenarios. Missing source records and capture gaps are visible; optional presentation storage does not become an execution dependency.

### Stage 5 — Native Claude Agent and backend handoff

Implement the lazy Claude SDK worker, its actual session/tool/interaction semantics, capability declarations, history and KURISU activity view. Add backend selection and continuation through the common semantic submission path. Keep OpenCode execution native rather than rewriting either runtime to look like the other.

Implement a new-run factual handoff in both directions, with the selected real workspace, prior changes, verification limits and original user intent. Validate that Claude model selection inside OpenCode is clearly different from selecting the Claude Agent backend.

**Exit:** Both native runtimes support the intended core workflows, live/final character narration, approvals, questions, interruption, factual reporting and history. Runtime-specific recovery limitations are visible. The full-product backend requirement is not complete before this stage passes.

### Stage 6 — Windows capabilities and execution environments

Complete repository repair, Minecraft diagnostics and application-preference workflows with meaningful verification. Add the required APIs/UI Automation/browser/MCP tools, testing their exposure independently for both runtimes.

Add explicit WSL profiles and shared-service attachment using existing facilities where suitable. Test ownership, path namespaces, backend capability differences and environment-aware handoff.

**Exit:** Each advertised capability and environment has a reproducible demonstration and defined evidence. Shared-service shutdown cannot terminate unrelated sessions, and WSL targets are never inferred through blind path translation.

### Stage 7 — Voice, memory and replaceable characters

Add push-to-talk with editable Agent-mode transcription, faster-whisper worker lifecycle, Full Voice through the selected local/hosted TTS integration, audio interruption and fallback. Verify all operating/presentation combinations and per-mode defaults.

Complete explicit user preferences, conversation continuity, sourced task recall, ordinary text retrieval and character-pack selection. Demonstrate replacing the character and character provider without changing execution. Add only the storage/indexing required by actual retrieval needs.

**Exit:** Voice input/output, VN, Silent, memory and character/provider switching all work with their documented failure modes and resource limits. These features are implemented, although users may disable them.

### Stage 8 — Daily-use release and fork upkeep

Complete installer/launcher behaviour, multi-monitor/accessibility checks, privacy/deletion controls, optional-worker unloading and resource regression measurements. Record the upstream patch set and compatibility matrix. Configure a KURISU-owned update channel only if updates are enabled.

**Exit:** Every committed row in Section 31 has acceptance evidence. The application can be used alongside ordinary OpenCode without data, protocol or updater collisions, and the fork can absorb a tested upstream update without losing KURISU features.

## 26. Acceptance and fault-injection tests

Use deterministic mocks for KURISU ordering, recorded vendor fixtures for translation, controlled real integration tests for semantics and packaged tests for lifecycle. Reuse upstream unit/component/keeper suites for native behaviours rather than duplicating their implementations in mocks. Test main-extension behaviour through its IPC contract where practical. Mocks alone do not establish SDK behaviour.

| Scenario | Required result |
|---|---|
| Immediate permission before submission acknowledgement | Event maps to the persisted turn and appears once |
| Continuation in an existing run | Same submission contract, fixed configuration and event correlation |
| Two simultaneous interactions | Each reply resolves only its intended native request |
| Crash after dispatch but before acknowledgement | Submission remains uncertain; no automatic resend |
| Crash after approval decision but before reply acknowledgement | Reconcile the original request; no approval of a replacement request |
| Disconnect after a file change | Recover available state without repeating the task |
| Backend event stream cannot replay | Missing history is marked, not invented |
| Huge output stream | Bulk buffers remain bounded; interactions remain responsive |
| Critical-state disk-full or control-queue overflow | New KURISU work/grants stop; uncertainty and incomplete capture are visible |
| Optional narration-store failure | Character persistence degrades; native execution and factual controls remain available |
| Turn end races with live narration | Revision invalidation precedes completion publication |
| Turn ends before report construction finishes | Execution end is visible; report can recover after restart |
| Tool result arrives after interruption | Evidence retained; report updated without assuming a restarted turn |
| Background process survives | Residual work shown or explicitly unknown |
| Global workspace/model setting changes | Existing run retains its requested configuration |
| Effective backend policy changes externally | Change/uncertainty surfaced; no silent continuation of approval assumptions |
| Character says success despite unresolved criteria | Factual report unchanged; narration evaluation records the distortion |
| Expected failing test reproduces a bug | Goal assessed against reproduction criteria, not exit code alone |
| User changes focus or hides the window | No unrelated audio takeover or stale speech replay |
| UI reload misses event revisions | Snapshot restores current state without duplicating execution |
| Speech worker fails or mic disconnects | Typed input and factual UI remain usable |
| Switch presentation while speech is queued | Same dialogue is reused; incompatible audio is cancelled without another character request |
| Full Voice or VN in either operating mode | Text remains accessible, expressions track the active segment and audio can be skipped |
| Push-to-talk in Agent Mode | Editable transcript precedes explicit submission; transcription never answers an approval |
| Packaged Quit | Owned and shared instances follow their documented ownership policy |
| Two windows/cached panels view one task | One narration owner and one audio owner; no duplicate requests |
| GUI extension unload/reload | Old callbacks are invalidated; native facts stay accessible; Claude worker policy is explicit |
| Native technical UI changes a tracked session | Divergence is detected/qualified; KURISU does not silently overwrite native state |
| Compact view has a pending interaction | Exact request is accessible immediately; collapsing cannot conceal a required response |
| Character Chat is asked to run a command | Tool-free path produces dialogue only; no agent task is submitted |
| Claude Agent selected | Actual Claude SDK runtime is used, not an Anthropic model in OpenCode |
| Cross-backend handoff | New run with factual context and real target workspace; no native-session forgery |
| WSL/shared profile selected | Environment and ownership are explicit; unsupported capabilities are qualified |
| Character/provider switched mid-generation | Old output/audio cannot appear under the new identity |
| History source deleted | Report identifies unavailable evidence; no fabricated replacement |
| Fork installed beside OpenCode | App/profile/service/protocol/update identities do not collide |
| Upstream commit updated | Affected GUI contracts, native integrations and packaged behaviour pass the compatibility suite |

Maintain a small character evaluation set for negation, uncertainty, partial completion, planned/completed actions, denied permissions and unresolved background work. Assess character fidelity separately from factual fidelity.

## 27. Performance, cost and observability

Record lightweight local measurements with secrets excluded:

- Cold/warm window invocation and backend startup latency.
- Idle/active CPU and memory of the complete Electron/service/worker process tree, relative to the unmodified baseline.
- Native factual display latency and KURISU observation-to-persistence/display latency, measured separately.
- Queue high-water marks, dropped bulk bytes and history-gap counts.
- Narration selection-to-display latency, superseded requests and schema failures.
- Character tokens/cost and backend usage where available, with estimates labelled.
- Interruption acknowledgement and confirmed-termination latency.
- Recovery attempts, ambiguous submissions and failed reconciliations.
- Manual narration distortion evaluations and user feedback on distracting audio.

Choose numeric responsiveness targets from the first packaged baseline, then use them as regression budgets. Buffer limits in this specification are initial engineering defaults, not measured performance claims.

## 28. Integration gates and unresolved external facts

These are checks to perform, not reasons to postpone the whole project:

| Gate | Required evidence |
|---|---|
| Luna API | Exact accessible model ID, structured output, cancellation/timeout behaviour, latency and billing |
| GUI extension boundary | Required panels/stores/IPC work; compact shell changes are identified and localised |
| Native store durability | Verified write/atomicity behaviour for critical intent; a justified storage fallback if insufficient |
| OpenCode managed instance | Version compatibility, actual service ownership, configuration isolation, readiness, inspection and interruption behaviour |
| Tool-free character generation | Exact GUI-to-client/plugin/provider route, context isolation and model capability support |
| Claude integration | Supported authentication, native Windows prerequisites, hooks, callback recovery and residual process behaviour |
| Packaged runtime | Correct CLI/worker/runtime dependencies, distinct fork identity and isolated profile outside development |
| Policy sources | Which global/project hooks, plugins and MCP configurations load, and how they are controlled |
| Native data/credentials | Actual persistence, redaction and credential protection; no unsupported inherited privacy guarantees |
| Speech | CPU latency, memory use, unload behaviour and selected model/voice licences |
| Public distribution | SDK terms, branding, character assets and installer/signing requirements |

The default distributed Claude integration uses supported API authentication, not an assumed entitlement through a consumer subscription. Current SDK guidance also uses “Claude Agent” for third-party interfaces. Recheck these terms before distribution. [4]

## 29. Reference documentation

The following documentation and pinned source informed the integration choices. The source baseline was inspected at `63c1a27af5a391d9caa55b82694f496911e1859b`; its root/desktop package version was `2.0.32`. These references establish documented interfaces and source structure, not successful runtime tests of KURISU. Recheck the selected build versions during implementation. GUI-extension source contracts should not be mistaken for a guaranteed stable external plugin API.

1. [OpenCode V2 JavaScript client](https://opencode.ai/v2/docs/build/client) — client package, service helpers, live event behaviour and consumption.
2. [OpenCode V2 plugins](https://opencode.ai/v2/docs/build/plugins) and [plugin RPC](https://opencode.ai/v2/docs/build/plugins/rpc) — events, storage, hooks, tool-free generation and an optional thin service bridge.
3. [OpenCode V2 API](https://opencode.ai/v2/docs/api) — sessions, permissions, forms, interruption and inspection surfaces.
4. [Claude Agent SDK overview](https://platform.claude.com/docs/en/agent-sdk/overview) — execution architecture, capabilities, authentication and branding guidance.
5. [Claude Agent SDK permissions](https://platform.claude.com/docs/en/agent-sdk/permissions) — permission evaluation order and callback/hook distinctions.
6. [Pinned desktop README](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/desktop/README.md) — Electron packaging, CLI requirements, channels and startup benchmark.
7. [Pinned GUI-extension guide](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/gui-extensions/README.md) — main/window entries, stores, IPC, lifetimes and tests.
8. [Pinned GUI registries](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/gui-extensions/src/sdk/registries.ts) — available panels, commands and UI slots; [renderer composition](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/gui-extensions/src/renderer.ts).
9. [Pinned MIT licence](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/LICENSE) — modification and redistribution conditions.
10. [Pinned desktop package](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/desktop/package.json) and [shared application package](https://github.com/anomalyco/opencode/blob/63c1a27af5a391d9caa55b82694f496911e1859b/packages/app/package.json) — Electron, SolidJS and workspace dependencies.

## 30. Implementation decision

Proceed with a shallow OpenCode desktop fork, one KURISU GUI extension, the existing native execution/persistence machinery and one character provider. The first prototype uses OpenCode execution; the complete product adds native Claude Agent, full compact behaviour, all presentation modes, speech, memory, environments and verified Windows capabilities.

Reuse infrastructure according to its actual guarantees. Add KURISU state only where it represents new information, and add a separate database or service only when an existing contract cannot meet a demonstrated requirement. Maintain native runtime boundaries rather than rebuilding a coding agent or emulating one backend inside another.

The first end-to-end demonstration should submit a small repair task, handle an approval, show one character progress update, disconnect after an observable change, reconnect without rerunning and display a sourced result independently of narration.

That demonstration proves the central product claim: the character can accompany real work while the application continues to distinguish what was requested, what was observed, what remains uncertain and what has actually been verified.

## 31. Feature-preservation and delivery matrix

This matrix is the completion checklist for the architecture change. “Later stage” means staged implementation of a retained requirement, not removal. Implementation technologies from standalone V4 are replaced where appropriate; user-visible capabilities and reliability requirements remain.

| Previously intended capability | Fork implementation | Delivery / acceptance |
|---|---|---|
| Windows 11 desktop assistant | Existing Electron/SolidJS desktop with KURISU identity | Stages 1–2, 8; packaged Windows build |
| Compact floating terminal-style UI | Extension panel followed by compact shell mode, collapsed/expanded states | Stage 3; usable without keeping the full coding layout open |
| Global shortcut, tray, `kurisu`, hide without stopping tasks | Existing host facilities plus narrow Electron integration | Stage 3; focus/lifecycle tests |
| Dialogue, Activity/Tasks, History and Settings | Character/task views linked to native OpenCode detail and separate Claude detail | Stages 2–5; all views reachable from compact presentation |
| Explicit Conversation and Agent modes | Tool-free chat versus backend submission | Stage 2; Chat cannot execute |
| OpenCode execution | Existing native service and UI | Stage 2; real tool/approval/history workflow |
| Native Claude Agent execution | Actual Claude SDK worker, native sessions and interactions | Stage 5; not substituted with Claude models in OpenCode |
| Independent backend/execution-model/character-model selection | KURISU settings over native configuration and character transport | Stages 2, 5, 7; active runs retain their requested configuration |
| Luna initially; provider-switchable character | Verified Luna API if available, reused provider generation or direct transport; Venice/Featherless/local-compatible options | Stages 1–2, 7; demonstrate switching provider without changing execution |
| Character Chat / Live / Final configurations | Shared persona and separate request schemas/prompts | Stages 1–2; evaluate fidelity and factual limits separately |
| Live commentary, discoveries, placeholders and thinking sprite | Nonblocking scheduler over source-linked observations | Stages 2–4; meaningful progress without tool-by-tool chatter |
| Explicit completion and goal assessment | Native terminal signals plus evidence/criteria-based KURISU reports | Stages 2, 4–5; no prose-only completion detection |
| Immediate factual results and expandable commands/logs/diffs | Native OpenCode activity, Claude activity and common result cards | Stages 2, 4–5; available when narrator fails |
| PNG expressions and replaceable character packs | Validated data-only packs and SolidJS view | Stages 2–3, 7; swap character without changing backend |
| Full Voice / VN / Silent, selectable in either operating mode | One dialogue renderer with audio/reveal options | VN/Silent Stage 3; Full Voice Stage 7; all six combinations supported |
| Undertale-inspired procedural blips | Web Audio cues/typewriter-linked blips, optional 5–8 second maximum, skip/mute | Stage 3; audio never blocks factual information |
| Full TTS with expression synchronisation, interruption and fallback | Kokoro or selected local/hosted TTS worker/provider | Stage 7; current-segment sprite and real playback completion |
| Push-to-talk microphone input | faster-whisper or selected CPU-capable STT, editable Agent transcription | Stage 7; no always-on capture or automatic approval |
| Conversation continuity and technical handoff | Sourced context selection, original user statements and report references | Stages 2, 5, 7; no roleplay-to-authorisation conversion |
| Persistent preferences, chat, technical history and curated VN examples | Namespaced KURISU stores plus native history, ordinary text retrieval/index as needed | Stages 2, 4, 7; restart, recall, edit and delete work |
| Cross-backend handoff | New run, factual summary and actual workspace state | Stage 5; both directions tested |
| Native Windows and WSL profiles | Native tools and existing WSL integration with explicit environment identity | Stages 1, 6; correct path namespace and capability disclosure |
| Managed or shared OpenCode service | Existing discovery/ownership mechanisms with explicit attachment policy | Stages 2, 4, 6; no shutdown of unrelated sessions |
| PC control through tools, APIs and MCP | Repository repair, Minecraft diagnostics, preference changes; browser/UI automation as required | Stage 6; capability-specific verification for the selected runtime |
| Permission profiles, approvals and user questions | Native OpenCode interactions; Claude callbacks/hooks; exact request binding | Stages 2, 4–5; no stale or cross-session approval |
| Persistent execution identity, crash recovery and uncertainty | Native records plus minimal durable KURISU intent/checkpoints | Stages 2, 4–5; no blind resubmission |
| Cancellation, late results and residual-process reporting | Backend-specific interruption and separate audio/response/task controls | Stages 3–5; no false rollback/termination claim |
| One active managed run with independent chat | Main-owned coordinator and explicit foreground/audio owner | Stages 2–5; no duplicate execution/narration across windows |
| Redaction, provider disclosure and credential protection | KURISU-owned redaction plus audited native behaviour, narrow IPC and protected new secrets | Stages 2, 4, 8; limitations visible rather than assumed away |
| Lazy services and low-impact background operation | Existing service lifecycle plus lazy Claude/STT/TTS workers | Stages 2, 5, 7–8; measured full-process idle/gaming impact |
| Accessibility, multi-monitor, lock/sleep handling and notifications | Upstream facilities plus KURISU-specific UI/audio behaviour | Stages 3–4, 8; keyboard/screen-reader/DPI/lifecycle checks |
| Packaging, diagnostics, costs and acceptance tests | Existing build/benchmark/test infrastructure plus KURISU fault and feature tests | All stages, release gate at Stage 8 |
| Future ideas retained from earlier plans | Automatic routing/delegation, multi-agent concurrency, proactive scheduling, always-on voice, vector memory/fine-tuning, voice cloning/Japanese pipeline, animated mouths, optional `/shell` | Explicitly deferred; not quietly promoted into initial dependencies or discarded |

The complete feature set is delivered when the committed rows pass their acceptance checks. A successful OpenCode-only character panel proves the reuse strategy, but does not by itself complete KURISU.
