import { Option, Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import type { Persisted } from "../../sdk/core"
import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  ExecutionLimits,
  RunConfiguration,
  RunId,
  TaskId,
  type ExecutionSnapshot,
  type InspectFailure,
  type InspectServerReply,
  type ListRunsReply,
  type Observation,
  type Preparation,
  type ServerId,
} from "../contract"
import {
  NativeActive,
  NativeInbox,
  NativeSession,
  ServerInfo,
  association,
  call,
  connect,
  decoded,
  type NativeConnection,
} from "./native"
import { createObserver } from "./observer"
import { createReferences, type RunRecord } from "./references"

// The KURISU execution owner, one per main instance. It prepares and validates native session associations
// (references.ts holds them) and observes the verified ones (observer.ts). It never sends a prompt, answers an
// interaction, resumes, interrupts or deletes anything. Semantics: docs/kurisu/execution-contract.md.

const summaries = {
  "endpoint-unavailable": "The app has no endpoint for this server.",
  "authentication-failed": "The service rejected the app's credential.",
  unreachable: "The service did not answer in time or refused the connection.",
  "unsupported-response": "The service answered in a form this client does not support.",
} as const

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
 * Creates the execution owner. Every operation resolves the server's endpoint once and inspects and acts through that
 * same client; nothing caches credentials. Preparation operations run one at a time. `signal` is the extension
 * instance's lifetime: after it aborts, nothing is persisted or published.
 */
