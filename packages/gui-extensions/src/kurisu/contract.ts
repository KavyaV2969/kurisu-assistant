import { Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { Event } from "@opencode/schema/event"
import { Form } from "@opencode/schema/form"
import { Model } from "@opencode/schema/model"
import { Permission } from "@opencode/schema/permission"
import { AbsolutePath, NonNegativeInt, PositiveInt, RelativePath } from "@opencode/schema/schema"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { Ipc } from "../sdk"

// Execution contract shared by the KURISU interface (A), character runtime (B) and OpenCode bridge (C). Semantics,
// ownership and lifecycle rules are in docs/kurisu/execution-contract.md; native behaviour behind them is in
// docs/kurisu/execution-trace.md. These are payload schemas only: no operation below is callable until the milestone
// that supplies its handler adds it to `Kurisu`.

/**
 * Size bounds, in UTF-16 code units for text and entries for lists. They keep every payload well under the 1 MiB IPC
 * limit; bulk output stays in native history and travels as references plus a bounded excerpt.
 */
export const ExecutionLimits = {
  instruction: 32_768,
  contextText: 16_384,
  contextEntries: 32,
  excerpt: 4_096,
  label: 512,
  location: 4_096,
  list: 256,
} as const

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max))

const Label = Schema.NonEmptyString.check(Schema.isMaxLength(ExecutionLimits.label))

const List = <S extends Schema.Top>(item: S) => Schema.Array(item).check(Schema.isMaxLength(ExecutionLimits.list))

const Prefixed = (prefix: string) => Schema.String.check(Schema.isStartingWith(prefix), Schema.isMaxLength(64))

/** Epoch milliseconds on the KURISU main process clock. */
export const Timestamp = NonNegativeInt

/** Bounded text with an explicit completeness flag; `total` is the full length when known. */
export const Excerpt = Schema.Struct({
  text: Text(ExecutionLimits.excerpt),
  complete: Schema.Boolean,
  total: Schema.optional(NonNegativeInt),
})

export type Excerpt = typeof Excerpt.Type

// Identities ---------------------------------------------------------------------------------------------------------

/** A's stable identity for one submit action, kept across retries of that action. */
export const SubmissionKey = Schema.NonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("Kurisu.SubmissionKey"),
)

export type SubmissionKey = typeof SubmissionKey.Type

/** The user's objective; may span several runs. */
export const TaskId = Prefixed("ktk_").pipe(Schema.brand("Kurisu.TaskId"))

export type TaskId = typeof TaskId.Type

/** One native session association with an immutable requested configuration. */
export const RunId = Prefixed("krn_").pipe(Schema.brand("Kurisu.RunId"))

export type RunId = typeof RunId.Type

/** C's record of one user instruction within a run. */
export const SubmissionId = Prefixed("ksb_").pipe(Schema.brand("Kurisu.SubmissionId"))

export type SubmissionId = typeof SubmissionId.Type

export const ReportId = Prefixed("krp_").pipe(Schema.brand("Kurisu.ReportId"))

export type ReportId = typeof ReportId.Type

export const ObservationId = Prefixed("kob_").pipe(Schema.brand("Kurisu.ObservationId"))

export type ObservationId = typeof ObservationId.Type

/** Monotonic local revision of one run's committed KURISU state. Not a native sequence. */
export const Revision = NonNegativeInt

/** The app's server id, as `ServerRef.id` and `ctx.serverEndpoints.get(id)` use it. Never a URL with credentials. */
export const ServerId = Schema.NonEmptyString.check(Schema.isMaxLength(256)).pipe(Schema.brand("Kurisu.ServerId"))

export type ServerId = typeof ServerId.Type

/** A native OpenCode session on one server. */
export const NativeSessionRef = Schema.Struct({ server: ServerId, session: SessionID })

export type NativeSessionRef = typeof NativeSessionRef.Type

/** A native message: a prompt (the caller-chosen inbox/message ID), an assistant response or a synthetic notice. */
export const NativeMessageRef = Schema.Struct({ server: ServerId, session: SessionID, message: SessionMessage.ID })

export type NativeMessageRef = typeof NativeMessageRef.Type

/** A native tool call inside an assistant message. */
export const NativeToolRef = Schema.Struct({
  server: ServerId,
  session: SessionID,
  message: SessionMessage.ID,
  call: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
})

export type NativeToolRef = typeof NativeToolRef.Type

