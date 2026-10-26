import { expect, test } from "bun:test"
import { defaults, effective, requested, volume } from "./presentation"

test("Full Voice without a voice falls back to Visual Novel and says so", () => {
  expect(effective("voice", false)).toEqual({ presentation: "vn", fallback: true })
  expect(effective("voice", true)).toEqual({ presentation: "voice", fallback: false })
})

test.each(["silent", "vn"] as const)("%s needs no voice", (presentation) => {
  expect(effective(presentation, false)).toEqual({ presentation, fallback: false })
})

test("each mode keeps its own presentation; an unknown mode reads as conversation", () => {
  const prefs = { ...defaults, chat: "silent" as const, agent: "vn" as const }

  expect(requested(prefs, "chat")).toBe("silent")
  expect(requested(prefs, "agent")).toBe("vn")
  expect(requested(prefs, undefined)).toBe("silent")
})

test.each([
  [0.5, 0.5],
  [-1, 0],
  [3, 1],
  [Number.NaN, defaults.volume],
])("volume %p is stored as %p", (input, expected) => {
  expect(volume(input)).toBe(expected)
})
