import { Option, Schema } from "effect"

/** A pack may declare at most this many expressions. */
export const DIALOGUE_EXPRESSIONS = 64

/** One response carries at most eight spoken segments. */
export const DIALOGUE_SEGMENTS = 8

/** One segment's visible text, in UTF-16 code units. */
export const DIALOGUE_TEXT = 2_000

/** One expression id, in UTF-16 code units. */
export const DIALOGUE_EXPRESSION = 64

/** Bound on the model's raw UTF-8 response before any parsing happens. */
export const DIALOGUE_RESPONSE_BYTES = 65_536

/** A runtime-owned segment id is `${requestId}_${index + 1}`, so it is bounded by the request id plus a suffix. */
const RuntimeSegmentId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(96))

/** A validated segment as the presentation layer consumes it. */
export const CharacterSegment = Schema.Struct({
  id: RuntimeSegmentId,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(DIALOGUE_TEXT)),
  expression: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(DIALOGUE_EXPRESSION)),
})

export type CharacterSegment = typeof CharacterSegment.Type

/** Validated dialogue. Segment ids are assigned once and are stable across a reload. */
export const Dialogue = Schema.Struct({
  segments: Schema.Array(CharacterSegment).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DIALOGUE_SEGMENTS),
  ),
})

export type Dialogue = typeof Dialogue.Type

/**
 * The model-owned body. `text` may be empty here only so that the decoder can report which segment is empty; it is
 * checked again below. Extra fields are rejected by the decoder, not silently stripped.
 */
const ModelSegment = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(DIALOGUE_TEXT)),
  expression: Schema.String.check(Schema.isMaxLength(DIALOGUE_EXPRESSION)),
})

const ModelDialogue = Schema.Struct({
  segments: Schema.Array(ModelSegment).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DIALOGUE_SEGMENTS),
  ),
})

/** A bounded, model-independent explanation used by the one repair attempt. It never contains model output. */
export type DialogueInvalidReason = "oversized" | "malformed"

export type DialogueDecode =
  | { readonly result: "ok"; readonly dialogue: Dialogue }
  | { readonly result: "invalid"; readonly reason: DialogueInvalidReason; readonly summary: string }

/**
 * Parses and validates one model response. The accepted body is exactly `{"segments":[{"text","expression"}]}`; a
 * single surrounding Markdown fence is tolerated because models commonly add one. Unknown expressions become the
 * pack's fallback expression, but an unknown fallback or an empty expression is a pack/runtime fault, not model output.
 */
export function decodeDialogue(input: {
  readonly text: string
  readonly expressions: ReadonlyArray<string>
  readonly fallbackExpression: string
  readonly requestId: string
}): DialogueDecode {
  const bytes = new TextEncoder().encode(input.text).byteLength

  if (bytes > DIALOGUE_RESPONSE_BYTES)
    return { result: "invalid", reason: "oversized", summary: "the response exceeded the dialogue size limit" }

  const body = unfence(input.text)
  const fallback = input.expressions.includes(input.fallbackExpression) ? input.fallbackExpression : undefined

  if (!fallback)
    return {
      result: "invalid",
      reason: "malformed",
      summary: "the pack fallback expression is unavailable",
    }

  let json: unknown

  try {
    json = JSON.parse(body)
  } catch {
    return {
      result: "invalid",
      reason: "malformed",
      summary: "the response was not one JSON object: " + bodyExample(fallback),
    }
  }

  const decoded = Schema.decodeUnknownOption(ModelDialogue, { onExcessProperty: "error" })(json)

  if (Option.isNone(decoded))
    return { result: "invalid", reason: "malformed", summary: "the response did not match: " + bodyExample(fallback) }

  const segments: CharacterSegment[] = []

  for (const [index, segment] of decoded.value.segments.entries()) {
    const text = segment.text.trim()
    const expression = segment.expression.trim()

    if (text.length === 0)
      return {
        result: "invalid",
        reason: "malformed",
        summary: `segment ${index + 1} had no visible text`,
      }

    if (expression.length === 0)
      return {
        result: "invalid",
        reason: "malformed",
        summary: `segment ${index + 1} had no expression id`,
      }

    segments.push({
      id: `${input.requestId}_${index + 1}`,
      text,
      expression: input.expressions.includes(expression) ? expression : fallback,
    })
  }

  return { result: "ok", dialogue: { segments } }
}

const bodyExample = (expression: string) =>
  `{"segments":[{"text":"...","expression":"${expression}"}]} with 1 to 8 segments`

/** Removes one surrounding Markdown code fence. Anything else is left for JSON.parse to reject. */
function unfence(text: string) {
  const trimmed = text.trim()

  if (!trimmed.startsWith("```") || !trimmed.endsWith("```")) return trimmed

  const line = trimmed.indexOf("\n")

  if (line < 0 || trimmed.length < line + 4) return trimmed

  return trimmed.slice(line + 1, -3).trim()
}
