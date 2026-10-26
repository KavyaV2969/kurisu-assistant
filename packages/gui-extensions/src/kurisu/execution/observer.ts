import { DateTime, Exit, Match, Option, Schema } from "effect"
import type { Event } from "@opencode/schema/event"
import { Form } from "@opencode/schema/form"
import { Permission } from "@opencode/schema/permission"
import { SessionEvent } from "@opencode/schema/session-event"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  ActivityPage,
  ExecutionLimits,
  ExecutionSnapshot,
  Observation,
  ObservationId,
  type Attribution,
  type EndReason,
  type Excerpt,
  type Execution,
  type GetActivityReply,
  type GetExecutionReply,
  type Interaction,
  type InteractionStatus,
  type ObservationGap,
  type ObservationStatus,
  type ObservedConfiguration,
  type Preparation,
  type ReadFailure,
  type ReconcileReply,
  type RunId,
  type ServerId,
  type SubmissionId,
  type ReportStatus,
  type WithheldReason,
} from "../contract"
import {
  NativeActive,
  NativeForms,
  NativeInbox,
  NativeMessage,
  NativeMessages,
  NativePermissions,
  NativeSession,
  NativeSessions,
  association,
  call,
  connect,
  decoded,
  type Call,
  type NativeConnection,
} from "../native"
import type { RunRecord, SubmissionRecord } from "./references"
import { createStreams, type StreamEnd } from "./stream"
import { cancelled, delivered, ended, finished, pending } from "./submission"
import { messageOwners, readHistory, type Owner } from "./history"

// Observes the native sessions of verified runs: one stream per server (stream.ts), events projected into per-run
// state, and snapshot reconciliation after every (re)connection. Read-only toward OpenCode, except the one guarded
// dispatch the owner starts through `dispatch`. Live observations go to A as Ipc events and to B through `observe`;
// recovered history is only ever returned by `activity`. Activity is the run's own (`kurisu`) only where native
// delivery ties it to a submission the owner recorded; anything else stays `external` or `unknown`.

/** Presentation flush for streamed text and tool progress. Lifecycle and interaction changes are published at once. */
const FLUSH = 250

/** Live text and tool entries kept per run; evicting one that has not been published records a gap. */
const BUFFERED = 128

/** Event identities remembered per server for deduplication. */
const SEEN = 1_024

/** Gaps kept in a snapshot. */
const GAPS = 16

/** Resolved interactions kept for display after they stop being pending. */
const SETTLED = 64

/** Native messages read per history page. */
const HISTORY_MESSAGES = 16

/** Native sessions tracked per run, the run's own included. */
const SESSIONS = 64

/** Bounds for one interaction's details; beyond them `complete` is false and the native UI must be used. */
const DETAIL = { resources: 16, text: 1_024, questions: 16, options: 16 }

const encoder = new TextEncoder()

const fits = <T>(value: T) => encoder.encode(JSON.stringify(value)).byteLength <= ExecutionLimits.payloadBytes

const bounded = (text: string, max: number, fallback: string) => text.slice(0, max) || fallback

const excerpt = (text: string, total = text.length, max: number = ExecutionLimits.excerpt): Excerpt =>
  total <= max && text.length === total
    ? { text, complete: true }
    : { text: text.slice(0, max), complete: false, total }

const millis = (time: DateTime.Utc) => DateTime.toEpochMillis(time)

/** The event families this bridge interprets; everything else on the stream is ignored before decoding. */
const Handled = Schema.Union([
  SessionEvent.Execution.Started,
  SessionEvent.Execution.Succeeded,
  SessionEvent.Execution.Failed,
  SessionEvent.Execution.Interrupted,
  SessionEvent.Step.Started,
  SessionEvent.Text.Started,
  SessionEvent.Text.Delta,
  SessionEvent.Text.Ended,
  SessionEvent.Tool.Input.Started,
  SessionEvent.Tool.Called,
  SessionEvent.Tool.Progress,
  SessionEvent.Tool.Success,
  SessionEvent.Tool.Failed,
  SessionEvent.InboxEnqueued,
  SessionEvent.InboxDelivered,
  SessionEvent.InboxCancelled,
  SessionEvent.Synthetic,
  SessionEvent.Created,
  SessionEvent.Shell.Started,
  SessionEvent.AgentSelected,
  SessionEvent.ModelSelected,
  SessionEvent.Permissions,
  SessionEvent.Moved,
  SessionEvent.Deleted,
  Permission.Event.Asked,
  Permission.Event.Replied,
  Form.Event.Created,
  Form.Event.Replied,
  Form.Event.Cancelled,
])

type Handled = typeof Handled.Type

const handledTypes: ReadonlyArray<string> = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.synthetic",
  "session.created",
  "session.shell.started",
  "session.agent.selected",
  "session.model.selected",
  "session.permissions",
  "session.moved",
  "session.deleted",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
]

type Source = { readonly event?: Event.ID; readonly seq?: number }

type TextEntry = {
  owner: Owner
  session: SessionID
  message: SessionMessage.ID
  ordinal: number
  text: string
  total: number
  final: boolean
  dirty: boolean
  source: Source
}

type ToolEntry = {
  owner: Owner
  session: SessionID
  message: SessionMessage.ID
  call: string
  name: string
  phase: "called" | "progress" | "succeeded" | "failed"
  summary?: Excerpt
  content?: Excerpt
  error?: { type: string; message: string }
  dirty: boolean
  source: Source
}

type Tracked = { role: "run" | "child"; parent?: SessionID }

type Block = Extract<Preparation, { state: "blocked" }>["reason"]

type RunState = {
  record: RunRecord
  revision: number
  reserved: number
  execution: Execution
  observed?: ObservedConfiguration
  /**
   * Live changes to execution, interactions and the association (agent, model, permission, location changes and
   * deletion). A reconciliation that started before one does not overwrite it or certify the run as current.
   */
  epoch: { execution: number; interactions: number; association: number }
  interactions: Map<string, Interaction>
  text: Map<string, TextEntry>
  tools: Map<string, ToolEntry>
  sessions: Map<SessionID, Tracked>
  gaps: ObservationGap[]
  reconciliation: ObservationStatus["reconciliation"]
  reconciledGeneration: number
  /** When the reads of the last current reconciliation began: its facts are no older than this. */
  reconciledFrom: number
  origin: ObservationStatus["origin"]
  pendingInput: number
  /** A tracked child was active at the last reconciliation. */
  childActive: boolean
  activeChildren: Set<SessionID>
  /** Whose user turn the run session is in now: set by native delivery, cleared when external input is queued. */
  boundary: Owner
  /** Owners of assistant messages by session and message, fixed when their step started. Bounded. */
  owners: Map<string, Owner>
  /** Owners of child sessions: the run's turn when the child was created. Unknown for children found by a read. */
  childOwners: Map<SessionID, Owner>
  reports: Map<SubmissionId, ReportStatus>
  /** A native revert was staged at the last reconciliation; admitting a prompt would commit it. */
  revert: boolean
  /** Children beyond the tracking limit exist and were not inspected. */
  incomplete: boolean
  failure?: NonNullable<ObservationStatus["failure"]>
  flush?: ReturnType<typeof setTimeout>
}

type Facts = {
  session?: typeof NativeSession.Type
  sessions: Map<SessionID, Tracked>
  active: boolean
  childActive: boolean
  activeChildren: Set<SessionID>
  incomplete: boolean
  inbox: readonly SessionMessage.ID[]
  messages: readonly NativeMessage[]
  /** Prompts of unresolved submissions found by exact ID in the session's history. */
  found: Map<SessionMessage.ID, NativeMessage>
  interactions: Map<string, Interaction>
}

/** What `eligibility` captured; `dispatch` refuses when any of it changed. Holds no endpoint or credential. */
export type DispatchGuard = {
  readonly run: RunId
  readonly submission: SubmissionId
  readonly generation: number
  readonly association: number
}

/** What the observer needs from the owner's persisted references. */
export type References = {
  readonly runs: () => readonly RunRecord[] | undefined
  /** Applies `change` to the latest stored version of one run. False when nothing was written. */
  readonly update: (run: RunId, change: (record: RunRecord) => RunRecord) => boolean
}

export type ObservationListener = (observation: Observation) => void | Promise<void>

