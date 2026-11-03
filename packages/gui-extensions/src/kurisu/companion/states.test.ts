import { expect, test } from "bun:test"
import { expressionOf } from "./states"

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
