import { expect, test } from "bun:test"
import { expressionOf, presenceOf, states, type CharacterState, type Presence } from "./states"

test("busy states think, waiting and error states worry", () => {
  expect(expressionOf("thinking")).toBe("thinking")
  expect(expressionOf("working")).toBe("thinking")
  expect(expressionOf("long_task")).toBe("thinking")
  expect(expressionOf("needs_permission")).toBe("worried")
  expect(expressionOf("needs_answer")).toBe("worried")
  expect(expressionOf("error")).toBe("worried")
})

test("everything else, and an unknown state, reads as neutral", () => {
  expect(expressionOf("idle")).toBe("neutral")
  expect(expressionOf("finished")).toBe("neutral")
  expect(expressionOf(undefined)).toBe("neutral")
})

test("every state has its status dot, and nothing on screen has none", () => {
  const expected: Readonly<Record<CharacterState, Presence | undefined>> = {
    hidden: undefined,
    needs_permission: "busy",
    needs_answer: "busy",
    error: "busy",
    listening: "busy",
    speaking: "busy",
    working: "busy",
    long_task: "busy",
    thinking: "busy",
    finished: "available",
    attention: "available",
    waking: "available",
    idle: "available",
    bored: "away",
    sleeping: "away",
  }

  for (const state of states) expect(presenceOf(state)).toBe(expected[state])
  expect(presenceOf(undefined)).toBeUndefined()
})
