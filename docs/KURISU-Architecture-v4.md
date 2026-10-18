# Project KURISU

## Comprehensive Architecture Specification · Version 4.0

**Date:** 18 October 2026  
**Target:** Windows 11, initially a personal desktop application  
**Status:** Implementation baseline; backend behaviour and packaging remain subject to integration tests

KURISU is a character-driven desktop assistant with two explicit operating modes: conversation and execution. OpenCode or Claude Agent performs technical work. A separate character model supplies dialogue and expressions. The desktop application coordinates both without making execution, approvals or factual results depend on character generation.

The product should feel like a compact, terminal-inspired companion: summon it, talk to the character, give it a task, inspect what happened and dismiss the window while work continues.

This specification supersedes V2 and V3. It resolves the remaining decisions about task identity, submission, event buffering, policy ownership, evidence, recovery and narration ordering. It specifies intended behaviour; it does not claim that the integrations have already passed these requirements.

---

## 1. Product scope and priorities

### 1.1 Intended product

| Area | Decision |
|---|---|
| Operating system | Windows 11; native execution first |
| Desktop interface | Compact Tauri window, tray icon, global shortcut and `kurisu` launcher |
| Operating modes | Conversation and Agent, explicitly selected |
| Execution backends | OpenCode first; Claude Agent second |
| Character model | Luna provisionally, contingent on accessible API integration |
| Character configurations | Chat, Live Narrator and Final Narrator |
| Presentation | Full Voice, Visual Novel and Silent |
| Visual presentation | Character-pack PNG expressions and readable dialogue |
| Voice input | Optional push-to-talk transcription |
| Execution visibility | Persistent task state, pending interactions, activity and evidence-backed reports |
| Initial concurrency | One active execution run, with independent foreground conversation |
| Storage | Local SQLite from the first execution implementation |
| Windows control | Explicitly implemented and tested capabilities |

### 1.2 First usable deliverable

The first packaged deliverable includes:

- One floating desktop window and one character pack.
- Typed Conversation and Agent modes.
- One real execution backend.
- Persistent task/run/turn identities and activity.
- Working permission and question handling.
- Factual status and results independent of the character model.
- A small amount of live character narration, exercised early with recorded events.
- Recovery that identifies uncertainty and never blindly resubmits execution.

Full Voice, microphone input, the second backend and broad Windows automation follow after this slice works. Character quality is evaluated alongside integration work rather than postponed until reliability work is complete.

### 1.3 Explicitly deferred

Multiple concurrent execution runs, automatic backend delegation, automatic Chat-to-Agent switching, always-on listening, scheduled autonomous actions, voice cloning, animated mouths, vector memory and a plugin marketplace are outside the initial implementation.

Windows/WSL interoperability, shared-backend attachment and backend handoff are later extensions. The initial application uses one managed native-Windows backend configuration.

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

## 3. System architecture

```text
React desktop UI
    │ narrow Tauri commands and application events
    ▼
Rust desktop host
    │ private framed stdio IPC
    ▼
Node.js controller ───────────────────► Character provider: Chat
    │
    ├── SQLite: records, journal, evidence, reports, conversations
    ├── Policy and interaction handling
    └── Backend adapter
            │
            ▼
       OpenCode service / Claude Agent execution process
            │
            ▼
       Fast event ingestion
            │
            ▼
       Journal transaction + current-state update
            │
            ├──► Factual UI and pending interactions
            ├──► Evidence-backed report
            └──► Bounded narration scheduler
                         │
                         ▼
                   Character provider: Live / Final
                         │
                         ▼
                   Validated dialogue
                         │
                         ▼
                   Text, sprites and optional audio
```

### 3.1 Component ownership

| Component | Owns |
|---|---|
| React | View state, dialogue display, accessibility, audio playback and user input |
| Rust host | Windows integration, single-instance behaviour, controller startup, private IPC and native credential access |
| Node controller | Application state, database writes, routing, backend connections, policies, interactions, evidence and narration scheduling |
| Backend adapter | Translation of one vendor's submission, events, inspection and interruption semantics |
| Execution backend | Planning and tool execution within its actual capabilities and permissions |
| Character provider | Dialogue and expression metadata only |

The controller is the single application-state authority. The frontend renders snapshots and updates; it does not maintain an independent execution state machine. Rust does not duplicate controller decisions about whether a task succeeded.

