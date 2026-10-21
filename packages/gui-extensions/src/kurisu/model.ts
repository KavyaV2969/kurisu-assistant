/**
 * What the character view renders, independent of where it comes from. The character runtime fills the dialogue
 * through the shared contract later; task facts come from C's execution snapshots (see `agent.ts`).
 */

/** The operating mode that receives the next submission. */
export type Mode = "chat" | "agent"

/** The expressions a character pack provides. `neutral` is the fallback. */
export const expressions = ["neutral", "thinking", "smug", "annoyed", "happy", "embarrassed", "worried"] as const

/** One expression identifier from `expressions`. */
export type Expression = (typeof expressions)[number]

/** One validated piece of character dialogue with the expression shown while it is current. */
export interface DialogueSegment {
  /** Stable id the character runtime assigns. */
  readonly id: string
  /** The readable text. */
  readonly text: string
  /** The expression for this segment. */
  readonly expression: Expression
}

/** One entry in the conversation history. */
export type DialogueEntry =
  | {
      /** A message the user sent. */
      readonly kind: "user"
      /** Stable entry id. */
      readonly id: string
      /** The text as submitted. */
      readonly text: string
    }
  | {
      /** A validated character response. */
      readonly kind: "character"
      /** Stable entry id. */
      readonly id: string
      /** The response's segments, in order. */
      readonly segments: readonly DialogueSegment[]
    }

/**
 * Whether the view's main-side coordinator answers.
 * - `loading`: first load; nothing has been received yet.
 * - `ready`: the coordinator answers.
 * - `reconnecting`: the coordinator restarts; current content stays.
 * - `unavailable`: the coordinator is disabled, failed, or absent (as on the web).
 * - `error`: the coordinator is running but its first read failed.
 */
export type Connection = "loading" | "ready" | "reconnecting" | "unavailable" | "error"

/** How many dialogue entries the view keeps on screen before offering earlier ones. */
export const page = 50

/** A page of entries: the ones to render and how many earlier ones are left out. */
export interface Page<T> {
  /** The entries to render, oldest first. */
  readonly shown: readonly T[]
  /** How many earlier entries are not rendered. */
  readonly hidden: number
}

/**
 * The newest `limit` entries and how many earlier ones are left out, so the log never holds an unbounded list.
 *
 * @param entries - The whole history, oldest first.
 * @param limit - How many to show.
 * @returns The entries to render and the number hidden before them.
 */
export function recent<T>(entries: readonly T[], limit: number): Page<T> {
  const hidden = Math.max(0, entries.length - Math.max(0, limit))

  return { shown: hidden === 0 ? entries : entries.slice(hidden), hidden }
}
