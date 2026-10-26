import type { CharacterFailure } from "./contract"

/**
 * What the character view renders, independent of where it comes from. The character runtime fills the dialogue
 * through the shared contract; task facts come from C's execution snapshots (see `agent.ts`).
 */

/** The operating mode that receives the next submission. */
export type Mode = "chat" | "agent"

/** One pack-defined expression identifier. The pack declares which ids exist; a new id needs no code change. */
export type Expression = string

/** One validated piece of character dialogue with the expression shown while it is current. */
export interface DialogueSegment {
  /** Stable id the character runtime assigns. */
  readonly id: string
  /** The readable text. */
  readonly text: string
  /** The expression for this segment. */
  readonly expression: Expression
}

/** Why a stored reply is not part of the current conversation's character identity. */
export type DialogueFailure = "failed" | "cancelled" | "interrupted"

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
      /** A validated character response, or legacy text kept as history. */
      readonly kind: "character"
      /** Stable entry id. */
      readonly id: string
      /** The response's segments, in order. */
      readonly segments: readonly DialogueSegment[]
      /** A B1 record: plain historical text, never replayed as validated dialogue or given a fresh reveal. */
      readonly legacy?: boolean
      /** The reply names the pack currently selected, so only it may move the current portrait. */
      readonly current?: boolean
      /** The display name recorded with the reply's own configuration, else undefined for an unknown pack. */
      readonly name?: string
    }
  | {
      /** A failed, cancelled or interrupted request, shown as a muted notice. */
      readonly kind: "notice"
      /** Stable entry id. */
      readonly id: string
      /** The durable outcome. */
      readonly failure: DialogueFailure
      /** Why it failed, when main recorded a reason. */
      readonly reason?: CharacterFailure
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

/** How many dialogue entries one fetched page holds by default. */
export const page = 16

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