### 3.2 Selected stack

| Area | Technology |
|---|---|
| Desktop | Tauri 2, React, TypeScript |
| Native host | Rust |
| Controller | Node.js and TypeScript |
| Persistence | SQLite in WAL mode, single application writer |
| OpenCode | V2 `@opencode/client`, connecting to an out-of-process service |
| Claude | `@anthropic-ai/claude-agent-sdk` |
| Character | OpenAI integration initially, exact Luna availability unconfirmed |
| VN audio | Web Audio API |
| Optional STT | CPU-capable faster-whisper worker |
| Optional TTS | Kokoro or a selected hosted/local provider |

Do not embed OpenCode and connect to an external service simultaneously in the first implementation. The out-of-process approach preserves a useful failure boundary. Exact package and backend versions are pinned after the feasibility spike.

## 4. Conversation and Agent modes

### 4.1 Conversation Mode

Input goes to the character provider with the persona and selected conversation context. No execution tools are exposed. Discussion of an action does not submit it to an agent.

The character may discuss task reports, but its answers remain generated explanations. Historical reports are supplied with their age and verification limits; they are not presented as current observations of the machine.

### 4.2 Agent Mode

Input creates or continues an execution turn. The selected backend receives the actual instruction, bounded relevant context and the run's fixed execution configuration.

The application displays the backend, model, workspace and environment beside the input. A compact window must not hide which project will be affected.

### 4.3 Context handoff

A handoff preserves these categories:

- Current user instruction.
- Relevant original user statements, with message references.
- Prior observations, with evidence references and timestamps.
- Assistant hypotheses, explicitly labelled.
- Selected execution target and constraints.

For “Alright, investigate it”, use the selected conversation/task and a bounded recent context window. Ask for clarification if the target cannot be established reliably. An optional summary supplements relevant originals; it does not replace their provenance.

User-reported facts mean “the user reported this”, not “the controller verified this”. Fictional character biography, generated suggestions and retrieved text cannot become user instructions or approvals through summarisation.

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

- The controller allocates application task/run/turn IDs before dispatch.
- A run binds to one backend instance and session; native IDs are recorded separately.
- A backend session is dedicated to one run in the initial implementation. It is not reused across unrelated tasks.
- Follow-up input in the same run uses the same submission path and configuration.
- A new backend, model, workspace, environment or permission profile creates a new run. The new run may remain linked to the same task.
- A backend switch transfers a bounded factual handoff and access to the actual workspace. It does not transplant native session state.
- Global settings apply to future runs. Continuing an existing run explicitly preserves its configuration.

### 5.2 Concurrency

V1 permits one active execution run across KURISU. Turns are serial within that run, although the backend may execute tools or subagents concurrently.

Pending questions and permission replies do not create a competing run. New ordinary execution input during an active turn is rejected with a clear “wait or interrupt” choice in V1; steering and queued prompts are deferred until their semantics are tested.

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

Run state is derived from its active/latest turn and outstanding work. Do not introduce a second competing execution state machine for the run.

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

### 7.1 Contract operations

The following are application operations, not claims about identical vendor APIs:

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

### 7.2 Capability declaration

Record support for event streaming, session continuation, active-run inspection, permissions, questions, interruption, working-directory selection, usage reporting and background-work inspection.

Use `supported`, `limited` or `unsupported` where a boolean would hide a material limitation. Each limited feature has a short explanation. Unknown behaviour stays unverified until exercised by the integration tests.

### 7.3 Version and configuration control

Pin client and backend versions that have passed adapter tests. Record both versions in diagnostics and run metadata. A backend update requires the relevant integration checks before it becomes the supported default.

OpenCode V2 documents a live-only event stream without automatic replay or reconnection. Its client also requires consumers to avoid slow event processing. KURISU must implement reconnection and state reconciliation itself. [1]

Claude has different process, session and callback semantics. Its adapter is written against observed SDK behaviour rather than assuming OpenCode's lifecycle. [4]

## 8. Submission and interaction protocols

### 8.1 Turn submission

1. Validate mode, selected task/run, workspace, configured provider and available execution slot.
2. Persist the turn ID, user instruction, context references and requested configuration before dispatch.
3. Prepare or confirm the backend session and start event consumption. Persist the native mapping when available.
4. Confirm event reception readiness to the degree supported by the adapter. If a reliable boundary cannot be established, expose the limitation and reconcile state after submission.
5. Persist `dispatching` before making the executable submission call.
6. Submit using the preallocated application identity.
7. Persist acceptance and native references when observed. Events received before this acknowledgement still belong to the prepared turn.
8. On a failure with definitive evidence that no work was sent, record `not_sent`. Otherwise record `uncertain` and reconcile.

