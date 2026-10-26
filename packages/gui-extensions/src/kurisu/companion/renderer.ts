import type { CharacterState, Overlay } from "./states"

/**
 * A mouth shape from synthesised speech timing. `rest` is closed. The set is deliberately small; TTS engines map their
 * visemes onto it.
 */
export const visemes = ["rest", "a", "e", "i", "o", "u", "m", "f"] as const

/** One mouth shape. */
export type Viseme = (typeof visemes)[number]

/** What drives the mouth: a viseme, or audio amplitude from 0 (silent) to 1 when no viseme timing exists. */
export type Mouth = Viseme | number

/** The region that receives the pointer, in CSS pixels relative to the renderer's root element. Outside it, clicks pass through. */
export interface HitArea {
  /** Left edge. */
  readonly x: number
  /** Top edge. */
  readonly y: number
  /** Width. */
  readonly width: number
  /** Height. */
  readonly height: number
}

/**
 * How every character art style is drawn (SPEC.md §6). Renderers only draw: the state comes from the
 * `CharacterStateMachine`, never from the renderer itself.
 */
export interface CharacterRenderer {
  /**
   * Shows a state with its overlays.
   *
   * @param state - The base state.
   * @param overlays - Active overlays.
   */
  setState(state: CharacterState, overlays: readonly Overlay[]): void
  /**
   * Moves the mouth for speech.
   *
   * @param mouth - A viseme, or amplitude 0–1.
   */
  setMouth(mouth: Mouth): void
  /**
   * Turns animation off (static expressions) or back on.
   *
   * @param reduced - Reduce motion.
   */
  setReducedMotion(reduced: boolean): void
  /**
   * Shows that the user is holding the character to move it (Alt-drag), over whatever state it is in.
   *
   * @param grabbed - Being moved.
   */
  setGrabbed(grabbed: boolean): void
  /** The pointer-sensitive region; empty while hidden. */
  getHitArea(): HitArea
  /** Releases the renderer; later calls do nothing. */
  dispose(): void
}

/**
 * How far open the mouth is for a viseme or amplitude, 0–1.
 *
 * @param mouth - A viseme, or amplitude.
 * @returns Openness, 0–1.
 */
export function openness(mouth: Mouth): number {
  const open: Readonly<Record<Viseme, number>> = { rest: 0, m: 0.05, f: 0.25, i: 0.35, e: 0.5, u: 0.45, o: 0.7, a: 0.9 }

  if (isViseme(mouth)) return open[mouth]

  return Number.isFinite(mouth) ? Math.min(1, Math.max(0, mouth)) : 0
}

const isViseme = (mouth: Mouth): mouth is Viseme => visemes.some((item) => item === mouth)
