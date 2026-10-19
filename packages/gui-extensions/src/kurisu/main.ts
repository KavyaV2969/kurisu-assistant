import path from "node:path"
import type { IpcProvider } from "../sdk"
import type { MainSetup } from "../sdk/main"
import { Kurisu, ServerId } from "./contract"
import type {
  CharacterConversation,
  CharacterGenerationStatus,
  CharacterMessage,
} from "./contract"
import { createExecution } from "./execution/execution"
import { discoverCharacterPacks, loadPack } from "./character/pack"
import { generateCharacterText } from "./character/provider"
import type definition from "./index"

const packRoots = () => {
  const roots = [path.join(process.cwd(), "characters")]
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, "characters"))
  if (process.env.KURISU_CHARACTERS_DIR) roots.push(process.env.KURISU_CHARACTERS_DIR)
  return roots
}

const findPack = (id: string, version?: string) =>
  discoverCharacterPacks(packRoots()).find(
    (pack) => pack.manifest.id === id && (!version || pack.manifest.version === version),
  )

const buildPrompt = (
  config: { providerID: string; modelID: string; pack: { id: string; version: string } },
  conversation: { messages: readonly { role: string; text: string }[] } | undefined,
  text: string,
) => {
  const found = findPack(config.pack.id, config.pack.version)
  if (!found) throw new Error("character pack not found")
  const pack = loadPack(found.root)
  const core = pack.readPrompt("core")
  const chat = pack.readPrompt("chat")
  const history = (conversation?.messages ?? []).slice(-8).map((message) => `${message.role}: ${message.text}`).join("\n")
  return `${core}\n\n${chat}\n\nConversation:\n${history}\n\nUser: ${text}\nCharacter:`
}