Local IDs prevent application-level duplicate handling; they do not guarantee exactly-once execution at the backend. Do not automatically retry an uncertain submission unless a tested backend idempotency mechanism makes that safe.

### 8.2 Interaction replies

Each interaction includes application and native IDs, backend instance/session, type, exact action or question, scope, observed time, state and any expiry information.

For an approval or answer:

1. Confirm that the request is still pending and belongs to the expected run.
2. Display the exact backend question or operation; character framing cannot alter it.
3. Persist the user's decision and the precise request it applies to.
4. Send the reply to that native request.
5. Record acknowledgement or uncertain delivery.

Approval states distinguish pending, decision recorded, delivery uncertain, resolved and expired. A recorded “allow” is not permission to replay it against a replacement request after restart.

Default approval scope is the individual operation. Persistent approvals require a separately explicit policy decision; the app must not quietly map “allow once” to a backend's “always allow”.

## 9. Events, buffering and ordering

### 9.1 Normalised event envelope

Each event records:

- Application event, task, run and turn IDs.
- Backend instance/session and native event identity where available.
- Event type and type-specific validated payload.
- Controller observation time and optional native occurrence time.
- Native-reference or redacted payload reference.
- Controller-assigned journal sequence and record revision.
- Truncation, recovery or completeness flags where applicable.

Event types cover turn start/end, user-facing commentary, tool start/result, interactions, backend errors, connection changes, observed configuration changes and history gaps.

Payload schemas are a discriminated union keyed by event type. Runtime validation is required at backend and IPC boundaries; a TypeScript `unknown` field alone is not a contract.

Sequence numbers describe local observation order, not a fabricated global causal order. Dedupe only with reliable native identity or reconciliation keys. Identical text is not sufficient: repeated commands and messages may be legitimate.

### 9.2 Fast ingestion

The event reader validates the envelope, assigns correlation information and enqueues bounded data. It never awaits the character model, TTS, React rendering or semantic summarisation.

One persistence worker writes accepted events and related state transitions transactionally. The UI receives committed updates. Local connection/persistence-health alerts may be shown immediately as explicitly non-journalled health information.

### 9.3 Control events and bulk output

Control events include lifecycle changes, interactions, error summaries and result metadata. Bulk output includes terminal chunks and large tool bodies. Both are bounded; control events receive priority, and bulk data cannot exhaust the control allocation.

Initial internal defaults, to be revised from packaged-build measurements:

| Limit | Starting value / behaviour |
|---|---|
| Bulk output chunk | At most 64 KiB; larger streams are chunked |
| IPC frame | At most 1 MiB; larger content uses paged/chunked retrieval |
| Pending control queue | 4 MiB, reserved independently of bulk output |
| Pending bulk queue | 8 MiB |
| Retained bulk output per turn | 16 MiB of redacted excerpts; excess is marked truncated |

Use backend-provided output streaming where available; do not assume an SDK has not already buffered a large payload internally. Test large-output behaviour in each adapter.

Oversized operation arguments must not be silently truncated in an approval decision. If they cannot be captured and displayed faithfully through bounded storage/retrieval, the request is unsupported and is not approved automatically.

Bulk overflow drops or truncates bulk data with an explicit gap marker and byte counts where known. Do not silently drop control events. If the control queue cannot be drained, enter a recording-failure state and stop accepting further work. Some backend events may then be lost; mark that uncertainty explicitly.

### 9.4 Persistence failure

On disk-full, database-write failure or an unavailable persistence worker:

- Show a persistent recording-failure indicator.
- Reject new execution submissions and approval grants.
- Attempt to interrupt active execution through the backend where supported.
- Keep any emergency deny/interrupt action available even if it cannot be journalled; identify that logging limitation.
- Do not claim that execution stopped or that activity was preserved.
- Resume normal operation only after storage is healthy and active state has been reconciled.

Bounded buffering handles bursts; it is not a promise of lossless capture during prolonged storage failure.

## 10. SQLite and local storage

### 10.1 Logical records