export function createObserver(input: {
  readonly references: References
  readonly endpoints: ServerEndpoints
  readonly signal: AbortSignal
  readonly log: Log
  readonly emit: {
    readonly snapshot: (snapshot: ExecutionSnapshot) => void
    readonly observation: (observation: Observation) => void
  }
}) {
  const states = new Map<RunId, RunState>()
  // server + native session -> the run that tracks it.
  const index = new Map<string, RunId>()
  const seen = new Map<ServerId, { order: string[]; set: Set<string> }>()
  const inflight = new Map<RunId, Promise<ReconcileReply>>()
  // Runs whose refresh was overtaken by live events and must read again once the current one finishes.
  const again = new Set<RunId>()
  // Reconciliations that failed on a live connection, retried with the stream's backoff until one succeeds.
  const retries = new Map<RunId, { attempt: number; timer: ReturnType<typeof setTimeout> }>()
  const listeners = new Set<ObservationListener>()
  const waiters = new Set<() => void>()
  const resolving = new Set<string>()
  let listenerFailed = false

  const key = (server: ServerId, session: string) => `${server}\n${session}`

  const streams = createStreams({
    endpoints: input.endpoints,
    signal: input.signal,
    log: input.log,
    // Reconciliation is scheduled, never awaited by the reader.
    connected: (server) => {
      for (const state of states.values())
        if (state.record.configuration.target.server === server) void reconcile(state.record.run)
    },
    event: (server, generation, event) => ingest(server, generation, event),
    disconnected: (server, _generation, reason) => lose(server, reason),
  })

  // Verified runs (a checkpoint exists) are the associations worth observing; others have no confirmed session yet.
  const track = () => {
    const verified = (input.references.runs() ?? []).filter((record) => record.checkpoint !== undefined)

    for (const record of verified) {
      const existing = states.get(record.run)

      if (existing) {
        existing.record = record
        continue
      }

      states.set(record.run, initial(record))
      index.set(key(record.configuration.target.server, record.session), record.run)

      // A run added while its server is already connected would otherwise wait for the next reconnection.
      if (streams.connection(record.configuration.target.server)) queueMicrotask(() => void reconcile(record.run))
    }

    for (const [run, state] of states) {
      if (verified.some((record) => record.run === run)) continue

      if (state.flush) clearTimeout(state.flush)
      states.delete(run)
      state.sessions.forEach((_, session) => index.delete(key(state.record.configuration.target.server, session)))
    }

    streams.track(new Set(verified.map((record) => record.configuration.target.server)))
  }

  const initial = (record: RunRecord): RunState => {
    const last = record.observed

    return {
      record,
      revision: record.reserved,
      reserved: record.reserved,
      // After a reload nothing is known about the present until the stream reconnects and reconciles.
      execution: {
        state: "unknown",
        since: Date.now(),
        reason: "disconnected",
        lastObserved: last?.state,
        lastObservedAt: last?.at,
      },
      epoch: { execution: 0, interactions: 0, association: 0 },
      interactions: new Map(),
      text: new Map(),
      tools: new Map(),
      sessions: new Map([[record.session, { role: "run" }]]),
      gaps: [...record.gaps],
      reconciliation: { state: "never" },
      reconciledGeneration: 0,
      reconciledFrom: 0,
      origin: "none",
      pendingInput: 0,
      childActive: false,
      activeChildren: new Set(),
      boundary: undefined,
      owners: new Map(),
      childOwners: new Map(),
      reports: new Map(),
      revert: false,
      incomplete: false,
    }
  }

  /** The run's unsettled submission that reached the dispatch attempt: the only one native activity may belong to. */
  const dispatched = (state: RunState) =>
    state.record.submissions.findLast((item) => item.released === undefined && item.attempted !== undefined)

  // Who the activity observed now belongs to. Only delivery ties activity to a submission; before it, it is unknown.
  const ownership = (state: RunState) => {
    const current = dispatched(state)

    if (!current) return { origin: "external" } as const

    if (current.delivery.state === "delivered" && state.origin !== "external")
      return { origin: "kurisu", submission: current.id } as const

    return { origin: "unknown" } as const
  }

  // The run-level origin; external activity is never relabelled.
  // The run-level origin from one piece of activity: by default the run's current ownership, for message activity the
  // owner of that exact message, so late output of a settled submission is not taken for external work.
  const mark = (state: RunState, origin: "kurisu" | "unknown" | "external" = ownership(state).origin) => {
    if (state.origin === "external") return
    state.origin = origins[origin]
  }

  /** Applies one merge to a stored submission. A merge that changes nothing writes nothing. */
  const amend = (state: RunState, id: SubmissionId, change: (record: SubmissionRecord) => SubmissionRecord) => {
    const before = state.record.submissions.find((item) => item.id === id)

    if (!before || change(before) === before) return

    const written = input.references.update(state.record.run, (record) => ({
      ...record,
      submissions: record.submissions.map((item) => (item.id === id ? change(item) : item)),
    }))

    if (!written) {
      fail(state, "recording-failed")

      return
    }

    state.record = input.references.runs()?.find((record) => record.run === state.record.run) ?? state.record
  }

  // Whether a submission may be dispatched now. `except` is the submission being dispatched, which is not yet settled.
  const withheld = (state: RunState, except?: SubmissionId): WithheldReason | undefined => {
    if (state.failure !== undefined) return "recording-failed"

    if (!ready(state)) return "not-ready"

    if (state.record.preparation.state !== "ready") return "preparation"

    if (state.incomplete) return "inspection-incomplete"

    if (state.revert) return "staged-revert"

    if (state.record.submissions.some((item) => item.released === undefined && item.id !== except))
      return "submission-unresolved"

    if ((state.execution.state !== "ended" && state.execution.state !== "not-started") || state.childActive)
      return "native-busy"

    if (state.pendingInput > 0) return "pending-input"

    if ([...state.interactions.values()].some((item) => item.status.state === "pending")) return "interaction-pending"

    return undefined
  }

  // Revisions are reserved 256 at a time before use, so they keep increasing across reloads without a write per event.
  const allocate = (state: RunState) => {
    if (state.revision + 1 > state.reserved) {
      const reserved = state.reserved + 256
      const written = input.references.update(state.record.run, (record) => ({ ...record, reserved }))

      if (!written) {
        fail(state, "recording-failed")

        return undefined
      }

      state.reserved = reserved
    }

    state.revision += 1

    return state.revision
  }

  const fail = (state: RunState, failure: NonNullable<ObservationStatus["failure"]>) => {
    if (state.failure === undefined)
      input.log.write("error", "kurisu execution observation failed", { run: state.record.run, failure })
    state.failure = failure
  }

  const ready = (state: RunState) => {
    const server = state.record.configuration.target.server

    return (
      state.failure === undefined &&
      streams.connection(server) !== undefined &&
      state.reconciledGeneration === streams.generation(server) &&
      state.reconciliation.state === "current"
    )
  }

  const snapshot = (state: RunState, revision: number): ExecutionSnapshot => {
    const all = [...state.interactions.values()]
    const pending = all.filter((item) => item.status.state === "pending")
    const settled = all.filter((item) => item.status.state !== "pending").slice(-SETTLED)

    const latest = state.record.submissions.at(-1)
    const manifest = latest?.reports?.at(-1)
    const reason = withheld(state)

    const value: ExecutionSnapshot = {
      revision,
      at: Date.now(),
      task: state.record.task,
      run: state.record.run,
      native: { server: state.record.configuration.target.server, session: state.record.session },
      requested: state.record.configuration,
      observed: state.observed,
      preparation: state.record.preparation,
      submission: latest && {
        id: latest.id,
        key: latest.key,
        prompt: latest.prompt,
        admission: latest.admission,
        delivery: latest.delivery,
        end: latest.end,
        released: latest.released,
      },
      interruption: state.record.interruptions.findLast((item) => item.submission === latest?.id),
      execution: state.execution,
      connection: streams.status(state.record.configuration.target.server),
      observation: {
        readiness: ready(state) ? "ready" : "not-ready",
        reconciliation: state.reconciliation,
        origin: state.origin,
        pendingInput: state.pendingInput,
        failure: state.failure,
        eligibility: reason ? { state: "withheld", reason } : { state: "eligible" },
      },
      interactions: [...settled, ...pending].slice(-ExecutionLimits.list),
      interactionTotal: all.length,
      report:
        (latest && state.reports.get(latest.id)) ??
        (manifest ? { state: manifest.state, report: manifest.id, version: manifest.version } : { state: "none" }),
      gaps: state.gaps.slice(-GAPS),
      assessment: { state: "unassessed" },
    }

    // Interactions are the only part that can grow; drop the oldest (settled first) until the encoding fits.
    const interactions = [...value.interactions]

    while (!fits({ ...value, interactions }) && interactions.length > 0) interactions.shift()

    return { ...value, interactions }
  }

  // Outbound payloads are validated here: the host logs encoding failures instead of reporting them to the producer.
  const publishSnapshot = (state: RunState) => {
    const revision = allocate(state)
    waiters.forEach((wake) => wake())

    if (revision === undefined) return
    const value = snapshot(state, revision)

    if (Exit.isFailure(Schema.encodeUnknownExit(ExecutionSnapshot)(value))) {
      fail(state, "unrepresentable")

      return
    }

    input.emit.snapshot(value)
  }

  const publish = (state: RunState, observation: Observation) => {
    // The delivery boundary: recovered history is returned by `activity`, never delivered as something new.
    if (observation.delivery !== "live") {
      input.log.write("error", "kurisu execution refused recovered observation", { run: state.record.run })

      return
    }

    if (Exit.isFailure(Schema.encodeUnknownExit(Observation)(observation))) {
      fail(state, "unrepresentable")

      return
    }

    input.emit.observation(observation)

    // B never holds up ingestion: each listener runs later, and its failure or stall changes nothing here.
    for (const listener of listeners)
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => listener(observation))
          .catch(() => {
            if (!listenerFailed) input.log.write("warn", "kurisu observation listener failed", {})
            listenerFailed = true
          })
      })
  }

  const attribution = (state: RunState, session: SessionID): Attribution => {
    const tracked = state.sessions.get(session)

    return {
      session,
      role: tracked?.role ?? "untracked",
      parent: tracked?.parent,
      certainty: "exact",
    }
  }

  // An established owner as an origin. Nothing is unknown in a run that never dispatched a submission: it is external.
  const originOf = (state: RunState, owner: Owner) => {
    if (owner === "external") return { origin: "external" } as const

    if (owner !== undefined) return { origin: "kurisu", submission: owner } as const

    if (!state.record.submissions.some((item) => item.attempted !== undefined)) return { origin: "external" } as const

    return { origin: "unknown" } as const
  }

  // Fields shared by every live observation of a run. Message activity passes the owner of its exact message; other
  // observations take the run's current ownership.
  const base = (
    state: RunState,
    session: SessionID,
    revision: number,
    source: Source = {},
    message?: { readonly owner: Owner },
  ) => {
    const owner = message ? originOf(state, message.owner) : ownership(state)

    return {
      id: ObservationId.make(`kob_${crypto.randomUUID()}`),
      revision,
      at: Date.now(),
      association: {
        task: state.record.task,
        run: state.record.run,
        submission: owner.origin === "kurisu" ? owner.submission : undefined,
        certainty: owner.origin === "unknown" ? ("ambiguous" as const) : ("exact" as const),
      },
      source: {
        server: state.record.configuration.target.server,
        session,
        event: source.event,
        seq: source.seq,
      },
      attribution: attribution(state, session),
      activity: continuation(state.execution),
      delivery: "live" as const,
      origin: owner.origin,
    }
  }

  // Remembers a message's owner, keeping the most recent SEEN.
  const own = (state: RunState, key: string, owner: Owner) => {
    state.owners.delete(key)
    state.owners.set(key, owner)

    while (state.owners.size > SEEN) state.owners.delete(state.owners.keys().next().value ?? "")
  }

  // A message whose step was not seen (late output, a reload) gets its owner from native history order, never from
  // whichever submission is current. Until then it is published as unknown; afterwards it is published again.
  const recoverOwner = (state: RunState, session: SessionID, message: SessionMessage.ID) => {
    const id = `${state.record.run}/${session}/${message}`
    const server = state.record.configuration.target.server
    const connection = streams.connection(server)

    if (session !== state.record.session || !connection || resolving.has(id)) return
    resolving.add(id)
    const generation = streams.generation(server)

    void readHistory({ connection, session, signal: input.signal, through: message })
      .then((read) => {
        if (input.signal.aborted || streams.generation(server) !== generation || !read.ok || !read.value.complete)
          return
        const owners = messageOwners(state.record, read.value.messages)

        owners.forEach((owner, each) => {
          if (state.owners.get(`${session}/${each}`) === undefined) own(state, `${session}/${each}`, owner)
        })

        const adopt = (entry: { session: SessionID; message: SessionMessage.ID; owner: Owner; dirty: boolean }) => {
          const owner = owners.get(entry.message)

          if (entry.session !== session || entry.owner !== undefined || owner === undefined) return
          entry.owner = owner
          entry.dirty = true
        }

        state.text.forEach(adopt)
        state.tools.forEach(adopt)
        schedule(state)
      })
      .catch(() => undefined)
      .finally(() => resolving.delete(id))
  }

  /** Allocates a revision and publishes one live observation built from it. */
  const observe = (state: RunState, build: (revision: number) => Observation) => {
    const revision = allocate(state)

    if (revision !== undefined) publish(state, build(revision))
  }

  const gap = (state: RunState, value: ObservationGap) => {
    state.gaps = [...state.gaps, value].slice(-GAPS)
  }

  // Persists the compact last observation and gaps; a failure stops readiness but keeps the references intact.
  const remember = (state: RunState) => {
    const execution = state.execution
    const phase = execution.state === "unknown" ? execution.lastObserved : execution.state
    const at = execution.lastObservedAt

    const written = input.references.update(state.record.run, (record) => ({
      ...record,
      observed:
        phase && at !== undefined
          ? { state: phase, at, end: execution.state === "ended" ? execution.end : undefined }
          : record.observed,
      gaps: state.gaps.slice(-8),
    }))

    if (!written) fail(state, "recording-failed")
  }

  // Coalesced presentation of text and tool progress, at most every FLUSH ms per run.
  const schedule = (state: RunState) => {
    if (state.flush) return
    state.flush = setTimeout(() => {
      state.flush = undefined
      flush(state)
    }, FLUSH)
  }

  const flush = (state: RunState) => {
    if (state.flush) {
      clearTimeout(state.flush)
      state.flush = undefined
    }

    const server = state.record.configuration.target.server

    for (const entry of state.text.values()) {
      if (!entry.dirty) continue
      entry.dirty = false

      observe(state, (revision) => ({
        ...base(state, entry.session, revision, entry.source, { owner: entry.owner }),
        kind: "commentary",
        message: entry.message,
        ordinal: entry.ordinal,
        range: { start: 0, end: entry.total },
        phase: entry.final ? "final" : "partial",
        content: excerpt(entry.text, entry.total),
      }))
    }

    for (const entry of state.tools.values()) {
      if (!entry.dirty) continue
      entry.dirty = false

      observe(state, (revision) => ({
        ...base(state, entry.session, revision, entry.source, { owner: entry.owner }),
        kind: "tool",
        tool: { server, session: entry.session, message: entry.message, call: entry.call },
        name: entry.name,
        phase: entry.phase,
        summary: entry.summary,
        content: entry.content,
        error: entry.error,
      }))
    }
  }

  // Keeps a buffer bounded; dropping an entry that was never published is recorded as a gap, not hidden.
  const evict = <V extends { dirty: boolean }>(
    state: RunState,
    map: Map<string, V>,
    source: ObservationGap["source"],
  ) => {
    while (map.size > BUFFERED) {
      const oldest = map.keys().next().value

      if (oldest === undefined) return
      const entry = map.get(oldest)
      map.delete(oldest)

      if (entry?.dirty)
        gap(state, { source, description: "Live output exceeded the buffer; see native history", from: Date.now() })
    }
  }

  const duplicate = (server: ServerId, id: string) => {
    const memory = seen.get(server) ?? { order: [], set: new Set<string>() }
    seen.set(server, memory)

    if (memory.set.has(id)) return true
    memory.set.add(id)
    memory.order.push(id)

    if (memory.order.length > SEEN) memory.set.delete(memory.order.shift() ?? "")

    return false
  }

  // Interprets one event without awaiting anything. Events of unknown sessions are ignored unless a child-creation
  // event ties the session to a tracked parent; nothing is attributed by timing or text.
  const ingest = (server: ServerId, generation: number, raw: { readonly type: string }) => {
    if (!handledTypes.includes(raw.type) || streams.generation(server) !== generation) return
    const decodedEvent = Schema.decodeUnknownOption(Handled)(raw)

    if (Option.isNone(decodedEvent)) return
    const event = decodedEvent.value

    if (duplicate(server, event.id)) return

    if (event.type === "session.created") {
      const parent = event.data.parentID
      const run = parent ? index.get(key(server, parent)) : undefined
      const state = run ? states.get(run) : undefined

      if (state && parent) {
        adopt(state, event.data.sessionID, parent)

        // A child started now belongs to the turn that started it.
        if (state.sessions.has(event.data.sessionID))
          state.childOwners.set(
            event.data.sessionID,
            parent === state.record.session ? state.boundary : state.childOwners.get(parent),
          )
        state.epoch.execution += 1
        state.reconciliation = { state: "stale", since: Date.now() }
        publishSnapshot(state)
        void reconcile(state.record.run)
      }

      return
    }

    const session = event.type === "form.created" ? event.data.form.sessionID : event.data.sessionID
    const run = index.get(key(server, session))
    const state = run ? states.get(run) : undefined

    if (state) project(state, event)
  }

  const adopt = (state: RunState, session: SessionID, parent: SessionID) => {
    if (!state.sessions.has(parent) || state.sessions.has(session)) return

    // A child that cannot be tracked leaves the run's activity uninspectable: submission stays withheld.
    if (state.sessions.size >= SESSIONS) {
      state.incomplete = true

      return
    }

    state.sessions.set(session, { role: "child", parent })
    index.set(key(state.record.configuration.target.server, session), state.record.run)
  }

  const project = (state: RunState, event: Handled) => {
    const source: Source = {
      event: event.id,
      seq: "durable" in event && event.durable ? event.durable.seq : undefined,
    }

    const server = state.record.configuration.target.server

    switch (event.type) {
      case "session.step.started": {
        // A step's message belongs to the turn it started in; a child's to the turn that created the child.
        const session = event.data.sessionID
        own(
          state,
          `${session}/${event.data.assistantMessageID}`,
          session === state.record.session ? state.boundary : state.childOwners.get(session),
        )

        return
      }

      case "session.execution.started":
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        return lifecycle(state, event, source)

      case "session.text.started":
      case "session.text.delta":
      case "session.text.ended": {
        const id = `${event.data.sessionID}/${event.data.assistantMessageID}/${event.data.ordinal}`

        const entry = state.text.get(id) ?? {
          owner: state.owners.get(`${event.data.sessionID}/${event.data.assistantMessageID}`),
          session: event.data.sessionID,
          message: event.data.assistantMessageID,
          ordinal: event.data.ordinal,
          text: "",
          total: 0,
          final: false,
          dirty: false,
          source,
        }

        // The ending carries the full text and replaces whatever the fragments built.
        if (event.type === "session.text.ended") {
          entry.text = event.data.text.slice(0, ExecutionLimits.excerpt)
          entry.total = event.data.text.length
          entry.final = true
          entry.dirty = true
        }

        if (event.type === "session.text.delta" && !entry.final) {
          entry.text = (entry.text + event.data.delta).slice(0, ExecutionLimits.excerpt)
          entry.total += event.data.delta.length
          entry.dirty = true
        }

        entry.source = source
        state.text.delete(id)
        state.text.set(id, entry)
        evict(state, state.text, "commentary")

        if (entry.owner === undefined) recoverOwner(state, entry.session, entry.message)
        mark(state, originOf(state, entry.owner).origin)
        schedule(state)

        return
      }

      case "session.tool.input.started":
      case "session.tool.called":
      case "session.tool.progress":
      case "session.tool.success":
      case "session.tool.failed": {
        const id = `${event.data.sessionID}/${event.data.assistantMessageID}/${event.data.id}`

        const entry: ToolEntry = state.tools.get(id) ?? {
          owner: state.owners.get(`${event.data.sessionID}/${event.data.assistantMessageID}`),
          session: event.data.sessionID,
          message: event.data.assistantMessageID,
          call: bounded(event.data.id, 256, "unknown"),
          name: "unknown",
          phase: "called",
          dirty: false,
          source,
        }

        // The name arrives with the input; the call itself does not repeat it.
        if (event.type === "session.tool.input.started")
          entry.name = bounded(event.data.name, ExecutionLimits.label, "unknown")

        if (event.type === "session.tool.called") entry.summary = toolSummary(entry.name, event.data.input)

        // A result is authoritative; progress that arrives after it changes nothing.
        if (event.type === "session.tool.progress" && entry.phase !== "succeeded" && entry.phase !== "failed")
          entry.phase = "progress"

        if (event.type === "session.tool.success") {
          const text = contentText(event.data.content)
          entry.phase = "succeeded"
          entry.content = excerpt(text)
        }

        if (event.type === "session.tool.failed") {
          entry.phase = "failed"
          entry.error = nativeError(event.data.error)

          if (event.data.content) entry.content = excerpt(contentText(event.data.content))
        }

        entry.dirty = true
        entry.source = source
        state.tools.delete(id)
        state.tools.set(id, entry)
        evict(state, state.tools, "tool-output")

        if (entry.owner === undefined) recoverOwner(state, entry.session, entry.message)
        mark(state, originOf(state, entry.owner).origin)
        schedule(state)

        return
      }

      case "session.inbox.enqueued":
      case "session.inbox.delivered":
      case "session.inbox.cancelled": {
        if (event.data.sessionID !== state.record.session) return
        state.pendingInput = Math.max(0, state.pendingInput + (event.type === "session.inbox.enqueued" ? 1 : -1))
        state.epoch.execution += 1
        const own = state.record.submissions.find((item) => item.prompt === event.data.inboxID)
        const now = Date.now()

        // An external enqueue makes a new step ambiguous until native delivery establishes its user boundary.
        if (!own && event.type === "session.inbox.enqueued") state.boundary = undefined

        if (event.type === "session.inbox.delivered") state.boundary = own?.id ?? "external"

        if (own) {
          // The bridge's own prompt, matched by its exact native ID: admission, delivery or cancellation evidence.
          const merge = inboxFacts[event.type]
          amend(state, own.id, (record) => merge(record, now, "event"))

          if (event.type === "session.inbox.cancelled") void reconcile(state.record.run)
        }

        if (!own) {
          state.origin = "external"

          // Input KURISU did not admit is external work; the association stops accepting managed submissions.
          if (event.type === "session.inbox.enqueued") block(state, "external-activity")
        }

        publishSnapshot(state)

        return
      }

      case "session.shell.started": {
        // A shell command run from the native interface is work KURISU did not submit.
        if (event.data.sessionID !== state.record.session) return
        state.origin = "external"
        state.epoch.execution += 1
        block(state, "external-activity")
        publishSnapshot(state)

        return
      }

      case "session.synthetic": {
        // A restart notice is recovery of existing work, never a new submission.
        if (event.data.metadata?.notice !== "restart") return

        observe(state, (revision) => ({
          ...base(state, event.data.sessionID, revision, source),
          kind: "recovery",
          change: "restart-notice",
        }))

        return
      }

      case "session.agent.selected":
      case "session.model.selected":
      case "session.permissions":
      case "session.moved":
      case "session.deleted": {
        if (event.data.sessionID !== state.record.session) return
        // Configuration and placement are checked against the request by a read, never trusted from the event. Until
        // that read, nothing may be dispatched; a refresh already in flight is overtaken and reads again.
        state.epoch.association += 1
        state.reconciliation = { state: "stale", since: Date.now() }
        publishSnapshot(state)
        void reconcile(state.record.run)

        return
      }

      case "permission.asked": {
        const data = event.data

        const message = Option.getOrUndefined(
          data.source ? Schema.decodeUnknownOption(SessionMessage.ID)(data.source.messageID) : Option.none(),
        )

        interact(
          state,
          `permission/${data.id}`,
          permission(state, server, data, { state: "pending", since: Date.now() }, message),
          source,
          message && { owner: state.owners.get(`${data.sessionID}/${message}`) },
        )

        return
      }

      case "permission.replied": {
        const reply = event.data.reply
        // A rejection's feedback is not on the event, so a denial with feedback cannot be told apart here.
        const disposition = replies[reply]
        resolve(
          state,
          `permission/${event.data.requestID}`,
          { state: "resolved", at: Date.now(), source: "event", disposition },
          source,
        )

        return
      }

      case "form.created": {
        const interaction = form(state, server, event.data.form, { state: "pending", since: Date.now() })

        if (interaction) interact(state, `form/${event.data.form.id}`, interaction, source)

        return
      }

      case "form.replied":
      case "form.cancelled": {
        const disposition = event.type === "form.replied" ? "answered" : "cancelled"
        resolve(
          state,
          `form/${event.data.id}`,
          { state: "resolved", at: Date.now(), source: "event", disposition },
          source,
        )

        return
      }
    }
  }

  // Execution lifecycle. Pending text is published first so a terminal is never followed by stale progress; only the
  // run's own session sets its execution state, a child's period is reported as its activity.
  const lifecycle = (
    state: RunState,
    event: Extract<Handled, { type: `session.execution.${string}` }>,
    source: Source,
  ) => {
    const session = event.data.sessionID
    const end = terminal(event)
    const change = event.type === "session.execution.started" ? "started" : end ? "ended" : "suspended"
    const current = dispatched(state)
    flush(state)
    mark(state, session === state.record.session ? undefined : originOf(state, state.childOwners.get(session)).origin)
    state.epoch.execution += 1

    if (session !== state.record.session) {
      if (event.type === "session.execution.started") state.activeChildren.add(session)
      else state.activeChildren.delete(session)
      state.childActive = state.activeChildren.size > 0
      state.reconciliation = { state: "stale", since: Date.now() }
      void reconcile(state.record.run)
    }

    if (session === state.record.session) {
      const now = Date.now()
      const server = state.record.configuration.target.server

      state.execution =
        event.type === "session.execution.started"
          ? { state: "running", since: now, lastObservedAt: now }
          : end
            ? {
                state: "ended",
                at: now,
                lastObservedAt: now,
                end,
                ref: source.event ? { server, session, event: source.event, seq: source.seq } : undefined,
              }
            : { state: "suspended", since: now, lastObservedAt: now, cause: "native-shutdown" }
      remember(state)

      // A busy period with no dispatched submission was started elsewhere.
      if (event.type === "session.execution.started" && !current) block(state, "external-activity")

      // An end observed after delivery ends the submission's period; one before delivery belongs to older work.
      if (end && current)
        amend(state, current.id, (record) =>
          ended(
            record,
            now,
            end,
            "event",
            source.event ? { server, session, event: source.event, seq: source.seq } : undefined,
          ),
        )

      if (end && current) finishInterruptions(state, current.id, now, end)
    }

    // A finished submission is released by a reconciliation that finds nothing else pending.
    if (end && state.record.submissions.some((item) => item.released === undefined && finished(item)))
      void reconcile(state.record.run)

    observe(state, (revision) => ({
      ...base(state, session, revision, source),
      kind: "execution",
      change,
      end,
    }))
    publishSnapshot(state)
  }

  const interact = (
    state: RunState,
    id: string,
    interaction: Interaction,
    source: Source,
    message?: { readonly owner: Owner },
  ) => {
    state.interactions.delete(id)
    state.interactions.set(id, interaction)
    state.epoch.interactions += 1
    announce(state, interaction, source, message)
    publishSnapshot(state)
  }

  // Applies `change` to the run's stored interruptions when `which` selects any.
  const amendInterruptions = (
    state: RunState,
    which: (item: RunRecord["interruptions"][number]) => boolean,
    change: (item: RunRecord["interruptions"][number]) => RunRecord["interruptions"][number],
  ) => {
    if (!state.record.interruptions.some(which)) return

    const written = input.references.update(state.record.run, (record) => ({
      ...record,
      interruptions: record.interruptions.map((item) => (which(item) ? change(item) : item)),
    }))

    if (!written) return fail(state, "recording-failed")
    state.record = input.references.runs()?.find((record) => record.run === state.record.run) ?? state.record
  }

  // A stopped submission's ending is observed, never assumed from the acknowledgement. Work still known to continue
  // (an active child, pending input) is residual; otherwise the next quiet reconciliation decides.
  const finishInterruptions = (state: RunState, submission: SubmissionId, at: number, end: EndReason) =>
    amendInterruptions(
      state,
      (item) => item.submission === submission && item.ending.state === "not-observed",
      (item) => ({
        ...item,
        ending: { state: "observed", at, end },
        residual: state.childActive || state.pendingInput > 0 ? "known" : "not-inspectable",
      }),
    )

  const resolve = (state: RunState, id: string, status: InteractionStatus, source: Source) => {
    const existing = state.interactions.get(id)

    if (!existing) return
    const interaction = { ...existing, status }
    state.interactions.set(id, interaction)
    state.epoch.interactions += 1
    announce(state, interaction, source)
    publishSnapshot(state)

    if (state.record.submissions.some((item) => item.released === undefined && finished(item)))
      void reconcile(state.record.run)
  }

  const announce = (state: RunState, interaction: Interaction, source: Source, message?: { readonly owner: Owner }) => {
    const summary = Match.value(interaction).pipe(
      Match.discriminatorsExhaustive("kind")({
        permission: (item) => `${item.action} ${item.resources.join(", ")}`,
        question: (item) => item.questions.map((question) => question.question).join(" | "),
        form: (item) => item.title,
      }),
    )

    observe(state, (revision) => ({
      ...base(state, interaction.session, revision, source, message),
      kind: "interaction",
      interaction:
        interaction.kind === "permission"
          ? { kind: "permission", request: interaction.request }
          : { kind: interaction.kind, form: interaction.form },
      status: interaction.status,
      summary: {
        ...excerpt(summary, summary.length, ExecutionLimits.label),
        complete: interaction.complete && summary.length <= ExecutionLimits.label,
      },
    }))
  }

  const permission = (
    state: RunState,
    server: ServerId,
    request: Permission.Request,
    status: InteractionStatus,
    message?: SessionMessage.ID,
  ): Interaction => {
    const resources = request.resources.slice(0, DETAIL.resources).map((resource) => resource.slice(0, DETAIL.text))

    return {
      kind: "permission",
      server,
      session: request.sessionID,
      request: request.id,
      action: bounded(request.action, ExecutionLimits.label, "unknown"),
      resources,
      tool:
        message && request.source
          ? { server, session: request.sessionID, message, call: bounded(request.source.id, 256, "unknown") }
          : undefined,
      attribution: attribution(state, request.sessionID),
      status,
      observedAt: Date.now(),
      complete:
        resources.every((resource, position) => resource === request.resources[position]) &&
        resources.length === request.resources.length,
    }
  }

  // Questions keep their native identity, text and options; any other form stays a generic native form.
  const form = (
    state: RunState,
    server: ServerId,
    info: Form.Info,
    status: InteractionStatus,
  ): Interaction | undefined => {
    const session = Option.getOrUndefined(Schema.decodeUnknownOption(SessionID)(info.sessionID))

    if (!session) return undefined
    const kind = info.metadata?.kind

    const common = {
      server,
      session,
      form: info.id,
      title: bounded(info.title, ExecutionLimits.label, "Form"),
      attribution: attribution(state, session),
      status,
      observedAt: Date.now(),
    }

    if (kind !== "question")
      return {
        kind: "form",
        ...common,
        formKind: Option.getOrUndefined(Schema.decodeUnknownOption(Schema.NonEmptyString)(kind))?.slice(
          0,
          ExecutionLimits.label,
        ),
        complete: true,
      }

    const fields = info.fields.slice(0, DETAIL.questions)

    const questions = fields.map((field) => {
      const text = field.description ?? field.title ?? field.key
      const options = "options" in field && field.options ? field.options : []

      return {
        key: bounded(field.key, ExecutionLimits.label, "q"),
        question: text.slice(0, DETAIL.text),
        options: options.slice(0, DETAIL.options).map((option) => ({
          value: bounded(option.value, ExecutionLimits.label, "-"),
          label: bounded(option.label, ExecutionLimits.label, "-"),
          description: option.description?.slice(0, ExecutionLimits.label),
        })),
        multiple: field.type === "multiselect",
        whole: options.length <= DETAIL.options && text.length <= DETAIL.text,
      }
    })

    return {
      kind: "question",
      ...common,
      questions: questions.map((question) => ({
        key: question.key,
        question: question.question,
        options: question.options,
        multiple: question.multiple,
      })),
      complete: fields.length === info.fields.length && questions.every((question) => question.whole),
    }
  }

  // Blocks further managed work. Only a freshly evidenced browser-grant compatibility block may lift in refresh.
  const block = (state: RunState, reason: Block, divergent?: ObservedConfiguration["divergent"]) => {
    const current = state.record.preparation

    if (current.state !== "ready" && current.state !== "blocked") return

    const fields =
      current.state === "blocked" && current.reason === "divergent-configuration" && reason === current.reason
        ? [...new Set([...(current.divergent ?? []), ...(divergent ?? [])])]
        : divergent

    if (
      current.state === "blocked" &&
      rank(current.reason) >= rank(reason) &&
      !(reason === current.reason && (fields?.length ?? 0) > (current.divergent?.length ?? 0))
    )
      return

    const preparation: Preparation = {
      state: "blocked",
      at: Date.now(),
      reason,
      divergent: fields && fields.length > 0 ? fields : undefined,
    }

    if (!input.references.update(state.record.run, (record) => ({ ...record, preparation }))) {
      fail(state, "recording-failed")

      return
    }

    state.record = { ...state.record, preparation }
  }

  // Disconnection: keep the last observation and its time, and say the present is unknown.
  const lose = (server: ServerId, reason: StreamEnd) => {
    for (const state of states.values()) {
      if (state.record.configuration.target.server !== server) continue
      flush(state)
      // Partial text may have missed fragments and is dropped; tools keep their names, with nothing left to publish.
      state.text.clear()
      state.tools.forEach((entry) => (entry.dirty = false))
      const previous = state.execution

      if (previous.state !== "unknown") {
        state.execution = {
          state: "unknown",
          since: Date.now(),
          reason: "disconnected",
          lastObserved: previous.state,
          lastObservedAt: previous.lastObservedAt,
        }
        state.epoch.execution += 1
      }

      if (reason !== "untracked" && !open(state))
        gap(state, {
          source: "event-stream",
          description: `Stream ${reason}; live events were not received`,
          from: Date.now(),
        })
      state.reconciliation = { state: "stale", since: Date.now() }
      remember(state)
      publishSnapshot(state)
    }
  }

  // Reads native snapshots and merges them under the live state. Concurrent calls for a run share one refresh.
  const reconcile = (run: RunId): Promise<ReconcileReply> => {
    const existing = inflight.get(run)

    if (existing) return existing

    const work = refresh(run).finally(() => {
      inflight.delete(run)

      if (!again.delete(run) || input.signal.aborted) return
      void reconcile(run)
    })

    inflight.set(run, work)

    return work
  }

  const refresh = async (run: RunId): Promise<ReconcileReply> => {
    if (!input.references.runs()) return { result: "unavailable", reason: "store-invalid" }
    track()
    const state = states.get(run)

    if (!state) return { result: "unavailable", reason: "run-not-found" }
    const server = state.record.configuration.target.server
    const generation = streams.generation(server)
    // One connection for the whole refresh: the stream's when it is connected, else a fresh resolution.
    const connection = streams.connection(server) ?? connect(input.endpoints, server)

    if (!connection) return failed(state, "endpoint-unavailable")
    const start = { ...state.epoch }
    const began = Date.now()
    state.reconciliation = { state: "running", since: began }
    const facts = await read(state, connection)

    if (input.signal.aborted) return { result: "unavailable", reason: "unreachable" }

    // A newer generation reconciles for itself; facts read through an obsolete one are dropped.
    if (streams.generation(server) !== generation)
      return { result: "reconciled", snapshot: snapshot(state, state.revision) }

    if (!facts.ok) {
      retry(state, generation)

      return failed(state, facts.failure)
    }

    apply(state, facts.value, start)

    const stale =
      state.epoch.execution !== start.execution ||
      state.epoch.interactions !== start.interactions ||
      state.epoch.association !== start.association

    if (stale) {
      // Newer live facts survived the merge; read again so the skipped parts catch up.
      state.reconciliation = { state: "stale", since: Date.now() }
      again.add(run)
    }

    if (!stale) {
      state.reconciliation = { state: "current", at: Date.now() }
      state.reconciledGeneration = generation
      state.reconciledFrom = began
      const pending = retries.get(run)

      if (pending) clearTimeout(pending.timer)
      retries.delete(run)
      state.failure = undefined
      const preparation = state.record.preparation

      // Old builds blocked native-view handoffs. Recover only while the extra grant still proves the exception;
      // an exact match alone cannot explain a historical block, and stale/incomplete reads never lift one.
      if (
        preparation.state === "blocked" &&
        preparation.reason === "divergent-configuration" &&
        preparation.divergent?.length === 1 &&
        preparation.divergent[0] === "permissions" &&
        state.record.checkpoint &&
        !facts.value.incomplete &&
        state.origin !== "external" &&
        facts.value.session
      ) {
        const verdict = association(state.record, facts.value.session)

        if (verdict.kind === "match" && verdict.browserGrant) {
          const ready: Preparation = { state: "ready", at: Date.now() }

          const written = input.references.update(run, (record) => ({ ...record, preparation: ready }))

          if (written) state.record = { ...state.record, preparation: ready }

          if (!written) fail(state, "recording-failed")
        }
      }

      // Every stream gap still open ends here, including any a previous instance recorded before it was reloaded.
      const now = Date.now()
      const first = state.gaps.find((item) => item.source === "event-stream" && item.until === undefined)
      const closed = first ? { ...first, until: now } : undefined

      state.gaps = state.gaps.map((item) =>
        item.source === "event-stream" && item.until === undefined ? { ...item, until: now } : item,
      )

      // A compact notice for B: facts were restored, nothing historical is replayed as new.
      observe(state, (revision) => ({
        ...base(state, state.record.session, revision),
        kind: "recovery",
        change: closed ? "gap" : "reconciled",
        gap: closed,
        origin: dispatched(state) ? ownership(state).origin : "unknown",
      }))
      release(state, facts.value, now)
    }

    remember(state)
    publishSnapshot(state)

    return { result: "reconciled", snapshot: snapshot(state, state.revision) }
  }

  // A refresh that failed while the stream is still connected is retried; a reconnection reconciles on its own.
  const retry = (state: RunState, generation: number) => {
    const run = state.record.run
    const server = state.record.configuration.target.server

    if (input.signal.aborted || !streams.connection(server) || streams.generation(server) !== generation) return
    const previous = retries.get(run)

    if (previous) clearTimeout(previous.timer)
    const attempt = previous?.attempt ?? 0

    const timer = setTimeout(
      () => {
        if (streams.generation(server) === generation) void reconcile(run)
      },
      [1, 2, 4, 8, 16, 30][Math.min(attempt, 5)] * 1000,
    )

    retries.set(run, { attempt: attempt + 1, timer })
  }

  // A finished submission stops holding the slot once a current reconciliation finds the run's sessions idle with no
  // input or interaction waiting. Never because a reply returned, a window closed or Chat mode was selected.
  const release = (state: RunState, facts: Facts, now: number) => {
    const quiet =
      facts.session !== undefined &&
      !facts.incomplete &&
      !facts.active &&
      !facts.childActive &&
      facts.inbox.length === 0 &&
      ![...state.interactions.values()].some((item) => item.status.state === "pending")

    if (!quiet) return

    state.record.submissions
      .filter((item) => item.released === undefined && finished(item))
      .forEach((item) => amend(state, item.id, (record) => ({ ...record, released: record.released ?? now })))

    // A stopped submission whose run is now quiet has no residual work KURISU knows of (which is not proof that every
    // process stopped).
    amendInterruptions(
      state,
      (item) => item.ending.state === "observed" && item.residual === "not-inspectable",
      (item) => ({ ...item, residual: "none-known" }),
    )
  }

  const open = (state: RunState) =>
    state.gaps.some((item) => item.source === "event-stream" && item.until === undefined)

  const failed = (state: RunState, error: ReadFailure): ReconcileReply => {
    state.reconciliation = { state: "failed", at: Date.now(), error }
    publishSnapshot(state)

    return { result: "unavailable", reason: error }
  }

  const read = async (state: RunState, connection: NativeConnection) => {
    const client = connection.client
    const signal = input.signal
    const server = state.record.configuration.target.server
    const sessionID = state.record.session
    const got = decoded(await call((s) => client.session.get({ sessionID }, { signal: s }), signal), NativeSession)

    if (!got.ok && !got.missing) return got
    const sessions = new Map<SessionID, Tracked>([[sessionID, { role: "run" }]])

    const facts: Facts = {
      sessions,
      active: false,
      childActive: false,
      activeChildren: new Set(),
      incomplete: false,
      inbox: [],
      messages: [],
      found: new Map(),
      interactions: new Map(),
    }

    if (!got.ok) return { ok: true, value: facts } as const
    facts.session = got.value
    // Children are verified by the parent the service reports, breadth first, every page, bounded.
    const queue = [sessionID]

    // One parent's children, page by page. False when the tracking limit left some of them uninspected.
    const children = async (parent: SessionID, cursor?: string): Promise<Call<boolean>> => {
      const page = decoded(
        await call((s) => client.session.list({ parentID: parent, limit: 50, cursor }, { signal: s }), signal),
        NativeSessions,
      )

      if (!page.ok) return page
      const found = page.value.data.filter((child) => child.parentID === parent && !sessions.has(child.id))
      const room = Math.max(0, SESSIONS - sessions.size)

      found.slice(0, room).forEach((child) => {
        sessions.set(child.id, { role: "child", parent })
        queue.push(child.id)
      })

      if (found.length > room) return { ok: true, value: false }
      const next = page.value.cursor.next ?? undefined

      return next ? children(parent, next) : { ok: true, value: true }
    }

    while (queue.length > 0 && !facts.incomplete) {
      const parent = queue.shift()

      if (!parent) break
      const listed = await children(parent)

      if (!listed.ok) return listed
      facts.incomplete = !listed.value
    }

    const active = decoded(await call((s) => client.session.active({ signal: s }), signal), NativeActive)

    if (!active.ok) return active

    const inbox = decoded(
      await call((s) => client.session.inbox.list({ sessionID }, { signal: s }), signal),
      NativeInbox,
    )

    if (!inbox.ok) return inbox

    const messages = decoded(
      await call((s) => client.message.list({ sessionID, limit: 50, order: "desc" }, { signal: s }), signal),
      NativeMessages,
    )

    if (!messages.ok) return messages
    facts.active = Object.hasOwn(active.value, sessionID)
    facts.childActive = [...sessions.keys()].some((id) => id !== sessionID && Object.hasOwn(active.value, id))
    facts.activeChildren = new Set(
      [...sessions.keys()].filter((id) => id !== sessionID && Object.hasOwn(active.value, id)),
    )
    facts.inbox = inbox.value.map((item) => item.id)
    facts.messages = messages.value.data

    // A dispatched prompt not yet known to be delivered is looked up by its exact ID: the newest messages alone are no
    // evidence of absence.
    const unresolved = state.record.submissions.filter(
      (item) =>
        item.attempted !== undefined &&
        item.released === undefined &&
        item.delivery.state !== "delivered" &&
        item.delivery.state !== "cancelled",
    )

    for (const item of unresolved) {
      const message = decoded(
        await call((s) => client.session.message.get({ sessionID, messageID: item.prompt }, { signal: s }), signal),
        NativeMessage,
      )

      if (message.ok) facts.found.set(item.prompt, message.value)

      if (!message.ok && !message.missing) return message
    }

    for (const session of sessions.keys()) {
      const permissions = decoded(
        await call((s) => client.permission.list({ sessionID: session }, { signal: s }), signal),
        NativePermissions,
      )

      if (!permissions.ok) return permissions

      const forms = decoded(
        await call((s) => client.session.form.list({ sessionID: session }, { signal: s }), signal),
        NativeForms,
      )

      if (!forms.ok) return forms

      for (const request of permissions.value) {
        const message = request.source
          ? Schema.decodeUnknownOption(SessionMessage.ID)(request.source.messageID)
          : Option.none()

        facts.interactions.set(
          `permission/${request.id}`,
          permission(state, server, request, { state: "pending", since: Date.now() }, Option.getOrUndefined(message)),
        )
      }

      for (const info of forms.value) {
        const interaction = form(state, server, info, { state: "pending", since: Date.now() })

        if (interaction) facts.interactions.set(`form/${info.id}`, interaction)
      }
    }

    return { ok: true, value: facts } as const
  }

  const apply = (state: RunState, facts: Facts, start: RunState["epoch"]) => {
    const now = Date.now()

    for (const [session, tracked] of facts.sessions)
      if (tracked.role === "child" && tracked.parent) adopt(state, session, tracked.parent)

    state.incomplete = facts.incomplete

    if (state.epoch.execution === start.execution) {
      state.childActive = facts.childActive
      state.activeChildren = facts.activeChildren
      const owners = messageOwners(state.record, facts.messages)
      owners.forEach((owner, message) => state.owners.set(`${state.record.session}/${message}`, owner))

      while (state.owners.size > SEEN) state.owners.delete(state.owners.keys().next().value ?? "")
      state.boundary = facts.messages[0] ? owners.get(facts.messages[0].id) : undefined
    }

    const limited = state.gaps.some((item) => item.source === "background-activity" && item.until === undefined)

    if (facts.incomplete && !limited)
      gap(state, {
        source: "background-activity",
        description: `More than ${SESSIONS} sessions in the run; the rest were not inspected`,
        from: now,
      })

    if (!facts.incomplete && limited)
      state.gaps = state.gaps.map((item) =>
        item.source === "background-activity" && item.until === undefined ? { ...item, until: now } : item,
      )

    // A confirmed session that is gone stays missing: blocked, never recreated, its present unknown.
    if (!facts.session) {
      block(state, "missing-session")

      if (state.epoch.execution === start.execution)
        state.execution = { state: "unknown", since: now, reason: "not-inspectable", ...lastOf(state.execution) }

      return
    }

    const verdict = association(state.record, facts.session)

    if (verdict.kind === "identity-changed") block(state, "identity-changed")

    if (verdict.kind === "divergent") block(state, "divergent-configuration", verdict.fields)

    state.observed = {
      at: now,
      workspace: facts.session.location.directory,
      agent: facts.session.agent,
      model: facts.session.model,
      permissions: facts.session.permissions,
      divergent: verdict.kind === "divergent" ? verdict.fields : [],
    }

    state.revert = facts.session.revert !== undefined
    state.pendingInput = facts.inbox.length

    // The bridge's own prompts, found by exact ID in the inbox or the history, merge as snapshot evidence.
    state.record.submissions
      .filter((item) => item.attempted !== undefined && item.released === undefined)
      .forEach((item) => {
        const message = facts.found.get(item.prompt) ?? facts.messages.find((entry) => entry.id === item.prompt)

        if (message) amend(state, item.id, (record) => delivered(record, millis(message.time.created), "snapshot"))

        if (!message && facts.inbox.includes(item.prompt))
          amend(state, item.id, (record) => pending(record, now, "snapshot"))
      })

    // Anything the bridge did not submit is external: unmatched input or user turns, or a busy period with no
    // dispatched submission. Restart notices and other synthetic messages are not submissions.
    const own = new Set(state.record.submissions.map((item) => item.prompt))
    const current = dispatched(state)

    const external =
      facts.inbox.some((item) => !own.has(item)) ||
      facts.messages.some((item) => (item.type === "user" || item.type === "shell") && !own.has(item.id)) ||
      (facts.active && !current)

    if (external) {
      state.origin = "external"
      block(state, "external-activity")
    }

    // Completed managed history is not new external activity while the next submission is still being prepared.
    if (!external && facts.messages.some(isActivity) && (current || state.record.submissions.length === 0)) mark(state)

    // Live events that arrived during the reads win; this reconciliation does not overwrite them.
    if (state.epoch.execution === start.execution) {
      const execution = lifecycleOf(facts, state, current, now)
      state.execution = execution

      // An idle marker newer than the delivered prompt ends its period.
      if (current && execution.state === "ended")
        amend(state, current.id, (record) => ended(record, execution.at, execution.end, "snapshot", execution.ref))

      if (current && execution.state === "ended") finishInterruptions(state, current.id, execution.at, execution.end)
    }

    if (state.epoch.interactions !== start.interactions) return

    for (const [id, interaction] of state.interactions) {
      if (interaction.status.state !== "pending" || facts.interactions.has(id)) continue
      // Left the pending set with no observed reply: never read as approved, denied or answered.
      state.interactions.set(id, { ...interaction, status: { state: "gone", at: now, disposition: "unknown" } })
    }

    for (const [id, listed] of facts.interactions) {
      const existing = state.interactions.get(id)
      // Children found by this refresh were adopted above; attribution is taken from the tracked set now.
      const interaction = { ...listed, attribution: attribution(state, listed.session) }

      state.interactions.set(
        id,
        existing?.status.state === "pending"
          ? { ...interaction, observedAt: existing.observedAt, status: existing.status }
          : interaction,
      )
    }
  }

  /** Reads a bounded page of native history as recovered observations; nothing here is published. */
  const activity = async (run: RunId, session?: SessionID, cursor?: string): Promise<GetActivityReply> => {
    if (!input.references.runs()) return { result: "failed", error: "store-invalid" }
    track()
    const state = states.get(run)

    if (!state) return { result: "failed", error: "run-not-found" }
    const target = session ?? state.record.session

    if (!state.sessions.has(target)) return { result: "failed", error: "session-not-tracked" }
    const server = state.record.configuration.target.server
    const connection = streams.connection(server) ?? connect(input.endpoints, server)

    if (!connection) return { result: "failed", error: "endpoint-unavailable" }
    const query = cursor ? { cursor } : { order: "desc" as const }

    const answer = decoded(
      await call(
        (s) => connection.client.message.list({ sessionID: target, limit: HISTORY_MESSAGES, ...query }, { signal: s }),
        input.signal,
      ),
      NativeMessages,
    )

    if (!answer.ok) return { result: "failed", error: answer.failure }
    const owners = messageOwners(state.record, answer.value.data)
    const unknown = answer.value.data.findLast((item) => item.type === "assistant" && owners.get(item.id) === undefined)

    if (target === state.record.session && unknown) {
      const recovered = await readHistory({ connection, session: target, signal: input.signal, through: unknown.id })

      if (recovered.ok && recovered.value.complete)
        messageOwners(state.record, recovered.value.messages).forEach((owner, message) => owners.set(message, owner))
    }

    const items = answer.value.data
      .toReversed()
      .flatMap((message) =>
        history(state, target, message, target === state.record.session ? owners.get(message.id) : undefined),
      )

    const omitted = Math.max(0, items.length - ExecutionLimits.activityPage)
    const kept = items.slice(omitted)
    const next = answer.value.cursor.next ?? undefined

    // Shorten only excerpts, never identities, until the page fits the Ipc budget.
    for (const limit of [ExecutionLimits.excerpt, 1_024, 256, 0]) {
      const items = kept.map((item) => shorten(item, limit))

      const page: ActivityPage = {
        run,
        session: target,
        items,
        omitted,
        complete:
          omitted === 0 && items.every((item) => !("content" in item) || !item.content || item.content.complete),
        next: next && next.length <= ExecutionLimits.label ? next : undefined,
      }

      if (Exit.isSuccess(Schema.encodeUnknownExit(ActivityPage)(page)) && fits({ result: "available", page }))
        return { result: "available", page }
    }

    return { result: "failed", error: "unsupported-response" }
  }

  const history = (state: RunState, session: SessionID, message: NativeMessage, owner: Owner): Observation[] => {
    if (message.type !== "assistant") return []

    const common = {
      revision: state.revision,
      at: millis(message.time.created),
      association: {
        task: state.record.task,
        run: state.record.run,
        submission: owner === undefined || owner === "external" ? undefined : owner,
        certainty: owner === undefined ? ("ambiguous" as const) : ("exact" as const),
      },
      source: { server: state.record.configuration.target.server, session },
      attribution: attribution(state, session),
      activity: "unknown" as const,
      delivery: "recovered" as const,
      origin:
        owner === undefined ? ("unknown" as const) : owner === "external" ? ("external" as const) : ("kurisu" as const),
    }

    let ordinal = 0

    return message.content.flatMap((part, position): Observation[] => {
      const id = ObservationId.make(`kob_${message.id.slice(4, 44)}_${position}`)

      if (part.type === "text") {
        ordinal += 1

        return [
          {
            ...common,
            id,
            kind: "commentary",
            message: message.id,
            ordinal: ordinal - 1,
            range: { start: 0, end: part.text.length },
            phase: "final",
            content: excerpt(part.text),
          },
        ]
      }

      if (part.type !== "tool") return []
      const tool = part.state

      const content =
        tool.status === "completed" || (tool.status === "error" && tool.content)
          ? excerpt(contentText(tool.content ?? []))
          : undefined

      return [
        {
          ...common,
          id,
          kind: "tool",
          tool: { server: common.source.server, session, message: message.id, call: bounded(part.id, 256, "unknown") },
          name: bounded(part.name, ExecutionLimits.label, "unknown"),
          phase: phaseOf(tool.status),
          summary: tool.status === "streaming" ? undefined : toolSummary(part.name, tool.input),
          content,
          error: tool.status === "error" ? nativeError(tool.error) : undefined,
        },
      ]
    })
  }

  /** Resolves true once the run's stream is connected and the run was reconciled on it; false on timeout or abort. */
  const whenReady = (run: RunId, options: { readonly signal: AbortSignal; readonly timeout: number }) =>
    new Promise<boolean>((done) => {
      const finish = (value: boolean) => {
        waiters.delete(check)
        clearTimeout(timer)
        done(value)
      }

      const check = () => {
        const state = states.get(run)

        if (state && ready(state)) finish(true)
      }

      const timer = setTimeout(() => finish(false), options.timeout)
      options.signal.addEventListener("abort", () => finish(false), { once: true })
      waiters.add(check)
      check()
    })

  const current = (run: RunId): GetExecutionReply => {
    if (!input.references.runs()) return { result: "failed", error: "store-invalid" }
    track()
    const state = states.get(run)

    if (!state) return { result: "failed", error: "run-not-found" }

    return { result: "available", snapshot: snapshot(state, state.revision) }
  }

  /**
   * Whether `submission` may be dispatched to the run now. The guard records the stream generation and association
   * revision it was decided under.
   */
  const eligibility = (
    run: RunId,
    submission: SubmissionId,
  ): { readonly ok: true; readonly guard: DispatchGuard } | { readonly ok: false; readonly reason: WithheldReason } => {
    const state = states.get(run)

    if (!state) return { ok: false, reason: "not-ready" }
    const reason = withheld(state, submission)

    if (reason) return { ok: false, reason }
    const server = state.record.configuration.target.server

    return {
      ok: true,
      guard: { run, submission, generation: streams.generation(server), association: state.epoch.association },
    }
  }

  /**
   * Starts the dispatch only if the guard still holds: same stream generation and association revision, and a freshly
   * resolved endpoint identical to the stream's. `start` runs synchronously with the stream's client, so no other work
   * runs between this check, the durable marker and the request; it returns undefined when the marker could not be
   * written, and then nothing is sent.
   */
  const dispatch = <A>(
    guard: DispatchGuard,
    start: (client: NativeConnection["client"]) => A | undefined,
    operation: "prompt" | "interrupt" = "prompt",
  ):
    | { readonly result: "changed" }
    | { readonly result: "unrecorded" }
    | { readonly result: "started"; readonly value: A } => {
    const state = states.get(guard.run)

    if (!state) return { result: "changed" }
    const server = state.record.configuration.target.server
    const connection = streams.connection(server)

    if (
      !connection ||
      connect(input.endpoints, server)?.fingerprint !== connection.fingerprint ||
      streams.generation(server) !== guard.generation ||
      state.epoch.association !== guard.association
    )
      return { result: "changed" }
    const value = start(connection.client)

    if (value === undefined) return { result: "unrecorded" }
    const now = Date.now()
    state.record = input.references.runs()?.find((record) => record.run === guard.run) ?? state.record
    // Dispatched but not yet observed. A refresh already in flight read the session before this and must not end it.

    if (operation === "prompt") {
      state.execution = { state: "starting", since: now, lastObservedAt: state.execution.lastObservedAt ?? now }
      state.epoch.execution += 1
    }

    publishSnapshot(state)

    return { result: "started", value }
  }

  /** The owner could not record control state for the run: readiness and submission stay off until reconciled. */
  const unrecorded = (run: RunId) => {
    const state = states.get(run)

    if (!state) return
    fail(state, "recording-failed")
    publishSnapshot(state)
  }

  /** The owner changed the run's stored record: take it up and publish. */
  const changed = (run: RunId) => {
    track()
    const state = states.get(run)

    if (state) publishSnapshot(state)
  }

  /**
   * Whether `submission` can be stopped now: it is the run's dispatched, delivered submission and the run session is
   * observed running, on a connected and reconciled run whose activity is KURISU's. The guard records the stream
   * generation and association revision for `dispatch`.
   */
  const control = (
    run: RunId,
    submission: SubmissionId,
  ):
    | { readonly ok: true; readonly guard: DispatchGuard }
    | { readonly ok: false; readonly reason: "not-active" | "unavailable" } => {
    track()
    const state = states.get(run)

    if (!state || !ready(state) || state.incomplete) return { ok: false, reason: "unavailable" }
    const current = dispatched(state)

    if (
      current?.id !== submission ||
      current.end !== undefined ||
      current.delivery.state !== "delivered" ||
      state.execution.state !== "running"
    )
      return { ok: false, reason: "not-active" }

    if (state.origin === "external" || state.record.preparation.state !== "ready")
      return { ok: false, reason: "unavailable" }
    const server = state.record.configuration.target.server

    return {
      ok: true,
      guard: { run, submission, generation: streams.generation(server), association: state.epoch.association },
    }
  }

  const report = (run: RunId, submission: SubmissionId, status: ReportStatus, announce = false) => {
    track()
    const state = states.get(run)

    if (!state) return
    state.reports.set(submission, status)

    if (announce && status.report && status.version) {
      const id = status.report
      const version = status.version
      flush(state)
      observe(state, (revision) => ({
        ...base(state, state.record.session, revision, {}, { owner: submission }),
        kind: "report",
        report: id,
        version,
        status,
      }))
    }

    publishSnapshot(state)
  }

  /**
   * A run whose activity KURISU did not start, reconciled now and found idle with nothing waiting, no longer holds
   * the active slot.
   */
  const quiet = (run: RunId) => {
    const state = states.get(run)

    // Only a reconciliation after the block was recorded counts: the block itself saw work the cached facts may predate.
    return (
      state !== undefined &&
      ready(state) &&
      state.reconciliation.state === "current" &&
      state.reconciledFrom > state.record.preparation.at &&
      !state.incomplete &&
      (state.execution.state === "ended" || state.execution.state === "not-started") &&
      !state.childActive &&
      state.pendingInput === 0 &&
      ![...state.interactions.values()].some((item) => item.status.state === "pending")
    )
  }

  /** Cached facts that refuse a continuation at once; a later check decides everything else. */
  const refusal = (run: RunId) => {
    const state = states.get(run)

    if (!state) return undefined

    if (state.revert) return "staged-revert" as const

    if ([...state.interactions.values()].some((item) => item.status.state === "pending"))
      return "interaction-pending" as const

    return undefined
  }

  input.signal.addEventListener(
    "abort",
    () => {
      for (const state of states.values()) if (state.flush) clearTimeout(state.flush)
      retries.forEach((pending) => clearTimeout(pending.timer))
      listeners.clear()
      waiters.clear()
    },
    { once: true },
  )

  return {
    track,
    snapshot: current,
    reconcile,
    activity,
    whenReady,
    eligibility,
    dispatch,
    control,
    report,
    changed,
    unrecorded,
    quiet,
    refusal,
    /** Registers B's consumer of live observations. It runs after ingestion and is never awaited. */
    observe(listener: ObservationListener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}

// The run session's lifecycle from a snapshot, under the dispatched submission: an idle marker before its delivery is
// older work, so a dispatched prompt not yet delivered is `starting`, or `unknown` when its admission is uncertain and no
// evidence of it was found. An end after delivery is recorded on the submission.
function lifecycleOf(facts: Facts, state: RunState, current: SubmissionRecord | undefined, now: number): Execution {
  const derived = derive(facts, state, now)

  if (!current || current.delivery.state === "cancelled") return derived
  const idle = derived.state === "ended" || derived.state === "not-started"

  if (current.delivery.state === "delivered" || !idle) return derived

  if (current.admission.state === "uncertain" && !facts.inbox.includes(current.prompt))
    return { state: "unknown", since: now, reason: "uncertain-submission", ...lastOf(state.execution) }

  return { state: "starting", since: now, lastObservedAt: now }
}

function continuation(execution: Execution) {
  if (execution.state === "running" || execution.state === "starting") return "continuing" as const

  if (execution.state === "suspended") return "suspended" as const

  if (execution.state === "ended") return "ended" as const

  return "unknown" as const
}

function lastOf(execution: Execution) {
  if (execution.state === "unknown")
    return {
      lastObserved: execution.lastObserved,
      lastObservedAt: execution.lastObservedAt,
    }

  return { lastObserved: execution.state, lastObservedAt: execution.lastObservedAt }
}

function terminal(event: { readonly type: string; readonly data: object } & Handled): EndReason | undefined {
  if (event.type === "session.execution.succeeded") return { kind: "completed" }

  if (event.type === "session.execution.failed") return { kind: "error", error: nativeError(event.data.error) }

  if (event.type === "session.execution.interrupted" && event.data.reason !== "shutdown")
    return { kind: "interrupted", by: event.data.reason }

  return undefined
}

function nativeError(error: { readonly type: string; readonly message: string }) {
  return {
    type: bounded(error.type, ExecutionLimits.label, "error"),
    message: error.message.slice(0, ExecutionLimits.excerpt),
  }
}

function toolSummary(name: string, input: Extract<Handled, { type: "session.tool.called" }>["data"]["input"]) {
  // shortcut: only shipped command/path inputs are summarised; add fields when another tool needs a useful label.
  if (name !== "shell" && !["read", "write", "edit", "glob", "grep"].includes(name)) return undefined

  const text = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.NonEmptyString)(name === "shell" ? input.command : input.path),
  )

  return text ? excerpt(text, text.length, ExecutionLimits.label) : undefined
}

