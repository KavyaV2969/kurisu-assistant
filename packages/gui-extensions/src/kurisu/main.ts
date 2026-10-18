import type { MainSetup } from "../sdk/main"
import { Kurisu } from "./contract"
import { createExecution } from "./execution/execution"
import type definition from "./index"

/**
 * The single KURISU coordinator per desktop instance. It owns KURISU state only (task associations, submission
 * intent, character runtime, narration scheduling); OpenCode and Claude remain authoritative for their execution.
 */
const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
  })

  ctx.provide(Kurisu, {
    mode: () => mode.value,
    setMode: (next) => mode.set(next),
    // A closed window stops only its own wait; inspection is read-only.
    inspectServer: (request, caller) => execution.inspect(request.server, caller.signal),
  })

  // Read-only validation of saved associations. An unavailable endpoint leaves them for the next explicit check.
  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

export default setup