| Record | Contents |
|---|---|
| Tasks | Objective, acceptance criteria, disposition and goal assessment |
| Runs | Backend instance/session, requested configuration, observed configuration and ownership |
| Turns | Input, context references, submission state, execution state, end reason and report state |
| Events | Append-only redacted execution journal |
| Interactions | Exact requests, decisions, delivery and resolution state |
| Evidence | Observations, source references, capture time, scope and completeness |
| Reports | Versioned factual reports, assessments and criterion results |
| Conversations/messages | User and character dialogue with source/type metadata |
| Settings/preferences | Application configuration and explicit user preferences |

These are logical requirements, not a demand for a separate abstraction layer per table. Large redacted artifacts may be kept in application-owned files referenced by the database.

### 10.2 Storage rules

- Use SQLite WAL mode and a single controller writer.
- Commit event insertion and its materialised state changes in one transaction.
- Use a documented durability setting; start with `synchronous=FULL` for execution records and measure the cost. WAL alone is not a durability guarantee.
- Store critical reply/submission intent before the external action, while recognising the unavoidable gap between local commit and remote acceptance.
- Version the database schema and IPC protocol. Back up consistently before destructive migrations; do not copy only the main database file while ignoring a live WAL.
- Keep API credentials out of the database and diagnostic journal.
- Keep active-run evidence until the run is resolved or deliberately abandoned.
- Provide user-controlled history deletion. Removing evidence must mark dependent historical claims as no longer inspectable.

Automatic bulk-output retention may delete old excerpts from closed tasks, with explicit retention markers. Keep small reports and references unless the user deletes them. Database corruption is surfaced for recovery; the application must not silently recreate an empty database and lose execution mappings.

## 11. Crash recovery and reconciliation

At controller startup or backend reconnection:

1. Load unresolved execution, uncertain submissions/replies and ended turns with unfinished reports.
2. Re-establish the same backend instance/session where possible; do not silently start an equivalent-looking replacement and treat it as the original.
3. Subscribe to live events and inspect available session state. Merge inspection and newly received events using native identities and adapter-specific reconciliation rules.
4. Recover available messages, pending interactions and residual background work.
5. Compare recovered facts with the journal and record gaps or contradictions.
6. Update current state without resubmitting the instruction.
7. Rebuild missing reports from retained evidence without rerunning tools.
8. Restore UI snapshots without replaying old audio or queued narration.

If an SDK exposes only an in-memory permission callback, that callback may not survive a controller crash. Mark its old interaction expired or unresolved according to observed backend behaviour; do not fabricate a recoverable request.

If a backend cannot establish whether a turn executed, retain `uncertain` and provide the available evidence. The user can inspect, explicitly start a new attempt or abandon tracking. The UI explains that a new attempt may repeat side effects.

Historical execution records may be incomplete after outages. Recovered summaries do not retroactively make the raw journal exhaustive.

## 12. Completion, interruption and residual work

### 12.1 Completion ordering

When a relevant backend turn-ending signal is established:

1. In one state transaction, mark the turn ended, record its end reason, increment the narration revision and mark report construction pending.
2. Publish the committed execution state. Old live narration is now invalid.
3. Build an initial report from available evidence. Do not wait indefinitely for unrelated background processes or unavailable diagnostics.
4. Publish the report with any pending or unknown verification.
5. Request final character narration using that report version.

Report construction and narration failures cannot change an established execution-end observation. If report construction fails, show the end reason, available evidence and original backend final response without pretending a complete report exists.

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

The controller constructs factual fields deterministically from structured observations it understands:

- Tool status and recorded exit code.
- Native file-change records or captured diffs, with attribution limits.
- Supported build/test result formats.
- Measurements and read-back results from KURISU's custom tools.
- Pending interactions, missing evidence and known residual processes.

The execution model's diagnosis and final prose appear under **Agent assessment**. If arbitrary output cannot be parsed reliably, preserve an excerpt and mark the result unparsed; do not invent structured facts through an unlabelled LLM extraction step.

Support a small set of useful evidence formats first. Additional parsers are justified by real capabilities, not by a universal report schema.

A diff records a difference between states; without adequate provenance it may include user or external changes. Never attribute every workspace change to the agent merely because it happened during the run.

### 13.3 Acceptance criteria and goal assessment

A task may have explicit user criteria or controller-supported criteria appropriate to its capability. Proposed model criteria remain suggestions until selected as the task's standard.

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