/** A native event. `seq` orders durable events within one session only; it is not a replay cursor or a clock. */
export const NativeEventRef = Schema.Struct({
  server: ServerId,
  session: SessionID,
  event: Event.ID,
  seq: Schema.optional(NonNegativeInt),
})

export type NativeEventRef = typeof NativeEventRef.Type

/**
 * Which native session produced something, relative to the run. `ambiguous` marks activity that cannot be tied to
 * tracked work with the evidence available; consumers show it as such rather than guessing.
 */
export const Attribution = Schema.Struct({
  session: SessionID,
  role: Schema.Literals(["run", "child", "untracked"]),
  parent: Schema.optional(SessionID),
  certainty: Schema.Literals(["exact", "ambiguous"]),
})

export type Attribution = typeof Attribution.Type

// Configuration and requests -----------------------------------------------------------------------------------------

/** Where a run executes. `environment` names the execution environment the server runs in, e.g. "local". */
export const ExecutionTarget = Schema.Struct({
  backend: Schema.Literal("opencode"),
  server: ServerId,
  environment: Label,
})

export type ExecutionTarget = typeof ExecutionTarget.Type

/** The configuration a run was created with. Immutable: a change needs a new run. */
export const RunConfiguration = Schema.Struct({
  target: ExecutionTarget,
  workspace: AbsolutePath,
  agent: Agent.ID,
  model: Model.Ref,
  permissions: Permission.Ruleset,
})

export type RunConfiguration = typeof RunConfiguration.Type

const ContextText = Schema.Struct({
  text: Text(ExecutionLimits.contextText),
  complete: Schema.Boolean,
})

/**
 * Context handed to the execution agent with its provenance. Every entry is information, never permission or an
 * instruction to execute: character statements and retrieved content stay attributed to their source.
 */
export const ContextEntry = Schema.Union([
  Schema.Struct({ source: Schema.Literal("user"), content: ContextText }),
  Schema.Struct({
    source: Schema.Literal("conversation"),
    conversation: Label,
    message: Label,
    speaker: Schema.Literals(["user", "character"]),
    content: ContextText,
  }),
  Schema.Struct({ source: Schema.Literal("native"), ref: NativeMessageRef, content: ContextText }),
  Schema.Struct({
    source: Schema.Literal("file"),
    location: Schema.NonEmptyString.check(Schema.isMaxLength(ExecutionLimits.location)),
    range: Schema.optional(Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt })),
    content: ContextText,
  }),
]).pipe(Schema.toTaggedUnion("source"))

export type ContextEntry = typeof ContextEntry.Type

const Instruction = Schema.NonEmptyString.check(Schema.isMaxLength(ExecutionLimits.instruction))

const Context = Schema.Array(ContextEntry).check(Schema.isMaxLength(ExecutionLimits.contextEntries))

// IPC decoding ignores unknown keys, so configuration a continuation must not carry is named and rejected.
const Forbidden = Schema.optional(Schema.Never)

/** Start a new run, optionally under an existing task. */
export const NewRunRequest = Schema.Struct({
  kind: Schema.Literal("new-run"),
  submissionKey: SubmissionKey,
  task: Schema.optional(TaskId),
  instruction: Instruction,
  context: Context,
  configuration: RunConfiguration,
})

export type NewRunRequest = typeof NewRunRequest.Type

/** Continue a recorded run with its recorded configuration. Replacement configuration is rejected. */
export const ContinueRunRequest = Schema.Struct({
  kind: Schema.Literal("continue-run"),
  submissionKey: SubmissionKey,
  run: RunId,
  instruction: Instruction,
  context: Context,
  configuration: Forbidden,
  target: Forbidden,
  workspace: Forbidden,
  agent: Forbidden,
  model: Forbidden,
  permissions: Forbidden,
})

export type ContinueRunRequest = typeof ContinueRunRequest.Type

export const SubmitRequest = Schema.Union([NewRunRequest, ContinueRunRequest]).pipe(Schema.toTaggedUnion("kind"))

export type SubmitRequest = typeof SubmitRequest.Type

// Factual state ------------------------------------------------------------------------------------------------------

/** How a fact was learned: a call reply, a live native event, or a snapshot read during reconciliation. */
export const FactSource = Schema.Literals(["reply", "event", "snapshot"])

