import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Observation, ReportId, RunId, ServerId, SubmissionId, type NarrationSource } from "../contract"
import { CharacterPackError } from "./pack"
import { CharacterGenerationError } from "./provider"
import {
  classifyNarrationFailure,
  completedSections,
  isLiveCommentaryEligible,
  narrationConstraints,
  narrationPhaseOf,
  sameNarrationSource,
  type CommentaryObservation,
  type LiveEligibilityScope,
} from "./sections"

const commentary = (
  text: string,
  phase: "partial" | "final" = "partial",
  overrides: Partial<CommentaryObservation> = {},
): CommentaryObservation => {
  const observation = Schema.decodeUnknownSync(Observation)({
    kind: "commentary",
    id: "kob_section",
    revision: 1,
    at: 1,
    association: { run: "krn_1", submission: "ksb_1", certainty: "exact" },
    source: { server: "sidecar", session: "ses_1" },
    attribution: { session: "ses_1", role: "run", certainty: "exact" },
    activity: "continuing",
    delivery: "live",
    origin: "kurisu",
    message: "msg_1",
    ordinal: 0,
    range: { start: 0, end: text.length },
    phase,
    content: { text, complete: true },
  })

  if (observation.kind !== "commentary") throw new Error("Expected commentary")

  return { ...observation, ...overrides }
}

const baseScope = (overrides: Partial<LiveEligibilityScope> = {}): LiveEligibilityScope => ({
  run: RunId.make("krn_1"),
  submission: SubmissionId.make("ksb_1"),
  nativeSession: "ses_1",
  execution: "running",
  completed: false,
  connected: true,
  ready: true,
  origin: "managed",
  pendingInteraction: false,
  ...overrides,
})

describe("completed narration sections", () => {
  test("releases a finished paragraph before the block ends, retaining the unfinished tail", () => {
    const first = completedSections(commentary("Found the helper.\n\nI'm checking"), 0)

    expect(first.sections.map((section) => section.content.text)).toEqual(["Found the helper."])
    expect(first.sections[0]).toMatchObject({ phase: "final", range: { start: 0, end: 19 } })

    const next = completedSections(
      commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running"),
      first.offset,
    )

    expect(next.sections.map((section) => section.content.text)).toEqual(["I'm checking the tests."])
    expect(next.sections[0]?.range.start).toBe(first.offset)

    const last = completedSections(
      commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running", "final"),
      next.offset,
    )

    expect(last.sections.map((section) => section.content.text)).toEqual(["Still running"])
    expect(
      completedSections(
        commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running", "final"),
        last.offset,
      ).sections,
    ).toEqual([])
  })

  test("does not translate a fragment or a single line break as a completed paragraph", () => {
    expect(completedSections(commentary("I haven't\nchecked yet"), 0).sections).toEqual([])
    expect(
      completedSections(commentary("I haven't\nchecked yet", "final"), 0).sections.map(
        (section) => section.content.text,
      ),
    ).toEqual(["I haven't\nchecked yet"])
  })

  test("separates CRLF paragraphs and ignores empty ones without altering Unicode or path literals", () => {
    const result = completedSections(
      commentary("\r\n\r\nRead C:\\配置\\app.ts.\r\n \r\nTwo tests failed.\r\n\r\n", "final"),
      0,
    )

    expect(result.sections.map((section) => section.content.text)).toEqual([
      "Read C:\\配置\\app.ts.",
      "Two tests failed.",
    ])
    expect(result.sections.every((section) => section.content.complete)).toBe(true)
  })

  test("clamps offsets below range start and skips trailing whitespace in final phase", () => {
    const obs = commentary("First block.\n\n   ", "final", { range: { start: 10, end: 27 } })
    const result = completedSections(obs, 5)

    expect(result.sections.map((section) => section.content.text)).toEqual(["First block."])
    expect(result.offset).toBe(27)
  })
})

