import { createHash } from "node:crypto"
import { Exit, Option, Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import {
  ExecutionLimits,
  Report,
  ReportId,
  type ExecutionSnapshot,
  type GetReportReply,
  type GetReportRequest,
  type NativeMessageRef,
  type Observation,
  type ObservationGap,
  type ReportStatus,
  type RunId,
  type SubmissionId,
  type ToolOutcome,
} from "../contract"
import { readHistory } from "./history"
import { connect, type NativeMessage } from "../native"
import type { createObserver } from "./observer"
import {
  REPORT_VERSIONS,
  type ReportManifest,
  type RunRecord,
  type SubmissionRecord,
  type createReferences,
} from "./references"

// Factual reports. Main builds them from native history after an observed ending (or, explicitly incomplete, after a
// suspension), outside the event reader: the reader only schedules work here and never waits for it or for B. Only a
// manifest per version is stored (identity, version, source references, content fingerprint); bodies are cached in
// memory and rebuilt from native history after a reload. Nothing here assesses whether the objective was met.

/** Version of the report content encoding behind each manifest's fingerprint. */
const REPORT_FORMAT = 1

/** Report bodies cached in memory across all runs. */
const BODIES = 32

/** Entries per report collection before the payload budget shortens them further. */
const ITEMS = 64

/** Shell tool metadata this client understands (core `tool/plugin/shell.ts`); anything else is ignored. */
const ShellMetadata = Schema.Struct({
  exit: Schema.optional(Schema.Number),
  signal: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  timeout: Schema.optional(Schema.Boolean),
  status: Schema.optional(Schema.Literals(["completed", "running"])),
  shellID: Schema.optional(Schema.String),
})

/** The native notice a backgrounded shell leaves when it settles (core `shell/result.ts`). */
const ShellNotice = Schema.Struct({
  source: Schema.Literal("shell"),
  shellID: Schema.String,
  state: Schema.Literals(["completed", "cancelled", "error"]),
})

type Content = Omit<Report, "id" | "version" | "at" | "revision">

type Unavailable = Extract<GetReportReply, { result: "unavailable" }>["reason"]

type Job = { epoch: number; signature: string; running: boolean; status: ReportStatus; failure?: Unavailable }

type Built =
  | { readonly ok: true; readonly manifest: ReportManifest; readonly report: Report; readonly fresh: boolean }
  | { readonly ok: false; readonly failure: Unavailable }

export function createReports(input: {
  readonly references: ReturnType<typeof createReferences>
  readonly observer: ReturnType<typeof createObserver>
  readonly endpoints: ServerEndpoints
  readonly signal: AbortSignal
}) {
  const jobs = new Map<SubmissionId, Job>()
  const bodies = new Map<string, Report>()
  const latest = new Map<RunId, ExecutionSnapshot>()

  const cached = (submission: SubmissionId, version: number) => bodies.get(`${submission}/${version}`)

  const cache = (report: Report) => {
    const key = `${report.submission}/${report.version}`
    bodies.delete(key)
    bodies.set(key, report)

    while (bodies.size > BODIES) bodies.delete(bodies.keys().next().value ?? "")
  }

  const status = (run: RunId, id: SubmissionId, job: Job, next: ReportStatus, announce = false) => {
    job.status = next
    input.observer.report(run, id, next, announce)
  }

  // Asks for a (re)build; one runs at a time per submission and a request during it runs once more afterwards.
  const schedule = (run: RunId, id: SubmissionId, signature: string) => {
    const existing = jobs.get(id)

    if (existing?.signature === signature) return
    const job = existing ?? { epoch: 0, signature, running: false, status: { state: "pending" } }
    job.epoch += 1
    job.signature = signature
    job.failure = undefined
    jobs.set(id, job)
    status(run, id, job, { ...job.status, state: "pending" })

    if (!job.running) queueMicrotask(() => void build(run, id, job))
  }

  const build = async (run: RunId, id: SubmissionId, job: Job) => {
    if (input.signal.aborted) return
    const epoch = job.epoch
    job.running = true
    status(run, id, job, { ...job.status, state: "building" })
    const built = await produce(run, id).catch((): Built => ({ ok: false, failure: "construction-failed" }))
    job.running = false

    if (input.signal.aborted) return

    // Facts changed while building: the result is already outdated, so build again instead of publishing it.
    if (epoch !== job.epoch) return void build(run, id, job)

    if (!built.ok) return failed(run, id, job, built.failure)
    const manifest = built.manifest

    // Only a current build records a version, so a version is never recorded without being announced.
    if (built.fresh && !record(run, id, manifest)) return failed(run, id, job, "recording-failed")
    cache(built.report)
    status(run, id, job, { state: manifest.state, report: manifest.id, version: manifest.version }, built.fresh)
  }

  const failed = (run: RunId, id: SubmissionId, job: Job, failure: Unavailable) => {
    job.failure = failure
    status(run, id, job, { ...job.status, state: "failed" })
  }

  const record = (run: RunId, id: SubmissionId, manifest: ReportManifest) => {
    const written = input.references.update(run, (value) => ({
      ...value,
      submissions: value.submissions.map((item) =>
        item.id === id ? { ...item, reports: [...(item.reports ?? []), manifest].slice(-REPORT_VERSIONS) } : item,
      ),
    }))

    if (!written) input.observer.unrecorded(run)

    return written
  }

  // Reads the submission's range from native history and builds the content; a new version only when the content's
  // fingerprint differs from the latest recorded one.
  const produce = async (run: RunId, id: SubmissionId): Promise<Built> => {
    const record = input.references.load()?.runs.find((item) => item.run === run)
    const submission = record?.submissions.find((item) => item.id === id)
    const snapshot = latest.get(run)

    if (!record || !submission) return { ok: false, failure: "no-submission" }
    const connection = connect(input.endpoints, record.configuration.target.server)

    if (!snapshot || !connection) return { ok: false, failure: "unavailable" }

    const read = await readHistory({
      connection,
      session: record.session,
      signal: input.signal,
      through: submission.prompt,
    })

    if (!read.ok) return { ok: false, failure: "unavailable" }
    const content = construct(record, submission, snapshot, read.value.messages, read.value.complete)

    const fingerprint = createHash("sha256")
      .update(`${REPORT_FORMAT}\n${JSON.stringify(content)}`)
      .digest("hex")

    const stored = input.references.load()?.runs.find((item) => item.run === run)
    const manifests = stored?.submissions.find((item) => item.id === id)?.reports ?? []
    const previous = manifests.at(-1)

    // The same facts keep the same version; anything else is the next one. An older version is never reused.
    const manifest: ReportManifest =
      previous?.fingerprint === fingerprint
        ? previous
        : {
            id: previous?.id ?? ReportId.make(`krp_${crypto.randomUUID()}`),
            version: (previous?.version ?? 0) + 1,
            format: REPORT_FORMAT,
            fingerprint,
            at: Date.now(),
            revision: snapshot.revision,
            state: content.complete ? "ready" : "incomplete",
            sources: sources(record, submission, content),
          }

    const report: Report = {
      ...content,
      id: manifest.id,
      version: manifest.version,
      at: manifest.at,
      revision: manifest.revision,
    }

    if (Exit.isFailure(Schema.encodeUnknownExit(Report)(report))) return { ok: false, failure: "construction-failed" }

    return { ok: true, manifest, report, fresh: manifest !== previous }
  }

  /** Takes up a published snapshot: the latest submission's report is (re)built when its factual inputs change. */
  const refresh = (snapshot: ExecutionSnapshot) => {
    latest.set(snapshot.run, snapshot)
    const submission = snapshot.submission

    if (!submission || !reportable(snapshot)) return

    // Revisions, times and the report status itself are not facts a report depends on.
    const signature = JSON.stringify({
      end: submission.end,
      released: submission.released !== undefined,
      execution: snapshot.execution.state,
      interruption: snapshot.interruption && {
        acknowledgement: snapshot.interruption.acknowledgement.state,
        ending: snapshot.interruption.ending.state,
      },
      interactions: snapshot.interactions.map((item) => [
        item.kind === "permission" ? item.request : item.form,
        item.status.state,
        item.status.state === "resolved" ? item.status.disposition : undefined,
      ]),
      pending: snapshot.observation.pendingInput,
      origin: snapshot.observation.origin,
      gaps: snapshot.gaps.map((gap) => [gap.source, gap.from, gap.until]),
    })

    schedule(snapshot.run, submission.id, signature)
  }

  /** A late result for a submission whose report exists makes that report outdated: it is rebuilt. */
  const changed = (observation: Observation) => {
    const run = observation.association.run
    const submission = observation.association.submission

    if ((observation.kind !== "commentary" && observation.kind !== "tool") || !run || !submission) return
    const job = jobs.get(submission)

    if (!job) return
    schedule(run, submission, `${job.signature}+${observation.id}`)
  }

  /** The report for `request`, its construction status, or why there is none. Never waits for execution. */
  const get = (request: GetReportRequest): GetReportReply => {
    const loaded = input.references.load()

    if (!loaded) return { result: "unavailable", reason: "store-invalid" }
    const record = loaded.runs.find((item) => item.run === request.run)

    if (!record) return { result: "unavailable", reason: "run-not-found" }

    const submission = request.submission
      ? record.submissions.find((item) => item.id === request.submission)
      : record.submissions.at(-1)

    if (!submission) return { result: "unavailable", reason: "no-submission" }
    const manifests = submission.reports ?? []
    const job = jobs.get(submission.id)
    const busy = job !== undefined && (job.running || job.status.state === "pending" || job.status.state === "building")

    if (request.version !== undefined) {
      const manifest = manifests.find((item) => item.version === request.version)
      const body = manifest && cached(submission.id, manifest.version)

      if (body) return { result: "available", report: body }

      // An uncached version can only be served by a rebuild that reproduces it, and only the latest can be rebuilt.
      if (!manifest || manifest !== manifests.at(-1)) return { result: "unavailable", reason: "version-missing" }
    }

    const newest = manifests.at(-1)
    const body = newest && cached(submission.id, newest.version)

    if (body && !busy && request.version === undefined) return { result: "available", report: body }

    if (job?.failure && !busy) return { result: "unavailable", reason: job.failure }

    if (job) return { result: "pending", status: job.status }
    const snapshot = latest.get(record.run)
    const current = snapshot?.submission?.id === submission.id ? snapshot : undefined

    if (!submission.end && !(current && reportable(current))) return { result: "unavailable", reason: "not-ended" }
    schedule(record.run, submission.id, "requested")

    return { result: "pending", status: jobs.get(submission.id)?.status ?? { state: "pending" } }
  }

  return { refresh, changed, get }
}

// A report is due once the submission's busy period ended and the reconciliation after that ending finished (so one
// clean end yields one version, not one before and one after the slot is released), or, explicitly incomplete, once
// it was suspended.
function reportable(snapshot: ExecutionSnapshot) {
  const submission = snapshot.submission
  const reconciliation = snapshot.observation.reconciliation

  if (!submission) return false

  if (submission.end)
    return (
      submission.released !== undefined ||
      (reconciliation.state === "current" && reconciliation.at >= submission.end.at)
    )

  return submission.delivery.state === "delivered" && snapshot.execution.state === "suspended"
}

// The native messages a version was built from, deduplicated and bounded.
function sources(record: RunRecord, submission: SubmissionRecord, content: Content): NativeMessageRef[] {
  const server = record.configuration.target.server

  const refs = [
    { server, session: record.session, message: submission.prompt },
    ...content.responses,
    ...content.tools.map((tool) => ({ server: tool.ref.server, session: tool.ref.session, message: tool.ref.message })),
    ...content.changes.map((change) => change.step),
  ]

  return [...new Map(refs.map((ref) => [ref.message, ref])).values()].slice(0, ExecutionLimits.list)
}

/**
 * The submission's evidence range: from its delivered prompt to the next user or shell turn. Restart notices and other
 * synthetic messages do not end it. Other prompts' work is never adopted; anything that could not be inspected or
 * attributed is a gap, never a guess.
 */
function construct(
  record: RunRecord,
  submission: SubmissionRecord,
  snapshot: ExecutionSnapshot,
  messages: readonly NativeMessage[],
  complete: boolean,
): Content {
  const ordered = messages.toReversed()
  const start = ordered.findIndex((message) => message.id === submission.prompt && message.type === "user")
  const after = start < 0 ? [] : ordered.slice(start + 1)
  const stop = after.findIndex((message) => message.type === "user" || message.type === "shell")
  const range = stop < 0 ? after : after.slice(0, stop)
  const intruded = stop >= 0 && !range.some((message) => message.type === "idle")
  const current = snapshot.submission?.id === submission.id
  const server = record.configuration.target.server
  const attribution = { session: record.session, role: "run" as const, certainty: "exact" as const }

  const settledShells = new Set(
    ordered.flatMap((message) =>
      message.type === "synthetic"
        ? Option.toArray(Schema.decodeUnknownOption(ShellNotice)(message.metadata)).map((notice) => notice.shellID)
        : [],
    ),
  )

  const assistants = range.filter((message) => message.type === "assistant")
  const responses: NativeMessageRef[] = []
  const tools: ToolOutcome[] = []
  const changes: Report["changes"][number][] = []
  const outstanding: Report["outstanding"][number][] = []
  const residual: string[] = []

  assistants.forEach((message) => {
    const ref = { server, session: record.session, message: message.id }

    if (message.content.some((part) => part.type === "text")) responses.push(ref)

    if (message.error)
      outstanding.push({ kind: "failure", summary: message.error.message.slice(0, ExecutionLimits.label) })

    if (message.snapshot) {
      const files = message.snapshot.files ?? []

      changes.push({
        step: ref,
        files: files.slice(0, ITEMS),
        complete: files.length <= ITEMS,
        attribution: "agent-step",
        snapshot: {
          start: message.snapshot.start?.slice(0, ExecutionLimits.label),
          end: message.snapshot.end?.slice(0, ExecutionLimits.label),
        },
      })
    }

    message.content.forEach((part) => {
      if (part.type !== "tool") return
      const tool = outcome(ref, part, attribution, settledShells)
      tools.push(tool.outcome)

      if (tool.outcome.status === "failed")
        outstanding.push({
          kind: "failure",
          summary: tool.outcome.error?.message.slice(0, 512) || "failed",
          ref: tool.outcome.ref,
        })

      if (tool.residual) residual.push(tool.residual)
    })
  })

  // The final assistant text is the agent's own account: labelled assessment, never verification.
  const final = assistants.findLast((message) => message.content.some((part) => part.type === "text"))

  const agentAssessment = final
    ? [
        {
          ref: { server, session: record.session, message: final.id },
          excerpt: excerpt(final.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")),
        },
      ]
    : []

  // Interactions are the run's current ones, so they only describe the run's latest submission. Only requests the
  // service still lists as pending are included: a request that vanished is known only to this process, and a report
  // must rebuild to the same content from native history after a reload (the snapshot keeps it as `gone`).
  if (current)
    snapshot.interactions
      .filter((item) => item.status.state === "pending")
      .forEach((item) =>
        outstanding.push({
          kind: item.kind,
          summary: (item.kind === "permission" ? item.action : item.title).slice(0, ExecutionLimits.label),
          interaction:
            item.kind === "permission"
              ? { kind: "permission", server: item.server, session: item.session, request: item.request }
              : { kind: item.kind, server: item.server, session: item.session, form: item.form },
        }),
      )

  // The recorded end is durable; the live execution state is not (a lost connection makes it unknown).
  if (current && !submission.end)
    residual.push(`Native execution is ${snapshot.execution.state}; it has not been observed to end.`)

  if (current && snapshot.observation.pendingInput > 0)
    residual.push("Native inbox input is still pending; stopping execution did not cancel it.")

  const gaps: ObservationGap[] = [
    // Only gaps within the submission's own span: a stream lost after its end hides none of its evidence.
    ...snapshot.gaps.filter(
      (gap) =>
        (gap.until ?? Number.MAX_SAFE_INTEGER) >= submission.created &&
        (gap.from ?? 0) <= (submission.end?.at ?? Number.MAX_SAFE_INTEGER),
    ),
    ...(start < 0 || !complete
      ? [{ source: "report-source" as const, description: "The submission's prompt was not reached in native history" }]
      : []),
    ...(intruded
      ? [
          {
            source: "change-attribution" as const,
            description:
              "Other native input arrived before this busy period ended; its work is excluded and the end may cover it",
          },
        ]
      : []),
    ...(submission.end
      ? []
      : [{ source: "report-source" as const, description: "No ending was observed; the session may still resume" }]),
    ...(snapshot.observation.origin === "external"
      ? [{ source: "change-attribution" as const, description: "External activity was observed in the run's session" }]
      : []),
  ]

  const truncated = [responses, tools, changes, outstanding, residual].some((items) => items.length > ITEMS)
  const settled = current ? submission.released !== undefined : true

  const whole =
    start >= 0 &&
    complete &&
    submission.end !== undefined &&
    !intruded &&
    !truncated &&
    snapshot.observation.origin !== "external"

  // No native inventory of processes exists: "none-known" means none was seen, never that every process stopped.
  const state = residual.length > 0 ? "known" : whole && settled ? "none-known" : "unknown"

  const content = (count: number): Content => ({
    task: record.task,
    run: record.run,
    submission: submission.id,
    end: submission.end && { reason: submission.end.end, ref: submission.end.ref },
    responses: responses.slice(-count),
    tools: tools.slice(0, count),
    changes: changes.slice(0, count),
    verification: [],
    agentAssessment,
    outstanding: outstanding.slice(0, count),
    residual: { state, items: residual.slice(0, count).map((item) => item.slice(0, ExecutionLimits.label)) },
    gaps: [
      ...gaps,
      ...(truncated || count < ITEMS
        ? [
            {
              source: "report-source" as const,
              description: "Report lists were shortened; the rest is in native history",
            },
          ]
        : []),
    ].slice(-ExecutionLimits.list),
    complete: whole && count === ITEMS,
    assessment: { state: "unassessed" },
  })

  // Halve the lists until the whole reply fits the Ipc budget, keeping identities exact.
  const fit = (count: number): Content =>
    count > 1 && encoder.encode(JSON.stringify(content(count))).byteLength > ExecutionLimits.payloadBytes - 4_096
      ? fit(Math.floor(count / 2))
      : content(count)

  return fit(ITEMS)
}

const encoder = new TextEncoder()

type ToolPart = Extract<Extract<NativeMessage, { type: "assistant" }>["content"][number], { type: "tool" }>

// One tool call's outcome. Only understood shell metadata is interpreted; output is never parsed for success.
function outcome(
  ref: NativeMessageRef,
  part: ToolPart,
  attribution: ToolOutcome["attribution"],
  settledShells: ReadonlySet<string>,
) {
  const state = part.state
  const metadata = "metadata" in state ? state.metadata : undefined

  const shell =
    part.name === "shell" ? Option.getOrUndefined(Schema.decodeUnknownOption(ShellMetadata)(metadata ?? {})) : undefined

  const text =
    "content" in state && state.content
      ? state.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")
      : undefined

  const background = shell?.status === "running"
  const name = part.name.slice(0, ExecutionLimits.label) || "unknown"
  const call = part.id.slice(0, 256) || "unknown"

  const tool: ToolOutcome = {
    ref: { ...ref, call },
    name,
    status: phases[state.status],
    error:
      state.status === "error"
        ? {
            type: state.error.type.slice(0, ExecutionLimits.label) || "error",
            message: state.error.message.slice(0, ExecutionLimits.excerpt),
          }
        : undefined,
    excerpt:
      text === undefined
        ? undefined
        : { ...excerpt(text), complete: text.length <= ExecutionLimits.excerpt && !shell?.truncated },
    attribution,
    shell: shell && {
      exit: shell.exit,
      signal: shell.signal?.slice(0, ExecutionLimits.label),
      truncated: shell.truncated,
      timeout: shell.timeout,
      background: background || undefined,
    },
  }

  const unsettled = state.status === "running" || state.status === "streaming"
  const detached = background && !(shell?.shellID && settledShells.has(shell.shellID))

  return {
    outcome: tool,
    residual:
      unsettled || detached
        ? `${name} ${call}: ${detached ? "moved to the background with no completion notice" : "had not finished"}`
        : undefined,
  }
}

/** How each native tool state reads in a report. A running or streaming call has no outcome yet. */
const phases = { completed: "succeeded", error: "failed", running: "unknown", streaming: "unknown" } as const

function excerpt(text: string) {
  return {
    text: text.slice(0, ExecutionLimits.excerpt),
    complete: text.length <= ExecutionLimits.excerpt,
    total: text.length,
  }
}