One provider-neutral operation generates dialogue from a mode-specific request, with cancellation, timeout and bounded output. Start with one implementation.

| Configuration | Input | Output |
|---|---|---|
| Chat | Persona, user input and relevant sourced context | Conversational dialogue |
| Live Narrator | Selected user-facing progress and observed state | Brief in-character commentary |
| Final Narrator | A specific report version and unresolved issues | In-character explanation |

The exact Luna API model ID, access, JSON-schema support, latency and cost are integration gates. A model label in another application is not sufficient evidence of API availability. If unavailable, select another character model without redesigning execution.

OpenAI-compatible endpoints may differ in structured output and cancellation. Validate actual behaviour rather than assuming compatibility from the endpoint shape.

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

The controller validates structure, text lengths, segment count and expression identifiers, then assigns stable segment IDs. Request ID, task/run/turn IDs, phase, report version, character-pack version and narration revision are controller metadata, not model-generated authority.

Use the pack's declared fallback expression when an expression is unsupported. Malformed output receives at most one bounded retry for chat/final narration; routine live narration can be skipped. The factual path remains available.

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

Large arbitrary tool outputs are not automatically sent to a second model for significance classification. Start with user-facing commentary and known structured results.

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

The foreground conversation or task owns the main sprite and audio. Background work updates its task card. Hidden-window progress does not generate a speech backlog; routine live narration may be skipped while hidden. Returning to a task shows current status rather than replaying old audio.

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

Packs are data-only: no scripts, executable plugins, backend configuration, approval rules or arbitrary URLs fetched during rendering. Persona prompts cannot override application policy. Record asset provenance and resolve distribution rights before publishing third-party character material.

### 16.2 Memory categories

Keep these separate:

- Fictional character identity and curated dialogue examples.
- Real user preferences, with explicit provenance and scope.
- Conversation history.
- Technical evidence and reports.

Begin with recent context, explicit preferences and selected task reports. SQLite full-text search can follow when retrieval is needed. Vector search and model training are not initial dependencies.

Facts have timestamps and scope. A project version or machine observation can become stale. Provide editing/deletion for stored preferences and do not automatically promote character-generated claims into long-term factual memory.

## 17. Presentation, sprites and speech

Use one dialogue view with configurable audio and text-reveal behaviour.

| Mode | Text | Expressions | Audio |
|---|---|---|---|
| Silent | Immediate | Segment-associated | None |
| Visual Novel | Immediate or typewriter | Segment-associated | Brief cue or reveal-linked blips |
| Full Voice | Immediately readable; active segment highlighted | Follows active audio segment | TTS |

Silent is the initial packaged fallback. VN becomes the default for Agent Mode once implemented. Conversation may default to Full Voice only after a working voice is configured; otherwise it falls back visibly to Silent or VN.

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

The app has collapsed command-bar and expanded views. Navigation includes Dialogue, Activity/Tasks, History and Settings without requiring multiple large windows.

| Action | Behaviour |
|---|---|
| `kurisu` | Launch or reveal the single instance |
| Global shortcut | Show/hide; configurable if registration conflicts |
| Close or Esc | Hide the window; do not interrupt execution |
| Tray click | Reveal the window |
| Explicit Quit | Apply the owned/shared shutdown policy |
| Completion while hidden | Optional notification; no automatic speech replay |

Use DPI-aware bounds and restore off-screen windows to a visible monitor. Do not steal focus on routine progress. Respect fullscreen use and provide privacy-conscious notification previews.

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

Slash commands are application commands, not shell syntax. Pasted text and quoted content do not become shell commands. Execution actions remain natural-language requests to the selected backend.

### 18.3 Accessibility

Provide keyboard navigation, visible focus, text labels for icon controls, scalable text, readable contrast, reduced motion, instant reveal and independent audio controls. Screen-reader announcements should favour completed messages and interaction requests rather than every typewriter character or log chunk.

## 19. Policy ownership and permissions

### 19.1 Managed backend first

The initial integration uses a KURISU-managed backend instance and controlled configuration where the backend permits it. Service discovery is not proof of exclusive ownership; if a default helper attaches to a shared service, treat it as shared.

Record three configuration views:

1. **Requested:** KURISU's selected configuration and policy.
2. **Observed effective:** backend-confirmed settings and loaded capabilities where inspectable.
3. **Uncontrolled or unknown:** configuration the application cannot inspect or freeze.

