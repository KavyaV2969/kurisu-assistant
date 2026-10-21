import { ConfigModel } from "@opencode/schema/config/model"
import { Option, Schema } from "effect"
import {
  RunConfiguration,
  SubmissionKey,
  SubmitRequest,
  type ExecutionSnapshot,
  type Interaction,
  type Report,
  type ReportStatus,
  type RunId,
  type RunSummary,
  type SubmissionId,
  type WithheldReason,
  type AgentPreferences,
} from "./contract"

/**
 * Agent-mode presentation logic: turns the execution contract's facts into what the view shows, and builds submit
 * requests. It decides nothing about execution; every state here is read from C's snapshot, never inferred.
 */

// Configuration ---------------------------------------------------------------------------------------------------

/** Where the next new run's configuration comes from, as the view can see it. */
export interface ConfigurationSource {
  /** The server new runs target; undefined while the app lists none. */
  readonly server: string | undefined
  /** The workspace path: the routed session's directory, else the server's default location. */
  readonly workspace: string | undefined
  /** The location's OpenCode config sources as the server returned them; undefined while they load. */
  readonly config: unknown
  /** The execution environment label. */
  readonly environment: string
  /** Explicit future-task selections, validated in main before persistence. */
  readonly override?: AgentPreferences
}

/**
 * The configuration the next new run would be created with, or why there is none yet.
 * - `loading`: the location's config has not arrived.
 * - `missing`: a required part is absent; the view says which instead of guessing one.
 */
export type ResolvedConfiguration =
  | { readonly state: "ready"; readonly configuration: RunConfiguration }
  | { readonly state: "loading" }
  | { readonly state: "missing"; readonly missing: "server" | "workspace" | "model" | "invalid" }

// The location's config as the server returns it: its sources from lowest to highest priority. Documents carry the
// fields; other entries (such as config directories) are skipped. The model is decoded on its own (below) with
// OpenCode's selection schema, which accepts "provider/model#variant" and the explicit object, so a bad model is
// reported as such.
const Layers = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    info: Schema.optional(
      Schema.Struct({ model: Schema.optional(Schema.Unknown), default_agent: Schema.optional(Schema.String) }),
    ),
  }),
)

/**
 * Builds the configuration for a new run from what the location's OpenCode config says. The agent defaults to
 * OpenCode's `build` when the config names none, and the run adds no permission rules: the config's own rules already
 * apply natively. Nothing is invented: a missing model or workspace is reported, and the result is checked against the
 * contract's schema.
 *
 * @param source - What the view can see.
 * @returns The configuration, or why there is none.
 */
export function resolveConfiguration(source: ConfigurationSource): ResolvedConfiguration {
  const workspace = source.override?.workspace ?? source.workspace

  if (!source.server) return { state: "missing", missing: "server" }

  if (!workspace) return { state: "missing", missing: "workspace" }

  // The contract's AbsolutePath is a label only, so check it here: a drive path, a UNC path or a POSIX root.
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(workspace)) return { state: "missing", missing: "invalid" }

  if (source.config === undefined) return { state: "loading" }
  const layers = Option.getOrUndefined(Schema.decodeUnknownOption(Layers)(source.config))

  if (!layers) return { state: "missing", missing: "invalid" }

  // As OpenCode's `Config.latest`: the highest-priority document that sets a field decides it.
  const documents = layers.flatMap((layer) => (layer.type === "document" && layer.info ? [layer.info] : []))

  const config = {
    model: documents.findLast((item) => item.model !== undefined)?.model,
    agent: documents.findLast((item) => item.default_agent !== undefined)?.default_agent,
  }

  const selected =
    config.model === undefined
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(ConfigModel.Selection)(config.model))

  if (!selected && !source.override?.model) return { state: "missing", missing: "model" }
  const model = selected ? { providerID: selected.providerID, id: selected.model } : undefined

  const decoded = Schema.decodeUnknownOption(RunConfiguration)({
    target: { backend: "opencode", server: source.server, environment: source.environment },
    workspace,
    agent: source.override?.agent ?? config.agent ?? "build",
    model:
      source.override?.model ??
      (model && selected?.variant !== undefined ? { ...model, variant: selected.variant } : model),
    // Config permissions already apply to every agent natively; repeating them as run rules would duplicate them.
    permissions:
      source.override?.permissions === "ask"
        ? [
            { action: "edit", resource: "*", effect: "ask" },
            { action: "shell", resource: "*", effect: "ask" },
          ]
        : [],
  })

  return Option.isSome(decoded)
    ? { state: "ready", configuration: decoded.value }
    : { state: "missing", missing: "invalid" }
}

