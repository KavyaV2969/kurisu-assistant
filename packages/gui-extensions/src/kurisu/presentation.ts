import { Schema } from "effect"
import type { Mode } from "./model"

/**
 * How dialogue is presented.
 * - `silent`: text and expressions at once, no audio.
 * - `vn`: Visual Novel; instant or typewriter text with procedural blips.
 * - `voice`: Full Voice; synthesised speech. Needs a configured voice, else falls back to `vn` visibly.
 */
export const Presentation = Schema.Literals(["silent", "vn", "voice"])

/** One presentation mode. */
export type Presentation = typeof Presentation.Type

/** How Visual Novel text appears: all at once with a short cue, or revealed with blips. */
export const Reveal = Schema.Literals(["instant", "typewriter"])

/** One reveal style. */
export type Reveal = typeof Reveal.Type

/** Presentation preferences, kept per window profile. Runs and generated dialogue never depend on them. */
export const Prefs = Schema.Struct({
  chat: Presentation,
  agent: Presentation,
  reveal: Reveal,
  muted: Schema.Boolean,
  volume: Schema.Number,
})

/** Stored presentation preferences. */
export type Prefs = typeof Prefs.Type

/** Full Voice for conversation once a voice exists, Visual Novel for agent work, typewriter reveal at 60% volume. */
export const defaults: Prefs = { chat: "voice", agent: "vn", reveal: "typewriter", muted: false, volume: 0.6 }

/** What actually renders for a requested presentation, and whether that is a fallback the view must say out loud. */
export interface Effective {
  /** The presentation that renders. */
  readonly presentation: Presentation
  /** The requested presentation could not be honoured; `presentation` is its fallback. */
  readonly fallback: boolean
}

/**
 * Resolves the presentation to render. Full Voice falls back to Visual Novel while no voice is configured.
 *
 * @param requested - The user's choice for the current mode.
 * @param voice - A working voice is configured.
 * @returns The presentation to render and whether it is a fallback.
 */
export function effective(requested: Presentation, voice: boolean): Effective {
  if (requested === "voice" && !voice) return { presentation: "vn", fallback: true }

  return { presentation: requested, fallback: false }
}

/**
 * The user's presentation for a mode.
 *
 * @param prefs - Stored preferences.
 * @param mode - The operating mode, or undefined before it is known (treated as conversation).
 * @returns The requested presentation.
 */
export function requested(prefs: Prefs, mode: Mode | undefined): Presentation {
  return mode === "agent" ? prefs.agent : prefs.chat
}

/**
 * Clamps a volume to 0–1; anything else stored, such as `NaN`, becomes the default.
 *
 * @param value - The stored or entered volume.
 * @returns A volume between 0 and 1.
 */
export function volume(value: number): number {
  if (!Number.isFinite(value)) return defaults.volume

  return Math.min(1, Math.max(0, value))
}