/** KURISU's dispatch record for a submission. `accepted` means admitted, not executed. */
export const Admission = Schema.Union([
  Schema.Struct({ state: Schema.Literal("prepared"), at: Timestamp }),
  Schema.Struct({ state: Schema.Literal("dispatching"), at: Timestamp }),
  Schema.Struct({ state: Schema.Literal("accepted"), at: Timestamp, source: FactSource }),
  Schema.Struct({ state: Schema.Literal("not-sent"), at: Timestamp, reason: Text(ExecutionLimits.label) }),
  Schema.Struct({
    state: Schema.Literal("uncertain"),
    at: Timestamp,
    reason: Schema.Literals(["acknowledgement-lost", "connection-lost", "unknown"]),
  }),
]).pipe(Schema.toTaggedUnion("state"))

export type Admission = typeof Admission.Type

/** Whether the native input reached the visible history (`session.inbox.delivered`). */
export const Delivery = Schema.Union([
  Schema.Struct({ state: Schema.Literal("pending"), source: FactSource }),
  Schema.Struct({ state: Schema.Literal("delivered"), at: Timestamp, source: FactSource }),
  Schema.Struct({ state: Schema.Literal("cancelled"), at: Timestamp, source: FactSource }),
  Schema.Struct({ state: Schema.Literal("unknown"), since: Timestamp }),
]).pipe(Schema.toTaggedUnion("state"))

export type Delivery = typeof Delivery.Type

export const NativeError = Schema.Struct({ type: Label, message: Text(ExecutionLimits.excerpt) })

/**
 * Why a native busy period ended. `completed` means the loop went idle, never that the objective succeeded.
 * `interrupted.by` carries the native reason for deliberate ends; a native `shutdown` is not an end (see `suspended`).
 */
export const EndReason = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("completed") }),
  Schema.Struct({ kind: Schema.Literal("interrupted"), by: Schema.Literals(["user", "inactivity", "superseded"]) }),
  Schema.Struct({ kind: Schema.Literal("error"), error: NativeError }),
  Schema.Struct({ kind: Schema.Literal("unknown") }),
]).pipe(Schema.toTaggedUnion("kind"))

export type EndReason = typeof EndReason.Type

const ExecutionPhase = Schema.Literals(["starting", "running", "suspended", "ended"])

/**
 * The run session's native activity. `suspended` is a native `interrupted(shutdown)` or a lost process: the service may
 * resume it at its next start without KURISU acting. `unknown` keeps the last observed phase and when it was seen.
 */
export const Execution = Schema.Union([
  Schema.Struct({ state: Schema.Literal("starting"), since: Timestamp, lastObservedAt: Timestamp }),
  Schema.Struct({ state: Schema.Literal("running"), since: Timestamp, lastObservedAt: Timestamp }),
  Schema.Struct({
    state: Schema.Literal("suspended"),
    since: Timestamp,
    lastObservedAt: Timestamp,
    cause: Schema.Literals(["native-shutdown", "process-lost"]),
  }),
  Schema.Struct({
    state: Schema.Literal("ended"),
    at: Timestamp,
    lastObservedAt: Timestamp,
    end: EndReason,
    ref: Schema.optional(NativeEventRef),
  }),
  Schema.Struct({
    state: Schema.Literal("unknown"),
    since: Timestamp,
    lastObservedAt: Schema.optional(Timestamp),
    lastObserved: Schema.optional(ExecutionPhase),
    reason: Schema.Literals(["disconnected", "uncertain-submission", "contradiction", "not-inspectable"]),
  }),
]).pipe(Schema.toTaggedUnion("state"))

export type Execution = typeof Execution.Type

/** KURISU's connection to the run's server. */
export const Connection = Schema.Struct({
  state: Schema.Literals(["unavailable", "connected", "reconnecting", "disconnected"]),
  since: Timestamp,
  lastConnectedAt: Schema.optional(Timestamp),
})

export type Connection = typeof Connection.Type

/** One interruption request: what KURISU recorded, what the service acknowledged and what was later observed. */
export const Interruption = Schema.Struct({
  requestedAt: Timestamp,
  acknowledgement: Schema.Union([
    Schema.Struct({ state: Schema.Literal("pending") }),
    Schema.Struct({ state: Schema.Literal("acknowledged"), at: Timestamp, interrupted: Schema.Boolean }),
    Schema.Struct({ state: Schema.Literal("unknown"), reason: Schema.Literals(["connection-lost", "rejected"]) }),
  ]).pipe(Schema.toTaggedUnion("state")),
  ending: Schema.Union([
    Schema.Struct({ state: Schema.Literal("not-observed") }),
    Schema.Struct({ state: Schema.Literal("observed"), at: Timestamp, end: EndReason }),
  ]).pipe(Schema.toTaggedUnion("state")),
  residual: Schema.Literals(["none-known", "known", "not-inspectable"]),
})