/**
 * The model as people write it, e.g. `kurisu-mock/scripted`.
 *
 * @param configuration - A run configuration.
 * @returns The model label.
 */
export function modelLabel(configuration: RunConfiguration): string {
  const { providerID, id, variant } = configuration.model

  return `${providerID}/${id}${variant ? `#${variant}` : ""}`
}

/** A continuation reuses only an identical configuration; otherwise the next send starts a new task. */
export function sameRunConfiguration(left: RunConfiguration, right: RunConfiguration) {
  return (
    left.workspace === right.workspace &&
    left.agent === right.agent &&
    left.target.backend === right.target.backend &&
    left.target.server === right.target.server &&
    left.target.environment === right.target.environment &&
    left.model.providerID === right.model.providerID &&
    left.model.id === right.model.id &&
    left.model.variant === right.model.variant &&
    left.permissions.length === right.permissions.length &&
    left.permissions.every(
      (rule, index) =>
        rule.action === right.permissions[index]?.action &&
        rule.resource === right.permissions[index]?.resource &&
        rule.effect === right.permissions[index]?.effect,
    )
  )
}

// Submission ------------------------------------------------------------------------------------------------------

/** What the user asked to send, before a key is attached. */
export type Draft =
  | { readonly kind: "new-run"; readonly instruction: string; readonly configuration: RunConfiguration }
  | { readonly kind: "continue-run"; readonly instruction: string; readonly run: RunId }

/**
 * A submission whose outcome is not confirmed: the reply was lost or never arrived. It keeps the exact request (its key,
 * target run or new-run configuration), so a retry repeats that action and the coordinator answers with the original
 * record instead of running it again. It outlives the view (it is stored), so closing, reopening or reloading the
 * window keeps the same identity.
 */
export const Pending = Schema.Struct({
  /** The text as the user typed it, to recognise a retry. */
  text: Schema.String,
  /** The exact request that was sent. */
  request: SubmitRequest,
})

/** One unconfirmed submission. */
export type Pending = typeof Pending.Type

/**
 * What a send does.
 * - `send`: a new action; remember `pending` until the coordinator answers.
 * - `retry`: the unconfirmed action again, byte for byte, whatever the controls say now.
 * - `blocked`: another unconfirmed action exists; it must be retried or discarded first, so a lost submission is never
 *   silently followed by different work.
 * - `unready`: nothing to send it to yet.
 */
export type SendPlan =
  | { readonly kind: "send"; readonly request: SubmitRequest; readonly pending: Pending }
  | { readonly kind: "retry"; readonly request: SubmitRequest }
  | { readonly kind: "blocked"; readonly pending: Pending }
  | { readonly kind: "unready" }

const build = (draft: Draft, key: string): SubmitRequest => {
  const submissionKey = SubmissionKey.make(key)

  if (draft.kind === "new-run")
    return {
      kind: "new-run",
      submissionKey,
      instruction: draft.instruction,
      context: [],
      configuration: draft.configuration,
    }

  return { kind: "continue-run", submissionKey, run: draft.run, instruction: draft.instruction, context: [] }
}

/**
 * Decides what sending `text` does. With an unconfirmed submission, the same text repeats that exact request (its key
 * and original target, even if the user has since switched between new task and continuation); different text waits
 * until the unconfirmed one is resolved.
 *
 * @param pending - The unconfirmed submission, if any.
 * @param text - What the user is sending.
 * @param draft - Builds the target from the current controls; undefined when there is none.
 * @param fresh - Makes a new key.
 * @returns What to do.
 */
