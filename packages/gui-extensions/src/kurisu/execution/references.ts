import { Exit, Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { NonNegativeInt } from "@opencode/schema/schema"
import type { Persisted } from "../../sdk/core"
import type { Log } from "../../sdk/main"
import { EndReason, ObservationGap, Preparation, RunConfiguration, RunId, TaskId, Timestamp } from "../contract"

// The persisted run/session associations: the only execution state KURISU stores. Native history stays authoritative;
// nothing here is a transcript or an event journal.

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

/**
 * One run's association. `checkpoint` is the native identity seen when it was verified, and also the proof that it
 * was: a confirmed session that later disappears is never recreated. `reserved` is the highest revision this run may
 * publish before reserving more. `observed` and `gaps` are the compact last observation kept across reloads.
 */
const RunRecord = Schema.Struct({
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

export type RunRecord = typeof RunRecord.Type

const ReferencesV1 = Schema.Struct({ version: Schema.Literal(1), runs: Schema.Array(RunRecordV1) })

/**
 * The stored envelope. The store holds raw JSON so that a record this build cannot read is kept for diagnosis
 * instead of silently reading as empty.
 */
const References = Schema.Struct({ version: Schema.Literal(2), runs: Schema.Array(RunRecord) })

export type References = typeof References.Type

/** Reads, migrates and writes the envelope. Every write replaces it whole and reaches storage before returning. */
export function createReferences(store: Persisted<unknown, unknown>, log: Log) {
  const load = (): References | undefined => {
    if (store.value === null) return { version: 2, runs: [] }
    const current = Schema.decodeUnknownExit(References)(store.value)

    if (Exit.isSuccess(current)) return current.value
    const earlier = Schema.decodeUnknownExit(ReferencesV1)(store.value)

    // Version 1 lacked revision reservations and the last observation; it migrates to an empty one of each.
    if (Exit.isSuccess(earlier))
      return { version: 2, runs: earlier.value.runs.map((record) => ({ ...record, reserved: 0, gaps: [] })) }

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
    /** Rewrites a version 1 envelope as version 2 once, at startup. Unreadable envelopes are left untouched. */
    migrate() {
      if (store.value === null || Exit.isSuccess(Schema.decodeUnknownExit(References)(store.value))) return
      const migrated = load()

      if (!migrated) {
        log.write("warn", "kurisu execution references unreadable", {})

        return
      }

      if (save(migrated)) log.write("info", "kurisu execution references migrated", { version: 2 })
    },
  }
}
