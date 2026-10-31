import { createHash } from "node:crypto"
import { Exit, Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import {
  Report,
  ReportId,
  type ExecutionSnapshot,
  type GetReportReply,
  type GetReportRequest,
  type Observation,
  type ReportStatus,
  type RunId,
  type SubmissionId,
} from "../contract"
import { readHistory } from "./history"
import { connect } from "../native"
import type { createObserver } from "./observer"
import {
  REPORT_VERSIONS,
  type ReportManifest,
  type createReferences,
} from "./references"
import {
  REPORT_FORMAT,
  constructReportContent,
  isReportable,
  reportSources,
} from "./report-content"

// Factual reports. Main builds them from native history after an observed ending (or, explicitly incomplete, after a
// suspension), outside the event reader: the reader only schedules work here and never waits for it or for B. Only a
// manifest per version is stored (identity, version, source references, content fingerprint); bodies are cached in
// memory and rebuilt from native history after a reload. Nothing here assesses whether the objective was met.

/** Report bodies cached in memory across all runs. */
const BODIES = 32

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
    const content = constructReportContent(record, submission, snapshot, read.value.messages, read.value.complete)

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
            sources: reportSources(record, submission, content),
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

    if (!submission || !isReportable(snapshot)) return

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

    if (!submission.end && !(current && isReportable(current))) return { result: "unavailable", reason: "not-ended" }
    schedule(record.run, submission.id, "requested")

    return { result: "pending", status: jobs.get(submission.id)?.status ?? { state: "pending" } }
  }

  return { refresh, changed, get }
}
