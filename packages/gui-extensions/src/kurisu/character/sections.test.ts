import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Observation } from "../contract"
import { completedSections } from "./sections"

const commentary = (text: string, phase: "partial" | "final" = "partial") => {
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

  return observation
}

describe("completed narration sections", () => {
  test("releases a finished paragraph before the block ends, retaining the unfinished tail", () => {
    const first = completedSections(commentary("Found the helper.\n\nI'm checking"), 0)

    expect(first.sections.map((section) => section.content.text)).toEqual(["Found the helper."])
    expect(first.sections[0]).toMatchObject({ phase: "final", range: { start: 0, end: 19 } })

    const next = completedSections(commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running"), first.offset)

    expect(next.sections.map((section) => section.content.text)).toEqual(["I'm checking the tests."])
    expect(next.sections[0]?.range.start).toBe(first.offset)

    const last = completedSections(commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running", "final"), next.offset)

    expect(last.sections.map((section) => section.content.text)).toEqual(["Still running"])
    expect(completedSections(commentary("Found the helper.\n\nI'm checking the tests.\n\nStill running", "final"), last.offset).sections).toEqual([])
  })

  test("does not translate a fragment or a single line break as a completed paragraph", () => {
    expect(completedSections(commentary("I haven't\nchecked yet"), 0).sections).toEqual([])
    expect(completedSections(commentary("I haven't\nchecked yet", "final"), 0).sections.map((section) => section.content.text))
      .toEqual(["I haven't\nchecked yet"])
  })

  test("separates CRLF paragraphs and ignores empty ones without altering Unicode or path literals", () => {
    const result = completedSections(commentary("\r\n\r\nRead C:\\配置\\app.ts.\r\n \r\nTwo tests failed.\r\n\r\n", "final"), 0)

    expect(result.sections.map((section) => section.content.text)).toEqual(["Read C:\\配置\\app.ts.", "Two tests failed."])
    expect(result.sections.every((section) => section.content.complete)).toBe(true)
  })
})