A run snapshot records intent and observations. It does not enforce immutability inside an external service. If effective configuration changes materially during a run, surface it, suspend new approvals and reconcile or interrupt according to the backend's capabilities.

### 19.2 Configuration loading is executable trust

Project/global hooks, plugins, MCP servers and startup commands can introduce code execution or tools outside the ordinary prompt flow. Inspect and control supported configuration sources during the integration spike. Do not assume that selecting a project is harmless or that every startup action passes through the interactive approval callback.

The app's own configuration, credentials and character assets should live outside task workspaces. This reduces accidental edits but is not an OS security boundary against arbitrary same-user code.

### 19.3 Permission profiles

| Profile | Intended behaviour |
|---|---|
| Investigation | No intentional modifications; inspect known data and approve executable commands explicitly |
| Project development | Expected source changes and configured development commands within the selected task scope |
| System administration | Explicit approval for installations, services, system settings and unrelated resources |

The UI describes these as tool-policy profiles unless actual OS isolation is present. “Read-only” must not imply a hard filesystem guarantee when arbitrary commands are allowed.

Use backend-native policy and mandatory checks at the correct interception point. Claude documents that auto-approved calls can bypass `canUseTool`; checks intended for every tool call need an appropriate earlier hook and tested configuration. [5]

Never run the whole desktop application elevated by default. Any future privileged operation should be a narrowly scoped, separately approved capability.

### 19.4 Isolation limits

Approving `npm test`, Python or a package manager can execute arbitrary code under the user's account. Workspace paths, command names and permission prompts are not a sandbox. Symlinks, junctions, inherited credentials and network access must be considered when describing actual access.

V1 uses disposable workspaces and backups for testing. Stronger isolation is a separate capability decision, evaluated for specific workflows. Git worktrees protect neither system state nor external side effects.

## 20. Privacy and untrusted content

Display the distinct disclosure destinations:

```text
Task context and tool content  → execution provider
Conversation / reduced report → character provider
Synthesised dialogue          → hosted TTS, if selected
Redacted activity             → local journal and explicit diagnostic exports
```

Workspace exclusions must be enforced through supported backend/tool mechanisms where possible. Exclusions expressed only in prompts are advisory and must be labelled accordingly. Redaction before narration does not undo earlier disclosure to an execution provider.

Operational storage is redacted by default. Keep authentication headers, API keys and inherited environment dumps out of logs. Native payload references point to retained redacted material, not an undisclosed unredacted duplicate. Redaction can reduce evidence completeness; record that where relevant.

Detailed diagnostics are opt-in and bounded. Exports are explicit and show what will be included. Secrets remain excluded rather than treating diagnostic mode as permission to record credentials.

Use OS-backed credential storage, restrict credential IPC to the required application operations and avoid passing character/TTS keys into execution subprocess environments unnecessarily. Same-user arbitrary code remains outside the protection promised by at-rest credential storage.

Render model output, logs and Markdown as untrusted content. Disable executable HTML and automatic remote-image retrieval. Generated links do not invoke privileged Tauri commands. Remote content must not gain access to the local command bridge.

## 21. Windows capability development

Each advertised capability needs a defined target, required access, structured result and verification method.

| Capability | Inputs and mechanisms | Verification |
|---|---|---|
| Repository repair | Files, shell, package manager, build/test tooling | Relevant build/tests and attributable changes |
| Minecraft diagnostics | Logs, JVM settings, process data and selected performance measurements | Comparable observations under recorded conditions |
| Application preference change | Supported API, configuration interface or UI Automation | Read back the actual resulting setting |

Prefer official APIs/configuration interfaces, then structured Windows facilities, then accessibility/UI Automation, with screen coordinates as the last resort. Browser automation is a separate capability with its own session/authentication assumptions.

Custom tools return attempted action, observed completion, verification evidence and uncertainty. Do not let a single `success: true` represent all four concepts.

For performance investigations, record workload, duration and relevant environment conditions. Do not infer improvement from a configuration change alone.

Native Windows is the initial environment. A future WSL profile records the distribution, shell and path namespace explicitly. Do not automatically translate arbitrary Windows paths into Linux paths.

## 22. IPC and process lifecycle

### 22.1 Private application IPC

