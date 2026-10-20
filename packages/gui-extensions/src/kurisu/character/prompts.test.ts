import { describe, expect, test } from "bun:test"
import { CharacterPackError } from "./pack"
import { assembleCharacterPrompt } from "./prompts"
import type { PromptName } from "./pack"

const prompts: Record<PromptName, string> = {
  core: "CORE",
  chat: "CHAT",
  live: "LIVE",
  final: "FINAL",
}

const kindOf = (run: () => void) => {
  try {
    run()

    return "ok"
  } catch (error) {
    return error instanceof CharacterPackError ? error.kind : "unknown"
  }
}

describe("character prompt assembly", () => {
  test("places the core prompt, the chat prompt, history and the new turn in order", () => {
    expect(
      assembleCharacterPrompt({
        prompts,
        mode: "chat",
        history: [
          { role: "user", text: "hi" },
          { role: "character", text: "hello" },
        ],
        text: "now",
      }),
    ).toBe("CORE\n\nCHAT\n\nConversation:\nuser: hi\ncharacter: hello\n\nUser: now\nCharacter:")
  })

  test("uses the mode prompt instead of the chat prompt", () => {
    const prompt = assembleCharacterPrompt({ prompts, mode: "live", history: [], text: "event" })

    expect(prompt).toContain("LIVE")
    expect(prompt).not.toContain("CHAT")
    expect(prompt).toContain("User: event")
  })

  test("rejects a missing core or mode prompt", () => {
    expect(kindOf(() => assembleCharacterPrompt({ prompts: { ...prompts, core: "  " }, mode: "chat", history: [], text: "x" }))).toBe(
      "invalid",
    )
    expect(kindOf(() => assembleCharacterPrompt({ prompts: { ...prompts, final: "" }, mode: "final", history: [], text: "x" }))).toBe(
      "invalid",
    )
  })

  test("drops the oldest turns first when the budget is tight", () => {
    const history = [
      { role: "user", text: "oldest" },
      { role: "user", text: "middle" },
      { role: "user", text: "newest" },
    ]

    const prefix = "CORE\n\nCHAT\n\nConversation:"
    const suffix = "\n\nUser: now\nCharacter:"

    const prompt = assembleCharacterPrompt({
      prompts,
      mode: "chat",
      history,
      text: "now",
      maxChars: prefix.length + suffix.length + "user: newest".length + 1,
    })

    expect(prompt).toContain("newest")
    expect(prompt).not.toContain("middle")
    expect(prompt).not.toContain("oldest")
    expect(prompt.length).toBeLessThanOrEqual(prefix.length + suffix.length + "user: newest".length + 1)
  })

  test("keeps the surviving history in chronological order", () => {
    const prompt = assembleCharacterPrompt({
      prompts,
      mode: "chat",
      history: [
        { role: "user", text: "first" },
        { role: "character", text: "second" },
        { role: "user", text: "third" },
      ],
      text: "now",
    })

    expect(prompt.indexOf("first")).toBeLessThan(prompt.indexOf("second"))
    expect(prompt.indexOf("second")).toBeLessThan(prompt.indexOf("third"))
  })

  test("rejects a request that cannot fit even without history", () => {
    expect(kindOf(() => assembleCharacterPrompt({ prompts, mode: "chat", history: [], text: "x", maxChars: 10 }))).toBe(
      "too-large",
    )
  })
})