export function plan(
  pending: Pending | undefined,
  text: string,
  draft: () => Draft | undefined,
  fresh: () => string,
): SendPlan {
  if (pending) return pending.text === text ? { kind: "retry", request: pending.request } : { kind: "blocked", pending }
  const target = draft()

  if (!target) return { kind: "unready" }
  const request = build(target, fresh())

  return { kind: "send", request, pending: { text, request } }
}

// Snapshot --------------------------------------------------------------------------------------------------------

/**
 * One line of run status, read from the snapshot's independent dimensions in priority order.
 * - `blocked`: the session association needs a person's decision.
 * - `preparing`: the session is being created or verified.
 * - `queued`: KURISU recorded the request and is sending it; OpenCode has not confirmed it.
 * - `not-sent`: KURISU decided not to send it.
 * - `starting` / `running`: native activity; `waiting` is running with a pending interaction.
 * - `suspended`: native shutdown or a lost process; the service may resume it.
 * - `completed` / `interrupted` / `error`: the native busy period ended. `completed` is not objective success.
 * - `unknown`: KURISU cannot tell; the snapshot keeps when it last knew.
 * - `ready`: a prepared session with nothing submitted yet.
 */
export type RunStatus =
  | "blocked"
  | "preparing"
  | "queued"
  | "not-sent"
  | "starting"
  | "running"
  | "waiting"
  | "suspended"
  | "completed"
  | "interrupted"
  | "error"
  | "unknown"
  | "ready"

/** A pending interaction as the view lists it. */
export interface PendingInteraction {
  /** The native request or form identity. */
  readonly id: string
  /** Permission, question or other form. */
  readonly kind: Interaction["kind"]
  /** The server that owns it. */
  readonly server: string
  /** The native session that owns it. */
  readonly session: string
  /** For a permission, the action; else the form's title. */
  readonly title: string
  /** A permission's resources, or a question form's questions, in the order the backend gave them. */
  readonly details: readonly string[]
  /** False when the details were cut: the decision must be made in the native UI. */
  readonly complete: boolean
  /** The run's own session, a tracked child session, or unattributed. */
  readonly role: Interaction["attribution"]["role"]
  /** What answering it in KURISU needs, in the server's own ids; undefined for a generic form, answered in OpenCode. */
  readonly reply:
    | Pick<Extract<Interaction, { kind: "permission" }>, "kind" | "server" | "session" | "request">
    | Pick<Extract<Interaction, { kind: "question" }>, "kind" | "server" | "session" | "form" | "questions">
    | undefined
}

/** Everything the task card shows for one run. */
export interface RunCard {
  /** The run. */
  readonly run: RunId
  /** The latest submission, which a stop action targets. */
  readonly submission: SubmissionId | undefined
  /** The one-line status. */
  readonly status: RunStatus
  /** When the status was last observed, epoch milliseconds. */
  readonly observedAt: number
  /** The native error message when the busy period ended in an error. */
  readonly error: string | undefined
  /** KURISU's connection to the run's server. */
  readonly connection: ExecutionSnapshot["connection"]["state"]
  /** The run's immutable requested configuration. */
  readonly configuration: RunConfiguration
  /** Configuration fields the native session no longer matches. */
  readonly divergent: readonly string[]
  /** The native session, once known. */
  readonly session: { readonly server: string; readonly session: string } | undefined
  /** Interactions still waiting, oldest first. */
  readonly interactions: readonly PendingInteraction[]
  /** Interactions KURISU tracks in total; more than listed when the snapshot was bounded. */
  readonly interactionTotal: number
  /** The latest stop action, as acknowledged and observed. */
  readonly interruption: "requested" | "acknowledged" | "idle" | "not-sent" | "unknown" | "observed" | undefined
  /** A stop action can target the latest submission now. */
  readonly interruptible: boolean
  /** Why a new submission to this run is withheld, or undefined when it may be sent. */
  readonly withheld: WithheldReason | undefined
  /** The report's construction state. */
  readonly report: ReportStatus["state"]
  /** The newest report version, once one exists. */
  readonly reportVersion: number | undefined
  /** Things KURISU could not observe. */
  readonly gaps: number
  /** Whether the objective was assessed. A turn ending never makes it so. */
  readonly assessed: boolean
}

