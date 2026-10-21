import { Option, Schema } from "effect"
import { stat } from "node:fs/promises"
import path from "node:path"
import type { Persisted } from "../sdk/core"
import { AgentPreferences, type AgentChoices } from "./contract"

export const defaultAgentPreferences: AgentPreferences = { target: "continue", permissions: "ask", revision: 0 }

const Envelope = Schema.Struct({ version: Schema.Literal(1), preferences: AgentPreferences })

/** Preserves unreadable envelopes. Revision checks happen again immediately before the synchronous write. */
export function createAgentPreferences(store: Persisted<unknown, unknown>) {
  const load = () => {
    if (store.value === null) return defaultAgentPreferences
    const decoded = Schema.decodeUnknownOption(Envelope)(store.value)

    return Option.isSome(decoded) ? decoded.value.preferences : undefined
  }

  return {
    load,
    save(request: AgentPreferences) {
      const current = load()

      if (!current) return { result: "rejected" as const, reason: "store-unreadable" as const }

      if (request.revision !== current.revision)
        return { result: "rejected" as const, reason: "stale-revision" as const }
      const preferences = { ...request, revision: current.revision + 1 }

      try {
        store.set({ version: 1, preferences })
      } catch {
        return { result: "rejected" as const, reason: "storage-failure" as const }
      }

      return { result: "saved" as const, preferences }
    },
  }
}

/** Filesystem validation belongs to main, before a location or preference is used. */
export async function validWorkspace(workspace: string) {
  return (
    path.isAbsolute(workspace) &&
    (await stat(workspace).then(
      (info) => info.isDirectory(),
      () => false,
    ))
  )
}

/** Checks explicit selections against the same workspace's safe inventory. */
export function validateAgentSelection(request: AgentPreferences, choices: AgentChoices) {
  if (request.agent !== undefined && !choices.agents.some((agent) => agent.id === request.agent))
    return "invalid-agent" as const
  const model = request.model

  if (
    model &&
    !choices.models.some(
      (item) =>
        item.providerID === model.providerID &&
        item.id === model.id &&
        (model.variant === undefined || item.variants.includes(model.variant)),
    )
  )
    return "invalid-model" as const

  return undefined
}

