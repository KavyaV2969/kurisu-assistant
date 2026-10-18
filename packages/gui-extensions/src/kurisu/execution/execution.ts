import { DateTime, Exit, Option, Schema, Struct } from "effect"
import { ClientError, OpenCode } from "@opencode/client/promise"
import { ServerInfo } from "@opencode/protocol/groups/server"
import { Location } from "@opencode/schema/location"
import { Session } from "@opencode/schema/session"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import type { Persisted } from "../../sdk/core"
import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  ExecutionLimits,
  Preparation,
  RunConfiguration,
  RunId,
  TaskId,
  Timestamp,
  type ConfigurationField,
  type InspectFailure,
  type InspectServerReply,
  type ServerId,
} from "../contract"

// The KURISU execution owner, one per main instance. This milestone prepares and validates native session
// associations only: it never sends a prompt, resumes, interrupts or deletes anything. See
// docs/kurisu/execution-contract.md for the semantics.

/** Bound on each native request, so a stalled service cannot hold the single owner forever. */
const REQUEST_TIMEOUT = 15_000

/** One run's persisted association. `checkpoint` is the native identity seen when it was last verified. */
const RunRecord = Schema.Struct({
  run: RunId,
  task: TaskId,
  configuration: RunConfiguration,
  session: SessionID,
  created: Timestamp,
  preparation: Preparation,
  checkpoint: Schema.optional(Schema.Struct({ project: Schema.String, created: Schema.Finite })),
})

type RunRecord = typeof RunRecord.Type

/**
 * The stored envelope. The store itself holds raw JSON so that a record this version cannot read is kept for diagnosis
 * instead of silently reading as empty.
 */
const References = Schema.Struct({ version: Schema.Literal(1), runs: Schema.Array(RunRecord) })

type References = typeof References.Type

/** The native session as the public API returns it (`Session.Info` with a public location). */
const NativeSession = Schema.Struct({ ...Struct.omit(Session.Info.fields, ["location"]), location: Location.PublicRef })

type NativeSession = typeof NativeSession.Type

const NativeActive = Schema.Record(SessionID, Schema.Struct({ type: Schema.Literal("running") }))

const NativeInbox = Schema.Array(Schema.Struct({ id: SessionMessage.ID }))

const HttpStatus = Schema.Struct({ status: Schema.Number })

const summaries = {
  "endpoint-unavailable": "The app has no endpoint for this server.",
  "authentication-failed": "The service rejected the app's credential.",
  unreachable: "The service did not answer in time or refused the connection.",
  "unsupported-response": "The service answered in a form this client does not support.",
} as const

/** A native call's outcome with only what the owner needs: never the endpoint, request or native cause. */
type Call<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly failure: InspectFailure; readonly missing: boolean; readonly rejected: boolean }

export type PrepareResult =
  | { readonly result: "ready"; readonly run: RunId; readonly task: TaskId; readonly session: SessionID }
  | {
      readonly result: "rejected"
      readonly reason: "not-agent-mode" | "store-invalid" | "execution-unknown" | "run-not-found" | "not-retryable"
    }
  | { readonly result: "unavailable"; readonly failure: InspectFailure }
  | { readonly result: "recording-failed"; readonly run?: RunId }
  | { readonly result: "prepared"; readonly run: RunId; readonly session: SessionID }
  | { readonly result: "uncertain"; readonly run: RunId; readonly preparation: Preparation }
  | { readonly result: "blocked"; readonly run: RunId; readonly preparation: Preparation }
  | { readonly result: "cancelled" }

/**
 * Creates the execution owner. Every operation resolves the server's endpoint afresh; nothing caches credentials.
 * Operations run one at a time. `signal` is the extension instance's lifetime: after it aborts, no result is persisted.
 */
