import { expect, test } from "bun:test"
import { openness, visemes } from "./renderer"

test("visemes map to mouth openness, rest is closed and open vowels are widest", () => {
  expect(openness("rest")).toBe(0)
  expect(openness("a")).toBeGreaterThan(openness("e"))
  expect(visemes.every((item) => openness(item) >= 0 && openness(item) <= 1)).toBe(true)
})

test("amplitude is clamped to 0–1 and non-numbers read as closed", () => {
  expect(openness(0.4)).toBe(0.4)
  expect(openness(3)).toBe(1)
  expect(openness(-1)).toBe(0)
  expect(openness(Number.NaN)).toBe(0)
})
