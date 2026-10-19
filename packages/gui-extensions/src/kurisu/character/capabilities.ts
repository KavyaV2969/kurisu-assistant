import { Schema } from "effect"

/**
 * Whether a capability was verified against the selected provider/route, is unknown, or is unavailable.
 */
export const CapabilityState = Schema.Literals(["verified", "unknown", "unavailable"])

export type CapabilityState = typeof CapabilityState.Type

/**
 * Capabilities of the selected character generation route. These are measured/verified facts, not assumptions
 * derived from the endpoint URL or model name.
 */
export const CharacterCapabilities = Schema.Struct({
  structuredOutput: CapabilityState,
  usageAccounting: CapabilityState,
  outputTokenLimit: CapabilityState,
  cancellation: CapabilityState,
})

export type CharacterCapabilities = typeof CharacterCapabilities.Type

export const defaultCapabilities: CharacterCapabilities = {
  structuredOutput: "unknown",
  usageAccounting: "unknown",
  outputTokenLimit: "unknown",
  cancellation: "unknown",
}