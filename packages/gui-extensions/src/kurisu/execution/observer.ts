import { DateTime, Exit, Option, Schema } from "effect"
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
} from "../contract"
import {
  NativeActive,
  NativeForms,
  NativeInbox,
  NativeMessages,
  NativePermissions,
  NativeSession,
  NativeSessions,
  association,
  call,
  connect,
  decoded,
  type NativeConnection,
  type NativeMessage,
} from "./native"
import type { RunRecord } from "./references"
import { createStreams, type StreamEnd } from "./stream"

// Observes the native sessions of verified runs: one stream per server (stream.ts), events projected into per-run
// state, and snapshot reconciliation after every (re)connection. Read-only toward OpenCode. Live observations go to A
// as Ipc events and to B through `observe`; recovered history is only ever returned by `activity`.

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
  session: SessionID
  message: SessionMessage.ID
  call: string
  name: string
  phase: "called" | "progress" | "succeeded" | "failed"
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
  /** Live changes to execution and interactions; a reconciliation that started before one does not overwrite it. */
  epoch: { execution: number; interactions: number }
  interactions: Map<string, Interaction>
  text: Map<string, TextEntry>
  tools: Map<string, ToolEntry>
  sessions: Map<SessionID, Tracked>
  gaps: ObservationGap[]
  reconciliation: ObservationStatus["reconciliation"]
  reconciledGeneration: number
  origin: ObservationStatus["origin"]
  pendingInput: number
  failure?: NonNullable<ObservationStatus["failure"]>
  flush?: ReturnType<typeof setTimeout>
}