Use framed stdio between Rust and the Node controller. Messages have a protocol version, request/event identity, type and bounded payload. Handle partial reads, multiple frames per read and disconnects. Protocol output and diagnostic stderr remain separate.

React invokes a narrow allowlisted Tauri API. It cannot launch arbitrary sidecars or submit arbitrary host shell commands. Validate user-provided paths and command arguments at the controller boundary as well as in the UI.

The controller publishes state revisions. After a UI reload or revision gap, the frontend requests a current snapshot and subscribes to subsequent updates. Historical activity is paged, not replayed into an unbounded React array.

### 22.2 Ownership and shutdown

The Rust host owns controller startup. The controller owns backend connections and records whether each process/service is owned or shared. Use an application-specific backend registration/configuration where supported; do not terminate a discovered shared service merely because KURISU connected to it.

On explicit Quit:

1. Stop accepting new execution and approvals.
2. Cancel character generation and audio.
3. Request interruption of active owned work and persist observations.
4. Shut down owned services gracefully within a bounded timeout.
5. If termination is incomplete, offer continued waiting, explicit force termination or cancellation of Quit.
6. Disconnect shared services without stopping unrelated sessions.

Force termination may leave partially completed writes or external effects; record incomplete shutdown where possible. V1 does not promise transparent handoff of owned execution after Quit.

Investigate Windows Job Objects for owned process trees and test descendant behaviour, including detached processes. They complement graceful interruption; they do not establish rollback or control remote work.

### 22.3 Sleep, lock and service faults

Session lock stops microphone capture and audio. Sleep/resume triggers connection-health checks and reconciliation. Timers expiring during suspension do not prove backend failure.

The host may restart a failed controller, but restart never means resubmission. One controller instance owns the database writer. Repeated crashes surface a diagnostic state instead of an unlimited restart loop.

## 23. Packaging and resource management

Package the Node runtime/controller and required backend dependencies deliberately; Tauri sidecar support does not automatically resolve runtime dependencies. [6]

The packaged vertical slice must run without a development terminal or globally installed development runtime, except for explicitly documented external prerequisites. Verify Unicode/spaced paths, offline startup, missing credentials and backend version mismatch.

Keep optional speech workers out of baseline startup. Measure idle CPU, RAM, invocation latency and worker unload behaviour in the packaged build. No character inference service should occupy VRAM by default on the target RTX 4050 6 GB laptop.

Updates must not replace a backend underneath active work. Database migrations require a recoverable backup path. Signing and installer reputation are distribution concerns to address before public release; no automatic updater is required for the first personal build.

## 24. Repository organisation

```text
kurisu-assistant/
    apps/desktop/
        src/
            components/
            dialogue/
            audio/
            state/
            App.tsx
        src-tauri/
    controller/src/
        agents/
            types.ts
            opencode.ts
            claude.ts
        character/
        tasks/
        storage/
        policy/
        ipc/
        main.ts
    shared/
        schemas.ts
        protocol.ts
    characters/kurisu/
    tests/
        fixtures/
    docs/
    package.json
```

Create modules when they contain real implementation. One adapter per backend, one persistence owner and one dialogue view are sufficient. Do not add a general plugin framework, event bus service or abstract class for every diagram box.

## 25. Development sequence and exit criteria

### Stage 1 — Integration and character feasibility

Run a small terminal spike for OpenCode, the selected character API and one disposable Windows task. Exercise event readiness, immediate approval, questions, interruption and inspection. Record exact versions and limitations.

In parallel, evaluate the character's Chat, Live and Final prompts against a small set of recorded/mock reports, including uncertainty and failures.

**Exit:** Real API access and lifecycle behaviour are documented; the character interaction is promising enough to continue. No claim of broad automation or reliable recovery yet.

### Stage 2 — Packaged vertical slice

Build the Tauri window, Node sidecar, private IPC, SQLite journal, one sprite and two operating modes. Establish pre-dispatch identities, factual status, interactions and a minimal narration path. Start with Silent presentation.

**Exit:** A packaged build can submit and inspect a disposable task without a development terminal; narration failure leaves execution usable.

### Stage 3 — Reliability and policy boundaries

Implement uncertain submission/reply handling, bounded queues, recording failure, crash reconciliation, configuration observations, interruption and report recovery. Exercise managed process shutdown.

**Exit:** No blind reruns, stale approvals or false termination claims in the acceptance scenarios. Capture gaps and unsupported inspection are visible.

