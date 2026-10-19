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
  "success",
  "attention",
  "waking",
  "idle",
  "bored",
  "sleeping",
] as const

/** One base state. */
export type CharacterState = (typeof states)[number]

/** System-aware overlays layered on the base state; any number can apply. */
export const overlays = ["strained", "tired", "low_battery"] as const

/** One overlay. */
export type Overlay = (typeof overlays)[number]

/** States that end on their own after their animation. */
export const shortStates = ["success", "error", "waking"] as const satisfies readonly CharacterState[]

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
}
