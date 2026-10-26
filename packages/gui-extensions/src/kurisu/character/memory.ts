import { Option, Schema } from "effect"
import type { Persisted } from "../../sdk/core"
import type { Log } from "../../sdk/main"
import {
  CHARACTER_MEMORY_PER_KIND,
  CHARACTER_MEMORY_RECORDS,
  CHARACTER_MEMORY_STALE_MS,
  CharacterMemoryFailure,
  CharacterMemoryStore,
  type CharacterMemoryRecord,
  type CharacterPackRef,
  type CharacterPreference,
  type CharacterReportReference,
  type CharacterReportedFact,
  type MemoryScope,
  type PreferenceSource,
  type Report,
  type ReportLimits,
  type RunId,
  type SubmissionId,
} from "../contract"

/** Preferences one assembled prompt may carry. */
export const PROMPT_PREFERENCES = 6

/** Reported facts one assembled prompt may carry. */
export const PROMPT_REPORTED_FACTS = 6

/** Report references one assembled prompt may carry. */
export const PROMPT_REPORT_REFERENCES = 3

/** One prompt-ready preference. */
export type PromptPreference = {
  readonly text: string
  readonly source: PreferenceSource
  readonly scope: MemoryScope["kind"]
}

/** One prompt-ready user-reported fact. */
export type PromptReportedFact = {
  readonly text: string
  readonly scope: MemoryScope["kind"]
}

/** One prompt-ready report reference, with its exact identity, age and limits. */
export type PromptReportReference = {
  readonly run: RunId
  readonly submission: SubmissionId
  readonly report: CharacterReportReference["report"]
  readonly version: number
  readonly capturedAt: number
  readonly ageMs: number
  readonly stale: boolean
  readonly limits: ReportLimits
}

/** The bounded, labelled memory context one chat prompt may carry. */
export type PromptMemory = {
  readonly preferences: readonly PromptPreference[]
  readonly reportedFacts: readonly PromptReportedFact[]
  readonly reports: readonly PromptReportReference[]
}

type Failure = typeof CharacterMemoryFailure.Type

type Mutation<A> =
  | { readonly result: "saved"; readonly record: A; readonly trimmed: readonly string[] }
  | { readonly result: "rejected"; readonly reason: Failure }

const CurrentEnvelope = Schema.decodeUnknownOption(Schema.Struct({ version: Schema.Literal(1) }))

const empty = (): CharacterMemoryStore => ({ version: 1, records: [] })

/**
 * Reads, writes and bounds user memory. The store holds raw JSON so an envelope this build cannot read is preserved.
 * Record kinds stay distinct: a preference, a user-reported fact and a report reference are never merged into one text.
 */
