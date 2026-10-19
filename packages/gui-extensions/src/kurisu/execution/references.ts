import { Exit, Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { NonNegativeInt } from "@opencode/schema/schema"
import type { Persisted } from "../../sdk/core"
import type { Log } from "../../sdk/main"
import {
  Admission,
  Delivery,
  EndReason,
  FactSource,
  Interruption,
  NativeMessageRef,
  ReportId,
  NativeEventRef,
  ObservationGap,
  Preparation,
  RunConfiguration,
  RunId,
  SubmissionId,
  SubmissionKey,
  TaskId,
  Timestamp,
} from "../contract"

// The persisted run/session associations, submission and interruption records and report manifests: the only
// execution state KURISU stores. Native history stays authoritative; nothing here is a transcript, a request body, a
// report body or an event journal.

/** Report versions remembered per submission; an older one beyond this answers `version-missing`. */
export const REPORT_VERSIONS = 16

const Checkpoint = Schema.Struct({ project: Schema.String, created: Schema.Finite })

const RunRecordV1 = Schema.Struct({
  run: RunId,
  task: TaskId,
  configuration: RunConfiguration,
  session: SessionID,
  created: Timestamp,
  preparation: Preparation,
  checkpoint: Schema.optional(Checkpoint),
})

const RunRecordV2 = Schema.Struct({
  ...RunRecordV1.fields,
  reserved: NonNegativeInt,
  observed: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["not-started", "starting", "running", "suspended", "ended"]),
      at: Timestamp,
      end: Schema.optional(EndReason),
    }),
  ),
  gaps: Schema.Array(ObservationGap).check(Schema.isMaxLength(8)),
})

/**
 * One submission: its identities, the fingerprint of the validated request (never the request itself) and the facts
 * established about it. `attempted` is the durable marker written immediately before the native prompt call; a record
 * without it provably never reached the service. `end` is a busy-period end observed after delivery. `released` is when
 * it stopped holding the active slot.
 */
const SubmissionRecordV3 = Schema.Struct({
  id: SubmissionId,
  key: SubmissionKey,
  prompt: SessionMessage.ID,
  fingerprint: Schema.Struct({
    version: Schema.Literal(1),
    sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  }),
  created: Timestamp,
  admission: Admission,
  delivery: Delivery,
  attempted: Schema.optional(Timestamp),
  end: Schema.optional(
    Schema.Struct({ at: Timestamp, end: EndReason, source: FactSource, ref: Schema.optional(NativeEventRef) }),
  ),
  released: Schema.optional(Timestamp),
})

/**
 * One report version: its identity, the run revision it reflects, the native messages it was built from and the
 * fingerprint of its content. The body is never stored; it is rebuilt from native history, and served under this
 * version only if the rebuilt content has the same fingerprint.
 */
export const ReportManifest = Schema.Struct({
  id: ReportId,
  version: NonNegativeInt.check(Schema.isGreaterThan(0)),
  format: Schema.Literal(1),
  fingerprint: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  at: Timestamp,
  revision: NonNegativeInt,
  state: Schema.Literals(["ready", "incomplete"]),
  sources: Schema.Array(NativeMessageRef).check(Schema.isMaxLength(256)),
})

export type ReportManifest = typeof ReportManifest.Type

export const SubmissionRecord = Schema.Struct({
  ...SubmissionRecordV3.fields,
  reports: Schema.optional(Schema.Array(ReportManifest).check(Schema.isMaxLength(REPORT_VERSIONS))),
})

export type SubmissionRecord = typeof SubmissionRecord.Type

const RunRecordV3 = Schema.Struct({
  ...RunRecordV2.fields,
  submissions: Schema.Array(SubmissionRecordV3),
})

/**
 * One run's association. `checkpoint` is the native identity seen when it was verified, and also the proof that it
 * was: a confirmed session that later disappears is never recreated. `reserved` is the highest revision this run may
 * publish before reserving more. `observed` and `gaps` are the compact last observation kept across reloads.
 * `submissions` and `interruptions` are oldest first and all kept, so every key stays recognisable.
 */
const RunRecord = Schema.Struct({
  ...RunRecordV2.fields,
  submissions: Schema.Array(SubmissionRecord),
  interruptions: Schema.Array(Interruption),
})

export type RunRecord = typeof RunRecord.Type

const ReferencesV1 = Schema.Struct({ version: Schema.Literal(1), runs: Schema.Array(RunRecordV1) })

const ReferencesV2 = Schema.Struct({ version: Schema.Literal(2), runs: Schema.Array(RunRecordV2) })

const ReferencesV3 = Schema.Struct({ version: Schema.Literal(3), runs: Schema.Array(RunRecordV3) })

/**
 * The stored envelope. The store holds raw JSON so that a record this build cannot read is kept for diagnosis
 * instead of silently reading as empty.
 */
const References = Schema.Struct({ version: Schema.Literal(4), runs: Schema.Array(RunRecord) })

export type References = typeof References.Type

/** Reads, migrates and writes the envelope. Every write replaces it whole and reaches storage before returning. */
export function createReferences(store: Persisted<unknown, unknown>, log: Log) {
  const load = (): References | undefined => {
    if (store.value === null) return { version: 4, runs: [] }
    const current = Schema.decodeUnknownExit(References)(store.value)

    if (Exit.isSuccess(current)) return current.value
    const third = Schema.decodeUnknownExit(ReferencesV3)(store.value)

    // Version 3 had no interruptions or report manifests; everything else carries over unchanged.
    if (Exit.isSuccess(third))
      return { version: 4, runs: third.value.runs.map((record) => ({ ...record, interruptions: [] })) }
    const second = Schema.decodeUnknownExit(ReferencesV2)(store.value)

    // Version 2 had no submissions; its associations and revision reservations carry over unchanged.
    if (Exit.isSuccess(second))
      return {
        version: 4,
        runs: second.value.runs.map((record) => ({ ...record, submissions: [], interruptions: [] })),
      }
    const first = Schema.decodeUnknownExit(ReferencesV1)(store.value)

    // Version 1 also lacked revision reservations and the last observation; it migrates to an empty one of each.
    if (Exit.isSuccess(first))
      return {
        version: 4,
        runs: first.value.runs.map((record) => ({
          ...record,
          reserved: 0,
          gaps: [],
          submissions: [],
          interruptions: [],
        })),
      }

    return undefined
  }

  // The host stores JSON and refuses values that are not JSON, such as a property set to `undefined`; serialising
  // drops absent optional fields the way the stored form expects.
  const save = (references: References) => {
    try {
      store.set(
        Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(
          JSON.stringify(Schema.encodeSync(References)(references)),
        ),
      )

      return true
    } catch {
      log.write("error", "kurisu execution record write failed", { runs: references.runs.length })

      return false
    }
  }

  return {
    load,
    save,
    /** Applies `change` to the latest stored version of one run. False when the envelope is unreadable or unwritten. */
    update(run: RunId, change: (record: RunRecord) => RunRecord) {
      const references = load()

      if (!references || !references.runs.some((record) => record.run === run)) return false

      return save({
        ...references,
        runs: references.runs.map((record) => (record.run === run ? change(record) : record)),
      })
    },
    /** Migrates earlier envelopes explicitly; unreadable values are left untouched. */
    migrate() {
      if (store.value === null || Exit.isSuccess(Schema.decodeUnknownExit(References)(store.value))) return
      const migrated = load()

      if (!migrated) {
        log.write("warn", "kurisu execution references unreadable", {})

        return
      }

      if (save(migrated)) log.write("info", "kurisu execution references migrated", { version: 4 })
    },
  }
}