export function createExecution(input: {
  readonly store: Persisted<unknown, unknown>
  readonly endpoints: ServerEndpoints
  readonly mode: () => "chat" | "agent"
  readonly signal: AbortSignal
  readonly log: Log
}) {
  let tail: Promise<unknown> = Promise.resolve()

  const serial = <A>(work: () => Promise<A>) => {
    const next = tail.then(work, work)
    tail = next.catch(() => undefined)

    return next
  }

  // The caller's signal stops its wait only; the owner finishes the operation so durable state stays coherent.
  const wait = (work: Promise<PrepareResult>, signal?: AbortSignal) => {
    if (!signal) return work

    return Promise.race([
      work,
      new Promise<PrepareResult>((resolve) => {
        if (signal.aborted) resolve({ result: "cancelled" })
        signal.addEventListener("abort", () => resolve({ result: "cancelled" }), { once: true })
      }),
    ])
  }

  const connect = (server: ServerId) => {
    const endpoint = input.endpoints.get(server)

    if (!endpoint) return undefined

    return { client: OpenCode.make({ baseUrl: endpoint.url, headers: endpoint.headers }), local: endpoint.local }
  }

  const requestSignal = (caller?: AbortSignal) =>
    AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT), ...(caller ? [caller] : [])])

  const call = <A>(request: (signal: AbortSignal) => Promise<A>, caller?: AbortSignal): Promise<Call<A>> =>
    request(requestSignal(caller)).then(
      (value) => ({ ok: true, value }),
      (error: Error) => classify(error),
    )

  const inspect = async (server: ServerId, caller?: AbortSignal): Promise<InspectServerReply> => {
    const at = Date.now()

    const failed = (error: InspectFailure): InspectServerReply => ({
      result: "failed",
      server,
      at,
      error,
      summary: summaries[error],
    })

    const target = connect(server)

    if (!target) return failed("endpoint-unavailable")

    const answer = await call((signal) => target.client.server.info({ signal }), caller)

    if (!answer.ok) return failed(answer.failure)

    const info = Schema.decodeUnknownOption(ServerInfo)(answer.value)

    if (Option.isNone(info) || info.value.version === "" || info.value.version.length > ExecutionLimits.label)
      return failed("unsupported-response")

    return { result: "available", server, at, version: info.value.version, local: target.local }
  }

  const load = (): References | undefined => {
    if (input.store.value === null) return { version: 1, runs: [] }
    const decoded = Schema.decodeUnknownExit(References)(input.store.value)

    return Exit.isSuccess(decoded) ? decoded.value : undefined
  }

  // Main storage writes synchronously; a throw means nothing was recorded.
  const save = (references: References) => {
    try {
      input.store.set(Schema.encodeSync(References)(references))

      return true
    } catch {
      input.log.write("error", "kurisu execution record write failed", { runs: references.runs.length })

      return false
    }
  }

  const replace = (record: RunRecord) => {
    const references = load()

    if (!references) return false

    return save({ ...references, runs: references.runs.map((item) => (item.run === record.run ? record : item)) })
  }

  // Records the next state unless the instance is gone: a disposed owner must not overwrite what its successor sees.
  const settle = (record: RunRecord, preparation: Preparation, checkpoint = record.checkpoint): PrepareResult => {
    if (input.signal.aborted) return { result: "cancelled" }
    const next = { ...record, preparation, checkpoint }

    if (!replace(next)) return { result: "recording-failed", run: record.run }
    input.log.write("info", "kurisu execution preparation", {
      run: record.run,
      server: record.configuration.target.server,
      state: preparation.state,
    })

    return outcome(next)
  }

  // Reads the session back and checks it against the request; never trusts the create reply and never repairs.
  const verify = async (
    record: RunRecord,
    target: NonNullable<ReturnType<typeof connect>>,
    whenMissing: "prepared" | "missing-session" | "uncertain",
  ): Promise<PrepareResult> => {
    const at = Date.now()

    // A failed read leaves a verified association as it was; anything not yet verified becomes uncertain.
    const uncertain = (): PrepareResult =>
      record.preparation.state === "ready"
        ? { result: "unavailable", failure: "unreachable" }
        : settle(record, { state: "uncertain", at, reason: "verification-unavailable" })

    const read = await call((signal) => target.client.session.get({ sessionID: record.session }, { signal }))

    if (!read.ok && read.missing) {
      if (whenMissing === "prepared") return settle(record, { state: "prepared", at })

      if (whenMissing === "missing-session") return settle(record, { state: "blocked", at, reason: "missing-session" })

      return uncertain()
    }

    if (!read.ok) return uncertain()
    const session = Schema.decodeUnknownOption(NativeSession)(read.value)

    if (Option.isNone(session) || session.value.id !== record.session) return uncertain()
    const divergent = differences(record.configuration, session.value)

    if (divergent.length > 0)
      return settle(record, { state: "blocked", at, reason: "divergent-configuration", divergent })

    const checkpoint = { project: session.value.projectID, created: DateTime.toEpochMillis(session.value.time.created) }

    if (
      record.checkpoint &&
      (record.checkpoint.project !== checkpoint.project || record.checkpoint.created !== checkpoint.created)
    )
      return settle(record, { state: "blocked", at, reason: "identity-changed" })

    // Nothing KURISU-managed runs yet, so any native activity or pending input was started elsewhere.
    const active = await call((signal) => target.client.session.active({ signal }))
    const inbox = await call((signal) => target.client.session.inbox.list({ sessionID: record.session }, { signal }))

    if (!active.ok || !inbox.ok) return uncertain()
    const running = Schema.decodeUnknownOption(NativeActive)(active.value)
    const pending = Schema.decodeUnknownOption(NativeInbox)(inbox.value)

    if (Option.isNone(running) || Option.isNone(pending)) return uncertain()

    if (Object.hasOwn(running.value, record.session) || pending.value.length > 0)
      return settle(record, { state: "blocked", at, reason: "external-activity" }, checkpoint)

    return settle(record, { state: "ready", at }, checkpoint)
  }

  const create = async (record: RunRecord, target: NonNullable<ReturnType<typeof connect>>) => {
    const created = await call((signal) =>
      target.client.session.create(
        {
          id: record.session,
          location: { directory: record.configuration.workspace },
          agent: record.configuration.agent,
          model: record.configuration.model,
          permissions: record.configuration.permissions,
        },
        { signal },
      ),
    )

    if (created.ok) return verify(record, target, "uncertain")

    // A request the service refused outright created nothing; any other failure may have committed.
    if (created.rejected) return settle(record, { state: "blocked", at: Date.now(), reason: "creation-rejected" })

    return settle(record, { state: "uncertain", at: Date.now(), reason: "acknowledgement-lost" })
  }

  const prepare = (request: {
    readonly configuration: RunConfiguration
    readonly task?: TaskId
    readonly signal?: AbortSignal
  }) =>
    wait(
      serial(async (): Promise<PrepareResult> => {
        if (input.mode() !== "agent") return { result: "rejected", reason: "not-agent-mode" }
        const references = load()

        if (!references) return { result: "rejected", reason: "store-invalid" }

        if (references.runs.some(holdsSlot)) return { result: "rejected", reason: "execution-unknown" }
        const target = connect(request.configuration.target.server)
        const inspected = await inspect(request.configuration.target.server)

        if (inspected.result === "failed" || !target) return unavailable(inspected)

        if (input.signal.aborted) return { result: "cancelled" }

        const at = Date.now()

        const record: RunRecord = {
          run: RunId.make(`krn_${crypto.randomUUID()}`),
          task: request.task ?? TaskId.make(`ktk_${crypto.randomUUID()}`),
          configuration: request.configuration,
          session: SessionID.create(),
          created: at,
          preparation: { state: "creating", at, attempt: 1 },
        }

        // The identities and the creation intent are durable before anything native changes.
        if (!save({ ...references, runs: [...references.runs, record] })) return { result: "recording-failed" }

        return create(record, target)
      }),
      request.signal,
    )

  /** Retries preparation of a persisted run with its original session ID and configuration. */
  const retry = (run: RunId, signal?: AbortSignal) =>
    wait(
      serial(async (): Promise<PrepareResult> => {
        if (input.mode() !== "agent") return { result: "rejected", reason: "not-agent-mode" }
        const found = find(run)

        if (found.result !== "found") return found
        const record = found.record

        if (record.preparation.state === "blocked") return { result: "rejected", reason: "not-retryable" }
        const target = connect(record.configuration.target.server)
        const inspected = await inspect(record.configuration.target.server)

        if (inspected.result === "failed" || !target) return unavailable(inspected)

        if (input.signal.aborted) return { result: "cancelled" }

        // Read-only first: a lost acknowledgement may already have created the session.
        const existing = await call((signal) => target.client.session.get({ sessionID: record.session }, { signal }))

        if (existing.ok) return verify(record, target, "uncertain")

        if (!existing.missing)
          return settle(record, { state: "uncertain", at: Date.now(), reason: "verification-unavailable" })

        if (record.preparation.state === "ready")
          return settle(record, { state: "blocked", at: Date.now(), reason: "missing-session" })

        if (input.signal.aborted) return { result: "cancelled" }
        const attempt = record.preparation.state === "creating" ? record.preparation.attempt + 1 : 1
        const creating: RunRecord = { ...record, preparation: { state: "creating", at: Date.now(), attempt } }

        if (!replace(creating)) return { result: "recording-failed", run }

        return create(creating, target)
      }),
      signal,
    )

  /** Loads a run and checks its native session read-only. Never creates, moves, switches or updates anything. */
  const validate = (run: RunId, signal?: AbortSignal) =>
    wait(
      serial(() => check(run)),
      signal,
    )

  const check = async (run: RunId): Promise<PrepareResult> => {
    const found = find(run)

    if (found.result !== "found") return found
    const record = found.record

    if (record.preparation.state === "blocked") return outcome(record)
    const target = connect(record.configuration.target.server)
    const inspected = await inspect(record.configuration.target.server)

    // An unavailable endpoint leaves the record as it was, for the next explicit inspection.
    if (inspected.result === "failed" || !target) return unavailable(inspected)

    if (input.signal.aborted) return { result: "cancelled" }

    return verify(record, target, record.preparation.state === "ready" ? "missing-session" : "prepared")
  }

  /** Startup: validates every saved association read-only. Never polls, prompts or asks the service to resume. */
  const restore = () =>
    serial(async () => {
      const references = load()

      if (!references) {
        input.log.write("warn", "kurisu execution references unreadable", {})

        return []
      }

      const results: PrepareResult[] = []

      for (const record of references.runs) {
        if (input.signal.aborted) break
        const result = await check(record.run)
        input.log.write("info", "kurisu execution restore", { run: record.run, result: result.result })
        results.push(result)
      }

      return results
    })

  const find = (run: RunId) => {
    const references = load()

    if (!references) return { result: "rejected", reason: "store-invalid" } as const
    const record = references.runs.find((item) => item.run === run)

    if (!record) return { result: "rejected", reason: "run-not-found" } as const

    return { result: "found", record } as const
  }

  return {
    inspect,
    prepare,
    retry,
    validate,
    restore,
    /** The saved associations, or `undefined` when the stored envelope cannot be read. */
    runs: () => load()?.runs,
  }
}

