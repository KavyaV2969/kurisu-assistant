import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import { createCharacterUsage, USAGE_WINDOW_MS } from "./usage"

afterEach(() => {
  setSystemTime()
})

describe("character usage", () => {
  test("the limit counts admitted requests over a rolling hour and frees them as they age out", () => {
    setSystemTime(new Date("2026-10-21T10:00:00Z"))
    const usage = createCharacterUsage({ limit: () => 2 })
    const chat = usage.meter("chat")

    expect(chat.admit()).toBe(true)
    setSystemTime(new Date("2026-10-21T10:30:00Z"))
    expect(usage.meter("live").admit()).toBe(true)
    expect(chat.admit()).toBe(false)

    setSystemTime(new Date(Date.parse("2026-10-21T10:00:00Z") + USAGE_WINDOW_MS))
    expect(chat.admit()).toBe(true)

    expect(usage.snapshot()).toMatchObject({ limit: 2, windowRequests: 2, refused: 1, usage: "unknown" })
  })

  test("a zero limit never refuses; outcomes and latency are recorded per lane", () => {
    const usage = createCharacterUsage({ limit: () => 0 })
    const final = usage.meter("final")

    Array.from({ length: 5 }).forEach(() => expect(final.admit()).toBe(true))
    final.settle("ready", 100)
    final.settle("ready", 300)
    final.settle("timeout", 9_000)
    usage.invalidOutput("final")
    usage.skipped("disabled")

    const lane = usage.snapshot().lanes.find((entry) => entry.lane === "final")

    expect(lane).toEqual({
      lane: "final",
      requests: 5,
      ready: 2,
      failed: 0,
      cancelled: 0,
      timeout: 1,
      invalidOutput: 1,
      meanLatencyMs: 200,
    })
    expect(usage.snapshot().skipped).toEqual([{ reason: "disabled", count: 1 }])
  })
})