export function createCharacterMemory(store: Persisted<unknown, unknown>, log: Log) {
  let failed = false

  const load = (): CharacterMemoryStore | undefined => {
    if (store.value === null) return empty()

    if (Option.isNone(CurrentEnvelope(store.value))) return undefined

    const decoded = Schema.decodeUnknownOption(CharacterMemoryStore)(store.value)

    return Option.isSome(decoded) ? decoded.value : undefined
  }

  const save = (state: CharacterMemoryStore) => {
    try {
      store.set(JSON.parse(JSON.stringify(Schema.encodeSync(CharacterMemoryStore)(state))))
      failed = false

      return true
    } catch {
      failed = true
      log.write("error", "kurisu character memory write failed", { records: state.records.length })

      return false
    }
  }

  const reject = (reason: Failure) => ({ result: "rejected" as const, reason })

  const count = (records: readonly CharacterMemoryRecord[], kind: CharacterMemoryRecord["kind"]) =>
    records.filter((record) => record.kind === kind).length

  /** Drops the oldest records until every per-kind and total bound holds. Returns the removed ids. */
  const trim = (records: readonly CharacterMemoryRecord[], protect?: string) => {
    let kept = [...records]
    const removed: string[] = []

    const over = () =>
      kept.length > CHARACTER_MEMORY_RECORDS ||
      kept.some(
        (record) =>
          count(kept, "preference") > CHARACTER_MEMORY_PER_KIND ||
          count(kept, "reported-fact") > CHARACTER_MEMORY_PER_KIND ||
          count(kept, "report-reference") > CHARACTER_MEMORY_PER_KIND,
      )

    while (over()) {
      const crowded = [...new Set(kept.map((record) => record.kind))].find(
        (kind) => count(kept, kind) > CHARACTER_MEMORY_PER_KIND,
      )

      const pool = crowded ? kept.filter((record) => record.kind === crowded) : kept
      // The record being written survives the first pass so a same-millisecond write is never discarded.
      const candidates = pool.some((record) => record.id !== protect) ? pool.filter((record) => record.id !== protect) : pool
      const victim = candidates.reduce((oldest, record) => (record.updatedAt < oldest.updatedAt ? record : oldest))
      const next = kept.filter((record) => record.id !== victim.id)

      // A defensive guard: every iteration must strictly shrink the set, or the loop would never end.
      if (next.length === kept.length) break

      removed.push(victim.id)
      kept = next
    }

    return { records: kept, removed }
  }

  const write = <A extends CharacterMemoryRecord>(state: CharacterMemoryStore, record: A): Mutation<A> => {
    const others = state.records.filter((existing) => existing.id !== record.id)
    const { records, removed } = trim([...others, record], record.id)

    if (!save({ version: 1, records })) return reject("storage-failure")

    return { result: "saved", record, trimmed: removed }
  }

  const upsert = <A extends CharacterMemoryRecord>(
    kind: A["kind"],
    input: { readonly id?: string; readonly text: string; readonly scope: MemoryScope },
    make: (id: string, previous: A | undefined, now: number) => A,
  ): Mutation<A> => {
    const state = load()

    if (!state) return reject("store-unreadable")

    const previous = input.id ? state.records.find((record) => record.id === input.id) : undefined

    if (previous && previous.kind !== kind) return reject("unknown-record")

    // SAFETY: the kind check above proves the existing record is this kind; the assertion narrows the tagged union.
    const record = make(input.id ?? `cmr_${crypto.randomUUID()}`, previous as A | undefined, Date.now())

    return write(state, record)
  }

  const remove = (id: string): { readonly result: "deleted"; readonly trimmed: readonly string[] } | { readonly result: "rejected"; readonly reason: Failure } => {
    const state = load()

    if (!state) return reject("store-unreadable")

    if (!state.records.some((record) => record.id === id)) return reject("unknown-record")

    const { records, removed } = trim(state.records.filter((record) => record.id !== id))

    if (!save({ version: 1, records })) return reject("storage-failure")

    return { result: "deleted", trimmed: removed }
  }

  return {
    /** True after a write failed; the next successful write clears it. */
    degraded: () => failed,

    /** Reads a bounded copy of every record, or one kind. */
    list(kind?: CharacterMemoryRecord["kind"]) {
      const state = load()

      if (!state) return reject("store-unreadable")

      const records = kind ? state.records.filter((record) => record.kind === kind) : state.records

      return failed
        ? ({ result: "available" as const, records, degraded: "storage-failure" as const })
        : { result: "available" as const, records }
    },

    upsertPreference(input: {
      readonly id?: string
      readonly text: string
      readonly source: PreferenceSource
      readonly scope: MemoryScope
    }): Mutation<CharacterPreference> {
      const trimmed = input.text.trim()

      if (trimmed.length === 0) return reject("input-too-large")

      return upsert<CharacterPreference>(
        "preference",
        { id: input.id, text: trimmed, scope: input.scope },
        (id, previous, now) => ({
          id,
          kind: "preference",
          text: trimmed,
          source: input.source,
          scope: input.scope,
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        }),
      )
    },

    rememberFact(input: {
      readonly id?: string
      readonly text: string
      readonly scope: MemoryScope
    }): Mutation<CharacterReportedFact> {
      const trimmed = input.text.trim()

      if (trimmed.length === 0) return reject("input-too-large")

      return upsert<CharacterReportedFact>(
        "reported-fact",
        { id: input.id, text: trimmed, scope: input.scope },
        (id, previous, now) => ({
          id,
          kind: "reported-fact",
          text: trimmed,
          scope: input.scope,
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        }),
      )
    },

    /**
     * Pins one exact report version. The limits are copied from that report; a later report version does not rewrite
     * this record, it only makes the reference stale in context.
     */
    pin(input: {
      readonly run: RunId
      readonly submission: SubmissionId
      readonly report: Report
      readonly scope: MemoryScope
    }): Mutation<CharacterReportReference> {
      const state = load()

      if (!state) return reject("store-unreadable")

      const limits: ReportLimits = {
        complete: input.report.complete,
        verification: input.report.verification,
        outstanding: input.report.outstanding,
        residual: input.report.residual,
        gaps: input.report.gaps,
        assessment: input.report.assessment,
      }

      const existing = state.records.find(
        (record): record is CharacterReportReference =>
          record.kind === "report-reference" &&
          record.run === input.run &&
          record.submission === input.submission &&
          record.report === input.report.id &&
          record.version === input.report.version &&
          sameScope(record.scope, input.scope),
      )

      const now = Date.now()

      const record: CharacterReportReference = {
        id: existing?.id ?? `cmr_${crypto.randomUUID()}`,
        kind: "report-reference",
        scope: input.scope,
        run: input.run,
        submission: input.submission,
        report: input.report.id,
        version: input.report.version,
        capturedAt: existing?.capturedAt ?? now,
        limits,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }

      return write(state, record)
    },

    remove,

    /** Removes every record scoped to a conversation that no longer exists. */
    forgetConversation(conversation: string) {
      const state = load()

      if (!state) return reject("store-unreadable")

      const removed = state.records
        .filter((record) => record.scope.kind === "conversation" && record.scope.conversation === conversation)
        .map((record) => record.id)

      if (removed.length === 0) return { result: "deleted" as const, removed }

      if (!save({ version: 1, records: state.records.filter((record) => !removed.includes(record.id)) }))
        return reject("storage-failure")

      return { result: "deleted" as const, removed }
    },

    /** Removes one pinned report reference. Any other kind is not an unpin target. */
    unpin(id: string) {
      const state = load()

      if (!state) return reject("store-unreadable")

      if (!state.records.some((record) => record.id === id && record.kind === "report-reference"))
        return reject("unknown-record")

      if (!save({ version: 1, records: state.records.filter((record) => record.id !== id) }))
        return reject("storage-failure")

      return { result: "unpinned" as const }
    },

    /**
     * The bounded memory context for one chat prompt. Records are selected by scope match (conversation, then pack,
     * then global) and then newest first, so the same stored set always assembles the same prompt prefix. A deleted
     * record is absent immediately. `latest` reports the newest known report version for a pinned reference.
     */
    prompt(input: {
      readonly pack: CharacterPackRef
      readonly conversation?: string
      readonly latest?: (reference: CharacterReportReference) => number | undefined
      readonly now?: number
    }): PromptMemory | undefined {
      const state = load()

      if (!state) return undefined

      const now = input.now ?? Date.now()

      const applicable = (scope: MemoryScope) =>
        scope.kind === "global" ||
        (scope.kind === "pack" &&
          scope.pack.id === input.pack.id &&
          scope.pack.version === input.pack.version) ||
        (scope.kind === "conversation" && scope.conversation === input.conversation)

      const rank: Readonly<Record<MemoryScope["kind"], number>> = { conversation: 0, pack: 1, global: 2 }

      const select = <A extends CharacterMemoryRecord>(kind: A["kind"], limit: number) =>
        state.records
          .filter((record): record is A => record.kind === kind && applicable(record.scope))
          .sort((left, right) => rank[left.scope.kind] - rank[right.scope.kind] || right.updatedAt - left.updatedAt)
          .slice(0, limit)

      return {
        preferences: select<CharacterPreference>("preference", PROMPT_PREFERENCES).map((record) => ({
          text: record.text,
          source: record.source,
          scope: record.scope.kind,
        })),
        reportedFacts: select<CharacterReportedFact>("reported-fact", PROMPT_REPORTED_FACTS).map((record) => ({
          text: record.text,
          scope: record.scope.kind,
        })),
        reports: select<CharacterReportReference>("report-reference", PROMPT_REPORT_REFERENCES).map((record) => {
          const version = input.latest?.(record)

          return {
            run: record.run,
            submission: record.submission,
            report: record.report,
            version: record.version,
            capturedAt: record.capturedAt,
            ageMs: Math.max(0, now - record.capturedAt),
            stale: now - record.capturedAt > CHARACTER_MEMORY_STALE_MS || (version !== undefined && version > record.version),
            limits: record.limits,
          }
        }),
      }
    },
  }
}

const sameScope = (left: MemoryScope, right: MemoryScope) => {
  if (left.kind !== right.kind) return false

  if (left.kind === "pack" && right.kind === "pack")
    return left.pack.id === right.pack.id && left.pack.version === right.pack.version

  if (left.kind === "conversation" && right.kind === "conversation") return left.conversation === right.conversation

  return true
}
