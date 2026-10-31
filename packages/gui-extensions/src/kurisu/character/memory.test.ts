import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import type { Persisted } from "../../sdk/core"
import {
  CHARACTER_MEMORY_PER_KIND,
  CHARACTER_MEMORY_RECORDS,
  CHARACTER_MEMORY_STALE_MS,
  CharacterMemoryStore,
  Report,
  RunId,
  SubmissionId,
  type CharacterMemoryRecord,
  type Report as ReportType,
} from "../contract"
import { PROMPT_PREFERENCES, PROMPT_REPORT_REFERENCES, createCharacterMemory } from "./memory"

const pack = { id: "kurisu", version: "0.1.0" }

type MemorySeed = CharacterMemoryStore | { readonly version: number; readonly records?: unknown } | null

const memoryStore = (initial: MemorySeed = null) => {
  let value: unknown = initial
  let fail = false

  const store: Persisted<unknown, unknown> = {
    get value() {
      return value
    },
    ready: () => true,
    update: () => {
      throw new Error("unused")
    },
    set: (next) => {
      if (fail) throw new Error("disk full")
      value = next
    },
  }

  return {
    store,
    value: () => value,
    failWrites: (next: boolean) => {
      fail = next
    },
  }
}

const log = { write: () => undefined }

const report = (version = 1): ReportType =>
  Schema.decodeUnknownSync(Report)({
    id: "krp_1",
    version,
    at: 10,
    task: "ktk_1",
    run: "krn_1",
    submission: "ksb_1",
    revision: 1,
    responses: [],
    tools: [],
    changes: [],
    verification: [{ kind: "verification", criterion: "tests", result: "passed", observedAt: 10 }],
    agentAssessment: [],
    outstanding: [{ kind: "question", summary: "which branch?" }],
    residual: { state: "known", items: ["one file remains"] },
    gaps: [],
    complete: false,
    assessment: { state: "unassessed" },
  })

const preference = (id: string, text: string, updatedAt: number, scope: CharacterMemoryRecord["scope"]) =>
  ({
    id,
    kind: "preference",
    text,
    source: "user-entered",
    scope,
    createdAt: updatedAt,
    updatedAt,
  }) satisfies CharacterMemoryRecord

const seeded = (records: readonly CharacterMemoryRecord[]): CharacterMemoryStore => ({ version: 1, records })

