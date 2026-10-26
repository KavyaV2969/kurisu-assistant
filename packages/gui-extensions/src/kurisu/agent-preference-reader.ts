import { createSignal } from "solid-js"
import { createKeyed, createLatest, type SetupContext } from "../sdk"
import type definition from "./index"

/** Reads main's preferences in every window, refreshing on identity-only notifications. */
export function readAgentPreferences(ctx: SetupContext<typeof definition>) {
  const [revision, setRevision] = createSignal(0)

  createKeyed(ctx.uses.kurisu, (client) => client.on("agentPreferencesChanged", (event) => setRevision(event.revision)))

  const source = () => {
    const live = ctx.uses.kurisu()

    return live.status === "active" ? { client: live.value, revision: revision() } : undefined
  }

  return createLatest(source, (value, signal) => value.client.getAgentPreferences({ signal }))
}
