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
  toolsExposed: CapabilityState,
})

export type CharacterCapabilities = typeof CharacterCapabilities.Type

/**
 * Facts about the only route KURISU may call, `POST /api/experimental/generate`, from its public schema
 * (`packages/protocol/src/groups/generate.ts`): the request is `{ prompt, model }` and the response is
 * `{ data: { text } }`. No structured-output, usage or token-limit field exists, so those capabilities are unavailable
 * rather than unknown. Request cancellation is verified at the client boundary by `character/provider.test.ts`; whether
 * the route was ever given tools needs the upstream provider evidence recorded for the B1 exit gate, so it stays
 * unknown instead of claiming a fact the request shape cannot prove.
 */
const routeCapabilities: CharacterCapabilities = {
  structuredOutput: "unavailable",
  usageAccounting: "unavailable",
  outputTokenLimit: "unavailable",
  cancellation: "verified",
  toolsExposed: "unknown",
}

export const defaultCapabilities: CharacterCapabilities = {
  structuredOutput: "unknown",
  usageAccounting: "unknown",
  outputTokenLimit: "unknown",
  cancellation: "unknown",
  toolsExposed: "unknown",
}

/** Capabilities for a configuration, derived from the route contract rather than stored guesses. */
export function capabilitiesFor(config: { readonly providerID: string; readonly modelID: string }): CharacterCapabilities {
  return config.providerID === "" || config.modelID === "" ? defaultCapabilities : routeCapabilities
}