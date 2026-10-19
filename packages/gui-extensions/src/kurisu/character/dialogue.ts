import { Schema } from "effect"

/** One validated dialogue segment. Stable ids are assigned by the runtime after validation. */
export const DialogueSegment = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  expression: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
})

export type DialogueSegment = typeof DialogueSegment.Type

/** The validated shape returned to the presentation layer. */
export const Dialogue = Schema.Struct({
  segments: Schema.Array(DialogueSegment).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
})

export type Dialogue = typeof Dialogue.Type

/** Assigns stable, runtime-owned segment ids after validation. */
export function withSegmentIds(dialogue: Dialogue, prefix: string): ReadonlyArray<DialogueSegment & { readonly id: string }> {
  return dialogue.segments.map((segment, index) => ({ ...segment, id: `${prefix}_${index + 1}` }))
}