describe("sameNarrationSource", () => {
  const finalSource = (overrides: Partial<Extract<NarrationSource, { kind: "final" }>> = {}): NarrationSource => ({
    kind: "final",
    report: ReportId.make("krp_1"),
    version: 1,
    revision: 2,
    ...overrides,
  })

  const liveSource = (overrides: Partial<Extract<NarrationSource, { kind: "live" }>> = {}): NarrationSource => ({
    kind: "live",
    server: ServerId.make("sidecar"),
    session: "ses_1",
    message: "msg_1",
    ordinal: 0,
    range: { start: 0, end: 10 },
    ...overrides,
  })

  test("handles undefined and mismatched source kinds", () => {
    expect(sameNarrationSource(undefined, undefined)).toBe(true)
    expect(sameNarrationSource(finalSource(), undefined)).toBe(false)
    expect(sameNarrationSource(undefined, liveSource())).toBe(false)
    expect(sameNarrationSource(finalSource(), liveSource())).toBe(false)
    expect(sameNarrationSource(liveSource(), finalSource())).toBe(false)
  })

  test("compares final sources across report, version, and revision", () => {
    expect(sameNarrationSource(finalSource(), finalSource())).toBe(true)
    expect(sameNarrationSource(finalSource(), finalSource({ report: ReportId.make("krp_2") }))).toBe(false)
    expect(sameNarrationSource(finalSource(), finalSource({ version: 2 }))).toBe(false)
    expect(sameNarrationSource(finalSource(), finalSource({ revision: 3 }))).toBe(false)
  })

  test("compares live sources across message, ordinal, server, session, and range bounds", () => {
    expect(sameNarrationSource(liveSource(), liveSource())).toBe(true)
    expect(sameNarrationSource(liveSource(), liveSource({ message: "msg_2" }))).toBe(false)
    expect(sameNarrationSource(liveSource(), liveSource({ ordinal: 1 }))).toBe(false)
    expect(sameNarrationSource(liveSource(), liveSource({ server: ServerId.make("other") }))).toBe(false)
    expect(sameNarrationSource(liveSource(), liveSource({ session: "ses_2" }))).toBe(false)
    expect(sameNarrationSource(liveSource(), liveSource({ range: { start: 1, end: 10 } }))).toBe(false)
    expect(sameNarrationSource(liveSource(), liveSource({ range: { start: 0, end: 11 } }))).toBe(false)
  })
})

describe("narrationConstraints", () => {
  test("returns empty list when no constraint flags are active", () => {
    expect(narrationConstraints({ pendingInteraction: false, incomplete: false })).toEqual([])
  })

  test("emits interaction, failure, and incomplete constraints in order", () => {
    const constraints = narrationConstraints({
      pendingInteraction: true,
      failure: "bash",
      incomplete: true,
    })

    expect(constraints.map((item) => item.source)).toEqual(["interaction", "failure", "incomplete"])
    expect(constraints[0]?.complete).toBe(true)
    expect(constraints[1]?.text).toContain("bash")
    expect(constraints[1]?.complete).toBe(true)
    expect(constraints[2]?.complete).toBe(false)
  })
})