function outcome(record: RunRecord): PrepareResult {
  if (record.preparation.state === "ready")
    return { result: "ready", run: record.run, task: record.task, session: record.session }

  if (record.preparation.state === "prepared") return { result: "prepared", run: record.run, session: record.session }

  if (record.preparation.state === "blocked")
    return { result: "blocked", run: record.run, preparation: record.preparation }

  return { result: "uncertain", run: record.run, preparation: record.preparation }
}

function unavailable(inspected: InspectServerReply): PrepareResult {
  return { result: "unavailable", failure: inspected.result === "failed" ? inspected.error : "endpoint-unavailable" }
}

/** A creation or verification whose outcome is unknown, or work started elsewhere, keeps the managed slot. */
function holdsSlot(record: RunRecord) {
  const preparation = record.preparation

  return (
    preparation.state === "creating" ||
    preparation.state === "uncertain" ||
    (preparation.state === "blocked" && preparation.reason === "external-activity")
  )
}

// Exact comparison: the service stores the directory it was given, and a remote workspace must not be resolved
// against this machine's filesystem. Permission rules are ordered (the last match wins), so order matters.
function differences(requested: RunConfiguration, session: NativeSession) {
  const fields: ConfigurationField[] = []

  if (session.location.directory !== requested.workspace) fields.push("workspace")

  if (session.agent !== requested.agent) fields.push("agent")

  if (
    session.model?.providerID !== requested.model.providerID ||
    session.model.id !== requested.model.id ||
    variant(session.model) !== variant(requested.model)
  )
    fields.push("model")

  if (JSON.stringify(rules(session.permissions ?? [])) !== JSON.stringify(rules(requested.permissions)))
    fields.push("permissions")

  return fields
}

