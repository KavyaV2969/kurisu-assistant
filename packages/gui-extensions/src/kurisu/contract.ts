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
import { CharacterSegment, Dialogue } from "./character/dialogue"
import { CharacterCapabilities } from "./character/capabilities"

export { CharacterCapabilities } from "./character/capabilities"

export { CharacterSegment, Dialogue } from "./character/dialogue"

// Execution contract shared by the KURISU interface (A), character runtime (B) and OpenCode bridge (C). Semantics,
// ownership and lifecycle rules are in docs/kurisu/execution-contract.md; native behaviour behind them is in
// docs/kurisu/execution-trace.md. Submission, interruption, reports, read operations and live events are callable.
// Permission and question decisions stay in the native OpenCode UI: nothing here answers them.

/**
 * Size bounds, in UTF-16 code units for text and entries for lists. Field bounds alone do not keep a payload small (32
 * full context entries of three-byte characters exceed 1.5 MB), so every top-level payload also checks its encoded
 * UTF-8 JSON against `payloadBytes`, the 1 MiB IPC limit. Oversized input is rejected, never truncated; bulk output
 * stays in native history and travels as references plus a bounded excerpt.
 */
export const ExecutionLimits = {
  payloadBytes: 1_048_576,
  instruction: 32_768,
  contextText: 16_384,
  contextEntries: 32,
  excerpt: 4_096,
  label: 512,
  location: 4_096,
  list: 256,
  activityPage: 64,
} as const

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max))

const Label = Schema.NonEmptyString.check(Schema.isMaxLength(ExecutionLimits.label))

const List = <S extends Schema.Top>(item: S) => Schema.Array(item).check(Schema.isMaxLength(ExecutionLimits.list))

// Every schema here encodes to the same JSON as its decoded value (no transformations), so measuring the value is
// measuring the wire payload.
const fitsPayload = <T>(value: T) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength <= ExecutionLimits.payloadBytes

const WithinPayload = Schema.makeFilter(fitsPayload, {
  expected: `at most ${ExecutionLimits.payloadBytes} bytes of UTF-8 JSON`,
})

const Prefixed = (prefix: string) => Schema.String.check(Schema.isStartingWith(prefix), Schema.isMaxLength(64))

/** Epoch milliseconds on the KURISU main process clock. */
export const Timestamp = NonNegativeInt

// Character configuration (B1/B2) ------------------------------------------------------------------------------------
/** A stable desktop-wide identity for one submitted action, kept across retries of that action. */
export const SubmissionKey = Schema.NonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("Kurisu.SubmissionKey"),
)

export type SubmissionKey = typeof SubmissionKey.Type

export const CharacterPackRef = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  version: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
})

export type CharacterPackRef = typeof CharacterPackRef.Type

export const CharacterProviderConfig = Schema.Struct({
  providerID: Schema.String.check(Schema.isMaxLength(128)),
  modelID: Schema.String.check(Schema.isMaxLength(256)),
  pack: CharacterPackRef,
  revision: NonNegativeInt,
})

export type CharacterProviderConfig = typeof CharacterProviderConfig.Type

// Character conversation (B3) ---------------------------------------------------------------------------------------
/** The durable lifecycle of one chat request. Only `complete` has validated dialogue. */
export const CharacterRequestStatus = Schema.Literals(["pending", "complete", "failed", "cancelled", "interrupted"])

export type CharacterRequestStatus = typeof CharacterRequestStatus.Type

/**
 * A stable, typed reason a chat request is refused or does not complete. The renderer translates these; no provider
 * message, prompt or credential travels in a reason.
 */
export const CharacterFailure = Schema.Literals([
  "not-configured",
  "pack-unavailable",
  "provider-unavailable",
  "provider-error",
  "timeout",
  "cancelled",
  "interrupted",
  "busy",
  "request-conflict",
  "unknown-conversation",
  "unknown-message",
  "empty-input",
  "history-full",
  "storage-failure",
  "store-unreadable",
  "input-too-large",
  "invalid-output",
  "limit-reached",
])

export type CharacterFailure = typeof CharacterFailure.Type

/** At most this many conversations and messages per conversation are kept. */
export const CHARACTER_CONVERSATIONS = 64

/** At most this many messages per conversation are kept. */
export const CHARACTER_MESSAGES = 256

/** At most this many preferences, reported facts and report references are kept, per kind. */
export const CHARACTER_MEMORY_PER_KIND = 24

/** At most this many memory records are kept in total, across every kind. */
export const CHARACTER_MEMORY_RECORDS = 64

/** One memory record's text bound, in UTF-16 code units. */
export const CHARACTER_MEMORY_TEXT = 512

/** A pinned report reference older than this is stale even when no newer version is known, ms. */
export const CHARACTER_MEMORY_STALE_MS = 7 * 24 * 60 * 60 * 1_000

/**
 * One stored message. A request is a user message carrying `requestKey`, `requestId` and the configuration snapshot it
 * was admitted under, followed by one character message with the same `requestId`. Legacy B1 text is retained as
 * `legacy` history and never replayed as validated dialogue.
 */
export const CharacterMessage = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  role: Schema.Literals(["user", "character"]),
  createdAt: Timestamp,
  status: CharacterRequestStatus,
  text: Schema.optional(Text(ExecutionLimits.contextText)),
  segments: Schema.optional(Schema.Array(CharacterSegment).check(Schema.isMaxLength(8))),
  requestId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(64))),
  requestKey: Schema.optional(SubmissionKey),
  config: Schema.optional(CharacterProviderConfig),
  reason: Schema.optional(CharacterFailure),
  legacy: Schema.optional(Schema.Boolean),
})

export type CharacterMessage = typeof CharacterMessage.Type

export const CharacterConversation = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  title: Schema.optional(Text(ExecutionLimits.label)),
  messages: Schema.Array(CharacterMessage).check(Schema.isMaxLength(CHARACTER_MESSAGES)),
  updatedAt: Timestamp,
})

export type CharacterConversation = typeof CharacterConversation.Type

/**
 * The versioned durable store. The store itself holds raw JSON so an envelope this build cannot read is preserved
 * instead of decoding as an empty conversation list. `activeConversationId` may name a missing conversation after a
 * partial edit; readers treat that as no selection.
 */
export const CharacterStore = Schema.Struct({
  version: Schema.Literal(2),
  conversations: Schema.Array(CharacterConversation).check(Schema.isMaxLength(CHARACTER_CONVERSATIONS)),
  activeConversationId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
})

export type CharacterStore = typeof CharacterStore.Type

/** A bounded conversation summary; message bodies are read through `getCharacterConversation`. */
export const CharacterConversationSummary = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  title: Schema.optional(Text(ExecutionLimits.label)),
  updatedAt: Timestamp,
  messageCount: NonNegativeInt,
  pending: Schema.Boolean,
})

export type CharacterConversationSummary = typeof CharacterConversationSummary.Type

/** Bounded text with an explicit completeness flag; `total` is the full length when known. */
export const Excerpt = Schema.Struct({
  text: Text(ExecutionLimits.excerpt),
  complete: Schema.Boolean,
  total: Schema.optional(NonNegativeInt),
})

export type Excerpt = typeof Excerpt.Type

// Identities ---------------------------------------------------------------------------------------------------------

/** A stable desktop-wide identity for one control action, retained across retries. */
export const OperationKey = Schema.NonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("Kurisu.OperationKey"),
)

export type OperationKey = typeof OperationKey.Type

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

/** Overrides for future tasks. Omitted selections inherit the chosen project's configuration. */
export const AgentPreferences = Schema.Struct({
  workspace: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(4096))),
  target: Schema.Literals(["continue", "new"]),
  agent: Schema.optional(RunConfiguration.fields.agent.check(Schema.isMinLength(1))),
  model: Schema.optional(RunConfiguration.fields.model),
  permissions: Schema.Literals(["ask", "project"]),
  revision: NonNegativeInt,
})

export type AgentPreferences = typeof AgentPreferences.Type

export const AgentPreferenceFailure = Schema.Literals([
  "store-unreadable",
  "stale-revision",
  "invalid-workspace",
  "invalid-agent",
  "invalid-model",
  "unavailable",
  "storage-failure",
])

export const AgentChoices = Schema.Struct({
  workspace: Schema.String,
  projects: Schema.Array(Schema.Struct({ directory: Schema.String, name: Schema.String })),
  agents: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  models: Schema.Array(
    Schema.Struct({
      providerID: Schema.String,
      id: Schema.String,
      name: Schema.String,
      variants: Schema.Array(Schema.String),
    }),
  ),
  defaults: Schema.Struct({ agent: Schema.String, model: Schema.optional(RunConfiguration.fields.model) }),
})

