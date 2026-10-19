import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { Kurisu, ServerId } from "./contract"
import type { CharacterGenerationStatus } from "./contract"
import { createExecution } from "./execution/execution"
import { generateCharacterText } from "./character/provider"
import type definition from "./index"

/**
 * The single KURISU coordinator per desktop instance. It owns KURISU state only (task associations, submission
 * intent, character runtime, narration scheduling); OpenCode and Claude remain authoritative for their execution.
 */
const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode
  const characterConfig = ctx.stores.characterConfig
  // Set once the Ipc is provided below; execution emits only after setup, from stream and refresh work.
  let provider: IpcProvider<typeof Kurisu.spec> | undefined

  const execution = createExecution({
    store: ctx.stores.executionReferences,
    endpoints: ctx.serverEndpoints,
    mode: () => mode.value,
    signal: ctx.scope.signal,
    log: ctx.log,
    emit: {
      snapshot: (snapshot) => provider?.emit("executionChanged", snapshot),
      observation: (observation) => provider?.emit("observation", observation),
    },
  })

  // Active character generations keyed by request id, for cancellation and late-response discarding.
  const active = new Map<string, AbortController>()

  const emitStatus = (requestId: string, status: CharacterGenerationStatus, revision: number, reason?: string) => {
    provider?.emit("characterGenerationChanged", { requestId, status, revision, reason })
  }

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

    getCharacterConfig: () => characterConfig.value,

    setCharacterConfig: (request) => {
      const next = {
        providerID: request.providerID,
        modelID: request.modelID,
        revision: characterConfig.value.revision + 1,
      }
      characterConfig.set(next)
      return next
    },

    generateCharacter: async (request, caller) => {
      const config = characterConfig.value
      const requestId = crypto.randomUUID()

      if (config.providerID === "" || config.modelID === "") {
        emitStatus(requestId, "unavailable", config.revision, "character provider not configured")
        return { result: "failed", requestId, reason: "character provider not configured" }
      }

      const controller = new AbortController()
      active.set(requestId, controller)
      const combinedSignal = caller?.signal
        ? AbortSignal.any([ctx.scope.signal, caller.signal, controller.signal])
        : AbortSignal.any([ctx.scope.signal, controller.signal])

      emitStatus(requestId, "generating", config.revision)

      try {
        const generated = await generateCharacterText({
          endpoints: ctx.serverEndpoints,
          server: "sidecar" as ServerId,
          prompt: request.text,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal: combinedSignal,
          requestId,
        })

        if (controller.signal.aborted || combinedSignal.aborted) {
          active.delete(requestId)
          emitStatus(requestId, "cancelled", config.revision)
          return { result: "failed", requestId, reason: "cancelled" }
        }

        active.delete(requestId)
        const dialogue = {
          segments: [{ text: generated.text, expression: "neutral" }],
        }
        emitStatus(requestId, "ready", config.revision)
        return { result: "ready", requestId, revision: config.revision, dialogue }
      } catch (error) {
        active.delete(requestId)
        const reason = error instanceof Error ? error.message : "provider-error"
        const status: CharacterGenerationStatus =
          reason === "cancelled" || reason === "timeout" ? (reason === "cancelled" ? "cancelled" : "failed") : "failed"
        emitStatus(requestId, status, config.revision, reason)
        return { result: "failed", requestId, reason }
      }
    },

    cancelCharacterGeneration: (request) => {
      const controller = active.get(request.requestId)
      if (controller) {
        controller.abort()
        active.delete(request.requestId)
        emitStatus(request.requestId, "cancelled", characterConfig.value.revision)
      }
    },
  })

  // Read-only validation of saved associations, then observation of the verified ones.
  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

export default setup