// Native session info reports an absent variant as "default" (core session/info.ts), and model switching compares
// them the same way.
function variant(model: RunConfiguration["model"]) {
  return model.variant ?? "default"
}

function rules(ruleset: RunConfiguration["permissions"]) {
  return ruleset.map((rule) => [rule.action, rule.resource, rule.effect])
}

// Maps a native failure to a fixed category. `missing` is a declared session-not-found; `rejected` is a declared
// refusal of the request itself, which means nothing was created.
function classify(error: Error): Call<never> {
  if (error instanceof ClientError) {
    const status = Schema.decodeUnknownOption(HttpStatus)(error.cause).pipe(Option.map((value) => value.status))
    const code = Option.getOrUndefined(status)

    if (code === 401 || code === 403)
      return { ok: false, failure: "authentication-failed", missing: false, rejected: false }

    if (error.reason === "Transport" || code === 503 || code === 502 || code === 504)
      return { ok: false, failure: "unreachable", missing: false, rejected: false }

    return { ok: false, failure: "unsupported-response", missing: false, rejected: false }
  }

  if (error.name === "UnauthorizedError")
    return { ok: false, failure: "authentication-failed", missing: false, rejected: false }

  if (error.name === "SessionNotFoundError")
    return { ok: false, failure: "unsupported-response", missing: true, rejected: false }
  const refused = ["InvalidRequestError", "LocationNotFoundError", "AgentNotFoundError", "ProviderNotFoundError"]

  return { ok: false, failure: "unsupported-response", missing: false, rejected: refused.includes(error.name) }
}