export type AgentChoices = typeof AgentChoices.Type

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

export const SubmitRequest = Schema.Union([NewRunRequest, ContinueRunRequest])
  .pipe(Schema.toTaggedUnion("kind"))
  .check(WithinPayload)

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
  // `unknown`: recovered from an idle marker, which records that the period was interrupted but not why.
  Schema.Struct({
    kind: Schema.Literal("interrupted"),
    by: Schema.Literals(["user", "inactivity", "superseded", "unknown"]),
  }),
  Schema.Struct({ kind: Schema.Literal("error"), error: NativeError }),
  Schema.Struct({ kind: Schema.Literal("unknown") }),
]).pipe(Schema.toTaggedUnion("kind"))

export type EndReason = typeof EndReason.Type

const ExecutionPhase = Schema.Literals(["not-started", "starting", "running", "suspended", "ended"])

/**
 * The run session's native activity. `not-started` is a prepared session no KURISU submission has run in yet; `starting`
 * is a dispatched submission whose native activity has not been observed. `suspended` is a native `interrupted(shutdown)` or a lost process: the service may
 * resume it at its next start without KURISU acting. `unknown` keeps the last observed phase and when it was seen.
 */
export const Execution = Schema.Union([
  Schema.Struct({ state: Schema.Literal("not-started"), lastObservedAt: Timestamp }),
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

/** Configuration fields that can differ between a run's request and its native session. */
export const ConfigurationField = Schema.Literals(["workspace", "agent", "model", "permissions"])

export type ConfigurationField = typeof ConfigurationField.Type

/**
 * Whether the run's native session association is usable. Separate from execution: `ready` means an explicitly
 * configured session was created or found and verified, not that anything ran or that a prompt may be sent.
 * - `prepared`: identities persisted, no creation outstanding (never attempted, or the session proved not to exist).
 * - `creating`: creation intent persisted; the create call is in flight or its outcome is not yet known.
 * - `uncertain`: the outcome of creation or verification is unknown; reconcile read-only before any retry.
 * - `blocked`: the association must not be used until a person decides; nothing repairs it automatically.
 */
export const Preparation = Schema.Union([
  Schema.Struct({ state: Schema.Literal("prepared"), at: Timestamp }),
  Schema.Struct({ state: Schema.Literal("creating"), at: Timestamp, attempt: PositiveInt }),
  Schema.Struct({ state: Schema.Literal("ready"), at: Timestamp }),
  Schema.Struct({
    state: Schema.Literal("uncertain"),
    at: Timestamp,
    reason: Schema.Literals(["acknowledgement-lost", "verification-unavailable", "recording-failed"]),
  }),
  Schema.Struct({
    state: Schema.Literal("blocked"),
    at: Timestamp,
    reason: Schema.Literals([
      "missing-session",
      "divergent-configuration",
      "identity-changed",
      "external-activity",
      "creation-rejected",
    ]),
    divergent: Schema.optional(List(ConfigurationField)),
  }),
]).pipe(Schema.toTaggedUnion("state"))

export type Preparation = typeof Preparation.Type

/** KURISU's connection to the run's server. */
export const Connection = Schema.Struct({
  state: Schema.Literals(["unavailable", "connected", "reconnecting", "disconnected"]),
  since: Timestamp,
  lastConnectedAt: Schema.optional(Timestamp),
})

export type Connection = typeof Connection.Type

/**
 * One stop action for one submission: what KURISU recorded, what the service acknowledged and what was later observed.
 * The three are independent facts.
 * - `acknowledgement.pending`: recorded; the native request is in flight or about to start.
 * - `acknowledgement.acknowledged`: the service answered. `interrupted: false` is an idle no-op, not proof that work
 *   stopped; `true` is not proof that it ended either: the ending is observed separately.
 * - `acknowledgement.not-sent`: the target changed (another generation, configuration or submission) or the endpoint
 *   disappeared before the request started; nothing native was asked.
 * - `acknowledgement.unknown`: `connection-lost` means the request may have reached the service; `rejected` is a
 *   declared refusal.
 * - `residual`: work KURISU knows may continue (`known`), none it knows of (`none-known`, which never means every
 *   process stopped), or not inspectable.
 */
export const Interruption = Schema.Struct({
  operationKey: OperationKey,
  submission: SubmissionId,
  requestedAt: Timestamp,
  acknowledgement: Schema.Union([
    Schema.Struct({ state: Schema.Literal("pending") }),
    Schema.Struct({ state: Schema.Literal("acknowledged"), at: Timestamp, interrupted: Schema.Boolean }),
    Schema.Struct({
      state: Schema.Literal("not-sent"),
      at: Timestamp,
      reason: Schema.Literals(["target-changed", "endpoint-unavailable"]),
    }),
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
    "commentary",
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

/**
 * The latest submission of a run and its native prompt identity. `end` is the native busy period's end observed after
 * delivery (never objective success); `released` is when the submission stopped holding the active slot.
 */
export const SubmissionState = Schema.Struct({
  id: SubmissionId,
  key: SubmissionKey,
  prompt: SessionMessage.ID,
  admission: Admission,
  delivery: Delivery,
  end: Schema.optional(
    Schema.Struct({ at: Timestamp, end: EndReason, source: FactSource, ref: Schema.optional(NativeEventRef) }),
  ),
  released: Schema.optional(Timestamp),
})

export type SubmissionState = typeof SubmissionState.Type

/** The configuration last observed on the native session, and how it differs from the request. */
export const ObservedConfiguration = Schema.Struct({
  at: Timestamp,
  workspace: Schema.optional(AbsolutePath),
  agent: Schema.optional(Agent.ID),
  model: Schema.optional(Model.Ref),
  permissions: Schema.optional(Permission.Ruleset),
  divergent: List(ConfigurationField),
})

export type ObservedConfiguration = typeof ObservedConfiguration.Type

/**
 * Why a read, reconciliation or observation of a run could not be served. `session-not-tracked` is a session that is
 * not the run's own and not a verified descendant of it.
 */
export const ReadFailure = Schema.Literals([
  "run-not-found",
  "store-invalid",
  "endpoint-unavailable",
  "authentication-failed",
  "unreachable",
  "unsupported-response",
  "session-not-tracked",
])

export type ReadFailure = typeof ReadFailure.Type

/**
 * Why a submission may not be dispatched to the run now, although the run may be observed.
 * - `not-ready`: the stream is not connected or the run was not reconciled on the current connection.
 * - `preparation`: the association is not `ready`.
 * - `submission-unresolved`: another submission of the run has not settled.
 * - `native-busy`: the session or a tracked child is active, or the session is not known to be idle.
 * - `pending-input`: the native inbox holds input.
 * - `interaction-pending`: a permission, question or form waits.
 * - `recording-failed`: KURISU could not record or represent control state.
 * - `staged-revert`: a native revert is staged; admitting a prompt would commit it.
 * - `inspection-incomplete`: tracked children exceeded the inspection limit.
 */
export const WithheldReason = Schema.Literals([
  "not-ready",
  "preparation",
  "submission-unresolved",
  "native-busy",
  "pending-input",
  "interaction-pending",
  "recording-failed",
  "staged-revert",
  "inspection-incomplete",
])

export type WithheldReason = typeof WithheldReason.Type

/**
 * How far KURISU's view of the run can be trusted now.
 * - `readiness`: `ready` only while the run's server stream is connected and the run was reconciled on that
 *   connection. It is about observation; `eligibility` says whether a submission may be dispatched.
 * - `reconciliation`: the last snapshot refresh. `stale` means live events or a configuration change arrived during it
 *   and another is due.
 * - `origin`: who started the activity observed in the run's sessions. `managed`: activity of a delivered KURISU
 *   submission. `uncertain`: activity while a dispatched submission was not yet known to be delivered. `external`:
 *   anything else; it is never relabelled.
 * - `pendingInput`: native inbox items of the run's session.
 * - `failure`: KURISU could not record or represent control state; readiness stays off until a later reconciliation.
 */
export const ObservationStatus = Schema.Struct({
  readiness: Schema.Literals(["not-ready", "ready"]),
  reconciliation: Schema.Union([
    Schema.Struct({ state: Schema.Literal("never") }),
    Schema.Struct({ state: Schema.Literal("running"), since: Timestamp }),
    Schema.Struct({ state: Schema.Literal("current"), at: Timestamp }),
    Schema.Struct({ state: Schema.Literal("stale"), since: Timestamp }),
    Schema.Struct({ state: Schema.Literal("failed"), at: Timestamp, error: ReadFailure }),
  ]).pipe(Schema.toTaggedUnion("state")),
  origin: Schema.Literals(["none", "managed", "uncertain", "external"]),
  pendingInput: NonNegativeInt,
  failure: Schema.optional(Schema.Literals(["recording-failed", "unrepresentable"])),
  eligibility: Schema.Union([
    Schema.Struct({ state: Schema.Literal("eligible") }),
    Schema.Struct({ state: Schema.Literal("withheld"), reason: WithheldReason }),
  ]).pipe(Schema.toTaggedUnion("state")),
})

export type ObservationStatus = typeof ObservationStatus.Type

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
  preparation: Preparation,
  submission: Schema.optional(SubmissionState),
  execution: Execution,
  connection: Connection,
  observation: ObservationStatus,
  interruption: Schema.optional(Interruption),
  interactions: List(Interaction),
  /** Every interaction KURISU tracks for the run; more than `interactions` holds when the list was bounded. */
  interactionTotal: NonNegativeInt,
  report: ReportStatus,
  gaps: List(ObservationGap),
  assessment: Assessment,
}).check(WithinPayload)

export type ExecutionSnapshot = typeof ExecutionSnapshot.Type

// Report -------------------------------------------------------------------------------------------------------------

export const ToolOutcome = Schema.Struct({
  ref: NativeToolRef,
  name: Label,
  status: Schema.Literals(["succeeded", "failed", "declined", "interrupted", "unknown"]),
  error: Schema.optional(NativeError),
  excerpt: Schema.optional(Excerpt),
  attribution: Attribution,
  /**
   * Native shell metadata this client understands, and nothing parsed from output. A zero exit status is a command
   * outcome, not objective verification. `background`: the command was moved to the background; its later state is
   * only known from a native completion notice.
   */
  shell: Schema.optional(
    Schema.Struct({
      exit: Schema.optional(Schema.Number),
      signal: Schema.optional(Text(ExecutionLimits.label)),
      truncated: Schema.optional(Schema.Boolean),
      timeout: Schema.optional(Schema.Boolean),
      background: Schema.optional(Schema.Boolean),
    }),
  ),
})

export type ToolOutcome = typeof ToolOutcome.Type

/**
 * A native change record: an assistant step's snapshot references and the files it reports. `unattributed` changes may
 * include user or external edits.
 */
export const ChangeRef = Schema.Struct({
  step: NativeMessageRef,
  files: List(RelativePath),
  complete: Schema.Boolean,
  attribution: Schema.Literals(["agent-step", "unattributed"]),
  snapshot: Schema.optional(
    Schema.Struct({
      start: Schema.optional(Text(ExecutionLimits.label)),
      end: Schema.optional(Text(ExecutionLimits.label)),
    }),
  ),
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
      /** The exact native request, for A's handoff to the native UI. */
      interaction: Schema.optional(
        Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("permission"),
            server: ServerId,
            session: SessionID,
            request: Permission.ID,
          }),
          Schema.Struct({
            kind: Schema.Literals(["question", "form"]),
            server: ServerId,
            session: SessionID,
            form: Form.ID,
          }),
        ]),
      ),
    }),
  ),
  residual: Schema.Struct({
    state: Schema.Literals(["none-known", "known", "unknown"]),
    items: List(Text(ExecutionLimits.label)),
  }),
  gaps: List(ObservationGap),
  complete: Schema.Boolean,
  assessment: Assessment,
}).check(WithinPayload)