function contentText(content: ReadonlyArray<{ readonly type: string; readonly text?: string }>) {
  return content.flatMap((item) => (item.type === "text" && item.text ? [item.text] : [])).join("\n")
}

function phaseOf(status: "streaming" | "running" | "completed" | "error") {
  if (status === "completed") return "succeeded" as const

  if (status === "error") return "failed" as const

  if (status === "running") return "progress" as const

  return "called" as const
}

function shorten(observation: Observation, limit: number): Observation {
  if (!("content" in observation) || !observation.content || observation.content.text.length <= limit)
    return observation
  const content = observation.content

  return {
    ...observation,
    content: { text: content.text.slice(0, limit), complete: false, total: content.total ?? content.text.length },
  }
}

/** The run-level origin each kind of observed activity sets. */
const origins = { kurisu: "managed", unknown: "uncertain", external: "external" } as const

/** What each inbox event of the bridge's own prompt establishes. */
const inboxFacts = {
  "session.inbox.enqueued": pending,
  "session.inbox.delivered": delivered,
  "session.inbox.cancelled": cancelled,
} as const

/** Native permission replies and the disposition each records. A rejection's feedback is not on the event. */
const replies = { once: "allowed-once", always: "allowed-always", reject: "denied" } as const

const strength: readonly Block[] = [
  "external-activity",
  "creation-rejected",
  "divergent-configuration",
  "identity-changed",
  "missing-session",
]