const status = (snapshot: ExecutionSnapshot, waiting: boolean): RunStatus => {
  const execution = snapshot.execution

  if (snapshot.preparation.state === "blocked") return "blocked"

  if (execution.state === "ended") {
    if (execution.end.kind === "completed") return "completed"

    if (execution.end.kind === "interrupted") return "interrupted"

    return execution.end.kind === "error" ? "error" : "unknown"
  }

  if (execution.state === "suspended") return "suspended"

  if (execution.state === "unknown") return "unknown"

  if (execution.state === "running") return waiting ? "waiting" : "running"

  if (execution.state === "starting") return "starting"
  const admission = snapshot.submission?.admission.state

  if (admission === "not-sent") return "not-sent"

  if (admission === "uncertain") return "unknown"

  if (admission === "prepared" || admission === "dispatching" || admission === "accepted") return "queued"

  return snapshot.preparation.state === "ready" ? "ready" : "preparing"
}

const observed = (snapshot: ExecutionSnapshot) => {
  const execution = snapshot.execution

  if (execution.state === "unknown") return execution.lastObservedAt ?? execution.since

  return execution.lastObservedAt
}

const pending = (interaction: Interaction): PendingInteraction => {
  const base = {
    kind: interaction.kind,
    server: interaction.server,
    session: interaction.session,
    complete: interaction.complete,
    role: interaction.attribution.role,
  }

  if (interaction.kind === "permission")
    return {
      ...base,
      id: interaction.request,
      title: interaction.action,
      details: interaction.resources,
      reply: { kind: "permission", server: interaction.server, session: interaction.session, request: interaction.request },
    }

  if (interaction.kind === "question")
    return {
      ...base,
      id: interaction.form,
      title: interaction.title,
      details: interaction.questions.map((item) => item.question),
      reply: {
        kind: "question",
        server: interaction.server,
        session: interaction.session,
        form: interaction.form,
        questions: interaction.questions,
      },
    }

  return { ...base, id: interaction.form, title: interaction.title, details: [], reply: undefined }
}

// Two listings of one request with identical content.
const same = (a: PendingInteraction, b: PendingInteraction) =>
  a.id === b.id &&
  a.kind === b.kind &&
  a.server === b.server &&
  a.session === b.session &&
  a.title === b.title &&
  a.complete === b.complete &&
  a.role === b.role &&
  a.details.length === b.details.length &&
  a.details.every((detail, index) => detail === b.details[index])

const interruption = (snapshot: ExecutionSnapshot): RunCard["interruption"] => {
  const current = snapshot.interruption

  if (!current || current.submission !== snapshot.submission?.id) return undefined

  if (current.ending.state === "observed") return "observed"
  const acknowledgement = current.acknowledgement

  if (acknowledgement.state === "pending") return "requested"

  if (acknowledgement.state === "acknowledged") return acknowledgement.interrupted ? "acknowledged" : "idle"

  return acknowledgement.state === "not-sent" ? "not-sent" : "unknown"
}

/**
 * Reads a snapshot into the task card. Pending interactions are listed individually; resolved and gone ones are not,
 * since `gone` is never evidence of approval and the native history keeps the record. An interaction that is unchanged
 * since `previous` keeps its object, so the view keeps its row and a screen reader does not announce it again on every
 * snapshot.
 *
 * @param snapshot - C's authoritative snapshot of the run.
 * @param previous - The card shown before, if any.
 * @returns What the card shows.
 */
export function card(snapshot: ExecutionSnapshot, previous?: RunCard): RunCard {
  const interactions = snapshot.interactions
    .filter((item) => item.status.state === "pending")
    .map(pending)
    .map((item) => previous?.interactions.find((old) => same(old, item)) ?? item)

  const current = status(snapshot, interactions.length > 0)
  const execution = snapshot.execution
  const stop = interruption(snapshot)
  const active = execution.state === "running" || execution.state === "starting"

  return {
    run: snapshot.run,
    submission: snapshot.submission?.id,
    status: current,
    observedAt: observed(snapshot),
    error: execution.state === "ended" && execution.end.kind === "error" ? execution.end.error.message : undefined,
    connection: snapshot.connection.state,
    configuration: snapshot.requested,
    divergent: snapshot.observed?.divergent ?? [],
    session: snapshot.native.session ? { server: snapshot.native.server, session: snapshot.native.session } : undefined,
    interactions,
    interactionTotal: snapshot.interactionTotal,
    interruption: stop,
    interruptible: active && !!snapshot.submission && (stop === undefined || stop === "not-sent" || stop === "idle"),
    withheld:
      snapshot.observation.eligibility.state === "withheld" ? snapshot.observation.eligibility.reason : undefined,
    report: snapshot.report.state,
    reportVersion: snapshot.report.version,
    gaps: snapshot.gaps.length,
    assessed: snapshot.assessment.state !== "unassessed",
  }
}