describe("isLiveCommentaryEligible", () => {
  test("accepts live commentary when all scope and observation predicates hold", () => {
    expect(isLiveCommentaryEligible(baseScope(), commentary("Checking files."))).toBe(true)
    expect(
      isLiveCommentaryEligible(
        baseScope({ execution: "ended", completed: true }),
        commentary("Checking files."),
      ),
    ).toBe(true)
  })

  test("rejects when any individual observation predicate fails", () => {
    expect(
      isLiveCommentaryEligible(baseScope(), commentary("Checking files.", "partial", { delivery: "reconciled" })),
    ).toBe(false)
    expect(
      isLiveCommentaryEligible(baseScope(), commentary("Checking files.", "partial", { origin: "external" })),
    ).toBe(false)
    expect(
      isLiveCommentaryEligible(
        baseScope(),
        commentary("Checking files.", "partial", { content: { text: "Checking files.", complete: false } }),
      ),
    ).toBe(false)
    expect(isLiveCommentaryEligible(baseScope(), commentary("   "))).toBe(false)
    expect(
      isLiveCommentaryEligible(
        baseScope(),
        commentary("Checking files.", "partial", {
          association: { run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_1"), certainty: "ambiguous" },
        }),
      ),
    ).toBe(false)
    expect(
      isLiveCommentaryEligible(
        baseScope(),
        commentary("Checking files.", "partial", {
          association: { run: RunId.make("krn_other"), submission: SubmissionId.make("ksb_1"), certainty: "exact" },
        }),
      ),
    ).toBe(false)
    expect(
      isLiveCommentaryEligible(
        baseScope(),
        commentary("Checking files.", "partial", {
          association: { run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_other"), certainty: "exact" },
        }),
      ),
    ).toBe(false)
    expect(
      isLiveCommentaryEligible(
        baseScope(),
        commentary("Checking files.", "partial", {
          source: { server: ServerId.make("sidecar"), session: "ses_other" },
        }),
      ),
    ).toBe(false)
  })

  test("rejects when any individual scope predicate fails", () => {
    const validObs = commentary("Checking files.")

    expect(isLiveCommentaryEligible(baseScope({ execution: "ended", completed: false }), validObs)).toBe(false)
    expect(isLiveCommentaryEligible(baseScope({ execution: "suspended", completed: false }), validObs)).toBe(false)
    expect(isLiveCommentaryEligible(baseScope({ connected: false }), validObs)).toBe(false)
    expect(isLiveCommentaryEligible(baseScope({ ready: false }), validObs)).toBe(false)
    expect(isLiveCommentaryEligible(baseScope({ origin: "external" }), validObs)).toBe(false)
    expect(isLiveCommentaryEligible(baseScope({ pendingInteraction: true }), validObs)).toBe(false)
  })
})

describe("narrationPhaseOf", () => {
  test("maps execution states to narrator execution phases", () => {
    expect(narrationPhaseOf("running")).toBe("running")
    expect(narrationPhaseOf("suspended")).toBe("suspended")
    expect(narrationPhaseOf("ended")).toBe("ended")
    expect(narrationPhaseOf("unknown")).toBe("unknown")
  })
})

describe("classifyNarrationFailure", () => {
  test("maps CharacterPackError kinds to narration reasons", () => {
    expect(classifyNarrationFailure(new CharacterPackError("too-large", "large"), "live")).toBe("budget")
    expect(classifyNarrationFailure(new CharacterPackError("invalid", "bad"), "final")).toBe("prompt-unavailable")
    expect(classifyNarrationFailure(new CharacterPackError("missing", "none"), "live")).toBe("provider-unavailable")
    expect(classifyNarrationFailure(new CharacterPackError("ambiguous", "dup"), "final")).toBe("provider-unavailable")
  })

  test("maps CharacterGenerationError kinds across live and final modes", () => {
    expect(classifyNarrationFailure(new CharacterGenerationError("cancelled", "r1"), "live")).toBe("cancelled")
    expect(classifyNarrationFailure(new CharacterGenerationError("timeout", "r1"), "final")).toBe("timeout")

    for (const kind of [
      "endpoint-unavailable",
      "authentication-failed",
      "unsupported-model",
      "provider-error",
    ] as const) {
      expect(classifyNarrationFailure(new CharacterGenerationError(kind, "r1"), "live")).toBe("provider-unavailable")
      expect(classifyNarrationFailure(new CharacterGenerationError(kind, "r1"), "final")).toBe("provider-unavailable")
    }

    for (const kind of ["empty-input", "oversized-input", "oversized-output"] as const) {
      expect(classifyNarrationFailure(new CharacterGenerationError(kind, "r1"), "live")).toBe("not-ready")
      expect(classifyNarrationFailure(new CharacterGenerationError(kind, "r1"), "final")).toBe("invalid-output")
    }

    expect(classifyNarrationFailure(new CharacterGenerationError("limit-reached", "r1"), "live")).toBe("limit-reached")
  })

  test("falls back to provider-unavailable for unknown errors", () => {
    expect(classifyNarrationFailure(new Error("network drop"), "live")).toBe("provider-unavailable")
  })
})