export function createExecution(input: {
  readonly store: Persisted<unknown, unknown>
  readonly endpoints: ServerEndpoints
  readonly mode: () => "chat" | "agent"
  readonly signal: AbortSignal
  readonly log: Log
  /** Delivery to windows. Called only with payloads already validated against the Kurisu Ipc schemas. */
  readonly emit: {
    readonly snapshot: (snapshot: ExecutionSnapshot) => void
    readonly observation: (observation: Observation) => void
  }
}) {
  const references = createReferences(input.store, input.log)
  references.migrate()

  const observer = createObserver({
    references: { runs: () => references.load()?.runs, update: references.update },
    endpoints: input.endpoints,
    signal: input.signal,
    log: input.log,
    emit: input.emit,
  })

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

  const requestSignal = (caller?: AbortSignal) => (caller ? AbortSignal.any([input.signal, caller]) : input.signal)

  // Inspects through the given connection, so the endpoint inspected is the one the operation then acts through.
  const inspectWith = async (
    server: ServerId,
    target: NativeConnection | undefined,
    caller?: AbortSignal,
  ): Promise<InspectServerReply> => {
    const at = Date.now()

    const failed = (error: InspectFailure): InspectServerReply => ({
      result: "failed",
      server,
      at,
      error,
      summary: summaries[error],
    })

    if (!target) return failed("endpoint-unavailable")
    const answer = await call((signal) => target.client.server.info({ signal }), requestSignal(caller))

    if (!answer.ok) return failed(answer.failure)
    const info = Schema.decodeUnknownOption(ServerInfo)(answer.value)

    if (Option.isNone(info) || info.value.version === "" || info.value.version.length > ExecutionLimits.label)
      return failed("unsupported-response")

    return { result: "available", server, at, version: info.value.version, local: target.local }
  }

  const inspect = (server: ServerId, caller?: AbortSignal) =>
    inspectWith(server, connect(input.endpoints, server), caller)

  // Records the next preparation unless the instance is gone: a disposed owner must not overwrite its successor's view.
  const settle = (record: RunRecord, preparation: Preparation, checkpoint = record.checkpoint): PrepareResult => {
    if (input.signal.aborted) return { result: "cancelled" }

    const written = references.update(record.run, (latest) => ({
      ...latest,
      preparation,
      checkpoint: checkpoint ?? latest.checkpoint,
    }))

    if (!written) return { result: "recording-failed", run: record.run }
    input.log.write("info", "kurisu execution preparation", {
      run: record.run,
      server: record.configuration.target.server,
      state: preparation.state,
    })
    observer.track()

    return outcome({ ...record, preparation, checkpoint: checkpoint ?? record.checkpoint })
  }

  // Reads the session back and checks it against the request. Never trusts a create reply and never repairs. A run that
  // was verified before (it has a checkpoint) keeps that fact through any later failure: missing then means missing.
  const verify = async (
    record: RunRecord,
    target: NativeConnection,
    whenMissing: "prepared" | "uncertain",
  ): Promise<PrepareResult> => {
    const at = Date.now()
    const verified = record.checkpoint !== undefined

    const uncertain = (): PrepareResult =>
      verified
        ? { result: "unavailable", failure: "unreachable" }
        : settle(record, { state: "uncertain", at, reason: "verification-unavailable" })

    const read = decoded(
      await call((signal) => target.client.session.get({ sessionID: record.session }, { signal }), input.signal),
      NativeSession,
    )

    if (!read.ok && read.missing) {
      if (verified) return settle(record, { state: "blocked", at, reason: "missing-session" })

      return whenMissing === "prepared" ? settle(record, { state: "prepared", at }) : uncertain()
    }

    if (!read.ok || read.value.id !== record.session) return uncertain()
    const verdict = association(record, read.value)

    if (verdict.kind === "identity-changed") return settle(record, { state: "blocked", at, reason: "identity-changed" })

    if (verdict.kind === "divergent")
      return settle(record, { state: "blocked", at, reason: "divergent-configuration", divergent: verdict.fields })

    // Nothing KURISU-managed runs yet, so any native activity or pending input was started elsewhere.
    const active = decoded(await call((signal) => target.client.session.active({ signal }), input.signal), NativeActive)

    const inbox = decoded(
      await call((signal) => target.client.session.inbox.list({ sessionID: record.session }, { signal }), input.signal),
      NativeInbox,
    )

    if (!active.ok || !inbox.ok) return uncertain()

    if (Object.hasOwn(active.value, record.session) || inbox.value.length > 0)
      return settle(record, { state: "blocked", at, reason: "external-activity" }, verdict.checkpoint)

    return settle(record, { state: "ready", at }, verdict.checkpoint)
  }

  const create = async (record: RunRecord, target: NativeConnection) => {
    const created = await call(
      (signal) =>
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
      input.signal,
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
        const loaded = references.load()

        if (!loaded) return { result: "rejected", reason: "store-invalid" }

        if (loaded.runs.some(holdsSlot)) return { result: "rejected", reason: "execution-unknown" }
        const server = request.configuration.target.server
        const target = connect(input.endpoints, server)
        const inspected = await inspectWith(server, target)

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
          reserved: 0,
          gaps: [],
        }

        // The identities and the creation intent are durable before anything native changes. The envelope is read
        // again here, so a record another operation wrote meanwhile is kept.
        const current = references.load()

        if (!current) return { result: "rejected", reason: "store-invalid" }

        if (!references.save({ ...current, runs: [...current.runs, record] })) return { result: "recording-failed" }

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
        const server = record.configuration.target.server
        const target = connect(input.endpoints, server)
        const inspected = await inspectWith(server, target)

        if (inspected.result === "failed" || !target) return unavailable(inspected)

        if (input.signal.aborted) return { result: "cancelled" }

        // Read-only first: a lost acknowledgement may already have created the session.
        const existing = await call(
          (s) => target.client.session.get({ sessionID: record.session }, { signal: s }),
          input.signal,
        )

        if (existing.ok) return verify(record, target, "uncertain")

        if (!existing.missing)
          return record.checkpoint
            ? { result: "unavailable", failure: existing.failure }
            : settle(record, { state: "uncertain", at: Date.now(), reason: "verification-unavailable" })

        // A session that was verified once and is now missing stays missing: never recreated, whatever happened since.
        if (record.checkpoint) return settle(record, { state: "blocked", at: Date.now(), reason: "missing-session" })

        if (input.signal.aborted) return { result: "cancelled" }
        const attempt = record.preparation.state === "creating" ? record.preparation.attempt + 1 : 1
        const creating: RunRecord = { ...record, preparation: { state: "creating", at: Date.now(), attempt } }

        if (!references.update(run, (latest) => ({ ...latest, preparation: creating.preparation })))
          return { result: "recording-failed", run }

        return create(creating, target)
      }),
      signal,
    )

  /**
   * Checks a run's association read-only. A blocked run is still refreshed (its execution facts and, if stronger,
   * its block reason), but nothing lifts the block. Never creates, moves, switches or updates anything native.
   */
  const validate = (run: RunId, signal?: AbortSignal) =>
    wait(
      serial(() => check(run)),
      signal,
    )

  const check = async (run: RunId): Promise<PrepareResult> => {
    const found = find(run)

    if (found.result !== "found") return found
    const record = found.record

    if (record.preparation.state === "blocked") {
      await observer.reconcile(run)
      const latest = find(run)

      return latest.result === "found" ? outcome(latest.record) : latest
    }

    const server = record.configuration.target.server
    const target = connect(input.endpoints, server)
    const inspected = await inspectWith(server, target)

    // An unavailable endpoint leaves the record as it was, for the next explicit inspection.
    if (inspected.result === "failed" || !target) return unavailable(inspected)

    if (input.signal.aborted) return { result: "cancelled" }

    return verify(record, target, "prepared")
  }

  /** Startup: validates every saved association read-only and starts observing the verified ones. Never prompts. */
  const restore = () =>
    serial(async () => {
      const loaded = references.load()

      if (!loaded) {
        input.log.write("warn", "kurisu execution references unreadable", {})

        return []
      }

      observer.track()
      const results: PrepareResult[] = []

      for (const record of loaded.runs) {
        if (input.signal.aborted) break
        const result = await check(record.run)
        input.log.write("info", "kurisu execution restore", { run: record.run, result: result.result })
        results.push(result)
      }

      return results
    })

  const find = (run: RunId) => {
    const loaded = references.load()

    if (!loaded) return { result: "rejected", reason: "store-invalid" } as const
    const record = loaded.runs.find((item) => item.run === run)

    if (!record) return { result: "rejected", reason: "run-not-found" } as const

    return { result: "found", record } as const
  }

  /** A page of saved associations in creation order; `cursor` is the last run of the previous page. */
  const listRuns = (cursor?: RunId): ListRunsReply => {
    const loaded = references.load()

    if (!loaded) return { result: "failed", error: "store-invalid" }
    const ordered = loaded.runs.toSorted((a, b) => a.created - b.created)
    const from = cursor ? ordered.findIndex((record) => record.run === cursor) + 1 : 0
    const page = ordered.slice(from, from + ExecutionLimits.activityPage)
    const last = page.at(-1)

    return {
      result: "available",
      runs: page.map((record) => ({
        task: record.task,
        run: record.run,
        server: record.configuration.target.server,
        session: record.session,
        created: record.created,
        preparation: record.preparation,
      })),
      next: last && from + page.length < ordered.length ? last.run : undefined,
    }
  }

  return {
    inspect,
    prepare,
    retry,
    validate,
    restore,
    listRuns,
    getExecution: observer.snapshot,
    reconcile: observer.reconcile,
    getActivity: observer.activity,
    /** B's live observations, never awaited by ingestion. Returns the unsubscribe. */
    observe: observer.observe,
    /** The readiness gate for the later submission milestone: stream connected and run reconciled on it. */
    whenReady: observer.whenReady,
    /** The saved associations, or `undefined` when the stored envelope cannot be read. */
    runs: () => references.load()?.runs,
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
