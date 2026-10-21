import { expect, test } from "bun:test"
import { recent } from "./model"

const entries = Array.from({ length: 120 }, (_, index) => index)

test("a long history shows only the newest page and counts the rest", () => {
  const result = recent(entries, 50)

  expect(result.shown).toEqual(entries.slice(70))
  expect(result.hidden).toBe(70)
})

test("asking for more pages reveals earlier entries until none are hidden", () => {
  expect(recent(entries, 100).hidden).toBe(20)
  expect(recent(entries, 150)).toEqual({ shown: entries, hidden: 0 })
})

test("a short history is returned as it is", () => {
  const short = [1, 2, 3]

  expect(recent(short, 50).shown).toBe(short)
})
