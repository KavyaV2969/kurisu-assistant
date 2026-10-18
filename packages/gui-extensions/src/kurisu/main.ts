import type { MainSetup } from "../sdk/main"
import { Kurisu } from "./contract"
import type definition from "./index"

/**
 * The single KURISU coordinator per desktop instance. It owns KURISU state only (task associations, submission
 * intent, character runtime, narration scheduling); OpenCode and Claude remain authoritative for their execution.
 */
const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode

  ctx.provide(Kurisu, {
    mode: () => mode.value,
    setMode: (next) => mode.set(next),
  })
}

export default setup
