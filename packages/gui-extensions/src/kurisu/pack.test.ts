import { expect, test } from "bun:test"
import { Schema } from "effect"
import { CharacterPackSummary } from "./contract"
import { defaultPack, packOf } from "./pack"

const summary = Schema.decodeUnknownSync(CharacterPackSummary)({
  id: "custom",
  name: "Custom",
  version: "2.0.0",
  available: true,
  expressions: ["calm", "excited"],
  fallbackExpression: "calm",
  promptReadiness: { core: true, chat: true, live: true, final: false },
  assetAvailability: "available",
})

test("the selected summary supplies the canonical pack identity and declaration", () => {
  expect(packOf(summary)).toEqual({
    id: "custom",
    version: "2.0.0",
    name: "Custom",
    fallback: "calm",
    expressions: ["calm", "excited"],
  })
})

test("a pack-defined expression is preserved; the view has no fixed vocabulary", () => {
  expect(packOf(summary).expressions).toContain("excited")
})

test("before the listing loads, the neutral fallback names no invented expression", () => {
  expect(packOf(undefined)).toEqual(defaultPack)
  expect(defaultPack.fallback).toBe("neutral")
})