export type Report = typeof Report.Type

// Character memory ---------------------------------------------------------------------------------------------------

/** The one bounded memory record id, shared by every kind. */
const MemoryId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))

/**
 * Where a memory record applies. `global` applies everywhere; `pack` to one character pack version; `conversation`
 * to one stored conversation. A narrower scope is selected before a wider one when a prompt is assembled.
 */
export const MemoryScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("global") }),
  Schema.Struct({ kind: Schema.Literal("pack"), pack: CharacterPackRef }),
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  }),
]).pipe(Schema.toTaggedUnion("kind"))

export type MemoryScope = typeof MemoryScope.Type

/** How a preference was supplied. A chat-derived preference is always confirmed by the user before it is stored. */
export const PreferenceSource = Schema.Literals(["user-entered", "user-confirmed-from-chat"])

export type PreferenceSource = typeof PreferenceSource.Type

/** A user-stated preference. It is not a fact about execution and never authorizes an action. */
export const CharacterPreference = Schema.Struct({
  id: MemoryId,
  kind: Schema.Literal("preference"),
  text: Text(CHARACTER_MEMORY_TEXT),
  source: PreferenceSource,
  scope: MemoryScope,
  createdAt: Timestamp,
  updatedAt: Timestamp,
})

export type CharacterPreference = typeof CharacterPreference.Type

/** Something the user reported. It remains labelled "user reported", never verified machine state. */
export const CharacterReportedFact = Schema.Struct({
  id: MemoryId,
  kind: Schema.Literal("reported-fact"),
  text: Text(CHARACTER_MEMORY_TEXT),
  scope: MemoryScope,
  createdAt: Timestamp,
  updatedAt: Timestamp,
})

export type CharacterReportedFact = typeof CharacterReportedFact.Type

/** The verification limits copied verbatim from one exact report version; a reference is never re-summarised. */
export const ReportLimits = Schema.Struct({
  complete: Report.fields.complete,
  verification: Report.fields.verification,
  outstanding: Report.fields.outstanding,
  residual: Report.fields.residual,
  gaps: Report.fields.gaps,
  assessment: Report.fields.assessment,
})

export type ReportLimits = typeof ReportLimits.Type

/** A user-selected report version, kept with its exact identity and limits for labelled context. */
export const CharacterReportReference = Schema.Struct({
  id: MemoryId,
  kind: Schema.Literal("report-reference"),
  scope: MemoryScope,
  run: RunId,
  submission: SubmissionId,
  report: ReportId,
  version: PositiveInt,
  capturedAt: Timestamp,
  limits: ReportLimits,
  createdAt: Timestamp,
  updatedAt: Timestamp,
})

export type CharacterReportReference = typeof CharacterReportReference.Type

/** One memory record. The three kinds stay distinct by type and are never merged into a single text store. */
export const CharacterMemoryRecord = Schema.Union([
  CharacterPreference,
  CharacterReportedFact,
  CharacterReportReference,
]).pipe(Schema.toTaggedUnion("kind"))

export type CharacterMemoryRecord = typeof CharacterMemoryRecord.Type

/**
 * The versioned memory envelope. The store holds raw JSON, so an envelope this build cannot read is preserved rather
 * than replaced by the store's initial-value fallback. There is no database, search index or vector store.
 */
export const CharacterMemoryStore = Schema.Struct({
  version: Schema.Literal(1),
  records: Schema.Array(CharacterMemoryRecord).check(Schema.isMaxLength(CHARACTER_MEMORY_RECORDS)),
})

export type CharacterMemoryStore = typeof CharacterMemoryStore.Type

/** A bounded reason a memory read or write is refused. It never carries record text or provider detail. */
export const CharacterMemoryFailure = Schema.Literals([
  "store-unreadable",
  "storage-failure",
  "unknown-record",
  "unknown-conversation",
  "report-unavailable",
  "input-too-large",
])

export type CharacterMemoryFailure = typeof CharacterMemoryFailure.Type

/** Reads every memory record, or one kind. Bodies stay bounded by the record schemas. */
export const ListCharacterMemoryRequest = Schema.Struct({
  kind: Schema.optional(Schema.Literals(["preference", "reported-fact", "report-reference"])),
}).check(WithinPayload)

export type ListCharacterMemoryRequest = typeof ListCharacterMemoryRequest.Type

export const ListCharacterMemoryReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    records: Schema.Array(CharacterMemoryRecord),
    /** A write failed earlier in this instance; edits are refused until the next successful write. */
    degraded: Schema.optional(Schema.Literal("storage-failure")),
  }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type ListCharacterMemoryReply = typeof ListCharacterMemoryReply.Type

