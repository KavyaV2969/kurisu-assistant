import { describe, expect, test } from "bun:test"
import { DIALOGUE_RESPONSE_BYTES, decodeDialogue } from "./dialogue"

const decode = (text: string, expressions = ["neutral", "smile"], fallbackExpression = "neutral") =>
  decodeDialogue({ text, expressions, fallbackExpression, requestId: "ccr_test" })

describe("dialogue boundary", () => {
  test("accepts one strict JSON object and assigns stable runtime ids", () => {
    const decoded = decode('{"segments":[{"text":"  hello  ","expression":"smile"}]}')

    expect(decoded).toEqual({
      result: "ok",
      dialogue: {
        segments: [{ id: "ccr_test_1", text: "hello", expression: "smile" }],
      },
    })
  })

  test("accepts a single surrounding Markdown fence", () => {
    expect(decode('```json\n{"segments":[{"text":"hi","expression":"neutral"}]}\n```')).toMatchObject({
      result: "ok",
      dialogue: { segments: [{ text: "hi" }] },
    })
  })

  test("maps an unknown expression to the declared fallback", () => {
    expect(decode('{"segments":[{"text":"hi","expression":"angry"}]}')).toMatchObject({
      result: "ok",
      dialogue: { segments: [{ expression: "neutral" }] },
    })
  })

  test("keeps Unicode text intact and ids increasing", () => {
    const decoded = decode('{"segments":[{"text":"こんにちは","expression":"neutral"},{"text":"bye","expression":"smile"}]}')

    expect(decoded).toMatchObject({
      result: "ok",
      dialogue: {
        segments: [
          { id: "ccr_test_1", text: "こんにちは" },
          { id: "ccr_test_2", text: "bye" },
        ],
      },
    })
  })

  const invalid: ReadonlyArray<[string, string, string, string]> = [
    ["not JSON", "hello", "malformed", "not one JSON object"],
    ["trailing bytes", '{"segments":[{"text":"hi","expression":"neutral"}]} trailing', "malformed", "not one JSON object"],
    ["extra top-level field", '{"segments":[{"text":"hi","expression":"neutral"}],"reason":"x"}', "malformed", "did not match"],
    ["extra segment field", '{"segments":[{"text":"hi","expression":"neutral","id":"x"}]}', "malformed", "did not match"],
    ["empty segment list", '{"segments":[]}', "malformed", "did not match"],
    ["nine segments", JSON.stringify({ segments: Array.from({ length: 9 }, () => ({ text: "hi", expression: "neutral" })) }), "malformed", "did not match"],
    ["whitespace text", '{"segments":[{"text":"   ","expression":"neutral"}]}', "malformed", "no visible text"],
    ["empty expression", '{"segments":[{"text":"hi","expression":"   "}]}', "malformed", "no expression id"],
    ["missing text", '{"segments":[{"expression":"neutral"}]}', "malformed", "did not match"],
    ["text over the segment limit", JSON.stringify({ segments: [{ text: "x".repeat(2001), expression: "neutral" }] }), "malformed", "did not match"],
    ["raw response over the byte limit", "x".repeat(DIALOGUE_RESPONSE_BYTES + 1), "oversized", "size limit"],
  ]

  test.each(invalid)("%s is rejected without echoing the response", (_name, text, reason, summary) => {
    const decoded = decode(text)

    expect(decoded).toMatchObject({ result: "invalid", reason })

    if (decoded.result === "invalid") {
      expect(decoded.summary).toContain(summary)

      if (text.length < 200) expect(decoded.summary).not.toContain(text)
    }
  })

  test("an unavailable pack fallback is rejected rather than producing an invalid expression id", () => {
    expect(decode('{"segments":[{"text":"hi","expression":"neutral"}]}', ["neutral"], "missing")).toMatchObject({
      result: "invalid",
      summary: "the pack fallback expression is unavailable",
    })
  })
})