export type Interruption = typeof Interruption.Type

/**
 * Whether an interaction still waits. `gone` is a request that left the native pending set without an observed
 * disposition (interrupt, restart, process death): it is never evidence of approval.
 */
export const InteractionStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("pending"), since: Timestamp }),
  Schema.Struct({
    state: Schema.Literal("resolved"),
    at: Timestamp,
    source: FactSource,
    disposition: Schema.Literals([
      "allowed-once",
      "allowed-always",
      "denied",
      "denied-with-feedback",
      "answered",
      "cancelled",
    ]),
  }),
  Schema.Struct({ state: Schema.Literal("gone"), at: Timestamp, disposition: Schema.Literal("unknown") }),
]).pipe(Schema.toTaggedUnion("state"))

export type InteractionStatus = typeof InteractionStatus.Type

const InteractionBase = {
  attribution: Attribution,
  status: InteractionStatus,
  observedAt: Timestamp,
  /** False when the details below were cut; the user must decide in the native UI. */
  complete: Schema.Boolean,
}

export const QuestionOption = Schema.Struct({
  value: Label,
  label: Label,
  description: Schema.optional(Text(ExecutionLimits.label)),
})

/**
 * One native request for user attention. Permissions and forms keep their own native identity; a question form keeps
 * its questions and options; any other form only says that native UI is needed.
 */
export const Interaction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("permission"),
    server: ServerId,
    session: SessionID,
    request: Permission.ID,
    action: Label,
    resources: List(Text(ExecutionLimits.location)),
    tool: Schema.optional(NativeToolRef),
    ...InteractionBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("question"),
    server: ServerId,
    session: SessionID,
    form: Form.ID,
    title: Label,
    questions: List(
      Schema.Struct({
        key: Label,
        question: Text(ExecutionLimits.excerpt),
        options: List(QuestionOption),
        multiple: Schema.Boolean,
      }),
    ),
    ...InteractionBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("form"),
    server: ServerId,
    session: SessionID,
    form: Form.ID,
    title: Label,
    formKind: Schema.optional(Label),
    ...InteractionBase,
  }),
]).pipe(Schema.toTaggedUnion("kind"))

export type Interaction = typeof Interaction.Type

/** Something KURISU could not observe or that its source cannot provide. */
export const ObservationGap = Schema.Struct({
  source: Schema.Literals([
    "event-stream",
    "durable-log",
    "interaction-disposition",
    "tool-output",
    "change-attribution",
    "background-activity",
    "report-source",
  ]),
  description: Text(ExecutionLimits.label),
  from: Schema.optional(Timestamp),
  until: Schema.optional(Timestamp),
})

export type ObservationGap = typeof ObservationGap.Type

/** A captured verification result or a user confirmation: the only evidence that can support an assessment. */
export const VerificationEvidence = Schema.Struct({
  kind: Schema.Literals(["verification", "user-confirmation"]),
  criterion: Label,
  result: Schema.Literals(["passed", "failed", "unparsed"]),
  ref: Schema.optional(NativeToolRef),
  excerpt: Schema.optional(Excerpt),
  observedAt: Timestamp,
})

export type VerificationEvidence = typeof VerificationEvidence.Type

/**
 * Whether the user's objective is met, independent of how execution ended. A stronger state than `unassessed` must
 * name the criteria and the evidence it rests on, so a successful busy period alone cannot express it.
 */
export const Assessment = Schema.Union([
  Schema.Struct({ state: Schema.Literal("unassessed") }),
  Schema.Struct({
    state: Schema.Literals(["verified-success", "partial", "failed"]),
    criteria: Schema.NonEmptyArray(Label),
    evidence: Schema.NonEmptyArray(VerificationEvidence),
  }),
])

export type Assessment = typeof Assessment.Type

export const ReportStatus = Schema.Struct({
  state: Schema.Literals(["none", "pending", "building", "ready", "incomplete", "failed"]),
  report: Schema.optional(ReportId),
  version: Schema.optional(PositiveInt),
})

export type ReportStatus = typeof ReportStatus.Type

/** The latest submission of a run and its native prompt identity. */
export const SubmissionState = Schema.Struct({
  id: SubmissionId,
  key: SubmissionKey,
  prompt: SessionMessage.ID,
  admission: Admission,
  delivery: Delivery,
})

export type SubmissionState = typeof SubmissionState.Type