/** Creates or replaces one user-stated preference. The model never supplies this record. */
export const UpsertCharacterPreferenceRequest = Schema.Struct({
  id: Schema.optional(MemoryId),
  text: Text(CHARACTER_MEMORY_TEXT),
  source: PreferenceSource,
  scope: MemoryScope,
}).check(WithinPayload)

export type UpsertCharacterPreferenceRequest = typeof UpsertCharacterPreferenceRequest.Type

export const UpsertCharacterPreferenceReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("saved"), record: CharacterPreference }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type UpsertCharacterPreferenceReply = typeof UpsertCharacterPreferenceReply.Type

/** Creates or replaces one user-reported fact. It is stored and shown as reported, never verified. */
export const RememberCharacterFactRequest = Schema.Struct({
  id: Schema.optional(MemoryId),
  text: Text(CHARACTER_MEMORY_TEXT),
  scope: MemoryScope,
}).check(WithinPayload)

export type RememberCharacterFactRequest = typeof RememberCharacterFactRequest.Type

export const RememberCharacterFactReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("saved"), record: CharacterReportedFact }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type RememberCharacterFactReply = typeof RememberCharacterFactReply.Type

/** Deletes one record by id. Only an explicit user action reaches this operation. */
export const DeleteCharacterMemoryRequest = Schema.Struct({ id: MemoryId }).check(WithinPayload)

export type DeleteCharacterMemoryRequest = typeof DeleteCharacterMemoryRequest.Type

export const DeleteCharacterMemoryReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("deleted") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type DeleteCharacterMemoryReply = typeof DeleteCharacterMemoryReply.Type

/** Pins one exact user-selected report version; the limits are copied from that version, not re-summarised. */
export const PinCharacterReportRequest = Schema.Struct({
  run: RunId,
  submission: SubmissionId,
  report: ReportId,
  version: PositiveInt,
  scope: Schema.optional(MemoryScope),
}).check(WithinPayload)

export type PinCharacterReportRequest = typeof PinCharacterReportRequest.Type

export const PinCharacterReportReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("pinned"), record: CharacterReportReference }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type PinCharacterReportReply = typeof PinCharacterReportReply.Type

export const UnpinCharacterReportRequest = Schema.Struct({ id: MemoryId }).check(WithinPayload)

export type UnpinCharacterReportRequest = typeof UnpinCharacterReportRequest.Type

export const UnpinCharacterReportReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("unpinned") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterMemoryFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type UnpinCharacterReportReply = typeof UnpinCharacterReportReply.Type

// Operation payloads -------------------------------------------------------------------------------------------------

/**
 * Reasons a submission is refused before anything is recorded or sent. `store-invalid`: the reference store cannot be
 * read. `observation-unavailable`: the run's facts cannot be established. `missing-session`: the run's confirmed session
 * is gone. `staged-revert`: a native revert is staged. `interaction-pending`: the run waits for a permission, question or
 * form. `external-activity`: work KURISU did not submit was observed in the run.
 */
export const SubmitRejection = Schema.Literals([
  "not-agent-mode",
  "slot-busy",
  "execution-unknown",
  "key-conflict",
  "run-not-found",
  "run-diverged",
  "server-unavailable",
  "recording-failed",
  "store-invalid",
  "observation-unavailable",
  "missing-session",
  "staged-revert",
  "interaction-pending",
  "external-activity",
])

export type SubmitRejection = typeof SubmitRejection.Type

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
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type SubmitReply = typeof SubmitReply.Type

/**
 * Stop the run's current submission. `submission` is the submission the stop action was shown for, so a stale action
 * cannot reach a later continuation; `operationKey` identifies the action across retries.
 */
export const InterruptRequest = Schema.Struct({
  run: RunId,
  submission: SubmissionId,
  operationKey: OperationKey,
}).check(WithinPayload)

export type InterruptRequest = typeof InterruptRequest.Type

/**
 * Why a stop action is refused before anything is recorded. `stale-target`: the submission is not the run's latest.
 * `not-active`: the submission has no observed native busy period to stop (not yet delivered, ended or settled).
 * `unavailable`: the run is not connected and reconciled, or its activity is not exclusively KURISU's.
 * `key-conflict`: the operation key was used for another target.
 */
export const InterruptRejection = Schema.Literals([
  "run-not-found",
  "not-active",
  "stale-target",
  "unavailable",
  "recording-failed",
  "store-invalid",
  "key-conflict",
])

export type InterruptRejection = typeof InterruptRejection.Type

/**
 * `recorded` carries the interruption as known when the reply was sent; acknowledgement and ending arrive by snapshot.
 * `duplicate` is true when the operation key resolved to the original record; nothing is sent again.
 */
export const InterruptReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("recorded"), interruption: Interruption, duplicate: Schema.Boolean }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: InterruptRejection }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type InterruptReply = typeof InterruptReply.Type

/**
 * The user's answer to one pending request, given in KURISU instead of OpenCode's own prompt. A permission takes one of
 * OpenCode's decisions; a question takes the chosen option values by question key, or is dismissed unanswered.
 */
export const AnswerInteractionRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("permission"),
    server: ServerId,
    session: SessionID,
    request: Permission.ID,
    decision: Schema.Literals(["once", "always", "reject"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("question"),
    server: ServerId,
    session: SessionID,
    form: Form.ID,
    answer: Form.Answer,
  }),
  Schema.Struct({ kind: Schema.Literal("dismiss"), server: ServerId, session: SessionID, form: Form.ID }),
]).pipe(Schema.toTaggedUnion("kind"))

export type AnswerInteractionRequest = typeof AnswerInteractionRequest.Type

/**
 * - `answered`: the server took the answer; the request leaves the task card with the next snapshot.
 * - `gone`: the server no longer has that request, usually because it was already answered elsewhere.
 * - `unavailable`: the server did not answer; nothing is known to have changed.
 */
export const AnswerInteractionReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("answered") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: Schema.Literals(["gone", "unavailable"]) }),
]).pipe(Schema.toTaggedUnion("result"))

export type AnswerInteractionReply = typeof AnswerInteractionReply.Type

/** Refresh one run's facts from native snapshots. Never sends a prompt or asks the service to resume. */
export const ReconcileRequest = Schema.Struct({ run: RunId }).check(WithinPayload)

export type ReconcileRequest = typeof ReconcileRequest.Type

export const ReconcileReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("reconciled"), snapshot: ExecutionSnapshot }),
  Schema.Struct({
    result: Schema.Literal("unavailable"),
    reason: ReadFailure,
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type ReconcileReply = typeof ReconcileReply.Type

/** A submission's report (the run's latest by default); `version` asks for an exact earlier version. */
export const GetReportRequest = Schema.Struct({
  run: RunId,
  submission: Schema.optional(SubmissionId),
  version: Schema.optional(PositiveInt),
}).check(WithinPayload)

export type GetReportRequest = typeof GetReportRequest.Type

/**
 * Never waits for execution. `pending` carries construction status. `not-ended`: no ending or suspension was observed
 * yet. `version-missing`: that exact version cannot be reproduced (bodies are rebuilt from native history after a
 * reload, and a different body is never returned under an old version). `unavailable`: native history could not be
 * read now.
 */
export const GetReportReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("available"), report: Report }),
  Schema.Struct({ result: Schema.Literal("pending"), status: ReportStatus }),
  Schema.Struct({
    result: Schema.Literal("unavailable"),
    reason: Schema.Literals([
      "run-not-found",
      "no-submission",
      "not-ended",
      "construction-failed",
      "version-missing",
      "store-invalid",
      "unavailable",
      "recording-failed",
    ]),
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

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
  /**
   * `live`: observed as it happened, the only kind delivered as an `observation` event or to B. `recovered`: read
   * back from native history (activity pages), never narrated as new.
   */
  delivery: Schema.Literals(["live", "recovered"]),
  /**
   * Who started the activity: `kurisu` when native delivery or history order ties it to a KURISU submission
   * (`association.submission` then names it), `unknown` when that cannot be established, `external` otherwise.
   */
  origin: Schema.Literals(["kurisu", "external", "unknown"]),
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
    /** Recognised native command or path only; never arbitrary tool input or file content. */
    summary: Schema.optional(Schema.Struct({ ...Excerpt.fields, text: Text(ExecutionLimits.label) })),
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
])
  .pipe(Schema.toTaggedUnion("kind"))
  .check(WithinPayload)

export type Observation = typeof Observation.Type

// Read operations ---------------------------------------------------------------------------------------------------

export const RunSummary = Schema.Struct({
  task: TaskId,
  run: RunId,
  server: ServerId,
  session: SessionID,
  created: Timestamp,
  preparation: Preparation,
})

