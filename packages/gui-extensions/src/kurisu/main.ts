import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { KurisuCompanion } from "./companion/contract"
import { loadNative } from "./companion/native"
import { createCompanion } from "./companion/owner"
import { Kurisu } from "./contract"
import { createExecution } from "./execution/execution"
import type definition from "./index"

/**
 * The single KURISU coordinator per desktop instance. It owns KURISU state only (task associations, submission
 * intent, character runtime, narration scheduling); OpenCode and Claude remain authoritative for their execution.
 */
const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode
  // Set once the Ipc is provided below; execution emits only after setup, from stream and refresh work.
  let provider: IpcProvider<typeof Kurisu.spec> | undefined
  let companionProvider: IpcProvider<typeof KurisuCompanion.spec> | undefined

  // The companion's single state machine and taskbar window (docs/companion). It reads C's live observations below.
  const companion = createCompanion({
    surfaces: ctx.surfaces,
    windows: ctx.windows,
    prefs: ctx.stores.companion,
    native: () =>
      loadNative(process.platform, (error) => ctx.log.write("warn", "kurisu companion native unavailable", { error })),
    signal: ctx.scope.signal,
    t: (key) => ctx.t(key),
    changed: () => companionProvider?.changed(),
    open: (request, window) => companionProvider?.emit("open", request, window),
    forward: (request, window) => companionProvider?.emit("forward", request, window),
    session: (target, window) => companionProvider?.emit("session", target, window),
  })

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
    emit: {
      snapshot: (snapshot) => {
        companion.track(snapshot)
        provider?.emit("executionChanged", snapshot)
      },
      observation: (observation) => {
        companion.observe(observation)
        provider?.emit("observation", observation)
      },
    },
  })

  provider = ctx.provide(Kurisu, {
    // Returns once the submission is durable; its preparation and dispatch continue here whatever the window does.
    submit: (request) => execution.submit(request),
    interrupt: (request) => execution.interrupt(request),
    getReport: (request) => execution.getReport(request),
    mode: () => mode.value,
    setMode: (next) => mode.set(next),
    // A closed window stops only its own wait; every operation below is read-only toward OpenCode.
    inspectServer: (request, caller) => execution.inspect(request.server, caller.signal),
    listRuns: (request) => execution.listRuns(request.cursor),
    getExecution: (request) => execution.getExecution(request.run),
    reconcile: (request) => execution.reconcile(request.run),
    getActivity: (request) => execution.getActivity(request.run, request.session, request.cursor),
  })

  companionProvider = ctx.provide(KurisuCompanion, {
    state: () => companion.view(),
    pointer: (inside, caller) => companion.pointer(caller.window, inside),
    menu: (_input, caller) => companion.menu(caller.window),
    input: (event) => companion.input(event),
    setEnabled: (enabled) => companion.setEnabled(enabled),
    setDnd: (dnd) => companion.setDnd(dnd),
    summon: () => companion.launcher.summon(),
    dismiss: () => companion.launcher.dismiss(),
    expand: () => companion.launcher.expand(),
    collapse: () => companion.launcher.collapse(),
    submit: (submission) => companion.launcher.submit(submission),
    answer: ({ id, ...reply }) => companion.launcher.answer(id, reply),
    configuration: (configuration, caller) => companion.launcher.report(caller.window, configuration),
    openSession: (target) => companion.launcher.openSession(target),
  })

  // Read-only validation of saved associations, then observation of the verified ones.
  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

export default setup
