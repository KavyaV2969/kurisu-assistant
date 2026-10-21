import type { CharacterPackSummary } from "./contract"

/**
 * A character pack's presentation identity, as the selected pack summary describes it. Packs are data only: the view
 * asks main for one declared expression's image and never reads a manifest or a URL itself.
 */
export interface Pack {
  /** The pack's identity; a new identity remounts the portrait, so no state of the old character carries over. */
  readonly id: string
  /** The pack's version, part of the identity for asset and cache invalidation. */
  readonly version: string
  /** The character's display name, when the pack gives one. */
  readonly name: string | undefined
  /** The declared expression shown when a requested one has no image. */
  readonly fallback: string
  /** Expression ids the pack declares. */
  readonly expressions: readonly string[]
  /** Emoji stand-ins by expression id, shown when an expression has no usable art. */
  readonly emoji?: Readonly<Record<string, string>>
}

/** A neutral fallback for stories and the companion before the selected pack is known. */
export const defaultPack: Pack = {
  id: "kurisu",
  version: "0.1.0",
  name: "Kurisu",
  fallback: "neutral",
  expressions: ["neutral"],
  emoji: { neutral: "😐" },
}

/**
 * The presentation identity of a selected pack summary.
 *
 * @param summary - The selected pack's listing entry, or undefined while the listing loads.
 * @returns The pack identity, or the neutral fallback.
 */
export function packOf(summary: CharacterPackSummary | undefined): Pack {
  if (!summary) return defaultPack

  return {
    id: summary.id,
    version: summary.version,
    name: summary.name,
    fallback: summary.fallbackExpression,
    expressions: summary.expressions,
    emoji: summary.emoji,
  }
}