export type RunSummary = typeof RunSummary.Type

/** `cursor` is the last run of the previous page. */
export const ListRunsRequest = Schema.Struct({ cursor: Schema.optional(RunId) }).check(WithinPayload)

export type ListRunsRequest = typeof ListRunsRequest.Type

export const ListRunsReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    runs: Schema.Array(RunSummary).check(Schema.isMaxLength(ExecutionLimits.activityPage)),
    next: Schema.optional(RunId),
  }),
  Schema.Struct({ result: Schema.Literal("failed"), error: ReadFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type ListRunsReply = typeof ListRunsReply.Type

export const GetExecutionRequest = Schema.Struct({ run: RunId }).check(WithinPayload)

export type GetExecutionRequest = typeof GetExecutionRequest.Type

/** The cached snapshot, with its uncertainty. Never contacts the service. */
export const GetExecutionReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("available"), snapshot: ExecutionSnapshot }),
  Schema.Struct({ result: Schema.Literal("failed"), error: ReadFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type GetExecutionReply = typeof GetExecutionReply.Type

/** A page of native history for the run's session or a verified descendant. `cursor` is the native page cursor. */
export const GetActivityRequest = Schema.Struct({
  run: RunId,
  session: Schema.optional(SessionID),
  cursor: Schema.optional(Text(ExecutionLimits.label)),
}).check(WithinPayload)

export type GetActivityRequest = typeof GetActivityRequest.Type

/**
 * Recovered commentary and tool activity, oldest first, at most `activityPage` items. `omitted` counts items left out to
 * stay within bounds; `complete` is false when items were omitted or an excerpt was shortened. `next` continues to older
 * history.
 */
export const ActivityPage = Schema.Struct({
  run: RunId,
  session: SessionID,
  items: Schema.Array(Observation).check(Schema.isMaxLength(ExecutionLimits.activityPage)),
  omitted: NonNegativeInt,
  complete: Schema.Boolean,
  next: Schema.optional(Text(ExecutionLimits.label)),
})

export type ActivityPage = typeof ActivityPage.Type

export const GetActivityReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("available"), page: ActivityPage }),
  Schema.Struct({ result: Schema.Literal("failed"), error: ReadFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type GetActivityReply = typeof GetActivityReply.Type

// Service inspection --------------------------------------------------------------------------------------------------

export const InspectServerRequest = Schema.Struct({ server: ServerId }).check(WithinPayload)

export type InspectServerRequest = typeof InspectServerRequest.Type

/**
 * Why inspection failed. `endpoint-unavailable`: the app knows no endpoint for that server id (nothing else is tried);
 * `authentication-failed`: the service refused the credential; `unreachable`: no usable answer (connection, timeout,
 * starting service); `unsupported-response`: the service answered with a status or body this client cannot use.
 */
export const InspectFailure = Schema.Literals([
  "endpoint-unavailable",
  "authentication-failed",
  "unreachable",
  "unsupported-response",
])

export type InspectFailure = typeof InspectFailure.Type

/**
 * One read of the selected service. `available` proves that `server.info` worked with the current endpoint, not that
 * every later execution capability will. Never carries credentials, request objects or native error causes.
 */
export const InspectServerReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    server: ServerId,
    at: Timestamp,
    version: Label,
    local: Schema.Boolean,
  }),
  Schema.Struct({
    result: Schema.Literal("failed"),
    server: ServerId,
    at: Timestamp,
    error: InspectFailure,
    summary: Text(ExecutionLimits.label),
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type InspectServerReply = typeof InspectServerReply.Type

// Character packs (B2) ----------------------------------------------------------------------------------------------
export const CharacterPackSummary = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  version: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** False when the pack is listed but cannot be loaded: its manifest, paths or prompts are invalid. */
  available: Schema.Boolean,
  /** Expression ids the renderer may receive from this pack; unsupported ids never leave the runtime. */
  expressions: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
  /** The expression to use when the presentation has no art for a custom id. */
  fallbackExpression: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** Emoji stand-ins by declared expression id, shown as text when the expression has no usable art. */
  emoji: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16)),
    ),
  ),
  /** Prompt availability by mode. A missing live/final prompt makes only that narration mode unavailable. */
  promptReadiness: Schema.Struct({
    core: Schema.Boolean,
    chat: Schema.Boolean,
    live: Schema.Boolean,
    final: Schema.Boolean,
  }),
  /**
   * Whether declared art passes the bounded structural PNG preflight (signature, IHDR, IDAT, IEND and limits). This is
   * not a pixel decode; corrupt image data still selects fallback or placeholder in the renderer.
   */
  assetAvailability: Schema.Literals(["available", "placeholder"]),
})

export type CharacterPackSummary = typeof CharacterPackSummary.Type

export const ListCharacterPacksReply = Schema.Struct({
  packs: Schema.Array(CharacterPackSummary).check(Schema.isMaxLength(64)),
  /** The pack the character configuration currently selects, whether or not it is available. */
  selected: CharacterPackRef,
  /** True when discovery stopped before naming every pack under the effective roots. */
  truncated: Schema.Boolean,
})

export type ListCharacterPacksReply = typeof ListCharacterPacksReply.Type

export const SelectCharacterPackRequest = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** Pins one version; omitted when the id names a single pack. */
  version: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
}).check(WithinPayload)

export type SelectCharacterPackRequest = typeof SelectCharacterPackRequest.Type

/**
 * `selected` carries the configuration after the revision bump. `pack-not-found`: no discovered pack matches.
 * `pack-ambiguous`: several discovered packs match the id or the pinned id/version. `pack-invalid`: the pack failed
 * validation before anything was persisted.
 */
export const SelectCharacterPackReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("selected"), config: CharacterProviderConfig }),
  Schema.Struct({
    result: Schema.Literal("rejected"),
    reason: Schema.Literals(["pack-not-found", "pack-ambiguous", "pack-invalid"]),
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type SelectCharacterPackReply = typeof SelectCharacterPackReply.Type

/** A renderer asks for one declared expression of an identified pack, never for a path or URL. */
export const GetCharacterAssetRequest = Schema.Struct({
  pack: CharacterPackRef,
  expression: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
}).check(WithinPayload)

export type GetCharacterAssetRequest = typeof GetCharacterAssetRequest.Type

/**
 * `available` carries at most 512 KiB of PNG as base64, so base64 plus metadata stays below the 1 MiB IPC budget.
 * `unavailable` names the pack's fallback expression; the renderer shows that image or a text placeholder.
 */
export const GetCharacterAssetReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    mimeType: Schema.Literal("image/png"),
    data: Schema.String.check(Schema.isMaxLength(700_000)),
    bytes: NonNegativeInt,
    width: PositiveInt,
    height: PositiveInt,
  }),
  Schema.Struct({
    result: Schema.Literal("unavailable"),
    reason: Schema.Literals([
      "unknown-expression",
      "missing",
      "unreadable",
      "too-large",
      "too-large-dimensions",
      "unsupported-format",
      "pack-unavailable",
    ]),
    /**
     * The pack's declared fallback expression, when its metadata could be read. Absent when nothing is known about the
     * pack, so the renderer shows a text placeholder instead of inventing an expression the pack may not declare.
     */
    fallbackExpression: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type GetCharacterAssetReply = typeof GetCharacterAssetReply.Type

// Character chat (B3) -----------------------------------------------------------------------------------------------
/** The default page size for a conversation read. */
export const CHARACTER_PAGE = 16

export const SubmitCharacterChatRequest = Schema.Struct({
  requestKey: SubmissionKey,
  /** Omitted selects the active conversation, creating one only when none exists. */
  conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  text: Text(ExecutionLimits.contextText),
}).check(WithinPayload)

export type SubmitCharacterChatRequest = typeof SubmitCharacterChatRequest.Type

/**
 * `accepted` means this call reserved and dispatched the request. `joined` means an identical pending request already
 * owns the key, so nothing was sent again. `settled` returns the original durable outcome of that key; a failed,
 * cancelled or interrupted outcome is never reported as ready. `rejected` refuses before anything was recorded.
 */
export const SubmitCharacterChatReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("accepted"),
    requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
    conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    revision: NonNegativeInt,
  }),
  Schema.Struct({
    result: Schema.Literal("joined"),
    requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
    conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    revision: NonNegativeInt,
  }),
  Schema.Struct({
    result: Schema.Literal("settled"),
    requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
    conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    revision: NonNegativeInt,
    status: CharacterRequestStatus,
    reason: Schema.optional(CharacterFailure),
  }),
  Schema.Struct({
    result: Schema.Literal("rejected"),
    reason: CharacterFailure,
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type SubmitCharacterChatReply = typeof SubmitCharacterChatReply.Type

export const CreateCharacterConversationRequest = Schema.Struct({
  title: Schema.optional(Text(ExecutionLimits.label)),
}).check(WithinPayload)

export type CreateCharacterConversationRequest = typeof CreateCharacterConversationRequest.Type

export const CreateCharacterConversationReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("created"), conversation: Schema.String }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type CreateCharacterConversationReply = typeof CreateCharacterConversationReply.Type

export const SelectCharacterConversationRequest = Schema.Struct({
  conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
}).check(WithinPayload)

export type SelectCharacterConversationRequest = typeof SelectCharacterConversationRequest.Type

export const SelectCharacterConversationReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("selected") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type SelectCharacterConversationReply = typeof SelectCharacterConversationReply.Type

export const DeleteCharacterConversationRequest = SelectCharacterConversationRequest

export type DeleteCharacterConversationRequest = typeof DeleteCharacterConversationRequest.Type

export const DeleteCharacterConversationReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("deleted") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type DeleteCharacterConversationReply = typeof DeleteCharacterConversationReply.Type

/**
 * Reads one bounded page, oldest first. `before` is a message id: the page ends immediately before it. `next` is the
 * id to pass as `before` for the preceding page; `complete` is false when messages older than the page remain.
 */
export const GetCharacterConversationRequest = Schema.Struct({
  conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  before: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(64))),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(CHARACTER_MESSAGES))),
}).check(WithinPayload)