describe("character memory", () => {
  test("kinds stay distinct and prompt selection prefers the narrowest scope, then the newest record", () => {
    const memory = memoryStore(
      seeded([
        preference("global", "global style", 1, { kind: "global" }),
        preference("pack", "pack style", 2, { kind: "pack", pack }),
        preference("conversation", "conversation style", 3, { kind: "conversation", conversation: "ccv_1" }),
        {
          id: "fact",
          kind: "reported-fact",
          text: "the user prefers tabs",
          scope: { kind: "global" },
          createdAt: 1,
          updatedAt: 1,
        },
      ]),
    )

    const owner = createCharacterMemory(memory.store, log)
    const present = owner.prompt({ pack, conversation: "ccv_1", now: 10 })

    expect(present?.preferences.map((item) => item.text)).toEqual([
      "conversation style",
      "pack style",
      "global style",
    ])
    expect(present?.reportedFacts).toEqual([{ text: "the user prefers tabs", scope: "global" }])

    const other = owner.prompt({ pack, conversation: "ccv_2", now: 10 })
    expect(other?.preferences.map((item) => item.text)).toEqual(["pack style", "global style"])

    const foreign = owner.prompt({ pack: { id: "other", version: "1.0.0" }, now: 10 })
    expect(foreign?.preferences.map((item) => item.text)).toEqual(["global style"])
  })

  test("a saved preference keeps its source, creation time and update time", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    const first = owner.upsertPreference({
      text: "be concise",
      source: "user-entered",
      scope: { kind: "global" },
    })

    if (first.result !== "saved") throw new Error("expected saved")

    const second = owner.upsertPreference({
      id: first.record.id,
      text: "be very concise",
      source: "user-confirmed-from-chat",
      scope: { kind: "global" },
    })

    if (second.result !== "saved") throw new Error("expected saved")

    expect(second.record.createdAt).toBe(first.record.createdAt)
    expect(second.record.updatedAt).toBeGreaterThanOrEqual(first.record.updatedAt)
    expect(second.record).toMatchObject({
      kind: "preference",
      source: "user-confirmed-from-chat",
      text: "be very concise",
    })
  })

  test("deleting a record removes it from the next assembled prompt", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    const saved = owner.upsertPreference({
      text: "use British spelling",
      source: "user-entered",
      scope: { kind: "global" },
    })

    if (saved.result !== "saved") throw new Error("expected saved")
    expect(owner.prompt({ pack, now: 10 })?.preferences).toHaveLength(1)

    expect(owner.remove(saved.record.id)).toMatchObject({ result: "deleted" })
    expect(owner.prompt({ pack, now: 10 })?.preferences).toEqual([])
  })

  test("a report reference is stale by age or by a newer known version, and its limits are copied verbatim", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    const pinned = owner.pin({
      run: RunId.make("krn_1"),
      submission: SubmissionId.make("ksb_1"),
      report: report(1),
      scope: { kind: "global" },
    })

    if (pinned.result !== "saved") throw new Error("expected saved")

    const limits = { ...pinned.record.limits }

    const fresh = owner.prompt({
      pack,
      now: 10,
      latest: () => 1,
    })

    expect(fresh?.reports[0]).toMatchObject({ version: 1, stale: false, capturedAt: pinned.record.capturedAt })
    expect(fresh?.reports[0]?.limits).toEqual(limits)

    const newer = owner.prompt({ pack, now: 10, latest: () => 2 })
    expect(newer?.reports[0]?.stale).toBe(true)

    const old = owner.prompt({ pack, now: pinned.record.capturedAt + CHARACTER_MEMORY_STALE_MS + 1 })
    expect(old?.reports[0]?.stale).toBe(true)
    expect(old?.reports[0]?.ageMs).toBeGreaterThan(CHARACTER_MEMORY_STALE_MS)
  })

  test("per-kind and total bounds trim the oldest records rather than growing without limit", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    for (let index = 0; index < CHARACTER_MEMORY_PER_KIND + 3; index += 1)
      expect(
        owner.upsertPreference({
          text: `preference ${index}`,
          source: "user-entered",
          scope: { kind: "global" },
        }).result,
      ).toBe("saved")

    const saved = Schema.decodeUnknownSync(CharacterMemoryStore)(memory.value())
    expect(saved.records.filter((record) => record.kind === "preference")).toHaveLength(CHARACTER_MEMORY_PER_KIND)
    expect(saved.records.length).toBeLessThanOrEqual(CHARACTER_MEMORY_RECORDS)
  })

  test("the prompt carries only the per-section budget", () => {
    const records = Array.from({ length: PROMPT_PREFERENCES + 3 }, (_, index) =>
      preference(`p${index}`, `preference ${index}`, index + 1, { kind: "global" }),
    )

    const owner = createCharacterMemory(memoryStore(seeded(records)).store, log)
    expect(owner.prompt({ pack, now: 10 })?.preferences).toHaveLength(PROMPT_PREFERENCES)
    expect(PROMPT_REPORT_REFERENCES).toBeLessThanOrEqual(CHARACTER_MEMORY_PER_KIND)
  })

  test("an unreadable envelope is preserved and memory never falls back to an empty store", () => {
    const broken = { version: 99, records: "not an array" }
    const memory = memoryStore(broken)
    const owner = createCharacterMemory(memory.store, log)

    expect(owner.list()).toMatchObject({ result: "rejected", reason: "store-unreadable" })
    expect(
      owner.upsertPreference({
        text: "should not write",
        source: "user-entered",
        scope: { kind: "global" },
      }),
    ).toMatchObject({ result: "rejected", reason: "store-unreadable" })
    expect(memory.value()).toEqual(broken)
  })

  test("a write failure is visible and isolated; a later successful write clears it", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    memory.failWrites(true)
    expect(
      owner.upsertPreference({
        text: "lost",
        source: "user-entered",
        scope: { kind: "global" },
      }),
    ).toMatchObject({ result: "rejected", reason: "storage-failure" })
    expect(owner.list()).toMatchObject({ result: "available", degraded: "storage-failure" })

    memory.failWrites(false)
    expect(
      owner.upsertPreference({
        text: "kept",
        source: "user-entered",
        scope: { kind: "global" },
      }),
    ).toMatchObject({ result: "saved" })
    expect(owner.list()).toMatchObject({ result: "available" })
  })

  test("only user-supplied text reaches storage; no conversation transcript is copied", () => {
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    owner.upsertPreference({ text: "one line", source: "user-entered", scope: { kind: "global" } })
    owner.rememberFact({ text: "the user reported a failing test", scope: { kind: "global" } })

    const saved = Schema.decodeUnknownSync(CharacterMemoryStore)(memory.value())
    const encoded = JSON.stringify(saved)

    expect(encoded).toContain("one line")
    expect(encoded).not.toContain("segments")
    expect(encoded).not.toContain("requestId")
    expect(saved.records.every((record) => record.kind === "preference" || record.kind === "reported-fact")).toBe(
      true,
    )
  })
})