### Stage 4 — Character experience and VN presentation

Add scheduler budgets, foreground ownership, validated expressions, VN blips, accessibility and measured latency. Test live behaviour during real work, not only scripted demonstrations.

**Exit:** Character interaction remains useful at realistic event rates; important facts and questions are never delayed by presentation.

### Stage 5 — Claude adapter

Implement the same application submission path against Claude's actual events, sessions, hooks and process behaviour. Add capability-qualified differences and run the common adapter scenarios.

**Exit:** Both backends work through the same factual/presentation UI without pretending they have identical guarantees.

### Stage 6 — Windows capabilities

Implement and verify the representative diagnostics and preference-changing workflows. Add only the custom tools/MCP integrations those workflows require. A narrow feasibility test for these mechanisms may happen during Stage 1.

**Exit:** Every advertised capability has a reproducible demonstration and defined evidence.

### Stage 7 — Voice, memory and daily-use polish

Add push-to-talk, optional Full Voice, explicit preferences, useful retrieval and extra character packs. Refine resource unloading, installer behaviour and lifecycle handling.

**Exit:** The app can remain available during everyday Windows use without avoidable resource use, stale speech or ambiguous execution state.

## 26. Acceptance and fault-injection tests

Use deterministic mocks for ordering, recorded vendor fixtures for translation, controlled real integration tests for semantics and packaged tests for lifecycle. Mocks alone do not establish SDK behaviour.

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
| Disk-full or control-queue overflow | New work/grants stop; uncertainty and incomplete capture are visible |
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
| Packaged Quit | Owned and shared instances follow their documented ownership policy |

Maintain a small character evaluation set for negation, uncertainty, partial completion, planned/completed actions, denied permissions and unresolved background work. Assess character fidelity separately from factual fidelity.

## 27. Performance, cost and observability

Record lightweight local measurements with secrets excluded:

- Cold/warm window invocation and backend startup latency.
- Idle/active CPU and memory, including sidecars and speech workers.
- Event observation-to-commit and commit-to-display latency.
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
| OpenCode managed instance | Version compatibility, configuration isolation, readiness boundary, inspection and interruption behaviour |
| Claude integration | Supported authentication, native Windows prerequisites, hooks, callback recovery and residual process behaviour |
| Packaged runtime | Sidecar/runtime dependencies work outside the development environment |
| Policy sources | Which global/project hooks, plugins and MCP configurations load, and how they are controlled |
| Speech | CPU latency, memory use, unload behaviour and selected model/voice licences |
| Public distribution | SDK terms, branding, character assets and installer/signing requirements |

The default distributed Claude integration uses supported API authentication, not an assumed entitlement through a consumer subscription. Current SDK guidance also uses “Claude Agent” for third-party interfaces. Recheck these terms before distribution. [4]

## 29. Reference documentation

The following official documentation informed the integration choices. These references establish documented interfaces, not successful runtime tests of KURISU. Recheck the pinned versions during implementation.

1. [OpenCode V2 JavaScript client](https://opencode.ai/v2/docs/build/client) — client package, service helpers, live event behaviour and consumption.
2. [OpenCode V2 embedded SDK](https://opencode.ai/v2/docs/build/sdk) — alternative in-process hosting; not selected for the initial build.
3. [OpenCode V2 API](https://opencode.ai/v2/docs/api) — sessions, permissions, forms, interruption and inspection surfaces.
4. [Claude Agent SDK overview](https://platform.claude.com/docs/en/agent-sdk/overview) — execution architecture, capabilities, authentication and branding guidance.
5. [Claude Agent SDK permissions](https://platform.claude.com/docs/en/agent-sdk/permissions) — permission evaluation order and callback/hook distinctions.
6. [Tauri 2 sidecars](https://v2.tauri.app/develop/sidecar/) — packaging and launching external executables.

## 30. Implementation decision

Proceed with one managed OpenCode integration, one character provider, one SQLite database and one packaged Tauri window. Establish durable identity and factual output immediately. Prototype the character alongside that work, then improve its presentation without expanding execution authority.

The first end-to-end demonstration should submit a small repair task, handle an approval, show one character progress update, disconnect after an observable change, reconnect without rerunning and display a sourced result independently of narration.

That demonstration proves the central product claim: the character can accompany real work while the application continues to distinguish what was requested, what was observed, what remains uncertain and what has actually been verified.