export type GetCharacterConversationRequest = typeof GetCharacterConversationRequest.Type

export const CharacterConversationPage = Schema.Struct({
  conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  messages: Schema.Array(CharacterMessage).check(Schema.isMaxLength(CHARACTER_MESSAGES)),
  next: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  complete: Schema.Boolean,
}).check(WithinPayload)

export type CharacterConversationPage = typeof CharacterConversationPage.Type

export const GetCharacterConversationReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    page: CharacterConversationPage,
    /**
     * Ownerless pending work was settled in this view but the write failed. The returned records are already
     * interrupted; a later write may still be needed, and other windows may lag until their next read.
     */
    degraded: Schema.optional(Schema.Literal("recovery-unwritten")),
  }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type GetCharacterConversationReply = typeof GetCharacterConversationReply.Type

export const ListCharacterConversationsReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("available"),
    conversations: Schema.Array(CharacterConversationSummary).check(Schema.isMaxLength(CHARACTER_CONVERSATIONS)),
    activeConversationId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
    /** See `GetCharacterConversationReply`: recovery could be seen but not written. */
    degraded: Schema.optional(Schema.Literal("recovery-unwritten")),
  }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type ListCharacterConversationsReply = typeof ListCharacterConversationsReply.Type

// Character generation (B3) ------------------------------------------------------------------------------------------
/** `interrupted` is the durable outcome of a request whose process ended before it settled; it is never auto-resumed. */
export const CharacterGenerationStatus = Schema.Literals([
  "generating",
  "ready",
  "unavailable",
  "cancelled",
  "failed",
  "interrupted",
])

export type CharacterGenerationStatus = typeof CharacterGenerationStatus.Type

export const CancelCharacterGenerationRequest = Schema.Struct({
  requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
}).check(WithinPayload)

export type CancelCharacterGenerationRequest = typeof CancelCharacterGenerationRequest.Type

/**
 * A chat send kept in main, durably and synchronously, until its admission reply is known. Main allocates the key
 * before any transport work, so a lost reply or a renderer reload can recover the exact identity instead of replacing
 * it. `conversation` is resolved and, when none existed, created before the record is written.
 */
export const PendingCharacterSend = Schema.Struct({
  requestKey: SubmissionKey,
  text: Text(ExecutionLimits.contextText),
  /** The explicit conversation target resolved before dispatch; absent only when none existed. */
  conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  /** The configuration revision the send was admitted under. */
  revision: NonNegativeInt,
})

export type PendingCharacterSend = typeof PendingCharacterSend.Type

/** Reserves one durable chat admission before dispatch; an unresolved record is returned rather than replaced. */
export const BeginCharacterSendRequest = Schema.Struct({
  text: Text(ExecutionLimits.contextText),
  /** Omitted selects the active conversation, creating one only when none exists. */
  conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
}).check(WithinPayload)

export type BeginCharacterSendRequest = typeof BeginCharacterSendRequest.Type

/**
 * `prepared` is a newly recorded admission. `pending` means an unresolved send already exists and was not replaced;
 * retry or discard it. `rejected` records nothing.
 */
export const BeginCharacterSendReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("prepared"), send: PendingCharacterSend }),
  Schema.Struct({ result: Schema.Literal("pending"), send: PendingCharacterSend }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: CharacterFailure }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type BeginCharacterSendReply = typeof BeginCharacterSendReply.Type

/** Identifies the one durable pending admission a settlement or discard applies to. */
export const CharacterSendKeyRequest = Schema.Struct({
  requestKey: SubmissionKey,
}).check(WithinPayload)

export type CharacterSendKeyRequest = typeof CharacterSendKeyRequest.Type

/**
 * Which KURISU view may start fresh reveal cues and sound, and which foreground work it presents. Main records the
 * calling window itself, so a view id is an identity for display decisions, never window authority. `mode` decides
 * whether character or execution presentation owns the foreground; `run`/`submission` identify the exact Agent work.
 */
export const CharacterPresentationTarget = Schema.Struct({
  view: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  mode: Schema.Literals(["chat", "agent"]),
  conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  run: Schema.optional(RunId),
  submission: Schema.optional(SubmissionId),
  visible: Schema.Boolean,
}).check(WithinPayload)

export type CharacterPresentationTarget = typeof CharacterPresentationTarget.Type

/** The current foreground owner and its typed target, if any. Every window compares `owner` with its own view id. */
export const CharacterPresentation = Schema.Struct({
  generation: NonNegativeInt,
  owner: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  mode: Schema.optional(Schema.Literals(["chat", "agent"])),
  conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  run: Schema.optional(RunId),
  submission: Schema.optional(SubmissionId),
})

export type CharacterPresentation = typeof CharacterPresentation.Type

/**
 * Why live narration has no current text. These are fixed, bounded classifications; they never contain prompt, source
 * or model text.
 */
export const NarrationReason = Schema.Literals([
  "no-commentary",
  "not-ready",
  "no-target",
  "superseded",
  "invalid-output",
  "provider-unavailable",
  "prompt-unavailable",
  "source-unavailable",
  "source-pending",
  "timeout",
  "cancelled",
  "budget",
  "contended",
  "disconnected",
  "interaction-pending",
  "terminal",
  "configuration-changed",
  "unloaded",
  "disabled",
  "limit-reached",
])

export type NarrationReason = typeof NarrationReason.Type

/**
 * The exact source one narration explains. `live` names the native commentary span; `final` names the report id,
 * version and source revision. Source identity is never model-generated, so consumers can link or reject it.
 */
export const NarrationSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("live"),
    server: ServerId,
    session: SessionID,
    message: SessionMessage.ID,
    ordinal: NonNegativeInt,
    range: Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt }),
  }),
  Schema.Struct({
    kind: Schema.Literal("final"),
    report: ReportId,
    version: PositiveInt,
    revision: Revision,
  }),
]).pipe(Schema.toTaggedUnion("kind"))

export type NarrationSource = typeof NarrationSource.Type

/**
 * One bounded narration read model for an exact run/submission. `ready` is available text, not speech: speaking is
 * actual audio playback in a later voice milestone. `generation` is the foreground presentation generation the text
 * belongs to; a renderer compares it with its own claim so an old reply cannot restore ownership after a transfer.
 * `configRevision` names the character configuration the request captured. A snapshot read after a reload is
 * historical and must not be replayed as fresh sound.
 */
export const CharacterNarration = Schema.Struct({
  revision: NonNegativeInt,
  at: Timestamp,
  state: Schema.Literals(["idle", "pending", "ready", "skipped", "failed", "invalidated"]),
  reason: Schema.optional(NarrationReason),
  generation: NonNegativeInt,
  configRevision: NonNegativeInt,
  /** The request identity captured for this text: the native commentary key or the final report/version key. */
  request: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(96))),
  run: Schema.optional(RunId),
  submission: Schema.optional(SubmissionId),
  pack: Schema.optional(CharacterPackRef),
  source: Schema.optional(NarrationSource),
  dialogue: Schema.optional(Dialogue),
}).check(WithinPayload)