describe("FIT2107 equivalence partitioning and boundary value analysis", () => {
  test("Equivalence partitioning on preference and fact input validation", () => {
    const owner = createCharacterMemory(memoryStore(seeded([])).store, log)

    // Valid partition: normal string
    expect(owner.upsertPreference({ text: "likes concise comments", source: "user-entered", scope: { kind: "global" } })).toMatchObject({ result: "saved" })
    expect(owner.rememberFact({ text: "prefers Bun test runner", scope: { kind: "global" } })).toMatchObject({ result: "saved" })

    // Invalid partition: empty string -> input-too-large
    expect(owner.upsertPreference({ text: "", source: "user-entered", scope: { kind: "global" } })).toMatchObject({ result: "rejected", reason: "input-too-large" })
    expect(owner.rememberFact({ text: "", scope: { kind: "global" } })).toMatchObject({ result: "rejected", reason: "input-too-large" })

    // Invalid partition: whitespace only -> input-too-large
    expect(owner.upsertPreference({ text: "   \t\n  ", source: "user-entered", scope: { kind: "global" } })).toMatchObject({ result: "rejected", reason: "input-too-large" })
    expect(owner.rememberFact({ text: "   \n  ", scope: { kind: "global" } })).toMatchObject({ result: "rejected", reason: "input-too-large" })
  })

  test("Boundary value analysis on report reference staleness threshold", () => {
    const capturedAt = 10_000
    const rep = report(1)
    const run = RunId.make("krn_test")
    const submission = SubmissionId.make("ksb_test")

    const seededRef: CharacterMemoryRecord = {
      id: "ref_bva",
      kind: "report-reference",
      scope: { kind: "global" },
      run,
      submission,
      report: rep.id,
      version: rep.version,
      capturedAt,
      limits: rep,
      createdAt: capturedAt,
      updatedAt: capturedAt,
    }

    const memory = memoryStore(seeded([seededRef]))
    const owner = createCharacterMemory(memory.store, log)

    // Boundary (now - capturedAt === CHARACTER_MEMORY_STALE_MS): strictly greater than is false -> fresh
    const onBoundary = owner.prompt({ pack, now: capturedAt + CHARACTER_MEMORY_STALE_MS })
    expect(onBoundary?.reports[0]?.stale).toBe(false)

    // Boundary + 1 ms: strictly greater than is true -> stale
    const pastBoundary = owner.prompt({ pack, now: capturedAt + CHARACTER_MEMORY_STALE_MS + 1 })
    expect(pastBoundary?.reports[0]?.stale).toBe(true)

    // Boundary on newer version: version > record.version
    const sameVersion = owner.prompt({ pack, now: capturedAt, latest: () => rep.version })
    expect(sameVersion?.reports[0]?.stale).toBe(false)

    const newerVersion = owner.prompt({ pack, now: capturedAt, latest: () => rep.version + 1 })
    expect(newerVersion?.reports[0]?.stale).toBe(true)
  })

  test("Equivalence partitioning on unpin and forgetConversation operations", () => {
    const run = RunId.make("krn_test")
    const submission = SubmissionId.make("ksb_test")
    const memory = memoryStore(seeded([]))
    const owner = createCharacterMemory(memory.store, log)

    const pref = owner.upsertPreference({ text: "scoped to conv 1", source: "user-entered", scope: { kind: "conversation", conversation: "conv_1" } })
    const prefId = pref.result === "saved" ? pref.record.id : ""
    owner.upsertPreference({ text: "scoped to conv 2", source: "user-entered", scope: { kind: "conversation", conversation: "conv_2" } })
    owner.pin({ run, submission, report: report(1), scope: { kind: "global" } })

    // Unpinning a preference ID rejects with unknown-record (unpin only targets report-reference)
    expect(owner.unpin(prefId)).toMatchObject({ result: "rejected", reason: "unknown-record" })

    // Unpinning nonexistent ID rejects with unknown-record
    expect(owner.unpin("nonexistent_id")).toMatchObject({ result: "rejected", reason: "unknown-record" })

    // forgetConversation on non-existent conversation returns deleted with empty list
    expect(owner.forgetConversation("conv_none")).toEqual({ result: "deleted", removed: [] })

    // forgetConversation on conv_1 removes conv_1 but leaves conv_2 intact
    const forgot = owner.forgetConversation("conv_1")
    expect(forgot.result).toBe("deleted")
    expect(forgot.removed).toContain(prefId)

    const remaining = owner.list()
    expect(remaining.result).toBe("available")
    if (remaining.result === "available") {
      expect(remaining.records.some((record) => record.scope.kind === "conversation" && record.scope.conversation === "conv_1")).toBe(false)
      expect(remaining.records.some((record) => record.scope.kind === "conversation" && record.scope.conversation === "conv_2")).toBe(true)
    }
  })
})