type Facts = {
  session?: typeof NativeSession.Type
  sessions: Map<SessionID, Tracked>
  active: boolean
  pendingInput: number
  messages: readonly NativeMessage[]
  interactions: Map<string, Interaction>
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
      epoch: { execution: 0, interactions: 0 },
      interactions: new Map(),
      text: new Map(),
      tools: new Map(),
      sessions: new Map([[record.session, { role: "run" }]]),
      gaps: [...record.gaps],
      reconciliation: { state: "never" },
      reconciledGeneration: 0,
      origin: "none",
      pendingInput: 0,
    }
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

    const value: ExecutionSnapshot = {
      revision,
      at: Date.now(),
      task: state.record.task,
      run: state.record.run,
      native: { server: state.record.configuration.target.server, session: state.record.session },
      requested: state.record.configuration,
      observed: state.observed,
      preparation: state.record.preparation,
      execution: state.execution,
      connection: streams.status(state.record.configuration.target.server),
      observation: {
        readiness: ready(state) ? "ready" : "not-ready",
        reconciliation: state.reconciliation,
        origin: state.origin,
        pendingInput: state.pendingInput,
        failure: state.failure,
      },
      interactions: [...settled, ...pending].slice(-ExecutionLimits.list),
      interactionTotal: all.length,
      report: { state: "none" },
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

  // Fields shared by every live observation of a run.
  const base = (state: RunState, session: SessionID, revision: number, source: Source = {}) => ({
    id: ObservationId.make(`kob_${crypto.randomUUID()}`),
    revision,
    at: Date.now(),
    association: { task: state.record.task, run: state.record.run, certainty: "exact" as const },
    source: {
      server: state.record.configuration.target.server,
      session,
      event: source.event,
      seq: source.seq,
    },
    attribution: attribution(state, session),
    activity: continuation(state.execution),
    delivery: "live" as const,
    origin: "external" as const,
  })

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
        ...base(state, entry.session, revision, entry.source),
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
        ...base(state, entry.session, revision, entry.source),
        kind: "tool",
        tool: { server, session: entry.session, message: entry.message, call: entry.call },
        name: entry.name,
        phase: entry.phase,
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

      if (state && parent) adopt(state, event.data.sessionID, parent)

      return
    }

    const session = event.type === "form.created" ? event.data.form.sessionID : event.data.sessionID
    const run = index.get(key(server, session))
    const state = run ? states.get(run) : undefined

    if (state) project(state, event)
  }

  const adopt = (state: RunState, session: SessionID, parent: SessionID) => {
    if (!state.sessions.has(parent) || state.sessions.has(session) || state.sessions.size >= SESSIONS) return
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
        state.origin = "external"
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
        state.origin = "external"
        schedule(state)

        return
      }

      case "session.inbox.enqueued":
      case "session.inbox.delivered":
      case "session.inbox.cancelled": {
        if (event.data.sessionID !== state.record.session) return
        state.pendingInput = Math.max(0, state.pendingInput + (event.type === "session.inbox.enqueued" ? 1 : -1))
        state.origin = "external"
        state.epoch.execution += 1

        // Input KURISU did not admit is external work; the association stops accepting managed submissions.
        if (event.type === "session.inbox.enqueued") block(state, "external-activity")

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
        // Configuration and placement are checked against the request by a read, never trusted from the event.
        if (event.data.sessionID === state.record.session) void reconcile(state.record.run)

        return
      }

      case "permission.asked": {
        const data = event.data

        const message = data.source
          ? Schema.decodeUnknownOption(SessionMessage.ID)(data.source.messageID)
          : Option.none()

        interact(
          state,
          `permission/${data.id}`,
          permission(state, server, data, { state: "pending", since: Date.now() }, Option.getOrUndefined(message)),
          source,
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
    flush(state)
    state.origin = "external"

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
      state.epoch.execution += 1
      remember(state)

      if (event.type === "session.execution.started") block(state, "external-activity")
    }

    observe(state, (revision) => ({
      ...base(state, session, revision, source),
      kind: "execution",
      change,
      end,
    }))
    publishSnapshot(state)
  }

  const interact = (state: RunState, id: string, interaction: Interaction, source: Source) => {
    state.interactions.delete(id)
    state.interactions.set(id, interaction)
    state.epoch.interactions += 1
    announce(state, interaction, source)
    publishSnapshot(state)
  }

  const resolve = (state: RunState, id: string, status: InteractionStatus, source: Source) => {
    const existing = state.interactions.get(id)

    if (!existing) return
    const interaction = { ...existing, status }
    state.interactions.set(id, interaction)
    state.epoch.interactions += 1
    announce(state, interaction, source)
    publishSnapshot(state)
  }

  const announce = (state: RunState, interaction: Interaction, source: Source) => {
    const summary =
      interaction.kind === "permission"
        ? `${interaction.action} ${interaction.resources.join(", ")}`
        : interaction.title

    observe(state, (revision) => ({
      ...base(state, interaction.session, revision, source),
      kind: "interaction",
      interaction:
        interaction.kind === "permission"
          ? { kind: "permission", request: interaction.request }
          : { kind: interaction.kind, form: interaction.form },
      status: interaction.status,
      summary: excerpt(summary, summary.length, ExecutionLimits.label),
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
      const text = field.title ?? field.description ?? field.key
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

  // Blocks further managed work. A block never lifts automatically; a stronger reason may replace a weaker one.
  const block = (state: RunState, reason: Block, divergent?: ObservedConfiguration["divergent"]) => {
    const current = state.record.preparation

    if (current.state !== "ready" && current.state !== "blocked") return

    if (current.state === "blocked" && rank(current.reason) >= rank(reason)) return

    const preparation: Preparation = {
      state: "blocked",
      at: Date.now(),
      reason,
      divergent: divergent && divergent.length > 0 ? divergent : undefined,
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
    state.reconciliation = { state: "running", since: Date.now() }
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
    const stale = state.epoch.execution !== start.execution || state.epoch.interactions !== start.interactions

    if (stale) {
      // Newer live facts survived the merge; read again so the skipped parts catch up.
      state.reconciliation = { state: "stale", since: Date.now() }
      again.add(run)
    }

    if (!stale) {
      state.reconciliation = { state: "current", at: Date.now() }
      state.reconciledGeneration = generation
      const pending = retries.get(run)

      if (pending) clearTimeout(pending.timer)
      retries.delete(run)
      state.failure = undefined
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
      }))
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
    const facts: Facts = { sessions, active: false, pendingInput: 0, messages: [], interactions: new Map() }

    if (!got.ok) return { ok: true, value: facts } as const
    facts.session = got.value
    // Children are verified by the parent the service reports, breadth first and bounded.
    const queue = [sessionID]

    while (queue.length > 0 && sessions.size < SESSIONS) {
      const parent = queue.shift()

      if (!parent) break

      const children = decoded(
        await call((s) => client.session.list({ parentID: parent, limit: 50 }, { signal: s }), signal),
        NativeSessions,
      )

      if (!children.ok) return children

      for (const child of children.value.data) {
        if (child.parentID !== parent || sessions.has(child.id) || sessions.size >= SESSIONS) continue
        sessions.set(child.id, { role: "child", parent })
        queue.push(child.id)
      }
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
    facts.pendingInput = inbox.value.length
    facts.messages = messages.value.data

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

    state.pendingInput = facts.pendingInput

    if (facts.active || facts.pendingInput > 0 || facts.messages.some(isActivity)) state.origin = "external"

    if (facts.active || facts.pendingInput > 0) block(state, "external-activity")

    // Live events that arrived during the reads win; this reconciliation does not overwrite them.
    if (state.epoch.execution === start.execution) state.execution = derive(facts, state.execution, now)

    if (state.epoch.interactions !== start.interactions) return

    for (const [id, interaction] of state.interactions) {
      if (interaction.status.state !== "pending" || facts.interactions.has(id)) continue
      // Left the pending set with no observed reply: never read as approved, denied or answered.
      state.interactions.set(id, { ...interaction, status: { state: "gone", at: now, disposition: "unknown" } })
    }

    for (const [id, interaction] of facts.interactions) {
      const existing = state.interactions.get(id)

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
    const items = [...answer.value.data].reverse().flatMap((message) => history(state, target, message))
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

  const history = (state: RunState, session: SessionID, message: NativeMessage): Observation[] => {
    if (message.type !== "assistant") return []

    const common = {
      revision: state.revision,
      at: millis(message.time.created),
      association: { task: state.record.task, run: state.record.run, certainty: "exact" as const },
      source: { server: state.record.configuration.target.server, session },
      attribution: attribution(state, session),
      activity: "unknown" as const,
      delivery: "recovered" as const,
      origin: "external" as const,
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
    /** Registers B's consumer of live observations. It runs after ingestion and is never awaited. */
    observe(listener: ObservationListener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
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
function derive(facts: Facts, previous: Execution, now: number): Execution {
  if (facts.active)
    return { state: "running", since: previous.state === "running" ? previous.since : now, lastObservedAt: now }
  const newest = facts.messages.find(isActivity)

  if (!newest) return { state: "not-started", lastObservedAt: now }

  if (newest.type === "idle")
    return { state: "ended", at: millis(newest.time.created), lastObservedAt: now, end: idleEnd(newest) }

  if (previous.state === "suspended") return { ...previous, lastObservedAt: now }

  return { state: "unknown", since: now, reason: "not-inspectable", ...lastOf(previous) }
}

function idleEnd(message: Extract<NativeMessage, { type: "idle" }>): EndReason {
  if (message.outcome === "succeeded") return { kind: "completed" }

  if (message.outcome === "failed")
    return { kind: "error", error: message.error ? nativeError(message.error) : { type: "error", message: "" } }

  return { kind: "interrupted", by: "unknown" }
}
