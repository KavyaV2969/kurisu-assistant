import { createSignal, onCleanup, type Accessor } from "solid-js"
import { createKeyed, type IpcClient, type Live } from "../sdk"
import { supersedes } from "./agent"
import type { ExecutionSnapshot, Kurisu } from "./contract"

type Client = IpcClient<typeof Kurisu.spec>

/**
 * The run this window shows: the newest saved run when the coordinator becomes active, then every `executionChanged`
 * snapshot that supersedes it. The snapshot stays while the coordinator is away, so a reconnect shows the last known
 * state rather than nothing; the next activation reloads it. Call it in setup.
 *
 * @param kurisu - The coordinator's Ipc.
 * @returns The snapshot shown, undefined before any run exists.
 */
export function trackRun(kurisu: Accessor<Live<Client>>): Accessor<ExecutionSnapshot | undefined> {
  const [current, setCurrent] = createSignal<ExecutionSnapshot>()

  const accept = (next: ExecutionSnapshot) => {
    if (supersedes(current(), next)) setCurrent(next)
  }

  // Synchronises with main for each coordinator generation; the listener and the load end with it.
  createKeyed(kurisu, (client) => {
    const controller = new AbortController()

    onCleanup(() => controller.abort())
    client.on("executionChanged", accept)
    void (async () => {
      const runs = await client.listRuns({}, { signal: controller.signal })

      if (controller.signal.aborted || runs.result !== "available") return

      const newest = runs.runs.reduce<(typeof runs.runs)[number] | undefined>(
        (best, run) => (best && best.created >= run.created ? best : run),
        undefined,
      )

      if (!newest) return
      const reply = await client.getExecution({ run: newest.run }, { signal: controller.signal })

      if (!controller.signal.aborted && reply.result === "available") accept(reply.snapshot)
    })().catch(() => undefined)
  })

  return current
}
