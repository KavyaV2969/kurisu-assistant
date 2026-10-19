import { describe, expect, test } from "bun:test"
import { generateCharacterText } from "./provider"

describe("character provider", () => {
  test("rejects empty prompt as oversized-input", async () => {
    let thrown: unknown
    try {
      await generateCharacterText({
        endpoints: { get: () => undefined } as never,
        server: "sidecar" as never,
        prompt: "",
      })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("oversized-input")
  })

  test("reports endpoint-unavailable without credentials", async () => {
    let thrown: unknown
    try {
      await generateCharacterText({
        endpoints: { get: () => undefined } as never,
        server: "sidecar" as never,
        prompt: "hello",
      })
    } catch (error) {
      thrown = error
    }
    expect((thrown as { kind?: string })?.kind).toBe("endpoint-unavailable")
  })
})