export type CharacterNarration = typeof CharacterNarration.Type

/** Selects the narration read model for one run/submission; omitted targets read the current foreground target. */
export const GetCharacterNarrationRequest = Schema.Struct({
  run: Schema.optional(RunId),
  submission: Schema.optional(SubmissionId),
}).check(WithinPayload)

export type GetCharacterNarrationRequest = typeof GetCharacterNarrationRequest.Type

/**
 * A deliberate final-narration request for one exact report version. `requestKey` makes repeated clicks idempotent
 * while the request is pending; a new key after completion is a new bounded attempt.
 */
export const RequestCharacterNarration = Schema.Struct({
  run: RunId,
  submission: SubmissionId,
  report: ReportId,
  version: PositiveInt,
  requestKey: OperationKey,
}).check(WithinPayload)

export type RequestCharacterNarration = typeof RequestCharacterNarration.Type

/**
 * `started` admitted the attempt. `pending` means the same key or version is already being generated. `ready` means
 * that exact version already has text. `rejected` names a bounded reason; the factual report is untouched.
 */
export const RequestCharacterNarrationReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("started") }),
  Schema.Struct({ result: Schema.Literal("pending") }),
  Schema.Struct({ result: Schema.Literal("ready") }),
  Schema.Struct({ result: Schema.Literal("rejected"), reason: NarrationReason }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type RequestCharacterNarrationReply = typeof RequestCharacterNarrationReply.Type

// Character settings, usage and models (B10) -------------------------------------------------------------------------

/** Largest accepted hourly request limit. */
export const CHARACTER_REQUEST_LIMIT_MAX = 1_000

/**
 * User controls over optional character work. Turning narration off skips new attempts with `disabled`; it never
 * affects execution, reports or chat. The hourly limit counts character provider requests across chat, live and final
 * narration over a rolling hour (0 means no limit). It is a request count, not a cost or token cap.
 */
export const CharacterSettings = Schema.Struct({
  liveNarration: Schema.Boolean,
  finalNarration: Schema.Boolean,
  hourlyRequestLimit: NonNegativeInt.check(Schema.isLessThanOrEqualTo(CHARACTER_REQUEST_LIMIT_MAX)),
})

export type CharacterSettings = typeof CharacterSettings.Type

export const defaultCharacterSettings: CharacterSettings = {
  liveNarration: true,
  finalNarration: true,
  hourlyRequestLimit: 0,
}

/** The three lanes that send character provider requests. */
export const CharacterUsageLane = Schema.Literals(["chat", "live", "final"])

export type CharacterUsageLane = typeof CharacterUsageLane.Type

/**
 * Main's in-memory operational record since this instance started. Counts are requests that reached the provider;
 * repairs count separately. `usage` is `unknown` because the generate route reports no tokens or cost.
 */
export const CharacterUsage = Schema.Struct({
  since: Timestamp,
  limit: NonNegativeInt,
  /** Requests admitted in the current rolling hour. */
  windowRequests: NonNegativeInt,
  /** Requests refused by the limit before anything was sent. */
  refused: NonNegativeInt,
  usage: Schema.Literal("unknown"),
  lanes: Schema.Array(
    Schema.Struct({
      lane: CharacterUsageLane,
      requests: NonNegativeInt,
      ready: NonNegativeInt,
      failed: NonNegativeInt,
      cancelled: NonNegativeInt,
      timeout: NonNegativeInt,
      invalidOutput: NonNegativeInt,
      meanLatencyMs: Schema.optional(NonNegativeInt),
    }),
  ).check(Schema.isMaxLength(3)),
  /** Narration attempts skipped or superseded, by fixed reason. */
  skipped: Schema.Array(Schema.Struct({ reason: NarrationReason, count: NonNegativeInt })).check(
    Schema.isMaxLength(32),
  ),
})

export type CharacterUsage = typeof CharacterUsage.Type

/** One model the local service offers, without its provider settings, headers or credentials. */
export const CharacterModelOption = Schema.Struct({
  providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  modelID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  name: Schema.String.check(Schema.isMaxLength(256)),
})

export type CharacterModelOption = typeof CharacterModelOption.Type

/** A provider an API key can be entered for, and whether it already has a connection. */
export const CharacterProviderOption = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: Schema.String.check(Schema.isMaxLength(256)),
  connected: Schema.Boolean,
})

export type CharacterProviderOption = typeof CharacterProviderOption.Type

/**
 * The models the local service can use for the character, and the service's default model, which new Agent tasks use
 * unless OpenCode's configuration says otherwise. The two selections are independent.
 */
