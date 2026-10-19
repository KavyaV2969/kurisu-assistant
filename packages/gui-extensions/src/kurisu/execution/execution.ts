import { Option, Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import type { Persisted } from "../../sdk/core"
import type { Log, ServerEndpoints } from "../../sdk/main"
import {
  ExecutionLimits,
  RunConfiguration,
  RunId,
  SubmissionId,
  TaskId,
  type ContinueRunRequest,
  type ExecutionSnapshot,
  type InspectFailure,
  type InspectServerReply,
  type ListRunsReply,
  type NewRunRequest,
  type Observation,
  type Preparation,
  type ServerId,
  type SubmitRejection,
  type SubmitReply,
  type SubmitRequest,
} from "../contract"
import {
  NativeActive,
  NativeInbox,
  NativeInboxUser,
  NativeSession,
  ServerInfo,
  association,
  call,
  connect,
  decoded,
  type Call,
  type NativeConnection,
} from "./native"
import { createObserver } from "./observer"
import { createInterrupter } from "./interrupt"
import { createReports } from "./reports"
import { createReferences, type References, type RunRecord, type SubmissionRecord } from "./references"
import { fingerprint, notSent, pending, prompt, resumable, unacknowledged, unsettled } from "./submission"

// The KURISU execution owner, one per main instance. It prepares and validates native session associations
// (references.ts holds them), observes the verified ones (observer.ts) and owns the one submission route. It never
// answers an interaction, resumes, interrupts or deletes anything, and sends each recorded prompt at most once.
// Semantics: docs/kurisu/execution-contract.md.

const summaries = {
  "endpoint-unavailable": "The app has no endpoint for this server.",
  "authentication-failed": "The service rejected the app's credential.",
  unreachable: "The service did not answer in time or refused the connection.",
  "unsupported-response": "The service answered in a form this client does not support.",
} as const

/** How long a recorded submission waits for its run to be connected and reconciled before it is not sent. */
const READY_WAIT = 30_000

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
  recover()

  const observer = createObserver({
    references: { runs: () => references.load()?.runs, update: references.update },
    endpoints: input.endpoints,
    signal: input.signal,
    log: input.log,
    emit: {
      snapshot(value) {
        input.emit.snapshot(value)
        reports.refresh(value)
      },
      observation(value) {
        input.emit.observation(value)
        reports.changed(value)
      },
    },
  })

  // Observation begins only after this owner is constructed. Report work is scheduled, never awaited by ingestion.
  const reports = createReports({ references, observer, endpoints: input.endpoints, signal: input.signal })
  const interrupt = createInterrupter({ references, observer, endpoints: input.endpoints, signal: input.signal })

  let tail: Promise<unknown> = Promise.resolve()

  // Main-owned submission operations by submission: one per record, whoever asked and whatever window closed.
  const operations = new Map<SubmissionId, Promise<void>>()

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

    const active = decoded(await call((signal) => target.client.session.active({ signal }), input.signal), NativeActive)

    const inbox = decoded(
      await call((signal) => target.client.session.inbox.list({ sessionID: record.session }, { signal }), input.signal),
      NativeInbox,
    )

    if (!active.ok || !inbox.ok) return uncertain()
    // Input or a busy period the bridge did not dispatch was started elsewhere; its own prompts are not.
    const own = new Set(record.submissions.map((item) => item.prompt))
    const dispatched = record.submissions.some((item) => unsettled(item) && item.attempted !== undefined)

    if (inbox.value.some((item) => !own.has(item.id)) || (Object.hasOwn(active.value, record.session) && !dispatched))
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

  // Establishes a recorded, never-verified run's session with its original ID and configuration: read-only first, since
  // a lost acknowledgement may already have created it; a session verified once and now missing is never recreated.
  const establish = async (record: RunRecord): Promise<PrepareResult> => {
    const server = record.configuration.target.server
    const target = connect(input.endpoints, server)
    const inspected = await inspectWith(server, target)

    if (inspected.result === "failed" || !target) return unavailable(inspected)

    if (input.signal.aborted) return { result: "cancelled" }

    const existing = await call(
      (s) => target.client.session.get({ sessionID: record.session }, { signal: s }),
      input.signal,
    )

    if (existing.ok) return verify(record, target, "uncertain")

    if (!existing.missing)
      return record.checkpoint
        ? { result: "unavailable", failure: existing.failure }
        : settle(record, { state: "uncertain", at: Date.now(), reason: "verification-unavailable" })

    if (record.checkpoint) return settle(record, { state: "blocked", at: Date.now(), reason: "missing-session" })

    if (input.signal.aborted) return { result: "cancelled" }
    const attempt = record.preparation.state === "creating" ? record.preparation.attempt + 1 : 1
    const creating: RunRecord = { ...record, preparation: { state: "creating", at: Date.now(), attempt } }

    if (!references.update(record.run, (latest) => ({ ...latest, preparation: creating.preparation })))
      return { result: "recording-failed", run: record.run }

    return create(creating, target)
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

        if (blocker(loaded.runs)) return { result: "rejected", reason: "execution-unknown" }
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
          submissions: [],
          interruptions: [],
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

        if (found.record.preparation.state === "blocked") return { result: "rejected", reason: "not-retryable" }

        return establish(found.record)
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

  // A submission's run: a verified one is validated read-only, a recorded one is established, a blocked one stays so.
  const ensure = async (run: RunId): Promise<PrepareResult> => {
    const found = find(run)

    if (found.result !== "found") return found

    if (found.record.preparation.state === "blocked") return outcome(found.record)

    if (found.record.checkpoint) return check(run)

    return establish(found.record)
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

  // What keeps a new submission out, desktop-wide: an association whose creation is unresolved, a submission that has
  // not settled, or work started elsewhere in a run that is not yet known to be idle.
  const blocker = (runs: readonly RunRecord[]): SubmitRejection | undefined => {
    if (runs.some((record) => record.preparation.state === "creating" || record.preparation.state === "uncertain"))
      return "execution-unknown"
    const open = runs.flatMap((record) => record.submissions).filter(unsettled)

    if (open.some((item) => item.admission.state === "uncertain")) return "execution-unknown"

    if (open.length > 0) return "slot-busy"

    if (
      runs.some(
        (record) =>
          record.preparation.state === "blocked" &&
          record.preparation.reason === "external-activity" &&
          !observer.quiet(record.run),
      )
    )
      return "slot-busy"

    return undefined
  }

  /**
   * Records an Agent-mode submission and returns once it is durable. Everything from the store read to the write is
   * synchronous, so concurrent calls see each other's records: one key is recorded once, and two keys cannot both take
   * the active slot. Preparation and dispatch continue in a main-owned operation the reply does not wait for.
   */
  const submit = (request: SubmitRequest): SubmitReply => {
    const loaded = references.load()

    if (!loaded) return rejected("store-invalid")
    const print = fingerprint(request)

    const known = loaded.runs
      .flatMap((record) => record.submissions.map((item) => ({ record, item })))
      .find((entry) => entry.item.key === request.submissionKey)

    // Deduplication comes first and answers in any mode; only an identical Agent-mode request can resume.
    if (known) return repeat(loaded, known.record, known.item, print, request)

    if (input.mode() !== "agent") return rejected("not-agent-mode")

    return request.kind === "new-run" ? begin(loaded, request, print) : resume(loaded, request, print)
  }

  const repeat = (
    loaded: References,
    record: RunRecord,
    item: SubmissionRecord,
    print: SubmissionRecord["fingerprint"],
    request: SubmitRequest,
  ): SubmitReply => {
    if (item.fingerprint.version !== print.version || item.fingerprint.sha256 !== print.sha256)
      return rejected("key-conflict")

    // A record that provably never reached the dispatch attempt resumes only on an explicit identical request.
    if (!resumable(item) || operations.has(item.id) || input.mode() !== "agent" || blocker(loaded.runs))
      return recorded(record, item, true)
    const at = Date.now()
    const restarted: SubmissionRecord = { ...item, admission: { state: "prepared", at }, released: undefined }

    const written = references.update(record.run, (latest) => ({
      ...latest,
      submissions: latest.submissions.map((each) => (each.id === item.id ? restarted : each)),
    }))

    if (!written) return rejected("recording-failed")
    start(record.run, item.id, request)

    return recorded(record, restarted, true)
  }

  // A new run: its task, run and session identities, the fingerprint and the prepared admission are written together
  // before anything native happens.
  const begin = (loaded: References, request: NewRunRequest, print: SubmissionRecord["fingerprint"]) => {
    const busy = blocker(loaded.runs)

    if (busy) return rejected(busy)

    if (!input.endpoints.get(request.configuration.target.server)) return rejected("server-unavailable")
    const at = Date.now()
    const submission = recordOf(request, print, at)

    const record: RunRecord = {
      run: RunId.make(`krn_${crypto.randomUUID()}`),
      task: request.task ?? TaskId.make(`ktk_${crypto.randomUUID()}`),
      configuration: request.configuration,
      session: SessionID.create(),
      created: at,
      preparation: { state: "prepared", at },
      reserved: 0,
      gaps: [],
      submissions: [submission],
      interruptions: [],
    }

    if (!references.save({ ...loaded, runs: [...loaded.runs, record] })) return rejected("recording-failed")
    start(record.run, submission.id, request)

    return recorded(record, submission, false)
  }

  // A continuation of a recorded run, always with the run's recorded configuration. The run's own refusals come before
  // the desktop-wide slot, so the reason names what is wrong with this run.
  const resume = (loaded: References, request: ContinueRunRequest, print: SubmissionRecord["fingerprint"]) => {
    const record = loaded.runs.find((item) => item.run === request.run)

    if (!record) return rejected("run-not-found")

    if (record.preparation.state === "blocked") return rejected(blockedReasons[record.preparation.reason])
    const refusal = observer.refusal(record.run) ?? blocker(loaded.runs)

    if (refusal) return rejected(refusal)

    if (!input.endpoints.get(record.configuration.target.server)) return rejected("server-unavailable")
    const submission = recordOf(request, print, Date.now())

    // Keys remain durable: evicting even a settled record would let a retry create fresh work.
    const runs = loaded.runs.map((item) =>
      item.run === record.run ? { ...item, submissions: [...item.submissions, submission] } : item,
    )

    if (!references.save({ ...loaded, runs })) return rejected("recording-failed")
    observer.changed(record.run)
    start(record.run, submission.id, request)

    return recorded(record, submission, false)
  }

  const start = (run: RunId, id: SubmissionId, request: SubmitRequest) => {
    if (operations.has(id)) return

    const work = drive(run, id, request)
      .catch(() => input.log.write("error", "kurisu submission failed", { run, submission: id }))
      .finally(() => operations.delete(id))

    operations.set(id, work)
  }

  // The main-owned operation: prepare or validate the run, observe it, check eligibility, then dispatch once.
  const drive = async (run: RunId, id: SubmissionId, request: SubmitRequest) => {
    const prepared = await serial(() => ensure(run))

    if (input.signal.aborted) return

    if (prepared.result !== "ready") return abandon(run, id, preparationReason(prepared))
    observer.changed(run)
    await observer.reconcile(run)
    const ready = await observer.whenReady(run, { signal: input.signal, timeout: READY_WAIT })

    if (input.signal.aborted) return

    if (!ready) return abandon(run, id, "observation-unavailable")
    const eligible = observer.eligibility(run, id)

    if (!eligible.ok) return abandon(run, id, eligible.reason)
    const found = find(run)
    const item = found.result === "found" ? found.record.submissions.find((each) => each.id === id) : undefined

    if (found.result !== "found" || !item) return
    const record = found.record

    const body = prompt({
      instruction: request.instruction,
      context: request.context,
      task: record.task,
      run,
      submission: id,
    })

    // The durable marker and the request start together: if the marker cannot be written, nothing is sent.
    const started = observer.dispatch(eligible.guard, (client) => {
      const at = Date.now()

      const marked = references.update(run, (latest) => ({
        ...latest,
        submissions: latest.submissions.map((each) =>
          each.id === id ? { ...each, admission: { state: "dispatching", at }, attempted: at } : each,
        ),
      }))

      if (!marked) return undefined

      return call(
        (signal) =>
          client.session.prompt(
            {
              sessionID: record.session,
              id: item.prompt,
              text: body.text,
              metadata: body.metadata,
              // Queued and resumed: if input raced in after the idle check, this waits behind it instead of steering.
              delivery: "queue",
              resume: true,
            },
            { signal },
          ),
        input.signal,
      )
    })

    if (started.result === "changed") return abandon(run, id, "dispatch-guard-changed")

    if (started.result === "unrecorded") return observer.unrecorded(run)
    acknowledge(run, id, item.prompt, record.session, await started.value)
  }

  // Merges the prompt's acknowledgement under whatever was observed meanwhile. A late reply never weakens stronger
  // facts; a lost one leaves the admission uncertain and reconciles read-only. Nothing is ever sent again.
  const acknowledge = (run: RunId, id: SubmissionId, expected: string, session: SessionID, answer: Call<unknown>) => {
    if (input.signal.aborted) return
    const now = Date.now()
    const reply = answer.ok ? Schema.decodeUnknownOption(NativeInboxUser)(answer.value) : Option.none()
    const matched = Option.isSome(reply) && reply.value.id === expected && reply.value.sessionID === session
    const refused = !answer.ok && (answer.rejected || answer.missing)

    const merge = (record: SubmissionRecord) => {
      if (matched) return pending(record, now, "reply")

      // A declared refusal admitted nothing: the submission settles as not sent and is never resumed.
      if (refused && record.admission.state === "dispatching") return notSent(record, now, "refused-by-service")

      return unacknowledged(record, now, answer.ok ? "unknown" : "acknowledgement-lost")
    }

    const written = references.update(run, (latest) => ({
      ...latest,
      submissions: latest.submissions.map((each) => (each.id === id ? merge(each) : each)),
    }))

    // The dispatch marker written before the request stays; the run refuses further work until reconciled.
    if (!written) return observer.unrecorded(run)
    observer.changed(run)

    if (!matched) void observer.reconcile(run)
  }

  // Settles a submission that never reached the dispatch attempt.
  const abandon = (run: RunId, id: SubmissionId, reason: string) => {
    if (input.signal.aborted) return

    const written = references.update(run, (latest) => ({
      ...latest,
      submissions: latest.submissions.map((each) =>
        each.id === id && each.attempted === undefined ? notSent(each, Date.now(), reason) : each,
      ),
    }))

    input.log.write("info", "kurisu submission not sent", { run, submission: id, reason })

    if (!written) return observer.unrecorded(run)
    observer.changed(run)
  }

  // Before observation starts: a record that never reached its dispatch attempt is not sent (an identical submission
  // may resume it), and one whose acknowledgement never arrived is uncertain. Nothing is replayed.
  function recover() {
    const loaded = references.load()

    if (!loaded) return
    const at = Date.now()

    const runs = loaded.runs.map((record) => ({
      ...record,
      interruptions: record.interruptions.map((item) =>
        item.acknowledgement.state === "pending"
          ? { ...item, acknowledgement: { state: "unknown" as const, reason: "connection-lost" as const } }
          : item,
      ),
      submissions: record.submissions.map((item) => {
        if (item.admission.state === "prepared") return notSent(item, at, "interrupted-before-dispatch")

        return unacknowledged(item, at, "acknowledgement-lost")
      }),
    }))

    const changed = runs.some(
      (record, position) =>
        record.submissions.some((item, index) => item !== loaded.runs[position]?.submissions[index]) ||
        record.interruptions.some((item, index) => item !== loaded.runs[position]?.interruptions[index]),
    )

    if (changed && !references.save({ ...loaded, runs }))
      input.log.write("error", "kurisu execution submission recovery not recorded", {})
  }

  return {
    inspect,
    prepare,
    retry,
    validate,
    restore,
    listRuns,
    submit,
    interrupt,
    getReport: reports.get,
    getExecution: observer.snapshot,
    reconcile: observer.reconcile,
    getActivity: observer.activity,
    /** B's live observations, never awaited by ingestion. Returns the unsubscribe. */
    observe: observer.observe,
    /** The readiness gate: stream connected and run reconciled on it. Submission also needs `eligibility`. */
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

function rejected(reason: SubmitRejection): SubmitReply {
  return { result: "rejected", reason }
}

function recorded(record: RunRecord, item: SubmissionRecord, duplicate: boolean): SubmitReply {
  return {
    result: "recorded",
    task: record.task,
    run: record.run,
    submission: item.id,
    prompt: item.prompt,
    admission: item.admission,
    duplicate,
  }
}

function recordOf(request: SubmitRequest, print: SubmissionRecord["fingerprint"], at: number): SubmissionRecord {
  return {
    id: SubmissionId.make(`ksb_${crypto.randomUUID()}`),
    key: request.submissionKey,
    prompt: SessionMessage.ID.create(),
    fingerprint: print,
    created: at,
    admission: { state: "prepared", at },
    delivery: { state: "unknown", since: at },
  }
}

function preparationReason(result: PrepareResult) {
  if (result.result === "blocked" && result.preparation.state === "blocked")
    return `preparation-blocked:${result.preparation.reason}`

  if (result.result === "unavailable") return `server-unavailable:${result.failure}`

  return `preparation-${result.result}`
}

/** What a continuation of a blocked run is refused with. */
const blockedReasons = {
  "missing-session": "missing-session",
  "divergent-configuration": "run-diverged",
  "identity-changed": "run-diverged",
  "creation-rejected": "run-diverged",
  "external-activity": "external-activity",
} as const
