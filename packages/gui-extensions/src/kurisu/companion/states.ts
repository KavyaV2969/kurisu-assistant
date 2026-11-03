import type { Expression } from "../model"

/** Base states of the character (SPEC.md §2). Exactly one is current. */
export const states = [
  "hidden",
  "needs_permission",
  "needs_answer",
  "error",
  "listening",
  "speaking",
  "working",
  "long_task",
  "thinking",
  "finished",
  "attention",
  "waking",
  "idle",
  "bored",
  "sleeping",
] as const

/** One base state. */
export type CharacterState = (typeof states)[number]

/**
 * The portrait's expression for a state; a stand-in until the personality layer chooses them.
 *
 * @param state - The character's state, if known.
 * @returns The expression to show.
 */
export function expressionOf(state: CharacterState | undefined): Expression {
  if (state === "thinking" || state === "working" || state === "long_task") return "thinking"

  if (state === "error" || state === "needs_permission" || state === "needs_answer") return "worried"

  return "neutral"
}

/** What the status dot says: free to talk, in the middle of something, or left alone for a long time. */
export type Presence = "available" | "busy" | "away"

/**
 * The status dot for a state.
 *
 * @param state - The character's state, if known.
 * @returns The presence, or undefined when nothing is on screen to mark.
 */
export function presenceOf(state: CharacterState | undefined): Presence | undefined {
  if (state === undefined || state === "hidden") return undefined

  if (state === "bored" || state === "sleeping") return "away"

  if (state === "idle" || state === "finished" || state === "attention" || state === "waking") return "available"

  return "busy"
}

/**
 * Overlays layered on the base state; any number can apply. System-aware ones (strained, tired, low_battery), and
 * operational ones that must stay visible while they last (SPEC.md: unknown, reconnecting and suspended work never looks
 * idle): `disconnected` while a running task's server connection is lost, `unsure` while a task's state is unknown or
 * suspended.
 */
export const overlays = ["disconnected", "unsure", "strained", "tired", "low_battery"] as const

/** One overlay. */
export type Overlay = (typeof overlays)[number]

/** States that end on their own after their animation. */
export const shortStates = ["finished", "error", "waking"] as const satisfies readonly CharacterState[]

/** A short state. */
export type ShortState = (typeof shortStates)[number]

/** What renderers and windows receive: the state, overlays in a fixed order, and since when the state holds. */
export interface CharacterView {
  /** The current base state. */
  readonly state: CharacterState
  /** Active overlays, in the order of `overlays`. */
  readonly overlays: readonly Overlay[]
  /** When the current base state began, epoch milliseconds. */
  readonly since: number
  /**
   * The same projection without the ambient suppression (fullscreen, quiet hours, DND): what a deliberately summoned
   * surface shows, so the companion never reads "hidden" when the user called it.
   */
  readonly revealed: { readonly state: CharacterState; readonly overlays: readonly Overlay[] }
}
