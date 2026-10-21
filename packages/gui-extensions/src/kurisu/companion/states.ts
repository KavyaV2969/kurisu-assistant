/** Base states of the character (SPEC.md §2). Exactly one is current. */
export const states = [
  "hidden",
  "needs_permission",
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