const setup: MainSetup<typeof definition> = (ctx) => {
  const mode = ctx.stores.mode
  const characterConfig = ctx.stores.characterConfig
  const conversations = ctx.stores.characterConversations
  const characterCapabilities = ctx.stores.characterCapabilities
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

  const activeGenerations = new Map<string, AbortController>()
  const conversationInFlight = new Set<string>()

  const emitStatus = (requestId: string, status: CharacterGenerationStatus, revision: number, reason?: string) => {
    provider?.emit("characterGenerationChanged", { requestId, status, revision, reason })
  }

  const getConversation = (id: string) => conversations.value.conversations.find((item) => item.id === id)

  const appendMessage = (conversationId: string, message: CharacterMessage) => {
    conversations.update((draft) => {
      const mutable = draft as { conversations: Array<{ id: string; messages: CharacterMessage[]; updatedAt: number }> }
      const target = mutable.conversations.find((item) => item.id === conversationId)
      if (!target) return
      target.messages.push(message)
      target.updatedAt = Date.now()
    })
  }

  const ensureConversation = (id?: string) => {
    if (id) {
      const existing = getConversation(id)
      if (existing) return existing
    }
    const created = {
      id: `ccv_${crypto.randomUUID()}`,
      messages: [] as CharacterMessage[],
      updatedAt: Date.now(),
    } as CharacterConversation
    conversations.update((draft) => {
      const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
      mutable.conversations.push(created)
      mutable.activeConversationId = created.id
    })
    return created
  }

  provider = ctx.provide(Kurisu, {
    submit: (request) => execution.submit(request),
    interrupt: (request) => execution.interrupt(request),
    getReport: (request) => execution.getReport(request),
    mode: () => mode.value,
    setMode: (next) => mode.set(next),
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
        pack: characterConfig.value.pack,
        revision: characterConfig.value.revision + 1,
      }
      characterConfig.set(next)
      return next
    },

    getCharacterCapabilities: () => characterCapabilities.value,

    listCharacterPacks: () => ({
      packs: discoverCharacterPacks(packRoots()).map((pack) => ({
        id: pack.manifest.id,
        name: pack.manifest.name,
        version: pack.manifest.version,
      })),
    }),

    selectCharacterPack: (request) => {
      const found = findPack(request.id)
      if (!found) throw new Error("character pack not found")
      const next = {
        providerID: characterConfig.value.providerID,
        modelID: characterConfig.value.modelID,
        pack: { id: found.manifest.id, version: found.manifest.version },
        revision: characterConfig.value.revision + 1,
      }
      characterConfig.set(next)
      return next
    },

    listCharacterConversations: () => conversations.value,

    createCharacterConversation: (request) => {
      const created = ensureConversation()
      if (request.title) {
        conversations.update((draft) => {
          const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
          const target = mutable.conversations.find((item) => item.id === created.id)
          if (target) (target as { title?: string }).title = request.title
        })
      }
      return { conversation: created.id }
    },

    selectCharacterConversation: (request) => {
      conversations.update((draft) => {
        const mutable = draft as { conversations: CharacterConversation[]; activeConversationId?: string }
        mutable.activeConversationId = request.conversation
      })
    },

    submitCharacterChat: async (request, caller) => {
      const config = characterConfig.value
      const requestId = request.requestKey
      const configRevision = config.revision

      if (config.providerID === "" || config.modelID === "") {
        emitStatus(requestId, "unavailable", config.revision, "character provider not configured")
        return { result: "rejected", reason: "character provider not configured" }
      }

      const existing = conversations.value.conversations.find((item) =>
        item.messages.some((message) => message.requestId === requestId),
      )
      if (existing) {
        emitStatus(requestId, "ready", config.revision)
        return { result: "duplicate", requestId, conversation: existing.id, revision: config.revision }
      }

      const conversation = ensureConversation(request.conversation)
      if (conversationInFlight.has(conversation.id)) {
        return { result: "rejected", reason: "conversation busy" }
      }

      conversationInFlight.add(conversation.id)
      const controller = new AbortController()
      activeGenerations.set(requestId, controller)
      const combinedSignal = caller?.signal
        ? AbortSignal.any([ctx.scope.signal, caller.signal, controller.signal])
        : AbortSignal.any([ctx.scope.signal, controller.signal])

      const userMessage: CharacterMessage = {
        id: `ccm_${crypto.randomUUID()}`,
        role: "user",
        text: request.text,
        createdAt: Date.now(),
        status: "complete",
      }
      appendMessage(conversation.id, userMessage)

      emitStatus(requestId, "generating", config.revision)

      try {
        const prompt = buildPrompt(config, getConversation(conversation.id), request.text)
        const generated = await generateCharacterText({
          endpoints: ctx.serverEndpoints,
          server: "sidecar" as ServerId,
          prompt,
          model: { providerID: config.providerID, modelID: config.modelID },
          signal: combinedSignal,
          requestId,
        })

        if (controller.signal.aborted || combinedSignal.aborted || characterConfig.value.revision !== configRevision) {
          appendMessage(conversation.id, {
            id: `ccm_${crypto.randomUUID()}`,
            role: "character",
            text: "",
            createdAt: Date.now(),
            requestId,
            status: "cancelled",
          })
          emitStatus(requestId, "cancelled", config.revision)
          return { result: "rejected", reason: "cancelled" }
        }

        const characterMessage: CharacterMessage = {
          id: `ccm_${crypto.randomUUID()}`,
          role: "character",
          text: generated.text,
          expression: "neutral",
          createdAt: Date.now(),
          requestId,
          status: "complete",
        }
        appendMessage(conversation.id, characterMessage)

        provider?.emit("characterDialogue", {
          requestId,
          conversation: conversation.id,
          revision: config.revision,
          dialogue: { segments: [{ text: generated.text, expression: "neutral" }] },
        })
        emitStatus(requestId, "ready", config.revision)
        return { result: "accepted", requestId, conversation: conversation.id, revision: config.revision }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "provider-error"
        appendMessage(conversation.id, {
          id: `ccm_${crypto.randomUUID()}`,
          role: "character",
          text: "",
          createdAt: Date.now(),
          requestId,
          status: "failed",
        })
        emitStatus(requestId, "failed", config.revision, reason)
        return { result: "rejected", reason }
      } finally {
        conversationInFlight.delete(conversation.id)
        activeGenerations.delete(requestId)
      }
    },

    generateCharacter: async (request, caller) => {
      const config = characterConfig.value
      const requestId = crypto.randomUUID()
      const configRevision = config.revision

      if (config.providerID === "" || config.modelID === "") {
        emitStatus(requestId, "unavailable", config.revision, "character provider not configured")
        return { result: "failed", requestId, reason: "character provider not configured" }
      }

      const controller = new AbortController()
      activeGenerations.set(requestId, controller)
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

        if (controller.signal.aborted || combinedSignal.aborted || characterConfig.value.revision !== configRevision) {
          activeGenerations.delete(requestId)
          emitStatus(requestId, "cancelled", config.revision)
          return { result: "failed", requestId, reason: "cancelled" }
        }

        activeGenerations.delete(requestId)
        emitStatus(requestId, "ready", config.revision)
        return {
          result: "ready",
          requestId,
          revision: config.revision,
          dialogue: { segments: [{ text: generated.text, expression: "neutral" }] },
        }
      } catch (error) {
        activeGenerations.delete(requestId)
        const reason = error instanceof Error ? error.message : "provider-error"
        emitStatus(requestId, "failed", config.revision, reason)
        return { result: "failed", requestId, reason }
      }
    },

    cancelCharacterGeneration: (request) => {
      const controller = activeGenerations.get(request.requestId)
      if (controller) {
        controller.abort()
        activeGenerations.delete(request.requestId)
        emitStatus(request.requestId, "cancelled", characterConfig.value.revision)
      }
    },
  })

  void execution.restore().catch(() => ctx.log.write("error", "kurisu execution restore failed", {}))
}

export default setup