/** The configuration last observed on the native session, and how it differs from the request. */
export const ObservedConfiguration = Schema.Struct({
  at: Timestamp,
  workspace: Schema.optional(AbsolutePath),
  agent: Schema.optional(Agent.ID),
  model: Schema.optional(Model.Ref),
  permissions: Schema.optional(Permission.Ruleset),
  divergent: List(Schema.Literals(["workspace", "agent", "model", "permissions"])),
})

export type ObservedConfiguration = typeof ObservedConfiguration.Type

/**
 * A's authoritative view of one run. Each dimension is independent: admission can be uncertain while delivery was
 * observed, execution can be unknown while the last observation is kept, and there is no single waiting reason.
 */
export const ExecutionSnapshot = Schema.Struct({
  revision: Revision,
  at: Timestamp,
  task: TaskId,
  run: RunId,
  native: Schema.Struct({ server: ServerId, session: Schema.optional(SessionID) }),
  requested: RunConfiguration,
  observed: Schema.optional(ObservedConfiguration),
  submission: Schema.optional(SubmissionState),
  execution: Execution,
  connection: Connection,
  interruption: Schema.optional(Interruption),
  interactions: List(Interaction),
  report: ReportStatus,
  gaps: List(ObservationGap),
  assessment: Assessment,
})

export type ExecutionSnapshot = typeof ExecutionSnapshot.Type

// Report -------------------------------------------------------------------------------------------------------------

export const ToolOutcome = Schema.Struct({
  ref: NativeToolRef,
  name: Label,
  status: Schema.Literals(["succeeded", "failed", "declined", "interrupted", "unknown"]),
  error: Schema.optional(NativeError),
  excerpt: Schema.optional(Excerpt),
  attribution: Attribution,
})

export type ToolOutcome = typeof ToolOutcome.Type

/** A native change record. `unattributed` changes may include user or external edits. */
export const ChangeRef = Schema.Struct({
  step: NativeMessageRef,
  files: List(RelativePath),
  complete: Schema.Boolean,
  attribution: Schema.Literals(["agent-step", "unattributed"]),
})

export type ChangeRef = typeof ChangeRef.Type

/** A small factual report for one submission. Agent prose is labelled as assessment, never as verification. */
export const Report = Schema.Struct({
  id: ReportId,
  version: PositiveInt,
  at: Timestamp,
  task: TaskId,
  run: RunId,
  submission: SubmissionId,
  revision: Revision,
  end: Schema.optional(Schema.Struct({ reason: EndReason, ref: Schema.optional(NativeEventRef) })),
  responses: List(NativeMessageRef),
  tools: List(ToolOutcome),
  changes: List(ChangeRef),
  verification: List(VerificationEvidence),
  agentAssessment: List(Schema.Struct({ ref: NativeMessageRef, excerpt: Excerpt })),
  outstanding: List(
    Schema.Struct({
      kind: Schema.Literals(["failure", "permission", "question", "form"]),
      summary: Text(ExecutionLimits.label),
      ref: Schema.optional(NativeToolRef),
    }),
  ),
  residual: Schema.Struct({
    state: Schema.Literals(["none-known", "known", "unknown"]),
    items: List(Text(ExecutionLimits.label)),
  }),
  gaps: List(ObservationGap),
  complete: Schema.Boolean,
  assessment: Assessment,
})

export type Report = typeof Report.Type

// Operation payloads (handlers arrive in a later milestone) ------------------------------------------------------------

/** Reasons a submission is refused before anything is sent. */
export const SubmitRejection = Schema.Literals([
  "not-agent-mode",
  "slot-busy",
  "execution-unknown",
  "key-conflict",
  "run-not-found",
  "run-diverged",
  "server-unavailable",
  "recording-failed",
])

/**
 * `recorded` returns KURISU's identity and what is known about admission now; `duplicate` is true when the key
 * resolved to the original record. Nothing here implies execution or completion.
 */
export const SubmitReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("recorded"),
    task: TaskId,
    run: RunId,
    submission: SubmissionId,
    prompt: SessionMessage.ID,
    admission: Admission,
    duplicate: Schema.Boolean,
  }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: SubmitRejection }),
]).pipe(Schema.toTaggedUnion("result"))

export type SubmitReply = typeof SubmitReply.Type

export const InterruptRequest = Schema.Struct({ run: RunId })

export type InterruptRequest = typeof InterruptRequest.Type

