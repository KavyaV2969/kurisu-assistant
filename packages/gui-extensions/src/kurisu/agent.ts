import { ConfigModel } from "@opencode/schema/config/model"
import { Option, Schema } from "effect"
import {
  RunConfiguration,
  SubmissionKey,
  type ExecutionSnapshot,
  type Interaction,
  type ReportStatus,
  type RunId,
  type SubmissionId,
  type SubmitRequest,
  type WithheldReason,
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
  if (!source.server) return { state: "missing", missing: "server" }

  if (!source.workspace) return { state: "missing", missing: "workspace" }

  // The contract's AbsolutePath is a label only, so check it here: a drive path, a UNC path or a POSIX root.
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(source.workspace)) return { state: "missing", missing: "invalid" }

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

  if (!selected) return { state: "missing", missing: "model" }

  const decoded = Schema.decodeUnknownOption(RunConfiguration)({
    target: { backend: "opencode", server: source.server, environment: source.environment },
    workspace: source.workspace,
    agent: config.agent ?? "build",
    model:
      selected.variant === undefined
        ? { providerID: selected.providerID, id: selected.model }
        : { providerID: selected.providerID, id: selected.model, variant: selected.variant },
    // Config permissions already apply to every agent natively; repeating them as run rules would duplicate them.
    permissions: [],
  })

  return Option.isSome(decoded) ? { state: "ready", configuration: decoded.value } : { state: "missing", missing: "invalid" }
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

// Submission ------------------------------------------------------------------------------------------------------

/** What the user asked to send, before a key is attached. */
export type Draft =
  | { readonly kind: "new-run"; readonly instruction: string; readonly configuration: RunConfiguration }
  | { readonly kind: "continue-run"; readonly instruction: string; readonly run: RunId }

/** A submit request with the attempt to remember until the coordinator confirms it. */
export interface Submission {
  /** The request to send. */
  readonly request: SubmitRequest
  /** The action it belongs to. */
  readonly attempt: Attempt
}

/** The last submit action, kept so a retry of the same action reuses its key. */
export interface Attempt {
  /** The action's submission key. */
  readonly key: string
  /** What was sent, compared to decide whether a new send is a retry. */
  readonly fingerprint: string
}

const fingerprint = (draft: Draft) =>
  JSON.stringify(
    draft.kind === "new-run"
      ? ["new-run", draft.instruction, draft.configuration]
      : ["continue-run", draft.instruction, draft.run],
  )

/**
 * Attaches a submission key. Sending exactly what the last unconfirmed action sent is a retry of that action and keeps
 * its key, so the coordinator answers with the original record instead of submitting twice; anything else is a new
 * action with a new key.
 *
 * @param draft - What to send.
 * @param last - The last action that has not been confirmed, if any.
 * @param fresh - Makes a new key.
 * @returns The request and the attempt to remember until the coordinator confirms it.
 */
export function request(
  draft: Draft,
  last: Attempt | undefined,
  fresh: () => string,
): Submission {
  const print = fingerprint(draft)
  const key = last && last.fingerprint === print ? last.key : fresh()
  const attempt = { key, fingerprint: print }
  const submissionKey = SubmissionKey.make(key)

  if (draft.kind === "new-run")
    return {
      attempt,
      request: {
        kind: "new-run",
        submissionKey,
        instruction: draft.instruction,
        context: [],
        configuration: draft.configuration,
      },
    }

  return {
    attempt,
    request: { kind: "continue-run", submissionKey, run: draft.run, instruction: draft.instruction, context: [] },
  }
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
    return { ...base, id: interaction.request, title: interaction.action, details: interaction.resources }

  if (interaction.kind === "question")
    return { ...base, id: interaction.form, title: interaction.title, details: interaction.questions.map((item) => item.question) }

  return { ...base, id: interaction.form, title: interaction.title, details: [] }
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
    withheld: snapshot.observation.eligibility.state === "withheld" ? snapshot.observation.eligibility.reason : undefined,
    report: snapshot.report.state,
    reportVersion: snapshot.report.version,
    gaps: snapshot.gaps.length,
    assessed: snapshot.assessment.state !== "unassessed",
  }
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
 * Whether an incoming snapshot replaces the one shown. Within a run the higher revision wins; the host already orders
 * events after older snapshots. Another run replaces it only when it is newer, so a late reply for an old run cannot
 * hide the current one.
 *
 * @param current - The snapshot shown now.
 * @param next - The snapshot that arrived.
 * @returns Whether to show `next`.
 */
export function supersedes(current: ExecutionSnapshot | undefined, next: ExecutionSnapshot): boolean {
  if (!current) return true

  if (current.run === next.run) return next.revision >= current.revision

  return next.at >= current.at
}