export const ListCharacterModelsReply = Schema.Union([
  Schema.Struct({
    result: Schema.Literal("listed"),
    models: Schema.Array(CharacterModelOption).check(Schema.isMaxLength(512)),
    execution: Schema.optional(CharacterModelOption),
    truncated: Schema.Boolean,
    /** Providers that take an API key; a provider's models are listed once it is connected. */
    providers: Schema.Array(CharacterProviderOption).check(Schema.isMaxLength(256)),
  }),
  Schema.Struct({ result: Schema.Literal("unavailable") }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type ListCharacterModelsReply = typeof ListCharacterModelsReply.Type

/**
 * An API key for the character's provider. Main hands it straight to OpenCode's own credential store (the call its
 * Providers settings use); KURISU never stores, logs or returns it.
 */
export const SetCharacterProviderKeyRequest = Schema.Struct({
  providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
}).check(WithinPayload)

export type SetCharacterProviderKeyRequest = typeof SetCharacterProviderKeyRequest.Type

/** `provider-unknown`: the service has no such provider. `refused`: it rejected the key. `unavailable`: no answer. */
export const SetCharacterProviderKeyReply = Schema.Union([
  Schema.Struct({ result: Schema.Literal("saved") }),
  Schema.Struct({
    result: Schema.Literal("rejected"),
    reason: Schema.Literals(["provider-unknown", "refused", "unavailable"]),
  }),
])
  .pipe(Schema.toTaggedUnion("result"))
  .check(WithinPayload)

export type SetCharacterProviderKeyReply = typeof SetCharacterProviderKeyReply.Type

// Live Ipc -----------------------------------------------------------------------------------------------------------

/**
 * Typed bridge between the KURISU window entry and its single main-side coordinator. Narrow operations only: the
 * renderer never gets arbitrary Electron execution or filesystem access.
 */
export const Kurisu = Ipc.define({
  id: "kurisu",
  methods: {
    /** Main-owned future-task overrides; null means a preserved unreadable store. */
    getAgentPreferences: { output: Schema.NullOr(AgentPreferences) },
    /** Replaces the whole preference record only at its expected revision. */
    setAgentPreferences: {
      input: AgentPreferences,
      output: Schema.Union([
        Schema.Struct({ result: Schema.Literal("saved"), preferences: AgentPreferences }),
        Schema.Struct({ result: Schema.Literal("rejected"), reason: AgentPreferenceFailure }),
      ]),
    },
    /** Lists safe display identities for one workspace, never provider settings. */
    listAgentChoices: {
      input: Schema.Struct({ workspace: Schema.optional(Schema.String) }),
      output: Schema.Union([
        Schema.Struct({ result: Schema.Literal("listed"), choices: AgentChoices }),
        Schema.Struct({ result: Schema.Literal("rejected"), reason: AgentPreferenceFailure }),
      ]),
    },
    /** Chooses a directory over the calling window; cancellation returns null. */
    chooseWorkspaceFolder: { output: Schema.NullOr(Schema.String) },
    /** Opens and focuses the independent Agent settings surface. */
    openAgentSettings: {},
    /** Closes the independent preferences window. */
    closeAgentSettings: {},
    /**
     * Records an Agent-mode submission and returns once it is durable; preparation, dispatch, delivery and execution
     * continue in main and arrive by snapshot. A repeated key returns the original record and never sends again.
     */
    submit: { input: SubmitRequest, output: SubmitReply },
    /** Records a stop action for the expected submission; never cancels inbox input or replays after reload. */
    interrupt: { input: InterruptRequest, output: InterruptReply },
    /** Answers or dismisses one pending permission or question on the server that owns it. */
    answerInteraction: { input: AnswerInteractionRequest, output: AnswerInteractionReply },
    /** Returns a bounded factual report or construction status; never waits for execution to finish. */
    getReport: { input: GetReportRequest, output: GetReportReply },
    /** The coordinator's current operating mode. */
    mode: { output: Schema.Literals(["chat", "agent"]) },
    /** Selects Conversation or Agent mode for future input. */
    setMode: { input: Schema.Literals(["chat", "agent"]) },
    /** Reads the selected character provider/model configuration. */
    getCharacterConfig: { output: CharacterProviderConfig },
    /** Updates the selected character provider/model configuration; empty ids are rejected at the boundary. */
    setCharacterConfig: {
      input: Schema.Struct({
        providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
        modelID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      }),
      output: CharacterProviderConfig,
    },
    /** Reads the current character capability record. */
    getCharacterCapabilities: { output: CharacterCapabilities },
    /** Reads the narration switches and the hourly request limit. */
    getCharacterSettings: { output: CharacterSettings },
    /** Replaces the narration switches and the hourly request limit. */
    setCharacterSettings: { input: CharacterSettings, output: CharacterSettings },
    /** Reads main's operational counters for character requests since this instance started. */
    getCharacterUsage: { output: CharacterUsage },
    /** Lists the models the local service offers and its default execution model, without credentials. */
    listCharacterModels: { output: ListCharacterModelsReply },
    /** Saves an API key for the character's provider in OpenCode's credential store; the key is never kept here. */
    setCharacterProviderKey: { input: SetCharacterProviderKeyRequest, output: SetCharacterProviderKeyReply },
    /** Lists available character packs with the current selection, availability and whether discovery was truncated. */
    listCharacterPacks: { output: ListCharacterPacksReply },
    /** Validates and selects a character pack, then increments the configuration revision. */
    selectCharacterPack: { input: SelectCharacterPackRequest, output: SelectCharacterPackReply },
    /** Reads one bounded expression image for an identified pack; the renderer never gets filesystem access. */
    getCharacterAsset: { input: GetCharacterAssetRequest, output: GetCharacterAssetReply },
    /** Reads bounded memory records; bodies never reach an execution provider or another extension. */
    listCharacterMemory: { input: ListCharacterMemoryRequest, output: ListCharacterMemoryReply },
    /** Creates or replaces one user-stated preference. Only an explicit user action reaches this operation. */
    upsertCharacterPreference: {
      input: UpsertCharacterPreferenceRequest,
      output: UpsertCharacterPreferenceReply,
    },
    /** Creates or replaces one user-reported fact; it is never stored or shown as verified state. */
    rememberCharacterFact: { input: RememberCharacterFactRequest, output: RememberCharacterFactReply },
    /** Deletes one memory record by id. */
    deleteCharacterMemory: { input: DeleteCharacterMemoryRequest, output: DeleteCharacterMemoryReply },
    /** Pins one exact user-selected report version with its verification limits. */
    pinCharacterReport: { input: PinCharacterReportRequest, output: PinCharacterReportReply },
    /** Removes one pinned report reference. */
    unpinCharacterReport: { input: UnpinCharacterReportRequest, output: UnpinCharacterReportReply },
    /** Reads bounded conversation summaries and the active selection; never message bodies. */
    listCharacterConversations: { output: ListCharacterConversationsReply },
    /** Reads one bounded page of a conversation, oldest first. */
    getCharacterConversation: {
      input: GetCharacterConversationRequest,
      output: GetCharacterConversationReply,
    },
    /** Creates and selects a new character conversation, or rejects at the capacity bound. */
    createCharacterConversation: {
      input: CreateCharacterConversationRequest,
      output: CreateCharacterConversationReply,
    },
    /** Selects an existing active character conversation. */
    selectCharacterConversation: {
      input: SelectCharacterConversationRequest,
      output: SelectCharacterConversationReply,
    },
    /** Deletes a conversation and cancels its pending response; native sessions are untouched. */
    deleteCharacterConversation: {
      input: DeleteCharacterConversationRequest,
      output: DeleteCharacterConversationReply,
    },
    /** Reserves and dispatches one chat request. Outcomes arrive by event and in the durable conversation. */
    submitCharacterChat: { input: SubmitCharacterChatRequest, output: SubmitCharacterChatReply },
    /**
     * Records the exact admission identity in main before dispatch. An unresolved send is returned as `pending` and
     * is never replaced; only retry or discard resolves it.
     */
    beginCharacterSend: { input: BeginCharacterSendRequest, output: BeginCharacterSendReply },
    /** Clears the pending admission that this exact key owns, after a definitive submit reply arrived. */
    confirmCharacterSend: { input: CharacterSendKeyRequest },
    /** Forgets the pending admission; a request main already recorded still runs. */
    abandonCharacterSend: { input: CharacterSendKeyRequest },
    /** The unresolved admission main still holds, if any. Read after reload or a lost reply. */
    getCharacterPendingSend: { output: Schema.NullOr(PendingCharacterSend) },
    /** Cancels an in-flight character generation by request id. */
    cancelCharacterGeneration: { input: CancelCharacterGenerationRequest },
    /** Claims or withdraws this view's typed foreground target. Main records the calling window itself. */
    claimCharacterPresentation: {
      input: CharacterPresentationTarget,
      output: CharacterPresentation,
    },
    /** Withdraws the calling view's claim if it still owns presentation. */
    releaseCharacterPresentation: {
      input: Schema.Struct({ view: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)) }),
      output: CharacterPresentation,
    },
    /** The narration read model for one exact run/submission, or the current foreground target. */
    getCharacterNarration: { input: GetCharacterNarrationRequest, output: CharacterNarration },
    /** Starts one deliberate final-narration attempt for an exact report version. */
    requestCharacterNarration: { input: RequestCharacterNarration, output: RequestCharacterNarrationReply },
    /** Reads the selected service's identity through its current endpoint. Read-only: creates and sends nothing. */
    inspectServer: { input: InspectServerRequest, output: InspectServerReply },
    /** A page of saved task/run/session associations, for restoring the interface. */
    listRuns: { input: ListRunsRequest, output: ListRunsReply },
    /** The run's cached snapshot. Never contacts the service. */
    getExecution: { input: GetExecutionRequest, output: GetExecutionReply },
    /** Refreshes the run's native facts read-only; concurrent calls for one run share the refresh. */
    reconcile: { input: ReconcileRequest, output: ReconcileReply },
    /** A bounded page of recovered native history for the run or a verified descendant session. */
    getActivity: { input: GetActivityRequest, output: GetActivityReply },
  },
  events: {
    /** Identity only; windows refresh their future-task configuration. */
    agentPreferencesChanged: Schema.Struct({ revision: NonNegativeInt }),
    /** A run's snapshot changed. Reload with `getExecution`; events alone are not durable history. */
    executionChanged: ExecutionSnapshot,
    /** A live observation. Recovered history is never delivered here. */
    observation: Observation,
    /** Character generation status update. A failed, cancelled or interrupted request is never reported ready. */
    characterGenerationChanged: Schema.Struct({
      requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
      pack: CharacterPackRef,
      status: CharacterGenerationStatus,
      revision: NonNegativeInt,
      reason: Schema.optional(CharacterFailure),
    }),
    /** Validated character dialogue for a chat request. The same segments and ids are already durable. */
    characterDialogue: Schema.Struct({
      requestId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      conversation: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
      revision: NonNegativeInt,
      pack: CharacterPackRef,
      dialogue: Dialogue,
    }),
    /** The selected provider/model/pack configuration changed; every window adopts the new revision. */
    characterConfigChanged: CharacterProviderConfig,
    /**
     * A conversation was admitted, settled, created, selected or deleted. Carries identity only: windows re-read
     * bounded summaries or pages instead of receiving history bodies.
     */
    characterConversationsChanged: Schema.Struct({
      reason: Schema.Literals(["admitted", "settled", "created", "selected", "deleted"]),
      conversation: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
    }),
    /** The foreground presentation owner changed; every window compares `owner` with its own view id. */
    characterPresentationChanged: CharacterPresentation,
    /** A memory record was saved, deleted, pinned, unpinned or trimmed. Carries identity only. */
    characterMemoryChanged: Schema.Struct({
      reason: Schema.Literals(["saved", "deleted", "pinned", "unpinned", "trimmed"]),
      id: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
    }),
    /** Live narration state changed for the active managed submission. */
    characterNarrationChanged: CharacterNarration,
  },
})