function rank(reason: Block) {
  return strength.indexOf(reason)
}

function isActivity(message: NativeMessage) {
  return ["user", "assistant", "synthetic", "shell", "compaction", "skill", "system", "idle"].includes(message.type)
}

// The newest activity message decides: an older idle marker never ends newer work, and absence from the active set
// alone proves nothing. A period the snapshot cannot establish stays unknown.
function derive(facts: Facts, state: RunState, now: number): Execution {
  const previous = state.execution

  if (facts.active)
    return { state: "running", since: previous.state === "running" ? previous.since : now, lastObservedAt: now }
  const newest = facts.messages.find(isActivity)

  if (!newest) return { state: "not-started", lastObservedAt: now }

  if (newest.type === "idle") {
    // The idle message omits the interruption reason; retain it only for this exact observed terminal.
    const observed = state.record.submissions.find(
      (item) => item.end?.ref && SessionMessage.ID.fromEvent(item.end.ref.event) === newest.id,
    )?.end

    return {
      state: "ended",
      at: millis(newest.time.created),
      lastObservedAt: now,
      end: observed?.end ?? idleEnd(newest),
      ref: observed?.ref,
    }
  }

  if (previous.state === "suspended") return { ...previous, lastObservedAt: now }

  return { state: "unknown", since: now, reason: "not-inspectable", ...lastOf(previous) }
}

function idleEnd(message: Extract<NativeMessage, { type: "idle" }>): EndReason {
  if (message.outcome === "succeeded") return { kind: "completed" }

  if (message.outcome === "failed")
    return { kind: "error", error: message.error ? nativeError(message.error) : { type: "error", message: "" } }

  return { kind: "interrupted", by: "unknown" }
}