/**
 * The portrait's expression while there is no dialogue to follow, read from the run's facts only: thinking while the
 * agent works, worried when it failed, paused or its state is unknown. Undefined leaves the dialogue's expression.
 * It is presentation, never a claim about the result: a turn that ended is not shown as happy.
 *
 * @param shown - The card shown, if any.
 * @returns The expression, or undefined.
 */
export function mood(shown: RunCard | undefined): "thinking" | "worried" | undefined {
  if (!shown) return undefined

  if (
    shown.status === "queued" ||
    shown.status === "starting" ||
    shown.status === "running" ||
    shown.status === "preparing"
  )
    return "thinking"

  if (
    shown.status === "error" ||
    shown.status === "unknown" ||
    shown.status === "suspended" ||
    shown.status === "blocked"
  )
    return "worried"

  return undefined
}

/**
 * How many native requests wait for the user in a run, for a badge that stays visible while KURISU is closed.
 *
 * @param snapshot - The run's snapshot, if any.
 * @returns The number of pending interactions.
 */
export function waiting(snapshot: ExecutionSnapshot | undefined): number {
  return snapshot?.interactions.filter((item) => item.status.state === "pending").length ?? 0
}

/**
 * The snapshot to show after `next` arrives. Only the selected run is shown, and within it the higher revision wins.
 * A snapshot of any other run never replaces it, however fresh: `at` is when a snapshot was produced, not when its task
 * started, so an old task's update must not take over the card. The selection changes only on purpose (a confirmed new
 * submission, or the user picking a run).
 *
 * @param current - The snapshot shown now.
 * @param selected - The selected run.
 * @param next - The snapshot that arrived.
 * @returns The snapshot to show.
 */
export function update(
  current: ExecutionSnapshot | undefined,
  selected: RunId | undefined,
  next: ExecutionSnapshot,
): ExecutionSnapshot | undefined {
  if (next.run !== selected) return current

  if (!current || current.run !== next.run || next.revision >= current.revision) return next

  return current
}

/**
 * The run to select when nothing is selected yet: the most recently created one.
 *
 * @param runs - Saved runs from every page of `listRuns`.
 * @returns The newest run, if any.
 */
export function newest(runs: readonly RunSummary[]): RunSummary | undefined {
  return runs.reduce<RunSummary | undefined>(
    (best, run) => (best && best.created >= run.created ? best : run),
    undefined,
  )
}

/** A report the user opened, bound to the run and submission it belongs to. */
export interface OpenedReport<T> {
  /** The run. */
  readonly run: RunId
  /** The submission. */
  readonly submission: SubmissionId | undefined
  /** What the report area holds for it. */
  readonly value: T
}

/**
 * The opened report, if it still belongs to the card's run and latest submission. A continuation keeps the run but
 * starts a new submission, so a report of the previous one is not shown under it.
 *
 * @param opened - The report the user opened, if any.
 * @param shown - The card shown now.
 * @returns The value when it matches, else undefined.
 */
export function openedFor<T>(opened: OpenedReport<T> | undefined, shown: RunCard | undefined): T | undefined {
  if (!opened || !shown || opened.run !== shown.run || opened.submission !== shown.submission) return undefined

  return opened.value
}

/**
 * The newest version of this report, for an "outdated" notice: only versions of the same submission compare.
 *
 * @param report - The report shown.
 * @param shown - The card shown now.
 * @returns The newest known version of the same report, or undefined when it is another submission's.
 */
export function latestVersion(report: Report, shown: RunCard): number | undefined {
  return report.run === shown.run && report.submission === shown.submission ? shown.reportVersion : undefined
}