/** `recorded` carries the interruption as known when the reply was sent; later ending arrives by snapshot. */
export const InterruptReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("recorded"), interruption: Interruption }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: Schema.Literals(["run-not-found", "not-active"]) }),
]).pipe(Schema.toTaggedUnion("result"))

export type InterruptReply = typeof InterruptReply.Type

/** Refresh one run's facts from native snapshots. Never sends a prompt or asks the service to resume. */
export const ReconcileRequest = Schema.Struct({ run: RunId })

export type ReconcileRequest = typeof ReconcileRequest.Type

export const ReconcileReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("reconciled"), snapshot: ExecutionSnapshot }),
  Schema.Struct({
    result: Schema.Literal("unavailable"),
    reason: Schema.Literals(["run-not-found", "server-unavailable"]),
  }),
]).pipe(Schema.toTaggedUnion("result"))

export type ReconcileReply = typeof ReconcileReply.Type

export const GetReportRequest = Schema.Struct({
  run: RunId,
  submission: Schema.optional(SubmissionId),
  version: Schema.optional(PositiveInt),
})

export type GetReportRequest = typeof GetReportRequest.Type

export const GetReportReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("available"), report: Report }),
  Schema.Struct({ result: Schema.Literal("pending"), status: ReportStatus }),
  Schema.Struct({
    result: Schema.Literal("unavailable"),
    reason: Schema.Literals(["run-not-found", "no-submission", "not-ended", "construction-failed", "version-missing"]),
  }),
]).pipe(Schema.toTaggedUnion("result"))

export type GetReportReply = typeof GetReportReply.Type

// Observations for the character runtime -------------------------------------------------------------------------------

/** Whether the run's native activity goes on after this observation. */
export const Activity = Schema.Literals(["continuing", "suspended", "ended", "unknown"])

const ObservationBase = {
  id: ObservationId,
  revision: Revision,
  at: Timestamp,
  association: Schema.Struct({
    task: Schema.optional(TaskId),
    run: Schema.optional(RunId),
    submission: Schema.optional(SubmissionId),
    certainty: Schema.Literals(["exact", "ambiguous", "untracked"]),
  }),
  source: Schema.Struct({
    server: ServerId,
    session: SessionID,
    event: Schema.optional(Event.ID),
    seq: Schema.optional(NonNegativeInt),
  }),
  attribution: Attribution,
  activity: Activity,
}

/**
 * Incremental factual notifications for B, delivered through the coordinator. Snapshots stay authoritative; this is
 * not a journal. Reasoning and title generation never appear here.
 */
export const Observation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("commentary"),
    message: SessionMessage.ID,
    ordinal: NonNegativeInt,
    range: Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt }),
    phase: Schema.Literals(["partial", "final"]),
    content: Excerpt,
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    tool: NativeToolRef,
    name: Label,
    phase: Schema.Literals(["called", "progress", "succeeded", "failed"]),
    content: Schema.optional(Excerpt),
    error: Schema.optional(NativeError),
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("interaction"),
    interaction: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("permission"), request: Permission.ID }),
      Schema.Struct({ kind: Schema.Literals(["question", "form"]), form: Form.ID }),
    ]),
    status: InteractionStatus,
    summary: Excerpt,
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("execution"),
    change: Schema.Literals(["started", "suspended", "ended", "unknown"]),
    end: Schema.optional(EndReason),
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("connection"),
    change: Schema.Literals(["connected", "reconnecting", "disconnected", "unavailable"]),
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("recovery"),
    change: Schema.Literals(["restart-notice", "resumed", "reconciled", "gap"]),
    notice: Schema.optional(SessionMessage.ID),
    gap: Schema.optional(ObservationGap),
    ...ObservationBase,
  }),
  Schema.Struct({
    kind: Schema.Literal("report"),
    report: ReportId,
    version: PositiveInt,
    status: ReportStatus,
    ...ObservationBase,
  }),
]).pipe(Schema.toTaggedUnion("kind"))

export type Observation = typeof Observation.Type

// Live Ipc -----------------------------------------------------------------------------------------------------------

/**
 * Typed bridge between the KURISU window entry and its single main-side coordinator. Narrow operations only: the
 * renderer never gets arbitrary Electron execution or filesystem access.
 */
export const Kurisu = Ipc.define({
  id: "kurisu",
  methods: {
    /** The coordinator's current operating mode. */
    mode: { output: Schema.Literals(["chat", "agent"]) },
    /** Selects Conversation or Agent mode for future input. */
    setMode: { input: Schema.Literals(["chat", "agent"]) },
  },
})
